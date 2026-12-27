import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { join } from "node:path";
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

test("overlapping grants validate every epoch, including unlisted numbers and duplicate IDs", (t) => {
  const { store, access } = fixture(t),
    a = store.createAccount("A").id,
    b = store.createAccount("B").id,
    c = store.createAccount("C").id,
    both = access.issue(a, ["read"], 1, "Both", [a, b]),
    all = access.issue(a, ["read"], 1, "All", [a, b, c]),
    duplicate = access.issue(a, ["read"], 1, "Twice", [a, b, b]);
  const ids = () =>
    access
      .tokens([a, b])
      .map((g) => g.id)
      .sort();
  assert.deepEqual(ids(), [both.id, all.id, duplicate.id].sort());
  const record = store.get("access-key", "", duplicate.id);
  record.numbers[2].epoch++;
  store.put("access-key", "", duplicate.id, record, duplicate.expiresAt);
  assert.deepEqual(ids(), [both.id, all.id].sort());
  store.updateAccount(c, { epoch: 1 });
  assert.deepEqual(ids(), [both.id]);
  store.updateAccount(b, { epoch: 1 });
  assert.deepEqual(ids(), []);
});

test("a secondary number changing during a warm listing invalidates its grant", (t) => {
  const { store, dir, access } = fixture(t),
    a = store.createAccount("A").id,
    b = store.createAccount("B").id,
    key = access.issue(a, ["read"], 1, "Both", [a, b]),
    other = new DatabaseSync(join(dir, "whatsapp.sqlite"));
  t.after(() => other.close());
  const get = store.get.bind(store);
  for (const db of [store.db, other]) {
    store.updateAccount(b, { epoch: 0 });
    assert.equal(access.tokens([a, b]).length, 1);
    const read = t.mock.method(store, "get", (kind, scope, id) => {
      if (kind === "access-key" && id === key.id)
        db.prepare("UPDATE accounts SET epoch=1 WHERE id=?").run(b);
      return get(kind, scope, id);
    });
    assert.deepEqual(access.tokens([a, b]), []);
    read.mock.restore();
  }
});
