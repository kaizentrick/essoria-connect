import type { DatabaseSync } from "node:sqlite";

export type Locale = "es" | "en";
export const locale = (value: unknown): Locale =>
  value === "en" ? "en" : "es";
export type Translate = (es: string, en: string) => string;
export const translator = (lang: Locale = "es"): Translate =>
  lang === "en" ? (_, en) => en : (es) => es;

export function customerLocale(db: DatabaseSync, customerId: string): Locale {
  return locale(
    db.prepare("SELECT locale FROM customers WHERE id=?").get(customerId)
      ?.locale,
  );
}

// Only document routes have aliases. Keep API, OAuth and workspace paths stable.
const paths = new Map(
  Object.entries({
    "/": "/en/",
    "/producto": "/en/product",
    "/integraciones": "/en/integrations",
    "/agentes": "/en/agents",
    "/precios": "/en/pricing",
    "/docs": "/en/docs",
    "/seguridad": "/en/security",
    "/contacto": "/en/contact",
    "/solicitar-acceso": "/en/request-access",
    "/privacidad": "/en/privacy",
    "/eliminacion-de-datos": "/en/data-deletion",
    "/terminos": "/en/terms",
    "/estado": "/en/status",
    "/guias": "/en/guides",
    "/guias/whatsapp-chatgpt": "/en/guides/whatsapp-chatgpt",
    "/guias/whatsapp-claude": "/en/guides/whatsapp-claude",
    "/guias/whatsapp-codex": "/en/guides/whatsapp-codex",
    "/guias/buscar-mensajes-whatsapp": "/en/guides/search-whatsapp-messages",
    "/guias/dos-numeros-whatsapp": "/en/guides/two-whatsapp-numbers",
    "/guias/whatsapp-qr-o-api": "/en/guides/whatsapp-qr-or-api",
    "/linktree": "/en/linktree",
    "/invitacion": "/en/invitation",
    "/registro": "/en/sign-up",
    "/entrar": "/en/sign-in",
    "/recuperar": "/en/forgot-password",
    "/restablecer": "/en/reset-password",
    "/acceso": "/en/access",
    "/confirmar": "/en/confirm",
    "/alta-google": "/en/google-sign-up",
    "/acceso-meta": "/en/meta-access",
    "/llms.txt": "/en/llms.txt",
  }),
);
const originals = new Map(
  Array.from(paths, ([es, en]) => [en.replace(/\/$/, ""), es]),
);
export function sourcePath(path: string) {
  const key = path.toLowerCase().replace(/\/$/, "") || "/";
  return originals.get(key) ?? (paths.has(key) ? key : path);
}
export function pagePath(path: string, lang: Locale = "es") {
  if (lang === "es") return path;
  return path.replace(/^[^?#]+/, (name) => paths.get(name) ?? name);
}

// A retry must send the same Stripe parameters even after a language change.
export function addLocaleColumn(
  db: DatabaseSync,
  table: "customers" | "billing_attempts" | "message_orders",
) {
  if (
    !db
      .prepare("SELECT 1 FROM pragma_table_info(?) WHERE name='locale'")
      .get(table)
  ) {
    db.exec(
      `ALTER TABLE ${table} ADD COLUMN locale TEXT NOT NULL DEFAULT 'es' CHECK(locale IN ('es','en'))`,
    );
  }
}
