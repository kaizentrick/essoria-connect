import { icon, motionToggle, startLink, type Availability } from "./home.js";

const samples = [
  {
    name: "Acuerdos",
    symbol: "tasks",
    contact: "Ana Ruiz",
    initials: "AR",
    agent: "ChatGPT",
    logo: "marks/openai",
    chat: [
      ["10:12", "¿Me apartas 12 tazas de cerámica?"],
      ["10:14", "Claro. ¿Pasas el jueves a las 5 de la tarde?"],
      ["10:15", "¡Perfecto! Te pago cuando las recoja."],
    ],
    prompt: "¿Qué acordé con Ana?",
    answer:
      "Ana pasará el <strong>jueves a las 5:00&nbsp;p.&nbsp;m.</strong> por 12 tazas de cerámica. Te pagará al recogerlas.",
    detail: "Pendiente",
    result: "Apartar las 12 tazas.",
  },
  {
    name: "Archivos",
    symbol: "guide",
    contact: "Estudio Nube",
    initials: "EN",
    agent: "Codex",
    logo: "codex-color",
    chat: [
      ["12:04", "Ajustamos la propuesta de la tienda."],
      ["12:06", "¿Me pasas la versión final?"],
      ["12:08", "Propuesta-tienda.pdf"],
    ],
    prompt: "Busca la última propuesta de Nube.",
    answer:
      "Encontré el PDF que envió <strong>Estudio Nube</strong> a las 12:08, justo después de que pediste la versión final.",
    detail: "Documento",
    result: "Propuesta-tienda.pdf",
  },
  {
    name: "Respuestas",
    symbol: "draft",
    contact: "Leo Vega",
    initials: "LV",
    agent: "Claude",
    logo: "claude",
    chat: [
      ["15:20", "¿Ya quedó mi pedido?"],
      ["15:24", "¡Sí! Ya está listo para recoger."],
      ["15:25", "¿A qué hora puedo pasar mañana?"],
    ],
    prompt: "Prepara una respuesta. Abrimos de 10 a 6.",
    answer:
      "Puedes confirmar el horario y preguntarle qué hora le queda mejor.",
    detail: "Borrador sin enviar",
    result:
      "¡Hola, Leo! Mañana abrimos de 10 a 6. ¿A qué hora te viene bien pasar?",
  },
] as const;

const preview = `<figure class="tour" aria-label="Ejemplos de WhatsApp con IA">
  <div class="tour-bar" hidden>
    <div class="tour-choices" role="group" aria-label="Elige un ejemplo">
      ${samples.map((s, i) => `<button type="button" aria-pressed="${i === 0}" aria-controls="example-${i}">${icon(s.symbol)}${s.name}</button>`).join("")}
    </div>
    ${motionToggle}
  </div>
  <div class="tour-cases">${samples
    .map(
      (s, i) => `<div id="example-${i}" class="tour-case"${i ? " hidden" : ""}>
    <section class="tour-source" aria-label="Conversación en WhatsApp">
      <div class="tour-profile"><span aria-hidden="true">${s.initials}</span>
        <div><h2>${s.contact}</h2><p><img src="/assets/platforms/whatsapp.svg" alt="" width="15" height="15">WhatsApp</p></div>
      </div>
      <div class="tour-messages">${s.chat.map(([time, line], j) => `<p${j === 1 ? ' class="tour-out"' : ""}>${i === 1 && j === 2 ? icon("guide") : ""}${line} <time>${time}</time></p>`).join("")}</div>
    </section>
    <section class="tour-result" aria-label="Consulta y resultado">
      <div class="tour-profile"><img src="/assets/platforms/${s.logo}.svg" alt="" width="36" height="36">
        <div><h2>${s.agent}</h2><p>Conectado a Essoria</p></div>
      </div>
      <p class="tour-prompt">${s.prompt}</p>
      <div class="tour-reply">
        <p>${s.answer}</p>
        <div><strong>${s.detail}</strong><p>${s.result}</p></div>
      </div>
    </section>
  </div>`,
    )
    .join("")}</div>
  <figcaption>Conversaciones de ejemplo. No se envían mensajes.</figcaption>
</figure>`;

export function product(state: Availability) {
  return `<section class="product-intro wrap" aria-labelledby="product-title">
    <h1 id="product-title">Pregúntale a <span>tus chats.</span></h1>
    <p class="lead">Con Essoria, tu agente de IA puede encontrar acuerdos, buscar archivos y preparar respuestas en WhatsApp.</p>
    <div class="product-actions">${startLink(state)}<a href="#como-funciona">Cómo funciona ${icon("down")}</a></div>
    ${preview}
  </section>
  <section id="como-funciona" class="setup" aria-labelledby="product-setup">
    <div class="wrap section setup-grid">
      <div class="setup-copy">
        <p class="eyebrow">Cómo funciona</p>
        <h2 id="product-setup">Tú eliges qué puede hacer tu agente.</h2>
        <a class="text-link" href="/docs">Ver guía de conexión ${icon("next")}</a>
      </div>
      <ol class="steps">
        <li data-enter><span>01</span><div><h3>Vincula WhatsApp</h3><p>Escanea el QR desde Dispositivos vinculados. Tu número sigue funcionando en el teléfono. El enlace con Baileys es un método no oficial y puede implicar restricciones o la suspensión de tu número.</p><a class="text-link" href="/guias/whatsapp-qr-o-api">Comparar QR y API oficial ${icon("next")}</a></div></li>
        <li data-enter><span>02</span><div><h3>Conecta el agente que usas</h3><p>Añade Essoria a ChatGPT, Claude, Codex u otro cliente compatible con MCP. Inicia sesión en Essoria para autorizar el acceso por OAuth.</p><a class="text-link" href="/agentes">Elegir agente ${icon("next")}</a></div></li>
        <li data-enter><span>03</span><div><h3>Elige qué compartir</h3><p>Selecciona las cuentas que podrá consultar. Los envíos por QR y las respuestas en canales oficiales de Meta se autorizan por separado. Puedes revocar el acceso en cualquier momento.</p><a class="text-link" href="/seguridad">Revisar permisos ${icon("next")}</a></div></li>
      </ol>
    </div>
  </section>
  <section class="product-meta wrap" aria-labelledby="product-meta-title">
    <div>
      <div class="product-logos">${["instagram", "facebook", "whatsapp"].map((logo) => `<img width="34" height="34" alt="" src="/assets/platforms/${logo}.svg">`).join("")}</div>
      <h2 id="product-meta-title">Canales oficiales de Meta</h2>
      <p>Instagram profesional, Messenger y WhatsApp Business están en prueba privada. Deja tu correo para solicitar una invitación.</p>
    </div>
    <a class="button secondary" href="/acceso-meta">Solicitar acceso temprano ${icon("next")}</a>
  </section>
  <section class="wrap section faq" aria-labelledby="product-questions">
    <div><p class="eyebrow">Preguntas frecuentes</p><h2 id="product-questions">Antes de conectar.</h2><a class="text-link" href="/guias">Explorar las guías ${icon("next")}</a></div>
    <div class="faqs">
      <details><summary>¿Mi agente puede ver todos mis chats? ${icon("down")}</summary><p>Solo puede consultar las cuentas que autorices y los mensajes disponibles en Essoria. La sincronización depende de cada canal y puede ser parcial.</p></details>
      <details><summary>¿Puedo trabajar con archivos y audios? ${icon("down")}</summary><p>Tu agente puede localizar fotos, audios, videos y documentos. Abrirlos o enviarlos depende del canal, los permisos y la compatibilidad del agente. <a href="/guias/buscar-mensajes-whatsapp">Ver cómo buscar en WhatsApp</a>.</p></details>
      <details><summary>¿Qué pasa si se desconecta mi número? ${icon("down")}</summary><p>Essoria registra las interrupciones breves. Si hace falta volver a vincular el número, verás un aviso en tu cuenta. También puedes activar el correo en Mi cuenta.</p></details>
      <details><summary>¿El plan incluye el uso de mi IA? ${icon("down")}</summary><p>Tu proveedor de IA gestiona el modelo y su consumo por separado. <a href="/precios">Consulta los precios de Essoria</a> para una o varias líneas.</p></details>
    </div>
  </section>`;
}
