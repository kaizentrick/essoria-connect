import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { initialize, loadConfig } from "../dist/config.js";
import { Service } from "../dist/service.js";
import { fixture, connected, textResult, fakeDriver } from "./helpers.mjs";
test("local CLI commands run without loading server or MCP dependencies", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "essoria-cli-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const run = (command) =>
    execFileSync(
      process.execPath,
      [
        "--permission",
        "--allow-fs-read=dist",
        "--allow-fs-read=" + dir,
        "--allow-fs-write=" + dir,
        "dist/cli.js",
        command,
      ],
      { env: { WA_DATA_DIR: dir }, encoding: "utf8" },
    );
  assert.match(run("--help"), /Commands:/);
  assert.match(run("init"), /Initialized/);
  assert.deepEqual(JSON.parse(run("account:list")), []);
});
test("account keys filter discovery and enforce read/send/manage boundaries on direct calls", async (t) => {
  const f = fixture(t),
    { account } = await connected(f),
    other = f.store.createAccount("Other");
  const issued = f.access.issue(account.id, ["read"]),
    p = f.access.identify(issued.token);
  assert(p);
  assert.equal(f.tools.visible(p).length, 15);
  assert(!f.tools.visible(p).some((s) => s.name === "whatsapp_message_send"));
  assert.equal(
    textResult(await f.tools.execute("whatsapp_account_list", {}, p)).accounts
      .length,
    1,
  );
  assert(
    (await f.tools.execute("whatsapp_account_status", { account: other.id }, p))
      .isError,
  );
  assert(
    (
      await f.tools.execute(
        "whatsapp_message_send",
        {
          account: account.id,
          to: "15550000099",
          text: "No permission",
          requestId: "request-denied-0001",
        },
        p,
      )
    ).isError,
  );
  const sender = f.access.identify(
    f.access.issue(account.id, ["read", "send"]).token,
  );
  assert(
    !f.tools.visible(sender).some((s) => s.name === "whatsapp_pairing_start"),
  );
  assert(
    !f.tools.visible(sender).some((s) => s.name === "whatsapp_account_create"),
  );
  const manager = f.access.identify(
    f.access.issue(account.id, ["read", "send", "manage"]).token,
  );
  assert.equal(f.tools.visible(manager).length, 21);
  assert(
    (
      await f.tools.execute(
        "whatsapp_account_logout",
        { account: account.id },
        manager,
      )
    ).isError,
  );
  const profile = textResult(
    await f.tools.execute("whatsapp_profile_get", {}, p),
  );
  assert.equal(profile.id, account.profileId);
  f.access.revoke(issued.id);
  assert.equal(f.access.identify(issued.token), null);
  assert.equal(f.access.resolve(p), null);
});
test("owner account discovery checks the whole ordered scope on every page", async (t) => {
  const f = fixture(t);
  const [a, b, c, d] = ["A", "B", "C", "D"].map(
    (name) => f.store.createAccount(name).id,
  );
  const owner = f.access.owner();
  const search = (cursor, principal = owner) =>
    f.tools.execute("essoria_search", { limit: 2, cursor }, principal);
  const first = textResult(await search());
  assert.deepEqual(
    first.items.map((x) => x.account),
    [a, b],
  );
  assert.ok(first.nextCursor);
  const grant = f.access.identify(f.access.issue(a, ["read"]).token);
  assert.ok((await search(first.nextCursor, grant)).isError);
  assert.deepEqual(
    textResult(await search(undefined, grant)).items.map((x) => x.account),
    [a],
  );

  f.store.updateAccount(c, { label: "Current label", state: "open" });
  const next = textResult(await search(first.nextCursor));
  assert.deepEqual(
    next.items.map((x) => x.account),
    [c, d],
  );
  assert.equal(next.items[0].name, "Current label");
  assert.equal(next.items[0].send, true);
  assert.equal(next.nextCursor, undefined);

  // Only the order beyond the first page changes.
  f.store.db.prepare("UPDATE accounts SET name=? WHERE id=?").run("E", c);
  assert.ok((await search(first.nextCursor)).isError);
});
test("search loads only the exact authorized QR source, never a matching name", async (t) => {
  const f = fixture(t),
    a = f.store.createAccount("A").id,
    b = f.store.createAccount("B").id,
    other = f.store.createAccount(b).id,
    grant = (ids) =>
      f.access.identify(f.access.issue(a, ["read"], 1, "Search", ids).token),
    search = (p, source, kind) =>
      f.tools.execute("essoria_search", { source, kind }, p);
  const reads = t.mock.method(f.store, "accounts");
  for (const p of [f.access.owner(), grant([a, b])]) {
    const { items } = textResult(await search(p, b));
    assert.deepEqual(
      items.map((item) => item.account),
      [b],
    );
    assert.deepEqual(
      reads.mock.calls.at(-1).result.map((row) => row.id),
      [b],
    );
  }
  assert.ok((await search(grant([a, other]), b)).isError);
  assert.ok((await search(grant([]), a)).isError);
  assert.ok((await search(f.access.owner(), b, "instagram")).isError);
  assert.equal(reads.mock.callCount(), 2);
});
test("HTTP and stdio speak standard MCP, share one daemon, and expose no account data anonymously", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "wa-mcp-http-"));
  initialize(dir);
  const config = loadConfig({
      WA_DATA_DIR: dir,
      WA_PORT: "0",
      WA_AUTO_START: "false",
    }),
    fake = fakeDriver(),
    service = new Service(config, fake.factory);
  await service.start();
  t.after(async () => {
    await service.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const base = service.address();
  assert.equal(
    (
      await fetch(base + "/mcp", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{}",
      })
    ).status,
    401,
  );
  assert.deepEqual(await (await fetch(base + "/health")).json(), {
    status: "ok",
    version: "0.3.0",
  });
  const page = await fetch(base + "/");
  assert(
    page.headers
      .get("content-security-policy")
      .includes("frame-ancestors 'none'"),
  );
  assert((await page.text()).includes("WhatsApp"));
  assert(
    !(await (await fetch(base + "/admin.js")).text()).includes("localStorage"),
  );
  const client = new Client({ name: "Test agent", version: "1" });
  await client.connect(
    new StreamableHTTPClientTransport(new URL(base + "/mcp"), {
      requestInit: {
        headers: { Authorization: "Bearer " + config.adminToken },
      },
    }),
  );
  t.after(() => client.close());
  assert.equal((await client.listTools()).tools.length, 22);
  const a = textResult(
    await client.callTool({
      name: "whatsapp_account_create",
      arguments: { name: "HTTP account" },
    }),
  );
  assert(a.id);
  const profile = textResult(
    await client.callTool({ name: "whatsapp_profile_get" }),
  );
  assert.equal(profile.id, service.access.ownerProfileId);
  const token = service.access.issue(a.id, ["read"]),
    path = join(dir, "client.token");
  writeFileSync(path, token.token, { mode: 0o600 });
  const stdio = new Client({ name: "Generic stdio agent", version: "1" }),
    transport = new StdioClientTransport({
      command: process.execPath,
      args: [resolve("dist/cli.js"), "stdio"],
      env: {
        PATH: process.env.PATH,
        WA_CLIENT_TOKEN_FILE: path,
        WA_SERVER_URL: base,
      },
      stderr: "pipe",
    });
  await stdio.connect(transport);
  t.after(() => stdio.close());
  assert.equal((await stdio.listTools()).tools.length, 15);
  assert.equal(
    textResult(await stdio.callTool({ name: "whatsapp_account_list" }))
      .accounts[0].id,
    a.id,
  );
  assert.equal(fake.sockets.length, 0);
  const forbidden = await fetch(base + "/api/tools/list", {
    headers: {
      Authorization: "Bearer " + token.token,
      Origin: "https://evil.example",
    },
  });
  assert.equal(forbidden.status, 403);
  service.access.revoke(token.id);
  await assert.rejects(() => stdio.listTools());
  await stdio.close();
  await client.close();
});

test("multi-number grants recheck every epoch and cannot widen consent", (t) => {
  const { store, access } = fixture(t),
    a = store.createAccount("First"),
    b = store.createAccount("Second"),
    c = store.createAccount("Third"),
    shadow = store.createAccount(c.id);
  store.updateAccount(shadow.id, { epoch: 3 });
  const ids = [a.id, b.id, b.name, b.id, c.id],
    grant = access.issue(a.id, ["read"], 30, "Team", ids),
    original = access.identify(grant.token);
  assert.deepEqual(access.resolve(original).accountIds, ids);
  assert.equal(access.resolve({ ...original, accountIds: [a.id] }), null);
  const record = store.get("access-key", "", grant.id);
  for (const invalid of [1, "0", null]) {
    record.numbers[3].epoch = invalid;
    store.put("access-key", "", grant.id, record);
    assert.equal(access.identify(grant.token), null);
    assert.equal(access.resolve(original), null);
  }
  record.numbers = record.numbers.slice(0, 2);
  store.put("access-key", "", grant.id, record);
  assert.deepEqual(access.resolve(original).accountIds, [a.id, b.id]);
  store.updateAccount(b.id, { epoch: 2 });
  assert.equal(access.identify(grant.token), null);
  assert.equal(access.resolve(original), null);
});
test("large media transfers have backpressure, precise size errors and leave text search available", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "essoria-transfer-"));
  initialize(dir);
  const config = loadConfig({
    WA_DATA_DIR: dir,
    WA_PORT: "0",
    WA_AUTO_START: "false",
    WA_MAX_MEDIA_BYTES: String(16 * 1024 * 1024),
  });
  const fake = fakeDriver(),
    service = new Service(config, fake.factory);
  await service.start();
  const entered = Promise.withResolvers(),
    finish = Promise.withResolvers();
  t.after(async () => {
    finish.resolve();
    await service.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const { account, socket } = await connected({
    store: service.store,
    sessions: service.sessions,
    fake,
  });
  const token = service.access.issue(account.id, ["read", "send"]).token;
  const track = [];
  service.tools.track = (e) => track.push(e);
  const request = (name, args, auth = token) =>
    fetch(service.address() + "/api/tools/call", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: "Bearer " + auth,
      },
      body: JSON.stringify({ name, arguments: args }),
    });
  const args = {
    account: account.id,
    messageId: "file",
    chat: "15550000003@s.whatsapp.net",
  };
  for (const [id, size] of [
    ["file", 16],
    ["huge", config.maxMediaBytes + 1],
  ]) {
    service.sessions.ingest(account.id, {
      key: { id, remoteJid: args.chat, fromMe: true },
      messageTimestamp: 1700000000,
      message: {
        documentMessage: { fileLength: size, mimetype: "application/pdf" },
      },
    });
  }
  socket.socket.media = async () => {
    entered.resolve();
    await finish.promise;
    return (async function* () {
      yield Buffer.alloc(16);
    })();
  };
  const first = request("whatsapp_media_get", args);
  await Promise.race([
    entered.promise,
    first.then(() => assert.fail("media call did not reach driver")),
  ]);
  try {
    const busy = await request("whatsapp_media_get", args);
    assert.equal(busy.status, 429);
    assert.equal(busy.headers.get("retry-after"), "3");
    assert.equal((await busy.json()).code, "MEDIA_BUSY");
    assert.equal(
      (await request("whatsapp_media_get", args, "invalid")).status,
      401,
    );
    const search = await request("essoria_search", { target: "accounts" });
    assert.equal(search.status, 200);
    assert.equal(textResult(await search.json()).items.length, 1);
    const upload = await request("whatsapp_media_send", {
      ...args,
      base64: "A".repeat(1024 * 1024 + 4),
    });
    assert.equal(upload.status, 429);
    await upload.text();
  } finally {
    finish.resolve();
  }
  const opened = await (await first).json();
  assert.equal(textResult(opened).bytes, 16);
  const tooLarge = await (
    await request("whatsapp_media_get", { ...args, messageId: "huge" })
  ).json();
  assert.equal(tooLarge.isError, true);
  const issue = textResult(tooLarge);
  assert.equal(issue.code, "MEDIA_TOO_LARGE");
  assert.equal(issue.limitBytes, config.maxMediaBytes);
  assert.equal(issue.bytes, config.maxMediaBytes + 1);
  assert.match(issue.message, /16 MiB/);
  assert.ok(
    track.some(
      (r) =>
        r.tool === "whatsapp_media_get" &&
        r.reason === "size" &&
        r.outcome === "denied",
    ),
  );
  assert.doesNotMatch(JSON.stringify(track), /15550000003|\.pdf|@s\.whatsapp/);
  assert.equal(socket.sends.length, 0);
  assert.equal((await request("whatsapp_media_get", args)).status, 200);
});
