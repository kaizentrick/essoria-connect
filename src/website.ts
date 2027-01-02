import { setupStopPage } from "./setup-mail.js";
import {
  translator,
  pagePath,
  sourcePath,
  type Locale,
  type Translate,
} from "./locale.js";
import { documentLocale } from "./identity.js";
import { controls, themeHead } from "./theme.js";
import { productDemo } from "./product.js";
import { guidePages } from "./guides.js";
import {
  amountLabel,
  invitations,
  socialSources,
  welcomeAmount,
  isTrialPartner,
  money,
  plan,
  referralDays,
  trialDays,
  monthlyFree,
  packs,
} from "./plan.js";
import { privacyPages } from "./privacy.js";
import {
  signInPages,
  type LoginPage,
  isSignIn,
  signInBody,
} from "./sign-in.js";
import {
  art,
  brand,
  footer,
  header,
  home,
  icon,
  logo,
  pricing,
  signupUrl,
  socialProfiles,
  startLink,
  welcomeOffer,
  type Availability,
} from "./home.js";
import {
  workspaceBody,
  workspaceHeader,
  workspaceFooter,
  sectionName,
} from "./workspace.js";
import express from "express";
import { fileURLToPath } from "node:url";
import type { Config } from "./config.js";
const socialCard = (lang: Locale) =>
  brand + (lang === "en" ? "/social-card-en.png?v=1" : "/social-card.png?v=2");
function publicVisit(
  state: Availability,
  ref: unknown,
  via?: unknown,
): Availability {
  if (via !== undefined) {
    if (
      ref !== undefined ||
      typeof via !== "string" ||
      !socialSources.includes(via)
    )
      return state;
    ref = "essoria-" + via;
  }
  return state.signupOpen && isTrialPartner(ref, state)
    ? { ...state, trialRef: ref }
    : state;
}

function profileBody(state: Availability) {
  const tr = translator(state.locale);
  const profileLinks = [
    [
      "/producto",
      tr("Ver Essoria en acción", "See Essoria in action"),
      "stack",
    ],
    ["/agentes", tr("Conectar mi agente", "Connect my agent"), "wire"],
    ["/contacto", tr("Hablar con el equipo", "Talk to our team"), "chat"],
  ] as const;
  const offer = welcomeOffer(state)
    ? `${welcomeAmount} ${tr("créditos gratis", "free credits")}<small>${tr("Sin caducidad · Sin tarjeta", "No expiration · No card required")}</small>`
    : `${state.messagePricing ? `${monthlyFree} ${tr("envíos gratis al mes", "free sends per month")}` : `${tr("Probar", "Try")} ${trialDays(state.trialRef)} ${tr("días gratis", "days free")}`}<small>${tr("Sin tarjeta · Cuentas nuevas", "No card required · New accounts")}</small>`;
  const via = state.trialRef
    ? "?via=" + state.trialRef.slice("essoria-".length)
    : "";
  return `<div class="profile-links">
    <div class="profile-head"><h1>${logo()}</h1>${controls(state.locale, "/linktree", via)}</div>
    ${art(tr)}
    <p>${tr("Conecta tu IA con", "Connect your AI to")} <strong>${tr("tus chats.", "your chats.")}</strong></p>
    <nav aria-label="${tr("Enlaces de Essoria", "Essoria links")}">
      <a class="profile-trial" href="${signupUrl(state)}">${icon("agent")}
        <span>${state.signupOpen ? offer : tr("Solicitar acceso a Essoria", "Request access to Essoria")}</span>${icon("next")}
      </a>
      ${profileLinks
        .map(
          ([path, label, symbol]) =>
            `<a href="${path}${via}">${icon(symbol)}<span>${label}</span>${icon("right")}</a>`,
        )
        .join("")}
    </nav>
    <div class="profile-social">${Object.entries(socialProfiles)
      .map(
        ([label, url]) =>
          `<a href="${url}" rel="me noreferrer">${label} ${icon("up")}</a>`,
      )
      .join("")}</div>
  </div>`;
}
const guideList = (tr: Translate) =>
  `<div class="agent-guides">${[
    [
      "codex",
      "codex-color.svg",
      "Codex",
      tr(
        "Ejecuta este comando en la terminal. Si ya agregaste Essoria, usa codex mcp login essoria para renovar los permisos. Abre el enlace, elige los canales y después inicia un chat nuevo.",
        "Run this command in your terminal. If you’ve already added Essoria, run codex mcp login essoria to renew access. Open the link, choose your channels and start a new chat.",
      ),
      "codex mcp add essoria --url https://essoria.app/mcp",
      tr("Copiar comando", "Copy command"),
    ],
    [
      "muse",
      "muse.svg",
      "Muse",
      tr(
        "Envía este mensaje a Muse. Abre el enlace que te responda e inicia sesión en Essoria.",
        "Send this message to Muse. Open the link in the reply and sign in to Essoria.",
      ),
      tr(
        "Conecta Essoria como servidor MCP en https://essoria.app/mcp y envíame el enlace OAuth para elegir mis canales y permisos de mensajería.",
        "Connect Essoria as an MCP server at https://essoria.app/mcp and send me the OAuth link so I can choose my channels and messaging permissions.",
      ),
      tr("Copiar mensaje", "Copy message"),
    ],
    [
      "openai",
      "openai.svg",
      "Dot / ChatGPT",
      tr(
        "En Plugins, añade un servidor MCP con esta URL. Abre la conexión e inicia sesión.",
        "In Plugins, add an MCP server using this URL. Open the connection and sign in.",
      ),
      "https://essoria.app/mcp",
    ],
    [
      "claude",
      "claude.svg",
      "Claude / Duet",
      tr(
        "En los conectores de Claude, añade un conector personalizado con esta URL. Si pide identificar al cliente OAuth, elige el registro automático. Pulsa Conectar.",
        "In Claude’s Connectors, add a custom connector with this URL. If prompted for OAuth client details, choose automatic registration. Select Connect.",
      ),
      "https://essoria.app/mcp",
    ],
    [
      "grok",
      "grok.png",
      "Grok",
      tr(
        "En Conectores, añade un servidor MCP personalizado con esta URL, elige OAuth y pulsa Conectar.",
        "In Connectors, add a custom MCP server with this URL, choose OAuth and select Connect.",
      ),
      "https://essoria.app/mcp",
    ],
    [
      "gemini",
      "gemini.svg",
      "Gemini CLI",
      tr(
        "Ejecuta el comando en tu proyecto. Abre Gemini CLI y escribe /mcp auth essoria para autorizar la conexión en el navegador.",
        "Run the command in your project. Open Gemini CLI and type /mcp auth essoria to authorize the connection in your browser.",
      ),
      "gemini mcp add --transport http essoria https://essoria.app/mcp",
      tr("Copiar comando", "Copy command"),
    ],
    [
      "cursor",
      "marks/cursor.svg",
      "Cursor",
      tr(
        "Usa esta configuración en .cursor/mcp.json. Si ya tienes otros servidores, añade solo la entrada essoria dentro de mcpServers. Conecta el servidor en Cursor e inicia sesión en Essoria.",
        "Use this configuration in .cursor/mcp.json. If you already have servers, add just the essoria entry under mcpServers. Connect the server in Cursor and sign in to Essoria.",
      ),
      '{"mcpServers":{"essoria":{"url":"https://essoria.app/mcp"}}}',
      tr("Copiar configuración", "Copy configuration"),
    ],
  ]
    .map(
      ([id, image, name, help, value, action = tr("Copiar URL", "Copy URL")]) =>
        `<details id="cliente-${id}">
        <summary><img class="agent-logo" src="/assets/platforms/${image}" width="32" height="32" alt="">${name}</summary>
        <p>${help}</p>
        <div class="guide-copy"><p class="guide-value">${value}</p><button type="button" class="secondary" data-guide-copy aria-live="polite">${action}</button></div>
      </details>`,
    )
    .join("")}</div>`;
function publicPages(state: Availability) {
  const tr = translator(state.locale);
  const { privacy, deletion, metaAgentAccess, metaHistoryAccess } =
    privacyPages(tr, state.setupHelp);
  const { chatPreview, product } = productDemo(tr);
  const pages: Record<
    string,
    {
      title: string;
      description: string;
      body: string | ((state: Availability) => string);
      updated?: string;
    }
  > = {
    ...guidePages(state),
    "/": {
      title: tr(
        "Conecta WhatsApp con tu agente de IA por MCP",
        "Connect WhatsApp to your AI agent with MCP",
      ),
      updated: "2026-12-30",
      description: tr(
        "Busca en WhatsApp con Muse, Grok, ChatGPT, Claude, Codex, Cursor o Gemini CLI. Conexión por QR no oficial. Instagram y Messenger por solicitud.",
        "Search WhatsApp with Muse, Grok, ChatGPT, Claude, Codex, Cursor or Gemini CLI. QR linking is unofficial. Instagram and Messenger access is by request.",
      ),
      body: home(state, chatPreview),
    },
    "/producto": {
      title: tr(
        "Cómo usar WhatsApp con tu agente de IA",
        "How to use WhatsApp with your AI agent",
      ),
      updated: "2027-01-02",
      description: tr(
        "Usa WhatsApp con Muse, Grok, ChatGPT, Claude, Codex, Cursor o Gemini CLI. Prueba la demo con mensajes, fotos y notas de voz.",
        "Use WhatsApp with Muse, Grok, ChatGPT, Claude, Codex, Cursor or Gemini CLI. Try the demo with messages, photos and voice notes.",
      ),
      body: product,
    },
    "/integraciones": {
      title: tr(
        "WhatsApp, Instagram y Messenger para tu agente de IA",
        "WhatsApp, Instagram and Messenger for your AI agent",
      ),
      updated: "2026-12-30",
      description: tr(
        "Conecta tu agente con WhatsApp por QR. Consulta los canales de Instagram, Messenger de Facebook y WhatsApp Business Platform.",
        "Link WhatsApp to your agent via QR. Explore professional Instagram, Facebook Page Messenger and WhatsApp Business Platform connections.",
      ),
      body: `<div class="document-opening"><p class="eyebrow">${tr("Integraciones", "Integrations")}</p><h1>${tr("Tus herramientas, conectadas.", "Your tools, connected.")}</h1><p class="lead">${tr("Elige los canales que quieres consultar desde tu agente de IA.", "Choose which channels your AI agent can access.")}</p></div>
      <div class="catalog">${[
        [
          "whatsapp",
          "WhatsApp",
          state.signupOpen
            ? tr("Disponible", "Available")
            : tr("Acceso privado", "Private access"),
          tr(
            "Vincula tu teléfono por QR. Consulta chats y grupos, envía texto y archivos, y revisa recibos.",
            "Scan a QR code to link your phone. Browse chats and groups, send text and files, and check receipts.",
          ),
          "/docs",
          tr("Vincular WhatsApp", "Link WhatsApp"),
        ],
        [
          "marks/mcp",
          tr("Agentes por MCP", "Agents via MCP"),
          tr("Disponible", "Available"),
          tr(
            "Conecta un cliente compatible por HTTP con OAuth o utiliza el puente local para stdio.",
            "Connect a compatible client over HTTP with OAuth, or use the local bridge for stdio.",
          ),
          "/agentes",
          tr("Elegir agente", "Choose an agent"),
        ],
        [
          "instagram",
          "Instagram",
          tr("Por solicitud", "By request"),
          tr(
            "Consulta y responde los mensajes de tu cuenta profesional vinculada a una página de Facebook.",
            "Read and reply to messages from your professional account linked to a Facebook Page.",
          ),
        ],
        [
          "facebook",
          "Messenger",
          tr("Por solicitud", "By request"),
          tr(
            "Recibe y responde mensajes de tu página de Facebook.",
            "Receive and reply to messages from your Facebook Page.",
          ),
        ],
        [
          "whatsapp",
          "WhatsApp Business Platform",
          tr("Por solicitud", "By request"),
          tr(
            "Conecta tu cuenta empresarial mediante la API oficial para atender consultas y gestionar plantillas.",
            "Connect your business account through the official API to handle inquiries and manage templates.",
          ),
        ],
      ]
        .map(
          ([src, name, status, copy, href, action]) =>
            `<section data-enter><div><img width="37" height="37" alt="" src="/assets/platforms/${src}.svg"><span>${status}</span></div><h2>${name}</h2><p>${copy}</p>${href ? `<a class="text-link" href="${href}">${action} ${icon("next")}</a>` : ""}</section>`,
        )
        .join("")}</div>
      <article class="reading-copy"><h2>${tr("¿Qué es MCP?", "What is MCP?")}</h2><p>${tr("Model Context Protocol es un estándar que permite a un agente consultar herramientas y datos externos. Essoria lo usa para que tu agente pueda consultar los canales que le autorices y responder desde ellos cuando lo permitas.", "Model Context Protocol is a standard that lets agents use external tools and data. Essoria uses it to give your agent access to the channels you choose. You decide whether it can reply.")}</p><h2>Code Mode · Experimental</h2><p>${tr("Los clientes compatibles pueden buscar operaciones y combinarlas en una ejecución aislada. Se aplican los mismos permisos de tu cuenta.", "Compatible clients can find operations and run them together in an isolated environment. Your account permissions still apply.")}</p><h2>${tr("Vinculación por QR", "Linking with a QR code")}</h2><p>${tr("Puedes seguir usando WhatsApp en tu teléfono. Esta conexión no es una integración oficial de Meta ni ofrece la coexistencia oficial de WhatsApp Business Platform.", "You can keep using WhatsApp on your phone. QR linking is unofficial and does not provide WhatsApp Business Platform’s official coexistence feature.")} <a href="/guias/whatsapp-qr-o-api">${tr("Compara los requisitos y riesgos de cada opción", "Compare requirements and risks")}</a>.</p><a href="/seguridad">${tr("Consultar permisos", "Review permissions")} ${icon("next")}</a></article>`,
    },
    "/agentes": {
      title: tr(
        "Conecta tu agente por MCP y OAuth",
        "Connect your agent with MCP and OAuth",
      ),
      updated: "2026-12-30",
      description: tr(
        "Configura Essoria en Muse, Grok, ChatGPT, Claude, Codex, Gemini CLI o Cursor por MCP y OAuth. Tú eliges qué canales puede leer tu agente.",
        "Set up Essoria in Muse, Grok, ChatGPT, Claude, Codex, Gemini CLI or Cursor with MCP and OAuth. Choose which channels your agent can read.",
      ),
      body: `<div class="document-opening"><p class="eyebrow">${tr("Agentes", "Agents")}</p><h1>${tr("Elige tu agente.", "Choose your agent.")}</h1><p class="lead">${tr("Necesitas un cliente con MCP remoto y OAuth. La disponibilidad de conectores depende de tu plan y proveedor.", "You need a client that supports remote MCP and OAuth. Connector availability depends on your provider and plan.")}</p></div>${guideList(tr)}<p class="guide-note">${tr("Elige las conexiones que podrá leer el agente. Si también necesita responder, activa el permiso para los canales de Meta o el envío por QR.", "Choose the connections your agent can read. To let it reply, enable replies on Meta channels or sending via QR.")} <a href="/docs">${tr("Guía de conexión", "Setup guide")}</a> · <a href="/guias">${tr("Ejemplos por agente", "Examples by agent")}</a></p>`,
    },
    "/precios": state.messagePricing
      ? {
          title: tr("Precios por mensaje", "Per-message pricing"),
          updated: "2026-12-31",
          description: `${welcomeOffer(state) ? `${welcomeAmount} ${tr("créditos gratis con tu invitación", "free credits with your invitation")}` : `${monthlyFree} ${tr("envíos gratis al mes", "free sends per month")}`} ${tr("o recargas desde", "or top up from")} ${money(packs[0].cents)} ${tr("por", "for")} ${packs[0].messages} ${tr("mensajes. Comparte tu saldo entre cuentas.", "messages. Share your balance across accounts.")}`,
          body: `<div class="document-opening"><h1>${tr("Precios por mensaje", "Per-message pricing")}</h1><p class="lead">${tr("Recibir, consultar y buscar mensajes es gratis.", "Receiving, reading and searching messages is free.")}</p></div>
      ${pricing(state, true)}
      <div class="faqs price-questions">
        <details><summary>${tr("¿Qué se descuenta?", "What counts as a send?")} ${icon("down")}</summary>
          <p>${tr("Un envío por cada mensaje que el canal acepta, lo envíes tú o tu agente. Recibir, consultar y reintentar la misma operación es gratis.", "Each outgoing message the channel accepts counts once, whether you or your agent sent it. Receiving, reading and retrying the same operation are free.")}</p></details>
        <details><summary>${tr("¿Qué incluye el plan gratis?", "What’s included in the free plan?")} ${icon("down")}</summary>
          <p>${tr("Un WhatsApp por QR o Cloud, un Instagram profesional y una página de Facebook. Comparten", "One WhatsApp number via QR or Cloud, one professional Instagram account and one Facebook Page. They share")} ${monthlyFree} ${tr("envíos. Se renuevan el día 1 a las 00:00 UTC y no se acumulan. Los canales oficiales requieren autorización.", "sends per month. The allowance resets on the first of each month at 00:00 UTC. Unused sends don’t roll over. Official channels require authorization.")}</p></details>
        <details><summary>${tr("¿Caducan las recargas?", "Do top-ups expire?")} ${icon("down")}</summary>
          <p>${tr("No. Las recargas se suman y el saldo no vence. Al recargar o activar una invitación pasas a prepago y dejas de recibir los", "No. Top-ups add to your balance and never expire. When you top up or redeem an invitation, you switch to prepaid and stop receiving the")} ${monthlyFree} ${tr("envíos gratuitos. Puedes", "free monthly sends. You can")} <a href="/guias/dos-numeros-whatsapp">${tr("conectar más cuentas", "connect more accounts")}</a> ${tr("sin pagar por número, según disponibilidad.", "at no extra cost per number, subject to availability.")}</p></details>
        <details><summary>${tr("¿Qué pasa si se agota mi saldo?", "What happens when I run out of credits?")} ${icon("down")}</summary>
          <p>${tr("Te avisamos por correo cuando te queden 100 envíos y de nuevo al llegar a 50. Cuando se agoten, tienes 15 días para recargar. Puedes recibir y consultar mensajes. Te avisamos al llegar a cero y 72 horas antes del cambio.", "We’ll email you when you have 100 sends left and again at 50. Once your balance runs out, you have 15 days to top up. You can still receive and read messages. We’ll notify you at zero and 72 hours before the plan changes.")}</p>
          <p>${tr("Si no recargas, vuelves al plan gratis. En", "If you don’t top up, you’ll return to the free plan. In")} <a href="/app/cuenta#facturacion">${tr("Mi cuenta", "My account")}</a> ${tr("elige una conexión por canal. Las demás se desconectan. El historial guardado sigue disponible durante el plazo de cada canal. Los", "choose one connection per channel. We’ll disconnect the rest. Saved history remains available for each channel’s retention period. Your")} ${monthlyFree} ${tr("envíos comienzan el primer día del mes siguiente.", "free sends start on the first day of the following month.")}</p></details>
        <details><summary>${tr("¿Hay otros límites o costos?", "Are there other limits or costs?")} ${icon("down")}</summary>
          <p>${tr("Por QR puedes enviar hasta", "With QR, you can send up to")} ${plan.qrHourlyRequests} ${tr("mensajes por hora y número, con", "messages per hour per number, with")} ${plan.qrIntervalSeconds} ${tr("segundos entre solicitudes. Las tarifas externas y el proveedor de IA se pagan por separado.", "seconds between requests. Third-party fees and AI usage are separate.")} <a href="/terminos#envios">${tr("Ver condiciones", "View terms")}</a></p></details>
      </div>`,
        }
      : {
          title: tr("Precios de WhatsApp por QR", "WhatsApp QR pricing"),
          description: `${state.paidPlan ? "Essoria" : tr("Precio propuesto de Essoria", "Proposed Essoria pricing")} ${tr("para WhatsApp por QR. Un número cuesta", "for WhatsApp via QR. One number costs")} ${amountLabel()} ${tr("al mes y dos suman", "per month and two cost")} ${amountLabel(2)}${tr(". El servicio de IA se paga aparte.", ". Your AI provider bills you separately.")}`,
          body: `<div class="document-opening"><h1>${tr("Precios", "Pricing")}</h1>${state.signupOpen ? `<p class="lead">${trialDays(state.trialRef)} ${tr("días sin tarjeta", "days free. No card required.")}</p>` : ""}</div>
      ${pricing(state, true)}
      <article class="reading-copy"><p><a href="/guias/dos-numeros-whatsapp">${tr("Dos números por", "Two numbers for")} ${amountLabel(2)} ${tr("al mes", "per month")}</a> · <a href="/terminos">${tr("Pago y cancelación", "Payment and cancellation")}</a> · <a href="/contacto">${tr("Contacto", "Contact")}</a></p></article>`,
        },
    "/docs": {
      title: tr(
        "Cómo vincular WhatsApp y autorizar un agente de IA",
        "How to link WhatsApp and authorize an AI agent",
      ),
      updated: "2026-12-30",
      description: tr(
        "Aprende a conectar tus canales de mensajes, autorizar un agente y hacer tu primera consulta en Essoria.",
        "Learn how to connect your messaging channels, authorize an agent and ask your first question in Essoria.",
      ),
      body: `<div class="document-opening"><p class="eyebrow">${tr("Guía de conexión", "Setup guide")}</p><h1>${tr("Conecta tus mensajes.", "Connect your messages.")}</h1><p class="lead">${tr("Elige los canales que usará tu agente y decide si podrá responder.", "Choose which channels your agent can use and whether it can reply.")}</p></div>
    <div class="document-columns"><aside><h2>${tr("Accede a Essoria", "Sign in to Essoria")}</h2><p>${tr("¿Ya tienes cuenta?", "Already have an account?")} <a href="/entrar">${tr("Inicia sesión", "Sign in")}</a> ${tr("para abrir tu espacio.", "to open your workspace.")}</p>${startLink(state)}</aside>
    <article><h2>${tr("Canales de Meta", "Meta channels")}</h2><p>${tr("En", "In")} <a href="/app/canales">${tr("Conexiones", "Connections")}</a> ${tr("puedes vincular los canales habilitados en tu cuenta, como Instagram profesional, Messenger de tu página de Facebook o WhatsApp Business Platform. Puedes pasar directamente al paso 3. Essoria busca el nombre, la foto y los chats disponibles. La bandeja guarda mensajes durante un máximo de 30 días. Si activas", "you can link the channels enabled for your account, including professional Instagram, Messenger for your Facebook Page and WhatsApp Business Platform. You can then skip to step 3. Essoria looks up the name, photo and available chats. The inbox keeps messages for up to 30 days. If you enable")} <strong>${tr("Consultar historial disponible de Meta", "Read available Meta history")}</strong>${tr(", tu agente podrá abrir conversaciones anteriores en Instagram y Messenger. WhatsApp Business solo incluye historial previo cuando la aplicación lo comparte.", ", your agent can open older Instagram and Messenger conversations. WhatsApp Business only includes earlier messages shared by the app.")}</p><h2>${tr("1. Abre tu instancia para WhatsApp por QR", "1. Open your WhatsApp QR instance")}</h2><p>${tr("En", "In")} <a href="/app/conexiones">${tr("Instancias", "Instances")}</a>${tr(", abre tu número principal y pulsa", ", open your primary number and select")} <strong>${tr("Vincular con QR", "Link with QR")}</strong>${tr(". Para añadir otro número, pulsa", ". To add another number, select")} <strong>${tr("Nueva instancia", "New instance")}</strong>${tr(". Puedes cambiar el nombre con el lápiz junto al título.", ". Rename it with the pencil next to the title.")}</p><h2>${tr("2. Escanea el QR", "2. Scan the QR code")}</h2><p>${tr("En WhatsApp abre Dispositivos vinculados, elige Vincular un dispositivo y apunta al código. Si caduca, espera a que aparezca el siguiente. No lo compartas con nadie. La sincronización continúa en segundo plano y depende del historial que entregue tu teléfono.", "In WhatsApp, open Linked devices, select Link a device and scan the code. If it expires, wait for the next one. Never share it. Sync continues in the background and depends on the history your phone makes available.")}</p><h2>${tr("3. Autoriza a tu agente", "3. Authorize your agent")}</h2><p>${tr("Abre", "Open")} <a href="/agentes">${tr("Agentes", "Agents")}</a> ${tr("y sigue la guía de tu cliente. Elige una o varias conexiones, o marca", "and follow the instructions for your client. Select one or more connections, or choose")} <strong>${tr("Todas las conexiones actuales", "All current connections")}</strong>${tr(". Elige la duración del permiso. Para enviar, activa", ". Choose how long to grant access. To enable sending, select")} <strong>${tr("Permitir respuestas en Meta", "Allow replies on Meta")}</strong> ${tr("o", "or")} <strong>${tr("Permitir también el envío por QR", "Also allow sending via QR")}</strong>${tr(". Si agregas otro canal, vuelve a conectar el agente y selecciona todos los que quieras conservar.", ". If you add another channel, reconnect the agent and select every channel you want to keep.")}</p><h2>${tr("4. Prueba una consulta", "4. Ask a question")}</h2><p>${tr("Pídele a tu agente que liste tus canales y resuma los mensajes más recientes de cada uno, sin enviar respuestas. También puedes pedirle que busque por nombre o por palabra y abra solo los mensajes o archivos que necesites. Sigue los pasos para", "Ask your agent to list your channels and summarize the latest messages in each without replying. You can also ask it to search by name or keyword and open only the messages or files you need. Follow the steps for")} <a href="/guias/whatsapp-chatgpt">ChatGPT</a>, <a href="/guias/whatsapp-claude">Claude</a> ${tr("o", "or")} <a href="/guias/whatsapp-codex">Codex</a>.</p><h2>${tr("Si se cierra una sesión", "If a session ends")}</h2><p>${tr("Abre", "Open")} <a href="/app/cuenta#avisos">${tr("Avisos", "Alerts")}</a> ${tr("para revisar las interrupciones y activar el correo cuando necesites volver a vincular una cuenta.", "to review interruptions and turn on email alerts when a connection needs to be linked again.")}</p><a href="/contacto">${tr("Necesito ayuda", "Get help")} ${icon("next")}</a></article></div>`,
    },

    "/seguridad": {
      title: tr(
        "Permisos claros. Datos bajo control.",
        "Clear permissions. Control over your data.",
      ),
      description: tr(
        "Cómo Essoria separa cuentas, protege credenciales y permite revocar accesos y eliminar datos.",
        "Learn how Essoria keeps accounts separate, protects credentials and lets you revoke access or delete data.",
      ),
      body: `<div class="document-opening"><h1>${tr("El acceso se concede.", "You grant access.")}<br>${tr("Y también se retira.", "You can take it back.")}</h1><p class="lead">${tr("Cada agente recibe acceso a las conexiones que autorizas. Tú eliges los canales y decides si puede enviar mensajes.", "Each agent can access only the connections you authorize. You choose the channels and decide whether the agent can send messages.")}</p></div><article class="reading-copy"><h2>${tr("Separación en el servidor", "Server-side account isolation")}</h2><p>${tr("Los permisos se verifican en cada operación, tanto en MCP estándar como dentro de Code Mode. Cambiar el nombre de una cuenta en una petición no concede acceso a otra.", "Essoria checks permissions on every operation, both in standard MCP and in Code Mode. Changing an account name in a request doesn’t grant access to another account.")}</p><h2>${tr("Qué se cifra", "What’s encrypted")}</h2><p>${tr("Las credenciales de WhatsApp, las claves Signal, los registros originales de mensajes y las autorizaciones OAuth se guardan con cifrado autenticado. El texto consultable y los índices de contactos, chats y recibos no están cifrados dentro de SQLite. El servidor y las copias deben estar protegidos.", "WhatsApp credentials, Signal keys, original message records and OAuth authorizations use authenticated encryption. Searchable text and the contact, chat and receipt indexes are unencrypted in SQLite. The server and its backups must be protected.")}</p><h2>${tr("Code Mode aislado", "Isolated Code Mode")}</h2><p>${tr("El código del agente se ejecuta en WebAssembly con límites de memoria, tiempo y llamadas. No recibe acceso al sistema de archivos, a la red general ni a las credenciales. Las acciones pasan por la misma validación y permisos que MCP.", "Agent code runs in WebAssembly with memory, time and call limits. It has no access to the file system, the general network or credentials. Actions go through the same checks and permissions as MCP.")}</p><h2>${tr("Pausar, revocar y eliminar", "Pause, revoke or delete")}</h2><p>${tr("Puedes revocar una conexión sin detener WhatsApp; pausar la conexión conservando la sesión; o desvincular el dispositivo. Eliminar tu cuenta retira su acceso y borra sus registros locales. Si WhatsApp no responde al cierre, la app te indicará cómo retirar el dispositivo desde tu teléfono.", "You can revoke a connection while WhatsApp keeps running, pause it and keep the session, or unlink the device. Deleting your account removes access and erases its local records. If WhatsApp doesn’t respond to the sign-out request, the app will show you how to remove the device from your phone.")}</p><h2>${tr("Mensajes de Meta", "Meta messages")}</h2><p>${tr("Las conversaciones y credenciales de la bandeja empresarial se guardan cifradas.", "Essoria encrypts business inbox conversations and credentials at rest.")} ${metaAgentAccess}</p><p>${metaHistoryAccess}</p><p>${tr("Puedes", "You can")} <a href="/app/agentes">${tr("revocar el acceso de un agente", "revoke an agent’s access")}</a> ${tr("o", "or")} <a href="/eliminacion-de-datos">${tr("retirar el canal y borrar sus datos", "remove a channel and delete its data")}</a>.</p><h2>${tr("Una conexión no oficial", "An unofficial connection")}</h2><p>${tr("La vinculación QR usa Baileys y WhatsApp Web. Essoria no está afiliada a Meta, no ofrece un sello oficial ni garantiza que WhatsApp mantenga una sesión abierta indefinidamente.", "QR linking uses Baileys and WhatsApp Web. Essoria is independent of Meta, offers no official certification and cannot guarantee that WhatsApp will keep a session open indefinitely.")}</p><a href="/privacidad">${tr("Consultar privacidad y retención →", "Review privacy and retention →")}</a></article>`,
    },
    "/contacto": {
      title: tr("Contacto y ayuda", "Contact and support"),
      description: tr(
        "Contacta al equipo de Essoria para resolver dudas o recibir ayuda con tu cuenta.",
        "Contact the Essoria team with questions or get help with your account.",
      ),
      body: contactBody("contact", tr),
    },
    "/solicitar-acceso": {
      title: tr("Solicita tu acceso", "Request access"),
      description: tr(
        "Solicita acceso a Essoria para conectar tu número de WhatsApp con tu agente de IA.",
        "Request access to Essoria to connect your WhatsApp number to your AI agent.",
      ),
      body: contactBody("access", tr),
    },
    "/privacidad": privacy,
    "/eliminacion-de-datos": deletion,
    "/terminos": {
      updated: state.messagePricing ? "2026-12-31" : "2026-12-30",
      title: tr("Términos de uso de Essoria", "Essoria Terms of Use"),
      description: tr(
        "Condiciones de uso de Essoria, acceso por QR, permisos, facturación y límites del servicio.",
        "Terms for using Essoria, QR access, permissions, billing and service limits.",
      ),
      body: `<div class="document-opening"><h1>${tr("Condiciones para conectar.", "Terms of use.")}</h1><p>${tr("Versión del", "Version dated")} ${state.messagePricing ? 31 : 30} ${tr("de diciembre de 2026.", "December 2026.")}</p></div><article class="reading-copy"><h2>${tr("Tu cuenta y tus permisos", "Your account and permissions")}</h2><p>${tr("Debes contar con autorización para vincular cada número o canal y compartir su contenido con el proveedor del agente que elijas. Conserva tu contraseña en privado. Las acciones de tus agentes están bajo los permisos y las instrucciones que tú les concedas.", "You must have permission to link each number or channel and share its content with the agent provider you choose. Keep your password private. Your agents act under the permissions and instructions you give them.")}</p><h2 id="envios">${tr("Qué ofrece Essoria", "What Essoria provides")}</h2><p>${tr("Conexión QR a WhatsApp y herramientas para clientes MCP compatibles.", "WhatsApp linking via QR and tools for compatible MCP clients.")} ${state.messagePricing ? `${tr("El plan gratis incluye", "The free plan includes")} ${monthlyFree} ${tr("envíos al mes por cliente entre todos los canales, un WhatsApp por QR o Cloud, una cuenta profesional de Instagram y una página de Facebook, donde estén disponibles. La cuota se renueva el primer día de cada mes a las 00:00 UTC sin acumularse. Al comprar pasas a prepago. Los envíos por QR", "monthly sends per customer across all channels, one WhatsApp number via QR or Cloud, one professional Instagram account and one Facebook Page, where available. Your allowance resets at 00:00 UTC on the first day of each month. Unused sends do not roll over. A purchase switches you to prepaid.")}` : `${tr("La prueba estándar dura siete días desde el registro cuando esté habilitado. Si creas tu cuenta con una invitación vigente que ofrece", "When registration is open, the standard trial lasts seven days from sign-up. If you create an account with a valid invitation offering")} ${referralDays} ${tr("días de prueba, ese es el plazo total. Las promociones no se acumulan ni amplían pruebas de cuentas existentes. La prueba incluye un número QR sin tarjeta. El plan de pago incluye una línea QR por instancia. En ambos casos, los envíos por QR no tienen tope mensual.", "trial days, that is the total trial period. Promotions cannot be combined or used to extend an existing account’s trial. The trial includes one QR number with no card required. The paid plan includes one QR line per instance. Neither has a monthly limit on QR sends.")}`} ${tr("Requieren al menos", "QR sends require at least")} ${plan.qrIntervalSeconds} ${tr("segundos entre solicitudes y admiten hasta", "seconds between requests and are limited to")} ${plan.qrHourlyRequests} ${tr("por hora y número. El QR es un método de vinculación no oficial y WhatsApp puede restringir tu cuenta. Essoria no está afiliada a WhatsApp ni a Meta. Consulta las", "per hour per number. QR linking is unofficial and WhatsApp may restrict your account. Essoria is independent of WhatsApp and Meta. Read the")} <a href="https://www.whatsapp.com/legal/messaging-guidelines?lang=${tr("es_LA", "en_US")}">${tr("normas de mensajería", "messaging guidelines")}</a> ${tr("y los", "and the")} <a href="/guias/whatsapp-qr-o-api">${tr("riesgos de la conexión QR", "risks of QR linking")}</a>. ${state.messagePricing ? tr("Se descuenta un envío por cada mensaje saliente aceptado por el canal desde Essoria, incluido el que envía un agente. Al tramitarlo se reserva saldo. Recibir, consultar y reintentar con la misma referencia no genera cargos. Si el resultado es incierto, solo se descuenta al confirmar la aceptación. Una aceptación no garantiza la entrega. Sin saldo puedes consultar y recibir mensajes.", "Each outgoing message the channel accepts through Essoria counts as one send, including messages sent by an agent. We reserve a credit while processing it. Receiving, reading and retrying with the same reference are free. If the result is uncertain, we only deduct the credit once acceptance is confirmed. Acceptance does not guarantee delivery. You can still read and receive messages with a zero balance.") : `${tr("Cuando se habiliten los canales oficiales, compartirán", "When enabled, official channels share")} ${plan.officialSendRequests.toLocaleString(tr("es-MX", "en-US"))} ${tr("respuestas por empresa durante la prueba y la misma cantidad en cada período mensual de pago. Los envíos por QR se cuentan por separado. Solo se contabilizan solicitudes únicas admitidas, incluso con resultado incierto. Las lecturas y las respuestas recibidas no consumen el saldo. Al llegar a un límite se pausa el envío correspondiente sin cobrar excedentes.", "replies per business during the trial and the same allowance in each paid month. QR sends are counted separately. Only unique requests admitted for processing count, even if the outcome is uncertain. Reading and receiving replies do not use your balance. When a limit is reached, the corresponding sends pause with no overage charges.")}`} ${tr("Hay hasta cinco conexiones de agente por empresa. El consumo de IA se paga aparte.", "Each business can have up to five agent connections. AI usage is billed separately.")}</p><h2>${tr("Mensajería de Meta", "Meta messaging")}</h2><p>${tr("La bandeja de Messenger, Instagram profesional y WhatsApp Business Platform está reservada a cuentas de prueba autorizadas hasta obtener aprobación y habilitar el acceso público. Puedes responder a quienes escriben a tu negocio durante la ventana de atención. La creación de plantillas queda sujeta a la revisión de Meta. Los canales oficiales requieren autorización del negocio. Puedes habilitar por separado la lectura y la respuesta de un agente por MCP para atender tus conversaciones. La lectura puede incluir fotos, audios, videos y documentos. El permiso opcional de historial incluye los mensajes anteriores disponibles en Instagram y Messenger y los que WhatsApp Business haya compartido al conectar la aplicación. Usa únicamente proveedores y configuraciones que permitan cumplir las condiciones del canal y las obligaciones de privacidad. No autorices el uso de mensajes para entrenar modelos ni para fines ajenos a la atención del negocio. Respeta las", "The Messenger, professional Instagram and WhatsApp Business Platform inbox is limited to authorized test accounts until approval is granted and public access is enabled. You can reply to people who contact your business during the service window. Meta reviews new templates. Official channels require business authorization. You can grant an MCP agent separate permissions to read and reply to your business conversations. Read access may include photos, audio, videos and documents. Optional history access covers available earlier messages on Instagram and Messenger and any history WhatsApp Business shared when you connected the app. Use only providers and settings that meet channel terms and privacy obligations. Do not authorize the use of messages to train models or for purposes unrelated to business support. Follow the")} <a href="https://business.whatsapp.com/policy">${tr("políticas de mensajería de WhatsApp", "WhatsApp Business Messaging Policy")}</a> ${tr("y las condiciones de cada plataforma. Solo conecta activos bajo tu administración. Las condiciones y los posibles cargos de la plataforma externa se rigen por tu relación con ese proveedor.", "and each platform’s terms. Only connect assets you administer. Your agreement with each provider governs its terms and any external charges.")}</p><h2>${tr("Uso permitido", "Acceptable use")}</h2><p>${tr("No uses el servicio para envíos masivos por QR, mensajes no solicitados, fraude, suplantación, acoso o acceso a cuentas ajenas. Cumple las condiciones de WhatsApp y respeta la voluntad de los destinatarios. Tener acceso técnico a un grupo o contacto no autoriza cualquier tratamiento o mensaje.", "Do not use the service for bulk messaging via QR, unsolicited messages, fraud, impersonation, harassment or unauthorized account access. Follow WhatsApp’s terms and respect recipients’ choices. Technical access to a group or contact does not authorize every use of the data or every message.")}</p><h2>${tr("Disponibilidad", "Availability")}</h2><p>${tr("Las nuevas conexiones QR están sujetas a disponibilidad.", "New QR connections are subject to availability.")} ${state.messagePricing ? tr("Las recargas cubren mensajes y no reservan espacio para nuevos teléfonos.", "Top-ups pay for messages and do not reserve space for new phones.") : tr("Antes de contratar revisamos que haya espacio para tu empresa.", "We check capacity for your business before you subscribe.")} ${tr("Es posible que debas volver a vincular el teléfono. No garantizamos un historial completo ni disponibilidad continua. La aceptación por el transporte, entrega y lectura son estados distintos. No se deben reintentar automáticamente envíos con resultado incierto.", "You may need to link your phone again. We cannot guarantee complete history or uninterrupted availability. Provider acceptance, delivery and read status are separate. Never automatically retry a send with an uncertain outcome.")}</p>${state.messagePricing ? `<h2>${tr("Créditos de invitación", "Invitation credits")}</h2><p>${tr("Las invitaciones de", "Invitations for")} ${welcomeAmount} ${tr("créditos aplican una sola vez por cuenta nueva verificada. Cada mensaje saliente aceptado descuenta un crédito. El saldo de bienvenida se comparte entre tus conexiones, no caduca mientras conserves la cuenta y se suma a las recargas. Funciona como prepago, sin cuota mensual gratuita ni cobro automático. Al agotarlo se aplica el mismo plazo para recargar.", "credits can be redeemed once per new verified account. Each accepted outgoing message uses one credit. Your welcome balance is shared across connections, never expires while your account exists and combines with top-ups. It works as prepaid credit, with no free monthly allowance or automatic charge. The same top-up grace period applies when it runs out.")}</p><h2>${tr("Recargas de mensajes", "Message top-ups")}</h2><p>${packs.map((p) => p.messages.toLocaleString(tr("es-MX", "en-US")) + tr(" envíos por ", " sends for ") + money(p.cents)).join(" · ")}${tr(". El importe es un pago único en dólares estadounidenses que confirmas en Stripe. No hay renovación automática. El saldo pagado se comparte entre las conexiones del cliente, se acumula y no caduca mientras exista la cuenta. En prepago se pueden conectar más cuentas sin pagar por número, según la capacidad y las autorizaciones disponibles. Si se agota el saldo, tienes 15 días para recargar. Mientras tanto podrás recibir y consultar mensajes, y se pausarán los envíos. Te avisaremos por correo al quedar 100 y 50 envíos, al agotarse y 72 horas antes de que venza el plazo. Si no recargas, vuelves al plan gratis y se desconectan las cuentas adicionales. Elige en", ". You confirm a one-time payment in US dollars through Stripe. There is no automatic renewal. Paid credits are shared across your connections, accumulate and never expire while your account exists. Prepaid customers can connect more accounts at no extra cost per number, subject to capacity and permissions. If your balance runs out, you have 15 days to top up. Sending pauses, but you can still receive and read messages. We email you at 100 sends left, 50, zero and 72 hours before the deadline. If you do not top up, you return to the free plan and additional accounts are disconnected. Go to")} <a href="/app/cuenta#facturacion">${tr("Mi cuenta", "My account")}</a> ${tr("qué conexiones conservar o se aplicará la selección indicada. El cambio de plan conserva el historial guardado con los plazos de cada canal. Los", "to choose which connections to keep. Otherwise, the selection shown there applies. The plan change keeps your saved history for each channel’s retention period. Your")} ${monthlyFree} ${tr("envíos mensuales estarán disponibles el primer día del mes siguiente a las 00:00 UTC.", "monthly sends become available at 00:00 UTC on the first day of the following month.")}</p><p>${tr("Los reembolsos y disputas pueden reducir o bloquear el saldo de la compra correspondiente. Si tienes un plan o una prueba anterior, conservas sus beneficios vigentes. Puedes gestionar una suscripción previa desde", "Refunds and disputes may reduce or freeze the balance from the purchase in question. If you have a previous plan or trial, you keep its active benefits. Manage a previous subscription in")} <a href="/app/cuenta#facturacion">${tr("Mi cuenta", "My account")}</a>${tr(". Eliminar tu cuenta cancela tu suscripción y borra tu saldo. Para aclarar un pago contacta con soporte antes de eliminarla.", ". Deleting your account cancels your subscription and removes your balance. Contact support about any payment issues before deleting your account.")}</p>` : `<h2>${tr("Suscripción mensual", "Monthly subscription")}</h2><p>${state.paidPlan ? tr("La primera instancia cuesta", "The first instance costs") : tr("El precio previsto para la primera instancia es", "The proposed price for the first instance is")} ${amountLabel()} ${tr("al mes y cada adicional", "per month and each additional instance costs")} ${money(plan.extraPrice)}${tr(", precios finales en dólares estadounidenses. No se cobra al terminar la prueba. Al confirmar en Stripe comienza la suscripción de pago en Stripe, termina la prueba y se autoriza la renovación mensual hasta que la canceles. Stripe muestra el ajuste proporcional de los cambios de cantidad antes de confirmarlos. Una reducción puede generar saldo a favor para próximas facturas.", ", with final prices in US dollars. You are not charged when the trial ends. Confirming in Stripe ends your trial, starts your paid subscription and authorizes monthly renewal until you cancel. Stripe shows the prorated adjustment for quantity changes before you confirm. A reduction may result in credit toward future invoices.")}</p><p>${tr("Quitar un teléfono o eliminar una instancia no cambia la cantidad contratada. Puedes reducirla o cancelar la renovación en", "Removing a phone or deleting an instance does not change the quantity you pay for. You can reduce it or cancel renewal in")} <a href="/app/cuenta#facturacion">${tr("Mi cuenta", "My account")}</a>${tr(". Si cancelas la renovación conservas acceso hasta el fin del período pagado. Eliminar la cuenta cancela de inmediato la suscripción. Los impagos, reembolsos y disputas pueden suspender el servicio. Revisa los", ". If you cancel renewal, you keep access through the end of the paid period. Deleting your account cancels your subscription immediately. Missed payments, refunds and disputes may suspend service. Review")} <a href="/precios">${tr("precios y límites", "pricing and limits")}</a>.</p>`}<h2>${tr("Cerrar la cuenta", "Closing your account")}</h2><p>${tr("Puedes revocar agentes, pausar WhatsApp o eliminar tu cuenta. Si no se puede retirar el dispositivo remotamente, deberás hacerlo desde WhatsApp → Dispositivos vinculados. Para incidencias y solicitudes de cancelación o reembolso, usa", "You can revoke agent access, pause WhatsApp or delete your account. If a device cannot be removed remotely, remove it in WhatsApp under Linked devices. For support, cancellations or refunds, use")} <a href="/contacto">${tr("Contacto", "Contact")}</a>.</p></article>`,
    },
    "/estado": {
      title: tr("Estado del servicio", "Service status"),
      description: tr(
        "Disponibilidad del servicio web y API de Essoria sin revelar cuentas ni números privados.",
        "Check availability of the Essoria website and API without exposing private accounts or phone numbers.",
      ),
      body: `<div class="document-opening"><h1>${tr("Estado del servicio.", "Service status.")}</h1><p class="lead" id="service-state" role="status">${tr("Comprobando disponibilidad…", "Checking availability…")}</p></div><article class="reading-copy"><h2>${tr("Qué comprueba esta página", "What this page checks")}</h2><p>${tr("Consulta la disponibilidad del proceso web y de su almacenamiento. El estado de cada número y de la sincronización es privado y se ve dentro de tu cuenta.", "This page checks whether the web service and its storage are responding. The status of your numbers and sync progress are private and available in your account.")}</p><p>${tr("Una respuesta correcta no demuestra que todos los teléfonos estén conectados ni que un mensaje haya sido entregado.", "A successful check doesn’t confirm that every phone is connected or that any message was delivered.")}</p><a href="/app/conexiones">${tr("Ver mi conexión →", "View my connection →")}</a></article>`,
    },
  };
  return pages;
}
const esc = (s: string) =>
  s.replace(
    /[&<>"']/g,
    (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        c
      ]!,
  );
function structuredData(
  origin: string,
  path: string,
  title: string,
  description: string,
  lang: Locale,
  updated?: string,
) {
  const tr = translator(lang);
  const organization = {
    "@type": "Organization",
    "@id": origin + "/#company",
    name: "KaizenTrick",
    url: "https://kaizentrick.com/",
  };
  const url = origin + pagePath(path, lang);
  const graph =
    path === "/"
      ? [
          organization,
          {
            "@type": "WebSite",
            name: "Essoria",
            url,
            inLanguage: lang,
            publisher: organization,
          },
          {
            "@type": "Service",
            name: "Essoria",
            description,
            url,
            serviceType: tr(
              "Mensajería para agentes de IA mediante MCP",
              "Messaging for AI agents via MCP",
            ),
            provider: organization,
            sameAs: Object.values(socialProfiles),
            logo: origin + brand + "/app-icon-512.png",
            image: origin + socialCard(lang),
          },
        ]
      : [
          {
            "@type": "BreadcrumbList",
            itemListElement: [
              {
                "@type": "ListItem",
                position: 1,
                name: "Essoria",
                item: origin + pagePath("/", lang),
              },
              {
                "@type": "ListItem",
                position: 2,
                name: tr("Guías de WhatsApp", "WhatsApp guides"),
                item: origin + pagePath("/guias", lang),
              },
              { "@type": "ListItem", position: 3, name: title, item: url },
            ],
          },
          {
            "@type": "TechArticle",
            headline: title,
            description,
            url,
            inLanguage: lang,
            dateModified: updated,
            author: organization,
            mainEntityOfPage: url,
          },
        ];
  return `<script type="application/ld+json">${JSON.stringify({ "@context": "https://schema.org", "@graph": graph }).replaceAll("<", "\\u003c")}</script>`;
}
function shell(
  title: string,
  description: string,
  body: string,
  path: string,
  origin: string,
  state: Availability,
  updated?: string,
) {
  const lang = state.locale ?? "es";
  const tr = translator(lang);
  const app = path.startsWith("/app");
  const profile = path === "/linktree";
  const invitation =
    path === "/invitacion" || (path === "/registro" && welcomeOffer(state));
  const invitationSource =
    path === "/invitacion"
      ? "?via=" +
        Object.keys(invitations).find(
          (key) => invitations[key] === state.trialRef,
        )
      : state.trialRef
        ? "?ref=" + encodeURIComponent(state.trialRef)
        : "";
  const guide = path.startsWith("/guias/");
  const url = esc(origin + pagePath(path, lang));
  const card = esc(origin + socialCard(lang));
  const metadata =
    app || invitation || isSignIn(path)
      ? '<meta name="robots" content="noindex">'
      : `${alternates(origin, path)}
    <meta property="og:locale" content="${tr("es_MX", "en_US")}"><meta property="og:locale:alternate" content="${tr("en_US", "es_MX")}">
    <meta property="og:title" content="${esc(title)} · Essoria">
    <meta property="og:type" content="${guide ? "article" : "website"}"><meta property="og:url" content="${url}"><meta property="og:site_name" content="Essoria">
    <meta property="og:description" content="${esc(description)}"><meta property="og:image" content="${card}"><meta property="og:image:width" content="1200"><meta property="og:image:height" content="630"><meta property="og:image:alt" content="${tr("Essoria conecta agentes de IA con WhatsApp por QR y, por solicitud, con Instagram y Messenger de Facebook.", "Essoria connects AI agents to WhatsApp via QR and, by request, to Instagram and Facebook Messenger.")}"><meta name="twitter:card" content="summary_large_image">`;
  const showChats = path === "/" || path === "/producto";
  return `<!doctype html><html lang="${lang}"><head>
    <meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
    <title>${esc(title)} · Essoria</title><meta name="description" content="${esc(description)}">
    <link rel="canonical" href="${url}">${metadata}
    ${path === "/" || guide ? structuredData(origin, path, title, description, lang, updated) : ""}
    <meta name="theme-color" content="#ffffff">
    <link rel="icon" href="${brand}/favicon-32.png"><link rel="icon" type="image/svg+xml" href="${brand}/mark-light.svg">
    <link rel="apple-touch-icon" href="${brand}/apple-touch-icon.png">
    ${state.diagnostics ? '<script src="/assets/diagnostics.js?v=1.4" defer></script>' : ""}
    <link rel="preload" href="/assets/fonts/geist-latin.woff2" as="font" type="font/woff2" crossorigin>
    ${
      app
        ? '<link rel="stylesheet" href="/assets/essoria.css?v=4.8"><script src="/assets/workspace.js?v=6.1" type="module"></script>'
        : `<link rel="stylesheet" href="/assets/home.css?v=5.4"><script src="/assets/home.js?v=5.0" type="module"></script>`
    }
    ${showChats ? '<link rel="stylesheet" href="/assets/product.css?v=3.0"><script type="module" src="/assets/product.js?v=2.1"></script>' : ""}
    ${profile ? '<link rel="stylesheet" href="/assets/linktree.css?v=1.1">' : ""}
    ${path === "/app/mensajes" || path === "/app/canales" ? '<link rel="stylesheet" href="/assets/messages.css?v=4.1">' : ""}
    ${guide || invitation || isSignIn(path) || ["/estado", "/agentes", "/contacto", "/solicitar-acceso"].includes(path) ? '<script src="/assets/essoria.js?v=4.0" type="module"></script>' : ""}
  ${themeHead}</head><body data-route="${path}"${invitation ? " data-invitation" : ""}><a class="skip-link" href="#main">${tr("Saltar al contenido", "Skip to content")}</a>
  ${invitation ? `<header class="invite-header wrap"><a href="/">${logo()}</a>${controls(lang, path, invitationSource)}</header>` : profile ? "" : app ? workspaceHeader(path, lang) : header(path, state)}
  <main id="main"${showChats || app || profile ? "" : ' class="page wrap"'}>${body}</main>
  ${profile || invitation ? "" : app ? workspaceFooter(tr) : footer(tr)}
  </body></html>`;
}
function contactBody(purpose: "contact" | "access", tr: Translate) {
  const page = {
    contact: {
      label: tr("Contacto", "Contact"),
      title: tr("Habla con Essoria.", "Talk to Essoria."),
      intro: tr(
        "Cuéntanos qué necesitas conectar o en qué podemos ayudarte con tu cuenta.",
        "Tell us what you’d like to connect or how we can help with your account.",
      ),
      href: "/docs",
      link: tr("Leer la guía", "Read the guide"),
      request: "",
      submit: tr("Enviar consulta", "Send message"),
      footer: `<span>${tr("También puedes escribir a", "You can also email")} <a href="mailto:contacto@kaizentrick.com">contacto@kaizentrick.com</a>.</span>`,
    },
    access: {
      label: tr("Acceso anticipado", "Early access"),
      title: tr("Solicita tu acceso.", "Request access."),
      intro: tr(
        "Deja tu correo para que el equipo pueda contactarte cuando haya lugar. Solicitar acceso no crea una cuenta ni genera cargos.",
        "Leave your email so our team can contact you when space opens up. Requesting access won’t create an account or incur charges.",
      ),
      href: "/precios",
      link: tr("Consultar el plan", "View plan"),
      request: tr(
        "Solicito acceso anticipado a Essoria para conectar WhatsApp con mi agente de IA.",
        "I’d like early access to Essoria to connect WhatsApp to my AI agent.",
      ),
      submit: tr("Solicitar acceso", "Request access"),
      footer: `${tr("¿Ya tienes cuenta?", "Already have an account?")} <a href="/entrar">${tr("Iniciar sesión", "Sign in")}</a>`,
    },
  }[purpose];
  return `<div class="auth-layout"><div><p class="eyebrow">${page.label}</p>
    <h1>${page.title}</h1>
    <p class="lead">${page.intro}</p>
    <a class="text-link" href="${page.href}">${page.link} ${icon("next")}</a></div>
    <form method="post" id="contact-form" class="account-form" data-purpose="${purpose}">
      <label for="contact-email">${tr("Tu correo", "Your email")}</label><input id="contact-email" name="email" type="email" autocomplete="email" placeholder="${tr("tu@empresa.com", "you@company.com")}" required maxlength="200">
      ${page.request ? `<input type="hidden" name="message" value="${esc(page.request)}">` : `<label for="contact-message">${tr("Tu consulta", "Your message")}</label><textarea id="contact-message" name="message" required minlength="20" maxlength="4000" rows="5" aria-describedby="message-help"></textarea><small id="message-help">${tr("Mínimo 20 caracteres. Evita incluir claves, códigos QR o conversaciones privadas.", "At least 20 characters. Leave out passwords, QR codes and private conversations.")}</small>`}
      <label class="check-row"><input name="consent" type="checkbox" required><span>${tr("Acepto el tratamiento de mis datos para esta solicitud según la", "I agree to the processing of my data for this request under the")} <a href="/privacidad">${tr("política de privacidad", "privacy policy")}</a>.</span></label>
      <button class="button primary" type="submit" disabled>${page.submit}${icon("next")}</button>
      <p role="status" id="form-status" tabindex="-1"></p>
      <noscript>${tr("Activa JavaScript para enviar el formulario.", "Enable JavaScript to submit this form.")}</noscript>
      <div class="auth-links">${page.footer}</div>
    </form></div>`;
}

function alternates(origin: string, path: string, tag = "link") {
  return (["es", "en", "x-default"] as const)
    .map(
      (language) =>
        `<${tag} rel="alternate" hreflang="${language}" href="${esc(origin + pagePath(path, language === "en" ? "en" : "es"))}" />`,
    )
    .join("");
}
export function siteRouter(
  config: Config,
  state: Availability = { signupOpen: false, paidPlan: false },
) {
  const pages = {
    es: publicPages(state),
    en: publicPages({ ...state, locale: "en" }),
  };
  // Localize only known internal document links. Keep the same validated
  // referral on public navigation, never on canonical or alternate URLs.
  function publicLinks(html: string, visit: Availability) {
    if (!visit.trialRef && visit.locale !== "en") return html;
    return html.replace(
      /(<a\b(?![^>]*data-language)[^>]*?\shref=")(\/[a-z0-9/-]*)(?=["?#])/g,
      (link, prefix: string, path: string, offset: number) => {
        const refer =
          visit.trialRef &&
          html[offset + link.length] !== "?" &&
          (Object.hasOwn(pages.es, path) ||
            path === "/entrar" ||
            path === "/registro");
        return (
          prefix +
          pagePath(path, visit.locale) +
          (refer ? "?ref=" + encodeURIComponent(visit.trialRef!) : "")
        );
      },
    );
  }
  const router = express.Router();
  router.use((req, res, next) => {
    if (req.method !== "GET" && req.method !== "HEAD") return next();
    const path = sourcePath(req.path);
    const english = /^\/en(?:\/|$)/i.test(req.path) && path !== req.path;
    if (
      english ||
      pagePath(path, "en") !== path ||
      path === "/app" ||
      path.startsWith("/app/")
    ) {
      const lang = documentLocale(req, res, english ? "en" : undefined);
      const query = req.url.slice(req.path.length);
      if (!english && lang === "en" && pagePath(path, lang) !== path)
        return void res
          .set("Cache-Control", "no-store")
          .redirect(302, pagePath(path, lang) + query);
      if (req.path !== path) req.url = path + query;
      res.locals.locale = lang;
    }
    res.set(
      "Content-Security-Policy",
      "default-src 'none'; script-src 'self'; style-src 'self'; font-src 'self'; frame-src 'self'; img-src 'self' data:; connect-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'" +
        (/^\/producto\/?$/i.test(req.path) ? "; media-src 'self'" : ""),
    );
    next();
  });
  router.use(
    "/assets",
    express.static(fileURLToPath(new URL("../public/", import.meta.url)), {
      index: false,
      dotfiles: "deny",
      // HTML must keep its CSP and content intact.
      setHeaders(res, file) {
        res.setHeader(
          "Cache-Control",
          file.endsWith(".html")
            ? "no-store, no-transform"
            : "public, max-age=3600",
        );
      },
    }),
  );
  router.get("/ayuda-whatsapp/baja", (req, res) => {
    res
      .set({
        "Cache-Control": "no-store, no-transform",
        "Referrer-Policy": "no-referrer",
        "X-Robots-Tag": "noindex",
      })
      .type("html")
      .send(setupStopPage(req.query.lang === "en" ? "en" : "es"));
  });
  router.get("/acceso-meta", (_req, res) => res.redirect(302, "/app/canales"));
  router.get("/invitacion", (req, res) => {
    res.set({
      "Cache-Control": "no-store, no-transform",
      "Referrer-Policy": "no-referrer",
      "X-Robots-Tag": "noindex",
    });
    const tr = translator(res.locals.locale);
    const via = req.query.via ?? "directo";
    const visit = publicVisit(
      { ...state, locale: res.locals.locale },
      req.query.ref === undefined &&
        typeof via === "string" &&
        Object.hasOwn(invitations, via)
        ? invitations[via]
        : undefined,
    );
    if (!welcomeOffer(visit))
      return void res.redirect(302, pagePath(signupUrl(state), visit.locale));
    res
      .type("html")
      .send(
        publicLinks(
          shell(
            `${welcomeAmount} ${tr("créditos gratis", "free credits")}`,
            tr(
              "Crea tu cuenta de Essoria. Un crédito por mensaje enviado. Sin caducidad ni tarjeta.",
              "Create your Essoria account. One credit per message sent. No expiration or card required.",
            ),
            signInBody("registro", visit),
            "/invitacion",
            config.publicUrl,
            visit,
          ),
          visit,
        ),
      );
  });
  router.get("/linktree", (req, res) => {
    const tr = translator(res.locals.locale);
    const visit = publicVisit(
      { ...state, locale: res.locals.locale },
      req.query.ref,
      req.query.via ?? "linktree",
    );
    res
      .set("Cache-Control", "no-store, no-transform")
      .type("html")
      .send(
        publicLinks(
          shell(
            welcomeOffer(visit)
              ? `${welcomeAmount} ${tr("créditos gratis", "free credits")}`
              : visit.messagePricing
                ? `${monthlyFree} ${tr("envíos gratis al mes", "free sends per month")}`
                : visit.trialRef
                  ? `${tr("Prueba", "Try Essoria for")} ${referralDays} ${tr("días gratis sin tarjeta", "days free with no card required")}`
                  : tr("Enlaces", "Links"),
            welcomeOffer(visit)
              ? tr(
                  "Conecta tu IA con tus chats. Créditos sin caducidad para cuentas nuevas. Sin tarjeta.",
                  "Connect your AI to your chats. Credits never expire for new accounts. No card required.",
                )
              : tr(
                  "Conecta tu IA con tus chats. Prueba Essoria, mira cómo funciona y encuentra la guía de tu agente.",
                  "Connect your AI to your chats. Try Essoria, see how it works and find your agent’s setup guide.",
                ),
            profileBody(visit),
            "/linktree",
            config.publicUrl,
            visit,
          ),
          visit,
        ),
      );
  });
  for (const path of Object.keys(pages.es))
    router.get(path, (req, res) => {
      const lang: Locale = res.locals.locale;
      const visit = publicVisit(
        { ...state, locale: lang },
        req.query.ref,
        req.query.via,
      );
      const p = (visit.trialRef ? publicPages(visit) : pages[lang])[path]!;
      res
        .set("Cache-Control", "no-store, no-transform")
        .type("html")
        .send(
          publicLinks(
            shell(
              p.title,
              p.description,
              typeof p.body === "function" ? p.body(visit) : p.body,
              path,
              config.publicUrl,
              visit,
              p.updated,
            ),
            visit,
          ),
        );
    });
  router.get("/app/facturacion", (_req, res) =>
    res.redirect("/app/cuenta#facturacion"),
  );
  for (const mode of Object.keys(signInPages(translator())) as LoginPage[]) {
    router.get("/" + mode, (req, res) => {
      const lang: Locale = res.locals.locale;
      const tr = translator(lang);
      const current = { ...state, locale: lang };
      const access = mode === "registro" && !state.signupOpen;
      if (
        !state.mail &&
        ["recuperar", "restablecer", "acceso", "confirmar"].includes(mode)
      )
        return void res.redirect(pagePath("/contacto", lang));
      if (!state.google && mode === "alta-google")
        return void res.redirect(pagePath("/entrar", lang));
      const visit =
        mode === "registro" || mode === "entrar"
          ? publicVisit(current, req.query.ref, req.query.via)
          : current;
      res
        .set({
          "X-Robots-Tag": "noindex",
          "Cache-Control": "no-store, no-transform",
          "Referrer-Policy": "no-referrer",
        })
        .type("html")
        .send(
          publicLinks(
            shell(
              access
                ? tr("Solicita tu acceso", "Request access")
                : signInPages(tr)[mode][0].replace(/\.$/, ""),
              tr(
                "Tu cuenta privada de Essoria.",
                "Your private Essoria account.",
              ),
              access ? contactBody("access", tr) : signInBody(mode, visit),
              "/" + mode,
              config.publicUrl,
              visit,
            ),
            visit,
          ),
        );
    });
  }
  for (const path of [
    "/app",
    "/app/conexiones",
    "/app/agentes",
    "/app/cuenta",
    "/app/mensajes",
    "/app/canales",
  ])
    router.get(path, (_req, res) => {
      const tr = translator(res.locals.locale);
      const visit = { ...state, locale: res.locals.locale };
      res
        .set("X-Robots-Tag", "noindex")
        .set("Cache-Control", "no-store, no-transform")
        .type("html")
        .send(
          publicLinks(
            shell(
              sectionName(path, tr),
              tr(
                "Tu cuenta privada de Essoria.",
                "Your private Essoria account.",
              ),
              workspaceBody(guideList(tr), tr),
              path,
              config.publicUrl,
              visit,
            ),
            visit,
          ),
        );
    });
  // Isolate Meta's external SDK from the website, account settings and inbox.
  router.get("/app/whatsapp", (_req, res) => {
    const lang: Locale = res.locals.locale;
    const tr = translator(lang);
    res
      .set({
        "X-Robots-Tag": "noindex",
        "Cache-Control": "no-store, no-transform",
        "Referrer-Policy": "no-referrer",
        "Content-Security-Policy":
          "default-src 'none'; script-src 'self' https://connect.facebook.net; style-src 'self'; font-src 'self'; img-src 'self' data: https://www.facebook.com https://www.facebook.net; connect-src 'self' https://www.facebook.com https://graph.facebook.com https://connect.facebook.net; frame-src https://www.facebook.com https://web.facebook.com https://business.facebook.com https://staticxx.facebook.com; form-action 'self' https://www.facebook.com; frame-ancestors 'none'; base-uri 'none'",
      })
      .type("html")
      .send(`<!doctype html><html lang="${lang}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
    <title>${tr("Registro en WhatsApp Business · Essoria", "WhatsApp Business registration · Essoria")}</title><link rel="stylesheet" href="/assets/essoria.css?v=4.8"><link rel="stylesheet" href="/assets/messages.css?v=4.1">
    ${state.diagnostics ? '<script src="/assets/diagnostics.js?v=1.4" defer></script>' : ""}
    ${themeHead}<script type="module" src="/assets/whatsapp-signup.js?v=3.3"></script></head>
    <body class="mc-embedded" data-route="/app/whatsapp"><main><div class="theme-row"><a href="/app/canales">${tr("← Volver a Conexiones", "← Back to Connections")}</a>${controls(lang, "/app/whatsapp")}</div>
    <section class="mc-provider"><img width="42" height="42" alt="" src="/assets/platforms/whatsapp.svg">
    <h1>${tr("Registra tu número en WhatsApp Business.", "Register your WhatsApp Business number.")}</h1>
    <p>${tr("Meta te guiará para elegir una cuenta del negocio y verificar un número. Al volver podrás confirmar qué conectar en Essoria.", "Meta will guide you through choosing a business account and verifying a number. When you return, you can confirm what to connect in Essoria.")}</p>
    <p>${tr("Elige un número nuevo y disponible. Si tu número ya funciona con Cloud API, regresa y selecciona Conectar cuenta. Evita migrar un número que uses en otra aplicación o por QR.", "Choose a new, available number. If your number already uses Cloud API, go back and select Connect account. Avoid migrating a number used in another app or via QR.")}</p>
    <div id="app-notice" class="app-notice" role="status"></div>
    <button type="button" id="start-wa" disabled>${tr("Preparando conexión…", "Preparing connection…")}</button>
    <small>${tr("Consulta el", "Read the")} <a href="${pagePath("/privacidad", lang)}">${tr("aviso de privacidad", "privacy notice")}</a>${tr(". El registro se completa en la ventana de Meta.", ". Finish signing up in the Meta window.")}</small></section>
    </main></body></html>`);
  });
  for (const [from, to] of Object.entries({
    "/essoria": "/producto",
    "/como-funciona": "/producto",
    "/confianza": "/seguridad",
    "/login": "/entrar",
    "/favicon.ico": brand + "/favicon-48.png",
  }))
    router.get(from, (_req, res) => res.redirect(301, to));
  router.get("/llms.txt", (_req, res) => {
    const lang: Locale = res.locals.locale;
    const tr = translator(lang);
    res.type("text").send(
      [
        "# Essoria",
        "",
        `> ${tr("Essoria conecta Muse, Grok, ChatGPT, Claude, Codex, Cursor y Gemini CLI por MCP. WhatsApp por QR usa un cliente no oficial. Instagram profesional, Messenger de páginas de Facebook y WhatsApp Business Platform dependen de los permisos de cada cuenta.", "Essoria connects Muse, Grok, ChatGPT, Claude, Codex, Cursor and Gemini CLI via MCP. WhatsApp QR linking uses an unofficial client. Professional Instagram, Facebook Page Messenger and WhatsApp Business Platform depend on each account’s permissions.")}`,
        "",
        tr("## Guías y producto", "## Guides and product"),
        "",
        ...Object.entries(pages[lang])
          .filter(
            ([path]) =>
              path.startsWith("/guias/") ||
              [
                "/docs",
                "/precios",
                "/integraciones",
                "/agentes",
                "/privacidad",
                "/seguridad",
              ].includes(path),
          )
          .map(
            ([path, page]) =>
              `- [${page.title}](${config.publicUrl}${pagePath(path, lang)})`,
          ),
        "",
      ].join("\n"),
    );
  });
  router.get("/robots.txt", (_req, res) =>
    res
      .type("text")
      .send(
        `User-agent: *\nAllow: /\nDisallow: /app\nDisallow: /api\nDisallow: /dashboard\nDisallow: /operator\nDisallow: /admin\nDisallow: /mcp\nSitemap: ${config.publicUrl}/sitemap.xml\n`,
      ),
  );
  router.get("/sitemap.xml", (_req, res) =>
    res.type("xml").send(
      '<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml">' +
        [...Object.keys(pages.es), "/linktree"]
          .flatMap((path) =>
            (["es", "en"] as const).map((lang) => {
              const updated = pages[lang][path]?.updated;
              return `<url><loc>${esc(config.publicUrl + pagePath(path, lang))}</loc>${updated ? `<lastmod>${updated}</lastmod>` : ""}${alternates(config.publicUrl, path, "xhtml:link")}</url>`;
            }),
          )
          .join("") +
        "</urlset>",
    ),
  );
  return router;
}

export function missingPage(lang: Locale) {
  const tr = translator(lang);
  const title = tr("Página no encontrada", "Page not found");
  const home = pagePath("/", lang);
  return `<!doctype html><html lang="${lang}"><head><meta charset="utf-8"><title>${title} · Essoria</title>
    <meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/assets/home.css?v=5.4">${themeHead}</head>
    <body><header class="invite-header wrap"><a href="${home}">${logo()}</a>${controls(lang)}</header>
    <main class="page wrap"><div class="document-opening"><p class="eyebrow">404</p><h1>${title}</h1>
    <a class="text-link" href="${home}">${tr("Volver al inicio", "Back to home")} ${icon("next")}</a></div></main></body></html>`;
}
