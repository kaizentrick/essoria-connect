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
import { portalOptions } from "../dist/portal.js";
import { Credits } from "../dist/credits.js";
import { Diagnostics } from "../dist/diagnostics.js";
import { customerLocale } from "../dist/locale.js";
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
  const request = async (purpose, address = email, to, ref) => {
    const r = await post("email/request", { purpose, email: address, to, ref });
    assert.equal(r.status, 202);
    return mail.at(-1)?.text.match(/#([\w-]{43})/)?.[1];
  };
  const joinUser = async (address, ref) => {
    const token = await request("register", address, undefined, ref);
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
    req,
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

test("brand invitations are opt-in, exact, and limited to new registrations", async (t) => {
  const ref = "kaizentrick";
  const options = portalOptions({
    ESSORIA_SIGNUP_OPEN: "true",
    ESSORIA_TRIAL_PARTNERS: "kaizentrick, studio-2",
  });
  const f = await fixture(t, { ...options, mailer: undefined });
  const page = async (query) => (await f.get("/registro" + query)).text();
  const offer = await page("?ref=kaizentrick");
  assert.match(offer, /KaizenTrick · 30 días sin tarjeta/);
  for (const url of ["/precios", "/terminos", "/guias/dos-numeros-whatsapp"]) {
    const html = await (await f.get(url)).text();
    assert.match(html, /sin tope mensual|no tienen tope mensual/);
    assert.doesNotMatch(html, /100 solicitudes|null solicitudes/);
  }
  assert.doesNotMatch(
    offer,
    /solicitudes de envío|prueba privada|120 por hora/,
  );
  assert.match(offer, /name="ref" value="kaizentrick"/);
  for (const query of [
    "",
    "?ref=unknown",
    "?ref=kaizentrick&ref=studio-2",
    "?ref=%22%3Cscript%3E",
  ]) {
    const normal = await page(query);
    assert.match(normal, /7 días sin tarjeta/);
    assert.doesNotMatch(normal, /name="ref"|30 días sin tarjeta/);
  }
  assert.doesNotMatch(
    await (await f.get("/api/app/config")).text(),
    /kaizentrick|studio-2/i,
  );
  assert.equal(
    (await f.post("register", { ...form, ref: "unknown" })).status,
    400,
  );
  assert.equal(
    (await f.post("register", { ...form, ref, trialDays: 365 })).status,
    400,
  );
  const created = await f.post("register", { ...form, ref });
  assert.equal(created.status, 201);
  const me = await (await f.get("/api/app/me", session(created))).json();
  assert.equal(me.billing.trialDays, 30);
  assert.equal(me.billing.numberLimit, 1);
  assert.equal(me.billing.trialSendRequests, null);
  assert.equal(me.usage.monthlyLimit, 5000);
  assert.equal(me.billing.enabled, false);
  assert.doesNotMatch(JSON.stringify(me), /kaizentrick|studio-2/i);
  assert.equal(
    (await f.post("register", { ...form, ref: "studio-2" })).status,
    400,
  );
  const [user] = f.service.portal.operatorUsers().users;
  assert.equal(user.referral, ref);
  assert.equal(user.trialUntil - user.created, 30 * 86400000);
  assert.equal(
    (await f.post("register", { ...form, email: "normal@example.test" }))
      .status,
    201,
  );
  const [normal] = f.service.portal.operatorUsers().users;
  assert.equal(normal.referral, null);
  assert.equal(normal.trialUntil - normal.created, 7 * 86400000);
});

test("standard and invited accounts can send past 100 by QR until expiry, with paid pacing and a separate official allowance", async (t) => {
  const f = await fixture(t, { trialPartners: ["kaizentrick"] });
  const me = async (cookie) => (await f.get("/api/app/me", cookie)).json();
  const cookies = [
    await f.joinUser(email),
    await f.joinUser("invited@example.test", "kaizentrick"),
  ];
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  for (const [index, cookie] of cookies.entries()) {
    const { account, billing } = await me(cookie);
    assert.equal(billing.trialDays, index ? 30 : 7);
    assert.equal(billing.numberLimit, 1);
    const send = (id) => f.service.portal.checkSend(account.id, String(id));
    for (let i = 1; i <= 120; i++) {
      send(i);
      send(i);
      t.mock.timers.tick(3000);
    }
    assert.throws(() => send(121), /Espera/);
    t.mock.timers.tick(3600000 - 120 * 3000);
    send(121);
    assert.throws(() => send(122), /Espera/);
    const after = await me(cookie);
    assert.equal(after.billing.qrUsed, 121);
    assert.deepEqual(after.usage, { requests: 0, monthlyLimit: 5000 });
    f.db
      .prepare("UPDATE customers SET trial_until=0 WHERE account=?")
      .run(account.id);
    assert.throws(() => send(122), /acceso activo/);
  }
});

test("social invitations name Essoria and preserve each enabled source for the operator", async (t) => {
  const trialPartners = [
    "essoria-linktree",
    "essoria-facebook",
    "essoria-linkedin",
    "essoria-instagram",
    "essoria-tiktok",
  ];
  const f = await fixture(t, { trialPartners });
  for (const ref of trialPartners) {
    const via = ref.slice("essoria-".length);
    const page = await f.get(
      via === "linktree" ? "/linktree" : "/linktree?via=" + via,
    );
    assert.equal(page.status, 200);
    assert.equal(page.headers.get("cache-control"), "no-store, no-transform");
    assert.equal(page.headers.get("set-cookie"), null);
    const html = await page.text();
    assert.ok(html.includes(`rel="canonical" href="${origin}/linktree"`));
    assert.match(html, /Probar 30 días gratis/);
    assert.match(html, /Sin tarjeta · Cuentas nuevas/);
    assert.doesNotMatch(html, /7 días|href="\/registro"/);
    const [href] = [...html.matchAll(/href="(\/registro[^"]*)"/g)].map(
      (m) => m[1],
    );
    assert.equal(href, "/registro?ref=" + ref);
    for (const dest of ["/producto", "/agentes", "/contacto"]) {
      const path = dest + "?via=" + via;
      assert.ok(html.includes(`href="${path}"`));
      const next = await (await f.get(path)).text();
      assert.ok(next.includes(`href="${href}"`));
      assert.doesNotMatch(next, /href="\/registro"/);
    }
    const offer = await (await f.get(href)).text();
    assert.match(offer, /Essoria · 30 días sin tarjeta/);
    assert.ok(offer.includes(`name="ref" value="${ref}"`));
    assert.doesNotMatch(
      offer,
      /solicitudes de envío|prueba privada|120 por hora/,
    );
    const email = ref + "@example.test";
    assert.ok(await f.joinUser(email, ref));
    const user = f.service.portal
      .operatorUsers()
      .users.find((u) => u.email === email);
    assert.equal(user.referral, ref);
    assert.equal(user.trialUntil - user.created, 30 * 86400000);
  }
  const unknown = await (await f.get("/registro?ref=essoria-other")).text();
  assert.match(unknown, /7 días sin tarjeta/);
  assert.doesNotMatch(unknown, /name="ref"/);
});

test("invitations follow public links through the guides without changing a separate visit", async (t) => {
  const f = await fixture(t, {
    trialPartners: ["essoria-instagram", "essoria-facebook", "kaizentrick"],
  });
  const follow = async (html, destination) => {
    const href = [...html.matchAll(/<a [^>]*?href="([^"]+)"/g)]
      .map((m) => m[1])
      .find((path) => path.split("?")[0] === destination);
    assert.ok(href, "missing link to " + destination);
    const response = await f.get(href);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("set-cookie"), null);
    return response.text();
  };
  const check = async (entry, ref) => {
    let html = await (await f.get(entry)).text();
    if (entry.startsWith("/linktree")) html = await follow(html, "/agentes");
    for (const path of [
      "/guias",
      "/guias/whatsapp-chatgpt",
      "/docs",
      "/",
      "/precios",
      "/guias/dos-numeros-whatsapp",
    ]) {
      html = await follow(html, path);
      assert.ok(
        html.includes('href="/registro?ref=' + ref + '"'),
        path + " lost " + ref,
      );
      assert.doesNotMatch(
        html,
        /href="\/registro"|7 días (de prueba|sin tarjeta)/,
      );
      assert.ok(html.includes('rel="canonical" href="' + origin + path + '"'));
      if (
        path === "/" ||
        path === "/precios" ||
        path.endsWith("dos-numeros-whatsapp")
      )
        assert.match(html, /30 días (de prueba|sin tarjeta)/);
    }
    const offer = await follow(html, "/registro");
    assert.ok(offer.includes('name="ref" value="' + ref + '"'));
    assert.match(offer, /30 días sin tarjeta/);
    const login = await follow(offer, "/entrar");
    assert.ok(login.includes('data-ref="' + ref + '"'));
    assert.doesNotMatch(login, /name="ref"|30 días sin tarjeta/);
    const back = await follow(login, "/registro");
    assert.ok(back.includes('name="ref" value="' + ref + '"'));
  };
  await Promise.all([
    check("/linktree?via=instagram&utm_source=example", "essoria-instagram"),
    check("/linktree?via=facebook", "essoria-facebook"),
    check("/registro?ref=kaizentrick", "kaizentrick"),
  ]);
  for (const query of [
    "",
    "?via=linkedin",
    "?via=instagram&via=facebook",
    "?ref=unknown",
    "?ref=kaizentrick&via=instagram",
  ]) {
    const page = await (await f.get("/precios" + query)).text();
    assert.match(page, /7 días sin tarjeta/);
    assert.doesNotMatch(page, /[?](?:ref|via)=/);
    for (const url of ["/registro", "/entrar", "/linktree"]) {
      const other = await (await f.get(url + query)).text();
      assert.doesNotMatch(
        other,
        /30 días|name="ref"|data-ref=|[?](?:ref|via)=/,
      );
    }
  }
});

test("profile links cannot grant a disabled offer, inject a source or reopen signup", async (t) => {
  const trialPartners = [
    "kaizentrick",
    "essoria-linktree",
    "essoria-facebook",
    "essoria-other",
  ];
  const f = await fixture(t, { trialPartners });
  for (const query of [
    "via=linkedin",
    "via=kaizentrick",
    "via=other",
    "via=facebook&via=linktree",
    "via=facebook&ref=kaizentrick",
    "via=%22%3E%3Cscript%3E",
  ]) {
    const html = await (await f.get("/linktree?" + query)).text();
    assert.match(html, /Probar 7 días gratis/);
    assert.doesNotMatch(html, /30 días|\?ref=|\?via=|<script>/);
  }
  const plain = await (await f.get("/producto")).text();
  assert.match(plain, /href="\/registro"/);
  assert.doesNotMatch(plain, /registro\?ref=/);
  const closed = await fixture(t, { signupOpen: false, trialPartners });
  const html = await (await closed.get("/linktree?via=facebook")).text();
  assert.match(html, /href="\/solicitar-acceso"/);
  assert.doesNotMatch(html, /días gratis|30 días|href="\/registro/);
});

test("email enrolment binds the invitation to the one-use link across devices", async (t) => {
  const f = await fixture(t, { trialPartners: ["studio-2", "kaizentrick"] });
  const token = await f.request("register", email, "/app/agentes", "studio-2");
  const data = {
    purpose: "register",
    token,
    name: form.name,
    password,
    acceptedTerms: true,
  };
  assert.equal(
    (await f.post("email/consume", { ...data, ref: "kaizentrick" })).status,
    400,
  );
  const created = await f.post("email/consume", data);
  assert.equal((await created.json()).to, "/app/agentes");
  assert.equal((await f.post("email/consume", data)).status, 400);
  assert.equal(f.mail.length, 2);
  for (const m of f.mail) {
    assert.match(m.text, /30 días de prueba sin tarjeta/);
    assert.doesNotMatch(m.html, /studio-2/);
  }
  const [user] = f.service.portal.operatorUsers().users;
  assert.equal(user.referral, "studio-2");
  assert.equal(user.trialUntil - user.created, 30 * 86400000);
});

test("Google preserves the invitation privately and cannot reassign it on subsequent logins", async (t) => {
  const f = await fixture(t, { trialPartners: ["kaizentrick", "studio-2"] });
  const intent = await f.start({ ref: "kaizentrick" });
  assert.doesNotMatch(intent.url.href, /kaizentrick/);
  const callback = await intent.finish();
  const pending = session(callback, "essoria_enroll");
  assert.equal(
    (await (await f.get("/api/app/google/pending", pending)).json()).trialDays,
    30,
  );
  const profile = { name: "Taller", acceptedTerms: true };
  assert.equal((await f.post("google/complete", profile, pending)).status, 201);
  const [initial] = f.service.portal.operatorUsers().users;
  assert.equal(initial.referral, "kaizentrick");
  assert.equal(initial.trialUntil - initial.created, 30 * 86400000);
  assert.ok(session(await (await f.start({ ref: "studio-2" })).finish()));
  assert.deepEqual(f.service.portal.operatorUsers().users, [initial]);
  f.setClaims({ sub: "another", email: "other@example.test" });
  assert.equal(
    (await (await f.start({ ref: "kaizentrick" })).finish()).headers.get(
      "location",
    ),
    "/registro?google=correo&ref=kaizentrick",
  );
});

const invitation = {
  messagePricing: true,
  trialPartners: ["essoria-invitacion", "essoria-messenger", "essoria-grupos"],
};

test("Linktree and KaizenTrick preserve the source and grant a single shared balance on verification", async (t) => {
  const sources = ["linktree", "facebook", "instagram", "linkedin", "tiktok"];
  const refs = [...sources.map((s) => "essoria-" + s), "kaizentrick"];
  const f = await fixture(t, {
    messagePricing: true,
    trialPartners: [...refs, ...invitation.trialPartners, "other"],
  });
  for (const ref of refs) {
    const signup = "/registro?ref=" + ref;
    if (ref !== "kaizentrick") {
      const via = ref.slice("essoria-".length);
      const html = await (
        await f.get(via === "linktree" ? "/linktree" : "/linktree?via=" + via)
      ).text();
      assert.match(
        html,
        /1,000 créditos gratis<small>Sin caducidad · Sin tarjeta/,
      );
      assert.ok(html.includes(`href="${signup}"`));
      assert.ok(html.includes(`href="/agentes?via=${via}"`));
      assert.doesNotMatch(html, /30 días|50 envíos/);
    }
    for (const path of ["/", "/precios", "/guias/dos-numeros-whatsapp"]) {
      const page = await (await f.get(path + "?ref=" + ref)).text();
      assert.match(page, /1,000(?:<\/strong>)? créditos/);
      assert.ok(page.includes(`href="${signup}"`));
      assert.doesNotMatch(page, /acceso-meta|compra una recarga en Mi cuenta/);
    }
    const form = await (await f.get(signup)).text();
    assert.match(form, /1,000<\/span> créditos gratis/);
    assert.ok(form.includes(`name="ref" value="${ref}"`));
    assert.doesNotMatch(form, /30 días|50 envíos|class="topbar"/);
    const cookie = await f.joinUser(ref + "@example.test", ref);
    const { billing } = await (await f.get("/api/app/me", cookie)).json();
    assert.equal(billing.balance.remaining, 1000);
    assert.equal(billing.balance.renews, null);
    assert.equal(billing.numberLimit, null);
    assert.equal(billing.trialDays, 0);
    assert.match(f.mail.at(-1).text, /1,000 créditos sin caducidad/);
  }
  assert.deepEqual(
    f.service.portal
      .operatorUsers()
      .users.map((u) => u.referral)
      .sort(),
    refs.sort(),
  );
  for (const path of [
    "/",
    "/precios",
    "/registro",
    "/registro?ref=other",
    "/linktree?via=other",
    "/linktree?via=facebook&ref=kaizentrick",
  ]) {
    const page = await (await f.get(path)).text();
    assert.match(page, /50 envíos/);
    assert.doesNotMatch(
      page,
      /1,000(?:<\/span>)? créditos|acceso-meta|Pide acceso/,
    );
  }
  const off = await fixture(t, invitation);
  assert.doesNotMatch(
    await (await off.get("/linktree?via=facebook")).text(),
    /1,000|\?ref=/,
  );
  assert.equal(
    (
      await off.post("email/request", {
        purpose: "register",
        email,
        ref: "kaizentrick",
      })
    ).status,
    400,
  );
});

test("the invitation is opt-in and only its three validated sources reach registration", async (t) => {
  const f = await fixture(t, invitation);
  for (const [suffix, ref] of [
    ["", "essoria-invitacion"],
    ["?via=messenger", "essoria-messenger"],
    ["?via=facebook&fbclid=ignored", "essoria-grupos"],
  ]) {
    const r = await f.get("/invitacion" + suffix);
    assert.equal(r.status, 200);
    assert.equal(r.headers.get("x-robots-tag"), "noindex");
    const body = await r.text();
    assert.match(body, /1,000 créditos gratis/);
    assert.match(body, /Sin caducidad/);
    assert.match(body, /Continuar con Google/);
    assert.ok(body.includes(`name="ref" value="${ref}"`));
    assert.ok(body.includes(`href="/entrar?ref=${ref}"`));
    assert.doesNotMatch(body, /50 envíos|30 días|ignored/);
    assert.match(await (await f.get("/registro?ref=" + ref)).text(), /1,000/);
  }
  for (const suffix of [
    "?via=x",
    "?via=constructor",
    "?via=messenger&via=facebook",
    "?via=facebook&ref=other",
  ]) {
    assert.equal(
      (await f.get("/invitacion" + suffix)).headers.get("location"),
      "/registro",
    );
  }
  assert.match(await (await f.get("/registro")).text(), /50 envíos/);
  const off = await fixture(t, { messagePricing: true });
  const legacy = await fixture(t, { ...invitation, messagePricing: false });
  assert.doesNotMatch(
    await (await legacy.get("/registro?ref=essoria-grupos")).text(),
    /30 días|1,000/,
  );
  assert.equal(
    (
      await legacy.post("email/request", {
        purpose: "register",
        email,
        ref: "essoria-grupos",
      })
    ).status,
    400,
  );
  assert.equal(
    (await off.get("/invitacion")).headers.get("location"),
    "/registro",
  );
  assert.equal(
    (
      await off.post("email/request", {
        purpose: "register",
        email,
        ref: "essoria-invitacion",
      })
    ).status,
    400,
  );
  const closed = await fixture(t, { ...invitation, signupOpen: false });
  assert.equal(
    (await closed.get("/invitacion")).headers.get("location"),
    "/solicitar-acceso",
  );
  const local = await fixture(t, { ...invitation, mailer: undefined });
  const r = await local.post("register", {
    ...form,
    ref: "essoria-invitacion",
  });
  assert.equal(
    (await (await local.get("/api/app/me", session(r))).json()).billing.balance
      .remaining,
    50,
  );
  const google = await local.start({ ref: "essoria-invitacion" });
  const pending = session(await google.finish(), "essoria_enroll");
  assert.equal(
    (await (await local.get("/api/app/google/pending", pending)).json())
      .credits,
    undefined,
  );
  const signup = await local.post(
    "google/complete",
    { name: form.name, acceptedTerms: true },
    pending,
  );
  assert.equal(
    (await (await local.get("/api/app/me", session(signup))).json()).billing
      .balance.remaining,
    50,
  );
});

test("verified email grants a single non-expiring balance, independent of purchases and aliases", async (t) => {
  const events = [];
  const diagnostics = new Diagnostics([
    {
      write() {},
      close: async () => {},
      operation: ({ activity }) => events.push(activity),
    },
  ]);
  const f = await fixture(t, {
    ...invitation,
    diagnostics,
    trialPartners: [...invitation.trialPartners, "kaizentrick"],
  });
  const addr = "first.last+invite@gmail.com";
  const ref = "essoria-messenger";
  const token = await f.request("register", addr, undefined, ref);
  const claims = () =>
    f.db.prepare("SELECT COUNT(*) n FROM invitation_credits").get().n;
  assert.equal(claims(), 0);
  const data = {
    purpose: "register",
    token,
    password,
    name: form.name,
    acceptedTerms: true,
  };
  assert.equal(
    (await f.post("email/consume", { ...data, credits: 50000 })).status,
    400,
  );
  const s = session(await f.post("email/consume", data));
  assert.equal((await f.post("email/consume", data)).status, 400);
  const { user, billing } = await (await f.get("/api/app/me", s)).json();
  assert.equal(billing.trialDays, 0);
  assert.equal(billing.numberLimit, null);
  assert.equal(billing.balance.remaining, 1000);
  assert.equal(billing.balance.renews, null);
  assert.equal(billing.hasCustomer, false);
  assert.equal(f.service.portal.operatorUsers().users[0].referral, ref);
  assert.equal(
    f.db.prepare("SELECT COUNT(*) n FROM message_orders").get().n,
    0,
  );
  for (const m of f.mail) {
    assert.match(m.text, /1,000 créditos sin caducidad/);
    assert.doesNotMatch(m.html, /50 envíos|30 días|essoria-messenger/);
  }
  const meter = f.service.portal.credits;
  meter.reserve(user.id, "outgoing");
  meter.settle("outgoing", true);
  meter.settle("outgoing", true);
  meter.reserve(user.id, "failed");
  meter.settle("failed", false);
  assert.equal(meter.balance(user.id).remaining, 999);
  f.db
    .prepare(
      "INSERT INTO message_orders(id,user_id,messages,cents,created,state,credited) VALUES('purchase',?,500,600,?,'paid',500)",
    )
    .run(user.id, Date.now());
  assert.equal(meter.balance(user.id).remaining, 1499);
  f.db.exec("UPDATE message_orders SET credited=0 WHERE id='purchase'");
  assert.equal(meter.balance(user.id).remaining, 999);
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() + 400 * 86400000 });
  assert.equal(
    new Credits(f.service.portal.accounts.outbox).balance(user.id).remaining,
    999,
  );
  t.mock.timers.reset();
  assert.equal(
    (await f.post("delete", { password, confirm: "ELIMINAR" }, s)).status,
    200,
  );
  const claim = f.db.prepare("SELECT * FROM invitation_credits").get();
  assert.equal(claim.user_id, null);
  assert.equal(claim.email_key.length, 32);
  const again = await f.joinUser("firstlast@googlemail.com", "kaizentrick");
  assert.equal(
    (await (await f.get("/api/app/me", again)).json()).billing.balance
      .remaining,
    50,
  );
  assert.equal(claims(), 1);
  assert.match(f.mail.at(-1).text, /50 envíos/);
  f.setClaims({ email: "firstlast@gmail.com" });
  const attempt = await f.start({ ref: "essoria-invitacion" });
  const pending = session(await attempt.finish(), "essoria_enroll");
  const google = await (await f.get("/api/app/google/pending", pending)).json();
  assert.equal(google.email, "firstlast@gmail.com");
  assert.equal(google.credits, undefined);
  const repeated = await f.post(
    "google/complete",
    { name: form.name, acceptedTerms: true },
    pending,
  );
  assert.equal(
    (await (await f.get("/api/app/me", session(repeated))).json()).billing
      .balance.remaining,
    50,
  );
  assert.equal(claims(), 1);
  diagnostics.track({ event: "account", outcome: "created", invitation: addr });
  assert.deepEqual(
    events.filter((e) => e.invitation),
    [
      {
        event: "account",
        outcome: "created",
        source: "web",
        target: "access",
        invitation: ref,
      },
    ],
  );
});

test("Google activation grants credits only at completion, never on login or in addition to the monthly quota", async (t) => {
  const f = await fixture(t, invitation);
  const start = await f.start({ ref: "essoria-grupos" });
  assert.doesNotMatch(start.url.href, /essoria-grupos/);
  const pending = session(await start.finish(), "essoria_enroll");
  const offer = await (await f.get("/api/app/google/pending", pending)).json();
  assert.equal(offer.credits, 1000);
  assert.equal(offer.trialDays, 0);
  const data = { name: form.name, acceptedTerms: true };
  const created = await f.post("google/complete", data, pending);
  assert.equal(created.status, 201);
  assert.equal((await f.post("google/complete", data, pending)).status, 400);
  const { user, billing } = await (
    await f.get("/api/app/me", session(created))
  ).json();
  assert.equal(billing.balance.remaining, 1000);
  assert.equal(
    f.db
      .prepare("SELECT length(google_key) AS size FROM invitation_credits")
      .get().size,
    32,
  );
  const login = session(
    await (await f.start({ ref: "essoria-messenger" })).finish(),
  );
  assert.equal(
    (await (await f.get("/api/app/me", login)).json()).billing.balance
      .remaining,
    1000,
  );
  assert.equal(
    f.service.portal.operatorUsers().users[0].referral,
    "essoria-grupos",
  );
  const meter = f.service.portal.credits;
  f.db
    .prepare(
      "WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<999) INSERT INTO message_sends SELECT 'used-'||i,?,'paid',1 FROM n",
    )
    .run(user.id);
  meter.reserve(user.id, "last");
  assert.throws(() => meter.reserve(user.id, "too many"), {
    code: "message_limit",
  });
  assert.equal(meter.balance(user.id).graceEnds, null);
  meter.settle("last", true);
  assert.equal(meter.balance(user.id).remaining, 0);
  assert.ok(meter.balance(user.id).graceEnds > Date.now() + 14 * 86400000);
});

test("inactive brands and closed signup never grant a promotion", async (t) => {
  const ref = "kaizentrick";
  const f = await fixture(t);
  assert.doesNotMatch(
    await (await f.get("/registro?ref=" + ref)).text(),
    /name="ref"/,
  );
  assert.equal(
    (await f.post("email/request", { email, purpose: "register", ref })).status,
    400,
  );
  const closed = await fixture(t, { signupOpen: false, trialPartners: [ref] });
  assert.doesNotMatch(
    await (await closed.get("/registro?ref=" + ref)).text(),
    /id="auth-form"|30 días sin tarjeta/,
  );
  assert.equal(
    (await closed.post("email/request", { email, purpose: "register", ref }))
      .status,
    400,
  );
  assert.equal(
    (await (await closed.start({ ref })).finish()).headers.get("location"),
    "/solicitar-acceso",
  );
  assert.equal(closed.service.portal.operatorUsers().users.length, 0);
});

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
  assert.match(f.mail.at(-1).text, /app\/canales/);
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

test("English documents and language switches keep only valid public attribution", async (t) => {
  const networks = ["linktree", "instagram", "linkedin", "facebook", "tiktok"];
  const f = await fixture(t, {
    messagePricing: true,
    trialPartners: [
      ...invitation.trialPartners,
      "kaizentrick",
      ...networks.map((n) => "essoria-" + n),
    ],
  });
  const en = "essoria_locale=en";
  for (const url of [
    "/en",
    "/en/",
    "/en/product/",
    "/en/guides",
    "/en/sign-up",
    "/en/sign-in",
    "/en/forgot-password",
    "/en/reset-password",
    "/en/access",
    "/en/confirm",
    "/en/google-sign-up",
  ]) {
    const r = await f.get(url);
    assert.equal(r.status, 200, url);
    assert.equal(session(r, "essoria_locale"), en);
    const html = await r.text();
    assert.match(html, /<html lang="en">/);
    assert.ok(html.includes('data-language="es"'));
  }
  assert.equal(
    (await f.get("/producto?via=instagram", en)).headers.get("location"),
    "/en/product?via=instagram",
  );
  assert.equal((await f.get("/producto/")).status, 200);
  const es = await f.get("/?lang=es", en);
  assert.equal(es.headers.get("content-language"), "es");
  assert.equal(session(es, "essoria_locale"), "essoria_locale=es");
  assert.equal(
    (await f.get("/", "essoria_locale=english")).headers.get(
      "content-language",
    ),
    "es",
  );
  const home = await (await f.get("/en/")).text();
  assert.match(home, /50 free sends/);
  assert.doesNotMatch(
    home,
    /href="[^"]*(?:meta-access|acceso-meta)"|1,000 free credits/,
  );
  for (const via of networks) {
    const linktree = await (await f.get("/en/linktree?via=" + via)).text();
    const ref = "essoria-" + via;
    assert.ok(
      linktree.includes('href="/linktree?via=' + via + '&amp;lang=es"'),
    );
    assert.ok(linktree.includes('href="/en/sign-up?ref=' + ref + '"'));
    assert.ok(linktree.includes('href="/en/agents?via=' + via + '"'));
    const reading = await (await f.get("/en/agents?via=" + via)).text();
    assert.ok(reading.includes('href="/en/guides?ref=' + ref + '"'));
    const login = await (await f.get("/en/sign-in?ref=" + ref)).text();
    assert.ok(login.includes('href="/en/sign-up?ref=' + ref + '"'));
    assert.ok(login.includes('data-ref="' + ref + '"'));
    const signup = await (await f.get("/en/sign-up?ref=" + ref)).text();
    assert.ok(signup.includes('name="ref" value="' + ref + '"'));
    assert.ok(signup.includes('href="/registro?ref=' + ref + '&amp;lang=es"'));
  }
  for (const [via, ref] of Object.entries({
    directo: "essoria-invitacion",
    facebook: "essoria-grupos",
    messenger: "essoria-messenger",
  })) {
    const invite = await f.get("/en/invitation?via=" + via);
    assert.equal(invite.headers.get("x-robots-tag"), "noindex");
    const html = await invite.text();
    assert.ok(html.includes('href="/invitacion?via=' + via + '&amp;lang=es"'));
    assert.ok(html.includes('name="ref" value="' + ref + '"'));
    assert.match(html, /1,000<\/span> free credits/);
    assert.match(html, /No expiration/);
    assert.doesNotMatch(html, /50 free sends|30 days free/);
  }
  for (const via of [
    "?ref=essoria-grupos",
    "?via=facebook&via=messenger",
    "?via=other",
    "?via=instagram&ref=kaizentrick",
  ]) {
    const r = await f.get("/en/invitation" + via);
    assert.equal(r.headers.get("location"), "/en/sign-up");
  }
  const closed = await fixture(t, { signupOpen: false, messagePricing: true });
  assert.match(
    await (await closed.get("/en/sign-up")).text(),
    /Request access/,
  );
  assert.equal(
    (await closed.get("/en/invitation")).headers.get("location"),
    "/en/request-access",
  );
});

test("English signup requires verification, applies one balance and isolates language by customer", async (t) => {
  const f = await fixture(t, invitation),
    en = "essoria_locale=en";
  const ref = "essoria-messenger";
  const sent = await f.post(
    "email/request",
    { purpose: "register", email, ref },
    en,
  );
  assert.equal(sent.status, 202);
  assert.equal(f.db.prepare("SELECT count(*) n FROM customers").get().n, 0);
  const initial = f.mail.at(-1);
  assert.match(initial.text, /1,000 credits that never expire/);
  const token = initial.text.match(/\/en\/confirm#([\w-]{43})/)[1];
  const data = {
    purpose: "register",
    name: "Mi Taller",
    acceptedTerms: true,
    password,
    token,
  };
  const s = session(await f.post("email/consume", data));
  assert.ok(s);
  assert.equal((await f.post("email/consume", data)).status, 400);
  assert.match(f.mail.at(-1).subject, /Welcome to Essoria/);
  assert.match(f.mail.at(-1).text, /1,000 credits that never expire/);
  assert.match(f.mail.at(-1).text, /\/app\/conexiones\?lang=en/);
  const me = async (cookie) =>
    await (await f.get("/api/app/me", cookie)).json();
  const first = await me(s);
  assert.equal(first.user.name, "Mi Taller");
  assert.equal(customerLocale(f.db, first.user.id), "en");
  assert.equal(customerLocale(f.db, "missing"), "es");
  assert.equal(first.billing.balance.remaining, 1000);
  assert.equal(first.billing.balance.renews, null);
  const pref = (addr) =>
    f.db.prepare("SELECT locale FROM customers WHERE email=?").get(addr).locale;
  assert.equal(pref(email), "en");
  const other = "second@example.test";
  const another = await f.joinUser(other);
  assert.equal(pref(other), "es");
  assert.equal((await me(another)).billing.balance.remaining, 50);
  const signin = await f.post("login", { email, password });
  assert.equal(session(signin, "essoria_locale"), en);
  assert.match(f.mail.at(-1).html, /<html lang="en">/);
  assert.equal((await f.post("locale", { locale: "en" })).status, 401);
  for (const body of [
    { locale: "fr" },
    { locale: "en", customer: first.user.id },
    { lang: "es" },
  ])
    assert.equal((await f.post("locale", body, another)).status, 400);
  assert.equal((await f.post("locale", { locale: "en" }, another)).status, 200);
  assert.equal(pref(other), "en");
  assert.equal((await f.post("locale", { locale: "es" }, s)).status, 200);
  assert.equal(pref(email), "es");
  assert.equal(customerLocale(f.db, first.user.id), "es");
  assert.equal(customerLocale(f.db, (await me(another)).user.id), "en");
  assert.equal(pref(other), "en");
  assert.deepEqual((await me(s)).billing.balance, first.billing.balance);
  assert.equal(
    f.db.prepare("SELECT COUNT(*) n FROM message_orders").get().n,
    0,
  );
});

test("finishing a Google invitation uses the chosen language without exposing the referral to Google", async (t) => {
  const f = await fixture(t, invitation);
  const choice = "essoria_locale=en";
  const start = await f.start({ ref: "essoria-grupos" }, choice);
  assert.doesNotMatch(start.url.href, /essoria-grupos|essoria_locale/);
  const enrollment =
    session(await start.finish(), "essoria_enroll") + "; " + choice;
  assert.equal(f.mail.length, 0);
  const created = await f.post(
    "google/complete",
    { name: form.name, acceptedTerms: true },
    enrollment,
  );
  assert.equal(created.status, 201);
  const cookie = session(created);
  const { user, billing } = await (await f.get("/api/app/me", cookie)).json();
  assert.equal(billing.balance.remaining, 1000);
  assert.equal(customerLocale(f.db, user.id), "en");
  assert.match(f.mail.at(-1).text, /1,000 credits that never expire/);
  const foreign = await fetch(f.base + "/api/app/locale", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      cookie,
      Origin: "https://other.example.test",
    },
    body: JSON.stringify({ locale: "es" }),
  });
  assert.equal(foreign.status, 403);
  assert.equal(customerLocale(f.db, user.id), "en");
});

test("setup help is opt-out only at verified registration, with no enrollment on requests, sign-in or unverified accounts", async (t) => {
  const count = (f) =>
    f.db.prepare("SELECT COUNT(*) AS n FROM setup_mail").get().n;
  const off = await fixture(t);
  await off.joinUser("disabled@correo.local");
  assert.equal(count(off), 0);
  assert.doesNotMatch(
    await (await off.get("/confirmar")).text(),
    /skipSetupHelp/,
  );
  const local = await fixture(t, { mailer: undefined, setupHelp: true });
  assert.equal(
    (await local.post("register", { ...form, email: "local@correo.local" }))
      .status,
    201,
  );
  assert.equal(count(local), 0);
  const f = await fixture(t, { setupHelp: true, messagePricing: true });
  for (const path of ["/confirmar", "/alta-google"])
    assert.match(
      await (await f.get(path)).text(),
      /name="skipSetupHelp" value="yes"/,
    );
  assert.match(await (await f.get("/privacidad")).text(), /24 y 72 horas/);
  const token = await f.request("register", "skip@correo.local");
  assert.equal(count(f), 0);
  assert.equal(
    (
      await f.post("email/consume", {
        purpose: "register",
        token,
        name: form.name,
        acceptedTerms: true,
        password,
        skipSetupHelp: "yes",
      })
    ).status,
    200,
  );
  assert.equal(count(f), 0);
  for (const skip of [true, false]) {
    f.setClaims({
      email: skip ? "skipgoogle@correo.local" : "google@correo.local",
      hd: "correo.local",
      sub: skip ? "1002" : "1003",
    });
    const pending = session(await (await f.start()).finish(), "essoria_enroll");
    assert.equal(count(f), 0);
    const profile = {
      name: form.name,
      acceptedTerms: true,
      ...(skip && { skipSetupHelp: "yes" }),
    };
    assert.equal(
      (await f.post("google/complete", profile, pending)).status,
      201,
    );
    assert.equal(count(f), skip ? 0 : 2);
    assert.ok(session(await (await f.start()).finish()));
    assert.equal(count(f), skip ? 0 : 2);
  }
  assert.ok(await f.joinUser("email@correo.local"));
  assert.equal(count(f), 4);
  const rows = f.db
    .prepare(
      `SELECT c.email,m.template,m.due-c.created delay
    FROM setup_mail s JOIN customers c ON c.id=s.user_id JOIN mail_outbox m ON m.id=s.job ORDER BY c.email,m.due`,
    )
    .all();
  assert.deepEqual(
    rows.map((r) => [r.email, r.template, r.delay]),
    ["email", "google"].flatMap((id) =>
      [24, 72].map((h) => [id + "@correo.local", "setup" + h, h * 3_600_000]),
    ),
  );
});

test("a scanner cannot opt out, explicit stop is scoped and idempotent, and account security still works", async (t) => {
  const f = await fixture(t, { setupHelp: true, messagePricing: true });
  const address = "chosen@correo.local";
  const cookie = await f.joinUser(address);
  const { store, portal } = f.service;
  const box = portal.accounts.outbox;
  const created = f.db.prepare("SELECT created FROM customers").get().created;
  t.mock.timers.enable({ apis: ["Date"], now: created + 86_400_000 });
  store.acquireLease("day1");
  await box.drain();
  const first = f.mail.at(-1);
  assert.match(first.subject, /conectar WhatsApp/);
  const url = new URL(first.text.split("\n").at(-1)),
    token = url.hash.slice(1);
  assert.equal(url.origin, origin);
  const page = await f.get(url.pathname + url.search);
  assert.equal(page.status, 200);
  assert.equal(page.headers.get("referrer-policy"), "no-referrer");
  assert.equal(page.headers.get("set-cookie"), null);
  assert.doesNotMatch(await page.text(), /diagnostics.js|@correo.local/);
  const stop = "setup-help/stop";
  assert.equal((await f.post(stop, { token: "short" })).status, 400);
  assert.equal(
    (
      await fetch(f.base + "/api/app/" + stop, {
        method: "POST",
        headers: {
          origin: "https://other.example",
          "content-type": "application/json",
        },
        body: JSON.stringify({ token }),
      })
    ).status,
    403,
  );
  assert.equal((await f.post(stop, { token: "X".repeat(43) })).status, 204);
  assert.equal(
    (await f.post("email/consume", { purpose: "login", token })).status,
    400,
  );
  assert.ok(portal.operatorUsers().users[0].setupJob);
  const login = await f.request("login", address);
  assert.equal((await f.post(stop, { token: login })).status, 204);
  assert.ok(portal.operatorUsers().users[0].setupJob);
  assert.equal((await f.post("alerts", { email: true }, cookie)).status, 200);
  for (let i = 0; i < 2; i++)
    assert.equal((await f.post(stop, { token })).status, 204);
  assert.equal(portal.operatorUsers().users[0].setupJob, undefined);
  assert.equal(
    (await (await f.get("/api/app/alerts", cookie)).json()).email,
    true,
  );
  assert.equal(
    (await f.post("email/consume", { purpose: "login", token: login })).status,
    200,
  );
  assert.match(f.mail.at(-1).subject, /inicio de sesión/);
  const reset = await f.request("reset", address);
  assert.equal(
    (
      await f.post("email/consume", {
        purpose: "reset",
        token: reset,
        password,
      })
    ).status,
    200,
  );
  assert.match(f.mail.at(-1).subject, /contraseña/);
  assert.doesNotMatch(f.mail.at(-1).html, /ayuda-whatsapp/);
  t.mock.timers.tick(48 * 3_600_000);
  store.acquireLease("day3");
  await box.drain();
  assert.equal(
    f.mail.filter((m) => m.text.includes("ayuda-whatsapp/baja")).length,
    1,
  );
  assert.equal(
    f.db.prepare("SELECT state FROM mail_outbox WHERE template='setup72'").get()
      .state,
    "cancelled",
  );
});

test("support and direct operator suppression are isolated by verified registration and do not send mail", async (t) => {
  const f = await fixture(t, { setupHelp: true });
  const first = await f.joinUser("one@correo.local");
  await f.joinUser("two@correo.local");
  const { portal, config } = f.service;
  const jobs = () =>
    Object.fromEntries(
      portal.operatorUsers().users.map((u) => [u.email, u.setupJob]),
    );
  const job = jobs()["one@correo.local"];
  assert.ok(job);
  const me = await (await f.get("/api/app/me", first)).text();
  assert.doesNotMatch(me, /setupJob|stop_hash/);
  const before = f.mail.length;
  const path = "/api/operator/users/stop-setup";
  assert.equal((await f.req(path, { job }, first)).status, 401);
  const op = (body) =>
    fetch(f.base + path, {
      method: "POST",
      headers: {
        origin,
        authorization: "Bearer " + config.adminToken,
        "content-type": "application/json",
      },
      body: JSON.stringify(body),
    });
  assert.equal((await op({ job, email: "two@correo.local" })).status, 400);
  assert.equal((await op({ job })).status, 204);
  assert.equal(jobs()["one@correo.local"], undefined);
  assert.ok(jobs()["two@correo.local"]);
  assert.equal(
    (
      await f.post("contact", {
        email: "TWO@correo.local",
        message: "No aparece el código para vincular",
        consent: true,
      })
    ).status,
    201,
  );
  assert.equal(jobs()["two@correo.local"], undefined);
  assert.equal(f.mail.length, before);
  assert.equal(
    f.db
      .prepare("SELECT COUNT(*) n FROM mail_outbox WHERE state='cancelled'")
      .get().n,
    4,
  );
});

test("verified signup in English keeps language through setup, links, changes and opt-out", async (t) => {
  const f = await fixture(t, {
    setupHelp: true,
    messagePricing: true,
    trialPartners: ["essoria-messenger"],
  });
  const initial = await f.get("/en/sign-up");
  const en = session(initial, "essoria_locale");
  assert.equal(en, "essoria_locale=en");
  for (const path of ["/en/confirm", "/en/google-sign-up"]) {
    const body = await (await f.get(path)).text();
    assert.match(body, /name="skipSetupHelp" value="yes"/);
    assert.match(body, /rather not get the two emails/);
    assert.doesNotMatch(body, /Prefiero no recibir/);
  }
  assert.match(await (await f.get("/en/privacy")).text(), /24 and 72 hours/);
  const request = await f.post(
    "email/request",
    {
      purpose: "register",
      email: "join@correo.local",
      ref: "essoria-messenger",
    },
    en,
  );
  assert.equal(request.status, 202);
  const verification = f.mail.at(-1);
  assert.match(verification.html, /<html lang="en">/);
  const token = verification.text.match(/#([\w-]{43})/)[1];
  const login = await f.post("email/consume", {
    purpose: "register",
    token,
    name: "Shop",
    password,
    acceptedTerms: true,
  });
  assert.equal(login.status, 200);
  const { store, portal } = f.service;
  const user = f.db
    .prepare("SELECT created,locale,referral FROM customers")
    .get();
  assert.equal(user.locale, "en");
  assert.equal(user.referral, "essoria-messenger");
  assert.match(f.mail.at(-1).html, /<html lang="en">/);
  const hour = 3600000;
  t.mock.timers.enable({ apis: ["Date"], now: user.created + 24 * hour });
  store.acquireLease("en-24");
  const box = portal.accounts.outbox;
  await box.drain();
  const first = f.mail.at(-1);
  assert.match(first.subject, /connect WhatsApp/);
  assert.match(first.text, /\/app\/conexiones\?lang=en\n/);
  const link = new URL(
    first.text.split("\n").find((l) => l.startsWith(origin + "/app/")),
  );
  assert.match(
    await (await f.get(link.pathname + link.search)).text(),
    /<html lang="en"/,
  );
  const stop = new URL(first.text.split("\n").at(-1));
  assert.equal(stop.search, "?lang=en");
  assert.match(
    await (await f.get(stop.pathname + stop.search)).text(),
    /Stop these emails/,
  );
  const updated = await f.post("locale", { locale: "es" }, session(login));
  assert.equal(updated.status, 200);
  assert.equal(f.db.prepare("SELECT locale FROM customers").get().locale, "es");
  t.mock.timers.tick(48 * hour);
  store.acquireLease("es-72");
  await box.drain();
  const second = f.mail.at(-1);
  assert.match(second.html, /<html lang="es">/);
  assert.match(second.text, /Pedir ayuda\n.*\/contacto\n/);
  assert.equal(
    f.mail.filter((m) => m.text.includes("ayuda-whatsapp/baja")).length,
    2,
  );
});
test("English Google registration can decline setup mail independently of security notices", async (t) => {
  const f = await fixture(t, { setupHelp: true, messagePricing: true });
  f.setClaims({ email: "en@correo.local", hd: "correo.local", sub: "3017" });
  const pending = session(await (await f.start()).finish(), "essoria_enroll");
  assert.ok(pending);
  const res = await f.post(
    "google/complete",
    { name: "Team", acceptedTerms: true, skipSetupHelp: "yes" },
    pending + "; essoria_locale=en",
  );
  assert.equal(res.status, 201);
  assert.equal(f.db.prepare("SELECT locale FROM customers").get().locale, "en");
  assert.equal(f.db.prepare("SELECT COUNT(*) n FROM setup_mail").get().n, 0);
  assert.match(f.mail.at(-1).html, /<html lang="en">/);
});
