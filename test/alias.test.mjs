import test from "node:test";
import assert from "node:assert/strict";
import { fixture, message } from "./helpers.mjs";

test("late alias merges preserve binary history, full SQLite row IDs and receipt status on collision", (t) => {
  const f = fixture(t),
    { store } = f,
    a = store.createAccount("A").id,
    pn = "15550000002@s.whatsapp.net",
    lid = "opaque@lid",
    thumbnail = Buffer.from([0, 1, 254, 255]);
  f.sessions.ingest(a, message("same", lid, true, "Previous"));
  store.receipt(a, { id: "same", remoteJid: lid, fromMe: true }, "READ");
  f.sessions.ingest(a, message("same", pn, true, "Updated"));
  f.sessions.ingest(a, message("same", pn, false, "Incoming"));
  f.sessions.ingest(a, {
    ...message("image", pn),
    message: { imageMessage: { jpegThumbnail: thumbnail } },
  });
  // Exercise a valid row ID that cannot round-trip through a JS number.
  store.db.exec("UPDATE messages SET rowid=-9007199254740993 WHERE id='image'");
  if (store.fullText)
    store.db.exec("INSERT INTO qr_text(qr_text) VALUES('rebuild')");

  store.alias(a, pn, lid);
  const rows = store.messages(a, { chat: lid, limit: 10, offset: 0 });
  assert.equal(rows.length, 3);
  assert.ok(rows.every((m) => m.chatId === pn));
  assert.equal(rows.find((m) => m.fromMe).text, "Updated");
  assert.equal(rows.find((m) => m.fromMe).status, "READ");
  assert.equal(rows.find((m) => !m.fromMe && m.id === "same").text, "Incoming");
  assert.deepEqual(
    rows.find((m) => m.id === "image").raw.message.imageMessage.jpegThumbnail,
    thumbnail,
  );
});

test("a failed alias merge rolls back previous writes inside a history transaction and can retry", (t) => {
  const f = fixture(t),
    { store } = f,
    a = store.createAccount("A").id,
    pn = "15550000002@s.whatsapp.net",
    lid = "opaque@lid";
  for (const id of ["a", "b", "c"]) f.sessions.ingest(a, message(id, pn));
  store.db.exec(`
    CREATE TEMP TRIGGER fail_alias BEFORE INSERT ON messages
    WHEN new.chat='opaque@lid' AND EXISTS (SELECT 1 FROM messages WHERE chat=new.chat)
    BEGIN SELECT RAISE(ABORT,'failed migration'); END;
  `);
  const ids = (chat) =>
    store.messages(a, { chat, limit: 10, offset: 0 }).map((m) => m.id);
  store.transaction(() => {
    assert.throws(() => store.alias(a, pn, lid), /failed migration/);
    assert.equal(store.canonical(a, pn), pn);
    assert.deepEqual(ids(lid), []);
    assert.deepEqual(ids(pn), ["c", "b", "a"]);
    store.db.exec("DROP TRIGGER fail_alias");
    store.alias(a, pn, lid);
  });
  assert.equal(store.canonical(a, pn), lid);
  assert.deepEqual(ids(lid), ["c", "b", "a"]);
});

test("alias merges retain the original insertion order for tied timestamps before and after ANALYZE", (t) => {
  for (const analyze of [false, true]) {
    const f = fixture(t),
      { store } = f,
      a = store.createAccount("A").id,
      pn = "15550000002@s.whatsapp.net",
      lid = "opaque@lid";
    store.transaction(() => {
      for (let i = 0; i < 64; i++) {
        f.sessions.ingest(a, message(String(i), pn, i % 2 === 0));
        f.sessions.ingest(a, message(String(i), pn, i % 2 !== 0));
      }
    });
    if (analyze) store.db.exec("ANALYZE");
    const expected = store.db
      .prepare("SELECT * FROM messages WHERE account=? AND chat=?")
      .all(a, pn)
      .map((r) => [r.id, r.from_me, r.status]);
    store.alias(a, pn, lid);
    const actual = store.db
      .prepare(
        "SELECT * FROM messages WHERE account=? AND chat=? ORDER BY rowid",
      )
      .all(a, lid)
      .map((r) => [r.id, r.from_me, r.status]);
    assert.deepEqual(actual, expected);
    assert.equal(
      store.db.prepare("PRAGMA integrity_check").get().integrity_check,
      "ok",
    );
    if (store.fullText)
      store.db.exec(
        "INSERT INTO qr_text(qr_text,rank) VALUES('integrity-check',1)",
      );
  }
});
