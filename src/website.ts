import { amountLabel, money, plan } from "./plan.js";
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
  brand,
  footer,
  header,
  home,
  icon,
  pricing,
  startLink,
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
const guideList = `<div class="agent-guides">${[
  [
    "Codex",
    "Ejecuta este comando en la terminal. Si ya agregaste Essoria, usa codex mcp login essoria para renovar los permisos. Abre el enlace, elige los canales y después inicia un chat nuevo.",
    "codex mcp add essoria --url https://essoria.app/mcp",
  ],
  [
    "Muse",
    "Envía este mensaje a Muse. Abre el enlace que te responda e inicia sesión en Essoria.",
    "Conecta Essoria como servidor MCP en https://essoria.app/mcp y envíame el enlace OAuth para elegir mis canales y permisos de mensajería.",
  ],
  [
    "Dot / ChatGPT",
    "En Plugins, añade un servidor MCP con esta URL. Abre la conexión e inicia sesión.",
    "https://essoria.app/mcp",
  ],
  [
    "Claude / Duet",
    "En los conectores de Claude, añade un conector personalizado con esta URL. Si pide identificar al cliente OAuth, elige el registro automático. Pulsa Conectar.",
    "https://essoria.app/mcp",
  ],
  [
    "Grok",
    "En Conectores, añade un servidor MCP personalizado con esta URL, elige OAuth y pulsa Conectar.",
    "https://essoria.app/mcp",
  ],
]
  .map(
    ([name, help, value], index) =>
      `<details id="cliente-${["codex", "muse", "openai", "claude", "grok"][index]}"><summary><img class="agent-logo" src="/assets/platforms/${["openai.svg", "muse.svg", "openai.svg", "claude.svg", "grok.png"][index]}" width="32" height="32" alt="">${name}</summary><p>${help}</p><p class="guide-value">${value}</p><button type="button" class="secondary" data-guide-copy>${name === "Codex" ? "Copiar comando" : name === "Muse" ? "Copiar mensaje" : "Copiar URL"}</button></details>`,
  )
  .join("")}</div>`;
function publicPages(state: Availability) {
  const pages: Record<
    string,
    { title: string; description: string; body: string }
  > = {
    "/": {
      title: "Conecta tu IA con WhatsApp",
      description:
        "Usa ChatGPT, Claude o tu agente de IA para resumir conversaciones, encontrar pendientes y responder mensajes de WhatsApp con Essoria.",
      body: home(state),
    },
    "/producto": {
      title: "Cómo funciona Essoria",
      description:
        "Vincula WhatsApp por QR, conecta tu agente por MCP y decide a qué números le das acceso.",
      body: `<div class="document-opening"><p class="eyebrow">Producto</p><h1>De WhatsApp a tu agente.</h1><p class="lead">Essoria conecta tus conversaciones con la IA que tú elijas. Puedes seguir usando WhatsApp desde tu teléfono.</p>${startLink(state)}</div>
    <div class="document-columns"><aside><h2>El recorrido de una consulta</h2><p>El agente hace una petición. Essoria comprueba sus permisos antes de devolverle el resultado.</p><a href="/#demo">Probar los ejemplos ${icon("next")}</a></aside>
    <div class="motion" hidden><iframe id="connection-motion" title="Cómo viaja una consulta entre tu agente y WhatsApp"></iframe><div><button type="button" class="secondary" id="motion-play" disabled>Reproducir recorrido</button><span id="motion-state"></span></div></div></div>
    <article class="reading-copy"><h2>Elige qué conexiones compartir</h2><p>Al conectar un agente con OAuth, elige los números por QR y los canales oficiales habilitados que podrá leer. Las respuestas en Meta y los envíos por QR se autorizan por separado. Revoca el acceso desde tu cuenta.</p><h2>Tu teléfono sigue contigo</h2><p>La vinculación por QR utiliza WhatsApp Web mediante Baileys. Es un método no oficial y puede requerir volver a escanear el código si WhatsApp cierra la sesión.</p><h2>Historial y recibos</h2><p>Tu agente puede consultar los mensajes y archivos que WhatsApp haya sincronizado. Es posible que no vea todo el historial del teléfono. Para comprobar la entrega o lectura de un mensaje, consulta los recibos.</p><h2>Tu propio agente</h2><p>Elige un cliente que admita MCP remoto con OAuth. Tu proveedor de IA gestiona el modelo y su consumo.</p><a href="/agentes">Ver agentes ${icon("next")}</a></article>`,
    },
    "/integraciones": {
      title: "Integraciones y conexiones",
      description:
        "Consulta qué canales puedes vincular con Essoria y cómo conectar agentes mediante MCP.",
      body: `<div class="document-opening"><p class="eyebrow">Integraciones</p><h1>Tus herramientas, conectadas.</h1><p class="lead">Empieza con WhatsApp y añade un agente compatible con el protocolo MCP.</p></div>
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
          "Prueba privada",
          "Responde desde la bandeja de tu cuenta profesional vinculada a una página. El acceso público depende de la aprobación de Meta.",
        ],
        [
          "facebook",
          "Messenger",
          "Prueba privada",
          "Recibe mensajes de tu página de Facebook y responde desde Essoria. Acceso público pendiente de aprobación de Meta.",
        ],
        [
          "whatsapp",
          "WhatsApp Business Platform",
          "Prueba privada",
          "Conecta una cuenta empresarial con Cloud API para atender consultas y gestionar plantillas. Acceso público pendiente de aprobación de Meta.",
        ],
      ]
        .map(
          ([src, name, status, copy, href, action]) =>
            `<section data-enter><div><img width="37" height="37" alt="" src="/assets/platforms/${src}.svg"><span>${status}</span></div><h2>${name}</h2><p>${copy}</p>${href ? `<a class="text-link" href="${href}">${action} ${icon("next")}</a>` : ""}</section>`,
        )
        .join("")}</div>
      <article class="reading-copy"><h2>¿Qué es MCP?</h2><p>Model Context Protocol es un estándar que permite a un agente consultar herramientas y datos externos. Essoria lo usa para que tu agente pueda consultar los canales que le autorices y responder desde ellos cuando lo permitas.</p><h2>Code Mode · Experimental</h2><p>Los clientes compatibles pueden buscar operaciones y combinarlas en una ejecución aislada. Se aplican los mismos permisos de tu cuenta.</p><h2>Vinculación por QR</h2><p>Puedes seguir usando WhatsApp en tu teléfono. Esta conexión no es una integración oficial de Meta ni ofrece la coexistencia oficial de WhatsApp Business Platform.</p><a href="/seguridad">Consultar permisos ${icon("next")}</a></article>`,
    },
    "/agentes": {
      title: "Conecta tu agente",
      description:
        "Guías para conectar Codex, ChatGPT, Claude, Grok y Muse con tus canales de Essoria.",
      body: `<div class="document-opening"><p class="eyebrow">Agentes</p><h1>Elige tu agente.</h1><p class="lead">Necesitas un cliente con MCP remoto y OAuth. La disponibilidad de conectores depende de tu plan y proveedor.</p></div>${guideList}<p class="guide-note">Elige las conexiones que podrá leer el agente. Si también necesita responder, activa el permiso para los canales de Meta o el envío por QR. <a href="/docs">Abrir la guía de conexión</a></p>`,
    },
    "/precios": {
      title: "Precios de Essoria",
      description: `Prueba Essoria sin tarjeta. Desde ${amountLabel()} al mes para un número de WhatsApp por QR. Añade instancias cuando las necesites.`,
      body: `<div class="document-opening"><p class="eyebrow">Precios</p><h1>Un plan para todos tus números.</h1><p class="lead">${state.signupOpen ? "Prueba siete días sin tarjeta con un número QR y 100 solicitudes de envío en total." : "Solicita acceso para conectar tu número con la IA que ya utilizas."}</p></div>
      ${pricing(state, true)}
      <article class="reading-copy"><h2>Elige cuántos números necesitas</h2><p>Una instancia es el espacio para vincular un número de WhatsApp por QR. Tres instancias cuestan ${amountLabel(3)} al mes y cinco, ${amountLabel(5)}. Todas se gestionan desde la misma empresa. Puedes cambiar de teléfono sin pagar otra instancia. Tu cuenta te muestra cuántas instancias puedes contratar antes de pasar a Stripe.</p>
      <h2>Envíos y límites</h2><p>En los siete días de prueba tienes ${plan.trialSendRequests} solicitudes para todos los canales que tengas habilitados. Al terminar, los envíos se pausan sin cargos automáticos. En el plan de pago los envíos por QR no tienen tope mensual. Deja al menos ${plan.qrIntervalSeconds} segundos entre envíos, con un máximo de ${plan.qrHourlyRequests} por hora y número entre texto y archivos.</p>
      <p>Solo cuentan las solicitudes únicas admitidas, incluso si no se confirma la entrega. Las lecturas y las respuestas recibidas no consumen tu saldo. No cobramos excedentes. El QR es una conexión no oficial. WhatsApp puede limitar o suspender tu cuenta. Consulta sus <a href="https://www.whatsapp.com/legal/messaging-guidelines?lang=es_LA">normas de mensajería</a>.</p>
      <h2>Canales de Meta</h2><p>Instagram profesional, Messenger y WhatsApp Business Platform están en revisión y aún no están disponibles para el público. Cuando se habiliten, podrás conectar tus cuentas autorizadas y compartir ${plan.officialSendRequests.toLocaleString("es-MX")} respuestas por ciclo mensual entre los canales oficiales de la empresa. Las tarifas de terceros no están incluidas.</p>
      <h2>Pago y cancelación</h2><p>${state.paidPlan ? 'Elige la cantidad en <a href="/app/cuenta#facturacion">Mi cuenta</a> y revisa el total en Stripe.' : "Cuando se habiliten los cobros, podrás elegir la cantidad desde Mi cuenta."} El precio final se expresa en dólares estadounidenses. Solo se cobra cuando confirmas la suscripción. Si lo haces antes de terminar la prueba, en ese momento comienza tu primer mes de pago.</p>
      <p>La suscripción se renueva cada mes. Antes de confirmar un cambio, Stripe muestra el ajuste proporcional por el tiempo que queda del mes. Si reduces la cantidad, el saldo a favor se aplica a las próximas facturas. Retirar un número libera su espacio para otro. Para reducir el precio mensual también debes bajar la cantidad contratada. Puedes cancelar la renovación desde Mi cuenta y conservar el servicio hasta que termine el período pagado.</p>
      <a href="/contacto">Consultar al equipo ${icon("next")}</a></article>`,
    },
    "/docs": {
      title: "Guía de conexión",
      description:
        "Aprende a conectar tus canales de mensajes, autorizar un agente y hacer tu primera consulta en Essoria.",
      body: `<div class="document-opening"><p class="eyebrow">Guía de conexión</p><h1>Conecta tus mensajes.</h1><p class="lead">Elige los canales que usará tu agente y decide si podrá responder.</p></div>
    <div class="document-columns"><aside><h2>Accede a Essoria</h2><p>¿Ya tienes cuenta? <a href="/entrar">Inicia sesión</a> para abrir tu espacio.</p>${startLink(state)}</aside>
    <article><h2>Canales oficiales en prueba privada</h2><p>Si tu cuenta tiene acceso, abre <a href="/app/mensajes">Mensajes</a> y elige Canales. Conecta tu página de Facebook, Instagram profesional o WhatsApp Business. Puedes pasar directamente al paso 3. La bandeja guarda hasta 30 días de mensajes desde la vinculación. Si autorizas <strong>Consultar historial en Instagram y Messenger</strong>, el agente también podrá consultar las conversaciones anteriores que Meta tenga disponibles.</p><h2>1. Abre tu instancia para WhatsApp por QR</h2><p>En <a href="/app/conexiones">Instancias</a>, abre tu número principal y pulsa <strong>Vincular con QR</strong>. Para añadir otro número, pulsa <strong>Nueva instancia</strong>. Puedes cambiar el nombre con el lápiz junto al título.</p><h2>2. Escanea el QR</h2><p>En WhatsApp abre Dispositivos vinculados, elige Vincular un dispositivo y apunta al código. Si caduca, espera a que aparezca el siguiente. No lo compartas con nadie.</p><h2>3. Autoriza a tu agente</h2><p>Abre <a href="/agentes">Agentes</a> y sigue la guía de tu cliente. Elige una o varias conexiones, o marca <strong>Todas las conexiones actuales</strong>. Elige la duración del permiso. Para enviar, activa <strong>Permitir respuestas en Meta</strong> o <strong>Permitir también el envío por QR</strong>. Si agregas otro canal, vuelve a conectar el agente y selecciona todos los que quieras conservar.</p><h2>4. Prueba una consulta</h2><p>Pídele a tu agente que liste tus canales y resuma los mensajes más recientes de cada uno, sin enviar respuestas.</p><a href="/contacto">Necesito ayuda ${icon("next")}</a></article></div>`,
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
      body: contactBody(false),
    },
    "/solicitar-acceso": {
      title: "Solicita tu acceso",
      description:
        "Solicita acceso a Essoria para conectar tu número de WhatsApp con tu agente de IA.",
      body: contactBody(true),
    },
    "/privacidad": privacy,
    "/eliminacion-de-datos": deletion,
    "/terminos": {
      title: "Términos de uso de Essoria",
      description:
        "Condiciones de uso de Essoria, acceso por QR, permisos, facturación y límites del servicio.",
      body: `<div class="document-opening"><h1>Condiciones para conectar.</h1><p>Versión del 23 de diciembre de 2026.</p></div><article class="reading-copy"><h2>Tu cuenta y tus permisos</h2><p>Debes contar con autorización para vincular cada número o canal y compartir su contenido con el proveedor del agente que elijas. Conserva tu contraseña en privado. Las acciones de tus agentes están bajo los permisos y las instrucciones que tú les concedas.</p><h2>Qué ofrece Essoria</h2><p>Conexión QR a WhatsApp y herramientas para clientes MCP compatibles. El acceso de prueba dura siete días desde el registro cuando esté habilitado. La prueba incluye un número QR y ${plan.trialSendRequests} solicitudes de envío en total entre los canales disponibles, sin tarjeta. El plan de pago incluye una línea QR por instancia, con envíos sin límite mensual. Los envíos por QR requieren al menos ${plan.qrIntervalSeconds} segundos entre solicitudes y admiten hasta ${plan.qrHourlyRequests} por hora y número. El QR es un método de vinculación no oficial y WhatsApp puede restringir tu cuenta. Cuando se habiliten los canales oficiales, compartirán ${plan.officialSendRequests.toLocaleString("es-MX")} respuestas por empresa y período de pago. Se cuentan solicitudes únicas admitidas, incluso con resultado incierto. Al llegar a un límite se pausa el envío correspondiente sin cobrar excedentes. Hay hasta cinco conexiones de agente por empresa. El consumo de IA se paga aparte.</p><h2>Mensajería de Meta</h2><p>La bandeja de Messenger, Instagram profesional y WhatsApp Business Platform está reservada a cuentas de prueba autorizadas hasta obtener aprobación y habilitar el acceso público. Puedes responder a quienes escriben a tu negocio durante la ventana de atención. La creación de plantillas queda sujeta a la revisión de Meta. Los canales oficiales requieren autorización del negocio. Puedes habilitar por separado la lectura y la respuesta de un agente por MCP para atender tus conversaciones. El permiso opcional de historial incluye mensajes anteriores disponibles en Instagram y Messenger. Usa únicamente proveedores y configuraciones que permitan cumplir las condiciones del canal y las obligaciones de privacidad. No autorices el uso de mensajes para entrenar modelos ni para fines ajenos a la atención del negocio. Respeta las <a href="https://business.whatsapp.com/policy">políticas de mensajería de WhatsApp</a> y las condiciones de cada plataforma. Solo conecta activos bajo tu administración. Las condiciones y los posibles cargos de la plataforma externa se rigen por tu relación con ese proveedor.</p><h2>Uso permitido</h2><p>No uses el servicio para envíos masivos por QR, mensajes no solicitados, fraude, suplantación, acoso o acceso a cuentas ajenas. Cumple las condiciones de WhatsApp y respeta la voluntad de los destinatarios. Tener acceso técnico a un grupo o contacto no autoriza cualquier tratamiento o mensaje.</p><h2>Disponibilidad</h2><p>Las nuevas conexiones QR están sujetas a disponibilidad. Antes de contratar revisamos que haya espacio para tu empresa. Es posible que debas volver a vincular el teléfono. No garantizamos un historial completo ni disponibilidad continua. La aceptación por el transporte, entrega y lectura son estados distintos. No se deben reintentar automáticamente envíos con resultado incierto.</p><h2>Suscripción mensual</h2><p>${state.paidPlan ? "La primera instancia cuesta" : "El precio previsto para la primera instancia es"} ${amountLabel()} al mes y cada adicional ${money(plan.extraPrice)}, precios finales en dólares estadounidenses. No se cobra al terminar la prueba. Al confirmar en Stripe comienza la suscripción de pago, termina la prueba y se autoriza la renovación mensual hasta que la canceles. Stripe muestra el ajuste proporcional de los cambios de cantidad antes de confirmarlos. Una reducción puede generar saldo a favor para próximas facturas.</p><p>Quitar un teléfono o eliminar una instancia no cambia la cantidad contratada. Puedes reducirla o cancelar la renovación en <a href="/app/cuenta#facturacion">Mi cuenta</a>. Si cancelas la renovación conservas acceso hasta el fin del período pagado. Eliminar la cuenta cancela de inmediato la suscripción. Los impagos, reembolsos y disputas pueden suspender el servicio. Revisa los <a href="/precios">precios y límites</a>.</p><h2>Cerrar la cuenta</h2><p>Puedes revocar agentes, pausar WhatsApp o eliminar tu cuenta. Si no se puede retirar el dispositivo remotamente, deberás hacerlo desde WhatsApp → Dispositivos vinculados. Para incidencias y solicitudes de cancelación o reembolso, usa <a href="/contacto">Contacto</a>.</p></article>`,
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
function shell(
  title: string,
  description: string,
  body: string,
  path: string,
  origin: string,
  state: Availability,
) {
  const app = path.startsWith("/app");
  const url = esc(origin + path);
  const card = esc(origin + brand + "/social-card.png");
  const metadata =
    app || isSignIn(path)
      ? '<meta name="robots" content="noindex">'
      : `<meta property="og:title" content="${esc(title)} · Essoria">
    <meta property="og:type" content="website"><meta property="og:url" content="${url}"><meta property="og:site_name" content="Essoria">
    <meta property="og:description" content="${esc(description)}"><meta property="og:image" content="${card}"><meta property="og:image:width" content="1200"><meta property="og:image:height" content="630"><meta property="og:image:alt" content="Essoria · Conecta tu IA con WhatsApp"><meta name="twitter:card" content="summary_large_image">`;
  return `<!doctype html><html lang="es"><head>
    <meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
    <title>${esc(title)} · Essoria</title><meta name="description" content="${esc(description)}">
    <link rel="canonical" href="${url}">${metadata}
    <meta name="theme-color" content="#ffffff">
    <link rel="icon" href="${brand}/favicon-32.png"><link rel="icon" type="image/svg+xml" href="${brand}/mark-light.svg">
    <link rel="apple-touch-icon" href="${brand}/apple-touch-icon.png">
    ${state.diagnostics ? '<script src="/assets/diagnostics.js?v=1.0" defer></script>' : ""}
    <link rel="preload" href="/assets/fonts/geist-latin.woff2" as="font" type="font/woff2" crossorigin>
    ${
      app
        ? '<link rel="stylesheet" href="/assets/essoria.css?v=4.1"><script src="/assets/workspace.js?v=4.3" type="module"></script>'
        : '<link rel="stylesheet" href="/assets/home.css?v=4.0"><script src="/assets/home.js?v=4.0" defer></script>'
    }
    ${path === "/app/mensajes" ? '<link rel="stylesheet" href="/assets/messages.css?v=3.0">' : ""}
    ${isSignIn(path) || ["/producto", "/estado", "/agentes", "/contacto", "/solicitar-acceso"].includes(path) ? '<script src="/assets/essoria.js?v=3.1" type="module"></script>' : ""}
  </head><body data-route="${path}"><a class="skip-link" href="#main">Saltar al contenido</a>
  ${app ? workspaceHeader(path) : header(path, state)}
  <main id="main"${path === "/" || app ? "" : ' class="page wrap"'}>${body}</main>
  ${app ? workspaceFooter : footer}
  </body></html>`;
}
function contactBody(access: boolean) {
  return `<div class="auth-layout"><div><p class="eyebrow">${access ? "Acceso anticipado" : "Contacto"}</p>
    <h1>${access ? "Solicita tu acceso." : "Habla con Essoria."}</h1>
    <p class="lead">${access ? "Deja tu correo para que el equipo pueda contactarte cuando haya lugar. Solicitar acceso no crea una cuenta ni genera cargos." : "Cuéntanos qué necesitas conectar o en qué podemos ayudarte con tu cuenta."}</p>
    <a class="text-link" href="${access ? "/precios" : "/docs"}">${access ? "Consultar el plan" : "Leer la guía"} ${icon("next")}</a></div>
    <form method="post" id="contact-form" class="account-form" data-purpose="${access ? "access" : "contact"}">
      <label for="contact-email">Tu correo</label><input id="contact-email" name="email" type="email" autocomplete="email" placeholder="tu@empresa.com" required maxlength="200">
      ${access ? '<input type="hidden" name="message" value="Solicito acceso anticipado a Essoria para conectar WhatsApp con mi agente de IA.">' : '<label for="contact-message">Tu consulta</label><textarea id="contact-message" name="message" required minlength="20" maxlength="4000" rows="5" aria-describedby="message-help"></textarea><small id="message-help">Mínimo 20 caracteres. Evita incluir claves, códigos QR o conversaciones privadas.</small>'}
      <label class="check-row"><input name="consent" type="checkbox" required><span>Acepto el tratamiento de mis datos para esta solicitud según la <a href="/privacidad">política de privacidad</a>.</span></label>
      <button class="button primary" type="submit" disabled>${access ? "Solicitar acceso" : "Enviar consulta"}${icon("next")}</button>
      <p role="status" id="form-status" tabindex="-1"></p>
      <noscript>Activa JavaScript para enviar el formulario.</noscript>
      ${access ? '<div class="auth-links">¿Ya tienes cuenta? <a href="/entrar">Iniciar sesión</a></div>' : ""}
    </form></div>`;
}

const appBody = workspaceBody(guideList);
export function siteRouter(
  config: Config,
  state: Availability = { signupOpen: false, paidPlan: false },
) {
  const pages = publicPages(state);
  const router = express.Router();
  router.use((_req, res, next) => {
    res.set(
      "Content-Security-Policy",
      "default-src 'none'; script-src 'self'; style-src 'self'; font-src 'self'; frame-src 'self'; img-src 'self' data:; connect-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
    );
    next();
  });
  router.use("/assets/motion", (_req, res, next) => {
    // Only the exact HyperFrames timeline declaration in both motion documents may run inline.
    res.set(
      "Content-Security-Policy",
      "default-src 'none'; script-src 'self' 'sha256-ZAh1jS2doGFoe8d114VZ7ljL1Tx0j5JcQLUKPA9jmhs='; style-src 'self'; img-src 'self'; frame-ancestors 'self'; base-uri 'none'",
    );
    next();
  });
  router.use(
    "/assets",
    express.static(fileURLToPath(new URL("../public/", import.meta.url)), {
      index: false,
      dotfiles: "deny",
      // Only files served from public/ can be shared. HTML must keep its CSP
      // and content intact, including both embedded motion compositions.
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
  for (const [path, p] of Object.entries(pages))
    router.get(path, (_req, res) =>
      res
        .set("Cache-Control", "no-store, no-transform")
        .type("html")
        .send(
          shell(p.title, p.description, p.body, path, config.publicUrl, state),
        ),
    );
  router.get("/app/facturacion", (_req, res) =>
    res.redirect("/app/cuenta#facturacion"),
  );
  for (const mode of Object.keys(signInPages) as LoginPage[]) {
    router.get("/" + mode, (_req, res) => {
      const access = mode === "registro" && !state.signupOpen;
      if (
        !state.mail &&
        ["recuperar", "restablecer", "acceso", "confirmar"].includes(mode)
      )
        return void res.redirect("/contacto");
      if (!state.google && mode === "alta-google")
        return void res.redirect("/entrar");
      res
        .set({
          "X-Robots-Tag": "noindex",
          "Cache-Control": "no-store, no-transform",
          "Referrer-Policy": "no-referrer",
        })
        .type("html")
        .send(
          shell(
            access
              ? "Solicita tu acceso"
              : signInPages[mode][0].replace(/\.$/, ""),
            "Tu cuenta privada de Essoria.",
            access ? contactBody(true) : signInBody(mode, state),
            "/" + mode,
            config.publicUrl,
            state,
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
    <title>Registro en WhatsApp Business · Essoria</title><link rel="stylesheet" href="/assets/essoria.css?v=4.1"><link rel="stylesheet" href="/assets/messages.css?v=3.0">
    ${state.diagnostics ? '<script src="/assets/diagnostics.js?v=1.0" defer></script>' : ""}
    <script type="module" src="/assets/whatsapp-signup.js?v=3.1"></script></head>
    <body class="mc-embedded" data-route="/app/whatsapp"><main><a href="/app/mensajes">← Volver a Mensajes</a>
    <section class="mc-provider"><img width="42" height="42" alt="" src="/assets/platforms/whatsapp.svg">
    <h1>Registra tu número en WhatsApp Business.</h1>
    <p>Meta te guiará para elegir una cuenta del negocio y verificar un número. Al volver podrás confirmar qué conectar en Essoria.</p>
    <p>Elige un número nuevo y disponible. Si tu número ya funciona con Cloud API, regresa y selecciona Conectar cuenta. Evita migrar un número que uses en otra aplicación o por QR.</p>
    <div id="app-notice" class="app-notice" role="status"></div>
    <button type="button" id="start-wa" disabled>Preparando conexión…</button>
    <small>Consulta el <a href="/privacidad">aviso de privacidad</a>. El registro se completa en la ventana de Meta.</small></section>
    </main></body></html>`),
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
        Object.keys(pages)
          .map((p) => "<url><loc>" + config.publicUrl + p + "</loc></url>")
          .join("") +
        "</urlset>",
    ),
  );
  return router;
}
