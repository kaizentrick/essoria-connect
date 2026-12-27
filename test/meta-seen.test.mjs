import assert from "node:assert/strict";
import test from "node:test";
import { Meta } from "../dist/meta.js";
import { fixture } from "./meta-fixture.mjs";

test("mark seen updates only unread rows in the bound thread through the cutoff", async (t) => {
  const f = await fixture(t);
  const {
    channels: [page, other],
  } = await f.connect();
  const db = f.service.store.db;
  const { id } = db.prepare("SELECT id FROM customers").get();
  const inbox = f.service.portal.meta.inbox;
  const at = Date.now() - 1000;
  const add = db.prepare(
    "INSERT INTO meta_messages VALUES(?,?,?,?,?,0,NULL,'received',?)",
  );
  add.run("first", id, page.key, "thread", at, 0);
  add.run("tie", id, page.key, "thread", at, 0);
  add.run("already", id, page.key, "thread", at, 1);
  add.run("later", id, page.key, "thread", at + 1, 0);
  add.run("future", id, page.key, "thread", at + 60000, 0);
  add.run("other", id, other.key, "thread", at, 0);
  add.run("another", id, page.key, "another", at, 0);
  db.exec(`CREATE TEMP TRIGGER no_rewrite BEFORE UPDATE OF seen ON meta_messages WHEN OLD.seen=1
    BEGIN SELECT RAISE(ABORT,'already read'); END;`);
  assert.throws(() => inbox.seen("wrong", page.key, "thread", at));
  const read = () =>
    db
      .prepare("SELECT id FROM meta_messages WHERE seen=1 ORDER BY id")
      .all()
      .map((row) => row.id);
  inbox.seen(id, page.key, "thread", at);
  inbox.seen(id, page.key, "thread", at);
  assert.deepEqual(read(), ["already", "first", "tie"]);
  inbox.seen(id, page.key, "thread", at + 60000);
  assert.deepEqual(read(), ["already", "first", "later", "tie"]);
});

test("mark seen still works when SQLite defers the unread index until reopen", async (t) => {
  const f = await fixture(t);
  const {
    channels: [page],
  } = await f.connect();
  const { portal, store } = f.service;
  const db = store.db;
  const open = () => new Meta(portal, portal.options.meta, () => {}).stop();
  const indexed = () =>
    db.prepare("SELECT 1 FROM sqlite_master WHERE name='meta_unseen'").get();
  const { id } = db.prepare("SELECT id FROM customers").get();
  db.prepare(
    "INSERT INTO meta_messages VALUES('msg',?,?,'thread',?,0,NULL,'received',0)",
  ).run(id, page.key, Date.now());
  db.exec("DROP INDEX meta_unseen; VACUUM");
  const pages = db.prepare("PRAGMA page_count").get().page_count;
  db.exec(`PRAGMA max_page_count=${pages}`);
  const warn = t.mock.method(console, "warn", () => {});
  store.transaction(open);
  assert.equal(warn.mock.callCount(), 0);
  open();
  assert.equal(warn.mock.callCount(), 1);
  assert.ok(!indexed());
  portal.meta.inbox.seen(id, page.key, "thread", Date.now());
  assert.equal(
    db.prepare("SELECT seen FROM meta_messages WHERE id='msg'").get().seen,
    1,
  );
  db.exec(`PRAGMA max_page_count=${pages + 100}`);
  open();
  assert.ok(indexed());
});
