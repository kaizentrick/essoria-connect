import { tr } from "./language.js?v=1";
import { uiMessage } from "./errors.js?v=1";
import { byId, route, request, notice } from "./essoria.js?v=4.0";
let me = null,
  currentQR = null,
  qrTimer = null,
  alertsBusy = false,
  expiryTimer = null,
  qrSequence = 0,
  qrController = null;
const escape = (s) =>
  String(s ?? "").replace(
    /[&<>"']/g,
    (c) =>
      ({
        "&": "&amp;",
        "<": "&lt;",
        ">": "&gt;",
        '"': "&quot;",
        "'": "&#39;",
      })[c],
  );
const date = (t) =>
  t
    ? new Date(t).toLocaleString(tr("es-MX", "en-US"))
    : tr("Sin uso observado", "No activity yet");
const paymentStateText = (state, trialUntil) =>
  state === "beta"
    ? trialUntil > Date.now()
      ? tr("En prueba", "On trial")
      : tr("Prueba finalizada", "Trial ended")
    : {
        active: tr("Activa", "Active"),
        trialing: tr("En prueba", "On trial"),
        past_due: tr("Pago pendiente", "Payment pending"),
        unpaid: tr("Pago pendiente", "Payment pending"),
        paused: tr("Suscripción pausada", "Subscription paused"),
        awaiting_payment: tr("Pago pendiente", "Payment pending"),
        incomplete: tr("Suscripción sin completar", "Subscription incomplete"),
        incomplete_expired: tr(
          "Suscripción sin completar",
          "Subscription incomplete",
        ),
        canceled: tr("Suscripción cancelada", "Subscription canceled"),
        disputed: tr("Pago en revisión", "Payment under review"),
        refunded: tr("Pago reembolsado", "Payment refunded"),
        fraud_warning: tr("Pago en revisión", "Payment under review"),
      }[state] || tr("Estado pendiente de comprobar", "Status unconfirmed");
const states = {
  disconnected: tr("Sin vincular", "Not linked"),
  connecting: tr("Conectando", "Connecting"),
  qr: tr("Pendiente de escaneo", "Waiting for scan"),
  open: tr("Conectado", "Connected"),
  reconnecting: tr("Reconectando", "Reconnecting"),
  connection_rejected: tr(
    "WhatsApp rechazó la conexión",
    "WhatsApp rejected the connection",
  ),
  paused: tr("Pausado", "Paused"),
  logged_out: tr("Desvinculado", "Unlinked"),
  error: tr("Requiere atención", "Needs attention"),
  identity_mismatch: tr("Número diferente", "Different number"),
  replaced: tr("Conexión reemplazada", "Connection replaced"),
};
const stateText = (s) => states[s] || s;
const pairButtonText = (account) =>
  account.state === "open"
    ? tr("Comprobar conexión", "Check connection")
    : account.linked
      ? tr("Reconectar teléfono", "Reconnect phone")
      : tr("Vincular con QR", "Link with QR");
function pairingStatusText(state, linked) {
  switch (state) {
    case "open":
      return tr("WhatsApp conectado.", "WhatsApp connected.");
    case "connection_rejected":
      return tr(
        "El equipo de Essoria debe revisar el conector de WhatsApp.",
        "The Essoria team needs to check the WhatsApp connector.",
      );
    case "connecting":
    case "reconnecting":
      return linked
        ? tr(
            "WhatsApp está reconectando el teléfono que ya vinculaste.",
            "WhatsApp is reconnecting your linked phone.",
          )
        : tr(
            "Esperando que WhatsApp emita un código para esta instancia.",
            "Waiting for WhatsApp to issue a code for this instance.",
          );
    default:
      return stateText(state || "connecting");
  }
}
const glyphs = {
  next: "M4 12h16m-7-7 7 7-7 7",
  back: "M20 12H4m7-7-7 7 7 7",
  plus: "M5 12h14M12 5v14",
  chat: "M21 11a9 9 0 0 1-13 8l-5 2 1.5-5A9 9 0 1 1 21 11ZM8 9h8m-8 4h5",
  search: "M18 10.5a7.5 7.5 0 1 1-15 0 7.5 7.5 0 1 1 15 0Zm-2 5.5 5 5",
  chevron: "m9 5 7 7-7 7",
  more: "m6 9 6 6 6-6",
  refresh:
    "M20.5 10.5A8.5 8.5 0 0 0 5.2 7.3L3 10m0-5v5h5M3.5 13.5A8.5 8.5 0 0 0 18.8 16.7L21 14m0 5v-5h-5",
  phone: "M8 2h8q2 0 2 2v16q0 2-2 2H8q-2 0-2-2V4q0-2 2-2ZM11 18h2",
  qr: "M3 8V4q0-1 1-1h4m8 0h4q1 0 1 1v4m0 8v4q0 1-1 1h-4M8 21H4q-1 0-1-1v-4M3 12h18",
  edit: "m16 4 4 4M4 16 17 3c2-2 6 2 4 4L8 20l-5 1 1-5Z",
  agent:
    "M10.5 3q.7 8.4 8.5 9.5-7.8 1-8.5 9.5Q9.4 13.5 2 12.5 9.4 11.4 10.5 3ZM19 2v6m-3-3h6",
  shield: "m12 2 8 3v7q0 6-8 10-8-4-8-10V5l8-3ZM8 12l3 3 5-6",
  copy: "M7 16H5q-2 0-2-2V5q0-2 2-2h9q2 0 2 2v2M10 8h9q2 0 2 2v9q0 2-2 2h-9q-2 0-2-2v-9q0-2 2-2Z",
  lock: "M4 13q0-3 3-3h10q3 0 3 3v6q0 3-3 3H7q-3 0-3-3ZM7 10V7a5 5 0 1 1 10 0v3m-5 5v2",
  chart: "M3 3v16q0 2 2 2h16M8 15v-3m5 3V6m5 9V9",
};
const icon = (key) =>
  `<svg aria-hidden="true" class="icon" width="20" height="20" viewBox="0 0 24 24" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="1.8" fill="none"><path d="${glyphs[key]}"/></svg>`;
const waLogo =
  '<img src="/assets/platforms/whatsapp.svg" width="30" height="30" alt="">';
const displayNumber = (account) => {
  const digits = /^(\d{6,15})(?::\d+)?@s\.whatsapp\.net$/.exec(
    account.selfJid ?? "",
  )?.[1];
  return digits ? "+" + digits : "";
};
const numberName = (n, i = me.numbers.indexOf(n)) => {
  return (
    n.label ||
    displayNumber(n) ||
    (i > 0
      ? tr("Número ", "Number ") + (i + 1)
      : tr("Número principal", "Primary number"))
  );
};
const instanceUrl = (account) =>
  "/app/conexiones?instancia=" + encodeURIComponent(account.id);
const selectedId = new URLSearchParams(location.search).get("instancia");
const connections = (account) =>
  me.agents.filter((a) => a.numberIds.includes(account.id));
const countLabel = (count, singular, plural) =>
  count + " " + (count === 1 ? singular : plural);
const heading = (title, info, actions = "") =>
  `<div class="section-bar"><div><h1>${title}</h1>${info ? `<p>${info}</p>` : ""}</div>${actions}</div>`;
const inactive = () =>
  me.billing.accessActive
    ? ""
    : `<div class="access-info">${me.billing.state === "beta" ? tr("Tu prueba terminó.", "Your trial has ended.") : tr("El acceso está pausado.", "Access is paused.")} ${me.billing.enabled ? `<a href="/app/cuenta#facturacion">${tr("Revisar mi plan", "Review my plan")}</a>` : `<a href="${tr("/contacto", "/en/contact")}">${tr("Soporte", "Support")}</a>`}</div>`;
const agentLogo = (agent) => {
  // Local Codex connections have a loopback callback, without a provider host.
  const name = agent.name.trim();
  const key = agent.provider || (/^codex(?: cli)?$/i.test(name) ? "codex" : "");
  const logo = byId("agent-guide")
    .content.getElementById("cliente-" + key)
    ?.querySelector(".agent-logo");
  return (
    logo?.outerHTML ??
    `<span class="agent-initial" aria-hidden="true">${escape(Array.from(name)[0]?.toUpperCase() || "?")}</span>`
  );
};
const credentials = byId("profile");
const content = byId("workspace-content");

function showIdentity(user) {
  credentials.hidden = !user;
  byId("account-identity").textContent = user?.name ?? "";
  byId("account-email").textContent = user?.email ?? "";
  byId("initials").textContent =
    user?.name
      .trim()
      .split(/\s+/)
      .slice(0, 2)
      .map((w) => Array.from(w)[0])
      .join("")
      .toUpperCase() ?? "";
}
function clearPrivateView() {
  byId("connection-alerts").replaceChildren();
  delete byId("connection-alerts").dataset.rendered;
  stopQR();
  me = null;
  showIdentity(null);
  notice("");
  document.querySelectorAll("dialog[open]").forEach((dialog) => dialog.close());
  content.replaceChildren();
}
function expireSession() {
  clearPrivateView();
  const query = new URLSearchParams({
    volver: route.split("/")[2] || "conexiones",
  });
  if (selectedId && /^[a-f0-9-]{36}$/i.test(selectedId))
    query.set("instancia", selectedId);
  location.replace(tr("/entrar?", "/en/sign-in?") + query.toString());
}
document.addEventListener("sessionexpired", expireSession);
byId("sign-out").onclick = async (event) => {
  const button = event.currentTarget;
  button.disabled = true;
  try {
    await request("/api/app/logout", {});
    clearPrivateView();
    location.replace(tr("/entrar", "/en/sign-in"));
  } catch (e) {
    button.disabled = false;
    notice(e.message);
  }
};

function confirmAction(title, detail, action) {
  const dialog = byId("confirm-action");
  byId("confirm-title").textContent = title;
  byId("confirm-detail").textContent = detail;
  byId("confirm-button").textContent = action;
  dialog.returnValue = "cancel";
  return new Promise((resolve) => {
    dialog.onclose = () => resolve(dialog.returnValue === "ok" && !!me);
    dialog.showModal();
  });
}
async function load() {
  me = await request("/api/app/me");
  showIdentity(me.user);
  renderAlerts();
  if (route === "/app" || route === "/app/conexiones") {
    const selected = me.numbers.find((n) => n.id === selectedId);
    if (selected) renderDetail(selected);
    else {
      renderDirectory();
      if (selectedId)
        notice(
          tr(
            "Esta instancia no está disponible en tu cuenta.",
            "This instance isn’t available in your account.",
          ),
        );
    }
  } else if (route === "/app/mensajes" || route === "/app/canales") {
    const { messages } = await import("./messages.js?v=4.9");
    await messages({
      root: content,
      escape,
      icon,
      confirmAction,
      me,
      numberName,
      instanceUrl,
      stateText,
    });
  } else if (route === "/app/agentes") renderAgentPage();
  else renderAccount();
}
function showLoadError(error) {
  if (!me && error.message) {
    content.innerHTML = `<section class="empty"><h1>${tr("No pudimos abrir tu espacio", "We couldn’t open your workspace")}</h1><p>${escape(error.message)}</p><button id="retry">${tr("Volver a intentar", "Try again")}</button></section>`;
    byId("retry").onclick = () => location.reload();
  } else notice(error.message);
}

function numberForm(account) {
  const rename = !!account;
  return `<dialog id="number-dialog" aria-labelledby="number-title">
    <h2 id="number-title">${rename ? tr("Cambiar nombre", "Rename") : tr("Nueva instancia", "New instance")}</h2>
    <form id="add-number" class="app-form">
      <label>${tr("Nombre de la instancia", "Instance name")}<input required maxlength="64" name="label" autofocus placeholder="${tr("Por ejemplo, Ventas", "For example, Sales")}" value="${escape(account?.label)}"></label>
      <p role="alert"></p>
      <div class="dialog-actions"><button type="button" class="secondary" data-close>${tr("Cancelar", "Cancel")}</button><button type="submit">${rename ? tr("Guardar nombre", "Save name") : tr("Crear instancia", "Create instance")}</button></div>
    </form>
  </dialog>`;
}

function bindNumberForm(account) {
  const trigger = byId("toggle-number"),
    dialog = byId("number-dialog"),
    form = byId("add-number");
  setupDialog(trigger, dialog);
  form.onsubmit = async (e) => {
    e.preventDefault();
    const submit = form.querySelector('[type="submit"]');
    const label = form.elements.label.value.trim();
    const error = form.querySelector('[role="alert"]');
    if (!label) {
      error.textContent = tr(
        "Escribe un nombre para esta instancia.",
        "Enter a name for this instance.",
      );
      form.elements.label.focus();
      return;
    }
    if (submit.disabled) return;
    busy(form, true);
    try {
      if (!account) {
        const created = await request("/api/app/numbers", { label });
        location.assign(instanceUrl(created));
        return;
      }
      const updated = await request("/api/app/numbers/rename", {
        account: account.id,
        label,
      });
      account.label = updated.label;
      form.elements.label.defaultValue = updated.label;
      updateDetail(account);
      dialog.close();
      notice(tr("Nombre actualizado.", "Name updated."));
    } catch (err) {
      error.textContent = err.message;
    } finally {
      busy(form, false);
    }
  };
}
function busy(form, active) {
  form
    .querySelectorAll("button")
    .forEach((button) => (button.disabled = active));
}
function setupDialog(trigger, dialog) {
  const form = dialog.querySelector("form");
  trigger.onclick = () => dialog.showModal();
  dialog.querySelector("[data-close]").onclick = () => dialog.close();
  dialog.oncancel = (event) => {
    if (form.querySelector('[type="submit"]').disabled) event.preventDefault();
  };
  dialog.onclose = () => {
    form.reset();
    form.querySelector('[role="alert"]').textContent = "";
    trigger.focus({ preventScroll: true });
  };
}
function status(state) {
  return `<span class="wa-status" data-state="${escape(state)}">${escape(stateText(state))}</span>`;
}
function directoryCards() {
  const memberships = me.agents.map((a) => new Set(a.numberIds));
  return me.numbers
    .map((account) =>
      directoryCard(
        account,
        me.agents.filter((_, i) => memberships[i].has(account.id)),
      ),
    )
    .join("");
}
function directoryCard(account, agents) {
  const phone = displayNumber(account);
  return `<a class="instance-card" href="${instanceUrl(account)}" data-state="${escape(account.state)}">
    <span class="card-head"><span class="wa-logo">${waLogo}</span>${status(account.state)}</span>
    <strong>${escape(numberName(account))}</strong>
    ${phone && phone !== numberName(account) ? `<span class="instance-phone">${escape(phone)}</span>` : ""}
    ${account.history?.messages ? '<span class="instance-history">' + escape(historyCount(account.history)) + "</span>" : ""}
    <span class="card-foot">
      <span class="agent-stack" aria-hidden="true">${agents.length ? agents.slice(0, 3).map(agentLogo).join("") : icon("agent")}</span>
      ${agents.length ? countLabel(agents.length, tr("agente", "agent"), tr("agentes", "agents")) : tr("Sin agentes", "No agents")}
      <span class="open-card">${!account.linked && ["disconnected", "logged_out", "qr"].includes(account.state) && me.billing.accessActive ? tr("Vincular con QR", "Link with QR") : tr("Ver detalles", "View details")} ${icon("next")}</span>
    </span>
  </a>`;
}
function welcome() {
  if (
    !me.billing.accessActive ||
    me.numbers.length !== 1 ||
    me.agents.length ||
    me.numbers[0].state !== "open"
  )
    return "";
  return `<section class="start-card"><div>
    <h2>${tr("Conecta tu primer agente", "Connect your first agent")}</h2>
    <a class="button" href="/app/agentes">${tr("Elegir agente", "Choose an agent")} ${icon("next")}</a>
    </div><img class="stack-art" width="1280" height="1203" alt="" src="/assets/art/essoria-3d.webp"></section>`;
}
function renderDirectory() {
  const count = me.numbers.length;
  const open = me.numbers.filter((n) => n.state === "open").length;
  const overview =
    count > 1
      ? countLabel(
          count,
          tr("instancia", "instance"),
          tr("instancias", "instances"),
        ) +
        " · " +
        countLabel(
          open,
          tr("conectada", "connected"),
          tr("conectadas", "connected"),
        )
      : "";
  const intro = welcome();
  const atLimit =
    me.billing.numberLimit !== null && count >= me.billing.numberLimit;
  const expand =
    me.billing.enabled &&
    me.billing.accessActive &&
    me.billing.maxQuantity > count;
  const addButton = atLimit
    ? `<a id="toggle-number" class="button secondary" href="/app/cuenta${expand && !me.billing.packs ? "?agregar=1" : ""}#facturacion">${expand ? icon("plus") + (me.billing.balance ? tr(" Recargar mensajes", " Top up") : tr(" Ampliar plan", " Upgrade plan")) : tr("Ver mi plan", "View my plan")}</a>`
    : `<button class="${intro ? "secondary" : ""}" id="toggle-number" aria-haspopup="dialog">${icon("plus")} ${tr("Nueva instancia", "New instance")}</button>`;
  const showSearch = count > 1;
  content.innerHTML =
    heading(tr("Instancias", "Instances"), overview, count ? addButton : "") +
    inactive() +
    intro +
    numberForm() +
    (count
      ? `<div class="instance-filters" ${showSearch ? "" : "hidden"}>
      <label class="search">${icon("search")}<input type="search" id="find-instance" aria-label="${tr("Buscar instancia", "Find an instance")}" placeholder="${tr("Buscar por nombre o teléfono", "Search by name or phone")}"></label>
      <label class="filter"><select id="filter-instance" aria-label="${tr("Estado", "Status")}"><option value="">${tr("Todos los estados", "All statuses")}</option><option value="open">${tr("Conectadas", "Connected")}</option><option value="other">${tr("Sin conexión", "Offline")}</option></select>${icon("more")}</label>
      <button type="button" class="secondary" id="refresh-instances" title="${tr("Actualizar estados", "Refresh statuses")}" aria-label="${tr("Actualizar estados", "Refresh statuses")}">${icon("refresh")}</button>
    </div>
    <div class="instance-grid${count === 1 ? " single" : ""}">${directoryCards()}</div>
    <div id="no-results" class="empty" hidden><h2>${tr("Sin resultados", "No results")}</h2><button type="button" id="clear-filter" class="secondary">${tr("Borrar filtros", "Clear filters")}</button></div>`
      : `<section class="empty"><span class="wa-logo">${waLogo}</span><h2>${tr("Sin instancias", "No instances")}</h2>${addButton}</section>`);
  if (!atLimit) bindNumberForm();
  const removal = sessionStorage.getItem("essoriaRemoval");
  if (removal) {
    sessionStorage.removeItem("essoriaRemoval");
    notice(
      removal === "check_phone"
        ? tr(
            "Instancia eliminada. En WhatsApp, abre Dispositivos vinculados y retira el dispositivo de Essoria si sigue en la lista.",
            "Instance deleted. In WhatsApp, open Linked devices and remove the Essoria device if it’s still listed.",
          )
        : tr("Instancia eliminada.", "Instance deleted."),
    );
    byId("toggle-number").focus();
  }
  if (!count) return;
  const search = byId("find-instance"),
    state = byId("filter-instance");
  const tidy = (s) =>
    s
      .trim()
      .normalize("NFD")
      .replace(/\p{Diacritic}/gu, "")
      .toLowerCase();
  const filter = () => {
    let visible = 0;
    const query = tidy(search.value);
    const phone = /^[+\d .()-]+$/.test(query) ? query.replace(/\D/g, "") : "";
    content.querySelectorAll(".instance-card").forEach((card, i) => {
      const a = me.numbers[i];
      const matches =
        tidy(numberName(a)).includes(query) ||
        (phone && displayNumber(a).includes(phone));
      const isOpen = a.state === "open";
      const hidden =
        !matches ||
        (state.value === "open" && !isOpen) ||
        (state.value === "other" && isOpen);
      if (card.hidden !== hidden) card.hidden = hidden;
      if (!hidden) visible++;
    });
    byId("no-results").hidden = visible > 0;
  };
  search.oninput = filter;
  state.onchange = filter;
  byId("clear-filter").onclick = () => {
    search.value = state.value = "";
    filter();
    search.focus();
  };
  byId("refresh-instances").onclick = async (event) => {
    const button = event.currentTarget;
    button.disabled = true;
    button.setAttribute("aria-busy", "true");
    try {
      const latest = await request("/api/app/me");
      if (!me || latest.user.id !== me.user.id) {
        location.reload();
        return;
      }
      if (byId("number-dialog").open) return;
      const changed = JSON.stringify(me) !== JSON.stringify(latest);
      me = latest;
      if (changed) {
        renderDirectory();
        if (latest.numbers.length > 1) {
          byId("find-instance").value = search.value;
          byId("filter-instance").value = state.value;
          byId("find-instance").dispatchEvent(new Event("input"));
        }
      }
      if (latest.numbers.length > 1) {
        const refresh = byId("refresh-instances");
        refresh.disabled = false;
        refresh.focus({ preventScroll: true });
      }
      notice(tr("Estados actualizados.", "Statuses updated."));
    } catch (e) {
      notice(e.message);
    } finally {
      button.disabled = false;
      button.removeAttribute("aria-busy");
    }
  };
}
function updateDetail(account) {
  const name = numberName(account),
    phone = displayNumber(account);
  byId("instance-name").textContent = name;
  byId("phone-identity").parentElement.hidden = !phone || phone === name;
  byId("phone-identity").textContent = phone;
  byId("history-state").parentElement.hidden =
    !account.linked && !account.history?.messages;
  byId("history-state").textContent = historyLabel(account);
  byId("remove-title").textContent = tr("Eliminar ", "Delete ") + name + "?";
  byId("remove-phone").textContent = phone
    ? tr("Teléfono ", "Phone ") + phone + ". "
    : "";
}
function renderDetail(selected) {
  me.account = selected;
  const agents = connections(selected);
  content.innerHTML = `<a class="back-instances" href="/app/conexiones">${icon("back")} ${tr("Instancias", "Instances")}</a>
    <div class="detail-header">
      <span class="wa-logo">${waLogo}</span>
      <div class="detail-name"><h1 id="instance-name"></h1><button class="icon-btn" id="toggle-number" aria-haspopup="dialog" aria-label="${tr("Cambiar nombre", "Rename")}" title="${tr("Cambiar nombre", "Rename")}">${icon("edit")}</button></div>
      <span class="wa-status" id="phone-state" data-state="${escape(selected.state)}">${escape(stateText(selected.state))}</span>
    </div>
    ${inactive()}
    ${selected.archived ? `<p class="access-info">${tr("Esta cuenta está desconectada. Puedes consultar el historial guardado.", "This account is disconnected. You can still read its saved history.")} <a href="/app/cuenta#facturacion">${tr("Recarga para volver a conectarla", "Top up to reconnect it")}</a>.</p>` : ""}
    <section class="block phone-block">
      <div class="phone-heading">
        <h2>${icon("phone")} ${tr("Conexión de WhatsApp", "WhatsApp connection")}</h2>
        <dl class="account-state">
          <div><dt>${tr("Teléfono", "Phone")}</dt><dd id="phone-identity"></dd></div>
          <div><dt>${tr("Historial", "History")}</dt><dd id="history-state"></dd></div>
        </dl>
      </div>
      <div class="pair-actions">
        <a id="open-inbox" class="button secondary" href="/app/mensajes?qr=${encodeURIComponent(selected.id)}"${me.billing.accessActive && selected.linked ? "" : " hidden"}>${icon("chat")} ${tr("Abrir bandeja", "Open inbox")}</a>
        <button id="pair-phone" type="button" aria-controls="pairing-output">${icon(selected.linked ? "refresh" : "qr")}<span>${pairButtonText(selected)}</span></button>
        <button id="copy-continuation" class="secondary" type="button">${icon("copy")} ${tr("Copiar enlace para otra pantalla", "Copy link for another screen")}</button>
      </div>
      <section id="pairing-output" hidden aria-labelledby="scan-title">
        <div class="scan-copy">
          <h3 id="scan-title">${tr("Escanea el código", "Scan the code")}</h3>
          <ol id="scan-instructions" hidden>
            <li>${tr("Abre WhatsApp en tu teléfono.", "Open WhatsApp on your phone.")}</li>
            <li>${tr("En el menú o en Configuración, abre", "In the menu or Settings, open")} <strong>${tr("Dispositivos vinculados", "Linked devices")}</strong>.</li>
            <li>${tr("Pulsa", "Tap")} <strong>${tr("Vincular un dispositivo", "Link a device")}</strong> ${tr("y apunta la cámara al código.", "and point the camera at the code.")}</li>
          </ol>
          <p id="pairing-state" role="status">${tr("Preparando el QR…", "Preparing QR code…")}</p>
          <button id="close-qr" type="button" class="secondary">${tr("Cerrar", "Close")}</button>
        </div>
        <img id="pairing-qr" width="240" height="240" alt="${tr("Código QR para vincular el número seleccionado", "QR code to link the selected number")}" hidden>
      </section>
    </section>
    <a class="agent-next block" href="/app/agentes"><span><strong>${icon("agent")} ${agents.length ? countLabel(agents.length, tr("agente con acceso", "agent with access"), tr("agentes con acceso", "agents with access")) : tr("Conectar un agente", "Connect an agent")}</strong>${agents.length ? `<small id="instance-agents">${escape(agents.map((a) => a.name).join(" · "))}</small>` : ""}</span>${icon("chevron")}</a>
    <section class="block preferences">
      <h2>${icon("shield")} ${tr("Privacidad y ajustes", "Privacy and settings")}</h2>
      <label class="receipt-setting"><span><strong>${tr("Marcar como leído al consultar con IA", "Mark messages as read when AI opens them")}</strong></span><input type="checkbox" role="switch" id="read-receipts" ${selected.readReceipts ? "checked" : ""}></label>
      <details class="connection-details"><summary>${tr("Gestionar conexión", "Manage connection")}</summary>
        <div class="control-row">
          <button id="pause-phone" type="button" class="secondary">${tr("Pausar conexión", "Pause connection")}</button>
          <button id="unlink-phone" type="button" class="secondary" aria-haspopup="dialog">${tr("Desvincular teléfono", "Unlink phone")}</button>
          <button id="remove-instance" type="button" class="danger-outline" aria-haspopup="dialog">${tr("Eliminar instancia", "Delete instance")}</button>
        </div>
      </details>
    </section>
    ${numberForm(selected)}
    <dialog id="remove-dialog" aria-labelledby="remove-title" aria-describedby="remove-description">
      <h2 id="remove-title"></h2>
      <p id="remove-description"><span id="remove-phone"></span>${tr("Se borrará de Essoria el historial de esta instancia y sus agentes perderán acceso a este número. Esta acción es permanente.", "Essoria will delete this instance’s history and its agents will lose access to this number. This action is permanent.")}${me.billing.subscribed ? tr(" La cantidad contratada no cambia. Si deseas reducir el cobro, ajusta tu suscripción en Mi cuenta.", " Your subscription quantity will stay the same. To lower your bill, adjust your subscription in My account.") : ""}</p>
      <form id="remove-form" class="app-form"><p role="alert"></p><div class="dialog-actions"><button id="cancel-remove" type="button" class="secondary" data-close autofocus>${tr("Cancelar", "Cancel")}</button><button type="submit" class="danger">${tr("Eliminar instancia", "Delete instance")}</button></div></form>
    </dialog>`;
  updateDetail(selected);
  bindNumberForm(selected);
  const dialog = byId("remove-dialog");
  const removeForm = byId("remove-form");
  const submitRemoval = removeForm.querySelector('[type="submit"]');
  setupDialog(byId("remove-instance"), dialog);
  removeForm.onsubmit = async (e) => {
    e.preventDefault();
    if (submitRemoval.disabled) return;
    submitRemoval.disabled = true;
    byId("cancel-remove").disabled = true;
    stopQR();
    try {
      const result = await request("/api/app/numbers/delete", {
        account: selected.id,
        confirm: true,
      });
      sessionStorage.setItem("essoriaRemoval", result.unlink);
      location.replace("/app/conexiones");
    } catch (error) {
      removeForm.querySelector('[role="alert"]').textContent = error.message;
      submitRemoval.disabled = false;
      const cancel = byId("cancel-remove");
      if (cancel) cancel.disabled = false;
    }
  };
  byId("read-receipts").onchange = async (e) => {
    const input = e.currentTarget,
      enabled = input.checked;
    input.disabled = true;
    try {
      await request("/api/app/numbers/read-receipts", {
        account: selected.id,
        enabled,
      });
      selected.readReceipts = enabled;
      notice(
        enabled
          ? tr(
              "Visto activado para esta instancia.",
              "Read receipts enabled for this instance.",
            )
          : tr(
              "Visto desactivado para esta instancia.",
              "Read receipts disabled for this instance.",
            ),
      );
    } catch (err) {
      input.checked = !enabled;
      notice(err.message);
    } finally {
      input.disabled = false;
    }
  };
  byId("copy-continuation").onclick = async () => {
    try {
      await navigator.clipboard.writeText(
        location.origin + instanceUrl(selected),
      );
      notice(tr("Enlace copiado.", "Link copied."));
    } catch {
      notice(
        tr(
          "Copia la dirección de esta página desde tu navegador.",
          "Copy this page’s address from your browser.",
        ),
      );
    }
  };
  byId("pair-phone").disabled = !me.billing.accessActive || !!selected.archived;
  byId("pair-phone").onclick = async (event) => {
    const button = event.currentTarget;
    stopQR();
    const seq = qrSequence;
    button.disabled = true;
    byId("scan-title").textContent = selected.linked
      ? tr("Conexión del teléfono", "Phone connection")
      : tr("Vincular con WhatsApp", "Link WhatsApp");
    byId("pairing-state").textContent = selected.linked
      ? tr(
          "Consultando la conexión del teléfono…",
          "Checking phone connection…",
        )
      : tr(
          "Solicitando el QR a WhatsApp…",
          "Requesting a QR code from WhatsApp…",
        );
    byId("pairing-output").hidden = false;
    byId("pairing-output").scrollIntoView({ block: "nearest" });
    try {
      await tool("whatsapp_pairing_start");
      if (seq !== qrSequence || selected.id !== me.account?.id) return;
      startQR();
      notice("");
    } catch (e) {
      if (seq === qrSequence) byId("pairing-state").textContent = e.message;
    } finally {
      button.disabled = !me?.billing?.accessActive || !!selected.archived;
    }
  };
  if (selected.state === "qr" && me.billing.accessActive) {
    byId("pairing-output").hidden = false;
    startQR();
  }
  byId("pause-phone").onclick = async () => {
    byId("pause-phone").disabled = true;
    try {
      stopQR();
      await tool("whatsapp_account_disconnect");
      await refreshState();
      notice(tr("Conexión pausada.", "Connection paused."));
    } catch (e) {
      notice(e.message);
    } finally {
      if (byId("pause-phone")) byId("pause-phone").disabled = false;
    }
  };
  byId("unlink-phone").onclick = async () => {
    if (
      !(await confirmAction(
        tr("Desvincular tu teléfono?", "Unlink your phone?"),
        tr(
          "Necesitarás un QR nuevo y se retirarán los permisos anteriores.",
          "You’ll need a new QR code. Existing permissions will be revoked.",
        ),
        tr("Desvincular", "Unlink"),
      ))
    )
      return;
    byId("unlink-phone").disabled = true;
    try {
      stopQR();
      await tool("whatsapp_account_logout", true);
      await load();
      notice(
        tr(
          "Dispositivo desvinculado. Vuelve a autorizar tus agentes cuando lo vincules.",
          "Device unlinked. Authorize your agents again after linking it.",
        ),
      );
    } catch (e) {
      notice(
        e.message +
          tr(
            " Si el dispositivo sigue visible, retíralo desde WhatsApp → Dispositivos vinculados.",
            " If the device is still listed, remove it in WhatsApp under Linked devices.",
          ),
      );
    } finally {
      if (byId("unlink-phone")) byId("unlink-phone").disabled = false;
    }
  };
  byId("close-qr").onclick = () => {
    stopQR();
    byId("pair-phone").focus();
  };
}
function graceOptions(b) {
  if (!b.balance.graceEnds) return "";
  const deadline = new Date(b.balance.graceEnds).toLocaleString(
    tr("es-MX", "en-US"),
    {
      day: "numeric",
      month: "long",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
      timeZoneName: "short",
    },
  );
  const labels = {
    whatsapp: "WhatsApp",
    messenger: "Facebook",
    instagram: "Instagram",
  };
  const choices = (b.keep ?? []).filter((row) => row.options.length);
  const choose = choices.some((row) => row.options.length > 1);
  return `<div class="grace-notice">
    <p>${tr("Sin recarga, vuelves al plan gratis el", "If you don’t top up, you’ll switch to the free plan on")} <strong>${deadline}</strong>${tr(". Hasta entonces puedes leer y recibir mensajes.", ". Until then, you can read and receive messages.")}</p>
    ${
      choices.length
        ? `<details>
      <summary>${choose ? tr("Elegir qué cuentas conservar", "Choose which accounts to keep") : tr("Cuentas que conservarás", "Accounts you’ll keep")}</summary>
      <form id="keep-accounts">
        ${choices
          .map(({ kind, options, selected }) =>
            options.length === 1
              ? `<p>${labels[kind]} · <strong>${escape(options[0].name)}</strong></p>`
              : `<label>${labels[kind]}<select name="${kind}">${options.map((o) => `<option value="${escape(o.key)}"${o.key === selected ? " selected" : ""}>${escape(o.name)}</option>`).join("")}</select></label>`,
          )
          .join("")}
        ${choose ? `<small>${tr("Se desconectarán las demás. El historial guardado sigue disponible.", "The other accounts will disconnect. Your saved history will still be available.")}</small><button type="submit" class="secondary">${tr("Guardar selección", "Save selection")}</button><small role="status" id="keep-result"></small>` : ""}
      </form>
    </details>`
        : ""
    }
  </div>`;
}
function messageBilling(b) {
  const { remaining, total, used, renews, pending, graceEnds, waiting } =
    b.balance;
  const fmt = (n) => n.toLocaleString(tr("es-MX", "en-US"));
  const next =
    renews &&
    new Date(renews).toLocaleDateString(tr("es-MX", "en-US"), {
      day: "numeric",
      month: "long",
      timeZone: "UTC",
    });
  const hint = waiting
    ? `${tr("Recibirás 50 envíos el", "You’ll get 50 sends on")} ${next}.`
    : graceEnds
      ? tr("Recarga para volver a enviar.", "Top up to send again.")
      : renews
        ? `${tr("Se renuevan el", "Resets on")} ${next}.`
        : tr("Tu saldo no caduca.", "Your balance never expires.");
  return `<section class="block billing-overview message-wallet" id="facturacion" aria-labelledby="billing-title">
    <div class="billing-heading">
      <h2 id="billing-title">${icon("chart")} ${tr("Saldo", "Balance")}</h2>
      <span class="plan-state">${renews ? tr("Gratis", "Free") : tr("Prepago", "Prepaid")}</span>
    </div>
    <div class="wallet-amount">
      <h3 id="usage-label"><strong>${fmt(remaining)}</strong> ${remaining === 1 ? tr("envío disponible", "send available") : tr("envíos disponibles", "sends available")}</h3>
      <button type="button" id="refresh-plan" class="secondary" title="${tr("Actualizar saldo", "Refresh balance")}" aria-label="${tr("Actualizar saldo", "Refresh balance")}">${icon("refresh")}</button>
    </div>
    ${total && renews ? `<progress id="usage-meter" aria-labelledby="usage-label" max="${total}" value="${remaining}"></progress>` : ""}
    <small>${hint}${pending ? ` · ${fmt(pending)} ${tr("en proceso", "pending")}` : ""}</small>
    ${graceOptions(b)}
    ${
      b.enabled && b.accessActive
        ? `<div class="pack-heading">
      <h3>${tr("Recargar", "Top up")}</h3><small>${tr("Pago único", "One-time payment")}${b.mode === "test" ? tr(" · Prueba", " · Test") : ""}</small>
    </div>
    <div class="pack-options">${b.packs
      .map(
        ({ messages, cents }, i) =>
          `<button type="button" class="secondary" data-pack="${i}" aria-label="${tr("Comprar", "Buy")} ${fmt(messages)} ${tr("envíos por", "sends for")} ${formatCents(cents)} ${tr("en Stripe", "on Stripe")}"><span>${fmt(messages)} ${tr("envíos", "sends")}</span><strong>${formatCents(cents)}</strong></button>`,
      )
      .join("")}</div>
    <small>${renews ? tr("Al recargar pasas a prepago y dejas de recibir los 50 envíos mensuales.", "Topping up switches you to prepaid. You’ll stop receiving the 50 free monthly sends.") : tr("Sin cargos mensuales.", "No monthly charges.")}</small>`
        : b.accessActive && remaining > 0
          ? ""
          : `<p>${escape(uiMessage(b.reason) || tr("El acceso está en revisión.", "Your access is under review."))}</p>`
    }
    <div role="status" class="billing-feedback" id="payment-feedback"></div>
    <details class="wallet-help">
      <summary>${tr("¿Cómo funciona el saldo?", "How does my balance work?")}</summary>
      ${total ? `<p>${tr("Usaste", "You’ve used")} ${fmt(used)} ${tr("de", "of")} ${fmt(total)} ${tr("envíos", "sends")}${renews ? tr(" este mes", " this month") : ""}.</p>` : ""}
      <p>${tr("Todas tus cuentas comparten el saldo. Solo cuenta cada envío aceptado. Recibir, consultar o reintentar la misma operación es gratis.", "All your accounts share one balance. Only accepted outgoing messages count. Receiving, reading and retrying the same operation are free.")}</p>
      ${renews ? `<p>${tr("El plan gratis incluye un WhatsApp y, con acceso a Meta, un Instagram y un Facebook. El saldo se renueva el día 1 a las 00:00 UTC y no se acumula.", "The free plan includes one WhatsApp number and, with Meta access, one Instagram account and one Facebook Page. The allowance resets on the first of each month at 00:00 UTC. Unused sends don’t roll over.")}</p>` : ""}
      <p>${tr("En prepago te avisamos por correo al quedar 100 y 50 envíos. Al agotarlos, tienes 15 días para recargar. Después conservas una cuenta por canal y tu historial guardado. Los 50 envíos gratis empiezan el mes siguiente.", "On prepaid, we’ll email you at 100 and 50 sends left. Once you run out, you have 15 days to top up. After that, you keep one account per channel and your saved history. Your 50 free sends start the following month.")}</p>
      <a href="${tr("/terminos", "/en/terms")}#envios">${tr("Ver condiciones", "View terms")}</a>
    </details>
  </section>`;
}
function billingBlock() {
  if (me.billing.balance) return messageBilling(me.billing);
  const b = me.billing,
    owner = !!b.ownerAccess,
    active = b.accessActive;
  const { requests: used, monthlyLimit: limit } = me.usage;
  const fmt = (n) => Number(n).toLocaleString(tr("es-MX", "en-US"));
  const trial = b.trial && active;
  const until = trial
    ? b.state === "trialing"
      ? b.paidUntil
      : me.user.trialUntil
    : b.paid
      ? b.cancelAt || b.paidUntil
      : 0;
  const end = new Date(until);
  const title = owner
    ? tr("Propietario", "Owner")
    : b.cancelAt && b.paid
      ? tr("Cancelación programada", "Cancellation scheduled")
      : paymentStateText(b.state, me.user.trialUntil);
  const manage = b.manageable && b.hasCustomer && !owner;
  const canCancel =
    manage && b.subscribed && !b.cancelAt && b.state !== "incomplete";
  const buying = !b.packs && !owner && b.enabled && !b.subscribed;
  const change =
    !b.packs &&
    !owner &&
    b.enabled &&
    b.paid &&
    b.state === "active" &&
    !b.cancelAt;
  const min = Math.max(1, me.numbers.length);
  const add = new URLSearchParams(location.search).get("agregar") === "1";
  const initial =
    Math.max(min, b.paid ? b.quantity : 1) + (add && active ? 1 : 0);
  const remaining = limit > 0 ? Math.max(0, limit - used) : 0;
  const canOrder =
    (buying || change) &&
    b.maxQuantity >= min &&
    (buying || b.maxQuantity > min);
  return `<section class="block billing-overview" id="facturacion" aria-labelledby="billing-title">
    <div class="billing-heading"><h2 id="billing-title">${icon("chart")} ${tr("Uso y facturación", "Usage and billing")}</h2><span class="plan-state">${escape(title)}</span></div>
    ${b.mode === "test" && b.enabled ? `<small>${tr("Stripe · Modo de prueba", "Stripe · Test mode")}</small>` : ""}
    ${
      owner || trial || b.paid
        ? `<dl class="billing-usage">
      <div><dt>${owner ? tr("Envíos QR este mes", "QR sends this month") : tr("Envíos por QR", "QR sends")}</dt><dd>${fmt(owner ? used : b.qrUsed)}<small>${tr("Sin tope mensual", "No monthly limit")}</small></dd></div>
      ${
        until
          ? `<div><dt>${trial ? tr("Fin de prueba", "Trial ends") : b.cancelAt ? tr("Fin del acceso", "Access ends") : b.state === "active" ? tr("Renovación", "Renewal") : tr("Vigencia", "Access period")}</dt>
        <dd><time datetime="${end.toISOString()}">${end.toLocaleDateString(tr("es-MX", "en-US"), { timeZone: "UTC", day: "numeric", month: "short", year: "numeric" })}<small>${end.toISOString().slice(11, 16)} UTC</small></time></dd></div>`
          : ""
      }
      ${
        b.paid
          ? `<div><dt>${tr("Instancias en uso", "Instances in use")}</dt><dd>${fmt(me.numbers.length)} ${tr("de", "of")} ${fmt(b.quantity)}</dd></div>
        <div><dt>${tr("Mensualidad", "Monthly cost")}</dt><dd>${formatPrice(b.quantity)}</dd></div>`
          : ""
      }
      </dl>`
        : ""
    }
    ${b.paid && b.quantity > me.numbers.length ? `<a class="billing-link" href="/app/conexiones">${tr("Crear instancia", "Create instance")}</a>` : ""}
    ${b.paid && b.quantity < me.numbers.length ? `<a class="billing-link" href="/app/conexiones">${tr("Revisar instancias excedentes", "Review extra instances")}</a>` : ""}
    ${
      !owner && active && b.metaAvailable && limit > 0
        ? `<div class="official-balance">
      <h3 id="usage-label">${tr("Respuestas de Meta disponibles", "Meta replies available")}</h3>
      <strong>${fmt(remaining)} <small>${tr("de", "of")} ${fmt(limit)}</small></strong>
      <progress id="usage-meter" aria-labelledby="usage-label" aria-valuetext="${fmt(remaining)} ${tr("de", "of")} ${fmt(limit)}" max="${limit}" value="${remaining}"></progress></div>`
        : ""
    }
    ${(buying || change) && (b.maxQuantity < min || (add && b.maxQuantity < initial)) ? `<a class="billing-link" href="${tr("/contacto", "/en/contact")}">${tr("Solicitar más espacio", "Request more space")}</a>` : ""}
    ${
      canOrder
        ? `${change ? `<details class="billing-order"${add ? " open" : ""}><summary>${tr("Cambiar instancias", "Change instance count")}</summary>` : ""}
      <form id="billing-form" class="billing-form">
      <div class="billing-choice">
        <label for="instance-quantity">${tr("Instancias", "Instances")}</label>
        <div class="quantity-picker">
         <button type="button" data-step="-1" aria-label="${tr("Quitar una instancia", "Remove one instance")}">−</button>
         <input type="number" inputmode="numeric" required min="${min}" max="${b.maxQuantity}" step="1" id="instance-quantity" aria-describedby="monthly-total" value="${Math.min(b.maxQuantity, initial)}">
         <button type="button" data-step="1" aria-label="${tr("Añadir una instancia", "Add one instance")}">+</button>
        </div>
      </div>
      <div class="billing-total"><span>${change ? tr("Nueva mensualidad", "New monthly cost") : tr("Total mensual", "Monthly total")}</span><output id="monthly-total" for="instance-quantity" aria-live="polite"></output></div>
      <button id="checkout" type="submit" disabled>${buying ? tr("Continuar a Stripe", "Continue to Stripe") : tr("Revisar cambio en Stripe", "Review change in Stripe")} ${icon("next")}</button>
    </form>${change ? "</details>" : ""}`
        : ""
    }
    ${
      manage
        ? `<div class="control-row"><button id="billing-portal" class="secondary">${tr("Gestionar suscripción", "Manage subscription")}</button><button class="secondary" id="refresh-plan">${tr("Actualizar estado", "Refresh status")}</button></div>
    ${canCancel ? `<button class="danger-link" id="cancel-renewal">${tr("Cancelar renovación en Stripe", "Cancel renewal in Stripe")}</button>` : ""}`
        : ""
    }
    <div role="status" class="billing-feedback" id="payment-feedback"></div>
    </section>`;
}
function formatCents(cents) {
  return (
    me.billing.currency.toUpperCase() +
    " " +
    (cents / 100).toLocaleString(tr("es-MX", "en-US"), {
      minimumFractionDigits: cents % 100 ? 2 : 0,
      maximumFractionDigits: 2,
    })
  );
}
function monthlyCents(quantity) {
  return me.billing.price + (quantity - 1) * me.billing.extraPrice;
}
function formatPrice(quantity) {
  return formatCents(monthlyCents(quantity));
}
function bindBilling() {
  const keep = byId("keep-accounts");
  if (keep)
    keep.onchange = () => {
      byId("keep-result").textContent = tr(
        "Guarda para confirmar el cambio.",
        "Save to confirm the change.",
      );
    };
  if (keep)
    keep.onsubmit = async (event) => {
      event.preventDefault();
      const result = byId("keep-result"),
        button = keep.querySelector("button");
      if (!button || button.disabled) return;
      const values = new FormData(keep);
      const choices = Object.fromEntries(
        me.billing.keep.map(({ kind, selected }) => [
          kind,
          values.get(kind) ?? selected,
        ]),
      );
      button.disabled = true;
      result.textContent = tr("Guardando…", "Saving…");
      try {
        await request("/api/app/billing/keep", {
          ...choices,
          ends: me.billing.balance.graceEnds,
        });
        result.textContent = tr("Selección guardada.", "Selection saved.");
      } catch (error) {
        result.textContent = error.message;
      } finally {
        button.disabled = false;
      }
    };
  for (const button of document.querySelectorAll("#facturacion [data-pack]"))
    button.onclick = () =>
      goBilling(
        "/api/app/checkout",
        me.billing.packs[Number(button.dataset.pack)],
      );
  const form = byId("billing-form"),
    qty = byId("instance-quantity");
  if (form) {
    const checkout = byId("checkout");
    let quotedQuantity;
    const update = () => {
      const q = qty.valueAsNumber,
        valid = Number.isInteger(q) && qty.validity.valid;
      byId("monthly-total").textContent = valid
        ? formatPrice(q)
        : q > Number(qty.max)
          ? Number(qty.max) === 1
            ? tr(
                "Solo queda una instancia para tu cuenta",
                "Only one instance is available for your account",
              )
            : tr("Puedes contratar hasta ", "Your account supports up to ") +
              qty.max +
              tr(" instancias en total", " instances in total")
          : tr("Elige una cantidad válida", "Choose a valid quantity");
      checkout.disabled =
        !valid || (me.billing.paid && q === me.billing.quantity);
      quotedQuantity = checkout.disabled ? null : q;
      for (const el of form.querySelectorAll("button[data-step]"))
        el.disabled =
          valid &&
          (el.dataset.step === "1"
            ? q >= Number(qty.max)
            : q <= Number(qty.min));
    };
    for (const el of form.querySelectorAll("button[data-step]"))
      el.onclick = () => {
        if (!qty.validity.valid) qty.value = qty.min;
        else if (el.dataset.step === "1") qty.stepUp();
        else qty.stepDown();
        update();
      };
    qty.oninput = update;
    qty.onchange = update;
    form.onsubmit = (e) => {
      e.preventDefault();
      if (checkout.disabled || !form.reportValidity()) return;
      if (qty.valueAsNumber !== quotedQuantity) return update();
      const b = me.billing;
      goBilling(
        b.subscribed ? "/api/app/billing/portal" : "/api/app/checkout",
        {
          quantity: quotedQuantity,
          quote: {
            currency: b.currency,
            monthlyCents: monthlyCents(quotedQuantity),
            next: b.subscribed ? b.paidUntil : null,
          },
        },
      );
    };
    update();
  }
  byId("billing-portal")?.addEventListener("click", () =>
    goBilling("/api/app/billing/portal"),
  );
  byId("cancel-renewal")?.addEventListener("click", () =>
    goBilling("/api/app/billing/portal", { cancel: true }),
  );
  byId("refresh-plan")?.addEventListener("click", () => refreshPlan("manual"));
  const result = new URLSearchParams(location.search).get("checkout");
  if (["returned", "cancelled", "managed"].includes(result)) {
    history.replaceState(null, "", location.pathname + "#facturacion");
    if (result === "cancelled")
      byId("payment-feedback").textContent = tr(
        "Pago sin confirmar.",
        "Payment unconfirmed.",
      );
    else void refreshPlan(result);
  }
}
let billingBusy = false;
document.addEventListener("essoria:language", (event) => {
  if (billingBusy) event.preventDefault();
});
async function refreshPlan(intent) {
  if (billingBusy || !me) return;
  billingBusy = true;
  const old = me.user.id;
  const button = byId("refresh-plan");
  if (button) button.disabled = true;
  const status = byId("payment-feedback");
  status.textContent = tr(
    "Confirmando el estado con Stripe…",
    "Checking status with Stripe…",
  );
  try {
    await request("/api/app/billing/refresh", {});
    const latest = await request("/api/app/me");
    if (!me || latest.user.id !== old || !status.isConnected) return;
    me = latest;
    renderAccount();
    byId("payment-feedback").textContent = me.billing.balance
      ? me.billing.processing
        ? tr(
            "El pago sigue en proceso. Espera la confirmación de Stripe.",
            "Payment is still processing. Wait for Stripe to confirm it.",
          )
        : tr("Saldo actualizado.", "Balance updated.")
      : me.billing.cancelAt && me.billing.paid
        ? tr("Renovación cancelada.", "Renewal canceled.")
        : me.billing.paid && me.billing.state === "active"
          ? tr("Stripe confirmó tu plan. ", "Stripe confirmed your plan. ") +
            countLabel(
              me.billing.quantity,
              tr("instancia contratada.", "instance on your plan."),
              tr("instancias contratadas.", "instances on your plan."),
            )
          : intent === "returned"
            ? tr(
                "Pago pendiente. Actualiza el estado antes de reintentar.",
                "Payment pending. Refresh the status before trying again.",
              )
            : tr("Estado actualizado.", "Status updated.");
  } catch (error) {
    status.textContent = error.message;
  } finally {
    billingBusy = false;
    if (button) button.disabled = false;
  }
}
function incidentTitle(item) {
  const phone = me.numbers.find((n) => n.id === item.key);
  if (phone) return "WhatsApp QR · " + numberName(phone);
  const channel =
    item.channel === "whatsapp"
      ? "WhatsApp Business"
      : item.channel === "qr"
        ? "WhatsApp QR"
        : "Meta";
  return item.label ? channel + " · " + item.label : channel;
}
function incidentStatus(item) {
  if (item.paused) return tr("Pausada", "Paused");
  if (!item.ended)
    return item.relink
      ? tr("Necesita vinculación", "Needs linking")
      : tr("Reconectando", "Reconnecting");
  const seconds = Math.max(1, Math.round((item.ended - item.at) / 1000));
  const delay =
    seconds < 60
      ? seconds + " s"
      : seconds < 3600
        ? Math.round(seconds / 60) + " min"
        : Math.floor(seconds / 3600) +
          " h " +
          Math.floor((seconds / 60) % 60) +
          " min";
  return (
    (item.relink
      ? tr("Vinculada de nuevo", "Linked again")
      : tr("Recuperada", "Recovered")) +
    " · " +
    delay
  );
}
function renderAlerts() {
  const box = byId("connection-alerts");
  if (!me?.alerts || !box) return;
  const active = me.alerts.active;
  const html = active
    .map((item) => {
      const url =
        item.channel === "qr"
          ? instanceUrl({ id: item.key })
          : "/app/canales?canal=" + encodeURIComponent(item.key);
      return `<div class="relink-warning"><span><strong>${escape(incidentTitle(item))}</strong> ${tr("Se cerró la sesión. Vuelve a vincular para recibir y enviar mensajes.", "The session ended. Link the account again to send and receive messages.")}</span><a href="${escape(url)}">${tr("Volver a vincular", "Link again")} ${icon("next")}</a></div>`;
    })
    .join("");
  if (box.dataset.rendered !== html) {
    box.innerHTML = html;
    box.dataset.rendered = html;
  }
  const list = byId("recent-incidents");
  if (!list) return;
  list.innerHTML =
    me.alerts.recent
      .map(
        (item) =>
          `<li><div><strong>${escape(incidentTitle(item))}</strong><small>${escape(date(item.at))} · ${escape(item.relink ? tr("Sesión cerrada", "Session ended") : tr("Interrupción", "Interruption"))}</small></div><span>${escape(incidentStatus(item))}</span></li>`,
      )
      .join("") || `<li>${tr("Sin interrupciones.", "No interruptions.")}</li>`;
}
async function checkAlerts() {
  if (!me || document.hidden || alertsBusy) return;
  const session = me;
  alertsBusy = true;
  try {
    const next = await request("/api/app/alerts");
    if (me === session) {
      me.alerts = next;
      renderAlerts();
    }
  } catch {
    /* The request helper handles session expiration and offline reporting. */
  } finally {
    alertsBusy = false;
  }
}
document.addEventListener("visibilitychange", checkAlerts);
setInterval(checkAlerts, 45000);
function preferencesBlock() {
  return `<section id="avisos" class="block preferences">
   <h2>${icon("chart")} ${tr("Avisos y apariencia", "Alerts and appearance")}</h2>
   ${
     me.identity?.emailEnabled || me.alerts?.email
       ? `<label class="settings-row" for="relink-mail"><span><strong>${tr("Avisos por correo", "Email alerts")}</strong></span>
   <input type="checkbox" role="switch" id="relink-mail" aria-label="${tr("Avisos por correo si necesitas volver a vincular una cuenta", "Email me when I need to link an account again")}"${me.alerts?.email ? " checked" : ""}></label>
   <div class="preference-status" role="status" id="preference-status"></div>`
       : ""
   }
   <details class="connection-details"><summary>${tr("Registro de conexiones · 30 días", "Connection history · 30 days")}</summary><ul id="recent-incidents"></ul></details>
   <label class="settings-row" for="appearance"><span><strong>${tr("Apariencia", "Appearance")}</strong></span>
    <select id="appearance" data-appearance-select><option value="auto">${tr("Usar la del sistema", "Use system setting")}</option><option value="light">${tr("Clara", "Light")}</option><option value="dark">${tr("Oscura", "Dark")}</option></select>
   </label></section>`;
}
function bindPreferences() {
  byId("appearance").value =
    document.documentElement.dataset.appearance || "auto";
  renderAlerts();
  const mail = byId("relink-mail"),
    result = byId("preference-status");
  if (!mail) return;
  mail.onchange = async () => {
    const session = me;
    mail.disabled = true;
    result.textContent = "";
    try {
      const res = await request("/api/app/alerts", { email: mail.checked });
      if (me !== session) return;
      mail.checked = me.alerts.email = res.email;
      result.textContent = res.email
        ? tr("Avisos por correo activados.", "Email alerts enabled.")
        : tr("Avisos por correo desactivados.", "Email alerts disabled.");
    } catch (error) {
      mail.checked = !mail.checked;
      result.textContent = error.message;
    } finally {
      mail.disabled = !me?.identity?.emailEnabled && !mail.checked;
    }
  };
}

function renderAccount() {
  content.innerHTML =
    heading(tr("Mi cuenta", "My account")) +
    billingBlock() +
    preferencesBlock() +
    `<section class="block account-security"><h2>${icon("lock")} ${tr("Perfil y seguridad", "Profile and security")}</h2>
      <div class="settings-row"><div><strong>${escape(me.user.name)}</strong><small>${escape(me.user.email)}</small></div><button type="button" class="secondary" id="open-password" aria-haspopup="dialog">${tr("Cambiar contraseña", "Change password")}</button></div>
      ${me.identity?.googleEnabled ? `<div class="settings-row google-account"><div><strong>Google</strong></div><button type="button" class="secondary" id="google-link" aria-label="${me.identity.googleLinked ? tr("Desvincular Google", "Unlink Google") : tr("Vincular Google", "Link Google")}">${me.identity.googleLinked ? tr("Desvincular", "Unlink") : tr("Vincular", "Link")}</button></div>` : ""}
      <div class="account-removal"><button type="button" class="danger-link" id="open-delete" aria-haspopup="dialog">${tr("Eliminar mi cuenta", "Delete my account")}</button></div>
    </section>
        <dialog id="password-dialog" aria-labelledby="password-title"><h2 id="password-title">${tr("Cambiar contraseña", "Change password")}</h2><form class="app-form" id="password-form"><label>${tr("Contraseña actual", "Current password")}<input type="password" name="current" required autocomplete="current-password"></label><label>${tr("Nueva contraseña", "New password")}<input type="password" name="password" required minlength="8" maxlength="200" autocomplete="new-password" aria-describedby="min-length"></label><small id="min-length">${tr("Mínimo 8 caracteres.", "At least 8 characters.")}</small><p role="alert"></p><div class="dialog-actions"><button type="button" class="secondary" data-close>${tr("Cancelar", "Cancel")}</button><button type="submit">${tr("Guardar contraseña", "Save password")}</button></div></form></dialog>
        <dialog id="delete-dialog" aria-labelledby="delete-title"><h2 id="delete-title">${tr("Eliminar mi cuenta", "Delete my account")}</h2><p>${tr("Esta acción cierra sesiones, revoca agentes y elimina la conexión y los registros locales. Si existe una suscripción, se cancelará. Si WhatsApp no responde, tendrás que retirar el dispositivo desde el teléfono. Las copias de recuperación cifradas pueden conservar datos previos hasta 30 días.", "This signs you out, revokes agent access and deletes the connection and local records. Any subscription will be canceled. If WhatsApp doesn’t respond, you’ll need to remove the device from your phone. Encrypted recovery backups may contain earlier data for up to 30 days.")}</p><form id="delete-form" class="app-form"><label for="delete-password">${tr("Confirma tu contraseña", "Confirm your password")}</label><input id="delete-password" name="password" type="password" minlength="8" required autocomplete="current-password"><label for="delete-word">${tr("Escribe ELIMINAR", "Type DELETE")}</label><input id="delete-word" name="confirm" required pattern="${tr("ELIMINAR", "DELETE")}" autocomplete="off"><p role="alert"></p><div class="dialog-actions"><button type="button" data-close class="secondary">${tr("Cancelar", "Cancel")}</button><button class="danger" type="submit">${tr("Eliminar mi cuenta y sus datos", "Delete my account and data")}</button></div></form></dialog>`;
  bindBilling();
  bindPreferences();
  if (location.hash === "#avisos")
    byId("avisos").scrollIntoView({ block: "nearest" });
  if (location.hash === "#facturacion")
    byId("facturacion").scrollIntoView({ block: "nearest" });
  const googleStatus = new URLSearchParams(location.search).get("google");
  if (googleStatus)
    notice(
      googleStatus === "vinculada"
        ? tr("Google vinculado.", "Google linked.")
        : tr(
            "No se pudo vincular Google. Comprueba que el correo sea el mismo que usas en Essoria.",
            "Couldn’t link Google. Check that your email matches the one you use for Essoria.",
          ),
    );
  byId("google-link")?.addEventListener("click", async (e) => {
    const button = e.currentTarget;
    button.disabled = true;
    try {
      if (!me.identity.googleLinked) {
        const { url } = await request("/api/app/google/start", { link: true });
        location.assign(url);
        return;
      }
      if (
        !(await confirmAction(
          tr("Desvincular Google?", "Unlink Google?"),
          tr(
            "Podrás entrar por correo. Cerraremos las demás sesiones de Essoria.",
            "You can still sign in with your email. We’ll close your other Essoria sessions.",
          ),
          tr("Desvincular", "Unlink"),
        ))
      )
        return;
      await request("/api/app/google/unlink", { confirm: true });
      history.replaceState(null, "", "/app/cuenta");
      await load();
      notice(
        tr(
          "Google se desvinculó de tu cuenta.",
          "Google unlinked from your account.",
        ),
      );
    } catch (error) {
      notice(error.message);
    } finally {
      button.disabled = false;
    }
  });
  if (me.identity?.hasPassword === false) {
    byId("open-password").textContent = tr(
      "Crear contraseña",
      "Create password",
    );
    for (const name of ["password", "delete"]) {
      const b = byId("open-" + name);
      b.removeAttribute("aria-haspopup");
      b.onclick = async () => {
        if (
          !(await confirmAction(
            name === "delete"
              ? tr(
                  "Confirma primero que eres tú",
                  "First, verify your identity",
                )
              : tr("Crea una contraseña", "Create a password"),
            name === "delete"
              ? tr(
                  "Para eliminar tu cuenta, primero establece una contraseña desde tu correo. Luego vuelve aquí a confirmar la eliminación.",
                  "To delete your account, first set a password using your email. Then come back here to confirm deletion.",
                )
              : tr(
                  "Recibirás un enlace de un solo uso para establecer una contraseña.",
                  "You’ll get a one-time link to set your password.",
                ),
            tr("Enviar enlace", "Send link"),
          ))
        )
          return;
        b.disabled = true;
        try {
          await request("/api/app/email/request", {
            purpose: "reset",
            email: me.user.email,
          });
          notice(
            tr(
              "Revisa tu correo. El enlace vence en 15 minutos.",
              "Check your inbox. The link expires in 15 minutes.",
            ),
          );
        } catch (err) {
          notice(err.message);
        } finally {
          b.disabled = false;
        }
      };
    }
  } else
    for (const action of ["password", "delete"])
      setupDialog(byId("open-" + action), byId(action + "-dialog"));
  byId("password-form").onsubmit = async (e) => {
    e.preventDefault();
    const form = e.currentTarget,
      submit = form.querySelector("[type=submit]");
    if (submit.disabled) return;
    busy(form, true);
    try {
      await request(
        "/api/app/password",
        Object.fromEntries(new FormData(form)),
      );
      byId("password-dialog").close();
      notice(
        tr(
          "Contraseña actualizada. Tus otras sesiones web se cerraron.",
          "Password updated. You’ve been signed out of your other web sessions.",
        ),
      );
    } catch (err) {
      form.querySelector('[role="alert"]').textContent = err.message;
    } finally {
      busy(form, false);
    }
  };
  byId("delete-form").onsubmit = async (e) => {
    e.preventDefault();
    const form = e.currentTarget;
    const b = form.querySelector("button[type=submit]");
    if (b.disabled) return;
    busy(form, true);
    try {
      const data = Object.fromEntries(new FormData(form));
      if (data.confirm !== tr("ELIMINAR", "DELETE"))
        throw new Error(tr("Escribe ELIMINAR", "Type DELETE"));
      const r = await request("/api/app/delete", {
        ...data,
        confirm: "ELIMINAR",
      });
      clearPrivateView();
      content.innerHTML =
        `<h1 id="deleted-title" tabindex="-1">${tr("Cuenta eliminada", "Account deleted")}</h1><p>` +
        escape(uiMessage(r.message)) +
        `</p><a href="${tr("/", "/en/")}">${tr("Volver a Essoria →", "Back to Essoria →")}</a>`;
      byId("deleted-title").focus();
    } catch (error) {
      form.querySelector('[role="alert"]').textContent = error.message;
      busy(form, false);
    }
  };
}

function renderAgentPage() {
  content.innerHTML =
    heading(
      tr("Agentes", "Agents"),
      "",
      me.agents.length
        ? `<a class="button" href="#conectar">${icon("plus")} ${tr("Conectar agente", "Connect agent")}</a>`
        : "",
    ) +
    `<div id="agent-list"></div>
      <section class="connect-section" id="conectar" tabindex="-1">
        <h2>${me.agents.length ? tr("Conectar otro agente", "Connect another agent") : tr("Elige tu primer agente", "Choose your first agent")}</h2>
      </section>`;
  renderAgents();
  byId("conectar").append(byId("agent-guide").content.cloneNode(true));
  if (!me.numbers.length && !me.agentChannelCount) {
    byId("conectar").insertAdjacentHTML(
      "afterbegin",
      `<div class="access-info"><a href="/app/conexiones">${tr("Crear instancia QR", "Create QR instance")}</a>${me.billing.metaAvailable ? ` · <a href="/app/canales">${tr("Conectar Meta", "Connect Meta")}</a>` : ""}.</div>`,
    );
  }
  openLinkedAgentGuide();
}
if (route === "/app/agentes")
  window.addEventListener("hashchange", openLinkedAgentGuide);
function openLinkedAgentGuide() {
  const linkedGuide = byId(location.hash.slice(1));
  if (linkedGuide?.matches(".agent-guides details")) {
    linkedGuide.open = true;
    linkedGuide.scrollIntoView({ block: "nearest" });
  } else if (location.hash === "#conectar") byId("conectar")?.scrollIntoView();
}
function renderAgents() {
  const list = byId("agent-list");
  const links = [];
  list.innerHTML = me.agents
    .map((a) => {
      const ids = new Set(a.numberIds);
      const channels = a.channels ?? [];
      const labels = {
        messenger: "Messenger",
        instagram: "Instagram",
        whatsapp: "WhatsApp Business",
      };
      const grants = channels.map(
        (c) =>
          `<li><a href="/app/mensajes${c.route ? "?canal=" + encodeURIComponent(c.route) : ""}">${labels[c.kind]} · ${escape(c.name)}</a><span>${a.permissions.includes("meta:reply") ? tr("Leer y responder", "Read and reply") : tr("Solo lectura", "Read only")}${c.kind !== "whatsapp" && a.permissions.includes("meta:history") ? tr(" · Con historial", " · Includes history") : ""}</span></li>`,
      );
      me.numbers.forEach((n, i) => {
        if (!ids.has(n.id)) return;
        links[i] ??=
          `<a href="${instanceUrl(n)}">WhatsApp QR · ${escape(numberName(n, i))}</a>`;
        grants.push(
          `<li>${links[i]}<span>${a.permissions.includes("send") ? tr("Leer y enviar", "Read and send") : tr("Solo lectura", "Read only")}</span></li>`,
        );
      });
      const duration = a.expiresAt
        ? tr("Hasta el ", "Until ") +
          escape(
            new Date(a.expiresAt).toLocaleDateString(tr("es-MX", "en-US"), {
              day: "numeric",
              month: "short",
              year: "numeric",
            }),
          )
        : tr("Hasta que lo revoques", "Until you revoke access");
      return `<article class="connected-agent block">
      <div class="agent-heading">
        <div class="agent-identity"><span class="agent-tile">${agentLogo(a)}</span><div><h2>${escape(a.name)}</h2>
          <p>${a.lastUsedAt ? tr("Último uso · ", "Last used · ") + escape(date(a.lastUsedAt)) : tr("Sin uso registrado", "No activity yet")}</p></div></div>
        <button class="secondary" data-revoke="${escape(a.id)}" type="button" aria-haspopup="dialog" aria-label="${tr("Revocar acceso de", "Revoke access for")} ${escape(a.name)}">${tr("Revocar", "Revoke")}</button>
      </div>
      <dl class="grants">
        <div class="granted-channels"><dt>${tr("Conexiones y permisos", "Connections and permissions")}</dt><dd>${grants.length ? `<ul>${grants.join("")}</ul>` : tr("Sin conexiones disponibles", "No connections available")}</dd></div>
        <div><dt>${tr("Vigencia", "Access period")}</dt><dd>${duration}</dd></div>
      </dl>
      ${a.provider === "openai" && grants.length > channels.length ? dotAlerts(a) : ""}
    </article>`;
    })
    .join("");
  const cards = list.querySelectorAll(".connected-agent");
  me.agents.forEach((agent, index) => {
    if (agent.numberIds.length && (agent.provider !== "openai" || agent.wake))
      manualWake(cards[index], agent);
  });
  for (const button of list.querySelectorAll("[data-revoke]")) {
    button.onclick = async () => {
      const agent = me.agents.find((v) => v.id === button.dataset.revoke);
      if (
        !(await confirmAction(
          tr("Revocar el acceso de ", "Revoke access for ") + agent.name + "?",
          tr(
            "El agente perderá el acceso a todos los canales y números que le compartiste. Seguirán conectados a Essoria.",
            "The agent will lose access to all the channels and numbers you shared with it. They’ll stay connected to Essoria.",
          ),
          tr("Revocar acceso", "Revoke access"),
        ))
      )
        return;
      button.disabled = true;
      try {
        await request("/api/app/agents/revoke", { id: agent.id });
        me.agents = me.agents.filter((a) => a.id !== agent.id);
        renderAgentPage();
        notice(tr("Acceso revocado.", "Access revoked."));
        content.querySelector("h1").tabIndex = -1;
        content.querySelector("h1").focus();
      } catch (e) {
        button.disabled = false;
        notice(e.message);
      }
    };
  }
}
function dotAlerts(agent) {
  const count = agent.events?.count ?? 0;
  if (count) {
    const last = agent.events.lastAccepted;
    return `<details class="dot-alerts"><summary>${tr("Avisos activos en Dot (", "Dot alerts on (")}${count})</summary><p>${last ? tr("Último aviso recibido por ChatGPT el ", "Last alert received by ChatGPT on ") + escape(date(last)) + "." : tr("Esperando el primer aviso.", "Waiting for the first alert.")} ${tr("Para pausar los avisos, pídeselo a tu Dot en el mismo chat.", "To pause alerts, ask your Dot in the same chat.")}</p></details>`;
  }
  return `<details class="dot-alerts"><summary>${tr("Activar avisos en Dot", "Enable Dot alerts")}</summary>
      <p>${tr("En el chat de tu Dot, pulsa", "In your Dot chat, select")} <strong>+</strong>${tr(", elige", ", choose")} <strong>Essoria</strong> ${tr("y envía este mensaje.", "and send this message.")}</p>
      <blockquote>${tr("Crea una tarea en ChatGPT Work con el evento de Essoria para mensajes entrantes de WhatsApp. Pregúntame qué número quiero vigilar y si quiero todos los mensajes, solo chats nuevos o solo ciertos contactos. Cuando llegue uno que coincida, avísame en este chat.", "Create a task in ChatGPT Work using the Essoria event for incoming WhatsApp messages. Ask me which number to monitor and whether to include all messages, new chats only or specific contacts. When a message matches, notify me in this chat.")}</blockquote>
      <button type="button" class="secondary" data-guide-copy>${tr("Copiar mensaje", "Copy message")}</button></details>`;
}
function manualWake(card, agent) {
  const saved = agent.wake;
  const panel = document.createElement("details");
  panel.className = "agent-wake";
  const summary = !saved
    ? tr("Activar avisos de WhatsApp", "Enable WhatsApp alerts")
    : saved.hasCursorKey === false
      ? tr("Completar avisos de Cursor", "Finish setting up Cursor alerts")
      : tr("Avisos de WhatsApp configurados", "WhatsApp alerts configured");
  panel.innerHTML = `<summary>${summary}</summary>
      <form class="wake-config">
        <label>${tr("Avisar por", "Notify me about")} <select name="mode">
          <option value="off">${tr("Desactivado", "Off")}</option><option value="all">${tr("Cada mensaje entrante", "Every incoming message")}</option>
          <option value="new">${tr("Primer mensaje de un chat", "First message in a chat")}</option><option value="contacts">${tr("Contactos específicos", "Specific contacts")}</option>
        </select></label>
        <label>${tr("Contactos con código de país, separados por comas", "Contacts with country codes, separated by commas")} <input name="contacts"></label>
        <label>${tr("URL del webhook", "Webhook URL")} <input name="url" type="url" autocomplete="off" spellcheck="false" placeholder="https://">
          <small>${tr("Pega el enlace que te dio tu agente o Cursor Automations.", "Paste the link from your agent or Cursor Automations.")}</small></label>
        <label>${tr("Clave del webhook de Cursor", "Cursor webhook key")} <input name="cursorKey" type="password" autocomplete="off" spellcheck="false">
          <small>${tr("En el disparador Webhook de Cursor, pulsa", "In Cursor’s Webhook trigger, select")} <b>Generate auth header</b> ${tr("y luego", "and then")} <b>Copy auth header</b>${tr(". Pega aquí la cabecera completa.", ". Paste the full header here.")}</small></label>
        <label>${tr("Firma del receptor (opcional)", "Receiver signature (optional)")} <input name="signingKey" type="password" autocomplete="off"></label>
        <label hidden><input type="checkbox" name="clearSignature"> ${tr("Quitar la firma guardada", "Remove saved signature")}</label>
        <p role="alert" hidden></p><button type="submit">${tr("Guardar avisos", "Save alerts")}</button>
      </form>`;
  card.append(panel);
  const form = panel.querySelector("form");
  const { mode, url, contacts, cursorKey, signingKey, clearSignature } =
    form.elements;
  mode.value = saved?.mode ?? "off";
  contacts.value = saved?.contacts.join(", ") ?? "";
  if (saved) url.placeholder = tr("Guardado en ", "Saved at ") + saved.host;
  function cursorDestination() {
    if (!url.value.trim()) return saved?.host === "api2.cursor.sh";
    try {
      return new URL(url.value).hostname === "api2.cursor.sh";
    } catch {
      return false;
    }
  }
  function showFields() {
    const active = mode.value !== "off";
    const cursor = cursorDestination();
    for (const [field, visible] of [
      [url, active],
      [contacts, active && mode.value === "contacts"],
      [cursorKey, active && cursor],
      [clearSignature, active && !cursor && saved?.hasSigningKey],
      [signingKey, active && !cursor && !clearSignature.checked],
    ]) {
      field.disabled = !visible;
      field.closest("label").hidden = !visible;
    }
    signingKey.placeholder =
      saved?.hasSigningKey && !url.value.trim()
        ? tr("Firma guardada", "Signature saved")
        : "";
    url.required = active && !saved;
    contacts.required = !contacts.disabled;
    cursorKey.required =
      active && cursor && (!saved?.hasCursorKey || !!url.value.trim());
    cursorKey.placeholder =
      saved?.hasCursorKey && !url.value.trim()
        ? tr("Clave guardada", "Key saved")
        : "";
  }
  mode.onchange = showFields;
  clearSignature.onchange = showFields;
  url.oninput = showFields;
  showFields();
  form.onsubmit = async (e) => {
    e.preventDefault();
    const button = form.querySelector("button"),
      error = form.querySelector('[role="alert"]');
    button.disabled = true;
    error.hidden = true;
    try {
      await request("/api/app/agents/wake", {
        id: agent.id,
        settings:
          mode.value === "off"
            ? null
            : {
                mode: mode.value,
                url: url.value.trim() || undefined,
                contacts:
                  mode.value === "contacts"
                    ? contacts.value
                        .split(",")
                        .map((n) => n.trim())
                        .filter(Boolean)
                    : [],
                cursorKey: cursorDestination()
                  ? cursorKey.value || undefined
                  : undefined,
                signingKey: cursorDestination()
                  ? undefined
                  : clearSignature.checked
                    ? ""
                    : signingKey.value || undefined,
              },
      });
      await load();
      notice(
        mode.value === "off"
          ? tr("Avisos desactivados.", "Alerts disabled.")
          : tr("Avisos guardados para ", "Alerts saved for ") +
              agent.name +
              ".",
      );
    } catch (err) {
      error.textContent = err.message;
      error.hidden = false;
    } finally {
      button.disabled = false;
    }
  };
}
async function goBilling(endpoint, body = {}) {
  if (billingBusy) return;
  billingBusy = true;
  const controls = [
    ...byId("facturacion").querySelectorAll("button:enabled,input:enabled"),
  ];
  controls.forEach((e) => (e.disabled = true));
  const status = byId("payment-feedback");
  try {
    status.textContent = tr("Abriendo Stripe…", "Opening Stripe…");
    const r = await request(endpoint, body),
      u = new URL(r.url);
    if (
      !["https://checkout.stripe.com", "https://billing.stripe.com"].includes(
        u.origin,
      ) ||
      u.username ||
      u.password
    )
      throw new Error(tr("URL de pago no válida.", "Invalid payment URL."));
    location.assign(u.href);
  } catch (e) {
    status.textContent = e.message;
    billingBusy = false;
    controls.forEach((el) => (el.disabled = false));
  }
}
async function tool(name, confirm) {
  const r = await request("/api/app/tools", {
    name,
    account: me.account.id,
    ...(confirm === undefined ? {} : { confirm }),
  });
  if (r.isError) throw new Error(uiMessage(r.content[0].text));
  return r;
}
function historyCount({ chats, messages }) {
  return (
    Number(chats).toLocaleString(tr("es-MX", "en-US")) +
    (chats === 1 ? " chat" : " chats") +
    " · " +
    Number(messages).toLocaleString(tr("es-MX", "en-US")) +
    (messages === 1 ? tr(" mensaje", " message") : tr(" mensajes", " messages"))
  );
}
function historyLabel(account) {
  const h = account.history;
  return h?.messages
    ? historyCount(h) +
        (h.oldest
          ? tr(" desde el ", " since ") +
            new Date(h.oldest * 1000).toLocaleDateString(tr("es-MX", "en-US"))
          : "") +
        " · " +
        syncText(h.status)
    : syncText(h?.status ?? account.syncStatus);
}
function syncText(state) {
  if (state === "syncing")
    return tr("Sincronizando mensajes", "Syncing messages");
  if (state === "available")
    return tr(
      "Historial disponible · Total sin confirmar",
      "History available · Total unconfirmed",
    );
  return state === "latest_batch_received"
    ? tr("Último lote recibido", "Latest batch received")
    : state === "partial"
      ? tr("Historial parcial", "Partial history")
      : tr("Aún no sincronizado", "Not synced yet");
}
function updateStatus(state) {
  const target = byId("phone-state");
  target.dataset.state = state;
  target.textContent = stateText(state);
}
async function refreshState() {
  me = await request("/api/app/me");
  if (byId("phone-state")) {
    const id = new URLSearchParams(location.search).get("instancia");
    const selected = me.numbers.find((n) => n.id === id);
    if (!selected) {
      stopQR();
      location.replace("/app/conexiones");
      return;
    }
    me.account = selected;
    updateStatus(selected.state);
    updateDetail(selected);
    byId("pair-phone").innerHTML =
      icon(selected.linked ? "refresh" : "qr") +
      "<span>" +
      pairButtonText(selected) +
      "</span>";
    byId("pair-phone").disabled =
      !me.billing.accessActive || !!selected.archived;
    byId("open-inbox").hidden = !me.billing.accessActive || !selected.linked;
    renderAlerts();
  }
}
function stopQR() {
  qrSequence++;
  clearInterval(qrTimer);
  qrTimer = null;
  clearTimeout(expiryTimer);
  qrController?.abort();
  qrController = null;
  currentQR = null;
  const area = byId("pairing-output"),
    img = byId("pairing-qr");
  if (area) area.hidden = true;
  if (byId("scan-instructions")) byId("scan-instructions").hidden = true;
  if (img) {
    img.hidden = true;
    img.removeAttribute("src");
  }
}
function startQR() {
  clearInterval(qrTimer);
  void pollQR();
  qrTimer = setInterval(() => void pollQR(), 2000);
}
async function pollQR() {
  if (
    !byId("pairing-output") ||
    byId("pairing-output").hidden ||
    navigator.onLine === false ||
    (qrController && !qrController.signal.aborted)
  )
    return;
  const seq = ++qrSequence;
  const started = performance.now();
  const controller = new AbortController();
  qrController = controller;
  try {
    const res = await fetch("/api/app/tools", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "whatsapp_pairing_get",
        account: me.account.id,
      }),
      cache: "no-store",
      signal: controller.signal,
    });
    if (res.status === 401) return expireSession();
    if (!res.ok)
      throw new Error(
        tr(
          "No se pudo consultar el QR. Intenta reanudar la conexión.",
          "Couldn’t load the QR code. Try resuming the connection.",
        ),
      );
    const r = await res.json();
    if (r.isError) throw new Error(uiMessage(r.content[0].text));
    if (seq !== qrSequence) return;
    const d = JSON.parse(r.content.find((c) => c.type === "text").text),
      img = r.content.find((c) => c.type === "image"),
      target = byId("pairing-qr");
    const remaining =
      typeof d.expiresInMs === "number"
        ? d.expiresInMs - (performance.now() - started)
        : d.expiresAt - Date.now();
    if (img && remaining > 0) {
      const identity = [d.generation, d.createdAt, d.expiresAt].join(":");
      if (currentQR !== identity) {
        currentQR = identity;
        byId("scan-title").textContent = tr(
          "Escanea el código",
          "Scan the code",
        );
        byId("scan-instructions").hidden = false;
        target.src = "data:image/png;base64," + img.data;
        target.hidden = false;
        clearTimeout(expiryTimer);
        expiryTimer = setTimeout(() => {
          if (
            currentQR !== identity ||
            byId("pairing-output")?.hidden !== false
          )
            return;
          target.hidden = true;
          byId("scan-instructions").hidden = true;
          target.removeAttribute("src");
          byId("pairing-state").textContent = tr(
            "El código venció. Esperando uno nuevo…",
            "Code expired. Waiting for a new one…",
          );
        }, remaining);
        byId("pairing-state").textContent = tr(
          "No compartas tu código QR.",
          "Don’t share your QR code.",
        );
        byId("pairing-output").scrollIntoView({ block: "nearest" });
      }
      updateStatus("qr");
    } else {
      clearTimeout(expiryTimer);
      byId("scan-instructions").hidden = true;
      target.hidden = true;
      target.removeAttribute("src");
      currentQR = null;
      const text = pairingStatusText(d.state, d.linked);
      if (byId("pairing-state").textContent !== text)
        byId("pairing-state").textContent = text;
      updateStatus(d.state || "connecting");
      if (
        [
          "open",
          "connection_rejected",
          "logged_out",
          "replaced",
          "identity_mismatch",
          "paused",
        ].includes(d.state)
      ) {
        byId("scan-title").textContent =
          d.state === "open"
            ? tr("Dispositivo vinculado", "Device linked")
            : stateText(d.state);
        clearInterval(qrTimer);
        qrTimer = null;
        await refreshState();
      }
    }
  } catch (e) {
    if (e.name === "AbortError" || seq !== qrSequence) return;
    const img = byId("pairing-qr");
    byId("scan-instructions").hidden = true;
    img.hidden = true;
    img.removeAttribute("src");
    currentQR = null;
    clearTimeout(expiryTimer);
    if (byId("pairing-state")) byId("pairing-state").textContent = e.message;
  } finally {
    if (qrController === controller) qrController = null;
  }
}
window.addEventListener("offline", () => {
  qrSequence++;
  qrController?.abort();
  clearTimeout(expiryTimer);
  if (byId("pairing-qr")) {
    byId("scan-instructions").hidden = true;
    byId("pairing-qr").hidden = true;
    byId("pairing-qr").removeAttribute("src");
    currentQR = null;
  }
  notice(
    tr(
      "Sin conexión. El estado mostrado puede estar desactualizado. No repetimos acciones automáticamente.",
      "Offline. The status shown may be out of date. We don’t automatically repeat actions.",
    ),
  );
});
window.addEventListener("online", () => {
  notice(
    tr(
      "Conexión de red recuperada. Consulta el estado antes de repetir una acción.",
      "Back online. Check the status before repeating any action.",
    ),
  );
  if (qrTimer) void pollQR();
});
document.addEventListener("visibilitychange", () => {
  if (!document.hidden && qrTimer) void pollQR();
});
window.addEventListener("pagehide", (event) => {
  stopQR();
  if (event.persisted) clearPrivateView();
});
window.addEventListener("pageshow", (event) => {
  if (event.persisted) {
    billingBusy = false;
    load().catch(showLoadError);
  }
});

load().catch(showLoadError);
