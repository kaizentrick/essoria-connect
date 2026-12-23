import express, { type Request, type Response } from "express";
import { z } from "zod";
import type { Portal } from "./portal.js";
import type { Principal } from "./access.js";
import { hash } from "./store.js";
import { beginFlow, cookie, finishFlow, opaque } from "./identity.js";
import { MetaInbox, matches, signedUser, validHook } from "./meta-inbox.js";
import { MetaHistory } from "./meta-history.js";
import {
  assetDisplay,
  assetKey,
  graphId,
  MetaGraph,
  GraphError,
  type Asset,
  type Flow,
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
const accountPath = "/app/mensajes";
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
const day = 86400000;
export class Meta {
  private readonly inbox: MetaInbox;
  readonly history: MetaHistory;
  private readonly graph?: MetaGraph;
  private timer?: NodeJS.Timeout;
  private busy = new Set<string>();
  constructor(
    private portal: Portal,
    private config: MetaConfig | undefined,
    route: Route,
  ) {
    this.inbox = new MetaInbox(
      this.store,
      portal.options.diagnostics?.failure,
      (customer) => {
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
        this.portal.reserveReply(user);
      },
    );
    if (config) this.graph = new MetaGraph(config, portal.config.publicUrl);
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
  }
  private get store() {
    return this.portal.store;
  }
  start() {
    this.timer = setInterval(() => this.inbox.purge(), 30 * 60000);
    this.timer.unref();
  }
  stop() {
    clearInterval(this.timer);
    this.history.close();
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
  private channels(customer: string): Asset[] {
    return this.store.db
      .prepare(
        "SELECT id FROM slots WHERE kind='meta-channel' AND account=? ORDER BY updated DESC",
      )
      .all(customer)
      .map((o) => this.asset(customer, String(o.id)));
  }
  // The temporary review pass authorizes the web inbox only. Agent consent
  // must also be bound to a live, installed channel and a current entitlement.
  agentChannels(user: any) {
    if (
      !user ||
      !this.graph ||
      !this.allowed(user) ||
      !this.portal.entitled(user)
    )
      return [];
    return this.channels(user.id).flatMap((asset) => {
      if (
        asset.expires <= Date.now() ||
        (asset.kind === "whatsapp" &&
          asset.status &&
          !["CONNECTED", "REGISTERED"].includes(asset.status))
      )
        return [];
      const { key, channels } = assetDisplay(asset);
      return channels.flatMap(({ kind, name, key: route }) => {
        const id = this.inbox.channelId(user.id, key, route);
        return id ? [{ id, kind, name, route, key }] : [];
      });
    });
  }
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
    return this.agentChannels(user).filter((c) => keys.has(c.id));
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
      if (!result) throw missing();
      return result;
    };
    const canReply = current.permissions.includes("meta:reply");
    return {
      channels,
      find,
      customer,
      inbox: this.inbox,
      canReply,
      canReadHistory: current.permissions.includes("meta:history"),
      reply: async (
        channel: string,
        thread: string,
        requestId: string,
        text: string,
      ) => {
        if (!canReply) throw missing();
        const { route } = find(channel);
        this.portal.count("meta:send:" + customer, 30, 60000);
        return this.inbox.send(
          this.graph!,
          customer,
          route,
          thread,
          requestId,
          text,
        );
      },
    };
  }
  // Only installed WhatsApp assets, never pending grants or provider credentials.
  operatorPhones(customer: string) {
    return this.channels(customer)
      .filter((a) => a.kind === "whatsapp")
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
  private all<T>(kind: string) {
    return this.store.db
      .prepare("SELECT account,id FROM slots WHERE kind=?")
      .all(kind)
      .map((r) => {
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
        const taken = this.all<Asset>("meta-channel").some(
          (c) =>
            c.value && group(c.value) === group(a) && c.customer !== customer,
        );
        if (taken)
          throw new Error(
            "Este activo ya está conectado a otro espacio. Retíralo allí antes de continuar.",
          );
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
        if (!this.channels(customer).some((row) => group(row) === group(a)))
          await this.graph!.unsubscribe(a).catch(() => {});
        throw e;
      }
      return assetDisplay(a);
    });
  }
  private clear(customer: string, a: Asset) {
    const id = assetKey(a);
    const removed = this.inbox.forget(customer, a);
    this.history.forget(removed);
    this.portal.access.removeChannels(customer, removed);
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
      const shared = this.channels(customer).some(
        (row) => group(row) === group(a) && assetKey(row) !== id,
      );
      let confirmed = false;
      if (!shared && this.graph) {
        try {
          await this.graph.unsubscribe(a);
          confirmed = true;
        } catch {
          confirmed = false;
        }
      }
      this.store.transaction(() => this.clear(customer, a));
      return {
        disconnected: true,
        remote: shared ? "shared" : confirmed ? "removed" : "check",
      };
    });
  }
  async unsubscribeAccount(customer: string) {
    const channels = this.channels(customer);
    const distinct = new Map(channels.map((a) => [group(a), a]));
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
        )
          return void res.sendStatus(403);
        let payload;
        try {
          payload = JSON.parse(req.body.toString("utf8"));
        } catch {
          return void res.sendStatus(400);
        }
        try {
          this.store.transaction(() => this.inbox.ingest(payload));
          res.status(200).send("EVENT_RECEIVED");
        } catch (error) {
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
          `<!doctype html><html lang="es"><head><meta charset="utf-8"><title>Eliminación · Essoria</title><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/assets/home.css?v=4.0"></head><body><main class="page wrap"><div class="document-opening"><a href="/">Essoria</a><h1>${done ? "Solicitud completada." : "Referencia no disponible."}</h1><p>${done ? "Se procesó la eliminación de los datos asociados a la autorización de Meta en la base activa. Código de confirmación " + receipt + "." : "El código ha caducado o no existe. Las referencias se conservan 30 días."}</p><a href="/eliminacion-de-datos">Eliminación y ayuda →</a></div></main></body></html>`,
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
        channels: this.channels(u.id).map(assetDisplay),
        pending: pending?.assets.map(assetDisplay) ?? [],
      });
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
      res.json(this.inbox.threads(u.id, v.route, v.offset));
    });
    route("get", "/api/app/meta/messages", (req, res) => {
      const { u } = this.authorize(req),
        v = paging.extend({ thread: key }).strict().parse(req.query);
      res.json(this.inbox.conversation(u.id, v.route, v.thread, v.offset));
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
        await this.inbox.send(
          graph,
          us,
          v.route,
          v.thread,
          v.requestId,
          v.text,
        ),
      );
    });
  }
}
