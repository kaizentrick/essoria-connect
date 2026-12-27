import test from "node:test";
import assert from "node:assert/strict";
import { fixture, textResult } from "./helpers.mjs";

test("chat pages merge only authorized accounts before resolving names", async (t) => {
  const { store, access, tools } = fixture(t);
  const [a, b, hidden] = ["A", "B", "C"]
    .map((n) => store.createAccount(n).id)
    .sort();
  const p = access.identify(
    access.issue(a, ["read"], 30, "Agent", [b, a]).token,
  );
  store.saveChat(hidden, "other@lid", "Private", 20);
  store.saveChat(b, "latest@lid", "First", 15);
  for (const id of [b, a]) {
    store.saveContact(id, "1@lid", id === b ? "Second" : "First");
    for (const jid of ["3@lid", "2@lid", "1@lid"])
      store.saveChat(id, jid, null, 10);
  }
  store.saveChat(a, "old@lid", "Older", 1, 4);
  const items = [];
  let cursor;
  do {
    const page = textResult(
      await tools.execute(
        "essoria_search",
        { target: "chats", limit: 2, cursor },
        p,
      ),
    );
    assert.equal(page.items.length, 2);
    for (const item of page.items)
      items.push([page.sources[item.via].account, item.chat, item.name]);
    cursor = page.nextCursor;
  } while (cursor && items.length < 8);
  assert.equal(cursor, undefined);
  assert.deepEqual(items, [
    [b, "latest@lid", "First"],
    [a, "1@lid", "First"],
    [a, "2@lid", undefined],
    [a, "3@lid", undefined],
    [b, "1@lid", "Second"],
    [b, "2@lid", undefined],
    [b, "3@lid", undefined],
    [a, "old@lid", "Older"],
  ]);
  assert.deepEqual(
    store.searchChats([a, b, b], 3, 2),
    store.searchChats([a, b], 3, 2),
  );
  assert.equal(store.searchChats([a, b], 1, 0, "", true)[0].jid, "old@lid");
  assert.equal(store.searchChats([a, b], 1, 0, "older")[0].jid, "old@lid");
});

test("unread pages keep ties and late matches across authorized chats", (t) => {
  const { store } = fixture(t);
  const [a, b, other] = ["A", "B", "C"]
    .map((name) => store.createAccount(name).id)
    .sort();
  store.saveChat(other, "hidden@lid", "Private", 500, 1);
  for (const id of [a, b]) {
    for (let i = 0; i < 280; i++)
      store.saveChat(id, i + "@lid", null, 280 - i, i % 7 === 0 ? 2 : 0);
  }
  const page = () =>
    store
      .searchChats([b, a, b], 3, 1, "", true)
      .map((row) => [row.account, row.jid]);
  assert.deepEqual(page(), [
    [b, "0@lid"],
    [a, "7@lid"],
    [b, "7@lid"],
  ]);
  store.db
    .prepare("UPDATE chats SET unread=0 WHERE account=? AND ts>10")
    .run(a);
  assert.deepEqual(page(), [
    [b, "7@lid"],
    [b, "14@lid"],
    [b, "21@lid"],
  ]);
  assert.equal(store.searchChats([b, a], 50, 0, "", true).at(-2).account, a);
});
