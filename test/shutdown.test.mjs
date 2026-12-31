import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { setImmediate as turn } from "node:timers/promises";
import { makeEventBuffer } from "@whiskeysockets/baileys";
import pino from "pino";
import { initialize, loadConfig } from "../dist/config.js";
import { Service } from "../dist/service.js";
import { connected, fakeDriver, message } from "./helpers.mjs";

function installation(t) {
  const dir = mkdtempSync(join(tmpdir(), "essoria-shutdown-"));
  initialize(dir);
  const config = loadConfig({
    WA_DATA_DIR: dir,
    WA_PORT: "0",
    WA_AUTO_START: "true",
  });
  let service;
  t.after(async () => {
    if (service?.store.db.isOpen) await service.close();
    rmSync(dir, { recursive: true, force: true });
  });
  return async () => {
    const fake = fakeDriver();
    service = new Service(config, fake.factory, {
      signupOpen: false,
      commercialReady: false,
    });
    await service.start();
    return { service, fake, sessions: service.sessions, store: service.store };
  };
}

test("closing mid-import persists every accepted event and resumes the same three devices exactly once", async (t) => {
  const start = installation(t);
  const first = await start();
  const phones = [],
    work = [],
    notifications = [];
  const receive = (id, m) => notifications.push([id, m.id]);
  first.sessions.onIncoming = receive;
  for (let i = 0; i < 3; i++) {
    const phone = await connected(first, "line" + i, "1555000000" + (i + 1));
    await phone.socket.options.auth.keys.set({
      session: { marker: Buffer.from([i]) },
    });
    phones.push(phone);
  }
  const live = {
    "messages.upsert": {
      type: "notify",
      messages: [message("new"), message("new")],
    },
  };
  for (const { account, socket } of phones) {
    const messages = Array.from({ length: 128 }, (_, i) =>
      message("past" + i, undefined, i === 0, account.name),
    );
    work.push(
      socket.emit({ "messaging-history.set": { messages, progress: 100 } }),
      socket.emit(live),
      socket.emit({
        "creds.update": { me: { id: socket.self } },
        "message-receipt.update": [
          { key: messages[0].key, receipt: { readTimestamp: 1000 } },
        ],
      }),
    );
  }
  // Stop after a committed chunk, while all three phones still have work.
  const count = first.store.db.prepare("SELECT count(*) AS n FROM messages");
  for (let i = 0; i < 20 && !count.get().n; i++) await turn();
  assert.ok(count.get().n > 0 && count.get().n < 384);
  await first.service.close();
  await Promise.all(work);
  assert.ok(phones.every(({ socket }) => socket.closed && !socket.loggedOut));

  const next = await start();
  next.sessions.onIncoming = receive;
  assert.equal(next.fake.sockets.length, 3);
  for (const [i, { account, socket }] of phones.entries()) {
    const { id } = account;
    const resumed = next.fake.sockets[i];
    const rows = next.store.db
      .prepare("SELECT id, text FROM messages WHERE account=? ORDER BY rowid")
      .all(id);
    assert.equal(rows.length, 129);
    assert.deepEqual(
      rows.slice(0, 128).map((r) => [r.id, r.text]),
      Array.from({ length: 128 }, (_, j) => ["past" + j, account.name]),
    );
    assert.equal(rows.at(-1).id, "new");
    assert.equal(next.store.receipts(id, "past0")[0].status, "READ");
    assert.equal(next.store.account(id).syncStatus, "latest_batch_received");
    assert.equal(resumed.options.auth.creds.me.id, socket.self);
    const keys = await resumed.options.auth.keys.get("session", ["marker"]);
    assert.deepEqual(keys.marker, Buffer.from([i]));
    resumed.self = socket.self;
    await resumed.emit({ "connection.update": { connection: "open" } });
    assert.equal(next.store.account(id).epoch, account.epoch);
    assert.equal(next.store.account(id).autoStart, true);
    assert.equal(next.sessions.hasLinkedSession(id), true);
    await resumed.emit(live);
    await socket.emit({
      "messages.upsert": { type: "notify", messages: [message("stale")] },
    });
    assert.equal(next.store.historyCounts(id).messages, 129);
  }
  assert.deepEqual(
    notifications.sort(),
    phones.map((p) => [p.account.id, "new"]).sort(),
  );
});

test("a slow send keeps its socket and writer until queued work finishes, even on a repeated stop", async (t) => {
  t.mock.timers.enable({ apis: ["Date", "setInterval"], now: Date.now() });
  const start = installation(t);
  const first = await start();
  const {
    account: { id },
    socket,
  } = await connected(first);
  const started = Promise.withResolvers(),
    release = Promise.withResolvers();
  const send = socket.socket.send;
  socket.socket.send = async (...args) => {
    started.resolve();
    await release.promise;
    assert.equal(socket.closed, false);
    return send(...args);
  };
  const submit = (s, key) =>
    s.sessions.send(id, "15550000099", key, { text: key });
  const inFlight = submit(first, "in-flight");
  await started.promise;
  const queued = submit(first, "queued");
  const done = Promise.all([inFlight, queued]);
  const stop = first.service.close();
  let finished = false;
  const repeat = first.service.close().then(() => {
    finished = true;
  });
  try {
    await turn();
    assert.equal(finished, false);
    assert.equal(socket.closed, false);
    await assert.rejects(submit(first, "too-late"), { code: "RECONNECTING" });
    assert.equal(first.store.get("outbox", id, "too-late"), undefined);
    await assert.rejects(first.sessions.start(id), /shutting down/);
    await socket.emit({
      "messages.upsert": { type: "notify", messages: [message("during-send")] },
    });
    // Simulate a minute of work, longer than both the lease and the old stop timeout.
    for (let i = 0; i < 12; i++) {
      t.mock.timers.tick(5000);
      first.store.assertLease();
    }
  } finally {
    release.resolve();
    await Promise.allSettled([stop, repeat, done]);
  }
  const results = await done;
  await Promise.all([stop, repeat]);
  assert.equal(socket.sends.length, 2);
  assert.ok(socket.closed && !socket.loggedOut);
  const next = await start();
  const result = await Promise.all([
    submit(next, "in-flight"),
    submit(next, "queued"),
  ]);
  assert.deepEqual(result, results);
  assert.equal(next.fake.sockets[0].sends.length, 0);
  assert.equal(next.store.historyCounts(id).messages, 3);
});

test("shutdown flushes buffered Baileys messages before ignoring callbacks from transport teardown", async (t) => {
  const start = installation(t);
  const first = await start();
  const {
    account: { id },
    socket,
  } = await connected(first);
  const buffer = makeEventBuffer(pino({ level: "silent" }));
  t.after(() => buffer.destroy());
  buffer.process(socket.emit);
  buffer.buffer();
  buffer.emit("messages.upsert", {
    type: "notify",
    messages: [message("buffered")],
  });
  assert.equal(first.store.historyCounts(id).messages, 0);
  socket.socket.flush = () => buffer.flush();
  socket.socket.close = () =>
    socket.emit({
      "connection.update": {
        connection: "close",
        lastDisconnect: { error: { output: { statusCode: 401 } } },
      },
      "messages.upsert": { type: "notify", messages: [message("after-close")] },
    });
  await first.service.close();
  const next = await start();
  assert.equal(next.fake.sockets.length, 1);
  assert.deepEqual(
    next.store.messages(id, { limit: 10, offset: 0 }).map((m) => m.id),
    ["buffered"],
  );
});

test("an ambiguous send at shutdown is never submitted again after restart", async (t) => {
  const start = installation(t);
  const first = await start();
  const {
    account: { id },
    socket,
  } = await connected(first);
  socket.sendError = new Error("lost after submission");
  const submit = (s) =>
    s.sessions.send(id, "15550000099", "uncertain-request", { text: "test" });
  const attempt = assert.rejects(submit(first), /unknown/);
  await Promise.all([first.service.close(), attempt]);
  assert.equal(socket.sends.length, 1);
  const next = await start();
  await assert.rejects(submit(next), /unknown/);
  assert.equal(next.fake.sockets[0].sends.length, 0);
});

test("stop during startup drains the opening socket and respects a provider logout already received", async (t) => {
  const start = installation(t);
  const first = await start();
  const old = await connected(first, "revoked");
  const line = first.store.createAccount("starting");
  const starting = assert.rejects(
    first.sessions.start(line.id),
    /shutting down/,
  );
  const opening = first.fake.sockets.at(-1);
  opening.self = "15550000003:2@s.whatsapp.net";
  const pending = opening.emit({
    "creds.update": { me: { id: opening.self } },
    "messages.upsert": { type: "notify", messages: [message("first")] },
  });
  const revoked = old.socket.emit({
    "connection.update": {
      connection: "close",
      lastDisconnect: { error: { output: { statusCode: 401 } } },
    },
  });
  await Promise.all([first.service.close(), starting, pending, revoked]);
  assert.ok(opening.closed && !opening.loggedOut);
  const next = await start();
  assert.equal(next.store.account(old.account.id).state, "logged_out");
  assert.equal(next.store.account(old.account.id).autoStart, false);
  assert.equal(next.fake.sockets.length, 1);
  assert.equal(next.fake.sockets[0].options.auth.creds.me.id, opening.self);
  assert.equal(next.store.historyCounts(line.id).messages, 1);
});

test("a failed commit makes shutdown fail even if later events and other phones succeed", async (t) => {
  const start = installation(t);
  const first = await start();
  const a = await connected(first, "first"),
    b = await connected(first, "second", "15550000003");
  first.store.db.exec(
    "CREATE TRIGGER fail_one BEFORE INSERT ON messages WHEN new.id = 'bad' BEGIN SELECT RAISE(ABORT, 'failed commit'); END",
  );
  const incoming = (line, id) =>
    line.socket.emit({
      "messages.upsert": { type: "notify", messages: [message(id)] },
    });
  const work = [incoming(a, "bad"), incoming(a, "good"), incoming(b, "other")];
  await assert.rejects(first.service.close(), /Failed to drain/);
  await Promise.all(work);
  assert.ok(!first.store.db.isOpen && a.socket.closed && b.socket.closed);
  const next = await start();
  assert.equal(next.store.historyCounts(a.account.id).messages, 1);
  assert.equal(next.store.historyCounts(b.account.id).messages, 1);
});
