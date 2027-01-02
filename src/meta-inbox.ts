import type { Locale } from "./locale.js";
import {
  cloudMedia,
  mediaLabel,
  socialMedia,
  summarizeAttachment,
  type Attachment,
  type ParsedMedia,
} from "./media.js";
import { metaOffline } from "./connections.js";
import type { Track } from "./operations.js";
import type { Failure } from "./diagnostics.js";
import {
  createHash,
  createHmac,
  randomUUID,
  timingSafeEqual,
} from "node:crypto";
import { hash, type Store } from "./store.js";
import {
  assetKey,
  assetRoutes,
  routeKey,
  GraphError,
  type MetaGraph,
  type Asset,
  type Kind,
} from "./meta-graph.js";

type Binding = {
  archived?: boolean;
  customer: string;
  key: string;
  since: number;
  generation?: string;
};
type Body = {
  // A caption or a contact name can be identical to a fallback. Only localize
  // placeholders we generated, never historical text with unknown provenance.
  placeholder?: "media" | "empty" | "history";
  anonymous?: boolean;
  peer: string;
  label: string;
  text: string;
  attachments?: Attachment[];
  remoteId?: string;
  fingerprint?: string;
};
export type CatalogEntry = {
  anonymous?: boolean;
  peer: string;
  label: string;
  conversation: string;
  stamp: number;
};
const content = (
  raw: unknown,
  attachments: Attachment[],
): Pick<Body, "text" | "attachments" | "placeholder"> => {
  const text = clean(raw, 6000);
  if (attachments.length)
    return {
      text: text || mediaLabel(attachments[0]!.kind),
      attachments,
      ...(!text && { placeholder: "media" }),
    };
  return text
    ? { text }
    : {
        text: "Mensaje sin texto. Ábrelo en la aplicación de origen.",
        placeholder: "empty",
      };
};
function displayLabel(
  contact: Pick<Body, "label" | "anonymous"> | undefined,
  lang: Locale,
) {
  if (!contact) return lang === "en" ? "Contact" : "Contacto";
  return lang === "en" && contact.anonymous
    ? contact.label.replace(/^Contacto/, "Contact")
    : contact.label;
}
function displayText(body: Body | undefined, lang: Locale) {
  if (!body) return lang === "en" ? "Message expired" : "Mensaje caducado";
  if (lang === "en") {
    if (body.placeholder === "media" && body.attachments?.[0])
      return mediaLabel(body.attachments[0].kind, lang);
    if (body.placeholder === "empty")
      return "No text. Open the original app to view this message.";
    if (body.placeholder === "history") return "No text available.";
  }
  return body.text;
}
type Row = Record<string, unknown>;
const day = 86400000;
const expiry = 30 * day;
const openWindow = day - 60000;
type Status =
  | "received"
  | "sending"
  | "uncertain"
  | "failed"
  | "accepted"
  | "delivered"
  | "read";
const ranks: Record<Status, number> = {
  received: 0,
  sending: 0,
  uncertain: 1,
  accepted: 2,
  failed: 3,
  delivered: 4,
  read: 5,
};
const statuses: Record<string, Status> = {
  sent: "accepted",
  delivered: "delivered",
  read: "read",
  failed: "failed",
};
const id = (v: unknown) =>
  typeof v === "string" && /^\d{3,26}$/.test(v) ? v : "";
const phoneOrUser = (v: unknown) =>
  typeof v === "string" && /^(?:\d{5,20}|[A-Z]{2}\.[\w.-]{3,160})$/.test(v)
    ? v
    : "";
const items = (v: any): any[] => (Array.isArray(v) ? v : []);
const clean = (v: unknown, n: number) =>
  typeof v === "string" ? v.trim().slice(0, n) : "";
const unavailable = () => new Error("Conversación no disponible.");
export function matches(expected: Buffer, supplied: Buffer) {
  return (
    expected.length === supplied.length && timingSafeEqual(expected, supplied)
  );
}
export function validHook(secret: string, raw: Buffer, signature?: string) {
  if (!signature || !/^sha256=[a-f0-9]{64}$/.test(signature)) return false;
  return matches(
    createHmac("sha256", secret).update(raw).digest(),
    Buffer.from(signature.slice(7), "hex"),
  );
}
export function signedUser(secret: string, body: unknown) {
  if (typeof body !== "string" || !/^[\w-]{43}\.[\w-]{1,8192}$/.test(body))
    throw unavailable();
  const [sig, payload] = body.split(".") as [string, string];
  if (
    !matches(
      createHmac("sha256", secret).update(payload).digest(),
      Buffer.from(sig, "base64url"),
    )
  )
    throw unavailable();
  const parsed = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
  if (
    parsed?.algorithm !== "HMAC-SHA256" ||
    !id(parsed.user_id) ||
    !Number.isSafeInteger(parsed.issued_at) ||
    parsed.issued_at * 1000 > Date.now() + 60000 ||
    parsed.issued_at * 1000 < Date.now() - 7 * day
  )
    throw unavailable();
  return { actor: String(parsed.user_id), at: parsed.issued_at * 1000 };
}

export class MetaInbox {
  track?: Track;
  onExpired?: (customer: string, asset: string) => void;
  offline?: (
    customer: string,
    route: string,
  ) => "relink" | "blocked" | undefined;
  constructor(
    private store: Store,
    private failure?: Failure,
    private reserveReply?: (customer: string, key: string) => void,
    private settleReply?: (key: string, accepted: boolean) => void,
  ) {
    store.db.exec(`
      CREATE TABLE IF NOT EXISTS meta_messages(
        id TEXT PRIMARY KEY, customer TEXT NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
        route TEXT NOT NULL, thread TEXT NOT NULL, stamp INTEGER NOT NULL, outgoing INTEGER NOT NULL,
        remote TEXT, status TEXT NOT NULL, seen INTEGER NOT NULL, UNIQUE(route, remote));
      CREATE INDEX IF NOT EXISTS meta_timeline ON meta_messages(customer,route,thread,stamp);
      CREATE INDEX IF NOT EXISTS meta_expiry ON meta_messages(stamp);
      CREATE INDEX IF NOT EXISTS meta_recent ON meta_messages(customer,route,stamp DESC,id);
      CREATE TABLE IF NOT EXISTS meta_catalog(
        route TEXT NOT NULL,thread TEXT NOT NULL,customer TEXT NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
        stamp INTEGER NOT NULL,last_in INTEGER NOT NULL DEFAULT 0,expires INTEGER NOT NULL,PRIMARY KEY(route,thread));
      CREATE INDEX IF NOT EXISTS meta_catalog_recent ON meta_catalog(customer,route,stamp DESC);
      CREATE TABLE IF NOT EXISTS meta_imports(id TEXT PRIMARY KEY REFERENCES meta_messages(id) ON DELETE CASCADE);
      CREATE UNIQUE INDEX IF NOT EXISTS meta_unique_route ON slots(id) WHERE kind='meta-route';
      CREATE UNIQUE INDEX IF NOT EXISTS meta_unique_asset ON slots(id) WHERE kind='meta-channel';
      UPDATE meta_messages SET status='uncertain' WHERE status='sending';`);
    // SQLITE_FULL may roll back an entire transaction, including unrelated writes.
    if (!store.db.isTransaction) {
      try {
        store.db.exec(
          "CREATE INDEX IF NOT EXISTS slot_expiry ON slots(kind,expires) WHERE expires>0",
        );
      } catch (error) {
        const sqlite = error as { code?: string; errcode?: number };
        if (sqlite?.code !== "ERR_SQLITE_ERROR" || sqlite.errcode !== 13)
          throw error;
        console.warn(
          "Essoria: insufficient space for expiry index, retrying on next open",
        );
      }
    }
    this.purge();
    // A failed index build (SQLITE_FULL) can roll back the caller’s transaction.
    if (store.db.isTransaction) return;
    try {
      store.db.exec(
        "CREATE INDEX IF NOT EXISTS meta_inflight ON meta_messages(route) WHERE status='sending'",
      );
    } catch (error) {
      const sqlite = error as { code?: string; errcode?: number };
      if (sqlite?.code !== "ERR_SQLITE_ERROR" || sqlite.errcode !== 13)
        throw error;
      console.warn(
        "Essoria: insufficient space for pending receipt index, retrying on next open",
      );
    }
  }
  purge() {
    const now = Date.now();
    const db = this.store.db;
    const routes = `WITH RECURSIVE routes(key) AS (
      SELECT MIN(route) FROM meta_catalog
      UNION ALL
      SELECT (SELECT MIN(route) FROM meta_catalog WHERE route>key)
      FROM routes WHERE key IS NOT NULL
    )`;
    // A broad sweep costs less when many routes or rows are due.
    const probe =
      db
        .prepare("SELECT 1 FROM sqlite_master WHERE name='meta_catalog_expiry'")
        .get() &&
      db
        .prepare(
          `${routes}
        SELECT COUNT(*) AS n,SUM((SELECT COUNT(*) FROM (
          SELECT 1 FROM meta_catalog WHERE route=key AND expires<=? LIMIT 65
        ))) AS due FROM (SELECT key FROM routes WHERE key IS NOT NULL LIMIT 65)`,
        )
        .get(now);
    if (!probe || Number(probe.n) > 64 || Number(probe.due) > 64)
      db.prepare("DELETE FROM meta_catalog WHERE expires<=?").run(now);
    else if (probe.due)
      // Recompute all keys in the delete snapshot, even if routes changed after the probe.
      db.prepare(
        `${routes} DELETE FROM meta_catalog
        WHERE route IN (SELECT key FROM routes) AND expires<=?`,
      ).run(now);
    this.store.db
      .prepare("DELETE FROM meta_messages WHERE stamp<=?")
      .run(now - expiry);
    this.store.db
      .prepare(
        `DELETE FROM slots WHERE expires>0 AND expires<=? AND kind IN
      ('meta-grant','meta-body','meta-directory','meta-avatar','meta-profile','history-request','connection-watch','meta-removed','meta-operation','meta-confirmation','meta-receipt','meta-removal','meta-request-alias','browser-flow','auth-enroll','auth-link')`,
      )
      .run(now);
  }
  private linked(route: string) {
    return this.store.get<Binding>("meta-route", "", route);
  }
  private requireRoute(customer: string, route: string) {
    const bound = this.linked(route);
    if (!bound || bound.customer !== customer) throw unavailable();
    return bound;
  }
  // A consent is for one continuous installation, never a future re-link of
  // the same provider ID. Keep the original timestamp for pre-generation rows.
  channelId(customer: string, key: string, route: string) {
    const bound = this.linked(route);
    if (!bound || bound.customer !== customer || bound.key !== key) return;
    return hash(
      JSON.stringify([customer, key, route, bound.generation ?? bound.since]),
    );
  }
  bind(customer: string, key: string, a: Asset) {
    for (const channel of assetRoutes(a)) {
      const route = routeKey(channel.kind, channel.id),
        old = this.linked(route);
      if (old && (old.customer !== customer || old.key !== key))
        throw unavailable();
      this.store.put("meta-route", "", route, {
        customer,
        key,
        since: !old || old.archived ? Date.now() : old.since,
        generation: old && !old.archived ? old.generation : randomUUID(),
        ...(a.archived?.includes(channel.kind) && { archived: true }),
      });
    }
  }
  // Leave the customer's synchronized history readable, without reusing consent.
  archive(customer: string, route: string) {
    const bound = this.requireRoute(customer, route);
    const id = this.channelId(customer, bound.key, route)!;
    this.store.put("meta-route", "", route, {
      ...bound,
      archived: true,
      generation: randomUUID(),
    });
    return id;
  }
  forget(customer: string, a: Asset, keep: Asset | undefined = undefined) {
    const removed: string[] = [];
    const preserved = new Set(
      keep ? assetRoutes(keep).map((c) => routeKey(c.kind, c.id)) : [],
    );
    for (const c of assetRoutes(a)) {
      const route = routeKey(c.kind, c.id);
      if (preserved.has(route) || this.linked(route)?.customer !== customer)
        continue;
      const id = this.channelId(customer, assetKey(a), route);
      if (id) removed.push(id);
      this.store.remove("meta-route", "", route);
      this.store.clear("meta-body", route);
      this.store.clear("meta-receipt", route);
      for (const name of [
        "meta-directory",
        "meta-removed",
        "meta-profile",
        "meta-avatar",
        "meta-sync",
      ])
        this.store.clear(name, route);
      this.store.db
        .prepare("DELETE FROM meta_catalog WHERE customer=? AND route=?")
        .run(customer, route);
      this.store.db
        .prepare("DELETE FROM meta_messages WHERE customer=? AND route=?")
        .run(customer, route);
    }
    return removed;
  }
  // Older social conversations are indexed by an opaque thread and time.
  // Labels and the provider reference stay encrypted. Pre-link message text
  // is only fetched on demand, never copied into the synchronized inbox.
  catalog(customer: string, route: string, entry: CatalogEntry) {
    this.requireRoute(customer, route);
    const thread = hash(route + ":" + entry.peer),
      expires = Date.now() + expiry;
    const previous = this.directory(customer, route, thread);
    if (previous && previous.stamp > entry.stamp) return thread;
    this.store.put("meta-directory", route, thread, entry, expires);
    this.store.db
      .prepare(
        "INSERT INTO meta_catalog(route,thread,customer,stamp,expires) VALUES(?,?,?,?,?) ON CONFLICT(route,thread) DO UPDATE SET stamp=excluded.stamp,expires=excluded.expires",
      )
      .run(route, thread, customer, entry.stamp, expires);
    return thread;
  }
  directory(customer: string, route: string, thread: string) {
    this.requireRoute(customer, route);
    return this.store.get<CatalogEntry>("meta-directory", route, thread);
  }
  since(customer: string, route: string) {
    return this.requireRoute(customer, route).since;
  }
  saveHistory(
    customer: string,
    route: string,
    mid: string,
    stamp: number,
    body: Body,
    outgoing: boolean,
    sharedByPhone = false,
  ) {
    const bound = this.requireRoute(customer, route);
    if (
      !mid ||
      !body.peer ||
      !Number.isSafeInteger(stamp) ||
      stamp > Date.now() + 60000 ||
      stamp <= Date.now() - expiry ||
      this.store.get("meta-removed", route, hash(mid))
    )
      return false;
    const thread = hash(route + ":" + body.peer);
    if (!sharedByPhone && stamp < bound.since - 2000) {
      if (!outgoing && stamp + openWindow > Date.now())
        this.store.db
          .prepare(
            "UPDATE meta_catalog SET last_in=MAX(last_in,?) WHERE customer=? AND route=? AND thread=?",
          )
          .run(stamp, customer, route, thread);
      return false;
    }
    const key = hash(route + (outgoing ? ":sync:" : ":in:") + mid);
    const result = this.store.db
      .prepare("INSERT OR IGNORE INTO meta_messages VALUES(?,?,?,?,?,?,?,?,1)")
      .run(
        key,
        customer,
        route,
        thread,
        stamp,
        Number(outgoing),
        hash(mid),
        outgoing ? "accepted" : "received",
      );
    if (result.changes) {
      this.store.put(
        "meta-body",
        route,
        key,
        { ...body, remoteId: mid },
        stamp + expiry,
      );
      if (sharedByPhone && stamp < bound.since - 2000)
        this.store.db
          .prepare("INSERT OR IGNORE INTO meta_imports(id) VALUES(?)")
          .run(key);
    }
    return !!result.changes;
  }
  private receive(route: string, mid: string, stamp: number, body: Body) {
    const bound = this.linked(route);
    if (
      !bound ||
      !body.peer ||
      !mid ||
      !Number.isSafeInteger(stamp) ||
      this.store.get("meta-removed", route, hash(mid)) ||
      stamp < bound.since - 2000 ||
      stamp > Date.now() + 60000 ||
      stamp <= Date.now() - expiry
    )
      return;
    const key = hash(route + ":in:" + mid),
      thread = hash(route + ":" + body.peer);
    const stored = this.store.db
      .prepare(
        `INSERT OR IGNORE INTO meta_messages
      (id,customer,route,thread,stamp,outgoing,remote,status,seen) VALUES(?,?,?,?,?,0,?,'received',0)`,
      )
      .run(key, bound.customer, route, thread, stamp, hash(mid));
    if (stored.changes) {
      this.store.put(
        "meta-body",
        route,
        key,
        { ...body, remoteId: mid },
        stamp + expiry,
      );
      const a = this.store.get<Asset>(
        "meta-channel",
        bound.customer,
        bound.key,
      );
      const channel =
        a && assetRoutes(a).find((c) => routeKey(c.kind, c.id) === route)?.kind;
      this.track?.({
        event: "message",
        channel,
        outcome: "received",
        source: "webhook",
      });
      for (const m of body.attachments ?? [])
        this.track?.({
          event: "media",
          channel,
          media: m.kind,
          outcome: "received",
          source: "webhook",
        });
    }
  }
  private removeMessage(route: string, mid: string) {
    const key = hash(route + ":in:" + mid);
    this.store.put("meta-removed", route, hash(mid), true, Date.now() + expiry);
    this.store.db
      .prepare("DELETE FROM meta_messages WHERE id=? AND route=?")
      .run(key, route);
    this.store.remove("meta-body", route, key);
  }
  private trackReceipt(route: string, status: Status, count: number) {
    if (
      !this.track ||
      !count ||
      !["delivered", "read", "failed"].includes(status)
    )
      return;
    const bound = this.linked(route);
    if (!bound) return;
    const a = this.store.get<Asset>("meta-channel", bound.customer, bound.key);
    const channel =
      a && assetRoutes(a).find((c) => routeKey(c.kind, c.id) === route)?.kind;
    this.track({
      event: "receipt",
      source: "webhook",
      channel,
      count,
      outcome:
        status === "delivered"
          ? "delivered"
          : status === "read"
            ? "read"
            : "rejected",
    });
  }
  private progress(
    route: string,
    mid: string,
    status: Status,
    request?: string,
  ) {
    if (!mid || !this.linked(route)) return;
    const { db } = this.store,
      remote = hash(mid);
    const existing =
      db
        .prepare(
          "SELECT id,status FROM meta_messages WHERE route=? AND outgoing=1 AND remote=?",
        )
        .get(route, remote) ??
      (request && /^[a-f0-9]{64}$/.test(request)
        ? db
            .prepare(
              "SELECT id,status FROM meta_messages WHERE route=? AND outgoing=1 AND id=? AND remote IS NULL",
            )
            .get(route, request)
        : undefined);
    if (!existing) {
      // A delivery callback may race the send response. Do not import messages
      // sent by another product or by a teammate in the native app.
      if (
        db
          .prepare(
            "SELECT 1 FROM meta_messages WHERE route=? AND outgoing=1 AND status='sending'",
          )
          .get(route)
      ) {
        const old = this.store.get<Status>("meta-receipt", route, remote);
        if (!old || ranks[old] < ranks[status])
          this.store.put(
            "meta-receipt",
            route,
            remote,
            status,
            Date.now() + 60000,
          );
      }
      return;
    }
    if (ranks[existing.status as Status] < ranks[status]) {
      if (status === "accepted" || status === "delivered" || status === "read")
        this.settleReply?.(String(existing.id), true);
      db.prepare(
        "UPDATE meta_messages SET status=?,remote=? WHERE route=? AND id=?",
      ).run(status, remote, route, String(existing.id));
      this.trackReceipt(route, status, 1);
    }
  }
  private watermark(
    customer: string,
    route: string,
    peer: string,
    stamp: number,
    status: "read" | "delivered",
  ) {
    if (!peer || !Number.isSafeInteger(stamp) || stamp > Date.now() + 60000)
      return;
    const changed = this.store.db
      .prepare(
        `UPDATE meta_messages SET status=? WHERE customer=? AND route=? AND thread=? AND outgoing=1 AND stamp<=?
      AND (status='accepted' OR (status='delivered' AND ?='read'))`,
      )
      .run(status, customer, route, hash(route + ":" + peer), stamp, status);
    this.trackReceipt(route, status, Number(changed.changes));
  }
  ingest(payload: any) {
    if (
      !["page", "instagram", "whatsapp_business_account"].includes(
        payload?.object,
      )
    )
      return;
    for (const entry of items(payload.entry)) {
      if (payload.object === "whatsapp_business_account") {
        for (const change of items(entry?.changes)) {
          if (
            !["messages", "history", "smb_message_echoes"].includes(
              change?.field,
            )
          )
            continue;
          const value = change.value,
            phone = id(value?.metadata?.phone_number_id);
          if (!phone || !id(entry.id)) continue;
          const route = routeKey("whatsapp", phone),
            bound = this.linked(route);
          if (
            !bound ||
            bound.archived ||
            this.store.get<Asset>("meta-channel", bound.customer, bound.key)
              ?.parent !== entry.id
          )
            continue;
          if (
            change.field === "history" ||
            change.field === "smb_message_echoes"
          ) {
            // Official coexistence packets only. Never infer the direction
            // of an ambiguous message or accept a different WABA or phone.
            const self = clean(
              value.metadata?.display_phone_number,
              40,
            ).replace(/[^0-9]/g, "");
            let count = 0;
            const ingest = (msg: any, peer: string, history: boolean) => {
              const from = phoneOrUser(msg?.from);
              if (
                !peer ||
                !from ||
                !self ||
                self === peer ||
                (from !== self && from !== peer) ||
                msg?.type === "system" ||
                msg?.type === "reaction"
              )
                return;
              const outgoing = from === self;
              if (
                (!history && !outgoing) ||
                (msg?.to && phoneOrUser(msg.to) !== (outgoing ? peer : self))
              )
                return;
              const text =
                msg.text?.body ??
                msg.image?.caption ??
                msg.video?.caption ??
                msg.document?.caption;
              if (
                this.saveHistory(
                  bound.customer,
                  route,
                  clean(msg.id, 512),
                  Number(msg.timestamp) * 1000,
                  {
                    peer,
                    label: "Contacto · " + peer.slice(-4),
                    anonymous: true,
                    ...content(text, cloudMedia(msg)),
                  },
                  outgoing,
                  history,
                )
              )
                count++;
            };
            if (change.field === "history") {
              for (const batch of items(value.history)) {
                for (const thread of items(batch?.threads)) {
                  for (const msg of items(thread?.messages))
                    ingest(msg, phoneOrUser(thread.id), true);
                }
              }
              this.store.put("meta-sync", route, "phone", {
                at: Date.now(),
                count,
              });
            } else
              for (const msg of items(value.message_echoes))
                ingest(msg, phoneOrUser(msg?.to), false);
            this.track?.({
              event: change.field === "history" ? "history" : "message",
              channel: "whatsapp",
              outcome: "received",
              source: "webhook",
              count,
            });
            continue;
          }
          for (const msg of items(value.messages)) {
            const peer =
              phoneOrUser(msg?.from) ||
              phoneOrUser(msg?.from_user_id) ||
              phoneOrUser(msg?.user_id);
            if (
              !peer ||
              ["system", "reaction", "request_welcome"].includes(msg?.type)
            )
              continue;
            const contact = items(value.contacts).find(
              (c) => c?.wa_id === peer || c?.user_id === peer,
            );
            const text =
              msg.text?.body ??
              msg.image?.caption ??
              msg.video?.caption ??
              msg.document?.caption ??
              msg.button?.text ??
              msg.interactive?.button_reply?.title ??
              msg.interactive?.list_reply?.title;
            this.receive(
              route,
              clean(msg.id, 512),
              Number(msg.timestamp) * 1000,
              {
                peer,
                anonymous: !clean(contact?.profile?.name, 90),
                label:
                  clean(contact?.profile?.name, 90) ||
                  "Contacto · " + peer.slice(-4),
                ...content(text, cloudMedia(msg)),
              },
            );
          }
          for (const st of items(value.statuses)) {
            if (
              typeof st?.status === "string" &&
              Object.hasOwn(statuses, st.status)
            )
              this.progress(
                route,
                clean(st.id, 512),
                statuses[st.status]!,
                clean(st.biz_opaque_callback_data, 64),
              );
          }
        }
        continue;
      }
      const kind: Kind = payload.object === "page" ? "messenger" : "instagram",
        target = id(entry?.id);
      if (!target) continue;
      const route = routeKey(kind, target),
        bound = this.linked(route);
      if (!bound || bound.archived) continue;
      for (const ev of items(entry.messaging)) {
        const peer = id(ev?.sender?.id);
        if (!peer || peer === target || id(ev?.recipient?.id) !== target)
          continue;
        const m = ev.message,
          mid = clean(m?.mid, 512);
        if (m && !m.is_echo && !m.is_self && mid) {
          if (m.is_deleted || m.is_unsent) this.removeMessage(route, mid);
          else
            this.receive(route, mid, Number(ev.timestamp), {
              peer,
              label:
                (kind === "instagram" ? "Instagram" : "Messenger") +
                " · " +
                peer.slice(-5),
              ...content(m.text, socialMedia(m.attachments)),
            });
        }
        for (const item of items(ev.delivery?.mids))
          this.progress(route, clean(item, 512), "delivered");
        if (ev.delivery?.watermark)
          this.watermark(
            bound.customer,
            route,
            peer,
            Number(ev.delivery.watermark),
            "delivered",
          );
        if (ev.read?.watermark)
          this.watermark(
            bound.customer,
            route,
            peer,
            Number(ev.read.watermark),
            "read",
          );
        if (ev.read?.mid) this.progress(route, clean(ev.read.mid, 512), "read");
      }
    }
  }
  private show(row: Row, browser = false, lang: Locale = "es") {
    const body = this.store.get<Body>(
      "meta-body",
      String(row.route),
      String(row.id),
    );
    return {
      id: row.id,
      thread: row.thread,
      ...(browser &&
        !!row.outgoing &&
        body?.remoteId && {
          historyId: hash(String(row.route) + ":sync:" + body.remoteId),
        }),
      at: Number(row.stamp),
      label: displayLabel(body, lang),
      text: displayText(body, lang),
      ...(body?.attachments?.length && {
        attachments: body.attachments.map(summarizeAttachment),
      }),
      outgoing: !!row.outgoing,
      status: row.status,
    };
  }
  threads(
    customer: string,
    route: string | string[],
    offset: number,
    limit = 50,
    unreadOnly = false,
    history = false,
    lang: Locale = "es",
  ) {
    const routes = Array.isArray(route) ? route : [route];
    for (const key of routes) this.requireRoute(customer, key);
    const now = Date.now();
    const sources = [...new Set(routes)];
    const single = routes.length === 1 && !unreadOnly;
    const channel = single
      ? "route=?"
      : "route IN (SELECT value FROM json_each(?))";
    const scope = single ? routes[0]! : JSON.stringify(routes);
    const messages = (scope: string, join = "") =>
      `FROM ${join}meta_messages m WHERE customer=? AND ${scope} AND stamp>?`;
    const visible = "(?=1 OR id NOT IN (SELECT id FROM meta_imports))";
    const directory = (scope: string, join = "", index = "") =>
      `FROM ${join}meta_catalog d${index} WHERE ?=1 AND customer=? AND ${scope} AND expires>?`;
    const messageArgs = (key: string) => [customer, key, now - expiry];
    const directoryArgs = (key: string) => [+history, customer, key, now];
    let page: string | undefined;
    const needed = offset + limit + 1;
    const prefixLimit = 512;
    if (
      !unreadOnly &&
      routes.length &&
      routes.length <= 16 &&
      needed < prefixLimit
    ) {
      // Bound the compound query. Deep pages and wide scopes use the full summary.
      const fields = single ? "thread" : "route,thread";
      // With no expired rows, sorting the full directory by time is avoidable.
      const ordered =
        history &&
        this.store.db
          .prepare(
            `SELECT 1 FROM sqlite_master WHERE name='meta_catalog_expiry' AND type='index'
             AND NOT EXISTS (SELECT 1 FROM meta_catalog
               WHERE route IN (SELECT value FROM json_each(?)) AND expires<=?)`,
          )
          .get(JSON.stringify(sources), now);
      const head = `
          SELECT ${fields},stamp,id ${messages("route=?")}
          UNION ALL SELECT ${fields},stamp,NULL ${directory("route=?", "", ordered ? " INDEXED BY meta_catalog_recent" : "")}
          ORDER BY stamp DESC LIMIT ?`;
      // A complete timestamp group in the merged prefix is complete on every route.
      const prefix = single
        ? head
        : sources.map(() => `SELECT * FROM (${head})`).join(" UNION ALL ") +
          ` ORDER BY stamp DESC LIMIT ${prefixLimit}`;
      const keys = this.store.db
        .prepare(
          `
        WITH prefix AS (${prefix})
        SELECT ${fields} FROM prefix WHERE ${visible}
        GROUP BY ${fields} HAVING MAX(stamp)>(SELECT MIN(stamp) FROM prefix)
        ORDER BY MAX(stamp) DESC,${fields} LIMIT ?`,
        )
        .all(
          ...sources.flatMap((key) => [
            ...messageArgs(key),
            ...directoryArgs(key),
            prefixLimit,
          ]),
          +history,
          needed,
        );
      if (keys.length === needed)
        page = JSON.stringify(
          keys.slice(offset).map((row) => [row.route ?? routes[0], row.thread]),
        );
    }
    // Seek within complete prefix pages, or enumerate thread keys for small channels.
    // If imports hide the newest row, a backwards seek may scan the entire thread.
    const dense =
      !page && routes.length > 0 && routes.length <= 16
        ? this.store.db
            .prepare(
              `WITH RECURSIVE keys(r,t) AS (
                 SELECT value,(SELECT MIN(thread) FROM meta_messages WHERE customer=:customer AND route=value)
                 FROM json_each(:routes)
                 UNION ALL
                 SELECT r,(SELECT MIN(thread) FROM meta_messages WHERE customer=:customer AND route=r AND thread>t)
                 FROM keys WHERE t IS NOT NULL
                 -- Allow one terminating NULL per route in addition to the lookahead.
                 LIMIT :bound + 1 + json_array_length(:routes)
               )
               SELECT json_group_array(json_array(r,t)) AS pairs,
                 EXISTS(SELECT 1 FROM sqlite_master WHERE type='index' AND name='meta_unseen') AS indexed
               FROM keys WHERE t IS NOT NULL HAVING COUNT(*) BETWEEN 1 AND :bound
                 AND (:requireIndex=0 OR indexed)
                 AND (:history OR NOT EXISTS (
                   SELECT 1 FROM json_each(:routes) WHERE (SELECT id FROM meta_messages
                     WHERE customer=:customer AND route=value ORDER BY stamp DESC LIMIT 1)
                     IN (SELECT id FROM meta_imports)))`,
            )
            .get({
              // Widen the probe only when unread filtering can skip enough history.
              bound:
                unreadOnly &&
                this.store.db
                  .prepare(`SELECT 1 ${messages(channel)} LIMIT 1 OFFSET 1024`)
                  .get(...messageArgs(scope))
                  ? 256
                  : 64,
              customer,
              routes: JSON.stringify(sources),
              history: +history,
              requireIndex: +(unreadOnly || routes.length > 1),
            })
        : page
          ? this.store.db
              .prepare(
                `SELECT 1 AS indexed FROM sqlite_master WHERE type='index' AND name='meta_unseen'
                 AND (? OR NOT EXISTS (SELECT 1 FROM meta_imports))`,
              )
              .get(+history)
          : undefined;
    if (unreadOnly && dense) page = String(dense.pairs);
    else if (unreadOnly) {
      // Every unread thread has an unseen row. Summarize whole threads only
      // when the bounded scan found all candidates, including hidden imports.
      const unread = this.store.db
        .prepare(
          `SELECT json_group_array(DISTINCT json_array(route,thread)) AS pairs, count(*) AS n
           FROM (SELECT route,thread ${messages(channel)} AND seen<>1 LIMIT ?)`,
        )
        .get(...messageArgs(scope), prefixLimit)!;
      if (Number(unread.n) < prefixLimit) page = String(unread.pairs);
    }
    const join = page ? "page CROSS JOIN " : "";
    const filter = page ? "AND route=page.r AND thread=page.t" : "";
    // Skip read threads before seeking their latest visible and inbound messages.
    // Dense unread pages are only selected when the partial index exists.
    const unseen =
      dense && unreadOnly
        ? `WHERE EXISTS (SELECT 1 FROM meta_messages INDEXED BY meta_unseen
             WHERE customer=? AND route=value->>0 AND thread=value->>1
               AND seen<>1 AND stamp>? AND ${visible})`
        : "";
    const same = `WHERE customer=m.customer AND route=m.route AND thread=m.thread AND stamp>? AND ${visible}`;
    const recent = dense
      ? `SELECT m.id,m.route,m.thread,m.stamp,m.outgoing,m.status,1 AS rank,
          (SELECT COALESCE(SUM(1-seen),0) FROM meta_messages ${dense.indexed ? "INDEXED BY meta_unseen" : ""}
           ${same} AND seen<>1) AS unread,
          (SELECT MAX(stamp) FROM meta_messages ${same} AND outgoing=0) AS last_in
        FROM page CROSS JOIN meta_messages m ON m.rowid=(
          SELECT rowid FROM meta_messages WHERE customer=? AND route=page.r AND thread=page.t AND stamp>? AND ${visible}
          ORDER BY stamp DESC,rowid DESC LIMIT 1)`
      : `SELECT id,route,thread,stamp,outgoing,status,SUM(1-seen) OVER(PARTITION BY route,thread) AS unread,
        MAX(CASE WHEN outgoing=0 THEN stamp END) OVER(PARTITION BY route,thread) AS last_in,
        ROW_NUMBER() OVER(PARTITION BY route,thread ORDER BY stamp DESC,m.rowid DESC) AS rank
        ${messages(channel, join)} AND ${visible} ${filter}`;
    const rows = this.store.db
      .prepare(
        `
    WITH page AS (SELECT value->>0 AS r,value->>1 AS t FROM json_each(?) ${unseen}), recent AS ${dense ? "MATERIALIZED" : ""} (
      ${recent}
    ), directory AS (
      SELECT d.* ${directory(channel, join)} ${filter}
    ), summary AS (
      SELECT m.id, m.route, m.thread, MAX(m.stamp,COALESCE(d.stamp,0)) stamp,m.outgoing,m.status,m.unread,
      MAX(COALESCE(m.last_in,0),COALESCE(d.last_in,0)) last_in,d.thread AS history
      FROM recent m LEFT JOIN directory d ON d.route=m.route AND d.thread=m.thread WHERE m.rank=1
      UNION ALL
      SELECT NULL,d.route,d.thread,d.stamp,0,'history',0,d.last_in,d.thread FROM directory d
      WHERE NOT EXISTS (SELECT 1 FROM recent m WHERE m.route=d.route AND m.thread=d.thread)
    )
    SELECT * FROM summary WHERE (?=0 OR unread>0) ORDER BY stamp DESC,route,thread LIMIT ? OFFSET ?`,
      )
      .all(
        page ?? String(dense?.pairs ?? "[]"),
        ...(unseen ? [customer, now - expiry, +history] : []),
        ...(dense ? [now - expiry, +history, now - expiry, +history] : []),
        customer,
        ...(dense ? [] : [scope]),
        now - expiry,
        +history,
        ...directoryArgs(scope),
        +unreadOnly,
        limit + 1,
        page && !unreadOnly ? 0 : offset,
      );
    return {
      more: rows.length > limit,
      items: rows.slice(0, limit).map((row) => {
        const key = String(row.route);
        const data = row.history
          ? this.directory(customer, key, String(row.thread))
          : undefined;
        return {
          ...this.show(row, false, lang),
          ...(data && { label: displayLabel(data, lang), history: true }),
          ...(!row.id && {
            id: null,
            historyOnly: true,
            text: lang === "en" ? "Meta history" : "Historial de Meta",
          }),
          route: key,
          unread: Number(row.unread),
          until: row.last_in ? Number(row.last_in) + openWindow : 0,
        };
      }),
    };
  }
  message(
    customer: string,
    route: string,
    thread: string,
    messageId: string,
    history = false,
  ) {
    this.requireRoute(customer, route);
    const row = this.store.db
      .prepare(
        "SELECT * FROM meta_messages WHERE customer=? AND route=? AND thread=? AND id=? AND stamp>? AND (?=1 OR id NOT IN (SELECT id FROM meta_imports))",
      )
      .get(customer, route, thread, messageId, Date.now() - expiry, +history);
    if (!row) throw unavailable();
    return this.show(row);
  }
  conversation(
    customer: string,
    route: string,
    thread: string,
    offset: number,
    limit = 100,
    history = false,
    browser = false,
    lang: Locale = "es",
  ) {
    this.requireRoute(customer, route);
    const rows = this.store.db
      .prepare(
        "SELECT * FROM meta_messages WHERE customer=? AND route=? AND thread=? AND stamp>? AND (?=1 OR id NOT IN (SELECT id FROM meta_imports)) ORDER BY stamp DESC,rowid DESC LIMIT ? OFFSET ?",
      )
      .all(
        customer,
        route,
        thread,
        Date.now() - expiry,
        +history,
        limit + 1,
        offset,
      );
    return {
      more: rows.length > limit,
      items: rows
        .slice(0, limit)
        .map((r) => this.show(r, browser, lang))
        .reverse(),
    };
  }
  candidates(
    customer: string,
    routes: string[],
    thread: string | undefined,
    before: number,
    fromMe: boolean | undefined,
    history: boolean,
    position: { at: number; row: number } | undefined,
    limit: number,
  ) {
    for (const route of routes) this.requireRoute(customer, route);
    if (!routes.length) return [];
    // Give SQLite exact index prefixes and the tighter cursor bound before the original cutoff.
    const single = routes.length === 1;
    // For very wide scopes, merging one page per route can cost more than the full scan.
    const merge = !single && routes.length <= 64;
    const route = single
      ? "=?"
      : merge
        ? "=src.value"
        : "IN (SELECT value FROM json_each(?))";
    const page = `customer=? AND route ${route}
      AND stamp>? AND (stamp,rowid)<(?,?) AND stamp<? ${thread ? "AND thread=?" : ""}
      AND (?=-1 OR outgoing=?) AND (?=1 OR id NOT IN (SELECT id FROM meta_imports))
      ORDER BY stamp DESC,rowid DESC LIMIT ?`;
    const scope = single ? routes[0]! : JSON.stringify(routes);
    const rows = this.store.db
      .prepare(
        merge
          ? `SELECT m.rowid AS rid,m.* FROM (SELECT DISTINCT value FROM json_each(?)) src
             CROSS JOIN meta_messages m
             WHERE m.rowid IN (SELECT rowid FROM meta_messages WHERE ${page})
             ORDER BY m.stamp DESC,m.rowid DESC LIMIT ?`
          : `SELECT rowid AS rid,* FROM meta_messages WHERE ${page}`,
      )
      .all(
        ...(merge ? [scope, customer] : [customer, scope]),
        Date.now() - expiry,
        position?.at ?? before,
        position?.row ?? 0,
        before,
        ...(thread ? [thread] : []),
        fromMe === undefined ? -1 : +fromMe,
        +(fromMe ?? false),
        +history,
        limit,
        ...(merge ? [limit] : []),
      );
    return rows.map((row) => ({
      rid: Number(row.rid),
      at: Number(row.stamp),
      route: String(row.route),
      read: () => this.show(row),
    }));
  }
  attachment(
    customer: string,
    route: string,
    thread: string,
    messageId: string,
    index: number,
    history = false,
  ) {
    this.requireRoute(customer, route);
    const row = this.store.db
      .prepare(
        "SELECT 1 FROM meta_messages WHERE id=? AND customer=? AND route=? AND thread=? AND stamp>? AND (?=1 OR id NOT IN (SELECT id FROM meta_imports))",
      )
      .get(messageId, customer, route, thread, Date.now() - expiry, +history);
    const body = row && this.store.get<Body>("meta-body", route, messageId);
    const attachment = body?.attachments?.[index];
    if (!attachment) throw unavailable();
    return { attachment, remoteId: body?.remoteId };
  }
  seen(customer: string, route: string, thread: string, until: number) {
    this.requireRoute(customer, route);
    // SQLite otherwise prefers the full timeline, even when almost every row is read.
    const indexed = this.store.db
      .prepare(
        "SELECT 1 FROM sqlite_master WHERE type='index' AND name='meta_unseen'",
      )
      .get();
    this.store.db
      .prepare(
        `UPDATE meta_messages ${indexed ? "INDEXED BY meta_unseen" : ""} SET seen=1
         WHERE customer=? AND route=? AND thread=? AND stamp<=? AND seen<>1`,
      )
      .run(customer, route, thread, Math.min(Date.now(), until));
  }
  synchronizedThread(customer: string, route: string, peer: string) {
    this.requireRoute(customer, route);
    const thread = hash(route + ":" + peer);
    const last = this.store.db
      .prepare(
        "SELECT stamp FROM meta_messages WHERE customer=? AND route=? AND thread=? AND outgoing=0 AND stamp>? ORDER BY stamp DESC LIMIT 1",
      )
      .get(customer, route, thread, Date.now() - expiry);
    return last
      ? { thread, until: Number(last.stamp) + openWindow }
      : { thread: null, until: 0 };
  }
  private previousRequest(customer: string, requestId: string) {
    // A consolidated inbox keeps the original receipt IDs until they expire.
    // Never search another customer's rows or allow the alias to grant access.
    const previous = this.store.get<string>(
      "meta-request-alias",
      customer,
      "previous",
    );
    const key = hash(customer + ":out:" + requestId);
    const old = previous ? hash(previous + ":out:" + requestId) : key;
    const row = this.store.db
      .prepare(
        "SELECT * FROM meta_messages WHERE customer=? AND outgoing=1 AND id IN (?,?) ORDER BY id=? DESC LIMIT 1",
      )
      .get(customer, key, old, key);
    return { key, row };
  }
  replyStatus(
    customer: string,
    route: string,
    thread: string,
    requestId: string,
  ) {
    this.requireRoute(customer, route);
    const { row } = this.previousRequest(customer, requestId);
    if (
      !row ||
      row.route !== route ||
      row.thread !== thread ||
      Number(row.stamp) <= Date.now() - expiry
    )
      return null;
    return this.show(row);
  }
  async send(
    graph: MetaGraph,
    customer: string,
    route: string,
    thread: string,
    requestId: string,
    text: string,
    options: {
      media?: ParsedMedia;
      history?: boolean;
      verify?: () => void;
    } = {},
  ) {
    const bound = this.requireRoute(customer, route);
    const a = this.store.get<Asset>("meta-channel", customer, bound.key);
    const kind =
      a && assetRoutes(a).find((c) => routeKey(c.kind, c.id) === route)?.kind;
    if (!a || !kind || bound.archived) throw unavailable();
    const file = options.media;
    if (file) {
      if (
        kind === "instagram" &&
        file.kind === "document" &&
        file.mimeType !== "application/pdf"
      )
        throw new Error(
          "Instagram solo admite PDF como documento. No se envió el archivo.",
        );
      if (text && (kind !== "whatsapp" || file.kind === "audio"))
        throw new Error(
          "Este canal no admite texto junto al adjunto. Envía el archivo sin descripción.",
        );
    }
    const fingerprint = file
      ? "media2:" +
        createHash("sha256")
          .update(
            JSON.stringify([file.kind, file.fileName, file.mimeType, text]),
          )
          .update(file.bytes)
          .digest("hex")
      : undefined;
    const { db } = this.store,
      { key, row: prior } = this.previousRequest(customer, requestId);
    if (prior) {
      const previous = this.store.get<Body>(
        "meta-body",
        route,
        key === prior.id ? key : String(prior.id),
      );
      if (
        prior.route !== route ||
        prior.thread !== thread ||
        !previous ||
        (previous.fingerprint !== fingerprint &&
          !(
            file &&
            previous.fingerprint &&
            !previous.fingerprint.startsWith("media2:") &&
            previous.fingerprint ===
              hash(
                JSON.stringify([
                  file.kind,
                  file.fileName,
                  file.mimeType,
                  file.bytes.toString("base64"),
                  text,
                ]),
              )
          )) ||
        (!file && previous.text !== text)
      )
        throw new Error("Este envío ya se utilizó con otro mensaje.");
      return this.show(prior);
    }
    const offline = this.offline?.(customer, route);
    if (a.expires <= Date.now() || offline)
      throw metaOffline(a.expires <= Date.now() || offline === "relink");
    const last = db
      .prepare(
        "SELECT id,stamp FROM meta_messages WHERE customer=? AND route=? AND thread=? AND outgoing=0 AND (?=1 OR id NOT IN (SELECT id FROM meta_imports)) ORDER BY stamp DESC LIMIT 1",
      )
      .get(customer, route, thread, Number(!!options.history));
    const entry = options.history
      ? this.directory(customer, route, thread)
      : undefined;
    const historical = entry
      ? db
          .prepare(
            "SELECT last_in FROM meta_catalog WHERE customer=? AND route=? AND thread=? AND expires>?",
          )
          .get(customer, route, thread, Date.now())
      : undefined;
    const stamp = Math.max(
      Number(last?.stamp ?? 0),
      Number(historical?.last_in ?? 0),
    );
    if (!stamp) throw unavailable();
    if (stamp + openWindow <= Date.now())
      throw new Error(
        "La ventana de respuesta terminó. Espera otro mensaje de esta persona.",
      );
    const inbound = last
      ? this.store.get<Body>("meta-body", route, String(last.id))
      : entry;
    if (!inbound || hash(route + ":" + inbound.peer) !== thread)
      throw unavailable();
    const output: Body = {
      peer: inbound.peer,
      label: inbound.label,
      anonymous: inbound.anonymous,
      ...(!text && file && { placeholder: "media" }),
      text: text || (file ? mediaLabel(file.kind) : ""),
      fingerprint,
      ...(file && {
        attachments: [
          {
            kind: file.kind,
            mimeType: file.mimeType,
            fileName: file.fileName,
            size: file.bytes.length,
          },
        ],
      }),
    };
    const now = Date.now();
    this.store.transaction(() => {
      // Reserve exactly once, after deduplication and the reply window checks.
      this.reserveReply?.(customer, key);
      db.prepare(
        "INSERT INTO meta_messages VALUES(?,?,?,?,?,1,NULL,'sending',1)",
      ).run(key, customer, route, thread, now);
      this.store.put("meta-body", route, key, output, now + expiry);
    });
    let remote = "",
      submitted = false;
    try {
      if (file) {
        const uploaded = await graph.upload(a, kind, file);
        // Approval, installation and reply window must still be current after upload.
        options.verify?.();
        const current = this.requireRoute(customer, route);
        const latest = this.store.get<Asset>(
          "meta-channel",
          customer,
          bound.key,
        );
        if (
          current.key !== bound.key ||
          current.since !== bound.since ||
          current.generation !== bound.generation ||
          latest?.token !== a.token ||
          latest.expires <= Date.now() ||
          this.offline?.(customer, route) ||
          stamp + openWindow <= Date.now() ||
          (last && !this.store.get("meta-body", route, String(last.id))) ||
          (!last && !this.directory(customer, route, thread))
        )
          throw unavailable();
        if (kind === "whatsapp") output.attachments![0]!.cloudId = uploaded;
        submitted = true;
        remote = await graph.replyMedia(
          a,
          inbound.peer,
          key,
          file,
          uploaded,
          text,
        );
      } else {
        submitted = true;
        remote = await graph.reply(a, inbound.peer, text, key);
      }
    } catch (e) {
      const status =
        !submitted || (e instanceof GraphError && !e.uncertain)
          ? "failed"
          : "uncertain";
      this.settleReply?.(key, false);
      db.prepare(
        "UPDATE meta_messages SET status=? WHERE id=? AND status='sending'",
      ).run(status, key);
      this.failure?.(
        "send",
        status === "failed" ? "DeliveryRejected" : "DeliveryUnknown",
        e,
      );
      this.track?.({
        event: file ? "media" : "message",
        channel: kind,
        source: options.verify ? "agent" : "web",
        outcome: status === "failed" ? "rejected" : "uncertain",
        reason:
          submitted && status === "uncertain" ? "unknown_delivery" : "provider",
      });
      if (
        e instanceof GraphError &&
        e.code === 190 &&
        this.store.get<Asset>("meta-channel", customer, bound.key)?.token ===
          a.token
      )
        this.onExpired?.(customer, bound.key);
      if (!submitted)
        throw new Error(
          "No se envió el adjunto. Comprueba el acceso al canal, el formato y la ventana de respuesta. Consulta meta_message_status con el requestId antes de volver a intentarlo.",
        );
      if (e instanceof GraphError && status === "failed") throw e;
    }
    if (remote) this.settleReply?.(key, true);
    if (
      remote &&
      db
        .prepare(
          "SELECT 1 FROM meta_messages WHERE id=? AND customer=? AND route=?",
        )
        .get(key, customer, route)
    ) {
      this.store.put(
        "meta-body",
        route,
        key,
        { ...output, remoteId: remote },
        now + expiry,
      );
      this.track?.({
        event: file ? "media" : "message",
        channel: kind,
        source: options.verify ? "agent" : "web",
        outcome: "accepted",
        ...(file && { bytes: file.bytes.length, media: file.kind }),
      });
      const receipt = this.store.get<Status>(
        "meta-receipt",
        route,
        hash(remote),
      );
      this.progress(route, remote, receipt ?? "accepted", key);
      this.store.remove("meta-receipt", route, hash(remote));
    }
    const result = db
      .prepare("SELECT * FROM meta_messages WHERE customer=? AND id=?")
      .get(customer, key);
    if (!result) throw unavailable();
    return this.show(result);
  }
}
