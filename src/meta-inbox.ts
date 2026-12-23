import type { Failure } from "./diagnostics.js";
import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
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
  customer: string;
  key: string;
  since: number;
  generation?: string;
};
type Body = { peer: string; label: string; text: string };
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
const textOrNotice = (value: unknown) =>
  clean(value, 6000) || "Mensaje sin texto. Ábrelo en la aplicación de origen.";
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
  constructor(
    private store: Store,
    private failure?: Failure,
    private reserveReply?: (customer: string) => void,
  ) {
    store.db.exec(`
      CREATE TABLE IF NOT EXISTS meta_messages(
        id TEXT PRIMARY KEY, customer TEXT NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
        route TEXT NOT NULL, thread TEXT NOT NULL, stamp INTEGER NOT NULL, outgoing INTEGER NOT NULL,
        remote TEXT, status TEXT NOT NULL, seen INTEGER NOT NULL, UNIQUE(route, remote));
      CREATE INDEX IF NOT EXISTS meta_timeline ON meta_messages(customer,route,thread,stamp);
      CREATE INDEX IF NOT EXISTS meta_expiry ON meta_messages(stamp);
      CREATE UNIQUE INDEX IF NOT EXISTS meta_unique_route ON slots(id) WHERE kind='meta-route';
      CREATE UNIQUE INDEX IF NOT EXISTS meta_unique_asset ON slots(id) WHERE kind='meta-channel';
      UPDATE meta_messages SET status='uncertain' WHERE status='sending';`);
    this.purge();
  }
  purge() {
    const now = Date.now();
    this.store.db
      .prepare("DELETE FROM meta_messages WHERE stamp<=?")
      .run(now - expiry);
    this.store.db
      .prepare(
        `DELETE FROM slots WHERE expires>0 AND expires<=? AND kind IN
      ('meta-grant','meta-body','meta-operation','meta-confirmation','meta-receipt','meta-removal','meta-request-alias','browser-flow','auth-enroll','auth-link')`,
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
        since: old?.since ?? Date.now(),
        generation: old ? old.generation : randomUUID(),
      });
    }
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
      this.store.db
        .prepare("DELETE FROM meta_messages WHERE customer=? AND route=?")
        .run(customer, route);
    }
    return removed;
  }
  private receive(route: string, mid: string, stamp: number, body: Body) {
    const bound = this.linked(route);
    if (
      !bound ||
      !body.peer ||
      !mid ||
      !Number.isSafeInteger(stamp) ||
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
    if (stored.changes)
      this.store.put("meta-body", route, key, body, stamp + expiry);
  }
  private removeMessage(route: string, mid: string) {
    const key = hash(route + ":in:" + mid);
    this.store.db
      .prepare("DELETE FROM meta_messages WHERE id=? AND route=?")
      .run(key, route);
    this.store.remove("meta-body", route, key);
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
      db.prepare(
        "UPDATE meta_messages SET status=?,remote=? WHERE route=? AND id=?",
      ).run(status, remote, route, String(existing.id));
    }
  }
  private watermark(
    route: string,
    peer: string,
    stamp: number,
    status: "read" | "delivered",
  ) {
    if (!peer || !Number.isSafeInteger(stamp) || stamp > Date.now() + 60000)
      return;
    this.store.db
      .prepare(
        `UPDATE meta_messages SET status=? WHERE route=? AND thread=? AND outgoing=1 AND stamp<=?
      AND (status='accepted' OR (status='delivered' AND ?='read'))`,
      )
      .run(status, route, hash(route + ":" + peer), stamp, status);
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
          if (change?.field !== "messages") continue;
          const value = change.value,
            phone = id(value?.metadata?.phone_number_id);
          if (!phone || !id(entry.id)) continue;
          const route = routeKey("whatsapp", phone),
            bound = this.linked(route);
          if (
            !bound ||
            this.store.get<Asset>("meta-channel", bound.customer, bound.key)
              ?.parent !== entry.id
          )
            continue;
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
                label:
                  clean(contact?.profile?.name, 90) ||
                  "Contacto · " + peer.slice(-4),
                text: textOrNotice(text),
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
      const route = routeKey(kind, target);
      if (!this.linked(route)) continue;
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
              text: textOrNotice(m.text),
            });
        }
        for (const item of items(ev.delivery?.mids))
          this.progress(route, clean(item, 512), "delivered");
        if (ev.delivery?.watermark)
          this.watermark(
            route,
            peer,
            Number(ev.delivery.watermark),
            "delivered",
          );
        if (ev.read?.watermark)
          this.watermark(route, peer, Number(ev.read.watermark), "read");
        if (ev.read?.mid) this.progress(route, clean(ev.read.mid, 512), "read");
      }
    }
  }
  private show(row: Row) {
    const body = this.store.get<Body>(
      "meta-body",
      String(row.route),
      String(row.id),
    );
    return {
      id: row.id,
      thread: row.thread,
      at: Number(row.stamp),
      label: body?.label ?? "Contacto",
      text: body?.text ?? "Mensaje caducado",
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
  ) {
    const routes = Array.isArray(route) ? route : [route];
    for (const key of routes) this.requireRoute(customer, key);
    const rows = this.store.db
      .prepare(
        `SELECT * FROM (
      SELECT *, SUM(1-seen) OVER(PARTITION BY route,thread) AS unread,
      MAX(CASE WHEN outgoing=0 THEN stamp END) OVER(PARTITION BY route,thread) AS last_in,
      ROW_NUMBER() OVER(PARTITION BY route,thread ORDER BY stamp DESC,rowid DESC) AS rank
      FROM meta_messages WHERE customer=? AND route IN (SELECT value FROM json_each(?)) AND stamp>?
    ) WHERE rank=1 AND (?=0 OR unread>0) ORDER BY stamp DESC,thread LIMIT ? OFFSET ?`,
      )
      .all(
        customer,
        JSON.stringify(routes),
        Date.now() - expiry,
        Number(unreadOnly),
        limit + 1,
        offset,
      );
    return {
      more: rows.length > limit,
      items: rows.slice(0, limit).map((row) => ({
        ...this.show(row),
        route: String(row.route),
        unread: row.unread,
        until: row.last_in ? Number(row.last_in) + openWindow : 0,
      })),
    };
  }
  conversation(
    customer: string,
    route: string,
    thread: string,
    offset: number,
    limit = 100,
  ) {
    this.requireRoute(customer, route);
    const rows = this.store.db
      .prepare(
        `SELECT * FROM meta_messages WHERE customer=? AND route=? AND thread=? AND stamp>?
      ORDER BY stamp DESC,rowid DESC LIMIT ? OFFSET ?`,
      )
      .all(customer, route, thread, Date.now() - expiry, limit + 1, offset);
    return {
      more: rows.length > limit,
      items: rows
        .slice(0, limit)
        .map((r) => this.show(r))
        .reverse(),
    };
  }
  seen(customer: string, route: string, thread: string, until: number) {
    this.requireRoute(customer, route);
    this.store.db
      .prepare(
        "UPDATE meta_messages SET seen=1 WHERE customer=? AND route=? AND thread=? AND stamp<=?",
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
  ) {
    const bound = this.requireRoute(customer, route);
    const a = this.store.get<Asset>("meta-channel", customer, bound.key);
    if (!a || a.expires <= Date.now())
      throw new Error("Vuelve a conectar el canal para responder.");
    const { db } = this.store,
      { key, row: prior } = this.previousRequest(customer, requestId);
    if (prior) {
      if (
        prior.route !== route ||
        prior.thread !== thread ||
        this.show(prior).text !== text
      )
        throw new Error("Este envío ya se utilizó con otro mensaje.");
      return this.show(prior);
    }
    const last = db
      .prepare(
        `SELECT id,stamp FROM meta_messages WHERE customer=? AND route=? AND thread=? AND outgoing=0 ORDER BY stamp DESC LIMIT 1`,
      )
      .get(customer, route, thread);
    if (!last) throw unavailable();
    if (Number(last.stamp) + openWindow <= Date.now())
      throw new Error(
        "La ventana de respuesta terminó. Espera otro mensaje de esta persona.",
      );
    const inbound = this.store.get<Body>("meta-body", route, String(last.id));
    if (!inbound) throw unavailable();
    const now = Date.now();
    this.store.transaction(() => {
      // Reserve exactly once, after deduplication and the reply window checks.
      this.reserveReply?.(customer);
      db.prepare(
        "INSERT INTO meta_messages VALUES(?,?,?,?,?,1,NULL,'sending',1)",
      ).run(key, customer, route, thread, now);
      this.store.put(
        "meta-body",
        route,
        key,
        { ...inbound, text },
        now + expiry,
      );
    });
    let remote = "";
    try {
      remote = await graph.reply(a, inbound.peer, text, key);
    } catch (e) {
      const status =
        e instanceof GraphError && !e.uncertain ? "failed" : "uncertain";
      db.prepare(
        "UPDATE meta_messages SET status=? WHERE id=? AND status='sending'",
      ).run(status, key);
      this.failure?.(
        "send",
        status === "failed" ? "DeliveryRejected" : "DeliveryUnknown",
        e,
      );
      if (e instanceof GraphError && status === "failed") throw e;
    }
    if (remote) {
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
