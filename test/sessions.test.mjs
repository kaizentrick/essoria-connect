import test from "node:test";
import assert from "node:assert/strict";
import timers, { setTimeout as delay } from "node:timers/promises";
import { syncBuiltinESMExports } from "node:module";
import { DisconnectReason, proto } from "../dist/driver.js";
import { fixture, connected, message, textResult } from "./helpers.mjs";
test("concurrent starts share one socket, persist Signal keys, expire QR, and ignore a previous generation", async (t) => {
  const f = fixture(t),
    a = f.store.createAccount("A");
  await Promise.all([f.sessions.start(a.id), f.sessions.start("A")]);
  assert.equal(f.fake.sockets.length, 1);
  const old = f.fake.sockets[0];
  await old.options.auth.keys.set({
    session: { signal: Buffer.from("binary") },
  });
  assert.deepEqual(
    (await old.options.auth.keys.get("session", ["signal"])).signal,
    Buffer.from("binary"),
  );
  await old.emit({ "connection.update": { qr: "qr-one" } });
  const first = f.sessions.qr(a.id);
  const result = await f.tools.execute(
    "whatsapp_pairing_get",
    { account: a.id },
    f.access.owner(),
  );
  const metadata = JSON.parse(result.content[0].text);
  assert.equal(result.content[1].mimeType, "image/png");
  assert.ok(metadata.expiresInMs > 0 && metadata.expiresInMs <= 43000);
  assert.equal(f.sessions.hasLinkedSession(a.id), false);
  await old.emit({ "connection.update": { qr: "qr-two" } });
  assert(f.sessions.qr(a.id).generation > first.generation);
  assert.equal(
    f.sessions.qr(a.id).expiresAt - f.sessions.qr(a.id).createdAt,
    43000,
  );
  await f.sessions.disconnect(a.id);
  assert.equal(f.sessions.qr(a.id), null);
  await f.sessions.start(a.id);
  await old.emit({ "connection.update": { qr: "stale" } });
  assert.equal(f.sessions.qr(a.id), null);
  await assert.rejects(
    () => old.options.auth.keys.set({ session: { stale: Buffer.from("bad") } }),
    /Stale/,
  );
  assert.deepEqual(
    (await f.fake.sockets[1].options.auth.keys.get("session", ["signal"]))
      .signal,
    Buffer.from("binary"),
  );
});
test("shutdown closes independent sockets together and waits through failures", async (t) => {
  const f = fixture(t),
    a = await connected(f, "one"),
    b = await connected(f, "two"),
    c = await connected(f, "three");
  const gate = Promise.withResolvers();
  const closed = [];
  a.socket.socket.close = async () => {
    closed.push("one");
    await gate.promise;
  };
  b.socket.socket.close = () => {
    closed.push("two");
    throw new Error("already closed");
  };
  c.socket.socket.close = async () => {
    closed.push("three");
    throw new Error("connection lost");
  };
  let finished = false;
  const stopped = f.sessions.shutdown().then(() => (finished = true));
  try {
    await c.socket.emit({
      "messages.upsert": { type: "notify", messages: [message("late")] },
    });
    assert.equal(f.store.historyCounts(c.account.id).messages, 0);
    assert.deepEqual(closed.sort(), ["one", "three", "two"]);
    assert.equal(finished, false);
  } finally {
    gate.resolve();
    await stopped;
  }
});
test("restartRequired reconnects once; replaced connections stop; logged-out credentials are erased", async (t) => {
  const f = fixture(t),
    { account, socket } = await connected(f);
  await socket.emit({
    "connection.update": {
      connection: "close",
      lastDisconnect: {
        error: { output: { statusCode: DisconnectReason.restartRequired } },
      },
    },
  });
  await delay(320);
  assert.equal(f.fake.sockets.length, 2);
  assert(socket.closed);
  const next = f.fake.sockets[1];
  await next.emit({
    "connection.update": {
      connection: "close",
      lastDisconnect: {
        error: { output: { statusCode: DisconnectReason.connectionReplaced } },
      },
    },
  });
  assert.equal(f.store.account(account.id).state, "replaced");
  assert.equal(f.store.account(account.id).autoStart, false);
  await f.sessions.start(account.id);
  const last = f.fake.sockets.at(-1);
  await last.options.auth.keys.set({ session: { test: Buffer.from("erase") } });
  await last.emit({
    "connection.update": {
      connection: "close",
      lastDisconnect: {
        error: { output: { statusCode: DisconnectReason.loggedOut } },
      },
    },
  });
  assert.equal(f.store.get("auth", account.id, "session:test"), undefined);
  assert.equal(f.store.account(account.id).state, "logged_out");
});
test("a rejected connector stops reconnecting, clears the QR and retains the linked device for an update", async (t) => {
  const f = fixture(t),
    { account, socket } = await connected(f);
  await socket.emit({ "creds.update": { me: { id: socket.self } } });
  await socket.emit({
    "connection.update": {
      connection: "close",
      lastDisconnect: { error: { output: { statusCode: 405 } } },
    },
  });
  await socket.emit({ "connection.update": { qr: "stale-after-close" } });
  const status = f.store.account(account.id);
  assert.equal(status.state, "connection_rejected");
  assert.equal(status.autoStart, true);
  assert.equal(status.epoch, account.epoch);
  assert.equal(f.sessions.qr(account.id), null);
  const result = await f.tools.execute(
    "whatsapp_pairing_get",
    { account: account.id },
    f.access.owner(),
  );
  assert.deepEqual(JSON.parse(result.content[0].text), {
    account: account.id,
    state: "connection_rejected",
    linked: true,
    qr: null,
  });
  await delay(1550);
  assert.equal(f.fake.sockets.length, 1);
  await f.sessions.resume();
  assert.equal(f.fake.sockets.length, 2);
  assert.equal(f.fake.sockets[1].options.auth.creds.me.id, socket.self);
});
test("pairing another number cannot inherit a previous account history or credentials", async (t) => {
  const f = fixture(t),
    { account } = await connected(f);
  await f.sessions.disconnect(account.id);
  await f.sessions.start(account.id);
  const socket = f.fake.sockets.at(-1);
  socket.self = "15550000099:1@s.whatsapp.net";
  await socket.emit({
    "connection.update": { connection: "open" },
    "messages.upsert": { messages: [message("should-not-ingest")] },
  });
  assert.equal(f.store.account(account.id).state, "identity_mismatch");
  assert.equal(
    f.store.account(account.id).selfJid,
    "15550000001@s.whatsapp.net",
  );
  assert.equal(
    f.store.messages(account.id, { limit: 10, offset: 0 }).length,
    0,
  );
  assert.equal(f.store.account(account.id).autoStart, false);
});
test("same requestId sends once even concurrently; changed payload and unknown outcomes cannot resend", async (t) => {
  const f = fixture(t),
    { account, socket } = await connected(f);
  socket.delay = 15;
  const id = "request-unique-0001";
  const [a, b] = await Promise.all([
    f.sessions.send(account.id, "15550000099", id, {
      text: "Hello unsaved number",
    }),
    f.sessions.send(account.id, "15550000099", id, {
      text: "Hello unsaved number",
    }),
  ]);
  assert.deepEqual(a, b);
  assert.equal(socket.sends.length, 1);
  assert.equal(socket.sends[0].jid, "15550000099@s.whatsapp.net");
  await f.sessions.send(account.id, "15550000099", id, {
    text: "Hello unsaved number",
  });
  assert.equal(socket.sends.length, 1);
  await assert.rejects(
    () => f.sessions.send(account.id, "15550000099", id, { text: "Different" }),
    /different message/,
  );
  socket.sendError = new Error("Network lost after send");
  await assert.rejects(
    () =>
      f.sessions.send(account.id, "15550000099", "request-unique-0002", {
        text: "Uncertain",
      }),
    /unknown/,
  );
  await assert.rejects(
    () =>
      f.sessions.send(account.id, "15550000099", "request-unique-0002", {
        text: "Uncertain",
      }),
    /unknown/,
  );
  assert.equal(socket.sends.length, 2);
  await assert.rejects(
    () =>
      f.sessions.send(account.id, "15550000000", "request-unique-0003", {
        text: "Not registered on WhatsApp",
      }),
    /not registered/,
  );
  assert.equal(
    f.store.get("outbox", account.id, "request-unique-0003").state,
    "rejected",
  );
  assert.equal(socket.sends.length, 2);
});
test("sent-message appends refresh content without rebuilding counts or resetting receipts", async (t) => {
  const f = fixture(t),
    { account, socket } = await connected(f),
    id = account.id;
  const sent = await f.sessions.send(id, "15550000099", "request-echo-0001", {
    text: "sent",
  });
  const echo = message(sent.messageId, sent.chatId, true, "updated");
  f.store.receipt(id, echo.key, "READ");
  const before = f.store.historyCounts(id);
  await socket.emit({
    "messages.upsert": { type: "append", messages: [echo] },
  });
  const writes = f.store.db.prepare("SELECT total_changes() AS n");
  const written = writes.get().n;
  assert.deepEqual(f.store.historyCounts(id), before);
  assert.equal(writes.get().n, written);
  const [stored] = f.store.messages(id, { limit: 1, offset: 0 });
  assert.equal(stored.text, "updated");
  assert.equal(stored.status, "READ");
  assert.equal(socket.sends.length, 1);
});
test("overlapping group pages share a read only within one socket and retry after failure", async (t) => {
  const f = fixture(t),
    { account, socket } = await connected(f),
    other = await connected(f, "B", "15550000002"),
    jid = "120000000000@g.us";
  let calls = 0;
  socket.socket.group = async () => {
    calls++;
    throw new Error("dropped");
  };
  const page = (offset) =>
    f.tools.execute(
      "whatsapp_group_get",
      { account: account.id, groupId: jid, offset, limit: 1 },
      f.access.owner(),
    );
  const failed = await Promise.all([page(0), page(1)]);
  assert(failed.every((r) => r.isError));
  assert.equal(calls, 1);
  socket.socket.group = async () => {
    calls++;
    return { id: jid, participants: [{ id: "a@lid" }, { id: "b@lid" }] };
  };
  const [a, b, c] = await Promise.all([
    page(0),
    page(1),
    f.sessions.group(other.account.id, jid),
  ]);
  assert.equal(calls, 2);
  assert.equal(JSON.parse(a.content[0].text).participants[0].id, "a@lid");
  assert.equal(JSON.parse(b.content[0].text).participants[0].id, "b@lid");
  assert.equal(c.participants[0].id, "opaque@lid");
});
test("group events invalidate pending reads without letting a stale response replace the cache", async (t) => {
  const f = fixture(t),
    { account, socket } = await connected(f),
    id = "120000000000@g.us",
    old = Promise.withResolvers();
  let lists = 0;
  socket.socket.group = () => old.promise;
  socket.socket.groups = async () => ({
    [id]: { id, subject: String(++lists) },
  });
  const stale = f.sessions.group(account.id, id),
    list = () => f.sessions.groups(account.id);
  const [first, second] = await Promise.all([list(), list()]);
  assert.equal(lists, 1);
  assert.notEqual(first[0], second[0]);
  assert.equal((await list())[0].name, "2");
  await socket.emit({ "group-participants.update": { id } });
  socket.socket.group = async () => ({ id, subject: "new" });
  const current = f.sessions.group(account.id, id);
  old.resolve({ id, subject: "old" });
  await Promise.all([stale, current]);
  assert.equal(f.store.get("group", account.id, id).subject, "new");
  await socket.emit({ "groups.update": [{ id, subject: "changed" }] });
  assert.equal(f.store.get("group", account.id, id), undefined);
});
test("self sends, group identifiers, bounded media and status enums use the same persistent account", async (t) => {
  const f = fixture(t, { maxMediaBytes: 20 }),
    { account, socket } = await connected(f);
  const self = await f.sessions.send(
    account.id,
    "15550000001",
    "request-self-0001",
    { text: "Self" },
  );
  assert.equal(socket.sends[0].jid, account.selfJid);
  await socket.emit({
    "messages.update": [
      {
        key: { id: self.messageId, remoteJid: account.selfJid, fromMe: true },
        update: { status: 3 },
      },
    ],
  });
  assert.equal(
    f.store.messages(account.id, { id: self.messageId, limit: 1, offset: 0 })[0]
      .status,
    "DELIVERY_ACK",
  );
  await f.sessions.send(account.id, "120000000000@g.us", "request-group-0001", {
    text: "Group",
  });
  assert.equal(socket.sends[1].jid, "120000000000@g.us");
  await assert.rejects(
    () =>
      f.sessions.send(account.id, "15550000099", "request-media-0001", {
        media: {
          kind: "document",
          mimeType: "text/plain",
          base64: Buffer.alloc(30).toString("base64"),
        },
      }),
    /límite de 20 bytes/,
  );
  assert.equal(socket.sends.length, 2);
  f.sessions.ingest(account.id, message("attachment"));
  assert.equal(
    (await f.sessions.media(account.id, "attachment")).bytes.toString(),
    "test-media",
  );
});

test("agent reads mark only the returned incoming messages on opted-in numbers and expose native attachment content", async (t) => {
  const f = fixture(t),
    { account, socket } = await connected(f),
    other = await connected(f, "B", "15550000003");
  const p = f.access.owner(),
    chat = "15550000004@s.whatsapp.net";
  const execute = (name, args) =>
    f.tools.execute("whatsapp_" + name, { account: account.id, ...args }, p);
  for (const [type, mime, kind] of [
    ["audioMessage", "audio/ogg; codecs=opus", "audio"],
    ["imageMessage", "image/png", "image"],
    ["documentMessage", "application/pdf", "resource"],
  ]) {
    const key = { id: type, remoteJid: chat, fromMe: false };
    f.sessions.ingest(account.id, {
      key,
      message: { [type]: { mimetype: mime, fileName: "sample" } },
    });
    const result = await execute("media_get", { messageId: type });
    const binary = result.content[1];
    assert.equal(binary.type, kind);
    assert.equal((binary.resource ?? binary).mimeType, mime.split(";")[0]);
    assert.equal(
      Buffer.from(binary.data ?? binary.resource.blob, "base64").toString(),
      "test-media",
    );
  }
  assert.equal(socket.reads.length, 0);
  f.store.put("preferences", account.id, "read-receipts", true);
  f.sessions.ingest(account.id, message("out", chat, true));
  await execute("message_get", { messageId: "out" });
  assert.equal(socket.reads.length, 0);
  await execute("message_get", { messageId: "imageMessage" });
  assert.deepEqual(
    socket.reads.map((k) => k.id),
    ["imageMessage"],
  );
  await execute("media_get", { messageId: "audioMessage" });
  assert.equal(socket.reads.at(-1).id, "audioMessage");
  socket.reads.length = 0;
  await execute("message_list", { chat });
  assert.equal(socket.reads.length, 3);
  assert(socket.reads.every((k) => !k.fromMe && k.remoteJid === chat));
  assert.equal(other.socket.reads.length, 0);
});

test("concurrent history batches yield, preserve live events and receipts, and stay per phone", async (t) => {
  const f = fixture(t),
    one = await connected(f, "First"),
    two = await connected(f, "Second", "15550000008");
  const phone = "15550000002@s.whatsapp.net",
    lid = "10101010@lid";
  const notify = [];
  f.sessions.onIncoming = (account, m) => notify.push([account, m.id]);
  const rows = Array.from({ length: 250 }, (_, i) =>
    message("synced" + i, phone, false, "private one"),
  );
  const importFirst = one.socket.emit({
    "messaging-history.set": {
      isLatest: true,
      progress: 100,
      messages: rows,
      contacts: [
        { id: phone, lid, name: "Only one" },
        { id: "15550000003@s.whatsapp.net", name: "Other" },
      ],
      chats: [{ id: phone }, { id: "15550000003@s.whatsapp.net" }],
    },
  });
  const importSecond = two.socket.emit({
    "messaging-history.set": {
      isLatest: true,
      progress: 100,
      messages: rows.map((_, i) =>
        message("synced" + i, phone, false, "private two"),
      ),
    },
  });
  const live = one.socket.emit({
    "messages.upsert": {
      type: "notify",
      messages: [message("once", phone), message("once", phone)],
    },
    "message-receipt.update": [
      {
        key: { id: "synced1", remoteJid: phone },
        receipt: { readTimestamp: 1000 },
        userJid: phone,
      },
    ],
  });
  await new Promise((done) => setImmediate(done));
  assert.equal(f.store.account(one.account.id).syncStatus, "syncing");
  assert.equal(f.store.db.isTransaction, false);
  await Promise.all([importFirst, importSecond, live]);
  const count = f.store.db.prepare(
    "select count(*) n from messages where account=? and chat=? and text=?",
  );
  assert.equal(count.get(one.account.id, lid, "private one").n, 250);
  assert.equal(count.get(two.account.id, phone, "private two").n, 250);
  assert.equal(
    f.store.account(one.account.id).syncStatus,
    "latest_batch_received",
  );
  assert.equal(f.store.account(two.account.id).syncProgress, 100);
  assert.deepEqual(notify, [[one.account.id, "once"]]);
  assert.equal(
    f.store.db
      .prepare(
        "SELECT count(*) n FROM receipts WHERE account=? AND id='synced1' AND status='READ'",
      )
      .get(one.account.id).n,
    1,
  );
});
test("a paused import cannot write into a resumed generation", async (t) => {
  const f = fixture(t),
    { account, socket } = await connected(f);
  const pending = socket.emit({
    "messaging-history.set": {
      messages: Array.from({ length: 500 }, (_, i) => message("stale" + i)),
      isLatest: true,
    },
  });
  await new Promise((done) => setImmediate(done));
  await f.sessions.disconnect(account.id);
  await f.sessions.start(account.id);
  const before = f.store.db.prepare("select count(*) n from messages").get().n;
  assert.ok(before < 500);
  await pending;
  assert.equal(
    f.store.db.prepare("select count(*) n from messages").get().n,
    before,
  );
  assert.notEqual(
    f.store.account(account.id).syncStatus,
    "latest_batch_received",
  );
});
test("discovery resolves sync status without counting history, even during a disconnect", async (t) => {
  const f = fixture(t),
    {
      account: { id },
      socket,
    } = await connected(f),
    other = f.store.createAccount("B");
  f.sessions.ingest(other.id, message("other"));
  const counts = t.mock.method(f.store, "historyCounts");
  const principal = { ...f.access.owner(), role: "account", accountId: id };
  const check = async (expected) => {
    for (const tool of ["whatsapp_account_list", "whatsapp_health_get"]) {
      const result = await f.tools.execute(tool, {}, principal);
      const accounts = JSON.parse(result.content[0].text).accounts;
      assert.deepEqual(
        accounts.map((a) => [a.id, a.syncStatus]),
        [[id, expected]],
      );
    }
  };
  await check("syncing");
  f.store.put("history", id, "latest", { at: Date.now() - 121000 });
  await check("partial");
  f.store.put("history", id, "latest", { at: Date.now() });
  await check("syncing");
  f.sessions.ingest(id, message("one"));
  await check("partial");
  f.store.updateAccount(id, { syncProgress: 100 });
  await check("latest_batch_received");
  await socket.emit({ "connection.update": { connection: "close" } });
  await check("latest_batch_received");
  assert.equal(counts.mock.callCount(), 0);
  const result = await f.tools.execute(
    "whatsapp_account_status",
    { account: id },
    principal,
  );
  const history = JSON.parse(result.content[0].text).history;
  assert.equal(history.status, "latest_batch_received");
  assert.equal(history.messages, 1);
});
test("legacy progress is not a percentage of the phone's history", async (t) => {
  const f = fixture(t),
    {
      account: { id },
      socket,
    } = await connected(f);
  f.sessions.ingest(id, message("saved"));
  for (const syncProgress of [72, 100]) {
    f.store.updateAccount(id, { syncStatus: "syncing", syncProgress });
    await socket.emit({
      "connection.update": { receivedPendingNotifications: true },
    });
    const run = async (name, args = {}) =>
      textResult(
        await f.tools.execute("whatsapp_" + name, args, f.access.owner()),
      );
    const status = await run("account_status", { account: id });
    assert.equal(status.syncProgress, null);
    assert.equal(status.history.lastBatch, null);
    assert.equal(status.history.messages, 1);
    for (const result of [
      status,
      (await run("account_list")).accounts[0],
      (await run("health_get")).accounts[0],
    ]) {
      assert.equal(result.syncStatus, "available");
      assert.equal(result.state, "open");
    }
    assert.equal(
      f.store.db
        .prepare("SELECT sync_progress FROM accounts WHERE id=?")
        .get(id).sync_progress,
      syncProgress,
    );
  }
});

test("delayed, manual and unrelated batches keep their messages without changing the latest checkpoint", async (t) => {
  const f = fixture(t),
    {
      account: { id },
      socket,
    } = await connected(f),
    { FULL, RECENT, ON_DEMAND, PUSH_NAME } = proto.HistorySync.HistorySyncType;
  let count = 0;
  const batch = (s, attrs) =>
    s.emit({
      "messaging-history.set": {
        messages: [message("saved" + ++count)],
        ...attrs,
      },
    });
  await batch(socket, { syncType: RECENT, chunkOrder: 4, progress: 100 });
  await batch(socket, { syncType: FULL, chunkOrder: 5, progress: 72 });
  assert.equal(f.store.account(id).syncProgress, 72);
  await batch(socket, { syncType: FULL, chunkOrder: 4, progress: 100 });
  assert.equal(f.store.account(id).syncProgress, 72);
  await batch(socket, { syncType: FULL, chunkOrder: 7, progress: 100 });
  const checkpoint = f.store.get("history", id, "latest");
  await f.sessions.disconnect(id);
  await f.sessions.start(id);
  const next = f.fake.sockets.at(-1);
  await next.emit({ "connection.update": { connection: "open" } });
  for (const attrs of [
    { syncType: FULL, chunkOrder: 5, progress: 72 },
    { syncType: FULL, progress: 72 },
    { syncType: ON_DEMAND },
    { syncType: RECENT, progress: 98 },
    { syncType: PUSH_NAME, progress: 30 },
    { peerDataRequestSessionId: "manual", progress: 35 },
    { isLatest: true },
  ]) {
    await batch(next, attrs);
    assert.deepEqual(f.store.get("history", id, "latest"), checkpoint);
    assert.equal(f.store.account(id).syncProgress, 100);
    assert.equal(f.sessions.historySummary(id).status, "latest_batch_received");
  }
  assert.equal(f.sessions.historySummary(id).messages, count);
  assert.equal(next.reads.length, 0);
  await f.sessions.logout(id);
  assert.equal(f.sessions.historySummary(id).lastBatch, null);
  assert.equal(f.store.account(id).syncProgress, null);
  await f.sessions.start(id);
  const relink = f.fake.sockets.at(-1);
  await relink.emit({ "connection.update": { connection: "open" } });
  await batch(relink, { syncType: FULL, chunkOrder: 1, progress: 15 });
  assert.equal(f.store.account(id).syncProgress, 15);
});

test("a failed receipt or checkpoint write cannot publish batch completion", async (t) => {
  const f = fixture(t),
    {
      account: { id },
      socket,
    } = await connected(f);
  const send = (progress) =>
    socket.emit({
      "messaging-history.set": {
        progress,
        messages: [message("sent", undefined, true)],
      },
      "messages.update": [
        { key: message("sent", undefined, true).key, update: { status: 3 } },
      ],
    });
  await send(72);
  const previous = f.store.get("history", id, "latest");
  f.store.db.exec(`CREATE TEMP TRIGGER fail_checkpoint BEFORE INSERT ON slots
    WHEN new.kind='history' BEGIN SELECT RAISE(ABORT,'fixture'); END;`);
  await send(100);
  assert.equal(f.store.account(id).syncProgress, 72);
  assert.deepEqual(f.store.get("history", id, "latest"), previous);
  f.store.db.exec(`DROP TRIGGER fail_checkpoint;
    CREATE TEMP TRIGGER fail_receipt BEFORE INSERT ON receipts
    BEGIN SELECT RAISE(ABORT,'fixture'); END;`);
  await socket.emit({
    "messaging-history.set": {
      progress: 100,
      messages: [message("another", undefined, true)],
    },
    "messages.update": [
      { key: message("another", undefined, true).key, update: { status: 3 } },
    ],
  });
  assert.deepEqual(f.store.get("history", id, "latest"), previous);
  assert.equal(f.store.account(id).syncProgress, 72);
});

test("discovery queries only the authorized subset, including an empty or duplicate list", async (t) => {
  const f = fixture(t),
    a = f.store.createAccount("Zulu"),
    b = f.store.createAccount("Alpha"),
    other = f.store.createAccount("Invisible");
  for (const tool of ["whatsapp_account_list", "whatsapp_health_get"]) {
    for (const [rights, expected] of [
      [
        [a.id, b.id, a.id],
        [b.id, a.id],
      ],
      [[], []],
      [[b.id], [b.id]],
    ]) {
      const r = await f.tools.execute(
        tool,
        {},
        {
          ...f.access.owner(),
          role: "account",
          accountIds: rights,
          accountId: a.id,
        },
      );
      const accounts = JSON.parse(r.content[0].text).accounts;
      assert.deepEqual(
        accounts.map((a) => a.id),
        expected,
      );
      assert.ok(!accounts.some((a) => a.id === other.id));
    }
  }
});

test("Baileys acknowledges live and queued status frames once and delays only agent typing without connecting to WhatsApp", async (t) => {
  const { baileysDriver, initAuthCreds } = await import("../dist/driver.js");
  const { WebSocketClient } = await import(
    new URL(
      "./Socket/Client/websocket.js",
      import.meta.resolve("@whiskeysockets/baileys"),
    )
  );
  let wire;
  const acks = [],
    writes = [],
    messages = [],
    errors = [];
  // Intercept at the transport boundary. Baileys binds send before connect.
  t.mock.method(WebSocketClient.prototype, "send", (bytes, done) => {
    writes.push(bytes.length);
    done();
    return true;
  });
  t.mock.method(WebSocketClient.prototype, "connect", function () {
    wire = this;
    Object.defineProperty(this, "isOpen", { value: true, configurable: true });
    assert.equal(this.config.logger.level, "silent");
    this.config.logger.debug = (entry) => {
      if (entry?.sent?.class === "status")
        acks.push({ id: entry.sent.id, error: entry.sent.error });
    };
    this.onListenerError = (e) => errors.push(e.name);
  });
  const socket = await baileysDriver({
    auth: {
      creds: { ...initAuthCreds(), me: { id: "15550000001@s.whatsapp.net" } },
      keys: { get: async () => ({}), set: async () => {} },
    },
    onEvents: async (events) => {
      if (events["messages.upsert"]) messages.push(true);
    },
    getMessage: async () => undefined,
    onError: (e) => errors.push(e.name),
  });
  t.after(async () => {
    delete wire.isOpen;
    await socket.close();
  });
  for (const id of ["live", "queued"])
    assert.equal(
      wire.emit("CB:status", {
        tag: "status",
        attrs: {
          id,
          from: "status@broadcast",
          type: "media",
          participant: "15550000004@s.whatsapp.net",
          ...(id === "queued" && { offline: "2" }),
        },
      }),
      true,
    );
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(acks, [
    { id: "live", error: undefined },
    { id: "queued", error: undefined },
  ]);
  assert.deepEqual(errors, []);
  assert.equal(writes.length, 2);
  assert.ok(writes.every((n) => n > 0));
  assert.equal(messages.length, 0);

  // Exercise the real presence writes without sleeping or timing the event loop.
  const timer = t.mock.method(timers, "setTimeout", async () => {});
  syncBuiltinESMExports();
  try {
    for (const source of ["web", "agent", undefined]) {
      const sent = writes.length;
      const pause = await socket.typing("15550000004@s.whatsapp.net", source);
      assert.equal(writes.length, sent + 1);
      await pause();
      assert.equal(writes.length, sent + 2);
      const waits = timer.mock.calls;
      assert.equal(waits.length, source === "web" ? 0 : 1);
      if (waits.length) {
        const [ms] = waits[0].arguments;
        assert.ok(ms >= 900 && ms <= 2300);
      }
      timer.mock.resetCalls();
    }
  } finally {
    timer.mock.restore();
    syncBuiltinESMExports();
  }
});

test("queued notifications, history and status stories remain distinct on reconnect", async (t) => {
  const f = fixture(t),
    { account, socket } = await connected(f);
  const ops = [],
    changes = [];
  f.sessions.track = (op) => ops.push(op);
  f.sessions.onConnection = (_id, ...args) => changes.push(args);
  await socket.emit({ "creds.update": { me: { id: socket.self } } });
  for (let i = 0; i < 2; i++)
    await socket.emit({
      "connection.update": { receivedPendingNotifications: true },
    });
  await socket.emit({
    "messages.upsert": {
      type: "notify",
      messages: [
        { ...message("group-story", "1000001@g.us"), statusKind: "group" },
        message("story", "status@broadcast"),
        message("group-chat", "1000001@g.us"),
      ],
    },
  });
  assert.equal(ops.filter((op) => op.outcome === "backlog_drained").length, 1);
  assert.equal(ops.filter((op) => op.event === "history").length, 0);
  assert.equal(f.sessions.historySummary(account.id).messages, 1);
  assert.equal(f.sessions.historySummary(account.id).lastBatch, null);
  await socket.emit({
    "connection.update": {
      connection: "close",
      lastDisconnect: {
        error: {
          output: { statusCode: 500 },
          data: {
            tag: "ack",
            attrs: { class: "status", id: "PRIVATE", participant: "PRIVATE" },
          },
        },
      },
    },
  });
  assert.deepEqual(changes[0].slice(0, 2), ["interrupted", "status_ack"]);
  assert.ok(changes[0][2] >= 0);
  assert.doesNotMatch(JSON.stringify([changes, ops]), /PRIVATE/);
  assert.equal(f.store.account(account.id).state, "reconnecting");
  await f.sessions.start(account.id);
  const next = f.fake.sockets.at(-1);
  assert.equal(next.options.auth.creds.me.id, socket.self);
  assert.equal(socket.loggedOut, false);
  await next.emit({
    "connection.update": {
      connection: "open",
      receivedPendingNotifications: true,
    },
  });
  assert.equal(ops.filter((op) => op.outcome === "backlog_drained").length, 2);
  assert.equal(f.store.account(account.id).epoch, account.epoch);
  assert.equal(f.store.account(account.id).state, "open");
});
test("history batches reconcile names and pending mappings without manufacturing completion or a read event", async (t) => {
  const f = fixture(t),
    one = await connected(f),
    other = await connected(f, "B", "15550000008");
  const { account, socket } = one,
    id = account.id,
    phone = "15550000002@s.whatsapp.net",
    lid = "900001@lid";
  const requests = [],
    notes = [];
  f.sessions.onIncoming = (...args) => notes.push(args);
  socket.socket.history = async (...args) => requests.push(args);
  await socket.emit({
    "messaging-history.set": {
      chats: [
        {
          id: phone,
          unreadCount: 7,
          messages: [{ message: message("older", phone) }],
        },
      ],
      isLatest: true,
      progress: 72,
    },
  });
  await socket.emit({
    "messaging-history.set": {
      contacts: [{ id: phone, name: "Tienda %Norte" }],
      lidPnMappings: [{ lid, pn: phone }],
    },
    "chats.update": [{ id: lid }],
  });
  const result = f.store.chats(id, 5, 0, "%norte", true);
  assert.equal(result.length, 1);
  assert.equal(result[0].jid, lid);
  assert.equal(result[0].name, "Tienda %Norte");
  assert.equal(result[0].unread, 7);
  assert.equal(f.store.chats(id, 5, 0, "5550000002").length, 1);
  assert.equal(f.store.chats(other.account.id, 5, 0, "Tienda").length, 0);
  assert.equal(f.sessions.historySummary(id).messages, 1);
  assert.equal(f.sessions.historySummary(id).status, "partial");
  const requested = await f.sessions.requestHistory(id, lid, 35);
  assert.equal(requested.requested, true);
  assert.deepEqual(requests, [[35, message("older", phone).key, 1000000]]);
  await assert.rejects(f.sessions.requestHistory(id, phone, 35), /reciente/);
  assert.equal(notes.length, 0);
  await socket.emit({
    "messaging-history.set": {
      isLatest: false,
      progress: 100,
      messages: [message("older", phone), message("new", lid)],
    },
  });
  assert.equal(f.sessions.historySummary(id).messages, 2);
  assert.equal(f.sessions.historySummary(id).status, "latest_batch_received");
});
test("connection errors distinguish offline preflight from unknown delivery and keep a safe retry id", async (t) => {
  const f = fixture(t),
    { account, socket } = await connected(f),
    calls = [];
  f.sessions.onConnection = (...args) => calls.push(args);
  f.tools.origin = "https://essoria.example";
  const a = {
    account: account.id,
    to: "15550000002",
    text: "example",
    requestId: "same-offline-send-1",
  };
  const act = () =>
    f.tools.execute("whatsapp_message_send", a, f.access.owner());
  const close = (s, statusCode) =>
    s.emit({
      "connection.update": {
        connection: "close",
        lastDisconnect: { error: { output: { statusCode } } },
      },
    });
  await socket.emit({ "creds.update": { me: { id: socket.self } } });
  await close(socket, 408);
  assert.equal(calls.at(-1)[1], "interrupted");
  const error = await act();
  assert.ok(error.isError);
  const info = JSON.parse(error.content[0].text);
  assert.equal(info.sent, false);
  assert.equal(info.code, "RECONNECTING");
  assert.equal(f.store.get("outbox", a.account, a.requestId), undefined);
  assert.equal(socket.sends.length, 0);
  await f.sessions.start(a.account);
  const live = f.fake.sockets.at(-1);
  live.self = socket.self;
  await live.emit({ "connection.update": { connection: "open" } });
  assert.equal(calls.at(-1)[1], "connected");
  assert.equal(JSON.parse((await act()).content[0].text).status, "accepted");
  await close(live, 401);
  assert.equal(calls.at(-1)[1], "relink");
  const retry = await act();
  assert.equal(JSON.parse(retry.content[0].text).status, "accepted");
  const next = await f.tools.execute(
    "whatsapp_message_send",
    { ...a, requestId: "other-offline-send-2" },
    f.access.owner(),
  );
  assert.equal(JSON.parse(next.content[0].text).code, "RELINK_REQUIRED");
  assert.equal(live.sends.length, 1);
});

test("compact search scopes, pages equal timestamps, normalizes accents and numbers and never marks seen", async (t) => {
  const f = fixture(t),
    a = await connected(f),
    b = await connected(f, "B", "15550000007"),
    id = a.account.id,
    chat = "15550000003@s.whatsapp.net";
  const p = f.access.identify(f.access.issue(id, ["read"]).token);
  const read = async (args) => {
    const r = await f.tools.execute("essoria_search", args, p);
    assert.ok(!r.isError, r.content[0].text);
    return JSON.parse(r.content[0].text);
  };
  f.store.put("preferences", id, "read-receipts", true);
  f.store.saveContact(id, chat, "José Pérez");
  f.store.saveChat(id, chat, null, 0, 4);
  for (let n = 0; n < 15; n++)
    f.sessions.ingest(
      id,
      message(
        "id" + n,
        chat,
        false,
        "Antes " + "abc ".repeat(200) + "Órdenes pendientes de entregar",
      ),
    );
  f.sessions.ingest(
    b.account.id,
    message("other", chat, false, "Órdenes privadas de entregar"),
  );
  assert.equal(
    (await read({ target: "contacts", query: "Jose Perez" })).items[0].name,
    "José Pérez",
  );
  assert.equal(
    (
      await read({
        target: "chats",
        query: "+1 (555) 000-0003",
        unreadOnly: true,
      })
    ).items.length,
    1,
  );
  assert.deepEqual(
    (await read({ target: "accounts" })).items.map((o) => o.account),
    [id],
  );
  const args = { target: "messages", query: "orden entreg", limit: 7 };
  const first = await read(args);
  assert.equal(first.sources.length, 1);
  assert.equal(first.sources[0].account, id);
  assert.equal(first.sources[0].chat, chat);
  assert.equal(first.items.length, 7);
  assert.ok(
    first.items.every(
      (x) => x.text.includes("Órdenes") && x.text.length < 100 && x.via === 0,
    ),
  );
  const next = await read({ ...args, cursor: first.nextCursor });
  const third = await read({ ...args, cursor: next.nextCursor });
  assert.equal(third.nextCursor, undefined);
  assert.equal(
    new Set([...first.items, ...next.items, ...third.items].map((x) => x.id))
      .size,
    15,
  );
  assert.ok(
    (
      await f.tools.execute(
        "essoria_search",
        { ...args, cursor: first.nextCursor },
        f.access.owner(),
      )
    ).isError,
  );
  assert.ok(
    (
      await f.tools.execute(
        "essoria_search",
        { ...args, source: b.account.id },
        p,
      )
    ).isError,
  );
  assert.deepEqual((await read({ ...args, query: "privadas" })).items, []);
  assert.deepEqual((await read({ ...args, query: "%" })).items, []);
  assert.equal(a.socket.reads.length, 0);
  f.sessions.ingest(id, message("id0", chat, false, "Cotización"));
  assert.equal((await read({ ...args, query: "cotiza" })).items.length, 1);
  f.store.db.prepare("DELETE FROM messages WHERE account=?").run(id);
  assert.equal((await read(args)).items.length, 0);
  if (f.store.fullText)
    f.store.db.exec(
      "INSERT INTO qr_text(qr_text,rank) VALUES('integrity-check',1)",
    );
});
test("QR search pages tied chats and media without mixing accounts", async (t) => {
  const f = fixture(t),
    a = f.store.createAccount("A").id,
    b = f.store.createAccount("B").id,
    other = f.store.createAccount("private").id,
    p = f.access.identify(f.access.issue(a, ["read"], 1, "Test", [a, b]).token),
    first = "15550000002@s.whatsapp.net",
    last = "15550000003@s.whatsapp.net";
  for (const [source, id, chat] of [
    [a, "z", last],
    [b, "other", last],
    [a, "a", first],
    [other, "private", first],
  ])
    f.sessions.ingest(source, {
      ...message(id, chat),
      message: { imageMessage: { mimetype: "image/jpeg" } },
    });
  f.sessions.ingest(a, message("skip", first));
  const read = async (args) => {
    const r = await f.tools.execute("essoria_search", args, p);
    assert.ok(!r.isError, r.content[0].text);
    return JSON.parse(r.content[0].text);
  };
  const images = { target: "messages", media: "image" };
  const both = { ...images, limit: 2, fromMe: false };
  const start = await read(both);
  assert.deepEqual(
    start.items.map((m) => m.id),
    ["a", "other"],
  );
  const tail = await read({ ...both, cursor: start.nextCursor });
  assert.deepEqual(
    tail.items.map((m) => m.id),
    ["z"],
  );
  assert.equal(tail.nextCursor, undefined);
  for (const [filter, key, expected] of [
    [images, "id", ["a", "z"]],
    [{ target: "chats" }, "chat", [first, last]],
  ]) {
    const args = { ...filter, source: a, limit: 1 };
    const page = await read(args);
    const end = await read({ ...args, cursor: page.nextCursor });
    assert.deepEqual(
      [...page.items, ...end.items].map((m) => m[key]),
      expected,
    );
    assert.equal(end.nextCursor, undefined);
  }
});
test("QR media by reference sends video once without placing bytes in lists or reading protected attachments", async (t) => {
  const f = fixture(t),
    { account, socket } = await connected(f),
    chat = "15550000003@s.whatsapp.net";
  const execute = (method, v) =>
    f.tools.execute(
      "whatsapp_" + method,
      { account: account.id, ...v },
      f.access.owner(),
    );
  for (const [kind, mimeType] of [
    ["image", "image/jpeg"],
    ["video", "video/mp4"],
    ["audio", "audio/ogg"],
    ["document", "application/pdf"],
  ]) {
    const type = kind + "Message",
      sample = {
        ...message(kind, chat),
        message: { [type]: { mimetype: mimeType, fileName: "test" } },
      };
    f.sessions.ingest(account.id, sample);
    const get = await execute("media_get", { messageId: kind, chat });
    assert.equal(
      get.content[1].type,
      ["image", "audio"].includes(kind) ? kind : "resource",
    );
    const args = {
      to: "15550000004",
      source: { messageId: kind, chat },
      requestId: "copy-example-media-" + kind,
    };
    const sent = await execute("media_send", args);
    assert.ok(!sent.isError, sent.content[0].text);
    assert.deepEqual(
      socket.sends.at(-1).content[kind],
      Buffer.from("test-media"),
    );
    assert.deepEqual(await execute("media_send", args), sent);
  }
  assert.equal(socket.sends.length, 4);
  const stored = await execute("message_list", { chat });
  assert.doesNotMatch(JSON.stringify(stored), /dGVzdC1tZWRpYQ/);
  f.sessions.ingest(account.id, {
    ...message("once", chat),
    message: {
      viewOnceMessageV2: {
        message: { imageMessage: { viewOnce: true, mimetype: "image/jpeg" } },
      },
    },
  });
  assert.ok((await execute("media_get", { messageId: "once", chat })).isError);
  assert.equal(socket.reads.length, 0);
});

test("the typing delay keeps consent revocable up to submission and always clears presence", async (t) => {
  const f = fixture(t),
    { account, socket } = await connected(f),
    presence = [];
  let allowed = true;
  f.tools.verifyQr = () => allowed;
  socket.socket.typing = async (jid, source) => {
    assert.equal(source, "agent");
    presence.push(["composing", jid]);
    allowed = false;
    return async () => {
      presence.push(["paused", jid]);
    };
  };
  const args = {
    account: account.id,
    to: "15550000002",
    text: "prueba",
    requestId: "testing-typing-and-cancel",
  };
  const apply = () =>
    f.tools.execute("whatsapp_message_send", args, f.access.owner());
  const stopped = await apply();
  assert.equal(JSON.parse(stopped.content[0].text).code, "CONSENT_REQUIRED");
  assert.deepEqual(
    presence.map((x) => x[0]),
    ["composing", "paused"],
  );
  assert.equal(socket.sends.length, 0);
  assert.equal(f.store.get("outbox", account.id, args.requestId), undefined);
  allowed = true;
  socket.socket.typing = async (jid) => {
    presence.push(["composing", jid]);
    return async () => {
      presence.push(["paused", jid]);
    };
  };
  const sent = await apply();
  assert.equal(JSON.parse(sent.content[0].text).status, "accepted");
  assert.deepEqual(await apply(), sent);
  assert.equal(socket.sends.length, 1);
  assert.deepEqual(
    presence.map((x) => x[0]),
    ["composing", "paused", "composing", "paused"],
  );
});
test("QR media streaming hides source failures, respects revocation and counts receipts once", async (t) => {
  const f = fixture(t),
    { account, socket } = await connected(f),
    events = [];
  const chat = "15550000003@s.whatsapp.net";
  f.sessions.track = (e) => events.push(e);
  f.store.put("preferences", account.id, "read-receipts", true);
  const incoming = {
    ...message("testmedia", chat),
    message: { imageMessage: { mimetype: "image/jpeg" } },
  };
  f.sessions.ingest(account.id, incoming, true);
  f.sessions.ingest(account.id, incoming, true);
  assert.equal(events.filter((e) => e.event === "media").length, 1);
  const read = () =>
    f.tools.execute(
      "whatsapp_media_get",
      { account: account.id, messageId: "testmedia", chat },
      f.access.owner(),
    );
  socket.socket.media = async () =>
    (async function* () {
      yield Buffer.from("SENTINEL");
      throw Error("SENTINEL in provider URL");
    })();
  const failed = await read();
  assert.ok(failed.isError);
  assert.ok(!JSON.stringify(failed).includes("SENTINEL"));
  let allowed = true;
  f.tools.verifyQr = () => allowed;
  socket.socket.media = async () =>
    (async function* () {
      yield Buffer.from("SENTINEL");
      allowed = false;
    })();
  const blocked = await read();
  assert.ok(blocked.isError);
  assert.equal(blocked.content.length, 1);
  assert.equal(socket.reads.length, 0);
  const sent = message("test-receipt", chat, true);
  f.sessions.ingest(account.id, sent);
  const receipt = {
    "messages.update": [{ key: sent.key, update: { status: 3 } }],
  };
  await socket.emit(receipt);
  await socket.emit(receipt);
  assert.equal(
    events.filter((e) => e.event === "receipt" && e.outcome === "delivered")
      .length,
    1,
  );
});

test("large media uploads reject skipped characters, aliases and early padding", async () => {
  const { parseUpload, MediaLimitError } = await import("../dist/media.js");
  const prefix = "YWJj".repeat(1024);
  const parse = (tail, limit = 4096) =>
    parseUpload(
      { kind: "document", mimeType: "text/plain", base64: prefix + tail },
      limit,
    );
  for (const tail of ["+///", "/w==", "//8="])
    assert.deepEqual(parse(tail).bytes, Buffer.from(prefix + tail, "base64"));
  for (const tail of [
    "-///",
    "+___",
    "\u0141AAA",
    "A\xffAA",
    "A\nAA",
    "AA!A",
    "AAAAAA=\n",
    "AAAA\t===",
    "A===",
    "AA==AAAA",
    "=AAA",
    "AA A",
  ])
    assert.throws(() => parse(tail), /base64 is invalid/);
  assert.throws(() => parse("AB=="), /canonical/);
  assert.throws(() => parse("AAH="), /canonical/);
  assert.throws(() => parse("AAA=", 3073), MediaLimitError);
});

test("QR media deduplicates old and new payload fingerprints, rejects changed bytes and noncanonical padding", async (t) => {
  const { hash } = await import("../dist/store.js");
  const { parseUpload, MediaLimitError } = await import("../dist/media.js");
  const f = fixture(t),
    { account, socket } = await connected(f);
  const target = "15550000002",
    requestId = "test-media-legacy-id";
  const data = {
    text: "File",
    media: { base64: "YWJjZA==", kind: "document", mimeType: "text/plain" },
  };
  assert.equal(parseUpload(data.media, 4).bytes.toString(), "abcd");
  assert.throws(
    () => parseUpload({ ...data.media, base64: "YWJjZB==" }, 5),
    /canonical/,
  );
  assert.throws(
    () => parseUpload({ ...data.media, base64: "YWJjZGU=" }, 4),
    MediaLimitError,
  );
  assert.throws(
    () => parseUpload({ ...data.media, base64: "YWJjZGUm" }, 4),
    MediaLimitError,
  );
  const sent = await f.sessions.send(account.id, target, requestId, data);
  const op = f.store.get("outbox", account.id, requestId);
  assert.match(op.fingerprint, /^media2:/);
  assert.deepEqual(
    await f.sessions.send(account.id, target, requestId, data),
    sent,
  );
  op.fingerprint = hash(JSON.stringify({ target, content: data }));
  f.store.put("outbox", account.id, requestId, op);
  assert.deepEqual(
    await f.sessions.send(account.id, target, requestId, data),
    sent,
  );
  await assert.rejects(
    () =>
      f.sessions.send(account.id, target, requestId, {
        ...data,
        media: { ...data.media, base64: "YWJjYQ==" },
      }),
    /different/,
  );
  assert.equal(socket.sends.length, 1);
});
