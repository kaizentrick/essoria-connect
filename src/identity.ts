import { locale, type Locale } from "./locale.js";

import { randomBytes, createHash } from "node:crypto";
import { lstatSync, readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { createRemoteJWKSet, jwtVerify, type JWTVerifyGetKey } from "jose";
import type { Request, Response } from "express";
import { z } from "zod";
import { hash, type Store } from "./store.js";
import { purelymail, type Mailer } from "./mail.js";

export type GoogleConfig = {
  clientId: string;
  clientSecret: string;
  keys?: JWTVerifyGetKey;
  exchange?: typeof fetch;
};
export type IdentityOptions = { mailer?: Mailer; google?: GoogleConfig };

export function provider<T>(
  dir: string,
  name: string,
  schema: z.ZodType<T>,
): T | undefined {
  const filename = join(dir, "providers", name + ".json");
  if (!existsSync(filename)) return;
  const meta = lstatSync(filename);
  if (!meta.isFile() || (process.platform !== "win32" && meta.mode & 0o077))
    throw new Error("Protect provider settings: " + name);
  try {
    return schema.parse(JSON.parse(readFileSync(filename, "utf8")));
  } catch {
    throw new Error("Invalid provider configuration: " + name);
  }
}
export function identityOptions(dir: string): IdentityOptions {
  const mail = provider(
    dir,
    "mail",
    z.object({ user: z.email(), pass: z.string().min(8) }).strict(),
  );
  const google = provider(
    dir,
    "google",
    z
      .object({
        clientId: z.string().endsWith(".apps.googleusercontent.com"),
        clientSecret: z.string().min(12),
      })
      .strict(),
  );
  return {
    mailer: mail ? purelymail(mail.user, mail.pass) : undefined,
    google,
  };
}
export const opaque = () => randomBytes(32).toString("base64url");
export const secureCookie = (origin: string, age: number) => ({
  path: "/",
  httpOnly: true,
  secure: origin.startsWith("https://"),
  sameSite: "lax" as const,
  maxAge: age,
});
export function cookie(req: Request, name: string) {
  return req.headers.cookie
    ?.split(";")
    .map((s) => s.trim())
    .find((s) => s.startsWith(name + "="))
    ?.slice(name.length + 1);
}
export function safeDestination(path?: string) {
  if (
    path &&
    /^(?:\/app(?:\/(?:agentes|cuenta|mensajes|canales|conexiones(?:\?instancia=[a-fA-F0-9-]{36})?))?|\/oauth\/choose\?request=[a-zA-Z0-9_-]{8,180})$/.test(
      path,
    )
  )
    return path;
  return "/app/conexiones";
}
export const loginStateTTL = 10 * 60000;
// Only an opaque browser binder goes into the SameSite=Lax cookie. The intent,
// PKCE verifier and session reference stay in encrypted, one-use storage.
export function beginFlow(
  store: Store,
  origin: string,
  res: Response,
  name: string,
  payload: object,
) {
  const state = opaque(),
    binder = opaque();
  store.db
    .prepare("DELETE FROM slots WHERE kind='browser-flow' AND expires<=?")
    .run(Date.now());
  store.put(
    "browser-flow",
    name,
    hash(state),
    { binder: hash(binder), payload },
    Date.now() + loginStateTTL,
  );
  res.cookie("essoria_" + name, binder, secureCookie(origin, loginStateTTL));
  return state;
}
export function finishFlow<T>(
  store: Store,
  origin: string,
  req: Request,
  res: Response,
  name: string,
  state: unknown,
): T {
  const binder = cookie(req, "essoria_" + name);
  if (typeof state !== "string" || !binder || !/^[\w-]{43}$/.test(state))
    throw new Error("Sesión de autorización no válida.");
  const flow = store.get<{ binder: string; payload: T }>(
    "browser-flow",
    name,
    hash(state),
  );
  if (!flow || flow.binder !== hash(binder))
    throw new Error("La autorización venció. Vuelve a intentarlo.");
  store.remove("browser-flow", name, hash(state));
  res.cookie("essoria_" + name, "", secureCookie(origin, 0));
  return flow.payload;
}
const keys = createRemoteJWKSet(
  new URL("https://www.googleapis.com/oauth2/v3/certs"),
  { timeoutDuration: 6500 },
);
type GoogleState = {
  nonce: string;
  verifier: string;
  to: string;
  session?: string;
  ref?: string;
};
export class GoogleLogin {
  constructor(
    private store: Store,
    private origin: string,
    private conf: GoogleConfig,
  ) {}
  private get redirect() {
    return this.origin + "/auth/google/callback";
  }
  start(res: Response, to: string, session?: string, ref?: string) {
    const verifier = opaque(),
      nonce = opaque();
    const state = beginFlow(this.store, this.origin, res, "google", {
      verifier,
      nonce,
      to: safeDestination(to),
      session,
      ref,
    });
    const params = new URLSearchParams({
      client_id: this.conf.clientId,
      redirect_uri: this.redirect,
      scope: "openid email",
      response_type: "code",
      prompt: "select_account",
      state,
      nonce,
      code_challenge: createHash("sha256").update(verifier).digest("base64url"),
      code_challenge_method: "S256",
    });
    return "https://accounts.google.com/o/oauth2/v2/auth?" + params;
  }
  async finish(req: Request, res: Response) {
    const intent = finishFlow<GoogleState>(
      this.store,
      this.origin,
      req,
      res,
      "google",
      req.query.state,
    );
    const code = z.string().min(1).max(4096).parse(req.query.code);
    const token = await (this.conf.exchange ?? fetch)(
      "https://oauth2.googleapis.com/token",
      {
        method: "POST",
        redirect: "error",
        signal: AbortSignal.timeout(9000),
        body: new URLSearchParams({
          code,
          client_id: this.conf.clientId,
          client_secret: this.conf.clientSecret,
          code_verifier: intent.verifier,
          grant_type: "authorization_code",
          redirect_uri: this.redirect,
        }),
      },
    );
    if (!token.ok) throw new Error("Google no autorizó esta cuenta.");
    const { id_token } = z
      .object({ id_token: z.string().max(20000) })
      .parse(await token.json());
    const { payload } = await jwtVerify(id_token, this.conf.keys ?? keys, {
      algorithms: ["RS256"],
      issuer: ["https://accounts.google.com", "accounts.google.com"],
      audience: this.conf.clientId,
      requiredClaims: ["exp", "iat", "sub", "nonce", "email", "email_verified"],
      maxTokenAge: "10m",
      clockTolerance: 15,
    });
    if (
      payload.nonce !== intent.nonce ||
      payload.email_verified !== true ||
      (payload.azp !== undefined && payload.azp !== this.conf.clientId) ||
      (Array.isArray(payload.aud) &&
        payload.aud.length > 1 &&
        payload.azp !== this.conf.clientId)
    )
      throw new Error("Cuenta no verificada.");
    const email = z.email().max(200).parse(payload.email).toLowerCase();
    const authority =
      email.endsWith("@gmail.com") ||
      (typeof payload.hd === "string" && !!payload.hd);
    return {
      subject: z.string().min(1).max(255).parse(payload.sub),
      email,
      authority,
      session: intent.session,
      ref: intent.ref,
      to: intent.to,
    };
  }
}

export function languagePreference(req: Request) {
  const value = cookie(req, "essoria_locale");
  return value === "es" || value === "en" ? value : undefined;
}
export function requestLocale(req: Request): Locale {
  return locale(languagePreference(req));
}

// Explicit document choices outrank the browser preference. Never infer a
// language from the user's agent, region or the contents of a conversation.
export function documentLocale(req: Request, res: Response, explicit?: Locale) {
  const lang =
    explicit ??
    (req.query.lang === "en" || req.query.lang === "es"
      ? req.query.lang
      : requestLocale(req));
  res.set("Content-Language", lang);
  if (
    (explicit || req.query.lang === lang) &&
    languagePreference(req) !== lang
  ) {
    res.cookie("essoria_locale", lang, {
      path: "/",
      secure: req.secure,
      sameSite: "lax",
      maxAge: 365 * 86400000,
    });
  }
  return lang;
}
