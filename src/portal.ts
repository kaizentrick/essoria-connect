import { unexpected, type Diagnostics } from "./diagnostics.js";
import { GraphError } from "./meta-graph.js";
import { Meta } from "./meta.js";
import type { MetaConfig } from "./meta-graph.js";
import { AgentEvents } from "./events.js";
import { Wake, wakeSettings } from "./wake.js";
import { randomUUID } from "node:crypto";
import { Accounts, checkPassword } from "./accounts.js";
import { opaque, type IdentityOptions } from "./identity.js";
import express, { type Request, type Response } from "express";
import { z } from "zod";
import type { Store } from "./store.js";
import { hash } from "./store.js";
import type { Access, Principal, Permission } from "./access.js";
import type { Sessions } from "./sessions.js";
import type { Tools } from "./mcp.js";
import type { Config } from "./config.js";
import { Billing } from "./billing.js";

export type PortalOptions = IdentityOptions & {
  meta?: MetaConfig;
  diagnostics?: Diagnostics;
  signupOpen: boolean;
  commercialReady: boolean;
  maxCustomers?: number;
  stripeKey?: string;
  stripeWebhook?: string;
  stripePrice?: string;
  stripeAccount?: string;
};
export const portalOptions = (env = process.env): PortalOptions => ({
  signupOpen: env.ESSORIA_SIGNUP_OPEN === "true",
  commercialReady: env.ESSORIA_COMMERCIAL_READY === "true",
  maxCustomers: Number(env.ESSORIA_MAX_CUSTOMERS ?? 25),
  stripeKey: env.ESSORIA_STRIPE_SECRET_KEY,
  stripeWebhook: env.ESSORIA_STRIPE_WEBHOOK_SECRET,
  stripePrice: env.ESSORIA_STRIPE_PRICE_ID,
  stripeAccount: env.ESSORIA_STRIPE_ACCOUNT_ID,
});
export class Portal {
  readonly router = express.Router();
  readonly billing: Billing;
  readonly accounts: Accounts;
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
  CREATE TABLE IF NOT EXISTS web_sessions(id TEXT PRIMARY KEY,user_id TEXT REFERENCES customers(id) ON DELETE CASCADE,expires INTEGER);
  CREATE TABLE IF NOT EXISTS billing_events(id TEXT PRIMARY KEY,processed INTEGER);
  CREATE TABLE IF NOT EXISTS billing_holds(id TEXT PRIMARY KEY,user_id TEXT REFERENCES customers(id) ON DELETE CASCADE,subscription TEXT,reason TEXT,created INTEGER);
  CREATE TABLE IF NOT EXISTS billing_checkouts(id TEXT PRIMARY KEY,user_id TEXT REFERENCES customers(id) ON DELETE CASCADE,identifier TEXT,created INTEGER);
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
    this.wake = new Wake(store, undefined, options.diagnostics?.failure);
    this.events = new AgentEvents(store);
    sessions.onIncoming = (a, m, n) => {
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
          res.json({ received: true });
        } catch {
          res.status(400).json({ error: "Webhook no válido o no configurado" });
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
    this.meta = new Meta(this, options.meta, route);
    route("get", "/api/app/config", (_req, res) =>
      res.json({
        brand: "Essoria",
        auth: { google: !!options.google, email: this.accounts.outbox.enabled },
        signupOpen: options.signupOpen,
        beta: true,
        billing: this.billing.publicState(),
        channels: [
          { id: "whatsapp", name: "WhatsApp", state: "beta", mode: "qr" },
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
          .object({
            email: z.email().max(200),
            message: z.string().trim().min(20).max(4000),
            consent: z.literal(true),
          })
          .strict()
          .parse(req.body),
        id = randomUUID();
      store.db
        .prepare("INSERT INTO support_requests VALUES(?,?,?,?)")
        .run(id, v.email, v.message, Date.now());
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
      if (!this.numbers(u).some((a) => a.id === account))
        throw new Error("Número no disponible.");
      store.put("preferences", account, "read-receipts", enabled);
      res.json({ enabled });
    });
    route("post", "/api/app/logout", (req, res) => {
      const s = this.cookie(req);
      if (s)
        store.db.prepare("DELETE FROM web_sessions WHERE id=?").run(hash(s));
      res.clearCookie("essoria_session", { path: "/" });
      res.json({ ok: true });
    });
    route("post", "/api/app/numbers", (req, res) => {
      const u = this.user(req);
      const label = z.string().trim().min(1).max(64).parse(req.body.label);
      const account = store.transaction(() => {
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
      res.status(201).json(account);
    });
    route("post", "/api/app/numbers/rename", (req, res) => {
      const u = this.user(req);
      const { account, label } = z
        .object({ account: z.uuid(), label: z.string().trim().min(1).max(64) })
        .strict()
        .parse(req.body);
      if (!this.numbers(u).some((a) => a.id === account))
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
      res.json({ deleted: true, unlink });
    });
    route("get", "/api/app/me", (req, res) => {
      const u = this.user(req),
        ownerAccess = u.owner_access === 1,
        plan = this.billing.publicState(),
        monthlyLimit = ownerAccess ? null : plan.monthlySendRequests;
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
        numbers: this.numbers(u).map((a) => ({
          ...a,
          linked: sessions.hasLinkedSession(a.id),
          readReceipts:
            store.get("preferences", a.id, "read-receipts") === true,
        })),
        agents: this.agentGroups(u).map(({ members, ...agent }) => ({
          ...agent,
          events: this.events.status(members),
        })),
        billing: {
          ...plan,
          ...(ownerAccess && {
            ownerAccess: true,
            enabled: false,
            reason: null,
            monthlySendRequests: null,
          }),
          state: u.billing_state,
          accessActive: this.entitled(u),
          paidUntil: u.paid_until,
          subscribed:
            !!u.stripe_subscription &&
            !["canceled", "incomplete_expired"].includes(u.billing_state),
          hasCustomer: !!u.stripe_customer,
        },
        usage: { requests: this.companyUsage(u), monthlyLimit },
      });
    });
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
      if (!this.numbers(u).some((a) => a.id === selected))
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
      if (!group) throw new Error("Conexión no disponible");
      const target =
        group.members.find((member) => this.wake.settings(member)) ?? group.id;
      this.wake.configure(target, v.settings);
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
      res.json({ ok: true });
    });
    route("post", "/api/app/checkout", async (req, res) => {
      const u = this.user(req);
      this.rate(req, "checkout", 10, 3600000);
      res.json({ url: await this.billing.checkout(u) });
    });
    route("post", "/api/app/billing/portal", async (req, res) =>
      res.json({ url: await this.billing.customerPortal(this.user(req)) }),
    );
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
      await this.billing.cancelForDeletion(u);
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
        this.meta.forgetAccount(u.id);
        this.accounts.invalidate(u.email, true);
        store.db.prepare("DELETE FROM customers WHERE id=?").run(u.id);
      });
      res.clearCookie("essoria_session", { path: "/" });
      res.json({
        deleted: true,
        remoteUnlinked: unlinkRequested && !checkPhone,
        message: checkPhone
          ? "Cuenta eliminada. Revisa los dispositivos vinculados en WhatsApp y retira los de Essoria que sigan en la lista."
          : unlinkRequested
            ? "Cuenta eliminada. Se solicitó la desvinculación a WhatsApp."
            : "Cuenta eliminada.",
      });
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
    const tokens = this.numbers(u)
      .flatMap((a) => this.access.tokens(a.id))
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
  activateConnection(
    p: Principal,
    info: { connection: string; provider?: string; permissions: Permission[] },
    expires: number,
    legacy: boolean,
  ) {
    if (!p.tokenHash || !p.accountIds) return;
    const id = p.tokenHash,
      key = this.store.get("access-key", "", id);
    if (!key) return;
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
      const customer = this.customerForAccount(p.accountId!);
      if (!customer) return;
      for (const group of this.agentGroups(customer)) {
        if (group.connection !== info.connection) continue;
        for (const other of group.members) {
          if (other === id) continue;
          const wake = this.store.get("wake", "", other);
          const sameOrNarrower = p.accountIds!.every((n) =>
            group.numberIds.includes(n),
          );
          if (wake && sameOrNarrower && !this.store.get("wake", "", id)) {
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
  ) {
    const u = this.user(req),
      owned = this.numbers(u);
    if (!ids.length || ids.some((id) => !owned.some((a) => a.id === id)))
      throw new Error("Selecciona números de tu empresa");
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
  private customerForAccount(account: string): any {
    return this.store.db
      .prepare(
        "SELECT * FROM customers WHERE account=? OR id IN (SELECT customer FROM company_numbers WHERE account=?)",
      )
      .get(account, account);
  }
  guard(name: string, p: Principal): void {
    if (p.role === "owner" || !p.accountId) return;
    const u = this.customerForAccount(p.accountId);
    if (!u) return;
    if (/message_send|media_send|pairing_start/.test(name)) {
      if (!this.entitled(u))
        throw new Error(
          "El acceso de prueba terminó. Revisa la facturación antes de continuar.",
        );
      if (u.owner_access !== 1) this.count(p.accountId + ":" + name, 20, 60000);
    }
  }
  entitled(u: any): boolean {
    if (u.owner_access === 1) return true;
    if (
      this.store.db
        .prepare(
          "SELECT id FROM billing_holds WHERE user_id=? AND subscription=? LIMIT 1",
        )
        .get(u.id, u.stripe_subscription ?? "")
    )
      return false;
    return (
      u.trial_until > Date.now() ||
      (["active", "trialing"].includes(u.billing_state) &&
        u.paid_until > Date.now())
    );
  }
  usage(account: string): number {
    const now = new Date(),
      start = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1);
    return Number(
      (
        this.store.db
          .prepare(
            "SELECT count(*) AS n FROM send_usage WHERE account=? AND month=?",
          )
          .get(account, new Date(start).toISOString().slice(0, 7)) as any
      ).n,
    );
  }
  companyUsage(u: any): number {
    const archived = this.store.db
      .prepare(
        "SELECT requests FROM removed_number_usage WHERE customer=? AND month=?",
      )
      .get(u.id, new Date().toISOString().slice(0, 7));
    return this.numbers(u).reduce(
      (sum, a) => sum + this.usage(a.id),
      Number(archived?.requests ?? 0),
    );
  }
  checkSend(account: string, requestId: string): void {
    const u = this.customerForAccount(account);
    if (!u) return;
    this.store.transaction(() => {
      if (!this.entitled(u))
        throw new Error("La cuenta no tiene acceso activo.");
      if (
        this.store.db
          .prepare(
            "SELECT request_id FROM send_usage WHERE account=? AND request_id=?",
          )
          .get(account, requestId)
      )
        return;
      if (u.owner_access !== 1 && this.companyUsage(u) >= 1000)
        throw new Error(
          "La cuenta alcanzó 1000 solicitudes de envío este mes.",
        );
      this.store.db
        .prepare("INSERT INTO send_usage VALUES(?,?,?,?)")
        .run(
          account,
          requestId,
          new Date().toISOString().slice(0, 7),
          Date.now(),
        );
    });
  }
}
