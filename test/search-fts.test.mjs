import assert from "node:assert/strict";
import test from "node:test";
import { fixture, textResult } from "./helpers.mjs";

test("prefix search handles late history, equal timestamps and private matches", async (t) => {
  const { store, tools, access } = fixture(t);
  if (!store.fullText) return t.skip("SQLite lacks FTS5");
  const a = store.createAccount("A").id;
  const b = store.createAccount("B").id;
  const reader = access.identify(access.issue(a, ["read"]).token);
  const phone = "15550000002@s.whatsapp.net";
  store.alias(a, phone, "77@lid");
  function add(account, id, timestamp, type = "conversation") {
    store.saveMessage(account, {
      id,
      chatId: phone,
      fromMe: false,
      timestamp,
      type,
      text: "Órdenes pendientes",
      status: "RECEIVED",
      raw: {},
    });
  }
  async function read(options = {}, principal = reader) {
    const result = await tools.execute(
      "essoria_search",
      { target: "messages", query: "orden* pend", limit: 2, ...options },
      principal,
    );
    assert.ok(!result.isError, result.content[0].text);
    return textResult(result);
  }
  const ids = (page) => page.items.map((item) => item.id);

  add(a, "new", 400);
  add(b, "recent", 300, "imageMessage");
  for (let i = 0; i < 300; i++) add(a, "history" + i, 100);
  add(a, "hidden", 500, "protocolMessage");
  add(b, "private", 600);
  add(store.createAccount("C").id, "excluded", 350);
  const both = access.identify(
    access.issue(a, ["read"], 30, "Both", [a, b]).token,
  );
  const filters = { before: 400000, fromMe: false };
  const multi = await read(filters, both);
  assert.deepEqual(ids(multi), ["recent", "history299"]);
  assert.deepEqual(
    ids(await read({ ...filters, cursor: multi.nextCursor }, both)),
    ["history298", "history297"],
  );
  assert.deepEqual(ids(await read({ media: "image" }, both)), ["recent"]);
  assert.deepEqual(ids(await read({ media: "image" })), []);
  const first = await read();
  assert.deepEqual(ids(first), ["new", "history299"]);
  assert.deepEqual(first.sources, [{ kind: "qr", account: a, chat: "77@lid" }]);
  assert.deepEqual(ids(await read({ cursor: first.nextCursor })), [
    "history298",
    "history297",
  ]);
  assert.deepEqual(ids(await read({ source: a, chat: phone })), ids(first));

  store.db.prepare("DELETE FROM messages WHERE id IN ('new','hidden')").run();
  const tied = await read();
  assert.deepEqual(ids(tied), ["history299", "history298"]);
  assert.deepEqual(ids(await read({ cursor: tied.nextCursor })), [
    "history297",
    "history296",
  ]);

  for (let i = 0; i < 300; i++) add(b, "private" + i, 600);
  assert.deepEqual(ids(await read()), ids(tied));

  // A full sample of newer hits must not hide older matches or late imports.
  for (let i = 0; i < 300; i++) add(a, "newer" + i, 101);
  add(a, "late", 100);
  assert.deepEqual(ids(await read({ before: 100000 })), []);
  const page = await read({ before: 100001 });
  assert.deepEqual(ids(page), ["late", "history299"]);
  assert.ok(page.nextCursor);
  add(a, "after-page", 100);
  add(a, "older", 99);
  const next = await read({ before: 100001, cursor: page.nextCursor });
  assert.deepEqual(ids(next), ["history298", "history297"]);
  assert.deepEqual(ids(await read({ before: 100000 })), ["older"]);
});
