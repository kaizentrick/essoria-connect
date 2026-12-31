import test from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { Store } from "../dist/store.js";
import { connected, fixture, message, textResult } from "./helpers.mjs";

test("54 phone/LID echoes read once across history, inbox, MCP and paged search without rewriting the archive", async (t) => {
  const f = fixture(t),
    { store, sessions, tools, access } = f,
    {
      account: { id: a },
      socket,
    } = await connected(f);
  const pairs = Array.from({ length: 54 }, (_, i) => ({
    id: "echo" + i,
    phone: String(15550000000 + i),
    lid: String(100000000000 + i),
    status: i < 51 ? "DELIVERY_ACK" : i < 53 ? "SERVER_ACK" : "PENDING",
  }));
  store.transaction(() => {
    for (const [i, { id, phone, lid, status }] of pairs.entries()) {
      const pn = phone + "@s.whatsapp.net",
        chat = lid + "@lid";
      sessions.ingest(a, {
        ...message(id, pn, true),
        message: { extendedTextMessage: { text: "Echo" } },
      });
      sessions.ingest(a, {
        ...message(id, chat, true, "Echo"),
        messageTimestamp: i < 28 ? 1000 : 1001,
      });
      if (status !== "PENDING")
        store.receipt(a, { id, remoteJid: chat }, status);
      store.put("outbox", a, id, { state: "sent", providerId: id });
    }
    for (let i = 0; i < 2287; i++) {
      const chat = i === 0 ? pairs[0].lid + "@lid" : (i % 140) + "@g.us";
      sessions.ingest(a, message("unique" + i, chat));
      if (i < 58) store.saveChat(a, chat, null, 1000, i > 0 && i <= 46 ? 2 : 1);
    }
  });
  const snapshot = (s) =>
    ["messages", "chats", "receipts", "aliases", "slots"].map((table) =>
      s.db
        .prepare(
          `SELECT rowid,* FROM ${table} WHERE account=? ${table === "slots" ? "AND kind='outbox'" : ""} ORDER BY rowid`,
        )
        .all(a),
    );
  const originals = snapshot(store);
  assert.deepEqual(store.historyCounts(a), {
    chats: 248,
    messages: 2395,
    oldest: 1000,
    newest: 1001,
  });
  const mappings = {};
  for (const { phone, lid } of pairs) {
    mappings[phone] = lid;
    mappings[lid + "_reverse"] = phone;
  }
  await socket.options.auth.keys.set({ "lid-mapping": mappings });
  const verify = (s) => {
    assert.deepEqual(s.historyCounts(a), {
      chats: 194,
      messages: 2341,
      oldest: 1000,
      newest: 1001,
    });
    const unread = s.chats(a, 250, 0, "", true);
    assert.equal(unread.length, 58);
    assert.equal(
      unread.reduce((sum, c) => sum + c.unread, 0),
      104,
    );
    assert.equal(s.searchChats([a], 250, 0, "", false, true).length, 194);
    const rows = s.messages(a, { fromMe: true, limit: 200, offset: 0 });
    assert.equal(rows.length, 54);
    for (const { phone, lid, id, status } of pairs) {
      assert.equal(rows.find((m) => m.id === id).status, status);
      assert.equal(
        s.messages(a, {
          chat: phone + "@s.whatsapp.net",
          id,
          limit: 2,
          offset: 0,
        }).length,
        1,
      );
      assert.equal(
        s.inboxMessages(a, lid + "@lid", 5).find((m) => m.id === id).status,
        status,
      );
    }
    assert.deepEqual(snapshot(s), originals);
  };
  verify(store);
  const { phone, lid, id } = pairs[0];
  await socket.emit({
    "lid-mapping.update": { pn: phone + "@s.whatsapp.net", lid: lid + "@lid" },
  });
  verify(store);
  const result = textResult(
    await tools.execute(
      "whatsapp_message_status",
      { account: a, messageId: id },
      access.owner(),
    ),
  );
  assert.equal(result.messages.length, 1);
  assert.equal(result.messages[0].status, "DELIVERY_ACK");
  for (const query of ["", "echo"]) {
    const ids = [];
    let cursor;
    do {
      const page = textResult(
        await tools.execute(
          "essoria_search",
          {
            target: "messages",
            fromMe: true,
            query,
            limit: 7,
            cursor,
          },
          access.owner(),
        ),
      );
      ids.push(...page.items.map((m) => m.id));
      cursor = page.nextCursor;
    } while (cursor && ids.length < 110);
    assert.deepEqual(ids.sort(), pairs.map((m) => m.id).sort());
  }
  const reopened = new Store(
    join(f.dir, "whatsapp.sqlite"),
    f.config.masterKey,
  );
  try {
    verify(reopened);
  } finally {
    reopened.close();
  }
  assert.equal(socket.reads.length + socket.sends.length, 0);
});

test("only reciprocal mappings in the same account can group echoes and advance delivery", async (t) => {
  const f = fixture(t),
    { store, sessions } = f,
    a = store.createAccount("First").id,
    b = store.createAccount("Second").id,
    phone = "15550002000",
    lid = "90012",
    pn = phone + "@s.whatsapp.net",
    chat = lid + "@lid";
  const page = { limit: 20, offset: 0 };
  for (const id of [a, b]) {
    sessions.ingest(id, message("same", chat, true));
    sessions.ingest(id, message("same", pn, true));
    store.put("auth", id, "lid-mapping:" + phone, lid);
  }
  store.receipt(a, { id: "same", remoteJid: pn }, "READ");
  store.receipt(a, { id: "same", remoteJid: chat }, "SERVER_ACK");
  store.receipt(a, { id: "new", remoteJid: pn }, "DELIVERY_ACK");
  store.receipt(a, { id: "other", remoteJid: chat }, "DELIVERY_ACK", chat);
  store.saveChat(a, pn, "Phone", 1000, 4);
  store.saveChat(a, chat, null, 1000, 1);
  sessions.ingest(a, message("other", pn, true));
  sessions.ingest(a, message("same", pn, false));
  const reverse = "lid-mapping:" + lid + "_reverse";
  store.put("auth", a, reverse, "15550009999");
  assert.equal(store.messages(a, page).length, 4);
  store.put("auth", a, reverse, phone);
  assert.equal(store.messages(b, page).length, 2);
  assert.equal(store.messages(a, page).length, 3);
  assert.equal(store.inboxMessages(a, chat, 5).length, 3);
  assert.deepEqual(
    store
      .searchChats([a, b], 10, 0, phone)
      .map((c) => c.account)
      .sort(),
    [a, b].sort(),
  );
  const scoped = textResult(
    await f.tools.execute(
      "essoria_search",
      {
        target: "messages",
        source: a,
        chat: pn,
        query: "Hello",
      },
      f.access.owner(),
    ),
  );
  assert.equal(scoped.items.length, 3);
  assert.deepEqual(
    scoped.sources.map((s) => s.chat),
    [chat],
  );
  assert.equal(store.chats(a, 5, 0, phone, true)[0].unread, 4);
  assert.deepEqual(
    store.receipts(a, "same").map((r) => r.status),
    ["READ"],
  );
  const status = () =>
    store.messages(a, { ...page, chat, id: "same", fromMe: true })[0].status;
  assert.equal(status(), "READ");
  store.receipt(a, { id: "same", remoteJid: chat }, "DELIVERY_ACK");
  assert.equal(status(), "READ");
  store.receipt(a, { id: "same", remoteJid: pn }, "PLAYED");
  assert.equal(status(), "PLAYED");
  assert.equal(
    store.messages(a, { ...page, id: "other" })[0].status,
    "DELIVERY_ACK",
  );
  store.receipt(a, { id: "other", remoteJid: chat }, "READ");
  assert.equal(store.messages(a, { ...page, id: "other" })[0].status, "READ");
  sessions.ingest(a, message("new", pn, true));
  sessions.ingest(a, message("new", chat, true));
  assert.equal(store.messages(a, { ...page, id: "new" }).length, 1);
  assert.equal(
    store.messages(a, { ...page, id: "new" })[0].status,
    "DELIVERY_ACK",
  );
  assert.equal(
    store.db.prepare("SELECT count(*) n FROM messages WHERE id='new'").get().n,
    1,
  );
  store.remove("auth", a, reverse);
  assert.equal(store.messages(a, page).length, 5);
});

test("a late provider alias never discards the two stored echoes or downgrades a receipt", (t) => {
  const { store, sessions } = fixture(t);
  const account = store.createAccount("Late").id;
  const pn = "15550009999@s.whatsapp.net",
    lid = "424242@lid";
  sessions.ingest(account, message("sent", pn, true));
  sessions.ingest(account, message("sent", lid, true));
  store.saveChat(account, lid, null, 1000, 5);
  store.receipt(account, { id: "sent", remoteJid: lid }, "READ");
  store.receipt(account, { id: "sent", remoteJid: pn }, "DELIVERY_ACK");
  const archived = () =>
    ["chats", "messages", "receipts"].map((name) =>
      store.db.prepare(`SELECT rowid,* FROM ${name} ORDER BY rowid`).all(),
    );
  const before = archived();
  store.alias(account, pn, lid);
  assert.deepEqual(archived(), before);
  assert.equal(store.historyCounts(account).messages, 1);
  assert.equal(store.chats(account, 2, 0)[0].unread, 5);
  assert.equal(store.inboxMessages(account, lid, 2)[0].status, "READ");
  store.saveChat(account, lid, null, 1001, 0);
  assert.equal(store.chats(account, 2, 0)[0].unread, 0);
});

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
