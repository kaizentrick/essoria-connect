import test from "node:test";
import assert from "node:assert/strict";
import { Portal } from "../dist/portal.js";
import { fixture } from "./helpers.mjs";

test("monthly usage stays isolated when a full database defers indexing and retries", async (t) => {
  const { store, access, sessions, tools, config } = fixture(t),
    db = store.db,
    open = () => new Portal(store, access, sessions, tools, config, {}),
    portal = open(),
    main = store.createAccount("main").id,
    extra = store.createAccount("extra").id,
    other = store.createAccount("other").id;
  db.prepare(
    "INSERT INTO customers(id,account,owner_access,trial_until) VALUES('owner',?,1,0),('trial',?,0,?)",
  ).run(main, other, Date.now() + 60_000);
  db.prepare("INSERT INTO company_numbers VALUES('owner',?)").run(extra);
  const user = db.prepare("SELECT * FROM customers WHERE id=?");
  portal.checkSend(main, "one");
  portal.checkSend(main, "one");
  portal.checkSend(extra, "one");
  db.prepare("INSERT INTO send_usage VALUES(?,?,'2000-01',0)").run(main, "old");
  portal.checkSend(other, "one");
  db.exec("UPDATE billing_usage SET requests=7 WHERE user_id='trial'");
  db.exec("DROP INDEX usage_month; VACUUM");
  const pages = db.prepare("PRAGMA page_count").get().page_count,
    index = db.prepare(
      "SELECT 1 FROM sqlite_master WHERE type='index' AND name='usage_month'",
    ),
    warning = t.mock.method(console, "warn", () => {});
  db.exec(`PRAGMA max_page_count=${pages}`);
  const fallback = open();
  assert.equal(warning.mock.callCount(), 1);
  assert.ok(!index.get());
  assert.equal(fallback.companyUsage(user.get("owner")), 2);
  store.transaction(open);
  assert.equal(warning.mock.callCount(), 1);
  db.exec(`PRAGMA max_page_count=${pages + 100}`);
  const indexed = open();
  assert.ok(index.get());
  assert.equal(indexed.companyUsage(user.get("owner")), 2);
  assert.equal(indexed.companyUsage(user.get("trial")), 7);
  await indexed.removeNumber("owner", extra);
  assert.equal(indexed.companyUsage(user.get("owner")), 2);
});

test("owner usage follows current UTC month, archived requests and account identity", (t) => {
  const { store, access, sessions, tools, config } = fixture(t),
    db = store.db,
    portal = new Portal(store, access, sessions, tools, config, {}),
    main = store.createAccount("main").id,
    owner = { id: "owner", owner_access: 1, account: null };
  t.mock.timers.enable({ apis: ["Date"], now: Date.UTC(2026, 1, 1) - 1 });
  db.exec(`
    INSERT INTO customers(id,owner_access) VALUES('owner',1);
    INSERT INTO removed_number_usage VALUES('owner','2026-01',3);`);
  assert.equal(portal.companyUsage(owner), 3);
  db.prepare("INSERT INTO company_numbers VALUES('owner',?)").run(main);
  db.prepare(
    "INSERT INTO send_usage VALUES(?,'a','2026-01',0),(?,'b','2026-02',0)",
  ).run(main, main);
  assert.equal(portal.companyUsage(owner), 4);
  owner.account = main;
  assert.equal(portal.companyUsage(owner), 5);
  t.mock.timers.tick(1);
  assert.equal(portal.companyUsage(owner), 2);
  owner.account = "main";
  assert.equal(portal.companyUsage(owner), 2);
  owner.account = "missing";
  assert.throws(() => portal.companyUsage(owner), /Account not found/);
});
