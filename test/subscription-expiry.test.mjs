import assert from "node:assert/strict";
import test from "node:test";
import { AgentEvents } from "../dist/events.js";
import { Store } from "../dist/store.js";

test("expiry sweeps keep working when a full database defers the subscription index", async (t) => {
  const store = new Store(":memory:", Buffer.alloc(32));
  t.after(() => store.close());
  const { db } = store;
  const account = store.createAccount("sweep").id;
  new AgentEvents(store);
  db.exec("DROP INDEX subs_expiry");
  const now = Date.now();
  t.mock.timers.enable({ apis: ["Date"], now });
  db.prepare(
    `WITH RECURSIVE seq(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM seq WHERE i<1000)
    INSERT INTO agent_subscriptions SELECT i, i/24, ?, ? + 60000 * (i-1), 0 FROM seq`,
  ).run(account, now);
  db.prepare(
    "INSERT INTO agent_deliveries SELECT id,id,'chat','message',1,?,0 FROM agent_subscriptions WHERE id IN ('1','2','3')",
  ).run(now + 180000);
  db.exec(
    "PRAGMA max_page_count=" + db.prepare("PRAGMA page_count").get().page_count,
  );
  const warn = t.mock.method(console, "warn", () => {});
  store.transaction(() => new AgentEvents(store));
  assert.equal(warn.mock.callCount(), 0);
  const events = new AgentEvents(store);
  assert.equal(warn.mock.callCount(), 1);
  const queued = () =>
    db
      .prepare("SELECT sub FROM agent_deliveries ORDER BY sub")
      .all()
      .map((r) => r.sub);
  await events.drain();
  assert.deepEqual(queued(), ["2", "3"]);

  db.exec("PRAGMA max_page_count=10000");
  new AgentEvents(store);
  assert.ok(
    db.prepare("SELECT 1 FROM sqlite_master WHERE name='subs_expiry'").get(),
  );
  t.mock.timers.tick(60000);
  await events.drain();
  assert.deepEqual(queued(), ["3"]);
});
