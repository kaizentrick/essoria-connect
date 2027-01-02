import { translator, type Locale, type Translate } from "./locale.js";
import { controls } from "./theme.js";
import {
  amountLabel,
  money,
  plan,
  maxQuantity,
  trialDays,
  monthlyFree,
  creditInvitation,
  welcomeAmount,
  packs,
} from "./plan.js";

// The public website uses only the availability flags supplied by the server.
export type Availability = {
  locale?: Locale;
  messagePricing?: boolean;
  signupOpen: boolean;
  trialPartners?: string[];
  trialRef?: string;
  paidPlan: boolean;
  google?: boolean;
  mail?: boolean;
  setupHelp?: boolean;
  diagnostics?: boolean;
  qrAvailable?: () => boolean;
};
export const brand = "/assets/brand/essoria/v2";
export const socialProfiles = {
  LinkedIn: "https://www.linkedin.com/company/essoriaapp/",
  Facebook: "https://www.facebook.com/profile.php?id=61598437822036",
  Instagram: "https://www.instagram.com/essoriaapp/",
};
const platforms = "/assets/platforms";
const symbols = {
  link: '<path d="M10 13a4.5 4.5 0 0 0 6.4 0l3.5-3.5a4.5 4.5 0 0 0-6.4-6.4l-2 2M14 11a4.5 4.5 0 0 0-6.4 0l-3.5 3.5a4.5 4.5 0 0 0 6.4 6.4l2-2"/>',
  grid: '<rect x="3" y="3" width="7" height="7" rx="1.7"/><rect x="14" y="3" width="7" height="7" rx="1.7"/><rect x="3" y="14" width="7" height="7" rx="1.7"/><rect x="14" y="14" width="7" height="7" rx="1.7"/>',
  agent:
    '<path d="M10.5 3q.7 8.4 8.5 9.5-7.8 1-8.5 9.5Q9.4 13.5 2 12.5 9.4 11.4 10.5 3ZM19 2v6m-3-3h6"/>',
  user: '<circle cx="12" cy="8" r="4.3"/><path d="M4 21a8 6 0 0 1 16 0"/>',
  exit: '<path d="M11 4H5q-2 0-2 2v12q0 2 2 2h6m-1-8h11m-5-5 5 5-5 5"/>',
  next: '<path d="M4 12h16m-7-7 7 7-7 7"/>',
  up: '<path d="M5 19 19 5M6 5h13v13"/>',
  down: '<path d="m6 9 6 6 6-6"/>',
  right: '<path d="m9 6 6 6-6 6"/>',
  check: '<path d="m5 12 4.5 4.5L19 7"/>',
  lock: '<rect x="4" y="10" width="16" height="12" rx="3"/><path d="M7 10V7a5 5 0 1 1 10 0v3m-5 5v2"/>',
  menu: '<path d="M3 8h18M3 16h18"/>',
  close: '<path d="M5 5l14 14M5 19 19 5"/>',
  stack: '<path d="m12 3 10 5-10 5L2 8l10-5Zm10 10-10 5-10-5m20 5-10 5-10-5"/>',
  chat: '<path d="M21 11a9 9 0 0 1-13 8l-5 2 1.5-5A9 9 0 1 1 21 11ZM8 9h8m-8 4h5"/>',
  list: '<path d="M9 6h12M9 12h12M9 18h12M3 6h.4M3 12h.4M3 18h.4"/>',
  tasks: '<path d="m3 6 2 2 4-4m3 2h9M3 16l2 2 4-4m3 2h9"/>',
  draft: '<path d="m15 5 4 4M4 16 17 3c2-2 6 2 4 4L8 20l-5 1 1-5Z"/>',
  shield:
    '<path d="m12 2 8 3v7q0 6-8 10-8-4-8-10V5l8-3Z"/><path d="m8 12 3 3 5-6"/>',
  guide: '<path d="M3 4q6-2 9 1 3-3 9-1v15q-5-2-9 1-4-3-9-1V4Zm9 1v15"/>',
  wire: '<path d="m7 12 5 5m3-15-4 4 7 7 4-4m-9-1 3-3m0 6 3-3M4 22l4-4-3-3 4-4 4 4-4 4-1-1"/>',
  time: '<circle cx="12" cy="12" r="9"/><path d="M12 6v6l4 2"/>',
};
export const icon = (key: keyof typeof symbols) =>
  `<svg class="icon" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${symbols[key]}</svg>`;
export const logo = (theme = "light") =>
  `<img class="brand" alt="Essoria" width="473" height="100" src="${brand}/essoria-${theme}.svg">`;
export const welcomeOffer = (state: Availability) =>
  state.signupOpen &&
  state.messagePricing &&
  state.mail &&
  creditInvitation(state.trialRef);
export const signupUrl = (state: Availability) =>
  !state.signupOpen
    ? "/solicitar-acceso"
    : state.trialRef
      ? "/registro?ref=" + encodeURIComponent(state.trialRef)
      : "/registro";
export const startLink = (state: Availability, extra = "") => {
  const tr = translator(state.locale);
  return `<a class="button primary ${extra}" href="${signupUrl(state)}">${state.signupOpen ? tr("Empezar gratis", "Get started free") : tr("Solicitar acceso", "Request access")}${icon("next")}</a>`;
};

function navigation(tr: Translate) {
  const links = [
    ["/producto", tr("Producto", "Product"), "stack"],
    ["/integraciones", tr("Integraciones", "Integrations"), "wire"],
    ["/agentes", tr("Agentes", "Agents"), "chat"],
    ["/precios", tr("Precios", "Pricing"), "list"],
    ["/docs", tr("Guía de conexión", "Setup guide"), "guide"],
    ["/seguridad", tr("Seguridad", "Security"), "shield"],
    ["/contacto", tr("Contacto", "Contact"), "chat"],
    ["/estado", tr("Estado del servicio", "Service status"), "time"],
    ["/privacidad", tr("Privacidad", "Privacy"), "lock"],
    ["/terminos", tr("Términos", "Terms"), "guide"],
    ["/guias", tr("Guías de WhatsApp", "WhatsApp guides"), "list"],
  ] as const;
  function link(index: number, path = "", withIcon = false) {
    const [href, label, glyph] = links[index]!;
    return `<a href="${href}"${path === href ? ' aria-current="page"' : ""}>${withIcon ? icon(glyph) : ""}${label}</a>`;
  }
  return link;
}
export function header(path: string, state: Availability) {
  const tr = translator(state.locale);
  const link = navigation(tr);
  const joining = path === "/registro" || path === "/solicitar-acceso";
  return `<header class="topbar"><div class="wrap nav-wrap">
    <a class="brand-link" href="/" aria-label="${tr("Essoria, inicio", "Essoria home")}">${logo()}</a>
    <nav class="navigation" aria-label="${tr("Principal", "Main")}">
      ${[0, 1, 3].map((i) => link(i, path)).join("")}
      <details class="nav-menu"><summary>${tr("Recursos", "Resources")} ${icon("down")}</summary><div>${[2, 4, 10, 5, 6].map((i) => link(i, path, true)).join("")}</div></details>
    </nav>
    <div class="nav-actions">${controls(state.locale, path, state.trialRef ? "?ref=" + encodeURIComponent(state.trialRef) : "")}
      ${path === "/entrar" ? "" : `<a class="${joining ? "button primary compact" : "login"}" href="/entrar">${tr("Iniciar sesión", "Sign in")}</a>`}
      ${joining ? "" : startLink(state, "compact")}
    </div>
    <details class="nav-mobile"><summary aria-label="${tr("Menú de navegación", "Navigation menu")}">${icon("menu")}${icon("close")}</summary>
      <nav aria-label="${tr("Navegación móvil", "Mobile navigation")}">${[0, 1, 2, 3, 4, 10, 5, 6].map((i) => link(i, path)).join("")}<a href="/entrar">${tr("Iniciar sesión", "Sign in")} ${icon("up")}</a>
      ${joining || !state.signupOpen ? "" : `<a class="mobile-start" href="${signupUrl(state)}">${tr("Empezar gratis", "Get started free")}${icon("next")}</a>`}</nav>
    </details>
  </div></header>`;
}
export function footer(tr: Translate) {
  const link = navigation(tr);
  return `<footer class="end"><div class="wrap">
  <div class="footer-links">
    <div class="imprint"><a href="/" aria-label="${tr("Essoria, inicio", "Essoria home")}">${logo()}</a><p>${tr("Un producto de KaizenTrick.", "A KaizenTrick product.")}</p>
      <p>${Object.entries(socialProfiles)
        .map(
          ([name, url]) =>
            `<a class="text-link" rel="me noreferrer" href="${url}">${name}</a>`,
        )
        .join(" &nbsp; ")}</p>
    </div>
    ${[
      [0, 1, 2, 3],
      [4, 10, 6, 7],
      [5, 8, 9],
    ]
      .map(
        (indices, i) =>
          `<nav aria-label="${[tr("Producto", "Product"), tr("Ayuda", "Help"), tr("Confianza", "Trust")][i]}"><strong>${["Essoria", tr("Recursos", "Resources"), tr("Confianza", "Trust")][i]}</strong>${indices.map((j) => link(j)).join("")}</nav>`,
      )
      .join("")}
  </div>
  <div class="footnote"><span>© ${new Date().getFullYear()} Essoria</span></div>
</div></footer>`;
}

// Routes are drawn in the same coordinate space as the tiles. The short
// highlights travel along the paths, while each brand retains its original art.
const satellites = [
  ["wa", "whatsapp", "M96 118v38q0 15 13 23l120 69"],
  ["ig", "instagram", "M54 260l132 76"],
  ["fb", "facebook", "M96 402l130-75"],
  ["gpt", "marks/openai", "M356 64v39q0 14-13 22l-78 45"],
  ["muse", "muse", "M478 95l-147 85"],
  ["grok", "marks/grok", "M576 178l-50 29q-14 8-28 0l-41-24q-13-7-26 0l-66 38"],
  ["cl", "claude", "M485 260l-71-41q-13-8-26 0l-66 38"],
  [
    "codex",
    "codex-color",
    "M576 342l-50-29q-14-8-28 0l-41 24q-13 7-26 0l-66-38",
  ],
  ["gm", "gemini", "M478 425l-121-70"],
  ["cursor", "marks/cursor", "M356 456v-36q0-14-13-22l-62-36"],
];
export const art = (
  tr: Translate,
) => `<div class="art" role="img" aria-label="${tr("Essoria conecta ChatGPT de OpenAI, Muse, Grok, Claude, Codex, Gemini CLI y Cursor con WhatsApp por QR. Instagram profesional y Messenger para páginas de Facebook requieren solicitud.", "Essoria connects ChatGPT by OpenAI, Muse, Grok, Claude, Codex, Gemini CLI and Cursor to WhatsApp via QR code. Professional Instagram accounts and Facebook Page Messenger are available by request.")}">
    <div class="aura"></div><div class="matrix"></div>
    <svg class="traces" viewBox="0 0 640 520" fill="none" stroke-linecap="round" stroke-linejoin="round">
      <g class="etch"><path d="M2 240l97 56q10 6 20 0l75-43M25 253l63 36m80-31 38-22m-67-169 170 99M385 17l-74 43q-16 9 0 18l69 40M403 399l98 56q12 7 24 0l104-61m-98-93 95-55M53 431l94-55m39 9 116 67q20 12 0 24l-42 24m236-273 90-52v-40M520 278l102-58"/><path d="M132 407l66 38m137 31 61-35m77-13 44 25m-5-231 47-27M143 185l70 40M76 182v25q0 15 14 23l74 43"/></g>
      <g class="vias">${[
        [99, 296],
        [311, 60],
        [501, 455],
        [531, 301],
        [147, 376],
        [260, 500],
        [586, 135],
        [213, 225],
        [198, 445],
        [559, 195],
      ]
        .map(([x, y]) => `<circle cx="${x}" cy="${y}" r="3.5"/>`)
        .join("")}</g>
      ${satellites.map(([, , d]) => `<path class="wire" d="${d}"/>`).join("")}
      ${satellites.map(([, , d], i) => `<path class="signal s${i % 4}" d="${d}" pathLength="100"/>`).join("")}
    </svg>
    <div class="core-shadow"></div>
    <div class="core"><img width="1280" height="1203" fetchpriority="high" src="/assets/art/essoria-3d.webp" alt=""></div>
    ${satellites
      .map(
        ([name, source]) =>
          `<div class="satellite ${name}"><div class="tile"><img width="72" height="72" src="${platforms}/${source}.svg" alt=""></div></div>`,
      )
      .join("")}
  </div>`;

const agents = [
  ["openai", "marks/openai", "ChatGPT"],
  ["claude", "claude", "Claude"],
  ["codex", "codex-color", "Codex"],
  ["grok", "marks/grok", "Grok"],
  ["muse", "muse", "Muse"],
  ["gemini", "gemini", "Gemini CLI"],
  ["cursor", "marks/cursor", "Cursor"],
];
export const clients = (
  tr: Translate,
) => `<section class="clients wrap" aria-labelledby="clients-title">
  <h2 id="clients-title">${tr("Conecta las herramientas que ya usas", "Connect the tools you already use")}</h2>
  <div class="agent-logos">${agents.map(([id, src, label]) => `<a href="/agentes#cliente-${id}" class="agent-${id}" aria-label="${tr("Conectar", "Connect")} ${label}"><img width="36" height="36" alt="" src="${platforms}/${src}.svg">${id === "grok" || id === "claude" ? `<img class="word" alt="${label}" src="${platforms}/marks/${id}-text.svg">` : label}</a>`).join("")}</div>
</section>`;

function guide(tr: Translate) {
  const steps = [
    [
      tr("Vincula WhatsApp", "Link WhatsApp"),
      tr(
        "Escanea el código QR de Essoria desde Dispositivos vinculados. Sigue usando WhatsApp en tu teléfono.",
        "In WhatsApp, open Linked devices and scan the QR code in Essoria. Keep using WhatsApp on your phone.",
      ),
    ],
    [
      tr("Conecta a tu agente", "Connect your agent"),
      tr(
        "Añade Essoria en tu cliente MCP. Elige qué números podrá consultar y desde cuáles podrá responder.",
        "Add Essoria to your MCP client. Choose which numbers your agent can read from and which it can send from.",
      ),
    ],
    [
      tr("Haz tu primera consulta", "Ask your first question"),
      tr(
        "Pídele un resumen de los mensajes sincronizados. Puedes revocar el acceso de cada agente desde tu cuenta.",
        "Ask for a summary of your synced messages. You can revoke an agent’s access at any time.",
      ),
    ],
  ];
  return `<section class="setup" id="como-funciona" aria-labelledby="setup-heading">
  <div class="wrap section setup-grid"><div class="setup-copy">
    <p class="eyebrow">${tr("Cómo funciona", "How it works")}</p><h2 id="setup-heading">${tr("De tu teléfono", "From your phone")}<br>${tr("a tu agente.", "to your agent.")}</h2>
    <a class="text-link" href="/docs">${tr("Guía paso a paso", "Step-by-step guide")} ${icon("next")}</a>
  </div><ol class="steps">${steps.map(([title, text], i) => `<li data-enter><span>0${i + 1}</span><div><h3>${title}</h3><p>${text}</p></div></li>`).join("")}</ol></div></section>`;
}
export function pricing(state: Availability, calculator = false) {
  const tr = translator(state.locale);
  if (state.messagePricing) {
    const gift = welcomeOffer(state);
    return `<section class="plan message-pricing" aria-labelledby="plan-name">
      <div><div class="plan-label"><img alt="" width="25" height="25" src="${brand}/mark-dark.svg"><h2 id="plan-name">${gift ? tr("Tu invitación", "Your invitation") : tr("Plan gratis", "Free plan")}</h2></div>
        <p class="amount"><strong>${gift ? welcomeAmount : monthlyFree}</strong> ${gift ? tr("créditos gratis", "free credits") : tr("envíos al mes", "sends per month")}</p>
        <p>${gift ? tr("Sin caducidad · Sin tarjeta", "No expiration · No card required") : tr("Una cuenta por canal, según disponibilidad.", "One account per channel, subject to availability.")}</p>
        ${startLink(state)}
      </div>
      <div class="plan-list">
        <h3>${state.paidPlan ? tr("Recargas sin vencimiento", "Top-ups never expire") : tr("Recargas previstas", "Planned top-ups")}</h3>
        <ul>${packs.map((p) => `<li>${p.messages.toLocaleString(tr("es-MX", "en-US"))} ${tr("envíos", "sends")} <strong class="pack-price">${money(p.cents)}</strong></li>`).join("")}</ul>
        <p>${tr("Pago único. Comparte el saldo entre tus cuentas.", "One-time payment. Share your balance across accounts.")}</p>
      </div>
    </section>`;
  }
  return `<section class="plan" aria-labelledby="plan-name">
    <div><div class="plan-label"><img alt="" width="25" height="25" src="${brand}/mark-dark.svg"><h2 id="plan-name">Essoria Inicio</h2></div>
    <p class="amount"><strong>$${plan.price / 100}</strong> ${tr("USD / mes", "USD / month")}</p>
    <p>${tr("Primera instancia. Cada adicional cuesta", "First instance. Each additional instance costs")} ${money(plan.extraPrice)} ${tr("al mes.", "per month.")}</p>
    ${state.paidPlan ? "" : `<p>${tr("Precio propuesto", "Proposed price")}</p>`}
    ${startLink(state)}</div>
    <div class="plan-list">
      <ul>${[tr("Un WhatsApp por QR en cada instancia", "One WhatsApp number per QR instance"), tr("Envíos por QR sin tope mensual", "No monthly limit on QR sends"), tr("Hasta 5 conexiones de agente por empresa", "Up to 5 agent connections per business"), tr("Una sola suscripción para todos tus números", "One subscription for all your numbers")].map((s) => `<li>${icon("check")}${s}</li>`).join("")}</ul>
      <p>${tr("Servicio de IA por separado.", "Your AI provider bills you separately.")} <a href="/terminos#envios">${tr("Condiciones de envío", "Sending terms")}</a></p>
      ${
        calculator
          ? `<div class="plan-calculator" data-base="${plan.price}" data-extra="${plan.extraPrice}">
        <label for="pricing-qty">${tr("Instancias", "Instances")}</label>
        <div class="plan-stepper">
          <button type="button" aria-label="${tr("Quitar una instancia", "Remove one instance")}" data-delta="-1">−</button>
          <input id="pricing-qty" inputmode="numeric" type="number" min="1" max="${maxQuantity}" value="5" step="1">
          <button type="button" aria-label="${tr("Sumar una instancia", "Add one instance")}" data-delta="1">+</button>
        </div>
        <output for="pricing-qty" id="estimate" aria-live="polite">${amountLabel(5)} ${tr("al mes", "per month")}</output>
      </div>`
          : ""
      }
    </div>
  </section>`;
}
const faq = (
  tr: Translate,
) => `<section id="preguntas" class="faq wrap section" aria-labelledby="faq-heading">
  <div><p class="eyebrow">${tr("Preguntas frecuentes", "Frequently asked questions")}</p><h2 id="faq-heading">${tr("Antes de empezar.", "Before you start.")}</h2>
  <a class="text-link" href="/contacto">${tr("Hablar con el equipo", "Talk to our team")} ${icon("next")}</a></div>
  <div class="faqs">${[
    [
      tr("Puedo usar mi número de WhatsApp?", "Can I use my WhatsApp number?"),
      tr(
        "Sí. Escanea el QR desde Dispositivos vinculados. La conexión usa WhatsApp Web mediante Baileys, un método no oficial que puede requerir volver a vincular el teléfono.",
        "Yes. Scan the QR code from Linked devices. Essoria uses WhatsApp Web through Baileys, an unofficial client. You may need to link your phone again.",
      ),
    ],
    [
      tr("Qué agentes puedo conectar?", "Which agents can I connect?"),
      `${tr("Puedes usar Muse, Grok, ChatGPT, Claude, Codex, Gemini CLI, Cursor y otros clientes compatibles con MCP y OAuth.", "You can use Muse, Grok, ChatGPT, Claude, Codex, Gemini CLI, Cursor and other clients that support MCP and OAuth.")} <a href="/agentes">${tr("Ver instrucciones", "View setup instructions")}</a>.`,
    ],
    [
      tr("Mi agente puede enviar mensajes?", "Can my agent send messages?"),
      `${tr("Solo si lo autorizas. El acceso empieza en solo lectura y puedes revocarlo desde tu cuenta.", "Only with your permission. Access starts as read-only. You can revoke it from your account.")} <a href="/seguridad">${tr("Ver permisos", "View permissions")}</a>.`,
    ],
    [
      tr(
        "Qué parte del historial puedo consultar?",
        "How much of my chat history can I see?",
      ),
      `${tr("Tu agente ve los mensajes que WhatsApp sincroniza con Essoria. Pueden faltar mensajes antiguos.", "Your agent can see the messages WhatsApp syncs with Essoria. Some older messages may be missing.")} <a href="/guias/buscar-mensajes-whatsapp">${tr("Buscar mensajes y archivos", "Search messages and files")}</a>.`,
    ],
    [
      tr(
        "Cómo conecto Instagram o Facebook?",
        "How do I connect Instagram or Facebook?",
      ),
      tr(
        "En Conexiones puedes vincular Instagram profesional y Messenger de tu página de Facebook cuando estén habilitados en tu cuenta.",
        "In Connections, you can request access and link a professional Instagram account or Messenger for your Facebook Page once enabled.",
      ),
    ],
  ]
    .map(
      ([title, text]) =>
        `<details><summary>${title}${icon("down")}</summary><p>${text}</p></details>`,
    )
    .join("")}</div></section>`;

export function home(state: Availability, chatPreview: string) {
  const tr = translator(state.locale);
  return `<section class="hero" aria-labelledby="headline">
    <div class="wrap hero-layout">
      <div class="hero-copy">
        <a class="pill" href="/integraciones"><img width="17" height="17" src="/assets/platforms/marks/mcp.svg" alt="">${tr("Compatible con MCP", "Works with MCP")} ${icon("right")}</a>
        <h1 id="headline">${tr("Conecta tu IA", "Connect your AI")}<br>${tr("con", "to")} <span>${tr("tus chats.", "your chats.")}</span></h1>
        <p>${tr("Escanea el QR de WhatsApp. Tu agente puede buscar en tus chats, preparar respuestas y enviar mensajes con tu permiso.", "Scan the WhatsApp QR code. Your agent can search your chats, draft replies and send messages with your permission.")}</p>
        <div class="hero-actions">${startLink(state)}<a class="button secondary" href="#demo">${tr("Ver ejemplos", "See examples")}</a></div>
        ${state.signupOpen ? `<small class="trial">${welcomeOffer(state) ? `${welcomeAmount} ${tr("créditos gratis", "free credits")}` : state.messagePricing ? `${monthlyFree} ${tr("envíos gratis cada mes", "free sends every month")}` : `${trialDays(state.trialRef)} ${tr("días de prueba", "days free")}`} ${tr("· Sin tarjeta de crédito", "· No credit card required")}</small>` : ""}
      </div>
      ${art(tr)}
    </div>
  </section>
  ${clients(tr)}
  <section id="demo" class="section demo wrap" aria-labelledby="demo-heading">
    <p class="eyebrow">${tr("En acción", "In action")}</p>
    <h2 id="demo-heading">${tr("Pregúntale a tu IA. Vuelve a lo tuyo.", "Ask your AI. Get back to work.")}</h2>
    <p class="body-copy">${tr("Busca en WhatsApp y prepara respuestas sin salir de ChatGPT.", "Search WhatsApp and draft replies right in ChatGPT.")}</p>
    ${chatPreview}
    <a class="text-link" href="/producto#multimedia">${tr("Ver cómo funciona en el celular", "See how it works on mobile")} ${icon("next")}</a>
  </section>
  ${guide(tr)}
  <div class="wrap home-plan" data-enter>${pricing(state)}<a class="text-link" href="/precios">${tr("Ver detalles del plan", "View plan details")} ${icon("next")}</a></div>
  ${faq(tr)}
  <section class="closing"><div class="wrap" data-enter><h2>${tr("Conecta tus chats.", "Connect your chats.")}</h2>${startLink(state)}</div></section>`;
}
