import test from "node:test";
import { plan } from "../dist/plan.js";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { Service } from "../dist/service.js";
import { Store } from "../dist/store.js";
import { initialize, loadConfig } from "../dist/config.js";
import { fakeDriver, fixture } from "./helpers.mjs";
import { AgentEvents } from "../dist/events.js";
import { topic } from "../public/product.js";
export async function portalFixture(
  t,
  { signupOpen = true, publicUrl, ...limits } = {},
) {
  const dir = mkdtempSync(join(tmpdir(), "essoria-portal-"));
  initialize(dir);
  const config = loadConfig({
      WA_DATA_DIR: dir,
      WA_PORT: "0",
      WA_PUBLIC_URL: publicUrl,
      WA_AUTO_START: "false",
    }),
    fake = fakeDriver(),
    service = new Service(config, fake.factory, {
      signupOpen,
      ...limits,
      commercialReady: false,
    });
  await service.start();
  t.after(async () => {
    await service.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const base = service.address();
  const post = async (path, body, cookie, origin = config.publicUrl) =>
    fetch(base + path, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Origin: origin,
        ...(cookie ? { Cookie: cookie } : {}),
      },
      body: JSON.stringify(body),
    });
  const get = (path, cookie) =>
    fetch(base + path, { headers: cookie ? { Cookie: cookie } : {} });
  const register = async (email, name = "Test operator", quantity = 0) => {
    const r = await post("/api/app/register", {
      email,
      name,
      password: "long-fictional-password-123",
      acceptedTerms: true,
    });
    assert.equal(r.status, 201);
    if (quantity)
      service.store.db
        .prepare(
          "UPDATE customers SET billing_state='active',billing_quantity=?,paid_from=?,paid_until=?,trial_until=0 WHERE email=?",
        )
        .run(quantity, Date.now() - 1000, Date.now() + 86400000, email);
    return {
      cookie: r.headers.get("set-cookie").split(";")[0],
      body: await r.json(),
    };
  };
  return { service, base, post, get, register, fake };
}
test("registration isolates account data, uses private sessions and never exposes stored secrets", async (t) => {
  const f = await portalFixture(t),
    a = await f.register("a@example.test"),
    b = await f.register("b@example.test");
  assert.deepEqual(a.body, { ok: true });
  const u = await (await f.get("/api/app/me", a.cookie)).json(),
    v = await (await f.get("/api/app/me", b.cookie)).json();
  assert.notEqual(u.account.id, v.account.id);
  assert.equal(u.user.email, "a@example.test");
  assert(!JSON.stringify(u).includes("password"));
  assert.equal((await f.get("/api/app/me")).status, 401);
  assert.equal(
    (
      await f.post(
        "/api/app/agents",
        { name: "Read agent", permissions: ["read"] },
        a.cookie,
        "https://evil.example",
      )
    ).status,
    403,
  );
  assert.equal(
    (
      await f.post(
        "/api/app/agents",
        { name: "manual", permissions: ["read"] },
        a.cookie,
      )
    ).status,
    404,
  );
  const p = f.service.portal.authorizeNumbers(
    { headers: { cookie: a.cookie } },
    [u.account.id],
    "Agente",
  );
  const id = p.tokenHash;
  assert.equal(p.accountId, u.account.id);
  assert(
    (
      await f.service.tools.execute(
        "whatsapp_account_status",
        { account: v.account.id },
        p,
      )
    ).isError,
  );
  const own = await (await f.get("/api/app/me", a.cookie)).json();
  assert.equal(own.agents.length, 1);

  assert.equal(
    (await f.post("/api/app/agents/revoke", { id }, b.cookie)).status,
    400,
  );
  assert.equal(
    (await f.post("/api/app/agents/revoke", { id }, a.cookie)).status,
    200,
  );
  assert.equal(f.service.access.resolve(p), null);
});
test("retired recovery endpoint rejects requests and deletion removes own local data only", async (t) => {
  const f = await portalFixture(t),
    a = await f.register("recovery@example.test"),
    b = await f.register("other@example.test");
  const me = await (await f.get("/api/app/me", a.cookie)).json(),
    cookie = a.cookie;
  assert.equal((await f.post("/api/app/recover", {})).status, 404);
  const deletion = await f.post(
    "/api/app/delete",
    { password: "long-fictional-password-123", confirm: "ELIMINAR" },
    cookie,
  );
  assert.equal(deletion.status, 200);
  assert.equal((await deletion.json()).remoteUnlinked, false);
  assert.throws(() => f.service.store.account(me.account.id), /not found/);
  assert.equal((await f.get("/api/app/me", cookie)).status, 401);
  assert.equal((await f.get("/api/app/me", b.cookie)).status, 200);
});
test("single-number tools and preferences recheck membership without reading unrelated numbers", async (t) => {
  const f = await portalFixture(t);
  const { cookie } = await f.register("membership@example.test", undefined, 3);
  const { store } = f.service;
  const add = async (label) =>
    (await (await f.post("/api/app/numbers", { label }, cookie)).json()).id;
  const unrelated = await add("Unrelated");
  const account = await add("Selected");
  const reads = t.mock.method(store, "account");
  const check = async (status, selected = account) => {
    for (const [path, data] of [
      ["tools", { name: "whatsapp_account_status" }],
      ["numbers/rename", { label: "Updated" }],
      ["numbers/read-receipts", { enabled: true }],
    ]) {
      const r = await f.post(
        "/api/app/" + path,
        { account: selected, ...data },
        cookie,
      );
      assert.equal(r.status, status);
    }
  };
  await check(200);
  assert.ok(!reads.mock.calls.some((call) => call.arguments[0] === unrelated));
  const other = await f.register("another-membership@example.test");
  const { account: primary } = await (
    await f.get("/api/app/me", cookie)
  ).json();
  const foreign = await (await f.get("/api/app/me", other.cookie)).json();
  store.db
    .prepare("UPDATE company_numbers SET customer=? WHERE account=?")
    .run(foreign.user.id, account);
  for (const id of [unrelated, primary.id]) {
    store.db.prepare("UPDATE accounts SET name=? WHERE id=?").run(id, account);
    await check(400);
  }
  // A stale primary ID can still match a different customer's account name.
  store.db.prepare("DELETE FROM accounts WHERE id=?").run(primary.id);
  assert.equal(store.account(primary.id).id, account);
  await check(400);
  await check(400, primary.id);
});
test("removing an instance preserves the company, usage and grants on surviving numbers", async (t) => {
  const f = await portalFixture(t);
  const owner = await f.register("instances@example.test", undefined, 3);
  const other = await f.register("another-tenant@example.test");
  const { portal, access, store, sessions } = f.service;
  const me = async (user) => (await f.get("/api/app/me", user.cookie)).json();
  const create = async (label) => {
    const response = await f.post("/api/app/numbers", { label }, owner.cookie);
    assert.equal(response.status, 201);
    return (await response.json()).id;
  };
  const remove = (account, cookie = owner.cookie, confirm = true) =>
    f.post("/api/app/numbers/delete", { account, confirm }, cookie);
  const company = await me(owner);
  const first = company.account.id;
  const second = await create("Sales");
  const third = await create("Support");
  const foreign = (await me(other)).account.id;
  const authorize = (numbers, pending = false) =>
    portal.authorizeNumbers(
      { headers: { cookie: owner.cookie } },
      numbers,
      "Test agent",
      30,
      pending,
    );
  const anchoredFirst = authorize([first, second]);
  const anchoredSecond = authorize([second, first]);
  const single = authorize([first]);
  const independent = authorize([second]);
  const pending = authorize([first, second], true);
  store.db
    .prepare(
      "INSERT INTO agent_subscriptions(id,owner,account,expires) VALUES(?,?,?,?)",
    )
    .run(
      "surviving-sub",
      anchoredFirst.tokenHash,
      second,
      Date.now() + 86400000,
    );
  store.db
    .prepare(
      "INSERT INTO agent_subscriptions(id,owner,account,expires) VALUES(?,?,?,?)",
    )
    .run("removed-sub", anchoredFirst.tokenHash, first, Date.now() + 86400000);
  portal.checkSend(first, "primary-use");
  portal.checkSend(first, "primary-use");
  portal.checkSend(third, "additional-use");
  store.put("preferences", first, "read-receipts", true);
  store.put("preferences", second, "read-receipts", true);
  store.saveContact(first, "local-contact", "fixture", null, null);
  assert.equal((await remove(first, other.cookie)).status, 404);
  assert.equal((await remove(foreign)).status, 404);
  assert.equal((await remove(first, owner.cookie, false)).status, 400);
  assert.equal((await remove(first, "")).status, 401);
  assert.equal((await me(owner)).numbers.length, 3);

  await sessions.start(third);
  const qrSocket = f.fake.sockets.at(-1);
  await qrSocket.emit({ "connection.update": { qr: "test-only" } });
  assert.deepEqual(await (await remove(third)).json(), {
    deleted: true,
    unlink: "not_linked",
  });
  assert.equal(qrSocket.closed, true);
  assert.equal(qrSocket.loggedOut, false);
  await qrSocket.emit({ "creds.update": { ignored: true } });
  assert.equal(store.get("auth", third, "creds"), undefined);
  assert.equal((await remove(third)).status, 404);
  assert.equal((await me(owner)).account.id, first);
  store.put("auth", first, "creds", { me: { id: "linked-fixture" } });
  assert.equal((await (await remove(first)).json()).unlink, "check_phone");
  const remaining = await me(owner);
  assert.equal(remaining.account.id, second);
  assert.deepEqual(
    remaining.numbers.map((n) => n.id),
    [second],
  );
  assert.equal(remaining.numbers[0].readReceipts, true);
  assert.equal(remaining.billing.qrUsed, 2);
  assert.equal(remaining.usage.requests, 0);
  for (const kind of ["contacts", "slots", "send_usage", "agent_subscriptions"])
    assert.equal(
      store.db
        .prepare(`SELECT count(*) AS n FROM ${kind} WHERE account=?`)
        .get(first).n,
      0,
    );
  assert.equal(
    store.db
      .prepare(
        "SELECT count(*) AS n FROM agent_subscriptions WHERE owner=? AND account=?",
      )
      .get(anchoredFirst.tokenHash, second).n,
    1,
  );
  for (const original of [anchoredFirst, anchoredSecond, independent]) {
    const resolved = access.resolve(original);
    assert.equal(resolved.accountId, second);
    assert.deepEqual(resolved.accountIds, [second]);
    const list = await f.service.tools.execute(
      "whatsapp_account_list",
      {},
      resolved,
    );
    assert.deepEqual(
      JSON.parse(list.content[0].text).accounts.map((n) => n.id),
      [second],
    );
  }
  assert.equal(access.resolve(single), null);
  assert.equal(access.resolve(pending), null);
  assert.equal((await me(other)).account.id, foreign);
  await remove(second);
  const empty = await me(owner);
  assert.equal(empty.account, null);
  assert.deepEqual(empty.numbers, []);
  assert.deepEqual(empty.agents, []);
  assert.equal(empty.billing.qrUsed, 2);
  assert.equal(empty.usage.requests, 0);
  assert.equal(empty.billing.accessActive, true);
  const replacement = await create("Replacement");
  assert.equal((await me(owner)).account.id, replacement);
  assert.equal(access.resolve(anchoredFirst), null);
  assert.equal(empty.usage.monthlyLimit, plan.officialSendRequests);
  portal.checkSend(replacement, "new-qr");
  assert.equal((await me(owner)).billing.qrUsed, 3);
  assert.equal((await me(owner)).usage.requests, 0);
  await remove(replacement);
  assert.equal(
    (
      await f.post(
        "/api/app/delete",
        {
          password: "long-fictional-password-123",
          confirm: "ELIMINAR",
        },
        owner.cookie,
      )
    ).status,
    200,
  );
  assert.equal(
    store.db
      .prepare(
        "SELECT count(*) AS n FROM removed_number_usage WHERE customer=?",
      )
      .get(company.user.id).n,
    0,
  );
});

test("deletion drains an in-flight send and closes only the selected socket", async (t) => {
  const f = await portalFixture(t);
  const owner = await f.register("active-instance@example.test", undefined, 2);
  const first = (await (await f.get("/api/app/me", owner.cookie)).json())
    .account.id;
  const other = (
    await (
      await f.post("/api/app/numbers", { label: "Keep" }, owner.cookie)
    ).json()
  ).id;
  const { sessions, store } = f.service;
  await sessions.start(first);
  const selected = f.fake.sockets.at(-1);
  await selected.emit({ "connection.update": { connection: "open" } });
  await sessions.start(other);
  const keep = f.fake.sockets.at(-1);
  await keep.emit({ "connection.update": { connection: "open" } });
  let release, began;
  const sending = new Promise((resolve) => {
    began = resolve;
  });
  const pause = new Promise((resolve) => {
    release = resolve;
  });
  const send = selected.socket.send;
  selected.socket.send = async (...args) => {
    began();
    await pause;
    return send(...args);
  };
  const delivery = sessions.send(first, "15550000001", "in-flight", {
    text: "fixture",
  });
  await sending;
  const remove = () =>
    f.post(
      "/api/app/numbers/delete",
      { account: first, confirm: true },
      owner.cookie,
    );
  const removal = remove();
  try {
    for (let i = 0; i < 100 && store.account(first).state !== "paused"; i++)
      await new Promise((r) => setTimeout(r, 5));
    assert.equal(store.account(first).state, "paused");
    assert.equal((await remove()).status, 409);
    assert.throws(() => sessions.start(first), /eliminando/);
  } finally {
    release();
  }
  await delivery;
  assert.deepEqual(await (await removal).json(), {
    deleted: true,
    unlink: "requested",
  });
  assert.equal(selected.loggedOut, true);
  assert.equal(selected.closed, true);
  assert.equal(keep.closed, false);
  assert.equal(store.account(other).state, "open");
  assert.equal(store.get("outbox", first, "in-flight"), undefined);
  assert.equal(
    (await (await f.get("/api/app/me", owner.cookie)).json()).billing.qrUsed,
    1,
  );
});

test("billing remains closed without dedicated merchant readiness; trial expiry blocks mutating tools", async (t) => {
  const f = await portalFixture(t),
    a = await f.register("billing@example.test");
  const me = await (await f.get("/api/app/me", a.cookie)).json();
  assert.equal(me.billing.enabled, false);
  assert.equal(me.billing.price, plan.price);
  assert.equal((await f.post("/api/app/checkout", {}, a.cookie)).status, 400);
  assert.equal(
    (await f.post("/api/billing/webhook", { type: "invoice.paid" })).status,
    400,
  );
  f.service.store.db
    .prepare("UPDATE customers SET trial_until=0 WHERE id=?")
    .run(me.user.id);
  const result = await (
    await f.post("/api/app/tools", { name: "whatsapp_pairing_start" }, a.cookie)
  ).json();
  assert(result.isError);
  assert.equal(f.fake.sockets.length, 0);
});
test("owner access outlives billing and counts unique sends across owned numbers without cutting them off", async (t) => {
  const f = await portalFixture(t);
  const owner = await f.register("owner@example.test");
  const other = await f.register("regular@example.test");
  const me = async (user) => (await f.get("/api/app/me", user.cookie)).json();
  const primary = await me(owner);
  const standard = await me(other);
  f.service.store.db
    .prepare("UPDATE customers SET owner_access=1 WHERE id=?")
    .run(primary.user.id);
  const second = await (
    await f.post("/api/app/numbers", { label: "Second" }, owner.cookie)
  ).json();
  const { db } = f.service.store;
  db.prepare(
    "UPDATE customers SET trial_until=0,owner_access=1 WHERE id=?",
  ).run(primary.user.id);
  db.prepare("INSERT INTO billing_holds VALUES(?,?,?,?,?)").run(
    "hold",
    primary.user.id,
    "",
    "disputed",
    Date.now(),
  );
  const portal = f.service.portal;
  for (let i = 0; i < 1000; i++)
    portal.checkSend(primary.account.id, "previous-" + i);
  const sender = portal.authorizeNumbers(
    { headers: { cookie: owner.cookie } },
    [second.id],
    "Owner agent",
  );
  await f.service.sessions.start(second.id);
  const socket = f.fake.sockets.at(-1);
  await socket.emit({ "connection.update": { connection: "open" } });
  const send = (account, requestId) =>
    f.service.tools.execute(
      "whatsapp_message_send",
      { account, requestId, to: "15550000099", text: "Test" },
      sender,
    );
  for (let i = 0; i < 21; i++) {
    const result = await send(second.id, "owner-send-request-" + i);
    assert.ok(!result.isError, result.content[0].text);
  }
  assert.ok(!(await send(second.id, "owner-send-request-0")).isError);
  assert.ok((await send(standard.account.id, "foreign-send-request")).isError);
  assert.equal(socket.sends.length, 21);
  const after = await me(owner);
  assert.equal(after.billing.accessActive, true);
  assert.equal(after.billing.ownerAccess, true);
  assert.equal(after.billing.enabled, false);
  assert.deepEqual(after.usage, { requests: 1021, monthlyLimit: null });
  assert.match(
    (await (await f.post("/api/app/checkout", {}, owner.cookie)).json()).error,
    /propietario/,
  );
  assert.deepEqual((await me(other)).usage, {
    requests: 0,
    monthlyLimit: plan.officialSendRequests,
  });
  const regularSender = portal.authorizeNumbers(
    { headers: { cookie: other.cookie } },
    [standard.account.id],
    "Regular agent",
  );
  for (let i = 0; i < 20; i++)
    portal.guard("whatsapp_message_send", regularSender);
  assert.throws(
    () => portal.guard("whatsapp_message_send", regularSender),
    /intentos/,
  );
  db.prepare("UPDATE customers SET trial_until=0 WHERE id=?").run(
    standard.user.id,
  );
  assert.equal((await me(other)).billing.accessActive, false);
  assert.throws(
    () => portal.checkSend(standard.account.id, "expired"),
    /activo/,
  );
});
test("closed registration offers a consent-based access request without creating an account", async (t) => {
  const f = await portalFixture(t, { signupOpen: false });
  for (const path of ["/", "/precios", "/producto", "/entrar"]) {
    const page = await (await f.get(path)).text();
    assert.match(page, /href="\/solicitar-acceso"/);
    assert.doesNotMatch(page, /href="\/registro"|\/api\/app\/checkout/);
  }
  const form = await (await f.get("/solicitar-acceso")).text();
  assert.match(form, /name="consent" type="checkbox" required/);
  const message = form.match(/name="message" value="([^"]+)"/)?.[1];
  assert.match(message, /acceso anticipado/);
  const email = "interest@example.test";
  const denied = await f.post("/api/app/contact", {
    email,
    message,
    consent: false,
  });
  assert.equal(denied.status, 400);
  const response = await f.post("/api/app/contact", {
    email,
    message,
    consent: true,
  });
  assert.equal(response.status, 201);
  const { id } = await response.json();
  const db = f.service.store.db;
  const requests = db
    .prepare("SELECT * FROM support_requests WHERE email=?")
    .all(email);
  assert.equal(requests.length, 1);
  assert.equal(requests[0].id, id);
  assert.equal(requests[0].message, message);
  assert.equal(
    db.prepare("SELECT count(*) AS total FROM customers").get().total,
    0,
  );
  assert.doesNotMatch(
    await (await f.get("/registro")).text(),
    /id="auth-form"/,
  );
});
test("open registration leads to the trial and keeps commercial billing separate", async (t) => {
  const f = await portalFixture(t);
  const home = await (await f.get("/")).text();
  assert.doesNotMatch(
    home.match(/<section class="hero".*?<\/section>/s)[0],
    /<button|aria-pressed|motion-toggle/,
  );
  assert.match(home, /href="#demo">Ver ejemplos/);
  assert.match(home, /href="\/registro">Empezar gratis/);
  assert.match(home, /Precio propuesto/);
  assert.equal(
    (await (await f.get("/api/app/config")).json()).billing.enabled,
    false,
  );
  assert.match(await (await f.get("/registro")).text(), /id="auth-form"/);
  const agents = await (await f.get("/agentes")).text();
  const hero = home.match(/<section class="hero".*?<\/section>/s)[0];
  assert.match(hero, /preparar respuestas y enviar mensajes con tu permiso/);
  assert.doesNotMatch(home, /href="\/acceso-meta"|Pide acceso/);
  for (const channel of ["whatsapp", "instagram", "facebook"])
    assert.ok(hero.includes("/platforms/" + channel + ".svg"));
  for (const id of [
    "openai",
    "claude",
    "muse",
    "grok",
    "codex",
    "gemini",
    "cursor",
  ]) {
    assert.ok(home.includes('href="/agentes#cliente-' + id + '"'), id);
    assert.ok(agents.includes('id="cliente-' + id + '"'), id);
  }
  assert.ok(
    agents.includes(
      "gemini mcp add --transport http essoria https://essoria.app/mcp",
    ),
  );
  const config = agents.match(
    /id="cliente-cursor".*?class="guide-value">([^<]+)/s,
  )[1];
  assert.equal(
    JSON.parse(config).mcpServers.essoria.url,
    "https://essoria.app/mcp",
  );
  for (const path of [
    "/integraciones",
    "/docs",
    "/guias",
    "/guias/whatsapp-qr-o-api",
    "/linktree",
    "/sitemap.xml",
  ]) {
    const page = await (await f.get(path)).text();
    assert.doesNotMatch(
      page,
      /\/acceso-meta|Pide acceso a Instagram|Pedir acceso a Meta/,
      path,
    );
  }
  const list = await (await f.get("/llms.txt")).text();
  assert.match(list, /\/agentes\)/);
  assert.doesNotMatch(list, /\/acceso-meta\)/);
  for (const [, asset] of home.matchAll(/(?:href|src)="(\/assets\/[^"]+)"/g))
    assert.equal((await f.get(asset)).status, 200, asset);
  const card = home.match(/property="og:image" content="([^"]+)"/)?.[1];
  assert.equal((await f.get(new URL(card).pathname)).status, 200);
});
test("Home and Product share the same read-only ChatGPT walkthrough", async (t) => {
  const { get } = await portalFixture(t);
  const home = await (await get("/")).text();
  const html = await (await get("/producto")).text();
  const preview = (page) =>
    page.match(/<figure class="product-chat".*?<\/figure>/s)?.[0];
  const demo = home.match(/<section id="demo".*?<\/section>/s)[0];
  assert.match(demo, /En acción/);
  assert.match(demo, /href="\/producto#multimedia"/);
  const chat = preview(demo);
  assert.match(chat, /<h2>ChatGPT<\/h2>/);
  assert.equal(chat, preview(html));
  assert.doesNotMatch(
    chat,
    /<(?:button|form|input|textarea|details|audio|video|a)\b|tabindex|contenteditable|role="button"|motion-toggle/i,
  );
  const draft = chat.match(/<div class="chat-draft".*?<\/div>/s)[0];
  assert.match(draft, /Pregunta lo que quieras/);
  assert.doesNotMatch(draft, /<img|essoria|brand/i);
  assert.doesNotMatch(home, /phone-input|data-scenario|class="phone"/);
  for (const page of [home, html]) {
    assert.match(page, /\/assets\/product\.js/);
    assert.match(page, /\/assets\/product\.css/);
  }
  assert.doesNotMatch(
    await (await get("/integraciones")).text(),
    /\/assets\/product\./,
  );
  const chats = [...chat.matchAll(/data-chat="(\w+)"/g)].map((m) => m[1]);
  assert.deepEqual(chats, [
    "pedidos",
    "ana",
    "ines",
    "julia",
    "nube",
    "cena",
    "leo",
    "resumen",
  ]);
  const cases = [
    ...chat.matchAll(
      /<article data-example="(\w+)">\s*<p class="chat-question">([^<]+)<\/p>(.*?)<\/article>/gs,
    ),
  ];
  assert.deepEqual(
    cases.map((m) => m[1]),
    chats,
  );
  for (const [, id, question, reply] of cases) {
    assert.equal(topic(question), id, question);
    assert.match(
      reply,
      /Consultando WhatsApp.*Consultó WhatsApp con Essoria.*class="chat-reply"/s,
    );
  }
});
test("Product keeps the local form inside Claude and renders the chat without scripts", async (t) => {
  const { get } = await portalFixture(t);
  const product = await get("/producto");
  assert.equal(product.status, 200);
  const html = await product.text();
  const intro = html.match(/<section class="product-intro.*?<\/section>/s)[0];
  assert.doesNotMatch(
    intro,
    /<audio|<video|aria-pressed|motion-toggle|pausar|reanudar|reproducir/i,
  );
  assert.match(intro, /<h2>ChatGPT<\/h2>/);
  assert.match(
    html,
    /aria-label="Ejemplo de una conversación en la app de Claude"/,
  );
  assert.match(html, /Conversaciones de ejemplo. No se envían mensajes/);
  const forms = html.match(/<form class="chat-composer".*?<\/form>/gs);
  assert.equal(forms.length, 1);
  assert.match(
    forms[0],
    /autocomplete="off" hidden>\s*<input id="phone-input"/,
  );
  assert.doesNotMatch(forms[0], /<img|essoria|brand/i);
  assert.doesNotMatch(html, /href="\/acceso-meta"|Pide acceso/);
  assert.match(html, /href="#como-funciona"/);
  assert.match(html, /id="como-funciona"/);
  for (const [, asset] of html.matchAll(/(?:href|src)="(\/assets\/[^"]+)"/g))
    assert.equal((await get(asset)).status, 200, asset);
  const cases = [
    ...html.matchAll(
      /<article data-example="(\w+)">\s*<p class="chat-question" dir="auto"><\/p>(.*?)<\/article>/gs,
    ),
  ];
  assert.equal(cases.length, 10);
  for (const [, , reply] of cases) {
    assert.match(
      reply,
      /<details class="chat-sources">.*<blockquote>.*<time>.*<div class="chat-reply">/s,
    );
  }
  assert.doesNotMatch(
    html,
    /connection-motion|<iframe|motion-play|recorrido de una consulta|\/motion\//i,
  );
  assert.doesNotMatch(
    product.headers.get("content-security-policy"),
    /unsafe-inline|sha256-/,
  );
  for (const file of [
    "/assets/motion/index.html",
    "/assets/motion/mobile/index.html",
    "/assets/motion/assets/composition.js",
  ])
    assert.equal((await get(file)).status, 404);
});
test("the local demo handles follow-ups, totals and missing data without sending", () => {
  assert.equal(topic("¿Qué dijo INÉS?"), "ines");
  assert.equal(topic("¿Y a qué hora pasa?", "ana"), "ana");
  assert.equal(topic("¿Quién viene, Ana o Julia?"), "pedidos");
  assert.equal(topic("¿Cuántas tazas en total?", "julia"), "total");
  assert.equal(topic("¿Me resumes el audio?"), "julia");
  assert.equal(topic("¿Qué dice la imagen?"), "ines");
  assert.equal(topic("¿Cuántas personas confirmaron?"), "pedidos");
  assert.equal(topic("¿Qué tengo pendiente?"), "pedidos");
  assert.equal(topic("¿Me mandas el último PDF?"), "nube");
  assert.equal(topic("¿Qué pasó en el grupo?"), "cena");
  assert.equal(topic("Mándale la foto a Leo"), "send");
  assert.equal(topic("¿Cuánto pagó Ana?"), undefined);
  assert.equal(topic("¿Qué dijo Pablo?", "pedidos"), undefined);
  assert.equal(topic("¿Qué me pidió Miriam?", "julia"), undefined);
  assert.equal(topic("El audio de Miguel", "ines"), undefined);
  assert.equal(topic("¿Qué hora es?", "leo"), undefined);
});
test("the phone frame is served and the audio is only playable on demand on Product", async (t) => {
  const { get } = await portalFixture(t);
  const page = await get("/producto");
  const html = await page.text();
  for (const [page, label] of [
    [html, "Conectar"],
    [await (await get("/en/product")).text(), "Connect"],
  ]) {
    for (const agent of [
      "Muse",
      "Grok",
      "ChatGPT",
      "Claude",
      "Codex",
      "Cursor",
      "Gemini CLI",
    ])
      assert.ok(
        page.includes('aria-label="' + label + " " + agent + '"'),
        agent,
      );
  }
  const player = html.match(/<audio[^>]+>/)?.[0];
  assert.match(player, /controls/);
  assert.match(player, /preload="metadata"/);
  assert.doesNotMatch(player, /autoplay|loop/);
  assert.match(html, /id="transcript".*cuatro tazas azules/);
  assert.match(html, /class="voice-note".*hidden/);
  const frame = "/assets/art/phone-frame.svg";
  assert((await (await get("/assets/product.css")).text()).includes(frame));
  const asset = await get(frame);
  assert.equal(asset.status, 200);
  assert.match(asset.headers.get("content-type"), /^image\/svg\+xml/);
  assert.match(
    html,
    /<img src="\/assets\/art\/tazas\.webp" alt="[^"]+lunares blancos/,
  );
  const policy = "content-security-policy";
  for (const r of [page, await get("/producto/")])
    assert.match(r.headers.get(policy), /media-src 'self'(?:;|$)/);
  assert.doesNotMatch((await get("/")).headers.get(policy), /media-src/);
  for (const [file, mime] of [
    ["tazas.webp", "image/webp"],
    ["pedido.mp3", "audio/mpeg"],
  ]) {
    const path = "/assets/art/" + file;
    assert(html.includes('src="' + path + '"'));
    const asset = await get(path);
    assert.equal(asset.status, 200);
    assert.equal(asset.headers.get("content-type"), mime);
    assert((await asset.arrayBuffer()).byteLength > 0);
  }
});
test("the site serves both original brand variants and marks", async (t) => {
  const { get } = await portalFixture(t);
  for (const [theme, color] of [
    ["light", "#00c9b7"],
    ["dark", "#45f4dc"],
  ]) {
    for (const asset of ["essoria", "mark"]) {
      const svg = await get(`/assets/brand/essoria/v2/${asset}-${theme}.svg`);
      assert.equal(svg.status, 200);
      const image = await svg.text();
      assert(image.includes(color));
      assert(
        image.includes(`viewBox="0 0 ${asset === "mark" ? 100 : 473} 100"`),
      );
    }
  }
});
test("public pages preserve availability truth, support requests persist, and metadata excludes private areas", async (t) => {
  const f = await portalFixture(t);
  for (const path of [
    "/",
    "/producto",
    "/integraciones",
    "/agentes",
    "/precios",
    "/docs",
    "/seguridad",
    "/contacto",
    "/solicitar-acceso",
    "/privacidad",
    "/terminos",
    "/entrar",
    "/registro",
    "/recuperar",
    "/estado",
  ]) {
    const r = await f.get(path);
    assert.equal(r.status, 200);
    assert(
      r.headers
        .get("content-security-policy")
        .includes("frame-ancestors 'none'"),
    );
    assert((await r.text()).includes("Essoria"));
  }
  const contact = await f.post("/api/app/contact", {
    email: "reader@example.test",
    message: "Please let me know when beta access becomes available.",
    consent: true,
  });
  assert.equal(contact.status, 201);
  const ticket = await contact.json();
  assert(
    f.service.store.db
      .prepare("SELECT id FROM support_requests WHERE id=?")
      .get(ticket.id),
  );
  const sitemap = await (await f.get("/sitemap.xml")).text();
  assert(!sitemap.includes("/app"));
  assert((await f.get("/app")).headers.get("x-robots-tag").includes("noindex"));
});

test("public guides are linked, readable without scripts and scoped to public metadata", async (t) => {
  const { get, base } = await portalFixture(t);
  const sitemap = await (await get("/sitemap.xml")).text();
  const links = [...sitemap.matchAll(/<loc>([^<]+)<\/loc>/g)].map(
    ([, url]) => new URL(url),
  );
  assert.equal(links.length, 42);
  assert.equal(new Set(links.map((u) => u.href)).size, links.length);
  const indexes = {},
    lists = {},
    pairs = new Map();
  for (const [path, file] of [
    ["/guias", "/llms.txt"],
    ["/en/guides", "/en/llms.txt"],
  ]) {
    indexes[path] = await (await get(path)).text();
    lists[path] = await (await get(file)).text();
    assert.equal(
      links.filter((u) => u.pathname.startsWith(path + "/")).length,
      6,
    );
  }
  const titles = new Set(),
    descriptions = new Set();
  for (const url of links) {
    const response = await get(url.pathname);
    assert.equal(response.status, 200, url.pathname);
    assert.doesNotMatch(
      response.headers.get("content-security-policy"),
      /unsafe-inline/,
    );
    const html = await response.text();
    assert.ok(html.includes(`rel="canonical" href="${url.href}"`));
    assert.equal(html.match(/<h1\b/g)?.length, 1, url.pathname);
    const en = url.pathname.startsWith("/en/");
    const guide = en ? "/en/guides" : "/guias";
    const lang = en ? "en" : "es";
    assert.equal(response.headers.get("content-language"), lang);
    assert.ok(html.includes('<html lang="' + lang + '">'));
    if (!url.pathname.endsWith("/linktree"))
      assert.ok(html.includes('href="' + guide + '"'), url.pathname);
    const alternates = Object.fromEntries(
      [
        ...html.matchAll(
          /<link rel="alternate" hreflang="([^"]+)" href="([^"]+)"/g,
        ),
      ].map(([, l, target]) => [l, target]),
    );
    assert.equal(alternates[lang], url.href);
    assert.equal(alternates["x-default"], alternates.es);
    assert.ok(links.some((u) => u.href === alternates[en ? "es" : "en"]));
    for (const [locale, target] of Object.entries(alternates))
      assert.ok(
        sitemap
          .split("<loc>" + url.href + "</loc>")[1]
          .split("</url>")[0]
          .includes('hreflang="' + locale + '" href="' + target + '"'),
      );
    pairs.set(url.href, alternates);
    assert.doesNotMatch(html, /name="robots" content="noindex"/);
    const title = html.match(/<title>([^<]+)<\/title>/)?.[1];
    const description = html.match(/name="description" content="([^"]+)"/)?.[1];
    assert.ok(
      title &&
        description &&
        !titles.has(title) &&
        !descriptions.has(description),
      url.pathname,
    );
    titles.add(title);
    descriptions.add(description);
    const isHome = url.pathname === (en ? "/en/" : "/");
    if (isHome || url.pathname.startsWith(guide + "/")) {
      const data = JSON.parse(
        html.match(/<script type="application\/ld\+json">(.+?)<\/script>/)[1],
      );
      assert.equal(data["@context"], "https://schema.org");
      const last = data["@graph"].at(-1);
      assert.equal(last.url, url.href);
      if (isHome) {
        assert.equal(last.name, "Essoria");
        const preview = new URL(
          html.match(/property="og:image" content="([^"]+)"/)[1],
        );
        assert.equal(last.image, preview.href);
        assert.ok(
          preview.pathname.endsWith(
            en ? "/social-card-en.png" : "/social-card.png",
          ),
        );
        const card = Buffer.from(
          await (await get(preview.pathname)).arrayBuffer(),
        );
        assert.equal(card.readUInt32BE(16), 1200);
        assert.equal(card.readUInt32BE(20), 630);
        assert.equal(last["@type"], "Service");
        assert.equal(last.provider.name, "KaizenTrick");
        assert.equal(last.provider.url, "https://kaizentrick.com/");
        assert.equal(last.provider.sameAs, undefined);
        assert.deepEqual(last.sameAs, [
          "https://www.linkedin.com/company/essoriaapp/",
          "https://www.facebook.com/profile.php?id=61598437822036",
          "https://www.instagram.com/essoriaapp/",
        ]);
        const hub = await (await get(en ? "/en/linktree" : "/linktree")).text();
        for (const profile of last.sameAs) {
          assert.ok(html.includes(`href="${profile}"`));
          assert.ok(hub.includes(`href="${profile}"`));
        }
        assert.equal((await get(new URL(last.logo).pathname)).status, 200);
        continue;
      }
      assert.equal(last["@type"], "TechArticle");
      assert.equal(data["@graph"][0].itemListElement.at(-1).item, url.href);
      assert.ok(html.includes(`datetime="${last.dateModified}"`));
      assert.ok(
        sitemap.includes(
          `<loc>${url.href}</loc><lastmod>${last.dateModified}</lastmod>`,
        ),
      );
      assert.ok(indexes[guide].includes(`href="${url.pathname}"`));
      assert.ok(lists[guide].includes(url.href));
      assert.ok(html.includes(en ? "Get started free" : "Empezar gratis"));
      assert.doesNotMatch(html, /<iframe|\/motion\//);
    }
  }
  for (const pair of pairs.values())
    assert.deepEqual(pairs.get(pair.es), pairs.get(pair.en));
  assert.doesNotMatch(
    sitemap + Object.values(lists).join(""),
    /\/(?:app|dashboard|operator|admin|mcp|api|entrar|registro)(?:\/|[)<])/,
  );
  for (const path of [
    "/app",
    "/registro",
    "/entrar",
    "/en/sign-up",
    "/en/sign-in",
  ]) {
    const privatePage = await (await get(path)).text();
    assert.doesNotMatch(privatePage, /application\/ld\+json/);
    assert.match(privatePage, /noindex/);
  }
  const registration = await (await get("/registro")).text();
  assert.match(registration, /href="\/terminos"/);
  assert.doesNotMatch(registration, /120 por hora|prueba privada/);
  const terms = await (await get("/terminos")).text();
  assert.match(terms, /método de vinculación no oficial/);
  assert.match(terms, /120 por hora y número/);
  assert.match(terms, /3 segundos entre solicitudes/);
  assert.match(terms, /5,000 respuestas/);
  assert.match(
    await (await get("/contacto")).text(),
    /mailto:contacto@kaizentrick\.com/,
  );
  const prices = await (await get("/guias/dos-numeros-whatsapp")).text();
  assert.match(prices, /USD 17\.50/);
  assert.match(prices, /cobros están desactivados/);
  const policy = await (await get("/guias/whatsapp-qr-o-api")).text();
  assert.match(policy, /depende de los permisos de tu cuenta/);
  assert.doesNotMatch(policy, /prueba privada/);
  assert.match(policy, /Meta-Terms-for-WhatsApp-Business-Platform/);
  assert.match(policy, /whatsapp\/pricing\/ai-providers/);
  for (const [from, to] of Object.entries({
    "/essoria": "/producto",
    "/confianza": "/seguridad",
    "/como-funciona": "/producto",
    "/login": "/entrar",
    "/favicon.ico": "/assets/brand/essoria/v2/favicon-48.png",
  })) {
    const response = await fetch(base + from + "?old=1", {
      redirect: "manual",
    });
    assert.equal(response.status, 301);
    assert.equal(response.headers.get("location"), to);
    assert.equal((await get(to)).status, 200);
  }
});
test("guides respect installations with closed registration", async (t) => {
  const { get } = await portalFixture(t, { signupOpen: false });
  const html = await (await get("/guias/dos-numeros-whatsapp")).text();
  assert.match(html, /Solicitar acceso/);
  assert.doesNotMatch(
    html,
    /Empezar gratis|href="\/registro"|prueba de 7 días/,
  );
});

test("privacy covers support, Stripe confirmation and separate encrypted recovery", async (t) => {
  const f = await portalFixture(t);
  const html = await (await f.get("/privacidad")).text();
  assert.match(html, /Solo el operador puede consultar la bandeja/);
  assert.match(html, /se confirman en Stripe/);
  assert.doesNotMatch(html, /guardamos la fecha de aceptación/);
  assert.match(html, /copias cifradas en un depósito privado de Cloudflare R2/);
  assert.match(html, /hasta 30 días/);
});

test("security and privacy pages explain opt-in Meta access and separate reply permission", async (t) => {
  const f = await portalFixture(t);
  for (const path of ["/seguridad", "/privacidad"]) {
    const html = await (await f.get(path)).text();
    assert.match(html, /Por defecto, tus agentes no tienen acceso/);
    assert.match(html, /Si eliges canales en la autorización de un agente/);
    assert.match(html, /Las credenciales de Meta se quedan en Essoria/);
    assert.match(html, /Responder requiere un permiso adicional/);
    assert.match(html, /Con un permiso independiente/);
    assert.match(html, /anteriores a la conexión o de más de 30 días/);
    assert.match(html, /href="\/app\/agentes"/);
    assert.doesNotMatch(
      html,
      /quedan fuera de las herramientas de los agentes/,
    );
  }
});

test("company grants restrict both MCP and queued wakes to chosen numbers", async (t) => {
  const f = await portalFixture(t),
    a = await f.register("multi@example.test", undefined, 2),
    b = await f.register("unrelated@example.test");
  const me = async (c) => (await f.get("/api/app/me", c)).json();
  const first = (await me(a.cookie)).account.id,
    other = (await me(b.cookie)).account.id;
  const second = (
    await (
      await f.post("/api/app/numbers", { label: "Ventas" }, a.cookie)
    ).json()
  ).id;
  const req = { headers: { cookie: a.cookie } };
  assert.throws(() =>
    f.service.portal.authorizeNumbers(req, [other], "Unrelated"),
  );
  const principal = f.service.portal.authorizeNumbers(
    req,
    [first, second],
    "QA",
  );
  const result = await f.service.tools.execute(
    "whatsapp_account_list",
    {},
    principal,
  );
  assert.deepEqual(
    JSON.parse(result.content[0].text)
      .accounts.map((a) => a.id)
      .sort(),
    [first, second].sort(),
  );
  assert(
    (
      await f.service.tools.execute(
        "whatsapp_account_status",
        { account: other },
        principal,
      )
    ).isError,
  );
  assert.deepEqual(principal.permissions, ["read", "send"]);
  const wake = f.service.portal.wake;
  const rows = () =>
    f.service.store.db.prepare("SELECT account,message FROM wake_queue").all();
  const input = (id, chat) => ({
    key: { id, remoteJid: chat },
    message: { conversation: "local test" },
  });
  const jid = "15551112222@s.whatsapp.net";
  const cfg = {
    url: "https://agent.example.test/inbox",
    contacts: [],
    mode: "new",
  };
  wake.configure(principal.tokenHash, cfg);
  const ingest = (account, id, live = true) =>
    f.service.sessions.ingest(account, input(id, jid), live);
  ingest(second, "1");
  ingest(second, "1");
  ingest(second, "2");
  ingest(other, "3");
  ingest(first, "history", false);
  assert.deepEqual(
    rows().map((r) => r.message),
    ["1"],
  );
  wake.configure(principal.tokenHash, {
    ...cfg,
    mode: "contacts",
    contacts: ["+15551112222"],
  });
  ingest(second, "4");
  assert.deepEqual(
    rows().map((r) => r.message),
    ["4"],
  );
  const received = [];
  const { Wake, signatureHeaders } = await import("../dist/wake.js");
  await new Wake(f.service.store, async (_, event) =>
    received.push(event),
  ).drain();
  assert.equal(received[0].account, second);
  assert.equal(received[0].messageId, "4");
  assert.equal(received[0].text, undefined);
  assert(
    signatureHeaders("test", "msg_1", "whsec_dGVzdA==")[
      "webhook-signature"
    ].startsWith("v1,"),
  );
  wake.configure(principal.tokenHash, null);
  ingest(second, "5");
  assert.equal(rows().length, 0);
  f.service.access.revoke(principal.tokenHash);
  assert.equal(f.service.access.resolve(principal), null);
});

test("2026 MCP serves discovery and authorized tools on the public transport", async (t) => {
  const f = await portalFixture(t),
    u = await f.register("modern@example.test");
  const me = await (await f.get("/api/app/me", u.cookie)).json();
  const key = f.service.access.issue(me.account.id, ["read", "send"]);
  const version = "2026-07-28";
  for (const [method, params] of [
    ["server/discover", {}],
    ["events/list", {}],
    ["tools/list", {}],
    ["tools/call", { name: "whatsapp_account_list", arguments: {} }],
  ]) {
    const response = await fetch(f.base + "/mcp", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
        Authorization: "Bearer " + key.token,
        "MCP-Protocol-Version": version,
        "Mcp-Method": method,
        ...(params.name ? { "Mcp-Name": params.name } : {}),
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method,
        params: {
          ...params,
          _meta: {
            "io.modelcontextprotocol/protocolVersion": version,
            "io.modelcontextprotocol/clientCapabilities": {},
          },
        },
      }),
    });
    const body = await response.text();
    assert.equal(response.status, 200, body);
    assert(!body.includes('"error":'), body);
    if (method === "server/discover") {
      assert.match(body, /"events":\{\}/);
      assert.ok(body.includes("io.modelcontextprotocol/events"));
    }
    if (method === "events/list")
      assert.match(body, /whatsapp.message.received/);
    if (method === "tools/list") assert(body.includes("whatsapp_message_send"));
  }
});

test("passwords require eight characters throughout the account lifecycle", async (t) => {
  const f = await portalFixture(t);
  const account = {
    email: "length@example.test",
    name: "Length test",
    acceptedTerms: true,
  };
  const password = "abcdefgh";
  assert.equal(
    (
      await f.post("/api/app/register", {
        ...account,
        password: password.slice(1),
      })
    ).status,
    400,
  );
  const registered = await f.post("/api/app/register", {
    ...account,
    password,
  });
  assert.equal(registered.status, 201);
  assert.deepEqual(await registered.json(), { ok: true });
  assert.equal(
    (await f.post("/api/app/login", { email: account.email, password })).status,
    200,
  );
  const cookie = registered.headers.get("set-cookie").split(";")[0];
  assert.equal(
    (await f.post("/api/app/delete", { password, confirm: "ELIMINAR" }, cookie))
      .status,
    200,
  );
});

test("password changes rotate browser sessions; receipt preferences stay per tenant and per number", async (t) => {
  const f = await portalFixture(t),
    email = "settings@example.test",
    current = "long-fictional-password-123";
  const a = await f.register(email, undefined, 2),
    b = await f.register("other@example.test");
  const me = async (cookie) => (await f.get("/api/app/me", cookie)).json();
  const first = (await me(a.cookie)).account.id,
    second = (
      await (await f.post("/api/app/numbers", { label: "B" }, a.cookie)).json()
    ).id;
  const pref = (id, cookie, enabled) =>
    f.post("/api/app/numbers/read-receipts", { account: id, enabled }, cookie);
  assert.equal((await pref(first, b.cookie, true)).status, 400);
  assert.equal((await pref(second, a.cookie, true)).status, 200);
  assert.deepEqual(
    (await me(a.cookie)).numbers.map((n) => n.readReceipts),
    [false, true],
  );
  const change = (old, password) =>
    f.post("/api/app/password", { current: old, password }, a.cookie);
  assert.equal((await change("incorrecta", "ocho1234")).status, 400);
  assert.equal((await change(current, "short")).status, 400);
  const oldSession = (
    await f.post("/api/app/login", { email, password: current })
  ).headers
    .get("set-cookie")
    .split(";")[0];
  const changed = await change(current, "ocho1234");
  assert.equal(changed.status, 200);
  for (const cookie of [a.cookie, oldSession])
    assert.equal((await f.get("/api/app/me", cookie)).status, 401);
  assert.equal(
    (
      await f.get(
        "/api/app/me",
        changed.headers.get("set-cookie").split(";")[0],
      )
    ).status,
    200,
  );
  assert.equal(
    (await f.post("/api/app/login", { email, password: current })).status,
    400,
  );
  assert.equal(
    (await f.post("/api/app/login", { email, password: "ocho1234" })).status,
    200,
  );
});

test("completed reconnection replaces earlier grants within the company, including a narrower set of numbers", async (t) => {
  const f = await portalFixture(t),
    a = await f.register("agent@example.test", undefined, 2),
    b = await f.register("different@example.test");
  const me = async (c) => (await f.get("/api/app/me", c)).json();
  const first = (await me(a.cookie)).account.id,
    other = (await me(b.cookie)).account.id,
    second = (
      await (await f.post("/api/app/numbers", { label: "B" }, a.cookie)).json()
    ).id;
  const start = (cookie, ids) =>
    f.service.portal.authorizeNumbers(
      { headers: { cookie } },
      ids,
      "ChatGPT",
      0,
      true,
    );
  const activate = (p, days) =>
    f.service.portal.activateConnection(
      p,
      {
        connection: "real-client",
        provider: "openai",
        permissions: ["read", "send"],
      },
      days ? Math.floor(Date.now() / 1000) + days * 86400 : 0,
      false,
    );
  const x = start(a.cookie, [first, second]),
    y = start(b.cookie, [other]);
  assert.equal((await me(a.cookie)).agents.length, 0);
  activate(x, 30);
  activate(y, 90);
  const narrow = start(a.cookie, [second]);
  assert(f.service.access.resolve(x));
  activate(narrow, 0);
  assert.equal(f.service.access.resolve(x), null);
  assert(f.service.access.resolve(y));
  const agents = (await me(a.cookie)).agents;
  assert.equal(agents.length, 1);
  assert.equal(agents[0].name, "Dot / ChatGPT");
  assert.equal(agents[0].expiresAt, 0);
  assert.deepEqual(agents[0].numberIds, [second]);
  assert.equal(
    (await f.post("/api/app/agents/revoke", { id: agents[0].id }, a.cookie))
      .status,
    200,
  );
  assert.equal(f.service.access.resolve(narrow), null);
  assert(f.service.access.resolve(y));
});

test("event expiry works when a full database defers indexing until reopen", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "essoria-events-"));
  const open = () => new Store(join(dir, "events.sqlite"), Buffer.alloc(32));
  let store = open();
  t.after(() => {
    if (store.db.isOpen) store.close();
    rmSync(dir, { recursive: true, force: true });
  });
  new AgentEvents(store);
  const { db } = store;
  const account = store.createAccount("events").id;
  db.exec("DROP INDEX deliveries_sub");
  db.prepare(
    "INSERT INTO agent_subscriptions VALUES('pending','owner',?,?,0),('expired','owner',?,1,0)",
  ).run(account, Date.now() + 60000, account);
  db.exec(
    "INSERT INTO agent_deliveries VALUES('old','expired','chat','old',1,1,1)",
  );
  db.prepare(
    `WITH RECURSIVE seq(i) AS (VALUES (1) UNION ALL SELECT i+1 FROM seq WHERE i<1000)
    INSERT INTO agent_deliveries SELECT i,'pending','chat',i,1,?,1 FROM seq`,
  ).run(Date.now() + 60000);
  const pages = db.prepare("PRAGMA page_count").get().page_count;
  db.exec("PRAGMA max_page_count=" + pages);
  const indexed = () =>
    store.db
      .prepare(
        "SELECT 1 FROM sqlite_master WHERE type='index' AND name='deliveries_sub'",
      )
      .get();
  const count = () =>
    store.db.prepare("SELECT count(*) n FROM agent_deliveries").get().n;
  const warning = t.mock.method(console, "warn", () => {});
  store.transaction(() => new AgentEvents(store));
  assert.equal(warning.mock.callCount(), 0);
  const worker = new AgentEvents(store);
  assert.equal(warning.mock.callCount(), 1);
  assert.ok(!indexed());
  await worker.drain();
  assert.equal(count(), 1000);
  store.close();

  store = open();
  new AgentEvents(store);
  assert.ok(indexed());
  assert.equal(count(), 1000);
});

test("event expiry and revocation discard only the affected queued deliveries", async (t) => {
  const { store, access } = fixture(t);
  const events = new AgentEvents(store);
  const queue = (name, expires) => {
    const account = store.createAccount(name).id;
    const owner = access.issue(account, ["read"]).id;
    store.db
      .prepare(
        "INSERT INTO agent_subscriptions(id,owner,account,expires) VALUES(?,?,?,?)",
      )
      .run(name, owner, account, expires);
    store.db
      .prepare("INSERT INTO agent_deliveries VALUES(?,?,?,?,?,?,1)")
      .run(name, name, "chat", "message", 1, Date.now() + 60000);
    return owner;
  };
  queue("expired", 1);
  const live = queue("active", Date.now() + 60000);
  const pending = () =>
    store.db
      .prepare("SELECT sub FROM agent_deliveries")
      .all()
      .map((r) => r.sub);
  await events.drain();
  assert.deepEqual(pending(), ["active"]);
  access.revoke(live);
  assert.deepEqual(pending(), []);
});

test("MCP events verify callbacks, preserve filters and ownership, sign delivery and stop on revoke", async (t) => {
  const f = await portalFixture(t),
    a = await f.register("events@example.test"),
    b = await f.register("other-events@example.test");
  const account = async (u) =>
    (await (await f.get("/api/app/me", u.cookie)).json()).account.id;
  const n = await account(a),
    other = await account(b);
  const p = f.service.portal.authorizeNumbers(
    { headers: { cookie: a.cookie } },
    [n],
    "Dot",
  );
  const foreign = f.service.portal.authorizeNumbers(
    { headers: { cookie: b.cookie } },
    [other],
    "Dot",
  );
  const events = f.service.portal.events,
    calls = [];
  await events.stop();
  const { createHmac, randomBytes } = await import("node:crypto");
  const secret = "whsec_" + randomBytes(32).toString("base64");
  const params = {
    name: "whatsapp.message.received",
    arguments: { account: n, contact: "+15555550001" },
    delivery: {
      url: "https://agent.example.test/callback",
      mode: "webhook",
      secret,
    },
    ttlMs: 100000,
  };
  events.post = async (url, body, headers) => {
    const data = JSON.parse(body);
    calls.push(data);
    const signed = createHmac("sha256", Buffer.from(secret.slice(6), "base64"))
      .update(
        headers["webhook-id"] + "." + headers["webhook-timestamp"] + "." + body,
      )
      .digest("base64");
    assert.equal(headers["webhook-signature"], "v1," + signed);
    assert(headers["X-MCP-Subscription-Id"]);
    return { status: 200, body: JSON.stringify({ challenge: data.challenge }) };
  };
  await assert.rejects(() =>
    events.handle("events/subscribe", params, foreign),
  );
  const accepted = await events.handle("events/subscribe", params, p),
    refresh = await events.handle("events/subscribe", params, p);
  assert.equal(accepted.id, refresh.id);
  assert.equal(calls.length, 1);
  const incoming = (id) => ({
    key: {
      id,
      remoteJid:
        id === "no"
          ? "15555550002@s.whatsapp.net"
          : "15555550001@s.whatsapp.net",
    },
    messageTimestamp: 1700000000,
    message: { conversation: "fixture" },
  });
  f.service.sessions.ingest(n, incoming("no"), true);
  f.service.sessions.ingest(n, incoming("yes"), true);
  f.service.sessions.ingest(n, incoming("yes"), true);
  f.service.sessions.ingest(other, incoming("other"), true);
  await events.drain();
  assert.equal(calls.length, 2);
  assert.equal(calls[1].data.messageId, "yes");
  assert(!JSON.stringify(calls[1]).includes("fixture"));
  assert.equal(events.status([p.tokenHash]).count, 1);
  const realPost = events.post;
  events.post = async () => ({ status: 410, body: "" });
  f.service.sessions.ingest(n, incoming("skip"), true);
  await events.drain();
  assert.equal(events.status([p.tokenHash]).count, 1);
  events.post = realPost;
  await events.handle(
    "events/unsubscribe",
    { ...params, delivery: { url: params.delivery.url } },
    p,
  );

  await events.handle("events/unsubscribe", params, p);
  assert.equal(events.status([p.tokenHash]).count, 0);
  const post = events.post;
  events.post = async () => ({ status: 200, body: '{"challenge":"wrong"}' });
  await assert.rejects(
    () => events.handle("events/subscribe", params, p),
    (e) => e.code === -32015,
  );
  await assert.rejects(
    () => events.handle("events/subscribe", params, p, true),
    (e) => e.code === -32027,
  );
  events.post = post;
  await events.handle("events/subscribe", params, p);
  f.service.sessions.ingest(n, incoming("late"), true);
  f.service.access.revoke(p.tokenHash);
  await events.drain();
  assert.equal(calls.length, 3);
});

test("legacy MCP initialization advertises events and exposes the authenticated event catalog", async (t) => {
  const f = await portalFixture(t),
    u = await f.register("event-legacy@example.test");
  const me = await (await f.get("/api/app/me", u.cookie)).json(),
    key = f.service.access.issue(me.account.id, ["read"]);
  const invoke = async (method, params) => {
    const res = await fetch(f.base + "/mcp", {
      method: "POST",
      headers: {
        Authorization: "Bearer " + key.token,
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
        "MCP-Protocol-Version": "2025-03-26",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    });
    return res.json();
  };
  const hello = await invoke("initialize", {
    protocolVersion: "2025-03-26",
    clientInfo: { name: "test", version: "1" },
    capabilities: {},
  });
  assert.deepEqual(hello.result.capabilities.events, {});
  assert.equal(
    (await invoke("events/list", {})).result.events[0].name,
    "whatsapp.message.received",
  );
  assert.equal(
    (await invoke("events/subscribe", { name: "invalid" })).error.code,
    -32602,
  );
});

test("downscoping a company connection removes its active read subscriptions", async (t) => {
  const f = await portalFixture(t),
    u = await f.register("narrow-events@example.test");
  const { account } = await (await f.get("/api/app/me", u.cookie)).json(),
    p = f.service.portal.authorizeNumbers(
      { headers: { cookie: u.cookie } },
      [account.id],
      "Dot",
    );
  const info = {
    connection: "provider-and-client",
    provider: "openai",
    permissions: ["read", "send"],
  };
  f.service.portal.activateConnection(p, info, 0, false);
  const events = f.service.portal.events;
  events.post = async (_url, b) => ({
    status: 200,
    body: JSON.stringify({ challenge: JSON.parse(b).challenge }),
  });
  await events.handle(
    "events/subscribe",
    {
      name: "whatsapp.message.received",
      arguments: { account: account.id },
      delivery: {
        mode: "webhook",
        url: "https://example.test/cb",
        secret: "whsec_" + Buffer.alloc(32, 3).toString("base64"),
      },
    },
    p,
  );
  assert.equal(events.status([p.tokenHash]).count, 1);
  f.service.portal.activateConnection(
    p,
    { ...info, permissions: ["send"] },
    0,
    true,
  );
  assert.equal(events.status([p.tokenHash]).count, 0);
  assert.deepEqual(f.service.access.resolve(p).permissions, ["send"]);
});

test("agent consent survives parallel tabs and login in a second browser, with one decision per request", async (t) => {
  const f = await portalFixture(t);
  const origin = f.service.config.publicUrl;
  const user = await f.register("agent-consent@example.test", undefined, 2);
  const primary = (await (await f.get("/api/app/me", user.cookie)).json())
    .account.id;
  const second = (
    await (
      await f.post("/api/app/numbers", { label: "Second" }, user.cookie)
    ).json()
  ).id;
  const field = (html, name) =>
    html.match(new RegExp('name="' + name + '" value="([^"]+)"'))[1];

  async function review(response) {
    assert.equal(response.status, 200);
    const html = await response.text();
    return {
      id: field(html, "request"),
      proof: field(html, "proof"),
      cookie: response.headers.get("set-cookie").split(";")[0],
    };
  }
  async function begin(name) {
    const callback = "https://" + name.toLowerCase() + ".example.test/callback";
    const reg = await f.post("/register", {
      client_name: name,
      redirect_uris: [callback],
      token_endpoint_auth_method: "none",
    });
    assert.equal(reg.status, 201);
    const client = await reg.json();
    const query = new URLSearchParams({
      client_id: client.client_id,
      redirect_uri: callback,
      state: name,
      response_type: "code",
      code_challenge_method: "S256",
      code_challenge: "a".repeat(43),
    });
    return review(await f.get("/authorize?" + query));
  }
  async function browserReturn(response) {
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("referrer-policy"), "no-referrer");
    assert.match(response.headers.get("cache-control"), /no-store/);
    const page = await response.text();
    const automatic = page.match(
      /http-equiv="refresh" content="0;url=([^"]+)"/,
    )[1];
    const manual = page.match(/href="([^"]+)">Volver al agente</)[1];
    assert.equal(manual, automatic);
    return new URL(automatic.replaceAll("&amp;", "&"));
  }
  function accept(flow, cookie, number, decision = "approve") {
    return fetch(f.base + "/oauth/consent", {
      method: "POST",
      redirect: "manual",
      headers: {
        origin,
        accept: "text/html",
        cookie: user.cookie + "; " + cookie,
      },
      body: new URLSearchParams({
        decision,
        request: flow.id,
        proof: flow.proof,
        company: "yes",
        number,
        send: "yes",
      }),
    });
  }

  const [grok, initialMuse] = await Promise.all([begin("Grok"), begin("Muse")]);
  assert.notEqual(grok.cookie.split("=")[0], initialMuse.cookie.split("=")[0]);
  const consent = await f.get(
    "/oauth/choose?request=" + initialMuse.id,
    user.cookie,
  );
  assert.equal(consent.headers.get("cache-control"), "no-store, no-transform");
  const formHtml = await consent.clone().text();
  const option = formHtml.match(/<input [^>]*name="send"[^>]*>/)?.[0] ?? "";
  assert.match(option, /type="checkbox"/);
  assert.doesNotMatch(option, /checked|hidden/);
  assert.match(formHtml, /Permitir también el envío/);
  const muse = await review(consent);
  assert.equal(muse.id, initialMuse.id);
  assert.notEqual(muse.proof, initialMuse.proof);
  const english = await f.get(
    "/oauth/choose?request=" + muse.id + "&lang=en",
    user.cookie + "; " + muse.cookie,
  );
  const translated = await english.text();
  assert.match(translated, /<html lang="en">/);
  assert.match(translated, /Sending requires separate permission/);
  assert.equal(field(translated, "request"), muse.id);
  assert.equal(field(translated, "proof"), muse.proof);
  assert.equal(translated.match(/<input [^>]*name="send"[^>]*>/)?.[0], option);
  assert.ok(
    !translated.match(/<a [^>]*data-language[^>]*>/)[0].includes(muse.proof),
  );
  const browser = [grok.cookie, muse.cookie].join("; ");
  const mismatch = await accept(initialMuse, browser, second);
  assert.equal(mismatch.status, 400);
  assert((await mismatch.text()).includes("Revisar permisos"));
  for (const [name, flow, number] of [
    ["Grok", grok, primary],
    ["Muse", muse, second],
  ]) {
    const response = await accept(flow, browser, number);
    const redirect = await browserReturn(response);
    assert.equal(redirect.hostname, name.toLowerCase() + ".example.test");
    assert.equal(redirect.searchParams.get("state"), name);
    assert(redirect.searchParams.get("code"));
    assert.equal(
      response.headers.get("set-cookie").split("=")[0],
      flow.cookie.split("=")[0],
    );
    assert.equal((await accept(flow, browser, number)).status, 400);
  }
  assert.equal(
    (await accept(initialMuse, initialMuse.cookie, second)).status,
    400,
  );
  const cursor = await begin("Cursor");
  const cancelled = await browserReturn(
    await accept(cursor, cursor.cookie, primary, "cancel"),
  );
  assert.equal(cancelled.host, "cursor.example.test");
  assert.equal(cancelled.searchParams.get("error"), "access_denied");
  assert.equal(cancelled.searchParams.get("state"), "Cursor");
  assert.equal(cancelled.searchParams.has("code"), false);
  const expired = await begin("Muse");
  f.service.oauth.store.db
    .prepare("UPDATE records SET expires=1 WHERE kind='pending' AND id=?")
    .run(expired.id);
  const response = await accept(expired, expired.cookie, second);
  assert.equal(response.status, 400);
  assert((await response.text()).includes("Esta solicitud ya terminó"));
});

test("Cursor automation wakes use the saved webhook key, preserve filters and isolate credentials", async (t) => {
  const { randomBytes, randomUUID } = await import("node:crypto");
  const { Wake, deliverWake } = await import("../dist/wake.js");
  const f = await portalFixture(t);
  const user = await f.register("cursor@example.test"),
    otherUser = await f.register("second@example.test");
  const me = async () => (await f.get("/api/app/me", user.cookie)).json();
  const account = (await me()).account.id;
  const p = f.service.portal.authorizeNumbers(
    { headers: { cookie: user.cookie } },
    [account],
    "Cursor",
    0,
    true,
  );
  f.service.portal.activateConnection(
    p,
    { connection: "cursor-test", permissions: ["read", "send"] },
    0,
    false,
  );
  const id = (await me()).agents[0].id;
  const url = "https://api2.cursor.sh/automations/webhook/" + randomUUID();
  const token = randomBytes(32).toString("base64url");
  const set = (settings, cookie = user.cookie) =>
    f.post("/api/app/agents/wake", { id, settings }, cookie);
  const data = { mode: "all", contacts: [], url };
  assert.equal((await set(data)).status, 400);
  assert.equal(
    (await set({ ...data, cursorKey: "Bearer key\r\nX-Other: test" })).status,
    400,
  );
  assert.equal(
    (await set({ ...data, cursorKey: token }, otherUser.cookie)).status,
    400,
  );
  assert.equal(
    (await set({ ...data, cursorKey: "Authorization: Bearer " + token }))
      .status,
    200,
  );
  const config = (await me()).agents[0].wake;
  assert.deepEqual(config, {
    mode: "all",
    contacts: [],
    host: "api2.cursor.sh",
    hasCursorKey: true,
  });
  const contact = "+15555551234";
  assert.equal(
    (await set({ mode: "contacts", contacts: [contact] })).status,
    200,
  );
  assert.equal((await set({ ...data, url: url + "-other" })).status, 400);
  assert.equal(
    (
      await set({
        ...data,
        url: "https://example.test/agent",
        cursorKey: token,
      })
    ).status,
    400,
  );
  assert.equal(
    (
      await set({
        ...data,
        url: "https://api2.cursor.sh/another/path",
        cursorKey: token,
      })
    ).status,
    400,
  );
  await f.service.portal.wake.stop();
  const calls = [];
  const post = async (to, body, headers) => {
    calls.push({ to, body, headers });
    return { status: calls.length === 1 ? 503 : 200, body: "" };
  };
  const worker = new Wake(f.service.store, (settings, event) =>
    deliverWake(settings, event, post),
  );
  const ingest = (number, message) =>
    f.service.sessions.ingest(
      account,
      {
        key: { id: message, remoteJid: number + "@s.whatsapp.net" },
        message: { conversation: "contenido privado de prueba" },
      },
      true,
    );
  ingest("15555550011", "filtered");
  ingest(contact.slice(1), "accepted");
  ingest(contact.slice(1), "accepted");
  await worker.drain();
  f.service.store.db.prepare("UPDATE wake_queue SET due=0").run();
  await worker.drain();
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[0], calls[1]);
  const event = JSON.parse(calls[0].body),
    headers = calls[0].headers;
  assert.deepEqual(headers, {
    Authorization: "Bearer " + token,
    "Idempotency-Key": event.eventId,
  });
  assert.equal(calls[0].to, url);
  assert.equal(event.account, account);
  assert.equal(event.messageId, "accepted");
  assert.match(event.context, /MCP/);
  assert(!calls[0].body.includes("contenido privado"));
  assert.equal(
    (
      await set({
        ...data,
        url: "https://example.test/generic",
        signingKey: "fixture-signature",
      })
    ).status,
    200,
  );
  ingest(contact.slice(1), "generic");
  await worker.drain();
  assert.equal(calls[2].headers.Authorization, undefined);
  assert(calls[2].headers["X-Essoria-Signature"]);
  assert.equal((await me()).agents[0].wake.hasSigningKey, true);
  assert.equal(
    (await set({ mode: "all", contacts: [], signingKey: "" })).status,
    200,
  );
  assert.equal((await me()).agents[0].wake.hasSigningKey, undefined);
  assert.equal((await set(null)).status, 200);
  ingest(contact.slice(1), "off");
  await worker.drain();
  assert.equal(calls.length, 3);
});

test("instance names are private to the owner and editing one preserves its session and grants", async (t) => {
  const { register, post, get, service, fake } = await portalFixture(t);
  const a = await register("labels@example.test", undefined, 2);
  const b = await register("other-space@example.test");
  const me = async () => (await get("/api/app/me", a.cookie)).json();
  const first = (await me()).account.id;
  const { id: second } = await (
    await post("/api/app/numbers", { label: "Soporte" }, a.cookie)
  ).json();
  service.portal.authorizeNumbers(
    { headers: { cookie: a.cookie } },
    [first, second],
    "Agente",
  );
  const before = await me();
  const edit = (account, label, cookie = a.cookie, extra = {}) =>
    post("/api/app/numbers/rename", { account, label, ...extra }, cookie);
  assert.equal((await edit(first, "Ajeno", b.cookie)).status, 400);
  assert.equal((await edit(first, "Anónimo", null)).status, 401);
  assert.equal((await edit(first, "  ")).status, 400);
  assert.equal((await edit(second, "x".repeat(65))).status, 400);
  assert.equal(
    (await edit(second, "Impostor", a.cookie, { state: "open" })).status,
    400,
  );
  assert.deepEqual((await me()).numbers, before.numbers);
  assert.deepEqual(await (await edit(second, "  Atención  ")).json(), {
    label: "Atención",
  });
  assert.equal((await edit(first, "Ventas")).status, 200);
  const after = await me();
  assert.deepEqual(
    after.numbers,
    before.numbers.map((n) => ({
      ...n,
      label: n.id === first ? "Ventas" : "Atención",
    })),
  );
  assert.deepEqual(after.agents, before.agents);
  assert.deepEqual(after.usage, before.usage);
  assert.equal(after.billing.enabled, false);
  await service.sessions.start(first);
  await fake.sockets
    .at(-1)
    .emit({ "connection.update": { connection: "open" } });
  assert.equal((await me()).account.label, "Ventas");
  assert.equal((await edit(first, "Comercial")).status, 200);
  await fake.sockets
    .at(-1)
    .emit({ "connection.update": { connection: "open" } });
  const reopened = await me();
  assert.equal(reopened.account.label, "Comercial");
  assert.equal(reopened.account.state, "open");
  assert.deepEqual(reopened.agents, before.agents);
});

test("each workspace opens the correct section without embedding private account data", async (t) => {
  const { get, register } = await portalFixture(t);
  const owner = await register("private-workspace@example.test");
  for (const [url, section] of [
    ["/app", "conexiones"],
    ["/app/conexiones", "conexiones"],
    ["/app/canales", "canales"],
    ["/app/mensajes", "mensajes"],
    ["/app/agentes", "agentes"],
    ["/app/cuenta", "cuenta"],
  ]) {
    const page = await get(url, owner.cookie);
    assert.equal(page.status, 200);
    assert.equal(page.headers.get("cache-control"), "no-store, no-transform");
    assert.equal(page.headers.get("x-robots-tag"), "noindex");
    const html = await page.text();
    assert(!html.includes("private-workspace@example.test"));
    assert.equal(html, await (await get(url)).text());
    assert(html.includes(`href="/app/${section}" aria-current="page"`));
    assert.equal(html.match(/aria-current="page"/g)?.length, 1);
    assert(html.includes("/assets/brand/essoria/v2/essoria-light.svg"));
  }
  const publicState = await (await get("/api/app/config")).json();
  assert.equal(publicState.billing.enabled, false);
  assert.equal((await get("/api/app/me")).status, 401);
  for (const asset of [
    "essoria.css",
    "workspace.js",
    "essoria.js",
    "consent.css",
  ]) {
    const res = await get("/assets/" + asset);
    assert.equal(res.status, 200);
    assert.match(res.headers.get("content-type"), /css|javascript/);
  }
});

test("dashboard is the single private landing page for current and legacy operator bookmarks", async (t) => {
  const { base, get } = await portalFixture(t);
  const page = await fetch(base + "/dashboard", { redirect: "manual" });
  assert.equal(page.status, 200);
  assert.equal(page.headers.get("x-robots-tag"), "noindex");
  assert.equal(page.headers.get("referrer-policy"), "no-referrer");
  assert.match(
    page.headers.get("content-security-policy"),
    /frame-ancestors 'none'/,
  );
  const html = await page.text();
  assert.match(html, /<title>Dashboard · Essoria<\/title>/);
  assert.match(html, /<h1>Dashboard<\/h1>/);
  assert.match(html, /id="access-key" type="password"/);
  assert.match(html, /id="workspace" hidden/);
  for (const path of [
    "/operator",
    "/admin",
    "/operator/?old=1",
    "/dashboard/",
    "/Dashboard",
  ]) {
    const legacy = await fetch(base + path, { redirect: "manual" });
    assert.equal(legacy.status, 308);
    assert.equal(legacy.headers.get("location"), "/dashboard");
    assert.equal(legacy.headers.get("cache-control"), "no-store, no-transform");
    assert.equal(legacy.headers.get("set-cookie"), null);
    const followed = await get(path);
    assert.equal(followed.url, base + "/dashboard");
    assert.equal(await followed.text(), html);
  }
  const robots = await (await get("/robots.txt")).text();
  assert.match(robots, /^Disallow: \/dashboard$/m);
  assert.doesNotMatch(
    await (await get("/sitemap.xml")).text(),
    /\/(dashboard|operator|admin)\b/,
  );
});

test("HTML stays unmodified and only public files opt in to shared caching", async (t) => {
  const { get } = await portalFixture(t);
  for (const path of [
    "/",
    "/producto",
    "/registro",
    "/entrar",
    "/dashboard",
    "/app/agentes",
    "/oauth/choose",
  ]) {
    const page = await get(path);
    assert.equal(page.status, path === "/oauth/choose" ? 400 : 200);
    assert.match(page.headers.get("content-type"), /text\/html/);
    assert.equal(page.headers.get("cache-control"), "no-store, no-transform");
    assert.doesNotMatch(
      page.headers.get("content-security-policy"),
      /cloudflareinsights|unsafe-inline/,
    );
  }
  for (const path of [
    "/assets/home.css?v=2.1",
    "/assets/workspace.js?v=2.2",
    "/assets/fonts/geist-latin.woff2",
    "/assets/brand/essoria/v2/mark-light.svg",
  ]) {
    const file = await get(path);
    assert.equal(file.status, 200);
    assert.equal(file.headers.get("cache-control"), "public, max-age=3600");
    assert.equal(file.headers.get("set-cookie"), null);
  }
  for (const path of [
    "/api/app/me",
    "/api/app/config",
    "/assets/missing-file.js",
    "/health",
  ]) {
    assert.equal((await get(path)).headers.get("cache-control"), "no-store");
  }
});

test("company seats are checked both at agent consent and activation without blocking replacement", async (t) => {
  const f = await portalFixture(t);
  const { cookie } = await f.register("agents@example.test");
  const me = async () => (await f.get("/api/app/me", cookie)).json();
  const { account } = await me();
  const { portal } = f.service;
  const issue = (connection) =>
    portal.authorizeNumbers(
      { headers: { cookie } },
      [account.id],
      "Client",
      30,
      true,
      connection,
    );
  const activate = (p, connection) =>
    portal.activateConnection(
      p,
      { connection, permissions: ["read"] },
      Math.floor(Date.now() / 1000) + 86400,
      false,
    );
  const race = issue("parallel");
  for (let i = 0; i < plan.maxAgents; i++)
    activate(issue("client" + i), "client" + i);
  assert.equal((await me()).agents.length, 5);
  assert.throws(() => issue("new"), /cinco conexiones/);
  assert.throws(() => activate(race, "parallel"), /cinco conexiones/);
  assert.equal((await me()).agents.length, 5);
  activate(issue("client1"), "client1");
  assert.equal((await me()).agents.length, 5);
  assert.equal(
    (
      await f.post(
        "/api/app/agents/revoke",
        { id: (await me()).agents[0].id },
        cookie,
      )
    ).status,
    200,
  );
  activate(issue("new"), "new");
  assert.equal((await me()).agents.length, 5);
});

test("billing pauses a linked socket without erasing credentials, and never restarts a manually paused phone", async (t) => {
  const f = await portalFixture(t);
  const { cookie } = await f.register("pausing@example.test");
  const id = (await (await f.get("/api/app/me", cookie)).json()).account.id;
  const { store, sessions } = f.service;
  await sessions.start(id);
  const socket = f.fake.sockets.at(-1);
  await socket.emit({
    "creds.update": { me: { id: socket.self } },
    "connection.update": { connection: "open" },
  });
  const trial = (through) =>
    store.db
      .prepare("UPDATE customers SET trial_until=? WHERE account=?")
      .run(through, id);
  trial(0);
  await sessions.reconcileAccess(true);
  assert.ok(socket.closed);
  assert.equal(socket.loggedOut, false);
  assert.equal(store.account(id).state, "paused");
  assert.equal(sessions.hasLinkedSession(id), true);
  await sessions.resume();
  assert.equal(f.fake.sockets.length, 1);
  await assert.rejects(sessions.start(id), /acceso activo/);
  trial(Date.now() + 3600000);
  await sessions.reconcileAccess(false);
  assert.equal(f.fake.sockets.length, 1);
  await sessions.reconcileAccess(true);
  assert.equal(f.fake.sockets.length, 2);
  await sessions.disconnect(id);
  await sessions.reconcileAccess(true);
  await sessions.resume();
  assert.equal(f.fake.sockets.length, 2);
});

test("a QR slot meters text and files together, charging only admitted sends, per linked number", async (t) => {
  const f = await portalFixture(t);
  const { cookie } = await f.register("pace@example.test", undefined, 2);
  const me = async () => (await f.get("/api/app/me", cookie)).json();
  const first = (await me()).account.id;
  const second = (
    await (await f.post("/api/app/numbers", { label: "B" }, cookie)).json()
  ).id;
  const { sessions } = f.service;
  for (const id of [first, second]) {
    await sessions.start(id);
    const socket = f.fake.sockets.at(-1);
    if (id === second) socket.self = "15550000003:2@s.whatsapp.net";
    await socket.emit({ "connection.update": { connection: "open" } });
  }
  const send = (id, key, payload) =>
    sessions.send(id, "15550000002", key, payload);
  const file = {
    media: {
      kind: "document",
      base64: Buffer.from("sample").toString("base64"),
      mimeType: "text/plain",
    },
  };
  const a = await send(first, "text", { text: "Test" });
  assert.deepEqual(await send(first, "text", { text: "Test" }), a);
  await assert.rejects(send(first, "file", file), /Espera/);
  assert.equal((await send(second, "file", file)).status, "accepted");
  assert.deepEqual(
    f.fake.sockets.map((s) => s.sends.length),
    [1, 1],
  );
  const after = await me();
  assert.equal(after.billing.qrUsed, 2);
  assert.deepEqual(after.usage, { requests: 0, monthlyLimit: 5000 });
});

const operatorGet = (
  f,
  path = "/api/operator/users",
  token = f.service.config.adminToken,
  headers = {},
) =>
  fetch(f.base + path, {
    headers: { Authorization: "Bearer " + token, ...headers },
  });

test("the dashboard restores only a live operator session in its own tab", async (t) => {
  const f = await portalFixture(t);
  const { config } = f.service;
  const { cookie: customer } = await f.register("directory@example.test");
  const path = "/api/operator/session";
  const login = (origin = config.publicUrl) =>
    fetch(f.base + path, {
      method: "POST",
      headers: { Origin: origin, Authorization: "Bearer " + config.adminToken },
    });
  assert.equal((await login("https://other.example")).status, 403);
  const response = await login();
  assert.equal(response.status, 200);
  const set = response.headers.get("set-cookie");
  assert.match(set, /HttpOnly/);
  assert.match(set, /SameSite=Strict/);
  assert.match(set, /Path=\/api\/operator;/);
  const { tab, tools } = await response.json();
  assert.ok(
    tab && !set.includes(config.adminToken) && tab !== config.adminToken,
  );
  assert.ok(tools.includes("whatsapp_account_list"));
  assert.ok(!tools.includes("whatsapp_message_send"));
  const headers = {
    Cookie: set.split(";")[0],
    "X-Essoria-Dashboard": tab,
    Origin: config.publicUrl,
  };
  const request = (url, method = "GET", extra, body) =>
    fetch(f.base + url, {
      method,
      headers: { ...headers, ...extra },
      body: body && JSON.stringify(body),
    });
  const users = "/api/operator/users";
  for (const extra of [
    { Cookie: customer },
    { "X-Essoria-Dashboard": "" },
    { "X-Essoria-Dashboard": "different-tab" },
    { Authorization: "Bearer invalid" },
    { Origin: "https://other.example" },
    { "Sec-Fetch-Site": "cross-site" },
  ]) {
    const denied = await request(users, "GET", extra);
    assert.ok([401, 403].includes(denied.status));
    assert.doesNotMatch(await denied.text(), /directory@example/);
  }
  assert.equal((await f.get(users, headers.Cookie)).status, 401);
  assert.equal((await request("/api/tools/list")).status, 401);
  assert.equal((await request("/mcp", "POST")).status, 401);
  for (let reload = 0; reload < 2; reload++) {
    const restored = await request(path);
    assert.equal(restored.headers.get("set-cookie"), null);
    assert.deepEqual(await restored.json(), { operator: true, tools });
    assert.equal((await (await request(users)).json()).users.length, 1);
    assert.equal(
      (await request("/api/operator/support?summary=1")).status,
      200,
    );
  }
  const call = (name) =>
    request(
      "/api/operator/tools",
      "POST",
      { "Content-Type": "application/json" },
      { name, arguments: {} },
    );
  assert.equal((await call("whatsapp_account_list")).status, 200);
  assert.equal((await call("whatsapp_message_send")).status, 403);
  assert.equal(
    (await request(path, "DELETE", { Origin: "https://other.example" })).status,
    403,
  );
  const logout = await request(path, "DELETE");
  assert.equal(logout.status, 204);
  assert.match(logout.headers.get("set-cookie"), /Expires=Thu, 01 Jan 1970/);
  assert.equal((await request(path)).status, 401);
  assert.equal((await request(users)).status, 401);
  assert.equal((await f.get("/api/app/me", customer)).status, 200);
});

test("operator sessions expire and stop working when the admin key changes", async (t) => {
  const {
    base,
    service: { config },
  } = await portalFixture(t, { publicUrl: "https://dashboard.example" });
  const url = base + "/api/operator/session";
  const session = async () => {
    const response = await fetch(url, {
      method: "POST",
      headers: {
        Origin: config.publicUrl,
        Authorization: "Bearer " + config.adminToken,
      },
    });
    const set = response.headers.get("set-cookie");
    assert.ok(set.includes("; Secure"));
    const headers = {
      Cookie: set.split(";")[0],
      "X-Essoria-Dashboard": (await response.json()).tab,
    };
    return () => fetch(url, { headers });
  };
  const first = await session();
  assert.equal((await first()).status, 200);
  config.adminToken += "rotated";
  assert.equal((await first()).status, 401);
  const second = await session();
  const now = Date.now();
  t.mock.method(Date, "now", () => now + 8 * 3600_000);
  assert.equal((await second()).status, 401);
});

test("the private dashboard detects late and failed backups without returning operational secrets", async (t) => {
  const f = await portalFixture(t);
  const dir = join(f.service.config.dataDir, "maintenance");
  const get = async () => (await (await operatorGet(f)).json()).backup;
  assert.equal(await get(), undefined);
  mkdirSync(dir);
  assert.deepEqual(await get(), { state: "service" });
  const save = (receipt) =>
    writeFileSync(
      join(dir, "backup.json"),
      JSON.stringify({ ...receipt, secret: "MUST-NOT-LEAVE" }),
    );
  const at = Date.now();
  const success = { state: "ok", at, size: 123, used: 300 };
  save(success);
  assert.deepEqual(await get(), success);
  const old = at - 27 * 3600_000;
  save({ ...success, at: old });
  assert.deepEqual(await get(), { state: "late", at: old });
  save({ state: "budget", at });
  assert.deepEqual(await get(), { state: "budget", at });
  save({ state: "unexpected private content", at });
  assert.deepEqual(await get(), { state: "service" });
  assert.equal((await f.get("/api/operator/users")).status, 401);
  assert.equal(
    (await (await f.get("/api/app/config")).json()).backup,
    undefined,
  );
});

test("only the direct operator credential can read the directory, never delegated grants or a customer session", async (t) => {
  const f = await portalFixture(t);
  const { cookie } = await f.register("registered@example.test");
  const { store, access, oauth } = f.service;
  store.db.exec("UPDATE customers SET owner_access=1");
  const account = store.db
    .prepare("SELECT account FROM customers")
    .get().account;
  const path = "/api/operator/users";
  for (const response of [
    await f.get(path),
    await f.get(path, cookie),
    await operatorGet(f, path, "invalid"),
    await operatorGet(f, path, undefined, {
      Origin: "https://elsewhere.example",
    }),
  ]) {
    assert.ok([401, 403].includes(response.status));
    assert.doesNotMatch(await response.text(), /registered@example/);
  }
  const delegated = access.issue(account, ["read", "send", "manage"]).token;
  const verify = oauth.provider.verifyAccessToken.bind(oauth.provider);
  oauth.provider.verifyAccessToken = async (token) =>
    token === "delegated-owner"
      ? {
          principal: access.owner(),
          resource: f.service.config.publicUrl + "/mcp",
          scopes: ["whatsapp:read", "whatsapp:manage", "whatsapp:send"],
        }
      : verify(token);
  for (const token of [delegated, "delegated-owner"]) {
    const list = await operatorGet(f, "/api/tools/list", token);
    assert.equal(list.status, 200);
    const access = await list.json();
    assert.equal(access.operator, undefined);
    assert.equal((await operatorGet(f, path, token)).status, 403);
    const session = await fetch(f.base + "/api/operator/session", {
      method: "POST",
      headers: {
        Origin: f.service.config.publicUrl,
        Authorization: "Bearer " + token,
      },
    });
    assert.equal(session.headers.get("set-cookie"), null);
    assert.deepEqual(await session.json(), access);
  }
  const tools = await (await operatorGet(f, "/api/tools/list")).json();
  assert.equal(tools.operator, true);
  assert.ok(
    tools.tools.every(
      (name) => !name.includes("operator") && !name.includes("customer"),
    ),
  );
  assert.equal((await f.post(path, {}, cookie)).status, 404);
  const page = await f.get("/dashboard", cookie);
  assert.doesNotMatch(await page.text(), /registered@example/);
  const response = await operatorGet(f);
  assert.equal(response.status, 200);
  assert.match(response.headers.get("cache-control"), /private, no-store/);
  assert.equal(response.headers.get("set-cookie"), null);
  assert.equal(
    (await response.json()).users[0].email,
    "registered@example.test",
  );
});

test("operator reads the same usage and entitlement as customers, with only their installed phone numbers and no secrets", async (t) => {
  const f = await portalFixture(t);
  const { store, portal } = f.service,
    db = store.db;
  const trial = await f.register("trial@example.test", "Prueba"),
    paid = await f.register("paid@example.test", "Empresa"),
    owner = await f.register("owner@example.test", "Propietario"),
    inactive = await f.register("inactive@example.test", "Sin acceso");
  const me = async (a) => await (await f.get("/api/app/me", a.cookie)).json();
  const a = await me(trial),
    b = await me(paid),
    c = await me(owner),
    d = await me(inactive);
  const end = Date.now() + 86400000,
    start = Date.now() - 60000;
  db.prepare(
    "UPDATE customers SET stripe_customer='cus_private',stripe_subscription='sub_private',billing_state='active',billing_quantity=2,paid_from=?,paid_until=?,cancel_at=?,trial_until=0 WHERE id=?",
  ).run(start, end, end, b.user.id);
  db.prepare(
    "UPDATE customers SET owner_access=1,trial_until=0 WHERE id=?",
  ).run(c.user.id);
  const extra = await (
    await f.post("/api/app/numbers", { label: "Sucursal" }, paid.cookie)
  ).json();
  store.updateAccount(b.account.id, {
    state: "open",
    selfJid: "15550000017:5@s.whatsapp.net",
    lastError: "hidden diagnostic",
  });
  store.updateAccount(extra.id, {
    state: "paused",
    selfJid: "15550000018@s.whatsapp.net",
  });
  store.put("auth", extra.id, "creds", {
    me: { id: "15550000018:6@s.whatsapp.net" },
    secret: "private-creds",
  });
  store.updateAccount(a.account.id, {
    state: "logged_out",
    selfJid: "15550000019@s.whatsapp.net",
  });
  store.createAccount("Unassigned");
  const { assetKey } = await import("../dist/meta-graph.js");
  for (const [kind, id, name, status] of [
    ["whatsapp", "11", "Tienda · +1 555 000 0020", "CONNECTED"],
    ["pages", "22", "private-page", null],
  ]) {
    const asset = {
      kind,
      id,
      name,
      status,
      token: "private-token",
      parent: "private-parent",
      actor: "private-actor",
      expires: end,
    };
    store.put("meta-channel", b.user.id, assetKey(asset), asset);
  }
  portal.checkSend(a.account.id, "trial-qr");
  portal.reserveReply(portal.user({ headers: { cookie: trial.cookie } }));
  portal.checkSend(b.account.id, "ignored-duplicate");
  portal.checkSend(b.account.id, "ignored-duplicate");
  portal.checkSend(extra.id, "second");
  portal.reserveReply(portal.user({ headers: { cookie: paid.cookie } }));
  portal.checkSend(c.account.id, "owner");
  db.prepare("INSERT INTO removed_number_usage VALUES(?,?,?)").run(
    c.user.id,
    new Date().toISOString().slice(0, 7),
    6,
  );
  const removed = await f.post(
    "/api/app/numbers/delete",
    { account: d.account.id, confirm: true },
    inactive.cookie,
  );
  assert.equal(removed.status, 200);
  db.prepare("UPDATE customers SET trial_until=0 WHERE id=?").run(d.user.id);
  const before = db.prepare("SELECT total_changes() n").get().n;
  const response = await operatorGet(f);
  assert.equal(response.status, 200);
  const result = await response.json();
  assert.equal(db.prepare("SELECT total_changes() n").get().n, before);
  assert.equal(result.users.length, 4);
  assert.equal(result.next, null);
  assert.doesNotMatch(
    JSON.stringify(result),
    /15550000019|@s\.whatsapp|private-|hidden diagnostic|sub_private|cus_private|password|salt|oauth|Unassigned|request_id|stripe_|tokenHash|ignored-duplicate/,
  );
  for (const account of [trial, paid, owner, inactive]) {
    const report = await me(account);
    const entry = result.users.find((u) => u.email === report.user.email);
    assert.ok(entry.created > 0);
    assert.equal(entry.usage.requests, report.usage.requests);
    assert.equal(entry.usage.monthlyLimit, report.usage.monthlyLimit);
    for (const k of [
      "subscribed",
      "paid",
      "state",
      "quantity",
      "cancelAt",
      "paidUntil",
      "paidFrom",
      "accessActive",
      "numberLimit",
      "qrUsed",
    ])
      assert.equal(entry.billing[k], report.billing[k]);
  }
  const byName = (name) => result.users.find((u) => u.name === name);
  assert.deepEqual(byName("Prueba").usage, {
    cycle: "trial",
    requests: 1,
    monthlyLimit: 5000,
  });
  assert.equal(byName("Prueba").billing.qrUsed, 1);
  assert.equal(byName("Prueba").numbers[0].phone, null);
  assert.equal(byName("Prueba").numbers[0].linked, false);
  const company = byName("Empresa");
  assert.equal(company.billing.monthlyPrice, "USD 17.50");
  assert.equal(company.billing.qrUsed, 2);
  assert.deepEqual(company.usage, {
    cycle: "subscription",
    requests: 1,
    monthlyLimit: 5000,
  });
  assert.deepEqual(company.numbers, [
    {
      primary: true,
      label: null,
      phone: "+15550000017",
      linked: true,
      state: "open",
    },
    {
      primary: false,
      label: "Sucursal",
      phone: "+15550000018",
      linked: true,
      state: "paused",
    },
  ]);
  assert.deepEqual(company.officialPhones, [
    { name: "Tienda · +1 555 000 0020", state: "connected" },
  ]);
  assert.deepEqual(byName("Propietario").usage, {
    cycle: "month",
    requests: 7,
    monthlyLimit: null,
  });
  assert.equal(byName("Propietario").billing.ownerAccess, true);
  assert.deepEqual(byName("Sin acceso").numbers, []);
  assert.equal(byName("Sin acceso").billing.accessActive, false);
  db.prepare("UPDATE customers SET paid_until=? WHERE id=?").run(
    Date.now() - 1,
    b.user.id,
  );
  const lapsed = (await (await operatorGet(f)).json()).users.find(
    (u) => u.name === "Empresa",
  );
  assert.equal(lapsed.billing.accessActive, false);
  assert.equal(lapsed.billing.paid, false);
  assert.equal(lapsed.billing.qrUsed, 2);
  assert.equal(lapsed.usage.requests, 1);
});

test("operator pages include registrations with no instance, tied timestamps and concurrent signups", async (t) => {
  const f = await portalFixture(t);
  assert.deepEqual(await (await operatorGet(f)).json(), {
    users: [],
    next: null,
  });
  const insert = f.service.store.db.prepare(
    "INSERT INTO customers(id,email,name,created,trial_until) VALUES(?,?,?,?,0)",
  );
  const now = Date.now();
  for (let i = 0; i < 53; i++)
    insert.run(String(i), i + "@example.test", "Persona " + i, now);
  const first = await (await operatorGet(f)).json();
  assert.equal(first.users.length, 50);
  assert.equal(first.users[0].name, "Persona 52");
  insert.run("new", "new@example.test", "New", now + 1);
  const next = await (
    await operatorGet(f, "/api/operator/users?before=" + first.next)
  ).json();
  assert.deepEqual(
    next.users.map((u) => u.name),
    ["Persona 2", "Persona 1", "Persona 0"],
  );
  assert.equal(next.next, null);
  for (const value of ["oops", "1.0&before=2.1", "3.0&all=true"]) {
    assert.equal(
      (await operatorGet(f, "/api/operator/users?before=" + value)).status,
      400,
    );
  }
});

test("open enrollment can pass 10 and 25 without taking a QR seat, and direct operator status stays private", async (t) => {
  const f = await portalFixture(t, { maxCustomers: 0, maxNumbers: 2 });
  const db = f.service.store.db;
  const create = db.prepare(
    "INSERT INTO customers(id,email,created,trial_until) VALUES(?,?,?,?)",
  );
  for (let i = 1; i <= 40; i++)
    create.run(
      "fixture-" + i,
      "fixture-" + i + "@example.test",
      Date.now(),
      Date.now() + 1800000,
    );
  const one = await f.register("public-a@example.test");
  const two = await f.register("public-b@example.test");
  const three = await f.register("public-c@example.test");
  const operator = async () => (await (await operatorGet(f)).json()).capacity;
  assert.equal((await operator()).used, 0);
  const response = await f.get("/api/app/config"),
    config = await response.json();
  assert.equal(config.signupOpen, true);
  assert.equal(config.beta, false);
  assert.equal(config.channels[0].state, "available");
  assert.ok(config.channels.slice(1).every((c) => c.state !== "public"));
  assert.equal(config.capacity, undefined);
  const me = async (user) =>
    await (await f.get("/api/app/me", user.cookie)).json();
  assert.equal((await me(one)).capacity, undefined);
  const pair = async (user) =>
    await (
      await f.post(
        "/api/app/tools",
        { name: "whatsapp_pairing_start" },
        user.cookie,
      )
    ).json();
  const results = await Promise.all([one, two, three].map(pair));
  assert.equal(results.filter((r) => r.isError).length, 1);
  assert.equal(f.fake.sockets.length, 2);
  assert.deepEqual(await operator(), {
    used: 2,
    devices: 2,
    available: 0,
    limit: 2,
    diskReady: true,
  });
  const blocked = [one, two, three][results.findIndex((r) => r.isError)];
  const linked = [one, two, three].filter((x) => x !== blocked);
  assert.equal((await me(blocked)).billing.maxQuantity, 0);
  assert.equal((await me(linked[0])).billing.maxQuantity, 1);
  const registration = async () => (await f.get("/registro")).text();
  assert.match(await registration(), /no hay plazas QR libres/);
  assert.doesNotMatch(
    await (await f.get("/entrar")).text(),
    /no hay plazas QR libres/,
  );
  await f.post(
    "/api/app/tools",
    { name: "whatsapp_account_disconnect" },
    linked[1].cookie,
  );
  assert.equal((await operator()).available, 1);
  assert.doesNotMatch(await registration(), /no hay plazas QR libres/);
  assert.equal((await pair(blocked)).isError, undefined);
  assert.equal((await operator()).available, 0);
  assert.equal(
    (await operatorGet(f, "/api/operator/users", one.cookie)).status,
    401,
  );
});
test("abandoned QR offers free up while linked, manually paused and paid places remain protected", async (t) => {
  const f = await portalFixture(t, { maxCustomers: 0, maxNumbers: 2 });
  const { sessions, store, portal } = f.service,
    db = store.db;
  const first = await f.register("first@example.test"),
    second = await f.register("second@example.test");
  const a = (await (await f.get("/api/app/me", first.cookie)).json()).account
    .id;
  const b = (await (await f.get("/api/app/me", second.cookie)).json()).account
    .id;
  await sessions.start(a);
  await sessions.start(b);
  const [x, y] = f.fake.sockets;
  await x.emit({ "connection.update": { qr: "synthetic-unused" } });
  await y.emit({
    "creds.update": { me: { id: y.self } },
    "connection.update": { connection: "open" },
  });
  const now = Date.now();
  t.mock.method(Date, "now", () => now + 360000);
  await sessions.reconcileAccess(true);
  assert.equal(x.closed, true);
  assert.equal(y.closed, false);
  assert.equal(store.account(a).autoStart, false);
  assert.equal(portal.capacity.status().used, 1);
  await sessions.disconnect(b);
  assert.equal(portal.capacity.status().used, 1);
  db.prepare("UPDATE customers SET trial_until=0 WHERE account=?").run(b);
  assert.equal(portal.capacity.status().used, 0);
  await sessions.reconcileAccess(true);
  assert.equal(f.fake.sockets.length, 2);
});
test("a storage reserve prevents new QR work before a customer can pay, without locking their account", async (t) => {
  const f = await portalFixture(t, {
    maxCustomers: 0,
    maxNumbers: 30,
    minFreeMiB: 10 ** 10,
  });
  const { cookie } = await f.register("disk@example.test");
  const me = await (await f.get("/api/app/me", cookie)).json();
  assert.equal(me.billing.maxQuantity, 0);
  const result = await (
    await f.post("/api/app/tools", { name: "whatsapp_pairing_start" }, cookie)
  ).json();
  assert.equal(result.isError, true);
  assert.match(result.content[0].text, /espacio/);
  assert.equal(f.fake.sockets.length, 0);
  assert.equal((await (await operatorGet(f)).json()).capacity.diskReady, false);
  assert.equal((await f.post("/api/app/logout", {}, cookie)).status, 200);
});
test("an explicit account cap and closed registration are still honored on private installations", async (t) => {
  const f = await portalFixture(t, { maxCustomers: 1 });
  await f.register("cap@example.test");
  const second = await f.post("/api/app/register", {
    email: "other@example.test",
    password: "fictional-pass",
    name: "Other",
    acceptedTerms: true,
  });
  assert.equal(second.status, 400);
  assert.match((await second.json()).error, /capacidad de registro/);
  const closed = await portalFixture(t, { signupOpen: false, maxCustomers: 0 });
  const r = await closed.post("/api/app/register", {
    email: "other@example.test",
    password: "fictional-pass",
    name: "Test",
    acceptedTerms: true,
  });
  assert.match((await r.json()).error, /registro está cerrado/);
});

test("brief sign-in bursts queue work without waiving authentication or creating a second identity", async (t) => {
  const f = await portalFixture(t, { maxCustomers: 0 });
  const email = "example@example.test";
  await f.register(email);
  const results = await Promise.all(
    Array.from({ length: 10 }, (_, i) =>
      f.post("/api/app/login", {
        email,
        password: i === 6 ? "incorrect-example" : "long-fictional-password-123",
      }),
    ),
  );
  assert.equal(results.filter((r) => r.status === 200).length, 9);
  assert.equal(results[6].status, 400);
  assert.equal(results[6].headers.get("set-cookie"), null);
  const cookies = new Set(
    results.filter((r) => r.ok).map((r) => r.headers.get("set-cookie")),
  );
  assert.equal(cookies.size, 9);
  assert.equal(
    f.service.store.db.prepare("SELECT count(*) n FROM customers").get().n,
    1,
  );
});

test("English product prompts use the same fictional examples and refuse to send", async (t) => {
  const { get } = await portalFixture(t);
  const html = await (await get("/en/product")).text();
  assert.match(html, /src="\/assets\/art\/pedido-en\.mp3"/);
  assert.match(html, /id="transcript".*four blue mugs/);
  assert.equal((await get("/assets/art/pedido-en.mp3")).status, 200);
  const questions = new Map(
    [
      ...html.matchAll(
        /<article data-example="(\w+)">\s*<p class="chat-question">([^<]+)<\/p>/g,
      ),
    ].map(([, id, q]) => [id, q]),
  );
  assert.equal(questions.size, 8);
  assert.equal(topic("Transcribe Julia’s voice note."), "transcripcion");
  for (const [id, q] of questions) assert.equal(topic(q), id, q);
  assert.equal(topic("Send Leo a reply"), "send");
  assert.equal(topic("How many mugs in total?", "julia"), "total");
  assert.equal(topic("And when?", "ana"), "ana");
  assert.equal(topic("How much does the order cost?"), undefined);
  assert.equal(topic("Get the audio from Pablo"), undefined);
});

test("missing documents explain the error in the chosen language while API failures remain JSON", async (t) => {
  const { base, get } = await portalFixture(t);
  for (const [path, lang] of [
    ["/missing", "es"],
    ["/en/missing", "en"],
    ["/en/missing?lang=es", "es"],
  ]) {
    const r = await fetch(base + path, { headers: { Accept: "text/html" } });
    assert.equal(r.status, 404);
    assert.equal(r.headers.get("x-robots-tag"), "noindex");
    assert.match(
      await r.text(),
      lang === "en" ? /Page not found/ : /Página no encontrada/,
    );
  }
  for (const r of [
    await get("/unknown"),
    await fetch(base + "/api/app/missing", {
      headers: { Accept: "text/html" },
    }),
  ]) {
    assert.equal(r.status, 404);
    assert.deepEqual(await r.json(), { error: "Not found" });
  }
});
