import { addLocaleColumn } from "./locale.js";
import { mcpUser, unexpected, type Diagnostics } from "./diagnostics.js";
import { GraphError } from "./meta-graph.js";
import { Connections } from "./connections.js";
import { Meta } from "./meta.js";
import { metaTools } from "./meta-tools.js";
import type { MetaConfig } from "./meta-graph.js";
import { AgentEvents } from "./events.js";
import { Wake, wakeSettings } from "./wake.js";
import { createHmac, randomUUID } from "node:crypto";
import type { StatementSync } from "node:sqlite";
import { Accounts, checkPassword } from "./accounts.js";
import {
  documentLocale,
  languagePreference,
  opaque,
  requestLocale,
  type IdentityOptions,
} from "./identity.js";
import express, { type Request, type Response } from "express";
import { z } from "zod";
import type { Store } from "./store.js";
import { hash } from "./store.js";
import type { Access, Principal, Permission } from "./access.js";
import type { Sessions } from "./sessions.js";
import type { Tools } from "./mcp.js";
import type { Config } from "./config.js";
import Stripe from "stripe";
import { Billing, InvalidWebhook } from "./billing.js";
import { Credits, type Grace } from "./credits.js";
import { QrCapacity } from "./capacity.js";
import { qrInbox } from "./qr-inbox.js";
import { metaAccessRequest } from "./support.js";
import {
  amountLabel,
  plan,
  maxQuantity,
  trialDays,
  isSubscriptionOpen,
  validQuantity,
} from "./plan.js";

export type PortalOptions = IdentityOptions & {
  meta?: MetaConfig;
  diagnostics?: Diagnostics;
  signupOpen: boolean;
  setupHelp?: boolean;
  setupExclude?: string[];
  trialPartners?: string[];
  commercialReady: boolean;
  messagePricing?: boolean;
  maxCustomers?: number;
  maxNumbers?: number;
  minFreeMiB?: number;
  stripeKey?: string;
  stripeWebhook?: string;
  stripePrice?: string;
  stripeAccount?: string;
  stripePortal?: string;
  stripeChanges?: string;
};
export const portalOptions = (env = process.env): PortalOptions => ({
  signupOpen: env.ESSORIA_SIGNUP_OPEN === "true",
  setupHelp: env.ESSORIA_SETUP_HELP === "true",
  setupExclude: env.ESSORIA_SETUP_EXCLUDE?.split(",").map((s) =>
    s.trim().toLowerCase(),
  ),
  trialPartners: env.ESSORIA_TRIAL_PARTNERS?.split(",").map((s) => s.trim()),
  commercialReady: env.ESSORIA_COMMERCIAL_READY === "true",
  messagePricing: env.ESSORIA_MESSAGE_PRICING === "true",
  maxCustomers: Number(env.ESSORIA_MAX_CUSTOMERS?.trim() || 25),
  maxNumbers: Number(env.ESSORIA_MAX_QR_SLOTS ?? 0),
  minFreeMiB: Number(env.ESSORIA_QR_MIN_FREE_MIB ?? 0),
  stripeKey: env.ESSORIA_STRIPE_SECRET_KEY,
  stripeWebhook: env.ESSORIA_STRIPE_WEBHOOK_SECRET,
  stripePrice: env.ESSORIA_STRIPE_PRICE_ID,
  stripeAccount: env.ESSORIA_STRIPE_ACCOUNT_ID,
  stripePortal: env.ESSORIA_STRIPE_PORTAL_ID,
  stripeChanges: env.ESSORIA_STRIPE_CHANGES_ID,
});
export class Portal {
  readonly router = express.Router();
  readonly billing: Billing;
  readonly credits?: Credits;
  readonly capacity: QrCapacity;
  readonly accounts: Accounts;
  readonly connections: Connections;
  readonly meta: Meta;
  readonly wake: Wake;
  readonly events: AgentEvents;
  private limits = new Map<string, { count: number; until: number }>();
  constructor(
    readonly store: Store,
    readonly access: Access,
    readonly sessions: Sessions,
    readonly tools: Tools,
    readonly config: Config,
    readonly options: PortalOptions = portalOptions(),
  ) {
    store.db
      .exec(`CREATE TABLE IF NOT EXISTS customers(id TEXT PRIMARY KEY,email TEXT UNIQUE,name TEXT,password TEXT,salt TEXT,account TEXT UNIQUE,created INTEGER,trial_until INTEGER,stripe_customer TEXT UNIQUE,stripe_subscription TEXT,billing_state TEXT DEFAULT 'beta',paid_until INTEGER DEFAULT 0,terms_version TEXT);
  CREATE TABLE IF NOT EXISTS company_numbers(customer TEXT REFERENCES customers(id) ON DELETE CASCADE, account TEXT PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE);
  CREATE INDEX IF NOT EXISTS company_by_owner ON company_numbers(customer);
  CREATE INDEX IF NOT EXISTS customer_by_created ON customers(created);
  CREATE TABLE IF NOT EXISTS web_sessions(id TEXT PRIMARY KEY,user_id TEXT REFERENCES customers(id) ON DELETE CASCADE,expires INTEGER);
  CREATE TABLE IF NOT EXISTS mcp_identifications(user_id TEXT PRIMARY KEY REFERENCES customers(id) ON DELETE CASCADE,session TEXT UNIQUE);
  CREATE INDEX IF NOT EXISTS browser_expiry ON web_sessions(expires);
  CREATE TABLE IF NOT EXISTS billing_events(id TEXT PRIMARY KEY,processed INTEGER);
  CREATE TABLE IF NOT EXISTS billing_holds(id TEXT PRIMARY KEY,user_id TEXT REFERENCES customers(id) ON DELETE CASCADE,subscription TEXT,reason TEXT,created INTEGER);
  CREATE TABLE IF NOT EXISTS billing_checkouts(id TEXT PRIMARY KEY,user_id TEXT REFERENCES customers(id) ON DELETE CASCADE,identifier TEXT,created INTEGER);
  CREATE TABLE IF NOT EXISTS billing_consents(user_id TEXT NOT NULL REFERENCES customers(id) ON DELETE CASCADE,session_hash TEXT NOT NULL,accepted INTEGER NOT NULL,version TEXT NOT NULL,quantity INTEGER NOT NULL,monthly_cents INTEGER NOT NULL,currency TEXT NOT NULL,renews INTEGER,PRIMARY KEY(user_id,session_hash,version));
  CREATE TABLE IF NOT EXISTS billing_attempts(id TEXT PRIMARY KEY,user_id TEXT UNIQUE NOT NULL REFERENCES customers(id) ON DELETE CASCADE,identifier TEXT NOT NULL, quantity INTEGER NOT NULL CHECK(quantity>0),price TEXT NOT NULL,session TEXT UNIQUE,created INTEGER NOT NULL);
  CREATE TABLE IF NOT EXISTS qr_pacing(user_id TEXT NOT NULL REFERENCES customers(id) ON DELETE CASCADE,number_key TEXT NOT NULL,stamp INTEGER NOT NULL);
  CREATE INDEX IF NOT EXISTS qr_pacing_recent ON qr_pacing(user_id,number_key,stamp);
  CREATE INDEX IF NOT EXISTS qr_pacing_expiry ON qr_pacing(stamp);
  CREATE TABLE IF NOT EXISTS billing_usage(user_id TEXT NOT NULL REFERENCES customers(id) ON DELETE CASCADE,cycle TEXT NOT NULL,requests INTEGER NOT NULL DEFAULT 0,PRIMARY KEY(user_id,cycle));
  CREATE TABLE IF NOT EXISTS billing_resolutions(dispute TEXT PRIMARY KEY,user_id TEXT NOT NULL REFERENCES customers(id) ON DELETE CASCADE);
  CREATE TABLE IF NOT EXISTS send_usage(account TEXT REFERENCES accounts(id) ON DELETE CASCADE,request_id TEXT,month TEXT,created INTEGER,PRIMARY KEY(account,request_id));
  CREATE TABLE IF NOT EXISTS removed_number_usage(customer TEXT REFERENCES customers(id) ON DELETE CASCADE,month TEXT,requests INTEGER NOT NULL,PRIMARY KEY(customer,month));
  CREATE TABLE IF NOT EXISTS support_requests(id TEXT PRIMARY KEY,email TEXT,message TEXT,created INTEGER);`);
    if (
      !store.db
        .prepare(
          "SELECT 1 FROM pragma_table_info('customers') WHERE name='owner_access'",
        )
        .get()
    )
      store.db.exec(
        "ALTER TABLE customers ADD COLUMN owner_access INTEGER NOT NULL DEFAULT 0 CHECK(owner_access IN (0,1))",
      );
    store.transaction(() => {
      const fields = store.db.prepare("PRAGMA table_info(customers)").all();
      addLocaleColumn(store.db, "customers");
      addLocaleColumn(store.db, "billing_attempts");
      if (!fields.some((c) => c.name === "referral"))
        store.db.exec("ALTER TABLE customers ADD COLUMN referral TEXT");
      for (const field of ["paid_from", "billing_quantity", "cancel_at"])
        if (!fields.some((c) => c.name === field))
          store.db.exec(
            "ALTER TABLE customers ADD COLUMN " +
              field +
              " INTEGER NOT NULL DEFAULT 0",
          );
      const qrRequests = `(SELECT COUNT(*) FROM send_usage s WHERE s.account=c.account OR s.account IN
            (SELECT account FROM company_numbers n WHERE n.customer=c.id)) +
           COALESCE((SELECT SUM(requests) FROM removed_number_usage r WHERE r.customer=c.id),0)`;
      if (!store.get("meta", "", "trial-meter-v1")) {
        const hasInbox = store.db
          .prepare(
            "SELECT 1 FROM sqlite_master WHERE type='table' AND name='meta_messages'",
          )
          .get();
        store.db
          .exec(`INSERT OR IGNORE INTO billing_usage(user_id,cycle,requests)
          SELECT c.id,'trial',
           ${qrRequests}
           ${hasInbox ? "+ (SELECT COUNT(*) FROM meta_messages m WHERE m.customer=c.id AND m.outgoing=1)" : ""}
          FROM customers c WHERE c.owner_access=0 AND c.stripe_subscription IS NULL`);
        store.put("meta", "", "trial-meter-v1", true);
      }
      if (!store.get("meta", "", "trial-meter-v2")) {
        // The old trial meter combined both channels. Keep its total, including
        // removed numbers, without counting QR requests from paid periods twice.
        store.db.exec(`INSERT INTO billing_usage(user_id,cycle,requests)
          SELECT c.id,'qr/trial',MIN(b.requests,MAX(0,${qrRequests} -
            COALESCE((SELECT SUM(requests) FROM billing_usage p
              WHERE p.user_id=c.id AND p.cycle GLOB 'qr/*'),0)))
          FROM customers c JOIN billing_usage b ON b.user_id=c.id
          WHERE b.cycle='trial' AND b.requests>0;
          UPDATE billing_usage AS b SET requests=b.requests-q.requests
          FROM billing_usage q WHERE b.cycle='trial' AND q.cycle='qr/trial'
            AND b.user_id=q.user_id AND q.requests>0`);
        store.put("meta", "", "trial-meter-v2", true);
      }
    });
    this.capacity = new QrCapacity(
      store,
      config.dataDir,
      options.maxNumbers,
      options.minFreeMiB,
    );
    if (this.capacity.limit || options.messagePricing) {
      sessions.beforePairing = (id) => {
        const u = this.customerForAccount(id);
        if (u && this.freeMessages(u) && this.meta.hasCloud(u.id))
          throw new Error(
            "El plan gratis incluye un WhatsApp. Ya tienes WhatsApp Cloud conectado.",
          );
        this.capacity.beforePairing(id, u?.id);
      };
    }
    this.wake = new Wake(store, undefined, options.diagnostics?.failure);
    this.events = new AgentEvents(store);
    const seatVersion = store.db.prepare(
      "SELECT data_version || ':' || (total_changes()-?) AS version FROM pragma_data_version",
    );
    sessions.canRun = (id, sweep) => {
      const u = this.customerForAccount(id);
      if (!u) return true;
      if (!sweep || !u.id || store.db.isTransaction)
        return this.authorizedFor(u, [id]);
      // Discount only confirmed connecting-state updates. Trigger effects,
      // other local writes and commits from other connections invalidate.
      const version = String(seatVersion.get(sweep.starts)!.version);
      if (sweep.version !== version) {
        sweep.seats.clear();
        sweep.version = version;
      }
      return this.authorizedFor(u, [id], sweep.seats);
    };
    sessions.onIncoming = (a, m, n) => {
      const u = this.customerForAccount(a);
      if (u && !this.authorizedFor(u, [a])) return;
      this.wake.enqueue(a, m, n);
      this.events.enqueue(a, m, n);
    };
    // Retire manual customer keys, including grants derived from them. Preserve OAuth connections.
    if (!store.get("meta", "", "customer-oauth-only-v1"))
      store.transaction(() => {
        for (const user of store.db
          .prepare("SELECT id,account FROM customers")
          .all())
          for (const account of this.numbers(user))
            for (const key of access.tokens(account.id))
              if (
                !store.get<{ numbers?: unknown }>("access-key", "", key.id)
                  ?.numbers
              )
                access.revoke(key.id);
        if (
          store.db
            .prepare("PRAGMA table_info(customers)")
            .all()
            .some((c) => c.name === "recovery")
        )
          store.db.exec("ALTER TABLE customers DROP COLUMN recovery");
        store.put("meta", "", "customer-oauth-only-v1", true);
      });
    // A failed index build (SQLITE_FULL) can roll back the caller's transaction.
    if (!store.db.isTransaction) {
      try {
        store.db.exec(
          "CREATE INDEX IF NOT EXISTS billing_holds_lookup ON billing_holds(user_id,subscription)",
        );
      } catch (error) {
        const sqlite = error as { code?: string; errcode?: number };
        if (sqlite?.code !== "ERR_SQLITE_ERROR" || sqlite.errcode !== 13)
          throw error;
        console.warn(
          "Essoria: insufficient space for billing hold index, retrying on next open",
        );
      }
    }
    this.billing = new Billing(this, options);
    const route = (
      method: "get" | "post",
      path: string,
      fn: (req: Request, res: Response) => any,
    ) =>
      this.router[method](path, async (req, res) => {
        try {
          await fn(req, res);
        } catch (e) {
          if (e instanceof Stripe.errors.StripeError) {
            options.diagnostics?.failure("portal", "Provider");
            res.status(503).json({
              error:
                "No pudimos confirmar el estado con Stripe. Actualiza tu cuenta antes de volver a intentarlo.",
            });
            return;
          }
          const kind = e instanceof GraphError ? "Provider" : unexpected(e);
          if (kind) options.diagnostics?.request(req, e, kind);
          res.status((e as any)?.status ?? 400).json({
            error:
              e instanceof z.ZodError
                ? "Revisa los campos obligatorios y el formato de los datos."
                : e instanceof Error
                  ? e.message
                  : "No se pudo completar la operación.",
          });
        }
      });
    this.router.post(
      "/api/billing/webhook",
      express.raw({ type: "application/json", limit: "512kb" }),
      async (req, res) => {
        try {
          await this.billing.webhook(req);
          options.diagnostics?.track({
            event: "billing",
            target: "webhook",
            outcome: "received",
            source: "webhook",
          });
          res.json({ received: true });
        } catch (error) {
          options.diagnostics?.track({
            event: "billing",
            target: "webhook",
            outcome: error instanceof InvalidWebhook ? "rejected" : "error",
            source: "webhook",
          });
          if (error instanceof InvalidWebhook)
            res
              .status(400)
              .json({ error: "Webhook no válido o no configurado" });
          else {
            options.diagnostics?.failure("webhook", "Provider");
            res.status(503).json({ error: "No pudimos conciliar el evento." });
          }
        }
      },
    );
    this.router.use(
      "/api/app",
      express.json({ limit: "64kb" }),
      (req, res, next) => {
        if (req.method !== "GET" && req.headers.origin !== config.publicUrl)
          return void res.status(403).json({ error: "Origen no permitido" });
        next();
      },
    );
    this.accounts = new Accounts(this, route);
    if (options.messagePricing) {
      this.credits = new Credits(this.accounts.outbox);
      sessions.settleSend = (key, ok) => this.credits!.settle(key, ok);
    }
    const track = options.diagnostics?.track;
    sessions.track = track;
    tools.track = track;
    tools.verifyQr = (principal, account, permission) => {
      const current = access.resolve(principal);
      return (
        !!current &&
        current.permissions.includes(permission) &&
        (current.role === "owner" ||
          (current.accountIds ?? [current.accountId]).includes(account))
      );
    };
    tools.origin = config.publicUrl;
    this.accounts.outbox.track = track;
    this.connections = new Connections(store, this.accounts.outbox, track);
    sessions.onConnection = (id, change, reason, uptimeMs) => {
      const owner = this.customerForAccount(id);
      if (owner)
        this.connections.record(
          String(owner.id),
          id,
          "qr",
          change,
          reason,
          uptimeMs,
        );
    };
    this.meta = new Meta(this, options.meta, route);
    // SQLITE_FULL during indexing can roll back a caller's entire transaction.
    if (!store.db.isTransaction) {
      try {
        store.db.exec(
          "CREATE INDEX IF NOT EXISTS usage_month ON send_usage(account,month)",
        );
      } catch (error) {
        const sqlite = error as { code?: string; errcode?: number };
        if (sqlite?.code !== "ERR_SQLITE_ERROR" || sqlite.errcode !== 13)
          throw error;
        console.warn(
          "Essoria: insufficient space for usage index, retrying on next open",
        );
      }
    }
    tools.meta = this.meta;
    tools.specs.push(...metaTools(this.meta));
    route("get", "/api/app/config", (_req, res) =>
      res.json({
        brand: "Essoria",
        auth: { google: !!options.google, email: this.accounts.outbox.enabled },
        signupOpen: options.signupOpen,
        beta: false,
        billing: this.billing.publicState(),
        channels: [
          { id: "whatsapp", name: "WhatsApp", state: "available", mode: "qr" },
          ...["Instagram", "Messenger", "WhatsApp Business"].map((name, i) => ({
            id: ["instagram", "facebook", "whatsapp_cloud"][i],
            name,
            state: options.meta?.access ?? "closed",
            mode: "api",
          })),
        ],
      }),
    );
    route("post", "/api/app/contact", (req, res) => {
      this.rate(req, "contact", 5, 86400000);
      const v = z
        .union([
          z.strictObject({
            email: z.email().max(200),
            message: z
              .string()
              .trim()
              .min(20)
              .max(4000)
              .refine((s) => s !== metaAccessRequest),
            consent: z.literal(true),
          }),
          z.strictObject({
            topic: z.literal("meta"),
            consent: z.literal(true),
          }),
        ])
        .parse(req.body);
      const { email, message } =
        "topic" in v
          ? { email: this.user(req).email, message: metaAccessRequest }
          : v;
      if ("topic" in v) {
        const pending = store.db
          .prepare(
            `SELECT r.id FROM support_requests r LEFT JOIN support_progress p ON p.id=r.id
           WHERE r.email=? AND r.message=? AND COALESCE(p.status,'open')!='resolved' LIMIT 1`,
          )
          .get(email, message);
        if (pending) return void res.json({ id: pending.id });
      }
      const id = randomUUID();
      store.transaction(() => {
        store.db
          .prepare(
            "INSERT INTO support_requests(id,email,message,created) VALUES(?,?,?,?)",
          )
          .run(id, email, message, Date.now());
        if (requestLocale(req) === "en")
          store.db
            .prepare("INSERT INTO support_locales(id,locale) VALUES(?,'en')")
            .run(id);
      });
      track?.({
        event: "support",
        source: "web",
        target: "access",
        outcome: "created",
      });
      res.status(201).json({
        id,
        message:
          "Consulta guardada para revisión. Conserva este número de referencia.",
      });
    });
    route("post", "/api/app/numbers/read-receipts", (req, res) => {
      const u = this.user(req);
      const { account, enabled } = z
        .object({ account: z.string(), enabled: z.boolean() })
        .strict()
        .parse(req.body);
      if (!this.ownsNumber(u, account))
        throw new Error("Número no disponible.");
      store.put("preferences", account, "read-receipts", enabled);
      res.json({ enabled });
    });
    route("post", "/api/app/logout", (req, res) => {
      const s = this.cookie(req);
      if (s)
        store.db.prepare("DELETE FROM web_sessions WHERE id=?").run(hash(s));
      res.clearCookie("essoria_session", { path: "/" });
      if (s)
        track?.({
          event: "account",
          outcome: "logout",
          source: "web",
          target: "access",
        });
      res.json({ ok: true });
    });
    route("post", "/api/app/numbers", (req, res) => {
      const u = this.user(req);
      const label = z.string().trim().min(1).max(64).parse(req.body.label);
      const account = store.transaction(() => {
        if (!this.entitled(u))
          throw new Error("Revisa tu plan para volver a conectar números.");
        const seats = this.numberLimit(u);
        if (seats !== null && this.numbers(u).length >= seats)
          throw new Error(
            this.usesMessages(u)
              ? "El plan gratis incluye un WhatsApp. Recarga mensajes en Mi cuenta para conectar más."
              : "Ya usas todos los números de tu plan. Amplía tu suscripción desde Mi cuenta.",
          );
        if (this.usesMessages(u))
          this.capacity.checkOrder(u.id, this.numbers(u).length + 1);
        const a = store.createAccount("WA-" + randomUUID());
        store.updateAccount(a.id, { label });
        if (u.account)
          store.db
            .prepare("INSERT INTO company_numbers VALUES(?,?)")
            .run(u.id, a.id);
        else
          store.db
            .prepare("UPDATE customers SET account=? WHERE id=?")
            .run(a.id, u.id);
        return store.account(a.id);
      });
      track?.({
        event: "connection",
        outcome: "created",
        source: "web",
        channel: "qr",
      });
      res.status(201).json(account);
    });
    route("post", "/api/app/numbers/rename", (req, res) => {
      const u = this.user(req);
      const { account, label } = z
        .object({ account: z.uuid(), label: z.string().trim().min(1).max(64) })
        .strict()
        .parse(req.body);
      if (!this.ownsNumber(u, account))
        throw new Error("Número no disponible.");
      store.updateAccount(account, { label });
      res.json({ label });
    });
    route("post", "/api/app/numbers/delete", async (req, res) => {
      const u = this.user(req);
      const { account } = z
        .object({ account: z.uuid(), confirm: z.literal(true) })
        .strict()
        .parse(req.body);
      const unlink = await this.removeNumber(u.id, account);
      track?.({
        event: "connection",
        outcome: "deleted",
        source: "web",
        channel: "qr",
      });
      res.json({ deleted: true, unlink });
    });
    route("post", "/api/app/locale", (req, res) => {
      const u = this.user(req);
      const { locale } = z
        .strictObject({ locale: z.enum(["es", "en"]) })
        .parse(req.body);
      this.count("locale:" + u.id, 30, 60000);
      store.db
        .prepare("UPDATE customers SET locale=? WHERE id=?")
        .run(locale, u.id);
      documentLocale(req, res, locale);
      res.json({ locale });
    });
    route("post", "/api/app/alerts", (req, res) => {
      const u = this.user(req);
      const v = z.strictObject({ email: z.boolean() }).parse(req.body);
      this.count("alert-settings:" + u.id, 20, 60000);
      this.connections.configure(u.id, v.email);
      res.json({ email: this.connections.enabled(u.id) });
    });
    route("get", "/api/app/alerts", (req, res) => {
      const u = this.user(req);
      res.json(
        this.connections.list(u.id, (key) => this.meta.alertLabel(u.id, key)),
      );
    });
    route("get", "/api/app/me", (req, res) => {
      const u = this.user(req),
        agentChannels = this.meta.agentChannels(u),
        ownerAccess = u.owner_access === 1,
        catalog = this.billing.publicState(),
        grace = this.usesMessages(u) ? this.credits!.grace(u.id) : undefined;
      res.json({
        identity: {
          googleEnabled: !!options.google,
          googleLinked: this.accounts.linked(u.id),
          hasPassword: !!u.password,
          emailEnabled: this.accounts.outbox.enabled,
        },
        user: {
          id: u.id,
          email: u.email,
          name: u.name,
          trialUntil: u.trial_until,
        },
        account: u.account ? store.account(u.account) : null,
        alerts: this.connections.list(u.id, (key) =>
          this.meta.alertLabel(u.id, key),
        ),
        numbers: this.numbers(u).map((a) => ({
          ...a,
          ...(grace?.converted &&
            !this.includedQr(u, a.id) && { archived: true }),
          linked: sessions.hasLinkedSession(a.id),
          history: sessions.historySummary(a.id),
          readReceipts:
            store.get("preferences", a.id, "read-receipts") === true,
        })),
        agentChannelCount: agentChannels.length,
        agents: this.agentGroups(u).map(({ members, metaIds, ...agent }) => ({
          ...agent,
          numberIds: agent.permissions.includes("read") ? agent.numberIds : [],
          channels: agent.permissions.includes("meta:read")
            ? agentChannels
                .filter((c) => metaIds?.includes(c.id))
                .map(({ name, kind, route }) => ({ name, kind, route }))
            : [],
          events: this.events.status(members),
        })),
        billing: {
          ...(!this.usesMessages(u) ? plan : {}),
          ...catalog,
          keep:
            grace && !grace.converted ? this.keepOptions(u, grace) : undefined,
          processing: this.credits
            ? !!store.db
                .prepare(
                  "SELECT 1 FROM message_orders WHERE user_id=? AND state='processing'",
                )
                .get(u.id)
            : undefined,
          trialDays: this.usesMessages(u) ? 0 : trialDays(u.referral),
          maxQuantity: this.capacity.maximum(u.id),
          metaAvailable: this.meta.allowed(u),
          ...(ownerAccess && {
            ownerAccess: true,
            enabled: false,
            reason: null,
            monthlySendRequests: null,
          }),
          ...this.billingStatus(u),
          hasCustomer: !!u.stripe_customer,
        },
        usage: this.usageStatus(u),
      });
    });
    qrInbox(this, route);
    route("post", "/api/app/tools", async (req, res) => {
      const u = this.user(req),
        v = z
          .object({
            name: z.enum([
              "whatsapp_account_status",
              "whatsapp_pairing_start",
              "whatsapp_pairing_get",
              "whatsapp_account_disconnect",
              "whatsapp_account_logout",
            ]),
            account: z.string().optional(),
            confirm: z.boolean().optional(),
          })
          .strict()
          .parse(req.body);
      const selected = v.account ?? u.account;
      if (!this.ownsNumber(u, selected))
        throw new Error("Número no disponible");
      res.json(
        await tools.execute(
          v.name,
          {
            account: selected,
            ...(v.name === "whatsapp_account_logout"
              ? { confirm: v.confirm }
              : {}),
          },
          this.principal({ ...u, account: selected }),
        ),
      );
    });
    route("post", "/api/app/agents/wake", (req, res) => {
      const u = this.user(req);
      const v = z
        .object({ id: z.string(), settings: wakeSettings.nullable() })
        .strict()
        .parse(req.body);
      const group = this.agentGroups(u).find((a) => a.id === v.id);
      if (
        !group ||
        !group.numberIds.length ||
        !group.permissions.includes("read")
      )
        throw new Error("Conexión no disponible");
      const target =
        group.members.find((member) => this.wake.settings(member)) ?? group.id;
      this.wake.configure(target, v.settings);
      track?.({
        event: "agent",
        outcome: v.settings ? "enabled" : "disabled",
        source: "web",
        target: "notifications",
      });
      for (const member of group.members)
        if (member !== target && this.wake.settings(member))
          this.wake.configure(member, null);
      res.json({ ok: true });
    });
    route("post", "/api/app/agents/revoke", (req, res) => {
      const u = this.user(req),
        v = z
          .object({ id: z.string().regex(/^[a-f0-9]{64}$/) })
          .strict()
          .parse(req.body);
      const group = this.agentGroups(u).find((a) => a.id === v.id);
      if (!group) throw new Error("Conexión no disponible.");
      store.transaction(() => {
        for (const member of group.members) access.revoke(member);
      });
      track?.({ event: "agent", outcome: "revoked", source: "web" });
      res.json({ ok: true });
    });
    if (this.credits)
      route("post", "/api/app/billing/keep", (req, res) => {
        const u = this.user(req);
        const grace = this.credits!.grace(u.id);
        if (
          !grace ||
          grace.converted ||
          grace.ends <= Date.now() ||
          !this.usesMessages(u) ||
          !this.entitled(u)
        )
          throw new Error("Actualiza tu saldo antes de elegir tus cuentas.");
        const id = z.string().min(1).max(64).nullable();
        const chosen = z
          .strictObject({
            whatsapp: id,
            messenger: id,
            instagram: id,
            ends: z.literal(grace.ends),
          })
          .parse(req.body);
        for (const { kind, options } of this.keepOptions(u, grace)) {
          if (
            options.length
              ? !options.some((o) => o.key === chosen[kind])
              : chosen[kind] !== null
          )
            throw new Error(
              "Actualiza la página y elige una cuenta conectada de cada tipo.",
            );
        }
        this.store.db
          .prepare(
            "UPDATE message_grace SET whatsapp=?,messenger=?,instagram=? WHERE user_id=?",
          )
          .run(chosen.whatsapp, chosen.messenger, chosen.instagram, u.id);
        res.json({ ok: true });
      });
    route("post", "/api/app/checkout", async (req, res) => {
      const u = this.user(req);
      this.rate(req, "checkout", 10, 3600000);
      if (this.credits) {
        const { messages, cents } = z
          .strictObject({
            messages: z.int().positive(),
            cents: z.int().positive(),
          })
          .parse(req.body);
        res.json({
          url: await this.billing.topUp(
            u,
            messages,
            cents,
            languagePreference(req),
          ),
        });
        return;
      }
      const { quantity, quote } = z
        .object({
          quantity: z.number().int().min(1).max(maxQuantity).default(1),
          quote: z.unknown().optional(),
        })
        .strict()
        .parse(req.body);
      res.json({
        url: await this.billing.checkout(
          u,
          quantity,
          quote,
          languagePreference(req),
        ),
      });
    });
    route("post", "/api/app/billing/portal", async (req, res) => {
      const u = this.user(req);
      this.count("billing-portal:" + u.id, 15, 60000);
      const { quantity, cancel, quote } = z
        .object({
          quantity: z.number().int().min(1).max(maxQuantity).optional(),
          cancel: z.literal(true).optional(),
          quote: z.unknown().optional(),
        })
        .strict()
        .refine((action) => !(action.cancel && action.quantity !== undefined))
        .refine(
          (action) =>
            action.quantity !== undefined || action.quote === undefined,
        )
        .parse(req.body);
      res.json({
        url: await this.billing.customerPortal(
          u,
          quantity,
          cancel,
          quote,
          languagePreference(req),
        ),
      });
    });
    route("post", "/api/app/billing/refresh", async (req, res) => {
      const u = this.user(req);
      this.count("billing-refresh:" + u.id, 12, 60000);
      await this.billing.refresh(u);
      res.json({ ok: true });
    });
    route("post", "/api/app/delete", async (req, res) => {
      const u = this.user(req),
        v = z
          .object({
            password: z.string().min(8).max(200),
            confirm: z.literal("ELIMINAR"),
          })
          .strict()
          .parse(req.body);
      this.count("delete:" + u.id, 8, 900000);
      if (!(await checkPassword(v.password, u)))
        throw new Error("Contraseña incorrecta.");
      if (
        !store.db
          .prepare("SELECT 1 FROM customers WHERE id=? AND salt=?")
          .get(u.id, u.salt)
      )
        throw new Error("Vuelve a entrar para confirmar la eliminación.");
      this.accounts.outbox.setup?.cancel(u.id);
      await this.billing.cancelForDeletion(u);
      try {
        await this.meta.unsubscribeAccount(u.id);
        let checkPhone = false;
        let unlinkRequested = false;
        for (;;) {
          const current = store.db
            .prepare("SELECT account FROM customers WHERE id=?")
            .get(u.id);
          if (!current?.account) break;
          const unlink = await this.removeNumber(u.id, String(current.account));
          if (unlink === "check_phone") checkPhone = true;
          if (unlink === "requested") unlinkRequested = true;
        }
        store.transaction(() => {
          for (const key of access.channelTokens(u.id)) access.revoke(key.id);
          this.meta.forgetAccount(u.id);
          this.connections.remove(u.id);
          this.accounts.invalidate(u.email, true);
          store.db.prepare("DELETE FROM customers WHERE id=?").run(u.id);
        });
        res.clearCookie("essoria_session", { path: "/" });
        track?.({
          event: "account",
          outcome: "deleted",
          source: "web",
          target: "access",
        });
        res.json({
          deleted: true,
          remoteUnlinked: unlinkRequested && !checkPhone,
          message: checkPhone
            ? "Cuenta eliminada. Revisa los dispositivos vinculados en WhatsApp y retira los de Essoria que sigan en la lista."
            : unlinkRequested
              ? "Cuenta eliminada. Se solicitó la desvinculación a WhatsApp."
              : "Cuenta eliminada.",
        });
      } finally {
        this.billing.finishDeletion(u.id);
      }
    });
  }
  private cookie(req: Request): string | undefined {
    return req.headers.cookie
      ?.split(";")
      .map((s) => s.trim())
      .find((s) => s.startsWith("essoria_session="))
      ?.slice("essoria_session=".length);
  }
  newSession(id: string, res: Response): void {
    const s = opaque();
    this.store.db
      .prepare("DELETE FROM web_sessions WHERE expires<=?")
      .run(Date.now());
    this.store.db
      .prepare("INSERT INTO web_sessions VALUES(?,?,?)")
      .run(hash(s), id, Date.now() + 7 * 86400000);
    res.cookie("essoria_session", s, {
      httpOnly: true,
      secure: this.config.publicUrl.startsWith("https:"),
      sameSite: "strict",
      path: "/",
      maxAge: 7 * 86400000,
    });
  }
  user(req: Request): any {
    const s = this.cookie(req),
      u = s
        ? this.store.db
            .prepare(
              "SELECT c.* FROM web_sessions s JOIN customers c ON c.id=s.user_id WHERE s.id=? AND s.expires>?",
            )
            .get(hash(s), Date.now())
        : undefined;
    if (!u)
      throw Object.assign(
        new Error(
          "Tu sesión terminó. Inicia sesión de nuevo; no repetimos la acción anterior.",
        ),
        { status: 401 },
      );
    return u;
  }
  ownsNumber(u: any, id: string) {
    if (
      !id ||
      (u.account !== id &&
        !this.store.db
          .prepare(
            "SELECT 1 FROM company_numbers WHERE account=? AND customer=?",
          )
          .get(id, u.id))
    )
      return false;
    // Store.account accepts names too. Never follow a name to a different ID.
    return this.store.account(id).id === id;
  }
  numbers(u: any) {
    return [
      ...(u.account ? [this.store.account(u.account)] : []),
      ...this.store.db
        .prepare(
          "SELECT account FROM company_numbers WHERE customer=? ORDER BY rowid",
        )
        .all(u.id)
        .map((r) => this.store.account(String(r.account))),
    ];
  }
  private keepOptions(u: any, grace: Grace) {
    const qr = this.numbers(u)
      .filter((n) => n.state === "open" || this.sessions.hasLinkedSession(n.id))
      .map((n) => ({
        kind: "whatsapp" as const,
        key: n.id,
        name: (n.label || n.selfJid?.split(/[:@]/)[0] || n.name) + " · QR",
        offline: n.state !== "open",
      }));
    const meta = this.meta.connectedRoutes(u.id).map((c) => ({
      kind: c.kind,
      key: c.key,
      name: c.name + (c.kind === "whatsapp" ? " · Cloud" : ""),
      offline: c.connection === "blocked" || c.connection === "relink",
    }));
    const available = [...qr, ...meta];
    return (["whatsapp", "messenger", "instagram"] as const).map((kind) => {
      const options = available.filter((c) => c.kind === kind);
      const selected =
        options.find((c) => c.key === grace[kind]) ??
        options.find((c) => !c.offline) ??
        options[0];
      return { kind, options, selected: selected?.key ?? null };
    });
  }
  // Keep the choice separate from the primary account. Never move a chat or
  // rewrite the customer's account while changing its plan.
  includedQr(u: any, id: string) {
    const grace = this.usesMessages(u) ? this.credits!.grace(u.id) : undefined;
    if (!grace?.converted) return true;
    if (grace.whatsapp && this.ownsNumber(u, grace.whatsapp))
      return grace.whatsapp === id;
    return !this.meta.hasCloud(u.id) && u.account === id;
  }
  async reviewBalances() {
    if (!this.credits) return;
    const db = this.store.db;
    for (const due of this.credits.due()) {
      try {
        const user = String(due.user_id);
        const u = db.prepare("SELECT * FROM customers WHERE id=?").get(user);
        if (!u || !this.usesMessages(u)) continue;
        if (due.ends > Date.now()) {
          this.store.transaction(() =>
            this.credits!.notice(user, due.ends, true),
          );
          continue;
        }
        // Check an outstanding Checkout before retiring connections if its
        // payment notification has not arrived.
        if (
          db
            .prepare(
              "SELECT 1 FROM message_orders WHERE user_id=? AND session IS NOT NULL AND state IN ('open','processing')",
            )
            .get(user)
        )
          await this.billing.refresh(u);
        const current = db
          .prepare("SELECT * FROM customers WHERE id=?")
          .get(user);
        const grace = this.credits.grace(user);
        if (
          !current ||
          !this.usesMessages(current) ||
          !grace ||
          grace.converted ||
          grace.ends !== due.ends
        )
          continue;
        const keep = {
          whatsapp: null,
          messenger: null,
          instagram: null,
        } as Pick<Grace, "whatsapp" | "messenger" | "instagram">;
        for (const row of this.keepOptions(current, grace))
          keep[row.kind] = row.selected;
        const extra = this.numbers(current).filter(
          (n) => n.id !== keep.whatsapp,
        );
        const detach = this.store.transaction(() => {
          db.prepare(
            "UPDATE message_grace SET whatsapp=?,messenger=?,instagram=?,converted=1 WHERE user_id=?",
          ).run(keep.whatsapp, keep.messenger, keep.instagram, user);
          this.accounts.outbox.cancel(String(current.email), "balance");
          for (const n of extra) this.access.removeNumber(n.id);
          return this.meta.retainRoutes(user, keep);
        });
        await Promise.all([
          detach(),
          ...extra.map((n) => this.sessions.disconnect(n.id)),
        ]);
      } catch (error) {
        this.options.diagnostics?.failure("connections", "Provider", error);
      }
    }
  }
  private billingStatus(u: any) {
    const paid = this.isPaid(u);
    const balance = this.usesMessages(u)
      ? this.credits!.balance(u.id)
      : undefined;
    return {
      balance,
      numberLimit: this.numberLimit(u),
      paid: u.owner_access !== 1 && paid,
      qrUsed: u.owner_access === 1 ? undefined : this.cycleUsage(u, "qr/"),
      trial:
        !balance &&
        u.owner_access !== 1 &&
        !u.paid_from &&
        (u.trial_until > Date.now() ||
          u.billing_state === "trialing" ||
          u.billing_state === "beta"),
      quantity: u.billing_quantity,
      cancelAt: u.cancel_at,
      paidFrom: u.paid_from,
      state: u.billing_state,
      accessActive: this.entitled(u),
      paidUntil: u.paid_until,
      subscribed: isSubscriptionOpen(u),
    };
  }
  private usageStatus(u: any) {
    if (this.usesMessages(u)) {
      const b = this.credits!.balance(u.id);
      return { requests: b.used, monthlyLimit: b.renews ? b.total : null };
    }
    return {
      requests: this.companyUsage(u),
      monthlyLimit: this.requestLimit(u),
    };
  }
  operatorUsers(before?: string) {
    // Bound synchronous work on the WhatsApp writer. A newer registration
    // cannot shift users across pages while the operator loads the directory.
    const size = 50;
    const [created, row] = before?.split(".").map(Number) ?? [];
    const records = this.store.db
      .prepare(
        `SELECT rowid, id, name, email, created, referral, account, owner_access,
          trial_until, billing_state, stripe_subscription, paid_from, paid_until,
          billing_quantity, cancel_at
         FROM customers WHERE (created, rowid) < (?, ?)
         ORDER BY created DESC, rowid DESC LIMIT ?`,
      )
      .all(
        created ?? Number.MAX_SAFE_INTEGER,
        row ?? Number.MAX_SAFE_INTEGER,
        size + 1,
      );
    const users = records.slice(0, size).map((u) => {
      const ownerAccess = u.owner_access === 1;
      const billing = this.billingStatus(u);
      const cycle = billing.balance
        ? billing.balance.cycle
        : ownerAccess
          ? "month"
          : u.paid_from
            ? "subscription"
            : "trial";
      return {
        name: u.name,
        email: u.email,
        created: u.created,
        referral: u.referral,
        setupJob: this.accounts.outbox.setup?.pending(String(u.id)),
        trialUntil: u.trial_until,
        billing: {
          ...billing,
          ownerAccess,
          plan: billing.subscribed ? plan.name : null,
          monthlyPrice:
            billing.paid && validQuantity(u.billing_quantity)
              ? amountLabel(u.billing_quantity)
              : null,
        },
        usage: { ...this.usageStatus(u), cycle },
        numbers: this.numbers(u).map((a) => {
          // A logged-out device can retain its previous JID for identity checks.
          const linked =
            a.state === "open" ||
            (!["logged_out", "identity_mismatch", "qr"].includes(a.state) &&
              this.sessions.hasLinkedSession(a.id));
          const phone =
            linked &&
            a.selfJid?.match(
              /^(\d+)(?::\d+)?@(?:s\.whatsapp\.net|c\.us)$/,
            )?.[1];
          return {
            label: a.label,
            primary: a.id === u.account,
            phone: phone ? "+" + phone : null,
            linked,
            state: a.state,
          };
        }),
        officialPhones: this.meta.operatorPhones(String(u.id)),
      };
    });
    const last = records[size - 1];
    return {
      users,
      capacity: before ? undefined : this.capacity.status(),
      next:
        records.length > size && last ? last.created + "." + last.rowid : null,
    };
  }
  private removeNumber(customer: string, account: string) {
    if (this.customerForAccount(account)?.id !== customer)
      throw Object.assign(new Error("Instancia no disponible."), {
        status: 404,
      });
    return this.sessions.remove(account, () =>
      this.store.transaction(() => {
        const db = this.store.db;
        db.prepare(
          `INSERT INTO removed_number_usage(customer,month,requests)
           SELECT ?,month,count(*) FROM send_usage WHERE account=? GROUP BY month
           ON CONFLICT(customer,month) DO UPDATE SET requests=requests+excluded.requests`,
        ).run(customer, account);
        this.access.removeNumber(account);
        this.connections.remove(customer, account);
        const promoted = db
          .prepare(
            `UPDATE customers SET account=(
               SELECT account FROM company_numbers WHERE customer=? ORDER BY rowid LIMIT 1
             ) WHERE id=? AND account=?`,
          )
          .run(customer, customer, account);
        if (promoted.changes)
          db.prepare(
            "DELETE FROM company_numbers WHERE customer=? AND account=(SELECT account FROM customers WHERE id=?)",
          ).run(customer, customer);
        for (const table of [
          "aliases",
          "contacts",
          "chats",
          "messages",
          "receipts",
          "slots",
        ])
          db.prepare(`DELETE FROM ${table} WHERE account=?`).run(account);
        db.prepare("DELETE FROM accounts WHERE id=?").run(account);
      }),
    );
  }
  private agentGroups(u: any) {
    const tokens = this.access
      .tokens(
        this.numbers(u).map((a) => a.id),
        u.id,
      )
      .sort(
        (a, b) =>
          (b.expiresAt || Infinity) - (a.expiresAt || Infinity) ||
          b.createdAt - a.createdAt,
      );
    const groups = new Map<string, typeof tokens>();
    for (const token of tokens) {
      if (token.unconfirmed) continue;
      const key = JSON.stringify([
        token.connection ?? token.id,
        [...token.numberIds].sort(),
        [...(token.metaIds ?? [])].sort(),
        [...token.permissions].sort(),
      ]);
      const group = groups.get(key) ?? [];
      group.push(token);
      groups.set(key, group);
    }
    return Array.from(groups.values(), (group) => {
      const first = group[0]!;
      const configured = group.find((t) => this.wake.settings(t.id));
      return {
        ...first,
        name:
          (
            {
              openai: "Dot / ChatGPT",
              claude: "Claude / Duet",
              grok: "Grok",
              muse: "Muse",
            } as Record<string, string>
          )[first.provider ?? ""] ?? first.name,
        lastUsedAt: Math.max(...group.map((t) => t.lastUsedAt ?? 0)) || null,
        wake: configured ? this.wake.settings(configured.id) : null,
        members: group.map((t) => t.id),
      };
    });
  }
  agentUser(p: Principal) {
    if (p.role !== "account") return null;
    const user = p.customerId
      ? this.store.db
          .prepare("SELECT id,email,name FROM customers WHERE id=?")
          .get(p.customerId)
      : p.accountId && this.customerForAccount(p.accountId);
    const customer = mcpUser.safeParse(user).data;
    if (!customer) return null;
    return {
      ...customer,
      firstSession: (session: string) =>
        this.firstMcpSession(customer.id, session),
    };
  }
  // Keep the same server-issued session across retries. NULL means the link was sent.
  private firstMcpSession(user: string, session: string) {
    const { db } = this.store;
    const row = db
      .prepare("SELECT session FROM mcp_identifications WHERE user_id=?")
      .get(user);
    if (row?.session === null) return null;
    if (!row)
      db.prepare(
        "INSERT INTO mcp_identifications(user_id,session) VALUES(?,?)",
      ).run(user, session);
    const id = row ? String(row.session) : session;
    return {
      id,
      sent: () => {
        if (db.isOpen)
          db.prepare(
            "UPDATE mcp_identifications SET session=NULL WHERE user_id=? AND session=?",
          ).run(user, id);
      },
    };
  }
  resolveAgent(principal: Principal) {
    const current = this.access.resolve(principal);
    if (!current?.customerId) return current;
    // Keep the consent snapshot intact for subsequent checks in the same call.
    // Only the intersection with current bindings is ever exposed by agentInbox.
    const channels = this.meta.selected(current);
    const permissions = current.permissions.filter((v) =>
      v === "meta:history"
        ? channels.some((c) => c.historyAvailable)
        : channels.length > 0 || !v.startsWith("meta:"),
    );
    if (!permissions.length) return null;
    return { ...current, permissions };
  }
  activateConnection(
    p: Principal,
    info: { connection: string; provider?: string; permissions: Permission[] },
    expires: number,
    legacy: boolean,
  ) {
    if (!p.tokenHash || !p.accountIds) return;
    const id = p.tokenHash,
      key = this.store.get("access-key", "", id);
    if (!key) {
      if (!legacy) throw new Error("Conexión no disponible.");
      return;
    }
    if (legacy && key.connection) {
      const permissions = key.permissions.filter((v: Permission) =>
        info.permissions.includes(v),
      );
      if (permissions.length !== key.permissions.length)
        this.store.transaction(() => {
          this.store.put(
            "access-key",
            "",
            id,
            { ...key, permissions },
            expires * 1000,
          );
          if (!permissions.includes("read")) {
            this.store.remove("wake", "", id);
            this.store.db
              .prepare("DELETE FROM wake_queue WHERE connection=?")
              .run(id);
            this.store.db
              .prepare("DELETE FROM agent_subscriptions WHERE owner=?")
              .run(id);
          }
        });
      return;
    }
    this.store.transaction(() => {
      this.store.put(
        "access-key",
        "",
        id,
        { ...key, ...info, pendingOAuth: false },
        expires * 1000,
      );
      if (legacy) return;
      const customer = p.customerId
        ? this.store.db
            .prepare("SELECT * FROM customers WHERE id=?")
            .get(p.customerId)
        : this.customerForAccount(p.accountId!);
      if (
        !customer ||
        (p.customerId &&
          (!p.metaIds?.length ||
            !info.permissions.includes("meta:read") ||
            this.meta.selected(p).length !== p.metaIds.length))
      )
        throw new Error("Vuelve a autorizar los canales.");
      if (!this.authorizedFor(customer, p.accountIds!))
        throw new Error("Revisa la facturación de los números seleccionados.");
      const groups = this.agentGroups(customer);
      if (
        customer.owner_access !== 1 &&
        new Set(groups.map((g) => g.connection ?? g.id)).size > plan.maxAgents
      )
        throw new Error(
          "Ya tienes cinco conexiones de agente. Revoca una para conectar otra.",
        );
      for (const group of groups) {
        if (group.connection !== info.connection) continue;
        for (const other of group.members) {
          if (other === id) continue;
          const wake = this.store.get("wake", "", other);
          const sameOrNarrower = p.accountIds!.every((n) =>
            group.numberIds.includes(n),
          );
          if (
            wake &&
            p.accountIds!.length &&
            info.permissions.includes("read") &&
            sameOrNarrower &&
            !this.store.get("wake", "", id)
          ) {
            this.store.put("wake", "", id, wake);
            this.store.db
              .prepare(
                "UPDATE OR IGNORE wake_queue SET connection=? WHERE connection=?",
              )
              .run(id, other);
          }
          this.access.revoke(other);
        }
      }
    });
  }
  authorizeNumbers(
    req: Request,
    ids: string[],
    name: string,
    days = 30,
    pending = false,
    connection?: string,
    metaIds: string[] = [],
  ) {
    const u = this.user(req),
      owned = this.numbers(u);
    if (
      (!ids.length && !metaIds.length) ||
      ids.some((id) => !owned.some((a) => a.id === id))
    )
      throw new Error("Selecciona conexiones de tu empresa.");
    let historyAvailable = false;
    if (metaIds.length) {
      const selected = this.meta
        .agentChannels(u)
        .filter((c) => metaIds.includes(c.id));
      const available = new Set(selected.map((c) => c.id));
      historyAvailable = selected.some((c) => c.historyAvailable);
      if (!pending || !connection || metaIds.some((id) => !available.has(id)))
        throw new Error("Selecciona canales de tu empresa.");
    }
    if (!this.authorizedFor(u, ids))
      throw new Error("Revisa la facturación de los números seleccionados.");
    if ((!pending || connection) && u.owner_access !== 1) {
      const existing = new Set(
        this.agentGroups(u).map((agent) => agent.connection ?? agent.id),
      );
      if (existing.size >= plan.maxAgents && !existing.has(connection ?? ""))
        throw Object.assign(
          new Error(
            "Ya tienes cinco conexiones de agente. Revoca una para conectar otra.",
          ),
          { code: "agent_limit" },
        );
    }
    if (metaIds.length)
      return this.access.issueChannels(
        u.id,
        ids,
        metaIds,
        name,
        historyAvailable,
      );
    const issued = this.access.issue(
      ids[0]!,
      ["read", "send"],
      days,
      name,
      ids,
      pending,
    );
    return this.access.identify(issued.token);
  }
  principal(u: any): Principal {
    const a = this.store.account(u.account);
    return {
      role: "account",
      accountId: a.id,
      profileId: a.profileId,
      name: u.name,
      epoch: a.epoch,
      permissions: ["read", "send", "manage"],
    };
  }
  rate(req: Request, action: string, max: number, ms: number): void {
    this.count(action + ":" + req.ip, max, ms);
  }
  count(key: string, max: number, ms: number): void {
    const now = Date.now();
    if (this.limits.size > 10000) {
      for (const [k, v] of this.limits)
        if (v.until < now) this.limits.delete(k);
      if (this.limits.size > 10000)
        throw new Error("Servicio ocupado. Intenta más tarde.");
    }
    let value = this.limits.get(key);
    if (!value || value.until <= now) {
      value = { count: 0, until: now + ms };
      this.limits.set(key, value);
    }
    if (++value.count > max)
      throw Object.assign(
        new Error("Demasiados intentos. Intenta más tarde."),
        { status: 429 },
      );
  }
  private ownerLookup?: StatementSync;
  private customerForAccount(account: string): any {
    this.ownerLookup ??= this.store.db.prepare(
      "SELECT * FROM customers WHERE account=? OR id IN (SELECT customer FROM company_numbers WHERE account=?)",
    );
    return this.ownerLookup.get(account, account);
  }
  guard(name: string, p: Principal): void {
    // Meta rechecks the customer, binding, enrollment and quota independently.
    if (name.startsWith("meta_") || p.role === "owner" || !p.accountId) return;
    const u = this.customerForAccount(p.accountId);
    if (!u || u.owner_access === 1) return;
    if (
      !/^whatsapp_(account_(?:list|status|disconnect|logout)|profile_get|message_status)$/.test(
        name,
      ) &&
      !this.authorizedFor(u, p.accountIds ?? [p.accountId])
    )
      throw new Error(
        "El acceso está pausado. Revisa los números de tu plan y la facturación antes de continuar.",
      );
    if (/message_send|media_send|pairing_start/.test(name))
      this.count(p.accountId + ":" + name, 20, 60000);
  }
  private isPaid(u: any) {
    return (
      u.billing_quantity > 0 &&
      u.paid_from > 0 &&
      u.paid_until > Date.now() &&
      ["active", "past_due", "awaiting_payment"].includes(u.billing_state)
    );
  }
  private holdLookup?: StatementSync;
  usesMessages(u: any): boolean {
    return (
      !!this.credits &&
      u.owner_access !== 1 &&
      !this.isPaid(u) &&
      !isSubscriptionOpen(u) &&
      !(u.trial_until > Date.now()) &&
      !(u.billing_state === "trialing" && u.paid_until > Date.now())
    );
  }
  freeMessages(u: any): boolean {
    return this.usesMessages(u) && this.credits!.free(u.id);
  }
  entitled(u: any): boolean {
    if (u.owner_access === 1) return true;
    this.holdLookup ??= this.store.db.prepare(
      "SELECT id FROM billing_holds WHERE user_id=? AND subscription=? LIMIT 1",
    );
    if (this.holdLookup.get(u.id, u.stripe_subscription ?? "")) return false;
    return (
      this.usesMessages(u) ||
      this.isPaid(u) ||
      u.trial_until > Date.now() ||
      (u.billing_state === "trialing" && u.paid_until > Date.now())
    );
  }
  numberLimit(u: any): number | null {
    if (u.owner_access === 1) return null;
    if (!this.entitled(u)) return 0;
    if (this.usesMessages(u)) return this.freeMessages(u) ? 1 : null;
    return this.isPaid(u) ? u.billing_quantity : plan.trialNumbers;
  }
  private seatIds?: StatementSync;
  numberIds(u: any) {
    // Keep numbers() order and defer missing or ambiguous rows to Store.account.
    this.seatIds ??= this.store.db.prepare(`
      SELECT n.account,CASE WHEN x.name IS NULL THEN a.id END AS id
      FROM company_numbers n
      LEFT JOIN accounts a ON a.id=n.account
      LEFT JOIN accounts x ON x.name=n.account
      WHERE n.customer=? ORDER BY n.rowid`);
    const seats = u.account ? [this.store.account(u.account).id] : [];
    for (const row of this.seatIds.all(u.id))
      seats.push(String(row.id ?? this.store.account(String(row.account)).id));
    return seats;
  }
  private authorizedFor(
    u: any,
    ids: string[],
    orders?: Map<string, string[]>,
  ): boolean {
    const cap = this.numberLimit(u);
    if (cap === null && u.owner_access === 1) return true;
    if (cap === 0) return false;
    let seats = orders?.get(u.id);
    if (!seats) {
      seats = this.numberIds(u);
      orders?.set(u.id, seats);
    }
    const eligible =
      cap === null
        ? seats
        : this.usesMessages(u) && this.credits!.grace(u.id)?.converted
          ? seats.filter((id) => this.includedQr(u, id)).slice(0, cap)
          : seats.slice(0, cap);
    if (ids.length === 1) return eligible.includes(ids[0]!);
    const permitted = new Set(eligible);
    return ids.every((id) => permitted.has(id));
  }
  requestLimit(u: any): number | null {
    if (u.owner_access === 1) return null;
    if (!this.entitled(u)) return 0;
    return plan.officialSendRequests;
  }
  private usageCycle(u: any) {
    return u.paid_from && u.stripe_subscription
      ? u.stripe_subscription + "/" + u.paid_from
      : "trial";
  }
  usage(account: string): number {
    return Number(
      this.store.db
        .prepare(
          "SELECT count(*) AS n FROM send_usage WHERE account=? AND month=?",
        )
        .get(account, new Date().toISOString().slice(0, 7))!.n,
    );
  }
  private cycleUsage(u: any, prefix = "") {
    return Number(
      this.store.db
        .prepare(
          "SELECT requests FROM billing_usage WHERE user_id=? AND cycle=?",
        )
        .get(u.id, prefix + this.usageCycle(u))?.requests ?? 0,
    );
  }
  companyUsage(u: any): number {
    if (u.owner_access !== 1) return this.cycleUsage(u);
    const month = new Date().toISOString().slice(0, 7);
    const counts = this.store.db
      .prepare(
        `WITH numbers(id) AS (
          SELECT :primary WHERE :primary IS NOT NULL
          UNION ALL SELECT account FROM company_numbers WHERE customer=:customer
        )
        SELECT (SELECT requests FROM removed_number_usage WHERE customer=:customer AND month=:month) AS archived,
          SUM((SELECT COUNT(*) FROM send_usage WHERE account=n.id AND month=:month)) AS active,
          MAX(a.id IS NULL OR x.name IS NOT NULL) AS ambiguous
        FROM numbers n LEFT JOIN accounts a ON a.id=n.id LEFT JOIN accounts x ON x.name=n.id`,
      )
      .get({ primary: u.account || null, customer: u.id, month })!;
    const archived = Number(counts.archived ?? 0);
    // Preserve Store.account's ID-or-name lookup and errors for unusual references.
    if (counts.ambiguous)
      return this.numbers(u).reduce(
        (sum, a) => sum + this.usage(a.id),
        archived,
      );
    return archived + Number(counts.active ?? 0);
  }
  checkSend(account: string, requestId: string, key?: string): void {
    const u = this.customerForAccount(account);
    if (!u) return;
    this.store.transaction(() => {
      const db = this.store.db;
      if (!this.authorizedFor(u, [account]))
        throw new Error("La cuenta no tiene acceso activo.");
      if (
        db
          .prepare(
            "SELECT request_id FROM send_usage WHERE account=? AND request_id=?",
          )
          .get(account, requestId)
      ) {
        if (this.usesMessages(u))
          throw new Error("El envío ya se procesó. Consulta su estado.");
        return;
      }
      if (u.owner_access !== 1) {
        if (this.usesMessages(u)) {
          if (!key) throw new Error("Falta la referencia del envío.");
          this.credits!.reserve(u.id, key);
        } else this.bump(u, "qr/");
        this.reservePace(u, account);
      }
      db.prepare("INSERT INTO send_usage VALUES(?,?,?,?)").run(
        account,
        requestId,
        new Date().toISOString().slice(0, 7),
        Date.now(),
      );
    });
  }
  private bump(u: any, prefix = "") {
    this.store.db
      .prepare(
        `INSERT INTO billing_usage VALUES(?,?,1)
      ON CONFLICT(user_id,cycle) DO UPDATE SET requests=requests+1`,
      )
      .run(u.id, prefix + this.usageCycle(u));
  }
  // Called in the same transaction that accepts a unique official reply.
  reserveReply(u: any, key?: string) {
    if (u.owner_access === 1) return;
    if (this.usesMessages(u)) {
      if (!key || !this.entitled(u))
        throw new Error("El envío no está autorizado.");
      return this.credits!.reserve(u.id, key);
    }
    if (this.companyUsage(u) >= plan.officialSendRequests)
      throw Object.assign(
        new Error(
          `Alcanzaste las ${plan.officialSendRequests} respuestas de los canales oficiales de este período. Puedes seguir recibiendo mensajes.`,
        ),
        { status: 429 },
      );
    this.bump(u);
  }
  private reservePace(u: any, account: string) {
    const now = Date.now(),
      cutoff = now - 3600000,
      db = this.store.db;
    // Use the linked phone, without the device suffix. Removing a slot or
    // restarting the process does not reset its rolling limit.
    const phone =
      this.store.account(account).selfJid?.replace(/:\d+@/, "@") || account;
    const key = createHmac("sha256", this.config.masterKey)
      .update("qr-pacing:" + phone)
      .digest("hex");
    db.prepare("DELETE FROM qr_pacing WHERE stamp<=?").run(cutoff);
    const recent = db
      .prepare(
        "SELECT MAX(stamp) last,MIN(stamp) first,COUNT(*) n FROM qr_pacing WHERE user_id=? AND number_key=?",
      )
      .get(u.id, key)!;
    const next = Math.max(
      recent.last === null
        ? 0
        : Number(recent.last) + plan.qrIntervalSeconds * 1000,
      Number(recent.n) >= plan.qrHourlyRequests
        ? Number(recent.first) + 3600000
        : 0,
    );
    if (next > now)
      throw Object.assign(
        new Error(
          "Envío pausado para este número. Espera " +
            Math.ceil((next - now) / 1000) +
            " s. El mensaje no se envió ni quedó en cola.",
        ),
        { status: 429 },
      );
    db.prepare("INSERT INTO qr_pacing VALUES(?,?,?)").run(u.id, key, now);
  }
}
