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
    agents: [
      { name: "Alpha", numberIds: ["b", "a", "a"] },
      { name: "Beta", numberIds: ["a"] },
      { name: "Gamma", numberIds: ["a"] },
      { name: "Delta", numberIds: ["a"] },
    ],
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
    "agent-guide": { content: { getElementById: () => null } },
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
  const cards = () =>
    nodes["workspace-content"].html.split('class="instance-card"').slice(1);
  const [a, b] = cards();
  assert.match(a, /4 agentes/);
  assert.deepEqual(
    Array.from(a.matchAll(/class="agent-initial"[^>]*>(.)/g), (m) => m[1]),
    ["A", "B", "G"],
  );
  assert.match(b, /1 agente/);
  me.numbers[1].state = "open";
  await refresh();
  assert.equal(renders, 2);
  assert.match(nodes["workspace-content"].html, /2 conectadas/);
  me.agents.shift();
  await refresh();
  assert.match(cards()[0], /3 agentes/);
  assert.match(cards()[1], /Sin agentes/);
  me.user.id = "other";
  await refresh();
  assert.equal(location.reload.mock.callCount(), 1);
  assert.deepEqual(focused, [true, true, true]);
  assert.equal(renders, 3);
});
