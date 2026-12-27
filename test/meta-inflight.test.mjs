import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { MetaInbox } from "../dist/meta-inbox.js";
import { fb, fixture } from "./meta-fixture.mjs";
import { fixture as local } from "./helpers.mjs";

test("only a matching in-flight route retains receipts that precede the send response", async (t) => {
  const f = await fixture(t);
  const {
    channels: [page],
  } = await f.connect();
  await f.hook(fb());
  const [one] = await f.thread(page.key);
  const receipts = f.service.store.db.prepare(
    "SELECT COUNT(*) AS n FROM slots WHERE kind='meta-receipt'",
  );
  const deliver = async (payload, id) => {
    const event = payload.entry[0].messaging[0];
    delete event.message;
    event.delivery = { mids: [id] };
    assert.equal((await f.hook(payload)).status, 200);
  };
  f.intercept(async (url) => {
    if (!url.pathname.endsWith("/12345/messages")) return;
    await deliver(fb("instagram", "99001"), "other");
    assert.equal(receipts.get().n, 0);
    await deliver(fb(), "early");
    assert.equal(receipts.get().n, 1);
    return Response.json({ message_id: "early" });
  });
  const result = await f.api("send", {
    route: page.key,
    thread: one.thread,
    requestId: randomUUID(),
    text: "Gracias",
  });
  assert.equal((await result.json()).status, "delivered");
  await deliver(fb(), "unrelated");
  assert.equal(receipts.get().n, 0);
});

test("a full database still recovers interrupted sends without the optional index", (t) => {
  const { store } = local(t);
  const { db } = store;
  db.exec(
    "CREATE TABLE customers(id TEXT PRIMARY KEY); INSERT INTO customers VALUES('c')",
  );
  new MetaInbox(store);
  db.exec(`DROP INDEX meta_inflight; VACUUM;
    INSERT INTO meta_messages VALUES('one','c','r','t',${Date.now()},1,NULL,'sending',1)`);
  const pages = db.prepare("PRAGMA page_count").get().page_count;
  db.exec(`PRAGMA max_page_count=${pages}`);
  const warning = t.mock.method(console, "warn", () => {});
  db.exec("BEGIN");
  new MetaInbox(store);
  db.exec("ROLLBACK");
  assert.equal(warning.mock.callCount(), 0);
  new MetaInbox(store);
  assert.equal(warning.mock.callCount(), 1);
  assert.equal(
    db.prepare("SELECT status FROM meta_messages").get().status,
    "uncertain",
  );
});
