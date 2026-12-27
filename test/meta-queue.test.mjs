import test from "node:test";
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
