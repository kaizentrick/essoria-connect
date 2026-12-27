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
  const subscribe = (filter) =>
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
      p,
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
  events.enqueue(account, matched, true);
  events.enqueue(account, message, false);
  store.updateAccount(account, { epoch: 1 });
  events.enqueue(account, { ...matched, id: "stale" }, true);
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
});
