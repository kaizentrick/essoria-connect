import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { initialize, loadConfig } from "../dist/config.js";
import { Service } from "../dist/service.js";
import { fakeDriver, message } from "./helpers.mjs";

const peer = "15550000002@s.whatsapp.net",
  group = "12000000001@g.us";
const file = (id, kind = "imageMessage", contents = {}, outgoing = false) => ({
  ...message(id, peer, outgoing),
  message: { [kind]: { fileLength: 10, mimetype: "image/jpeg", ...contents } },
});
async function inbox(t) {
  const dir = mkdtempSync(join(tmpdir(), "essoria-qr-web-"));
  initialize(dir);
  const config = loadConfig({
    WA_DATA_DIR: dir,
    WA_PORT: "0",
    WA_AUTO_START: "false",
  });
  const fake = fakeDriver();
  let service;
  const start = async () => {
    service = new Service(config, fake.factory, {
      signupOpen: false,
      commercialReady: false,
    });
    await service.start();
  };
  t.after(async () => {
    await service.close();
    rmSync(dir, { recursive: true, force: true });
  });
  await start();
  const { store, sessions, portal } = service;
  const customer = (id) => {
    const route = store.createAccount(id).id;
    store.db
      .prepare(
        "INSERT INTO customers(id,email,name,account,trial_until,owner_access) VALUES(?,?,?,?,0,1)",
      )
      .run(id, id + "@example.test", id, route);
    let cookie;
    portal.newSession(id, {
      cookie: (name, value) => {
        cookie = name + "=" + value;
      },
    });
    return { route, cookie };
  };
  const { route, cookie } = customer("first"),
    other = customer("second");
  const extra = store.createAccount("extra").id;
  store.db
    .prepare("INSERT INTO company_numbers VALUES(?,?)")
    .run("first", extra);
  for (const [i, id] of [route, extra, other.route].entries()) {
    await sessions.start(id);
    const socket = fake.sockets.at(-1);
    socket.self = "1555000001" + i + ":2@s.whatsapp.net";
    await socket.emit({ "connection.update": { connection: "open" } });
    store.put("preferences", id, "read-receipts", true);
    sessions.ingest(
      id,
      message("shared-provider-id", peer, false, ["one", "extra", "secret"][i]),
    );
  }
  const get = (path, params = {}, as = cookie) =>
    fetch(
      service.address() +
        "/api/app/qr/" +
        path +
        "?" +
        new URLSearchParams({ route, ...params }),
      { headers: { Cookie: as } },
    );
  const post = (body, as = cookie, origin = config.publicUrl) =>
    fetch(service.address() + "/api/app/qr/reply", {
      method: "POST",
      headers: {
        Cookie: as,
        Origin: origin,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ route, ...body }),
    });
  const list = async (params = {}, as = cookie) =>
    (await get("threads", params, as)).json();
  const thread = (await list()).items[0].thread;
  const reply = (text = "Respuesta") => ({
    thread,
    text,
    requestId: randomUUID(),
  });
  return {
    store,
    sessions,
    portal,
    config,
    other,
    route,
    cookie,
    extra,
    socket: fake.sockets[0],
    second: fake.sockets[1],
    get,
    post,
    list,
    thread,
    reply,
    restart: async () => {
      await service.close();
      await start();
    },
  };
}

test("web QR requires a current company session, active seat and authentic references for every route", async (t) => {
  const f = await inbox(t);
  const { route, thread, other, extra } = f;
  const id = (await (await f.get("messages", { thread })).json()).items[0].id;
  const operations = (as) =>
    Promise.all([
      f.get("threads", {}, as),
      f.get("messages", { thread }, as),
      f.get("media", { thread, messageId: id }, as),
      f.post(f.reply(), as),
    ]);
  assert.deepEqual(
    (await operations("")).map((r) => r.status),
    [401, 401, 401, 401],
  );
  assert.deepEqual(
    (await operations(other.cookie)).map((r) => r.status),
    [404, 404, 404, 404],
  );
  assert.equal(
    (await f.post(f.reply(), f.cookie, "https://outside.example")).status,
    403,
  );
  assert.equal((await f.get("messages", { thread, route: extra })).status, 404);
  assert.equal((await f.post({ ...f.reply(), route: extra })).status, 404);
  assert.equal((await f.post({ ...f.reply(), target: peer })).status, 400);
  assert.equal((await f.post({ ...f.reply(), thread: peer })).status, 400);
  assert.equal((await f.get("threads", { q: "x".repeat(101) })).status, 400);
  assert.equal((await f.get("messages", { thread, offset: -1 })).status, 400);
  assert.equal((await f.post(f.reply("  "))).status, 400);
  assert.equal((await f.post(f.reply("x".repeat(1001)))).status, 400);
  assert.equal((await f.list({ route: extra })).items[0].text, "extra");
  assert.equal(
    (await f.list({ route: other.route }, other.cookie)).items[0].text,
    "secret",
  );
  f.store.db
    .prepare(
      "UPDATE customers SET owner_access=0,trial_until=? WHERE id='first'",
    )
    .run(Date.now() + 60000);
  assert.equal((await f.get("threads", { route: extra })).status, 403);
  assert.equal((await f.get("threads")).status, 200);
  f.store.db.exec("UPDATE customers SET trial_until=0 WHERE id='first'");
  assert.deepEqual(
    (await operations(f.cookie)).map((r) => r.status),
    [403, 403, 403, 403],
  );
  f.store.db.exec(
    "UPDATE customers SET owner_access=1 WHERE id='first'; UPDATE web_sessions SET expires=0",
  );
  assert.deepEqual(
    (await operations(f.cookie)).map((r) => r.status),
    [401, 401, 401, 401],
  );
  assert.equal(f.socket.sends.length + f.second.sends.length, 0);
});

test("unlimited QR access checks the exact number again after a transfer", async (t) => {
  const { store, portal, extra, list, get, post, reply, second, other } =
    await inbox(t);
  const seats = t.mock.method(portal, "numberIds");
  const { thread } = (await list({ route: extra })).items[0];
  second.socket.typing = async () => {
    store.db
      .prepare("UPDATE company_numbers SET customer='second' WHERE account=?")
      .run(extra);
    return async () => {};
  };
  assert.equal((await post({ ...reply(), route: extra, thread })).status, 404);
  assert.equal(second.sends.length, 0);
  assert.equal((await get("threads", { route: extra })).status, 404);
  assert.equal(
    (await get("messages", { route: extra, thread }, other.cookie)).status,
    404,
  );
  assert.equal(
    (await list({ route: extra }, other.cookie)).items[0].text,
    "extra",
  );
  assert.equal(seats.mock.callCount(), 0);
});

test("web QR skips unrelated accounts and rechecks paid seat order after typing", async (t) => {
  const f = await inbox(t);
  const { store, extra, second } = f,
    db = store.db,
    third = store.createAccount("third").id,
    collision = store.createAccount(extra).id;
  db.prepare("INSERT INTO company_numbers VALUES ('first',?)").run(third);
  db.prepare(
    "UPDATE customers SET owner_access=0,billing_state='active',paid_from=1,paid_until=?,billing_quantity=2 WHERE id='first'",
  ).run(Date.now() + 60_000);
  const lookup = t.mock.method(store, "account");
  const [item] = (await f.list({ route: extra })).items;
  assert.equal(item.text, "extra");
  assert.ok(!lookup.mock.calls.some((c) => c.arguments[0] === third));
  assert.equal((await f.get("threads", { route: collision })).status, 404);
  assert.equal((await f.get("threads", { route: third })).status, 403);
  second.socket.typing = async () => {
    db.prepare("DELETE FROM company_numbers WHERE account=?").run(extra);
    db.prepare("INSERT INTO company_numbers VALUES ('first',?)").run(extra);
    return async () => {};
  };
  const reply = { ...f.reply(), route: extra, thread: item.thread };
  assert.equal((await f.post(reply)).status, 403);
  assert.equal(second.sends.length, 0);
  assert.equal(f.portal.usage(extra), 0);
  assert.equal((await f.get("threads", { route: third })).status, 200);
});

test("web QR pages visible conversations and messages, searches aliases, hides provider identifiers, and never marks them read", async (t) => {
  const f = await inbox(t);
  const { store, sessions, route } = f;
  store.saveContact(route, peer, "Álvaro Pérez", peer, "12345678@lid");
  store.saveChat(route, peer, null, 1000, 3);
  for (let i = 0; i < 50; i++)
    sessions.ingest(
      route,
      message(
        "msg" + i,
        "155510000" + String(i).padStart(2, "0") + "@s.whatsapp.net",
      ),
    );
  for (let i = 0; i < 101; i++)
    sessions.ingest(route, {
      ...message(
        "opaque" + String(i).padStart(3, "0"),
        peer,
        false,
        "text" + i,
      ),
      messageTimestamp: 2000 + i,
    });
  sessions.ingest(route, {
    ...message("protocol", peer),
    messageTimestamp: 9000,
    message: { protocolMessage: { type: 1 } },
  });
  sessions.ingest(route, {
    ...message("key", group),
    message: { senderKeyDistributionMessage: {} },
  });
  for (const jid of [
    "status@broadcast",
    "100@newsletter",
    "15550000555@broadcast",
  ])
    sessions.ingest(route, message("noise", jid, false, "not visible"));
  store.saveChat(route, "11111@lid", "No messages");
  assert.equal((await f.get("messages", { thread: f.thread })).status, 404);
  const first = await f.list(),
    next = await f.list({ offset: 50 });
  assert.equal(first.items.length, 50);
  assert.equal(first.more, true);
  assert.equal(next.items.length, 1);
  assert.equal(next.more, false);
  assert.equal(
    new Set([...first.items, ...next.items].map((x) => x.thread)).size,
    51,
  );
  const item = first.items[0],
    thread = item.thread;
  assert.equal(item.label, "Álvaro Pérez");
  assert.equal(item.text, "text100");
  assert.equal(item.at, 2100000);
  assert.equal(item.unread, 3);
  assert.equal(item.canReply, true);
  assert.equal((await f.list({ q: "alvaro perez" })).items[0].thread, thread);
  assert.equal(
    (await f.list({ q: "+1 (555) 000-0002" })).items[0].thread,
    thread,
  );
  assert.deepEqual((await f.list({ q: "not visible" })).items, []);
  const batch = await (await f.get("messages", { thread })).json();
  const older = await (await f.get("messages", { thread, offset: 100 })).json();
  assert.equal(batch.items.length, 100);
  assert.equal(batch.more, true);
  assert.equal(batch.items[0].text, "text1");
  assert.equal(batch.items.at(-1).text, "text100");
  assert.deepEqual(
    older.items.map((x) => x.text),
    ["one", "text0"],
  );
  assert.equal(older.more, false);
  assert.doesNotMatch(
    JSON.stringify([first, batch, older]),
    /@lid|@s\.whatsapp\.net|@g\.us|broadcast|newsletter|opaque0|shared-provider|messageTimestamp|protocolMessage/,
  );
  assert.deepEqual(f.socket.reads, []);
  assert.equal((await f.list()).items[0].unread, 3);
  assert.equal("rid" in store.chats(route, 1, 0)[0], false);
  assert.equal(
    "rid" in store.messages(route, { limit: 1, offset: 0 })[0],
    false,
  );
});

test("one verified echo in the web inbox preserves unread counts, receipts and unique phone history", async (t) => {
  const f = await inbox(t);
  const { store, sessions, route, socket } = f;
  const lid = "9000500@lid";
  store.updateAccount(route, { syncStatus: "syncing", syncProgress: 72 });
  sessions.ingest(route, message("sent", peer, true, "One message"));
  sessions.ingest(route, message("sent", lid, true, "One message"));
  store.receipt(route, { id: "sent", remoteJid: lid }, "DELIVERY_ACK");
  store.saveChat(route, lid, null, 1000, 1);
  await socket.options.auth.keys.set({
    "lid-mapping": {
      15550000002: "9000500",
      "9000500_reverse": "15550000002",
    },
  });
  await socket.emit({
    "messaging-history.set": {
      chats: [{ id: peer, unreadCount: 0 }],
      syncType: 6,
      messages: [message("shared-provider-id", peer, false, "one")],
    },
  });
  const list = await f.list();
  assert.equal(list.sync.status, "available");
  assert.equal(list.sync.messages, 2);
  assert.equal(list.items.length, 1);
  assert.equal(list.items[0].unread, 1);
  assert.equal(list.items[0].label, "+15550000002");
  assert.equal((await f.get("messages", { thread: f.thread })).status, 404);
  const { thread } = list.items[0];
  const messages = async () =>
    (await (await f.get("messages", { thread })).json()).items;
  const first = await messages();
  assert.deepEqual(
    first.map((m) => m.status),
    ["received", "delivered"],
  );
  store.receipt(route, { id: "sent", remoteJid: peer }, "READ");
  assert.equal((await messages()).at(-1).status, "read");
  assert.equal((await f.list()).items[0].unread, 1);
  assert.equal(socket.reads.length + socket.sends.length, 0);
  assert.equal(
    store.db
      .prepare("SELECT count(*) n FROM messages WHERE account=?")
      .get(route).n,
    3,
  );
});

test("web QR binds retries across tabs, chats, company numbers and restarts, including uncertain outcomes", async (t) => {
  const f = await inbox(t);
  const events = [];
  f.sessions.track = (e) => events.push(e);
  const op = f.reply();
  f.socket.delay = 20;
  const pair = await Promise.all([f.post(op), f.post(op)]);
  for (const r of pair)
    assert.deepEqual(await r.json(), { status: "accepted" });
  assert.equal(
    (await f.post({ ...op, requestId: op.requestId.toUpperCase() })).status,
    200,
  );
  assert.equal(f.socket.sends.length, 1);
  assert.equal(f.socket.sends[0].jid, peer);
  assert.equal(f.portal.usage(f.route), 1);
  assert.equal((await f.post({ ...op, text: "Cambio" })).status, 409);
  const another = (await f.list({ route: f.extra })).items[0];
  assert.equal(
    (await f.post({ ...op, route: f.extra, thread: another.thread })).status,
    409,
  );
  assert.equal(f.second.sends.length, 0);
  const id = f.socket.sends[0].messageId;
  f.store.receipt(f.route, { id, remoteJid: peer }, "DELIVERY_ACK");
  const latest = (
    await (await f.get("messages", { thread: f.thread })).json()
  ).items.at(-1);
  assert.equal(latest.text, op.text);
  assert.equal(latest.status, "delivered");
  assert.equal(latest.outgoing, true);
  f.socket.sendError = new Error("Private transport detail");
  const lost = f.reply("Resultado incierto");
  assert.deepEqual(await (await f.post(lost)).json(), { status: "uncertain" });
  assert.deepEqual(await (await f.post(lost)).json(), { status: "uncertain" });
  assert.equal(
    (await f.post({ ...lost, route: f.extra, thread: another.thread })).status,
    409,
  );
  assert.equal(f.second.sends.length, 0);
  assert.equal(f.socket.sends.length, 2);
  assert.equal(f.portal.usage(f.route), 2);
  assert.deepEqual(
    events.map((e) => [e.source, e.outcome]),
    [
      ["web", "accepted"],
      ["web", "uncertain"],
    ],
  );
  assert.doesNotMatch(
    JSON.stringify(events),
    /Respuesta|Resultado incierto|Private transport|@s\.whatsapp/,
  );
  await f.restart();
  assert.deepEqual(await (await f.post(lost)).json(), { status: "uncertain" });
  assert.deepEqual(await (await f.post(op)).json(), { status: "accepted" });
  assert.equal(f.socket.sends.length, 2);
});

test("web QR blocks drafts during reconnect, supports safe preflight retry and enforces normal trial pacing", async (t) => {
  const f = await inbox(t);
  const op = f.reply();
  const state = (state) => f.store.updateAccount(f.route, { state });
  f.store.db
    .prepare(
      "UPDATE customers SET owner_access=0,trial_until=? WHERE id='first'",
    )
    .run(Date.now() + 60000);
  state("reconnecting");
  assert.equal((await f.list()).items[0].canReply, false);
  const offline = await f.post(op);
  assert.equal(offline.status, 409);
  assert.match((await offline.json()).error, /reconectando/);
  assert.equal((await f.get("messages", { thread: f.thread })).status, 200);
  state("open");
  f.socket.socket.typing = async () => {
    state("reconnecting");
    return async () => {};
  };
  assert.equal((await f.post(op)).status, 409);
  assert.equal(f.socket.sends.length, 0);
  assert.equal(f.portal.usage(f.route), 0);
  state("open");
  delete f.socket.socket.typing;
  assert.equal((await f.post(op)).status, 200);
  const next = f.reply("Otro");
  assert.equal((await f.post(next)).status, 429);
  assert.equal(f.socket.sends.length, 1);
  f.store.db.exec("DELETE FROM qr_pacing");
  assert.equal((await f.post(next)).status, 200);
  assert.equal(f.socket.sends.length, 2);
  assert.equal(f.portal.usage(f.route), 2);
});

test("web QR verifies resolved recipients, rejects stale references, and rechecks the session after typing", async (t) => {
  const f = await inbox(t);
  const original = f.socket.socket.check;
  f.socket.socket.check = async () => {
    throw Object.assign(new Error("Private phone and provider detail"), {
      status: 403,
    });
  };
  const failure = await f.post(f.reply());
  assert.equal(failure.status, 502);
  assert.doesNotMatch(await failure.text(), /Private phone/);
  f.socket.socket.check = async () => [
    { exists: true, jid: "15550000999@s.whatsapp.net" },
  ];
  assert.equal((await f.post(f.reply())).status, 409);
  f.socket.socket.check = original;
  f.store.updateAccount(f.route, { epoch: 1 });
  assert.equal((await f.post(f.reply())).status, 404);
  const current = (await f.list()).items[0].thread;
  assert.notEqual(current, f.thread);
  let paused = false;
  f.socket.socket.typing = async (jid, source) => {
    assert.equal(jid, peer);
    assert.equal(source, "web");
    f.store.db.exec("DELETE FROM web_sessions");
    return async () => {
      paused = true;
    };
  };
  assert.equal((await f.post({ ...f.reply(), thread: current })).status, 401);
  assert.equal(paused, true);
  assert.equal(f.socket.sends.length, 0);
  assert.equal(f.portal.usage(f.route), 0);
});

test("web QR stale links cannot address recycled chats, empty chats or unrelated files", async (t) => {
  const f = await inbox(t);
  const { store, route, thread } = f;
  const old = (await (await f.get("messages", { thread })).json()).items[0];
  store.db.prepare("DELETE FROM messages WHERE account=?").run(route);
  f.sessions.ingest(route, {
    ...message("internal", peer),
    message: { protocolMessage: { type: 1 } },
  });
  assert.equal((await f.post(f.reply())).status, 404);
  const replacement = "15550000234@s.whatsapp.net";
  store.db
    .prepare("UPDATE chats SET jid=? WHERE account=? AND jid=?")
    .run(replacement, route, peer);
  f.sessions.ingest(route, message("new", replacement));
  assert.equal((await f.post(f.reply())).status, 404);
  assert.equal(
    (await f.get("media", { thread, messageId: old.id })).status,
    404,
  );
  assert.notEqual((await f.list()).items[0].thread, thread);
  assert.equal(f.socket.sends.length, 0);
});

test("web QR does not send to announcements, communities, suspended groups or blocked targets", async (t) => {
  const f = await inbox(t);
  f.sessions.ingest(f.route, message("group", group));
  const thread = (await f.list()).items.find(
    (item) => item.kind === "group",
  ).thread;
  for (const flag of [
    "announce",
    "isCommunity",
    "isCommunityAnnounce",
    "suspended",
  ]) {
    f.socket.socket.group = async (id) => ({ id, [flag]: true });
    assert.equal((await f.post({ ...f.reply(), thread })).status, 409);
  }
  assert.equal(f.socket.sends.length, 0);
  f.socket.socket.group = async (id) => ({ id, participants: [] });
  assert.equal((await f.post({ ...f.reply(), thread })).status, 200);
  assert.equal(f.socket.sends[0].jid, group);
  assert.equal(f.socket.sends.length, 1);
});

test("web QR only downloads the selected attachment, with bounded bytes, no view-once data or receipts", async (t) => {
  const f = await inbox(t);
  const { thread, route } = f;
  const ingest = (m) => f.sessions.ingest(route, m);
  ingest(file("photo"));
  ingest(
    file(
      "photo",
      "documentMessage",
      { fileName: "../abc\r\n'ñ.txt", mimetype: "text/html" },
      true,
    ),
  );
  ingest(file("video", "videoMessage", { mimetype: "video/mp4" }));
  ingest(file("audio", "audioMessage", { mimetype: "audio/ogg" }));
  ingest(
    file("tooBig", "imageMessage", { fileLength: f.config.maxMediaBytes + 1 }),
  );
  ingest({
    ...message("once", peer),
    message: {
      viewOnceMessageV2: {
        message: { imageMessage: { caption: "secret caption" } },
      },
    },
  });
  ingest(message("other", group));
  const other = (await f.list()).items.find(
    (item) => item.kind === "group",
  ).thread;
  const page = await (await f.get("messages", { thread })).json();
  const download = (item, override = {}) =>
    f.get("media", { thread, messageId: item.id, index: 0, ...override });
  const once = page.items.find(
    (item) => item.text === "Mensaje de una sola vista",
  );
  assert(once);
  assert.equal(once.attachments, undefined);
  assert.doesNotMatch(
    JSON.stringify(page),
    /secret caption|fileLength|text\/html/,
  );
  const normal = page.items.filter((m) => m.attachments?.[0]?.bytes === 10);
  assert.equal(new Set(normal.map((m) => m.id)).size, 4);
  const accesses = [];
  f.socket.socket.media = async (raw) =>
    (async function* () {
      accesses.push(raw.key.fromMe);
      yield Buffer.from("example");
    })();
  for (const item of normal) {
    const result = await download(item);
    assert.equal(result.status, 200);
    assert.equal(await result.text(), "example");
    assert.equal(accesses.at(-1), item.outgoing);
    assert.match(result.headers.get("Cache-Control"), /no-store/);
    assert.match(result.headers.get("Content-Security-Policy"), /sandbox/);
    assert.equal(result.headers.get("X-Content-Type-Options"), "nosniff");
    assert.equal(
      result.headers.get("Cross-Origin-Resource-Policy"),
      "same-origin",
    );
    assert.match(result.headers.get("Content-Disposition"), /^attachment;/);
    if (item.outgoing) {
      assert.equal(
        result.headers.get("Content-Type"),
        "application/octet-stream",
      );
      assert.match(
        result.headers.get("Content-Disposition"),
        /abc%27%C3%B1\.txt/,
      );
    }
  }
  assert.equal((await download(once)).status, 409);
  assert.equal(
    (await download(page.items.find((x) => x.text === "one"))).status,
    409,
  );
  assert.equal((await download(normal[0], { thread: other })).status, 404);
  assert.equal((await download(normal[0], { index: 1 })).status, 400);
  assert.equal(
    (
      await download(
        page.items.find(
          (x) => x.attachments?.[0]?.bytes > f.config.maxMediaBytes,
        ),
      )
    ).status,
    413,
  );
  f.store.updateAccount(route, { state: "reconnecting" });
  assert.equal((await download(normal[0])).status, 409);
  assert.equal(accesses.length, 4);
  f.store.updateAccount(route, { state: "open" });
  f.socket.socket.media = async () =>
    (async function* () {
      f.store.db.exec("DELETE FROM web_sessions");
      yield Buffer.from("not returned");
    })();
  assert.equal((await download(normal[0])).status, 401);
  assert.deepEqual(f.socket.reads, []);
});

test("the QR inbox localizes generated notices without translating matching chat text", async (t) => {
  const f = await inbox(t);
  const { sessions, route, thread } = f;
  sessions.ingest(route, file("sample"));
  sessions.ingest(route, message("caption", peer, false, "Foto"));
  sessions.ingest(
    route,
    message("literal", peer, false, "Mensaje de una sola vista"),
  );
  sessions.ingest(route, {
    ...message("once", peer),
    message: {
      viewOnceMessageV2: { message: { imageMessage: { caption: "private" } } },
    },
  });
  const texts = async (lang) =>
    (
      await (
        await f.get(
          "messages",
          { thread },
          f.cookie + "; essoria_locale=" + lang,
        )
      ).json()
    ).items.map((m) => m.text);
  const es = await texts("es"),
    en = await texts("en");
  assert.equal(es.filter((t) => t === "Foto").length, 2);
  for (const value of [
    "Foto",
    "Photo",
    "View-once message",
    "Mensaje de una sola vista",
  ])
    assert.ok(en.includes(value), value);
  assert.ok(!en.includes("private"));
  assert.deepEqual(await texts("es"), es);
});
