import assert from "node:assert/strict";
import test from "node:test";
import { fixture } from "./helpers.mjs";

test("a partial QR sync keeps the same thread identities and filters as a full inbox", (t) => {
  const { store } = fixture(t);
  const a = store.createAccount("partial").id,
    b = store.createAccount("other").id;
  const list = (limit = 51, offset = 0, q = "", unread = false) =>
    store.searchChats([a], limit, offset, q, unread, true);
  const save = (account, id, chatId, type = "conversation") =>
    store.saveMessage(account, {
      id,
      chatId,
      fromMe: false,
      timestamp: 100,
      type,
      text: "preview",
      status: "RECEIVED",
      raw: {},
    });
  store.transaction(() => {
    for (let i = 0; i < 800; i++) store.saveChat(a, `${i}@lid`, null, 200);
  });
  save(b, "private", "42@lid");
  assert.deepEqual(list(), []);
  const group = "1200@g.us",
    peer = "12@lid";
  store.saveChat(a, group, "Family", 200);
  store.saveChat(a, peer, null, 200, 2);
  store.saveContact(a, "15550123456@s.whatsapp.net", "López", null, peer);
  save(a, "one", group);
  save(a, "two", group);
  save(a, "three", peer);
  save(a, "status", "status@broadcast");
  for (const [i, type] of [
    "protocolMessage",
    "senderKeyDistributionMessage",
    "unknown",
    "messageContextInfo",
  ].entries())
    save(a, "skip" + i, `${i}@lid`, type);
  const initial = list();
  assert.deepEqual(
    initial.map((c) => c.jid),
    [group, peer],
  );
  for (const c of initial)
    assert.equal(
      store.db
        .prepare("SELECT rowid FROM chats WHERE account=? AND jid=?")
        .get(a, c.jid).rowid,
      c.rid,
    );
  assert.deepEqual(list(1, 1), initial.slice(1));
  assert.deepEqual(list(51, 0, "Lopez"), initial.slice(1));
  assert.deepEqual(list(51, 0, "", true), initial.slice(1));
  // A new thread added during a partial sync must disappear on rollback.
  store.transaction(() => {
    for (let i = 8; i < 50; i++) save(a, "later" + i, group);
  });
  assert.deepEqual(list(), initial);
  assert.throws(
    () =>
      store.transaction(() => {
        save(a, "new", "42@lid");
        assert.deepEqual(
          list().map((c) => c.jid),
          [group, peer, "42@lid"],
        );
        throw new Error("interrupted");
      }),
    /interrupted/,
  );
  assert.deepEqual(list(), initial);
});

test("long QR histories preserve the page boundary between 50 and 51 distinct threads", (t) => {
  const { store } = fixture(t);
  const account = store.createAccount("partial").id;
  const thread = (i) => `${i}@lid`;
  const list = (offset = 0) =>
    store.searchChats([account], 51, offset, "", false, true);
  const add = (i, id) =>
    store.saveMessage(account, {
      id,
      chatId: thread(i),
      fromMe: false,
      timestamp: 100,
      type: "conversation",
      text: "preview",
      status: "RECEIVED",
      raw: {},
    });
  store.transaction(() => {
    for (let i = 1; i <= 800; i++)
      store.saveChat(account, thread(i), null, 200);
    for (let i = 1; i <= 50; i++) add(i, "first" + i);
    for (let i = 0; i < 200; i++) add(1, "older" + i);
  });
  const first = list();
  assert.deepEqual(
    first.map((c) => c.jid),
    Array.from({ length: 50 }, (_, i) => thread(i + 1)).sort(),
  );
  assert.deepEqual(list(37), first.slice(37));
  add(99, "another");
  const next = list();
  assert.equal(next.length, 51);
  assert.deepEqual(
    next.filter((c) => c.jid !== thread(99)),
    first,
  );
  assert.equal(next[50].jid, thread(9));
  assert.deepEqual(list(50), next.slice(50));

  // Newer chat metadata arrives before its messages during a partial sync.
  store.transaction(() => {
    for (let i = 801; i <= 9000; i++)
      store.saveChat(account, thread(i), null, 300);
  });
  assert.deepEqual(list(), next);
  assert.deepEqual(list(50), next.slice(50));
  store.transaction(() => {
    for (let i = 51; i <= 512; i++) {
      if (i !== 99) add(i, "more" + i);
    }
  });
  const tail = list(500);
  assert.equal(tail.length, 12);
  add(513, "boundary");
  assert.deepEqual(list(501), tail);
  add(9000, "recent");
  assert.equal(list()[0].jid, thread(9000));
  assert.deepEqual(list(502), tail);
});
