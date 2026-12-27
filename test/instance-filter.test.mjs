import assert from "node:assert/strict";
import test from "node:test";

test("instance search changes visibility only for cards entering or leaving the results", async (t) => {
  const writes = [];
  const cards = [0, 1].map((index) => {
    let hidden = false;
    return {
      get hidden() {
        return hidden;
      },
      set hidden(value) {
        writes.push(index);
        hidden = value;
      },
    };
  });
  const search = { value: "" },
    state = { value: "" };
  const nodes = {
    "workspace-content": { querySelectorAll: () => cards },
    "find-instance": search,
    "filter-instance": state,
    "no-results": {},
  };
  const globals = {
    window: { addEventListener() {} },
    location: { search: "" },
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
  t.mock.method(globalThis, "fetch", async () =>
    Response.json({
      billing: { accessActive: true, numberLimit: 2 },
      numbers: [
        { id: "a", label: "Clínica", state: "open" },
        {
          id: "b",
          label: "Tienda",
          selfJid: "15550000002@s.whatsapp.net",
          state: "paused",
        },
      ],
      agents: [],
    }),
  );
  await import("../public/workspace.js");
  await new Promise((resolve) => setImmediate(resolve));
  search.value = "cli";
  search.oninput();
  search.value = "clinica";
  search.oninput();
  assert.deepEqual(writes, [1]);
  search.value = "+1 555 000 0002";
  search.oninput();
  assert.deepEqual(
    cards.map((card) => card.hidden),
    [true, false],
  );
  state.value = "open";
  state.onchange();
  assert.equal(nodes["no-results"].hidden, false);
});
