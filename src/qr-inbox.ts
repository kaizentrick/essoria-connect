import { createHmac } from "node:crypto";
import type { Request, Response } from "express";
import { z } from "zod";
import { requestLocale } from "./identity.js";
import type { Locale } from "./locale.js";
import type { Portal } from "./portal.js";
import type { StoredMessage } from "./store.js";
import { ConnectionError } from "./connections.js";
import { mediaLabel, MediaLimitError } from "./media.js";
import {
  ChatUnavailable,
  qrAttachment,
  SendConflict,
  SendUncertain,
} from "./sessions.js";

type Route = (
  method: "post" | "get",
  path: string,
  fn: (req: Request, res: Response) => unknown,
) => void;
const ref = z.string().regex(/^[a-z0-9]{1,11}_[\w-]{43}$/);
const paging = z.strictObject({
  route: z.uuid(),
  offset: z.coerce.number().int().min(0).max(100000).default(0),
});
const threads = paging.extend({ q: z.string().trim().max(100).default("") });
const messages = paging.extend({ thread: ref });
const reply = z.strictObject({
  route: z.uuid(),
  thread: ref,
  requestId: z.uuid().toLowerCase(),
  text: z.string().trim().min(1).max(1000),
});
const media = z.strictObject({
  route: z.uuid(),
  thread: ref,
  messageId: ref,
  index: z.literal("0").optional(),
});
const status: Record<string, string> = {
  PENDING: "sending",
  ERROR: "failed",
  SERVER_ACK: "accepted",
  DELIVERY_ACK: "delivered",
  READ: "read",
  PLAYED: "read",
};
const destination =
  /^(?:\d{7,16}@s\.whatsapp\.net|\d+@lid|\d+(?:-\d+)?@g\.us)$/;
const row = (key: string) => parseInt(key.split("_")[0]!, 36);
class InboxProblem extends Error {}
const problem = (status: number, message: string) =>
  Object.assign(new InboxProblem(message), { status });
const missing = () =>
  problem(404, "Conversación no disponible. Actualiza la bandeja.");
function detail(m: StoredMessage, lang: Locale) {
  const { viewOnce, attachment } = qrAttachment(m);
  if (viewOnce)
    return {
      text: lang === "en" ? "View-once message" : "Mensaje de una sola vista",
    };
  return {
    text:
      (typeof m.text === "string" && m.text) ||
      (attachment
        ? mediaLabel(attachment.kind, lang)
        : lang === "en"
          ? "Open WhatsApp to view this message."
          : "Abre WhatsApp para ver este mensaje."),
    ...(attachment && { attachments: [attachment] }),
  };
}
function fail(e: unknown, sending: boolean): never {
  if (e instanceof ConnectionError) {
    const message =
      e.code === "RELINK_REQUIRED"
        ? "Vuelve a vincular el teléfono en Instancias."
        : e.code === "RECONNECTING"
          ? "WhatsApp se está reconectando. Espera unos segundos e inténtalo de nuevo."
          : e.message;
    throw problem(409, (sending ? "No se envió el mensaje. " : "") + message);
  }
  if (e instanceof SendConflict)
    throw problem(409, "Esta solicitud ya se usó para otro mensaje.");
  if (e instanceof ChatUnavailable) throw problem(409, e.message);
  if (e instanceof MediaLimitError) throw problem(413, e.message);
  if (e instanceof InboxProblem) throw e;
  if (e instanceof Error && "status" in e) {
    if (e.status === 401)
      throw problem(401, "Tu sesión terminó. Inicia sesión de nuevo.");
    if (e.status === 429 && "code" in e && e.code === "message_limit")
      throw problem(429, e.message);
    if (e.status === 429)
      throw problem(
        429,
        "Alcanzaste el límite de frecuencia. Espera antes de volver a intentarlo.",
      );
  }
  throw problem(
    502,
    sending
      ? "No se pudo enviar la respuesta. Comprueba el chat en WhatsApp."
      : "No se pudo descargar el archivo. Comprueba si sigue disponible en WhatsApp.",
  );
}

export function qrInbox(portal: Portal, route: Route) {
  const { store, sessions } = portal;
  const findPhone = store.db.prepare(
    "SELECT alias FROM qr_aliases WHERE account=? AND canonical=? LIMIT 1",
  );
  const sign = (...values: unknown[]) =>
    createHmac("sha256", portal.config.masterKey)
      .update(JSON.stringify(["qr-inbox-v1", ...values]))
      .digest("base64url");
  function access(
    user: ReturnType<Portal["user"]>,
    route: string,
    history = false,
  ) {
    if (user.owner_access === 1) {
      if (!portal.ownsNumber(user, route)) throw missing();
    } else {
      const index = portal.numberIds(user).indexOf(route);
      if (index < 0) throw missing();
      const limit = portal.numberLimit(user);
      const archived =
        portal.usesMessages(user) && portal.credits!.grace(user.id)?.converted;
      if (
        limit !== null &&
        (limit === 0 ||
          (archived
            ? !history && !portal.includedQr(user, route)
            : index >= limit))
      )
        throw problem(
          403,
          "Revisa el acceso y la cantidad de números de tu plan en Mi cuenta.",
        );
    }
    const [account] = store.accounts([route]);
    if (!account) throw missing();
    // The row only locates a candidate. Verify its identity, owner, number and
    // pairing generation before use, including after deletion or row reuse.
    const key = (rid: number, ...identity: unknown[]) =>
      rid.toString(36) +
      "_" +
      sign(user.id, route, account.epoch, rid, ...identity);
    const chat = (thread: string) => {
      const rid = row(thread);
      const item = store.db
        .prepare("SELECT jid FROM qr_chats WHERE account=? AND rowid=?")
        .get(route, rid);
      if (!item || key(rid, item.jid) !== thread) throw missing();
      return String(item.jid);
    };
    return { account, owner: user.id, key, chat };
  }
  route("get", "/api/app/qr/threads", (req, res) => {
    const lang = requestLocale(req);
    const user = portal.user(req);
    const { route, offset, q } = threads.parse(req.query);
    const { account, key, owner } = access(user, route, true);
    portal.count("qr:threads:" + owner, 120, 60000);
    const list = store.searchChats([route], 51, offset, q, false, true);
    const items = list.slice(0, 50).map((c) => {
      const m = store.inboxMessages(route, c.jid, 1)[0]!;
      const thread = key(c.rid!, c.jid);
      const phone = c.jid.endsWith("@s.whatsapp.net")
        ? c.jid
        : c.jid.endsWith("@lid") && findPhone.get(route, c.jid)?.alias;
      const fallback = phone
        ? "+" + String(phone).split("@")[0]
        : (c.kind === "group"
            ? lang === "en"
              ? "Group"
              : "Grupo"
            : lang === "en"
              ? "Contact"
              : "Contacto") +
          " · " +
          thread.slice(-5);
      return {
        thread,
        label:
          (c.name && !destination.test(c.name)
            ? c.name.trim().slice(0, 150)
            : "") || fallback,
        at: m.timestamp * 1000,
        text: detail(m, lang).text.slice(0, 120),
        outgoing: m.fromMe,
        unread: c.unread,
        kind: c.kind,
        canReply: account.state === "open" && destination.test(c.jid),
      };
    });
    res.json({
      items,
      more: list.length > 50,
      state: account.state,
      sync: sessions.historySummary(route),
    });
  });
  route("get", "/api/app/qr/messages", (req, res) => {
    const lang = requestLocale(req);
    const user = portal.user(req);
    const { route, thread, offset } = messages.parse(req.query);
    const { account, key, owner, chat } = access(user, route, true);
    portal.count("qr:messages:" + owner, 120, 60000);
    const jid = chat(thread);
    const list = store.inboxMessages(route, jid, 101, offset);
    const items = list
      .slice(0, 100)
      .reverse()
      .map((m) => ({
        id: key(m.rid, jid, m.id, m.fromMe),
        at: m.timestamp * 1000,
        outgoing: m.fromMe,
        status: m.fromMe ? (status[m.status] ?? "sending") : "received",
        ...detail(m, lang),
      }));
    res.json({
      items,
      more: list.length > 100,
      state: account.state,
      canReply:
        !!items.length && account.state === "open" && destination.test(jid),
    });
  });
  route("post", "/api/app/qr/reply", async (req, res) => {
    const user = portal.user(req);
    const { route, thread, text, requestId } = reply.parse(req.body);
    const { owner, chat } = access(user, route);
    const jid = chat(thread);
    portal.count("qr:reply:" + owner, 20, 60000);
    const verify = () => {
      if (
        access(portal.user(req), route).chat(thread) !== jid ||
        !destination.test(jid) ||
        !store.inboxMessages(route, jid, 1).length
      )
        throw missing();
    };
    verify();
    // One browser action cannot be replayed from a different company number.
    const id = "web:" + sign(owner, requestId);
    if (
      store.db
        .prepare(
          // Without the hint SQLite scans all outbox IDs in the account-first primary key.
          "SELECT 1 FROM slots INDEXED BY slot_lookup WHERE kind='outbox' AND id=? AND account<>? LIMIT 1",
        )
        .get(id, route)
    )
      throw problem(409, "Esta solicitud ya se usó en otra instancia.");
    try {
      await sessions.send(route, jid, id, { text }, verify, "web");
      res.json({ status: "accepted" });
    } catch (e) {
      if (e instanceof SendUncertain) return res.json({ status: "uncertain" });
      fail(e, true);
    }
  });
  route("get", "/api/app/qr/media", async (req, res) => {
    const user = portal.user(req);
    const { route, thread, messageId } = media.parse(req.query);
    const { owner, chat, key } = access(user, route);
    const jid = chat(thread);
    portal.count("qr:download:" + owner, 50, 60000);
    const rid = row(messageId);
    const item = store.db
      .prepare(
        "SELECT id,from_me FROM qr_messages WHERE account=? AND target=? AND rowid=?",
      )
      .get(route, jid, rid);
    if (!item || key(rid, jid, item.id, !!item.from_me) !== messageId)
      throw missing();
    if (portal.meta.reserveMedia?.(req, res) === false) return;
    const verify = () => {
      if (access(portal.user(req), route).chat(thread) !== jid) throw missing();
    };
    try {
      const file = await sessions.media(
        route,
        String(item.id),
        jid,
        false,
        verify,
        { fromMe: !!item.from_me },
      );
      verify();
      res
        .set({
          "Content-Type": file.mimeType,
          "Cache-Control": "private, no-store",
          "Cross-Origin-Resource-Policy": "same-origin",
          "X-Content-Type-Options": "nosniff",
          "Content-Security-Policy": "default-src 'none'; sandbox",
          "Content-Disposition":
            "attachment; filename*=UTF-8''" +
            encodeURIComponent(
              (file.fileName || "attachment").replace(/[\uD800-\uDFFF]/gu, ""),
            ).replaceAll("'", "%27"),
        })
        .send(file.bytes);
    } catch (e) {
      fail(e, false);
    }
  });
}
