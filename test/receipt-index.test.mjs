import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { Store } from "../dist/store.js";

test("a full database defers receipt indexing and keeps phone history usable", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "essoria-receipts-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "legacy.sqlite"),
    key = Buffer.alloc(32),
    seed = new Store(file, key),
    account = seed.createAccount("A").id,
    phone = "15550000002@s.whatsapp.net";
  seed.db.exec("DROP INDEX receipt_chat");
  seed.transaction(() => {
    for (let i = 0; i < 500; i++)
      seed.receipt(account, { id: String(i), remoteJid: phone }, "READ");
  });
  const peer = "15550000003@s.whatsapp.net";
  seed.receipt(account, { id: "late", remoteJid: peer }, "READ");
  const pages = seed.db.prepare("PRAGMA page_count").get().page_count;
  seed.close();

  const { exec } = DatabaseSync.prototype;
  t.mock.method(
    DatabaseSync.prototype,
    "exec",
    function (sql) {
      exec.call(this, `PRAGMA max_page_count=${pages + 4}`);
      return exec.call(this, sql);
    },
    { times: 1 },
  );
  const warning = t.mock.method(console, "warn", () => {});
  const index = "SELECT 1 FROM sqlite_master WHERE name='receipt_chat'";
  const limited = new Store(file, key);
  assert.equal(warning.mock.callCount(), 1);
  assert.equal(limited.db.prepare(index).get(), undefined);
  limited.alias(account, peer, "1234@lid");
  assert.equal(limited.receipts(account, "late")[0].status, "READ");
  limited.close();

  const reopened = new Store(file, key);
  assert.ok(reopened.db.prepare(index).get());
  assert.equal(reopened.receipts(account, "late")[0].chat, "1234@lid");
  assert.equal(reopened.receipts(account, "499")[0].chat, phone);
  reopened.close();
});
