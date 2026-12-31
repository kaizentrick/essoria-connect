import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { initialize, loadConfig } from "../dist/config.js";
import { Service } from "../dist/service.js";
import { fakeDriver } from "./helpers.mjs";

const origin = "https://essoria.example",
  email = "pruebas@example.test",
  other = "other@example.test";
const appSecret = "secret-only-for-test-app",
  verifyToken = "verification-placeholder-for-test-traffic";
const digest = (b) => createHmac("sha256", appSecret).update(b).digest();
const cookie = (res, name = "essoria_session") =>
  res.headers
    .getSetCookie()
    .find((c) => c.startsWith(name + "="))
    ?.split(";")[0];
const fb = (
  object = "page",
  target = "12345",
  mid = "msg1",
  text = "¿A qué hora abren?",
  stamp = Date.now(),
) => ({
  object,
  entry: [
    {
      id: target,
      messaging: [
        {
          sender: { id: "66001" },
          recipient: { id: target },
          timestamp: stamp,
          message: { mid, text },
        },
      ],
    },
  ],
});
const wa = (details = {}, waba = "22222") => ({
  object: "whatsapp_business_account",
  entry: [
    {
      id: waba,
      changes: [
        {
          field: "messages",
          value: { metadata: { phone_number_id: "33333" }, ...details },
        },
      ],
    },
  ],
});
const signed = (actor = "42424", at = Date.now()) => {
  const data = Buffer.from(
    JSON.stringify({
      issued_at: Math.floor(at / 1000),
      algorithm: "HMAC-SHA256",
      user_id: actor,
    }),
  ).toString("base64url");
  return digest(data).toString("base64url") + "." + data;
};
async function fixture(t, more = {}, historyRead, diagnostics, messagePricing = false) {
  const dir = mkdtempSync(join(tmpdir(), "essoria-official-"));
  initialize(dir);
  const calls = [];
  let intercept;
  let fault = "",
    replyCount = 0,
    templateCount = 0;
  const config = loadConfig({
    WA_DATA_DIR: dir,
    WA_PUBLIC_URL: origin,
    WA_PORT: "0",
    WA_AUTO_START: "false",
  });
  const meta = {
    appId: "900009",
    appSecret,
    version: "v27.0",
    verifyToken,
    access: "review",
    reviewers: [email],
    pagesConfigId: "88811",
    whatsappConfigId: "88822",
    existingConfigId: "88833",
    ...more,
    transport: async (url, init) => {
      if (intercept) {
        const response = await intercept(url, init);
        if (response) return response;
      }
      const { method, headers, body } = init;
      const path = url.pathname.replace("/v27.0/", "");
      const bearer = headers.get("Authorization");
      calls.push({ path, method, body, bearer });
      assert.equal(url.origin, "https://graph.facebook.com");
      assert.equal(url.searchParams.has("access_token"), false);
      if (path === "oauth/access_token") {
        assert.equal(method, "POST");
        assert.equal(body.get("client_secret"), appSecret);
        return Response.json({
          access_token: "private-user-grant",
          expires_in: 5000000,
        });
      }
      assert.equal(
        url.searchParams.get("appsecret_proof"),
        createHmac("sha256", appSecret).update(bearer.slice(7)).digest("hex"),
      );
      if (path === "me") return Response.json({ id: "42424" });
      if (path === "me/businesses")
        return Response.json({
          data: [{ id: "44444", name: "Taller de prueba" }],
        });
      if (path === "me/accounts")
        return Response.json({
          data: [
            {
              id: "12345",
              name: "Página <única>",
              access_token: "private-page-grant",
              instagram_business_account: { id: "99001", username: "ejemplo" },
            },
          ],
        });
      if (path === "44444/owned_whatsapp_business_accounts")
        return Response.json({ data: [{ id: "22222", name: "Comercio" }] });
      if (path === "44444/client_whatsapp_business_accounts")
        return Response.json({ data: [] });
      if (path === "22222")
        return Response.json({ id: "22222", name: "Comercio" });
      if (path === "22222/phone_numbers")
        return Response.json({
          data: [
            {
              id: "33333",
              display_phone_number: "+1 555 0123",
              status: "CONNECTED",
            },
          ],
        });
      if (path.endsWith("/subscribed_apps")) {
        if (fault === "subscription")
          return Response.json(
            {
              error: { code: 200, message: "do not expose private-page-grant" },
            },
            { status: 403 },
          );
        return Response.json({ success: true });
      }
      if (path === "22222/message_templates") {
        if (method === "GET")
          return Response.json({
            data: [
              {
                id: "52122",
                name: "hora",
                language: "es_MX",
                status: "PENDING",
                components: [
                  { type: "BODY", text: "Tu cita ha sido programada." },
                ],
              },
            ],
          });
        templateCount++;
        return Response.json({ id: "52122", status: "PENDING" });
      }
      if (
        historyRead &&
        method === "GET" &&
        (path.endsWith("/conversations") || path.endsWith("/messages"))
      ) {
        assert.equal(bearer, "Bearer private-page-grant");
        assert.equal(body, undefined);
        return historyRead(path, url.searchParams);
      }
      if (path.endsWith("/messages")) {
        replyCount++;
        if (fault === "network") throw Error("connection lost");
        if (fault === "graph")
          return Response.json(
            { error: { code: 131047, message: "private-page-grant" } },
            { status: 400 },
          );
        return Response.json(
          path === "33333/messages"
            ? { messages: [{ id: "wa-" + replyCount }] }
            : { message_id: "fb-" + replyCount },
        );
      }
      return Response.json({ error: { code: 100 } }, { status: 400 });
    },
  };
  const fake = fakeDriver();
  const service = new Service(config, fake.factory, {
    signupOpen: true,
    messagePricing,
    commercialReady: false,
    diagnostics,
    meta,
  });
  await service.start();
  t.after(async () => {
    await service.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const base = service.address();
  const call = (p, session, data) =>
    fetch(base + p, {
      method: data ? "POST" : "GET",
      headers: {
        ...(session ? { cookie: session } : {}),
        ...(data ? { origin, "content-type": "application/json" } : {}),
      },
      redirect: "manual",
      body: data ? JSON.stringify(data) : undefined,
    });
  const register = async (address) =>
    cookie(
      await call("/api/app/register", null, {
        name: "Taller",
        email: address,
        password: "test-only-password",
        acceptedTerms: true,
      }),
    );
  const session = await register(email);
  const api = (suffix = "", data, s = session) =>
    call("/api/app/meta" + (suffix ? "/" + suffix : ""), s, data);
  const view = async (s = session) => (await api("", undefined, s)).json();
  const start = async (flow, s = session) => {
    const r = await api("start", { flow }, s),
      data = await r.json();
    assert.equal(r.status, 200, JSON.stringify(data));
    const binder = cookie(r, "essoria_meta");
    const state = data.state ?? new URL(data.url).searchParams.get("state");
    return {
      data,
      binder,
      state,
      finish: (c = binder) =>
        call("/auth/meta/callback?state=" + state + "&code=example", c),
    };
  };
  const connect = async (flow = "pages", s = session) => {
    const f = await start(flow, s);
    const done = await f.finish();
    assert.equal(
      done.headers.get("location"),
      "/app/canales?meta=seleccionar",
    );
    const { pending } = await view(s);
    assert.equal(pending.length, 1);
    const r = await api("connect", { key: pending[0].key }, s);
    assert.equal(r.status, 200);
    return r.json();
  };
  const hook = (event, sign = true) => {
    const raw = JSON.stringify(event);
    return fetch(base + "/api/meta/webhook", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-hub-signature-256":
          "sha256=" + digest(sign ? raw : "other").toString("hex"),
      },
      body: raw,
    });
  };
  const revoke = (token, type = "deletion") =>
    fetch(base + "/api/meta/" + type, {
      method: "POST",
      body: new URLSearchParams({ signed_request: token }),
    });
  const thread = async (route) =>
    (await (await api("threads?route=" + route)).json()).items;
  return {
    calls,
    intercept: (handler) => {
      intercept = handler;
    },
    call,
    api,
    view,
    start,
    connect,
    register,
    session,
    service,
    fake,
    base,
    hook,
    revoke,
    thread,
    fault: (v) => (fault = v),
    replyCount: () => replyCount,
    templateCount: () => templateCount,
  };
}

export { fixture, email, origin, other, cookie, verifyToken, fb, wa, signed };
