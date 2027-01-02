import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import Stripe from "stripe";
import { fixture, fb, other, email } from "./meta-fixture.mjs";
import { message } from "./helpers.mjs";
import { packs } from "../dist/plan.js";
import { Credits } from "../dist/credits.js";
import { Billing } from "../dist/billing.js";

async function setup(t) {
  const f = await fixture(t, {}, undefined, undefined, true);
  const { store, sessions, portal } = f.service;
  const me = async (session = f.session) =>
    (await f.call("/api/app/me", session)).json();
  const { user, account } = await me();
  const balance = () => portal.credits.balance(user.id);
  const pair = async () => {
    await sessions.start(account.id);
    const socket = f.fake.sockets.at(-1);
    await socket.emit({ "connection.update": { connection: "open" } });
    return socket;
  };
  return {
    ...f,
    me,
    user,
    account,
    pair,
    sessions,
    portal,
    db: store.db,
    balance,
  };
}

test("a new free workspace gets 50 shared messages each UTC month, forever, with no rollover or reset on restart", async (t) => {
  const f = await setup(t);
  const settings = await (await f.call("/api/app/config")).json();
  assert.deepEqual(settings.billing.packs, [
    { messages: 500, cents: 600 },
    { messages: 1000, cents: 1000 },
    { messages: 3000, cents: 2400 },
    { messages: 10000, cents: 6900 },
  ]);
  assert.equal(settings.billing.price, undefined);
  assert.equal(f.user.trialUntil, 0);
  assert.equal((await f.me()).billing.accessActive, true);
  assert.equal((await f.me()).billing.numberLimit, 1);
  assert.equal(
    (await f.call("/api/app/numbers", f.session, { label: "extra" })).status,
    400,
  );
  assert.equal(
    (
      await f.call("/api/app/checkout", f.session, {
        quantity: 1,
        quote: { currency: "usd", monthlyCents: 1000, next: null },
      })
    ).status,
    400,
  );
  const second = await f.register(other);
  const otherId = (await f.me(second)).user.id;
  const meter = f.portal.credits;
  t.mock.timers.enable({ apis: ["Date"], now: Date.UTC(2027, 0, 1) - 1 });
  for (let i = 0; i < 49; i++) {
    meter.reserve(f.user.id, "fake" + i);
    meter.settle("fake" + i, true);
    meter.settle("fake" + i, true);
  }
  meter.reserve(f.user.id, "in-flight");
  assert.equal(f.balance().remaining, 0);
  assert.equal(f.balance().used, 49);
  assert.throws(() => meter.reserve(f.user.id, "extra"), { status: 429 });
  assert.equal(meter.balance(otherId).remaining, 50);
  const after = new Credits(f.portal.accounts.outbox);
  assert.equal(after.balance(f.user.id).remaining, 1);
  t.mock.timers.tick(1);
  assert.equal(f.balance().remaining, 50);
  assert.equal(f.balance().renews, Date.UTC(2027, 1, 1));
  after.settle("in-flight", true);
  assert.equal(f.balance().used, 0);
  t.mock.timers.tick(365 * 86400000);
  assert.equal(f.balance().remaining, 50);
  const client = f.db
    .prepare("SELECT * FROM customers WHERE id=?")
    .get(f.user.id);
  assert.equal(f.portal.entitled(client), true);
  assert.equal(
    f.portal.numberLimit({
      ...client,
      paid_from: Date.now() - 1,
      paid_until: Date.now() + 10000,
      billing_state: "active",
      billing_quantity: 3,
    }),
    3,
  );
  assert.equal(
    f.portal.usesMessages({ ...client, trial_until: Date.now() + 1 }),
    false,
  );
  assert.equal(f.portal.usesMessages({ ...client, owner_access: 1 }), false);
});

test("QR, Messenger and agent sends share credits. Reads, inbound, failed calls, callbacks and replays don't spend twice", async (t) => {
  const f = await setup(t);
  const {
    channels: [page, instagram],
  } = await f.connect();
  assert.equal(!!instagram, true);
  const socket = await f.pair();
  const id = f.account.id;
  await socket.emit({
    "messages.upsert": {
      type: "notify",
      messages: [message("inbound"), message("inbound")],
    },
  });
  await f.hook(fb());
  const [one] = await f.thread(page.key);
  assert.equal(f.balance().remaining, 50);
  const send = () =>
    f.sessions.send(id, "15550000099", "request-credit-a01", { text: "hola" });
  const [sent] = await Promise.all([send(), send()]);
  await send();
  assert.equal(socket.sends.length, 1);
  await socket.emit({
    "messages.update": [
      {
        key: { remoteJid: sent.chatId, id: sent.messageId, fromMe: true },
        update: { status: 3 },
      },
    ],
  });
  assert.equal(f.balance().remaining, 49);
  const req = {
    route: page.key,
    thread: one.thread,
    requestId: randomUUID(),
    text: "Gracias",
  };
  for (let i = 0; i < 2; i++)
    assert.equal((await (await f.api("send", req)).json()).status, "accepted");
  assert.equal(f.replyCount(), 1);
  assert.equal(f.balance().remaining, 48);
  f.fault("graph");
  assert.notEqual(
    (await f.api("send", { ...req, requestId: randomUUID() })).status,
    200,
  );
  f.fault("network");
  const unknown = { ...req, requestId: randomUUID() };
  assert.equal(
    (await (await f.api("send", unknown)).json()).status,
    "uncertain",
  );
  await f.api("send", unknown);
  assert.equal(f.balance().remaining, 48);
  assert.equal(f.balance().pending, 0);
  assert.equal(f.replyCount(), 3);
  assert.equal((await f.me()).billing.balance.used, 2);
});

test("the last free message cannot be spent by two channels at once. Uncertain QR is charged once on subsequent receipt", async (t) => {
  const f = await setup(t);
  const {
    channels: [page],
  } = await f.connect();
  await f.hook(fb());
  const [thread] = await f.thread(page.key);
  const socket = await f.pair();
  for (let i = 0; i < 49; i++) {
    f.portal.credits.reserve(f.user.id, "once" + i);
    f.portal.credits.settle("once" + i, true);
  }
  const release = Promise.withResolvers(),
    entered = Promise.withResolvers();
  let key;
  socket.socket.send = async (jid, _payload, id) => {
    key = { id, remoteJid: jid, fromMe: true };
    entered.resolve();
    await release.promise;
    throw new Error("uncertain");
  };
  const send = () =>
    f.sessions.send(f.account.id, "15550000099", "request-uncertain-x", {
      text: "Test",
    });
  const waiting = assert.rejects(send(), /unknown/);
  try {
    await entered.promise;
    assert.equal(f.balance().pending, 1);
    const resp = await f.api("send", {
      route: page.key,
      thread: thread.thread,
      text: "test",
      requestId: randomUUID(),
    });
    assert.equal(resp.status, 429);
    assert.equal(f.replyCount(), 0);
  } finally {
    release.resolve();
    await waiting;
  }
  assert.equal(f.balance().remaining, 1);
  await assert.rejects(send(), /unknown/);
  await socket.emit({
    "messages.update": [
      { key, update: { status: 2 } },
      { key, update: { status: 3 } },
    ],
  });
  assert.equal(f.balance().remaining, 0);
  assert.equal(f.balance().used, 50);
  assert.equal((await f.me()).billing.accessActive, true);
  assert.equal(
    (await f.hook(fb("page", "12345", "still-receiving"))).status,
    200,
  );
});

test("the free limit rejects another Page or WhatsApp but still permits relinking the same Page", async (t) => {
  const f = await setup(t);
  await f.connect();
  await f.connect();
  await f.pair();
  async function attempt(flow) {
    const start = await f.start(flow);
    await start.finish();
    const view = await f.view();
    return f.api("connect", { key: view.pending[0].key });
  }
  assert.match((await (await attempt("existing")).json()).error, /WhatsApp/);
  f.intercept(async (url) =>
    url.pathname.endsWith("/me/accounts")
      ? Response.json({
          data: [{ id: "88888", name: "Other", access_token: "synthetic" }],
        })
      : undefined,
  );
  assert.match((await (await attempt("pages")).json()).error, /plan gratis/);
  assert.equal((await f.me()).billing.balance.remaining, 50);
});

test("a free workspace that picked Cloud cannot start a second WhatsApp over QR", async (t) => {
  const f = await setup(t);
  await f.connect("existing");
  await assert.rejects(f.sessions.start(f.account.id), /WhatsApp Cloud/);
  assert.equal(f.fake.sockets.length, 0);
});

test("the offer is consistent across public pages, registration and referrals", async (t) => {
  const f = await setup(t);
  for (const path of [
    "/",
    "/registro",
    "/linktree",
    "/precios",
    "/guias/dos-numeros-whatsapp",
    "/terminos",
  ]) {
    const r = await f.call(path);
    assert.equal(r.status, 200, path);
    const html = await r.text();
    if (path === "/precios")
      assert.match(
        html,
        /por correo cuando te queden 100 envíos y de nuevo al llegar a 50/,
      );
    assert.doesNotMatch(
      html,
      /(?:7|30) días (?:de prueba|sin tarjeta|gratis)|USD 17.50 al mes|[Cc]ada adicional cuesta|Envíos por QR sin tope|plan-calculator|Suscripción mensual/,
      path,
    );
    assert.match(
      html,
      path.includes("/guias/")
        ? /Comparte una recarga/
        : /50 envíos|>50<\/strong> envíos/,
      path,
    );
    if (path === "/precios")
      for (const { cents } of packs)
        assert.ok(html.includes("USD " + cents / 100));
  }
});

async function commerce(t) {
  const f = await setup(t);
  const config = {
    ...f.portal.options,
    commercialReady: true,
    stripeKey: "sk_test_synthetic_fixture",
    stripeWebhook: "whsec_synthetic_fixture",
    stripeAccount: "acct_fixture",
  };
  const byId = new Map(),
    requests = [];
  const client = {
    webhooks: new Stripe(config.stripeKey).webhooks,
    rawRequest: async () => ({
      id: config.stripeAccount,
      business_profile: { url: "https://essoria.app" },
    }),
    customers: { create: async () => ({ id: "cus_fixture" }) },
    checkout: {
      sessions: {
        async create(body, { idempotencyKey }) {
          assert.equal(body.mode, "payment");
          assert.equal(body.client_reference_id, idempotencyKey);
          assert.equal(body.customer, "cus_fixture");
          assert.equal(body.subscription_data, undefined);
          assert.equal(body.line_items.length, 1);
          assert.equal(body.line_items[0].quantity, 1);
          assert.equal(body.line_items[0].price_data.currency, "usd");
          assert.match(body.integration_identifier, /^essoria-pack-[a-z]{8}$/);
          assert.equal(body.adaptive_pricing.enabled, false);
          assert.match(
            body.custom_text.submit.message,
            body.locale === "en"
              ? /One-time payment.*No automatic renewal/
              : /Pago único/,
          );
          const id = "cs_test_" + requests.length;
          const s = {
            id,
            url: "https://checkout.stripe.com/c/pay/" + id,
            mode: "payment",
            livemode: false,
            status: "open",
            payment_status: "unpaid",
            client_reference_id: idempotencyKey,
            customer: body.customer,
            currency: "usd",
            amount_total: body.line_items[0].price_data.unit_amount,
          };
          byId.set(id, s);
          requests.push({ s, body });
          return s;
        },
        async retrieve(id) {
          return byId.get(id);
        },
        async expire(id) {
          const s = byId.get(id);
          s.status = "expired";
          return s;
        },
      },
    },
    charges: {
      retrieve: async (id) =>
        requests.find((r) => r.s.payment_intent?.latest_charge.id === id).s
          .payment_intent.latest_charge,
    },
  };
  const billing = new Billing(
    Object.assign(Object.create(f.portal), {
      config: { ...f.portal.config, publicUrl: "http://127.0.0.1:8787" },
    }),
    config,
    client,
  );
  f.portal.billing = billing;
  const buy = (pack) => f.call("/api/app/checkout", f.session, pack);
  const pay = (s) => {
    s.status = "complete";
    s.payment_status = "paid";
    s.payment_intent = {
      id: "pi_" + s.id,
      amount_received: s.amount_total,
      currency: s.currency,
      status: "succeeded",
      customer: s.customer,
      latest_charge: {
        id: "ch_" + s.id,
        paid: true,
        captured: true,
        payment_intent: "pi_" + s.id,
        amount: s.amount_total,
        amount_refunded: 0,
        currency: s.currency,
        customer: s.customer,
      },
    };
    return s.payment_intent.latest_charge;
  };
  function event(type, object) {
    return {
      type,
      id: "evt_" + randomUUID(),
      livemode: false,
      data: { object },
    };
  }
  async function deliver(event, bad = false) {
    const payload = JSON.stringify(event);
    const header = Stripe.webhooks.generateTestHeaderString({
      payload,
      secret: bad ? "wrong" : config.stripeWebhook,
    });
    const r = await fetch(f.base + "/api/billing/webhook", {
      method: "POST",
      body: payload,
      headers: {
        "Content-Type": "application/json",
        "stripe-signature": header,
      },
    });
    return r.status;
  }
  return { ...f, billing, pay, buy, requests, deliver, event, client };
}

test("each fixed USD top-up uses one Checkout and a signed confirmed payment grants credits only once", async (t) => {
  const f = await commerce(t);
  assert.equal((await f.buy({ ...packs[0], cents: 1 })).status, 400);
  assert.equal(
    (await f.buy({ ...packs[0], customer: "not-mine" })).status,
    400,
  );
  assert.equal(f.requests.length, 0);
  const calls = await Promise.all([f.buy(packs[0]), f.buy(packs[0])]);
  assert.deepEqual(await calls[0].json(), await calls[1].json());
  assert.equal(f.requests.length, 1);
  let total = 0;
  const another = await f.register(other);
  for (const [i, p] of packs.entries()) {
    if (i) assert.equal((await f.buy(p)).status, 200);
    const { s, body } = f.requests[i];
    assert.equal(s.amount_total, p.cents);
    assert.match(body.line_items[0].price_data.product_data.name, /envíos/);
    s.status = "complete";
    const completed = f.event("checkout.session.completed", s);
    assert.equal(await f.deliver(completed, true), 400);
    assert.equal(await f.deliver(completed), 200);
    assert.equal((await f.me()).billing.processing, true);
    assert.equal(f.balance().remaining, total || 50);
    f.pay(s);
    const success = f.event("checkout.session.async_payment_succeeded", s);
    assert.deepEqual(
      await Promise.all([f.deliver(success), f.deliver(success)]),
      [200, 200],
    );
    assert.equal(
      await f.deliver(f.event("checkout.session.completed", s)),
      200,
    );
    total += p.messages;
    assert.equal(f.balance().remaining, total);
    assert.equal(f.balance().renews, null);
    assert.equal((await f.me(another)).billing.balance.remaining, 50);
  }
  assert.equal(f.balance().remaining, 14500);
  assert.equal((await f.me()).billing.numberLimit, null);
  assert.equal(
    (await f.call("/api/app/numbers", f.session, { label: "Segunda línea" }))
      .status,
    201,
  );
  const [one, two] = (await f.me()).numbers;
  for (const n of [one, two]) {
    await f.sessions.start(n.id);
    const socket = f.fake.sockets.at(-1);
    socket.self =
      (n === one ? "15550000091" : "15550000092") + ":2@s.whatsapp.net";
    await socket.emit({ "connection.update": { connection: "open" } });
    await f.sessions.send(
      n.id,
      "15550000093",
      "request-same-on-different-lines",
      { text: "Gracias" },
    );
  }
  assert.equal(f.balance().remaining, 14498);
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  t.mock.timers.tick(400 * 86400000);
  assert.equal(
    new Credits(f.portal.accounts.outbox).balance(f.user.id).remaining,
    14498,
  );
});

test("only confirmed prepaid debits email the owner once at 100 and 50, across QR, Meta, restart and a new pack", async (t) => {
  const f = await commerce(t);
  const otherId = (await f.me(await f.register(other))).user.id;
  const box = f.portal.accounts.outbox;
  const mail = [];
  box.send = async (letter) => {
    mail.push(letter);
  };
  const meter = f.portal.credits;
  meter.reserve(otherId, "free");
  meter.settle("free", true);
  const topUp = async () => {
    assert.equal((await f.buy(packs[0])).status, 200);
    const { s } = f.requests.at(-1);
    f.pay(s);
    assert.equal(
      await f.deliver(f.event("checkout.session.completed", s)),
      200,
    );
  };
  await topUp();
  const spend = (count) =>
    f.service.store.transaction(() => {
      for (let i = 0; i < count; i++) {
        const key = randomUUID();
        meter.reserve(f.user.id, key);
        meter.settle(key, true);
      }
    });
  spend(398);
  for (const id of ["a", "b"]) meter.reserve(f.user.id, id);
  assert.equal(f.balance().remaining, 100);
  meter.settle("a", false);
  meter.settle("b", true);
  assert.equal(f.balance().remaining, 101);
  assert.equal(f.db.prepare("SELECT COUNT(*) n FROM mail_outbox").get().n, 0);
  const socket = await f.pair();
  const qr = () =>
    f.sessions.send(f.account.id, "15550000093", "cross-100-unique", {
      text: "Hola",
    });
  const sent = await qr();
  await qr();
  await socket.emit({
    "messages.update": [
      {
        key: { remoteJid: sent.chatId, id: sent.messageId, fromMe: true },
        update: { status: 3 },
      },
    ],
  });
  assert.equal(f.balance().remaining, 100);
  await box.active;
  assert.equal(mail.length, 1);
  spend(49);
  const {
    channels: [page],
  } = await f.connect();
  await f.hook(fb());
  const [one] = await f.thread(page.key);
  const req = {
    route: page.key,
    thread: one.thread,
    requestId: randomUUID(),
    text: "Gracias",
  };
  for (let i = 0; i < 2; i++)
    assert.equal((await f.api("send", req)).status, 200);
  await box.active;
  assert.equal(f.balance().remaining, 50);
  assert.equal(mail.length, 2);
  for (const [index, level] of [100, 50].entries()) {
    const letter = mail[index];
    assert.equal(letter.to, email);
    assert.equal(letter.subject, `Te quedan ${level} envíos en Essoria`);
    for (const body of [letter.html, letter.text]) {
      assert.ok(body.includes("/app/cuenta#facturacion"));
      assert.ok(body.includes(`Te quedan ${level} envíos`));
      assert.doesNotMatch(body, /Gracias|15550000093/);
    }
  }
  await topUp();
  spend(449);
  meter.reserve(f.user.id, "late");
  const restarted = new Credits(box);
  restarted.settle("late", true);
  restarted.settle("late", true);
  await new Promise(setImmediate);
  await box.active;
  assert.deepEqual(
    mail.map((m) => m.subject),
    [mail[0].subject, mail[1].subject, mail[0].subject],
  );
  box.send = async () => {
    throw Object.assign(new Error("temporary"), { responseCode: 451 });
  };
  spend(50);
  await new Promise(setImmediate);
  await box.active;
  const queued = () =>
    f.db
      .prepare(
        "SELECT COUNT(*) n FROM mail_outbox WHERE template='balance50' AND state='queued'",
      )
      .get().n;
  assert.equal(queued(), 1);
  await topUp();
  assert.equal(queued(), 0);
  assert.equal(f.balance().remaining, 550);
});

test("a recharge in the last millisecond of grace keeps all lines open and cancels the downgrade", async (t) => {
  const f = await commerce(t);
  const recharge = async () => {
    assert.equal((await f.buy(packs[0])).status, 200);
    const { s } = f.requests.at(-1);
    f.pay(s);
    assert.equal(
      await f.deliver(f.event("checkout.session.completed", s)),
      200,
    );
    assert.equal(f.balance().remaining, 500);
  };
  await recharge();
  assert.equal(
    (await f.call("/api/app/numbers", f.session, { label: "Segunda línea" }))
      .status,
    201,
  );
  const { numbers } = await f.me();
  const another = await f.me(await f.register(other));
  const user = f.portal.user({ headers: { cookie: f.session } });
  assert.equal(
    f.portal.authorizedFor(user, [numbers[0].id, another.account.id]),
    false,
  );
  for (const [i, n] of numbers.entries()) {
    await f.sessions.start(n.id);
    const socket = f.fake.sockets.at(-1);
    socket.self = "1555000008" + i + ":2@s.whatsapp.net";
    await socket.emit({ "connection.update": { connection: "open" } });
  }
  for (let i = 0; i < 499; i++) {
    f.portal.credits.reserve(user.id, "initial-" + i);
    f.portal.credits.settle("initial-" + i, true);
  }
  const send = (n, request) =>
    f.sessions.send(n.id, "15550000093", request, { text: "Hola" });
  await send(numbers[0], "last-message-paid");
  assert.equal(f.balance().remaining, 0);
  const end = f.balance().graceEnds;
  assert.ok(Math.abs(end - Date.now() - 15 * 86400000) < 1000);
  t.mock.timers.enable({ apis: ["Date"], now: end - 1 });
  f.db.prepare("UPDATE web_sessions SET expires=?").run(end + 86400000);
  f.db.prepare("UPDATE lease SET expires=?").run(end + 86400000);
  await f.portal.reviewBalances();
  assert.equal(f.balance().renews, null);
  assert.equal(f.balance().remaining, 0);
  assert.throws(() => f.portal.credits.reserve(user.id, "after-month-end"), {
    code: "message_limit",
  });
  for (const n of numbers) {
    await assert.rejects(send(n, "blocked-no-credits"), {
      code: "message_limit",
    });
    assert.equal(f.service.store.account(n.id).state, "open");
  }
  assert.equal(f.fake.sockets.flatMap((s) => s.sends).length, 1);
  assert.equal((await f.me()).numbers.length, 2);
  await recharge();
  t.mock.timers.tick(2);
  await f.portal.reviewBalances();
  assert.equal(f.balance().graceEnds, null);
  assert.equal((await f.me()).billing.numberLimit, null);
  await send(numbers[1], "after-another-pack");
  assert.equal(f.balance().remaining, 499);
  assert.equal(f.fake.sockets.length, 2);
});

async function exhaust(f) {
  assert.equal((await f.buy(packs[0])).status, 200);
  const { s } = f.requests.at(-1);
  f.pay(s);
  assert.equal(await f.deliver(f.event("checkout.session.completed", s)), 200);
  f.db
    .prepare(
      "WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<499) INSERT INTO message_sends SELECT 'used-'||i,?,'paid',1 FROM n",
    )
    .run(f.user.id);
  return () => {
    const meter = f.portal.credits;
    meter.reserve(f.user.id, "last");
    meter.settle("last", true);
    meter.settle("last", true);
    const until = Date.now() + 60 * 86400000;
    // Advance the billing clock without expiring the fixture's browser and service lease.
    f.db.prepare("UPDATE web_sessions SET expires=?").run(until);
    f.db.prepare("UPDATE lease SET expires=?").run(until);
    return f.balance().graceEnds;
  };
}

test("the customer picks one QR and separate Instagram and Facebook accounts. Local history survives, and the free allowance starts next month", async (t) => {
  const day = 86400000;
  t.mock.timers.enable({ apis: ["Date"], now: Date.UTC(2026, 11, 20, 10) });
  const f = await commerce(t);
  const spendLast = await exhaust(f);
  const {
    channels: [page, ig],
  } = await f.connect();
  const {
    channels: [cloud],
  } = await f.connect("existing");
  f.intercept(async (url) =>
    url.pathname.endsWith("/me/accounts")
      ? Response.json({
          data: [
            {
              id: "88888",
              name: "Destino",
              access_token: "synthetic",
              instagram_business_account: { id: "99999", username: "segunda" },
            },
          ],
        })
      : undefined,
  );
  const {
    channels: [page2, ig2],
  } = await f.connect();
  await f.hook(fb("page", "12345", "history"));
  await f.hook(fb("instagram", "99999", "ig-extra"));
  assert.equal(
    (await f.call("/api/app/numbers", f.session, { label: "Ventas" })).status,
    201,
  );
  const [first, second] = (await f.me()).numbers;
  for (const [i, n] of [first, second].entries()) {
    await f.sessions.start(n.id);
    const socket = f.fake.sockets.at(-1);
    socket.self = "1555555000" + i + ":2@s.whatsapp.net";
    await socket.emit({
      "connection.update": { connection: "open" },
      "creds.update": { me: { id: socket.self } },
    });
    await socket.emit({
      "messages.upsert": { type: "notify", messages: [message("kept-" + i)] },
    });
  }
  const sent = [],
    box = f.portal.accounts.outbox;
  box.send = async (letter) => {
    sent.push(letter);
  };
  const ends = spendLast();
  assert.equal(ends, Date.UTC(2027, 0, 4, 10));
  const choice = {
    whatsapp: second.id,
    instagram: ig.key,
    messenger: page2.key,
    ends,
  };
  const save = (payload) => f.call("/api/app/billing/keep", f.session, payload);
  assert.equal((await save({ ...choice, whatsapp: randomUUID() })).status, 400);
  assert.equal((await save({ ...choice, instagram: page.key })).status, 400);
  assert.equal((await save(choice)).status, 200);
  assert.deepEqual(
    (await f.me()).billing.keep.map((c) => c.selected),
    [second.id, page2.key, ig.key],
  );
  assert.equal(sent.length, 1);
  assert.match(sent[0].text, /15 días/);
  assert.match(sent[0].text, /2027/);
  assert.match(sent[0].text, /UTC/);
  t.mock.timers.tick(12 * day - 1);
  await f.portal.reviewBalances();
  assert.equal(sent.length, 1);
  t.mock.timers.tick(1);
  await f.portal.reviewBalances();
  await f.portal.reviewBalances();
  await box.active;
  assert.equal(sent.length, 2);
  assert.match(sent.at(-1).subject, /plan gratis/);
  assert.equal(f.balance().remaining, 0);
  assert.equal((await f.me()).billing.numberLimit, null);
  t.mock.timers.tick(3 * day);
  await f.portal.reviewBalances();
  await f.portal.reviewBalances();
  const after = await f.me();
  assert.equal(after.billing.numberLimit, 1);
  assert.equal(after.billing.balance.waiting, true);
  assert.equal(after.billing.balance.remaining, 0);
  assert.equal(after.billing.balance.renews, Date.UTC(2027, 1, 1));
  assert.equal((await save(choice)).status, 400);
  assert.equal(after.numbers[0].archived, true);
  assert.equal(after.numbers[0].state, "paused");
  assert.equal(after.numbers[1].state, "open");
  assert.equal(f.fake.sockets[0].closed, true);
  assert.equal(f.fake.sockets[1].closed, false);
  assert.equal(f.sessions.canRun(first.id), false);
  assert.equal(f.sessions.canRun(second.id), true);
  await assert.rejects(f.sessions.start(first.id));
  const threads = await f.call(
    "/api/app/qr/threads?route=" + first.id,
    f.session,
  );
  assert.equal(threads.status, 200);
  assert.equal((await threads.json()).items.length, 1);
  const channels = (await f.view()).channels.flatMap((c) => c.channels);
  assert.deepEqual(
    channels
      .filter((c) => !c.archived)
      .map((c) => c.key)
      .sort(),
    [ig.key, page2.key].sort(),
  );
  assert.ok(channels.find((c) => c.key === cloud.key).archived);
  const [row] = await f.thread(page.key);
  assert.ok(row);
  const before = f.db
    .prepare("SELECT COUNT(*) n FROM meta_messages WHERE route=?")
    .get(page.key).n;
  await f.hook(fb("page", "12345", "must-not-arrive"));
  assert.equal(
    f.db
      .prepare("SELECT COUNT(*) n FROM meta_messages WHERE route=?")
      .get(page.key).n,
    before,
  );
  await f.hook(fb("page", "88888", "still-arrives"));
  assert.equal((await f.thread(page2.key)).length, 1);
  assert.equal((await f.thread(ig2.key)).length, 1);
  assert.equal(sent.length, 2);
  t.mock.timers.tick(Date.UTC(2027, 1, 1) - Date.now() - 1);
  assert.equal(f.balance().remaining, 0);
  t.mock.timers.tick(1);
  assert.equal(f.balance().remaining, 50);
  assert.equal(f.balance().waiting, false);
  await f.sessions.send(second.id, "15550000093", "first-after-reset", {
    text: "Hola",
  });
  assert.equal(f.balance().remaining, 49);
  assert.equal(f.fake.sockets[1].sends.length, 1);
});

test("choosing Cloud closes the QR and retains its inbox. A paid Checkout already confirmed at Stripe prevents an overdue reset", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.UTC(2027, 0, 5) });
  const f = await commerce(t);
  const spendLast = await exhaust(f);
  await f.pair();
  const {
    channels: [cloud],
  } = await f.connect("existing");
  const ends = spendLast();
  assert.equal(
    (
      await f.call("/api/app/billing/keep", f.session, {
        whatsapp: cloud.key,
        instagram: null,
        messenger: null,
        ends,
      })
    ).status,
    200,
  );
  t.mock.timers.tick(15 * 86400000);
  await f.portal.reviewBalances();
  assert.equal(f.fake.sockets[0].closed, true);
  assert.equal(f.sessions.canRun(f.account.id), false);
  assert.equal(f.portal.meta.hasCloud(f.user.id), true);
  assert.equal(f.balance().remaining, 0);
  await assert.rejects(f.sessions.start(f.account.id));
  assert.equal((await f.buy(packs[0])).status, 200);
  const { s } = f.requests.at(-1);
  f.pay(s);
  assert.equal(await f.deliver(f.event("checkout.session.completed", s)), 200);
  assert.equal(f.balance().remaining, 500);
  assert.equal((await f.me()).billing.numberLimit, null);
  f.db
    .prepare(
      "WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<499) INSERT INTO message_sends SELECT 'again-'||i,?,'paid',1 FROM n",
    )
    .run(f.user.id);
  f.portal.credits.reserve(f.user.id, "last-second");
  f.portal.credits.settle("last-second", true);
  t.mock.timers.tick(15 * 86400000 - 1);
  assert.equal((await f.buy(packs[0])).status, 200);
  f.pay(f.requests.at(-1).s);
  t.mock.timers.tick(1);
  await f.portal.reviewBalances();
  assert.equal(f.balance().remaining, 500);
  assert.equal(f.balance().graceEnds, null);
  assert.equal(f.portal.meta.hasCloud(f.user.id), true);
});

test("overlapping payments, mismatched evidence, asynchronous failures and refunds cannot mint extra credits", async (t) => {
  const f = await commerce(t);
  await f.buy(packs[0]);
  await f.buy(packs[1]);
  assert.equal(f.requests[0].s.status, "expired");
  const s = f.requests[1].s;
  s.status = "complete";
  assert.equal(await f.deliver(f.event("checkout.session.completed", s)), 200);
  assert.equal((await f.buy(packs[1])).status, 400);
  assert.equal(
    await f.deliver(f.event("checkout.session.async_payment_failed", s)),
    200,
  );
  assert.equal((await f.buy(packs[2])).status, 200);
  const paid = f.requests[2].s;
  const charge = f.pay(paid);
  for (const changes of [
    { currency: "mxn" },
    { amount_total: 1 },
    { customer: "wrong" },
    { livemode: true },
    { client_reference_id: "wrong" },
    { mode: "subscription" },
  ]) {
    const original = { ...paid };
    Object.assign(paid, changes);
    await assert.rejects(
      f.billing.refresh(f.portal.user({ headers: { cookie: f.session } })),
      /no coincide/,
    );
    Object.assign(paid, original);
    assert.equal(f.balance().remaining, 50);
  }
  const signed = f.event("checkout.session.completed", paid);
  charge.amount_refunded = 1200;
  const partial = f.event("charge.refunded", charge);
  assert.equal(await f.deliver(partial), 200);
  assert.equal(await f.deliver(signed), 200);
  assert.equal(f.balance().remaining, 1500);
  const dispute = { charge: charge.id, id: "dp_fixture" };
  assert.equal(
    await f.deliver(f.event("charge.dispute.created", dispute)),
    200,
  );
  assert.equal(f.balance().remaining, 0);
  assert.equal(
    await f.deliver(
      f.event("charge.dispute.closed", { ...dispute, status: "won" }),
    ),
    200,
  );
  assert.equal(
    await f.deliver(f.event("charge.dispute.created", dispute)),
    200,
  );
  assert.equal(f.balance().remaining, 1500);
  assert.equal(
    await f.deliver(
      f.event("charge.refunded", {
        ...charge,
        amount_refunded: 2400,
        refunded: true,
      }),
    ),
    200,
  );
  const deadline = f.balance().graceEnds;
  assert.ok(deadline > Date.now() + 14 * 86400000);
  assert.equal(await f.deliver(f.event("charge.refunded", charge)), 200);
  assert.equal(f.balance().graceEnds, deadline);
  assert.equal(
    await f.deliver(f.event("checkout.session.completed", paid)),
    200,
  );
  assert.equal(f.balance().remaining, 0);
  assert.equal(f.balance().renews, null);
  assert.equal((await f.me()).billing.accessActive, true);
  assert.throws(() => f.portal.credits.reserve(f.user.id, "no-credits"), {
    status: 429,
  });
});

test("an uncertain one-time checkout keeps its locale and parameters across a language switch", async (t) => {
  const f = await commerce(t);
  const set = (lang) => f.call("/api/app/locale", f.session, { locale: lang });
  assert.equal((await set("en")).status, 200);
  const sessions = f.client.checkout.sessions;
  const create = sessions.create;
  let first;
  sessions.create = async (...args) => {
    first = structuredClone(args);
    throw new Error("Synthetic provider timeout");
  };
  assert.equal((await f.buy(packs[1])).status, 400);
  assert.equal(first[0].locale, "en");
  assert.match(
    first[0].line_items[0].price_data.product_data.name,
    /1,000 sends/,
  );
  assert.equal((await set("es")).status, 200);
  sessions.create = async (...args) => {
    assert.deepEqual(args, first);
    return create(...args);
  };
  assert.equal((await f.buy(packs[1])).status, 200);
  sessions.create = create;
  assert.equal((await f.buy(packs[0])).status, 200);
  assert.equal(f.requests[1].body.locale, "es");
  const fromPublic = await f.call(
    "/api/app/checkout",
    f.session + "; essoria_locale=en",
    packs[2],
  );
  assert.equal(fromPublic.status, 200);
  assert.equal(f.requests[2].body.locale, "en");
});
