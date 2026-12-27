import assert from "node:assert/strict";
import test from "node:test";
import { assetKey } from "../dist/meta-graph.js";
import { fixture } from "./meta-fixture.mjs";

test("Page ownership is checked again after subscribing without opening unrelated channels", async (t) => {
  const f = await fixture(t);
  const { store } = f.service;
  const flow = await f.start("pages");
  await flow.finish();
  const { key } = (await f.view()).pending[0];
  const page = {
    kind: "pages",
    id: "12345",
    parent: "12345",
    expires: Date.now() + 86400000,
  };
  const unrelated = { ...page, id: "30000", parent: "30000" };
  store.put("meta-channel", "other", assetKey(unrelated), unrelated);
  const reads = t.mock.method(store, "get");
  f.intercept((url, init) => {
    if (url.pathname.endsWith("/subscribed_apps") && init.method === "POST")
      store.put("meta-channel", "other", key, page);
  });
  // The first call loses a race during subscribe. The next must fail before subscribe.
  for (let i = 0; i < 2; i++) {
    const response = await f.api("connect", { key });
    assert.equal(response.status, 400);
    assert.match(await response.text(), /otro espacio/);
  }
  assert.deepEqual(
    f.calls
      .filter((c) => c.path.endsWith("/subscribed_apps"))
      .map((c) => c.method),
    ["POST", "DELETE"],
  );
  assert.ok(
    !reads.mock.calls.some(
      ({ arguments: [kind, , id] }) => kind === "meta-channel" && id !== key,
    ),
  );
  assert.deepEqual(store.get("meta-channel", "other", key), page);
  assert.equal((await f.view()).channels.length, 0);
});

test("different WhatsApp numbers under one business account still share ownership", async (t) => {
  const f = await fixture(t);
  const flow = await f.start("existing");
  await flow.finish();
  const { key } = (await f.view()).pending[0];
  const sibling = { kind: "whatsapp", id: "44444", parent: "22222" };
  f.service.store.put("meta-channel", "other", assetKey(sibling), sibling);
  const response = await f.api("connect", { key });
  assert.equal(response.status, 400);
  assert.match(await response.text(), /otro espacio/);
  assert.ok(!f.calls.some((c) => c.path.endsWith("subscribed_apps")));
});

test("a Page grant with a different parent still checks the whole subscription group", async (t) => {
  const f = await fixture(t);
  const { store } = f.service;
  const flow = await f.start("pages");
  await flow.finish();
  const { key } = (await f.view()).pending[0];
  const { account, id, expires } = store.db
    .prepare("SELECT account,id,expires FROM slots WHERE kind='meta-grant'")
    .get();
  const grant = store.get("meta-grant", account, id);
  const owner = { kind: "pages", id: "54321", parent: "54321" };
  grant.assets[0].parent = owner.id;
  store.put("meta-grant", account, id, grant, expires);
  store.put("meta-channel", "other", assetKey(owner), owner);
  const response = await f.api("connect", { key });
  assert.equal(response.status, 400);
  assert.match(await response.text(), /otro espacio/);
  assert.ok(!f.calls.some((c) => c.path.endsWith("/subscribed_apps")));
});

test("disconnect skips unrelated channels for Pages and keeps shared WhatsApp subscriptions", async (t) => {
  const f = await fixture(t);
  f.service.portal.meta.sync.stop();
  const page = await f.connect();
  const phone = await f.connect("existing");
  const { store } = f.service;
  const { account } = store.db
    .prepare("SELECT account FROM slots WHERE kind='meta-channel' AND id=?")
    .get(phone.key);
  const sibling = {
    ...store.get("meta-channel", account, phone.key),
    id: "44444",
  };
  store.put("meta-channel", account, assetKey(sibling), sibling);
  const disconnect = async (key) =>
    (await (await f.api("disconnect", { key, confirm: true })).json()).remote;
  const reads = t.mock.method(store, "get");
  assert.equal(await disconnect(page.key), "removed");
  assert.ok(
    !reads.mock.calls.some(
      ({ arguments: [kind, , id] }) =>
        kind === "meta-channel" && id !== page.key,
    ),
  );
  assert.equal(await disconnect(phone.key), "shared");
  assert.equal(f.calls.filter((c) => c.method === "DELETE").length, 1);
  assert.deepEqual(
    store.get("meta-channel", account, assetKey(sibling)),
    sibling,
  );
});
