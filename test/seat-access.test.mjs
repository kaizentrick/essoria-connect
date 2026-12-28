import test from "node:test";
import assert from "node:assert/strict";
import { Portal } from "../dist/portal.js";
import { DatabaseSync } from "node:sqlite";
import { join } from "node:path";
import { connected, fixture } from "./helpers.mjs";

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

for (const external of [false, true]) {
  test(`reconciliation sees seat changes from ${external ? "another" : "the same"} connection`, async (t) => {
    const { dir, store, access, sessions, tools, config } = fixture(t);
    new Portal(store, access, sessions, tools, config, {});
    const db = store.db,
      [a, b, c] = ["A", "B", "C"].map((name) => store.createAccount(name).id);
    db.prepare(
      "INSERT INTO customers(id,account,billing_state,paid_from,paid_until,billing_quantity) VALUES ('u',?,'active',1,?,2)",
    ).run(a, Date.now() + 60_000);
    db.prepare("INSERT INTO company_numbers VALUES ('u',?),('u',?)").run(b, c);
    db.exec("UPDATE accounts SET autostart=1, state='open'");
    const check = sessions.canRun;
    sessions.canRun = (id, sweep) => {
      if (id === b) {
        const writer = external
          ? new DatabaseSync(join(dir, "whatsapp.sqlite"))
          : db;
        try {
          writer.prepare("DELETE FROM company_numbers WHERE account=?").run(b);
          writer.prepare("INSERT INTO company_numbers VALUES ('u',?)").run(b);
        } finally {
          if (external) writer.close();
        }
      }
      return check(id, sweep);
    };
    await sessions.reconcileAccess(true);
    assert.equal(store.account(a).state, "open");
    assert.equal(store.account(b).state, "paused");
    assert.equal(store.account(c).state, "open");
  });
}

test("a billing hold during another tenant's socket close takes effect immediately", async (t) => {
  const f = fixture(t),
    { store, access, sessions, tools, config } = f,
    db = store.db;
  new Portal(store, access, sessions, tools, config, {});
  const a = await connected(f, "A"),
    other = await connected(f, "B", "15550000002"),
    c = await connected(f, "C", "15550000003");
  db.prepare(
    "INSERT INTO customers(id,account,billing_state,paid_from,paid_until,billing_quantity) VALUES ('u',?,'active',1,?,2)",
  ).run(a.account.id, Date.now() + 60_000);
  db.prepare("INSERT INTO company_numbers VALUES ('u',?)").run(c.account.id);
  db.prepare("INSERT INTO customers(id,account) VALUES ('other',?)").run(
    other.account.id,
  );
  const close = other.socket.socket.close;
  other.socket.socket.close = async () => {
    await close();
    db.exec("INSERT INTO billing_holds VALUES ('h','u','','dispute',1)");
  };
  await sessions.reconcileAccess(true);
  assert.equal(other.socket.closed, true);
  assert.equal(a.socket.closed, false);
  assert.equal(c.socket.closed, true);
  await sessions.reconcileAccess(true);
  assert.equal(a.socket.closed, true);
});

test("two incomplete customer records never share a seat order", async (t) => {
  const { store, access, sessions, tools, config } = fixture(t);
  new Portal(store, access, sessions, tools, config, {});
  for (const name of ["A", "B"]) {
    const id = store.createAccount(name).id;
    store.db
      .prepare("INSERT INTO customers(account,trial_until) VALUES (?,?)")
      .run(id, Date.now() + 60_000);
  }
  store.db.exec("UPDATE accounts SET autostart=1, state='open'");
  await sessions.reconcileAccess(true);
  assert.equal(store.account("A").state, "open");
  assert.equal(store.account("B").state, "open");
});

for (const change of [
  "none",
  "reorder",
  "external",
  "downgrade",
  "removed",
  "rollback",
  "ignored update",
  "trigger",
  "transfer",
  "dropped",
]) {
  test(`startup checks current seats between connections (${change})`, async (t) => {
    const { dir, store, access, sessions, tools, config, fake } = fixture(t),
      portal = new Portal(store, access, sessions, tools, config, {}),
      db = store.db,
      [a, b, c] = ["A", "B", "C"].map((name) => store.createAccount(name).id);
    db.prepare(
      "INSERT INTO customers(id,account,billing_state,paid_from,paid_until,billing_quantity) VALUES ('u',?,'active',1,?,2)",
    ).run(a, Date.now() + 60000);
    db.prepare("INSERT INTO company_numbers VALUES ('u',?),('u',?)").run(b, c);
    db.exec("UPDATE accounts SET autostart=1,state='paused'");
    for (const id of [a, b, c]) store.put("auth", id, "creds", { me: { id } });
    const reorder = "UPDATE company_numbers SET rowid=3 WHERE rowid=1";
    if (change === "ignored update")
      db.exec(
        `CREATE TRIGGER skip BEFORE UPDATE OF state ON accounts WHEN OLD.name='A' BEGIN ${reorder}; SELECT RAISE(IGNORE); END`,
      );
    if (change === "trigger")
      db.exec(
        `CREATE TRIGGER move AFTER UPDATE OF state ON accounts WHEN OLD.name='A' BEGIN ${reorder}; END`,
      );
    const seats = t.mock.method(portal, "numberIds");
    const attempted = [];
    sessions.driver = async (options) => {
      const id = options.auth.creds.me.id;
      attempted.push(id);
      if (id === a) {
        if (change === "reorder") db.exec(reorder);
        if (change === "transfer")
          db.exec(
            "INSERT INTO customers(id,trial_until) VALUES('other',0); UPDATE company_numbers SET customer='other' WHERE rowid=1",
          );
        if (change === "external") {
          const writer = new DatabaseSync(join(dir, "whatsapp.sqlite"));
          try {
            writer.exec(reorder);
          } finally {
            writer.close();
          }
        }
        if (change === "downgrade")
          db.exec("UPDATE customers SET billing_quantity=1");
        if (change === "removed")
          db.exec("UPDATE customers SET account='missing'");
        if (change === "rollback") db.exec(`BEGIN; ${reorder}; ROLLBACK`);
        if (change === "dropped") throw new Error("connection dropped");
      }
      return fake.factory(options);
    };
    if (change === "removed")
      await assert.rejects(sessions.resume(), /Account not found/);
    else await sessions.resume();
    if (change === "none") assert.equal(seats.mock.callCount(), 1);
    if (change === "dropped") assert.equal(store.account(a).state, "error");
    if (["removed", "downgrade"].includes(change))
      assert.deepEqual(attempted, [a]);
    else
      assert.deepEqual(attempted, [
        a,
        [
          "reorder",
          "external",
          "ignored update",
          "trigger",
          "transfer",
        ].includes(change)
          ? c
          : b,
      ]);
  });
}
