import test from "node:test";
import assert from "node:assert/strict";
import { fixture } from "./meta-fixture.mjs";

test("idle catalog leaves other retention work enabled and due routes still expire", async (t) => {
  const { service } = await fixture(t);
  const { store, portal } = service,
    { db } = store,
    now = Date.now();
  t.mock.method(Date, "now", () => now);
  const add = db.prepare(
    "INSERT INTO meta_catalog SELECT ?,?,id,?,0,? FROM customers",
  );
  const sweep = (live) => {
    portal.meta.inbox.purge();
    assert.equal(
      db.prepare("SELECT count(*) n FROM meta_catalog").get().n,
      live,
    );
    assert.equal(
      db.prepare("SELECT 1 FROM meta_catalog WHERE expires<=?").get(now),
      undefined,
    );
  };

  for (let i = 0; i < 64; i++) add.run("a" + i, "live", now, now + 1);
  db.exec(`INSERT INTO meta_messages(id,customer,route,thread,stamp,outgoing,status,seen)
    SELECT 'old',id,'a','thread',1,0,'received',1 FROM customers`);
  store.put("meta-directory", "a", "old", {}, now);
  sweep(64);
  assert.equal(
    db.prepare("SELECT 1 FROM meta_messages WHERE id='old'").get(),
    undefined,
  );
  assert.equal(
    db
      .prepare("SELECT 1 FROM slots WHERE kind='meta-directory' AND id='old'")
      .get(),
    undefined,
  );

  add.run("a0", "due", now, now - 1);
  add.run("a9", "due", now, now);
  db.exec(`INSERT INTO meta_messages(id,customer,route,thread,stamp,outgoing,status,seen)
    SELECT 'expired',id,'a0','due',1,0,'received',1 FROM customers;
    INSERT INTO meta_messages(id,customer,route,thread,stamp,outgoing,status,seen)
    SELECT 'recent',id,'a9','due',${now},0,'received',1 FROM customers;
    INSERT INTO meta_imports VALUES ('expired'),('recent');`);
  db.exec("BEGIN");
  sweep(64);
  db.exec("ROLLBACK");
  assert.equal(db.prepare("SELECT COUNT(*) n FROM meta_catalog").get().n, 66);
  sweep(64);
  assert.deepEqual(
    db
      .prepare("SELECT id FROM meta_imports")
      .all()
      .map((r) => r.id),
    ["recent"],
  );
  for (let i = 0; i < 65; i++) add.run("a0", "bulk" + i, now, now);
  sweep(64);
  add.run("z", "due", now, now - 1);
  sweep(64);
  db.exec("DROP INDEX meta_catalog_expiry");
  add.run("a9", "due", now, now);
  sweep(64);
});
