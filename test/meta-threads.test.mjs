import test from "node:test";
import assert from "node:assert/strict";
import { MetaInbox } from "../dist/meta-inbox.js";
import { fixture } from "./helpers.mjs";

test("Meta thread pages rank visible messages and directory entries but count the whole thread", (t) => {
  const { store } = fixture(t),
    { db } = store;
  db.exec(
    "CREATE TABLE customers(id TEXT PRIMARY KEY); INSERT INTO customers VALUES('c')",
  );
  const inbox = new MetaInbox(store);
  store.put("meta-route", "", "r", { customer: "c" });
  const now = Date.now();
  db.exec(`
    INSERT INTO meta_messages VALUES
      ('import','c','r','imported',${now},0,NULL,'received',1),
      ('first','c','r','a',${now - 1},0,NULL,'received',0),
      ('last','c','r','a',${now - 1},1,NULL,'accepted',1),
      ('other','c','r','b',${now - 1},0,NULL,'received',0),
      ('old','c','r','a',${now - 5000},0,NULL,'received',0),
      ('expired','c','r','a',0,0,NULL,'received',0);
    INSERT INTO meta_imports VALUES('import');
    INSERT INTO meta_catalog VALUES('r','directory','c',${now + 1},0,${now + 60000});
    WITH RECURSIVE seq(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM seq WHERE i<600)
    INSERT INTO meta_messages SELECT 'm'||i,'c','r','busy',${now}-100-i,0,NULL,'received',1 FROM seq;
  `);
  const page = inbox.threads("c", ["r"], 0, 2);
  assert.equal(page.more, true);
  assert.deepEqual(
    page.items.map((m) => [m.id, m.unread]),
    [
      ["last", 2],
      ["other", 1],
    ],
  );
  assert.equal(page.items[0].until, now - 1 + 86400000 - 60000);
  assert.deepEqual(
    inbox.threads("c", "r", 1, 2, false, true).items.map((m) => m.thread),
    ["imported", "a"],
  );
  assert.equal(
    inbox.threads("c", "r", 0, 1, false, true).items[0].historyOnly,
    true,
  );
  const history = () => inbox.threads("c", "r", 0, 3, false, true);
  const before = history();
  db.exec(
    "CREATE INDEX meta_unseen ON meta_messages(thread,stamp) WHERE seen<>1",
  );
  assert.deepEqual(history(), before);
  assert.deepEqual(inbox.threads("c", "r", 0, 2), page);
  db.exec("DELETE FROM meta_messages WHERE id='import'");
  assert.deepEqual(inbox.threads("c", "r", 0, 2), page);
  store.put("meta-body", "r", "last", { label: "Fresh" });
  assert.equal(inbox.threads("c", "r", 0, 2).items[0].label, "Fresh");
  db.exec("DROP INDEX meta_unseen");
  const unread = inbox.threads("c", "r", 0, 1, true);
  assert.equal(unread.more, true);
  assert.equal(unread.items[0].id, "last");
  assert.equal(unread.items[0].unread, 2);
  const next = inbox.threads("c", "r", 1, 1, true);
  assert.equal(next.more, false);
  assert.equal(next.items[0].id, "other");
  db.prepare("UPDATE meta_messages SET stamp=? WHERE thread='busy'").run(now);
  assert.equal(inbox.threads("c", "r", 1, 1).items[0].id, "last");
});

test("Meta pages keep each channel's thread identity across ties and offsets", (t) => {
  const { store } = fixture(t),
    { db } = store;
  db.exec(
    "CREATE TABLE customers(id TEXT PRIMARY KEY); INSERT INTO customers VALUES('c'),('other')",
  );
  const inbox = new MetaInbox(store);
  for (const route of ["a", "b"])
    store.put("meta-route", "", route, { customer: "c" });
  const now = Date.now();
  db.exec(`
    INSERT INTO meta_messages VALUES
      ('private','other','a','same',${now + 1},0,NULL,'received',0),
      ('import','c','b','imported',${now},0,NULL,'received',1),
      ('one','c','a','same',${now - 1},0,NULL,'received',0),
      ('two','c','b','same',${now - 1},1,NULL,'accepted',1),
      ('three','c','b','third',${now - 2},0,NULL,'received',0),
      ('older','c','a','same',${now - 3},0,NULL,'received',0);
    INSERT INTO meta_imports VALUES('import');
    INSERT INTO meta_catalog VALUES('a','only','c',${now + 1},0,${now + 60000});
    WITH RECURSIVE seq(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM seq WHERE i<600)
    INSERT INTO meta_messages SELECT 'm'||i,'c','a','busy',${now}-100-i,0,NULL,'received',1 FROM seq;
  `);
  const routes = ["b", "a", "b"];
  const page = inbox.threads("c", routes, 0, 2);
  assert.equal(page.more, true);
  assert.deepEqual(
    page.items.map((m) => [m.id, m.unread]),
    [
      ["one", 2],
      ["two", 0],
    ],
  );
  assert.equal(inbox.threads("c", routes, 1, 1).items[0].id, "two");
  assert.deepEqual(
    inbox.threads("c", routes, 0, 2, false, true).items.map((m) => m.thread),
    ["only", "imported"],
  );
  assert.deepEqual(
    inbox.threads("c", routes, 0, 2, true).items.map((m) => m.id),
    ["one", "three"],
  );
  db.prepare("UPDATE meta_messages SET stamp=? WHERE thread='busy'").run(
    now - 1,
  );
  assert.equal(inbox.threads("c", routes, 1, 1).items[0].id, "one");
  db.exec("UPDATE meta_messages SET seen=0 WHERE thread='busy'");
  assert.deepEqual(
    inbox
      .threads("c", routes, 0, 3, true)
      .items.map((m) => [m.thread, m.unread]),
    [
      ["busy", 600],
      ["same", 2],
      ["third", 1],
    ],
  );
  db.exec(`
    CREATE INDEX IF NOT EXISTS meta_unseen ON meta_messages(thread,stamp) WHERE seen<>1;
    CREATE INDEX IF NOT EXISTS meta_catalog_expiry ON meta_catalog(route,expires);
    INSERT INTO meta_catalog VALUES('b','expired','c',${now + 2},0,0);
  `);
  store.put("meta-route", "", "empty", { customer: "c" });
  const all = [...routes, "empty"];
  const full = inbox.threads("c", all, 0, 10, false, true);
  assert.deepEqual(
    full.items.map((m) => [m.route, m.id, m.unread]),
    [
      ["a", null, 0],
      ["b", "import", 0],
      ["a", "m600", 600],
      ["a", "one", 2],
      ["b", "two", 0],
      ["b", "three", 1],
    ],
  );
  assert.equal(full.more, false);
  assert.equal(inbox.threads("c", all, 1, 1, true, true).items[0].id, "one");
  db.exec(`
    UPDATE meta_messages SET seen=1 WHERE customer='c';
    UPDATE meta_messages SET seen=0 WHERE id='import';
    INSERT INTO meta_messages VALUES
      ('sent','c','b','imported',${now + 3},1,NULL,'accepted',1),
      ('expired','c','a','busy',0,0,NULL,'received',0);
  `);
  assert.deepEqual(inbox.threads("c", all, 0, 10, true), {
    more: false,
    items: [],
  });
  assert.deepEqual(
    inbox.threads("c", all, 0, 10, true, true).items.map((m) => m.id),
    ["sent"],
  );
  store.remove("meta-route", "", "a");
  assert.throws(() => inbox.threads("c", routes, 0));
});

test("long Meta threads retain hidden history, unread and page boundaries", (t) => {
  const { store } = fixture(t),
    { db } = store;
  db.exec(
    "CREATE TABLE customers(id TEXT PRIMARY KEY); INSERT INTO customers VALUES('c'),('other')",
  );
  const inbox = new MetaInbox(store);
  store.put("meta-route", "", "r", { customer: "c" });
  const now = Date.now();
  db.exec(`
    CREATE INDEX IF NOT EXISTS meta_unseen ON meta_messages(thread,stamp) WHERE seen<>1;
    INSERT INTO meta_messages VALUES
      ('private','other','r','a',${now + 1},0,NULL,'received',0),
      ('first','c','r','a',${now - 2},0,NULL,'received',0),
      ('import','c','r','a',${now - 1},0,NULL,'received',0),
      ('last','c','r','a',${now},1,NULL,'accepted',1);
    INSERT INTO meta_imports VALUES('import');
    WITH RECURSIVE seq(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM seq WHERE i<630)
    INSERT INTO meta_messages SELECT 'm'||i,'c','r','b'||(i%63),${now}-3,0,NULL,'received',1 FROM seq;
    INSERT INTO meta_catalog VALUES('r','directory','c',${now + 1},0,${now + 60000});
  `);
  const page = inbox.threads("c", "r", 0, 64);
  assert.equal(page.more, false);
  assert.equal(page.items.length, 64);
  assert.equal(page.items[0].id, "last");
  assert.equal(page.items[0].unread, 1);
  assert.equal(page.items[0].until, now - 2 + 86400000 - 60000);
  assert.deepEqual(inbox.threads("c", "r", 0, 1, true).items, [page.items[0]]);
  const history = inbox.threads("c", "r", 0, 64, false, true);
  assert.equal(history.items[0].historyOnly, true);
  assert.equal(history.items[1].unread, 2);
  assert.equal(history.more, true);
  db.exec(
    `INSERT INTO meta_messages VALUES ('extra','c','r','z',${now - 4},0,NULL,'received',0)`,
  );
  assert.equal(inbox.threads("c", "r", 64, 1).items[0].id, "extra");
  store.put("meta-route", "", "empty", { customer: "c" });
  assert.equal(inbox.threads("c", ["empty", "r"], 64, 1).items[0].id, "extra");

  // Fill 256 thread keys with more unread rows than a single bounded scan.
  db.exec(`
    WITH RECURSIVE seq(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM seq WHERE i<764)
    INSERT INTO meta_messages SELECT 'n'||i,'c','r','n'||(i%191),${now}-5,0,NULL,'received',0 FROM seq;
  `);
  const unread = () => inbox.threads("c", ["empty", "r"], 0, 2, true);
  assert.deepEqual(
    unread().items.map((m) => [m.id, m.unread]),
    [
      ["last", 1],
      ["extra", 1],
    ],
  );
  const tail = inbox.threads("c", "r", 192, 1, true);
  assert.equal(tail.items[0].unread, 4);
  assert.equal(tail.more, false);
  db.exec(
    `INSERT INTO meta_messages VALUES ('newest','c','r','zz',${now + 1},0,NULL,'received',0)`,
  );
  assert.equal(unread().items[0].id, "newest");
});

test("only generated Meta placeholders are displayed in the chosen language", (t) => {
  const { store } = fixture(t);
  store.db.exec(
    "CREATE TABLE customers(id TEXT PRIMARY KEY); INSERT INTO customers VALUES('c')",
  );
  const inbox = new MetaInbox(store);
  store.put("meta-route", "", "r", { customer: "c", since: 0 });
  const stamp = Date.now();
  const original = { peer: "a", label: "Contacto", text: "Foto" };
  for (const [key, content] of [
    ["literal", original],
    [
      "automatic",
      {
        ...original,
        anonymous: true,
        placeholder: "media",
        attachments: [{ kind: "image" }],
      },
    ],
  ]) {
    assert.ok(inbox.saveHistory("c", "r", key, stamp, content, false));
  }
  const [thread] = inbox.threads("c", "r", 0, 2, false, true, "en").items;
  const list = (lang) =>
    inbox
      .conversation("c", "r", thread.thread, 0, 10, true, true, lang)
      .items.map(({ label, text }) => [label, text]);
  assert.deepEqual(list("en"), [
    ["Contacto", "Foto"],
    ["Contact", "Photo"],
  ]);
  assert.deepEqual(list("es"), [
    ["Contacto", "Foto"],
    ["Contacto", "Foto"],
  ]);
});
