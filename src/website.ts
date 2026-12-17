import {
  brand,
  footer,
  header,
  home,
  icon,
  logo,
  pricing,
  startLink,
  type Availability,
} from "./home.js";
import express from "express";
import { fileURLToPath } from "node:url";
import type { Config } from "./config.js";
const guideList = `<div class="agent-guides">${[
  [
    "Muse",
    "Envía este mensaje a Muse. Abre el enlace que te responda e inicia sesión en Essoria.",
    "Conecta Essoria como servidor MCP en https://essoria.app/mcp y envíame el enlace OAuth para autorizar mis instancias de WhatsApp.",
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
      `<details id="cliente-${["muse", "openai", "claude", "grok"][index]}"><summary><img class="agent-logo" src="/assets/platforms/${["muse.svg", "openai.svg", "claude.svg", "grok.png"][index]}" width="32" height="32" alt="">${name}</summary><p>${help}</p><p class="guide-value">${value}</p><button type="button" class="secondary" data-guide-copy>${name === "Muse" ? "Copiar mensaje" : "Copiar URL"}</button></details>`,
  )
  .join("")}</div>`;
const agentGuide = `<h2>Conecta tu agente</h2><p>Elige tu agente. Al entrar en Essoria podrás seleccionar las instancias que le autorizas.</p>${guideList}`;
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
    <article class="reading-copy"><h2>Elige qué número compartir</h2><p>Cada instancia corresponde a un número de WhatsApp. Al conectar un agente con OAuth, le das acceso para leer y responder en las instancias que elijas. Puedes revocarlo desde tu cuenta.</p><h2>Tu teléfono sigue contigo</h2><p>La vinculación por QR utiliza WhatsApp Web mediante Baileys. Es un método no oficial y puede requerir volver a escanear el código si WhatsApp cierra la sesión.</p><h2>Historial y recibos</h2><p>Tu agente puede consultar los mensajes y archivos que WhatsApp haya sincronizado. Es posible que no vea todo el historial del teléfono. Para comprobar la entrega o lectura de un mensaje, consulta los recibos.</p><h2>Tu propio agente</h2><p>Elige un cliente que admita MCP remoto con OAuth. Tu proveedor de IA gestiona el modelo y su consumo.</p><a href="/agentes">Ver agentes ${icon("next")}</a></article>`,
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
          "Beta",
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
          "Previsto",
          "Todavía no se puede vincular una cuenta de Instagram.",
        ],
        [
          "facebook",
          "Facebook",
          "Previsto",
          "Todavía no se puede vincular una página de Facebook.",
        ],
      ]
        .map(
          ([src, name, status, copy, href, action]) =>
            `<section data-enter><div><img width="37" height="37" alt="" src="/assets/platforms/${src}.svg"><span>${status}</span></div><h2>${name}</h2><p>${copy}</p>${href ? `<a class="text-link" href="${href}">${action} ${icon("next")}</a>` : ""}</section>`,
        )
        .join("")}</div>
      <article class="reading-copy"><h2>¿Qué es MCP?</h2><p>Model Context Protocol es un estándar que permite a un agente consultar herramientas y datos externos. Essoria lo usa para que tu agente pueda trabajar con WhatsApp desde la interfaz que ya conoces.</p><h2>Code Mode · Experimental</h2><p>Los clientes compatibles pueden buscar operaciones y combinarlas en una ejecución aislada. Se aplican los mismos permisos de tu cuenta.</p><h2>Vinculación por QR</h2><p>Puedes seguir usando WhatsApp en tu teléfono. Esta conexión no es una integración oficial de Meta ni ofrece la coexistencia oficial de WhatsApp Business Platform.</p><a href="/seguridad">Consultar permisos ${icon("next")}</a></article>`,
    },
    "/agentes": {
      title: "Conecta tu agente",
      description:
        "Guías de conexión para ChatGPT, Claude, Grok y Muse con Essoria y WhatsApp.",
      body: `<div class="document-opening"><p class="eyebrow">Agentes</p><h1>Elige tu agente.</h1><p class="lead">Necesitas un cliente con MCP remoto y OAuth. La disponibilidad de conectores depende de tu plan y proveedor.</p></div>${guideList}<p class="guide-note">Cuando autorices la conexión, elige los números a los que podrá acceder el agente para leer y responder. <a href="/docs">Abrir la guía de conexión</a></p>`,
    },
    "/precios": {
      title: "Precios y plan de Essoria",
      description:
        "Essoria Inicio incluye un número de WhatsApp, hasta cinco conexiones de agente y mil solicitudes de envío por mes.",
      body: `<div class="document-opening"><p class="eyebrow">Precios</p><h1>Un plan para empezar.</h1><p class="lead">${state.signupOpen ? "Prueba Essoria durante siete días sin tarjeta." : "Solicita acceso para conectar tu número con la IA que ya utilizas."}</p></div>
    ${pricing(state)}
    <article class="reading-copy"><h2>Qué cuenta como envío</h2><p>El límite se calcula por mes natural UTC. Se cuenta cada solicitud única admitida, aunque el resultado sea incierto. Consultar mensajes y recibos no consume envíos. No se permiten campañas masivas.</p>
    <h2>Qué necesitas</h2><p>Un teléfono con WhatsApp, otra pantalla para mostrar el QR y un agente compatible con MCP. El plan no incluye un modelo de IA, Instagram ni Facebook.</p>
    <h2>Suscripción y cancelación</h2><p>${state.paidPlan ? 'Puedes activar la suscripción desde <a href="/app/cuenta#facturacion">Mi cuenta</a>.' : "Cuando se habiliten los cobros podrás activar la suscripción desde tu cuenta."} El precio está en dólares estadounidenses. Antes de pagar verás el importe y los impuestos aplicables. La renovación es mensual y puedes cancelar en el portal de Stripe.</p><a href="/contacto">Consultar al equipo ${icon("next")}</a></article>`,
    },
    "/docs": {
      title: "Guía de conexión",
      description:
        "Aprende a vincular tu número por QR, conectar un agente y hacer tu primera consulta en Essoria.",
      body: `<div class="document-opening"><p class="eyebrow">Guía de conexión</p><h1>Vincula WhatsApp.</h1><p class="lead">Ten a mano tu teléfono y abre Essoria en otra pantalla para escanear el código.</p></div>
    <div class="document-columns"><aside><h2>Accede a Essoria</h2><p>¿Ya tienes cuenta? <a href="/entrar">Inicia sesión</a> para abrir tu espacio.</p>${startLink(state)}</aside>
    <article><h2>1. Crea una instancia</h2><p>Abre <a href="/app/conexiones">Instancias</a>, pulsa Nueva instancia, escribe un nombre y muestra el QR. Cada instancia representa un número.</p><h2>2. Escanea el QR</h2><p>En WhatsApp abre Dispositivos vinculados, elige Vincular un dispositivo y apunta al código. Si caduca, solicita uno nuevo. No lo compartas con nadie.</p><h2>3. Autoriza a tu agente</h2><p>Abre <a href="/agentes">Agentes</a> y sigue la guía de tu cliente. En la pantalla de autorización, selecciona los números que podrá consultar y usar para enviar mensajes.</p><h2>4. Prueba una consulta</h2><p>Pide a tu agente que resuma el último chat sincronizado. La cantidad de historial disponible depende de WhatsApp.</p><a href="/contacto">Necesito ayuda ${icon("next")}</a></article></div>`,
    },

    "/seguridad": {
      title: "Permisos claros. Datos bajo control.",
      description:
        "Cómo Essoria separa cuentas, protege credenciales y permite revocar accesos y eliminar datos.",
      body: `<div class="document-opening"><h1>El acceso se concede.<br>Y también se retira.</h1><p class="lead">Cada agente recibe acceso a las instancias que autorizas. Tú decides qué puede consultar, enviar o administrar.</p></div><article class="reading-copy"><h2>Separación en el servidor</h2><p>Los permisos se verifican en cada operación, tanto en MCP estándar como dentro de Code Mode. Cambiar el nombre de una cuenta en una petición no concede acceso a otra.</p><h2>Qué se cifra</h2><p>Las credenciales de WhatsApp, las claves Signal, los registros originales de mensajes y las autorizaciones OAuth se guardan con cifrado autenticado. El texto consultable y los índices de contactos, chats y recibos no están cifrados dentro de SQLite. El servidor y las copias deben estar protegidos.</p><h2>Code Mode aislado</h2><p>El código del agente se ejecuta en WebAssembly con límites de memoria, tiempo y llamadas. No recibe acceso al sistema de archivos, a la red general ni a las credenciales. Las acciones pasan por la misma validación y permisos que MCP.</p><h2>Pausar, revocar y eliminar</h2><p>Puedes revocar una conexión sin detener WhatsApp; pausar la conexión conservando la sesión; o desvincular el dispositivo. Eliminar tu cuenta retira su acceso y borra sus registros locales. Si WhatsApp no responde al cierre, la app te indicará cómo retirar el dispositivo desde tu teléfono.</p><h2>Una conexión no oficial</h2><p>La vinculación QR usa Baileys y WhatsApp Web. Essoria no está afiliada a Meta, no ofrece un sello oficial ni garantiza que WhatsApp mantenga una sesión abierta indefinidamente.</p><a href="/privacidad">Consultar privacidad y retención →</a></article>`,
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
    "/privacidad": {
      title: "Privacidad",
      description:
        "Datos utilizados por Essoria, separación de cuentas, eliminación y límites de la versión beta.",
      body: `<div class="document-opening"><h1>Privacidad en Essoria.</h1><p>Versión del 31 de octubre de 2026. Información de la beta.</p></div><article class="reading-copy"><h2>Responsable y contacto</h2><p>Essoria es un producto de KaizenTrick. Para consultas sobre tus datos o solicitudes de derechos, utiliza <a href="/contacto">el formulario de contacto</a> y conserva tu referencia. Los datos fiscales y la información comercial completa se confirmarán antes de habilitar ventas.</p><h2>Datos que utiliza el servicio</h2><p>Correo, nombre, contraseña protegida con derivación criptográfica, sesiones de acceso, credenciales de los dispositivos que vinculas, contactos, chats, mensajes sincronizados y recibos. Las conexiones de agentes se guardan por su huella y con sus permisos, caducidad y uso observado.</p><h2>Para qué se utilizan</h2><p>Autenticarte, mantener tu conexión, responder a operaciones que autorizas, gestionar permisos y resolver consultas. Essoria no incluye un modelo de IA. El contenido que tu agente solicite será tratado también por el proveedor que tú elijas, conforme a sus propias condiciones.</p><h2>Terceros y almacenamiento</h2><p>El servicio está autoalojado en la infraestructura de KaizenTrick. Cloudflare facilita el acceso HTTPS por túnel y Stripe se prevé para el cobro. WhatsApp es un servicio externo con sus propias reglas. No presentamos la conexión QR como una API oficial.</p><h2>Eliminación y copias</h2><p>Puedes eliminar tu cuenta desde la app, con confirmación y contraseña. Se retiran las sesiones y claves y se eliminan sus registros de la base activa. Las copias de recuperación cifradas pueden conservar una versión previa durante un máximo de 30 días. Los registros que un procesador de pagos deba conservar se rigen por sus obligaciones aplicables.</p><h2>Protección y límites</h2><p>Se cifran las credenciales y registros originales; el texto buscable y los índices no están cifrados dentro de la base. El QR y las claves no se guardan en el almacenamiento del navegador. No se utilizan rastreadores publicitarios en esta versión.</p></article>`,
    },
    "/terminos": {
      title: "Términos de la beta",
      description:
        "Condiciones de uso de Essoria, acceso por QR, permisos, facturación y límites de la beta.",
      body: `<div class="document-opening"><h1>Condiciones para conectar.</h1><p>Versión del 31 de octubre de 2026. Beta de Essoria.</p></div><article class="reading-copy"><h2>Tu cuenta y tus permisos</h2><p>Debes tener autorización sobre el número que vinculas y el contenido al que das acceso. Conserva tu contraseña en privado. Las acciones de tus agentes están bajo los permisos y las instrucciones que tú les concedas.</p><h2>Qué ofrece la beta</h2><p>Conexión QR a WhatsApp y herramientas para clientes MCP compatibles. El acceso de prueba dura siete días desde el registro cuando esté habilitado. Se limita a un número, cinco conexiones de agente y 1.000 solicitudes únicas de envío por mes natural UTC, incluyendo resultados inciertos. No incluye consumo de IA ni redes previstas.</p><h2>Uso permitido</h2><p>No uses el servicio para mensajes masivos no solicitados, fraude, suplantación, acoso o acceso a cuentas ajenas. Cumple las condiciones de WhatsApp y respeta la voluntad de los destinatarios. Tener acceso técnico a un grupo o contacto no autoriza cualquier tratamiento o mensaje.</p><h2>Disponibilidad</h2><p>La beta puede requerir volver a vincular el teléfono y no garantiza historial completo ni disponibilidad continua. La aceptación por el transporte, entrega y lectura son estados distintos. No se deben reintentar automáticamente envíos con resultado incierto.</p><h2>Suscripción futura</h2><p>La propuesta inicial es USD 10 al mes por un número. No se realizan cobros mientras no esté habilitada la facturación. Antes del pago se mostrarán importe, periodicidad e impuestos aplicables; la renovación y cancelación se gestionarán desde Stripe. No se activan derechos por volver a una página de éxito: se verifica el estado del pago en el servidor.</p><h2>Cerrar la cuenta</h2><p>Puedes revocar agentes, pausar WhatsApp o eliminar tu cuenta. Si no se puede retirar el dispositivo remotamente, deberás hacerlo desde WhatsApp → Dispositivos vinculados. Para incidencias y solicitudes de cancelación o reembolso, usa <a href="/contacto">Contacto</a>.</p></article>`,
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
    app || path === "/entrar" || path === "/registro"
      ? '<meta name="robots" content="noindex">'
      : `<meta property="og:title" content="${esc(title)} · Essoria">
    <meta property="og:type" content="website"><meta property="og:url" content="${url}"><meta property="og:site_name" content="Essoria">
    <meta property="og:description" content="${esc(description)}"><meta property="og:image" content="${card}"><meta property="og:image:width" content="1200"><meta property="og:image:height" content="630"><meta property="og:image:alt" content="Essoria · Conecta tu IA con WhatsApp"><meta name="twitter:card" content="summary_large_image">`;
  return `<!doctype html><html lang="es"><head>
    <meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
    <title>${esc(title)} · Essoria</title><meta name="description" content="${esc(description)}">
    <link rel="canonical" href="${url}">${metadata}
    <meta name="theme-color" content="${app ? "#0c3836" : "#ffffff"}">
    <link rel="icon" href="${brand}/favicon-32.png"><link rel="icon" type="image/svg+xml" href="${brand}/mark-light.svg">
    <link rel="apple-touch-icon" href="${brand}/apple-touch-icon.png">
    ${app ? '<link rel="stylesheet" href="/assets/essoria.css?v=0.3.0-avisos-dot">' : '<link rel="preload" href="/assets/fonts/geist-latin.woff2" as="font" type="font/woff2" crossorigin><link rel="stylesheet" href="/assets/home.css?v=2.1"><script src="/assets/home.js?v=2.1" defer></script>'}
    ${app || ["/producto", "/estado", "/agentes", "/contacto", "/solicitar-acceso", "/registro", "/entrar"].includes(path) ? '<script src="/assets/essoria.js?v=2.1" defer></script>' : ""}
  </head><body data-route="${path}"><a class="skip-link" href="#main">Saltar al contenido</a>
  ${app ? `<header class="site-header"><a href="/" aria-label="Essoria, inicio">${logo("dark")}</a></header>` : header(path, state)}
  <main id="main"${path === "/" || app ? "" : ' class="page wrap"'}>${body}</main>
  ${app ? `<footer class="site-footer"><div>${logo("dark")}<p>Un producto de KaizenTrick.</p></div><nav aria-label="Información"><a href="/seguridad">Seguridad</a><a href="/estado">Estado</a><a href="/contacto">Contacto</a><a href="/privacidad">Privacidad</a><a href="/terminos">Términos</a></nav><p class="footer-disclosure">WhatsApp QR utiliza un dispositivo vinculado mediante un transporte no oficial. Essoria no está afiliada a WhatsApp ni a Meta.</p></footer>` : footer}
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

function authBody(mode: string, state: Availability) {
  if (mode === "registro" && !state.signupOpen) return contactBody(true);
  const register = mode === "registro";
  return `<div class="auth-layout"><div><h1>${register ? "Crea tu cuenta." : "Inicia sesión."}</h1><p class="lead">${register ? "Prueba Essoria durante siete días sin tarjeta." : "Gestiona tus números de WhatsApp y los permisos de tus agentes."}</p><p>Para vincular WhatsApp por QR necesitarás otra pantalla además de tu teléfono.</p><a href="/docs">Leer la guía antes de empezar →</a></div><form method="post" id="auth-form" class="account-form" data-mode="${mode}">${register ? '<label for="name">Tu nombre o negocio</label><input id="name" name="name" autocomplete="organization" minlength="2" maxlength="80" required>' : ""}<label for="email">Correo</label><input id="email" name="email" type="email" autocomplete="email" required maxlength="200"><label for="password">Contraseña</label><input id="password" name="password" type="password" autocomplete="${register ? "new-password" : "current-password"}" required minlength="8" maxlength="200" aria-describedby="password-help"><p id="password-help">Usa al menos 8 caracteres. Puedes usar un gestor de contraseñas.</p>${register ? '<label class="check-row"><input type="checkbox" name="acceptedTerms" required><span> Acepto los <a href="/terminos">términos</a> y la <a href="/privacidad">privacidad</a> de la beta.</span></label>' : ""}<button class="button primary" type="submit" disabled>${register ? "Crear mi cuenta" : "Entrar"}</button><p id="form-status" role="status"></p><noscript>Activa JavaScript para continuar.</noscript><div class="auth-links"><a href="${register ? "/entrar" : state.signupOpen ? "/registro" : "/solicitar-acceso"}">${register ? "Ya tengo cuenta" : state.signupOpen ? "Crear una cuenta" : "Solicitar acceso"}</a><a href="/contacto">Necesito ayuda</a></div></form></div>`;
}
const appBody = `<template id="agent-guide">${agentGuide}</template><div class="workspace-heading"><h1>Mi espacio</h1><p id="account-identity">Cargando tu cuenta…</p><button id="sign-out" type="button">Cerrar sesión</button></div><div class="workspace-layout"><nav class="workspace-nav" aria-label="Mi cuenta"><a href="/app/conexiones">Instancias</a><a href="/app/agentes">Agentes</a><a href="/app/cuenta">Mi cuenta</a></nav><div class="workspace-panel"><p id="app-notice" role="status" class="app-notice"></p><div id="workspace-content"><p role="status">Consultando el estado actual…</p></div></div></div>`;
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
      maxAge: "1h",
    }),
  );
  for (const [path, p] of Object.entries(pages))
    router.get(path, (_req, res) =>
      res
        .type("html")
        .send(
          shell(p.title, p.description, p.body, path, config.publicUrl, state),
        ),
    );
  router.get("/app/facturacion", (_req, res) =>
    res.redirect("/app/cuenta#facturacion"),
  );
  router.get("/recuperar", (_req, res) => res.redirect("/contacto"));
  for (const mode of ["entrar", "registro"])
    router.get("/" + mode, (_req, res) =>
      res
        .type("html")
        .send(
          shell(
            mode === "entrar"
              ? "Entrar"
              : state.signupOpen
                ? "Crear cuenta"
                : "Solicita tu acceso",
            "Tu cuenta privada de Essoria.",
            authBody(mode, state),
            "/" + mode,
            config.publicUrl,
            state,
          ),
        ),
    );
  for (const path of ["/app", "/app/conexiones", "/app/agentes", "/app/cuenta"])
    router.get(path, (_req, res) =>
      res
        .set("X-Robots-Tag", "noindex")
        .type("html")
        .send(
          shell(
            "Mi espacio",
            "Tu cuenta privada de Essoria.",
            appBody,
            path,
            config.publicUrl,
            state,
          ),
        ),
    );
  router.get("/robots.txt", (_req, res) =>
    res
      .type("text")
      .send(
        `User-agent: *\nAllow: /\nDisallow: /app\nDisallow: /api\nDisallow: /operator\nDisallow: /mcp\nSitemap: ${config.publicUrl}/sitemap.xml\n`,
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
