import assert from "node:assert/strict";
import test from "node:test";

// Represent each element by its complete markup, including attributes and descendants.
function fragment(...rows) {
  const nodes = [];
  for (const html of rows)
    nodes.push({
      siblings: nodes,
      html,
      isEqualNode(other) {
        return this.html === other?.html;
      },
      get nextSibling() {
        return this.siblings[this.siblings.indexOf(this) + 1] ?? null;
      },
      remove() {
        this.siblings.splice(this.siblings.indexOf(this), 1);
      },
    });
  return {
    nodes,
    get firstChild() {
      return nodes[0] ?? null;
    },
    append(next) {
      for (const item of next.nodes) {
        item.siblings = nodes;
        nodes.push(item);
      }
      next.nodes.length = 0;
    },
  };
}

test("inbox refresh compares live dates, messages and media before reusing a prefix", async (t) => {
  globalThis.document = {
    body: { dataset: {} },
    getElementById() {},
    addEventListener() {},
  };
  t.after(() => delete globalThis.document);
  const { updateLog } = await import("../public/messages.js");
  const date = "<p>Hoy</p>";
  const media = '<a href="/media/one">Foto</a>';
  const read = '<small class="mc-read">Leído</small>';
  const log = fragment(date, media, read);
  const [day, photo, status] = log.nodes;
  const refresh = (...rows) => {
    updateLog(log, fragment(...rows));
    assert.deepEqual(
      log.nodes.map((node) => node.html),
      rows,
    );
  };

  refresh(date, media, read);
  assert.equal(log.nodes[2], status);
  log.nodes[2].html = '<small class="mc-failed">Leído</small>';
  refresh(date, media, read);
  assert.equal(log.nodes[1], photo);
  assert.notEqual(log.nodes[2], status);
  refresh(date, '<a href="/media/two">Foto</a>');
  assert.equal(log.nodes[0], day);
  refresh("<p>Ayer</p>", media, read);
  refresh();
  refresh(date, read);
});
