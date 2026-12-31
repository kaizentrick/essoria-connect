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

async function qrInbox(t) {
  const picker = { selectedOptions: [], focus() {} };
  const nodes = {
    "mc-channel": picker,
    "mc-inbox": { classList: { toggle() {} } },
    "mc-search": {},
    "mc-room": {},
    "mc-reconnect": {},
    "mc-threads": {},
    "mc-history-state": {},
    "mc-view": {},
  };
  const globals = {
    document: {
      body: { dataset: { route: "/app/mensajes" } },
      addEventListener() {},
      getElementById: (id) => nodes[id],
      querySelectorAll: () => [],
    },
    window: { addEventListener() {} },
    history: { replaceState() {} },
    location: { pathname: "/app/mensajes", search: "" },
  };
  Object.assign(globalThis, globals);
  t.after(() => {
    for (const key in globals) delete globalThis[key];
  });
  const reads = [];
  t.mock.method(globalThis, "fetch", async (url, { signal }) => {
    if (url === "/api/app/meta")
      return Response.json({ enabled: false, channels: [], pending: [] });
    reads.push({ url, signal });
    return new Promise(() => {});
  });
  const { messages } = await import("../public/messages.js");
  await messages({
    root: { addEventListener() {}, isConnected: true },
    escape: String,
    icon: String,
    me: {
      billing: { accessActive: true },
      numbers: ["one", "two"].map((id) => ({
        id,
        state: "open",
        history: { status: "available", chats: 512, messages: 46155 },
      })),
    },
    numberName: (n) => n.id,
    instanceUrl: (n) => "/" + n.id,
    stateText: String,
  });
  return { picker, nodes, reads };
}

test("the QR inbox separates available history from the connection and a phone-wide percentage", async (t) => {
  const { nodes } = await qrInbox(t);
  assert.equal(
    nodes["mc-history-state"].textContent,
    "open · 512 chats · Historial disponible",
  );
});

test("QR search runs a completed paste immediately and still coalesces typing", async (t) => {
  const { nodes, reads } = await qrInbox(t);
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const input = (value, inputType, isComposing = false) =>
    nodes["mc-search"].oninput({ target: { value }, inputType, isComposing });

  input("Mar", "insertText");
  input("María", "insertFromPaste", true);
  assert.equal(reads.length, 1);
  input("+1 555", "insertFromPaste");
  assert.equal(
    reads[1].url,
    "/api/app/qr/threads?route=one&offset=0&q=%2B1+555",
  );
  t.mock.timers.tick(300);
  assert.equal(reads.length, 2);
  input("M", "insertText");
  input("Ma", "insertText");
  assert.equal(reads[1].signal.aborted, true);
  assert.equal(reads.length, 2);
  t.mock.timers.tick(300);
  assert.equal(reads[2].url, "/api/app/qr/threads?route=one&offset=0&q=Ma");
  assert.equal(reads.length, 3);
});

test("switching QR numbers clears the old conversation and cancels its read without rebuilding the picker", async (t) => {
  const { picker, nodes, reads } = await qrInbox(t);
  nodes["mc-search"].value = "old";
  nodes["mc-threads"].innerHTML = "old";
  nodes["mc-view"].innerHTML = "mounted";
  picker.onchange({ target: { value: "two" } });
  assert.equal(reads[0].signal.aborted, true);
  assert.equal(reads[1].url, "/api/app/qr/threads?route=two&offset=0");
  assert.equal(nodes["mc-view"].innerHTML, "mounted");
  assert.equal(nodes["mc-search"].value, "");
  assert.equal(nodes["mc-reconnect"].href, "/two");
  assert.match(nodes["mc-room"].innerHTML, /two/);
  assert.doesNotMatch(nodes["mc-threads"].innerHTML, /old/);
});
