import test from "node:test";
import assert from "node:assert/strict";
import { Portal } from "../dist/portal.js";
import { fixture } from "./helpers.mjs";

test("QR resume keeps its existing seat and rechecks capacity after a pause", async (t) => {
  const { store, sessions, access, tools, config, fake } = fixture(t);
  const { capacity } = new Portal(store, access, sessions, tools, config, {
    maxNumbers: 1,
  });
  const active = store.createAccount("A").id;
  const waiting = store.createAccount("B").id;
  store.updateAccount(active, { autoStart: true, state: "reconnecting" });
  store.db
    .prepare("INSERT INTO customers(id,account,trial_until) VALUES('u',?,0)")
    .run(waiting);

  await sessions.resume();
  assert.equal(fake.sockets.length, 1);
  assert.equal(capacity.status().available, 0);
  for (const state of ["paused", "replaced"]) {
    store.updateAccount(waiting, { state, autoStart: true });
    assert.throws(() => capacity.beforePairing(waiting, "u"), /espacio/);
  }
  await sessions.disconnect(active);
  assert.equal(capacity.status().available, 1);
  assert.doesNotThrow(() => capacity.beforePairing(waiting, "u"));
});
