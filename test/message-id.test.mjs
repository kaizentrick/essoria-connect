import test from "node:test";
import assert from "node:assert/strict";
import { connected, fixture, message, textResult } from "./helpers.mjs";

test("exact ID reads preserve ties, ambiguity and scoped receipts", async (t) => {
  const f = fixture(t),
    { account, socket } = await connected(f),
    a = account.id,
    other = f.store.createAccount("Other").id,
    id = "shared",
    phone = "15550000002@s.whatsapp.net",
    second = "15550000003@s.whatsapp.net",
    p = f.access.identify(f.access.issue(a, ["read"]).token),
    get = (args) =>
      f.tools.execute(
        "whatsapp_message_get",
        { account: a, messageId: id, ...args },
        p,
      );

  f.sessions.ingest(other, message(id, phone, false, "Private"));
  f.sessions.ingest(a, message(id, second, false, "First"));
  f.sessions.ingest(a, message(id, phone, true, "Second"));
  f.sessions.ingest(a, message(id, phone, false, "Third"));
  f.store.receipt(a, { id, remoteJid: phone, fromMe: true }, "READ");
  f.store.put("preferences", a, "read-receipts", true);

  const page = (offset) =>
    f.store.messages(a, { id, limit: 2, offset }).map((m) => m.text);
  assert.deepEqual(page(0), ["First", "Second"]);
  assert.deepEqual(page(2), ["Third"]);
  assert.deepEqual(
    f.store
      .messages(a, { id, chat: phone, limit: 2, offset: 0 })
      .map((m) => m.fromMe),
    [true, false],
  );
  assert.ok((await get({})).isError);
  assert.ok((await get({ chat: phone })).isError);
  assert.ok((await get({ account: other })).isError);

  const extra = Array.from({ length: 12 }, (_, i) => 20 - i + "@lid");
  for (const chat of extra) f.sessions.ingest(a, message(id, chat));
  const status = textResult(
    await f.tools.execute(
      "whatsapp_message_status",
      { account: a, messageId: id },
      p,
    ),
  );
  assert.deepEqual(
    status.messages.map((m) => m.chatId),
    [second, phone, phone, ...extra.slice(0, 7)],
  );
  assert.deepEqual(
    status.messages.slice(0, 3).map((m) => m.status),
    ["RECEIVED", "READ", "RECEIVED"],
  );
  assert.equal(socket.reads.length, 0);
  assert.equal(
    textResult(await get({ chat: phone, fromMe: false })).message.text,
    "Third",
  );
  assert.equal(socket.reads.length, 1);
});
