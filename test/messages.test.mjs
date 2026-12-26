import assert from "node:assert/strict";
import test from "node:test";

test("inbox refresh preserves unchanged elements and replaces edited or removed messages", async (t) => {
  globalThis.document = {
    body: { dataset: {} },
    getElementById() {},
    addEventListener() {},
  };
  t.after(() => delete globalThis.document);
  const { updateLog } = await import("../public/messages.js");
  const writes = [];
  const log = {
    childElementCount: 0,
    set innerHTML(html) {
      writes.push(["replace", html]);
    },
    lastElementChild: { remove: () => writes.push(["remove"]) },
    insertAdjacentHTML: (...args) => writes.push(args),
  };
  const rows = ["<p>Hoy</p>", "<div>Uno</div>", "<div>Dos</div>"];
  updateLog(log, rows);
  log.childElementCount = rows.length;
  updateLog(log, rows.slice());
  updateLog(log, [rows[0], rows[1], "<div>Leído</div>"]);
  updateLog(log, rows.slice(0, 2));
  log.childElementCount = 2;
  updateLog(log, rows);
  log.childElementCount = 3;
  updateLog(log, ["<p>Ayer</p>", ...rows.slice(1)]);
  assert.deepEqual(writes, [
    ["replace", rows.join("")],
    ["remove"],
    ["beforeend", "<div>Leído</div>"],
    ["remove"],
    ["beforeend", rows[2]],
    ["replace", "<p>Ayer</p>" + rows.slice(1).join("")],
  ]);
});
