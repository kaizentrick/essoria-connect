import assert from "node:assert/strict";
import test from "node:test";
import { Outbox } from "../dist/mail.js";
import { Store } from "../dist/store.js";

test("mail keeps exactly seven days even when disk space defers indexing", async (t) => {
  const store = new Store(":memory:", Buffer.alloc(32));
  t.after(() => store.close());
  const { db } = store;
  const open = () =>
    new Outbox(store, "https://example.test", async () => assert.fail());
  new Outbox(store, "https://example.test");
  store.transaction(open);
  const now = Date.now();
  t.mock.timers.enable({ apis: ["Date"], now });
  db.prepare(
    `WITH RECURSIVE seq(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM seq WHERE i<1000)
     INSERT INTO mail_outbox SELECT i,'welcome',?+i-2,0,1,'accepted',NULL FROM seq`,
  ).run(now - 7 * 86400000);
  db.exec(
    "PRAGMA max_page_count=" + db.prepare("PRAGMA page_count").get().page_count,
  );
  const warn = t.mock.method(console, "warn", () => {});
  await open().drain();
  assert.equal(warn.mock.callCount(), 1);
  const oldest = () =>
    db.prepare("SELECT id FROM mail_outbox ORDER BY created LIMIT 1").get().id;
  assert.equal(oldest(), "2");

  db.exec("PRAGMA max_page_count=10000");
  t.mock.timers.tick(1);
  await open().drain();
  assert.ok(
    db.prepare("SELECT 1 FROM sqlite_master WHERE name='mail_retention'").get(),
  );
  assert.equal(oldest(), "3");
});
