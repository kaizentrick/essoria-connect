import { randomBytes } from "node:crypto";
import { z } from "zod";
import type { Principal } from "./access.js";
import type { Spec } from "./mcp.js";
import type { Meta } from "./meta.js";
import type { Track } from "./operations.js";
import { fold, hash, matchName, type Store } from "./store.js";

const input = z.strictObject({
  target: z
    .enum(["accounts", "chats", "messages", "contacts"])
    .default("accounts"),
  query: z.string().trim().max(120).default(""),
  kind: z.enum(["qr", "instagram", "messenger", "whatsapp"]).optional(),
  source: z
    .string()
    .min(1)
    .max(100)
    .optional()
    .describe("Restrict to exact account or channel ID"),
  chat: z
    .string()
    .min(1)
    .max(150)
    .optional()
    .describe("Chat or thread ID for messages on one source"),
  media: z.enum(["any", "image", "video", "audio", "document"]).optional(),
  fromMe: z.boolean().optional(),
  before: z
    .int()
    .positive()
    .max(8640000000000000)
    .optional()
    .describe("Unix ms, exclusive"),
  unreadOnly: z.boolean().default(false),
  preview: z.int().min(0).max(220).default(92),
  limit: z.int().min(1).max(20).default(10),
  cursor: z
    .string()
    .regex(/^[\w-]{22}$/)
    .optional(),
});
type Input = z.infer<typeof input>;
type Position = { at: number; row: number };
type Page = {
  owner: string;
  expires: number;
  qr: number;
  meta: number;
  qPos?: Position;
  mPos?: Position;
};
type QRow = {
  rid: number;
  account: string;
  chat: string;
  id: string;
  ts: number;
  from_me: number;
  text: string;
  type: string;
};
type Source = {
  kind: string;
  account?: string;
  channel?: string;
  chat?: string;
  thread?: string;
  name?: string;
};
const take = (s: string, n: number) =>
  s.length <= n ? s : s.slice(0, n).replace(/[\uD800-\uDBFF]$/, "") + "…";
export const previewSize = z.int().min(0).max(6000).default(360);
export function sized<T extends { text: string }>(
  item: T,
  n: number,
  query = "",
) {
  if (item.text.length <= n) return item;
  const { text, ...rest } = item;
  return { ...rest, text: preview(text, query, n), truncated: true };
}
function preview(s: string, query: string, n: number) {
  if (!n || !s) return undefined;
  const text = s.replace(/\s+/g, " ").trim();
  if (text.length <= n || !query) return take(text, n);
  const i = fold(text).indexOf(query.split(" ")[0]!);
  let start = Math.max(0, i - Math.floor(n / 3));
  if (start && /[\uDC00-\uDFFF]/.test(text.charAt(start))) start--;
  return (start ? "…" : "") + take(text.slice(start), n);
}
const mediaMap: Record<string, string> = {
  audioMessage: "audio",
  imageMessage: "image",
  videoMessage: "video",
  ptvMessage: "video",
  documentMessage: "document",
  stickerMessage: "image",
};
const stale = () =>
  new Error(
    "Cursor caducado o filtros distintos. Repite la búsqueda sin cursor.",
  );
function qrMessages(store: Store, ids: string[], a: Input, pos?: Position) {
  if (!ids.length) return [];
  // Keep full-text searches driven by matching rowids, even for one account.
  const multi = !a.query && ids.length > 1;
  const account = a.query
    ? "IN(SELECT value FROM json_each(?))"
    : multi
      ? "=src.value"
      : "=?";
  const args: (string | number)[] = [
    a.query || multi ? JSON.stringify(ids) : ids[0]!,
  ];
  const fields =
    "m.rowid AS rid,m.account,m.target AS chat,m.id,m.ts,m.from_me,m.text,m.type";
  let sql = `SELECT ${multi ? "m.rowid" : fields} FROM qr_messages m WHERE m.account ${account} AND m.type NOT IN ('protocolMessage','senderKeyDistributionMessage','messageContextInfo')`;
  // Let SQLite seek to the tighter cursor bound before the original cutoff.
  const timeFilter = pos ? "(m.ts,m.rowid)<(?,?) AND m.ts<?" : "m.ts<?";
  const times = pos ? [pos.at / 1000, pos.row] : [];
  times.push(Math.ceil((a.before ?? Number.MAX_SAFE_INTEGER) / 1000));
  sql += " AND " + timeFilter;
  args.push(...times);
  if (a.chat) {
    const chat = store.canonical(ids[0]!, a.chat);
    sql +=
      " AND m.chat IN (?,(SELECT alias FROM phone_links WHERE account=? AND canonical=?))";
    args.push(chat, ids[0]!, chat);
  }
  if (a.fromMe !== undefined) {
    sql += " AND m.from_me=?";
    args.push(+a.fromMe);
  }
  if (a.media) {
    const types = Object.keys(mediaMap).filter(
      (k) => a.media === "any" || mediaMap[k] === a.media,
    );
    sql += " AND m.type IN(SELECT value FROM json_each(?))";
    args.push(JSON.stringify(types));
  }
  if (a.query) {
    const terms = fold(a.query).match(/[\p{L}\p{N}]+/gu);
    if (store.fullText && terms) {
      const match = terms.map((t) => '"' + t + '"*').join(" AND ");
      // Hold the FTS read open while checking the same SQLite snapshot.
      const sample = 256;
      // Skip out-of-window hits before filling the sample. Check timestamps
      // individually because history can arrive late. Bound extra lookups to
      // hits in the last 4096 rowids, then sample as usual and filter below.
      const skip =
        pos || a.before
          ? `AND (rowid <= (SELECT max(rowid) - 4096 FROM messages)
                  OR EXISTS (SELECT 1 FROM messages m
                             WHERE m.rowid=qr_text.rowid AND ${timeFilter}))`
          : "";
      const hits = store.db.prepare(
        `SELECT json_group_array(rid) AS ids,min(rid) AS first,count(*) AS n
         FROM (SELECT rowid AS rid FROM qr_text WHERE qr_text MATCH ? ${skip}
               ORDER BY rowid DESC LIMIT ?)`,
      );
      for (const head of hits.iterate(match, ...(skip ? times : []), sample)) {
        if (!head.n) return [];
        const rows = store.db
          .prepare(
            `${sql} AND m.rowid IN (SELECT value FROM json_each(?))
             ORDER BY m.ts DESC,m.rowid DESC LIMIT ?`,
          )
          .all(...args, head.ids as string, a.limit + 1) as QRow[];
        if (Number(head.n) < sample) return rows;
        // Late imports can reorder time. An omitted match can only beat
        // the lookahead with a strictly newer timestamp, since its rowid
        // is lower. Fall back to the full index whenever that's possible.
        if (
          rows.length > a.limit &&
          !store.db
            .prepare(
              "SELECT 1 FROM messages WHERE account IN(SELECT value FROM json_each(?)) AND ts>? AND rowid<? LIMIT 1",
            )
            .get(JSON.stringify(ids), rows[a.limit]!.ts, head.first as number)
        )
          return rows;
      }
      // Drive the fallback from FTS without materializing all matching rowids.
      return store.db
        .prepare(
          `SELECT hit.* FROM qr_text CROSS JOIN (${sql}) AS hit ON hit.rid=qr_text.rowid
           WHERE qr_text MATCH ? ORDER BY hit.ts DESC,hit.rid DESC LIMIT ?`,
        )
        .all(...args, match, a.limit + 1) as QRow[];
    } else {
      sql += " AND essoria_match(?,m.text)";
      args.push(fold(a.query));
    }
  }
  const order = " ORDER BY m.ts DESC,m.rowid DESC";
  const page = order + " LIMIT ?";
  sql += page;
  args.push(a.limit + 1);
  if (multi) {
    // Merge one page of rowids per authorized account before loading message text.
    sql = `SELECT ${fields} FROM qr_messages m WHERE m.rowid IN (
      SELECT m.rowid FROM json_each(?) src CROSS JOIN messages m
      WHERE m.rowid IN (${sql})${page}
    )${order}`;
    args.push(a.limit + 1);
  }
  return store.db.prepare(sql).all(...args) as QRow[];
}

export function searchSpec(
  store: Store,
  services: () => { meta?: Meta; track?: Track },
): Spec {
  // Opaque, short-lived cursors hold positions only, never customer data.
  const pages = new Map<string, Page>();
  return {
    name: "essoria_search",
    permission: "read",
    readOnly: true,
    schema: input,
    description:
      "Start here. Find accounts, chats, synced messages or QR contacts across authorized sources. Query by name, number or words. Results are previews without read receipts. via indexes sources (0-based). Reuse filters with nextCursor. Use exact IDs to open or reply.",
    run: (a: Input, p: Principal) => {
      const start = Date.now(),
        { meta, track } = services();
      const qr =
        p.permissions.includes("read") &&
        (!p.customerId || !!p.accountIds?.length) &&
        (!a.kind || a.kind === "qr");
      const allowed = p.accountIds ?? (p.accountId ? [p.accountId] : undefined);
      const last = a.cursor ? pages.get(a.cursor) : undefined;
      const directory =
        qr &&
        p.role === "owner" &&
        !allowed &&
        !a.source &&
        a.target === "accounts" &&
        !a.query
          ? store.accountPage(a.limit + 1, last?.qr ?? 0)
          : undefined;
      const accounts =
        directory?.accounts ??
        (qr && (!a.source || !allowed || allowed.includes(a.source))
          ? store.accounts(a.source ? [a.source] : allowed)
          : []);
      const ctx =
        meta &&
        p.customerId &&
        p.metaIds?.length &&
        p.permissions.includes("meta:read") &&
        a.kind !== "qr" &&
        a.target !== "contacts"
          ? meta.agentInbox(p)
          : undefined;
      const channels = (ctx?.channels ?? []).filter(
        (c) =>
          (!a.source || c.id === a.source) && (!a.kind || c.kind === a.kind),
      );
      if (a.source && !accounts.length && !channels.length)
        throw new Error(
          "Elige una fuente autorizada de essoria_search con target=accounts.",
        );
      if (a.chat && (!a.source || a.target !== "messages"))
        throw new Error(
          "Especifica source y target=messages para buscar dentro de un chat.",
        );
      if (
        a.target !== "messages" &&
        (a.fromMe !== undefined || a.media || a.before)
      )
        throw new Error("Estos filtros requieren target=messages.");
      if (a.unreadOnly && a.target !== "chats")
        throw new Error("Usa unreadOnly con target=chats.");
      const ids = accounts.map((n) => n.id);
      const routes = new Map(channels.map((c) => [c.route, c]));
      const q = fold(a.query);
      const owner = hash(
        JSON.stringify([
          p.tokenHash,
          p.profileId,
          p.permissions,
          directory?.scope ?? ids,
          channels.map((c) => c.id),
          { ...a, cursor: undefined },
        ]),
      );
      if (a.cursor && (!last || last.owner !== owner || last.expires <= start))
        throw stale();
      const next: Page = {
        owner,
        qr: last?.qr ?? 0,
        meta: last?.meta ?? 0,
        qPos: last?.qPos,
        mPos: last?.mPos,
        expires: start + 900000,
      };
      const sources: Source[] = [],
        seen = new Map<string, number>(),
        items: Record<string, unknown>[] = [];
      const via = (source: Source) => {
        const key = JSON.stringify(source);
        const old = seen.get(key);
        if (old !== undefined) return old;
        seen.set(key, sources.length);
        return sources.push(source) - 1;
      };
      const limit = a.limit;
      let more = false;
      switch (a.target) {
        case "accounts": {
          const found = [
            ...accounts
              .filter((n) =>
                matchName(
                  q,
                  n.label,
                  n.name,
                  n.selfJid?.split("@")[0],
                  "WhatsApp QR",
                ),
              )
              .map((n) => ({
                account: n.id,
                kind: "qr",
                name: n.label || n.name,
                phone: n.selfJid?.split("@")[0],
                state: n.state,
                send: p.permissions.includes("send") && n.state === "open",
              })),
            ...channels
              .filter((c) =>
                matchName(
                  q,
                  c.name,
                  c.handle,
                  c.kind,
                  c.kind === "whatsapp" ? "WhatsApp Business" : "",
                ),
              )
              .map((c) => ({
                channel: c.id,
                kind: c.kind,
                name: c.name,
                handle: c.handle,
                state: c.connection,
                reply:
                  ctx?.canReply &&
                  c.connection !== "relink" &&
                  c.connection !== "blocked",
                history: ctx?.canReadHistory && c.historyAvailable,
              })),
          ];
          const offset = directory ? 0 : next.qr;
          items.push(...found.slice(offset, offset + limit));
          next.qr += items.length;
          more = found.length > offset + items.length;
          break;
        }
        case "contacts": {
          const matches = store.searchContacts(ids, q, limit + 1, next.qr);
          for (const row of matches.slice(0, limit))
            items.push({
              via: via({ account: row.account, kind: "qr" }),
              chat: row.jid,
              name: row.name || undefined,
              phone: row.phone?.split("@")[0],
            });
          next.qr += items.length;
          more = matches.length > limit;
          break;
        }
        case "chats": {
          const qrRows = ids.length
            ? store.searchChats(ids, limit + 1, next.qr, q, a.unreadOnly)
            : [];
          const page =
            ctx && routes.size
              ? ctx.inbox.threads(
                  ctx.customer,
                  [...routes.keys()],
                  next.meta,
                  q ? 150 : limit + 1,
                  a.unreadOnly,
                  ctx.canReadHistory,
                )
              : undefined;
          const entries = page?.items ?? [];
          let i = 0,
            j = 0;
          while (
            items.length < limit &&
            (i < qrRows.length || j < entries.length)
          ) {
            const row = qrRows[i],
              m = entries[j];
            if (!m && page?.more) break;
            if (!m || (row && row.ts * 1000 >= m.at)) {
              i++;
              items.push({
                via: via({ account: row!.account, kind: "qr" }),
                chat: row!.jid,
                name: row!.name ? take(row!.name, 80) : undefined,
                at: row!.ts * 1000,
                unread: row!.unread || undefined,
              });
            } else {
              j++;
              if (!matchName(q, m.label)) continue;
              const c = routes.get(m.route)!;
              items.push({
                via: via({ channel: c.id, kind: c.kind }),
                thread: m.thread,
                name: take(m.label, 80),
                at: m.at,
                unread: m.unread || undefined,
                ...(m.history && {
                  historyThread: ctx!.historyReference(c.id, String(m.thread)),
                }),
                canReply:
                  !!ctx?.canReply &&
                  m.until > Date.now() &&
                  !["blocked", "relink"].includes(c.connection),
              });
            }
          }
          ctx?.verifyHistory();
          next.qr += i;
          next.meta += j;
          more = i < qrRows.length || j < entries.length || !!page?.more;
          break;
        }
        case "messages": {
          const scan = 180;
          const qrRows = qrMessages(store, ids, a, next.qPos);
          const entries =
            ctx?.inbox.candidates(
              ctx.customer,
              [...routes.keys()],
              a.chat,
              a.before ?? Number.MAX_SAFE_INTEGER,
              a.fromMe,
              ctx.canReadHistory,
              next.mPos,
              scan + 1,
            ) ?? [];
          let i = 0,
            j = 0;
          while (
            items.length < limit &&
            j < scan &&
            (i < qrRows.length || j < entries.length)
          ) {
            const row = qrRows[i],
              m = entries[j];
            if (!m || (row && row.ts * 1000 >= m.at)) {
              i++;
              const at = row!.ts * 1000,
                media = mediaMap[row!.type];
              next.qPos = { at, row: row!.rid };
              items.push({
                via: via({
                  kind: "qr",
                  account: row!.account,
                  chat: row!.chat,
                }),
                id: row!.id,
                at,
                fromMe: !!row!.from_me,
                media,
                text: preview(row!.text, q, a.preview),
              });
            } else {
              j++;
              next.mPos = { at: m.at, row: m.rid };
              const data = m.read(),
                media = data.attachments?.map((x) => x.kind);
              if (
                a.media &&
                (!media?.length ||
                  (a.media !== "any" && !media.includes(a.media)))
              )
                continue;
              if (
                q &&
                !matchName(
                  q,
                  data.text,
                  ...(data.attachments ?? []).map((x) => x.fileName),
                )
              )
                continue;
              const c = routes.get(m.route)!;
              items.push({
                via: via({
                  kind: c.kind,
                  channel: c.id,
                  thread: String(data.thread),
                }),
                id: data.id,
                at: m.at,
                fromMe: data.outgoing,
                media: media?.length === 1 ? media[0] : media,
                text: preview(data.text, q, a.preview),
              });
            }
          }
          more = i < qrRows.length || j < entries.length;
          break;
        }
      }
      let nextCursor: string | undefined;
      if (more) {
        for (const [key, value] of pages)
          if (value.expires < start) pages.delete(key);
        if (pages.size >= 1024) pages.delete(pages.keys().next().value!);
        nextCursor = randomBytes(16).toString("base64url");
        pages.set(nextCursor, next);
      }
      const result = {
        ...(sources.length ? { sources } : {}),
        items,
        ...(more ? { nextCursor } : {}),
      };
      track?.({
        event: "search",
        target: a.target,
        outcome: items.length ? "ok" : more ? "partial" : "empty",
        source: "agent",
        channel: a.kind ?? "mixed",
        count: items.length,
        filtered: !!q,
        bytes: Buffer.byteLength(JSON.stringify(result)),
        duration_ms: Date.now() - start,
      });
      return result;
    },
  };
}
