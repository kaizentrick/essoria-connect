import { byId as $, request, notice } from "./essoria.js?v=3.4";
const names = {
  messenger: "Messenger",
  instagram: "Instagram",
  whatsapp: "WhatsApp Business",
  qr: "WhatsApp QR",
};
const labels = {
  accepted: "Aceptado",
  delivered: "Entregado",
  read: "Leído",
  sending: "Enviando",
  failed: "No enviado",
  uncertain: "Resultado incierto",
};
const platform = (kind, size = 26) => {
  const logo =
    kind === "messenger"
      ? "facebook"
      : kind === "instagram"
        ? "instagram"
        : "whatsapp";
  return `<img alt="" width="${size}" height="${size}" src="/assets/platforms/${logo}.svg">`;
};
const stack = (kinds) =>
  `<span class="brand-stack">${kinds.map((k) => platform(k, 30)).join("")}</span>`;
function dates() {
  return {
    humanTime: new Intl.DateTimeFormat("es-MX", {
      hour: "2-digit",
      minute: "2-digit",
    }).format,
    when: new Intl.DateTimeFormat("es-MX", { day: "numeric", month: "short" })
      .format,
  };
}
const today = (ms) => new Date(ms).toDateString() === new Date().toDateString();
const warnings = {
  "sin-activos":
    "Meta no devolvió activos compatibles. Comprueba tu acceso al negocio y la selección de páginas o números.",
  cancelado: "Cancelaste la conexión con Meta. Puedes retomarla aquí.",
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
  channels: "Administra tus canales de Meta y tus números de WhatsApp por QR.",
  templates: "Gestiona las plantillas de servicio de WhatsApp Business.",
};

// Compare the live nodes, including their text and attributes, without retaining a copy of the log.
export function updateLog(el, next) {
  let current = el.firstChild;
  while (current && current.isEqualNode(next.firstChild)) {
    current = current.nextSibling;
    next.firstChild.remove();
  }
  while (current) {
    const stale = current;
    current = current.nextSibling;
    stale.remove();
  }
  el.append(next);
}

export async function messages({
  root,
  escape: esc,
  icon,
  confirmAction,
  me,
  numberName,
  instanceUrl,
  stateText,
}) {
  const managing = location.pathname === "/app/canales";
  const query = new URLSearchParams(location.search),
    status = query.get("meta"),
    assetFocus = query.get("canal"),
    qrFocus = query.get("qr");
  // Older OAuth callbacks and connection alerts led to the inbox.
  if (!managing && status) {
    location.replace("/app/canales?meta=" + encodeURIComponent(status));
    return;
  }
  const controller = new AbortController(),
    { signal } = controller;
  let reads = new AbortController();
  const api = (path = "", data, service = "meta", previous) =>
    request(
      "/api/app/" + service + (path ? "/" + path : ""),
      data,
      data === undefined ? reads.signal : undefined,
      previous,
    );
  // Seat limits apply in account order, before sorting or hiding empty slots.
  const entitled = me.billing.accessActive
    ? me.numbers.slice(0, me.billing.numberLimit ?? me.numbers.length)
    : [];
  const priority = (n) => (n.state === "open" ? 0 : n.linked ? 1 : 2);
  const qr = entitled
    .filter((n) => n.state === "open" || n.linked || n.history?.messages)
    .sort((a, b) => priority(a) - priority(b))
    .map((n) => ({
      key: n.id,
      kind: "qr",
      name: numberName(n),
      state: n.state,
      sync: n.history,
      href: instanceUrl(n),
    }));
  let state,
    metaUnavailable = false,
    chosen = "",
    current = "",
    tab = "",
    templateKey = "",
    poll,
    epoch = 0,
    busy = false,
    threads = [],
    rows = [],
    pageOffset = 0,
    historyOffset = 0,
    search = "",
    canReply = false,
    sending = false;
  const drafts = new Map();
  let remoteRows = [],
    remoteThread = "",
    nextCursor = "",
    remoteState = "",
    remotePartial = false,
    localMore = false;
  const metaRoutes = () =>
    state.channels.flatMap((a) =>
      a.channels.map((c) => ({
        ...c,
        asset: a.key,
        expires: a.expires,
        status: a.status,
      })),
    );
  const allRoutes = () => [...qr, ...(state.enabled ? metaRoutes() : [])];
  const ready = () => allRoutes().length > 0;
  const whatsapps = () => state.channels.filter((c) => c.type === "whatsapp");
  const selected = () => allRoutes().find((c) => c.key === chosen);
  const isQR = () => qr.some((c) => c.key === chosen);
  const inboxUrl = (c) =>
    "/app/mensajes?" +
    (c.kind === "qr" ? "qr=" : "canal=") +
    encodeURIComponent(c.key);
  const inboxApi = (path, data, previous) =>
    api(path, data, isQR() ? "qr" : "meta", previous);
  if (status) {
    history.replaceState(null, "", location.pathname);
    if (Object.hasOwn(warnings, status)) notice(warnings[status]);
  }
  const label = (a) => a.channels.map((c) => names[c.kind]).join(" e ");
  const hasAvatar = (c) =>
    state.enabled && c.avatar?.startsWith("/api/app/meta/avatar/");
  const profile = (c, size = 32) =>
    hasAvatar(c)
      ? `<img class="mc-avatar" width="${size}" height="${size}" alt="" src="${esc(c.avatar)}" referrerpolicy="no-referrer">`
      : platform(c.kind, size);
  const profileGroup = (a) =>
    `<span class="mc-profiles">${a.channels.map((c) => `<span>${profile(c, 40)}${hasAvatar(c) ? platform(c.kind, 17) : ""}</span>`).join("")}</span>`;
  function historyStatus(sync) {
    if (!sync) return "";
    const count =
      Number(sync.chats ?? 0).toLocaleString("es-MX") +
      (sync.chats === 1 ? " chat" : " chats");
    switch (sync.state ?? sync.status) {
      case "pending":
        return "Preparando el historial";
      case "syncing":
        return count + " · Sincronizando";
      case "ready":
      case "latest_batch_received":
        return count + " en el historial disponible";
      case "partial":
        return count + " · Historial parcial";
      case "shared":
        return "Historial compartido por WhatsApp";
      case "waiting":
        return "En espera del historial compartido";
      case "webhooks":
        return "Mensajes desde la conexión";
      default:
        return sync.messages ? count + " en el historial disponible" : "";
    }
  }
  const unavailable = (a) =>
    a.expires <= Date.now() ||
    a.channels.some((c) => c.connection === "relink");
  const connectCard = (
    a,
    pending,
  ) => `<div class="mc-account" id="mc-card-${esc(a.key)}">
      ${pending ? stack(a.channels.map((c) => c.kind)) : profileGroup(a)}
      <div class="mc-profile-copy"><h3>${esc(a.name)}</h3>
      <p>${[a.business, label(a), a.channels.find((c) => c.kind === "instagram")?.handle || a.channels.find((c) => c.kind === "instagram")?.name].filter(Boolean).map(esc).join(" · ")}</p>
      ${
        pending
          ? ""
          : `<small>${unavailable(a) ? "Vuelve a vincular esta cuenta" : a.status === "PENDING" ? "Registro pendiente" : "Acceso hasta el " + esc(new Date(a.expires).toLocaleDateString("es-MX"))}</small>
        ${a.channels.map((c) => `<small>${names[c.kind]} · ${esc(c.connection === "blocked" ? "Revisa la conexión" : historyStatus(c.sync))}</small>`).join("")}`
      }
      </div><div class="mc-actions">
      ${
        pending
          ? `<button data-do="connect" data-key="${esc(a.key)}">Conectar</button>`
          : `${state.enabled && a.status === "PENDING" ? `<button data-do="register" data-key="${esc(a.key)}">Registrar número</button>` : ""}
      ${
        state.enabled && unavailable(a)
          ? `<button data-do="${a.type === "pages" ? "pages" : "existing"}">Volver a vincular</button>`
          : state.enabled && a.status !== "PENDING"
            ? `${a.channels.map((c) => `<a class="button mc-link" href="${esc(inboxUrl(c))}" aria-label="Abrir bandeja de ${names[c.kind]} de ${esc(c.name)}">${a.channels.length > 1 ? names[c.kind] : "Abrir bandeja"}</a>`).join("")}
         <button class="mc-icon" data-do="sync" data-key="${esc(a.key)}" aria-label="Actualizar perfil e historial de ${esc(a.name)}" title="Actualizar perfil e historial">${icon("refresh")}</button>`
            : ""
      }
      <button class="danger-link" data-do="disconnect" data-key="${esc(a.key)}">Desconectar</button>`
      }</div></div>`;

  function refreshProfiles(attempt = 0) {
    clearTimeout(poll);
    const n = epoch;
    if (attempt >= 12 || signal.aborted || tab !== "channels") return;
    poll = setTimeout(
      async () => {
        if (n !== epoch || signal.aborted || tab !== "channels") return;
        if (document.hidden) {
          refreshProfiles(attempt + 1);
          return;
        }
        try {
          const next = await api();
          if (n !== epoch || signal.aborted) return;
          if (
            JSON.stringify(next.channels) !== JSON.stringify(state.channels)
          ) {
            const active = document.activeElement?.closest?.("[data-key]");
            const previous = state;
            state = next;
            channels(previous);
            if (active && !active.isConnected)
              Array.from(root.querySelectorAll("[data-key]"))
                .find(
                  (b) =>
                    b.dataset.key === active.dataset.key &&
                    b.dataset.do === active.dataset.do,
                )
                ?.focus({ preventScroll: true });
          }
          if (
            attempt < 3 ||
            metaRoutes().some((c) =>
              ["pending", "syncing"].includes(c.sync?.state),
            )
          )
            refreshProfiles(attempt + 1);
        } catch {
          /* A manual refresh can be tried later. */
        }
      },
      attempt < 3 ? 3000 : 9000,
    );
  }
  function channels(previous) {
    const can = state.enabled;
    // Pending grants can share IDs with installed cards. Retry failed avatars on a full refresh.
    if (
      previous &&
      previous.enabled === can &&
      !previous.pending.length &&
      !state.pending.length &&
      state.channels.length === previous.channels.length &&
      state.channels.every(
        (a, i) => a.key === previous.channels[i].key && a.expires > Date.now(),
      ) &&
      !root.querySelector("#mc-register, .mc-highlight, .mc-avatar-failed")
    ) {
      const changed = state.channels.filter(
        (a, i) => JSON.stringify(a) !== JSON.stringify(previous.channels[i]),
      );
      if (changed.length * 2 <= state.channels.length + qr.length) {
        for (const a of changed)
          $("mc-card-" + a.key).outerHTML = connectCard(a, false);
        return;
      }
    }
    const setup = !qr.length && me.numbers.length === 1;
    $("mc-view").innerHTML = `
      ${
        state.pending.length
          ? `<section class="mc-group mc-pending"><div class="mc-between"><h2>Elige lo que quieres conectar</h2><button class="mc-text" data-do="discard">Descartar</button></div>
      <p>Al conectar, Essoria consultará los chats que Meta permita recuperar. Podrás retirar cada canal cuando quieras.</p>${state.pending.map((a) => connectCard(a, true)).join("")}</section>`
          : ""
      }
      ${state.channels.length ? `<section class="mc-group"><h2>Cuentas de Meta</h2>${state.channels.map((a) => connectCard(a, false)).join("")}</section>` : ""}
      ${!can && !me.billing.accessActive ? '<div class="access-info">El acceso está pausado. Aún puedes retirar tus conexiones. <a href="/app/cuenta#facturacion">Revisar mi plan</a></div>' : ""}
      ${
        can
          ? `<div class="mc-grid">
        <section class="mc-provider">
          ${stack(["messenger", "instagram"])}
          <h2>Messenger e Instagram</h2><p>Conecta tu página de Facebook y su cuenta profesional de Instagram para consultar y responder mensajes.</p>
          <button data-do="pages">Continuar con Facebook ${icon("next")}</button>
        </section>
        <section class="mc-provider">
          ${stack(["whatsapp"])}
          <h2>WhatsApp Business</h2><p>Elige un número de Cloud API o registra uno nuevo. Los mensajes anteriores requieren que WhatsApp Business permita compartir el historial.</p>
          <div class="mc-actions"><button data-do="existing">Conectar cuenta ${icon("next")}</button><a href="/app/whatsapp">Registrar número</a></div>
        </section>
      </div>`
          : metaUnavailable
            ? metaError()
            : !me.billing.metaAvailable
              ? `<section class="mc-group mc-option">
         ${stack(["messenger", "instagram", "whatsapp"])}
         <div><h2>Canales oficiales de Meta</h2>
         <p>Messenger, Instagram y WhatsApp Business están en prueba privada. Puedes solicitar acceso para tu negocio.</p></div>
         <a class="button" href="/acceso-meta">Solicitar acceso temprano ${icon("next")}</a>
       </section>`
              : ""
      }
      <section class="mc-group">
        <div class="mc-between"><h2>WhatsApp por QR</h2><a class="mc-manage" href="${setup ? esc(instanceUrl(me.numbers[0])) : "/app/conexiones"}">${setup ? "Abrir instancia" : "Ver instancias"} ${icon("next")}</a></div>
        <p>${qr.length ? "" : "Vincula un teléfono en Instancias. "}La conexión por QR es una alternativa no oficial.</p>
        ${qr
          .map(
            (c) => `<div class="mc-account">
          ${stack(["qr"])}
          <div class="mc-profile-copy"><h3>${esc(c.name)}</h3>
          <p>${[stateText(c.state), historyStatus(c.sync)].filter(Boolean).map(esc).join(" · ")}</p></div>
          <div class="mc-actions">
            <a class="button mc-link" href="${esc(inboxUrl(c))}" aria-label="Abrir bandeja de WhatsApp QR de ${esc(c.name)}">Abrir bandeja</a>
            <a href="${esc(c.href)}" aria-label="Administrar WhatsApp QR de ${esc(c.name)}">Administrar</a>
          </div></div>`,
          )
          .join("")}
      </section>
      <div class="mc-explain">${icon("shield")}<p>Tú decides qué canales puede leer cada agente y si puede responder. <a href="/app/agentes">Gestionar agentes</a> · <a href="/eliminacion-de-datos">Cómo borrar los datos</a></p></div>`;
  }
  function metaError() {
    return '<div class="access-info">No pudimos consultar las conexiones de Meta. <a href="">Volver a intentar</a></div>';
  }
  function stop() {
    clearTimeout(poll);
    reads.abort();
    lastList = lastLog = null;
    reads = new AbortController();
    epoch++;
    busy = false;
  }
  function change(target, quiet = false) {
    if (!quiet) notice("");
    stop();
    const showTemplates = state.enabled && whatsapps().length > 0;
    tab = managing
      ? "channels"
      : target === "templates" && showTemplates
        ? "templates"
        : "inbox";
    const tabs = [
      ["inbox", "Bandeja"],
      ["templates", "Plantillas"],
    ];
    root.innerHTML = `<div class="section-bar mc-head"><div><h1>${managing ? "Conexiones" : "Mensajes"}</h1><p>${description[tab]}</p></div>
    ${
      managing
        ? ready()
          ? `<a class="button mc-link" href="/app/mensajes">Abrir bandeja ${icon("next")}</a>`
          : ""
        : `<div class="mc-tools">${showTemplates ? `<nav class="mc-tabs" aria-label="Opciones de mensajes">${tabs.map(([id, title]) => `<button data-do="tab" data-tab="${id}" ${id === tab ? 'aria-current="page"' : ""}>${title}</button>`).join("")}</nav>` : ""}
    <a class="mc-manage" href="/app/canales">Conexiones ${icon("next")}</a></div>`
    }</div>
    ${!managing && metaUnavailable ? metaError() : ""}
    ${!managing && state.pending.length ? '<div class="access-info">Hay cuentas de Meta pendientes de confirmar. <a href="/app/canales">Revisar selección</a></div>' : ""}
    <div id="mc-view" class="mc-view"></div>`;
    if (tab === "channels") {
      channels();
      if (
        state.enabled &&
        metaRoutes().some(
          (c) =>
            ["pending", "syncing"].includes(c.sync?.state) ||
            c.connection === "unchecked",
        )
      )
        refreshProfiles();
    }
    if (tab === "inbox") inbox();
    if (tab === "templates") templates();
  }
  function optionName(c) {
    return c.kind === "qr" && c.state !== "open" && c.sync?.messages
      ? c.name + " · Solo historial"
      : c.name;
  }
  function channelOptions() {
    const routes = allRoutes();
    const kinds = [...new Set(routes.map((c) => c.kind))];
    return kinds
      .map(
        (kind) =>
          `<optgroup label="${names[kind]}">${routes
            .filter((c) => c.kind === kind)
            .map(
              (c) =>
                `<option value="${esc(c.key)}" ${c.key === chosen ? "selected" : ""}>${esc(optionName(c))}</option>`,
            )
            .join("")}</optgroup>`,
      )
      .join("");
  }
  const loadingThreads = '<div class="loading" role="status">Cargando…</div>';
  function inbox() {
    if (!chosen)
      chosen =
        allRoutes().find((o) => o.kind !== "qr" || o.state === "open")?.key ??
        qr[0]?.key;
    const c = selected();
    if (!c) {
      const empty = entitled.find((n) => n.id === chosen);
      if (empty) {
        $("mc-view").innerHTML =
          `<section class="empty"><h2>${esc(numberName(empty))}</h2>
          <p>Vincula este teléfono para empezar a recibir mensajes.</p>
          <a class="button" href="${esc(instanceUrl(empty))}">Vincular con QR</a>
          ${ready() ? '<a href="/app/mensajes">Ver mis canales</a>' : ""}
        </section>`;
        return;
      }
      const paused = !me.billing.accessActive && !state.enabled;
      $("mc-view").innerHTML = `<section class="empty">
        <h2>${paused ? "Tu acceso está pausado" : chosen ? "Canal no disponible" : "Conecta tu primera cuenta"}</h2>
        <p>${paused ? "Revisa tu plan para volver a consultar tus conversaciones." : chosen ? "Este canal no está disponible en tu cuenta." : "Vincula tu WhatsApp por QR o consulta el acceso a los canales de Meta."}</p>
        ${paused ? '<a class="button" href="/app/cuenta#facturacion">Revisar mi plan</a>' : ready() ? '<a class="button" href="/app/mensajes">Ver mis canales</a>' : '<a class="button" href="/app/canales">Ver conexiones</a>'}
      </section>`;
      return;
    }
    threads = [];
    $("mc-view").innerHTML = `<div class="mc-inbox" id="mc-inbox">
      <div class="mc-list">
        <div class="mc-selector"><label for="mc-channel">Canal · ${names[c.kind]}</label>
          <div>${profile(c, 26)}<select id="mc-channel">${channelOptions()}</select></div>
          <small id="mc-history-state"></small>
          ${isQR() ? `<a id="mc-reconnect" href="${esc(c.href)}">Revisar instancia</a>` : ""}
        </div>
        <div class="mc-between mc-list-head"><h2>Conversaciones</h2><button class="mc-icon" data-do="refresh" aria-label="Actualizar conversaciones">${icon("refresh")}</button></div>
        ${isQR() ? `<label class="search mc-search">${icon("search")}<input type="search" id="mc-search" aria-label="Buscar contacto, grupo o número" placeholder="Buscar nombre o número" autocomplete="off" maxlength="100" value="${esc(search)}"></label>` : ""}
        <div id="mc-threads" class="mc-threads">${loadingThreads}</div>
      </div>
      <section id="mc-room" class="mc-room" aria-label="Conversación"></section></div>`;
    syncStatus(c, c.sync);
    $("mc-channel").onchange = (e) => {
      if (sending) return;
      templateKey = "";
      chosen = e.target.value;
      search = "";
      pageOffset = 0;
      const next = selected();
      history.replaceState(null, "", inboxUrl(next));
      // QR routes share a selector and search box. Reset the conversation in place.
      if (c.kind === "qr" && next.kind === "qr") {
        notice("");
        threads = [];
        $("mc-search").value = "";
        $("mc-reconnect").href = next.href;
        syncStatus(next, next.sync);
        $("mc-threads").innerHTML = loadingThreads;
        openThread("", false);
      } else change("inbox");
      $("mc-channel").focus({ preventScroll: true });
    };
    if (isQR())
      $("mc-search").oninput = (e) => {
        if (sending) return;
        search = e.target.value;
        pageOffset = 0;
        threads = [];
        $("mc-threads").innerHTML =
          '<div class="loading" role="status">Buscando…</div>';
        openThread(
          "",
          false,
          e.isComposing || e.inputType !== "insertFromPaste",
        );
      };
    openThread("", false);
  }
  function syncStatus(c, sync) {
    if (c.kind === "qr") {
      $("mc-reconnect").hidden = c.state === "open";
      const option = $("mc-channel").selectedOptions[0];
      if (option && option.textContent !== optionName(c))
        option.textContent = optionName(c);
    }
    $("mc-history-state").textContent = [
      c.kind === "qr" ? stateText(c.state) : "",
      historyStatus(sync),
    ]
      .filter(Boolean)
      .join(" · ");
  }
  function threadList(more) {
    const { humanTime, when } = dates();
    const el = $("mc-threads"),
      before = el.scrollTop;
    const active = document.activeElement?.dataset?.thread;
    el.innerHTML = `${
      threads
        .map(
          (
            o,
          ) => `<button data-do="thread" data-thread="${esc(o.thread)}" class="mc-thread" ${o.thread === current ? 'aria-current="true"' : ""}>
     <span class="mc-contact" aria-hidden="true">${o.label.startsWith("+") ? icon("phone") : esc(Array.from(o.label.trim())[0]?.toUpperCase())}</span>
     <span class="mc-thread-copy"><strong>${esc(o.label)}</strong><small>${o.outgoing ? "Tú · " : ""}${esc(o.text)}</small></span>
     <span class="mc-side">${today(o.at) ? humanTime(o.at) : when(o.at)}${o.unread ? `<b aria-label="${esc(o.unread)} nuevos">${o.unread > 99 ? "99+" : esc(o.unread)}</b>` : ""}</span>
    </button>`,
        )
        .join("") ||
      `<p class="mc-list-empty" role="status">${search.trim() ? "No encontramos conversaciones con ese nombre o número." : "Los mensajes nuevos aparecerán aquí."}</p>`
    }
    ${pageOffset || more ? `<div class="mc-page">${pageOffset ? '<button class="mc-text" data-do="newer">Recientes</button>' : ""}${more ? '<button class="mc-text" data-do="older">Anteriores</button>' : ""}</div>` : ""}`;
    el.scrollTop = before;
    if (active)
      el.querySelector('[data-thread="' + CSS.escape(active) + '"]')?.focus({
        preventScroll: true,
      });
  }
  function openThread(key, focus = true, debounce = false) {
    stop();
    current = key;
    historyOffset = 0;
    remoteRows = [];
    remoteThread = nextCursor = remoteState = "";
    remotePartial = localMore = false;
    rows = [];
    canReply = null;
    const c = selected(),
      room = $("mc-room"),
      item = threads.find((t) => t.thread === key);
    $("mc-inbox").classList.toggle("mc-active", !!item);
    if (!item) {
      room.innerHTML = `<div class="mc-zero"><div>${profile(c, 48)}</div><h2>${esc(c.name)}</h2><p>${c.status === "PENDING" ? "Completa el registro del número en Conexiones." : c.expires <= Date.now() || c.connection === "relink" ? "Vuelve a vincular esta cuenta en Conexiones." : "Selecciona un chat para consultar los mensajes disponibles de " + names[c.kind] + "."}</p></div>`;
    } else {
      room.innerHTML = `<header class="mc-room-head">
        <button class="mc-icon mc-back" data-do="back" aria-label="Volver a conversaciones">${icon("back")}</button>${platform(c.kind, 28)}
        <div><h2>${esc(item.label)}</h2><p>${item.kind === "group" ? "Grupo · " : ""}${names[c.kind]} · ${esc(c.name)}</p></div>
      </header>
      <div class="mc-log" role="log" id="mc-log" aria-label="Mensajes de la conversación" aria-live="polite"><div class="loading">Cargando mensajes…</div></div>
      <form class="mc-compose" id="mc-compose" autocomplete="off">
        <p id="mc-delivery" role="status"></p>
        <p id="mc-closed" hidden></p><div id="mc-entry"><textarea aria-label="Tu respuesta" placeholder="Escribe una respuesta…" rows="2" maxlength="1000" required></textarea>
          <button aria-label="Enviar respuesta">Enviar ${icon("next")}</button></div>
        <small id="mc-until"></small>
      </form>`;
      const form = $("mc-compose"),
        input = form.querySelector("textarea");
      const scope = chosen + "/" + key;
      const draft = drafts.get(scope) ?? {};
      const n = epoch;
      input.value = draft.text ?? "";
      $("mc-delivery").textContent = draft.warning ?? "";
      input.oninput = () => {
        draft.text = input.value;
        drafts.set(scope, draft);
      };
      input.onkeydown = (e) => {
        if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
          e.preventDefault();
          if (!sending && input.value.trim()) form.requestSubmit();
        }
      };
      form.onsubmit = async (e) => {
        e.preventDefault();
        const text = input.value.trim();
        if (
          sending ||
          !text ||
          n !== epoch ||
          !form.isConnected ||
          input.disabled
        )
          return;
        const latest = threads.find((t) => t.thread === key);
        if (!latest) return;
        compose(latest);
        if (input.disabled) return;
        if (draft.uncertain === text) {
          $("mc-delivery").textContent =
            "Este envío sigue sin confirmarse. Revisa el chat antes de enviar otra respuesta.";
          return;
        }
        // A manual retry after a network error must reuse the same operation,
        // even when the operator has switched threads in the meantime.
        if (draft.request?.text !== text)
          draft.request = {
            text,
            route: chosen,
            thread: key,
            requestId: crypto.randomUUID(),
          };
        drafts.set(scope, draft);
        sending = true;
        input.readOnly = true;
        form.querySelector("button").disabled = true;
        $("mc-channel").disabled = true;
        if ($("mc-search")) $("mc-search").disabled = true;
        notice("");
        try {
          const result = await inboxApi(
            isQR() ? "reply" : "send",
            draft.request,
          );
          if (n !== epoch || !form.isConnected) return;
          if (result.status === "failed") {
            draft.warning =
              "No se pudo enviar la respuesta. Revisa el estado de la conexión.";
            delete draft.request;
          } else {
            input.value = draft.text = "";
            if (!["accepted", "delivered", "read"].includes(result.status)) {
              draft.uncertain = text;
              draft.warning =
                "No se confirmó el envío. Revisa la conversación en el canal antes de volver a responder.";
            } else {
              drafts.delete(scope);
              delete draft.uncertain;
              draft.warning = "";
            }
            delete draft.request;
          }
        } catch (e) {
          if (n === epoch)
            draft.warning =
              e.message + " Comprueba el estado en la conversación.";
        } finally {
          sending = false;
          if (n === epoch && form.isConnected) {
            $("mc-delivery").textContent = draft.warning;
            $("mc-channel").disabled = false;
            if ($("mc-search")) $("mc-search").disabled = false;
            input.readOnly = false;
            form.querySelector("button").disabled = false;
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
    if (debounce) poll = setTimeout(() => sync(true), 260);
    else sync(true);
  }
  function compose(item) {
    const c = selected();
    const stopped = c.expires <= Date.now() || c.connection === "relink";
    const active =
      c.kind === "qr"
        ? c.state === "open" && item.canReply === true && canReply === true
        : item.until > Date.now() &&
          !stopped &&
          c.connection !== "blocked" &&
          c.status !== "PENDING";
    $("mc-closed").hidden = active;
    $("mc-entry").hidden = !active;
    $("mc-entry").querySelector("textarea").disabled = !active;
    if (c.kind === "qr") {
      $("mc-until").textContent = "";
      $("mc-closed").innerHTML =
        c.state !== "open"
          ? `${esc(stateText(c.state))}. Para responder o descargar archivos, <a href="${esc(c.href)}">revisa la instancia</a>.`
          : item.canReply && canReply === null
            ? "Consultando la conversación…"
            : "Este chat solo está disponible para lectura.";
      return;
    }
    $("mc-closed").textContent = stopped
      ? "El permiso venció. Vuelve a conectar el canal."
      : c.connection === "blocked" || c.status === "PENDING"
        ? "Revisa el estado del canal en Conexiones."
        : item.historyOnly
          ? "Historial de Meta. Espera un nuevo mensaje para responder."
          : "La ventana de atención terminó. Espera otro mensaje para responder.";
    const { humanTime, when } = dates();
    $("mc-until").textContent = active
      ? "Puedes responder hasta el " +
        when(item.until) +
        " a las " +
        humanTime(item.until)
      : "";
  }
  function attachments(m, channel, viaQR) {
    return (m.attachments || [])
      .map((media, index) => {
        const name =
          media.fileName ||
          {
            image: "Foto",
            audio: "Audio",
            video: "Video",
            document: "Archivo",
          }[media.kind] ||
          "Archivo";
        if (
          (viaQR && channel.state !== "open") ||
          (m.outgoing && channel.kind === "whatsapp" && !m.remote)
        )
          return `<small>${esc(name)}</small>`;
        const q = new URLSearchParams({
          route: chosen,
          thread: current,
          messageId: m.messageId || m.id,
          index: String(index),
        });
        if (m.remote && m.messageId) q.set("historyThread", remoteThread);
        return `<a class="mc-file" href="/api/app/${viaQR ? "qr" : "meta"}/media?${esc(q.toString())}" download referrerpolicy="no-referrer">Descargar ${esc(name)}</a>`;
      })
      .join("");
  }
  function log(more, down = false, older = false) {
    const el = $("mc-log"),
      channel = selected(),
      viaQR = isQR();
    const distance = el.scrollHeight - el.scrollTop - el.clientHeight;
    localMore = more;
    const available =
      !viaQR && threads.find((t) => t.thread === current)?.history;
    const known = new Set(rows.flatMap((m) => [m.id, m.historyId]));
    const combined = [
      ...remoteRows.filter((m) => !known.has(m.id)),
      ...rows,
    ].sort((a, b) => a.at - b.at);
    const historyText =
      remoteState === "error"
        ? "Volver a consultar Meta"
        : nextCursor
          ? "Ver más mensajes de Meta"
          : "Ver historial de Meta";
    const elements = [];
    if (more)
      elements.push(
        '<button class="mc-text mc-history" data-do="history">Ver mensajes anteriores</button>',
      );
    else if (
      available &&
      remoteState !== "loading" &&
      (remoteState !== "done" || nextCursor)
    )
      elements.push(
        `<button class="mc-text mc-history" data-do="remote">${historyText}</button>`,
      );
    if (remoteState === "loading")
      elements.push('<p class="mc-date">Consultando el historial…</p>');
    else if (remotePartial)
      elements.push(
        '<p class="mc-date">Meta solo devolvió una parte de los mensajes.</p>',
      );
    else if (remoteState === "done" && !combined.length)
      elements.push(
        '<p class="mc-date">Meta no devolvió mensajes disponibles.</p>',
      );
    if (!combined.length && !remoteState)
      elements.push(
        '<p class="mc-date">No hay mensajes disponibles en este chat.</p>',
      );
    const { when, humanTime } = dates();
    let lastDate;
    for (const m of combined) {
      const date = when(m.at);
      if (lastDate !== date)
        elements.push(`<p class="mc-date">${today(m.at) ? "Hoy" : date}</p>`);
      lastDate = date;
      elements.push(`<div class="mc-bubble ${m.outgoing ? "mc-out" : ""}">
        <p dir="auto">${esc(m.text)}</p>${attachments(m, channel, viaQR)}
        <small class="mc-${esc(m.status || "remote")}">${humanTime(m.at)}${m.remote ? " · Historial" : m.outgoing ? " · " + (labels[m.status] ?? "Por confirmar") : ""}</small></div>`);
    }
    const template = document.createElement("template");
    template.innerHTML = elements.join("");
    updateLog(el, template.content);
    if (older) el.scrollTop = el.scrollHeight - el.clientHeight - distance;
    else if (down || distance < 80) el.scrollTop = el.scrollHeight;
  }
  async function fetchHistory(initial) {
    if (
      !current ||
      isQR() ||
      remoteState === "loading" ||
      !threads.find((t) => t.thread === current)?.history
    )
      return;
    const n = epoch;
    remoteState = "loading";
    log(localMore, initial, !initial);
    try {
      const params = new URLSearchParams({ route: chosen, thread: current });
      if (nextCursor && remoteThread) {
        params.set("historyThread", remoteThread);
        params.set("cursor", nextCursor);
      }
      const remote = await api("history?" + params.toString());
      if (epoch !== n) return;
      if (remote.historyThread !== remoteThread) {
        remoteRows = [];
        remotePartial = false;
      }
      remoteThread = remote.historyThread;
      nextCursor = remote.nextCursor || "";
      const known = new Set(remoteRows.map((m) => m.id));
      for (const m of remote.items)
        if (!known.has(m.id)) {
          remoteRows.push({ ...m, remote: true });
          known.add(m.id);
        }
      remotePartial =
        remotePartial || remote.incomplete || !!remote.unavailable;
      remoteState = "done";
    } catch (e) {
      if (epoch !== n) return;
      remoteState = "error";
      nextCursor = "";
      notice(e.message);
    }
    log(localMore, initial, !initial);
  }
  let lastList = null,
    lastLog = null;
  async function sync(down = false) {
    if (signal.aborted || tab !== "inbox" || busy || sending || !selected())
      return;
    const n = epoch;
    clearTimeout(poll);
    if (document.hidden && !down) {
      poll = setTimeout(sync, 9000);
      return;
    }
    busy = true;
    try {
      const params = new URLSearchParams({
        route: chosen,
        offset: String(pageOffset),
      });
      if (isQR() && search.trim()) params.set("q", search.trim());
      const page = await inboxApi(
        "threads?" + params,
        undefined,
        down ? null : lastList,
      );
      const list = page.value;
      if (n !== epoch) return;
      threads = list.items;
      const c = selected();
      if (isQR()) {
        c.state = list.state;
        c.sync = list.sync;
      }
      syncStatus(c, list.sync);
      if (page !== lastList) {
        lastList = page;
        threadList(list.more);
      }
      const item = threads.find((t) => t.thread === current);
      if (!current || sending) return;
      if (!item) {
        openThread("", false);
        return;
      }
      compose(item);
      if (!isQR() && item.historyOnly) {
        if (!remoteState) await fetchHistory(true);
        return;
      }
      const logPage = await inboxApi(
        "messages?" + new URLSearchParams({ route: chosen, thread: current }),
        undefined,
        down ? null : lastLog,
      );
      const batch = logPage.value;
      if (n !== epoch) return;
      if (isQR()) {
        c.state = batch.state;
        canReply = batch.canReply === true;
        syncStatus(c, c.sync);
        compose(item);
      }
      if (logPage !== lastLog) {
        lastLog = logPage;
        const known = new Set(batch.items.map((m) => m.id));
        const earlier = historyOffset
          ? rows.filter((m) => !known.has(m.id) && m.at <= batch.items[0]?.at)
          : [];
        rows = [...earlier, ...batch.items];
        log(historyOffset ? localMore : batch.more, down);
      }
      if (!isQR() && item.unread && !document.hidden)
        await api("seen", {
          route: chosen,
          thread: current,
          until: item.at,
        }).catch((error) => {
          if (n === epoch) notice(error.message);
        });
    } catch (e) {
      if (n !== epoch || sending) return;
      lastList = lastLog = null;
      $("mc-threads").innerHTML =
        `<p class="mc-list-empty" role="status">${esc(e.message)}</p><button class="mc-text" data-do="refresh">Reintentar</button>`;
      if (current) {
        threads = [];
        rows = [];
        remoteRows = [];
        current = "";
        $("mc-inbox").classList.remove("mc-active");
        $("mc-room").replaceChildren();
      }
    } finally {
      if (n === epoch) {
        busy = false;
        poll = setTimeout(sync, 5000);
      }
    }
  }
  async function older() {
    const n = epoch;
    const old = await inboxApi(
      "messages?" +
        new URLSearchParams({
          route: chosen,
          thread: current,
          offset: String(rows.length),
        }),
    );
    if (n !== epoch) return;
    const existing = new Set(rows.map((m) => m.id));
    rows = [...old.items.filter((m) => !existing.has(m.id)), ...rows];
    historyOffset = rows.length;
    log(old.more, false, true);
  }

  function templates() {
    const accounts = whatsapps();
    const key = templateKey || selected()?.asset;
    const picked = accounts.find((a) => a.key === key) ?? accounts[0];
    templateKey = picked.key;
    $("mc-view").innerHTML = `<section class="mc-group">
      <div class="mc-between"><div class="mc-selector"><label for="mc-wa">Número de WhatsApp</label>
        <div>${platform("whatsapp", 24)}<select id="mc-wa">${accounts.map((a) => `<option value="${esc(a.key)}" ${a === picked ? "selected" : ""}>${esc(a.name)}</option>`).join("")}</select></div>
      </div><div class="mc-actions"><button class="mc-icon" data-do="reload" aria-label="Actualizar plantillas">${icon("refresh")}</button>
      <button data-do="create">${icon("plus")} Nueva plantilla</button></div></div>
      <h2 class="mc-list-title">Plantillas de la cuenta</h2><div id="mc-templates"><div class="loading">Consultando a Meta…</div></div></section>`;
    $("mc-wa").onchange = (e) => {
      templateKey = e.target.value;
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
    const number = whatsapps().find((a) => a.key === templateKey);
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
     <div class="mc-bubble"><p id="mc-copy" dir="auto">Aquí aparecerá tu mensaje.</p><small>${dates().humanTime(Date.now())}</small></div></section></div>`;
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
        const template = await api("templates", { key: number.key, ...data });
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
    stop();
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
    if (op === "remote") return fetchHistory(false);
    if (op === "sync") {
      await api("sync", { key });
      notice("Actualizando el perfil y el historial disponible.");
      refreshProfiles();
      return;
    }
    if (op === "older" || op === "newer") {
      pageOffset = Math.max(0, pageOffset + (op === "older" ? 50 : -50));
      return change("inbox");
    }
    if (op === "create") return newTemplate();
    if (op === "reload") return change("templates");
    if (op === "register") return register(key);
    if (op === "cancel") return change("channels");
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
          ". Estamos consultando los mensajes disponibles.",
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
      chosen = current = "";
      pageOffset = 0;
      change("channels");
      notice(
        result.remote === "check"
          ? "Canal y mensajes eliminados. Revisa también los permisos en las integraciones comerciales de Meta."
          : "Canal y conversaciones eliminados de Essoria.",
      );
    }
  }
  root.addEventListener(
    "error",
    (e) => {
      const image = e.target;
      if (image.matches?.("img.mc-avatar")) {
        image.classList.replace("mc-avatar", "mc-avatar-failed");
        image.src = "/assets/brand/essoria/v2/mark-light.svg";
      }
    },
    { signal, capture: true },
  );
  const destroy = () => {
    stop();
    controller.abort();
    drafts.clear();
    threads = [];
    rows = [];
    remoteRows = [];
    remoteThread = nextCursor = "";
  };
  root.addEventListener(
    "click",
    async (e) => {
      const button = e.target.closest?.("[data-do]");
      if (!button || button.disabled) return;
      const n = epoch;
      if (sending) {
        notice("Estamos confirmando el envío.");
        return;
      }
      button.disabled = true;
      try {
        await action(button);
      } catch (error) {
        if (n === epoch && !signal.aborted) notice(error.message);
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
  state = await api().catch(() => {
    metaUnavailable = true;
    return { enabled: false, channels: [], pending: [] };
  });
  if (signal.aborted || !root.isConnected) return;
  if (!managing) {
    if (
      !qrFocus &&
      assetFocus &&
      state.channels.some((a) => a.key === assetFocus)
    ) {
      location.replace("/app/canales?canal=" + encodeURIComponent(assetFocus));
      return;
    }
    chosen = qrFocus || assetFocus || "";
    if (qrFocus && !entitled.some((n) => n.id === qrFocus))
      chosen = "unavailable";
  }
  change(managing ? "channels" : "inbox", true);
  if (managing && assetFocus) {
    const asset = state.channels.find(
      (a) =>
        a.key === assetFocus || a.channels.some((c) => c.key === assetFocus),
    );
    if (asset) {
      const card = $("mc-card-" + asset.key);
      card?.classList.add("mc-highlight");
      card?.scrollIntoView({ block: "center" });
    }
  }
}
