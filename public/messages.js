import { byId as $, request, notice } from "./essoria.js?v=3.1";
const api = (path = "", data) =>
  request("/api/app/meta" + (path ? "/" + path : ""), data);
const names = {
  messenger: "Messenger",
  instagram: "Instagram",
  whatsapp: "WhatsApp",
};
const labels = {
  accepted: "Aceptado",
  delivered: "Entregado",
  read: "Leído",
  sending: "Enviando",
  failed: "No enviado",
  uncertain: "Resultado incierto",
};
const platform = (kind, size = 26) =>
  `<img alt="" width="${size}" height="${size}" src="/assets/platforms/${kind === "messenger" ? "facebook" : kind}.svg">`;
const stack = (kinds) =>
  `<span class="brand-stack">${kinds.map((k) => platform(k, 30)).join("")}</span>`;
const humanTime = (ms) =>
  new Intl.DateTimeFormat("es-MX", {
    hour: "2-digit",
    minute: "2-digit",
  }).format(ms);
const when = (ms) =>
  new Intl.DateTimeFormat("es-MX", { day: "numeric", month: "short" }).format(
    ms,
  );
const today = (ms) => new Date(ms).toDateString() === new Date().toDateString();
const warnings = {
  "sin-activos":
    "Meta no devolvió activos compatibles. Comprueba tu acceso al negocio y la selección de páginas o números.",
  cancelado: "Cancelaste la conexión con Meta. Puedes retomarla en Canales.",
  caducado: "La autorización de Meta caducó. Inicia la conexión de nuevo.",
  permisos:
    "Meta no concedió los permisos necesarios. Comprueba tu rol y los activos seleccionados.",
  sesion:
    "Esta autorización ya no está disponible. Vuelve a conectar el canal.",
  proveedor:
    "No pudimos consultar tus activos en Meta. Revisa los permisos de la aplicación.",
};
const description = {
  inbox: "Responde a quienes escriben a tu negocio.",
  channels: "Elige dónde recibir los mensajes de tus clientes.",
  templates: "Gestiona las plantillas de servicio de WhatsApp Business.",
};

export async function messages({ root, escape: esc, icon, confirmAction, me }) {
  const controller = new AbortController(),
    { signal } = controller;
  let state = await api();
  if (signal.aborted || !root.isConnected) return;
  let chosen = "",
    current = "",
    tab = "",
    poll,
    epoch = 0,
    busy = false,
    threads = [],
    rows = [],
    pageOffset = 0,
    historyOffset = 0;
  let sending = false,
    lastRequest = null;
  const drafts = new Map();
  const allRoutes = () =>
    state.channels.flatMap((a) =>
      a.channels.map((c) => ({
        ...c,
        asset: a.key,
        expires: a.expires,
        status: a.status,
      })),
    );
  const ready = () => state.enabled && allRoutes().length > 0;
  const whatsapps = () => state.channels.filter((c) => c.type === "whatsapp");
  const selected = () => allRoutes().find((c) => c.key === chosen);
  const status = new URLSearchParams(location.search).get("meta");
  if (status) {
    history.replaceState(null, "", location.pathname);
    if (Object.hasOwn(warnings, status)) notice(warnings[status]);
  }
  const label = (a) => a.channels.map((c) => names[c.kind]).join(" e ");
  const connectCard = (a, pending) => `<div class="mc-account">
      ${stack(a.channels.map((c) => c.kind))}
      <div><h3>${esc(a.name)}</h3>
      <p>${[a.business, label(a), a.channels.find((c) => c.kind === "instagram")?.name].filter(Boolean).map(esc).join(" · ")}</p>
      ${pending ? "" : `<small>${a.expires <= Date.now() ? "Acceso vencido" : a.status === "PENDING" ? "Registro pendiente" : "Acceso hasta el " + esc(new Date(a.expires).toLocaleDateString("es-MX"))}</small>`}
      </div><div class="mc-actions">
      ${
        pending
          ? `<button data-do="connect" data-key="${a.key}">Conectar</button>`
          : `${state.enabled && a.status === "PENDING" ? `<button data-do="register" data-key="${a.key}">Registrar número</button>` : ""}
      ${state.enabled && a.expires > Date.now() && a.status !== "PENDING" ? `<button class="secondary" data-do="open" data-key="${a.channels[0].key}">Abrir bandeja</button>` : ""}
      <button class="danger-link" data-do="disconnect" data-key="${a.key}">Desconectar</button>`
      }</div></div>`;
  function channels() {
    const can = state.enabled;
    const avail = can ? "" : "<span class='mc-pill'>Prueba privada</span>";
    $("mc-view").innerHTML = `
      ${
        state.pending.length
          ? `<section class="mc-group mc-pending"><div class="mc-between"><h2>Elige lo que quieres conectar</h2><button class="mc-text" data-do="discard">Descartar</button></div>
      <p>Recibirás mensajes nuevos de los canales que conectes. Podrás retirarlos cuando quieras.</p>${state.pending.map((a) => connectCard(a, true)).join("")}</section>`
          : ""
      }
      ${state.channels.length ? `<section class="mc-group"><h2>Conectados</h2>${state.channels.map((a) => connectCard(a, false)).join("")}</section>` : ""}
      ${!can ? `<div class="access-info">${me.billing.accessActive ? "El acceso público a los canales de Meta está pendiente de aprobación. Puedes seguir usando tus <a href='/app/conexiones'>instancias por QR</a>." : "Tu prueba terminó. Puedes retirar las conexiones de esta cuenta."}</div>` : ""}
      <div class="mc-grid">
        <section class="mc-provider">
          <div class="mc-between">${stack(["messenger", "instagram"])}${avail}</div>
          <h2>Messenger e Instagram</h2><p>Conecta una página de Facebook y, si la tienes, la cuenta profesional de Instagram vinculada a ella.</p>
          ${can ? `<button data-do="pages">Continuar con Facebook ${icon("next")}</button>` : ""}
        </section>
        <section class="mc-provider">
          <div class="mc-between">${stack(["whatsapp"])}${avail}</div>
          <h2>WhatsApp Business</h2><p>Elige un número de tu cuenta de Cloud API o registra uno nuevo en Meta. Tus dispositivos QR se mantienen aparte.</p>
          ${can ? `<div class="mc-actions"><button data-do="existing">Conectar cuenta ${icon("next")}</button><a href="/app/whatsapp">Registrar número</a></div>` : ""}
        </section>
      </div>
      <div class="mc-explain">${icon("shield")}<p>Solo las personas de tu espacio pueden responder desde la bandeja. Los agentes MCP no tienen acceso a estos mensajes. <a href="/eliminacion-de-datos">Cómo borrar los datos</a></p></div>`;
  }
  function stop() {
    clearTimeout(poll);
    epoch++;
    busy = false;
  }
  function change(target, quiet = false) {
    if (!quiet) notice("");
    stop();
    tab =
      target === "templates" && state.enabled && whatsapps().length
        ? "templates"
        : target === "inbox" && ready()
          ? "inbox"
          : "channels";
    const tabs = [
      ["inbox", "Bandeja", ready()],
      ["channels", "Canales", true],
      ["templates", "Plantillas", state.enabled && whatsapps().length],
    ];
    const visible = tabs.filter((t) => t[2]);
    root.innerHTML = `<div class="section-bar mc-head"><div><h1>Mensajes</h1><p>${description[tab]}</p></div>
    ${visible.length > 1 ? `<nav class="mc-tabs" aria-label="Opciones de mensajes">${visible.map(([id, title]) => `<button data-do="tab" data-tab="${id}" ${id === tab ? 'aria-current="page"' : ""}>${title}</button>`).join("")}</nav>` : ""}</div>
    <div id="mc-view" class="mc-view"></div>`;
    if (tab === "channels") channels();
    if (tab === "inbox") inbox();
    if (tab === "templates") templates();
  }
  function inbox() {
    if (!selected()) chosen = allRoutes()[0].key;
    const c = selected();
    $("mc-view").innerHTML = `<div class="mc-inbox" id="mc-inbox">
      <div class="mc-list">
        <div class="mc-selector"><label for="mc-channel">Canal</label>
          <div>${platform(c.kind, 23)}<select id="mc-channel">${allRoutes()
            .map(
              (o) =>
                `<option value="${o.key}" ${o.key === chosen ? "selected" : ""}>${names[o.kind]} · ${esc(o.name)}</option>`,
            )
            .join("")}</select></div>
        </div>
        <div class="mc-between mc-list-head"><h2>Conversaciones</h2><button class="mc-icon" data-do="refresh" aria-label="Actualizar conversaciones">${icon("refresh")}</button></div>
        <div id="mc-threads" class="mc-threads"><div class="loading">Cargando…</div></div>
      </div>
      <section id="mc-room" class="mc-room" aria-label="Conversación"></section></div>`;
    $("mc-channel").onchange = (e) => {
      chosen = e.target.value;
      current = "";
      pageOffset = 0;
      change("inbox");
    };
    openThread("", false);
  }
  function threadList(more) {
    const el = $("mc-threads"),
      before = el.scrollTop;
    const active = document.activeElement?.dataset?.thread;
    el.innerHTML = `${
      threads
        .map(
          (
            o,
          ) => `<button data-do="thread" data-thread="${o.thread}" class="mc-thread" ${o.thread === current ? 'aria-current="true"' : ""}>
     <span class="mc-contact" aria-hidden="true">${esc(o.label.trim().slice(0, 1).toUpperCase())}</span>
     <span class="mc-thread-copy"><strong>${esc(o.label)}</strong><small>${o.outgoing ? "Tú · " : ""}${esc(o.text)}</small></span>
     <span class="mc-side">${today(o.at) ? humanTime(o.at) : when(o.at)}${o.unread ? `<b aria-label="${o.unread} nuevos">${o.unread}</b>` : ""}</span>
    </button>`,
        )
        .join("") ||
      `<p class="mc-list-empty">Los mensajes nuevos aparecerán aquí.</p>`
    }
    ${pageOffset || more ? `<div class="mc-page">${pageOffset ? '<button class="mc-text" data-do="newer">Recientes</button>' : ""}${more ? '<button class="mc-text" data-do="older">Anteriores</button>' : ""}</div>` : ""}`;
    el.scrollTop = before;
    if (active)
      el.querySelector('[data-thread="' + active + '"]')?.focus({
        preventScroll: true,
      });
  }
  function openThread(key, focus = true) {
    stop();
    current = key;
    historyOffset = 0;
    rows = [];
    lastRequest = null;
    const c = selected(),
      room = $("mc-room"),
      item = threads.find((t) => t.thread === key);
    $("mc-inbox").classList.toggle("mc-active", !!item);
    if (!item) {
      room.innerHTML = `<div class="mc-zero"><div>${platform(c.kind, 38)}</div><h2>${esc(c.name)}</h2><p>${c.status === "PENDING" ? "Completa el registro del número en Canales." : c.expires <= Date.now() ? "Vuelve a conectar esta cuenta desde Canales." : "Elige una conversación para responder desde " + names[c.kind] + ". Solo verás mensajes recibidos desde la conexión."}</p></div>`;
    } else {
      room.innerHTML = `<header class="mc-room-head">
        <button class="mc-icon mc-back" data-do="back" aria-label="Volver a conversaciones">${icon("back")}</button>${platform(c.kind, 28)}
        <div><h2>${esc(item.label)}</h2><p>${names[c.kind]} · ${esc(c.name)}</p></div>
      </header>
      <div class="mc-log" role="log" id="mc-log" aria-label="Mensajes de la conversación" aria-live="polite"></div>
      <form class="mc-compose" id="mc-compose">
        <p id="mc-closed" hidden></p><div id="mc-entry"><textarea aria-label="Tu respuesta" placeholder="Escribe una respuesta…" rows="2" maxlength="1000" required></textarea>
          <button aria-label="Enviar respuesta">Enviar ${icon("next")}</button></div>
        <small id="mc-until"></small>
      </form>`;
      const form = $("mc-compose"),
        input = form.querySelector("textarea");
      input.value = drafts.get(key) ?? "";
      input.oninput = () => drafts.set(key, input.value);
      input.onkeydown = (e) => {
        if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
          e.preventDefault();
          if (!sending && input.value.trim()) form.requestSubmit();
        }
      };
      form.onsubmit = async (e) => {
        e.preventDefault();
        const text = input.value.trim(),
          target = chosen;
        if (sending || !text || key !== current) return;
        if (!lastRequest || lastRequest.text !== text)
          lastRequest = {
            text,
            route: target,
            thread: key,
            requestId: crypto.randomUUID(),
          };
        const operation = lastRequest;
        sending = true;
        input.readOnly = true;
        form.querySelector("button").disabled = true;
        notice("");
        try {
          const result = await api("send", operation);
          drafts.delete(key);
          input.value = "";
          if (current === key) {
            lastRequest = null;
            if (["sending", "uncertain"].includes(result.status))
              notice(
                "No se confirmó la entrega. Consulta el canal antes de volver a enviar.",
              );
            if (result.status === "failed")
              notice("Meta no pudo enviar este mensaje.");
          }
        } catch (e) {
          if (current === key)
            notice(e.message + " Comprueba el estado en la conversación.");
        } finally {
          sending = false;
          input.readOnly = false;
          form.querySelector("button").disabled = false;
          if (form.isConnected && current === key) {
            input.focus({ preventScroll: true });
            sync(true);
          }
        }
      };
      compose(item);
      if (focus && matchMedia("(max-width:760px)").matches) {
        room.querySelector(".mc-back").focus({ preventScroll: true });
        room.scrollIntoView({ block: "start" });
      }
      if (focus && matchMedia("(min-width:761px)").matches && !input.disabled)
        input.focus({ preventScroll: true });
    }
    document
      .querySelectorAll(".mc-thread")
      .forEach((b) =>
        b.dataset.thread === current
          ? b.setAttribute("aria-current", "true")
          : b.removeAttribute("aria-current"),
      );
    sync(true);
  }
  function compose(item) {
    const stopped = selected().expires <= Date.now();
    const active = item.until > Date.now() && !stopped;
    $("mc-closed").hidden = active;
    $("mc-entry").hidden = !active;
    $("mc-entry").querySelector("textarea").disabled = !active;
    $("mc-closed").textContent = stopped
      ? "El permiso venció. Vuelve a conectar el canal."
      : "La ventana de atención terminó. Espera otro mensaje para responder.";
    $("mc-until").textContent = active
      ? "Puedes responder hasta el " +
        when(item.until) +
        " a las " +
        humanTime(item.until)
      : "";
  }
  function log(more, down = false, older = false) {
    const el = $("mc-log");
    const distance = el.scrollHeight - el.scrollTop - el.clientHeight;
    el.innerHTML = `${more ? '<button class="mc-text mc-history" data-do="history">Ver mensajes anteriores</button>' : ""}${rows
      .map(
        (
          m,
          i,
        ) => `${!i || when(rows[i - 1].at) !== when(m.at) ? `<p class="mc-date">${today(m.at) ? "Hoy" : when(m.at)}</p>` : ""}
      <div class="mc-bubble ${m.outgoing ? "mc-out" : ""}">
      <p dir="auto">${esc(m.text)}</p><small class="mc-${esc(m.status)}">${humanTime(m.at)}${m.outgoing ? " · " + (labels[m.status] ?? "Por confirmar") : ""}</small></div>`,
      )
      .join("")}`;
    if (older) el.scrollTop = el.scrollHeight - el.clientHeight - distance;
    else if (down || distance < 80) el.scrollTop = el.scrollHeight;
  }
  let lastList = "",
    lastLog = "";
  async function sync(down = false) {
    if (signal.aborted || tab !== "inbox" || busy) return;
    const n = epoch;
    clearTimeout(poll);
    if (document.hidden && !down) {
      poll = setTimeout(sync, 9000);
      return;
    }
    busy = true;
    try {
      const list = await api(
        "threads?route=" + chosen + "&offset=" + pageOffset,
      );
      if (n !== epoch) return;
      threads = list.items;
      const snapshot = JSON.stringify(list);
      if (snapshot !== lastList || down) {
        lastList = snapshot;
        threadList(list.more);
      }
      const item = threads.find((t) => t.thread === current);
      if (!current) return;
      if (!item) {
        openThread("", false);
        return;
      }
      compose(item);
      const batch = await api(
        "messages?route=" + chosen + "&thread=" + current,
      );
      if (n !== epoch) return;
      const signature = JSON.stringify(batch);
      if (signature !== lastLog || down) {
        lastLog = signature;
        const known = new Set(batch.items.map((m) => m.id));
        const earlier = historyOffset
          ? rows.filter((m) => !known.has(m.id) && m.at <= batch.items[0]?.at)
          : [];
        rows = [...earlier, ...batch.items];
        log(
          historyOffset
            ? $("mc-log").querySelector(".mc-history") != null
            : batch.more,
          down,
        );
      }
      if (item.unread && !document.hidden)
        await api("seen", { route: chosen, thread: current, until: item.at });
    } catch (e) {
      if (n === epoch) notice(e.message);
    } finally {
      if (n === epoch) {
        busy = false;
        poll = setTimeout(sync, 5000);
      }
    }
  }
  async function older() {
    const n = epoch;
    const old = await api(
      "messages?route=" +
        chosen +
        "&thread=" +
        current +
        "&offset=" +
        rows.length,
    );
    if (n !== epoch) return;
    const existing = new Set(rows.map((m) => m.id));
    rows = [...old.items.filter((m) => !existing.has(m.id)), ...rows];
    historyOffset = rows.length;
    log(old.more, false, true);
  }

  function templates() {
    const accounts = whatsapps();
    const picked =
      accounts.find((a) => a.key === selected()?.asset) ?? accounts[0];
    chosen = picked.channels[0].key;
    $("mc-view").innerHTML = `<section class="mc-group">
      <div class="mc-between"><div class="mc-selector"><label for="mc-wa">Número de WhatsApp</label>
        <div>${platform("whatsapp", 24)}<select id="mc-wa">${accounts.map((a) => `<option value="${a.key}" ${a === picked ? "selected" : ""}>${esc(a.name)}</option>`).join("")}</select></div>
      </div><div class="mc-actions"><button class="mc-icon" data-do="reload" aria-label="Actualizar plantillas">${icon("refresh")}</button>
      <button data-do="create">${icon("plus")} Nueva plantilla</button></div></div>
      <h2 class="mc-list-title">Plantillas de la cuenta</h2><div id="mc-templates"><div class="loading">Consultando a Meta…</div></div></section>`;
    $("mc-wa").onchange = (e) => {
      chosen = accounts.find((a) => a.key === e.target.value).channels[0].key;
      change("templates");
    };
    const seq = epoch;
    api("templates?key=" + picked.key)
      .then(({ items }) => {
        if (epoch === seq)
          $("mc-templates").innerHTML =
            items.map(templateCard).join("") ||
            "<p>Aún no tienes plantillas en esta cuenta.</p>";
      })
      .catch((e) => {
        if (epoch === seq) $("mc-templates").textContent = e.message;
      });
  }
  function templateCard(o) {
    const label =
      {
        APPROVED: "Aprobada",
        PENDING: "En revisión",
        REJECTED: "Rechazada",
        PAUSED: "Pausada",
        DISABLED: "Desactivada",
        IN_APPEAL: "En apelación",
      }[o.status] ?? o.status;
    return `<article class="mc-template"><div class="mc-between"><h3>${esc(o.name)}</h3>
      <span class="mc-pill" data-approved="${o.status === "APPROVED"}">${esc(label)}</span></div>
      <p>${esc(o.text)}</p><small>${esc(o.language)} · ${esc(o.category ?? "WhatsApp")}</small></article>`;
  }
  function newTemplate() {
    stop();
    const number = selected();
    $("mc-view").innerHTML =
      `<div class="mc-builder"><form class="mc-group" id="mc-template-form">
     <h2>Nueva plantilla de servicio</h2>
     <p>Confirma un pedido, una reserva o un cambio que la persona haya solicitado. Evita promociones y datos personales.</p>
     <label>Nombre de la plantilla<input name="name" required minlength="3" maxlength="100" pattern="[a-z0-9_]{3,100}" title="Usa minúsculas, números y guiones bajos" placeholder="confirmacion_de_reserva" autocomplete="off"></label>
     <small>Usa letras minúsculas, números y guiones bajos.</small>
     <label>Idioma<select name="language"><option value="es_MX">Español (México)</option><option value="es">Español</option><option value="en_US">English (US)</option><option value="pt_BR">Português (Brasil)</option></select></label>
     <label>Mensaje<textarea name="text" rows="5" minlength="8" maxlength="1024" placeholder="Tu reserva está confirmada. Si necesitas cambiar la fecha, responde a este mensaje." required></textarea></label>
     <small id="mc-length">0 de 1024 caracteres</small>
     <div class="mc-actions"><button>Enviar a revisión</button><button type="button" class="secondary" data-do="reload">Cancelar</button></div>
     <small>Meta revisará la plantilla. Crearla no envía mensajes a tus clientes.</small>
     </form><section class="mc-preview"><div>${platform("whatsapp")}<h3>Vista previa</h3></div><small>${esc(number.name)}</small>
     <div class="mc-bubble"><p id="mc-copy" dir="auto">Aquí aparecerá tu mensaje.</p><small>${humanTime(Date.now())}</small></div></section></div>`;
    const form = $("mc-template-form"),
      area = form.elements.namedItem("text");
    area.oninput = () => {
      $("mc-copy").textContent =
        area.value.trim() || "Aquí aparecerá tu mensaje.";
      $("mc-length").textContent = area.value.length + " de 1024 caracteres";
      area.setCustomValidity(
        /[{}]/.test(area.value) ? "Escribe un mensaje sin variables." : "",
      );
    };
    form.onsubmit = async (e) => {
      e.preventDefault();
      const data = Object.fromEntries(new FormData(form));
      form.querySelectorAll("button").forEach((b) => (b.disabled = true));
      try {
        const template = await api("templates", { key: number.asset, ...data });
        if (!form.isConnected) return;
        $("mc-view").innerHTML =
          `<section class="mc-group"><h2>Meta recibió tu plantilla</h2>${templateCard(template)}
          <button data-do="reload">Ver plantillas ${icon("next")}</button></section>`;
        notice("");
      } catch (e) {
        notice(e.message);
      } finally {
        form.querySelectorAll("button").forEach((b) => (b.disabled = false));
      }
    };
    form.elements.namedItem("name").focus();
  }
  function register(key) {
    const a = state.channels.find((item) => item.key === key);
    $("mc-view").innerHTML =
      `<form class="mc-group mc-register" id="mc-register">
      <h2>Activa tu número en Cloud API</h2><p>${esc(a.name)}</p>
      <p>Solo continúa si acabas de verificar este número en Meta para uso exclusivo en Cloud API. Esta acción registra el teléfono y activa la verificación en dos pasos.</p>
      <label>Elige un PIN de seis dígitos<input type="password" name="pin" inputmode="numeric" maxlength="6" pattern="[0-9]{6}" required autocomplete="new-password"></label><small>Guárdalo en un lugar seguro. Essoria no conserva tu PIN.</small>
      <label class="mc-accept"><input type="checkbox" required>Confirmo que este número nuevo no está en uso en otra aplicación ni vinculado por QR.</label>
      <div class="mc-actions"><button>Registrar en Meta</button><button type="button" data-do="cancel" class="secondary">Cancelar</button></div></form>`;
    const form = $("mc-register");
    form.onsubmit = async (e) => {
      e.preventDefault();
      const buttons = form.querySelectorAll("button");
      buttons.forEach((b) => (b.disabled = true));
      try {
        await api("register-number", {
          key,
          pin: form.elements.pin.value,
          confirm: true,
        });
        state = await api();
        change("channels");
        notice("Meta confirmó el registro del número.");
      } catch (e) {
        notice(e.message);
      } finally {
        form.elements.pin.value = "";
        buttons.forEach((b) => (b.disabled = false));
      }
    };
  }
  async function action(button) {
    const { do: op, key, thread, tab: section } = button.dataset;
    if (op === "tab") return change(section);
    if (op === "thread") return openThread(thread);
    if (op === "back") return openThread("", false);
    if (op === "refresh") return sync(true);
    if (op === "history") return older();
    if (op === "older" || op === "newer") {
      pageOffset = Math.max(0, pageOffset + (op === "older" ? 50 : -50));
      return change("inbox");
    }
    if (op === "create") return newTemplate();
    if (op === "reload") return change("templates");
    if (op === "register") return register(key);
    if (op === "cancel") return change("channels");
    if (op === "open") {
      chosen = key;
      pageOffset = 0;
      return change("inbox");
    }
    notice("");
    if (op === "pages" || op === "existing") {
      const { url } = await api("start", { flow: op });
      if (new URL(url).origin !== "https://www.facebook.com")
        throw Error("No se pudo iniciar la conexión.");
      location.assign(url);
    }
    if (op === "connect") {
      const asset = await api("connect", { key });
      chosen = asset.channels[0].key;
      state = await api();
      change("channels");
      notice(
        "Conectaste " +
          asset.name +
          ". Los nuevos mensajes llegarán a la bandeja.",
      );
    }
    if (op === "discard") {
      await api("discard", {});
      state = await api();
      change("channels");
    }
    if (op === "disconnect") {
      const asset = state.channels.find((a) => a.key === key);
      if (
        !(await confirmAction(
          "¿Desconectar " + asset.name + "?",
          "Se borrarán las conversaciones de " +
            label(asset) +
            " guardadas en Essoria para esta conexión. Tus activos siguen en Meta.",
          "Desconectar",
        ))
      )
        return;
      const result = await api("disconnect", { key, confirm: true });
      state = await api();
      drafts.clear();
      threads = [];
      rows = [];
      lastList = lastLog = chosen = current = "";
      pageOffset = 0;
      change("channels");
      notice(
        result.remote === "check"
          ? "Canal y mensajes eliminados. Revisa también los permisos en las integraciones comerciales de Meta."
          : "Canal y conversaciones eliminados de Essoria.",
      );
    }
  }
  const destroy = () => {
    stop();
    controller.abort();
    drafts.clear();
    lastRequest = null;
    threads = [];
    rows = [];
    lastList = lastLog = "";
  };
  root.addEventListener(
    "click",
    async (e) => {
      const button = e.target.closest?.("[data-do]");
      if (!button || button.disabled) return;
      if (sending) {
        notice("Estamos confirmando el envío.");
        return;
      }
      button.disabled = true;
      try {
        await action(button);
      } catch (error) {
        notice(error.message);
      } finally {
        button.disabled = false;
      }
    },
    { signal },
  );
  document.addEventListener(
    "visibilitychange",
    () => {
      if (!document.hidden) sync();
    },
    { signal },
  );
  window.addEventListener("pagehide", destroy, { signal, once: true });
  document.addEventListener("sessionexpired", destroy, { signal, once: true });
  change(status || state.pending.length ? "channels" : "inbox", true);
}
