import test from "node:test";
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import { assetKey } from "../dist/meta-graph.js";
import { monitoring } from "../dist/monitoring.js";
import { Diagnostics } from "../dist/diagnostics.js";
import {
  fixture,
  origin,
  other,
  email,
  fb,
  wa,
  signed,
} from "./meta-fixture.mjs";

const readNames = [
  "essoria_search",
  "meta_channel_list",
  "meta_media_get",
  "meta_message_list",
  "meta_message_status",
  "meta_thread_list",
];
const allNames = [
  ...readNames,
  "meta_message_reply",
  "meta_media_reply",
].sort();
const msg = (text = "Pedido en WhatsApp") =>
  wa({
    messages: [
      {
        type: "text",
        from: "15551234567",
        id: "wa-in",
        timestamp: String(Math.floor(Date.now() / 1000)),
        text: { body: text },
      },
    ],
  });
const me = async (f, session = f.session) =>
  (await f.call("/api/app/me", session)).json();
async function install(f) {
  const page = await f.connect(),
    phone = await f.connect("existing");
  const messenger = fb(),
    instagram = fb("instagram", "99001", "ig-in", "Pedido en Instagram");
  messenger.entry[0].messaging[0].sender.id = "7021003210566001";
  instagram.entry[0].messaging[0].sender.id = "9033003820566101";
  for (const data of [messenger, instagram, msg()])
    assert.equal((await f.hook(data)).status, 200);
  return { page, phone };
}
async function authorize(
  f,
  {
    scope,
    session = f.session,
    path = "/mcp",
    client,
    callback = "http://127.0.0.1:7865/callback",
  } = {},
) {
  const redirect_uri = callback,
    resource = origin + path;
  const client_id =
    client ??
    (
      await (
        await f.call("/register", null, {
          redirect_uris: [redirect_uri],
          client_name: "MCP de prueba",
          token_endpoint_auth_method: "none",
          grant_types: ["authorization_code", "refresh_token"],
          response_types: ["code"],
        })
      ).json()
    ).client_id;
  assert.ok(client_id);
  const verifier = randomUUID() + randomUUID();
  const start = await f.call(
    "/authorize?" +
      new URLSearchParams({
        client_id,
        redirect_uri,
        resource,
        response_type: "code",
        code_challenge_method: "S256",
        code_challenge: createHash("sha256")
          .update(verifier)
          .digest("base64url"),
        ...(scope ? { scope } : {}),
      }),
    session,
  );
  assert.equal(start.status, 200);
  const html = await start.text();
  const value = (k) =>
    html.match(new RegExp('name="' + k + '" value="([^"]+)"'))[1];
  const channels = Array.from(
    html.matchAll(/name="channel" value="([^"]+)"/g),
    (m) => m[1],
  );
  const cookie = session + "; " + start.headers.get("set-cookie").split(";")[0];
  const form = (target, body) =>
    fetch(f.base + target, {
      method: "POST",
      headers: { origin, cookie },
      redirect: "manual",
      body: new URLSearchParams(body),
    });
  async function approve({
    ids = channels,
    numbers = [],
    reply = false,
    send = false,
    history = false,
    duration = "30",
  } = {}) {
    const body = new URLSearchParams({
      company: "yes",
      request: value("request"),
      proof: value("proof"),
      duration,
    });
    for (const id of ids) body.append("channel", id);
    for (const id of numbers) body.append("number", id);
    if (reply) body.set("reply", "yes");
    if (send) body.set("send", "yes");
    if (history) body.set("history", "yes");
    return form("/oauth/consent", body);
  }
  const exchange = (approval) =>
    form("/token", {
      grant_type: "authorization_code",
      client_id,
      redirect_uri,
      resource,
      code_verifier: verifier,
      code: new URL(approval.headers.get("location")).searchParams.get("code"),
    });
  async function token(options) {
    const r = await approve(options);
    assert.equal(r.status, 303);
    const response = await exchange(r);
    assert.equal(response.status, 200);
    return response.json();
  }
  const refresh = (tokens, scope) =>
    form("/token", {
      grant_type: "refresh_token",
      client_id,
      refresh_token: tokens.refresh_token,
      resource,
      ...(scope ? { scope } : {}),
    });
  return { html, channels, approve, exchange, token, refresh, client_id };
}
function agent(f, token, modern = false, path = "/mcp") {
  const version = modern ? "2026-07-28" : "2025-03-26";
  async function rpc(method, params = {}) {
    const res = await fetch(f.base + path, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        authorization: "Bearer " + token,
        "MCP-Protocol-Version": version,
        ...(modern
          ? {
              "Mcp-Method": method,
              ...(params.name ? { "Mcp-Name": params.name } : {}),
            }
          : {}),
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method,
        params: {
          ...params,
          ...(modern
            ? {
                _meta: {
                  "io.modelcontextprotocol/protocolVersion": version,
                  "io.modelcontextprotocol/clientCapabilities": {},
                },
              }
            : {}),
        },
      }),
    });
    if (res.status !== 200) return { status: res.status };
    const raw = await res.text();
    return JSON.parse(
      raw.startsWith("{") ? raw : raw.match(/^data: (.+)$/m)[1],
    );
  }
  const call = (name, args = {}) =>
    rpc("tools/call", { name, arguments: args });
  const read = async (name, args = {}) => {
    const r = await call(name, args);
    assert.ok(r.result && !r.result.isError, JSON.stringify(r));
    return JSON.parse(r.result.content[0].text);
  };
  const list = async () => (await rpc("tools/list")).result.tools;
  return {
    list,
    call,
    read,
    rpc,
    names: async () => (await list()).map((t) => t.name).sort(),
  };
}
function denied(r) {
  assert.ok(r.status === 401 || r.error || r.result?.isError);
  assert.doesNotMatch(
    JSON.stringify(r),
    /private-.*-grant|Pedido en|"15551234567"|"7021003210566001"|"9033003820566101"|¿A qué hora/,
  );
}
async function analyticsFixture(t, respond) {
  const dir = mkdtempSync(join(tmpdir(), "essoria-mcp-analytics-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const events = [];
  const logs = [];
  const revision = "a".repeat(40);
  const diagnostics = monitoring(
    dir,
    {
      POSTHOG_PROJECT_TOKEN: "phc_" + "b".repeat(32),
      POSTHOG_HOST: "https://us.i.posthog.com",
      ESSORIA_REVISION: revision,
    },
    {
      fetch: async (_, options) => {
        const b = Buffer.from(options.body);
        const data = JSON.parse((b[0] === 31 ? gunzipSync(b) : b).toString());
        events.push(...(data.batch ?? []));
        logs.push(...(data.resourceLogs ?? []));
        return respond?.(data.batch ?? []) ?? Response.json({ results: {} });
      },
    },
  );
  const f = await fixture(t, {}, undefined, diagnostics);
  return { f, logs, events, revision };
}
test("MCP v1, v2 and Code Mode identify only the authenticated customer and keep tool data private", async (t) => {
  const { f, logs, events, revision } = await analyticsFixture(t);
  const { account, user } = await me(f);
  const { token } = f.service.access.issue(account.id, ["read"]);
  const client = agent(f, token);
  const context = "troubleshoot connection";
  const health = (await client.list()).find(
    (t) => t.name === "whatsapp_health_get",
  );
  assert(health.annotations.readOnlyHint);
  assert.deepEqual(Object.keys(health.inputSchema.properties), ["context"]);
  assert(health.inputSchema.properties.context.description.includes(context));
  assert.equal((await client.read(health.name, { context })).status, "ok");
  assert.equal((await client.read(health.name, { context: "" })).status, "ok");
  await agent(f, token, true).read("whatsapp_account_list", {
    context: "SENTINEL",
  });
  const code = agent(f, token, false, "/mcp/code");
  assert(
    !(await code.call("search", { code: 'async () => "SENTINEL"' })).result
      .isError,
  );
  denied(await client.call("SENTINEL"));
  await f.connect();
  const oauth = await (await authorize(f)).token();
  await agent(f, oauth.access_token, true).read("meta_channel_list", {
    context: "   ",
  });
  const second = await me(f, await f.register(other));
  const key = f.service.access.issue(second.account.id, ["read"]);
  await agent(f, key.token).read(health.name);
  await agent(f, f.service.config.adminToken).read(health.name);
  f.service.access.revoke(key.id);
  assert.equal((await agent(f, key.token).call(health.name)).status, 401);
  await f.service.close();
  const calls = events.filter((e) => e.event === "$mcp_tool_call");
  assert.deepEqual(
    calls.map(({ properties: p }) => [
      p.$mcp_server_name,
      p.$mcp_tool_name,
      p.$mcp_protocol_version,
      p.$mcp_intent,
      p.$mcp_intent_source,
    ]),
    [
      [
        "essoria",
        "whatsapp_health_get",
        "2025-03-26",
        context,
        "context_parameter",
      ],
      ["essoria", health.name, "2025-03-26", "verify integration", "inferred"],
      ["essoria", "whatsapp_account_list", "2026-07-28", undefined, undefined],
      [
        "essoria-codemode",
        "search",
        "2025-03-26",
        "discover tools",
        "inferred",
      ],
      [
        "essoria",
        "meta_channel_list",
        "2026-07-28",
        "manage accounts",
        "inferred",
      ],
      ["essoria", health.name, "2025-03-26", "verify integration", "inferred"],
      ["essoria", health.name, "2025-03-26", "verify integration", "inferred"],
    ],
  );
  const customers = [user, user, user, user, user, second.user, null];
  const links = events.filter((e) => e.event === "$identify");
  assert.deepEqual(
    links.map((e) => e.distinct_id),
    [user.id, second.user.id],
  );
  for (const link of links) {
    const first = calls.find((e) => e.distinct_id === link.distinct_id);
    assert.equal(link.properties.$anon_distinct_id, first.session_id);
    assert.match(link.properties.$anon_distinct_id, /^ses_[a-f0-9]{32}$/);
    assert.deepEqual(link.properties.$set, {});
  }
  assert.notEqual(
    links[0].properties.$anon_distinct_id,
    links[1].properties.$anon_distinct_id,
  );
  for (const [i, e] of calls.entries()) {
    assert.equal(e.properties.$lib, "posthog-node-mcp");
    assert.equal(e.properties.$mcp_server_build, revision);
    assert.equal(e.properties.$mcp_is_error, false);
    if (!customers[i]) {
      assert.match(e.distinct_id, /^ses_/);
      assert.equal(e.options.process_person_profile, false);
      assert.equal(e.properties.$set, undefined);
      continue;
    }
    const { id, email, name } = customers[i];
    assert.equal(e.distinct_id, id);
    assert.deepEqual(e.properties.$set, { email, name });
    assert.notEqual(e.options?.process_person_profile, false);
  }
  assert(
    events.some(
      (e) =>
        e.event === "essoria_tool" && e.properties.$lib !== "posthog-node-mcp",
    ),
  );
  const payload = JSON.stringify([events, logs]);
  for (const value of [
    token,
    key.token,
    oauth.access_token,
    f.service.config.adminToken,
    account.id,
    second.account.id,
  ])
    assert(!payload.includes(value));
  const otherEvents = JSON.stringify([
    logs,
    events.filter((e) => !["$mcp_tool_call", "$identify"].includes(e.event)),
  ]);
  for (const value of [
    user.id,
    user.email,
    user.name,
    second.user.id,
    second.user.email,
  ])
    assert(!otherEvents.includes(value));
  assert.doesNotMatch(
    payload,
    /SENTINEL|\$mcp_(parameters|response|client|error_message)/,
  );
});

test("a failed MCP identification retries the original session and stops after delivery", async (t) => {
  const attempts = [];
  const { f } = await analyticsFixture(t, (batch) => {
    const links = batch.filter((e) => e.event === "$identify");
    if (!links.length) return;
    attempts.push(...links);
    if (attempts.length === 1) return new Response(null, { status: 503 });
  });
  const { account, user } = await me(f);
  const { token } = f.service.access.issue(account.id, ["read"]);
  const client = agent(f, token, true);
  const session = () =>
    f.service.store.db
      .prepare("SELECT session FROM mcp_identifications WHERE user_id=?")
      .get(user.id)?.session;
  const burst = async () => {
    const results = await Promise.all(
      Array.from({ length: 3 }, () => client.read("whatsapp_health_get")),
    );
    assert(results.every((r) => r.status === "ok"));
  };
  await burst();
  await t.waitFor(() => assert.equal(attempts.length, 1), { timeout: 5000 });
  assert.equal(session(), attempts[0].properties.$anon_distinct_id);
  await burst();
  await t.waitFor(() => assert.equal(session(), null), { timeout: 5000 });
  await burst();
  await f.service.close();
  assert.equal(attempts.length, 2);
  assert.equal(
    attempts[0].properties.$anon_distinct_id,
    attempts[1].properties.$anon_distinct_id,
  );
  assert(attempts.every((e) => e.distinct_id === user.id));
});

test("OAuth without QR exposes all three official inboxes via both MCP transports and replies to the original thread only", async (t) => {
  const f = await fixture(t);
  await install(f);
  const { account } = await me(f);
  assert.equal(
    (
      await f.call("/api/app/numbers/delete", f.session, {
        account: account.id,
        confirm: true,
      })
    ).status,
    200,
  );
  const flow = await authorize(f);
  assert.equal(flow.channels.length, 3);
  assert.match(flow.html, /Página &lt;única&gt;/);
  assert.match(flow.html, /Todas las conexiones actuales/);
  assert.doesNotMatch(
    flow.html,
    /name="number"|name="send"|private-.*-grant|name="channel"[^>]+checked/,
  );
  const issued = await flow.token({
    reply: true,
    send: true,
    duration: "indefinite",
  });
  assert.equal(issued.scope, "meta:read meta:reply");
  for (const modern of [true, false]) {
    const client = agent(f, issued.access_token, modern);
    assert.deepEqual(await client.names(), allNames);
    const tools = await client.list();
    for (const tool of tools) {
      const reply =
        tool.name === "meta_message_reply" || tool.name === "meta_media_reply";
      assert.equal(tool.annotations.readOnlyHint, !reply);
      assert.equal(
        tool.annotations.openWorldHint,
        reply || tool.name === "meta_media_get",
      );
      assert.deepEqual(
        tool._meta.securitySchemes[0].scopes,
        reply ? ["meta:read", "meta:reply"] : ["meta:read"],
      );
    }
    const { channels } = await client.read("meta_channel_list");
    assert.equal(channels.length, 3);
    assert.ok(
      channels.every((c) => flow.channels.includes(c.id) && c.canReply),
    );
    assert.deepEqual(channels.map((c) => c.kind).sort(), [
      "instagram",
      "messenger",
      "whatsapp",
    ]);
    const first = await client.read("meta_thread_list", { limit: 2 });
    assert.equal(first.nextOffset, 2);
    const second = await client.read("meta_thread_list", {
      limit: 2,
      offset: first.nextOffset,
    });
    assert.equal(second.nextOffset, null);
    const threads = [...first.items, ...second.items];
    assert.equal(new Set(threads.map((t) => t.channel)).size, 3);
    assert.ok(threads.every((t) => t.canReply && t.unread === 1));
    assert.doesNotMatch(
      JSON.stringify({ channels, threads }),
      /private-.*-grant|"15551234567"|"7021003210566001"|"9033003820566101"|"peer"|"route"|"actor"/,
    );
    denied(await client.call("whatsapp_account_list"));
    if (!modern) continue;
    for (const t of threads) {
      const target = { channel: t.channel, thread: t.thread };
      const { items } = await client.read("meta_message_list", target);
      assert.equal(items.length, 1);
      assert.equal(items[0].text, t.text);
      const key = { ...target, requestId: randomUUID() };
      const reply = { ...key, text: "Respuesta de prueba " + t.kind };
      const sent = await client.read("meta_message_reply", reply);
      assert.equal(sent.message.status, "accepted");
      assert.deepEqual(await client.read("meta_message_reply", reply), sent);
      denied(
        await client.call("meta_message_reply", { ...reply, text: "Cambio" }),
      );
      const tracked = await client.read("meta_message_status", key);
      assert.equal(tracked.message.id, sent.message.id);
      const wrong = threads.find((row) => row.channel !== t.channel);
      denied(
        await client.call("meta_message_reply", {
          ...reply,
          channel: wrong.channel,
          requestId: randomUUID(),
        }),
      );
      assert.equal(
        (
          await client.read("meta_message_status", {
            ...key,
            channel: wrong.channel,
          })
        ).found,
        false,
      );
      const latest = await client.read("meta_message_list", {
        ...target,
        limit: 1,
      });
      assert.equal(latest.items[0].outgoing, true);
      assert.equal(
        (
          await client.read("meta_message_list", {
            ...target,
            limit: 1,
            offset: latest.nextOffset,
          })
        ).items[0].text,
        t.text,
      );
      const request = f.calls
        .filter((r) => r.path.endsWith("/messages"))
        .at(-1);
      assert.equal(
        request.path,
        t.kind === "whatsapp" ? "33333/messages" : "12345/messages",
      );
      const body = JSON.parse(request.body);
      assert.equal(
        body.to ?? body.recipient.id,
        t.kind === "whatsapp"
          ? "15551234567"
          : t.kind === "messenger"
            ? "7021003210566001"
            : "9033003820566101",
      );
      assert.equal(body.message?.text ?? body.text.body, reply.text);
    }
  }
  assert.equal(f.replyCount(), 3);
  assert.equal(
    f.service.store.db
      .prepare("SELECT SUM(requests) n FROM billing_usage")
      .get().n,
    3,
  );
  const current = await me(f);
  assert.equal(current.agents.length, 1);
  assert.deepEqual(current.agents[0].numberIds, []);
  assert.equal(current.agents[0].channels.length, 3);
  assert.equal(current.agents[0].expiresAt, 0);
  assert.ok(current.agents[0].lastUsedAt > 0);
});

test("QR, official read, reply and customer boundaries are independent at consent, discovery, direct calls and refresh", async (t) => {
  const f = await fixture(t, { reviewers: [email, other] });
  const { page } = await install(f);
  const b = await f.register(other);
  const primary = (await me(f)).account.id;
  const qr = await authorize(f, { scope: "whatsapp:read whatsapp:send" });
  assert.equal(qr.channels.length, 0);
  assert.doesNotMatch(qr.html, /name="reply"|Página &lt;/);
  const flow = await authorize(f, { scope: "meta:read" });
  assert.doesNotMatch(flow.html, /name="number"|name="reply"/);
  const [waId, msId, igId] = flow.channels;
  const attack = await authorize(f, { session: b });
  assert.equal(attack.channels.length, 0);
  assert.equal((await attack.approve({ ids: [igId] })).status, 401);
  assert.equal(
    (await qr.approve({ ids: [waId], numbers: [primary] })).status,
    401,
  );
  assert.equal(
    (await flow.approve({ ids: [igId], numbers: [primary] })).status,
    401,
  );
  const issued = await flow.token({
    ids: [igId, igId],
    reply: true,
    send: true,
  });
  assert.equal(issued.scope, "meta:read");
  const client = agent(f, issued.access_token);
  assert.deepEqual(await client.names(), readNames);
  const { items } = await client.read("meta_thread_list");
  assert.equal(items.length, 1);
  assert.equal(items[0].kind, "instagram");
  assert.equal(items[0].canReply, false);
  assert.equal(items[0].text, "Pedido en Instagram");
  const thread = items[0].thread;
  denied(await client.call("meta_thread_list", { channel: msId }));
  denied(await client.call("meta_message_list", { channel: waId, thread }));
  denied(
    await client.call("meta_message_reply", {
      channel: igId,
      thread,
      requestId: randomUUID(),
      text: "No autorizado",
    }),
  );
  assert.equal(f.replyCount(), 0);
  assert.equal(
    (await flow.refresh(issued, "meta:read meta:reply")).status,
    400,
  );
  assert.equal((await flow.refresh(issued, "whatsapp:read")).status, 400);
  const code = await qr.token({ numbers: [primary], send: true });
  const old = agent(f, code.access_token);
  assert.ok(
    (await old.names()).every(
      (n) => n === "essoria_search" || n.startsWith("whatsapp_"),
    ),
  );
  denied(await old.call("meta_thread_list"));
  assert.deepEqual(
    (
      await old.read("essoria_search", {
        target: "messages",
        kind: "instagram",
      })
    ).items,
    [],
  );
  assert.equal((await client.read("essoria_search", {})).items.length, 1);
  const { access, config } = f.service;
  for (const token of [
    access.issue(primary, ["read", "send"]).token,
    config.adminToken,
  ]) {
    const native = agent(f, token);
    assert.ok(
      (await native.names()).every(
        (n) => n === "essoria_search" || n.startsWith("whatsapp_"),
      ),
    );
    denied(await native.call("meta_thread_list"));
  }
  assert.throws(() => access.issue(primary, ["read", "meta:read"]));
  assert.equal((await f.thread(page.channels[1].key))[0].unread, 1);
  assert.equal(
    (
      await f.call("/api/app/agents/revoke", b, {
        id: (await me(f)).agents[0].id,
      })
    ).status,
    400,
  );
  assert.equal((await me(f, b)).agents.length, 0);
});

test("a single-channel grant rereads the installation and current generation without opening other assets", async (t) => {
  const f = await fixture(t);
  const page = await f.connect();
  const phone = await f.connect("existing");
  const { store, portal } = f.service;
  portal.meta.sync.stop();
  const { id } = (await me(f)).user;
  const route = page.channels[0].key;
  const channel = portal.meta.inbox.channelId(id, page.key, route);
  const flow = await authorize(f);
  const issued = await flow.token({ ids: [channel] });
  const client = agent(f, issued.access_token);
  const list = async () => (await client.read("meta_channel_list")).channels;
  assert.deepEqual(
    (await list()).map((c) => c.id),
    [channel],
  );
  const reads = t.mock.method(store, "get");
  store.put("meta-profile", route, "current", { name: "Updated" });
  assert.equal((await list())[0].name, "Updated");
  assert.ok(
    !reads.mock.calls.some(
      ({ arguments: [kind, , key] }) =>
        kind === "meta-channel" && key === phone.key,
    ),
  );
  const binding = store.get("meta-route", "", route);
  store.put("meta-route", "", route, { ...binding, generation: randomUUID() });
  denied(await client.call("meta_channel_list"));
});

test("paired channels use one live Page only for the matching grant", async (t) => {
  const f = await fixture(t);
  const page = await f.connect();
  const phone = await f.connect("existing");
  const { store, portal } = f.service;
  portal.meta.sync.stop();
  const { id } = (await me(f)).user;
  const ids = (a) =>
    a.channels.map((c) => portal.meta.inbox.channelId(id, a.key, c.key));
  const [messenger, instagram] = ids(page);
  const [whatsapp] = ids(phone);
  const list = (...metaIds) =>
    portal.meta
      .selected({ customerId: id, permissions: ["meta:read"], metaIds })
      .map((c) => c.id);
  assert.deepEqual(list(messenger, instagram), [messenger, instagram]);
  const reads = t.mock.method(store, "get");
  assert.deepEqual(list(instagram, messenger), [messenger, instagram]);
  assert.ok(
    !reads.mock.calls.some(
      ({ arguments: [kind, , key] }) =>
        kind === "meta-channel" && key === phone.key,
    ),
  );
  assert.deepEqual(
    list(messenger, whatsapp).sort(),
    [messenger, whatsapp].sort(),
  );
  reads.mock.resetCalls();
  assert.deepEqual(list(messenger, instagram), [messenger, instagram]);
  assert.equal(
    reads.mock.calls.filter(({ arguments: [kind] }) => kind === "meta-channel")
      .length,
    1,
  );
  const route = page.channels[1].key;
  const binding = store.get("meta-route", "", route);
  store.put("meta-route", "", route, { ...binding, generation: randomUUID() });
  assert.deepEqual(list(messenger, instagram), [messenger]);
  store.remove("meta-channel", id, page.key);
  assert.deepEqual(list(messenger, instagram), []);
});

test("mixed grants keep live channel order and skip unrelated installations", async (t) => {
  const f = await fixture(t);
  const page = await f.connect();
  const phone = await f.connect("existing");
  const { store, portal } = f.service;
  const { meta } = portal;
  meta.sync.stop();
  const { id } = (await me(f)).user;
  const asset = store.get("meta-channel", id, phone.key);
  const extra = { ...asset, id: "77777" };
  store.put("meta-channel", id, assetKey(extra), extra);
  const user = store.db.prepare("SELECT * FROM customers WHERE id=?").get(id);
  const channels = meta.agentChannels(user);
  assert.equal(channels.length, 3);
  const ids = channels.map((c) => c.id);
  const list = () =>
    meta.selected({ customerId: id, permissions: ["meta:read"], metaIds: ids });
  assert.deepEqual(list(), channels);
  const reads = t.mock.method(store, "get");
  const check = () => {
    const ordered = meta.agentChannels(user);
    reads.mock.resetCalls();
    assert.deepEqual(list(), ordered);
    assert.ok(
      !reads.mock.calls.some(
        ({ arguments: [kind, , key] }) =>
          kind === "meta-channel" && key === assetKey(extra),
      ),
    );
  };
  store.db
    .prepare(
      "UPDATE slots SET updated=0 WHERE kind='meta-channel' AND account=?",
    )
    .run(id);
  check();
  store.put("meta-channel", id, phone.key, {
    ...asset,
    status: "DISCONNECTED",
  });
  check();
  store.remove("meta-channel", id, page.key);
  assert.deepEqual(list(), []);
});

test("mixed OAuth grant survives last QR removal, loses reply on downscope, and cannot follow a re-linked channel", async (t) => {
  const f = await fixture(t);
  const { page, phone } = await install(f);
  const primary = (await me(f)).account.id;
  const flow = await authorize(f);
  const issued = await flow.token({ numbers: [primary], reply: true });
  assert.equal(issued.scope, "whatsapp:read meta:read meta:reply");
  const client = agent(f, issued.access_token, true);
  assert.equal((await client.read("whatsapp_account_list")).accounts.length, 1);
  assert.ok(!(await client.names()).includes("whatsapp_message_send"));
  assert.equal((await client.read("meta_channel_list")).channels.length, 3);
  assert.equal(
    (
      await f.call("/api/app/numbers/delete", f.session, {
        account: primary,
        confirm: true,
      })
    ).status,
    200,
  );
  assert.deepEqual(await client.names(), allNames);
  denied(await client.call("whatsapp_account_list"));
  const refreshed = await flow.refresh(issued, "meta:read");
  assert.equal(refreshed.status, 200);
  const next = await refreshed.json();
  const narrow = agent(f, next.access_token);
  assert.deepEqual(await narrow.names(), readNames);
  assert.deepEqual(await client.names(), readNames);
  assert.equal((await flow.refresh(next, "meta:read meta:reply")).status, 400);
  const original = (await narrow.read("meta_channel_list")).channels;
  const ig = original.find((c) => c.kind === "instagram");
  assert.equal(
    (await f.api("disconnect", { key: page.key, confirm: true })).status,
    200,
  );
  await f.connect("pages");
  await f.hook(fb("instagram", "99001", "fresh", "Mensaje renovado"));
  const channels = (await narrow.read("meta_channel_list")).channels;
  assert.deepEqual(
    channels.map((c) => c.kind),
    ["whatsapp"],
  );
  assert.equal((await me(f)).agents[0].channels.length, 1);
  denied(await narrow.call("meta_thread_list", { channel: ig.id }));
  const nextFlow = await authorize(f);
  assert.equal(nextFlow.channels.length, 3);
  assert.ok(!nextFlow.channels.includes(ig.id));
  assert.equal(
    (await f.api("disconnect", { key: phone.key, confirm: true })).status,
    200,
  );
  assert.equal((await narrow.rpc("tools/list")).status, 401);
  assert.equal((await flow.refresh(next)).status, 400);
  assert.equal((await me(f)).agents.length, 0);
});

test("withdrawal, plan expiry, pending consent and provider removal cannot leave working Meta permissions", async (t) => {
  const f = await fixture(t);
  await install(f);
  const flow = await authorize(f);
  const issued = await flow.token({ reply: true });
  const current = agent(f, issued.access_token);
  assert.deepEqual(await current.names(), allNames);
  const revoke = (await me(f)).agents[0].id;
  assert.equal(
    (await f.call("/api/app/agents/revoke", f.session, { id: revoke })).status,
    200,
  );
  assert.equal((await current.rpc("tools/list")).status, 401);
  assert.equal((await flow.refresh(issued)).status, 400);
  const nextFlow = await authorize(f);
  const access = await nextFlow.token({ reply: true });
  const fresh = agent(f, access.access_token);
  const { db } = f.service.store;
  db.prepare("UPDATE customers SET trial_until=0 WHERE email=?").run(email);
  assert.equal((await fresh.rpc("tools/list")).status, 401);
  assert.equal((await authorize(f)).channels.length, 0);
  db.prepare("UPDATE customers SET trial_until=? WHERE email=?").run(
    Date.now() + 60000,
    email,
  );
  const pending = await authorize(f);
  const approval = await pending.approve({ reply: true });
  assert.equal(approval.status, 303);
  assert.equal((await f.revoke(signed())).status, 200);
  assert.equal((await pending.exchange(approval)).status, 400);
  assert.equal((await fresh.rpc("tools/list")).status, 401);
  assert.equal(f.replyCount(), 0);
});

test("uncertain official sends, closed windows, duplicate requests and receipts use the same inbox and quota as a person", async (t) => {
  const f = await fixture(t);
  const { phone } = await install(f);
  const flow = await authorize(f);
  const issued = await flow.token({ reply: true });
  const client = agent(f, issued.access_token);
  const { items } = await client.read("meta_thread_list");
  const { thread, channel } = items.find((c) => c.kind === "whatsapp");
  const key = { thread, channel, requestId: randomUUID() };
  const args = { ...key, text: "Un mensaje" };
  f.fault("network");
  const outbound = await client.read("meta_message_reply", args);
  assert.equal(outbound.message.status, "uncertain");
  f.fault("");
  assert.equal(
    (await client.read("meta_message_reply", args)).message.status,
    "uncertain",
  );
  const { channel: _, ...manual } = args;
  const viaWeb = await f.api("send", {
    ...manual,
    route: phone.channels[0].key,
  });
  assert.equal((await viaWeb.json()).status, "uncertain");
  assert.equal(f.replyCount(), 1);
  assert.equal((await me(f)).usage.requests, 1);
  await f.hook(
    wa({
      statuses: [
        {
          id: "confirmed",
          status: "delivered",
          biz_opaque_callback_data: outbound.message.id,
        },
      ],
    }),
  );
  assert.equal(
    (await client.read("meta_message_status", key)).message.status,
    "delivered",
  );
  const { db } = f.service.store;
  db.prepare(
    "UPDATE meta_messages SET stamp=stamp-86400000 WHERE thread=? AND outgoing=0",
  ).run(thread);
  assert.equal(
    (await client.read("meta_thread_list", { channel })).items[0].canReply,
    false,
  );
  denied(
    await client.call("meta_message_reply", {
      ...args,
      requestId: randomUUID(),
    }),
  );
  assert.equal(f.replyCount(), 1);
  assert.equal((await me(f)).usage.requests, 1);
});

test("Code Mode discovers only granted Meta operations and cannot bypass a revoked or read-only consent", async (t) => {
  const f = await fixture(t);
  await install(f);
  const path = "/mcp/code";
  const flow = await authorize(f, { path });
  const issued = await flow.token();
  assert.equal(issued.scope, "meta:read");
  const client = agent(f, issued.access_token, false, path);
  assert.deepEqual(await client.names(), ["execute", "search"]);
  const paths = await client.read("search", {
    code: "async()=>Object.keys((await codemode.spec()).paths)",
  });
  assert.deepEqual(
    paths.sort(),
    readNames.map((n) => "/tools/" + n),
  );
  const request = (op, body = {}) =>
    "async()=>await codemode.request({method:'POST',path:'/tools/" +
    op +
    "',body:" +
    JSON.stringify(body) +
    "})";
  const threads = await client.read("execute", {
    code: request("meta_thread_list"),
  });
  assert.equal(threads.items.length, 3);
  const { channel, thread } = threads.items[0];
  const reply = { channel, thread, text: "Respuesta", requestId: randomUUID() };
  denied(
    await client.call("execute", {
      code: request("meta_message_reply", reply),
    }),
  );
  assert.equal(f.replyCount(), 0);
  assert.equal(
    (await agent(f, issued.access_token).rpc("tools/list")).status,
    401,
  );
  const replacement = await authorize(f, { path, client: flow.client_id });
  const writable = await replacement.token({ reply: true, ids: [channel] });
  const changed = agent(f, writable.access_token, false, path);
  assert.equal((await client.rpc("tools/list")).status, 401);
  assert.equal(
    (
      await changed.read("execute", {
        code: request("meta_message_reply", reply),
      })
    ).message.status,
    "accepted",
  );
  assert.equal(f.replyCount(), 1);
  const { agents } = await me(f);
  assert.equal(agents.length, 1);
  assert.equal(
    (await f.call("/api/app/agents/revoke", f.session, { id: agents[0].id }))
      .status,
    200,
  );
  assert.equal((await changed.rpc("tools/list")).status, 401);
});

test("unlinked QR epochs and revoked Meta routes cannot expand mixed grants, including after re-authorization", async (t) => {
  const f = await fixture(t);
  const { page } = await install(f);
  const flow = await authorize(f);
  const primary = (await me(f)).account;
  const issued = await flow.token({
    numbers: [primary.id],
    send: true,
    reply: true,
  });
  const client = agent(f, issued.access_token);
  const names = await client.names();
  assert.ok(
    names.includes("whatsapp_message_send") &&
      names.includes("meta_message_reply"),
  );
  f.service.store.updateAccount(primary.id, { epoch: primary.epoch + 1 });
  assert.deepEqual(await client.names(), allNames);
  assert.equal((await client.read("meta_channel_list")).channels.length, 3);
  const former = (await client.read("meta_channel_list")).channels.find(
    (c) => c.kind === "instagram",
  ).id;
  const { key } = page;
  const grant = f.service.store.get("meta-channel", (await me(f)).user.id, key);
  const user = (await me(f)).user.id;
  f.service.store.put("meta-channel", user, key, {
    ...grant,
    expires: Date.now() - 10,
  });
  const remaining = await client.read("meta_channel_list");
  assert.deepEqual(
    remaining.channels.map((c) => c.kind),
    ["whatsapp"],
  );
  const attempt = (channel) =>
    client.call("meta_message_reply", {
      channel,
      thread: "0".repeat(64),
      text: "test",
      requestId: randomUUID(),
    });
  const error = (await attempt(former)).result;
  assert.equal(error.isError, true);
  const recovery = JSON.parse(error.content[0].text);
  assert.equal(recovery.code, "RELINK_REQUIRED");
  assert.equal(recovery.sent, false);
  assert.ok(recovery.url.endsWith("/app/canales"));
  const unknown = await attempt("0".repeat(64));
  denied(unknown);
  assert.doesNotMatch(JSON.stringify(unknown), /RELINK_REQUIRED/);
  const pending = await authorize(f);
  assert.equal(pending.channels.length, 1);
  const replacement = await authorize(f, { client: flow.client_id });
  await replacement.token({ ids: [], numbers: [primary.id] });
  assert.equal((await client.rpc("tools/list")).status, 401);
  assert.equal((await me(f)).agents[0].channels.length, 0);
});

test("legacy channel bindings retain consent on renewal, unread filters and attachments keep their available text", async (t) => {
  const f = await fixture(t);
  const { phone, page } = await install(f);
  const store = f.service.store;
  const route = phone.channels[0].key;
  const legacy = store.get("meta-route", "", route);
  delete legacy.generation;
  store.put("meta-route", "", route, legacy);
  const flow = await authorize(f);
  const access = await flow.token();
  const client = agent(f, access.access_token);
  await f.connect("existing");
  const current = await client.read("meta_channel_list");
  assert.equal(current.channels.length, 3);
  const [row] = await f.thread(page.channels[0].key);
  await f.api("seen", {
    route: page.channels[0].key,
    thread: row.thread,
    until: row.at,
  });
  const unread = await client.read("meta_thread_list", { unreadOnly: true });
  assert.deepEqual(unread.items.map((c) => c.kind).sort(), [
    "instagram",
    "whatsapp",
  ]);
  for (const type of ["image", "document", "video"]) {
    const caption = "Texto de " + type;
    await f.hook(
      wa({
        messages: [
          {
            id: "msg-" + type,
            from: "15551234567",
            type,
            timestamp: String(Math.floor(Date.now() / 1000)),
            [type]: { caption, id: "attachment-reference" },
          },
        ],
      }),
    );
    const thread = unread.items.find((c) => c.kind === "whatsapp");
    const messages = await client.read("meta_message_list", {
      channel: thread.channel,
      thread: thread.thread,
    });
    assert.ok(messages.items.some((m) => m.text === caption));
    assert.doesNotMatch(JSON.stringify(messages), /attachment-reference/);
  }
});

test("an inbox-only review extension never enables MCP without an active entitlement", async (t) => {
  const f = await fixture(t, {
    reviewPass: { email, through: Date.now() + 86400000 },
  });
  await install(f);
  const flow = await authorize(f);
  const access = await flow.token({ reply: true });
  const client = agent(f, access.access_token);
  f.service.portal.accounts.outbox.send = async () => {
    throw Error("unexpected mail");
  };
  f.service.store.db
    .prepare("UPDATE customers SET trial_until=0 WHERE email=?")
    .run(email);
  assert.equal((await f.view()).enabled, true);
  assert.equal((await authorize(f)).channels.length, 0);
  assert.equal((await client.rpc("tools/list")).status, 401);
  assert.equal(f.replyCount(), 0);
});

test("one concurrent Meta send is charged once and a spent allowance still permits reads and status", async (t) => {
  const f = await fixture(t);
  await install(f);
  const flow = await authorize(f);
  const issued = await flow.token({ reply: true });
  const client = agent(f, issued.access_token);
  const u = f.service.store.db
    .prepare("SELECT * FROM customers WHERE email=?")
    .get(email);
  f.service.store.transaction(() => {
    for (let i = 0; i < 4999; i++) f.service.portal.reserveReply(u);
  });
  const { thread, channel } = (await client.read("meta_thread_list")).items[0];
  const key = { thread, channel, requestId: randomUUID() },
    args = { ...key, text: "Una vez" };
  const results = await Promise.all(
    [1, 2, 3].map(() => client.read("meta_message_reply", args)),
  );
  assert.equal(new Set(results.map((s) => s.message.id)).size, 1);
  assert.equal((await me(f)).usage.requests, 5000);
  denied(
    await client.call("meta_message_reply", {
      ...args,
      requestId: randomUUID(),
    }),
  );
  assert.equal(
    (await client.read("meta_message_status", key)).message.status,
    "accepted",
  );
  assert.equal((await client.read("meta_thread_list")).items.length, 3);
  assert.equal(f.replyCount(), 1);
});

test("consolidated inboxes preserve send receipts and prevent duplicate replies under a new customer identity", async (t) => {
  const f = await fixture(t, { reviewers: [email, other] });
  const destination = await f.register(other);
  const page = await f.connect();
  await f.hook(fb());
  const old = await authorize(f);
  const oldClient = agent(f, (await old.token({ reply: true })).access_token);
  const { channel, thread } = (await oldClient.read("meta_thread_list"))
    .items[0];
  const requestId = randomUUID(),
    text = "Conservar recibo";
  const original = await oldClient.read("meta_message_reply", {
    channel,
    thread,
    requestId,
    text,
  });
  const before = (await me(f)).user.id,
    after = (await me(f, destination)).user.id;
  const { store } = f.service;
  store.transaction(() => {
    const asset = store.get("meta-channel", before, page.key);
    store.remove("meta-channel", before, page.key);
    store.put("meta-channel", after, page.key, asset);
    for (const { key } of page.channels) {
      const binding = store.get("meta-route", "", key);
      store.put("meta-route", "", key, { ...binding, customer: after });
    }
    store.db
      .prepare("UPDATE meta_messages SET customer=? WHERE customer=?")
      .run(after, before);
    store.put(
      "meta-request-alias",
      after,
      "previous",
      before,
      Date.now() + 86400000,
    );
  });
  assert.equal((await oldClient.rpc("tools/list")).status, 401);
  const auth = await authorize(f, { session: destination });
  const client = agent(f, (await auth.token({ reply: true })).access_token);
  const moved = (await client.read("meta_thread_list")).items[0];
  assert.notEqual(moved.channel, channel);
  const key = { channel: moved.channel, thread, requestId };
  const prior = await client.read("meta_message_status", key);
  assert.equal(prior.message.id, original.message.id);
  const repeat = await client.read("meta_message_reply", { ...key, text });
  assert.equal(repeat.message.id, prior.message.id);
  assert.equal(f.replyCount(), 1);
  assert.equal((await me(f, destination)).usage.requests, 0);
});

// These fixtures contain invented participant IDs and provider-only metadata.
// The agent should receive text and temporary references, even over Code Mode.
const historyList = "meta_history_thread_list",
  historyMessages = "meta_history_message_list";
function historyResponse(path, params) {
  assert.equal(params.get("limit"), "20");
  const after = params.get("after");
  const paging = {
    next: "https://ignored.example.test/private-page-grant",
    cursors: { after: "private-continuation" },
  };
  if (after) assert.equal(after, "private-continuation");
  const prior = "2024-04-05T13:22:44+0000";
  if (path === "12345/conversations") {
    assert.equal(params.get("fields"), "id,updated_time,participants");
    const ig = params.get("platform") === "instagram";
    const person = ig ? "9033003820566101" : "7021003210566001";
    const thread = (self, peer, id) => ({
      id,
      updated_time: prior,
      participants: {
        data: [
          { id: self },
          {
            id: peer,
            name: "Comercio de ejemplo",
            email: "private@example.test",
          },
        ],
      },
    });
    const good = thread(
      ig ? "99001" : "12345",
      after ? "44551001" : person,
      ig ? "private-ig-equal=" : "private-fb-thread",
    );
    return Response.json(
      after
        ? { data: [good] }
        : {
            data: [
              good,
              thread("88888", person, "wrong-channel"),
              thread("12345", person, "../wrong-path"),
            ],
            paging,
          },
    );
  }
  const ig = path === "private-ig-equal%3D/messages";
  assert.ok(ig || path === "private-fb-thread/messages");
  assert.equal(
    params.get("fields"),
    "id,created_time,from,to,message,attachments",
  );
  const me = ig ? "99001" : "12345",
    peer = ig ? "9033003820566101" : "7021003210566001";
  const item = (a, b, text, at = prior) => ({
    id: "private-mid",
    created_time: at,
    from: { id: a },
    to: { data: [{ id: b }] },
    message: text,
    attachments: [{ url: "private-content" }],
  });
  if (ig && after)
    return Response.json({
      data: [item(peer, me, "Siguiente página")],
      paging,
    });
  if (ig)
    return Response.json({
      data: Array.from({ length: 21 }, (_, i) =>
        item(me, peer, "Mensaje " + i),
      ),
      paging,
    });
  if (after) return Response.json({ data: [item(peer, me, "Más antiguo")] });
  return Response.json({
    data: [
      item(me, peer, "Respuesta de ejemplo", "2024-04-05T13:22:45+0000"),
      item(peer, me, "Consulta de ejemplo"),
      item("88888", me, "private-other"),
      item(peer, "77777", "private-other"),
      item(me, peer, undefined),
    ],
    paging,
  });
}

test("live Instagram and Messenger history is optional, scoped, paginated and leaves the synchronized inbox untouched", async (t) => {
  let requests = 0;
  const f = await fixture(t, {}, (path, params) => {
    requests++;
    return historyResponse(path, params);
  });
  await install(f);
  const ordinary = await authorize(f);
  assert.match(ordinary.html, /name="history"/);
  assert.doesNotMatch(ordinary.html, /name="history"[^>]*checked/);
  const basic = agent(f, (await ordinary.token()).access_token);
  const channels = (await basic.read("meta_channel_list")).channels;
  const fbId = channels.find((c) => c.kind === "messenger").id;
  const igId = channels.find((c) => c.kind === "instagram").id;
  const waId = channels.find((c) => c.kind === "whatsapp").id;
  assert.ok(channels.every((c) => !c.canReadHistory));
  denied(await basic.call(historyList, { channel: fbId }));
  const limited = await authorize(f, { scope: "meta:read" });
  assert.doesNotMatch(limited.html, /name="history"/);
  assert.equal((await limited.token({ history: true })).scope, "meta:read");
  const phoneOnly = await authorize(f);
  assert.equal(
    (await phoneOnly.token({ ids: [waId], history: true })).scope,
    "meta:read",
  );
  assert.equal(requests, 0);
  const flow = await authorize(f);
  const issued = await flow.token({ history: true, reply: true });
  assert.equal(issued.scope, "meta:read meta:reply meta:history");
  const client = agent(f, issued.access_token, true);
  assert.deepEqual(
    await client.names(),
    [...allNames, historyList, historyMessages].sort(),
  );
  const allowed = (await client.read("meta_channel_list")).channels;
  assert.ok(allowed.every((c) => c.canReadHistory === (c.kind !== "whatsapp")));
  const tool = (await client.list()).find((s) => s.name === historyMessages);
  assert.equal(tool.annotations.readOnlyHint, true);
  assert.equal(tool.annotations.openWorldHint, true);
  assert.deepEqual(tool._meta.securitySchemes[0].scopes, [
    "meta:read",
    "meta:history",
  ]);
  const snapshot = await client.read("meta_thread_list");
  const baseline = f.service.store.db
    .prepare("select count(*) n from meta_messages")
    .get().n;
  denied(await client.call(historyList, { channel: waId }));
  denied(
    await client.call(historyList, { channel: fbId, cursor: "0".repeat(64) }),
  );
  assert.equal(requests, 0);
  const first = await client.read(historyList, { channel: fbId });
  assert.ok(first.nextCursor && first.incomplete);
  assert.equal(first.items.length, 1);
  const row = first.items[0];
  assert.equal(row.label, "Comercio de ejemplo");
  assert.equal(row.canReply, true);
  assert.equal(
    row.thread,
    snapshot.items.find((item) => item.channel === fbId).thread,
  );
  const target = { channel: fbId, historyThread: row.historyThread };
  const older = await client.read(historyList, {
    channel: fbId,
    cursor: first.nextCursor,
  });
  assert.equal(older.nextCursor, null);
  assert.equal(older.items[0].thread, null);
  assert.equal(older.items[0].canReply, false);
  const messages = await client.read(historyMessages, target);
  assert.deepEqual(
    messages.items.map((m) => m.text),
    [
      "Mensaje sin texto disponible.",
      "Consulta de ejemplo",
      "Respuesta de ejemplo",
    ],
  );
  assert.deepEqual(
    messages.items.map((m) => m.outgoing),
    [true, false, true],
  );
  assert.ok(messages.incomplete && messages.more);
  const more = await client.read(historyMessages, {
    ...target,
    cursor: messages.nextCursor,
  });
  assert.equal(more.items[0].text, "Más antiguo");
  assert.equal(more.more, false);
  const ig = await client.read(historyList, { channel: igId });
  const igMessages = await client.read(historyMessages, {
    channel: igId,
    historyThread: ig.items[0].historyThread,
  });
  assert.equal(igMessages.items.length, 21);
  assert.ok(!igMessages.incomplete && igMessages.nextCursor);
  assert.equal(ig.unavailable, 2);
  assert.equal(messages.unavailable, 2);
  const lastIg = await client.read(historyMessages, {
    channel: igId,
    historyThread: ig.items[0].historyThread,
    cursor: igMessages.nextCursor,
  });
  assert.equal(lastIg.items[0].text, "Siguiente página");
  assert.equal(lastIg.nextCursor, null);
  assert.ok(lastIg.incomplete);
  assert.doesNotMatch(
    JSON.stringify({ first, messages, older, more, ig, igMessages }),
    /private|@example|7021003210566001|9033003820566101|wrong-channel|ignored\.example/,
  );
  const reads = requests;
  denied(await client.call(historyMessages, { ...target, channel: igId }));
  denied(
    await client.call(historyList, { channel: igId, cursor: first.nextCursor }),
  );
  denied(
    await client.call(historyList, {
      channel: fbId,
      cursor: messages.nextCursor,
    }),
  );
  denied(
    await client.call(historyMessages, { ...target, cursor: first.nextCursor }),
  );
  denied(
    await client.call(historyMessages, {
      ...target,
      historyThread: older.items[0].historyThread,
      cursor: messages.nextCursor,
    }),
  );
  denied(
    await client.call("meta_message_reply", {
      channel: fbId,
      thread: row.historyThread,
      requestId: randomUUID(),
      text: "No enviar",
    }),
  );
  const another = agent(
    f,
    (await (await authorize(f)).token({ ids: [fbId], history: true }))
      .access_token,
  );
  denied(await another.call(historyMessages, target));
  denied(await another.call(historyList, { channel: igId }));
  assert.equal(requests, reads);
  assert.equal(f.replyCount(), 0);
  assert.equal((await me(f)).usage.requests, 0);
  assert.equal(
    f.service.store.db.prepare("select count(*) n from meta_messages").get().n,
    baseline,
  );
  assert.deepEqual(await client.read("meta_thread_list"), snapshot);
  const resp = await flow.refresh(issued, "meta:read");
  assert.equal(resp.status, 200);
  const next = await resp.json();
  assert.deepEqual(await client.names(), readNames);
  denied(await client.call(historyMessages, target));
  assert.equal(
    (await flow.refresh(next, "meta:read meta:history")).status,
    400,
  );
});

test("a live history request loses access during disconnection, including the old channel after re-link", async (t) => {
  let entered, release;
  const blocked = new Promise((r) => (release = r)),
    started = new Promise((r) => (entered = r));
  const f = await fixture(t, {}, async (path, params) => {
    if (path.endsWith("/messages")) {
      entered();
      await blocked;
    }
    return historyResponse(path, params);
  });
  const { page } = await install(f);
  const flow = await authorize(f);
  const issued = await flow.token({ history: true });
  const client = agent(f, issued.access_token);
  const channel = (await client.read("meta_channel_list")).channels.find(
    (c) => c.kind === "messenger",
  ).id;
  const result = await client.read(historyList, { channel });
  const target = { channel, historyThread: result.items[0].historyThread };
  assert.equal(result.items[0].canReply, false);
  const pending = client.call(historyMessages, target);
  await started;
  try {
    assert.equal(
      (await f.api("disconnect", { key: page.key, confirm: true })).status,
      200,
    );
    await f.connect("pages");
  } finally {
    release();
  }
  const answer = await pending;
  denied(answer);
  assert.doesNotMatch(
    JSON.stringify(answer),
    /Consulta de ejemplo|Respuesta de ejemplo/,
  );
  assert.deepEqual(await client.names(), readNames);
  denied(await client.call(historyMessages, target));
});

test("Code Mode reads authorized history without exposing provider errors or an expired reference", async (t) => {
  let deny = false;
  const f = await fixture(t, {}, (path, params) =>
    deny
      ? Response.json(
          { error: { code: 190, message: "private-page-grant" } },
          { status: 400 },
        )
      : historyResponse(path, params),
  );
  await install(f);
  const path = "/mcp/code";
  const issued = await (
    await authorize(f, { path, scope: "meta:read meta:history" })
  ).token({ history: true });
  const client = agent(f, issued.access_token, false, path);
  const execute = (op, body = {}) => ({
    code:
      "async()=>await codemode.request({method:'POST',path:'/tools/" +
      op +
      "',body:" +
      JSON.stringify(body) +
      "})",
  });
  const { channels } = await client.read(
    "execute",
    execute("meta_channel_list"),
  );
  const channel = channels.find((c) => c.kind === "messenger").id;
  const { items } = await client.read(
    "execute",
    execute(historyList, { channel }),
  );
  const request = execute(historyMessages, {
    channel,
    historyThread: items[0].historyThread,
  });
  assert.equal((await client.read("execute", request)).items.length, 3);
  deny = true;
  const response = await client.call("execute", request);
  denied(response);
  assert.doesNotMatch(JSON.stringify(response), /private-page-grant/);
  deny = false;
  const original = Date.now();
  t.mock.method(Date, "now", () => original + 16 * 60000);
  denied(await client.call("execute", request));
  assert.equal(f.replyCount(), 0);
});

test("a history page checks access at both ends and never returns references after revocation", async (t) => {
  const f = await fixture(t);
  const { channels } = await f.connect();
  const { user } = await me(f);
  const {
    portal: { meta },
    access,
  } = f.service;
  for (let i = 0; i < 8; i++) {
    meta.inbox.catalog(user.id, channels[i % 2].key, {
      conversation: "private-conversation-" + i,
      peer: String(10000 + i),
      label: "Thread " + i,
      stamp: Date.now() - 1000 * i,
    });
  }
  const client = agent(
    f,
    (await (await authorize(f)).token({ history: true })).access_token,
    true,
  );
  const checks = t.mock.method(meta, "agentInbox");
  for (const [name, args] of [
    ["meta_thread_list", {}],
    ["essoria_search", { target: "chats" }],
  ]) {
    checks.mock.resetCalls();
    const { items } = await client.read(name, args);
    assert.equal(items.length, 8);
    assert.equal(new Set(items.map((item) => item.historyThread)).size, 8);
    assert.doesNotMatch(JSON.stringify(items), /private-conversation/);
    assert.equal(checks.mock.callCount(), 2);
  }
  const reference = meta.history.reference.bind(meta.history);
  let count = 0;
  t.mock.method(meta.history, "reference", (ctx, thread) => {
    const ref = reference(ctx, thread);
    if (++count === 8) access.revoke(ctx.grant);
    return ref;
  });
  denied(await client.call("meta_thread_list"));
  assert.equal(count, 8);
});

test("recovery indexes verified participants and private avatars, gates pre-link history, relinks cleanly and discards late Graph data", async (t) => {
  const f = await fixture(t);
  const { user } = await me(f);
  let expiry = false,
    block,
    waitFor,
    paused;
  const delayed = new Promise((r) => {
    waitFor = r;
  });
  const resume = new Promise((r) => {
    paused = r;
  });
  const photo = "https://cdn.example.fbcdn.net/profile.jpg?private=avatar";
  const past = new Date(Date.now() - 42 * 86400000).toISOString();
  const secretText = "Pre-installation-only";
  const recent = {
    id: "remote-40",
    message: "Since installation",
    created_time: new Date().toISOString(),
    from: { id: "88088" },
    to: { data: [{ id: "12345" }] },
  };
  f.intercept(async (url, init) => {
    const path = url.pathname.split("/v27.0/").at(-1);
    if (url.href === photo) {
      assert.equal(new Headers(init.headers).has("Authorization"), false);
      assert.equal(init.redirect, "error");
      return new Response(new Uint8Array([0xff, 0xd8, 0xff]), {
        headers: { "content-type": "image/jpeg" },
      });
    }
    if (init.method !== "GET") return;
    if (path === "12345/subscribed_apps")
      return expiry
        ? Response.json({ error: { code: 190 } }, { status: 401 })
        : Response.json({ data: [{ id: "900009" }] });
    if (path === "12345")
      return Response.json({
        id: path,
        name: "Página actual",
        picture: { data: { url: photo } },
        instagram_business_account: { id: "99001" },
      });
    if (path === "99001")
      return Response.json({
        id: path,
        name: "Nombre de Instagram",
        username: "demo",
        profile_picture_url: photo,
      });
    if (path === "12345/conversations") {
      if (block) {
        waitFor();
        await resume;
      }
      const ig = url.searchParams.get("platform") === "instagram";
      const participants = {
        data: [{ id: "12345" }, { id: "88088", name: "Persona de prueba" }],
      };
      return Response.json({
        data: ig
          ? []
          : [
              {
                id: "example-chat",
                updated_time: recent.created_time,
                participants,
              },
              {
                id: "old-chat",
                updated_time: past,
                participants: {
                  data: [{ id: "12345" }, { id: "88100", name: "Antiguo" }],
                },
              },
              {
                id: "wrong",
                participants: {
                  data: [
                    { id: "9999" },
                    { id: "88088", name: "Not authorized" },
                  ],
                },
              },
            ],
      });
    }
    if (path === "example-chat/messages")
      return Response.json({
        data: [
          recent,
          { ...recent, created_time: past, message: secretText, id: "old" },
        ],
      });
    if (path === "old-chat/messages")
      return Response.json({
        data: [
          {
            ...recent,
            from: { id: "88100" },
            created_time: past,
            message: secretText,
            id: "really-old",
            attachments: {
              data: [{ mime_type: "image/jpeg", image_data: { url: photo } }],
            },
          },
        ],
      });
  });
  const linked = await f.connect(),
    route = linked.channels[0].key;
  const sync = f.service.portal.meta.sync,
    refresh = () => sync.refresh(user.id, linked.key);
  await refresh();
  await refresh();
  const channels = (await f.view()).channels[0].channels;
  assert.equal(channels[0].name, "Página actual");
  assert.equal(channels[1].name, "Nombre de Instagram");
  assert.equal(channels[0].sync.chats, 2);
  assert.equal(channels[0].sync.skipped, 1);
  assert.equal((await f.call(channels[0].avatar, f.session)).status, 200);
  assert.notEqual(
    (await f.call(channels[0].avatar, await f.register(other))).status,
    200,
  );
  assert.doesNotMatch(JSON.stringify(channels), /fbcdn|private|88088|wrong/);
  const web = await f.thread(route);
  assert.equal(web.length, 2);
  assert.ok(web.every((t) => t.unread === 0));
  assert.equal(web[1].label, "Antiguo");
  assert.equal(web[1].historyOnly, true);
  assert.equal(web[1].until, 0);
  const webHistory = await (
    await f.api("history?route=" + route + "&thread=" + web[1].thread)
  ).json();
  assert.equal(webHistory.items[0].text, secretText);
  assert.equal(
    f.service.store.db.prepare("select count(*) n from meta_messages").get().n,
    1,
  );
  const plain = agent(f, (await (await authorize(f)).token({})).access_token);
  const list = await plain.read("meta_thread_list");
  assert.equal(list.items.length, 1);
  assert.equal(list.items[0].text, recent.message);
  assert.ok(!list.items[0].historyThread);
  const consent = agent(
    f,
    (await (await authorize(f)).token({ history: true })).access_token,
  );
  const stored = await consent.read("meta_thread_list");
  assert.equal(stored.items.length, 2);
  const ref = stored.items[1],
    target = { channel: ref.channel, historyThread: ref.historyThread };
  const before = await consent.read(historyMessages, target);
  assert.equal(before.items[0].text, secretText);
  assert.equal(before.items[0].attachments[0].kind, "image");
  const file = await consent.call("meta_media_get", {
    ...target,
    messageId: before.items[0].messageId,
  });
  assert.equal(file.result.content[1].type, "image");
  denied(
    await consent.call("meta_media_get", {
      ...target,
      messageId: webHistory.items[0].messageId,
    }),
  );
  assert.doesNotMatch(JSON.stringify(before), /private|fbcdn|really-old|88100/);
  expiry = true;
  await refresh();
  await refresh();
  assert.equal((await me(f)).alerts.active.length, 1);
  expiry = false;
  await refresh();
  assert.equal((await me(f)).alerts.active.length, 0);
  block = true;
  const pending = refresh();
  await delayed;
  assert.equal(
    (await f.api("disconnect", { key: linked.key, confirm: true })).status,
    200,
  );
  paused();
  await pending;
  for (const kind of [
    "meta-body",
    "meta-directory",
    "meta-profile",
    "meta-avatar",
    "meta-health",
    "meta-sync",
  ])
    assert.equal(
      f.service.store.db
        .prepare("select count(*) n from slots where kind=?")
        .get(kind).n,
      0,
      kind,
    );
  assert.equal(
    f.service.store.db.prepare("select count(*) n from meta_catalog").get().n,
    0,
  );
  denied(
    await consent.call("meta_media_get", {
      ...target,
      messageId: before.items[0].messageId,
    }),
  );
});

test("real MCP shape for native and forwarded media, private CDN fetch, per-channel rules, deduplication and no live sends", async (t) => {
  const f = await fixture(t);
  await install(f);
  const uploads = [],
    sent = [],
    downloads = [];
  const cdn = "https://s.example.fbcdn.net/test.jpg?private=hidden";
  const cloud =
    "https://lookaside.fbsbx.com/whatsapp_business/attachments?private=hidden";
  f.intercept(async (url, init) => {
    const path = url.pathname.split("/v27.0/").at(-1);
    if (url.href === cdn || url.href === cloud) {
      assert.equal(init.redirect, "error");
      assert.equal(
        new Headers(init.headers).has("Authorization"),
        url.href === cloud,
      );
      downloads.push(url.hostname);
      return new Response("media-fixture", {
        headers: { "content-type": "image/jpeg" },
      });
    }
    if (path === "887766") {
      assert.equal(url.searchParams.get("phone_number_id"), "33333");
      return Response.json({ url: cloud, mime_type: "image/jpeg", id: path });
    }
    if (init.method !== "POST") return;
    if (path.endsWith("/media") || path.endsWith("/message_attachments")) {
      assert.ok(init.body instanceof FormData);
      const official = path === "33333/media",
        content = init.body.get(official ? "file" : "filedata");
      assert.ok(content.size > 0);
      uploads.push({ path, form: init.body });
      return Response.json(
        official ? { id: "887766" } : { attachment_id: "uploaded-private" },
      );
    }
    if (path.endsWith("/messages")) {
      sent.push(JSON.parse(init.body));
      return Response.json(
        path === "33333/messages"
          ? { messages: [{ id: "wa-" + sent.length }] }
          : { message_id: "fb-" + sent.length },
      );
    }
  });
  const incoming = fb("page", "12345", "file-msg", "photo");
  incoming.entry[0].messaging[0].sender.id = "7021003210566001";
  incoming.entry[0].messaging[0].message.attachments = [
    { type: "image", payload: { url: cdn } },
    {
      type: "image",
      payload: { url: "https://fbcdn.net.example.test/not-allowed" },
    },
  ];
  await f.hook(incoming);
  await f.hook(
    wa({
      messages: [
        {
          type: "image",
          from: "15551234567",
          id: "file-wa",
          timestamp: String(Math.floor(Date.now() / 1000)),
          image: { id: "887766", mime_type: "image/jpeg" },
        },
      ],
    }),
  );
  const client = agent(
    f,
    (await (await authorize(f)).token({ reply: true })).access_token,
  );
  const index = await client.read("meta_thread_list");
  const base64 = Buffer.from("test-media").toString("base64");
  for (const c of index.items) {
    const { thread, channel, kind } = c,
      pair = { thread, channel };
    const list = await client.read("meta_message_list", pair);
    if (kind !== "instagram") {
      const file = list.items.find((m) => m.attachments);
      assert.equal(file.attachments.length, 1);
      const ref = { thread, messageId: file.id };
      const m = await client.call("meta_media_get", { channel, ...ref });
      assert.equal(m.result.content[1].type, "image");
      assert.doesNotMatch(
        JSON.stringify([list, m]),
        /fbcdn|private|887766|https:/,
      );
      const other = index.items.find((row) => row.kind !== kind);
      denied(
        await client.call("meta_media_get", { channel: other.channel, ...ref }),
      );
      const r = await client.read("meta_media_reply", {
        ...pair,
        requestId: randomUUID(),
        source: ref,
      });
      assert.equal(r.message.status, "accepted");
    }
    for (const [media, mimeType] of [
      ["image", "image/jpeg"],
      ["audio", "audio/mpeg"],
      ["video", "video/mp4"],
      ["document", "application/pdf"],
    ]) {
      const request = {
        ...pair,
        requestId: randomUUID(),
        kind: media,
        base64,
        mimeType,
        fileName: "test-file",
      };
      const before = sent.length,
        reply = await client.read("meta_media_reply", request);
      assert.equal(reply.message.status, "accepted");
      assert.equal(reply.message.attachments[0].kind, media);
      // Exercise both current and pre-upgrade replay identities without
      // adding more sends to the same customer's rate window.
      if (media === "document" || media === "image") {
        const stored = f.service.store.db
          .prepare("SELECT route FROM meta_messages WHERE id=?")
          .get(reply.message.id);
        const previousBody = f.service.store.get(
          "meta-body",
          stored.route,
          reply.message.id,
        );
        assert.match(previousBody.fingerprint, /^media2:/);
        previousBody.fingerprint = createHash("sha256")
          .update(JSON.stringify([media, "test-file", mimeType, base64, ""]))
          .digest("hex");
        f.service.store.put(
          "meta-body",
          stored.route,
          reply.message.id,
          previousBody,
          Date.now() + 60000,
        );
      }
      assert.equal(
        (await client.read("meta_media_reply", request)).message.status,
        "accepted",
      );
      assert.equal(sent.length, before + 1);
      const last = sent.at(-1);
      if (kind === "whatsapp") {
        assert.equal(last.type, media);
        assert.equal(last[media].id, "887766");
      } else {
        assert.equal(
          last.message.attachment.type,
          media === "document" ? "file" : media,
        );
        assert.equal(
          last.message.attachment.payload.attachment_id,
          "uploaded-private",
        );
        assert.equal(
          uploads.at(-1).form.get("platform"),
          kind === "instagram" ? "instagram" : null,
        );
      }
      if (media === "image")
        denied(
          await client.call("meta_media_reply", {
            ...request,
            base64: Buffer.from("different").toString("base64"),
          }),
        );
    }
    if (kind === "instagram")
      denied(
        await client.call("meta_media_reply", {
          ...pair,
          kind: "document",
          mimeType: "text/plain",
          base64,
          requestId: randomUUID(),
        }),
      );
  }
  assert.equal(downloads.length, 4);
  assert.equal(uploads.length, 14);
  assert.equal(sent.length, 14);
});

test("one compact authorized search spans QR and official inboxes without read receipts or secret fields", async (t) => {
  const f = await fixture(t);
  await install(f);
  const id = (await me(f)).account.id,
    chat = "15550000004@s.whatsapp.net";
  f.service.sessions.ingest(id, {
    key: { remoteJid: chat, id: "qr-search", fromMe: false },
    messageTimestamp: Math.floor(Date.now() / 1000),
    message: { conversation: "Pédido de prueba QR" },
  });
  const token = await (
    await authorize(f)
  ).token({ numbers: [id], history: true });
  const client = agent(f, token.access_token);
  const accounts = await client.read("essoria_search");
  assert.equal(accounts.items.length, 4);
  const opts = { target: "messages", query: "pedido", limit: 2 };
  const a = await client.read("essoria_search", opts);
  const b = await client.read("essoria_search", {
    ...opts,
    cursor: a.nextCursor,
  });
  assert.equal(b.items.length, 1);
  assert.deepEqual([...a.sources, ...b.sources].map((x) => x.kind).sort(), [
    "instagram",
    "qr",
    "whatsapp",
  ]);
  assert.doesNotMatch(
    JSON.stringify([a, b]),
    /private|example.test|remoteJid|body|from_user/,
  );
  const ig = await client.read("essoria_search", {
    target: "chats",
    kind: "instagram",
    unreadOnly: true,
  });
  assert.equal(ig.items.length, 1);
  const focused = await client.read("essoria_search", {
    target: "messages",
    source: ig.sources[0].channel,
    chat: ig.items[0].thread,
    preview: 0,
  });
  assert.equal(focused.items.length, 1);
  assert.equal(focused.items[0].text, undefined);
  assert.equal(
    (await client.read("meta_thread_list", { unreadOnly: true })).items.length,
    3,
  );
});

test("message search pages tied timestamps across channels and within a selected thread", async (t) => {
  const f = await fixture(t);
  await f.connect();
  const at = Date.now();
  for (const text of ["first", "unrelated", "last"]) {
    const event = fb("page", "12345", text, text, at);
    if (text === "unrelated") event.entry[0].messaging[0].sender.id = "66002";
    await f.hook(event);
  }
  await f.hook(fb("instagram", "99001", "other", "other channel", at));
  const client = agent(f, (await (await authorize(f)).token({})).access_token);
  const search = (args) =>
    client.read("essoria_search", { target: "messages", limit: 1, ...args });
  const newest = await search({});
  assert.equal(newest.items[0].text, "other channel");
  const previous = await search({ cursor: newest.nextCursor });
  assert.equal(previous.items[0].text, "last");
  assert.deepEqual((await search({ before: at })).items, []);
  const { sources } = await search({ kind: "messenger" });
  const scope = { source: sources[0].channel, chat: sources[0].thread };
  const first = await search(scope);
  const next = await search({ ...scope, cursor: first.nextCursor });
  assert.equal(first.items[0].text, "last");
  assert.equal(next.items[0].text, "first");
  assert.equal(next.nextCursor, undefined);
  assert.deepEqual((await search({ ...scope, before: at })).items, []);
  assert.deepEqual((await search({ ...scope, chat: "' OR 1=1 --" })).items, []);
});

test("signed WhatsApp Business history is isolated from ordinary reads, duplicates, mismatched senders and other businesses", async (t) => {
  const f = await fixture(t);
  const { channels } = await f.connect("existing"),
    route = channels[0].key;
  const self = "15550123",
    peer = "1555010101",
    date = Math.floor(Date.now() / 1000);
  const ordinary = agent(
    f,
    (await (await authorize(f)).token({})).access_token,
  );
  const packet = (field, details, waba = "22222") => {
    const data = wa(
      {
        metadata: {
          phone_number_id: "33333",
          display_phone_number: "+1 555 0123",
        },
        ...details,
      },
      waba,
    );
    data.entry[0].changes[0].field = field;
    return data;
  };
  const msg = (id, from, to, age = 3600) => ({
    id,
    from,
    to,
    type: "text",
    timestamp: String(date - age),
    text: { body: "Texto " + id },
  });
  const event = packet("history", {
    history: [
      {
        threads: [
          {
            id: peer,
            messages: [
              msg("antes", peer, self),
              msg("respuesta", self, peer, 2400),
              msg("intruso", "1555019999", self),
              msg("otro-negocio", peer, "1555010001"),
              msg("caducado", peer, self, 40 * 86400),
            ],
          },
        ],
      },
    ],
  });
  assert.equal((await f.hook(event, false)).status, 403);
  assert.equal(
    (await f.hook(packet("history", event.entry[0].changes[0].value, "99999")))
      .status,
    200,
  );
  assert.equal((await f.thread(route)).length, 0);
  await f.hook(event);
  await f.hook(event);
  assert.equal((await ordinary.read("meta_thread_list")).items.length, 0);
  const flow = await authorize(f),
    issued = await flow.token({ history: true });
  assert.match(issued.scope, /meta:history/);
  const client = agent(f, issued.access_token);
  const { items } = await client.read("meta_thread_list");
  assert.equal(items.length, 1);
  const { channel, thread } = items[0];
  const read = (who) => who.read("meta_message_list", { channel, thread });
  assert.deepEqual(
    (await read(client)).items.map((x) => [x.text, x.outgoing]),
    [
      ["Texto antes", false],
      ["Texto respuesta", true],
    ],
  );
  assert.equal((await read(ordinary)).items.length, 0);
  await f.hook(
    packet("smb_message_echoes", {
      message_echoes: [msg("eco", self, peer, 0), msg("no-eco", peer, self, 0)],
    }),
  );
  assert.deepEqual(
    (await read(ordinary)).items.map((x) => x.text),
    ["Texto eco"],
  );
  assert.equal(
    (
      await client.read("essoria_search", {
        target: "messages",
        query: "antes",
      })
    ).items.length,
    1,
  );
  assert.equal(
    (
      await ordinary.read("essoria_search", {
        target: "messages",
        query: "antes",
      })
    ).items.length,
    0,
  );
  assert.equal(f.replyCount(), 0);
});
test("app, Graph, OAuth and MCP emit only bounded operational signals and let agents expand a single preview", async (t) => {
  const reports = [],
    events = [];
  const diagnostics = new Diagnostics(
    [
      {
        operation: (row) => events.push(row.activity),
        write: (r) => reports.push(r),
        close: async () => {},
      },
    ],
    "c".repeat(40),
  );
  const f = await fixture(t, {}, undefined, diagnostics);
  const { user, account } = await me(f);
  const secretBody = "SENTINEL 🐾 ".repeat(85);
  assert.equal(
    (await f.call("/api/diagnostics", null, { theme: "dark" })).status,
    204,
  );
  assert.equal(
    (
      await f.call("/api/diagnostics", null, {
        theme: "dark",
        query: secretBody,
      })
    ).status,
    413,
  );
  assert.equal(
    (
      await f.call("/api/diagnostics", null, {
        theme: "dark",
        query: "SENTINEL",
      })
    ).status,
    400,
  );
  await f.connect("existing");
  const incoming = msg(secretBody);
  assert.equal((await f.hook(incoming, false)).status, 403);
  assert.equal((await f.hook(incoming)).status, 200);
  await f.hook(incoming);
  const client = agent(
    f,
    (await (await authorize(f)).token({ reply: true })).access_token,
  );
  const { channel, thread } = (await client.read("meta_thread_list")).items[0];
  const list = await client.read("meta_message_list", {
    channel,
    thread,
    preview: 30,
  });
  assert.equal(list.items[0].truncated, true);
  assert.ok(list.items[0].text.length <= 31);
  const messageId = list.items[0].id;
  assert.equal(
    (await client.read("meta_message_list", { channel, thread, messageId }))
      .items[0].text,
    secretBody.trim(),
  );
  denied(
    await client.call("meta_message_list", {
      channel,
      thread: "f".repeat(64),
      messageId,
    }),
  );
  const compact = await client.read("essoria_search", {
    target: "messages",
    query: "sentinel",
    preview: 0,
  });
  assert.equal(compact.items[0].id, messageId);
  assert.ok(!compact.items[0].text);
  await client.read("meta_message_reply", {
    requestId: randomUUID(),
    channel,
    thread,
    text: secretBody.slice(0, 50),
  });
  const receipt = wa({ statuses: [{ id: "wa-1", status: "delivered" }] });
  await f.hook(receipt);
  await f.hook(receipt);
  f.service.portal.connections.record(
    user.id,
    account.id,
    "qr",
    "interrupted",
    "timeout",
  );
  f.service.portal.connections.record(
    user.id,
    account.id,
    "qr",
    "connected",
    "startup",
  );
  f.service.portal.connections.record(
    user.id,
    account.id,
    "qr",
    "relink",
    "session_closed",
  );
  await f.call("/api/app/agents/revoke", f.session, {
    id: (await me(f)).agents[0].id,
  });
  for (const [event, outcome] of [
    ["service", "started"],
    ["account", "created"],
    ["theme", "dark"],
    ["connection", "connected"],
    ["webhook", "rejected"],
    ["message", "received"],
    ["consent", "authorized"],
    ["agent", "authorized"],
    ["tool", "ok"],
    ["search", "ok"],
    ["receipt", "delivered"],
    ["connection", "recovered"],
    ["alert", "created"],
    ["agent", "revoked"],
  ]) {
    assert.ok(
      events.find((e) => e.event === event && e.outcome === outcome),
      event + " " + outcome,
    );
  }
  assert.equal(
    events.filter((e) => e.event === "message" && e.outcome === "received")
      .length,
    1,
  );
  assert.equal(
    events.filter((e) => e.event === "receipt" && e.outcome === "delivered")
      .length,
    1,
  );
  const encoded = JSON.stringify([events, reports]);
  for (const word of [
    "SENTINEL",
    "sentinel",
    account.id,
    user.id,
    email,
    "15551234567",
    channel,
    thread,
    messageId,
    "private-page-grant",
    "private-wa-grant",
  ])
    assert.ok(!encoded.includes(word));
});
