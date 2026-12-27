import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import test from "node:test";
import { AgentEvents } from "../dist/events.js";
import { fixture } from "./helpers.mjs";

test("only matching subscriptions validate access and queue live events", async (t) => {
  const { access, store } = fixture(t);
  const account = store.createAccount("A").id;
  const events = new AgentEvents(store, async (_url, body) => ({
    status: 200,
    body,
  }));
  const secret = "whsec_" + randomBytes(32).toString("base64");
  const p = access.identify(access.issue(account, ["read"]).token);
  const subscribe = (filter, owner = p) =>
    events.handle(
      "events/subscribe",
      {
        name: "whatsapp.message.received",
        arguments: { account, ...filter },
        delivery: {
          mode: "webhook",
          url: "https://agent.example.test/in",
          secret,
        },
      },
      owner,
    );
  const first = await subscribe({ newChat: true });
  const contact = await subscribe({ contact: "15550000002" });
  const reads = t.mock.method(store, "get");
  const message = { id: "repeat", chatId: "15550000001@s.whatsapp.net" };
  events.enqueue(account, message, false);
  assert.ok(
    !reads.mock.calls.some((call) => call.arguments[0] === "access-key"),
  );
  const every = await subscribe({});
  const matched = {
    ...message,
    id: "new",
    remoteJidAlt: "15550000002@s.whatsapp.net",
  };
  reads.mock.resetCalls();
  const enqueue = (m) =>
    store.transaction(() => events.enqueue(account, m, true));
  enqueue(matched);
  assert.equal(
    reads.mock.calls.filter((call) => call.arguments[0] === "access-key")
      .length,
    1,
  );
  events.enqueue(account, message, false);
  store.updateAccount(account, { epoch: 1 });
  enqueue({ ...matched, id: "stale" });
  assert.deepEqual(
    store.db
      .prepare("SELECT message,sub FROM agent_deliveries")
      .all()
      .map((r) => [r.message, r.sub])
      .sort(),
    [
      ["new", first.id],
      ["new", contact.id],
      ["new", every.id],
      ["repeat", every.id],
    ].sort(),
  );

  // A grant can expire before its callbacks, even within one transaction.
  store.updateAccount(account, { epoch: 0 });
  let now = Date.now(),
    callbacks = 0;
  t.mock.method(Date, "now", () => now);
  store.db
    .prepare("UPDATE slots SET expires=? WHERE kind='access-key' AND id=?")
    .run(now + 1, p.tokenHash);
  reads.mock.restore();
  const get = store.get.bind(store);
  t.mock.method(store, "get", (kind, ...args) => {
    if (kind === "agent-callback" && ++callbacks === 2) now++;
    return get(kind, ...args);
  });
  enqueue({ ...matched, id: "expiring" });
  assert.equal(
    store.db
      .prepare(
        "SELECT COUNT(*) n FROM agent_deliveries WHERE message='expiring'",
      )
      .get().n,
    1,
  );

  // A stale sibling invalidates only the owner that also granted it.
  t.mock.restoreAll();
  store.db
    .prepare("UPDATE slots SET expires=-1 WHERE kind='access-key' AND id=?")
    .run(p.tokenHash);
  const sibling = store.createAccount("B").id;
  const second = access.identify(
    access.issue(account, ["read"], 30, "Second", [account, sibling]).token,
  );
  const extra = await subscribe({}, second);
  enqueue({ ...matched, id: "both" });
  store.updateAccount(sibling, { epoch: 1 });
  enqueue({ ...matched, id: "one" });
  const recipients = (id) =>
    store.db
      .prepare("SELECT sub FROM agent_deliveries WHERE message=?")
      .all(id)
      .map((r) => r.sub)
      .sort();
  const original = [first.id, contact.id, every.id];
  assert.deepEqual(recipients("both"), [...original, extra.id].sort());
  assert.deepEqual(recipients("one"), original.sort());
});
