import { themeButton, themeHead } from "./theme.js";
import { chatPreview, product } from "./product.js";
import { setupStopPage } from "./setup-mail.js";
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
import {
  privacy,
  deletion,
  metaAgentAccess,
  metaHistoryAccess,
} from "./privacy.js";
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
const socialCard = brand + "/social-card.png?v=2";
const profileLinks = [
  ["/producto", "Ver Essoria en acción", "stack"],
  ["/agentes", "Conectar mi agente", "wire"],
  ["/contacto", "Hablar con el equipo", "chat"],
] as const;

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
  const offer = welcomeOffer(state)
    ? `${welcomeAmount} créditos gratis<small>Sin caducidad · Sin tarjeta</small>`
    : `${state.messagePricing ? `${monthlyFree} envíos gratis al mes` : `Probar ${trialDays(state.trialRef)} días gratis`}<small>Sin tarjeta · Cuentas nuevas</small>`;
  const via = state.trialRef
    ? "?via=" + state.trialRef.slice("essoria-".length)
    : "";
  return `<div class="profile-links">
    <div class="profile-head"><h1>${logo()}</h1>${themeButton}</div>
    ${art}
    <p>Conecta tu IA con <strong>tus chats.</strong></p>
    <nav aria-label="Enlaces de Essoria">
      <a class="profile-trial" href="${signupUrl(state)}">${icon("agent")}
        <span>${state.signupOpen ? offer : "Solicitar acceso a Essoria"}</span>${icon("next")}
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
const guideList = `<div class="agent-guides">${[
  [
    "codex",
    "codex-color.svg",
    "Codex",
    "Ejecuta este comando en la terminal. Si ya agregaste Essoria, usa codex mcp login essoria para renovar los permisos. Abre el enlace, elige los canales y después inicia un chat nuevo.",
    "codex mcp add essoria --url https://essoria.app/mcp",
    "Copiar comando",
  ],
  [
    "muse",
    "muse.svg",
    "Muse",
    "Envía este mensaje a Muse. Abre el enlace que te responda e inicia sesión en Essoria.",
    "Conecta Essoria como servidor MCP en https://essoria.app/mcp y envíame el enlace OAuth para elegir mis canales y permisos de mensajería.",
    "Copiar mensaje",
  ],
  [
    "openai",
    "openai.svg",
    "Dot / ChatGPT",
    "En Plugins, añade un servidor MCP con esta URL. Abre la conexión e inicia sesión.",
    "https://essoria.app/mcp",
  ],
  [
    "claude",
    "claude.svg",
    "Claude / Duet",
    "En los conectores de Claude, añade un conector personalizado con esta URL. Si pide identificar al cliente OAuth, elige el registro automático. Pulsa Conectar.",
    "https://essoria.app/mcp",
  ],
  [
    "grok",
    "grok.png",
    "Grok",
    "En Conectores, añade un servidor MCP personalizado con esta URL, elige OAuth y pulsa Conectar.",
    "https://essoria.app/mcp",
  ],
  [
    "gemini",
    "gemini.svg",
    "Gemini CLI",
    "Ejecuta el comando en tu proyecto. Abre Gemini CLI y escribe /mcp auth essoria para autorizar la conexión en el navegador.",
    "gemini mcp add --transport http essoria https://essoria.app/mcp",
    "Copiar comando",
  ],
  [
    "cursor",
    "marks/cursor.svg",
    "Cursor",
    "Usa esta configuración en .cursor/mcp.json. Si ya tienes otros servidores, añade solo la entrada essoria dentro de mcpServers. Conecta el servidor en Cursor e inicia sesión en Essoria.",
    '{"mcpServers":{"essoria":{"url":"https://essoria.app/mcp"}}}',
    "Copiar configuración",
  ],
]
  .map(
    ([id, image, name, help, value, action = "Copiar URL"]) =>
      `<details id="cliente-${id}">
        <summary><img class="agent-logo" src="/assets/platforms/${image}" width="32" height="32" alt="">${name}</summary>
        <p>${help}</p>
        <div class="guide-copy"><p class="guide-value">${value}</p><button type="button" class="secondary" data-guide-copy aria-live="polite">${action}</button></div>
      </details>`,
  )
  .join("")}</div>`;
function publicPages(state: Availability) {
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
      title: "Conecta WhatsApp con tu agente de IA por MCP",
      updated: "2026-12-30",
      description:
        "Busca en WhatsApp con Muse, Grok, ChatGPT, Claude, Codex, Cursor o Gemini CLI. Conexión por QR no oficial. Instagram y Messenger por solicitud.",
      body: home(state, chatPreview),
    },
    "/producto": {
      title: "Cómo usar WhatsApp en ChatGPT y Claude",
      updated: "2026-12-30",
      description:
        "Mira cómo ChatGPT consulta tus mensajes de WhatsApp y prueba una conversación de ejemplo en Claude con fotos y notas de voz.",
      body: product,
    },
    "/integraciones": {
      title: "WhatsApp, Instagram y Messenger para tu agente de IA",
      updated: "2026-12-30",
      description:
        "Conecta tu agente con WhatsApp por QR. Consulta los canales de Instagram, Messenger de Facebook y WhatsApp Business Platform.",
      body: `<div class="document-opening"><p class="eyebrow">Integraciones</p><h1>Tus herramientas, conectadas.</h1><p class="lead">Elige los canales que quieres consultar desde tu agente de IA.</p></div>
      <div class="catalog">${[
        [
          "whatsapp",
          "WhatsApp",
          state.signupOpen ? "Disponible" : "Acceso privado",
          "Vincula tu teléfono por QR. Consulta chats y grupos, envía texto y archivos, y revisa recibos.",
          "/docs",
          "Vincular WhatsApp",
        ],
        [
          "marks/mcp",
          "Agentes por MCP",
          "Disponible",
          "Conecta un cliente compatible por HTTP con OAuth o utiliza el puente local para stdio.",
          "/agentes",
          "Elegir agente",
        ],
        [
          "instagram",
          "Instagram",
          "Por solicitud",
          "Consulta y responde los mensajes de tu cuenta profesional vinculada a una página de Facebook.",
        ],
        [
          "facebook",
          "Messenger",
          "Por solicitud",
          "Recibe y responde mensajes de tu página de Facebook.",
        ],
        [
          "whatsapp",
          "WhatsApp Business Platform",
          "Por solicitud",
          "Conecta tu cuenta empresarial mediante la API oficial para atender consultas y gestionar plantillas.",
        ],
      ]
        .map(
          ([src, name, status, copy, href, action]) =>
            `<section data-enter><div><img width="37" height="37" alt="" src="/assets/platforms/${src}.svg"><span>${status}</span></div><h2>${name}</h2><p>${copy}</p>${href ? `<a class="text-link" href="${href}">${action} ${icon("next")}</a>` : ""}</section>`,
        )
        .join("")}</div>
      <article class="reading-copy"><h2>¿Qué es MCP?</h2><p>Model Context Protocol es un estándar que permite a un agente consultar herramientas y datos externos. Essoria lo usa para que tu agente pueda consultar los canales que le autorices y responder desde ellos cuando lo permitas.</p><h2>Code Mode · Experimental</h2><p>Los clientes compatibles pueden buscar operaciones y combinarlas en una ejecución aislada. Se aplican los mismos permisos de tu cuenta.</p><h2>Vinculación por QR</h2><p>Puedes seguir usando WhatsApp en tu teléfono. Esta conexión no es una integración oficial de Meta ni ofrece la coexistencia oficial de WhatsApp Business Platform. <a href="/guias/whatsapp-qr-o-api">Compara los requisitos y riesgos de cada opción</a>.</p><a href="/seguridad">Consultar permisos ${icon("next")}</a></article>`,
    },
    "/agentes": {
      title: "Conecta tu agente por MCP y OAuth",
      updated: "2026-12-30",
      description:
        "Configura Essoria en Muse, Grok, ChatGPT, Claude, Codex, Gemini CLI o Cursor por MCP y OAuth. Tú eliges qué canales puede leer tu agente.",
      body: `<div class="document-opening"><p class="eyebrow">Agentes</p><h1>Elige tu agente.</h1><p class="lead">Necesitas un cliente con MCP remoto y OAuth. La disponibilidad de conectores depende de tu plan y proveedor.</p></div>${guideList}<p class="guide-note">Elige las conexiones que podrá leer el agente. Si también necesita responder, activa el permiso para los canales de Meta o el envío por QR. <a href="/docs">Guía de conexión</a> · <a href="/guias">Ejemplos por agente</a></p>`,
    },
    "/precios": state.messagePricing
      ? {
          title: "Precios por mensaje",
          updated: "2026-12-31",
          description: `${welcomeOffer(state) ? `${welcomeAmount} créditos gratis con tu invitación` : `${monthlyFree} envíos gratis al mes`} o recargas desde ${money(packs[0].cents)} por ${packs[0].messages} mensajes. Comparte tu saldo entre cuentas.`,
          body: `<div class="document-opening"><h1>Precios por mensaje</h1><p class="lead">Recibir, consultar y buscar mensajes es gratis.</p></div>
      ${pricing(state, true)}
      <div class="faqs price-questions">
        <details><summary>¿Qué se descuenta? ${icon("down")}</summary>
          <p>Un envío por cada mensaje que el canal acepta, lo envíes tú o tu agente. Recibir, consultar y reintentar la misma operación es gratis.</p></details>
        <details><summary>¿Qué incluye el plan gratis? ${icon("down")}</summary>
          <p>Un WhatsApp por QR o Cloud, un Instagram profesional y una página de Facebook. Comparten ${monthlyFree} envíos. Se renuevan el día 1 a las 00:00 UTC y no se acumulan. Los canales oficiales requieren autorización.</p></details>
        <details><summary>¿Caducan las recargas? ${icon("down")}</summary>
          <p>No. Las recargas se suman y el saldo no vence. Al recargar o activar una invitación pasas a prepago y dejas de recibir los ${monthlyFree} envíos gratuitos. Puedes <a href="/guias/dos-numeros-whatsapp">conectar más cuentas</a> sin pagar por número, según disponibilidad.</p></details>
        <details><summary>¿Qué pasa si se agota mi saldo? ${icon("down")}</summary>
          <p>Te avisamos por correo cuando te queden 100 envíos y de nuevo al llegar a 50. Cuando se agoten, tienes 15 días para recargar. Puedes recibir y consultar mensajes. Te avisamos al llegar a cero y 72 horas antes del cambio.</p>
          <p>Si no recargas, vuelves al plan gratis. En <a href="/app/cuenta#facturacion">Mi cuenta</a> elige una conexión por canal. Las demás se desconectan. El historial guardado sigue disponible durante el plazo de cada canal. Los ${monthlyFree} envíos comienzan el primer día del mes siguiente.</p></details>
        <details><summary>¿Hay otros límites o costos? ${icon("down")}</summary>
          <p>Por QR puedes enviar hasta ${plan.qrHourlyRequests} mensajes por hora y número, con ${plan.qrIntervalSeconds} segundos entre solicitudes. Las tarifas externas y el proveedor de IA se pagan por separado. <a href="/terminos#envios">Ver condiciones</a></p></details>
      </div>`,
        }
      : {
          title: "Precios de WhatsApp por QR",
          description: `${state.paidPlan ? "Essoria" : "Precio propuesto de Essoria"} para WhatsApp por QR. Un número cuesta ${amountLabel()} al mes y dos suman ${amountLabel(2)}. El servicio de IA se paga aparte.`,
          body: `<div class="document-opening"><h1>Precios</h1>${state.signupOpen ? `<p class="lead">${trialDays(state.trialRef)} días sin tarjeta</p>` : ""}</div>
      ${pricing(state, true)}
      <article class="reading-copy"><p><a href="/guias/dos-numeros-whatsapp">Dos números por ${amountLabel(2)} al mes</a> · <a href="/terminos">Pago y cancelación</a> · <a href="/contacto">Contacto</a></p></article>`,
        },
    "/docs": {
      title: "Cómo vincular WhatsApp y autorizar un agente de IA",
      updated: "2026-12-30",
      description:
        "Aprende a conectar tus canales de mensajes, autorizar un agente y hacer tu primera consulta en Essoria.",
      body: `<div class="document-opening"><p class="eyebrow">Guía de conexión</p><h1>Conecta tus mensajes.</h1><p class="lead">Elige los canales que usará tu agente y decide si podrá responder.</p></div>
    <div class="document-columns"><aside><h2>Accede a Essoria</h2><p>¿Ya tienes cuenta? <a href="/entrar">Inicia sesión</a> para abrir tu espacio.</p>${startLink(state)}</aside>
    <article><h2>Canales de Meta</h2><p>En <a href="/app/canales">Conexiones</a> puedes vincular los canales habilitados en tu cuenta, como Instagram profesional, Messenger de tu página de Facebook o WhatsApp Business Platform. Puedes pasar directamente al paso 3. Essoria busca el nombre, la foto y los chats disponibles. La bandeja guarda mensajes durante un máximo de 30 días. Si activas <strong>Consultar historial disponible de Meta</strong>, tu agente podrá abrir conversaciones anteriores en Instagram y Messenger. WhatsApp Business solo incluye historial previo cuando la aplicación lo comparte.</p><h2>1. Abre tu instancia para WhatsApp por QR</h2><p>En <a href="/app/conexiones">Instancias</a>, abre tu número principal y pulsa <strong>Vincular con QR</strong>. Para añadir otro número, pulsa <strong>Nueva instancia</strong>. Puedes cambiar el nombre con el lápiz junto al título.</p><h2>2. Escanea el QR</h2><p>En WhatsApp abre Dispositivos vinculados, elige Vincular un dispositivo y apunta al código. Si caduca, espera a que aparezca el siguiente. No lo compartas con nadie. La sincronización continúa en segundo plano y depende del historial que entregue tu teléfono.</p><h2>3. Autoriza a tu agente</h2><p>Abre <a href="/agentes">Agentes</a> y sigue la guía de tu cliente. Elige una o varias conexiones, o marca <strong>Todas las conexiones actuales</strong>. Elige la duración del permiso. Para enviar, activa <strong>Permitir respuestas en Meta</strong> o <strong>Permitir también el envío por QR</strong>. Si agregas otro canal, vuelve a conectar el agente y selecciona todos los que quieras conservar.</p><h2>4. Prueba una consulta</h2><p>Pídele a tu agente que liste tus canales y resuma los mensajes más recientes de cada uno, sin enviar respuestas. También puedes pedirle que busque por nombre o por palabra y abra solo los mensajes o archivos que necesites. Sigue los pasos para <a href="/guias/whatsapp-chatgpt">ChatGPT</a>, <a href="/guias/whatsapp-claude">Claude</a> o <a href="/guias/whatsapp-codex">Codex</a>.</p><h2>Si se cierra una sesión</h2><p>Abre <a href="/app/cuenta#avisos">Avisos</a> para revisar las interrupciones y activar el correo cuando necesites volver a vincular una cuenta.</p><a href="/contacto">Necesito ayuda ${icon("next")}</a></article></div>`,
    },

    "/seguridad": {
      title: "Permisos claros. Datos bajo control.",
      description:
        "Cómo Essoria separa cuentas, protege credenciales y permite revocar accesos y eliminar datos.",
      body: `<div class="document-opening"><h1>El acceso se concede.<br>Y también se retira.</h1><p class="lead">Cada agente recibe acceso a las conexiones que autorizas. Tú eliges los canales y decides si puede enviar mensajes.</p></div><article class="reading-copy"><h2>Separación en el servidor</h2><p>Los permisos se verifican en cada operación, tanto en MCP estándar como dentro de Code Mode. Cambiar el nombre de una cuenta en una petición no concede acceso a otra.</p><h2>Qué se cifra</h2><p>Las credenciales de WhatsApp, las claves Signal, los registros originales de mensajes y las autorizaciones OAuth se guardan con cifrado autenticado. El texto consultable y los índices de contactos, chats y recibos no están cifrados dentro de SQLite. El servidor y las copias deben estar protegidos.</p><h2>Code Mode aislado</h2><p>El código del agente se ejecuta en WebAssembly con límites de memoria, tiempo y llamadas. No recibe acceso al sistema de archivos, a la red general ni a las credenciales. Las acciones pasan por la misma validación y permisos que MCP.</p><h2>Pausar, revocar y eliminar</h2><p>Puedes revocar una conexión sin detener WhatsApp; pausar la conexión conservando la sesión; o desvincular el dispositivo. Eliminar tu cuenta retira su acceso y borra sus registros locales. Si WhatsApp no responde al cierre, la app te indicará cómo retirar el dispositivo desde tu teléfono.</p><h2>Mensajes de Meta</h2><p>Las conversaciones y credenciales de la bandeja empresarial se guardan cifradas. ${metaAgentAccess}</p><p>${metaHistoryAccess}</p><p>Puedes <a href="/app/agentes">revocar el acceso de un agente</a> o <a href="/eliminacion-de-datos">retirar el canal y borrar sus datos</a>.</p><h2>Una conexión no oficial</h2><p>La vinculación QR usa Baileys y WhatsApp Web. Essoria no está afiliada a Meta, no ofrece un sello oficial ni garantiza que WhatsApp mantenga una sesión abierta indefinidamente.</p><a href="/privacidad">Consultar privacidad y retención →</a></article>`,
    },
    "/contacto": {
      title: "Contacto y ayuda",
      description:
        "Contacta al equipo de Essoria para resolver dudas o recibir ayuda con tu cuenta.",
      body: contactBody("contact"),
    },
    "/solicitar-acceso": {
      title: "Solicita tu acceso",
      description:
        "Solicita acceso a Essoria para conectar tu número de WhatsApp con tu agente de IA.",
      body: contactBody("access"),
    },
    "/privacidad": privacy,
    "/eliminacion-de-datos": deletion,
    "/terminos": {
      updated: state.messagePricing ? "2026-12-31" : "2026-12-30",
      title: "Términos de uso de Essoria",
      description:
        "Condiciones de uso de Essoria, acceso por QR, permisos, facturación y límites del servicio.",
      body: `<div class="document-opening"><h1>Condiciones para conectar.</h1><p>Versión del ${state.messagePricing ? 31 : 30} de diciembre de 2026.</p></div><article class="reading-copy"><h2>Tu cuenta y tus permisos</h2><p>Debes contar con autorización para vincular cada número o canal y compartir su contenido con el proveedor del agente que elijas. Conserva tu contraseña en privado. Las acciones de tus agentes están bajo los permisos y las instrucciones que tú les concedas.</p><h2 id="envios">Qué ofrece Essoria</h2><p>Conexión QR a WhatsApp y herramientas para clientes MCP compatibles. ${state.messagePricing ? `El plan gratis incluye ${monthlyFree} envíos al mes por cliente entre todos los canales, un WhatsApp por QR o Cloud, una cuenta profesional de Instagram y una página de Facebook, donde estén disponibles. La cuota se renueva el primer día de cada mes a las 00:00 UTC sin acumularse. Al comprar pasas a prepago. Los envíos por QR` : `La prueba estándar dura siete días desde el registro cuando esté habilitado. Si creas tu cuenta con una invitación vigente que ofrece ${referralDays} días de prueba, ese es el plazo total. Las promociones no se acumulan ni amplían pruebas de cuentas existentes. La prueba incluye un número QR sin tarjeta. El plan de pago incluye una línea QR por instancia. En ambos casos, los envíos por QR no tienen tope mensual.`} Requieren al menos ${plan.qrIntervalSeconds} segundos entre solicitudes y admiten hasta ${plan.qrHourlyRequests} por hora y número. El QR es un método de vinculación no oficial y WhatsApp puede restringir tu cuenta. Essoria no está afiliada a WhatsApp ni a Meta. Consulta las <a href="https://www.whatsapp.com/legal/messaging-guidelines?lang=es_LA">normas de mensajería</a> y los <a href="/guias/whatsapp-qr-o-api">riesgos de la conexión QR</a>. ${state.messagePricing ? "Se descuenta un envío por cada mensaje saliente aceptado por el canal desde Essoria, incluido el que envía un agente. Al tramitarlo se reserva saldo. Recibir, consultar y reintentar con la misma referencia no genera cargos. Si el resultado es incierto, solo se descuenta al confirmar la aceptación. Una aceptación no garantiza la entrega. Sin saldo puedes consultar y recibir mensajes." : `Cuando se habiliten los canales oficiales, compartirán ${plan.officialSendRequests.toLocaleString("es-MX")} respuestas por empresa durante la prueba y la misma cantidad en cada período mensual de pago. Los envíos por QR se cuentan por separado. Solo se contabilizan solicitudes únicas admitidas, incluso con resultado incierto. Las lecturas y las respuestas recibidas no consumen el saldo. Al llegar a un límite se pausa el envío correspondiente sin cobrar excedentes.`} Hay hasta cinco conexiones de agente por empresa. El consumo de IA se paga aparte.</p><h2>Mensajería de Meta</h2><p>La bandeja de Messenger, Instagram profesional y WhatsApp Business Platform está reservada a cuentas de prueba autorizadas hasta obtener aprobación y habilitar el acceso público. Puedes responder a quienes escriben a tu negocio durante la ventana de atención. La creación de plantillas queda sujeta a la revisión de Meta. Los canales oficiales requieren autorización del negocio. Puedes habilitar por separado la lectura y la respuesta de un agente por MCP para atender tus conversaciones. La lectura puede incluir fotos, audios, videos y documentos. El permiso opcional de historial incluye los mensajes anteriores disponibles en Instagram y Messenger y los que WhatsApp Business haya compartido al conectar la aplicación. Usa únicamente proveedores y configuraciones que permitan cumplir las condiciones del canal y las obligaciones de privacidad. No autorices el uso de mensajes para entrenar modelos ni para fines ajenos a la atención del negocio. Respeta las <a href="https://business.whatsapp.com/policy">políticas de mensajería de WhatsApp</a> y las condiciones de cada plataforma. Solo conecta activos bajo tu administración. Las condiciones y los posibles cargos de la plataforma externa se rigen por tu relación con ese proveedor.</p><h2>Uso permitido</h2><p>No uses el servicio para envíos masivos por QR, mensajes no solicitados, fraude, suplantación, acoso o acceso a cuentas ajenas. Cumple las condiciones de WhatsApp y respeta la voluntad de los destinatarios. Tener acceso técnico a un grupo o contacto no autoriza cualquier tratamiento o mensaje.</p><h2>Disponibilidad</h2><p>Las nuevas conexiones QR están sujetas a disponibilidad. ${state.messagePricing ? "Las recargas cubren mensajes y no reservan espacio para nuevos teléfonos." : "Antes de contratar revisamos que haya espacio para tu empresa."} Es posible que debas volver a vincular el teléfono. No garantizamos un historial completo ni disponibilidad continua. La aceptación por el transporte, entrega y lectura son estados distintos. No se deben reintentar automáticamente envíos con resultado incierto.</p>${state.messagePricing ? `<h2>Créditos de invitación</h2><p>Las invitaciones de ${welcomeAmount} créditos aplican una sola vez por cuenta nueva verificada. Cada mensaje saliente aceptado descuenta un crédito. El saldo de bienvenida se comparte entre tus conexiones, no caduca mientras conserves la cuenta y se suma a las recargas. Funciona como prepago, sin cuota mensual gratuita ni cobro automático. Al agotarlo se aplica el mismo plazo para recargar.</p><h2>Recargas de mensajes</h2><p>${packs.map((p) => p.messages.toLocaleString("es-MX") + " envíos por " + money(p.cents)).join(" · ")}. El importe es un pago único en dólares estadounidenses que confirmas en Stripe. No hay renovación automática. El saldo pagado se comparte entre las conexiones del cliente, se acumula y no caduca mientras exista la cuenta. En prepago se pueden conectar más cuentas sin pagar por número, según la capacidad y las autorizaciones disponibles. Si se agota el saldo, tienes 15 días para recargar. Mientras tanto podrás recibir y consultar mensajes, y se pausarán los envíos. Te avisaremos por correo al quedar 100 y 50 envíos, al agotarse y 72 horas antes de que venza el plazo. Si no recargas, vuelves al plan gratis y se desconectan las cuentas adicionales. Elige en <a href="/app/cuenta#facturacion">Mi cuenta</a> qué conexiones conservar o se aplicará la selección indicada. El cambio de plan conserva el historial guardado con los plazos de cada canal. Los ${monthlyFree} envíos mensuales estarán disponibles el primer día del mes siguiente a las 00:00 UTC.</p><p>Los reembolsos y disputas pueden reducir o bloquear el saldo de la compra correspondiente. Si tienes un plan o una prueba anterior, conservas sus beneficios vigentes. Puedes gestionar una suscripción previa desde <a href="/app/cuenta#facturacion">Mi cuenta</a>. Eliminar tu cuenta cancela tu suscripción y borra tu saldo. Para aclarar un pago contacta con soporte antes de eliminarla.</p>` : `<h2>Suscripción mensual</h2><p>${state.paidPlan ? "La primera instancia cuesta" : "El precio previsto para la primera instancia es"} ${amountLabel()} al mes y cada adicional ${money(plan.extraPrice)}, precios finales en dólares estadounidenses. No se cobra al terminar la prueba. Al confirmar en Stripe comienza la suscripción de pago en Stripe, termina la prueba y se autoriza la renovación mensual hasta que la canceles. Stripe muestra el ajuste proporcional de los cambios de cantidad antes de confirmarlos. Una reducción puede generar saldo a favor para próximas facturas.</p><p>Quitar un teléfono o eliminar una instancia no cambia la cantidad contratada. Puedes reducirla o cancelar la renovación en <a href="/app/cuenta#facturacion">Mi cuenta</a>. Si cancelas la renovación conservas acceso hasta el fin del período pagado. Eliminar la cuenta cancela de inmediato la suscripción. Los impagos, reembolsos y disputas pueden suspender el servicio. Revisa los <a href="/precios">precios y límites</a>.</p>`}<h2>Cerrar la cuenta</h2><p>Puedes revocar agentes, pausar WhatsApp o eliminar tu cuenta. Si no se puede retirar el dispositivo remotamente, deberás hacerlo desde WhatsApp → Dispositivos vinculados. Para incidencias y solicitudes de cancelación o reembolso, usa <a href="/contacto">Contacto</a>.</p></article>`,
    },
    "/estado": {
      title: "Estado del servicio",
      description:
        "Disponibilidad del servicio web y API de Essoria sin revelar cuentas ni números privados.",
      body: `<div class="document-opening"><h1>Estado del servicio.</h1><p class="lead" id="service-state" role="status">Comprobando disponibilidad…</p></div><article class="reading-copy"><h2>Qué comprueba esta página</h2><p>Consulta la disponibilidad del proceso web y de su almacenamiento. El estado de cada número y de la sincronización es privado y se ve dentro de tu cuenta.</p><p>Una respuesta correcta no demuestra que todos los teléfonos estén conectados ni que un mensaje haya sido entregado.</p><a href="/app/conexiones">Ver mi conexión →</a></article>`,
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
  updated?: string,
) {
  const organization = {
    "@type": "Organization",
    "@id": origin + "/#company",
    name: "KaizenTrick",
    url: "https://kaizentrick.com/",
  };
  const url = origin + path;
  const graph =
    path === "/"
      ? [
          organization,
          {
            "@type": "WebSite",
            name: "Essoria",
            url,
            inLanguage: "es",
            publisher: organization,
          },
          {
            "@type": "Service",
            name: "Essoria",
            description,
            url,
            serviceType: "Mensajería para agentes de IA mediante MCP",
            provider: organization,
            sameAs: Object.values(socialProfiles),
            logo: origin + brand + "/app-icon-512.png",
            image: origin + socialCard,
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
                item: origin + "/",
              },
              {
                "@type": "ListItem",
                position: 2,
                name: "Guías de WhatsApp",
                item: origin + "/guias",
              },
              { "@type": "ListItem", position: 3, name: title, item: url },
            ],
          },
          {
            "@type": "TechArticle",
            headline: title,
            description,
            url,
            inLanguage: "es",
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
  const app = path.startsWith("/app");
  const profile = path === "/linktree";
  const invitation =
    path === "/invitacion" || (path === "/registro" && welcomeOffer(state));
  const guide = path.startsWith("/guias/");
  const url = esc(origin + path);
  const card = esc(origin + socialCard);
  const metadata =
    app || isSignIn(path)
      ? '<meta name="robots" content="noindex">'
      : `<meta property="og:title" content="${esc(title)} · Essoria">
    <meta property="og:type" content="${guide ? "article" : "website"}"><meta property="og:url" content="${url}"><meta property="og:site_name" content="Essoria">
    <meta property="og:description" content="${esc(description)}"><meta property="og:image" content="${card}"><meta property="og:image:width" content="1200"><meta property="og:image:height" content="630"><meta property="og:image:alt" content="Essoria conecta agentes de IA con WhatsApp por QR y, por solicitud, con Instagram y Messenger de Facebook."><meta name="twitter:card" content="summary_large_image">`;
  const showChats = path === "/" || path === "/producto";
  return `<!doctype html><html lang="es"><head>
    <meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
    <title>${esc(title)} · Essoria</title><meta name="description" content="${esc(description)}">
    <link rel="canonical" href="${url}">${metadata}
    ${path === "/" || guide ? structuredData(origin, path, title, description, updated) : ""}
    <meta name="theme-color" content="#ffffff">
    <link rel="icon" href="${brand}/favicon-32.png"><link rel="icon" type="image/svg+xml" href="${brand}/mark-light.svg">
    <link rel="apple-touch-icon" href="${brand}/apple-touch-icon.png">
    ${state.diagnostics ? '<script src="/assets/diagnostics.js?v=1.3" defer></script>' : ""}
    <link rel="preload" href="/assets/fonts/geist-latin.woff2" as="font" type="font/woff2" crossorigin>
    ${
      app
        ? '<link rel="stylesheet" href="/assets/essoria.css?v=4.8"><script src="/assets/workspace.js?v=5.9" type="module"></script>'
        : `<link rel="stylesheet" href="/assets/home.css?v=5.3"><script src="/assets/home.js?v=${showChats ? "4.3" : "4.2"}" defer></script>`
    }
    ${showChats ? '<link rel="stylesheet" href="/assets/product.css?v=3.0"><script type="module" src="/assets/product.js?v=2.0"></script>' : ""}
    ${profile ? '<link rel="stylesheet" href="/assets/linktree.css?v=1">' : ""}
    ${path === "/app/mensajes" || path === "/app/canales" ? '<link rel="stylesheet" href="/assets/messages.css?v=4.1">' : ""}
    ${guide || invitation || isSignIn(path) || ["/estado", "/agentes", "/contacto", "/solicitar-acceso"].includes(path) ? '<script src="/assets/essoria.js?v=3.9" type="module"></script>' : ""}
  ${themeHead}</head><body data-route="${path}"${invitation ? " data-invitation" : ""}><a class="skip-link" href="#main">Saltar al contenido</a>
  ${invitation ? `<header class="invite-header wrap"><a href="/">${logo()}</a>${themeButton}</header>` : profile ? "" : app ? workspaceHeader(path) : header(path, state)}
  <main id="main"${showChats || app || profile ? "" : ' class="page wrap"'}>${body}</main>
  ${profile || invitation ? "" : app ? workspaceFooter : footer}
  </body></html>`;
}
function contactBody(purpose: "contact" | "access") {
  const page = {
    contact: {
      label: "Contacto",
      title: "Habla con Essoria.",
      intro:
        "Cuéntanos qué necesitas conectar o en qué podemos ayudarte con tu cuenta.",
      href: "/docs",
      link: "Leer la guía",
      request: "",
      submit: "Enviar consulta",
      footer:
        '<span>También puedes escribir a <a href="mailto:contacto@kaizentrick.com">contacto@kaizentrick.com</a>.</span>',
    },
    access: {
      label: "Acceso anticipado",
      title: "Solicita tu acceso.",
      intro:
        "Deja tu correo para que el equipo pueda contactarte cuando haya lugar. Solicitar acceso no crea una cuenta ni genera cargos.",
      href: "/precios",
      link: "Consultar el plan",
      request:
        "Solicito acceso anticipado a Essoria para conectar WhatsApp con mi agente de IA.",
      submit: "Solicitar acceso",
      footer: '¿Ya tienes cuenta? <a href="/entrar">Iniciar sesión</a>',
    },
  }[purpose];
  return `<div class="auth-layout"><div><p class="eyebrow">${page.label}</p>
    <h1>${page.title}</h1>
    <p class="lead">${page.intro}</p>
    <a class="text-link" href="${page.href}">${page.link} ${icon("next")}</a></div>
    <form method="post" id="contact-form" class="account-form" data-purpose="${purpose}">
      <label for="contact-email">Tu correo</label><input id="contact-email" name="email" type="email" autocomplete="email" placeholder="tu@empresa.com" required maxlength="200">
      ${page.request ? `<input type="hidden" name="message" value="${esc(page.request)}">` : '<label for="contact-message">Tu consulta</label><textarea id="contact-message" name="message" required minlength="20" maxlength="4000" rows="5" aria-describedby="message-help"></textarea><small id="message-help">Mínimo 20 caracteres. Evita incluir claves, códigos QR o conversaciones privadas.</small>'}
      <label class="check-row"><input name="consent" type="checkbox" required><span>Acepto el tratamiento de mis datos para esta solicitud según la <a href="/privacidad">política de privacidad</a>.</span></label>
      <button class="button primary" type="submit" disabled>${page.submit}${icon("next")}</button>
      <p role="status" id="form-status" tabindex="-1"></p>
      <noscript>Activa JavaScript para enviar el formulario.</noscript>
      <div class="auth-links">${page.footer}</div>
    </form></div>`;
}

const appBody = workspaceBody(guideList);
export function siteRouter(
  config: Config,
  state: Availability = { signupOpen: false, paidPlan: false },
) {
  const pages = publicPages(state);
  // Carry the validated invitation only on links to public pages, without cookies.
  function publicLinks(html: string, visit: Availability) {
    if (!visit.trialRef) return html;
    const suffix = "?ref=" + encodeURIComponent(visit.trialRef);
    return html.replace(
      /<a\b[^>]*?\shref="(\/[a-z0-9/-]*)(?=["#])/g,
      (link, path: string) =>
        Object.hasOwn(pages, path) || path === "/entrar" || path === "/registro"
          ? link + suffix
          : link,
    );
  }
  const router = express.Router();
  router.use((req, res, next) => {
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
    const via = req.query.via ?? "directo";
    const visit = publicVisit(
      state,
      req.query.ref === undefined &&
        typeof via === "string" &&
        Object.hasOwn(invitations, via)
        ? invitations[via]
        : undefined,
    );
    if (!welcomeOffer(visit)) return void res.redirect(302, signupUrl(state));
    res
      .type("html")
      .send(
        publicLinks(
          shell(
            `${welcomeAmount} créditos gratis`,
            "Crea tu cuenta de Essoria. Un crédito por mensaje enviado. Sin caducidad ni tarjeta.",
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
    const visit = publicVisit(
      state,
      req.query.ref,
      req.query.via ?? "linktree",
    );
    res
      .set("Cache-Control", "no-store, no-transform")
      .type("html")
      .send(
        shell(
          welcomeOffer(visit)
            ? `${welcomeAmount} créditos gratis`
            : visit.messagePricing
              ? `${monthlyFree} envíos gratis al mes`
              : visit.trialRef
                ? `Prueba ${referralDays} días gratis sin tarjeta`
                : "Enlaces",
          welcomeOffer(visit)
            ? "Conecta tu IA con tus chats. Créditos sin caducidad para cuentas nuevas. Sin tarjeta."
            : "Conecta tu IA con tus chats. Prueba Essoria, mira cómo funciona y encuentra la guía de tu agente.",
          profileBody(visit),
          "/linktree",
          config.publicUrl,
          visit,
        ),
      );
  });
  for (const path of Object.keys(pages))
    router.get(path, (req, res) => {
      const visit = publicVisit(state, req.query.ref, req.query.via);
      const p = (visit.trialRef ? publicPages(visit) : pages)[path]!;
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
  for (const mode of Object.keys(signInPages) as LoginPage[]) {
    router.get("/" + mode, (req, res) => {
      const access = mode === "registro" && !state.signupOpen;
      if (
        !state.mail &&
        ["recuperar", "restablecer", "acceso", "confirmar"].includes(mode)
      )
        return void res.redirect("/contacto");
      if (!state.google && mode === "alta-google")
        return void res.redirect("/entrar");
      const visit =
        mode === "registro" || mode === "entrar"
          ? publicVisit(state, req.query.ref, req.query.via)
          : state;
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
                ? "Solicita tu acceso"
                : signInPages[mode][0].replace(/\.$/, ""),
              "Tu cuenta privada de Essoria.",
              access ? contactBody("access") : signInBody(mode, visit),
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
    router.get(path, (_req, res) =>
      res
        .set("X-Robots-Tag", "noindex")
        .set("Cache-Control", "no-store, no-transform")
        .type("html")
        .send(
          shell(
            sectionName(path),
            "Tu cuenta privada de Essoria.",
            appBody,
            path,
            config.publicUrl,
            state,
          ),
        ),
    );
  // Isolate Meta's external SDK from the website, account settings and inbox.
  router.get("/app/whatsapp", (_req, res) =>
    res
      .set({
        "X-Robots-Tag": "noindex",
        "Cache-Control": "no-store, no-transform",
        "Referrer-Policy": "no-referrer",
        "Content-Security-Policy":
          "default-src 'none'; script-src 'self' https://connect.facebook.net; style-src 'self'; font-src 'self'; img-src 'self' data: https://www.facebook.com https://www.facebook.net; connect-src 'self' https://www.facebook.com https://graph.facebook.com https://connect.facebook.net; frame-src https://www.facebook.com https://web.facebook.com https://business.facebook.com https://staticxx.facebook.com; form-action 'self' https://www.facebook.com; frame-ancestors 'none'; base-uri 'none'",
      })
      .type("html")
      .send(`<!doctype html><html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
    <title>Registro en WhatsApp Business · Essoria</title><link rel="stylesheet" href="/assets/essoria.css?v=4.8"><link rel="stylesheet" href="/assets/messages.css?v=4.1">
    ${state.diagnostics ? '<script src="/assets/diagnostics.js?v=1.2" defer></script>' : ""}
    ${themeHead}<script type="module" src="/assets/whatsapp-signup.js?v=3.2"></script></head>
    <body class="mc-embedded" data-route="/app/whatsapp"><main><div class="theme-row"><a href="/app/canales">← Volver a Conexiones</a>${themeButton}</div>
    <section class="mc-provider"><img width="42" height="42" alt="" src="/assets/platforms/whatsapp.svg">
    <h1>Registra tu número en WhatsApp Business.</h1>
    <p>Meta te guiará para elegir una cuenta del negocio y verificar un número. Al volver podrás confirmar qué conectar en Essoria.</p>
    <p>Elige un número nuevo y disponible. Si tu número ya funciona con Cloud API, regresa y selecciona Conectar cuenta. Evita migrar un número que uses en otra aplicación o por QR.</p>
    <div id="app-notice" class="app-notice" role="status"></div>
    <button type="button" id="start-wa" disabled>Preparando conexión…</button>
    <small>Consulta el <a href="/privacidad">aviso de privacidad</a>. El registro se completa en la ventana de Meta.</small></section>
    </main></body></html>`),
  );
  for (const [from, to] of Object.entries({
    "/essoria": "/producto",
    "/como-funciona": "/producto",
    "/confianza": "/seguridad",
    "/login": "/entrar",
    "/favicon.ico": brand + "/favicon-48.png",
  }))
    router.get(from, (_req, res) => res.redirect(301, to));
  router.get("/llms.txt", (_req, res) =>
    res.type("text").send(
      [
        "# Essoria",
        "",
        "> Essoria conecta Muse, Grok, ChatGPT, Claude, Codex, Cursor y Gemini CLI por MCP. WhatsApp por QR usa un cliente no oficial. Instagram profesional, Messenger de páginas de Facebook y WhatsApp Business Platform dependen de los permisos de cada cuenta.",
        "",
        "## Guías y producto",
        "",
        ...Object.entries(pages)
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
            ([path, page]) => `- [${page.title}](${config.publicUrl}${path})`,
          ),
        "",
      ].join("\n"),
    ),
  );
  router.get("/robots.txt", (_req, res) =>
    res
      .type("text")
      .send(
        `User-agent: *\nAllow: /\nDisallow: /app\nDisallow: /api\nDisallow: /dashboard\nDisallow: /operator\nDisallow: /admin\nDisallow: /mcp\nSitemap: ${config.publicUrl}/sitemap.xml\n`,
      ),
  );
  router.get("/sitemap.xml", (_req, res) =>
    res.type("xml").send(
      '<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">' +
        Object.entries(pages)
          .map(
            ([path, p]) =>
              `<url><loc>${esc(config.publicUrl + path)}</loc>${p.updated ? `<lastmod>${p.updated}</lastmod>` : ""}</url>`,
          )
          .join("") +
        "</urlset>",
    ),
  );
  return router;
}
