import test from "node:test";
import assert from "node:assert/strict";
import QRCode from "qrcode";
import { fixture, textResult } from "./helpers.mjs";

const poll = (f, account, p = f.access.owner()) =>
  f.tools.execute("whatsapp_pairing_get", { account }, p);
const rotate = (socket, qr) => socket.emit({ "connection.update": { qr } });

test("pairing polls share one PNG per account and generation but always check access and expiry", async (t) => {
  const f = fixture(t),
    a = f.store.createAccount("A").id,
    b = f.store.createAccount("B").id;
  await f.sessions.start(a);
  await f.sessions.start(b);
  const [first, second] = f.fake.sockets;
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: Date.now() });
  const render = t.mock.method(QRCode, "toDataURL");
  await rotate(first, "sample A");
  await rotate(second, "sample B");
  const [left, right] = await Promise.all([poll(f, a), poll(f, a)]);
  const png = left.content[1].data;
  assert.ok(png && png === right.content[1].data);
  assert.equal(render.mock.callCount(), 1);
  assert.throws(() => {
    f.sessions.qr(a).value = "changed";
  }, TypeError);
  left.content[1].data = "";
  t.mock.timers.tick(2000);
  const next = await poll(f, a);
  assert.ok(next.content[1].data === png);
  assert.deepEqual(textResult(next), {
    ...textResult(left),
    expiresInMs: 41000,
  });
  assert.equal(render.mock.callCount(), 1);
  const denied = await poll(f, a, { ...f.access.owner(), accountId: b });
  assert.ok(denied.isError && denied.content.length === 1);
  const other = await poll(f, b);
  assert.ok(other.content[1].data !== png);
  assert.equal(render.mock.callCount(), 2);
  await rotate(first, "new sample");
  t.mock.timers.tick(41000);
  const expired = await poll(f, b);
  assert.equal(textResult(expired).qr, null);
  assert.equal(expired.content.length, 1);
  const fresh = await poll(f, a);
  assert.ok(fresh.content[1].data !== png);
  assert.equal(textResult(fresh).expiresInMs, 2000);
  assert.equal(render.mock.callCount(), 3);
});

test("pairing retries failed renders and withholds images invalidated while rendering", async (t) => {
  const f = fixture(t),
    id = f.store.createAccount("A").id;
  await f.sessions.start(id);
  const socket = f.fake.sockets[0];
  await rotate(socket, "sample");
  const render = t.mock.method(QRCode, "toDataURL");
  render.mock.mockImplementationOnce(async () => {
    throw new Error("render failed");
  });
  assert.ok((await poll(f, id)).isError);
  assert.ok((await poll(f, id)).content[1].data);
  for (const change of ["rotate", "expire", "disconnect"]) {
    await rotate(socket, "pending");
    const gate = Promise.withResolvers();
    render.mock.mockImplementationOnce(() => gate.promise);
    const reading = poll(f, id);
    if (change === "rotate") await rotate(socket, "replacement");
    else if (change === "expire") {
      // The expiry timer hasn't fired yet, but the wall clock reached the limit.
      t.mock.timers.enable({
        apis: ["Date"],
        now: f.sessions.qr(id).expiresAt,
      });
    } else await f.sessions.disconnect(id);
    gate.resolve("data:image/png;base64,invalidated");
    const stale = await reading;
    if (change === "expire") t.mock.timers.reset();
    assert.equal(stale.content.length, 1);
    assert.equal(textResult(stale).qr, null);
    assert.equal(
      textResult(stale).state,
      change === "disconnect" ? "paused" : "qr",
    );
  }
});
