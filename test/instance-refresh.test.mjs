import assert from "node:assert/strict";
import test from "node:test";

test("directory refresh still checks the session and redraws changed instances", async (t) => {
  const me = {
    user: { id: "owner", name: "Owner" },
    billing: { accessActive: true, numberLimit: 2 },
    numbers: [
      { id: "a", state: "open" },
      { id: "b", state: "paused" },
    ],
    agents: [],
  };
  let renders = 0;
  const focused = [];
  const button = {
    setAttribute() {},
    removeAttribute() {},
    focus() {
      focused.push(!this.disabled);
    },
  };
  const nodes = {
    "workspace-content": {
      set innerHTML(html) {
        renders++;
        this.html = html;
      },
    },
    "refresh-instances": button,
    "find-instance": { dispatchEvent() {} },
    "filter-instance": {},
  };
  const globals = {
    window: { addEventListener() {} },
    location: { search: "", reload: t.mock.fn() },
    sessionStorage: { getItem() {} },
    document: {
      body: { dataset: { route: "/app/conexiones" } },
      addEventListener() {},
      getElementById: (id) => (id.endsWith("-form") ? null : (nodes[id] ?? {})),
    },
  };
  Object.assign(globalThis, globals);
  t.after(() => {
    for (const key in globals) delete globalThis[key];
  });
  t.mock.method(globalThis, "setInterval", () => {});
  const fetch = t.mock.method(globalThis, "fetch", async () =>
    Response.json(me),
  );
  await import("../public/workspace.js");
  await new Promise((resolve) => setImmediate(resolve));
  const refresh = () => button.onclick({ currentTarget: button });
  await refresh();
  assert.equal(fetch.mock.callCount(), 2);
  assert.equal(renders, 1);
  me.numbers[1].state = "open";
  await refresh();
  assert.equal(renders, 2);
  assert.match(nodes["workspace-content"].html, /2 conectadas/);
  me.user.id = "other";
  await refresh();
  assert.equal(location.reload.mock.callCount(), 1);
  assert.deepEqual(focused, [true, true]);
  assert.equal(renders, 2);
});
