import express, { type Request, type Response } from "express";
import { z } from "zod";
import type { Portal } from "./portal.js";
import type { Principal } from "./access.js";
import { hash } from "./store.js";
import { translator, pagePath } from "./locale.js";
import { languageSwitch, themeStyle } from "./theme.js";
import {
  beginFlow,
  cookie,
  documentLocale,
  requestLocale,
  finishFlow,
  opaque,
} from "./identity.js";
import { MetaInbox, matches, signedUser, validHook } from "./meta-inbox.js";
import { MetaSync } from "./meta-sync.js";
import { metaOffline } from "./connections.js";
import {
  parseUpload,
  MediaLimitError,
  type Upload,
  type Attachment,
  type ParsedMedia,
} from "./media.js";
import { MetaHistory, type HistoryContext } from "./meta-history.js";
import {
  assetDisplay,
  assetKey,
  graphId,
  MetaGraph,
  GraphError,
  type Asset,
  type Flow,
  type Kind,
  type MetaConfig,
} from "./meta-graph.js";

type Route = (
  method: "post" | "get",
  path: string,
  fn: (req: Request, res: Response) => unknown,
) => void;
type Intent = { session: string; flow: Flow; created: number };
type Pending = {
  session: string;
  assets: Asset[];
  created: number;
  flow: Flow;
};
const key = z.string().regex(/^[a-f0-9]{64}$/);
const code = z.string().min(1).max(8192);
const selection = z.object({ key }).strict();
const paging = z.object({
  route: key,
  offset: z.coerce.number().int().min(0).max(100000).default(0),
});
const missing = () =>
  new Error(
    "No se encontró el canal o se venció la autorización. Conéctalo de nuevo.",
  );
const noAccess = () =>
  Object.assign(
    new Error("Este canal requiere una cuenta de pruebas autorizada."),
    { status: 403 },
  );
const keyForSession = (req: Request) =>
  hash(cookie(req, "essoria_session") ?? "");
const accountPath = "/app/canales";
const summary = (e: unknown) => {
  if (e instanceof GraphError) {
    console.warn("Essoria Meta Graph", e.code, e.subcode ?? 0);
    return e.code === 190
      ? "caducado"
      : e.code === 10 || e.code === 200
        ? "permisos"
        : "proveedor";
  }
  return "sesion";
};
const group = (a: Asset) => hash(a.kind + ":" + a.parent);
// A Page is its own subscription group. WhatsApp numbers can share a parent.
const standalonePage = (a: Asset) => a.kind === "pages" && a.parent === a.id;
const day = 86400000;
export class Meta {
  reserveMedia?: (req: Request, res: Response) => boolean;
  private readonly inbox: MetaInbox;
  readonly history: MetaHistory;
  readonly sync: MetaSync;
  private readonly graph?: MetaGraph;
  private timer?: NodeJS.Timeout;
  private busy = new Set<string>();
  private replies = new Set<Promise<unknown>>();
  private stopped = false;
  constructor(
    private portal: Portal,
    private config: MetaConfig | undefined,
    route: Route,
  ) {
    this.inbox = new MetaInbox(
      this.store,
      portal.options.diagnostics?.failure,
      (customer, key) => {
        const user = this.store.db
          .prepare("SELECT * FROM customers WHERE id=?")
          .get(customer);
        if (
          !user ||
          !this.allowed({ email: String(user.email) }) ||
          !this.active(user)
        )
          throw noAccess();
        // The time-limited Meta review pass is inbox-only and never a paid plan.
        this.portal.reserveReply(user, key);
      },
      portal.credits && ((key, ok) => portal.credits!.settle(key, ok)),
    );
    if (config) this.graph = new MetaGraph(config, portal.config.publicUrl);
    this.sync = new MetaSync(
      this.store,
      this.inbox,
      this.graph,
      portal.connections,
      (customer) => {
        const row = this.store.db
          .prepare("SELECT * FROM customers WHERE id=?")
          .get(customer);
        return (
          !!row &&
          this.allowed({ email: String(row.email) }) &&
          this.active(row)
        );
      },
      portal.options.diagnostics,
    );
    this.inbox.track = portal.options.diagnostics?.track;
    this.inbox.onExpired = (customer, key) => this.sync.expired(customer, key);
    this.inbox.offline = (customer, route) =>
      this.sync.offline(customer, route);
    this.history = new MetaHistory(
      (p, channel) => {
        const ctx = this.agentInbox(p);
        const selected = ctx.find(channel);
        if (
          !p.tokenHash ||
          !this.graph ||
          !ctx.canReadHistory ||
          selected.kind === "whatsapp"
        )
          throw missing();
        return {
          grant: p.tokenHash,
          customer: ctx.customer,
          channel,
          kind: selected.kind,
          route: selected.route,
          canReply: ctx.canReply,
          graph: this.graph,
          asset: this.asset(ctx.customer, selected.key),
        };
      },
      this.inbox,
      (customer) => this.portal.count("meta:history:" + customer, 60, 60000),
    );
    this.callbacks();
    this.api(route);
    // An index build that runs out of space can roll back a caller's transaction.
    if (config && !this.store.db.isTransaction) {
      try {
        this.store.db.exec(
          "CREATE INDEX IF NOT EXISTS meta_unseen ON meta_messages(thread,stamp) WHERE seen<>1",
        );
      } catch (error) {
        const sqlite = error as { code?: string; errcode?: number };
        if (sqlite?.code !== "ERR_SQLITE_ERROR" || sqlite.errcode !== 13)
          throw error;
        console.warn(
          "Essoria: insufficient space for unread index, retrying on next open",
        );
      }
    }
  }
  private get store() {
    return this.portal.store;
  }
  start() {
    this.sync.start();
    this.timer = setInterval(() => this.inbox.purge(), 30 * 60000);
    this.timer.unref();
  }
  async stop() {
    this.stopped = true;
    clearInterval(this.timer);
    this.history.close();
    this.sync.stop();
    await Promise.allSettled(this.replies);
  }
  private async send(...args: Parameters<MetaInbox["send"]>) {
    if (this.stopped) throw new Error("El servicio se está cerrando.");
    const pending = this.inbox.send(...args);
    this.replies.add(pending);
    try {
      return await pending;
    } finally {
      this.replies.delete(pending);
    }
  }
  allowed(u: { email: string }) {
    return (
      !!this.config &&
      (this.config.access === "public" ||
        (this.config.access === "review" &&
          this.config.reviewers.includes(u.email)))
    );
  }
  // A review pass changes only the duration of inbox access for one verified
  // mailbox. Authentication, app mode and asset authorization still apply.
  private active(user: Record<string, unknown>) {
    const pass = this.config?.reviewPass;
    return (
      this.portal.entitled(user) ||
      !!(
        pass &&
        this.portal.accounts.outbox.enabled &&
        pass.email === user.email &&
        pass.through > Date.now()
      )
    );
  }
  private authorize(req: Request) {
    const u = this.portal.user(req);
    if (!this.graph || !this.allowed(u)) throw noAccess();
    if (!this.active(u))
      throw new Error(
        "Tu periodo de acceso terminó. Puedes retirar los canales que conectaste.",
      );
    return { u, graph: this.graph };
  }
  private validate(intent: Intent) {
    const user = this.store.db
      .prepare(
        "SELECT c.* FROM web_sessions s JOIN customers c ON s.user_id=c.id WHERE s.id=? AND s.expires>?",
      )
      .get(intent.session, Date.now());
    if (
      !user ||
      !this.allowed({ email: String(user.email) }) ||
      !this.active(user)
    )
      throw noAccess();
    return String(user.id);
  }
  private asset(customer: string, id: string) {
    const a = this.store.get<Asset>("meta-channel", customer, id);
    if (!a || assetKey(a) !== id) throw missing();
    return a;
  }
  alertLabel(customer: string, key: string) {
    const asset = this.store.get<Asset>("meta-channel", customer, key);
    if (!asset) return;
    const { channels } = assetDisplay(asset);
    return this.sync.profile(channels[0]!.key)?.name || asset.name;
  }
  hasCloud(customer: string) {
    return this.channels(customer).some(
      (a) => a.kind === "whatsapp" && !!a.token,
    );
  }
  connectedRoutes(customer: string) {
    return this.channels(customer)
      .filter((a) => a.token)
      .flatMap((a) => this.sync.display(customer, a, false).channels)
      .filter((c) => !c.archived);
  }
  // A Page may supply two separate inboxes, and a WhatsApp subscription
  // can serve several phones. Never unsubscribe a group still in use.
  retainRoutes(customer: string, keep: Record<Kind, string | null>) {
    const detach = new Map<string, Asset>();
    const live = new Set<string>();
    const removed: string[] = [];
    for (const asset of this.channels(customer)) {
      if (!asset.token) continue;
      const { key, channels } = assetDisplay(asset);
      const extra = channels.filter(
        (c) => !c.archived && keep[c.kind] !== c.key,
      );
      const retained = channels.some(
        (c) => !c.archived && keep[c.kind] === c.key,
      );
      if (retained) live.add(group(asset));
      if (!extra.length) continue;
      if (this.busy.has(group(asset))) throw new Error("Conexión en curso");
      for (const c of extra) removed.push(this.inbox.archive(customer, c.key));
      const archived = [...(asset.archived ?? []), ...extra.map((c) => c.kind)];
      this.store.put("meta-channel", customer, key, {
        ...asset,
        archived,
        ...(!retained && { token: "", expires: 0 }),
      });
      if (!retained) {
        this.sync.forget(customer, key);
        this.store.clear("meta-operation", key);
        detach.set(group(asset), asset);
      }
    }
    if (removed.length) {
      this.history.forget(removed);
      this.portal.access.removeChannels(customer, removed);
      this.store.clear("meta-grant", customer);
    }
    return async () => {
      await Promise.all(
        [...detach].map(async ([name, asset]) => {
          if (live.has(name) || !this.graph) return;
          try {
            await this.locked(name, () => this.graph!.unsubscribe(asset));
          } catch (error) {
            this.portal.options.diagnostics?.failure(
              "integration",
              "Provider",
              error,
            );
          }
        }),
      );
    };
  }
  private channels(customer: string, only?: string | Set<string>): Asset[] {
    const db = this.store.db;
    const sql = "SELECT id FROM slots WHERE kind='meta-channel' AND account=?";
    let rows =
      typeof only === "string"
        ? db.prepare(sql + " AND id=?").all(customer, only)
        : db.prepare(sql + " ORDER BY updated DESC").all(customer);
    // Filter after ordering to preserve the full query’s tie order.
    if (only instanceof Set) rows = rows.filter((r) => only.has(String(r.id)));
    return rows.map((o) => this.asset(customer, String(o.id)));
  }
  // The temporary review pass authorizes the web inbox only. Agent consent
  // must also be bound to a live, installed channel and a current entitlement.
  agentChannels(user: any, only?: string | Set<string>) {
    if (
      !user ||
      !this.graph ||
      !this.allowed(user) ||
      !this.portal.entitled(user)
    )
      return [];
    return this.channels(user.id, only).flatMap((asset) => {
      if (
        asset.expires <= Date.now() ||
        (asset.kind === "whatsapp" &&
          asset.status &&
          !["CONNECTED", "REGISTERED"].includes(asset.status))
      )
        return [];
      const { key, channels } = this.sync.display(user.id, asset, false);
      return channels
        .filter((c) => !c.archived)
        .flatMap(({ kind, name, key: route, connection, handle }) => {
          const id = this.inbox.channelId(user.id, key, route);
          const historyAvailable =
            kind !== "whatsapp" ||
            !!this.sync.profile(route)?.coexistence ||
            !!this.store.get("meta-sync", route, "phone");
          return id
            ? [
                {
                  id,
                  kind,
                  name,
                  route,
                  key,
                  connection,
                  handle,
                  historyAvailable,
                },
              ]
            : [];
        });
    });
  }
  // A channel ID includes the customer, asset key and generation. Remember
  // only where to look. Recheck the installation and permissions on every read.
  private lastAsset?: { ids: string[]; key: string };
  private lastGroup?: { ids: string[]; key: Set<string> };
  selected(p: Principal) {
    if (
      !p.customerId ||
      !p.metaIds?.length ||
      !p.permissions.includes("meta:read")
    )
      return [];
    const user = this.store.db
      .prepare("SELECT * FROM customers WHERE id=?")
      .get(p.customerId);
    const keys = new Set(p.metaIds);
    const only = [this.lastAsset, this.lastGroup].find(
      (hint) =>
        hint?.ids.length === keys.size && hint.ids.every((id) => keys.has(id)),
    )?.key;
    const selected = this.agentChannels(user, only).filter((c) =>
      keys.has(c.id),
    );
    if (!only && keys.size <= 4 && selected.length === keys.size) {
      const assets = new Set(selected.map((c) => c.key));
      if (assets.size === 1)
        this.lastAsset = { ids: [...keys], key: selected[0]!.key };
      else this.lastGroup = { ids: [...keys], key: assets };
    }
    return selected;
  }
  private installed(customer: string, route: string, localRead = false) {
    const link = this.store.get<{ key: string; customer: string }>(
      "meta-route",
      "",
      route,
    );
    if (!link || link.customer !== customer) throw missing();
    const asset = this.asset(customer, link.key);
    const channel = assetDisplay(asset).channels.find((c) => c.key === route);
    const id = this.inbox.channelId(customer, link.key, route);
    if (!channel || !id || (channel.archived && !localRead)) throw missing();
    return { kind: channel.kind, asset, channel: id };
  }
  private webHistory(req: Request, route: string): HistoryContext {
    const { u, graph } = this.authorize(req);
    const { asset, channel, kind } = this.installed(u.id, route);
    if (kind === "whatsapp" || asset.expires <= Date.now()) throw missing();
    return {
      customer: u.id,
      grant: "web:" + keyForSession(req),
      channel,
      kind,
      route,
      canReply: true,
      asset,
      graph,
    };
  }
  private async download(
    customer: string,
    route: string,
    index: number,
    resolve: () => { attachment: Attachment; remoteId?: string },
    source: "agent" | "web",
  ) {
    const { asset, channel, kind } = this.installed(customer, route);
    const link = resolve(),
      graph = this.graph;
    if (!graph || asset.expires <= Date.now()) throw metaOffline(true);
    const verify = () => {
      const latest = this.installed(customer, route);
      if (
        latest.channel !== channel ||
        latest.asset.token !== asset.token ||
        latest.asset.expires <= Date.now()
      )
        throw missing();
      resolve();
    };
    const max = this.portal.config.maxMediaBytes;
    let media = link.attachment;
    const refresh = async () => {
      if (!link.remoteId || asset.kind !== "pages")
        throw new Error("Este archivo ya no está disponible en Meta.");
      const files = await graph.messageAttachments(asset, link.remoteId);
      verify();
      if (files[index]?.kind !== media.kind) throw missing();
      return files[index]!;
    };
    let file;
    try {
      if (!media.url && !media.cloudId) media = await refresh();
      try {
        file = await graph.download(asset, media, max);
      } catch (e) {
        if (
          !link.attachment.url ||
          !link.remoteId ||
          asset.kind !== "pages" ||
          e instanceof GraphError ||
          e instanceof MediaLimitError
        )
          throw e;
        media = await refresh();
        file = await graph.download(asset, media, max);
      }
    } catch (e) {
      this.portal.options.diagnostics?.track({
        event: "media",
        outcome: e instanceof MediaLimitError ? "rejected" : "error",
        channel: kind,
        source,
        media: media.kind,
        reason: e instanceof MediaLimitError ? "size" : "provider",
      });
      if (e instanceof GraphError && e.code === 190) {
        verify();
        this.sync.expired(customer, assetKey(asset));
      }
      throw e;
    }
    verify();
    this.portal.options.diagnostics?.track({
      event: "media",
      channel: kind,
      outcome: "received",
      source,
      media: media.kind,
      bytes: file.bytes.length,
    });
    return {
      ...file,
      mediaType: media.kind,
      fileName: media.fileName ?? link.attachment.fileName,
    };
  }
  async agentFile(
    p: Principal,
    channel: string,
    source: {
      messageId: string;
      thread?: string;
      historyThread?: string;
      index?: number;
    },
  ) {
    const { customer, find } = this.agentInbox(p),
      { route } = find(channel);
    const index = source.index ?? 0;
    this.portal.count("meta:download:" + customer, 50, 60000);
    const resolve = () => {
      const ctx = this.agentInbox(p);
      if (ctx.customer !== customer || ctx.find(channel).route !== route)
        throw missing();
      if (source.historyThread)
        return {
          attachment: this.history.agentAttachment(
            p,
            channel,
            source.historyThread,
            source.messageId,
            index,
          ),
        };
      if (!source.thread) throw missing();
      return this.inbox.attachment(
        customer,
        route,
        source.thread,
        source.messageId,
        index,
        ctx.canReadHistory,
      );
    };
    return this.download(customer, route, index, resolve, "agent");
  }
  async mediaForReply(
    p: Principal,
    channel: string,
    input: Partial<Upload> & {
      source?: {
        messageId: string;
        thread?: string;
        historyThread?: string;
        index?: number;
      };
    },
  ): Promise<ParsedMedia> {
    const ctx = this.agentInbox(p);
    if (!ctx.canReply) throw missing();
    ctx.find(channel);
    if (!input.source)
      return parseUpload(input as Upload, this.portal.config.maxMediaBytes);
    const result = await this.agentFile(p, channel, input.source);
    return {
      bytes: result.bytes,
      kind: result.mediaType,
      mimeType: result.mimeType,
      fileName: result.fileName ?? "attachment",
    };
  }
  agentInbox(p: Principal) {
    const current = this.portal.access.resolve(p);
    const grant = p.tokenHash && this.store.get("access-key", "", p.tokenHash);
    if (
      !this.graph ||
      !current?.customerId ||
      !grant ||
      grant.pendingOAuth ||
      !grant.connection
    )
      throw missing();
    const channels = this.selected(current);
    const customer = current.customerId;
    if (!channels.length) throw missing();
    const find = (channel: string) => {
      const result = channels.find((c) => c.id === channel);
      if (!result) {
        // Explain an expired installation only to the agent that had access
        // to this exact generation. Disconnected or unknown IDs stay private.
        if (current.metaIds?.includes(channel)) {
          for (const asset of this.channels(customer)) {
            const key = assetKey(asset);
            if (
              assetDisplay(asset).channels.some(
                ({ key: route }) =>
                  this.inbox.channelId(customer, key, route) === channel,
              )
            ) {
              if (asset.expires <= Date.now()) throw metaOffline(true);
              if (
                asset.kind === "whatsapp" &&
                asset.status &&
                !["CONNECTED", "REGISTERED"].includes(asset.status)
              )
                throw metaOffline(false);
            }
          }
        }
        throw missing();
      }
      return result;
    };
    const canReply = current.permissions.includes("meta:reply");
    const canReadHistory = current.permissions.includes("meta:history");
    const referenced = new Set<string>();
    return {
      channels,
      find,
      customer,
      inbox: this.inbox,
      canReply,
      canReadHistory,
      // One synchronous page may contain many references to the same installation.
      historyReference: (channel: string, thread: string) => {
        const { kind, route } = find(channel);
        if (!p.tokenHash || !canReadHistory || kind === "whatsapp")
          throw missing();
        referenced.add(channel);
        return this.history.reference(
          { grant: p.tokenHash, channel, customer, route },
          thread,
        );
      },
      verifyHistory: () => {
        if (!referenced.size) return;
        const fresh = this.agentInbox(p);
        if (!fresh.canReadHistory || fresh.customer !== customer)
          throw missing();
        for (const channel of referenced) fresh.find(channel);
      },
      reply: async (
        channel: string,
        thread: string,
        requestId: string,
        text: string,
        media?: ParsedMedia,
      ) => {
        if (!canReply) throw missing();
        const { route } = find(channel);
        this.portal.count("meta:send:" + customer, 30, 60000);
        return this.send(
          this.graph!,
          customer,
          route,
          thread,
          requestId,
          text,
          {
            media,
            history: current.permissions.includes("meta:history"),
            verify: () => {
              const fresh = this.agentInbox(p);
              if (
                !fresh.canReply ||
                fresh.find(channel).route !== route ||
                (current.permissions.includes("meta:history") &&
                  !fresh.canReadHistory)
              )
                throw missing();
            },
          },
        );
      },
    };
  }
  // Only installed WhatsApp assets, never pending grants or provider credentials.
  operatorPhones(customer: string) {
    return this.channels(customer)
      .filter((a) => a.kind === "whatsapp" && !!a.token)
      .map((a) => ({
        name: a.name,
        state:
          a.expires <= Date.now()
            ? "expired"
            : a.status === "PENDING"
              ? "pending"
              : a.status === "CONNECTED"
                ? "connected"
                : "unconfirmed",
      }));
  }
  private all<T>(kind: string, id?: string) {
    const db = this.store.db;
    const rows =
      id === undefined
        ? db.prepare("SELECT account,id FROM slots WHERE kind=?").all(kind)
        : db
            .prepare("SELECT account,id FROM slots WHERE kind=? AND id=?")
            .all(kind, id);
    return rows.map((r) => {
      const customer = String(r.account),
        key = String(r.id);
      return { customer, key, value: this.store.get<T>(kind, customer, key) };
    });
  }
  private async locked<T>(name: string, fn: () => Promise<T>) {
    if (this.busy.has(name))
      throw new Error("Ya hay una operación en curso para esta conexión.");
    this.busy.add(name);
    try {
      return await fn();
    } finally {
      this.busy.delete(name);
    }
  }
  private async fetchGrant(
    intent: Intent,
    raw: string,
    waba?: string,
    phone?: string,
  ) {
    const us = this.validate(intent);
    const assets = await this.graph!.discover(intent.flow, raw, waba, phone);
    if (!assets.length) return false;
    if (assets.length > 100)
      throw new Error("Selecciona menos activos comerciales en Meta.");
    if (this.validate(intent) !== us) throw missing();
    const actor = assets[0]!.actor;
    if (
      (this.store.get<number>("meta-removal", "", hash(actor)) ?? 0) >=
      intent.created
    )
      throw missing();
    this.store.put(
      "meta-grant",
      us,
      intent.session,
      { assets, ...intent },
      Date.now() + 10 * 60000,
    );
    return true;
  }
  private async connect(req: Request, customer: string, selected: string) {
    const session = keyForSession(req);
    const grant = () =>
      this.store.get<Pending>("meta-grant", customer, session);
    const pending = grant(),
      a = pending?.assets.find((asset) => assetKey(asset) === selected);
    if (!pending || !a || a.expires < Date.now()) throw missing();
    return this.locked(group(a), async () => {
      const check = () => {
        const fresh = grant();
        if (
          !fresh ||
          fresh.created !== pending.created ||
          this.validate(fresh) !== customer
        )
          throw missing();
        const taken = this.all<Asset>(
          "meta-channel",
          standalonePage(a) ? selected : undefined,
        ).some(
          (c) =>
            c.value && group(c.value) === group(a) && c.customer !== customer,
        );
        if (taken)
          throw new Error(
            "Este activo ya está conectado a otro espacio. Retíralo allí antes de continuar.",
          );
        const user = this.portal.user(req);
        if (user.id !== customer) throw missing();
        if (this.portal.freeMessages(user)) {
          const active = this.channels(customer).filter((row) => row.token);
          const takenKinds = new Set(
            active
              .filter((row) => assetKey(row) !== selected)
              .flatMap((row) =>
                assetDisplay(row)
                  .channels.filter((c) => !c.archived)
                  .map((c) => c.kind),
              ),
          );
          const conflicts = assetDisplay(a).channels.filter((c) =>
            takenKinds.has(c.kind),
          );
          const previous = active.find((row) => assetKey(row) === selected);
          // Refresh a split Facebook/Instagram installation without reactivating the other route.
          if (conflicts.some((c) => !previous?.archived?.includes(c.kind)))
            throw new Error(
              "El plan gratis permite una conexión de cada tipo. Recarga para conectar más.",
            );
          a.archived = conflicts.map((c) => c.kind);
          if (
            a.kind === "whatsapp" &&
            this.portal
              .numbers(user)
              .some(
                (n) =>
                  this.portal.includedQr(user, n.id) &&
                  (n.autoStart || this.portal.sessions.hasLinkedSession(n.id)),
              )
          )
            throw new Error(
              "El plan gratis incluye un WhatsApp. Ya tienes un número por QR.",
            );
        }
        return fresh;
      };
      check();
      await this.graph!.subscribe(a);
      try {
        this.store.transaction(() => {
          const fresh = check();
          const old = this.store.get<Asset>("meta-channel", customer, selected);
          if (old) {
            const removed = this.inbox.forget(customer, old, a);
            this.history.forget(removed);
            this.portal.access.removeChannels(customer, removed);
          }
          this.inbox.bind(customer, selected, a);
          this.store.put("meta-channel", customer, selected, a);
          const rest = fresh.assets.filter((row) => assetKey(row) !== selected);
          if (rest.length)
            this.store.put(
              "meta-grant",
              customer,
              session,
              { ...fresh, assets: rest },
              fresh.created + 10 * 60000,
            );
          else this.store.remove("meta-grant", customer, session);
        });
      } catch (e) {
        if (
          !this.channels(customer).some(
            (row) => row.token && group(row) === group(a),
          )
        )
          await this.graph!.unsubscribe(a).catch(() => {});
        throw e;
      }
      this.portal.connections.record(
        customer,
        selected,
        a.kind === "pages" ? "meta" : "whatsapp",
        "connected",
        "startup",
      );
      this.sync.enqueue(customer, selected);
      this.portal.options.diagnostics?.track({
        event: "connection",
        channel: a.kind === "pages" ? "meta" : "whatsapp",
        outcome: "connected",
        source: "web",
      });
      return assetDisplay(a);
    });
  }
  private clear(customer: string, a: Asset) {
    const id = assetKey(a);
    const removed = this.inbox.forget(customer, a);
    this.history.forget(removed);
    this.portal.access.removeChannels(customer, removed);
    this.sync.forget(customer, id);
    this.store.remove("meta-channel", customer, id);
    this.store.clear("meta-operation", id);
    this.store.clear("meta-grant", customer);
  }
  forgetAccount(customer: string) {
    for (const a of this.channels(customer)) this.clear(customer, a);
    this.store.clear("meta-grant", customer);
    this.store.clear("meta-request-alias", customer);
  }
  private async disconnect(customer: string, id: string) {
    const a = this.asset(customer, id);
    return this.locked(group(a), async () => {
      const shared =
        !standalonePage(a) &&
        this.channels(customer).some(
          (row) => row.token && group(row) === group(a) && assetKey(row) !== id,
        );
      let confirmed = false;
      if (!shared && this.graph && a.token) {
        try {
          await this.graph.unsubscribe(a);
          confirmed = true;
        } catch {
          confirmed = false;
        }
      }
      this.store.transaction(() => this.clear(customer, a));
      this.portal.options.diagnostics?.track({
        event: "connection",
        channel: a.kind === "pages" ? "meta" : "whatsapp",
        outcome: "unlinked",
        reason: "manual",
        source: "web",
      });
      return {
        disconnected: true,
        remote: shared ? "shared" : confirmed ? "removed" : "check",
      };
    });
  }
  async unsubscribeAccount(customer: string) {
    const channels = this.channels(customer);
    const distinct = new Map(
      channels.filter((a) => a.token).map((a) => [group(a), a]),
    );
    if (this.graph)
      await Promise.allSettled(
        [...distinct.values()].map((a) => this.graph!.unsubscribe(a)),
      );
  }
  private removeActor(actor: string, issued: number) {
    const removed =
      this.store.get<number>("meta-removal", "", hash(actor)) ?? 0;
    if (removed >= issued) return;
    this.store.put(
      "meta-removal",
      "",
      hash(actor),
      issued,
      Date.now() + 8 * day,
    );
    for (const { customer, value } of this.all<Asset>("meta-channel")) {
      if (value?.actor === actor) this.clear(customer, value);
    }
    for (const { customer, key, value } of this.all<Pending>("meta-grant")) {
      if (value?.assets.some((a) => a.actor === actor))
        this.store.remove("meta-grant", customer, key);
    }
  }
  private callbacks() {
    const {
        router,
        config: { publicUrl },
      } = this.portal,
      conf = this.config;
    router.get("/auth/meta/callback", async (req, res) => {
      res.set({ "Referrer-Policy": "no-referrer", "X-Robots-Tag": "noindex" });
      let result = "sesion";
      try {
        if (!this.graph) throw noAccess();
        const intent = finishFlow<Intent>(
          this.store,
          publicUrl,
          req,
          res,
          "meta",
          req.query.state,
        );
        if (intent.flow === "embedded") throw missing();
        if (req.query.error) result = "cancelado";
        else
          result = (await this.fetchGrant(intent, code.parse(req.query.code)))
            ? "seleccionar"
            : "sin-activos";
      } catch (e) {
        if (e instanceof GraphError)
          this.portal.options.diagnostics?.failure("oauth", "Callback", e);
        result = summary(e);
      }
      res.redirect(303, accountPath + "?meta=" + result);
    });
    router.get("/api/meta/webhook", (req, res) => {
      const challenge = req.query["hub.challenge"],
        token = req.query["hub.verify_token"];
      if (
        !conf ||
        req.query["hub.mode"] !== "subscribe" ||
        typeof challenge !== "string" ||
        challenge.length > 512 ||
        typeof token !== "string" ||
        !matches(Buffer.from(conf.verifyToken), Buffer.from(token))
      )
        return void res.sendStatus(403);
      res.type("text/plain").send(challenge);
    });
    router.post(
      "/api/meta/webhook",
      express.raw({ type: "application/json", limit: "2mb" }),
      (req, res) => {
        if (
          !conf ||
          !Buffer.isBuffer(req.body) ||
          !validHook(conf.appSecret, req.body, req.get("x-hub-signature-256"))
        ) {
          this.portal.options.diagnostics?.track({
            event: "webhook",
            outcome: "rejected",
            channel: "meta",
            source: "webhook",
            reason: "signature",
          });
          return void res.sendStatus(403);
        }
        let payload;
        try {
          payload = JSON.parse(req.body.toString("utf8"));
        } catch {
          this.portal.options.diagnostics?.track({
            event: "webhook",
            outcome: "rejected",
            channel: "meta",
            source: "webhook",
            reason: "invalid",
          });
          return void res.sendStatus(400);
        }
        try {
          this.store.transaction(() => this.inbox.ingest(payload));
          const channel =
            payload?.object === "page"
              ? "messenger"
              : payload?.object === "instagram"
                ? "instagram"
                : payload?.object === "whatsapp_business_account"
                  ? "whatsapp"
                  : "meta";
          this.portal.options.diagnostics?.track({
            event: "webhook",
            outcome: "received",
            source: "webhook",
            channel,
          });
          res.status(200).send("EVENT_RECEIVED");
        } catch (error) {
          this.portal.options.diagnostics?.track({
            event: "webhook",
            outcome: "error",
            source: "webhook",
            channel: "meta",
          });
          this.portal.options.diagnostics?.request(req, error, "Http5xx");
          res.sendStatus(503);
        }
      },
    );
    for (const action of ["deletion", "deauthorize"]) {
      router.post(
        "/api/meta/" + action,
        express.urlencoded({ extended: false, limit: "16kb" }),
        (req, res) => {
          if (!conf) return void res.sendStatus(403);
          let signed;
          try {
            signed = signedUser(conf.appSecret, req.body?.signed_request);
          } catch {
            return void res.sendStatus(403);
          }
          const ref = hash(action + ":" + req.body.signed_request);
          const confirmation = this.store.transaction(() => {
            const prior = this.store.get<string>("meta-confirmation", "", ref);
            if (prior) return prior;
            this.removeActor(signed.actor, signed.at);
            const receipt = opaque().slice(0, 24);
            this.store.put(
              "meta-confirmation",
              "",
              ref,
              receipt,
              Date.now() + 30 * day,
            );
            this.store.put(
              "meta-confirmation",
              "receipt",
              hash(receipt),
              true,
              Date.now() + 30 * day,
            );
            return receipt;
          });
          if (action === "deauthorize") return void res.json({ success: true });
          res.json({
            url: publicUrl + "/eliminacion-de-datos/estado/" + confirmation,
            confirmation_code: confirmation,
          });
        },
      );
    }
    router.get("/eliminacion-de-datos/estado/:reference", (req, res) => {
      const lang = documentLocale(req, res);
      const tr = translator(lang);
      const receipt = req.params.reference;
      const done =
        /^[\w-]{24}$/.test(receipt) &&
        this.store.get("meta-confirmation", "receipt", hash(receipt));
      res
        .set({
          "Content-Security-Policy":
            "default-src 'none'; style-src 'self'; font-src 'self'; frame-ancestors 'none'; base-uri 'none'",
          "X-Robots-Tag": "noindex",
          "Referrer-Policy": "no-referrer",
        })
        .status(done ? 200 : 404)
        .type("html")
        .send(
          `<!doctype html><html lang="${lang}"><head><meta charset="utf-8"><title>${tr("Eliminación", "Data deletion")} · Essoria</title><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/assets/home.css?v=5.4">${themeStyle}</head><body><header class="invite-header wrap"><a href="${pagePath("/", lang)}">Essoria</a>${languageSwitch(lang)}</header><main class="page wrap"><div class="document-opening"><h1>${done ? tr("Solicitud completada.", "Request completed.") : tr("Referencia no disponible.", "Reference unavailable.")}</h1><p>${done ? tr("Se procesó la eliminación de los datos asociados a la autorización de Meta en la base activa. Código de confirmación ", "We removed the data associated with this Meta authorization from the active database. Confirmation code ") + receipt + "." : tr("El código ha caducado o no existe. Las referencias se conservan 30 días.", "This code has expired or does not exist. We keep references for 30 days.")}</p><a href="${pagePath("/eliminacion-de-datos", lang)}">${tr("Eliminación y ayuda", "Data deletion and help")} →</a></div></main></body></html>`,
        );
    });
  }

  private api(route: Route) {
    const origin = this.portal.config.publicUrl;
    const post = (
      action: string,
      fn: (
        req: Request,
        res: Response,
        customer: string,
        graph: MetaGraph,
      ) => unknown,
    ) =>
      route("post", "/api/app/meta/" + action, async (req, res) => {
        const { u, graph } = this.authorize(req);
        this.portal.count(
          "meta:" + action + ":" + u.id,
          action === "send" ? 30 : action === "seen" ? 100 : 12,
          60000,
        );
        try {
          await fn(req, res, u.id, graph);
        } catch (e) {
          if (e instanceof GraphError) summary(e);
          throw e;
        }
      });
    route("get", "/api/app/meta", (req, res) => {
      const u = this.portal.user(req),
        session = keyForSession(req);
      const enabled = this.allowed(u) && this.active(u);
      const pending = enabled
        ? this.store.get<Pending>("meta-grant", u.id, session)
        : undefined;
      res.json({
        enabled,
        access: this.config?.access ?? "closed",
        channels: this.channels(u.id).map((a) => this.sync.display(u.id, a)),
        pending: pending?.assets.map(assetDisplay) ?? [],
      });
    });
    route("get", "/api/app/meta/avatar/:route", (req, res) => {
      const { u } = this.authorize(req),
        route = key.parse(req.params.route);
      this.installed(u.id, route);
      const photo = this.sync.avatar(route);
      if (!photo) return res.sendStatus(404);
      res
        .set({
          "Content-Type": photo.mimeType,
          "Cache-Control": "private, no-store",
          "X-Content-Type-Options": "nosniff",
          "Cross-Origin-Resource-Policy": "same-origin",
        })
        .send(photo.bytes);
    });
    post("sync", (req, res, us) => {
      const { key } = selection.parse(req.body);
      this.asset(us, key);
      this.portal.count("meta:manual-sync:" + us + ":" + key, 1, 60000);
      this.sync.enqueue(us, key);
      this.portal.options.diagnostics?.track({
        event: "history",
        outcome: "requested",
        source: "web",
        channel: "meta",
      });
      res.status(202).json({ requested: true });
    });
    route("get", "/api/app/meta/history", async (req, res) => {
      const v = z
        .strictObject({
          route: key,
          thread: key,
          cursor: key.optional(),
          historyThread: key.optional(),
        })
        .parse(req.query);
      const resolve = () => this.webHistory(req, v.route);
      const ctx = resolve();
      const historyThread =
        v.historyThread ?? this.history.reference(ctx, v.thread);
      if (!this.history.matches(ctx, historyThread, v.thread)) throw missing();
      const result = await this.history.readWith(
        resolve,
        v.cursor,
        historyThread,
        requestLocale(req),
      );
      this.portal.options.diagnostics?.track({
        event: "history",
        source: "web",
        channel: result.kind,
        outcome: result.incomplete ? "partial" : "ok",
        count: result.items.length,
      });
      res.json(result);
    });
    route("get", "/api/app/meta/media", async (req, res) => {
      const v = z
        .strictObject({
          route: key,
          thread: key,
          messageId: key,
          index: z.coerce.number().int().min(0).max(9).default(0),
          historyThread: key.optional(),
        })
        .parse(req.query);
      const { u } = this.authorize(req);
      this.portal.count("meta:download:" + u.id, 50, 60000);
      if (this.reserveMedia && !this.reserveMedia(req, res)) return;
      const resolve = () => {
        if (this.authorize(req).u.id !== u.id) throw missing();
        if (v.historyThread) {
          const ctx = this.webHistory(req, v.route);
          if (!this.history.matches(ctx, v.historyThread, v.thread))
            throw missing();
          return {
            attachment: this.history.attachment(
              ctx,
              v.historyThread,
              v.messageId,
              v.index,
            ),
          };
        }
        return this.inbox.attachment(
          u.id,
          v.route,
          v.thread,
          v.messageId,
          v.index,
          true,
        );
      };
      const file = await this.download(u.id, v.route, v.index, resolve, "web");
      res
        .set({
          "Content-Type": file.mimeType,
          "Cache-Control": "private, no-store",
          "Cross-Origin-Resource-Policy": "same-origin",
          "X-Content-Type-Options": "nosniff",
          "Content-Security-Policy": "default-src 'none'; sandbox",
          "Content-Disposition":
            "attachment; filename*=UTF-8''" +
            encodeURIComponent(file.fileName || "attachment").replaceAll(
              "'",
              "%27",
            ),
        })
        .send(file.bytes);
    });
    post("start", (req, res, us, graph) => {
      const { flow } = z
        .object({ flow: z.enum(["pages", "existing", "embedded"]) })
        .strict()
        .parse(req.body);
      const session = keyForSession(req);
      this.store.remove("meta-grant", us, session);
      const state = beginFlow(this.store, origin, res, "meta", {
        flow,
        session,
        created: Date.now(),
      });
      if (flow === "embedded") {
        const { appId, whatsappConfigId: configId, version } = graph.config;
        return res.json({ appId, configId, version, state });
      }
      res.json({ url: graph.login(flow, state) });
    });
    post("embedded", async (req, res) => {
      const v = z
        .object({
          code,
          state: z.string(),
          waba: graphId,
          phone: graphId.optional(),
        })
        .strict()
        .parse(req.body);
      const intent = finishFlow<Intent>(
        this.store,
        origin,
        req,
        res,
        "meta",
        v.state,
      );
      if (intent.flow !== "embedded" || intent.session !== keyForSession(req))
        throw missing();
      const found = await this.fetchGrant(intent, v.code, v.waba, v.phone);
      res.json({ found });
    });
    post("discard", (req, res, us) => {
      this.store.remove("meta-grant", us, keyForSession(req));
      res.json({ ok: true });
    });
    post("connect", async (req, res, us) => {
      const v = selection.parse(req.body);
      res.json(await this.connect(req, us, v.key));
    });
    route("post", "/api/app/meta/disconnect", async (req, res) => {
      const u = this.portal.user(req);
      const v = selection.extend({ confirm: z.literal(true) }).parse(req.body);
      res.json(await this.disconnect(u.id, v.key));
    });
    const wa = (customer: string, k: string) => {
      const a = this.asset(customer, k);
      if (a.kind !== "whatsapp" || a.expires <= Date.now()) throw missing();
      return a;
    };
    // Registration is a separate, explicit action on a newly verified Cloud API
    // number. Never migrate, replace or unregister a linked device automatically.
    post("register-number", async (req, res, us, graph) => {
      const v = selection
        .extend({ pin: z.string().regex(/^\d{6}$/), confirm: z.literal(true) })
        .parse(req.body);
      const a = wa(us, v.key);
      if (a.status !== "PENDING")
        throw new Error(
          "Solo se puede activar un número nuevo pendiente de registro.",
        );
      await this.locked(group(a), async () => {
        const k = "register";
        if (this.store.get("meta-operation", v.key, k))
          throw new Error(
            "Registro ya solicitado. Actualiza la conexión para verificar el resultado.",
          );
        this.store.put("meta-operation", v.key, k, true, Date.now() + day);
        try {
          await graph.register(a, v.pin);
        } catch (e) {
          if (e instanceof GraphError && !e.uncertain)
            this.store.remove("meta-operation", v.key, k);
          throw e;
        }
        const current = this.asset(us, v.key);
        this.store.put("meta-channel", us, v.key, {
          ...current,
          status: "REGISTERED",
        });
      });
      res.json({ ok: true });
    });
    route("get", "/api/app/meta/templates", async (req, res) => {
      const { u, graph } = this.authorize(req);
      this.portal.count("meta-lists:" + u.id, 30, 60000);
      const a = wa(u.id, selection.parse(req.query).key);
      const items = await graph.templates(a);
      this.authorize(req);
      this.asset(u.id, assetKey(a));
      res.json({ items });
    });
    post("templates", async (req, res, us, graph) => {
      const v = selection
        .extend({
          name: z
            .string()
            .trim()
            .regex(/^[a-z0-9_]{3,100}$/),
          text: z
            .string()
            .trim()
            .min(8)
            .max(1024)
            .regex(/^[^{}]+$/),
          language: z.enum(["es_MX", "es", "en_US", "pt_BR"]),
        })
        .parse(req.body);
      const a = wa(us, v.key);
      await this.locked(group(a), async () => {
        const k = hash("template:" + v.name + ":" + v.language);
        if (this.store.get("meta-operation", v.key, k))
          throw new Error(
            "Ya solicitaste esa plantilla. Consulta su estado antes de continuar.",
          );
        this.store.put("meta-operation", v.key, k, true, Date.now() + day);
        try {
          const created = await graph.createTemplate(
            a,
            v.name,
            v.text,
            v.language,
          );
          this.authorize(req);
          this.asset(us, v.key);
          res.status(201).json(created);
        } catch (e) {
          if (e instanceof GraphError && !e.uncertain)
            this.store.remove("meta-operation", v.key, k);
          throw e;
        }
      });
    });
    route("get", "/api/app/meta/threads", (req, res) => {
      const { u } = this.authorize(req),
        v = paging.strict().parse(req.query);
      const c = this.installed(u.id, v.route, true);
      res.json({
        ...this.inbox.threads(
          u.id,
          v.route,
          v.offset,
          50,
          false,
          true,
          requestLocale(req),
        ),
        sync: this.sync.summary(v.route, c.kind),
      });
    });
    route("get", "/api/app/meta/messages", (req, res) => {
      const { u } = this.authorize(req),
        v = paging.extend({ thread: key }).strict().parse(req.query);
      res.json(
        this.inbox.conversation(
          u.id,
          v.route,
          v.thread,
          v.offset,
          100,
          true,
          true,
          requestLocale(req),
        ),
      );
    });
    post("seen", (req, res, us) => {
      const v = z
        .object({ route: key, thread: key, until: z.number().int().positive() })
        .strict()
        .parse(req.body);
      this.inbox.seen(us, v.route, v.thread, v.until);
      res.json({ ok: true });
    });
    post("send", async (req, res, us, graph) => {
      const v = z
        .object({
          route: key,
          thread: key,
          requestId: z.uuid(),
          text: z.string().trim().min(1).max(1000),
        })
        .strict()
        .parse(req.body);
      res.json(
        await this.send(graph, us, v.route, v.thread, v.requestId, v.text, {
          history: true,
        }),
      );
    });
  }
}
