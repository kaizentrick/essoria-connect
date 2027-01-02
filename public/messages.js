import { tr, protectDrafts } from "./language.js?v=1";
import { byId as $, request, notice } from "./essoria.js?v=4.0";
const names = {
  messenger: "Messenger",
  instagram: "Instagram",
  whatsapp: "WhatsApp Business",
  qr: "WhatsApp QR",
};
const labels = {
  accepted: tr("Aceptado", "Accepted"),
  delivered: tr("Entregado", "Delivered"),
  read: tr("Leído", "Read"),
  sending: tr("Enviando", "Sending"),
  failed: tr("No enviado", "Not sent"),
  uncertain: tr("Resultado incierto", "Outcome unknown"),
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
    humanTime: new Intl.DateTimeFormat(tr("es-MX", "en-US"), {
      hour: "2-digit",
      minute: "2-digit",
    }).format,
    when: new Intl.DateTimeFormat(tr("es-MX", "en-US"), {
      day: "numeric",
      month: "short",
    }).format,
  };
}
const today = (ms) => new Date(ms).toDateString() === new Date().toDateString();
const warnings = {
  "sin-activos": tr(
    "Meta no devolvió activos compatibles. Comprueba tu acceso al negocio y la selección de páginas o números.",
    "Meta returned no supported assets. Check your business access and the Pages or numbers you selected.",
  ),
  cancelado: tr(
    "Cancelaste la conexión con Meta. Puedes retomarla aquí.",
    "You canceled the Meta connection. You can start again here.",
  ),
  caducado: tr(
    "La autorización de Meta caducó. Inicia la conexión de nuevo.",
    "Your Meta authorization expired. Start the connection again.",
  ),
  permisos: tr(
    "Meta no concedió los permisos necesarios. Comprueba tu rol y los activos seleccionados.",
    "Meta didn’t grant the required permissions. Check your role and the selected assets.",
  ),
  sesion: tr(
    "Esta autorización ya no está disponible. Vuelve a conectar el canal.",
    "This authorization is no longer available. Reconnect the channel.",
  ),
  proveedor: tr(
    "No pudimos consultar tus activos en Meta. Revisa los permisos de la aplicación.",
    "We couldn’t retrieve your Meta assets. Check the app permissions.",
  ),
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
    ? me.billing.balance
      ? me.numbers
      : me.numbers.slice(0, me.billing.numberLimit ?? me.numbers.length)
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
      archived: n.archived,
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
  const checkingSend = tr(
    "Estamos confirmando el envío.",
    "We’re checking the send status.",
  );
  document.addEventListener(
    "essoria:language",
    (event) => {
      if (sending) {
        event.preventDefault();
        notice(checkingSend);
      }
    },
    { signal },
  );
  protectDrafts(
    () => [...drafts.values()].some((d) => d.text || d.request || d.uncertain),
    signal,
  );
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
  const whatsapps = () =>
    state.channels.filter(
      (c) => c.type === "whatsapp" && !c.channels[0]?.archived,
    );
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
  const label = (a) =>
    a.channels.map((c) => names[c.kind]).join(tr(" e ", " and "));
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
      Number(sync.chats ?? 0).toLocaleString(tr("es-MX", "en-US")) +
      (sync.chats === 1 ? " chat" : " chats");
    switch (sync.state ?? sync.status) {
      case "pending":
        return tr("Preparando el historial", "Preparing history");
      case "syncing":
        return count + tr(" · Sincronizando", " · Syncing");
      case "ready":
      case "latest_batch_received":
        return (
          count + tr(" en el historial disponible", " in available history")
        );
      case "available":
        return count + tr(" · Historial disponible", " · History available");
      case "partial":
        return count + tr(" · Historial parcial", " · Partial history");
      case "shared":
        return tr(
          "Historial compartido por WhatsApp",
          "History shared by WhatsApp",
        );
      case "waiting":
        return tr(
          "En espera del historial compartido",
          "Waiting for shared history",
        );
      case "webhooks":
        return tr("Mensajes desde la conexión", "Messages since connection");
      default:
        return sync.messages
          ? count + tr(" en el historial disponible", " in available history")
          : "";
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
          : `<small>${unavailable(a) ? tr("Vuelve a vincular esta cuenta", "Link this account again") : a.status === "PENDING" ? tr("Registro pendiente", "Registration pending") : tr("Acceso hasta el ", "Access until ") + esc(new Date(a.expires).toLocaleDateString(tr("es-MX", "en-US")))}</small>
        ${a.channels.map((c) => `<small>${names[c.kind]} · ${esc(c.archived ? tr("Solo historial", "History only") : c.connection === "blocked" ? tr("Revisa la conexión", "Check connection") : historyStatus(c.sync))}</small>`).join("")}`
      }
      </div><div class="mc-actions">
      ${
        pending
          ? `<button data-do="connect" data-key="${esc(a.key)}">${tr("Conectar", "Connect")}</button>`
          : `${state.enabled && a.status === "PENDING" ? `<button data-do="register" data-key="${esc(a.key)}">${tr("Registrar número", "Register number")}</button>` : ""}
      ${
        state.enabled && unavailable(a)
          ? `<button data-do="${a.type === "pages" ? "pages" : "existing"}">${tr("Volver a vincular", "Link again")}</button>`
          : state.enabled && a.status !== "PENDING"
            ? `${a.channels.map((c) => `<a class="button mc-link" href="${esc(inboxUrl(c))}" aria-label="${tr("Abrir bandeja de", "Open")} ${names[c.kind]} ${tr("de", "inbox for")} ${esc(c.name)}">${a.channels.length > 1 ? names[c.kind] : tr("Abrir bandeja", "Open inbox")}</a>`).join("")}
         <button class="mc-icon" data-do="sync" data-key="${esc(a.key)}" aria-label="${tr("Actualizar perfil e historial de", "Refresh profile and history for")} ${esc(a.name)}" title="${tr("Actualizar perfil e historial", "Refresh profile and history")}">${icon("refresh")}</button>`
            : ""
      }
      <button class="danger-link" data-do="disconnect" data-key="${esc(a.key)}">${tr("Desconectar", "Disconnect")}</button>`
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
          ? `<section class="mc-group mc-pending"><div class="mc-between"><h2>${tr("Cuentas por vincular", "Accounts to link")}</h2><button class="mc-text" data-do="discard">${tr("Descartar", "Discard")}</button></div>
      <p>${tr("Al vincular, compartirás el historial disponible.", "Linking shares your available history.")}</p>${state.pending.map((a) => connectCard(a, true)).join("")}</section>`
          : ""
      }
      ${state.channels.length ? `<section class="mc-group"><h2>${tr("Cuentas de Meta", "Meta accounts")}</h2>${state.channels.map((a) => connectCard(a, false)).join("")}</section>` : ""}
      ${!can && !me.billing.accessActive ? `<div class="access-info">${tr("Acceso pausado.", "Access paused.")} <a href="/app/cuenta#facturacion">${tr("Revisar mi plan", "Review my plan")}</a></div>` : ""}
      ${
        can
          ? `<div class="mc-grid">
        <section class="mc-provider">
          ${stack(["messenger", "instagram"])}
          <h2>${tr("Messenger e Instagram", "Messenger and Instagram")}</h2>
          <button data-do="pages">${tr("Continuar con Facebook", "Continue with Facebook")} ${icon("next")}</button>
        </section>
        <section class="mc-provider">
          ${stack(["whatsapp"])}
          <h2>WhatsApp Business</h2>
          <div class="mc-actions"><button data-do="existing">${tr("Conectar cuenta", "Connect account")} ${icon("next")}</button><a href="/app/whatsapp">${tr("Registrar número", "Register number")}</a></div>
        </section>
      </div>`
          : metaUnavailable && me.billing.metaAvailable
            ? metaError()
            : ""
      }
      <section class="mc-group">
        <div class="mc-between"><h2>${tr("WhatsApp por QR", "WhatsApp via QR")}</h2><a class="mc-manage" href="${setup ? esc(instanceUrl(me.numbers[0])) : "/app/conexiones"}">${setup ? tr("Abrir instancia", "Open instance") : tr("Ver instancias", "View instances")} ${icon("next")}</a></div>
        ${qr
          .map(
            (c) => `<div class="mc-account">
          ${stack(["qr"])}
          <div class="mc-profile-copy"><h3>${esc(c.name)}</h3>
          <p>${[stateText(c.state), historyStatus(c.sync)].filter(Boolean).map(esc).join(" · ")}</p></div>
          <div class="mc-actions">
            <a class="button mc-link" href="${esc(inboxUrl(c))}" aria-label="${tr("Abrir bandeja de WhatsApp QR de", "Open WhatsApp QR inbox for")} ${esc(c.name)}">${tr("Abrir bandeja", "Open inbox")}</a>
            <a href="${esc(c.href)}" aria-label="${tr("Administrar WhatsApp QR de", "Manage WhatsApp QR for")} ${esc(c.name)}">${tr("Administrar", "Manage")}</a>
          </div></div>`,
          )
          .join("")}
      </section>
      ${
        !can && !me.billing.metaAvailable && me.billing.accessActive
          ? `<section class="mc-group" aria-label="${tr("Canales de Meta", "Meta channels")}"><div class="mc-between">
              ${stack(["instagram", "messenger", "whatsapp"])}
              <button class="mc-text" data-do="request-meta" aria-label="${tr("Solicitar acceso a Instagram, Messenger y WhatsApp Business", "Request access to Instagram, Messenger and WhatsApp Business")}">${tr("Solicitar acceso", "Request access")} ${icon("next")}</button>
            </div></section>`
          : ""
      }`;
  }
  function metaError() {
    return `<div class="access-info">${tr("No pudimos consultar las conexiones de Meta.", "We couldn’t load your Meta connections.")} <a href="">${tr("Volver a intentar", "Try again")}</a></div>`;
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
      ["inbox", tr("Bandeja", "Inbox")],
      ["templates", tr("Plantillas", "Templates")],
    ];
    root.innerHTML = `<div class="section-bar mc-head"><div><h1>${managing ? tr("Conexiones", "Connections") : tr("Mensajes", "Messages")}</h1></div>
    ${
      managing
        ? ready()
          ? `<a class="button mc-link" href="/app/mensajes">${tr("Abrir bandeja", "Open inbox")} ${icon("next")}</a>`
          : ""
        : `<div class="mc-tools">${showTemplates ? `<nav class="mc-tabs" aria-label="${tr("Opciones de mensajes", "Messaging options")}">${tabs.map(([id, title]) => `<button data-do="tab" data-tab="${id}" ${id === tab ? 'aria-current="page"' : ""}>${title}</button>`).join("")}</nav>` : ""}
    <a class="mc-manage" href="/app/canales">${tr("Conexiones", "Connections")} ${icon("next")}</a></div>`
    }</div>
    ${!managing && metaUnavailable && me.billing.metaAvailable ? metaError() : ""}
    ${!managing && state.pending.length ? `<div class="access-info">${tr("Hay cuentas de Meta pendientes de confirmar.", "Some Meta accounts still need confirmation.")} <a href="/app/canales">${tr("Revisar selección", "Review selection")}</a></div>` : ""}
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
    return c.archived ||
      (c.kind === "qr" && c.state !== "open" && c.sync?.messages)
      ? c.name + tr(" · Solo historial", " · History only")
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
  const loadingThreads = `<div class="loading" role="status">${tr("Cargando…", "Loading…")}</div>`;
  function inbox() {
    if (!chosen)
      chosen =
        allRoutes().find(
          (o) => !o.archived && (o.kind !== "qr" || o.state === "open"),
        )?.key ?? qr[0]?.key;
    const c = selected();
    if (!c) {
      const empty = entitled.find((n) => n.id === chosen);
      if (empty) {
        $("mc-view").innerHTML =
          `<section class="empty"><h2>${esc(numberName(empty))}</h2>
          <a class="button" href="${esc(instanceUrl(empty))}">${tr("Vincular con QR", "Link with QR")}</a>
          ${ready() ? `<a href="/app/mensajes">${tr("Ver mis canales", "View my channels")}</a>` : ""}
        </section>`;
        return;
      }
      const paused = !me.billing.accessActive && !state.enabled;
      $("mc-view").innerHTML = `<section class="empty">
        <h2>${paused ? tr("Tu acceso está pausado", "Your access is paused") : chosen ? tr("Canal no disponible", "Channel unavailable") : tr("Conecta tu primera cuenta", "Connect your first account")}</h2>
        ${paused ? `<a class="button" href="/app/cuenta#facturacion">${tr("Revisar mi plan", "Review my plan")}</a>` : ready() ? `<a class="button" href="/app/mensajes">${tr("Ver mis canales", "View my channels")}</a>` : `<a class="button" href="/app/canales">${tr("Ver conexiones", "View connections")}</a>`}
      </section>`;
      return;
    }
    threads = [];
    $("mc-view").innerHTML = `<div class="mc-inbox" id="mc-inbox">
      <div class="mc-list">
        <div class="mc-selector"><label for="mc-channel">${tr("Canal ·", "Channel ·")} ${names[c.kind]}</label>
          <div>${profile(c, 26)}<select id="mc-channel">${channelOptions()}</select></div>
          <small id="mc-history-state"></small>
          ${isQR() ? `<a id="mc-reconnect" href="${esc(c.href)}">${tr("Revisar instancia", "Review instance")}</a>` : ""}
        </div>
        <div class="mc-between mc-list-head"><h2>${tr("Conversaciones", "Conversations")}</h2><button class="mc-icon" data-do="refresh" aria-label="${tr("Actualizar conversaciones", "Refresh conversations")}">${icon("refresh")}</button></div>
        ${isQR() ? `<label class="search mc-search">${icon("search")}<input type="search" id="mc-search" aria-label="${tr("Buscar contacto, grupo o número", "Search contacts, groups or numbers")}" placeholder="${tr("Buscar nombre o número", "Search by name or number")}" autocomplete="off" maxlength="100" value="${esc(search)}"></label>` : ""}
        <div id="mc-threads" class="mc-threads">${loadingThreads}</div>
      </div>
      <section id="mc-room" class="mc-room" aria-label="${tr("Conversación", "Conversation")}"></section></div>`;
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
          `<div class="loading" role="status">${tr("Buscando…", "Searching…")}</div>`;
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
     <span class="mc-thread-copy"><strong>${esc(o.label)}</strong><small>${o.outgoing ? tr("Tú · ", "You · ") : ""}${esc(o.text)}</small></span>
     <span class="mc-side">${today(o.at) ? humanTime(o.at) : when(o.at)}${o.unread ? `<b aria-label="${esc(o.unread)} nuevos">${o.unread > 99 ? "99+" : esc(o.unread)}</b>` : ""}</span>
    </button>`,
        )
        .join("") ||
      `<p class="mc-list-empty" role="status">${search.trim() ? tr("Sin resultados", "No results") : tr("Sin conversaciones", "No conversations")}</p>`
    }
    ${pageOffset || more ? `<div class="mc-page">${pageOffset ? `<button class="mc-text" data-do="newer">${tr("Recientes", "Recent")}</button>` : ""}${more ? `<button class="mc-text" data-do="older">${tr("Anteriores", "Older")}</button>` : ""}</div>` : ""}`;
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
      room.innerHTML = `<div class="mc-zero"><div>${profile(c, 48)}</div><h2>${esc(c.name)}</h2><p>${c.status === "PENDING" ? tr("Completar registro en Conexiones", "Finish registration in Connections") : c.expires <= Date.now() || c.connection === "relink" ? tr("Volver a vincular en Conexiones", "Link again in Connections") : tr("Selecciona una conversación", "Select a conversation")}</p></div>`;
    } else {
      room.innerHTML = `<header class="mc-room-head">
        <button class="mc-icon mc-back" data-do="back" aria-label="${tr("Volver a conversaciones", "Back to conversations")}">${icon("back")}</button>${platform(c.kind, 28)}
        <div><h2>${esc(item.label)}</h2><p>${item.kind === "group" ? tr("Grupo · ", "Group · ") : ""}${names[c.kind]} · ${esc(c.name)}</p></div>
      </header>
      <div class="mc-log" role="log" id="mc-log" aria-label="${tr("Mensajes de la conversación", "Conversation messages")}" aria-live="polite"><div class="loading">${tr("Cargando mensajes…", "Loading messages…")}</div></div>
      <form class="mc-compose" id="mc-compose" autocomplete="off">
        <p id="mc-delivery" role="status"></p>
        <p id="mc-closed" hidden></p><div id="mc-entry"><textarea aria-label="${tr("Tu respuesta", "Your reply")}" placeholder="${tr("Escribe una respuesta…", "Write a reply…")}" rows="2" maxlength="1000" required></textarea>
          <button aria-label="${tr("Enviar respuesta", "Send reply")}">${tr("Enviar", "Send")} ${icon("next")}</button></div>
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
          $("mc-delivery").textContent = tr(
            "Este envío sigue sin confirmarse. Revisa el chat antes de enviar otra respuesta.",
            "This send is still unconfirmed. Check the chat before sending another reply.",
          );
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
            draft.warning = tr(
              "No se pudo enviar la respuesta. Revisa el estado de la conexión.",
              "Couldn’t send your reply. Check the connection status.",
            );
            delete draft.request;
          } else {
            input.value = draft.text = "";
            if (!["accepted", "delivered", "read"].includes(result.status)) {
              draft.uncertain = text;
              draft.warning = tr(
                "No se confirmó el envío. Revisa la conversación en el canal antes de volver a responder.",
                "We can’t confirm this send. Check the conversation on the channel before replying again.",
              );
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
              e.message +
              tr(
                " Comprueba el estado en la conversación.",
                " Check the status in the conversation.",
              );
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
    const outOfCredit =
      me.billing.balance?.remaining === 0 && !me.billing.balance.pending;
    const active =
      !c.archived &&
      !outOfCredit &&
      (c.kind === "qr"
        ? c.state === "open" && item.canReply === true && canReply === true
        : item.until > Date.now() &&
          !stopped &&
          c.connection !== "blocked" &&
          c.status !== "PENDING");
    $("mc-closed").hidden = active;
    $("mc-entry").hidden = !active;
    $("mc-entry").querySelector("textarea").disabled = !active;
    if (c.archived || outOfCredit) {
      $("mc-until").textContent = "";
      $("mc-closed").innerHTML = c.archived
        ? tr(
            "Cuenta desconectada. Puedes consultar el historial guardado.",
            "Account disconnected. You can still read saved history.",
          )
        : `${tr("No quedan envíos disponibles.", "No sends left.")} <a href="/app/cuenta#facturacion">${tr("Ver saldo y recargar", "Check balance and top up")}</a>.`;
      return;
    }
    if (c.kind === "qr") {
      $("mc-until").textContent = "";
      $("mc-closed").innerHTML =
        c.state !== "open"
          ? `${esc(stateText(c.state))}${tr(". Para responder o descargar archivos,", ". To reply or download files,")} <a href="${esc(c.href)}">${tr("revisa la instancia", "review the instance")}</a>.`
          : item.canReply && canReply === null
            ? tr("Consultando la conversación…", "Loading conversation…")
            : tr(
                "Este chat solo está disponible para lectura.",
                "This chat is read-only.",
              );
      return;
    }
    $("mc-closed").textContent = stopped
      ? tr(
          "El permiso venció. Vuelve a conectar el canal.",
          "Permission expired. Reconnect the channel.",
        )
      : c.connection === "blocked" || c.status === "PENDING"
        ? tr(
            "Revisa el estado del canal en Conexiones.",
            "Check the channel status in Connections.",
          )
        : item.historyOnly
          ? tr(
              "Historial de Meta. Espera un nuevo mensaje para responder.",
              "Meta history. Wait for a new message before replying.",
            )
          : tr(
              "La ventana de atención terminó. Espera otro mensaje para responder.",
              "The reply window has closed. Wait for another message before replying.",
            );
    const { humanTime, when } = dates();
    $("mc-until").textContent = active
      ? tr("Puedes responder hasta el ", "You can reply until ") +
        when(item.until) +
        tr(" a las ", " at ") +
        humanTime(item.until)
      : "";
  }
  function attachments(m, channel, viaQR) {
    return (m.attachments || [])
      .map((media, index) => {
        const name =
          media.fileName ||
          {
            image: tr("Foto", "Photo"),
            audio: "Audio",
            video: "Video",
            document: tr("Archivo", "File"),
          }[media.kind] ||
          tr("Archivo", "File");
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
        return `<a class="mc-file" href="/api/app/${viaQR ? "qr" : "meta"}/media?${esc(q.toString())}" download referrerpolicy="no-referrer">${tr("Descargar", "Download")} ${esc(name)}</a>`;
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
        ? tr("Volver a consultar Meta", "Check Meta again")
        : nextCursor
          ? tr("Ver más mensajes de Meta", "View more messages from Meta")
          : tr("Ver historial de Meta", "View Meta history");
    const elements = [];
    if (more)
      elements.push(
        `<button class="mc-text mc-history" data-do="history">${tr("Ver mensajes anteriores", "View older messages")}</button>`,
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
      elements.push(
        `<p class="mc-date">${tr("Consultando el historial…", "Loading history…")}</p>`,
      );
    else if (remotePartial)
      elements.push(
        `<p class="mc-date">${tr("Meta solo devolvió una parte de los mensajes.", "Meta only returned some messages.")}</p>`,
      );
    else if (remoteState === "done" && !combined.length)
      elements.push(
        `<p class="mc-date">${tr("Meta no devolvió mensajes disponibles.", "Meta returned no available messages.")}</p>`,
      );
    if (!combined.length && !remoteState)
      elements.push(
        `<p class="mc-date">${tr("No hay mensajes disponibles en este chat.", "There are no messages available in this chat.")}</p>`,
      );
    const { when, humanTime } = dates();
    let lastDate;
    for (const m of combined) {
      const date = when(m.at);
      if (lastDate !== date)
        elements.push(
          `<p class="mc-date">${today(m.at) ? tr("Hoy", "Today") : date}</p>`,
        );
      lastDate = date;
      elements.push(`<div class="mc-bubble ${m.outgoing ? "mc-out" : ""}">
        <p dir="auto">${esc(m.text)}</p>${attachments(m, channel, viaQR)}
        <small class="mc-${esc(m.status || "remote")}">${humanTime(m.at)}${m.remote ? tr(" · Historial", " · History") : m.outgoing ? " · " + (labels[m.status] ?? tr("Por confirmar", "Unconfirmed")) : ""}</small></div>`);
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
        `<p class="mc-list-empty" role="status">${esc(e.message)}</p><button class="mc-text" data-do="refresh">${tr("Reintentar", "Retry")}</button>`;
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
      <div class="mc-between"><div class="mc-selector"><label for="mc-wa">${tr("Número de WhatsApp", "WhatsApp number")}</label>
        <div>${platform("whatsapp", 24)}<select id="mc-wa">${accounts.map((a) => `<option value="${esc(a.key)}" ${a === picked ? "selected" : ""}>${esc(a.name)}</option>`).join("")}</select></div>
      </div><div class="mc-actions"><button class="mc-icon" data-do="reload" aria-label="${tr("Actualizar plantillas", "Refresh templates")}">${icon("refresh")}</button>
      <button data-do="create">${icon("plus")} ${tr("Nueva plantilla", "New template")}</button></div></div>
      <h2 class="mc-list-title">${tr("Plantillas de la cuenta", "Account templates")}</h2><div id="mc-templates"><div class="loading">${tr("Consultando a Meta…", "Checking with Meta…")}</div></div></section>`;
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
            `<p>${tr("Aún no tienes plantillas en esta cuenta.", "You don’t have any templates for this account yet.")}</p>`;
      })
      .catch((e) => {
        if (epoch === seq) $("mc-templates").textContent = e.message;
      });
  }
  function templateCard(o) {
    const label =
      {
        APPROVED: tr("Aprobada", "Approved"),
        PENDING: tr("En revisión", "Under review"),
        REJECTED: tr("Rechazada", "Rejected"),
        PAUSED: tr("Pausada", "Paused"),
        DISABLED: tr("Desactivada", "Disabled"),
        IN_APPEAL: tr("En apelación", "Under appeal"),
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
     <h2>${tr("Nueva plantilla de servicio", "New service template")}</h2>
     <p>${tr("Confirma un pedido, una reserva o un cambio que la persona haya solicitado. Evita promociones y datos personales.", "Confirm an order, booking or change the customer requested. Leave out promotions and personal data.")}</p>
     <label>${tr("Nombre de la plantilla", "Template name")}<input name="name" required minlength="3" maxlength="100" pattern="[a-z0-9_]{3,100}" title="${tr("Usa minúsculas, números y guiones bajos", "Use lowercase letters, numbers and underscores")}" placeholder="${tr("confirmacion_de_reserva", "booking_confirmation")}" autocomplete="off"></label>
     <small>${tr("Usa letras minúsculas, números y guiones bajos.", "Use lowercase letters, numbers and underscores.")}</small>
     <label>${tr("Idioma", "Language")}<select name="language"><option value="es_MX">${tr("Español (México)", "Spanish (Mexico)")}</option><option value="es">${tr("Español", "Spanish")}</option><option value="en_US"${tr("", " selected")}>English (US)</option><option value="pt_BR">${tr("Português (Brasil)", "Portuguese (Brazil)")}</option></select></label>
     <label>${tr("Mensaje", "Message")}<textarea name="text" rows="5" minlength="8" maxlength="1024" placeholder="${tr("Tu reserva está confirmada. Si necesitas cambiar la fecha, responde a este mensaje.", "Your booking is confirmed. If you need to change the date, reply to this message.")}" required></textarea></label>
     <small id="mc-length">${tr("0 de 1024 caracteres", "0 of 1024 characters")}</small>
     <div class="mc-actions"><button>${tr("Enviar a revisión", "Submit for review")}</button><button type="button" class="secondary" data-do="reload">${tr("Cancelar", "Cancel")}</button></div>
     <small>${tr("Meta revisará la plantilla. Crearla no envía mensajes a tus clientes.", "Meta will review this template. Creating it won’t send messages to your customers.")}</small>
     </form><section class="mc-preview"><div>${platform("whatsapp")}<h3>${tr("Vista previa", "Preview")}</h3></div><small>${esc(number.name)}</small>
     <div class="mc-bubble"><p id="mc-copy" dir="auto">${tr("Aquí aparecerá tu mensaje.", "Your message will appear here.")}</p><small>${dates().humanTime(Date.now())}</small></div></section></div>`;
    const form = $("mc-template-form"),
      area = form.elements.namedItem("text");
    area.oninput = () => {
      $("mc-copy").textContent =
        area.value.trim() ||
        tr("Aquí aparecerá tu mensaje.", "Your message will appear here.");
      $("mc-length").textContent =
        area.value.length + tr(" de 1024 caracteres", " of 1024 characters");
      area.setCustomValidity(
        /[{}]/.test(area.value)
          ? tr(
              "Escribe un mensaje sin variables.",
              "Write a message without variables.",
            )
          : "",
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
          `<section class="mc-group"><h2>${tr("Meta recibió tu plantilla", "Meta received your template")}</h2>${templateCard(template)}
          <button data-do="reload">${tr("Ver plantillas", "View templates")} ${icon("next")}</button></section>`;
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
      <h2>${tr("Activa tu número en Cloud API", "Activate your number on Cloud API")}</h2><p>${esc(a.name)}</p>
      <p>${tr("Solo continúa si acabas de verificar este número en Meta para uso exclusivo en Cloud API. Esta acción registra el teléfono y activa la verificación en dos pasos.", "Only continue if you just verified this number in Meta for exclusive use with Cloud API. This registers the phone and enables two-step verification.")}</p>
      <label>${tr("Elige un PIN de seis dígitos", "Choose a six-digit PIN")}<input type="password" name="pin" inputmode="numeric" maxlength="6" pattern="[0-9]{6}" required autocomplete="new-password"></label><small>${tr("Guárdalo en un lugar seguro. Essoria no conserva tu PIN.", "Keep it in a safe place. Essoria doesn’t store your PIN.")}</small>
      <label class="mc-accept"><input type="checkbox" required>${tr("Confirmo que este número nuevo no está en uso en otra aplicación ni vinculado por QR.", "I confirm this new number isn’t in use in another app or linked via QR.")}</label>
      <div class="mc-actions"><button>${tr("Registrar en Meta", "Register with Meta")}</button><button type="button" data-do="cancel" class="secondary">${tr("Cancelar", "Cancel")}</button></div></form>`;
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
        notice(
          tr(
            "Meta confirmó el registro del número.",
            "Meta confirmed the number’s registration.",
          ),
        );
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
      notice(
        tr(
          "Actualizando el perfil y el historial disponible.",
          "Refreshing the profile and available history.",
        ),
      );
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
    if (op === "request-meta") {
      if (
        !(await confirmAction(
          tr(
            "Instagram, Messenger y WhatsApp Business",
            "Instagram, Messenger and WhatsApp Business",
          ),
          tr(
            "El equipo de Essoria usará el correo de tu cuenta para revisar tu solicitud y responderte.",
            "The Essoria team will use your account email to review your request and reply.",
          ),
          tr("Enviar solicitud", "Submit request"),
        ))
      )
        return;
      await request("/api/app/contact", { topic: "meta", consent: true });
      if (!signal.aborted) {
        button.closest(".mc-group").remove();
        notice(
          tr(
            "Solicitud recibida. Te responderemos por correo.",
            "Request received. We’ll reply by email.",
          ),
        );
      }
      return;
    }
    if (op === "pages" || op === "existing") {
      const { url } = await api("start", { flow: op });
      if (new URL(url).origin !== "https://www.facebook.com")
        throw Error(
          tr(
            "No se pudo iniciar la conexión.",
            "Couldn’t start the connection.",
          ),
        );
      location.assign(url);
    }
    if (op === "connect") {
      const asset = await api("connect", { key });
      chosen = asset.channels[0].key;
      state = await api();
      change("channels");
      notice(
        tr("Conectaste ", "You connected ") +
          asset.name +
          tr(
            ". Estamos consultando los mensajes disponibles.",
            ". We’re checking for available messages.",
          ),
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
          tr("¿Desconectar ", "Disconnect ") + asset.name + "?",
          tr(
            "Se borrarán las conversaciones de ",
            "This will delete conversations for ",
          ) +
            label(asset) +
            tr(
              " guardadas en Essoria para esta conexión. Tus activos siguen en Meta.",
              " stored in Essoria for this connection. Your assets will stay on Meta.",
            ),
          tr("Desconectar", "Disconnect"),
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
          ? tr(
              "Canal y mensajes eliminados. Revisa también los permisos en las integraciones comerciales de Meta.",
              "Channel and messages deleted. Also check permissions in Meta’s business integrations.",
            )
          : tr(
              "Canal y conversaciones eliminados de Essoria.",
              "Channel and conversations removed from Essoria.",
            ),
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
        notice(checkingSend);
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
