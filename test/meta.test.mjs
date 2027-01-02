import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { MetaInbox } from "../dist/meta-inbox.js";
import { fixture as local } from "./helpers.mjs";
import {
  fixture,
  email,
  origin,
  other,
  cookie,
  verifyToken,
  fb,
  wa,
  signed,
} from "./meta-fixture.mjs";

test("inbox cleanup removes only expired slots under its retention policy", async (t) => {
  const { service } = await fixture(t);
  const { store } = service;
  store.put("meta-body", "route", "expired", {}, Date.now() - 1);
  store.put("meta-body", "route", "live", {}, Date.now() + 60000);
  store.put("meta-body", "route", "permanent", {});
  store.put("preferences", "route", "other", {}, Date.now() - 1);
  new MetaInbox(store);
  const rows = store.db
    .prepare("SELECT id FROM slots WHERE account='route' ORDER BY id")
    .all();
  assert.deepEqual(
    rows.map((r) => r.id),
    ["live", "other", "permanent"],
  );
});

test("a full database still purges expired slots and retries indexing on reopen", (t) => {
  const { store } = local(t);
  const { db } = store;
  db.exec("CREATE TABLE customers(id TEXT PRIMARY KEY)");
  new MetaInbox(store);
  db.exec("DROP INDEX slot_expiry; VACUUM");
  store.put("meta-body", "r", "old", {}, 1);
  store.put("meta-body", "r", "live", {}, Date.now() + 60000);
  const pages = db.prepare("PRAGMA page_count").get().page_count;
  db.exec(`PRAGMA max_page_count=${pages}`);
  const warning = t.mock.method(console, "warn", () => {});
  const index = db.prepare(
    "SELECT 1 FROM sqlite_master WHERE type='index' AND name='slot_expiry'",
  );
  new MetaInbox(store);
  assert.equal(warning.mock.callCount(), 1);
  assert.ok(!index.get());
  const rows = db.prepare("SELECT id FROM slots WHERE kind='meta-body'").all();
  assert.deepEqual(
    rows.map((r) => r.id),
    ["live"],
  );
  store.transaction(() => new MetaInbox(store));
  assert.equal(warning.mock.callCount(), 1);
  db.exec(`PRAGMA max_page_count=${pages + 10}`);
  new MetaInbox(store);
  assert.ok(index.get());
});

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
    "/app/canales?meta=sesion",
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
  const en = await f.call(new URL(response.url).pathname + "?lang=en");
  assert.equal(en.headers.get("content-language"), "en");
  const receipt = await en.text();
  assert.match(receipt, /Request completed/);
  assert.match(receipt, /data-language="es" href="\?lang=es"/);
  assert.ok(receipt.includes(response.confirmation_code));
  assert.ok(!receipt.includes("<script"));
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

test("trial shares only the official allowance across Messenger, Instagram and Cloud API, independently of QR", async (t) => {
  const f = await fixture(t);
  const [page, ig] = (await f.connect()).channels;
  const cloud = await f.connect("existing");
  const [official] = cloud.channels;
  assert.equal((await f.view()).channels.flatMap((a) => a.channels).length, 3);
  const me = async () => (await f.call("/api/app/me", f.session)).json();
  const { account, billing } = await me();
  assert.equal(billing.metaAvailable, true);
  assert.equal(billing.numberLimit, 1);
  assert.equal(billing.trialSendRequests, null);
  assert.equal(billing.officialSendRequests, 5000);
  // Simulate accepted sends from earlier in the same trial.
  const u = f.service.store.db
    .prepare("SELECT * FROM customers WHERE email=?")
    .get(email);
  f.service.store.transaction(() => {
    for (let i = 0; i < 4997; i++) f.service.portal.reserveReply(u);
  });
  const check = () => f.service.portal.checkSend(account.id, "qr-test");
  check();
  check();
  assert.equal((await me()).billing.qrUsed, 1);
  assert.equal((await me()).usage.requests, 4997);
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
  assert.deepEqual((await me()).usage, { requests: 5000, monthlyLimit: 5000 });
  for (const request of replies) {
    const blocked = await f.api("send", {
      ...request,
      requestId: randomUUID(),
    });
    assert.equal(blocked.status, 429);
    assert.match(
      (await blocked.json()).error,
      /5000 respuestas de los canales oficiales/,
    );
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
  f.service.portal.checkSend(replacement, "new-qr");
  assert.equal((await me()).billing.qrUsed, 2);
  assert.equal((await me()).usage.requests, 5000);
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
  assert.equal(usage.monthlyLimit, 5000);
});

test("a missing Meta display name uses its brand, never translates a named Page", async (t) => {
  const f = await fixture(t);
  f.intercept(async (url) =>
    url.pathname.endsWith("/me/accounts")
      ? Response.json({
          data: [
            {
              id: "55555",
              access_token: "synthetic",
              instagram_business_account: { id: "55556" },
            },
            {
              id: "66666",
              name: "Página de Facebook",
              access_token: "synthetic",
              instagram_business_account: {
                id: "66667",
                username: "mi_negocio",
              },
            },
          ],
        })
      : undefined,
  );
  await (await f.start("pages")).finish();
  for (const lang of ["es", "en"]) {
    const { pending } = await f.view(f.session + "; essoria_locale=" + lang);
    assert.deepEqual(
      pending.map((a) => a.channels.map((c) => c.name)),
      [
        ["Facebook", "Instagram"],
        ["Página de Facebook", "@mi_negocio"],
      ],
    );
  }
});
