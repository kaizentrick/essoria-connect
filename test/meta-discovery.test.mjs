import test from "node:test";
import assert from "node:assert/strict";
import { fixture } from "./meta-fixture.mjs";

test("agent discovery skips catalog counts while the channel page still summarizes history", async (t) => {
  const f = await fixture(t),
    {
      channels: [page, ig],
    } = await f.connect(),
    {
      store,
      portal: { meta },
    } = f.service,
    user = store.db.prepare("SELECT * FROM customers").get();
  meta.inbox.catalog(user.id, page.key, {
    conversation: "history",
    peer: "123456",
    stamp: Date.now(),
  });
  const summary = t.mock.method(meta.sync, "summary");
  const dashboard = await (await f.call("/api/app/me", f.session)).json();
  assert.equal(dashboard.agentChannelCount, 2);
  assert.equal(summary.mock.callCount(), 0);

  store.put("meta-profile", ig.key, "current", {
    checked: Date.now(),
    name: "Updated",
    status: "UNAVAILABLE",
  });
  const channel = meta.agentChannels(user).find((c) => c.route === ig.key);
  assert.equal(channel.name, "Updated");
  assert.equal(channel.connection, "blocked");
  assert.equal(summary.mock.callCount(), 0);

  const [visible] = (await f.view()).channels;
  assert.deepEqual(
    visible.channels.map((c) => c.sync.chats),
    [1, 0],
  );
});
