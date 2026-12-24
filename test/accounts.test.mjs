import test from "node:test";
import assert from "node:assert/strict";
import {
  mkdtempSync,
  rmSync,
  mkdirSync,
  writeFileSync,
  chmodSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { generateKeyPair, SignJWT } from "jose";
import { initialize, loadConfig } from "../dist/config.js";
import { identityOptions, safeDestination } from "../dist/identity.js";
import { Service } from "../dist/service.js";
import { fakeDriver } from "./helpers.mjs";

const origin = "https://essoria.example",
  email = "private@example.test",
  password = "fictional-test-password";
const form = { email, password, name: "Taller", acceptedTerms: true };
const session = (r, name = "essoria_session") =>
  r.headers
    .getSetCookie()
    .find((s) => s.startsWith(name + "="))
    ?.split(";")[0];
const hash = (s) => createHash("sha256").update(s).digest("hex");
const pair = await generateKeyPair("RS256");
async function fixture(t, options = {}) {
  const dir = mkdtempSync(join(tmpdir(), "essoria-identity-"));
  initialize(dir);
  const mail = [];
  let calls = 0,
    nonce,
    claims = {},
    verifier;
  const google = {
    clientId: "example.apps.googleusercontent.com",
    clientSecret: "example-test-secret",
    keys: async () => pair.publicKey,
    exchange: async (url, init) => {
      calls++;
      assert.equal(url, "https://oauth2.googleapis.com/token");
      assert.equal(init.body.get("code"), "consent");
      verifier = init.body.get("code_verifier");
      const id_token = await new SignJWT({
        email: "example@gmail.com",
        email_verified: true,
        sub: "1000",
        iss: "https://accounts.google.com",
        aud: google.clientId,
        nonce,
        ...claims,
      })
        .setIssuedAt()
        .setExpirationTime("5m")
        .setProtectedHeader({ alg: "RS256" })
        .sign(pair.privateKey);
      return Response.json({ id_token });
    },
  };
  const cfg = loadConfig({
    WA_DATA_DIR: dir,
    WA_PUBLIC_URL: origin,
    WA_PORT: "0",
    WA_AUTO_START: "false",
  });
  const service = new Service(cfg, fakeDriver().factory, {
    signupOpen: true,
    commercialReady: false,
    mailer: async (m) => {
      mail.push(m);
    },
    google,
    ...options,
  });
  await service.start();
  t.after(async () => {
    await service.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const base = service.address(),
    db = service.store.db;
  const req = (p, body, cookie) =>
    fetch(base + p, {
      redirect: "manual",
      method: body ? "POST" : "GET",
      headers: {
        ...(cookie ? { cookie } : {}),
        ...(body ? { "content-type": "application/json", origin } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
  const post = (p, body, c) => req("/api/app/" + p, body, c);
  const get = (p, c) => req(p, null, c);
  const request = async (purpose, address = email, to) => {
    const r = await post("email/request", { purpose, email: address, to });
    assert.equal(r.status, 202);
    return mail.at(-1)?.text.match(/#([\w-]{43})/)?.[1];
  };
  const joinUser = async () => {
    const token = await request("register");
    return session(
      await post("email/consume", {
        purpose: "register",
        token,
        name: "Taller",
        password,
        acceptedTerms: true,
      }),
    );
  };
  const start = async (body = {}, cookie) => {
    const r = await post("google/start", body, cookie);
    const url = new URL((await r.json()).url);
    nonce = url.searchParams.get("nonce");
    const location =
      "/auth/google/callback?code=consent&state=" +
      url.searchParams.get("state");
    return {
      cookie: session(r, "essoria_google"),
      url,
      location,
      finish: () => get(location, session(r, "essoria_google")),
    };
  };
  return {
    base,
    db,
    mail,
    service,
    post,
    get,
    request,
    joinUser,
    start,
    google,
    setClaims: (v) => (claims = v),
    count: () => calls,
    proof: () => createHash("sha256").update(verifier).digest("base64url"),
  };
}

test("verified signup requires one-use mailbox proof and explicit consent before allocating capacity", async (t) => {
  const f = await fixture(t);
  assert.equal((await f.post("register", form)).status, 400);
  const token = await f.request("register");
  assert.equal(f.db.prepare("SELECT count(*) n FROM customers").get().n, 0);
  assert.ok(f.mail[0].html.includes(origin + "/confirmar#" + token));
  assert.doesNotMatch(f.mail[0].text, /fictional-test-password/);
  assert.ok(
    !JSON.stringify(
      f.db.prepare("SELECT id,account FROM slots WHERE kind='auth-link'").all(),
    ).includes(token),
  );
  const data = {
    purpose: "register",
    token,
    name: "Taller",
    password,
    acceptedTerms: true,
  };
  assert.equal(
    (await f.post("email/consume", { ...data, acceptedTerms: false })).status,
    400,
  );
  assert.equal((await f.get("/confirmar")).status, 200);
  const pair = await Promise.all([
    f.post("email/consume", data),
    f.post("email/consume", data),
  ]);
  assert.deepEqual(pair.map((r) => r.status).sort(), [200, 400]);
  assert.equal(f.mail.length, 2);
  assert.match(f.mail[1].subject, /bienvenida/);
  const cookie = session(pair.find((r) => r.ok));
  assert.equal((await f.get("/api/app/me", cookie)).status, 200);
  assert.equal(f.db.prepare("SELECT count(*) n FROM customers").get().n, 1);
  assert.equal((await f.post("email/consume", data)).status, 400);
  assert.equal(
    (await f.post("email/request", { email, purpose: "register" })).status,
    429,
  );
});
test("magic link login, password reset, expiration, deletion and browser session invalidation", async (t) => {
  const f = await fixture(t),
    first = await f.joinUser();
  const unknown = await f.post("email/request", {
    purpose: "reset",
    email: "other@example.test",
  });
  assert.equal(unknown.status, 202);
  assert.deepEqual(await unknown.json(), { ok: true });
  assert.equal(f.mail.length, 2);
  const token = await f.request("login", email, "/app/agentes");
  assert.equal(
    (await f.post("email/consume", { purpose: "reset", token, password }))
      .status,
    400,
  );
  const second = await f.post("email/consume", { purpose: "login", token });
  assert.equal((await second.json()).to, "/app/agentes");
  assert.match(f.mail.at(-1).subject, /inicio/);
  assert.equal(
    (await f.post("email/consume", { purpose: "login", token })).status,
    400,
  );
  const reset = await f.request("reset"),
    newPassword = password + "-new";
  const body = { purpose: "reset", token: reset, password: newPassword };
  assert.equal((await f.post("email/consume", body)).status, 200);
  assert.match(f.mail.at(-1).subject, /actualizó/);
  for (const c of [first, session(second)])
    assert.equal((await f.get("/api/app/me", c)).status, 401);
  assert.equal((await f.post("email/consume", body)).status, 400);
  assert.equal((await f.post("login", { email, password })).status, 400);
  const r = await f.post("login", { email, password: newPassword });
  assert.equal(r.status, 200);
  assert.equal(
    (
      await f.post(
        "delete",
        { password: newPassword, confirm: "ELIMINAR" },
        session(r),
      )
    ).status,
    200,
  );
  assert.equal(
    f.db.prepare("SELECT count(*) n FROM slots WHERE kind='auth-link'").get().n,
    0,
  );
  const expired = await f.request("register", "expired@example.test");
  f.db.prepare("UPDATE slots SET expires=1 WHERE kind='auth-link'").run();
  assert.equal(
    (
      await f.post("email/consume", {
        purpose: "register",
        token: expired,
        name: "Test",
        password,
        acceptedTerms: true,
      })
    ).status,
    400,
  );
});
test("Google OIDC checks browser binding, PKCE, state replay, subject and nonce before enrolment", async (t) => {
  const f = await fixture(t);
  const intent = await f.start({ to: "//malicious.example/" });
  assert.equal(intent.url.origin, "https://accounts.google.com");
  assert.equal(
    intent.url.searchParams.get("redirect_uri"),
    origin + "/auth/google/callback",
  );
  assert.equal(intent.url.searchParams.get("scope"), "openid email");
  assert.equal(
    (await f.get(intent.location, "essoria_google=wrong")).headers.get(
      "location",
    ),
    "/entrar?google=error",
  );
  assert.equal(f.count(), 0);
  const result = await intent.finish();
  assert.equal(result.headers.get("location"), "/alta-google");
  assert.equal(f.proof(), intent.url.searchParams.get("code_challenge"));
  const pending = session(result, "essoria_enroll");
  assert.equal(
    (await intent.finish()).headers.get("location"),
    "/entrar?google=error",
  );
  assert.equal(f.count(), 1);
  assert.equal((await f.get("/api/app/google/pending", pending)).status, 200);
  const profile = { name: "Test Google", acceptedTerms: true };
  assert.equal((await f.post("google/complete", profile)).status, 400);
  const create = await f.post("google/complete", profile, pending);
  assert.equal((await create.json()).to, "/app/conexiones");
  assert.equal((await f.post("google/complete", profile, pending)).status, 400);
  assert.equal(f.mail.length, 1);
  const sign = await (await f.start({ to: "/app/cuenta" })).finish();
  assert.equal(sign.headers.get("location"), "/app/cuenta");
  const current = await (await f.get("/api/app/me", session(sign))).json();
  assert.equal(current.identity.hasPassword, false);
  assert.ok(current.identity.googleLinked);
  assert.equal(current.user.email, "example@gmail.com");
  assert.equal(
    (await f.post("login", { email: current.user.email, password })).status,
    400,
  );
  for (const bad of [
    { nonce: "mismatch" },
    { email_verified: false },
    { iss: "https://wrong.example" },
    { aud: "other" },
    { azp: "other" },
    { email: "changed@gmail.com" },
  ]) {
    f.setClaims(bad);
    const fail = await (await f.start()).finish();
    assert.equal(fail.headers.get("location"), "/entrar?google=error");
    assert.equal(session(fail), undefined);
  }
  f.setClaims({ sub: "other", email: "thirdparty@example.test" });
  assert.equal(
    (await (await f.start()).finish()).headers.get("location"),
    "/registro?google=correo",
  );
  assert.equal(f.db.prepare("SELECT count(*) n FROM customers").get().n, 1);
});
test("matching an existing email never auto-grants Google access; the same active session must opt in", async (t) => {
  const f = await fixture(t);
  const session1 = await f.joinUser();
  f.setClaims({ email, sub: "700" });
  assert.equal(
    (await (await f.start()).finish()).headers.get("location"),
    "/entrar?google=vincular",
  );
  assert.equal((await f.post("google/start", { link: true })).status, 401);
  const pending = await f.start({ link: true }, session1);
  await f.post("logout", {}, session1);
  assert.equal(
    (await pending.finish()).headers.get("location"),
    "/app/cuenta?google=no-coincide",
  );
  const s = session(await f.post("login", { email, password }));
  assert.equal(
    (await (await f.start({ link: true }, s)).finish()).headers.get("location"),
    "/app/cuenta?google=vinculada",
  );
  const second = await (await f.start()).finish();
  assert.ok(session(second));
  const unlink = await f.post("google/unlink", { confirm: true }, s);
  assert.equal((await f.get("/api/app/me", session(second))).status, 401);
  assert.equal((await f.get("/api/app/me", session(unlink))).status, 200);
  assert.equal(
    f.db.prepare("SELECT count(*) n FROM google_identity").get().n,
    0,
  );
});
test("SMTP failures retain no plaintext link, protect account enumeration and never repeat ambiguous DATA", async (t) => {
  let count = 0;
  const f = await fixture(t, {
    mailer: async () => {
      count++;
      throw Object.assign(new Error("SMTP timeout"), {
        code: "ETIMEDOUT",
        command: "DATA",
      });
    },
  });
  const r = await f.post("email/request", { purpose: "register", email });
  assert.equal(r.status, 202);
  assert.equal(count, 1);
  assert.equal(
    f.db.prepare("SELECT state FROM mail_outbox").get().state,
    "uncertain",
  );
  assert.equal(
    f.db.prepare("SELECT count(*) n FROM slots WHERE kind='auth-mail'").get().n,
    0,
  );
  assert.equal(
    (await f.post("email/request", { purpose: "login", email })).status,
    202,
  );
  assert.equal(count, 1);
});
test("identity providers are private, optional and keep closed registration and app-local return paths", async (t) => {
  const f = await fixture(t, { signupOpen: false });
  assert.equal(
    (await f.post("email/request", { email, purpose: "register" })).status,
    400,
  );
  assert.equal(
    (await (await f.start()).finish()).headers.get("location"),
    "/solicitar-acceso",
  );
  assert.equal((await f.get("/api/app/config")).status, 200);
  assert.doesNotMatch(
    await (await f.get("/api/app/config")).text(),
    /example-test-secret|apps.googleusercontent/,
  );
  assert.match(await (await f.get("/entrar")).text(), /Continuar con Google/);
  assert.match(await (await f.get("/recuperar")).text(), /Recupera tu acceso/);
  for (const path of [
    "//malicious.test",
    "/app/../logout",
    "https://test.com",
    "/oauth/choose?request=abc&url=https://test.com",
  ]) {
    assert.equal(safeDestination(path), "/app/conexiones");
  }
  assert.equal(
    safeDestination("/oauth/choose?request=ab_123-X9"),
    "/oauth/choose?request=ab_123-X9",
  );
  const dir = f.service.config.dataDir,
    p = join(dir, "providers");
  mkdirSync(p);
  const filename = join(p, "mail.json");
  writeFileSync(
    filename,
    JSON.stringify({ user: email, pass: "example-test" }),
    { mode: 0o600 },
  );
  assert.ok(identityOptions(dir).mailer);
  if (process.platform !== "win32") {
    chmodSync(filename, 0o644);
    assert.throws(() => identityOptions(dir), /Protect provider/);
  }
});

test("review duration extends only the authorized mailbox inbox and never enables QR, owner access or payments", async (t) => {
  const meta = {
    appId: "123456",
    appSecret: "meta-test-not-real",
    verifyToken: "verification-local-test-only",
    version: "v27.0",
    pagesConfigId: "12456",
    existingConfigId: "12344",
    whatsappConfigId: "13556",
    access: "review",
    reviewers: [email],
    reviewPass: { email, through: Date.now() + 60000 },
  };
  const f = await fixture(t, { meta }),
    c = await f.joinUser();
  f.db.prepare("UPDATE customers SET trial_until=0").run();
  const me = await (await f.get("/api/app/me", c)).json();
  assert.ok(
    !me.billing.ownerAccess && !me.billing.enabled && !me.billing.accessActive,
  );
  const inbox = async () => await (await f.get("/api/app/meta", c)).json();
  assert.equal((await inbox()).enabled, true);
  meta.reviewPass.through = Date.now() - 1;
  assert.equal((await inbox()).enabled, false);
  meta.reviewPass.through = Date.now() + 60000;
  meta.access = "closed";
  assert.equal((await inbox()).enabled, false);
});

test("only confirmed relinking requires an opt-in alert, never brief cuts, pauses or recovery", async (t) => {
  const f = await fixture(t),
    cookie = await f.joinUser(),
    { connections, sessions } = f.service.portal;
  const me = await (await f.get("/api/app/me", cookie)).json(),
    id = me.user.id;
  const key = me.account.id;
  assert.equal(me.alerts.email, false);
  assert.equal(
    (await f.post("alerts", { email: true, customer: "other" }, cookie)).status,
    400,
  );
  assert.equal((await f.post("alerts", { email: true }, cookie)).status, 200);
  const count = f.mail.length;
  assert.equal(connections.enabled(id), true);
  assert.equal(connections.enabled("other"), false);
  connections.record(id, key, "qr", "interrupted", "network");
  connections.record(id, key, "qr", "interrupted", "timeout");
  assert.equal(connections.list(id).recent.length, 1);
  connections.record(id, key, "qr", "connected", "startup");
  assert.ok(connections.list(id).recent[0].ended);
  connections.record(id, key, "qr", "paused", "manual");
  await new Promise((r) => setImmediate(r));
  assert.equal(f.mail.length, count);
  connections.record(id, key, "qr", "interrupted", "network");
  connections.record(id, key, "qr", "relink", "session_closed");
  connections.record(id, key, "qr", "relink", "session_closed");
  await new Promise((r) => setImmediate(r));
  assert.equal(f.mail.length, count + 1);
  assert.equal(f.mail.at(-1).to, email);
  assert.match(f.mail.at(-1).text, /app\/conexiones/);
  assert.ok(!f.mail.at(-1).text.includes(key));
  const status = await (await f.get("/api/app/alerts", cookie)).json();
  assert.equal(status.active.length, 1);
  assert.equal(status.active[0].key, key);
  assert.equal(status.active[0].reason, "session_closed");
  assert.equal(status.recent.length, 2);
  assert.equal((await f.get("/api/app/alerts")).status, 401);
  assert.equal(connections.list("stranger").recent.length, 0);
  connections.record(id, key, "qr", "connected", "startup");
  connections.record(id, "channel", "meta", "relink", "access_expired");
  await new Promise((r) => setImmediate(r));
  assert.equal(f.mail.length, count + 2);
  assert.match(f.mail.at(-1).text, /app\/mensajes/);
  connections.remove(id, "channel");
  assert.equal(connections.list(id).active.length, 0);
  assert.equal((await f.post("alerts", { email: false }, cookie)).status, 200);
  connections.record(id, key, "qr", "relink", "session_closed");
  await new Promise((r) => setImmediate(r));
  assert.equal(f.mail.length, count + 2);
  assert.equal(connections.list(id).active.length, 1);
  connections.remove(id);
  assert.deepEqual(connections.list(id), {
    email: false,
    active: [],
    recent: [],
  });
});
