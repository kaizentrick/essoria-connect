import test from "node:test";
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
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
  "meta_channel_list",
  "meta_message_list",
  "meta_message_status",
  "meta_thread_list",
];
const allNames = [...readNames, "meta_message_reply"].sort();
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
      const reply = tool.name === "meta_message_reply";
      assert.equal(tool.annotations.readOnlyHint, !reply);
      assert.equal(tool.annotations.openWorldHint, reply);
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
  assert.ok((await old.names()).every((n) => n.startsWith("whatsapp_")));
  denied(await old.call("meta_thread_list"));
  const { access, config } = f.service;
  for (const token of [
    access.issue(primary, ["read", "send"]).token,
    config.adminToken,
  ]) {
    const native = agent(f, token);
    assert.ok((await native.names()).every((n) => n.startsWith("whatsapp_")));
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
  for (let i = 0; i < 99; i++) f.service.portal.reserveReply(u);
  const { thread, channel } = (await client.read("meta_thread_list")).items[0];
  const key = { thread, channel, requestId: randomUUID() },
    args = { ...key, text: "Una vez" };
  const results = await Promise.all(
    [1, 2, 3].map(() => client.read("meta_message_reply", args)),
  );
  assert.equal(new Set(results.map((s) => s.message.id)).size, 1);
  assert.equal((await me(f)).usage.requests, 100);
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
  assert.equal(params.get("fields"), "id,created_time,from,to,message");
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
