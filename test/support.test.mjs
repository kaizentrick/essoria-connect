import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { initialize, loadConfig } from "../dist/config.js";
import { Diagnostics } from "../dist/diagnostics.js";
import { Service } from "../dist/service.js";
import { fakeDriver } from "./helpers.mjs";

const email = "requester@example.test";
const message = "PRIVATE-QUESTION <img src=x> ¿Cómo consulto mis solicitudes?";
async function inbox(t, mailer, seed) {
  const dir = mkdtempSync(join(tmpdir(), "essoria-support-"));
  initialize(dir);
  const config = loadConfig({
    WA_DATA_DIR: dir,
    WA_PORT: "0",
    WA_AUTO_START: "false",
  });
  if (seed) {
    const db = new DatabaseSync(join(dir, "whatsapp.sqlite"));
    db.exec(
      "CREATE TABLE support_requests(id TEXT PRIMARY KEY,email TEXT,message TEXT,created INTEGER)",
    );
    seed(db);
    db.close();
  }
  const logs = [];
  let service;
  const restart = async () => {
    await service?.close();
    service = new Service(config, fakeDriver().factory, {
      signupOpen: true,
      commercialReady: false,
      mailer,
      diagnostics: new Diagnostics([
        {
          operation: (e) => logs.push(e.activity),
          write: (e) => logs.push(e.fault),
          close: async () => {},
        },
      ]),
    });
    await service.start();
  };
  t.after(async () => {
    await service.close();
    rmSync(dir, { recursive: true, force: true });
  });
  await restart();
  const request = (path, body, extra) =>
    fetch(service.address() + path, {
      method: body ? "POST" : "GET",
      headers: {
        Origin: config.publicUrl,
        "Content-Type": "application/json",
        ...extra,
      },
      body: JSON.stringify(body),
    });
  const operator = (path = "", body, headers) =>
    request("/api/operator/support" + path, body, {
      Authorization: "Bearer " + config.adminToken,
      ...headers,
    });
  const contact = (to = email) =>
    request("/api/app/contact", { email: to, message, consent: true });
  const latest = async () => (await (await operator()).json()).requests[0];
  return {
    get service() {
      return service;
    },
    request,
    operator,
    latest,
    restart,
    contact,
    logs,
  };
}

test("Meta requests use the signed-in account and are filterable without granting access", async (t) => {
  const f = await inbox(t);
  const old = await fetch(f.service.address() + "/acceso-meta", {
    redirect: "manual",
  });
  assert.equal(old.status, 302);
  assert.equal(old.headers.get("location"), "/app/canales");
  const signup = await f.request("/api/app/register", {
    email,
    name: "User Demo",
    password: "fictional-password-123",
    acceptedTerms: true,
  });
  const headers = { Cookie: signup.headers.get("set-cookie").split(";")[0] };
  const body = { topic: "meta", consent: true };
  assert.equal((await f.request("/api/app/contact", body)).status, 401);
  assert.equal(
    (await f.request("/api/app/contact", { ...body, consent: false }, headers))
      .status,
    400,
  );
  const saved = await f.request("/api/app/contact", body, headers);
  assert.equal(saved.status, 201);
  const { id } = await saved.json();
  const repeat = await f.request("/api/app/contact", body, headers);
  assert.equal(repeat.status, 200);
  assert.equal((await repeat.json()).id, id);
  assert.equal((await f.contact("other@example.test")).status, 201);
  const list = await (await f.operator("?topic=meta")).json();
  assert.equal(list.counts.open, 2);
  assert.deepEqual(
    list.requests.map((r) => [r.id, r.email]),
    [[id, email]],
  );
  assert.equal(
    (await f.request("/api/operator/support?topic=meta")).status,
    401,
  );
  assert.equal((await f.operator("?topic=unknown")).status, 400);
  assert.equal(
    f.service.store.db.prepare("SELECT COUNT(*) AS n FROM customers").get().n,
    1,
  );
  assert.equal(
    f.service.store.db.prepare("SELECT COUNT(*) AS n FROM mail_outbox").get().n,
    0,
  );
});

test("the general support form cannot request Meta access for another address", async (t) => {
  const f = await inbox(t);
  const { metaAccessRequest } = await import("../dist/support.js");
  for (const body of [
    { topic: "meta", email, consent: true },
    { email, message: " " + metaAccessRequest + " ", consent: true },
  ])
    assert.equal((await f.request("/api/app/contact", body)).status, 400);
  assert.equal((await (await f.operator("?topic=meta")).json()).counts.open, 0);
});

test("support keeps existing folios and old inserts, and paginates tied timestamps under concurrent arrivals", async (t) => {
  const ids = Array.from({ length: 27 }, () => randomUUID());
  const legacy = "INSERT INTO support_requests VALUES(?,?,?,?)";
  const f = await inbox(t, undefined, (db) => {
    for (const id of ids) db.prepare(legacy).run(id, email, message, 100);
  });
  const first = await f.operator();
  assert.match(first.headers.get("cache-control"), /private, no-store/);
  const page = await first.json();
  assert.equal(page.canReply, false);
  assert.equal(page.requests.length, 25);
  assert.deepEqual(page.requests[0], {
    id: ids[26],
    created: 100,
    updated: 100,
    email,
    message,
    status: "open",
    replies: [],
  });
  f.service.store.db.prepare(legacy).run(randomUUID(), email, message, 101);
  const next = await (await f.operator("?before=" + page.next)).json();
  assert.deepEqual(
    next.requests.map((r) => r.id),
    [ids[1], ids[0]],
  );
  assert.equal(next.next, null);
  assert.deepEqual(await (await f.operator("?summary=1")).json(), {
    counts: { open: 28, in_progress: 0, resolved: 0 },
  });
  for (const invalid of [
    "?before=x",
    "?status=invalid",
    "?summary=1&status=open",
    "?status=all&status=open",
  ])
    assert.equal((await f.operator(invalid)).status, 400);
  const v = { id: ids[26], updated: 100 };
  assert.equal(
    (await f.operator("/reply", { ...v, text: "Hola" })).status,
    503,
  );
  assert.deepEqual(
    await (await f.operator("/status", { ...v, status: "in_progress" })).json(),
    { ok: true },
  );
  assert.equal(
    (await f.operator("/status", { ...v, status: "resolved" })).status,
    409,
  );
  await f.restart();
  const filtered = await (await f.operator("?status=in_progress")).json();
  assert.deepEqual(filtered.counts, { open: 27, in_progress: 1, resolved: 0 });
  assert.deepEqual(
    filtered.requests.map((r) => r.id),
    [v.id],
  );
  assert.ok(filtered.requests[0].updated > v.updated);
});

test("filtered support keeps ticket order when a short page gains a lookahead", async (t) => {
  const f = await inbox(t),
    db = f.service.store.db,
    ids = Array.from({ length: 26 }, () => randomUUID());
  for (const id of ids)
    db.prepare("INSERT INTO support_requests VALUES(?,?,?,?)").run(
      id,
      email,
      message,
      100,
    );
  const resolve = db.prepare(
    "INSERT INTO support_progress VALUES(?,'resolved',?)",
  );
  for (let i = 25; i > 0; i--) resolve.run(ids[i], 200 + i);
  const page = async (suffix = "") =>
    (await f.operator("?status=resolved" + suffix)).json();
  const first = await page();
  assert.deepEqual(
    first.requests.map((r) => r.id),
    ids.slice(1).reverse(),
  );
  assert.equal(first.next, null);
  assert.deepEqual((await page("&topic=meta")).requests, []);
  resolve.run(ids[0], 300);
  const second = await page();
  assert.deepEqual(second.requests, first.requests);
  assert.deepEqual(
    (await page("&before=" + second.next)).requests.map((r) => r.id),
    [ids[0]],
  );
});

test("only a direct operator can see support, change status or send a reply", async (t) => {
  const f = await inbox(t);
  const signup = await f.request("/api/app/register", {
    email,
    name: "User Demo",
    password: "fictional-password-123",
    acceptedTerms: true,
  });
  const cookie = signup.headers.get("set-cookie").split(";")[0];
  const { store, access, oauth } = f.service;
  store.db.exec("UPDATE customers SET owner_access=1");
  const { account } = store.db.prepare("SELECT account FROM customers").get();
  const delegated = access.issue(account, ["read", "send", "manage"]).token;
  oauth.provider.verifyAccessToken = async () => ({
    principal: access.owner(),
    resource: f.service.config.publicUrl + "/mcp",
    scopes: ["whatsapp:manage"],
  });
  await f.contact();
  const { id, updated } = await f.latest();
  for (const [route, body] of [
    [""],
    ["?summary=1"],
    ["/status", { id, updated, status: "resolved" }],
    ["/reply", { id, updated, text: "Hola" }],
  ]) {
    for (const headers of [
      { Authorization: "", Cookie: cookie },
      { Authorization: "Bearer " + delegated },
      { Authorization: "Bearer delegated-owner" },
      { Origin: "https://other.example" },
    ]) {
      const response = await f.operator(route, body, headers);
      assert.ok([401, 403].includes(response.status));
      assert.doesNotMatch(await response.text(), /requester|PRIVATE-QUESTION/);
    }
  }
  assert.equal((await f.latest()).status, "open");
});

test("manual replies bind to a single stored mailbox, escape HTML and reserve the folio before SMTP", async (t) => {
  const enter = Promise.withResolvers(),
    release = Promise.withResolvers(),
    mail = [];
  const f = await inbox(t, async (m) => {
    mail.push(m);
    enter.resolve();
    await release.promise;
  });
  for (const address of [
    email + ",other@example.test",
    email + "\r\nBcc: other@example.test",
  ])
    assert.equal((await f.contact(address)).status, 400);
  const receipt = await (await f.contact()).json();
  const { id, updated } = await f.latest();
  assert.equal(receipt.id, id);
  const text = "PRIVATE-RESPONSE <script> & \nGracias";
  const payload = { id, updated, text };
  const setEmail = f.service.store.db.prepare(
    "UPDATE support_requests SET email=? WHERE id=?",
  );
  setEmail.run(email + ",other@example.test", id);
  assert.equal((await f.operator("/reply", payload)).status, 503);
  setEmail.run(email, id);
  for (const extra of [
    { email: "other@example.test" },
    { text: "  " },
    { text: "x".repeat(4001) },
    { text: "x\0y" },
    { updated: undefined },
  ]) {
    assert.equal(
      (await f.operator("/reply", { ...payload, ...extra })).status,
      400,
    );
  }
  assert.equal(mail.length, 0);
  const sending = f.operator("/reply", payload);
  try {
    await Promise.race([
      enter.promise,
      sending.then((r) => assert.fail("Missing SMTP call, HTTP " + r.status)),
    ]);
    const during = await f.latest();
    assert.equal(during.replies[0].state, "sending");
    assert.equal(
      f.service.store.get("support-replies", "", id)[0].state,
      "unknown",
    );
    assert.equal(
      (await f.operator("/reply", { ...payload, updated: during.updated }))
        .status,
      409,
    );
  } finally {
    release.resolve();
  }
  assert.deepEqual(await (await sending).json(), { ok: true });
  assert.equal((await f.operator("/reply", payload)).status, 409);
  assert.equal(mail.length, 1);
  assert.equal(mail[0].to, email);
  assert.ok(mail[0].subject.includes(id));
  assert.match(mail[0].html, /&lt;script&gt; &amp;/);
  assert.doesNotMatch(JSON.stringify(mail), /PRIVATE-QUESTION/);
  await f.restart();
  const after = await f.latest();
  assert.equal(after.status, "open");
  assert.deepEqual(after.replies, [
    { created: after.updated, state: "accepted", text },
  ]);
  assert.equal(
    (await f.operator("/reply", { ...payload, updated: after.updated })).status,
    409,
  );
  assert.equal(mail.length, 1);
  assert.equal(
    (
      await f.operator("/status", {
        id,
        updated: after.updated,
        status: "resolved",
      })
    ).status,
    200,
  );
  assert.equal(
    (
      await f.operator("/reply", {
        ...payload,
        text: "Otra respuesta",
        updated: (await f.latest()).updated,
      })
    ).status,
    409,
  );
  assert.deepEqual(
    new Set(f.logs.filter((l) => l.event === "support").map((l) => l.outcome)),
    new Set(["created", "ok", "updated", "accepted"]),
  );
  assert.doesNotMatch(JSON.stringify(f.logs), /requester|PRIVATE-/);
  assert.ok(!JSON.stringify(f.logs).includes(id));
  f.service.store.db.prepare("DELETE FROM support_requests WHERE id=?").run(id);
  assert.equal(f.service.store.get("support-replies", "", id), undefined);
  assert.equal(
    f.service.store.db
      .prepare("SELECT COUNT(*) AS n FROM support_progress")
      .get().n,
    0,
  );
});

test("ambiguous support handoffs cannot leak SMTP errors or trigger a second delivery after restart", async (t) => {
  let calls = 0;
  const f = await inbox(t, async () => {
    calls++;
    throw Error("PRIVATE-SMTP " + email);
  });
  await f.contact();
  const { id, updated } = await f.latest();
  const payload = { id, updated, text: "PRIVATE-REPLY" };
  const response = await f.operator("/reply", payload);
  assert.equal(response.status, 502);
  assert.doesNotMatch(await response.text(), /PRIVATE|requester/);
  await f.restart();
  const unknown = await f.latest();
  assert.equal(unknown.replies[0].state, "unknown");
  assert.equal(
    (await f.operator("/reply", { ...payload, updated: unknown.updated }))
      .status,
    409,
  );
  assert.equal(calls, 1);
  assert.ok(f.logs.some((l) => l.kind === "DeliveryUnknown"));
  assert.ok(
    f.logs.some(
      (l) =>
        l.event === "support" &&
        l.outcome === "uncertain" &&
        l.reason === "unknown_delivery",
    ),
  );
  assert.doesNotMatch(JSON.stringify(f.logs), /PRIVATE|requester/);
});

test("closing the HTTP server waits for support SMTP handoff before closing storage", async (t) => {
  const entered = Promise.withResolvers(),
    release = Promise.withResolvers();
  const f = await inbox(t, async () => {
    entered.resolve();
    await release.promise;
  });
  await f.contact();
  const { id, updated } = await f.latest();
  const sending = f
    .operator("/reply", { id, updated, text: "Respuesta de prueba." })
    .catch(() => null);
  let closing;
  try {
    await Promise.race([
      entered.promise,
      sending.then(() => assert.fail("Missing SMTP call")),
    ]);
    closing = f.service.close();
    await sending;
    await new Promise((resolve) => setImmediate(resolve));
    assert.ok(f.service.store.db.isOpen);
  } finally {
    release.resolve();
    await closing;
  }
  await f.restart();
  assert.equal((await f.latest()).replies[0].state, "accepted");
});

test("support uses the ticket language for the subject and preserves authored text", async (t) => {
  const mail = [];
  const f = await inbox(t, async (m) => {
    mail.push(m);
  });
  await f.request(
    "/api/app/contact",
    { email, message, consent: true },
    { Cookie: "essoria_locale=en" },
  );
  await f.restart();
  const ticket = await f.latest();
  assert.equal(ticket.message, message);
  const { id, updated } = ticket,
    text = "Tu cuenta está lista. <listo>";
  assert.equal((await f.operator("/reply", { id, updated, text })).status, 200);
  assert.equal(mail.length, 1);
  assert.equal(mail[0].subject, "Essoria Support · Ticket " + id);
  assert.ok(mail[0].text.includes(text));
  assert.match(mail[0].html, /Tu cuenta está lista. &lt;listo&gt;/);
});
