import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { Store } from "../dist/store.js";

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
