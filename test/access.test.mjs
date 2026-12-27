import test from "node:test";
import assert from "node:assert/strict";
import { fixture } from "./helpers.mjs";

test("batched agent listing preserves number order and rechecks pending, expired and invalid grants", (t) => {
  const { store, access } = fixture(t),
    a = store.createAccount("A").id,
    b = store.createAccount("B").id,
    other = store.createAccount("Other").id,
    first = access.issue(a, ["read"], 1, "Together", [a, b]),
    second = access.issue(b, ["read", "send"]);
  access.issue(other, ["read"]);
  access.issue(a, ["read"], 0, "Pending", [a], true);
  const ids = () => access.tokens([b, a]).map((g) => g.id);
  assert.deepEqual(ids(), [second.id, first.id]);
  assert.deepEqual(access.tokens([a, b]), [
    ...access.tokens(a),
    ...access.tokens(b),
  ]);
  store.db
    .prepare("UPDATE slots SET expires=1 WHERE kind='access-key' AND id=?")
    .run(second.id);
  assert.deepEqual(ids(), [first.id]);
  store.updateAccount(b, { epoch: 1 });
  assert.deepEqual(ids(), []);
  const fresh = access.issue(b, ["read"]);
  assert.deepEqual(ids(), [fresh.id]);
  access.revoke(fresh.id);
  assert.deepEqual(ids(), []);
});
