import assert from "node:assert/strict";
import test from "node:test";
import { routeKey } from "../dist/meta-graph.js";
import { MetaInbox } from "../dist/meta-inbox.js";
import { hash } from "../dist/store.js";
import { fixture } from "./helpers.mjs";
import { fb } from "./meta-fixture.mjs";

test("social watermarks follow the linked customer, thread and timestamp without regressing receipts", (t) => {
  const { store } = fixture(t),
    { db } = store;
  db.exec(
    "CREATE TABLE customers(id TEXT PRIMARY KEY); INSERT INTO customers VALUES('a'),('b')",
  );
  const inbox = new MetaInbox(store),
    route = routeKey("messenger", "12345"),
    now = Date.now(),
    link = (customer) =>
      store.put("meta-route", "", route, { customer, key: "page", since: now }),
    add = db.prepare(
      "INSERT INTO meta_messages VALUES(?,?,?,?,?,?,NULL,'accepted',1)",
    );
  for (const [id, customer, peer, stamp, outgoing] of [
    ["one", "a", "66001", now, 1],
    ["two", "a", "66001", now, 1],
    ["future", "a", "66001", now + 1, 1],
    ["peer", "a", "66002", now, 1],
    ["incoming", "a", "66001", now, 0],
    ["other", "b", "66001", now, 1],
  ])
    add.run(id, customer, route, hash(route + ":" + peer), stamp, outgoing);
  const changed = () =>
    db
      .prepare(
        "SELECT id,status FROM meta_messages WHERE status<>'accepted' ORDER BY id",
      )
      .all()
      .map(({ id, status }) => [id, status]);
  const apply = (type) => {
    const payload = fb();
    const event = payload.entry[0].messaging[0];
    delete event.message;
    event[type] = { watermark: now };
    inbox.ingest(payload);
  };
  apply("read");
  assert.deepEqual(changed(), []);
  link("a");
  apply("delivery");
  assert.deepEqual(changed(), [
    ["one", "delivered"],
    ["two", "delivered"],
  ]);
  apply("read");
  apply("delivery");
  assert.deepEqual(changed(), [
    ["one", "read"],
    ["two", "read"],
  ]);
  link("b");
  apply("delivery");
  assert.deepEqual(changed(), [
    ["one", "read"],
    ["other", "delivered"],
    ["two", "read"],
  ]);
});
