import { brand, icon, startLink, type Availability } from "./home.js";

import type { Translate } from "./locale.js";

export function productDemo(tr: Translate) {
  const photo = `<img src="/assets/art/tazas.webp" alt="${tr("Dos tazas de cerámica. A la izquierda, una azul con lunares blancos. A la derecha, una terracota lisa.", "Two ceramic mugs. A blue one with white polka dots on the left and a plain terracotta one on the right.")}" width="760" height="380" loading="lazy">`;
  const voice = tr(
    "Hola, ¿me apartas cuatro tazas azules? Paso por ellas el viernes a las seis de la tarde. ¡Gracias!",
    "Hi! Could you save four blue mugs for me? I’ll pick them up on Friday at six. Thanks!",
  );
  const essoria = `<img width="17" height="17" alt="" src="${brand}/mark-light.svg">`;
  const whatsapp =
    '<img src="/assets/platforms/whatsapp.svg" alt="" width="17" height="17">';

  const messages = {
    ana: [
      "Ana Ruiz",
      "10:12",
      tr(
        "¿Me apartas 12 tazas de cerámica, porfa? Paso el jueves a las 5 de la tarde y te pago ahí.",
        "Could you set aside 12 ceramic mugs for me? I’ll stop by on Thursday at 5 pm and pay you then.",
      ),
    ],
    ines: [
      "Inés Luna",
      "10:46",
      tr(
        "¿Tienes cuatro como la de la izquierda?",
        "Do you have four like the one on the left?",
      ),
    ],
    julia: ["Julia Vidal", "11:03", voice],
    nube: [
      "Estudio Nube",
      "12:08",
      tr(
        "Ya ajustamos el presupuesto. Esta es la versión final. Propuesta-tienda.pdf",
        "We adjusted the budget. Here’s the final version. Store-proposal.pdf",
      ),
    ],
    leo: [
      "Leo Vega",
      "15:25",
      tr(
        "¡Qué bueno que ya está listo! ¿A qué hora puedo pasar mañana?",
        "Great, it’s ready! What time can I stop by tomorrow?",
      ),
    ],
    equipo: [
      tr("Equipo de la tienda", "Shop team"),
      "15:30",
      tr(
        "Mañana abrimos de 10 de la mañana a 6 de la tarde.",
        "We’re open tomorrow from 10 am to 6 pm.",
      ),
    ],
    cena: [
      tr("Club de lectura · Sofía", "Book club · Sofía"),
      "16:32",
      tr(
        "Cambio de planes. Nos vemos el sábado a las 8 de la noche en La Terraza. Ya reservé a mi nombre.",
        "Change of plans. Let’s meet at La Terraza on Saturday at 8 pm. The reservation’s under my name.",
      ),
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
      label: tr("Pedidos de la semana", "This week’s orders"),
      question: tr(
        "Revisa WhatsApp. ¿Quién recoge su pedido esta semana?",
        "Check WhatsApp. Who’s picking up an order this week?",
      ),
      sources: ["ana", "julia", "leo"],
      reply: `<p>${tr("Dos personas ya confirmaron la hora.", "Two people have confirmed a pickup time.")}</p>
      <ul><li><strong>Ana Ruiz</strong> ${tr("pasa el jueves a las 5&nbsp;p.&nbsp;m. por 12 tazas de cerámica.", "is picking up 12 ceramic mugs on Thursday at 5&nbsp;pm.")}</li>
      <li><strong>Julia Vidal</strong> ${tr("pasa el viernes a las 6&nbsp;p.&nbsp;m. por 4 tazas azules.", "is picking up 4 blue mugs on Friday at 6&nbsp;pm.")}</li></ul>
      <p>${tr("Falta acordar la hora con", "You still need to set a time with")} <strong>Leo</strong>${tr(". Preguntó si puede pasar mañana.", ". He asked if he could come by tomorrow.")}</p>`,
    },
    {
      id: "ana",
      label: tr("Pago de Ana", "Ana’s payment"),
      question: tr(
        "¿Qué acordé con Ana sobre el pago?",
        "What did Ana and I agree on for payment?",
      ),
      sources: ["ana"],
      reply: `<p>${tr("Ana te paga", "Ana will pay you")} <strong>${tr("al recoger las 12 tazas de cerámica", "when she picks up the 12 ceramic mugs")}</strong>${tr(". Quedaron el jueves a las 5 de la tarde.", ". You agreed on Thursday at 5 pm.")}</p><blockquote>${tr("«Paso el jueves a las 5 de la tarde y te pago ahí».", "“I’ll stop by on Thursday at 5 pm and pay you then.”")}</blockquote>`,
    },
    {
      id: "ines",
      label: tr("Foto de Inés", "Inés’s photo"),
      question: tr(
        "¿Cuál de las dos tazas quiere Inés?",
        "Which of the two mugs does Inés want?",
      ),
      sources: ["ines"],
      reply: `<div class="chat-photo">${photo}</div>
    <p>${tr("La de la izquierda,", "The one on the left,")} <strong>${tr("azul con lunares blancos", "blue with white polka dots")}</strong>${tr(". Te preguntó si tienes cuatro disponibles.", ". She asked if you have four in stock.")}</p>`,
    },
    {
      id: "julia",
      label: tr("Audio de Julia", "Julia’s voice note"),
      question: tr(
        "¿Qué me pidió Julia en su nota de voz?",
        "What did Julia ask for in her voice note?",
      ),
      sources: ["julia"],
      reply: `<p>${tr("Quiere que le apartes", "She’d like you to set aside")} <strong>${tr("cuatro tazas azules", "four blue mugs")}</strong>${tr(". Pasa por ellas el", ". She’ll pick them up on")} <strong>${tr("viernes a las 6&nbsp;p.&nbsp;m.", "Friday at 6&nbsp;pm")}</strong></p>
      <div class="chat-attachment">${whatsapp} ${tr("Nota de voz de Julia · 0:06", "Julia’s voice note · 0:06")}</div>`,
    },
    {
      id: "nube",
      label: tr("Propuesta en PDF", "PDF proposal"),
      question: tr(
        "Busca la última propuesta que me mandó Estudio Nube.",
        "Find the latest proposal from Estudio Nube.",
      ),
      sources: ["nube"],
      reply: `<p>${tr("Encontré la", "I found the")} <strong>${tr("versión final", "final version")}</strong> ${tr("en el chat con Estudio Nube. La enviaron a las 12:08 después de ajustar el presupuesto.", "in your chat with Estudio Nube. They sent it at 12:08 after adjusting the budget.")}</p><div class="chat-attachment"><b>PDF</b> ${tr("Propuesta-tienda.pdf", "Store-proposal.pdf")}</div>`,
    },
    {
      id: "cena",
      label: tr("Cena del sábado", "Saturday dinner"),
      question: tr(
        "¿Dónde quedamos para cenar en el grupo de lectura?",
        "Where are we meeting for book club dinner?",
      ),
      sources: ["cena"],
      reply: `<p>${tr("Cambiaron de lugar. Quedaron en", "The venue changed. You’re meeting at")} <strong>${tr("La Terraza, el sábado a las 8 de la noche", "La Terraza on Saturday at 8 pm")}</strong>${tr(". La reservación está a nombre de Sofía.", ". The reservation is under Sofía’s name.")}</p>`,
    },
    {
      id: "leo",
      label: tr("Respuesta para Leo", "Reply to Leo"),
      question: tr(
        "Prepara una respuesta para Leo. Mañana abrimos de 10 a 6.",
        "Draft a reply to Leo. We’re open from 10 to 6 tomorrow.",
      ),
      sources: ["leo", "equipo"],
      reply: `<p>${tr("Leo preguntó a qué hora puede pasar mañana. Te dejo un", "Leo asked when he can stop by tomorrow. Here’s an")} <strong>${tr("borrador sin enviar", "unsent draft")}</strong>.</p><blockquote>${tr("¡Hola, Leo! Mañana abrimos de 10 a 6. Tu pedido ya está listo. ¿A qué hora te queda bien pasar?", "Hi Leo! We’re open from 10 to 6 tomorrow. Your order’s ready. When would you like to stop by?")}</blockquote>`,
    },
    {
      id: "total",
      question: tr(
        "¿Cuántas tazas tengo que apartar en total?",
        "How many mugs should I set aside in total?",
      ),
      sources: ["ana", "julia", "ines"],
      reply: `<p>${tr("Son", "You have")} <strong>${tr("16 tazas confirmadas", "16 mugs confirmed")}</strong>${tr(". Ana pidió 12 y Julia 4.", ". Ana ordered 12 and Julia ordered 4.")}</p><p>${tr("Inés preguntó por otras 4. Si confirma, serían 20.", "Inés asked about 4 more. If she confirms, that brings the total to 20.")}</p>`,
    },
    {
      id: "resumen",
      label: tr("Resumen de hoy", "Today’s summary"),
      question: tr(
        "¿Qué hay de nuevo en mis chats?",
        "What’s new in my chats?",
      ),
      sources: ["ana", "julia", "ines", "leo", "nube", "cena"],
      reply: `<p><strong>${tr("Tienda.", "Shop.")}</strong> ${tr("Ana y Julia confirmaron su horario. Inés preguntó si hay cuatro tazas azules y Leo espera saber a qué hora pasar.", "Ana and Julia confirmed pickup times. Inés asked about four blue mugs. Leo is waiting to hear when he can come by.")}</p><p><strong>${tr("Trabajo.", "Work.")}</strong> ${tr("Estudio Nube mandó la propuesta final en PDF.", "Estudio Nube sent the final proposal as a PDF.")}</p><p><strong>Personal.</strong> ${tr("La cena del sábado cambió a La Terraza.", "Saturday’s dinner moved to La Terraza.")}</p>`,
    },
    {
      id: "transcripcion",
      question: tr(
        "Transcribe la nota de voz de Julia.",
        "Transcribe Julia’s voice note.",
      ),
      sources: ["julia"],
      reply: `<p>${tr("Julia dijo «", "Julia said, “")}${voice}${tr("»", "”")}</p>`,
    },
  ];

  // The walkthrough has no focus targets. Only the separate phone accepts input.
  const scenes = examples.filter((example) => example.label);
  const chatPreview = `<figure class="product-chat" aria-label="${tr("Demostración de ChatGPT con Essoria", "ChatGPT demo with Essoria")}">
  <div class="chat-window">
    <div class="chat-rail" aria-hidden="true">
      <div class="rail-head">
        <img src="/assets/platforms/marks/openai.svg" alt="" width="27" height="27">
        <svg class="icon" viewBox="0 0 20 20" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.6"><rect x="2" y="3" width="16" height="14" rx="3"/><path d="M8 3v14"/></svg>
      </div>
      <div class="new-chat">${icon("draft")} ${tr("Nuevo chat", "New chat")}</div>
      <p>${tr("Tus chats", "Your chats")}</p>
      ${scenes.map((e) => `<div data-chat="${e.id}">${e.label}</div>`).join("")}
      <div class="chat-owner"><span>MT</span><span>Marina Torres<small>${tr("Cuenta de ejemplo", "Demo account")}</small></span></div>
    </div>
    <div class="chat-main">
      <div class="chat-heading">
        <h2>ChatGPT</h2>
        <span>${whatsapp} WhatsApp</span>
      </div>
      <div class="chat-log" aria-live="off">
        ${scenes
          .map(
            (e) => `<article data-example="${e.id}">
          <p class="chat-question">${e.question}</p>
          <div class="chat-trace">${essoria}<span aria-hidden="true">${tr("Consultando WhatsApp…", "Checking WhatsApp…")}</span><span>${tr("Consultó WhatsApp con Essoria", "Checked WhatsApp with Essoria")}</span></div>
          <div class="chat-reply">${e.reply}</div>
        </article>`,
          )
          .join("")}
      </div>
      <div class="chat-draft" aria-hidden="true">
        <span>${tr("Pregunta lo que quieras", "Ask anything")}</span>
        <svg width="18" height="20" viewBox="0 0 20 22" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round"><rect x="6.5" y="1.5" width="7" height="12" rx="3.5"/><path d="M3 10a7 7 0 0 0 14 0m-7 7v3.5"/></svg>
        <svg width="36" height="36" viewBox="0 0 36 36" fill="none"><circle cx="18" cy="18" r="18" fill="currentColor"/><path d="M10 16v4m4-9v14m4-11v8m4-10v12m4-8v4" stroke="var(--chat-background)" stroke-width="2" stroke-linecap="round"/></svg>
      </div>
    </div>
  </div>
  <figcaption>${tr("Conversaciones de ejemplo. No se envían mensajes.", "Sample conversations. No messages are sent.")}</figcaption>
</figure>`;

  const recording = tr("pedido.mp3", "pedido-en.mp3");
  // RMS envelopes of the six-second samples in 42 equally spaced bins.
  const levels =
    recording === "pedido.mp3"
      ? [
          2, 26, 25, 18, 18, 20, 17, 14, 15, 14, 18, 13, 11, 13, 16, 9, 2, 2,
          19, 18, 21, 22, 19, 17, 14, 22, 18, 14, 14, 14, 17, 17, 14, 16, 10, 5,
          12, 18, 10, 6, 2, 2,
        ]
      : [
          11, 23, 11, 2, 14, 18, 22, 19, 14, 5, 24, 16, 17, 19, 21, 14, 14, 11,
          16, 17, 3, 16, 11, 16, 14, 18, 15, 11, 20, 25, 19, 16, 23, 17, 4, 19,
          2, 18, 19, 14, 26, 2,
        ];
  const voiceNote = `<audio controls preload="metadata" src="/assets/art/${recording}" aria-label="${tr("Nota de voz de Julia, ejemplo de seis segundos", "Julia’s six-second sample voice note")}" aria-describedby="transcript"></audio>
<button type="button" class="voice-note" aria-label="${tr("Escuchar la nota de voz de Julia", "Play Julia’s voice note")}" hidden>
  <svg class="speaker" aria-hidden="true" viewBox="0 0 24 24" width="22" height="22" stroke="currentColor" stroke-width="1.8" fill="none" stroke-linecap="round" stroke-linejoin="round"><path d="M11 4 5.8 9H2v6h3.8L11 20zM15 9a4 4 0 0 1 0 6m3.5-9a8 8 0 0 1 0 12"/></svg>
  <svg class="envelope" aria-hidden="true" viewBox="0 0 168 30" width="168" height="30" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round"><path d="${levels.map((v, i) => `M${i * 4 + 2} ${15 - v / 2}v${v}`).join("")}"/></svg>
  <span aria-hidden="true">0:06</span>
</button>`;

  const attachments = `<section class="product-media wrap" aria-labelledby="media-title">
  <div class="mobile-copy">
    <p class="app-name"><img width="28" height="28" alt="" src="/assets/platforms/claude.svg">Claude</p>
    <h2 id="media-title">${tr("También desde tu celular.", "On your phone, too.")}</h2>
    <p>${tr("¿Te llegó una foto o una nota de voz? Pregunta por ella en la app de tu agente sin ir a buscarla a WhatsApp.", "Got a photo or voice note? Ask about it in your agent’s app without switching to WhatsApp.")}</p>
    <p>${tr("Para interpretar fotos necesitas un modelo con visión. Para resumir audios, uno que los entienda o pueda transcribirlos.", "For photos, choose a model with vision. For voice notes, it needs to understand or transcribe audio.")}</p>
    <a class="text-link" href="/agentes#cliente-claude">${tr("Conectar Claude", "Connect Claude")} ${icon("next")}</a>
  </div>
  <figure class="phone" id="multimedia" aria-label="${tr("Ejemplo de una conversación en la app de Claude", "Sample conversation in the Claude app")}">
    <div class="phone-screen">
      <div class="phone-status" aria-hidden="true"><span>9:41</span><i></i>
        <svg viewBox="0 0 78 14" width="78" height="14" fill="currentColor"><rect y="8" width="3.5" height="5" rx="1"/><rect x="5" y="6" width="3.5" height="7" rx="1"/><rect x="10" y="3" width="3.5" height="10" rx="1"/><rect x="15" y="0.5" width="3.5" height="12.5" rx="1"/><path d="M25 4Q34 -4 43 4l-2 2q-7-6-14 0zm3.25 3.25q5.75-5 11.5 0l-2 2q-3.75-3-7.5 0zm3.2 3.1q2.55-2.2 5.1 0L34 13z"/><rect x="50" y=".9" width="24" height="12" rx="3.5" fill="none" stroke="currentColor" opacity=".45"/><rect x="51.7" y="2.6" width="20.6" height="8.6" rx="2"/><path d="M75.5 4.5q3 2.5 0 5z" opacity=".55"/></svg>
      </div>
      <div class="phone-heading"><img width="21" height="21" alt="" src="/assets/platforms/claude.svg">Claude</div>
      <div class="phone-log" role="region" tabindex="0" aria-label="${tr("Preguntas y respuestas en Claude", "Questions and answers in Claude")}" aria-live="polite">
        <div class="phone-chat" id="fotos">
          <p class="chat-question">${tr("¿Qué modelo eligió Inés en la foto?", "Which mug did Inés pick in the photo?")}</p>
          <p>${tr("Eligió la", "She picked the")} <strong>${tr("taza azul con lunares blancos", "blue mug with white polka dots")}</strong> ${tr("de la izquierda. Pregunta si tienes cuatro.", "on the left. She wants to know if you have four.")}</p>
          ${photo}
        </div>
        <div class="phone-chat" id="audios">
          <p class="chat-question">${tr("¿Y qué dice el audio de Julia?", "What does Julia’s voice note say?")}</p>
          <p>${tr("Te pide", "She’d like")} <strong>${tr("cuatro tazas azules", "four blue mugs")}</strong>${tr(". Pasa el viernes a las 6 de la tarde.", ". She’ll pick them up on Friday at 6 pm.")}</p>
          ${voiceNote}
          <details><summary>${tr("Transcripción", "Transcript")} ${icon("down")}</summary><p id="transcript">${voice}</p></details>
        </div>
      </div>
      <form class="chat-composer" autocomplete="off" hidden>
        <input id="phone-input" placeholder="${tr("Responder a Claude", "Reply to Claude")}" aria-label="${tr("Pregunta a Claude sobre los chats de ejemplo", "Ask Claude about the sample chats")}" aria-describedby="phone-info" maxlength="240" autocomplete="off" spellcheck="false" required>
        <button type="submit" aria-label="${tr("Preguntar en la simulación de Claude", "Ask a question in the Claude demo")}">${icon("next")}</button>
      </form>
      <template>${examples
        .map(
          (e) => `<article data-example="${e.id}">
        <p class="chat-question" dir="auto"></p>
        <details class="chat-sources">
          <summary>${essoria} ${tr("Consultó WhatsApp con Essoria", "Checked WhatsApp with Essoria")} ${icon("right")}</summary>
          ${e.sources
            .map((id) => {
              const [name, time, text] = messages[id];
              return `<blockquote><strong>${name} · <time>${time}</time></strong>${text}</blockquote>`;
            })
            .join("")}
        </details>
        <div class="chat-reply">${e.reply}</div>
      </article>`,
        )
        .join("")}</template>
    </div>
  </figure>
  <small id="phone-info">${tr("Prueba con los chats de ejemplo. La imagen y la voz son ficticias.", "Try the sample chats. The image and voice are fictional.")}</small>
</section>`;

  function product(state: Availability) {
    return `<section class="product-intro wrap" aria-labelledby="product-title">
    <h1 id="product-title">${tr("Tu", "Your")} <span>WhatsApp</span> ${tr("en ChatGPT y Claude.", "in ChatGPT and Claude.")}</h1>
    <p class="lead">${tr("Conecta Essoria y pregunta por tus mensajes, fotos y audios desde la computadora o el celular.", "Connect Essoria and ask about your messages, photos and voice notes on your computer or phone.")}</p>
    <div id="demo">${chatPreview}</div>
    <div class="product-actions">${startLink(state)}<a href="#como-funciona">${tr("Cómo funciona", "How it works")} ${icon("down")}</a></div>
  </section>
  ${attachments}
  <section id="como-funciona" class="setup" aria-labelledby="product-setup">
    <div class="wrap section setup-grid">
      <div class="setup-copy">
        <p class="eyebrow">${tr("Cómo funciona", "How it works")}</p>
        <h2 id="product-setup">${tr("Tú eliges qué puede hacer tu agente.", "You decide what your agent can do.")}</h2>
        <a class="text-link" href="/docs">${tr("Ver guía de conexión", "View setup guide")} ${icon("next")}</a>
      </div>
      <ol class="steps">
        <li data-enter><span>01</span><div><h3>${tr("Vincula WhatsApp", "Link WhatsApp")}</h3><p>${tr("Escanea el QR desde Dispositivos vinculados. Tu número sigue funcionando en el teléfono. El enlace con Baileys es un método no oficial y puede implicar restricciones o la suspensión de tu número.", "Open Linked devices and scan the QR code. You can still use WhatsApp on your phone. Baileys is an unofficial client. Using it may get your number restricted or suspended.")}</p><a class="text-link" href="/guias/whatsapp-qr-o-api">${tr("Comparar QR y API oficial", "Compare QR and the official API")} ${icon("next")}</a></div></li>
        <li data-enter><span>02</span><div><h3>${tr("Conecta el agente que usas", "Connect your agent")}</h3><p>${tr("Elige tu agente en las guías de conexión de Essoria. Inicia sesión para autorizar el acceso.", "Find your agent in Essoria’s setup guides. Sign in to authorize access.")}</p><a class="text-link" href="/agentes">${tr("Elegir agente", "Choose an agent")} ${icon("next")}</a></div></li>
        <li data-enter><span>03</span><div><h3>${tr("Elige qué compartir", "Choose what to share")}</h3><p>${tr("Selecciona las cuentas que podrá consultar. Los envíos por QR y las respuestas en canales oficiales de Meta se autorizan por separado. Puedes revocar el acceso en cualquier momento.", "Select the accounts your agent can read. Sending via QR and replying on official Meta channels require separate permissions. You can revoke access at any time.")}</p><a class="text-link" href="/seguridad">${tr("Revisar permisos", "Review permissions")} ${icon("next")}</a></div></li>
      </ol>
    </div>
  </section>
  <section class="product-meta wrap" aria-labelledby="product-meta-title">
    <div>
      <div class="product-logos">${["instagram", "facebook", "whatsapp"].map((logo) => `<img width="34" height="34" alt="" src="/assets/platforms/${logo}.svg">`).join("")}</div>
      <h2 id="product-meta-title">${tr("Canales oficiales de Meta", "Official Meta channels")}</h2>
      <p>${tr("Instagram profesional, Messenger de Facebook y WhatsApp Business Platform, según los permisos de tu cuenta.", "Professional Instagram accounts, Facebook Messenger and WhatsApp Business Platform, depending on your account permissions.")}</p>
    </div>
    <a class="button secondary" href="/integraciones">${tr("Ver integraciones", "View integrations")} ${icon("next")}</a>
  </section>
  <section class="wrap section faq" aria-labelledby="product-questions">
    <div><p class="eyebrow">${tr("Preguntas frecuentes", "Frequently asked questions")}</p><h2 id="product-questions">${tr("Antes de conectar.", "Before you connect.")}</h2><a class="text-link" href="/guias">${tr("Explorar las guías", "Browse guides")} ${icon("next")}</a></div>
    <div class="faqs">
      <details><summary>${tr("¿Mi agente puede ver todos mis chats?", "Can my agent see all my chats?")} ${icon("down")}</summary><p>${tr("Solo puede consultar las cuentas que autorices y los mensajes disponibles en Essoria. La sincronización depende de cada canal y puede ser parcial.", "It can only access the accounts you authorize and the messages available in Essoria. Sync depends on the channel and may be incomplete.")}</p></details>
      <details><summary>${tr("¿Mi agente puede abrir cualquier foto o audio?", "Can my agent open any photo or voice note?")} ${icon("down")}</summary><p>${tr("Necesita permiso de lectura, compatibilidad con el formato y que el archivo siga disponible en el canal. Las fotos y notas de voz de una sola vista quedan excluidas. También puede buscar videos y documentos.", "It needs read access, support for the file format and a file that’s still available on the channel. View-once photos and voice notes are excluded. Your agent can also find videos and documents.")} <a href="/guias/buscar-mensajes-whatsapp">${tr("Ver cómo buscar en WhatsApp", "Learn how to search WhatsApp")}</a>.</p></details>
      <details><summary>${tr("¿Qué pasa si se desconecta mi número?", "What if my number disconnects?")} ${icon("down")}</summary><p>${tr("Essoria registra las interrupciones breves. Si hace falta volver a vincular el número, verás un aviso en tu cuenta. También puedes activar el correo en Mi cuenta.", "Essoria records brief interruptions. If you need to link your number again, you’ll see an alert in your account. You can turn on email alerts in My account.")}</p></details>
      <details><summary>${tr("¿El plan incluye el uso de mi IA?", "Does my plan cover AI usage?")} ${icon("down")}</summary><p>${tr("Tu proveedor de IA gestiona el modelo y su consumo por separado.", "Your AI provider manages the model and bills you separately.")} <a href="/precios">${tr("Consulta los precios de Essoria", "Check Essoria pricing")}</a> ${tr("para una o varias líneas.", "for one or more numbers.")}</p></details>
    </div>
  </section>`;
  }
  return { chatPreview, product };
}
