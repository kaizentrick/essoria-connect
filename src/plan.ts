// Public terms and the provider checks share the same, server-owned catalog.
// The browser can request a quantity but never an amount or a Stripe price.
export const plan = {
  name: "Essoria Inicio",
  price: 1000,
  extraPrice: 750,
  currency: "usd",
  interval: "month",
  numbers: 1,
  maxAgents: 5,
  monthlySendRequests: null,
  officialSendRequests: 5000,
  qrIntervalSeconds: 3,
  qrHourlyRequests: 120,
  trialDays: 7,
  trialNumbers: 1,
  trialSendRequests: null,
} as const;

export const referralDays = 30;
export const monthlyFree = 50;
export const welcomeCredits = 1000;
export const welcomeAmount = welcomeCredits.toLocaleString("es-MX");
export const invitations: Record<string, string> = {
  directo: "essoria-invitacion",
  facebook: "essoria-grupos",
  messenger: "essoria-messenger",
};
export const socialSources = [
  "linktree",
  "facebook",
  "linkedin",
  "instagram",
  "tiktok",
];
export const creditCodes = [
  ...Object.values(invitations),
  "kaizentrick",
  ...socialSources.map((s) => "essoria-" + s),
];
export const creditInvitation = (ref?: string) =>
  !!ref && creditCodes.includes(ref);

export const packs = [
  { messages: 500, cents: 600 },
  { messages: 1000, cents: 1000 },
  { messages: 3000, cents: 2400 },
  { messages: 10000, cents: 6900 },
] as const;

export const trialDays = (referral?: string | null) =>
  referral ? referralDays : plan.trialDays;

export function isTrialPartner(
  ref: unknown,
  options: { trialPartners?: string[]; messagePricing?: boolean },
): ref is string {
  return (
    typeof ref === "string" &&
    /^[a-z0-9][a-z0-9-]{0,39}$/.test(ref) &&
    !!options.trialPartners?.includes(ref) &&
    (!Object.values(invitations).includes(ref) || !!options.messagePricing)
  );
}

export function monthlyTotal(quantity: number) {
  if (!validQuantity(quantity))
    throw new Error("Cantidad de instancias fuera del rango permitido.");
  return plan.price + (quantity - 1) * plan.extraPrice;
}
export const money = (cents: number) =>
  plan.currency.toUpperCase() +
  " " +
  (cents / 100).toLocaleString("es-MX", {
    minimumFractionDigits: cents % 100 === 0 ? 0 : 2,
    maximumFractionDigits: 2,
  });
export const amountLabel = (qty = 1) => money(monthlyTotal(qty));

// Stripe amounts are limited to eight digits in the smallest currency unit.
export const maxQuantity = Math.floor(99_999_999 / plan.price);
export function validQuantity(value: unknown): value is number {
  return (
    typeof value === "number" &&
    Number.isSafeInteger(value) &&
    value >= 1 &&
    value <= maxQuantity
  );
}
export function isSubscriptionOpen(user: any) {
  return (
    Boolean(user.stripe_subscription) &&
    !["canceled", "incomplete_expired"].includes(user.billing_state)
  );
}
