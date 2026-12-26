import test from "node:test";
import assert from "node:assert/strict";
import { Wake } from "../dist/wake.js";
import { fixture } from "./helpers.mjs";

test("wake narrows grant reads while respecting moves, rollback, epochs and revocation", async (t) => {
  const { store, access } = fixture(t),
    a = store.createAccount("A"),
    b = store.createAccount("B"),
    c = store.createAccount("C"),
    { id } = access.issue(a.id, ["read"], 1, "Team", [a.id, b.id]),
    other = access.issue(c.id, ["read"]),
    sent = [],
    wake = new Wake(store, async (_, event) => sent.push(event.messageId));
  for (const key of [id, other.id])
    wake.configure(key, {
      mode: "all",
      contacts: [],
      url: "https://agent.example.test",
    });
  const enqueue = (account, name) =>
    wake.enqueue(account.id, { id: name, chatId: "peer@lid" }, false);
  enqueue(a, "first");
  const read = t.mock.method(store, "get");
  enqueue(b, "second");
  assert.deepEqual(
    read.mock.calls
      .filter((c) => c.arguments[0] === "access-key")
      .map((c) => c.arguments[2]),
    [id],
  );
  await wake.drain();
  assert.deepEqual(sent, ["first", "second"]);
  assert.throws(
    () =>
      store.transaction(() => {
        access.removeNumber(a.id);
        enqueue(b, "rolled back");
        throw new Error("rollback");
      }),
    /rollback/,
  );
  enqueue(a, "restored");
  await wake.drain();
  enqueue(a, "epoch changed before delivery");
  store.updateAccount(b.id, { epoch: 1 });
  enqueue(a, "invalid team");
  assert.equal(
    store.db.prepare("SELECT count(*) AS n FROM wake_queue").get().n,
    1,
  );
  await wake.drain();
  const replacement = store.get("access-key", "", other.id);
  store.put("access-key", "", id, replacement);
  access.revoke(other.id);
  enqueue(a, "removed");
  enqueue(c, "moved");
  await wake.drain();
  enqueue(c, "revoked before delivery");
  access.revoke(id);
  await wake.drain();
  assert.deepEqual(sent, ["first", "second", "restored", "moved"]);
});
