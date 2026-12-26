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

function demo(root) {
  const rail = root.querySelector(".chat-rail");
  const main = root.querySelector(".chat-main");
  const log = root.querySelector(".chat-log");
  const form = root.querySelector("form");
  const input = form.querySelector("input");
  const open = main.querySelector("[data-sidebar]");
  const links = [...rail.querySelectorAll("[data-chat]")];
  const examples = new Map(
    [...log.children].map((node) => [node.dataset.example, node]),
  );
  const mobile = matchMedia("(max-width: 760px)");
  const motion = matchMedia("(prefers-reduced-motion: reduce)");
  const placeholder = input.placeholder;
  let active,
    timer,
    exploring = false;

  function sidebar(show) {
    rail.hidden = !show;
    main.hidden = show && mobile.matches;
    open.hidden = show;
  }

  function show(id, prompt, target = log) {
    const example = examples.get(id);
    const turn = example
      ? example.cloneNode(true)
      : document.createElement("article");
    if (!example) {
      const answer = document.createElement("p");
      answer.textContent =
        id === "send"
          ? "Esta demo no envía mensajes. Puedes pedirme un borrador para Leo."
          : "No encontré ese dato en los chats de ejemplo. Prueba con el pedido de Ana, la foto de Inés o el audio de Julia.";
      turn.append(document.createElement("p"), answer);
      turn.firstChild.className = "chat-question";
      turn.firstChild.dir = "auto";
    }
    if (prompt) {
      turn.querySelector(".chat-question").textContent = prompt;
      if (target.querySelectorAll("article").length >= 6)
        target.querySelector("article").remove();
      target.append(turn);
    } else {
      log.replaceChildren(turn);
    }
    target.scrollTop = turn.offsetTop - 12;
    if (target !== log) return;
    if (example) active = id;
    for (const link of links) {
      if (link.dataset.chat === active)
        link.setAttribute("aria-current", "true");
      else link.removeAttribute("aria-current");
    }
  }

  // Show complete conversations until the visitor starts exploring the demo.
  function suggest(index) {
    if (motion.matches || exploring) return;
    const id = links[index].dataset.chat;
    const text = examples.get(id).querySelector(".chat-question").textContent;
    let i = 0;
    function type() {
      if (i < text.length) {
        i++;
        const room = Math.floor(input.clientWidth / 8);
        input.placeholder =
          (i > room ? "…" : "") + text.slice(Math.max(0, i - room), i) + "│";
        timer = setTimeout(type, 44);
      } else {
        input.placeholder = placeholder;
        show(id);
        suggest((index + 1) % links.length);
      }
    }
    timer = setTimeout(type, 9300);
  }
  function reset() {
    clearTimeout(timer);
    input.placeholder = placeholder;
  }
  function explore() {
    if (exploring) return;
    exploring = true;
    reset();
    log.setAttribute("aria-live", "polite");
  }
  for (const event of ["click", "focusin", "keydown", "input"])
    root.addEventListener(event, explore);
  for (const button of root.querySelectorAll("[data-sidebar]")) {
    button.onclick = () => {
      sidebar(rail.hidden);
      (rail.hidden ? open : rail.querySelector("[data-sidebar]")).focus({
        preventScroll: true,
      });
    };
  }
  root.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && mobile.matches && !rail.hidden) {
      sidebar(false);
      open.focus({ preventScroll: true });
    }
  });
  for (const link of links) {
    link.onclick = () => {
      if (mobile.matches) sidebar(false);
      show(link.dataset.chat);
      if (mobile.matches) log.focus({ preventScroll: true });
    };
  }
  rail.querySelector(".new-chat").onclick = () => {
    if (mobile.matches) sidebar(false);
    active = undefined;
    for (const link of links) link.removeAttribute("aria-current");
    const welcome = document.createElement("p");
    welcome.className = "chat-welcome";
    welcome.textContent = "¿Qué quieres saber de tus chats?";
    const hint = document.createElement("p");
    hint.textContent =
      "Pregunta por los pedidos de la semana, el PDF de Nube o la cena del sábado.";
    log.replaceChildren(welcome, hint);
    input.value = "";
    input.focus();
  };
  const phone = document.querySelector(".phone-log");
  let phoneTopic = "julia";
  for (const composer of document.querySelectorAll(".chat-composer")) {
    const field = composer.querySelector("input");
    composer.onsubmit = (e) => {
      e.preventDefault();
      const prompt = field.value.trim();
      if (!prompt) return;
      if (composer === form) {
        explore();
        if (log.querySelector(".chat-welcome")) log.replaceChildren();
        show(topic(prompt, active), prompt);
      } else {
        const id = topic(prompt, phoneTopic);
        if (examples.has(id)) phoneTopic = id;
        phone.tabIndex = 0;
        show(id, prompt, phone);
      }
      field.value = "";
      field.focus({ preventScroll: true });
    };
    composer.hidden = false;
  }
  mobile.onchange = () => sidebar(!mobile.matches);
  motion.onchange = () => {
    reset();
    suggest(1);
  };
  root.querySelector("#demo-info span").hidden = false;
  sidebar(!mobile.matches);
  root.classList.add("interactive");
  show(links[0].dataset.chat);
  suggest(1);
}
if (typeof document !== "undefined")
  demo(document.querySelector(".product-chat"));
