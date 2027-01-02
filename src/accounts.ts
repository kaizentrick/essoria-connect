import { SetupHelp } from "./setup-help.js";
import {
  randomUUID,
  scrypt as scryptCallback,
  timingSafeEqual,
} from "node:crypto";
import { z } from "zod";
import {
  creditInvitation,
  isTrialPartner,
  trialDays,
  welcomeCredits,
} from "./plan.js";
import type { Request, Response } from "express";
import type { Portal } from "./portal.js";
import { hash } from "./store.js";
import {
  GoogleLogin,
  languagePreference,
  documentLocale,
  cookie,
  opaque,
  safeDestination,
  secureCookie,
  loginStateTTL,
} from "./identity.js";
import { customerLocale, locale, type Locale } from "./locale.js";
import { Outbox, actions, type Action } from "./mail.js";

const email = z.string().trim().toLowerCase().pipe(z.email().max(200));
const password = z.string().min(8).max(200);
const profile = z.object({
  name: z.string().trim().min(2).max(80),
  acceptedTerms: z.literal(true),
});
const verifiedProfile = profile.extend({
  skipSetupHelp: z.literal("yes").optional(),
});
let hashing = 0;
const pendingHashes: Array<() => void> = [];
export async function passwordHash(password: string, salt: string) {
  // Keep the memory budget of two concurrent hashes. Let a short burst of
  // legitimate sign-ins share them without weakening the per-IP throttles.
  if (hashing < 2) hashing++;
  else {
    if (pendingHashes.length >= 16)
      throw Object.assign(new Error("Intenta de nuevo en unos segundos."), {
        status: 429,
      });
    await new Promise<void>((ready) => pendingHashes.push(ready));
  }
  try {
    return (
      await new Promise<Buffer>((resolve, reject) =>
        scryptCallback(
          password,
          salt,
          64,
          { N: 16384, r: 8, p: 1 },
          (err, b) => (err ? reject(err) : resolve(b)),
        ),
      )
    ).toString("hex");
  } finally {
    const next = pendingHashes.shift();
    if (next) next();
    else hashing--;
  }
}
export async function checkPassword(value: string, user: any) {
  const digest = await passwordHash(
    value,
    user?.salt ?? "unknown-account-placeholder",
  );
  return (
    !!user?.password &&
    digest.length === user.password.length &&
    timingSafeEqual(Buffer.from(digest), Buffer.from(user.password))
  );
}
type Link = {
  email: string;
  purpose: Action;
  locale?: Locale;
  user?: string;
  salt?: string;
  to: string;
  ref?: string;
};
type Enrollment = { subject: string; email: string; to: string; ref?: string };
type Route = (
  method: "post" | "get",
  path: string,
  fn: (req: Request, res: Response) => unknown,
) => void;
const invalid = () =>
  new Error("Este enlace ya se usó o venció. Solicita uno nuevo.");
const closed = () =>
  new Error("El registro está cerrado. Puedes solicitar acceso en la web.");
export class Accounts {
  readonly outbox: Outbox;
  private google?: GoogleLogin;
  constructor(
    private portal: Portal,
    route: Route,
  ) {
    const { store, options, config, router } = portal,
      { db } = store;
    const origin = config.publicUrl;
    const ref = z
      .string()
      .refine((s) => isTrialPartner(s, options))
      .optional();
    this.outbox = new Outbox(
      store,
      origin,
      options.mailer,
      options.diagnostics?.failure,
      (to) =>
        locale(
          db.prepare("SELECT locale FROM customers WHERE email=?").get(to)
            ?.locale,
        ),
    );
    this.outbox.setup = new SetupHelp(portal);
    db.exec(`CREATE TABLE IF NOT EXISTS google_identity(
      subject TEXT PRIMARY KEY,customer TEXT NOT NULL UNIQUE REFERENCES customers(id) ON DELETE CASCADE,created INTEGER NOT NULL);
      CREATE INDEX IF NOT EXISTS slot_lookup ON slots(kind,id);
      CREATE INDEX IF NOT EXISTS session_expiry ON web_sessions(expires);`);
    if (options.google)
      this.google = new GoogleLogin(store, origin, options.google);
    const lookup = (mail: string) =>
      db.prepare("SELECT * FROM customers WHERE email=?").get(mail);
    const requireMail = () => {
      if (!this.outbox.enabled)
        throw new Error(
          "El correo no está disponible. Contacta al equipo de Essoria.",
        );
    };

    route("post", "/api/app/setup-help/stop", (req, res) => {
      portal.rate(req, "setup-stop", 20, 60_000);
      const { token } = z
        .strictObject({ token: z.string().regex(/^[\w-]{43}$/) })
        .parse(req.body);
      store.assertLease();
      this.outbox.setup?.unsubscribe(token);
      res.status(204).end();
    });

    // Installations without SMTP keep their explicit opt-in local registration.
    route("post", "/api/app/register", async (req, res) => {
      if (!options.signupOpen) throw closed();
      if (this.outbox.enabled)
        throw new Error("Confirma tu dirección desde la página de registro.");
      portal.rate(req, "register", 5, 86400000);
      const v = profile
        .extend({ email, password, ref })
        .strict()
        .parse(req.body);
      const salt = opaque(),
        pwd = await passwordHash(v.password, salt);
      store.transaction(() =>
        this.create(v.email, v.name, salt, pwd, res, v.ref),
      );
      res.status(201).json({ ok: true });
    });
    route("post", "/api/app/login", async (req, res) => {
      portal.rate(req, "login", 20, 900000);
      const v = z.object({ email, password }).strict().parse(req.body),
        u = lookup(v.email);
      if (
        !(await checkPassword(v.password, u)) ||
        !u ||
        !db
          .prepare("SELECT 1 FROM customers WHERE id=? AND salt=?")
          .get(String(u.id), String(u.salt))
      )
        throw new Error("Correo o contraseña incorrectos.");
      store.transaction(() => this.enter(String(u.id), v.email, res));
      res.json({ ok: true });
    });
    route("post", "/api/app/password", async (req, res) => {
      const u = portal.user(req);
      portal.count("password:" + u.id, 12, 900000);
      const v = z
        .object({ current: password, password })
        .strict()
        .parse(req.body);
      if (!(await checkPassword(v.current, u)))
        throw new Error("La contraseña actual es incorrecta.");
      const salt = opaque(),
        pwd = await passwordHash(v.password, salt);
      store.transaction(() => {
        this.replace(u.id, u.salt, u.email, salt, pwd);
        portal.newSession(u.id, res);
      });
      res.json({ ok: true });
    });

    route("post", "/api/app/email/request", (req, res) => {
      requireMail();
      portal.rate(req, "email-request", 15, 900000);
      const v = z
        .object({
          email,
          purpose: z.enum(actions),
          ref,
          to: z.string().max(250).optional(),
        })
        .strict()
        .parse(req.body);
      if (v.purpose === "register" && !options.signupOpen) throw closed();
      const addr = hash(v.email),
        now = Date.now();
      // Apply the same throttles even for an unknown address.
      portal.count("email:" + addr, 6, 3600000);
      portal.count("email:" + v.purpose + ":" + addr, 1, 45000);
      portal.count("email-total", 150, 3600000);
      const u = lookup(v.email);
      const purpose = u && v.purpose === "register" ? "login" : v.purpose;
      const key = opaque();
      store.transaction(() => {
        this.purge();
        if (u || purpose === "register") {
          const link: Link = {
            purpose,
            locale: languagePreference(req),
            email: v.email,
            to: safeDestination(v.to),
            ref: purpose === "register" ? v.ref : undefined,
            user: u ? String(u.id) : undefined,
            salt: u ? String(u.salt) : undefined,
          };
          store.put("auth-link", addr, hash(key), link, now + 15 * 60000);
          this.outbox.enqueue(
            v.email,
            purpose,
            key,
            options.messagePricing
              ? creditInvitation(link.ref) &&
                portal.credits?.eligible(link.email, config.masterKey)
                ? "invitation"
                : 0
              : trialDays(link.ref),
            undefined,
            link.locale,
          );
        }
      });
      res.status(202).json({ ok: true });
    });
    route("post", "/api/app/email/consume", async (req, res) => {
      requireMail();
      portal.rate(req, "email-consume", 30, 900000);
      const token = z.string().regex(/^[a-zA-Z0-9_-]{43}$/);
      const v = z
        .discriminatedUnion("purpose", [
          z.object({ purpose: z.literal("login"), token }).strict(),
          z.object({ purpose: z.literal("reset"), token, password }).strict(),
          verifiedProfile
            .extend({ purpose: z.literal("register"), token, password })
            .strict(),
        ])
        .parse(req.body);
      const fingerprint = hash(v.token);
      const row = db
        .prepare("SELECT account FROM slots WHERE kind='auth-link' AND id=?")
        .get(fingerprint);
      if (!row) throw invalid();
      const account = String(row.account);
      const valid = () => {
        const link = store.get<Link>("auth-link", account, fingerprint);
        if (!link || link.purpose !== v.purpose || hash(link.email) !== account)
          throw invalid();
        const u = lookup(link.email);
        if (
          v.purpose === "register"
            ? !!u
            : !u || u.id !== link.user || u.salt !== link.salt
        )
          throw invalid();
        return link;
      };
      valid();
      const salt = opaque(),
        digest =
          v.purpose === "login" ? "" : await passwordHash(v.password, salt);
      const to = store.transaction(() => {
        const link = valid();
        store.remove("auth-link", account, fingerprint);
        if (v.purpose === "reset") {
          this.replace(link.user!, link.salt!, link.email, salt, digest);
          res.clearCookie("essoria_session", { path: "/" });
          return "/entrar?cambio=1";
        }
        if (v.purpose === "register")
          this.create(
            link.email,
            v.name,
            salt,
            digest,
            res,
            link.ref,
            { skipSetupHelp: v.skipSetupHelp },
            link.locale,
          );
        else this.enter(link.user!, link.email, res);
        return link.to;
      });
      res.json({ ok: true, to });
    });

    route("post", "/api/app/google/start", (req, res) => {
      if (!this.google)
        throw new Error("El acceso de Google no está disponible.");
      portal.rate(req, "google", 24, 900000);
      const v = z
        .object({
          link: z.boolean().optional(),
          ref,
          to: z.string().max(250).optional(),
        })
        .strict()
        .parse(req.body);
      if (v.link) portal.user(req);
      res.json({
        url: this.google.start(
          res,
          safeDestination(v.to),
          v.link ? hash(cookie(req, "essoria_session")!) : undefined,
          v.link ? undefined : v.ref,
        ),
      });
    });
    router.get("/auth/google/callback", async (req, res) => {
      res.set("Referrer-Policy", "no-referrer");
      try {
        if (!this.google) throw invalid();
        const google = await this.google.finish(req, res);
        const subject = db
          .prepare(
            "SELECT c.id,c.email FROM google_identity g JOIN customers c ON c.id=g.customer WHERE g.subject=?",
          )
          .get(google.subject);
        if (google.session) {
          const u = db
            .prepare(
              "SELECT c.id,c.email FROM web_sessions s JOIN customers c ON s.user_id=c.id WHERE s.id=? AND s.expires>?",
            )
            .get(google.session, Date.now());
          if (
            !u ||
            u.email !== google.email ||
            (subject && subject.id !== u.id) ||
            this.linked(String(u.id))
          )
            return void res.redirect(303, "/app/cuenta?google=no-coincide");
          store.transaction(() => {
            db.prepare("INSERT INTO google_identity VALUES(?,?,?)").run(
              google.subject,
              String(u.id),
              Date.now(),
            );
            this.outbox.enqueue(google.email, "linked");
          });
          return void res.redirect(303, "/app/cuenta?google=vinculada");
        }
        if (subject) {
          if (subject.email !== google.email) throw invalid();
          store.transaction(() =>
            this.enter(String(subject.id), google.email, res),
          );
          return void res.redirect(303, google.to);
        }
        if (lookup(google.email))
          return void res.redirect(303, "/entrar?google=vincular");
        if (!google.authority)
          return void res.redirect(
            303,
            "/registro?google=correo" +
              (google.ref ? "&ref=" + google.ref : ""),
          );
        if (!options.signupOpen)
          return void res.redirect(303, "/solicitar-acceso");
        const key = opaque();
        this.purge();
        store.put(
          "auth-enroll",
          hash(google.email),
          hash(key),
          {
            email: google.email,
            subject: google.subject,
            to: google.to,
            ref: google.ref,
          },
          Date.now() + loginStateTTL,
        );
        res.cookie("essoria_enroll", key, secureCookie(origin, loginStateTTL));
        res.redirect(303, "/alta-google");
      } catch (error) {
        if (req.query.code && req.query.state && !req.query.error)
          options.diagnostics?.failure("oauth", "Callback", error);
        res.redirect(
          303,
          "/entrar?google=" +
            (req.query.error === "access_denied" ? "cancelado" : "error"),
        );
      }
    });
    const pending = (req: Request) => {
      const id = hash(cookie(req, "essoria_enroll") ?? "");
      const owner = db
        .prepare("SELECT account FROM slots WHERE kind='auth-enroll' AND id=?")
        .get(id);
      const intent = owner
        ? store.get<Enrollment>("auth-enroll", String(owner.account), id)
        : undefined;
      if (
        !intent ||
        !this.google ||
        (intent.ref && !isTrialPartner(intent.ref, options))
      )
        throw invalid();
      return { id, intent };
    };
    route("get", "/api/app/google/pending", (req, res) => {
      const { intent } = pending(req);
      res.json({
        email: intent.email,
        trialDays: options.messagePricing ? 0 : trialDays(intent.ref),
        credits:
          options.signupOpen &&
          this.outbox.enabled &&
          creditInvitation(intent.ref) &&
          portal.credits?.eligible(
            intent.email,
            config.masterKey,
            intent.subject,
          )
            ? welcomeCredits
            : undefined,
      });
    });
    route("post", "/api/app/google/complete", (req, res) => {
      portal.rate(req, "register", 5, 86400000);
      const { name, skipSetupHelp } = verifiedProfile.strict().parse(req.body);
      const { intent, id } = pending(req);
      store.transaction(() => {
        store.remove("auth-enroll", hash(intent.email), id);
        const created = this.create(
          intent.email,
          name,
          opaque(),
          "",
          res,
          intent.ref,
          { subject: intent.subject, skipSetupHelp },
        );
        db.prepare("INSERT INTO google_identity VALUES(?,?,?)").run(
          intent.subject,
          created,
          Date.now(),
        );
      });
      res.clearCookie("essoria_enroll", { path: "/" });
      res.status(201).json({ ok: true, to: intent.to });
    });
    route("post", "/api/app/google/unlink", (req, res) => {
      const u = portal.user(req);
      if (!u.password && !this.outbox.enabled)
        throw new Error(
          "Establece otra forma de acceso antes de desvincular Google.",
        );
      z.object({ confirm: z.literal(true) })
        .strict()
        .parse(req.body);
      store.transaction(() => {
        if (
          db.prepare("DELETE FROM google_identity WHERE customer=?").run(u.id)
            .changes
        )
          this.outbox.enqueue(u.email, "unlinked");
        db.prepare("DELETE FROM web_sessions WHERE user_id=?").run(u.id);
        portal.newSession(u.id, res);
      });
      res.json({ ok: true });
    });
  }
  private purge() {
    const { db } = this.portal.store;
    db.prepare(
      "DELETE FROM slots WHERE kind IN ('auth-enroll','auth-link') AND expires<=?",
    ).run(Date.now());
    db.prepare("DELETE FROM web_sessions WHERE expires<=?").run(Date.now());
  }
  linked(id: string) {
    return !!this.portal.store.db
      .prepare("SELECT 1 FROM google_identity WHERE customer=?")
      .get(id);
  }
  private create(
    email: string,
    name: string,
    salt: string,
    pwd: string,
    res: Response,
    referral?: string,
    verified?: { subject?: string; skipSetupHelp?: "yes" },
    language?: Locale,
  ) {
    const { store, options } = this.portal,
      { db } = store;
    if (!options.signupOpen) throw closed();
    if (referral && !isTrialPartner(referral, options))
      throw new Error(
        "Esta invitación ya no está activa. Vuelve a la página de registro.",
      );
    if (db.prepare("SELECT id FROM customers WHERE email=?").get(email))
      throw new Error(
        "No se pudo crear la cuenta. Si ya tienes acceso, inicia sesión.",
      );
    const max = options.maxCustomers ?? 25;
    if (!Number.isSafeInteger(max) || max < 0)
      throw new Error("La capacidad de registro está mal configurada.");
    if (
      max &&
      Number(db.prepare("SELECT count(*) n FROM customers").get()!.n) >= max
    )
      throw new Error(
        "Se alcanzó la capacidad de registro. Contacta al equipo para solicitar acceso.",
      );
    const id = randomUUID(),
      a = store.createAccount("Cuenta-" + id.slice(0, 12)),
      days = options.messagePricing ? 0 : trialDays(referral),
      now = Date.now();
    db.prepare(
      "INSERT INTO customers(id,email,name,password,salt,account,created,trial_until,terms_version,referral,locale) VALUES(?,?,?,?,?,?,?,?,?,?,?)",
    ).run(
      id,
      email,
      name,
      pwd,
      salt,
      a.id,
      now,
      days ? now + days * 86400000 : 0,
      options.messagePricing ? "2026-12-31" : "2026-12-30",
      referral ?? null,
      languagePreference(res.req) ?? locale(language),
    );
    const granted =
      verified &&
      this.outbox.enabled &&
      creditInvitation(referral) &&
      this.portal.credits?.redeem(
        id,
        email,
        this.portal.config.masterKey,
        verified.subject,
      );
    this.invalidate(email);
    this.portal.newSession(id, res);
    this.outbox.enqueue(
      email,
      "welcome",
      undefined,
      granted ? "invitation" : days,
    );
    if (verified && !verified.skipSetupHelp)
      this.outbox.setup?.enroll(id, email, now);
    this.portal.options.diagnostics?.track({
      event: "account",
      outcome: "created",
      ...(granted && { invitation: referral }),
      source: "web",
      target: "access",
    });
    return id;
  }
  private enter(id: string, email: string, res: Response) {
    this.portal.newSession(id, res);
    const { db } = this.portal.store;
    const preferred = languagePreference(res.req);
    if (preferred)
      db.prepare("UPDATE customers SET locale=? WHERE id=?").run(preferred, id);
    else if (customerLocale(db, id) === "en")
      documentLocale(res.req, res, "en");
    this.outbox.enqueue(email, "access");
    this.portal.options.diagnostics?.track({
      event: "account",
      outcome: "login",
      source: "web",
      target: "access",
    });
  }
  private replace(
    id: string,
    previous: string,
    email: string,
    salt: string,
    pwd: string,
  ) {
    const { db } = this.portal.store;
    if (
      !db
        .prepare("UPDATE customers SET password=?,salt=? WHERE id=? AND salt=?")
        .run(pwd, salt, id, previous).changes
    )
      throw invalid();
    db.prepare("DELETE FROM web_sessions WHERE user_id=?").run(id);
    this.invalidate(email);
    this.outbox.enqueue(email, "changed");
  }
  invalidate(email: string, all = false) {
    this.portal.store.clear("auth-enroll", hash(email));
    this.portal.store.clear("auth-link", hash(email));
    this.outbox.cancel(email, all);
  }
}
