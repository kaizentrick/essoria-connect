import test from "node:test";
import { once } from "node:events";
import express from "express";
import assert from "node:assert/strict";
import Stripe from "stripe";
import { Portal } from "../dist/portal.js";
import { plan, maxQuantity, monthlyTotal } from "../dist/plan.js";
import { Billing } from "../dist/billing.js";
import { fixture } from "./helpers.mjs";
// All identifiers, keys and provider responses below are synthetic fixtures. No network or charge occurs.
function quoteFor(quantity = 1, next = null) {
  return {
    currency: plan.currency,
    monthlyCents: monthlyTotal(quantity),
    next,
  };
}
function changeQuantity(f, quantity) {
  const user = f.user();
  return f.billing.customerPortal(
    user,
    quantity,
    false,
    quoteFor(quantity, user.paid_until),
  );
}
function billingFixture(t, maxNumbers = 0) {
  const f = fixture(t),
    options = {
      maxNumbers,
      signupOpen: true,
      commercialReady: true,
      stripeKey: "sk_test_synthetic_fixture",
      stripeWebhook: "whsec_synthetic_fixture",
      stripePrice: "price_essoria",
      stripeAccount: "acct_essoria",
      stripePortal: "bpc_manage",
      stripeChanges: "bpc_quantity",
    };
  const restart = () =>
      new Portal(f.store, f.access, f.sessions, f.tools, f.config, options),
    portal = restart(),
    a = f.store.createAccount("Billing fixture");
  f.store.db
    .prepare(
      "INSERT INTO customers(id,email,name,account,trial_until,stripe_customer,stripe_subscription,billing_state,paid_until,created) VALUES(?,?,?,?,?,?,?,?,?,?)",
    )
    .run(
      "u_test",
      "billing@example.test",
      "Billing fixture",
      a.id,
      0,
      "cus_test",
      "sub_current",
      "beta",
      0,
      Date.now(),
    );
  const subs = new Map([
      [
        "sub_current",
        {
          id: "sub_current",
          livemode: false,
          customer: "cus_test",
          created: 10,
          status: "active",
          metadata: { essoria_user: "u_test", brand: "essoria" },
          items: {
            data: [
              {
                id: "si_1",
                quantity: 1,
                price: { id: "price_essoria" },
                current_period_start: Math.floor(Date.now() / 1000) - 600,
                current_period_end: Math.floor(Date.now() / 1000) + 3600,
              },
            ],
          },
          latest_invoice: { status: "paid" },
        },
      ],
    ]),
    calls = [];
  const sessions = new Map();
  const client = {
    rawRequest: async () => ({
      id: "acct_essoria",
      business_profile: { url: "https://essoria.app" },
      charges_enabled: false,
    }),
    prices: {
      retrieve: async () => ({
        id: "price_essoria",
        active: true,
        livemode: false,
        product: { id: "prod_test", active: true, name: plan.name },
        currency: plan.currency,
        unit_amount: null,
        billing_scheme: "tiered",
        tiers_mode: "graduated",
        tax_behavior: "inclusive",
        tiers: [
          { up_to: 1, unit_amount: plan.price },
          { up_to: null, unit_amount: plan.extraPrice },
        ],
        recurring: {
          interval: "month",
          interval_count: 1,
          usage_type: "licensed",
        },
      }),
    },
    customers: { create: async () => ({ id: "cus_test" }) },
    checkout: {
      sessions: {
        create: async (body, params) => {
          calls.push({ body, params });
          let session = sessions.get(params.idempotencyKey);
          if (!session) {
            session = {
              url:
                "https://checkout.stripe.com/synthetic-fixture-" +
                sessions.size,
              mode: "subscription",
              currency: plan.currency,
              amount_total: monthlyTotal(body.line_items[0].quantity),
              automatic_tax: body.automatic_tax,
              adaptive_pricing: body.adaptive_pricing,
              client_reference_id: body.client_reference_id,
              customer: body.customer,
              status: "open",
              id: "cs_test_" + sessions.size,
              livemode: false,
            };
            sessions.set(params.idempotencyKey, session);
          }
          return session;
        },
        retrieve: async (id) => [...sessions.values()].find((s) => s.id === id),
        expire: async (id) => {
          const row = [...sessions.values()].find((s) => s.id === id);
          row.status = "expired";
          return row;
        },
      },
    },
    subscriptions: {
      list: async () => ({ has_more: false, data: [] }),
      retrieve: async (id, args) => {
        calls.push({ retrieve: id, args });
        return subs.get(id);
      },
    },
    charges: {
      retrieve: async () => ({
        id: "ch_test",
        customer: "cus_test",
        payment_intent: "pi_test",
      }),
    },
    invoicePayments: { list: async () => ({ data: [{ invoice: "in_test" }] }) },
    invoices: {
      retrieve: async () => ({
        customer: "cus_test",
        parent: {
          subscription_details: {
            subscription: f.store.db
              .prepare(
                "SELECT stripe_subscription FROM customers WHERE id='u_test'",
              )
              .get().stripe_subscription,
          },
        },
      }),
    },
    webhooks: new Stripe("sk_test_synthetic_fixture").webhooks,
  };
  const billing = new Billing(portal, options, client),
    user = () =>
      f.store.db.prepare("SELECT * FROM customers WHERE id=?").get("u_test");
  const event = (
    id,
    type,
    object = { customer: "cus_test", subscription: "sub_current" },
  ) => ({ id, type, livemode: false, data: { object } });
  return {
    ...f,
    portal,
    restart,
    billing,
    options,
    client,
    subs,
    calls,
    user,
    event,
    sessions,
  };
}
test("signed billing events grant access only for a paid current invoice and reject altered or live payloads", async (t) => {
  const f = billingFixture(t);
  f.subs.get("sub_current").latest_invoice.status = "open";
  await f.billing.process(
    f.event("evt_unpaid", "customer.subscription.updated", {
      id: "sub_current",
      customer: "cus_test",
    }),
  );
  assert.equal(f.portal.entitled(f.user()), false);
  f.subs.get("sub_current").latest_invoice.status = "paid";
  const payload = JSON.stringify(f.event("evt_paid", "invoice.paid")),
    header = Stripe.webhooks.generateTestHeaderString({
      payload,
      secret: f.options.stripeWebhook,
    });
  await f.billing.webhook({
    headers: { "stripe-signature": header },
    body: Buffer.from(payload),
  });
  assert.equal(f.portal.entitled(f.user()), true);
  assert.deepEqual(f.calls.find((c) => c.retrieve)?.args, {
    expand: ["latest_invoice"],
  });
  const count = f.calls.length;
  await f.billing.webhook({
    headers: { "stripe-signature": header },
    body: Buffer.from(payload),
  });
  assert.equal(f.calls.length, count);
  await assert.rejects(
    f.billing.webhook({
      headers: { "stripe-signature": header },
      body: Buffer.from(payload + " "),
    }),
  );
  await assert.rejects(
    f.billing.process({
      ...f.event("evt_live", "invoice.paid"),
      livemode: true,
    }),
    /mode/,
  );
});
test("delayed old subscription events cannot replace a newer subscription; persistent holds survive invoice events", async (t) => {
  const f = billingFixture(t);
  const old = f.subs.get("sub_current");
  f.subs.set("sub_new", { ...old, id: "sub_new", created: 20 });
  f.store.db
    .prepare("UPDATE customers SET stripe_subscription=? WHERE id=?")
    .run("sub_new", "u_test");
  old.status = "canceled";
  await f.billing.process(
    f.event("evt_old", "customer.subscription.deleted", {
      id: "sub_current",
      customer: "cus_test",
    }),
  );
  assert.equal(f.user().stripe_subscription, "sub_new");
  await f.billing.process(
    f.event("evt_dispute", "charge.dispute.created", {
      id: "dp_test",
      charge: "ch_test",
    }),
  );
  assert.equal(f.user().billing_state, "disputed");
  assert.equal(f.portal.entitled(f.user()), false);
  await f.billing.process(
    f.event("evt_late_paid", "invoice.paid", {
      customer: "cus_test",
      subscription: "sub_new",
    }),
  );
  assert.equal(f.user().billing_state, "disputed");
  await f.billing.process(
    f.event("evt_won", "charge.dispute.closed", {
      id: "dp_test",
      charge: "ch_test",
      status: "won",
    }),
  );
  assert.equal(f.portal.entitled(f.user()), true);
  await f.billing.process(
    f.event("evt_refund", "charge.refunded", {
      id: "ch_test",
      customer: "cus_test",
      refunded: true,
      payment_intent: "pi_test",
    }),
  );
  await f.billing.process(
    f.event("evt_paid_again", "invoice.paid", {
      customer: "cus_test",
      subscription: "sub_new",
    }),
  );
  assert.equal(f.user().billing_state, "refunded");
});
test("overlapping holds keep access paused through index deferral and recovery", async (t) => {
  const f = billingFixture(t),
    db = f.store.db,
    restart = () =>
      new Portal(
        f.store,
        f.access,
        f.portal.sessions,
        f.tools,
        f.config,
        f.options,
      );
  await f.billing.process(f.event("initial", "invoice.paid"));
  db.exec(`INSERT INTO customers(id) VALUES('other');
    INSERT INTO billing_holds VALUES
      ('foreign','other','sub_current','disputed',1),
      ('old','u_test','sub_old','refunded',2),
      ('z','u_test','sub_current','disputed',3),
      ('a','u_test','sub_current','fraud_warning',4);
    DROP INDEX billing_holds_lookup; VACUUM`);
  const pages = db.prepare("PRAGMA page_count").get().page_count,
    index = db.prepare(
      "SELECT 1 FROM sqlite_master WHERE name='billing_holds_lookup'",
    ),
    warning = t.mock.method(console, "warn", () => {});
  db.exec(`PRAGMA max_page_count=${pages}`);
  f.store.transaction(restart);
  assert.equal(warning.mock.callCount(), 0);
  assert.equal(restart().entitled(f.user()), false);
  assert.equal(warning.mock.callCount(), 1);
  assert.ok(!index.get());
  db.exec(`PRAGMA max_page_count=${pages + 100}`);
  assert.equal(restart().entitled(f.user()), false);
  assert.ok(index.get());
  await f.billing.process(f.event("overlap", "invoice.paid"));
  assert.equal(f.user().billing_state, "disputed");
  db.exec("DELETE FROM billing_holds WHERE id='z'");
  await f.billing.process(f.event("remaining", "invoice.paid"));
  assert.equal(f.user().billing_state, "fraud_warning");
  db.exec("DELETE FROM billing_holds WHERE id='a'");
  await f.billing.process(f.event("resolved", "invoice.paid"));
  assert.equal(f.portal.entitled(f.user()), true);
});
test("actionable fraud warnings pause access, including a remaining trial, and later invoices cannot clear the hold", async (t) => {
  const f = billingFixture(t);
  f.store.db
    .prepare("UPDATE customers SET trial_until=? WHERE id=?")
    .run(Date.now() + 3600000, "u_test");
  await f.billing.process(
    f.event("evt_inactive_warning", "radar.early_fraud_warning.created", {
      id: "iss_inactive",
      charge: "ch_test",
      actionable: false,
    }),
  );
  assert.equal(f.portal.entitled(f.user()), true);
  await f.billing.process(
    f.event("evt_warning", "radar.early_fraud_warning.created", {
      id: "iss_actionable",
      charge: "ch_test",
      actionable: true,
    }),
  );
  assert.equal(f.user().billing_state, "fraud_warning");
  assert.equal(f.portal.entitled(f.user()), false);
  await f.billing.process(f.event("evt_later_invoice", "invoice.paid"));
  assert.equal(f.user().billing_state, "fraud_warning");
  assert.equal(f.portal.entitled(f.user()), false);
});
test("merchant identity and price are checked; retries use identical checkout parameters and no explicit payment method list", async (t) => {
  const f = billingFixture(t);
  f.store.db
    .prepare("UPDATE customers SET stripe_subscription=NULL WHERE id=?")
    .run("u_test");
  const create = f.client.checkout.sessions.create;
  let lost = true;
  f.client.checkout.sessions.create = async (...p) => {
    const session = await create(...p);
    if (lost) {
      lost = false;
      throw Error("connection lost");
    }
    return session;
  };
  await assert.rejects(
    f.billing.checkout(f.user(), 1, quoteFor()),
    /connection lost/,
  );
  assert.equal(
    f.store.db.prepare("SELECT * FROM billing_consents").all().length,
    0,
  );
  const [a, b] = await Promise.all([
    f.billing.checkout(f.user(), 1, quoteFor()),
    f.billing.checkout(f.user(), 1, quoteFor()),
  ]);
  assert.equal(a, b);
  const [one, two] = f.calls.filter((c) => c.body);
  assert.deepEqual(one, two);
  assert.equal(f.sessions.size, 1);
  assert.equal(
    f.store.db.prepare("SELECT * FROM billing_consents").all().length,
    0,
  );
  assert(!("payment_method_types" in one.body));
  assert.match(one.body.integration_identifier, /^essoria-plan-[a-z]{8}$/);
  f.client.rawRequest = async () => ({
    id: "acct_other",
    business_profile: { url: "https://cenlo.example" },
  });
  await assert.rejects(
    f.billing.checkout(f.user(), 1, quoteFor()),
    /marca Essoria/,
  );
});

test("paid QR uses per-number pacing across restarts and never draws on the shared official allowance", async (t) => {
  const f = billingFixture(t);
  f.subs.get("sub_current").items.data[0].current_period_end += 3600;
  await f.billing.process(f.event("evt_paid_qr", "invoice.paid"));
  const u = f.user(),
    rate = plan.qrHourlyRequests;
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  f.portal.checkSend(u.account, "unique");
  f.portal.checkSend(u.account, "unique");
  assert.equal(f.portal.usage(u.account), 1);
  assert.throws(() => f.portal.checkSend(u.account, "fast"), /Espera/);
  t.mock.timers.tick(plan.qrIntervalSeconds * 1000 - 1);
  assert.throws(() => f.portal.checkSend(u.account, "fast-2"), /Espera/);
  t.mock.timers.tick(1);
  const after = f.restart();
  for (let k = 1; k < rate; k++) {
    after.checkSend(u.account, "unique" + k);
    t.mock.timers.tick(plan.qrIntervalSeconds * 1000);
  }
  assert.throws(() => after.checkSend(u.account, "hourly"), /Espera/);
  t.mock.timers.tick(3600000 - rate * plan.qrIntervalSeconds * 1000);
  after.checkSend(u.account, "new-hour");
  assert.equal(after.companyUsage(f.user()), 0);
  assert.equal(
    f.store.db.prepare("SELECT COUNT(*) n FROM send_usage").get().n,
    rate + 1,
  );
  f.store.db.prepare("DELETE FROM accounts WHERE id=?").run(u.account);
  assert.equal(
    f.store.db.prepare("SELECT count(*) AS n FROM send_usage").get().n,
    0,
  );
});
test("official quota follows the paid period, not UTC month changes or additional QR slots", async (t) => {
  const f = billingFixture(t);
  await f.billing.process(f.event("evt_term1", "invoice.paid"));
  const u = f.user();
  f.store.transaction(() => {
    for (let i = 0; i < plan.officialSendRequests; i++)
      f.portal.reserveReply(u);
  });
  assert.throws(() => f.portal.reserveReply(u), /canales oficiales/);
  f.portal.checkSend(u.account, "still-qr");
  const item = f.subs.get("sub_current").items.data[0];
  item.quantity = 3;
  await f.billing.process(f.event("evt_increase", "invoice.paid"));
  assert.equal(f.portal.numberLimit(f.user()), 3);
  assert.throws(() => f.portal.reserveReply(f.user()), /canales oficiales/);
  item.current_period_start += 500;
  await f.billing.process(f.event("evt_term2", "invoice.paid"));
  assert.equal(f.portal.companyUsage(f.user()), 0);
  f.portal.reserveReply(f.user());
  assert.equal(f.portal.companyUsage(f.user()), 1);
});

test("closing new sales still allows existing clients to cancel or manage; canceled subscriptions need no second cancellation", async (t) => {
  const f = billingFixture(t);
  f.options.commercialReady = false;
  let cancelled = 0;
  f.client.subscriptions.cancel = async () => {
    cancelled++;
    return { status: "canceled" };
  };
  f.client.billingPortal = {
    sessions: {
      create: async () => ({
        id: "bps_manage_test",
        url: "https://billing.stripe.com/synthetic-fixture",
      }),
    },
  };
  assert.equal(f.billing.publicState().enabled, false);
  assert.equal(f.billing.publicState().manageable, true);
  assert.match(await f.billing.customerPortal(f.user()), /^https:/);
  await f.billing.cancelForDeletion(f.user());
  assert.equal(cancelled, 1);
  f.billing.finishDeletion(f.user().id);
  f.subs.get("sub_current").status = "canceled";
  await f.billing.cancelForDeletion(f.user());
  assert.equal(cancelled, 1);
  f.billing.finishDeletion(f.user().id);
  await assert.rejects(
    f.billing.checkout(f.user(), 1, quoteFor()),
    /no están habilitados/,
  );
});

test("concurrent webhook reconciliation cannot write a stale active state after cancellation", async (t) => {
  const f = billingFixture(t);
  let release, began;
  const gate = new Promise((r) => (release = r));
  const started = new Promise((r) => (began = r));
  let first = true;
  f.client.subscriptions.retrieve = async () => {
    const snapshot = structuredClone(f.subs.get("sub_current"));
    if (first) {
      first = false;
      began();
      await gate;
    }
    return snapshot;
  };
  const paid = f.billing.process(
    f.event("evt_concurrent_paid", "invoice.paid"),
  );
  await started;
  f.subs.get("sub_current").status = "canceled";
  const canceled = f.billing.process(
    f.event("evt_concurrent_cancel", "customer.subscription.deleted", {
      id: "sub_current",
      customer: "cus_test",
    }),
  );
  await new Promise((r) => setImmediate(r));
  release();
  await Promise.all([paid, canceled]);
  assert.equal(f.user().billing_state, "canceled");
  assert.equal(f.portal.entitled(f.user()), false);
});

test("only Stripe confirms purchases and changes, and stale quotes never reach Stripe", async (t) => {
  const f = billingFixture(t);
  f.portal.billing = f.billing; // Exercise the real routes against the synthetic provider.
  let cookie;
  f.portal.newSession("u_test", {
    cookie: (name, value) => {
      cookie = name + "=" + value;
    },
  });
  const server = express().use(f.portal.router).listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const base = "http://127.0.0.1:" + server.address().port + "/api/app/";
  const post = (path, body) =>
    fetch(base + path, {
      method: "POST",
      headers: {
        Cookie: cookie,
        Origin: f.config.publicUrl,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(body),
    });
  const receipts = () =>
    f.store.db.prepare("SELECT * FROM billing_consents ORDER BY rowid").all();
  f.store.db.exec("UPDATE customers SET stripe_subscription=NULL");
  const me = await (
    await fetch(base + "me", { headers: { Cookie: cookie } })
  ).json();
  assert.equal("renewalVersion" in me.billing, false);
  const quote = quoteFor(2);
  for (const invalid of [
    undefined,
    { ...quote, accepted: true },
    { ...quote, next: 1 },
    { ...quote, currency: "mxn" },
    quoteFor(1),
  ]) {
    const response = await post("checkout", { quantity: 2, quote: invalid });
    assert.equal(response.status, 400);
    assert.match((await response.json()).error, /importe vigente/);
  }
  assert.equal(
    (await post("checkout", { quantity: 2, renewal: { accepted: true } }))
      .status,
    400,
  );
  assert.equal(f.sessions.size, 0);
  assert.equal(receipts().length, 0);
  const response = await post("checkout", { quantity: 2, quote });
  assert.equal(response.status, 200);
  const { url } = await response.json();
  assert.equal(
    (await (await post("checkout", { quantity: 2, quote })).json()).url,
    url,
  );
  assert.equal(f.sessions.size, 1);
  assert.equal(f.user().billing_state, "beta");
  assert.equal(receipts().length, 0);
  const { body } = f.calls.find((c) => c.body);
  assert.equal(body.mode, "subscription");
  assert.match(
    body.custom_text.submit.message,
    /USD 17\.50 al mes hasta que canceles/,
  );
  assert.equal(body.consent_collection, undefined);
  assert(!("accepted" in body.metadata));

  f.store.db
    .prepare("INSERT INTO billing_consents VALUES(?,?,?,?,?,?,?,?)")
    .run("u_test", "legacy", 1, "2026-12-26", 1, 1000, "usd", null);
  const history = receipts();
  f.store.db.exec("UPDATE customers SET stripe_subscription='sub_current'");
  await f.billing.process(f.event("evt_current", "invoice.paid"));
  let calls = 0;
  f.client.billingPortal = {
    sessions: {
      create: async () => ({
        id: "bps_test_" + ++calls,
        url: "https://billing.stripe.com/synthetic",
      }),
    },
  };
  const next = f.user().paid_until;
  const change = (quote) => post("billing/portal", { quantity: 2, quote });
  for (const invalid of [
    undefined,
    quote,
    quoteFor(1, next),
    quoteFor(2, next + 1),
  ])
    assert.equal((await change(invalid)).status, 400);
  assert.equal(calls, 0);
  const item = f.subs.get("sub_current").items.data[0];
  item.current_period_end++;
  assert.equal((await change(quoteFor(2, next))).status, 400);
  item.current_period_end--;
  assert.equal(calls, 0);
  assert.equal((await change(quoteFor(2, next))).status, 200);
  assert.equal(f.user().billing_quantity, 1);
  assert.equal((await post("billing/portal", {})).status, 200);
  assert.equal((await post("billing/portal", { cancel: true })).status, 200);
  assert.equal(calls, 3);
  assert.deepEqual(receipts(), history);
  f.store.db.exec("DELETE FROM customers WHERE id='u_test'");
  assert.equal(receipts().length, 0);
});

test("recovering a pre-handoff attempt retains its original parameters and never asserts consent", async (t) => {
  const f = billingFixture(t);
  f.store.db.exec("UPDATE customers SET stripe_subscription=NULL");
  const attempt = "essoria-qr-pre-upgrade";
  f.store.db
    .prepare(
      "INSERT INTO billing_attempts(id,user_id,identifier,quantity,price,created) VALUES(?,?,?,?,?,?)",
    )
    .run(
      attempt,
      "u_test",
      "essoria-subscribe-abcdefgh",
      1,
      f.options.stripePrice,
      Date.now(),
    );
  await f.billing.checkout(f.user(), 1, quoteFor());
  const created = f.calls.filter((c) => c.body);
  assert.equal(created.length, 1);
  assert.equal(created[0].params.idempotencyKey, attempt);
  assert.equal(created[0].body.custom_text, undefined);
  assert.equal(
    f.store.db.prepare("SELECT count(*) AS n FROM billing_consents").get().n,
    0,
  );
});
test("one graduated subscription quotes the exact number of QR slots and survives checkout retries and restarts", async (t) => {
  const f = billingFixture(t);
  f.store.db.exec("UPDATE customers SET stripe_subscription=NULL");
  for (const qty of [0, -1, 2.5, "2", NaN, maxQuantity + 1])
    await assert.rejects(f.billing.checkout(f.user(), qty), /cantidad válida/);
  assert.equal(f.sessions.size, 0);
  let service = f.billing;
  for (const [qty, total] of [
    [1, 1000],
    [2, 1750],
    [3, 2500],
    [5, 4000],
    [10, 7750],
  ]) {
    const url = await service.checkout(f.user(), qty, quoteFor(qty));
    const { body } = f.calls.filter((x) => x.body).at(-1);
    assert.deepEqual(body.line_items, [
      { price: f.options.stripePrice, quantity: qty },
    ]);
    assert.equal(body.automatic_tax.enabled, false);
    assert.equal(body.adaptive_pricing.enabled, false);
    assert.equal(body.subscription_data.metadata.essoria_user, f.user().id);
    const open = [...f.sessions.values()].filter((x) => x.status === "open");
    assert.equal(open.length, 1);
    assert.equal(open[0].amount_total, total);
    assert.equal(open[0].url, url);
    service = new Billing(f.portal, f.options, f.client);
    assert.equal(await service.checkout(f.user(), qty, quoteFor(qty)), url);
  }
  assert.equal(f.sessions.size, 5);
  f.client.subscriptions.list = async () => ({
    data: [f.subs.get("sub_current")],
  });
  await assert.rejects(
    service.checkout(f.user(), 5, quoteFor(5)),
    /existe una suscripción/,
  );
  assert.equal(f.user().billing_state, "active");
  assert.equal(f.sessions.size, 5);
});

test("Checkout fails closed on altered amount, currency, automatic tax, catalog, mode or brand", async (t) => {
  const f = billingFixture(t);
  f.store.db.exec("UPDATE customers SET stripe_subscription=NULL");
  const price = await f.client.prices.retrieve();
  f.client.prices.retrieve = async () => price;
  price.tax_behavior = "exclusive";
  await assert.rejects(
    f.billing.checkout(f.user(), 1, quoteFor()),
    /precio configurado/,
  );
  price.tax_behavior = "unspecified";
  price.tiers[1].unit_amount = 800;
  await assert.rejects(
    f.billing.checkout(f.user(), 1, quoteFor()),
    /precio configurado/,
  );
  price.tiers[1].unit_amount = 750;
  const create = f.client.checkout.sessions.create;
  for (const override of [
    { amount_total: 4010 },
    { currency: "mxn" },
    { adaptive_pricing: { enabled: true } },
    { automatic_tax: { enabled: true } },
  ]) {
    f.client.checkout.sessions.create = async (...args) =>
      Object.assign(await create(...args), override);
    await assert.rejects(
      f.billing.checkout(f.user(), 5, quoteFor(5)),
      /importe de Stripe/,
    );
    assert.ok([...f.sessions.values()].every((x) => x.status === "expired"));
    assert.equal(
      f.store.db.prepare("SELECT COUNT(*) n FROM billing_attempts").get().n,
      0,
    );
  }
  f.client.checkout.sessions.create = create;
  assert.match(
    await f.billing.checkout(f.user(), 5, quoteFor(5)),
    /^https:\/\/checkout.stripe.com/,
  );
  [...f.sessions.values()].at(-1).amount_total = 4100;
  await assert.rejects(
    f.billing.checkout(f.user(), 5, quoteFor(5)),
    /importe de Stripe/,
  );
  f.config.publicUrl = "https://essoria.app";
  assert.equal(f.billing.publicState().enabled, false);
  f.options.stripeKey = ["rk", "live", "synthetic_fixture"].join("_");
  price.livemode = true;
  price.product.metadata = { brand: "other" };
  await assert.rejects(
    f.billing.checkout(f.user(), 1, quoteFor()),
    /precio configurado/,
  );
  price.product.metadata.brand = "essoria";
  await assert.rejects(
    f.billing.checkout(f.user(), 1, quoteFor()),
    /cobros y depósitos/,
  );
  f.options.stripeChanges = undefined;
  assert.equal(f.billing.publicState().enabled, false);
});

test("pending additions keep paid capacity only through the paid term and do not restart the trial", async (t) => {
  const f = billingFixture(t),
    sub = f.subs.get("sub_current"),
    item = sub.items.data[0];
  f.store.db
    .prepare("UPDATE customers SET trial_until=?")
    .run(Date.now() + 86400000);
  item.quantity = 2;
  await f.billing.process(f.event("evt_original", "invoice.paid"));
  const through = f.user().paid_until;
  assert.equal(f.portal.numberLimit(f.user()), 2);
  f.portal.reserveReply(f.user());
  item.quantity = 5;
  sub.latest_invoice.status = "open";
  for (const status of ["active", "past_due"]) {
    sub.status = status;
    await f.billing.process(
      f.event("evt_due" + status, "invoice.payment_failed"),
    );
    assert.equal(f.portal.numberLimit(f.user()), 2);
    assert.equal(f.portal.companyUsage(f.user()), 1);
    assert.equal(f.user().paid_until, through);
  }
  t.mock.timers.enable({ apis: ["Date"], now: through + 1 });
  assert.equal(f.portal.numberLimit(f.user()), 0);
  assert.equal(f.portal.entitled(f.user()), false);
  sub.status = "active";
  sub.latest_invoice.status = "paid";
  item.current_period_start = item.current_period_end;
  item.current_period_end += 86400;
  await f.billing.process(f.event("evt_final", "invoice.paid"));
  assert.equal(f.portal.numberLimit(f.user()), 5);
  assert.equal(f.portal.companyUsage(f.user()), 0);
  sub.cancel_at_period_end = true;
  await f.billing.refresh(f.user());
  assert.equal(f.user().cancel_at, item.current_period_end * 1000);
  assert.equal(f.portal.numberLimit(f.user()), 5);
  sub.status = "canceled";
  await f.billing.refresh(f.user());
  assert.equal(f.portal.entitled(f.user()), false);
});

test("quantity changes use Stripe confirmation, management cannot silently edit seats, owners never purchase", async (t) => {
  const f = billingFixture(t),
    sub = f.subs.get("sub_current"),
    created = [];
  sub.items.data[0].quantity = 2;
  await f.billing.process(f.event("evt_current", "invoice.paid"));
  f.client.billingPortal = {
    sessions: {
      create: async (data) => {
        created.push(data);
        return {
          id: "bps_test_" + created.length,
          url: "https://billing.stripe.com/synthetic-fixture",
        };
      },
    },
  };
  await f.billing.customerPortal(f.user());
  assert.equal(created[0].configuration, f.options.stripePortal);
  assert.equal(created[0].flow_data, undefined);
  await changeQuantity(f, 5);
  assert.equal(created[1].configuration, f.options.stripeChanges);
  const flow = created[1].flow_data;
  assert.equal(flow.type, "subscription_update_confirm");
  assert.deepEqual(flow.subscription_update_confirm, {
    subscription: sub.id,
    items: [{ id: "si_1", price: f.options.stripePrice, quantity: 5 }],
  });
  assert.equal(f.portal.numberLimit(f.user()), 2);
  await assert.rejects(f.billing.customerPortal(f.user(), 5, true), /una sola/);
  f.options.commercialReady = false;
  await f.billing.customerPortal(f.user(), undefined, true);
  const cancel = created[2];
  assert.equal(cancel.configuration, f.options.stripePortal);
  assert.equal(cancel.flow_data.type, "subscription_cancel");
  assert.equal(cancel.flow_data.subscription_cancel.subscription, sub.id);
  assert.equal(
    cancel.flow_data.after_completion.redirect.return_url,
    cancel.return_url,
  );
  assert.equal(f.user().cancel_at, 0);
  f.options.commercialReady = true;
  await assert.rejects(changeQuantity(f, 2), /Actualiza/);
  sub.cancel_at_period_end = true;
  await assert.rejects(changeQuantity(f, 3), /Actualiza/);
  await assert.rejects(
    f.billing.customerPortal(f.user(), undefined, true),
    /ya está cancelada/,
  );
  f.store.db.exec("UPDATE customers SET owner_access=1");
  await assert.rejects(f.billing.checkout(f.user(), 3), /propietario/);
  await assert.rejects(
    f.billing.customerPortal(f.user()),
    /suscripción de pago/,
  );
  assert.equal(created.length, 3);
  assert.equal(f.sessions.size, 0);
});

test("a stale completed Checkout cannot duplicate a subscription or prevent rejoining after it has ended", async (t) => {
  const f = billingFixture(t);
  f.store.db.exec("UPDATE customers SET stripe_subscription=NULL");
  const url = await f.billing.checkout(f.user(), 1, quoteFor());
  const session = [...f.sessions.values()][0];
  session.status = "complete";
  session.subscription = "sub_current";
  await assert.rejects(
    f.billing.checkout(f.user(), 1, quoteFor()),
    /Ya recibimos/,
  );
  assert.equal(f.sessions.size, 1);
  f.subs.get("sub_current").status = "canceled";
  assert.notEqual(await f.billing.checkout(f.user(), 1, quoteFor()), url);
  assert.equal(f.sessions.size, 2);
});
test("the initial meter migration counts old QR, retired slots and outbound Meta operations exactly once", (t) => {
  const f = billingFixture(t),
    p = f.portal,
    db = f.store.db,
    u = f.user();
  db.prepare(
    "UPDATE customers SET stripe_customer=NULL,stripe_subscription=NULL,trial_until=?",
  ).run(Date.now() + 86400000);
  db.prepare("INSERT INTO send_usage VALUES(?,?,?,?)").run(
    u.account,
    "qr-1",
    "2026-12",
    1,
  );
  db.prepare("INSERT INTO removed_number_usage VALUES(?,?,?)").run(
    u.id,
    "2026-11",
    3,
  );
  const insert = db.prepare(
    "INSERT INTO meta_messages VALUES(?,?,?,?,?,?,NULL,'accepted',1)",
  );
  for (const [id, outgoing] of [
    ["in", 0],
    ["out", 1],
  ])
    insert.run(id, u.id, "route", "thread", Date.now(), outgoing);
  f.store.remove("meta", "", "trial-meter-v1");
  f.store.remove("meta", "", "trial-meter-v2");
  assert.equal(f.restart().companyUsage(f.user()), 1);
  assert.equal(p.operatorUsers().users[0].billing.qrUsed, 4);
  p.reserveReply(f.user());
  assert.equal(f.restart().companyUsage(f.user()), 2);
  assert.equal(p.operatorUsers().users[0].billing.qrUsed, 4);
});

test("an exhausted legacy trial regains QR, keeps its official usage and starts paid meters without resetting pacing", async (t) => {
  const f = billingFixture(t),
    db = f.store.db,
    u = f.user();
  const until = Date.now() + 86400000;
  db.prepare("UPDATE customers SET trial_until=?").run(until);
  db.prepare(
    "INSERT INTO billing_usage VALUES(?,'trial',100),(?,'qr/sub_old/1',3)",
  ).run(u.id, u.id);
  db.prepare("INSERT INTO removed_number_usage VALUES(?,'2026-11',99)").run(
    u.id,
  );
  db.prepare("INSERT INTO send_usage VALUES(?,'old','2026-12',1)").run(
    u.account,
  );
  f.store.remove("meta", "", "trial-meter-v2");
  const migrated = f.restart();
  assert.equal(f.user().trial_until, until);
  assert.equal(migrated.companyUsage(f.user()), 3);
  assert.equal(migrated.operatorUsers().users[0].billing.qrUsed, 97);
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  migrated.checkSend(u.account, "old");
  migrated.checkSend(u.account, "after-100");
  assert.equal(f.restart().operatorUsers().users[0].billing.qrUsed, 98);
  assert.equal(migrated.companyUsage(f.user()), 3);
  await f.billing.process(f.event("evt_convert", "invoice.paid"));
  const paid = migrated.operatorUsers().users[0];
  assert.equal(paid.billing.paid, true);
  assert.equal(paid.billing.qrUsed, 0);
  assert.equal(paid.usage.requests, 0);
  assert.throws(() => migrated.checkSend(u.account, "paid"), /Espera/);
  t.mock.timers.tick(3000);
  migrated.checkSend(u.account, "paid");
  assert.equal(migrated.operatorUsers().users[0].billing.qrUsed, 1);
});
test("live checkout is restricted to the Essoria HTTPS site and a test key to loopback", (t) => {
  const f = billingFixture(t);
  assert.equal(f.billing.publicState().enabled, true);
  f.options.stripeKey = ["rk", "live", "synthetic"].join("_");
  for (const site of [
    "http://127.0.0.1:8787",
    "https://other.example",
    "http://essoria.app",
    "https://essoria.app.example",
  ]) {
    f.config.publicUrl = site;
    assert.equal(f.billing.publicState().enabled, false);
  }
  f.config.publicUrl = "https://essoria.app";
  assert.equal(f.billing.publicState().enabled, true);
  f.options.stripeKey = "rk_test_placeholder";
  assert.equal(f.billing.publicState().enabled, false);
});

test("competing buyers cannot reserve the same last place and signed expiration releases it once", async (t) => {
  const f = billingFixture(t, 2);
  f.store.db.exec("UPDATE customers SET stripe_subscription=NULL");
  f.store.db.exec(
    "INSERT INTO customers(id,email,trial_until,stripe_customer) VALUES('other','other@example.test',0,'cus_other')",
  );
  const second = { id: "other" },
    initial = Date.now();
  const results = await Promise.allSettled([
    f.billing.checkout(f.user(), 2, quoteFor(2)),
    f.billing.checkout(second, 2, quoteFor(2)),
  ]);
  assert.equal(results.filter((r) => r.status === "fulfilled").length, 1);
  assert.match(
    results.find((r) => r.status === "rejected").reason.message,
    /espacio/,
  );
  assert.equal(f.sessions.size, 1);
  assert.equal(f.portal.capacity.status().available, 0);
  const body = f.calls.find((x) => x.body).body;
  assert.ok(
    body.expires_at * 1000 >= initial + 30 * 60000 &&
      body.expires_at * 1000 < initial + 40 * 60000,
  );
  const winner = { id: body.client_reference_id },
    loser = winner.id === second.id ? f.user() : second;
  const resumed = new Billing(f.portal, f.options, f.client);
  await resumed.checkout(winner, 2, quoteFor(2));
  assert.equal(f.sessions.size, 1);
  const session = [...f.sessions.values()][0];
  await resumed.process(
    f.event("evt_unknown", "checkout.session.expired", { id: "different" }),
  );
  assert.equal(f.portal.capacity.maximum(loser.id), 0);
  session.status = "expired";
  const event = f.event("evt_release", "checkout.session.expired", {
    id: session.id,
  });
  const payload = JSON.stringify(event);
  const signature = Stripe.webhooks.generateTestHeaderString({
    payload,
    secret: f.options.stripeWebhook,
  });
  for (let i = 0; i < 2; i++)
    await resumed.webhook({
      headers: { "stripe-signature": signature },
      body: Buffer.from(payload),
    });
  assert.equal(f.portal.capacity.status().available, 2);
  await resumed.checkout(loser, 2, quoteFor(2));
  assert.equal(f.portal.capacity.status().used, 2);
});
test("a trial phone and its future paid quantity share one allocation, unused paid seats are protected", async (t) => {
  const f = billingFixture(t, 4);
  f.store.db
    .prepare("UPDATE customers SET stripe_subscription=NULL,trial_until=?")
    .run(Date.now() + 120000);
  const account = f.user().account;
  await f.portal.sessions.start(account);
  assert.equal(f.portal.capacity.status().used, 1);
  assert.equal(f.portal.capacity.maximum(f.user().id), 4);
  await f.billing.checkout(f.user(), 4, quoteFor(4));
  assert.equal(f.portal.capacity.status().used, 4);
  assert.equal(f.portal.numberLimit(f.user()), 1);
  const other = f.store.createAccount("Control");
  await assert.rejects(f.portal.sessions.start(other.id), /espacio/);
  const sub = f.subs.get("sub_current");
  sub.items.data[0].quantity = 4;
  await f.billing.process(f.event("evt_verified", "invoice.paid"));
  assert.equal(f.portal.numberLimit(f.user()), 4);
  assert.equal(f.portal.capacity.status().used, 4);
  assert.equal(f.portal.capacity.status().devices, 1);
  const extra = f.store.createAccount("Extra");
  f.store.db
    .prepare("INSERT INTO company_numbers VALUES(?,?)")
    .run(f.user().id, extra.id);
  await f.portal.sessions.start(extra.id);
  assert.equal(f.portal.capacity.status().used, 4);
  assert.equal(f.portal.capacity.status().devices, 2);
  await f.portal.sessions.disconnect(extra.id);
  assert.equal(f.portal.capacity.status().used, 4);
  sub.items.data[0].quantity = 2;
  await f.billing.process(f.event("evt_smaller", "invoice.paid"));
  assert.equal(f.portal.capacity.status().available, 2);
  sub.status = "canceled";
  await f.billing.process(
    f.event("evt_done", "customer.subscription.deleted", {
      customer: "cus_test",
      id: "sub_current",
    }),
  );
  await f.portal.sessions.reconcileAccess(true);
  assert.equal(f.portal.capacity.status().used, 0);
});
test("portal increase holds capacity without activating units and a failed handoff restores the previous hold", async (t) => {
  const f = billingFixture(t, 6),
    sub = f.subs.get("sub_current");
  sub.items.data[0].quantity = 2;
  await f.billing.process(f.event("evt_sub", "invoice.paid"));
  let calls = 0;
  f.client.billingPortal = {
    sessions: {
      create: async () => {
        if (++calls === 2) throw new Error("Fixture offline");
        return {
          id: "bps_test_" + calls,
          url: "https://billing.stripe.com/synthetic",
        };
      },
    },
  };
  await assert.rejects(changeQuantity(f, 7), /espacio/);
  assert.equal(calls, 0);
  await changeQuantity(f, 4);
  assert.equal(f.portal.capacity.status().used, 4);
  await assert.rejects(changeQuantity(f, 6), /offline/);
  assert.equal(f.portal.capacity.status().used, 4);
  await changeQuantity(f, 3);
  assert.equal(f.portal.capacity.status().used, 4);
  assert.equal(f.portal.numberLimit(f.user()), 2);
  f.store.db.exec("UPDATE qr_commitments SET expires=0");
  assert.equal(f.portal.capacity.status().used, 2);
  await changeQuantity(f, 6);
  sub.items.data[0].quantity = 6;
  sub.latest_invoice.status = "open";
  await f.billing.process(
    f.event("evt_wait", "invoice.payment_action_required"),
  );
  assert.equal(f.portal.capacity.status().used, 6);
  assert.equal(f.portal.numberLimit(f.user()), 2);
  await f.billing.customerPortal(f.user(), undefined, true);
  assert.equal(calls, 5);
  sub.latest_invoice.status = "paid";
  await f.billing.process(f.event("evt_paid", "invoice.paid"));
  assert.equal(f.portal.numberLimit(f.user()), 6);
  sub.status = "canceled";
  await f.billing.process(
    f.event("evt_closed", "customer.subscription.deleted", {
      id: sub.id,
      customer: sub.customer,
    }),
  );
  assert.equal(f.portal.capacity.status().used, 0);
});
test("a failed checkout with no saved session is retryable and cannot tie up seats forever", async (t) => {
  const f = billingFixture(t, 3);
  f.store.db.exec("UPDATE customers SET stripe_subscription=NULL");
  const create = f.client.checkout.sessions.create;
  f.client.checkout.sessions.create = async (data, params) => {
    f.calls.push({ data, params });
    throw new Error("Fixture offline");
  };
  await assert.rejects(f.billing.checkout(f.user(), 3, quoteFor(3)), /offline/);
  await assert.rejects(f.billing.checkout(f.user(), 3, quoteFor(3)), /offline/);
  const attempts = f.calls.filter((c) => c.data);
  assert.deepEqual(attempts[0], attempts[1]);
  assert.equal(f.portal.capacity.status().used, 3);
  f.store.db.exec("UPDATE billing_attempts SET created=1");
  assert.equal(f.portal.capacity.status().used, 0);
  f.client.checkout.sessions.create = create;
  await f.billing.checkout(f.user(), 1, quoteFor(1));
  assert.equal(f.portal.capacity.status().used, 1);
  // A real session ID needs confirmation from Stripe, even when a local clock advances.
  f.store.db.exec("UPDATE billing_attempts SET created=1");
  assert.equal(f.portal.capacity.status().used, 1);
  await f.billing.recoverExpiredCheckout();
  assert.equal(f.portal.capacity.status().used, 1);
  const session = [...f.sessions.values()][0];
  session.status = "expired";
  session.customer = "cus_different";
  await assert.rejects(f.billing.recoverExpiredCheckout(), /confirmar/);
  assert.equal(f.portal.capacity.status().used, 1);
  session.customer = "cus_test";
  await f.billing.recoverExpiredCheckout();
  assert.equal(f.portal.capacity.status().used, 0);
  assert.equal(f.portal.numberLimit(f.user()), 0);
});
