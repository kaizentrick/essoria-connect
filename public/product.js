// Only the fictional examples on /producto are searched. Nothing is sent or stored.
export function topic(question, previous) {
  const q = question
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
  if (
    /\b(envia|enviale|envialo|manda|mandale|mandalo|respondele|dile)\b/.test(q)
  )
    return "send";
  const words = q.split(" ");
  const names = ["ana", "julia", "ines", "leo", "nube"].filter((id) =>
    words.includes(id),
  );
  if (
    /\b(precios?|costo|cuesta|importe|direccion|telefono|numero|cobre|cobrar|cuanto|cuestan|dinero|pesos)\b/.test(
      q,
    )
  )
    return;
  if (
    !names.length &&
    /\b(dijo|pidio|escribio|mensajes? de|foto de|audio de|chat de) (?!el |la |hoy\b|sofia\b)[a-z]+/.test(
      q,
    )
  )
    return;
  if (
    /\b(transcribes?|transcribeme|transcribir|transcripcion|literal)\b/.test(q)
  )
    return !names.length || names.includes("julia")
      ? "transcripcion"
      : undefined;
  if (
    /\btazas\b/.test(q) &&
    (/\b(total|suma|juntas)\b/.test(q) ||
      (!names.length &&
        words.includes("cuantas") &&
        !["ines", "ana", "julia", "transcripcion"].includes(previous)))
  )
    return "total";
  if (names.length > 1)
    return names.every((n) => ["ana", "julia", "leo"].includes(n))
      ? "pedidos"
      : undefined;
  if (names.length) return names[0];
  if (/\b(audio|audios|voz|nota|escucha|escuchar|viernes)\b/.test(q))
    return "julia";
  if (/\b(fotos?|imagen|imagenes|modelo|color|izquierda|lunares)\b/.test(q))
    return "ines";
  if (
    /\b(pdf|presupuesto|archivos?|documentos?|propuesta|cotizacion|estudio)\b/.test(
      q,
    )
  )
    return "nube";
  if (/\b(cenar|cena|grupo|sabado|lectura|sofia|reserva|reservacion)\b/.test(q))
    return "cena";
  if (/\b(pago|paga|pagara|pagar|jueves|12|doce)\b/.test(q)) return "ana";
  if (/\b(responder|respuesta|contestar|borrador|horario|abrimos)\b/.test(q))
    return "leo";
  if (
    /\b(pedidos|pendientes?|semana|recogen|pasan|confirmaron|quienes)\b/.test(q)
  )
    return "pedidos";
  if (
    /\b(resumen|resume|resumeme|resumir|novedades|nuevo|escribio|escribieron|chats|mensajes|paso hoy)\b/.test(
      q,
    )
  )
    return "resumen";
  if (
    previous &&
    /^(y )?(cuando|a que hora|que dia|cuantas( tazas)?|que)( (me )?(pidio|recoge|viene|pasa|dijo|acordamos|quedamos|necesita|quiere))?$/.test(
      q,
    )
  )
    return previous === "transcripcion" ? "julia" : previous;
  if (/\b(tazas|recoger|pedido)\b/.test(q)) return "pedidos";
}

function walkthrough(root) {
  const motion = matchMedia("(prefers-reduced-motion: reduce)");
  const turns = [...root.querySelectorAll("[data-example]")];
  const chats = root.querySelectorAll("[data-chat]");
  const draft = root.querySelector(".chat-draft span");
  const placeholder = draft.textContent;
  let timer,
    index = 0;

  // Keep line breaks stable while words arrive, including inside emphasis and lists.
  for (const turn of turns) {
    const reply = turn.querySelector(".chat-reply");
    const walker = document.createTreeWalker(reply, NodeFilter.SHOW_TEXT);
    const nodes = [];
    while (walker.nextNode()) nodes.push(walker.currentNode);
    let ms = 950;
    for (const node of nodes) {
      const words = node.textContent.match(/\s*\S+\s*/g);
      if (!words) continue;
      // Reveal list markers, quotes and whole file chips with their first word.
      const group = node.parentElement.closest(
        "li, blockquote, .chat-attachment",
      );
      if (group && !group.style.getPropertyValue("--arrival"))
        group.style.setProperty("--arrival", ms + "ms");
      if (group?.classList.contains("chat-attachment")) continue;
      node.replaceWith(
        ...words.map((word) => {
          const part = document.createElement("span");
          part.textContent = word;
          part.style.setProperty("--arrival", ms + "ms");
          ms += /[.?!]\s*$/.test(word) ? 105 : 39;
          return part;
        }),
      );
    }
  }

  function next() {
    const old = turns[index];
    old.classList.remove("current", "leaving");
    chats[index].classList.remove("current");
    index = (index + 1) % turns.length;
    start();
  }
  function start() {
    clearTimeout(timer);
    draft.textContent = placeholder;
    draft.classList.remove("typing");
    turns[index].classList.remove("leaving");
    root.classList.toggle("playing", !motion.matches);
    if (motion.matches) return;
    turns[index].classList.add("current");
    chats[index].classList.add("current");
    const upcoming =
      turns[(index + 1) % turns.length].querySelector(
        ".chat-question",
      ).textContent;
    let i = 0;
    function type() {
      draft.classList.add("typing");
      draft.textContent = upcoming.slice(0, ++i);
      if (i < upcoming.length) timer = setTimeout(type, 39);
      else
        timer = setTimeout(() => {
          turns[index].classList.add("leaving");
          timer = setTimeout(next, 280);
        }, 440);
    }
    timer = setTimeout(type, 7600);
  }
  motion.addEventListener("change", start);
  start();
}

function phoneDemo(phone) {
  const log = phone.querySelector(".phone-log");
  const form = phone.querySelector("form");
  const field = form.querySelector("input");
  const examples = phone.querySelector("template").content;
  let previous = "julia";
  form.onsubmit = (event) => {
    event.preventDefault();
    const prompt = field.value.trim();
    if (!prompt) return;
    const id = topic(prompt, previous);
    const example = examples.querySelector('[data-example="' + id + '"]');
    const turn = example?.cloneNode(true) ?? document.createElement("article");
    if (example) previous = id;
    else {
      const question = document.createElement("p");
      question.className = "chat-question";
      question.dir = "auto";
      const answer = document.createElement("p");
      answer.textContent =
        id === "send"
          ? "Esta demo no envía mensajes. Puedes pedirme un borrador para Leo."
          : "No encontré ese dato en los chats de ejemplo. Prueba con el pedido de Ana, la foto de Inés o el audio de Julia.";
      turn.append(question, answer);
    }
    turn.querySelector(".chat-question").textContent = prompt;
    if (log.querySelectorAll("article").length >= 6)
      log.querySelector("article").remove();
    log.append(turn);
    log.scrollTop = turn.offsetTop - 12;
    field.value = "";
    field.focus({ preventScroll: true });
  };
  form.hidden = false;
  const audio = phone.querySelector("audio");
  const note = phone.querySelector(".voice-note");
  const clock = note.querySelector("span");
  function update() {
    const duration = audio.duration || 6;
    const current = audio.ended ? 0 : audio.currentTime;
    note.style.setProperty("--heard", (100 * current) / duration + "%");
    clock.textContent = "0:0" + Math.ceil(duration - current);
    note.setAttribute(
      "aria-label",
      (audio.paused ? "Escuchar" : "Pausar") + " la nota de voz de Julia",
    );
  }
  const native = () => {
    audio.hidden = false;
    note.hidden = true;
  };
  for (const event of ["play", "pause", "ended", "timeupdate"])
    audio.addEventListener(event, update);
  note.onclick = () => {
    if (audio.paused) audio.play().catch(native);
    else audio.pause();
  };
  if (audio.canPlayType("audio/mpeg") && !audio.error) {
    audio.addEventListener("error", native);
    audio.hidden = true;
    note.hidden = false;
  }
}

if (typeof document !== "undefined") {
  const preview = document.querySelector(".product-chat");
  const phone = document.querySelector(".phone");
  // Start with the first question when the visitor reaches En acción.
  if (preview && "IntersectionObserver" in window) {
    const observer = new IntersectionObserver(([entry]) => {
      if (!entry.isIntersecting) return;
      observer.disconnect();
      walkthrough(preview);
    });
    observer.observe(preview);
  } else if (preview) walkthrough(preview);
  if (phone) phoneDemo(phone);
}
