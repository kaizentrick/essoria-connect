import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { createOAuth } from "../dist/oauth.mjs";
import { fixture } from "./helpers.mjs";

test("OAuth cleanup keeps live records when storage defers the expiry index", (t) => {
  const f = fixture(t, { publicUrl: "https://whatsapp.example.test" });
  const open = () =>
    createOAuth({ config: f.config, storePath: join(f.dir, "oauth.sqlite") })
      .store;
  const now = Math.floor(Date.now() / 1000);
  t.mock.timers.enable({ apis: ["Date"], now: now * 1000 });
  const old = open();
  old.db.exec("DROP INDEX records_expiry; VACUUM");
  old.set("client", "permanent", {});
  old.set("pending", "past", {}, now - 1);
  old.set("grant", "boundary", {}, now);
  old.set("grant", "live", {}, now + 60);
  old.db.close();

  const exec = DatabaseSync.prototype.exec;
  t.mock.method(DatabaseSync.prototype, "exec", function (sql) {
    const pages = this.prepare("PRAGMA page_count").get().page_count;
    exec.call(this, "PRAGMA max_page_count=" + pages);
    return exec.call(this, sql);
  });
  const warn = t.mock.method(console, "warn", () => {});
  const full = open();
  assert.equal(warn.mock.callCount(), 1);
  const ids = (store) =>
    store.db
      .prepare("SELECT id FROM records ORDER BY id")
      .all()
      .map((r) => r.id);
  full.clean();
  assert.deepEqual(ids(full), ["boundary", "live", "permanent"]);
  assert.equal(full.get("grant", "boundary"), undefined);
  full.db.close();

  DatabaseSync.prototype.exec.mock.restore();
  const reopened = open();
  t.after(() => reopened.db.close());
  assert.ok(
    reopened.db
      .prepare("SELECT 1 FROM sqlite_master WHERE name='records_expiry'")
      .get(),
  );
  t.mock.timers.tick(1000);
  reopened.clean();
  assert.deepEqual(ids(reopened), ["live", "permanent"]);
  reopened.db
    .prepare(
      `WITH RECURSIVE seq(id) AS (VALUES(1) UNION ALL SELECT id+1 FROM seq WHERE id<10000)
     INSERT INTO records SELECT 'pending', id, '', ? - id%60 FROM seq`,
    )
    .run(now);
  reopened.clean();
  assert.deepEqual(ids(reopened), ["live", "permanent"]);
  assert.deepEqual(reopened.get("grant", "live"), {});
});

test("OAuth discovery, PKCE, CSRF, scope reduction, persistence, refresh and credential revocation", async (t) => {
  const f = fixture(t),
    origin = "https://whatsapp.example.test",
    resource = origin + "/mcp",
    a = f.store.createAccount("Private account"),
    key = f.access.issue(a.id, ["read", "send"]);
  const settings = {
    config: {
      ...f.config,
      publicUrl: origin,
      ownerProfileId: f.access.ownerProfileId,
    },
    adminToken: f.config.adminToken,
    storePath: join(f.dir, "oauth.sqlite"),
    authorizeNumbers: async (req) =>
      f.access.identify(req.headers["x-fixture-session"]),
    resolvePrincipal: async (p) => f.access.resolve(p),
  };
  const o = createOAuth(settings),
    http = createServer(o.app);
  await new Promise((r) => http.listen(0, "127.0.0.1", r));
  const base = "http://127.0.0.1:" + http.address().port;
  t.after(async () => {
    http.closeAllConnections();
    await new Promise((r) => http.close(r));
    o.store.db.close();
  });
  const form = (path, body, headers = {}) =>
    fetch(base + path, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        ...headers,
      },
      body: new URLSearchParams(body),
      redirect: "manual",
    });
  const register = (uri) =>
    fetch(base + "/register", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        client_name: "Any MCP agent",
        redirect_uris: [uri],
        token_endpoint_auth_method: "none",
        grant_types: ["authorization_code", "refresh_token"],
        response_types: ["code"],
      }),
    });
  const md = await (
    await fetch(base + "/.well-known/oauth-authorization-server")
  ).json();
  assert(md.code_challenge_methods_supported.includes("S256"));
  assert(md.authorization_response_iss_parameter_supported);
  const prm = await (
    await fetch(base + "/.well-known/oauth-protected-resource/mcp")
  ).json();
  assert.equal(prm.resource, resource);
  assert.equal((await register("http://evil.invalid/callback")).status, 400);
  assert.equal((await register("http://127.0.0.1:9911/callback")).status, 201);
  const client = await (
      await register("https://agent.example.test/callback")
    ).json(),
    verifier = "a".repeat(64),
    challenge = createHash("sha256").update(verifier).digest("base64url");
  assert(client.client_id);
  async function authorize(
    accessKey,
    send = false,
    selectedResource = resource,
  ) {
    const params = new URLSearchParams({
      client_id: client.client_id,
      redirect_uri: client.redirect_uris[0],
      response_type: "code",
      code_challenge: challenge,
      code_challenge_method: "S256",
      resource: selectedResource,
      scope: "whatsapp:read whatsapp:send whatsapp:manage",
      state: "preserved",
    });
    const res = await fetch(base + "/authorize?" + params, {
      redirect: "manual",
    });
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("referrer-policy"), "same-origin");
    assert(
      res.headers
        .get("content-security-policy")
        .includes("form-action 'self';"),
    );
    const html = await res.text(),
      id = html.match(/entrar\?oauth=([a-zA-Z0-9_-]+)/)[1],
      proof = html.match(/name="proof" value="([^"]+)"/)[1],
      cookie = res.headers.get("set-cookie").split(";")[0];
    assert.equal(
      (
        await form(
          "/oauth/consent",
          { request: id, proof, key: accessKey },
          { origin },
        )
      ).status,
      400,
    );
    assert.equal(
      (
        await form(
          "/oauth/consent",
          { request: id, proof, key: accessKey },
          { origin: "https://evil.invalid", cookie },
        )
      ).status,
      403,
    );
    const approval = await form(
      "/oauth/consent",
      {
        request: id,
        proof,
        company: "yes",
        number: a.id,
        ...(send ? { send: "yes", manage: "yes" } : {}),
      },
      { origin, cookie, "x-fixture-session": accessKey },
    );
    assert.equal(approval.status, 303);
    const redirect = new URL(approval.headers.get("location"));
    assert.equal(redirect.searchParams.get("iss"), md.issuer);
    assert.equal(redirect.searchParams.get("state"), "preserved");
    return redirect.searchParams.get("code");
  }
  const code = await authorize(key.token),
    exchange = {
      grant_type: "authorization_code",
      client_id: client.client_id,
      code,
      code_verifier: verifier,
      redirect_uri: client.redirect_uris[0],
      resource,
    };
  assert.equal(
    (await form("/token", { ...exchange, code_verifier: "wrong" })).status,
    400,
  );
  assert.equal(
    (
      await form("/token", {
        ...exchange,
        resource: "https://evil.invalid/mcp",
      })
    ).status,
    400,
  );
  const tokens = await (await form("/token", exchange)).json();
  assert(tokens.access_token && tokens.refresh_token);
  assert.equal((await form("/token", exchange)).status, 400);
  const auth = await o.provider.verifyAccessToken(tokens.access_token);
  assert.deepEqual(auth.scopes, ["whatsapp:read"]);
  assert.equal(auth.principal.accountId, a.id);
  const reopened = createOAuth(settings);
  assert.equal(
    (await reopened.provider.verifyAccessToken(tokens.access_token)).principal
      .profileId,
    a.profileId,
  );
  reopened.store.db.close();
  const refresh = {
    grant_type: "refresh_token",
    client_id: client.client_id,
    refresh_token: tokens.refresh_token,
    resource,
  };
  assert.equal(
    (await form("/token", { ...refresh, scope: "whatsapp:manage" })).status,
    400,
  );
  const rotated = await (await form("/token", refresh)).json();
  assert(rotated.access_token);
  assert.equal((await form("/token", refresh)).status, 400);
  f.access.revoke(key.id);
  await assert.rejects(() =>
    o.provider.verifyAccessToken(rotated.access_token),
  );
  assert.equal(
    (await form("/token", { ...refresh, refresh_token: rotated.refresh_token }))
      .status,
    400,
  );
  const codeResource = resource + "/code";
  const codeModeCode = await authorize(
    f.config.adminToken,
    false,
    codeResource,
  );
  assert.equal(
    (await form("/token", { ...exchange, code: codeModeCode, resource }))
      .status,
    400,
  );
  const codeModeTokens = await (
    await form("/token", {
      ...exchange,
      code: codeModeCode,
      resource: codeResource,
    })
  ).json();
  const codeAuth = await o.provider.verifyAccessToken(
    codeModeTokens.access_token,
  );
  assert.equal(codeAuth.resource, codeResource);
  assert.deepEqual(codeAuth.scopes, ["whatsapp:read"]);
  assert.equal(
    (
      await form("/token", {
        ...refresh,
        refresh_token: codeModeTokens.refresh_token,
        resource,
      })
    ).status,
    400,
  );
  const ownerCode = await authorize(f.config.adminToken, true),
    owner = await (
      await form("/token", { ...exchange, code: ownerCode })
    ).json();
  assert.deepEqual(
    (await o.provider.verifyAccessToken(owner.access_token)).scopes,
    ["whatsapp:read", "whatsapp:send", "whatsapp:manage"],
  );
  assert.equal(
    (
      await form("/revoke", {
        client_id: client.client_id,
        token: owner.refresh_token,
        token_type_hint: "refresh_token",
      })
    ).status,
    200,
  );
  await assert.rejects(() => o.provider.verifyAccessToken(owner.access_token));
});
