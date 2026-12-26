import { themeButton } from "./theme.js";
import { amountLabel, money, plan, maxQuantity } from "./plan.js";

// The public website uses only the availability flags supplied by the server.
export type Availability = {
  signupOpen: boolean;
  paidPlan: boolean;
  google?: boolean;
  mail?: boolean;
  diagnostics?: boolean;
  qrAvailable?: () => boolean;
};
export const brand = "/assets/brand/essoria/v2";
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
  play: '<path d="M6.5 4.8a1 1 0 0 1 1.5-.9l12 7.2a1 1 0 0 1 0 1.8L8 20.1a1 1 0 0 1-1.5-.9Z" fill="currentColor" stroke="none"/>',
  pause: '<path d="M8 5v14M16 5v14" stroke-width="3"/>',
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
export const startLink = (state: Availability, extra = "") =>
  `<a class="button primary ${extra}" href="${state.signupOpen ? "/registro" : "/solicitar-acceso"}">${state.signupOpen ? "Empezar gratis" : "Solicitar acceso"}${icon("next")}</a>`;

export const motionToggle = `<button type="button" class="motion-toggle" aria-label="Pausar animación" hidden>${icon("pause")}${icon("play")}</button>`;

const links = [
  ["/producto", "Producto", "stack"],
  ["/integraciones", "Integraciones", "wire"],
  ["/agentes", "Agentes", "chat"],
  ["/precios", "Precios", "list"],
  ["/docs", "Guía de conexión", "guide"],
  ["/seguridad", "Seguridad", "shield"],
  ["/contacto", "Contacto", "chat"],
  ["/estado", "Estado del servicio", "time"],
  ["/privacidad", "Privacidad", "lock"],
  ["/terminos", "Términos", "guide"],
  ["/guias", "Guías de WhatsApp", "list"],
] as const;
function link(index: number, path = "", withIcon = false) {
  const [href, label, glyph] = links[index]!;
  return `<a href="${href}"${path === href ? ' aria-current="page"' : ""}>${withIcon ? icon(glyph) : ""}${label}</a>`;
}
export function header(path: string, state: Availability) {
  const joining = path === "/registro" || path === "/solicitar-acceso";
  return `<header class="topbar"><div class="wrap nav-wrap">
    <a class="brand-link" href="/" aria-label="Essoria, inicio">${logo()}</a>
    <nav class="navigation" aria-label="Principal">
      ${[0, 1, 3].map((i) => link(i, path)).join("")}
      <details class="nav-menu"><summary>Recursos ${icon("down")}</summary><div>${[2, 4, 10, 5, 6].map((i) => link(i, path, true)).join("")}</div></details>
    </nav>
    <div class="nav-actions">${themeButton}
      ${path === "/entrar" ? "" : `<a class="${joining ? "button primary compact" : "login"}" href="/entrar">Iniciar sesión</a>`}
      ${joining ? "" : startLink(state, "compact")}
    </div>
    <details class="nav-mobile"><summary aria-label="Menú de navegación">${icon("menu")}${icon("close")}</summary>
      <nav aria-label="Navegación móvil">${[0, 1, 2, 3, 4, 10, 5, 6].map((i) => link(i, path)).join("")}<a href="/entrar">Iniciar sesión ${icon("up")}</a></nav>
    </details>
  </div></header>`;
}
export const footer = `<footer class="end"><div class="wrap">
  <div class="footer-links">
    <div class="imprint"><a href="/" aria-label="Essoria, inicio">${logo()}</a><p>Un producto de KaizenTrick.</p></div>
    ${[
      [0, 1, 2, 3],
      [4, 10, 6, 7],
      [5, 8, 9],
    ]
      .map(
        (indices, i) =>
          `<nav aria-label="${["Producto", "Ayuda", "Confianza"][i]}"><strong>${["Essoria", "Recursos", "Confianza"][i]}</strong>${indices.map((j) => link(j)).join("")}</nav>`,
      )
      .join("")}
  </div>
  <div class="footnote"><span>© ${new Date().getFullYear()} Essoria</span><p>La conexión QR de WhatsApp utiliza un servicio no oficial. Essoria no está afiliada a WhatsApp ni a Meta.</p></div>
</div></footer>`;

// Routes are drawn in the same coordinate space as the tiles. The short
// highlights travel along the paths, while each brand retains its original art.
const wires = [
  "M103 128v57q0 16 14 24l161 91",
  "M484 87v58q0 14-13 22l-121 71",
  "M559 341l-69-40q-15-9-30 0l-98 58",
  "M110 378l65-37q13-8 26-1l85 48",
];
export const art = `<div class="art" aria-hidden="true">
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
      ${wires.map((d) => `<path class="wire" d="${d}"/>`).join("")}
      ${wires.map((d, i) => `<path class="signal s${i}" d="${d}" pathLength="100"/>`).join("")}
    </svg>
    <div class="core-shadow"></div>
    <div class="core"><img width="1280" height="1203" fetchpriority="high" src="/assets/art/essoria-3d.webp" alt=""></div>
    ${[
      ["wa", "whatsapp"],
      ["gpt", "marks/openai"],
      ["cl", "claude"],
      ["gm", "gemini"],
    ]
      .map(
        ([name, source]) =>
          `<div class="satellite ${name}"><div class="tile"><img width="72" height="72" src="${platforms}/${source}.svg" alt=""></div></div>`,
      )
      .join("")}
  </div>`;

const agents = [
  ["openai", "marks/openai", "ChatGPT"],
  ["claude", "claude", "Claude"],
  ["grok", "marks/grok", "Grok"],
  ["muse", "muse", "Muse"],
];
const clients = `<section class="clients wrap" aria-labelledby="clients-title">
  <h2 id="clients-title">Conecta las herramientas que ya usas</h2>
  <div class="agent-logos">${agents.map(([id, src, label]) => `<a href="/agentes#cliente-${id}" class="agent-${id}" aria-label="Conectar ${label}"><img width="36" height="36" alt="" src="${platforms}/${src}.svg">${id === "grok" || id === "claude" ? `<img class="word" alt="${label}" src="${platforms}/marks/${id}-text.svg">` : label}</a>`).join("")}</div>
</section>`;

const examples = [
  [
    "list",
    "Resumir chats",
    "¿Qué acordamos con Estudio Nube?",
    "El equipo aprobó el diseño de la tienda. Quedan dos fechas importantes.",
    "Jueves, 10:00",
    "Revisar el catálogo con Paula.",
    "Viernes, 16:00",
    "Publicar la nueva colección.",
  ],
  [
    "tasks",
    "Ver pendientes",
    "¿A quién tengo que responder hoy?",
    "Encontré dos conversaciones pendientes sobre pedidos.",
    "Mariana · Pedido 184",
    "Confirmar si puede recogerlo mañana.",
    "Leo · Pedido 203",
    "Compartir la guía de envío.",
  ],
  [
    "draft",
    "Redactar respuestas",
    "Prepara una respuesta para Mariana. Puede pasar mañana de 10 a 6.",
    "Te propongo este mensaje para Mariana.",
    "Borrador",
    "¡Hola, Mariana! Tu pedido está listo. Mañana puedes pasar por él de 10 a 6. ¿A qué hora te viene bien?",
    "",
    "",
  ],
] as const;
const demo = `<section id="demo" class="section demo wrap" aria-labelledby="demo-heading">
  <div class="demo-intro" data-enter>
    <p class="eyebrow">En acción</p>
    <h2 id="demo-heading">Pregúntale a tu IA.<br>Vuelve a lo tuyo.</h2>
    <p class="body-copy">Deja que tu agente encuentre los acuerdos, los pendientes y las respuestas entre tus mensajes de WhatsApp.</p>
    <div class="scenarios" aria-label="Ejemplos de uso" role="group" hidden>${examples.map(([key, name], i) => `<button type="button" aria-pressed="${!i}" data-scenario="${i}" aria-controls="sample">${icon(key)}${name}</button>`).join("")}</div>
  </div>
  <div class="stage" data-enter>
    <div class="conversation">
      <div class="sample-heading"><img src="${brand}/mark-light.svg" width="24" height="24" alt="">Tu agente de IA <span>Demo</span></div>
      <div id="sample" aria-live="polite" aria-atomic="true">
        ${examples
          .map(
            (
              [, , question, answer, a, b, c, d],
              i,
            ) => `<div class="scene"${i ? " hidden" : ""}>
          <p class="question">${question}</p>
          <div class="answer"><div><img src="/assets/platforms/whatsapp.svg" width="17" height="17" alt=""> WhatsApp</div><p>${answer}</p>
          <dl><dt>${a}</dt><dd>${b}</dd>${c ? `<dt>${c}</dt><dd>${d}</dd>` : ""}</dl></div></div>`,
          )
          .join("")}
      </div>
    </div><p>Ejemplo ficticio. No se envían mensajes.</p>
  </div>
</section>`;

const steps = [
  [
    "Vincula WhatsApp",
    "Escanea el código QR de Essoria desde Dispositivos vinculados. Sigue usando WhatsApp en tu teléfono.",
  ],
  [
    "Conecta a tu agente",
    "Añade Essoria en tu cliente MCP. Elige qué números podrá consultar y desde cuáles podrá responder.",
  ],
  [
    "Haz tu primera consulta",
    "Pídele un resumen de los mensajes sincronizados. Puedes revocar el acceso de cada agente desde tu cuenta.",
  ],
];
const guide = `<section class="setup" id="como-funciona" aria-labelledby="setup-heading">
  <div class="wrap section setup-grid"><div class="setup-copy">
    <p class="eyebrow">Cómo funciona</p><h2 id="setup-heading">De tu teléfono<br>a tu agente.</h2>
    <a class="text-link" href="/docs">Guía paso a paso ${icon("next")}</a>
  </div><ol class="steps">${steps.map(([title, text], i) => `<li data-enter><span>0${i + 1}</span><div><h3>${title}</h3><p>${text}</p></div></li>`).join("")}</ol></div></section>`;
export function pricing(state: Availability, calculator = false) {
  return `<section class="plan" aria-labelledby="plan-name">
    <div><div class="plan-label"><img alt="" width="25" height="25" src="${brand}/mark-dark.svg"><h2 id="plan-name">Essoria Inicio</h2></div>
    <p class="amount"><strong>$${plan.price / 100}</strong> USD / mes</p>
    <p>Primera instancia. Cada adicional cuesta ${money(plan.extraPrice)} al mes.</p>
    ${state.paidPlan ? "" : "<p>Precio propuesto. Aún no se realizan cobros.</p>"}
    ${startLink(state)}</div>
    <div class="plan-list">
      <ul>${["Un WhatsApp por QR en cada instancia", "Envíos por QR sin tope mensual", "Hasta 5 conexiones de agente por empresa", "Una sola suscripción para todos tus números"].map((s) => `<li>${icon("check")}${s}</li>`).join("")}</ul>
      <p>Por número, deja ${plan.qrIntervalSeconds} segundos entre envíos y hasta ${plan.qrHourlyRequests} por hora. No se permiten campañas masivas. Tu agente de IA se paga por separado.${calculator && state.qrAvailable ? " Confirmamos la disponibilidad antes de abrir el pago." : ""}</p>
      ${
        calculator
          ? `<div class="plan-calculator" data-base="${plan.price}" data-extra="${plan.extraPrice}">
        <label for="pricing-qty">Instancias</label>
        <div class="plan-stepper">
          <button type="button" aria-label="Quitar una instancia" data-delta="-1">−</button>
          <input id="pricing-qty" inputmode="numeric" type="number" min="1" max="${maxQuantity}" value="5" step="1">
          <button type="button" aria-label="Sumar una instancia" data-delta="1">+</button>
        </div>
        <output for="pricing-qty" id="estimate" aria-live="polite">${amountLabel(5)} al mes</output>
      </div>`
          : ""
      }
    </div>
  </section>`;
}
export const faq = `<section id="preguntas" class="faq wrap section" aria-labelledby="faq-heading">
  <div><p class="eyebrow">Preguntas frecuentes</p><h2 id="faq-heading">Antes de empezar.</h2>
  <a class="text-link" href="/contacto">Hablar con el equipo ${icon("next")}</a></div>
  <div class="faqs">${[
    [
      "¿Tengo que cambiar de número?",
      "Puedes usar el que ya tienes. Escanea el QR desde tu teléfono con el código abierto en otra pantalla. La vinculación usa WhatsApp Web mediante Baileys, un método no oficial que puede requerir que vuelvas a vincularte.",
    ],
    [
      "¿Qué agentes puedo conectar?",
      'Necesitas un cliente compatible con MCP y OAuth. Consulta las <a href="/agentes">guías de ChatGPT, Claude, Grok y Muse</a>. La disponibilidad de conectores depende de tu cliente y de tu plan.',
    ],
    [
      "¿Mi agente puede enviar mensajes?",
      'Solo si lo autorizas. El acceso empieza en solo lectura. Si el agente solicita enviar mensajes, puedes activar ese permiso al conectarlo. Puedes revocar la conexión desde tu cuenta. <a href="/seguridad">Ver permisos</a>.',
    ],
    [
      "¿Se puede consultar todo el historial?",
      'Tu agente puede consultar los mensajes que WhatsApp sincroniza con Essoria. Es posible que falten mensajes antiguos del teléfono. <a href="/guias/buscar-mensajes-whatsapp">Aprende a localizar mensajes y archivos</a>.',
    ],
    [
      "¿Y si también uso Instagram o Facebook?",
      '<span class="future"><img alt="" width="23" height="23" src="/assets/platforms/instagram.svg"><img alt="" width="23" height="23" src="/assets/platforms/facebook.svg"></span> Messenger e Instagram profesional están en prueba privada. La apertura al público depende de la aprobación de Meta. <a href="/integraciones">Ver integraciones</a>.',
    ],
  ]
    .map(
      ([title, text]) =>
        `<details><summary>${title}${icon("down")}</summary><p>${text}</p></details>`,
    )
    .join("")}</div></section>`;

export function home(state: Availability) {
  return `<section class="hero" aria-labelledby="headline">
    <div class="wrap hero-layout">
      <div class="hero-copy">
        <a class="pill" href="/integraciones"><img width="17" height="17" src="/assets/platforms/marks/mcp.svg" alt="">Compatible con MCP ${icon("right")}</a>
        <h1 id="headline">Conecta tu IA<br>con <span>WhatsApp.</span></h1>
        <p>Resume conversaciones, encuentra pendientes y responde mensajes desde el agente de IA que ya usas.</p>
        <div class="hero-actions">${startLink(state)}<a class="button secondary" href="#demo">${icon("play")} Ver demo</a></div>
        ${state.signupOpen ? '<small class="trial">7 días de prueba · Sin tarjeta de crédito</small>' : ""}
      </div>
      ${art}
      ${motionToggle}
    </div>
  </section>
  ${clients}${demo}${guide}
  <div class="wrap home-plan" data-enter>${pricing(state)}<a class="text-link" href="/precios">Ver detalles del plan ${icon("next")}</a></div>
  ${faq}
  <section class="closing"><div class="wrap" data-enter><h2>Lleva WhatsApp a tu IA.</h2>${startLink(state)}</div></section>`;
}
