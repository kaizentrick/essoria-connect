import test from "node:test";
import assert from "node:assert/strict";
import { createUserDirectory } from "../public/operator-users.js";

test("the first 20 registrations stay readable while older users load", async (t) => {
  const element = () => ({
    dataset: {},
    value: "",
    append() {},
    setAttribute() {},
    removeAttribute() {},
    querySelectorAll: () => [],
    replaceChildren(...nodes) {
      this.children = nodes;
      this.childElementCount = nodes.length;
    },
  });
  const nodes = new Map();
  function byId(id) {
    if (!nodes.has(id)) nodes.set(id, element());
    return nodes.get(id);
  }
  globalThis.document = { createElement: element, getElementById: byId };
  t.after(() => delete globalThis.document);
  const users = Array.from({ length: 50 }, (_, i) => ({
    email: `u${i}@example.test`,
    billing: {},
    numbers: [],
    officialPhones: [],
    usage: { requests: 0 },
  }));
  const next = Promise.withResolvers(),
    pending = Promise.withResolvers();
  t.mock.method(globalThis, "fetch", async (url) => {
    if (!url.includes("?before=")) return Response.json({ users, next: "1.1" });
    pending.resolve();
    return next.promise;
  });
  const directory = createUserDirectory({}, assert.fail);
  directory.clear();
  const loading = directory.load("test");
  await pending.promise;
  const rows = byId("user-rows");
  assert.equal(rows.childElementCount, 20);
  assert.equal(byId("user-directory").hidden, false);
  assert.equal(byId("user-totals").hidden, true);
  assert.equal(byId("user-pages").hidden, true);
  assert.equal(byId("user-search").disabled, true);
  const first = rows.children[0];
  first.open = true;
  next.resolve(
    Response.json({ users: [{ ...users[0], email: "last@example.test" }] }),
  );
  await loading;
  assert.equal(rows.children[0], first);
  assert.equal(first.open, true);
  assert.equal(byId("registered-count").textContent, "51");
  assert.equal(byId("user-pages").hidden, false);
  assert.equal(byId("user-search").disabled, false);
});
