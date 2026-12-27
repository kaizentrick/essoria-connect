import test from "node:test";
import assert from "node:assert/strict";
import { Support } from "../dist/support.js";
import { fixture } from "./helpers.mjs";

test("operator counts follow current tickets, including legacy and reopened requests", (t) => {
  const { store } = fixture(t),
    { db } = store;
  db.exec(
    "CREATE TABLE support_requests(id TEXT PRIMARY KEY,email TEXT,message TEXT,created INTEGER)",
  );
  const support = new Support(store, undefined, { track() {} });
  function counts(query = { summary: "1" }) {
    let result;
    support.list({ query }, { json: (body) => (result = body) });
    return { ...result.counts };
  }
  const empty = { open: 0, in_progress: 0, resolved: 0 };
  assert.deepEqual(counts(), empty);
  db.exec(`
    INSERT INTO support_requests(id,created) VALUES ('legacy',1),('a',2),('b',3),('c',4),('older',5);
    INSERT INTO support_progress VALUES ('a','open',5),('b','in_progress',6),('c','resolved',7);
    INSERT INTO support_progress VALUES ('older','archived',8),(NULL,'resolved',9);
  `);
  assert.throws(
    () =>
      db.exec("INSERT INTO support_progress VALUES ('orphan','resolved',9)"),
    /FOREIGN KEY/,
  );
  const all = { open: 2, in_progress: 1, resolved: 1 };
  assert.deepEqual(counts(), all);
  assert.deepEqual(counts({ status: "resolved" }), all);
  db.exec(
    "BEGIN; UPDATE support_progress SET status='open' WHERE id='c'; DELETE FROM support_requests WHERE id='b'",
  );
  assert.deepEqual(counts(), { ...empty, open: 3 });
  db.exec("ROLLBACK");
  assert.deepEqual(counts(), all);
});
