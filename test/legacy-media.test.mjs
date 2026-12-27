import test from "node:test";
import assert from "node:assert/strict";
import { fixture } from "./helpers.mjs";

test("legacy thumbnails restore nested binary data without changing encrypted history", (t) => {
  const { store } = fixture(t),
    a = store.createAccount("A").id,
    phone = "15550000001@s.whatsapp.net",
    lid = "1234@lid",
    bytes = Buffer.alloc(4096, 173),
    // Explicit legacy representation also exercises databases opened by newer writers.
    image = {
      jpegThumbnail: bytes.toJSON(),
      metadata: [
        [null, 0, "sample", { __bytes: "AQI=" }],
        { type: "Buffer", data: [] },
        { type: "Buffer", data: "opaque" },
      ],
      ["__proto__"]: { sample: true },
    };
  store.saveMessage(a, {
    id: "legacy",
    fromMe: false,
    chatId: phone,
    timestamp: 1234,
    status: "RECEIVED",
    type: "imageMessage",
    text: "",
    raw: { message: { imageMessage: image } },
  });
  const expected = {
    ...image,
    jpegThumbnail: bytes,
    metadata: [
      [null, 0, "sample", Buffer.from([1, 2])],
      Buffer.alloc(0),
      { type: "Buffer", data: "opaque" },
    ],
  };
  const raw = () =>
    store.db.prepare("SELECT raw FROM messages WHERE account=?").get(a).raw;
  const before = raw();
  const first = store.inboxMessages(a, phone, 1)[0].raw.message.imageMessage;
  assert.deepEqual(first, expected);
  first.jpegThumbnail.fill(0);
  assert.deepEqual(
    store.messages(a, { id: "legacy", limit: 1, offset: 0 })[0].raw.message
      .imageMessage,
    expected,
  );
  assert.deepEqual(raw(), before);
  store.alias(a, phone, lid);
  assert.deepEqual(
    store.inboxMessages(a, lid, 1)[0].raw.message.imageMessage,
    expected,
  );
});

test("legacy avatars restore the original bytes only for the unexpired route", (t) => {
  const { store } = fixture(t),
    bytes = Buffer.alloc(65536, 173),
    photo = { bytes: bytes.toJSON(), mimeType: "image/jpeg" };
  store.put("meta-avatar", "a", "current", photo, Date.now() + 60000);
  store.put("meta-avatar", "b", "current", photo, Date.now() - 1);
  assert.deepEqual(store.get("meta-avatar", "a", "current"), {
    bytes,
    mimeType: photo.mimeType,
  });
  assert.equal(store.get("meta-avatar", "b", "current"), undefined);
});

test("QR sync versions restore fresh binary values per account without rewriting stored rows", (t) => {
  const { store } = fixture(t),
    a = store.createAccount("A").id,
    b = store.createAccount("B").id,
    id = "app-state-sync-version:regular",
    value = {
      version: 7,
      hash: Buffer.alloc(128, 173),
      indexValueMap: {
        first: { valueMac: Buffer.alloc(32, 1) },
        second: { valueMac: Buffer.alloc(32, 2) },
      },
    };
  store.put("auth", a, id, {
    ...value,
    indexValueMap: {
      ...value.indexValueMap,
      second: { valueMac: new Uint8Array(value.indexValueMap.second.valueMac) },
    },
  });
  const row = store.db.prepare(
    "SELECT data FROM slots WHERE kind='auth' AND account=? AND id=?",
  );
  const original = row.get(a, id).data;
  const read = store.get("auth", a, id);
  assert.deepEqual(read, value);
  read.indexValueMap.first.valueMac.fill(0);
  assert.deepEqual(store.get("auth", a, id), value);
  assert.deepEqual(row.get(a, id).data, original);
  assert.equal(store.get("auth", b, id), undefined);
});
