import assert from "node:assert/strict";
import test from "node:test";

test("agent grants keep directory numbering, order and separate permissions on refresh", async (t) => {
  const me = {
    user: { name: "Owner" },
    billing: { accessActive: true },
    numbers: [{ id: "a" }, { id: "b", label: "B & C" }, { id: "c" }],
    agents: [
      {
        name: "First",
        provider: "openai",
        numberIds: ["c", "b", "b"],
        permissions: ["read"],
      },
      {
        name: "Second",
        provider: "openai",
        numberIds: ["b", "missing"],
        permissions: ["send"],
      },
    ],
  };
  let refresh;
  const list = { querySelectorAll: () => [] };
  const nodes = {
    "agent-list": list,
    "agent-guide": { content: { getElementById: () => null, cloneNode() {} } },
    conectar: { append() {} },
  };
  const globals = {
    window: {
      addEventListener(type, fn) {
        if (type === "pageshow") refresh = () => fn({ persisted: true });
      },
    },
    location: { search: "", hash: "" },
    sessionStorage: { getItem() {} },
    document: {
      body: { dataset: { route: "/app/agentes" } },
      addEventListener() {},
      getElementById: (id) =>
        !id || id.endsWith("-form") ? null : (nodes[id] ?? {}),
    },
  };
  Object.assign(globalThis, globals);
  t.after(() => {
    for (const key in globals) delete globalThis[key];
  });
  t.mock.method(globalThis, "setInterval", () => {});
  t.mock.method(globalThis, "fetch", async () => Response.json(me));
  await import("../public/workspace.js");
  const grants = async () => {
    await new Promise((resolve) => setImmediate(resolve));
    return Array.from(
      list.innerHTML.matchAll(/WhatsApp QR · ([^<]+)<\/a><span>([^<]+)/g),
      (m) => [m[1], m[2]],
    );
  };
  assert.deepEqual(await grants(), [
    ["B &amp; C", "Solo lectura"],
    ["Número 3", "Solo lectura"],
    ["B &amp; C", "Leer y enviar"],
  ]);
  me.agents[0].numberIds = ["a"];
  me.agents[1].numberIds = ["missing"];
  refresh();
  assert.deepEqual(await grants(), [["Número principal", "Solo lectura"]]);
  assert.equal(list.innerHTML.match(/class="dot-alerts"/g).length, 1);
});
