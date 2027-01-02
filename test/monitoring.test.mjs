import { test } from "node:test";
import { spawnSync } from "node:child_process";
import assert from "node:assert/strict";
import { gunzipSync } from "node:zlib";
import {
  mkdtempSync,
  rmSync,
  mkdirSync,
  writeFileSync,
  statSync,
  readFileSync,
  existsSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Diagnostics, unexpected } from "../dist/diagnostics.js";
import { monitoring } from "../dist/monitoring.js";
import { initialize, loadConfig } from "../dist/config.js";
import { Service } from "../dist/service.js";
import { fakeDriver, fixture as sessionFixture } from "./helpers.mjs";
import { Connections } from "../dist/connections.js";

const origin = "https://essoria.example";
const browser = {
  section: "inbox",
  kind: "TypeError",
  file: "messages.js",
  line: 76,
  column: 20,
  test: false,
};
const dirFor = (t) => {
  const dir = mkdtempSync(join(tmpdir(), "essoria-diagnostics-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
};

test("Sentry logs and PostHog share a safe connection reference, escalating only recurrent outages", async (t) => {
  const sentry = [],
    batches = [];
  const revision = "c".repeat(40);
  const d = monitoring(
    dirFor(t),
    {
      SENTRY_DSN: "https://" + "a".repeat(32) + "@o1.ingest.us.sentry.io/1",
      POSTHOG_HOST: "https://us.i.posthog.com",
      POSTHOG_PROJECT_TOKEN: "phc_" + "b".repeat(32),
      ESSORIA_REVISION: revision,
    },
    {
      transport: () => ({
        send: async (envelope) => {
          sentry.push(...envelope[1]);
          return { statusCode: 200 };
        },
        flush: async () => true,
      }),
      fetch: async (_url, options) => {
        const data = Buffer.from(options.body);
        batches.push(
          JSON.parse((data[0] === 31 ? gunzipSync(data) : data).toString()),
        );
        return Response.json({ results: {} });
      },
    },
  );
  const { store } = sessionFixture(t);
  const watch = new Connections(store, { enabled: false }, d.track);
  const first = "SENTINEL-device",
    owner = "SENTINEL-owner";
  const record = (key, change, reason, ms) =>
    watch.record(owner, key, "qr", change, reason, ms);
  let at = Date.now();
  const clock = t.mock.method(Date, "now", () => at);
  d.track({
    event: "connection",
    outcome: "connected",
    channel: "qr",
    source: "provider",
  });
  d.track({
    event: "connection",
    outcome: "interrupted",
    reason: "SENTINEL-bad",
  });
  d.track({
    event: "connection",
    outcome: "interrupted",
    extra: "SENTINEL-bad",
  });
  for (const key of [first, "SENTINEL-second", first, first, first]) {
    if (key === first) at += 50 * 60 * 1000;
    record(key, "interrupted", "status_ack", 3000000);
    record(key, "interrupted", "network");
    at += 2100;
    record(key, "connected", "startup");
  }
  clock.mock.restore();
  await d.close();
  const logs = sentry
    .filter(([h]) => h.type === "log")
    .flatMap(([, v]) => v.items);
  const issues = sentry.filter(([h]) => h.type === "event").map(([, v]) => v);
  const events = batches.flatMap((b) => b.batch ?? []);
  const drops = events.filter(
    (e) =>
      e.event === "essoria_connection" &&
      e.properties.outcome === "interrupted",
  );
  assert.deepEqual(
    drops.map((e) => e.properties.interruptions_2h),
    [1, 1, 2, 3, 3],
  );
  assert.equal(drops.filter((e) => e.properties.repeated).length, 1);
  assert.equal(logs.length, 11);
  for (const drop of drops) {
    const log = logs.find((l) => l.attributes.reference.value === drop.uuid);
    assert.equal(log.level, "warn");
    assert.equal(log.body, "essoria_connection.interrupted");
    assert.equal(log.attributes.reason.value, "status_ack");
    assert.equal(log.attributes.uptime_ms.value, 3000000);
    assert.equal(log.attributes["sentry.environment"].value, "production");
  }
  assert.equal(
    logs.filter(
      (l) =>
        l.body === "essoria_connection.recovered" &&
        l.attributes.duration_ms.value === 2100,
    ).length,
    5,
  );
  assert.equal(issues.length, 1);
  assert.equal(issues[0].level, "warning");
  assert.equal(issues[0].tags.kind, "WhatsAppReconnectLoop");
  assert.equal(issues[0].tags.reason, "status_ack");
  assert.equal(issues[0].tags.connection_reference, drops[3].uuid);
  const fault = events.find((e) => e.event === "$exception");
  assert.equal(fault.properties.connection_reference, drops[3].uuid);
  assert.equal(fault.uuid.replaceAll("-", ""), issues[0].event_id);
  assert.equal(fault.properties.$exception_level, "warning");
  assert.doesNotMatch(
    JSON.stringify([sentry, batches]),
    /SENTINEL|server\.address|server_name|user\.email|@s\.whatsapp\.net|authorization|@lid/i,
  );
  assert.deepEqual(watch.list(owner).active, []);
});

test("manual pauses, setup restarts, separate numbers and old incidents never create a reconnect loop", (t) => {
  const { store } = sessionFixture(t);
  const reports = [],
    ops = [];
  const d = new Diagnostics([
    {
      write: (r) => reports.push(r),
      operation: (r) => ops.push(r.activity),
      close: async () => {},
    },
  ]);
  const w = new Connections(store, { enabled: false }, d.track);
  let at = Date.now();
  t.mock.method(Date, "now", () => at);
  const cycle = (reason, finish = "connected") => {
    w.record("owner", "phone", "qr", "interrupted", reason);
    at += 1000;
    w.record("owner", "phone", "qr", finish);
  };
  cycle("timeout");
  cycle("network");
  at += 121 * 60 * 1000;
  cycle("restart_required");
  cycle("timeout", "paused");
  cycle("unknown_disconnect");
  assert.equal(ops.at(-2).interruptions_2h, 1);
  assert.equal(reports.length, 0);
});
async function fixture(t, diagnostics) {
  const dir = dirFor(t);
  initialize(dir);
  const service = new Service(
    loadConfig({
      WA_DATA_DIR: dir,
      WA_PUBLIC_URL: origin,
      WA_PORT: "0",
      WA_AUTO_START: "false",
    }),
    fakeDriver().factory,
    { diagnostics, signupOpen: false, commercialReady: false },
  );
  await service.start();
  t.after(() => service.close());
  const base = service.address();
  return {
    service,
    page: async (path) => (await fetch(base + path)).text(),
    send: (report, headers = {}) =>
      fetch(base + "/api/diagnostics", {
        method: "POST",
        body: JSON.stringify(report),
        headers: { origin, "Content-Type": "application/json", ...headers },
      }),
  };
}
test("monitoring is optional and will not accept a third-party ingest host", async (t) => {
  const dir = dirFor(t);
  const off = monitoring(dir, {});
  assert.equal(off.enabled, false);
  const { page, send } = await fixture(t, off);
  assert.doesNotMatch(await page("/entrar"), /diagnostics\.js/);
  assert.equal((await send(browser)).status, 404);
  mkdirSync(join(dir, "providers"));
  writeFileSync(
    join(dir, "providers/monitoring.json"),
    JSON.stringify({
      posthogKey: "phc_" + "b".repeat(32),
      posthogHost: "https://not-allowed.example",
    }),
    { mode: 0o600 },
  );
  assert.equal(monitoring(dir, {}).enabled, false);
});

test("guide discovery counts navigations without retaining URLs or visitor data", async (t) => {
  const ops = [];
  const { service } = await fixture(
    t,
    new Diagnostics([
      {
        write() {},
        close: async () => {},
        operation: (r) => ops.push(r.activity),
      },
    ]),
  );
  const path = "/guias/whatsapp-chatgpt";
  const visit = async (url, referer, extra = {}) => {
    const response = await fetch(service.address() + url, {
      headers: { referer, "sec-fetch-dest": "document", ...extra },
    });
    await response.body?.cancel();
  };
  await visit(path + "?utm_source=SENTINEL", "https://chatgpt.com/c/SENTINEL");
  await visit("/solicitar-acceso", origin + path + "?private=SENTINEL");
  await visit("/registro", "https://example.test" + path);
  await visit(path, "https://chatgpt.com.other.example/SENTINEL");
  await visit(path, "https://search.example", { "sec-purpose": "prefetch" });
  await visit("/guias/SENTINEL", origin);
  await visit(path + "?utm_source=chatgpt.com", "");
  await visit(path + "?utm_source=chatgpt.com&utm_source=SENTINEL", "");
  await visit(path, "https://www.google.com.mx/search?q=SENTINEL");
  const english = "/en/guides/whatsapp-chatgpt";
  // An English preference redirects a Spanish URL before rendering a document.
  await visit(path + "?utm_source=SENTINEL", "https://claude.ai/SENTINEL", {
    cookie: "essoria_locale=en; ignored=SENTINEL",
  });
  await visit("/registro", origin + english + "?private=SENTINEL", {
    cookie: "essoria_locale=en",
  });
  await visit(
    "/en/guides/search-whatsapp-messages",
    "https://chatgpt.com/c/SENTINEL",
  );
  await visit("/en/guides/SENTINEL", origin);
  await visit(english, origin, { purpose: "prefetch" });
  await visit("/en/sign-up", "https://other.example" + english);
  await visit("/en/sign-up", origin + "/en/guides/SENTINEL");
  await visit(english + "/", "https://www.google.com.mx/search?q=SENTINEL");
  await visit(path + "?utm_source=chatgpt.com", "", {
    cookie: "essoria_locale=en",
  });
  await visit(path, "https://github.com/SENTINEL");
  await visit(english, "https://glama.ai/mcp/SENTINEL?query=SENTINEL");
  await visit(path, "https://glama.ai.example/SENTINEL");
  const visits = ops.filter((o) => o.event === "guide");
  assert.deepEqual(
    visits.map((o) => [o.guide, o.discovery, o.outcome]),
    [
      [path, "chatgpt", "ok"],
      [path, "internal", "requested"],
      [path, "other", "ok"],
      [path, "chatgpt", "ok"],
      [path, "unknown", "ok"],
      [path, "search", "ok"],
      [english, "claude", "ok"],
      [english, "internal", "requested"],
      ["/en/guides/search-whatsapp-messages", "chatgpt", "ok"],
      [english, "search", "ok"],
      [english, "chatgpt", "ok"],
      [path, "github", "ok"],
      [english, "glama", "ok"],
      [path, "other", "ok"],
    ],
  );
  assert.doesNotMatch(
    JSON.stringify(visits),
    /SENTINEL|example|https:|utm_source|private|essoria_locale|github\.com|glama\.ai/,
  );
});

test("same-origin reporting accepts only locations in our own static files, deduplicates and rate limits", async (t) => {
  const out = [];
  const d = new Diagnostics([
    { write: (x) => out.push(x), close: async () => {} },
  ]);
  const { send, page } = await fixture(t, d);
  for (const route of [
    "/",
    "/producto",
    "/entrar",
    "/app",
    "/app/mensajes",
    "/app/whatsapp",
    "/dashboard",
  ]) {
    const html = await page(route);
    assert.match(html, /diagnostics\.js\?v=/);
    assert.doesNotMatch(html, /sentry\.io|i\.posthog\.com/);
  }
  assert.equal(
    (await send(browser, { origin: "https://other.example" })).status,
    403,
  );
  assert.equal(
    (await send(browser, { "Sec-Fetch-Site": "cross-site" })).status,
    403,
  );
  assert.equal(
    (await send(browser, { "Content-Type": "text/plain" })).status,
    403,
  );
  for (const invalid of [
    { message: "sensitive" },
    { file: "messages.js?token=private" },
    { file: "/home/secret.js" },
    { line: 99999 },
    { section: "private" },
    { surface: "server" },
    { kind: "customer@example.test" },
  ])
    assert.equal((await send({ ...browser, ...invalid })).status, 400);
  assert.equal(out.length, 0);
  for (let n = 0; n < 2; n++)
    assert.equal(
      (await send(browser, { cookie: "private=sentinel" })).status,
      204,
    );
  assert.equal(out.length, 1);
  assert.deepEqual(out[0].fault, { ...browser, surface: "browser" });
  assert.equal((await send({ ...browser, test: true })).status, 204);
  assert.equal(out.length, 2);
  assert.notEqual(out[0].reference, out[1].reference);
  assert.doesNotMatch(JSON.stringify(out), /private|sentinel/);
  const asset = {
    ...browser,
    section: "website",
    file: "product.css",
    kind: "AssetLoad",
  };
  assert.equal((await send(asset)).status, 204);
  assert.deepEqual(out.at(-1).fault, { ...asset, surface: "browser" });
  assert.equal(
    (await send({ ...asset, file: "product.js", test: true, line: 445 }))
      .status,
    204,
  );
  assert.equal(out.at(-1).fault.file, "product.js");
  assert.equal((await send(browser)).status, 429);
});

test("both SDKs send the same incident without message, IP, request, customer, credentials, arbitrary stack or paths", async (t) => {
  const sentry = [],
    posthog = [],
    logs = [],
    events = [],
    urls = [];
  const revision = "7".repeat(40);
  const d = monitoring(
    dirFor(t),
    {
      SENTRY_DSN: "https://" + "a".repeat(32) + "@o1.ingest.us.sentry.io/1",
      POSTHOG_HOST: "https://us.i.posthog.com",
      POSTHOG_PROJECT_TOKEN: "phc_" + "b".repeat(32),
      ESSORIA_REVISION: revision,
    },
    {
      transport: () => ({
        send: async (envelope) => {
          sentry.push(envelope);
          return { statusCode: 200 };
        },
        flush: async () => true,
      }),
      fetch: async (url, options) => {
        urls.push(new URL(url).origin);
        let b = Buffer.from(options.body);
        if (b[0] === 31) b = gunzipSync(b);
        const payload = JSON.parse(b.toString());
        if (payload.resourceLogs) {
          assert.equal(new URL(url).pathname, "/i/v1/logs");
          logs.push(
            ...payload.resourceLogs.flatMap((resource) =>
              resource.scopeLogs.flatMap((scope) => scope.logRecords),
            ),
          );
        } else {
          posthog.push(
            ...payload.batch.filter((x) => x.event === "$exception"),
          );
          events.push(...payload.batch.filter((x) => x.event !== "$exception"));
        }
        return Response.json({ results: {} });
      },
    },
  );
  assert.equal(d.enabled, true);
  const e = new TypeError(
    "SENTINEL 192.0.2.5 customer@example.test Bearer TEST",
  );
  e.stack =
    "TypeError: SENTINEL\n    at graph (file:///Users/private/Essoria/dist/meta.js:234:17)";
  e.request = { headers: { Authorization: "SENTINEL" } };
  e.cause = new Error("SENTINEL");
  d.track({
    event: "media",
    source: "agent",
    outcome: "received",
    media: "video",
    bytes: 156,
  });
  d.track({ event: "media", outcome: "received", text: "SENTINEL" });
  d.track({
    event: "support",
    target: "dashboard",
    outcome: "accepted",
    source: "mail",
  });
  d.track({
    event: "support",
    outcome: "created",
    email: "SENTINEL@example.test",
  });
  d.track({ event: "tool", outcome: "ok", tool: "SENTINEL" });
  d.track({ event: "connection", outcome: "interrupted", reason: "SENTINEL" });
  d.failure("oauth", "TypeError", e);
  d.failure("service", "TypeError", e);
  const { send } = await fixture(t, d);
  assert.equal(
    (await send({ ...browser, test: true }, { cookie: "SENTINEL=private" }))
      .status,
    204,
  );
  await d.close();
  assert.equal(sentry.length, 2);
  assert.equal(posthog.length, 2);
  assert.deepEqual(events.map((e) => e.event).sort(), [
    "essoria_media",
    "essoria_service",
    "essoria_support",
  ]);
  assert.equal(logs.length, 5);
  for (const e of [...events, ...posthog]) {
    assert.ok(
      logs.some((l) =>
        l.attributes.some(
          (a) => a.key === "reference" && a.value.stringValue === e.uuid,
        ),
      ),
    );
  }
  assert.equal(
    events.find((e) => e.event === "essoria_media").properties.bytes,
    156,
  );
  assert.equal(logs.filter((l) => l.severityText === "ERROR").length, 2);
  assert.deepEqual(new Set(urls), new Set(["https://us.i.posthog.com"]));
  assert.doesNotMatch(
    JSON.stringify([sentry, posthog, events, logs]),
    /SENTINEL|192\.0\.2\.5|Bearer|@example\.test|Users|private|phc_|Authorization|user_agent|server_name/,
  );
  for (const entry of posthog) {
    assert.equal(entry.event, "$exception");
    assert.equal(entry.distinct_id, entry.uuid);
    assert.equal(entry.options.process_person_profile, false);
    assert.equal(entry.properties.$geoip_disable, true);
    const other = sentry.find(
      ([header]) => header.event_id === entry.uuid.replaceAll("-", ""),
    )[1][0][1];
    assert.equal(other.release, "essoria@" + revision);
    assert.equal(
      other.exception.values[0].value,
      entry.properties.$exception_list[0].value,
    );
    assert.equal(other.tags.section, entry.properties.section);
    assert.ok(
      !other.user && !other.request && !other.breadcrumbs && !other.extra,
    );
    if (other.tags.surface === "server") {
      assert.equal(other.tags.section, "oauth");
      assert.equal(other.tags.signal, "runtime");
      const frame = other.exception.values[0].stacktrace.frames[0];
      assert.equal(frame.filename, "src/meta.ts");
      assert.ok(frame.lineno > 0 && frame.colno > 0);
      assert.deepEqual(
        entry.properties.$exception_list[0].stacktrace.frames[0],
        { ...frame, platform: "node:javascript" },
      );
    } else {
      assert.equal(other.tags.signal, "verification");
      assert.equal(other.exception.values[0].type, "EssoriaVerification");
      assert.equal(other.tags.source_file, "messages.js");
      assert.equal(
        entry.properties.$exception_list[0].stacktrace.frames[0].platform,
        "web:javascript",
      );
    }
  }
});

test("failed telemetry never interferes with an operation or monopolizes the queue", async () => {
  const sent = [];
  const d = new Diagnostics(
    [
      {
        write: () => {
          throw new Error("provider unavailable");
        },
        close: async () => {
          throw new Error("provider unavailable");
        },
      },
      { write: (r) => sent.push(r), close: async () => {} },
    ],
    "not-a-release",
  );
  const original = process.listenerCount("uncaughtExceptionMonitor");
  d.start();
  d.start();
  assert.equal(process.listenerCount("uncaughtExceptionMonitor"), original + 1);
  const unreadable = new Error();
  Object.defineProperty(unreadable, "stack", {
    get: () => {
      throw Error("unsafe");
    },
  });
  assert.doesNotThrow(() => d.failure("tools", "TypeError", unreadable));
  assert.equal(unexpected(new Error("expected input error")), undefined);
  assert.equal(
    unexpected(Object.assign(new Error(), { code: "ERR_SQLITE_ERROR" })),
    "Database",
  );
  for (let i = 1; i <= 60; i++) {
    const err = Object.assign(new Error(), {
      stack: "Error\n    at read (/app/dist/store.js:" + i + ":7)",
    });
    d.failure("storage", "Database", err);
  }
  assert.equal(sent.length, 16);
  assert.equal(sent[0].revision, "development");
  await d.close();
  await d.close();
  assert.equal(process.listenerCount("uncaughtExceptionMonitor"), original);
});

test("a fatal exception still exits normally and leaves one anonymous report for restart", async (t) => {
  const file = join(dirFor(t), "pending-fault.json");
  const child = spawnSync(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      `
    import { Diagnostics } from './dist/diagnostics.js';
    const d=new Diagnostics([{write:()=>{},close:async()=>{}}],"a".repeat(40),process.argv[1]);
    d.start();
    setImmediate(()=>{throw new Error("SENTINEL name@example.test")});
  `,
      file,
    ],
    { encoding: "utf8" },
  );
  assert.equal(child.status, 1);
  assert.match(child.stderr, /SENTINEL/);
  assert.doesNotMatch(readFileSync(file, "utf8"), /SENTINEL|example|Users/);
  if (process.platform !== "win32")
    assert.equal(statSync(file).mode & 0o077, 0);
  const reports = [];
  for (let i = 0; i < 2; i++) {
    const d = new Diagnostics(
      [{ write: (e) => reports.push(e), close: async () => {} }],
      "b".repeat(40),
      file,
    );
    d.start();
    await d.close();
  }
  assert.equal(existsSync(file), false);
  assert.equal(reports.length, 1);
  assert.equal(reports[0].revision, "a".repeat(40));
  assert.equal(reports[0].fault.kind, "UncaughtException");
});
