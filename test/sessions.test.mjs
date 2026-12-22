import test from "node:test";
import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import { DisconnectReason } from "../dist/driver.js";
import { fixture, connected, message } from "./helpers.mjs";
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
    /limit/,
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
