import assert from "node:assert/strict";
import test from "node:test";
import { Outbox } from "../dist/mail.js";
import { fixture } from "./helpers.mjs";

test("mail picks the oldest due job and rechecks the queue after each handoff", async (t) => {
  const { store } = fixture(t);
  const sent = [];
  const box = new Outbox(store, "https://example.test", async ({ to }) => {
    sent.push(to);
    if (sent.length === 1) box.cancel("cancel@example.test", true);
  });
  const now = Date.now();
  const schedule = store.db.prepare(
    "UPDATE mail_outbox SET created=?,due=? WHERE id=?",
  );
  for (const [name, created, due] of [
    ["later", -6, 60_000],
    ["missing", -5, -5],
    ["last", -1, -4],
    ["first", -4, -1],
    ["cancel", -3, -3],
    ["second", -2, -2],
  ]) {
    const id = box.enqueue(name + "@example.test", "welcome");
    schedule.run(now + created, now + due, id);
    if (name === "missing")
      store.db
        .prepare("DELETE FROM slots WHERE kind='auth-mail' AND id=?")
        .run(id);
  }
  box.start();
  await box.active;
  await box.stop();
  assert.deepEqual(sent, [
    "first@example.test",
    "second@example.test",
    "last@example.test",
  ]);
  assert.deepEqual(
    store.db
      .prepare("SELECT state FROM mail_outbox ORDER BY created")
      .all()
      .map((r) => r.state),
    ["queued", "expired", "accepted", "accepted", "accepted"],
  );
});
