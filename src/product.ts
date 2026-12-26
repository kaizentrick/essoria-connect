import { brand, icon, startLink, type Availability } from "./home.js";

const photo =
  '<img src="/assets/art/tazas.webp" alt="Dos tazas de cerámica. A la izquierda, una azul con lunares blancos. A la derecha, una terracota lisa." width="760" height="380" loading="lazy">';
const voice =
  "Hola, ¿me apartas cuatro tazas azules? Paso por ellas el viernes a las seis de la tarde. ¡Gracias!";
const essoria = `<img width="17" height="17" alt="" src="${brand}/mark-light.svg">`;
const whatsapp =
  '<img src="/assets/platforms/whatsapp.svg" alt="" width="17" height="17">';

const messages = {
  ana: [
    "Ana Ruiz",
    "10:12",
    "¿Me apartas 12 tazas de cerámica, porfa? Paso el jueves a las 5 de la tarde y te pago ahí.",
  ],
  ines: ["Inés Luna", "10:46", "¿Tienes cuatro como la de la izquierda?"],
  julia: ["Julia Vidal", "11:03", voice],
  nube: [
    "Estudio Nube",
    "12:08",
    "Ya ajustamos el presupuesto. Esta es la versión final. Propuesta-tienda.pdf",
  ],
  leo: [
    "Leo Vega",
    "15:25",
    "¡Qué bueno que ya está listo! ¿A qué hora puedo pasar mañana?",
  ],
  equipo: [
    "Equipo de la tienda",
    "15:30",
    "Mañana abrimos de 10 de la mañana a 6 de la tarde.",
  ],
  cena: [
    "Club de lectura · Sofía",
    "16:32",
    "Cambio de planes. Nos vemos el sábado a las 8 de la noche en La Terraza. Ya reservé a mi nombre.",
  ],
} as const;

const examples: {
  id: string;
  label?: string;
  question: string;
  sources: (keyof typeof messages)[];
  reply: string;
}[] = [
  {
    id: "pedidos",
    label: "Pedidos de la semana",
    question: "Revisa mi WhatsApp. ¿Quién pasa por su pedido esta semana?",
    sources: ["ana", "julia", "leo"],
    reply: `<p>Dos personas ya confirmaron la hora.</p>
      <ul><li><strong>Ana Ruiz</strong> pasa el jueves a las 5 p. m. por 12 tazas de cerámica.</li>
      <li><strong>Julia Vidal</strong> pasa el viernes a las 6 p. m. por 4 tazas azules.</li></ul>
      <p>Falta acordar la hora con <strong>Leo</strong>. Preguntó si puede pasar mañana.</p>`,
  },
  {
    id: "ana",
    label: "Pago de Ana",
    question: "¿Qué acordé con Ana sobre el pago?",
    sources: ["ana"],
    reply:
      "<p>Ana te paga <strong>al recoger las 12 tazas de cerámica</strong>. Quedaron el jueves a las 5 de la tarde.</p><blockquote>«Paso el jueves a las 5 de la tarde y te pago ahí».</blockquote>",
  },
  {
    id: "ines",
    label: "Foto de Inés",
    question: "¿Cuál de las dos tazas quiere Inés?",
    sources: ["ines"],
    reply: `<a class="chat-photo" href="#fotos" aria-label="Ver la foto y el mensaje de Inés">${photo}</a>
    <p>La de la izquierda, <strong>azul con lunares blancos</strong>. Te preguntó si tienes cuatro disponibles.</p>`,
  },
  {
    id: "julia",
    label: "Audio de Julia",
    question: "¿Qué me pidió Julia en su nota de voz?",
    sources: ["julia"],
    reply: `<p>Quiere que le apartes <strong>cuatro tazas azules</strong>. Pasa por ellas el <strong>viernes a las 6 p. m.</strong></p>
      <a class="chat-attachment" href="#audios">${whatsapp} Escuchar el audio de Julia ${icon("down")}</a>`,
  },
  {
    id: "nube",
    label: "Propuesta en PDF",
    question: "Busca la última propuesta que me mandó Estudio Nube.",
    sources: ["nube"],
    reply:
      '<p>Encontré la <strong>versión final</strong> en el chat con Estudio Nube. La enviaron a las 12:08 después de ajustar el presupuesto.</p><div class="chat-attachment"><b>PDF</b> Propuesta-tienda.pdf</div>',
  },
  {
    id: "cena",
    label: "Cena del sábado",
    question: "¿Dónde quedamos para cenar en el grupo de lectura?",
    sources: ["cena"],
    reply:
      "<p>Cambiaron de lugar. Quedaron en <strong>La Terraza, el sábado a las 8 de la noche</strong>. La reservación está a nombre de Sofía.</p>",
  },
  {
    id: "leo",
    label: "Respuesta para Leo",
    question: "Prepara una respuesta para Leo. Mañana abrimos de 10 a 6.",
    sources: ["leo", "equipo"],
    reply:
      "<p>Leo preguntó a qué hora puede pasar mañana. Te dejo un <strong>borrador sin enviar</strong>.</p><blockquote>¡Hola, Leo! Mañana abrimos de 10 a 6. Tu pedido ya está listo. ¿A qué hora te queda bien pasar?</blockquote>",
  },
  {
    id: "total",
    question: "¿Cuántas tazas tengo que apartar en total?",
    sources: ["ana", "julia", "ines"],
    reply:
      "<p>Son <strong>16 tazas confirmadas</strong>. Ana pidió 12 y Julia 4.</p><p>Inés preguntó por otras 4. Si confirma, serían 20.</p>",
  },
  {
    id: "resumen",
    question: "¿Qué hay de nuevo en mis chats?",
    sources: ["ana", "julia", "ines", "leo", "nube", "cena"],
    reply:
      "<p><strong>Tienda.</strong> Ana y Julia confirmaron su horario. Inés preguntó si hay cuatro tazas azules y Leo espera saber a qué hora pasar.</p><p><strong>Trabajo.</strong> Estudio Nube mandó la propuesta final en PDF.</p><p><strong>Personal.</strong> La cena del sábado cambió a La Terraza.</p>",
  },
  {
    id: "transcripcion",
    question: "Transcribe la nota de voz de Julia.",
    sources: ["julia"],
    reply: `<p>Julia dijo «${voice}»</p>`,
  },
];

function composer(id: string, agent: string, placeholder: string) {
  return `<form class="chat-composer" autocomplete="off" hidden>
    <label for="${id}">${essoria} Essoria</label>
    <input id="${id}" placeholder="${placeholder}" aria-label="Pregunta a ${agent} sobre los chats de ejemplo" aria-describedby="demo-info" maxlength="240" autocomplete="off" spellcheck="false" required>
    <button type="submit" aria-label="Preguntar en la simulación de ${agent}">${icon("next")}</button>
  </form>`;
}

function conversation(example: (typeof examples)[number]) {
  return `<article data-example="${example.id}">
    <p class="chat-question" dir="auto">${example.question}</p>
    <details class="chat-sources">
      <summary>${essoria} Consultó WhatsApp con Essoria ${icon("right")}</summary>
      ${example.sources
        .map((id) => {
          const [name, time, text] = messages[id];
          return `<blockquote><strong>${name} · <time>${time}</time></strong>${text}</blockquote>`;
        })
        .join("")}
    </details>
    <div class="chat-reply">${example.reply}</div>
  </article>`;
}

const preview = `<figure class="product-chat" id="demo" aria-label="Simulación de ChatGPT con Essoria">
  <div class="chat-window">
    <div class="chat-rail" id="example-chats" hidden>
      <div class="rail-head">
        <img src="/assets/platforms/marks/openai.svg" alt="" width="27" height="27">
        <button type="button" data-sidebar aria-label="Cerrar lista de chats"><svg class="icon" viewBox="0 0 20 20" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><rect x="2" y="3" width="16" height="14" rx="3"/><path d="M8 3v14"/></svg></button>
      </div>
      <button class="new-chat" type="button">${icon("draft")} Nuevo chat</button>
      <p>Tus chats</p>
      ${examples
        .filter((e) => e.label)
        .map(
          (e) =>
            `<button type="button" data-chat="${e.id}">${e.label}</button>`,
        )
        .join("")}
      <div class="chat-owner"><span aria-hidden="true">MT</span><span>Marina Torres<small>Cuenta de ejemplo</small></span></div>
    </div>
    <div class="chat-main">
      <div class="chat-heading">
        <button type="button" data-sidebar aria-controls="example-chats" aria-label="Ver chats de ejemplo" hidden>${icon("menu")}</button>
        <h2>ChatGPT</h2>
        <span>${whatsapp} WhatsApp</span>
      </div>
      <div class="chat-log" role="region" aria-label="Preguntas y respuestas de ejemplo" tabindex="0">
        ${examples.map(conversation).join("")}
      </div>
      ${composer("chat-input", "ChatGPT", "Pregunta por un chat")}
    </div>
  </div>
  <figcaption id="demo-info">Simulación con chats ficticios. <span hidden>Escribe una pregunta o elige un chat. Tus preguntas se quedan en este navegador.</span></figcaption>
</figure>`;

const attachments = `<section class="product-media wrap" id="multimedia" aria-labelledby="media-title">
  <div class="mobile-copy">
    <p class="app-name"><img width="28" height="28" alt="" src="/assets/platforms/claude.svg">Claude</p>
    <h2 id="media-title">También desde tu celular.</h2>
    <p>¿Te llegó una foto o una nota de voz? Pregunta por ella en la app de tu agente sin ir a buscarla a WhatsApp.</p>
    <p>Para interpretar fotos necesitas un modelo con visión. Para resumir audios, uno que los entienda o pueda transcribirlos.</p>
    <a class="text-link" href="/agentes#cliente-claude">Conectar Claude ${icon("next")}</a>
  </div>
  <figure class="phone" aria-label="Ejemplo de una conversación en la app de Claude">
    <div class="phone-status" aria-hidden="true"><span>9:41</span><i></i>
      <svg viewBox="0 0 62 14" width="62" height="14" fill="currentColor"><path d="M0 12V9h3v3zm5 0V7h3v5zm5 0V5h3v7zm5 0V2h3v10zM22 4q8-7 16 0l-2 2q-6-5-12 0zm3 3q5-4 10 0l-2 2q-3-2-6 0zm3 3q2-2 4 0l-2 2z"/><rect x="41" y="2" width="18" height="10" rx="3" fill="none" stroke="currentColor"/><rect x="43" y="4" width="14" height="6" rx="1.5"/><rect x="60" y="5" width="1.5" height="4" rx=".7"/></svg>
    </div>
    <figcaption><img width="20" height="20" alt="" src="/assets/platforms/claude.svg">Claude</figcaption>
    <div class="phone-log" role="region" aria-label="Preguntas y respuestas en Claude" aria-live="polite">
    <div class="phone-chat" id="fotos">
      <p class="chat-question">¿Qué modelo eligió Inés en la foto?</p>
      <p>Eligió la <strong>taza azul con lunares blancos</strong> de la izquierda. Pregunta si tienes cuatro.</p>
      ${photo}
    </div>
    <div class="phone-chat" id="audios">
      <p class="chat-question">¿Y qué dice el audio de Julia?</p>
      <p>Te pide <strong>cuatro tazas azules</strong>. Pasa el viernes a las 6 de la tarde.</p>
      <audio controls preload="metadata" src="/assets/art/pedido.mp3" aria-label="Nota de voz de Julia, ejemplo de seis segundos" aria-describedby="transcript"></audio>
      <details><summary>Transcripción ${icon("down")}</summary><p id="transcript">${voice}</p></details>
    </div>
    </div>
    ${composer("phone-input", "Claude", "Responder a Claude")}
  </figure>
  <small>Ejemplo ficticio con imagen y voz generadas por IA.</small>
</section>`;

export function product(state: Availability) {
  return `<section class="product-intro wrap" aria-labelledby="product-title">
    <h1 id="product-title">Tu <span>WhatsApp</span> en ChatGPT y Claude.</h1>
    <p class="lead">Conecta Essoria y pregunta por tus mensajes, fotos y audios desde la computadora o el celular.</p>
    ${preview}
    <div class="product-actions">${startLink(state)}<a href="#como-funciona">Cómo funciona ${icon("down")}</a></div>
  </section>
  ${attachments}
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
      <details><summary>¿Mi agente puede abrir cualquier foto o audio? ${icon("down")}</summary><p>Necesita permiso de lectura, compatibilidad con el formato y que el archivo siga disponible en el canal. Las fotos y notas de voz de una sola vista quedan excluidas. También puede buscar videos y documentos. <a href="/guias/buscar-mensajes-whatsapp">Ver cómo buscar en WhatsApp</a>.</p></details>
      <details><summary>¿Qué pasa si se desconecta mi número? ${icon("down")}</summary><p>Essoria registra las interrupciones breves. Si hace falta volver a vincular el número, verás un aviso en tu cuenta. También puedes activar el correo en Mi cuenta.</p></details>
      <details><summary>¿El plan incluye el uso de mi IA? ${icon("down")}</summary><p>Tu proveedor de IA gestiona el modelo y su consumo por separado. <a href="/precios">Consulta los precios de Essoria</a> para una o varias líneas.</p></details>
    </div>
  </section>`;
}
