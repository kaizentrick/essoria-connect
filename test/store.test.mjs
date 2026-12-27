import test from "node:test";
import assert from "node:assert/strict";
import { createDecipheriv } from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { Store } from "../dist/store.js";
import { loadConfig, initialize } from "../dist/config.js";
import { fixture, message } from "./helpers.mjs";
function storedJson(key, data, aad) {
  const reader = createDecipheriv("aes-256-gcm", key, data.subarray(0, 12));
  reader.setAAD(Buffer.from(aad));
  reader.setAuthTag(data.subarray(12, 28));
  return Buffer.concat([
    reader.update(data.subarray(28)),
    reader.final(),
  ]).toString();
}
test("private initialization is repeatable and validates deployment configuration", (t) => {
  const f = fixture(t);
  const before = readFileSync(join(f.dir, "master.key"));
  initialize(f.dir);
  assert.deepEqual(readFileSync(join(f.dir, "master.key")), before);
  assert.equal(statSync(join(f.dir, "admin.token")).mode & 0o077, 0);
  assert.throws(
    () =>
      loadConfig({ WA_DATA_DIR: f.dir, WA_PUBLIC_URL: "http://example.com" }),
    /HTTPS/,
  );
  assert.throws(
    () => loadConfig({ WA_DATA_DIR: f.dir, WA_MAX_MEDIA_BYTES: "999999999" }),
    /MiB/,
  );
});
test("encrypted auth is durable, preserves binary data and binds ciphertext to its account", (t) => {
  const f = fixture(t),
    a = f.store.createAccount("A"),
    b = f.store.createAccount("B");
  const value = {
    secret: "not-plaintext",
    buffer: Buffer.from([1, 2, 3]),
    array: new Uint8Array([4, 5]),
  };
  f.store.put("auth", a.id, "creds", value);
  const reopened = new Store(
    join(f.dir, "whatsapp.sqlite"),
    f.config.masterKey,
  );
  t.after(() => reopened.close());
  assert.deepEqual(reopened.get("auth", a.id, "creds").buffer, value.buffer);
  assert.deepEqual(
    reopened.get("auth", a.id, "creds").array,
    Buffer.from(value.array),
  );
  assert.equal(reopened.get("auth", b.id, "creds"), undefined);
  const row = f.store.db
    .prepare("SELECT data FROM slots WHERE account=? AND id='creds'")
    .get(a.id);
  assert(!Buffer.from(row.data).includes(Buffer.from(value.secret)));
  assert.deepEqual(
    JSON.parse(storedJson(f.config.masterKey, row.data, `auth:${a.id}:creds`)),
    { ...value, buffer: value.buffer.toJSON(), array: { __bytes: "BAU=" } },
  );
  f.store.db
    .prepare(
      "INSERT INTO slots SELECT kind,?,id,data,expires,updated FROM slots WHERE account=? AND id='creds'",
    )
    .run(b.id, a.id);
  assert.throws(() => f.store.get("auth", b.id, "creds"));
});
test("avatars and QR media round trip through both current and legacy byte readers", (t) => {
  const { store, config, sessions } = fixture(t);
  const bytes = Buffer.alloc(4098).fill(255, 1, 4097).subarray(1, 4097);
  const custom = Buffer.from([9]);
  custom.toJSON = () => ({ type: "Buffer", data: [7] });
  const media = {
    bytes,
    custom,
    nested: [Buffer.alloc(0), new Uint8Array(), Buffer.from([1, 2]).toJSON()],
    typed: Uint8Array.from([3, 4, 5]).subarray(1),
  };
  const expected = {
    bytes,
    custom: Buffer.from([7]),
    nested: [Buffer.alloc(0), Buffer.alloc(0), Buffer.from([1, 2])],
    typed: Buffer.from([4, 5]),
  };
  const legacyRead = (data, aad) => {
    assert.ok(data.length < 2 * bytes.length);
    return JSON.parse(storedJson(config.masterKey, data, aad), (_, v) =>
      v?.__bytes
        ? Buffer.from(v.__bytes, "base64")
        : v?.type === "Buffer" && Array.isArray(v.data)
          ? Buffer.from(v.data)
          : v,
    );
  };
  store.put("meta-avatar", "a", "current", media);
  const row = store.db
    .prepare("SELECT data FROM slots WHERE kind='meta-avatar'")
    .get();
  assert.deepEqual(legacyRead(row.data, "meta-avatar:a:current"), expected);
  assert.deepEqual(store.get("meta-avatar", "a", "current"), expected);
  const chat = "15550000002@s.whatsapp.net";
  sessions.ingest("a", {
    ...message("img", chat),
    message: { imageMessage: media },
  });
  const { raw } = store.db.prepare("SELECT raw FROM messages").get();
  assert.deepEqual(
    legacyRead(raw, `message:a:img:${chat}:0`).raw.message.imageMessage,
    expected,
  );
  assert.deepEqual(
    store.inboxMessages("a", chat, 1)[0].raw.message.imageMessage,
    expected,
  );
});
test("writer lease fences a second daemon and a previous owner after expiry", (t) => {
  const f = fixture(t),
    other = new Store(join(f.dir, "whatsapp.sqlite"), f.config.masterKey);
  t.after(() => other.close());
  assert.throws(() => other.acquireLease("second"), /Another service/);
  f.store.db.exec("UPDATE lease SET expires=0");
  other.acquireLease("second");
  assert.throws(() => f.store.assertLease(), /lost/);
  other.heartbeat();
});
test("contact pages keep unnamed entries, tied names and account boundaries through updates", (t) => {
  const { store } = fixture(t),
    a = store.createAccount("A").id,
    b = store.createAccount("B").id;
  for (const jid of ["z", "a"]) store.saveContact(a, jid, "Álvaro");
  store.saveContact(a, "unknown", null);
  store.saveContact(b, "private", null);
  const page = (offset) => store.contacts(a, "", 2, offset).map((c) => c.jid);
  assert.deepEqual(page(0), ["unknown", "a"]);
  assert.deepEqual(page(2), ["z"]);
  store.saveContact(a, "z", "Ana", "15550000123@s.whatsapp.net");
  store.saveContact(a, "z", "Ana");
  store.saveContact(a, "z", null, null, "local@lid");
  assert.deepEqual(page(0), ["unknown", "z"]);
  assert.equal(store.contacts(a, "local", 2, 0)[0].name, "Ana");
  assert.equal(store.contacts(a, "alvaro", 2, 0)[0].jid, "a");
  assert.equal(store.contacts(a, "+1 (555) 000-0123", 2, 0)[0].jid, "z");
});
test("PN/LID aliases merge late history without changing original message identity or crossing accounts", (t) => {
  const f = fixture(t),
    a = f.store.createAccount("A"),
    b = f.store.createAccount("B"),
    pn = "15550000002@s.whatsapp.net",
    lid = "opaque@lid";
  f.sessions.ingest(a.id, message("same-id", pn));
  f.sessions.ingest(b.id, message("same-id", pn, false, "Other account"));
  const key = { id: "same-id", remoteJid: pn, fromMe: true };
  f.store.receipt(a.id, key, "READ");
  f.store.receipt(a.id, { ...key, remoteJid: lid }, "DELIVERY_ACK");
  f.store.receipt(a.id, { ...key, remoteJid: "101@g.us" }, "SERVER_ACK");
  f.store.receipt(b.id, key, "DELIVERY_ACK");
  f.store.alias(a.id, pn, lid);
  const receipts = (id) =>
    f.store.receipts(id, key.id).map((r) => [r.chat, r.status]);
  assert.deepEqual(receipts(a.id), [
    ["101@g.us", "SERVER_ACK"],
    [lid, "READ"],
  ]);
  assert.deepEqual(receipts(b.id), [[pn, "DELIVERY_ACK"]]);
  f.sessions.ingest(a.id, {
    ...message("same-id", pn),
    key: { id: "same-id", remoteJid: pn, remoteJidAlt: lid, fromMe: false },
  });
  assert.equal(f.store.chats(a.id, 10, 0).length, 1);
  const rows = f.store.messages(a.id, { chat: lid, limit: 10, offset: 0 });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].chatId, pn);
  assert.equal(rows[0].remoteJidAlt, lid);
  assert.equal(
    f.store.messages(b.id, { chat: pn, limit: 10, offset: 0 })[0].text,
    "Other account",
  );
  assert.equal(
    f.store.messages(b.id, { chat: lid, limit: 10, offset: 0 }).length,
    0,
  );
  f.store.saveContact(a.id, pn, "50% _literal");
  assert.equal(f.store.contacts(a.id, "%", 10, 0).length, 1);
  assert.equal(f.store.contacts(a.id, "nomatch", 10, 0).length, 0);
});
test("chat pages preserve legacy phone and LID rows across filters and offsets", (t) => {
  const f = fixture(t),
    a = f.store.createAccount("A").id,
    b = f.store.createAccount("B").id,
    phone = "15550000002@s.whatsapp.net",
    lid = "1234@lid";
  for (const [id, jid, at] of [
    ["old", phone, 1],
    ["a", phone, 2],
    ["b", lid, 2],
    ["new", lid, 3],
  ])
    f.sessions.ingest(a, { ...message(id, jid, true), messageTimestamp: at });
  f.sessions.ingest(b, message("other", phone));
  // Simulate a mapping written before alias migrations moved existing messages.
  f.store.db.prepare("INSERT INTO aliases VALUES(?,?,?)").run(a, phone, lid);
  const page = { limit: 2, offset: 1 };
  assert.deepEqual(
    f.store.messages(a, { ...page, chat: phone }).map((m) => m.id),
    ["b", "a"],
  );
  assert.deepEqual(
    f.store
      .messages(a, { ...page, chat: lid, before: 3, fromMe: true })
      .map((m) => m.id),
    ["a", "old"],
  );
  assert.deepEqual(f.store.messages(b, { ...page, chat: lid, offset: 0 }), []);
});
test("legacy pages keep tied message identities in the original account order", (t) => {
  const f = fixture(t),
    account = f.store.createAccount("A").id,
    phone = "15550000002@s.whatsapp.net",
    lid = "1234@lid";
  for (const [jid, outgoing] of [
    [phone, true],
    [lid, false],
    [phone, false],
    [lid, true],
  ])
    f.sessions.ingest(account, message("same", jid, outgoing));
  f.store.db
    .prepare("INSERT INTO aliases VALUES(?,?,?)")
    .run(account, phone, lid);
  for (const filters of [{}, { id: "same" }, { fromMe: true }]) {
    const page = { ...filters, limit: 2, offset: 1 };
    const expected = f.store.messages(account, page);
    assert.deepEqual(
      f.store.messages(account, { ...page, chat: phone }),
      expected,
    );
    assert.deepEqual(
      f.store.messages(account, { ...page, chat: lid }),
      expected,
    );
  }
});
test("receipts are monotonic, survive arriving first, and target outgoing identity and group participant", (t) => {
  const f = fixture(t),
    a = f.store.createAccount("A"),
    chat = "15550000002@s.whatsapp.net",
    key = { id: "id", remoteJid: chat, fromMe: true };
  assert.throws(
    () =>
      f.store.transaction(() => {
        f.store.receipt(a.id, key, "PLAYED");
        f.store.alias(a.id, chat, "1234@lid");
        assert.equal(f.store.canonical(a.id, chat), "1234@lid");
        throw new Error("Rollback");
      }),
    /Rollback/,
  );
  assert.equal(f.store.canonical(a.id, chat), chat);
  f.store.receipt(a.id, key, "READ");
  f.sessions.ingest(a.id, message("id", chat, true));
  f.sessions.ingest(a.id, message("id", chat, false));
  f.sessions.ingest(a.id, message("id", "15550000003@s.whatsapp.net", true));
  f.store.receipt(a.id, key, "SERVER_ACK");
  const rows = f.store.messages(a.id, { chat, id: "id", limit: 10, offset: 0 });
  assert.equal(rows.find((m) => m.fromMe).status, "READ");
  assert.equal(rows.find((m) => !m.fromMe).status, "RECEIVED");
  assert.equal(f.store.receipt(a.id, key, "PLAYED"), true);
  assert.equal(f.store.receipt(a.id, key, "PLAYED"), false);
  assert.equal(
    f.store.messages(a.id, {
      chat: "15550000003@s.whatsapp.net",
      limit: 1,
      offset: 0,
    })[0].status,
    "PENDING",
  );
  const group = "120000000000@g.us";
  f.sessions.ingest(a.id, message("group-id", group, true));
  f.store.receipt(
    a.id,
    { id: "group-id", remoteJid: group },
    "READ",
    "participant@lid",
  );
  assert.equal(
    f.store.messages(a.id, { id: "group-id", limit: 1, offset: 0 })[0].status,
    "PENDING",
  );
  assert.equal(
    f.store.receipts(a.id, "group-id")[0].participant,
    "participant@lid",
  );
});

test("grant lookup follows a changed primary, rollback and revocation without crossing accounts", (t) => {
  const f = fixture(t),
    a = f.store.createAccount("One"),
    b = f.store.createAccount("Two");
  const g = f.access.issue(a.id, ["read"], 1, "Test", [a.id, b.id]);
  assert.equal(f.access.tokens(a.id).length, 1);
  assert.equal(f.access.tokens(b.id).length, 0);
  assert.throws(
    () =>
      f.store.transaction(() => {
        f.access.removeNumber(a.id);
        assert.equal(f.access.tokens(a.id).length, 0);
        assert.equal(f.access.tokens(b.id).length, 1);
        throw new Error("Rollback");
      }),
    /Rollback/,
  );
  assert.equal(f.access.tokens(a.id).length, 1);
  assert.equal(f.access.tokens(b.id).length, 0);
  f.access.removeNumber(a.id);
  assert.equal(f.access.tokens(a.id).length, 0);
  assert.deepEqual(f.access.tokens(b.id)[0].numberIds, [b.id]);
  f.access.revoke(g.id);
  assert.equal(f.access.tokens(b.id).length, 0);
});

test("history counts track account changes, rolled-back merges and external commits", (t) => {
  const f = fixture(t),
    { store } = f,
    a = store.createAccount("A").id,
    b = store.createAccount("B").id,
    phone = "15550000002@s.whatsapp.net",
    lid = "opaque@lid",
    other = new Store(join(f.dir, "whatsapp.sqlite"), f.config.masterKey);
  t.after(() => other.close());
  for (const peer of [phone, lid])
    f.sessions.ingest(a, { ...message("same", peer), messageTimestamp: 20 });
  const original = { chats: 2, messages: 2, oldest: 20, newest: 20 };
  assert.deepEqual(store.historyCounts(a), original);
  assert.throws(
    () =>
      store.transaction(() => {
        store.alias(a, phone, lid);
        assert.deepEqual(store.historyCounts(a), {
          ...original,
          chats: 1,
          messages: 1,
        });
        throw Error("rollback");
      }),
    /rollback/,
  );
  assert.deepEqual(store.historyCounts(a), original);
  store.db.prepare("UPDATE messages SET ts=5 WHERE chat=?").run(phone);
  assert.deepEqual(store.historyCounts(a), { ...original, oldest: 5 });
  store.saveChat(b, phone, null);
  assert.equal(store.historyCounts(b).chats, 1);
  store.db.prepare("UPDATE messages SET account=? WHERE chat=?").run(b, phone);
  assert.equal(store.historyCounts(a).oldest, 20);
  assert.equal(store.historyCounts(b).newest, 5);
  other.db.prepare("DELETE FROM messages WHERE account=?").run(b);
  assert.deepEqual(store.historyCounts(b), {
    chats: 1,
    messages: 0,
    oldest: null,
    newest: null,
  });
});

test("live replay refreshes content without notifying again or rebuilding history totals", (t) => {
  const { store, sessions } = fixture(t),
    a = store.createAccount("A").id,
    phone = "15550000002@s.whatsapp.net",
    chat = "77@lid",
    changes = store.db.prepare("SELECT total_changes() AS n");
  store.alias(a, phone, chat);
  sessions.onIncoming = t.mock.fn();
  sessions.ingest(a, message("m", phone), true);
  const before = store.historyCounts(a);
  sessions.ingest(
    a,
    {
      ...message("m", chat),
      messageTimestamp: 2000,
      message: { imageMessage: { caption: "Updated" } },
    },
    true,
  );
  const written = changes.get().n;
  assert.deepEqual(store.historyCounts(a), before);
  assert.equal(changes.get().n, written);
  assert.equal(sessions.onIncoming.mock.callCount(), 1);
  const [updated] = store.messages(a, { chat, limit: 1, offset: 0 });
  assert.equal(updated.type, "imageMessage");
  assert.equal(updated.text, "Updated");
  assert.equal(
    store.db.prepare("SELECT ts FROM chats WHERE jid=?").get(chat).ts,
    2000,
  );
  if (store.fullText)
    assert.ok(
      store.db
        .prepare("SELECT 1 FROM qr_text WHERE qr_text MATCH 'Updated'")
        .get(),
    );
});

test("live history counts follow late arrivals, replay and explicit replacements", (t) => {
  const { store, sessions } = fixture(t),
    a = store.createAccount("A").id,
    b = store.createAccount("B").id,
    chat = "15550000002@s.whatsapp.net",
    counts = () => store.historyCounts(a);
  store.saveChat(a, chat, null);
  assert.equal(counts().messages, 0);
  const push = (id, timestamp) =>
    sessions.ingest(a, { ...message(id, chat), messageTimestamp: timestamp });
  push("zero", 0);
  assert.deepEqual(counts(), {
    chats: 1,
    messages: 1,
    oldest: null,
    newest: null,
  });
  push("next", 50);
  push("late", 10);
  push("next", 500);
  assert.deepEqual(counts(), { chats: 1, messages: 3, oldest: 10, newest: 50 });
  const replace = store.db.prepare(
    "INSERT OR REPLACE INTO messages(rowid,account,id,chat,from_me,ts) VALUES(?,?,?,?,0,?)",
  );
  replace.run(99, a, "late", chat, null);
  assert.deepEqual(counts(), { chats: 1, messages: 3, oldest: 50, newest: 50 });
  assert.equal(store.historyCounts(b).messages, 0);
  replace.run(99, b, "moved", chat, 40);
  assert.equal(counts().messages, 2);
  assert.deepEqual(store.historyCounts(b), {
    chats: 0,
    messages: 1,
    oldest: 40,
    newest: 40,
  });
});

test("history counts invalidate both sides of a direct key replacement", (t) => {
  const { store } = fixture(t);
  store.db.exec(`
    INSERT INTO chats(rowid,account,jid) VALUES(7,'one','chat');
    INSERT INTO messages(account,id,chat,from_me) VALUES('one','m1','chat',0),('one','m2','chat',0);`);
  assert.equal(store.historyCounts("one").messages, 2);
  assert.equal(store.historyCounts("two").chats, 0);
  store.db.exec(
    "INSERT OR REPLACE INTO chats(rowid,account,jid) VALUES(7,'two','chat')",
  );
  assert.equal(store.historyCounts("one").chats, 0);
  assert.equal(store.historyCounts("two").chats, 1);
  store.db.exec("UPDATE OR REPLACE messages SET id='m2' WHERE id='m1'");
  assert.equal(store.historyCounts("one").messages, 1);
});

test("new chats keep live totals accurate across batches, replacements and external writes", (t) => {
  const f = fixture(t),
    { store, sessions } = f,
    a = store.createAccount("A").id,
    other = new Store(join(f.dir, "whatsapp.sqlite"), f.config.masterKey);
  t.after(() => other.close());
  assert.equal(store.historyCounts(a).chats, 0);
  store.transaction(() => {
    for (const n of [3, 1, 2])
      sessions.ingest(a, {
        ...message(String(n), n + "@lid"),
        messageTimestamp: n,
      });
    store.db
      .prepare("INSERT OR REPLACE INTO chats(account,jid) VALUES(?,?)")
      .run(a, "1@lid");
  });
  assert.deepEqual(store.historyCounts(a), {
    chats: 3,
    messages: 3,
    oldest: 1,
    newest: 3,
  });
  store.saveChat(a, "4@lid", null);
  other.db.prepare("DELETE FROM messages WHERE account=? AND ts=3").run(a);
  assert.deepEqual(store.historyCounts(a), {
    chats: 4,
    messages: 2,
    oldest: 1,
    newest: 2,
  });
});
