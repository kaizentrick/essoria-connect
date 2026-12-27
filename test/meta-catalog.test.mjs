import test from "node:test";
import assert from "node:assert/strict";
import { fixture } from "./meta-fixture.mjs";
import { MetaSync } from "../dist/meta-sync.js";

test("catalog summaries stay current while indexing is deferred and after recovery", async (t) => {
  const f = await fixture(t);
  const [channel, other] = (await f.connect()).channels;
  const { store, portal } = f.service,
    { db } = store,
    { inbox, graph, sync } = portal.meta;
  sync.stop();
  const open = (provider) =>
      new MetaSync(store, inbox, provider, portal.connections, () => true),
    indexed = () =>
      db
        .prepare("SELECT 1 FROM sqlite_master WHERE name='meta_catalog_expiry'")
        .get(),
    now = Date.now();
  t.mock.method(Date, "now", () => now);
  const add = db.prepare(
    "INSERT INTO meta_catalog SELECT ?,?,id,?,0,? FROM customers",
  );
  add.run(channel.key, "active", now, now + 1);
  add.run(channel.key, "expired", now, now);
  add.run(other.key, "active", now, now + 1);
  assert.ok(indexed());
  db.exec("DROP INDEX meta_catalog_expiry; VACUUM");
  open(undefined);
  store.transaction(() => open(graph));
  assert.ok(!indexed());

  const pages = db.prepare("PRAGMA page_count").get().page_count,
    warning = t.mock.method(console, "warn", () => {});
  db.exec(`PRAGMA max_page_count=${pages}`);
  const fallback = open(graph);
  assert.equal(warning.mock.callCount(), 1);
  assert.ok(!indexed());
  assert.equal(fallback.summary(channel.key, channel.kind).chats, 1);
  db.exec(`PRAGMA max_page_count=${pages + 100}`);
  const recovered = open(graph);
  assert.ok(indexed());
  const count = (c) => recovered.summary(c.key, c.kind).chats;
  assert.equal(count(channel), 1);
  db.exec("BEGIN");
  db.prepare("DELETE FROM meta_catalog WHERE route=?").run(channel.key);
  assert.equal(count(channel), 0);
  assert.equal(count(other), 1);
  db.exec("ROLLBACK");
  assert.equal(count(channel), 1);
});
