import test from "node:test";
import { DatabaseSync } from "node:sqlite";
import assert from "node:assert/strict";
import { fixture } from "./meta-fixture.mjs";

test("queued sync notices a replacement and expiry while the worker is delayed", async (t) => {
  const f = await fixture(t),
    { key } = await f.connect();
  const { store, portal } = f.service,
    { sync } = portal.meta;
  const id = store.db.prepare("SELECT id FROM customers").get().id;
  const asset = store.get("meta-channel", id, key);
  const now = Date.now(),
    minute = 60000;
  clearInterval(sync.poll);
  t.mock.timers.enable({ apis: ["Date", "setInterval"], now });
  store.put("meta-channel", id, key, asset);
  sync.start();
  // A replacement in the same millisecond can have a different deadline.
  store.put("meta-channel", id, key, { ...asset, expires: now + 2 * minute });
  t.mock.timers.tick(minute);
  assert.equal(portal.connections.current(id, key), undefined);
  t.mock.timers.tick(minute);
  assert.equal(portal.connections.current(id, key)?.reason, "access_expired");
  store.put("meta-channel", id, key, asset);
  sync.enqueue(id, key);
  t.mock.timers.tick(minute);
  t.mock.timers.tick(minute);
  const count = f.calls.length;
  store.db.prepare("UPDATE customers SET trial_until=0 WHERE id=?").run(id);
  const worker = t.mock.method(sync, "refresh");
  await sync.next();
  assert.deepEqual(worker.mock.calls[0].arguments, [id, key, true]);
  assert.equal(f.calls.length, count);
});

test("fresh sync notices health and channel changes and rechecks when due", async (t) => {
  const f = await fixture(t),
    { key } = await f.connect();
  const { store, portal } = f.service,
    { sync } = portal.meta;
  const id = store.db.prepare("SELECT id FROM customers").get().id;
  const asset = store.get("meta-channel", id, key);
  const now = Date.now(),
    minute = 60000;
  clearInterval(sync.poll);
  sync.pending.clear();
  t.mock.timers.enable({ apis: ["Date", "setInterval"], now });
  store.put("meta-health", id, key, { checked: now });
  sync.start();
  const reads = t.mock.method(store, "get");
  t.mock.timers.tick(minute);
  assert.equal(reads.mock.callCount(), 0);
  store.put("meta-health", id, key, { checked: now - 14 * minute });
  t.mock.timers.tick(minute);
  assert.equal(sync.pending.size, 1);
  sync.pending.clear();
  store.put("meta-health", id, key, { checked: Date.now() });
  t.mock.timers.tick(minute);
  store.put("meta-channel", id, key, {
    ...asset,
    expires: Date.now() + minute,
  });
  t.mock.timers.tick(minute);
  assert.equal(portal.connections.current(id, key)?.reason, "access_expired");
});

test("a concurrent health write cannot extend the restored revision's deadline", async (t) => {
  const f = await fixture(t),
    { key } = await f.connect();
  const { store, portal } = f.service,
    { sync } = portal.meta;
  const id = store.db.prepare("SELECT id FROM customers").get().id;
  clearInterval(sync.poll);
  sync.pending.clear();
  t.mock.timers.enable({ apis: ["Date", "setInterval"], now: Date.now() });
  const writer = new DatabaseSync(store.db.location());
  t.after(() => writer.close());
  const replace = writer.prepare(
    "UPDATE slots SET data=? WHERE kind='meta-health'",
  );
  const write = (checked) => {
    store.put("meta-health", id, key, { checked });
    return store.db
      .prepare("SELECT data FROM slots WHERE kind='meta-health'")
      .get().data;
  };
  const recent = write(Date.now()),
    stale = write(1);
  const get = store.get.bind(store);
  t.mock.method(
    store,
    "get",
    (...args) => {
      replace.run(recent);
      return get(...args);
    },
    { times: 1 },
  );
  sync.start();
  assert.equal(sync.pending.size, 0);
  replace.run(stale);
  t.mock.timers.tick(60000);
  assert.equal(sync.pending.size, 1);
});
