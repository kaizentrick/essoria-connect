import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { matchName, Store } from "../dist/store.js";

test("a full database defers the contact index until the next open", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "essoria-contacts-")),
    open = () => new Store(join(dir, "test.sqlite"), Buffer.alloc(32));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const original = open();
  original.db.exec("DROP INDEX contact_directory");
  for (let i = 0; i < 256; i++)
    original.saveContact("a", String(i), "Contact " + i);
  const page = original.contacts("a", "", 10, 0);
  const pages = original.db.prepare("PRAGMA page_count").get().page_count;
  original.close();

  const { exec } = DatabaseSync.prototype;
  t.mock.method(
    DatabaseSync.prototype,
    "exec",
    function (sql) {
      exec.call(this, "PRAGMA max_page_count=" + pages);
      return exec.call(this, sql);
    },
    { times: 1 },
  );
  const warning = t.mock.method(console, "warn", () => {});
  const limited = open();
  assert.equal(warning.mock.callCount(), 1);
  const indexed = (s) =>
    s.db
      .prepare(
        "SELECT 1 FROM sqlite_master WHERE type='index' AND name='contact_directory'",
      )
      .get();
  assert.ok(!indexed(limited));
  assert.deepEqual(limited.contacts("a", "", 10, 0), page);
  limited.close();
  const recovered = open();
  assert.ok(indexed(recovered));
  assert.deepEqual(recovered.contacts("a", "", 10, 0), page);
  recovered.close();
});

test("contact filters keep the ordered page across a prefix boundary", (t) => {
  const store = new Store(":memory:", Buffer.alloc(32));
  t.after(() => store.close());
  store.saveContact("other", "0", null, "1555");
  for (let i = 2499; i >= 0; i--)
    store.saveContact(
      "a",
      String(i).padStart(4, "0"),
      i < 7 ? null : "José",
      "1555",
    );
  const page = (query, offset) =>
    store.contacts("a", query, 3, offset).map((c) => c.jid);
  assert.deepEqual(page("+1 (555)", 5), ["0005", "0006", "0007"]);
  assert.deepEqual(page("jose", 118), ["0125", "0126", "0127"]);
  assert.deepEqual(page("jose", 119), ["0126", "0127", "0128"]);
  assert.deepEqual(page("2499", 0), ["2499"]);
  assert.deepEqual(page("jose", 2498), []);
});

test("contact pages merge only selected directories before filtering and offset", (t) => {
  const store = new Store(":memory:", Buffer.alloc(32));
  t.after(() => store.close());
  store.saveContact("private", "0", null, "1555");
  for (const id of ["a", "b"]) {
    store.saveContact(id, "1", null, "1555");
    store.saveContact(id, "2", "Ána", "1555");
  }
  for (let i = 0; i < 2100; i++)
    store.saveContact("a", String(i + 3), "Beto", "1555");
  const page = (query, offset) =>
    store
      .searchContacts(["b", "a", "b"], query, 2, offset)
      .map((c) => [c.account, c.jid]);
  assert.deepEqual(page("", 0), [
    ["a", "1"],
    ["b", "1"],
  ]);
  assert.deepEqual(page("555", 1), [
    ["b", "1"],
    ["a", "10"],
  ]);
  assert.deepEqual(page("ana", 0), [
    ["a", "2"],
    ["b", "2"],
  ]);
  assert.deepEqual(page("555", 2102), [
    ["a", "2"],
    ["b", "2"],
  ]);
});

test("contact pages after unnamed entries stay ordered across the larger prefix", (t) => {
  const store = new Store(":memory:", Buffer.alloc(32));
  t.after(() => store.close());
  store.db.exec(`
    WITH RECURSIVE n(i) AS (VALUES(0) UNION ALL SELECT i+1 FROM n WHERE i<16384)
    INSERT INTO contacts(account,jid,name)
    SELECT 'a',printf('%05d',i),CASE WHEN i>=500 THEN 'Ána' END FROM n
  `);
  store.saveContact("b", "other", "Ana");
  store.saveContact("private", "hidden", "Ana");
  let visitedLast = false;
  store.db.function("essoria_match", { varargs: true }, (q, ...values) => {
    if (values.includes("16384")) visitedLast = true;
    return Number(matchName(q, ...values));
  });
  const page = (offset) =>
    store.searchContacts(["b", "a", "a"], "ana", 3, offset).map((r) => r.jid);
  assert.deepEqual(page(0), ["other", "00500", "00501"]);
  assert.deepEqual(page(521), ["01020", "01021", "01022"]);
  assert.equal(visitedLast, false);
  assert.deepEqual(page(522), ["01021", "01022", "01023"]);
});
