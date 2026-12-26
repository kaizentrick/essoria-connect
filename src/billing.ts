import { checkoutWindow } from "./capacity.js";
import Stripe from "stripe";
import { z } from "zod";
import { randomBytes, randomUUID } from "node:crypto";
import type { Request } from "express";
import type { Portal, PortalOptions } from "./portal.js";
import { hash } from "./store.js";
import {
  amountLabel,
  isSubscriptionOpen,
  maxQuantity,
  monthlyTotal,
  plan,
  validQuantity,
} from "./plan.js";

export const billingEvents = [
  "checkout.session.completed",
  "checkout.session.async_payment_succeeded",
  "checkout.session.async_payment_failed",
  "checkout.session.expired",
  "customer.subscription.created",
  "customer.subscription.updated",
  "customer.subscription.deleted",
  "customer.subscription.paused",
  "customer.subscription.resumed",
  "invoice.paid",
  "invoice.payment_failed",
  "invoice.payment_action_required",
  "invoice.marked_uncollectible",
  "invoice.voided",
  "charge.dispute.created",
  "charge.dispute.closed",
  "charge.refunded",
  "radar.early_fraud_warning.created",
] as const;

const idOf = (v: any) => (typeof v === "string" ? v : v?.id);
const invoiceSubscription = (v: any): string | undefined =>
  idOf(v?.parent?.subscription_details?.subscription) ?? idOf(v?.subscription);
const finished = (status: string) =>
  ["canceled", "incomplete_expired"].includes(status);
type Attempt = {
  id: string;
  user_id: string;
  quantity: number;
  identifier: string;
  session: string | null;
  created: number;
  price: string;
};
type Hold = { id: string; reason: string };
export class InvalidWebhook extends Error {}

const renewalVersion = "2026-12-26";
const renewal = z.strictObject({
  accepted: z.literal(true),
  version: z.literal(renewalVersion),
  currency: z.literal(plan.currency),
  monthlyCents: z.int().positive(),
  next: z.int().positive().nullable(),
});
function confirmRenewal(
  quantity: number,
  consent: unknown,
  next: number | null,
) {
  if (!validQuantity(quantity))
    throw new Error("Elige una cantidad válida de números.");
  const quote = renewal.safeParse(consent);
  if (
    !quote.success ||
    quote.data.monthlyCents !== monthlyTotal(quantity) ||
    quote.data.next !== next
  )
    throw new Error(
      "Actualiza la página, revisa el importe y acepta la renovación mensual.",
    );
  return { accepted: Date.now(), quantity, next };
}

export class Billing {
  private stripe?: Stripe;
  private reconciliation: Promise<void> = Promise.resolve();
  private operations = new Map<string, Promise<void>>();
  private deleting = new Set<string>();
  private checkedAttempt = "";

  constructor(
    private portal: Portal,
    private options: PortalOptions,
    client?: Stripe,
  ) {
    if (client) this.stripe = client;
    else if (options.stripeKey)
      this.stripe = new Stripe(options.stripeKey, {
        maxNetworkRetries: 1,
        timeout: 15000,
      });
  }

  publicState() {
    const mode = /^(?:sk|rk)_test_/.test(this.options.stripeKey ?? "")
      ? "test"
      : /^(?:sk|rk)_live_/.test(this.options.stripeKey ?? "")
        ? "live"
        : "unconfigured";
    // A test configuration may run an isolated rehearsal, never a checkout on the public domain.
    const origin = new URL(this.portal.config.publicUrl);
    const local = ["127.0.0.1", "localhost", "[::1]"].includes(origin.hostname);
    const production = [
      "https://essoria.app",
      "https://www.essoria.app",
    ].includes(origin.origin);
    const manageable = !!(
      this.stripe &&
      this.options.stripeAccount &&
      ((mode === "live" && production) || (mode === "test" && local))
    );
    const ready = !!(
      manageable &&
      this.options.stripeWebhook &&
      this.options.stripePrice &&
      this.options.commercialReady &&
      (mode === "test" ||
        (this.options.stripePortal && this.options.stripeChanges))
    );
    return {
      ...plan,
      renewalVersion,
      mode,
      maxQuantity: this.options.maxNumbers || maxQuantity,
      enabled: ready,
      manageable,
      reason: ready
        ? null
        : "Los cobros están desactivados. No se realizará ningún cargo desde esta página.",
    };
  }

  private async verified(checkout = true) {
    const state = this.publicState();
    if (!this.stripe || !state.manageable || (checkout && !state.enabled))
      throw new Error("Los cobros todavía no están habilitados para Essoria.");
    const [account, price] = await Promise.all([
      this.stripe.rawRequest("GET", "/v1/account") as Promise<Stripe.Account>,
      checkout
        ? this.stripe.prices.retrieve(this.options.stripePrice!, {
            expand: ["product", "tiers"],
          })
        : undefined,
    ]);
    let brand = false;
    try {
      const u = new URL(account.business_profile?.url ?? "");
      brand =
        u.protocol === "https:" &&
        ["essoria.app", "www.essoria.app"].includes(u.hostname);
    } catch {}
    if (account.id !== this.options.stripeAccount || !brand)
      throw new Error(
        "La cuenta de cobro debe pertenecer a la marca Essoria y usar essoria.app.",
      );
    if (
      checkout &&
      (!price ||
        price.id !== this.options.stripePrice ||
        price.livemode !== (state.mode === "live") ||
        !price.active ||
        price.currency !== plan.currency ||
        !["inclusive", "unspecified"].includes(price.tax_behavior ?? "") ||
        price.billing_scheme !== "tiered" ||
        price.tiers_mode !== "graduated" ||
        price.tiers?.length !== 2 ||
        price.tiers[0]?.up_to !== 1 ||
        price.tiers[0].unit_amount !== plan.price ||
        price.tiers[1]?.up_to !== null ||
        price.tiers[1].unit_amount !== plan.extraPrice ||
        price.tiers.some((t) => !!t.flat_amount) ||
        price.recurring?.interval !== plan.interval ||
        price.recurring.interval_count !== 1 ||
        price.recurring.usage_type !== "licensed" ||
        price.recurring.trial_period_days ||
        price.transform_quantity ||
        typeof price.product === "string" ||
        price.product.deleted ||
        !price.product.active ||
        price.product.name !== plan.name ||
        (state.mode === "live" && price.product.metadata.brand !== "essoria"))
    )
      throw new Error(
        "El precio configurado no coincide con " +
          plan.name +
          " de " +
          amountLabel() +
          " mensuales para la primera instancia.",
      );
    if (
      checkout &&
      state.mode === "live" &&
      (!account.charges_enabled || !account.payouts_enabled)
    )
      throw new Error(
        "Stripe todavía no habilita los cobros y depósitos de Essoria.",
      );
    return this.stripe;
  }

  // Only one writer owns the database. Serialize customer actions as well as
  // storing the Checkout attempt so two tabs and process restarts are safe.
  private async forUser<T>(
    id: string,
    work: (user: any) => Promise<T>,
  ): Promise<T> {
    const next = (this.operations.get(id) ?? Promise.resolve()).then(
      async () => {
        const current = this.portal.store.db
          .prepare("SELECT * FROM customers WHERE id=?")
          .get(id);
        if (!current || this.deleting.has(id))
          throw new Error("La cuenta ya no está disponible.");
        return work(current);
      },
    );
    const done = next.then(
      () => {},
      () => {},
    );
    this.operations.set(id, done);
    try {
      return await next;
    } finally {
      if (this.operations.get(id) === done) this.operations.delete(id);
    }
  }
  private attempt(id: string): Attempt | undefined {
    const attempt = this.portal.store.db
      .prepare("SELECT * FROM billing_attempts WHERE user_id=?")
      .get(id) as Attempt | undefined;
    // No link was handed out without saving its session ID first. Its
    // provider-side expiration has passed as well. A known session requires
    // a signed expiry or a read from Stripe, not just our local clock.
    if (
      attempt &&
      !attempt.session &&
      attempt.id.startsWith("essoria-qr-") &&
      attempt.created + checkoutWindow + 60_000 <= Date.now()
    ) {
      this.forget(attempt.id);
      return;
    }
    return attempt;
  }
  // If Stripe could not deliver an expiry, confirm it with a read. Check at
  // most one overdue link per minute, rotating past any unresolved payments.
  async recoverExpiredCheckout() {
    if (!this.portal.capacity.limit || !this.publicState().manageable) return;
    const { store } = this.portal;
    const row = store.db
      .prepare(
        `
      SELECT a.id, a.user_id, a.session, c.stripe_customer
      FROM billing_attempts a JOIN customers c ON c.id=a.user_id
      WHERE a.session IS NOT NULL AND a.created+CASE WHEN a.id LIKE 'essoria-qr-%' THEN ? ELSE 86400000 END < ?
      ORDER BY a.id<=?,a.id LIMIT 1
    `,
      )
      .get(checkoutWindow, Date.now() - 60_000, this.checkedAttempt);
    if (!row) return;
    this.checkedAttempt = String(row.id);
    const stripe = await this.verified(false);
    const s = await stripe.checkout.sessions.retrieve(String(row.session));
    if (s.status !== "expired" || !store.db.isOpen) return;
    if (
      s.id !== row.session ||
      s.mode !== "subscription" ||
      s.livemode !== (this.publicState().mode === "live") ||
      !row.stripe_customer ||
      idOf(s.customer) !== row.stripe_customer ||
      s.client_reference_id !== row.user_id
    )
      throw new Error("No se pudo confirmar la sesión vencida de Stripe.");
    store.assertLease();
    store.db
      .prepare("DELETE FROM billing_attempts WHERE id=? AND session=?")
      .run(String(row.id), s.id);
  }
  private forget(id: string) {
    this.portal.store.db
      .prepare("DELETE FROM billing_attempts WHERE id=?")
      .run(id);
  }
  private get accountUrl() {
    return this.portal.config.publicUrl + "/app/cuenta";
  }
  private async openSession(stripe: Stripe, u: any, a: Attempt) {
    const metadata = { essoria_user: u.id, brand: "essoria" };
    const session = a.session
      ? await stripe.checkout.sessions.retrieve(a.session)
      : await stripe.checkout.sessions.create(
          {
            mode: "subscription",
            // Fixed once per attempt, including idempotent retries and restarts.
            ...(a.id.startsWith("essoria-qr-") && {
              expires_at: Math.ceil((a.created + checkoutWindow) / 1000),
            }),
            adaptive_pricing: { enabled: false },
            automatic_tax: { enabled: false },
            customer: u.stripe_customer,
            line_items: [{ price: a.price, quantity: a.quantity }],
            client_reference_id: u.id,
            success_url: this.accountUrl + "?checkout=returned#facturacion",
            cancel_url: this.accountUrl + "?checkout=cancelled#facturacion",
            metadata,
            subscription_data: { metadata },
            integration_identifier: a.identifier,
            locale: "es",
          },
          { idempotencyKey: a.id },
        );
    if (
      idOf(session.customer) !== u.stripe_customer ||
      session.client_reference_id !== u.id ||
      session.livemode !== (this.publicState().mode === "live") ||
      session.mode !== "subscription"
    )
      throw new Error("La sesión de pago no coincide con tu cuenta.");
    if (!a.session)
      this.portal.store.db
        .prepare("UPDATE billing_attempts SET session=? WHERE id=?")
        .run(session.id, a.id);
    // A Dashboard default, customer adjustment or unforeseen currency conversion
    // must never send a buyer to a price different from the approved quote.
    if (
      session.status === "open" &&
      (session.currency !== plan.currency ||
        session.amount_total !== monthlyTotal(a.quantity) ||
        session.automatic_tax?.enabled ||
        session.adaptive_pricing?.enabled)
    ) {
      const expired = await stripe.checkout.sessions.expire(session.id);
      if (expired.status === "expired") this.forget(a.id);
      throw new Error(
        "El importe de Stripe no coincide con el total mostrado. No se abrió el pago.",
      );
    }
    return session;
  }

  // A completed Checkout can outlive an already canceled subscription. A
  // missing webhook must neither block a later purchase nor duplicate a plan.
  private async endedCheckout(
    stripe: Stripe,
    u: any,
    session: Stripe.Checkout.Session,
  ) {
    const id = idOf(session.subscription);
    if (!id) return false;
    const sub = await stripe.subscriptions.retrieve(id);
    this.itemFor(sub, u);
    return finished(sub.status);
  }

  // Records approval to proceed to Stripe, never proof of a payment.
  private approvedLink(
    user: string,
    approval: ReturnType<typeof confirmRenewal>,
    session: { id: string; url: string | null },
  ) {
    if (!session.url || !session.id)
      throw new Error("Stripe no devolvió una página de pago.");
    this.portal.store.db
      .prepare(
        `INSERT INTO billing_consents(user_id,session_hash,accepted,version,quantity,monthly_cents,currency,renews)
       VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(user_id,session_hash,version) DO NOTHING`,
      )
      .run(
        user,
        hash(session.id),
        approval.accepted,
        renewalVersion,
        approval.quantity,
        monthlyTotal(approval.quantity),
        plan.currency,
        approval.next,
      );
    return session.url;
  }
  private requireQuantity(u: any, quantity: number) {
    if (this.portal.numbers(u).length > quantity)
      throw new Error(
        "Retira primero las instancias que ya no necesites. No borraremos tus datos automáticamente.",
      );
    this.portal.capacity.checkOrder(u.id, quantity);
  }
  async checkout(user: any, quantity = 1, consent?: unknown): Promise<string> {
    return this.forUser(user.id, async (u) => {
      if (u.owner_access === 1)
        throw new Error("Tu acceso de propietario ya está activo.");
      const approval = confirmRenewal(quantity, consent, null);
      const stripe = await this.verified();
      if (isSubscriptionOpen(u))
        throw new Error(
          "Ya tienes una suscripción. Usa Gestionar suscripción.",
        );
      this.requireQuantity(u, quantity);
      const db = this.portal.store.db;
      if (!u.stripe_customer) {
        const customer = await stripe.customers.create(
          {
            email: u.email,
            name: u.name,
            metadata: { essoria_user: u.id, brand: "essoria" },
          },
          { idempotencyKey: "essoria-customer-" + u.id },
        );
        db.prepare("UPDATE customers SET stripe_customer=? WHERE id=?").run(
          customer.id,
          u.id,
        );
        u.stripe_customer = customer.id;
      } else {
        // A lost webhook must not open a second subscription.
        const existing = await stripe.subscriptions.list({
          customer: u.stripe_customer,
          status: "all",
          limit: 100,
        });
        if (
          existing.has_more ||
          existing.data.some((sub) => !finished(sub.status))
        ) {
          await this.refreshUser(u);
          throw new Error(
            "Ya existe una suscripción. Actualiza tu cuenta para ver su estado.",
          );
        }
      }
      const previous = this.attempt(u.id);
      if (previous) {
        const old = await this.openSession(stripe, u, previous);
        if (
          old.status === "complete" &&
          !(await this.endedCheckout(stripe, u, old))
        ) {
          await this.refreshUser(u);
          throw new Error(
            "Ya recibimos este pedido. Actualiza tu cuenta para ver el resultado.",
          );
        }
        if (old.status === "open") {
          if (
            previous.quantity === quantity &&
            previous.price === this.options.stripePrice &&
            old.url
          )
            return this.approvedLink(u.id, approval, old);
          const expired = await stripe.checkout.sessions.expire(old.id);
          if (expired.status !== "expired")
            throw new Error("El pedido anterior sigue pendiente.");
        } else if (old.status !== "expired" && old.status !== "complete")
          throw new Error("El pedido anterior sigue pendiente.");
        this.forget(previous.id);
      }
      const id =
          (this.portal.capacity.limit ? "essoria-qr-" : "essoria-checkout-") +
          randomUUID(),
        identifier =
          "essoria-subscribe-" +
          Array.from(randomBytes(8), (b) =>
            String.fromCharCode(97 + (b % 26)),
          ).join(""),
        now = Date.now();
      this.portal.store.transaction(() => {
        const latest = db
          .prepare("SELECT * FROM customers WHERE id=?")
          .get(u.id);
        if (!latest || isSubscriptionOpen(latest))
          throw new Error("Revisa la suscripción de tu cuenta.");
        this.portal.capacity.checkOrder(u.id, quantity);
        db.prepare("INSERT INTO billing_checkouts VALUES(?,?,?,?)").run(
          id,
          u.id,
          identifier,
          now,
        );
        db.prepare("DELETE FROM billing_checkouts WHERE created<?").run(
          now - 86400000,
        );
        db.prepare(
          "INSERT INTO billing_attempts(id,user_id,identifier,quantity,price,created) VALUES(?,?,?,?,?,?)",
        ).run(id, u.id, identifier, quantity, this.options.stripePrice!, now);
      });
      const session = await this.openSession(stripe, u, this.attempt(u.id)!);
      if (session.status !== "open")
        throw new Error("Stripe no devolvió una página de pago.");
      return this.approvedLink(u.id, approval, session);
    });
  }

  async customerPortal(
    user: any,
    quantity?: number,
    cancel = false,
    consent?: unknown,
  ): Promise<string> {
    return this.forUser(user.id, async (u) => {
      const changing = quantity !== undefined;
      let undoReservation: (() => void) | undefined;
      if (cancel && changing) throw new Error("Elige una sola operación.");
      const approval = changing
        ? confirmRenewal(quantity, consent, u.paid_until)
        : null;
      const stripe = await this.verified(changing);
      if (!u.stripe_customer || u.owner_access === 1)
        throw new Error("Todavía no tienes una suscripción de pago.");
      const params: Stripe.BillingPortal.SessionCreateParams = {
        customer: u.stripe_customer,
        configuration: this.options.stripePortal,
        locale: "es",
        return_url: this.accountUrl + "?checkout=managed#facturacion",
      };
      if (cancel) {
        // Stripe may hide cancellation behind a past-due invoice in its
        // general portal. This dedicated flow still requires confirmation.
        if (!isSubscriptionOpen(u) || u.cancel_at || !this.options.stripePortal)
          throw new Error("Actualiza el estado de tu suscripción.");
        const sub = await stripe.subscriptions.retrieve(u.stripe_subscription);
        this.itemFor(sub, u);
        if (finished(sub.status) || sub.cancel_at_period_end || sub.cancel_at)
          throw new Error(
            "La renovación ya está cancelada. Actualiza el estado.",
          );
        params.flow_data = {
          type: "subscription_cancel",
          subscription_cancel: { subscription: sub.id },
          after_completion: {
            type: "redirect",
            redirect: { return_url: params.return_url! },
          },
        };
      } else if (changing) {
        const config = this.options.stripeChanges;
        if (
          !config ||
          !u.stripe_subscription ||
          u.billing_state !== "active" ||
          u.paid_until <= Date.now() ||
          u.cancel_at
        )
          throw new Error(
            "Revisa tu suscripción antes de cambiar la cantidad.",
          );
        this.requireQuantity(u, quantity);
        const sub = await stripe.subscriptions.retrieve(u.stripe_subscription, {
          expand: ["latest_invoice"],
        });
        const item = this.itemFor(sub, u);
        if (
          sub.status !== "active" ||
          sub.cancel_at_period_end ||
          sub.cancel_at ||
          sub.pending_update ||
          typeof sub.latest_invoice !== "object" ||
          sub.latest_invoice?.status !== "paid" ||
          item.current_period_end * 1000 !== u.paid_until ||
          quantity === item.quantity ||
          item.quantity !== u.billing_quantity
        )
          throw new Error(
            "Actualiza la página para ver la cantidad y el estado de pago actuales.",
          );
        params.configuration = config;
        if (quantity > u.billing_quantity)
          undoReservation = this.portal.capacity.reserveChange(u.id, quantity);
        params.flow_data = {
          type: "subscription_update_confirm",
          subscription_update_confirm: {
            subscription: sub.id,
            items: [{ id: item.id, price: item.price.id, quantity }],
          },
          after_completion: {
            type: "redirect",
            redirect: { return_url: params.return_url! },
          },
        };
      }
      try {
        const session = await stripe.billingPortal.sessions.create(params);
        return approval
          ? this.approvedLink(u.id, approval, session)
          : session.url;
      } catch (error) {
        undoReservation?.();
        throw error;
      }
    });
  }
  private itemFor(sub: Stripe.Subscription, u: any) {
    const item = sub.items.data[0];
    if (
      idOf(sub.customer) !== u.stripe_customer ||
      sub.metadata?.essoria_user !== u.id ||
      sub.metadata?.brand !== "essoria" ||
      sub.livemode !== (this.publicState().mode === "live") ||
      sub.items.has_more ||
      sub.items.data.length !== 1 ||
      !item ||
      item.price.id !== this.options.stripePrice ||
      !validQuantity(item.quantity)
    )
      throw new Error(
        "Subscription does not belong to this Essoria customer/price",
      );
    return item;
  }
  async cancelForDeletion(user: any) {
    await this.forUser(user.id, async (u) => {
      if (!u.stripe_customer && !u.stripe_subscription) {
        this.deleting.add(u.id);
        return;
      }
      const stripe = await this.verified(false);
      const pending = this.attempt(u.id);
      if (pending) {
        const session = await this.openSession(stripe, u, pending);
        if (session.status === "open") {
          const result = await stripe.checkout.sessions.expire(session.id);
          if (result.status !== "expired")
            throw new Error("El pedido anterior sigue pendiente.");
        }
        if (
          session.status === "complete" &&
          idOf(session.subscription) !== u.stripe_subscription &&
          !(await this.endedCheckout(stripe, u, session))
        ) {
          await this.refreshUser(u);
          throw new Error(
            "La suscripción acaba de cambiar. Confirma de nuevo la eliminación.",
          );
        }
        this.forget(pending.id);
      }
      const subscriptions = await stripe.subscriptions.list({
        customer: u.stripe_customer,
        status: "all",
        limit: 100,
      });
      if (
        subscriptions.has_more ||
        subscriptions.data.some(
          (s) => s.id !== u.stripe_subscription && !finished(s.status),
        )
      )
        throw new Error(
          "Hay una suscripción por conciliar. Revisa la facturación antes de eliminar tu cuenta.",
        );
      if (u.stripe_subscription) {
        const sub = await stripe.subscriptions.retrieve(u.stripe_subscription);
        this.itemFor(sub, u);
        if (!finished(sub.status)) {
          const result = await stripe.subscriptions.cancel(sub.id);
          if (!finished(result.status))
            throw new Error("Stripe no ha confirmado la cancelación.");
        }
      }
      this.deleting.add(u.id);
    });
  }
  finishDeletion(id: string) {
    this.deleting.delete(id);
  }
  private serial(fn: () => Promise<void>) {
    const work = this.reconciliation.then(fn);
    this.reconciliation = work.catch(() => {});
    return work;
  }
  // After a redirect, ask the authenticated customer's provider account.
  // No session IDs, quantities or status from the return URL are trusted.
  async refresh(user: any) {
    if (!user.stripe_customer || user.owner_access === 1) return;
    await this.verified(false);
    await this.refreshUser(user);
  }
  private refreshUser(user: any) {
    return this.serial(async () => {
      const stripe = this.stripe!;
      const latest = this.portal.store.db
        .prepare("SELECT * FROM customers WHERE id=? AND stripe_customer=?")
        .get(user.id, user.stripe_customer);
      if (!latest) return;
      let subscription = latest.stripe_subscription as string | null;
      if (!isSubscriptionOpen(latest)) {
        const list = await stripe.subscriptions.list({
          customer: user.stripe_customer,
          status: "all",
          limit: 100,
        });
        const current = list.data.filter(
          (s) =>
            s.metadata?.brand === "essoria" &&
            s.metadata?.essoria_user === user.id &&
            !finished(s.status),
        );
        if (current.length > 1)
          throw new Error("Hay más de una suscripción pendiente de revisión.");
        subscription = current[0]?.id ?? subscription;
      }
      if (subscription) await this.sync(latest, subscription);
    });
  }
  async webhook(req: Request) {
    const signature = req.headers["stripe-signature"];
    if (
      !this.stripe ||
      !this.options.stripeWebhook ||
      !this.options.stripeAccount ||
      typeof signature !== "string" ||
      !Buffer.isBuffer(req.body)
    )
      throw new InvalidWebhook();
    let event: Stripe.Event;
    try {
      event = this.stripe.webhooks.constructEvent(
        req.body,
        signature,
        this.options.stripeWebhook,
      );
    } catch {
      throw new InvalidWebhook();
    }
    await this.process(event);
  }
  process(event: Stripe.Event) {
    return this.serial(() => this.reconcile(event));
  }
  private record(eventId?: string) {
    if (eventId)
      this.portal.store.db
        .prepare("INSERT OR IGNORE INTO billing_events VALUES(?,?)")
        .run(eventId, Date.now());
  }
  private async reconcile(event: Stripe.Event) {
    if (!this.stripe) throw new Error("Unconfigured");
    if (
      !event.id ||
      event.livemode !== (this.publicState().mode === "live") ||
      (event.account && event.account !== this.options.stripeAccount)
    )
      throw new InvalidWebhook("Unexpected billing mode or account");
    const db = this.portal.store.db;
    if (db.prepare("SELECT id FROM billing_events WHERE id=?").get(event.id))
      return;
    if (!billingEvents.some((t) => t === event.type))
      return this.record(event.id);
    const object = event.data.object as any;
    if (event.type === "checkout.session.expired") {
      db.prepare("DELETE FROM billing_attempts WHERE session=?").run(object.id);
      return this.record(event.id);
    }
    const warning = event.type === "radar.early_fraud_warning.created",
      dispute = event.type.startsWith("charge.dispute."),
      refund = event.type === "charge.refunded";
    if (
      (warning && object.actionable === false) ||
      (refund && !object.refunded)
    )
      return this.record(event.id);
    const charge =
      dispute || warning
        ? await this.stripe.charges.retrieve(idOf(object.charge))
        : object;
    const customer = idOf(charge.customer);
    const u = customer
      ? db
          .prepare("SELECT * FROM customers WHERE stripe_customer=?")
          .get(customer)
      : undefined;
    if (!u) return this.record(event.id);
    let subscription = event.type.startsWith("customer.subscription.")
      ? object.id
      : invoiceSubscription(object);
    let hold: Hold | undefined, release: string | undefined;
    if (dispute || warning || refund) {
      // A refund on an old invoice must not freeze a replacement subscription.
      let invoice = idOf(charge.invoice);
      if (!invoice && idOf(charge.payment_intent)) {
        const links = await this.stripe.invoicePayments.list({
          payment: {
            type: "payment_intent",
            payment_intent: idOf(charge.payment_intent),
          },
          limit: 2,
        });
        if (links.data.length !== 1)
          throw new Error("Cannot associate charge to a single invoice.");
        invoice = idOf(links.data[0]?.invoice);
      }
      if (!invoice) throw new Error("Unknown charge invoice");
      const source = await this.stripe.invoices.retrieve(invoice);
      if (idOf(source.customer) !== customer)
        throw new Error("Unexpected invoice customer");
      subscription = invoiceSubscription(source);
      if (!subscription) return this.record(event.id);
      if (event.type === "charge.dispute.closed" && object.status === "won")
        release = object.id;
      else if (
        !dispute ||
        !db
          .prepare(
            "SELECT 1 FROM billing_resolutions WHERE dispute=? AND user_id=?",
          )
          .get(object.id, String(u.id))
      )
        hold = {
          id: object.id,
          reason: warning ? "fraud_warning" : refund ? "refunded" : "disputed",
        };
    }
    if (!subscription) return this.record(event.id);
    await this.sync(u, subscription, event.id, hold, release);
  }
  private async sync(
    u: any,
    subscription: string,
    eventId?: string,
    hold?: Hold,
    release?: string,
  ) {
    const stripe = this.stripe!,
      db = this.portal.store.db;
    const sub = await stripe.subscriptions.retrieve(subscription, {
      expand: ["latest_invoice"],
    });
    if (u.stripe_subscription && u.stripe_subscription !== sub.id) {
      const current = await stripe.subscriptions.retrieve(
        u.stripe_subscription,
      );
      if (current.created > sub.created || !finished(current.status))
        return this.record(eventId);
    }
    const item = this.itemFor(sub, u),
      invoice = sub.latest_invoice;
    let state: string = sub.status,
      paidUntil = 0,
      paidFrom = 0,
      quantity = 0;
    const confirmed = typeof invoice === "object" && invoice?.status === "paid";
    if (sub.status === "active" && !confirmed) state = "awaiting_payment";
    if (sub.pause_collection) state = "paused";
    if (state === "active") {
      paidFrom = item.current_period_start * 1000;
      paidUntil = item.current_period_end * 1000;
      if (
        !Number.isSafeInteger(paidFrom) ||
        paidFrom <= 0 ||
        !Number.isSafeInteger(paidUntil) ||
        paidUntil <= paidFrom
      )
        throw new Error("Missing subscription period");
      quantity = item.quantity!;
    } else if (state === "trialing") {
      paidUntil = (sub.trial_end ?? 0) * 1000;
      quantity = plan.trialNumbers;
    } else if (
      ["past_due", "awaiting_payment"].includes(state) &&
      u.stripe_subscription === sub.id &&
      u.paid_until > Date.now() &&
      u.paid_from === item.current_period_start * 1000 &&
      validQuantity(u.billing_quantity)
    ) {
      // A failed mid-cycle addition cannot grant new capacity or erase a paid term.
      paidUntil = u.paid_until;
      paidFrom = u.paid_from;
      quantity = Math.min(u.billing_quantity, item.quantity!);
    }
    const cancelAt =
      (sub.cancel_at ??
        (sub.cancel_at_period_end ? item.current_period_end : 0)) * 1000;
    if (cancelAt > 0 && paidUntil > cancelAt) paidUntil = cancelAt;
    this.portal.store.transaction(() => {
      const current = db
        .prepare("SELECT * FROM customers WHERE id=? AND stripe_customer=?")
        .get(u.id, u.stripe_customer);
      if (!current) return;
      if (release) {
        db.prepare("INSERT OR IGNORE INTO billing_resolutions VALUES(?,?)").run(
          release,
          u.id,
        );
        db.prepare(
          "DELETE FROM billing_holds WHERE id=? AND user_id=? AND subscription=?",
        ).run(release, u.id, sub.id);
      }
      if (hold)
        db.prepare("INSERT OR IGNORE INTO billing_holds VALUES(?,?,?,?,?)").run(
          hold.id,
          u.id,
          sub.id,
          hold.reason,
          Date.now(),
        );
      const existing = db
        .prepare(
          "SELECT reason FROM billing_holds WHERE user_id=? AND subscription=? LIMIT 1",
        )
        .get(u.id, sub.id);
      if (existing) {
        state = String(existing.reason);
        paidUntil = 0;
        quantity = 0;
      }
      db.prepare(
        `UPDATE customers SET stripe_subscription=?,billing_state=?,paid_from=?,paid_until=?,
          billing_quantity=?,cancel_at=?,trial_until=CASE WHEN ? THEN MIN(trial_until,?) ELSE trial_until END WHERE id=?`,
      ).run(
        sub.id,
        state,
        paidFrom,
        paidUntil,
        quantity,
        cancelAt,
        Number(state === "active"),
        Date.now(),
        u.id,
      );
      if (!finished(sub.status))
        db.prepare("DELETE FROM billing_attempts WHERE user_id=?").run(u.id);
      this.portal.capacity.reconcile(
        u.id,
        finished(sub.status) ? 0 : item.quantity!,
      );
      this.record(eventId);
    });
  }
}
