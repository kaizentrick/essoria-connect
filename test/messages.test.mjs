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

test("only an unchanged inbox page for the same request can reuse its data", async (t) => {
  const events = [];
  globalThis.document = {
    body: { dataset: { route: "/app/mensajes" } },
    addEventListener() {},
    getElementById() {},
    dispatchEvent: (event) => events.push(event.type),
  };
  t.after(() => delete globalThis.document);
  const { request } = await import("../public/essoria.js");
  const path = "/api/app/qr/threads?route=one&offset=0";
  const poll = (prior, url = path) => request(url, undefined, undefined, prior);
  const page = (label, etag) =>
    Response.json({ items: [{ label }] }, { headers: etag ? { etag } : {} });
  const tag = 'W/"one"';
  let next = page("first", tag);
  const fetch = t.mock.method(globalThis, "fetch", async () => next);
  const sent = () => fetch.mock.calls.at(-1).arguments[1];
  const first = await poll(null);
  assert.equal(sent().cache, "no-store");
  next = new Response(null, { status: 304 });
  assert.equal(await poll(first), first);
  assert.equal(sent().headers["If-None-Match"], tag);
  assert.equal(sent().headers["Cache-Control"], "no-store");
  for (const url of [
    path + "&q=y",
    path.replace("one", "two"),
    path.replace("qr", "meta"),
  ]) {
    await assert.rejects(poll(first, url));
    assert.equal(sent().headers["If-None-Match"], undefined);
  }
  await assert.rejects(poll(null));
  await assert.rejects(poll({ path, etag: tag }));
  next = page("new", '"two"');
  assert.equal((await poll(first)).value.items[0].label, "new");
  next = page("same");
  const untagged = await poll(null);
  next = page("same");
  assert.equal(await poll(untagged), untagged);
  assert.equal(sent().headers["If-None-Match"], undefined);
  next = new Response(null, { status: 401 });
  await assert.rejects(poll(first));
  assert.deepEqual(events, ["sessionexpired"]);
});
