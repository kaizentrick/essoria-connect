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
  async function read(options = {}) {
    const result = await tools.execute(
      "essoria_search",
      { target: "messages", query: "orden* pend", limit: 2, ...options },
      reader,
    );
    assert.ok(!result.isError, result.content[0].text);
    return textResult(result);
  }
  const ids = (page) => page.items.map((item) => item.id);

  add(a, "new", 400);
  for (let i = 0; i < 300; i++) add(a, "history" + i, 100);
  add(a, "hidden", 500, "protocolMessage");
  add(b, "private", 600);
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
});
