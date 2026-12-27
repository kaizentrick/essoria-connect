import assert from "node:assert/strict";
import test from "node:test";
import { matchName } from "../dist/store.js";
import { fixture } from "./helpers.mjs";

test("chat filters match alternate phones and legacy contacts only in their own account", (t) => {
  const { store } = fixture(t);
  const a = store.createAccount("A").id,
    b = store.createAccount("B").id;
  for (const id of [a, b]) {
    store.saveChat(id, "1@lid", null, 200, 1);
    store.saveChat(id, "2@lid", "Saved", 100, 0);
  }
  store.alias(a, "15550000001", "1@lid");
  store.alias(a, "15550000002", "1@lid");
  store.saveContact(a, "legacy", "Old", null, "2@lid");
  store.saveContact(b, "another", "Other", null, "2@lid");
  const search = (q, unread = false) =>
    store.searchChats([a, b], 10, 0, q, unread).map((r) => [r.account, r.jid]);
  assert.deepEqual(search("+1 (555) 000-0002"), [[a, "1@lid"]]);
  assert.deepEqual(search("1555000"), [[a, "1@lid"]]);
  assert.deepEqual(search("legacy"), [[a, "2@lid"]]);
  assert.deepEqual(search("legacy", true), []);
  assert.deepEqual(search("another"), [[b, "2@lid"]]);
  assert.deepEqual(store.chats(b, 10, 0, "1555000"), []);
});

test("a QR thread page skips unrelated phone and contact matches", (t) => {
  const { store } = fixture(t);
  const a = store.createAccount("A").id;
  store.saveContact(
    a,
    "15550000001@s.whatsapp.net",
    "Unrelated",
    null,
    "1@lid",
  );
  store.saveContact(a, "15550000002@s.whatsapp.net", "Saved", null, "2@lid");
  store.saveMessage(a, {
    id: "message",
    chatId: "2@lid",
    timestamp: 1,
    fromMe: false,
    type: "conversation",
    status: "RECEIVED",
    text: "Hello",
    raw: {},
  });
  const seen = [];
  store.db.function("essoria_match", { varargs: true }, (q, ...values) => {
    seen.push(...values);
    return Number(matchName(q, ...values));
  });
  const rows = store.searchChats([a], 1, 0, "15550000002", false, true);
  assert.equal(rows[0].jid, "2@lid");
  assert.ok(!seen.includes("15550000001@s.whatsapp.net"));
});

test("chat matching preserves accents, whitespace, and per-field phone searches", () => {
  assert.equal(matchName("cafe", null, "Cafe\u0301"), true);
  assert.equal(matchName("sur cafe", "CAFÉ\u00a0del", undefined, "Sur"), true);
  assert.equal(matchName("sur norte", "NORTE\t\n  SUR"), true);
  assert.equal(matchName("seattle", "SEAT", "TLE"), false);
  assert.equal(
    matchName("+1 (555) 000-0002", "15550000002@s.whatsapp.net"),
    true,
  );
  assert.equal(matchName("15550000002", "1555", "0000002"), false);
  assert.equal(matchName("...", "No numbers"), false);
  assert.equal(matchName("", null, undefined), true);
});
