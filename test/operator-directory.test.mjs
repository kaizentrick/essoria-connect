import test from "node:test";
import assert from "node:assert/strict";
import { adminJs } from "../dist/admin.js";
import { createUserDirectory } from "../public/operator-users.js";

function dashboardDocument(t) {
  const element = () => ({
    dataset: {},
    value: "",
    options: [],
    reset() {},
    close() {},
    append() {},
    setAttribute() {},
    removeAttribute() {},
    querySelector() {
      return this;
    },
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
  globalThis.document = {
    createElement: element,
    getElementById: byId,
    addEventListener() {},
  };
  t.after(() => delete globalThis.document);
  return byId;
}

test("reopening the dashboard with a fresh history entry restores the section without replaying the key", async (t) => {
  const storage = new Map(),
    calls = [];
  globalThis.history = { state: null };
  globalThis.sessionStorage = {
    getItem: (key) => storage.get(key) ?? null,
    setItem: (key, value) => storage.set(key, value),
    removeItem: (key) => storage.delete(key),
  };
  t.after(() => {
    delete globalThis.sessionStorage;
    delete globalThis.history;
    delete globalThis.window;
  });
  t.mock.method(globalThis, "fetch", async (url, { method, headers }) => {
    if (url === "/api/operator/session") {
      calls.push([method, headers]);
      return Response.json({
        operator: true,
        tools: [],
        ...(method === "POST" && { tab: "tab-id" }),
      });
    }
    if (url.startsWith("/api/operator/support"))
      return Response.json({
        counts: { open: 0, in_progress: 0, resolved: 0 },
        requests: [],
      });
    return Response.json({ users: [] });
  });
  const assets = new URL("../public/", import.meta.url);
  const source = adminJs.replaceAll('"/assets/', '"' + assets.href);
  const script =
    "data:text/javascript;base64," + Buffer.from(source).toString("base64");
  const settle = () => new Promise((resolve) => setImmediate(resolve));
  async function open(index) {
    const byId = dashboardDocument(t);
    globalThis.window = new EventTarget();
    await import(script + "#" + index);
    await settle();
    return byId;
  }
  const first = await open(1);
  first("access-key").value = "test-only";
  first("login").onsubmit({ preventDefault() {} });
  await settle();
  first("show-support").onclick();
  window.dispatchEvent(new Event("pagehide"));
  assert.deepEqual(
    [...storage.values()].map((v) => JSON.parse(v)),
    [{ tab: "tab-id", section: "support" }],
  );
  const next = await open(2);
  assert.equal(next("login").hidden, true);
  assert.equal(next("support").hidden, false);
  await next("operator-exit").onclick();
  assert.equal(storage.size, 0);
  assert.equal((await open(3))("login").hidden, false);
  assert.deepEqual(calls, [
    ["POST", { Authorization: "Bearer test-only" }],
    ["GET", { "X-Essoria-Dashboard": "tab-id" }],
    ["DELETE", { "X-Essoria-Dashboard": "tab-id" }],
  ]);
});

test("the first 20 registrations stay readable while older users load", async (t) => {
  const byId = dashboardDocument(t);
  const users = Array.from({ length: 50 }, (_, i) => ({
    email: `u${i}@example.test`,
    name: i === 30 ? "KaizenTrick" : "Persona " + i,
    referral: i === 25 ? "kaizentrick" : null,
    billing: { qrUsed: 0 },
    numbers: [],
    officialPhones: [],
    usage: { cycle: "trial", requests: 0, monthlyLimit: 5000 },
  }));
  const next = Promise.withResolvers(),
    pending = Promise.withResolvers();
  t.mock.method(globalThis, "fetch", async (url, options) => {
    assert.equal(options.headers["X-Essoria-Dashboard"], "test");
    assert.notEqual(options.credentials, "omit");
    if (!url.includes("?before=")) return Response.json({ users, next: "1.1" });
    pending.resolve();
    return next.promise;
  });
  const directory = createUserDirectory({}, assert.fail);
  directory.clear();
  const loading = directory.load({ "X-Essoria-Dashboard": "test" });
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
  const search = byId("user-search");
  assert.equal(search.disabled, false);
  search.value = "example";
  search.oninput();
  const closed = rows.children[0];
  assert.equal(closed.open, false);
  assert.match(byId("users-status").textContent, /^51 de 51 /);

  search.value = "u";
  search.oninput();
  assert.equal(rows.children[0], closed);
  assert.match(byId("users-status").textContent, /^50 de 51 /);
  search.value = "u1";
  search.oninput();
  assert.notEqual(rows.children[0], closed);
  assert.equal(rows.childElementCount, 11);
  search.value = "KaizenTrick";
  search.oninput();
  assert.equal(rows.childElementCount, 2);
  search.value = "ref=kaizentrick";
  search.oninput();
  assert.equal(rows.childElementCount, 1);
  assert.match(byId("users-status").textContent, /^1 de 51 /);

  directory.clear();
  assert.equal(rows.childElementCount, 0);
  assert.equal(byId("user-directory").hidden, true);
});

test("the operator can stop only pending setup emails after the directory finishes loading", async (t) => {
  const buttons = [];
  dashboardDocument(t);
  const make = document.createElement;
  document.createElement = (tag) => {
    const node = make();
    if (tag === "button") buttons.push(node);
    return node;
  };
  const calls = [];
  globalThis.confirm = () => true;
  t.after(() => delete globalThis.confirm);
  const job = "a".repeat(64);
  t.mock.method(globalThis, "fetch", async (url, options) => {
    if (url === "/api/operator/users")
      return Response.json({
        users: [
          {
            email: "person@example.test",
            billing: { qrUsed: 0 },
            numbers: [],
            officialPhones: [],
            usage: { cycle: "trial", requests: 0 },
            setupJob: job,
          },
        ],
      });
    calls.push([
      url,
      options.method,
      options.headers["X-Essoria-Dashboard"],
      JSON.parse(options.body),
    ]);
    return new Response(null, { status: 204 });
  });
  const directory = createUserDirectory({}, assert.fail);
  directory.clear();
  await directory.load({ "X-Essoria-Dashboard": "test" });
  const stop = buttons.find(
    (b) => b.textContent === "Detener correos de ayuda",
  );
  await stop.onclick();
  await stop.onclick();
  assert.deepEqual(calls, [
    ["/api/operator/users/stop-setup", "POST", "test", { job }],
  ]);
  assert.equal(stop.textContent, "Correos de ayuda detenidos");
});
