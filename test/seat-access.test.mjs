import test from "node:test";
import assert from "node:assert/strict";
import { Portal } from "../dist/portal.js";
import { fixture } from "./helpers.mjs";

test("agent reads follow the current paid seats without loading every account", (t) => {
  const { store, access, sessions, tools, config } = fixture(t),
    portal = new Portal(store, access, sessions, tools, config, {}),
    db = store.db,
    [a, b, c, d] = ["Main", "Second", "Third", "Other"].map(
      (name) => store.createAccount(name).id,
    );
  db.prepare(
    "INSERT INTO customers(id,account,billing_state,paid_from,paid_until,billing_quantity) VALUES ('u',?,'active',1,?,2)",
  ).run(a, Date.now() + 60_000);
  db.prepare("INSERT INTO customers(id,account) VALUES('other',?)").run(d);
  db.prepare("INSERT INTO company_numbers VALUES ('u',?),('u',?)").run(b, c);
  const p = access.identify(access.issue(a, ["read"]).token);
  const read = (...accountIds) =>
    portal.guard("whatsapp_chat_list", { ...p, accountIds });
  const lookup = t.mock.method(store, "account");
  assert.equal(sessions.canRun(b), true);
  assert.ok(lookup.mock.callCount() <= 1);
  assert.equal(sessions.canRun(c), false);
  read(a, b, b);
  assert.throws(() => read(a, c), /pausado/);
  assert.throws(() => read(a, d), /pausado/);
  db.exec("UPDATE customers SET billing_quantity=3 WHERE id='u'");
  read(b, c);
  db.prepare(
    "UPDATE customers SET paid_until=0, trial_until=? WHERE id='u'",
  ).run(Date.now() + 60_000);
  read(a);
  assert.throws(() => read(b), /pausado/);
  db.exec("UPDATE customers SET trial_until=0 WHERE id='u'");
  assert.throws(() => read(a), /pausado/);
});

test("ambiguous account names use the directory lookup and missing accounts still fail", (t) => {
  const { store, access, sessions, tools, config } = fixture(t),
    portal = new Portal(store, access, sessions, tools, config, {}),
    db = store.db,
    a = store.createAccount("Main").id,
    b = store.createAccount("Other").id,
    collision = store.createAccount(b).id;
  db.prepare(
    "INSERT INTO customers(id,account,billing_state,paid_from,paid_until,billing_quantity) VALUES ('u',?,'active',1,?,2)",
  ).run(a, Date.now() + 60_000);
  db.prepare("INSERT INTO company_numbers VALUES ('u',?)").run(b);
  const p = access.identify(access.issue(a, ["read"]).token),
    read = (id) =>
      portal.guard("whatsapp_chat_list", { ...p, accountIds: [id] });
  read(store.account(b).id);
  assert.throws(() => read(collision), /pausado/);
  db.exec(
    "PRAGMA foreign_keys=OFF; INSERT INTO company_numbers VALUES ('u','missing'); PRAGMA foreign_keys=ON",
  );
  assert.throws(() => read(a), /Account not found/);
  db.exec(
    "DELETE FROM company_numbers WHERE account='missing'; UPDATE customers SET account='missing' WHERE id='u'",
  );
  assert.throws(() => sessions.canRun(b), /Account not found/);
});
