import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID, createHmac, createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { initialize, loadConfig } from "../dist/config.js";
import { Service } from "../dist/service.js";
import { fakeDriver } from "./helpers.mjs";

const origin = "https://essoria.example",
  email = "pruebas@example.test",
  other = "other@example.test";
const appSecret = "secret-only-for-test-app",
  verifyToken = "verification-placeholder-for-test-traffic";
const digest = (b) => createHmac("sha256", appSecret).update(b).digest();
const cookie = (res, name = "essoria_session") =>
  res.headers
    .getSetCookie()
    .find((c) => c.startsWith(name + "="))
    ?.split(";")[0];
const fb = (
  object = "page",
  target = "12345",
  mid = "msg1",
  text = "¿A qué hora abren?",
  stamp = Date.now(),
) => ({
  object,
  entry: [
    {
      id: target,
      messaging: [
        {
          sender: { id: "66001" },
          recipient: { id: target },
          timestamp: stamp,
          message: { mid, text },
        },
      ],
    },
  ],
});
const wa = (details = {}, waba = "22222") => ({
  object: "whatsapp_business_account",
  entry: [
    {
      id: waba,
      changes: [
        {
          field: "messages",
          value: { metadata: { phone_number_id: "33333" }, ...details },
        },
      ],
    },
  ],
});
const signed = (actor = "42424", at = Date.now()) => {
  const data = Buffer.from(
    JSON.stringify({
      issued_at: Math.floor(at / 1000),
      algorithm: "HMAC-SHA256",
      user_id: actor,
    }),
  ).toString("base64url");
  return digest(data).toString("base64url") + "." + data;
};
async function fixture(t, more = {}) {
  const dir = mkdtempSync(join(tmpdir(), "essoria-official-"));
  initialize(dir);
  const calls = [];
  let fault = "",
    replyCount = 0,
    templateCount = 0;
  const config = loadConfig({
    WA_DATA_DIR: dir,
    WA_PUBLIC_URL: origin,
    WA_PORT: "0",
    WA_AUTO_START: "false",
  });
  const meta = {
    appId: "900009",
    appSecret,
    version: "v27.0",
    verifyToken,
    access: "review",
    reviewers: [email],
    pagesConfigId: "88811",
    whatsappConfigId: "88822",
    existingConfigId: "88833",
    ...more,
    transport: async (url, { method, headers, body }) => {
      const path = url.pathname.replace("/v27.0/", "");
      const bearer = headers.get("Authorization");
      calls.push({ path, method, body, bearer });
      assert.equal(url.origin, "https://graph.facebook.com");
      assert.equal(url.searchParams.has("access_token"), false);
      if (path === "oauth/access_token") {
        assert.equal(method, "POST");
        assert.equal(body.get("client_secret"), appSecret);
        return Response.json({
          access_token: "private-user-grant",
          expires_in: 5000000,
        });
      }
      assert.equal(
        url.searchParams.get("appsecret_proof"),
        createHmac("sha256", appSecret).update(bearer.slice(7)).digest("hex"),
      );
      if (path === "me") return Response.json({ id: "42424" });
      if (path === "me/businesses")
        return Response.json({
          data: [{ id: "44444", name: "Taller de prueba" }],
        });
      if (path === "me/accounts")
        return Response.json({
          data: [
            {
              id: "12345",
              name: "Página <única>",
              access_token: "private-page-grant",
              instagram_business_account: { id: "99001", username: "ejemplo" },
            },
          ],
        });
      if (path === "44444/owned_whatsapp_business_accounts")
        return Response.json({ data: [{ id: "22222", name: "Comercio" }] });
      if (path === "44444/client_whatsapp_business_accounts")
        return Response.json({ data: [] });
      if (path === "22222")
        return Response.json({ id: "22222", name: "Comercio" });
      if (path === "22222/phone_numbers")
        return Response.json({
          data: [
            {
              id: "33333",
              display_phone_number: "+1 555 0123",
              status: "CONNECTED",
            },
          ],
        });
      if (path.endsWith("/subscribed_apps")) {
        if (fault === "subscription")
          return Response.json(
            {
              error: { code: 200, message: "do not expose private-page-grant" },
            },
            { status: 403 },
          );
        return Response.json({ success: true });
      }
      if (path === "22222/message_templates") {
        if (method === "GET")
          return Response.json({
            data: [
              {
                id: "52122",
                name: "hora",
                language: "es_MX",
                status: "PENDING",
                components: [
                  { type: "BODY", text: "Tu cita ha sido programada." },
                ],
              },
            ],
          });
        templateCount++;
        return Response.json({ id: "52122", status: "PENDING" });
      }
      if (path.endsWith("/messages")) {
        replyCount++;
        if (fault === "network") throw Error("connection lost");
        if (fault === "graph")
          return Response.json(
            { error: { code: 131047, message: "private-page-grant" } },
            { status: 400 },
          );
        return Response.json(
          path === "33333/messages"
            ? { messages: [{ id: "wa-" + replyCount }] }
            : { message_id: "fb-" + replyCount },
        );
      }
      return Response.json({ error: { code: 100 } }, { status: 400 });
    },
  };
  const service = new Service(config, fakeDriver().factory, {
    signupOpen: true,
    commercialReady: false,
    meta,
  });
  await service.start();
  t.after(async () => {
    await service.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const base = service.address();
  const call = (p, session, data) =>
    fetch(base + p, {
      method: data ? "POST" : "GET",
      headers: {
        ...(session ? { cookie: session } : {}),
        ...(data ? { origin, "content-type": "application/json" } : {}),
      },
      redirect: "manual",
      body: data ? JSON.stringify(data) : undefined,
    });
  const register = async (address) =>
    cookie(
      await call("/api/app/register", null, {
        name: "Taller",
        email: address,
        password: "test-only-password",
        acceptedTerms: true,
      }),
    );
  const session = await register(email);
  const api = (suffix = "", data, s = session) =>
    call("/api/app/meta" + (suffix ? "/" + suffix : ""), s, data);
  const view = async (s = session) => (await api("", undefined, s)).json();
  const start = async (flow, s = session) => {
    const r = await api("start", { flow }, s),
      data = await r.json();
    assert.equal(r.status, 200, JSON.stringify(data));
    const binder = cookie(r, "essoria_meta");
    const state = data.state ?? new URL(data.url).searchParams.get("state");
    return {
      data,
      binder,
      state,
      finish: (c = binder) =>
        call("/auth/meta/callback?state=" + state + "&code=example", c),
    };
  };
  const connect = async (flow = "pages", s = session) => {
    const f = await start(flow, s);
    const done = await f.finish();
    assert.equal(
      done.headers.get("location"),
      "/app/mensajes?meta=seleccionar",
    );
    const { pending } = await view(s);
    assert.equal(pending.length, 1);
    const r = await api("connect", { key: pending[0].key }, s);
    assert.equal(r.status, 200);
    return r.json();
  };
  const hook = (event, sign = true) => {
    const raw = JSON.stringify(event);
    return fetch(base + "/api/meta/webhook", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-hub-signature-256":
          "sha256=" + digest(sign ? raw : "other").toString("hex"),
      },
      body: raw,
    });
  };
  const revoke = (token, type = "deletion") =>
    fetch(base + "/api/meta/" + type, {
      method: "POST",
      body: new URLSearchParams({ signed_request: token }),
    });
  const thread = async (route) =>
    (await (await api("threads?route=" + route)).json()).items;
  return {
    calls,
    call,
    api,
    view,
    start,
    connect,
    register,
    session,
    service,
    base,
    hook,
    revoke,
    thread,
    fault: (v) => (fault = v),
    replyCount: () => replyCount,
    templateCount: () => templateCount,
  };
}

test("WhatsApp registration identifies its private route and rejects expired sessions before contacting Meta", async (t) => {
  const f = await fixture(t);
  const page = await f.call("/app/whatsapp");
  assert.equal(page.status, 200);
  assert.match(page.headers.get("cache-control"), /no-store/);
  const html = await page.text();
  assert.match(html, /<body\b[^>]*\bdata-route="\/app\/whatsapp"/);
  assert.doesNotMatch(
    html,
    /<script[^>]+src="https:\/\/connect\.facebook\.net/,
  );
  await f.call("/api/app/logout", f.session, {});
  for (const session of [null, f.session]) {
    const response = await f.api("start", { flow: "embedded" }, session);
    assert.equal(response.status, 401);
    assert.equal(cookie(response, "essoria_meta"), undefined);
    assert.doesNotMatch(await response.text(), /configId|appId|88822/);
  }
  assert.equal(f.calls.length, 0);
});

test("Meta exchange requires reviewer access, one browser state and a still active customer session", async (t) => {
  const f = await fixture(t),
    b = await f.register(other);
  assert.equal((await f.api("start", { flow: "pages" }, b)).status, 403);
  const { data, finish } = await f.start("pages"),
    url = new URL(data.url);
  assert.equal(url.origin, "https://www.facebook.com");
  assert.equal(url.searchParams.get("config_id"), "88811");
  assert.equal(
    url.searchParams.get("redirect_uri"),
    origin + "/auth/meta/callback",
  );
  assert.equal(
    (await finish("essoria_meta=wrong")).headers.get("location"),
    "/app/mensajes?meta=sesion",
  );
  assert.equal(f.calls.length, 0);
  assert.match((await finish()).headers.get("location"), /seleccionar/);
  assert.match((await finish()).headers.get("location"), /sesion/);
  const summary = await f.view();
  assert.doesNotMatch(JSON.stringify(summary), /private-|42424|12345/);
  assert.equal((await f.view(b)).pending.length, 0);
  const next = await f.start("pages");
  await f.call("/api/app/logout", f.session, {});
  assert.match((await next.finish()).headers.get("location"), /sesion/);
});
test("assets require explicit subscription and cannot be claimed from a second space or if Graph rejects", async (t) => {
  const f = await fixture(t, { reviewers: [email, other] }),
    b = await f.register(other);
  const grant = await f.start("pages");
  await grant.finish();
  const { key } = (await f.view()).pending[0];
  assert.equal((await f.api("connect", { key }, b)).status, 400);
  f.fault("subscription");
  const failed = await f.api("connect", { key });
  assert.equal(failed.status, 400);
  assert.doesNotMatch(await failed.text(), /private-/);
  assert.equal((await f.view()).channels.length, 0);
  f.fault("");
  const asset = await f.connect();
  const pageCall = f.calls.find((c) => c.path.endsWith("subscribed_apps"));
  assert.equal(pageCall.bearer, "Bearer private-page-grant");
  assert.match(pageCall.body.get("subscribed_fields"), /messages/);
  const g = await f.start("pages", b);
  await g.finish();
  assert.equal((await f.api("connect", { key }, b)).status, 400);
  assert.equal(
    (await f.api("threads?route=" + asset.channels[0].key, undefined, b))
      .status,
    400,
  );
  assert.equal(
    (await f.api("disconnect", { key, confirm: true }, b)).status,
    400,
  );
});
test("verify challenge, exact raw HMAC, isolation, echo filtering, deduplication and Instagram deletion", async (t) => {
  const f = await fixture(t),
    asset = await f.connect(),
    [page, ig] = asset.channels;
  const verify = (token) =>
    f.call(
      "/api/meta/webhook?hub.challenge=0012&hub.mode=subscribe&hub.verify_token=" +
        token,
    );
  assert.equal((await verify("bad")).status, 403);
  assert.equal(await (await verify(verifyToken)).text(), "0012");
  assert.equal((await f.hook(fb(), false)).status, 403);
  const echo = fb();
  echo.entry[0].messaging[0].message.is_echo = true;
  for (const payload of [
    echo,
    fb("page", "99001"),
    fb("instagram", "12345"),
    fb("page", "12345", "older", "old", Date.now() - 90000),
  ])
    await f.hook(payload);
  assert.equal((await f.thread(page.key)).length, 0);
  for (const event of [
    fb(),
    fb(),
    fb("instagram", "99001", "msg1", "Mensaje personal"),
  ])
    assert.equal((await f.hook(event)).status, 200);
  const [one] = await f.thread(page.key);
  assert.equal(one.unread, 1);
  assert.equal(one.text, "¿A qué hora abren?");
  assert.equal((await f.thread(ig.key))[0].text, "Mensaje personal");
  const revoke = fb("instagram", "99001");
  revoke.entry[0].messaging[0].message.is_deleted = true;
  await f.hook(revoke);
  assert.deepEqual(await f.thread(ig.key), []);
  await f.api("seen", { route: page.key, thread: one.thread, until: one.at });
  assert.equal((await f.thread(page.key))[0].unread, 0);
  const { db } = f.service.store;
  assert.equal(db.prepare("select count(*) n from meta_messages").get().n, 1);
  assert.equal(
    db
      .prepare(
        "select count(*) n from slots where kind='meta-body' and instr(cast(data as text),'abren')>0",
      )
      .get().n,
    0,
  );
});
test("replies require an inbound message, have a live response window and never repeat ambiguous or accepted sends", async (t) => {
  const f = await fixture(t),
    {
      channels: [page, ig],
    } = await f.connect();
  await f.hook(fb());
  const [one] = await f.thread(page.key);
  const v = {
    route: page.key,
    thread: one.thread,
    requestId: randomUUID(),
    text: "Abrimos a las diez.",
  };
  assert.equal((await f.api("send", { ...v, route: ig.key })).status, 400);
  assert.equal((await f.api("send", { ...v, to: "123" })).status, 400);
  const both = await Promise.all([f.api("send", v), f.api("send", v)]);
  assert.deepEqual(
    both.map((r) => r.status),
    [200, 200],
  );
  assert.equal(f.replyCount(), 1);
  const sent = JSON.parse(
    f.calls.find((v) => v.path === "12345/messages").body,
  );
  assert.equal(sent.recipient.id, "66001");
  assert.equal(sent.messaging_type, "RESPONSE");
  assert.equal((await f.api("send", { ...v, text: "Changed" })).status, 400);
  f.fault("network");
  const retry = { ...v, requestId: randomUUID() };
  for (let i = 0; i < 2; i++)
    assert.equal(
      (await (await f.api("send", retry)).json()).status,
      "uncertain",
    );
  assert.equal(f.replyCount(), 2);
  f.fault("graph");
  const r = await f.api("send", { ...v, requestId: randomUUID() });
  assert.equal(r.status, 400);
  assert.doesNotMatch(await r.text(), /private-/);
  f.service.store.db
    .prepare("UPDATE meta_messages SET stamp=stamp-86400000 WHERE outgoing=0")
    .run();
  assert.equal(
    (await f.api("send", { ...v, requestId: randomUUID() })).status,
    400,
  );
  assert.equal(f.replyCount(), 3);
});
test("Cloud API routes by business and phone, accepts response and preserves strongest delivery state", async (t) => {
  const f = await fixture(t),
    asset = await f.connect("existing"),
    route = asset.channels[0].key;
  const msg = {
    messages: [
      {
        from: "5215550000000",
        text: { body: "Pedido de ejemplo" },
        timestamp: String(Math.floor(Date.now() / 1000)),
        type: "text",
        id: "wa.in",
      },
    ],
  };
  await f.hook(wa(msg, "11111"));
  assert.deepEqual(await f.thread(route), []);
  await f.hook(wa(msg));
  const [item] = await f.thread(route);
  assert.equal(item.text, "Pedido de ejemplo");
  const req = {
    route,
    thread: item.thread,
    requestId: randomUUID(),
    text: "Enseguida te atendemos.",
  };
  assert.equal((await (await f.api("send", req)).json()).status, "accepted");
  const answer = JSON.parse(
    f.calls.find((c) => c.path === "33333/messages").body,
  );
  assert.equal(answer.to, "5215550000000");
  assert.equal(answer.messaging_product, "whatsapp");
  for (const status of ["delivered", "read", "sent", "failed"])
    await f.hook(wa({ statuses: [{ id: "wa-1", status }] }));
  assert.equal((await f.thread(route))[0].status, "read");
  assert.equal(
    (
      await f.api("register-number", {
        key: asset.key,
        confirm: true,
        pin: "000000",
      })
    ).status,
    400,
  );
  const template = {
    key: asset.key,
    language: "es_MX",
    name: "cita_confirmada",
    text: "Tu cita ha sido programada.",
  };
  const result = await f.api("templates", template);
  assert.equal(result.status, 201);
  assert.equal((await result.json()).status, "PENDING");
  assert.equal((await f.api("templates", template)).status, 400);
  assert.equal(f.templateCount(), 1);
  assert.equal(
    (await (await f.api("templates?key=" + asset.key)).json()).items.length,
    1,
  );
});
test("embedded flow binds state, requires a phone returned by Meta and never registers a phone implicitly", async (t) => {
  const f = await fixture(t);
  for (const phone of ["99000", "33333"]) {
    const start = await f.start("embedded");
    assert.equal(start.data.configId, "88822");
    const c = f.session + "; " + start.binder;
    const v = { code: "granted", state: start.state, waba: "22222", phone };
    const result = await f.api("embedded", v, c);
    assert.equal((await result.json()).found, phone === "33333");
    assert.equal((await f.api("embedded", v, c)).status, 400);
  }
  assert.equal((await f.view()).pending.length, 1);
  assert.ok(!f.calls.some((c) => c.path.endsWith("/register")));
});
test("signed deletion returns a stable status receipt, purges all actor data and ignores replays and other customers", async (t) => {
  const f = await fixture(t),
    b = await f.register(other);
  await f.connect();
  await f.connect("existing");
  await f.hook(fb());
  const request = signed();
  for (const denied of [
    request + "x",
    signed("42424", Date.now() - 9 * 86400000),
    "bad",
  ])
    assert.equal((await f.revoke(denied)).status, 403);
  await f.revoke(signed("66777"));
  assert.equal((await f.view()).channels.length, 2);
  const response = await (await f.revoke(request)).json();
  assert.deepEqual(await (await f.revoke(request)).json(), response);
  const page = await f.call(new URL(response.url).pathname);
  assert.equal(page.status, 200);
  assert.match(await page.text(), /Solicitud completada/);
  assert.equal((await f.view()).channels.length, 0);
  assert.equal((await f.call("/api/app/me", b)).status, 200);
  const { db } = f.service.store;
  assert.equal(db.prepare("SELECT count(*) n FROM meta_messages").get().n, 0);
  assert.equal(
    db
      .prepare(
        "SELECT count(*) n FROM slots WHERE kind IN ('meta-body','meta-route','meta-channel','meta-grant')",
      )
      .get().n,
    0,
  );
  await f.connect();
  await f.revoke(request);
  assert.equal((await f.view()).channels.length, 1);
});
test("disconnect and Essoria account removal retire local and remote subscriptions", async (t) => {
  const f = await fixture(t);
  const a = await f.connect();
  await f.hook(fb());
  assert.equal(
    (await (await f.api("disconnect", { key: a.key, confirm: true })).json())
      .remote,
    "removed",
  );
  await f.connect("existing");
  const r = await f.call("/api/app/delete", f.session, {
    confirm: "ELIMINAR",
    password: "test-only-password",
  });
  assert.equal(r.status, 200);
  assert.equal(f.calls.filter((c) => c.method === "DELETE").length, 2);
  assert.equal(
    f.service.store.db
      .prepare("SELECT count(*) n FROM slots WHERE kind='meta-channel'")
      .get().n,
    0,
  );
});

test("one seven-day trial balances QR, Messenger, Instagram and Cloud API together across retries and number replacement", async (t) => {
  const f = await fixture(t);
  const [page, ig] = (await f.connect()).channels;
  const cloud = await f.connect("existing");
  const [official] = cloud.channels;
  assert.equal((await f.view()).channels.flatMap((a) => a.channels).length, 3);
  const me = async () => (await f.call("/api/app/me", f.session)).json();
  const { account, billing } = await me();
  assert.equal(billing.metaAvailable, true);
  assert.equal(billing.numberLimit, 1);
  assert.equal(billing.trialSendRequests, 100);
  // Simulate accepted sends from earlier in the same trial.
  const u = f.service.store.db
    .prepare("SELECT * FROM customers WHERE email=?")
    .get(email);
  for (let i = 0; i < 96; i++) f.service.portal.reserveReply(u);
  const check = () => f.service.portal.checkSend(account.id, "qr-test");
  check();
  check();
  assert.equal((await me()).usage.requests, 97);
  await f.hook(fb());
  await f.hook(fb("instagram", "99001", "ig.trial"));
  await f.hook(
    wa({
      messages: [
        {
          from: "5215550000000",
          text: { body: "Hola" },
          timestamp: String(Math.floor(Date.now() / 1000)),
          type: "text",
          id: "wa.trial",
        },
      ],
    }),
  );
  const replies = [];
  for (const channel of [page, ig, official]) {
    const [one] = await f.thread(channel.key);
    const request = {
      route: channel.key,
      thread: one.thread,
      requestId: randomUUID(),
      text: "Respuesta de prueba",
    };
    replies.push(request);
    for (let i = 0; i < 2; i++)
      assert.equal((await f.api("send", request)).status, 200);
  }
  assert.equal(f.replyCount(), 3);
  assert.deepEqual((await me()).usage, { requests: 100, monthlyLimit: 100 });
  for (const request of replies) {
    const blocked = await f.api("send", {
      ...request,
      requestId: randomUUID(),
    });
    assert.equal(blocked.status, 429);
    assert.match((await blocked.json()).error, /100 solicitudes/);
    assert.equal((await f.api("send", request)).status, 200);
  }
  assert.equal(f.replyCount(), 3);
  const remove = await f.call("/api/app/numbers/delete", f.session, {
    account: account.id,
    confirm: true,
  });
  assert.equal(remove.status, 200);
  const next = await f.call("/api/app/numbers", f.session, {
    label: "Reemplazo",
  });
  assert.equal(next.status, 201);
  const replacement = (await next.json()).id;
  assert.throws(
    () => f.service.portal.checkSend(replacement, "new-qr"),
    /100 solicitudes/,
  );
  assert.equal((await me()).usage.requests, 100);
  const fresh = await f.hook(
    fb("page", "12345", "msg2", "Otro mensaje", Date.now() + 1),
  );
  assert.equal(fresh.status, 200);
  assert.equal((await f.thread(page.key))[0].text, "Otro mensaje");
  assert.equal(
    (await f.api("disconnect", { key: cloud.key, confirm: true })).status,
    200,
  );
});

test("a QR trial seat does not limit the number of separately authorized Meta accounts", async (t) => {
  const f = await fixture(t);
  const { assetKey } = await import("../dist/meta-graph.js");
  const { id } = f.service.store.db
    .prepare("SELECT id FROM customers WHERE email=?")
    .get(email);
  for (let i = 0; i < 30; i++) {
    const asset = {
      kind: "whatsapp",
      name: "Test " + i,
      id: String(80000 + i),
      parent: String(70000 + i),
      actor: "44000",
      token: "fictional",
      expires: Date.now() + 86400000,
    };
    f.service.store.put("meta-channel", id, assetKey(asset), asset);
  }
  await f.connect();
  assert.equal((await f.view()).channels.length, 31);
  const { billing, usage } = await (
    await f.call("/api/app/me", f.session)
  ).json();
  assert.equal(billing.numberLimit, 1);
  assert.equal(usage.monthlyLimit, 100);
});
