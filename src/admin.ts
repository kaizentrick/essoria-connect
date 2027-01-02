import { translator, pagePath, type Locale } from "./locale.js";
import { controls, themeHead } from "./theme.js";
import { brand, icon, logo } from "./home.js";

export function adminHtml(diagnostics = false, lang: Locale = "es") {
  const tr = translator(lang);
  return `<!doctype html>
<html lang="${lang}">
  <head>
    <meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
    <meta name="robots" content="noindex">
    <title>Dashboard · Essoria</title>
    <link rel="icon" href="${brand}/mark-light.svg">
    <link rel="stylesheet" href="/assets/essoria.css?v=4.7">
    <link rel="stylesheet" href="/admin.css?v=3.1">
    <link rel="stylesheet" href="/assets/operator-users.css?v=1.4">
    <link rel="stylesheet" href="/assets/operator-support.css?v=1.0">
    ${diagnostics ? '<script src="/assets/diagnostics.js?v=1.4" defer></script>' : ""}
    <script src="/admin.js?v=4.1" type="module"></script>
    ${themeHead}
  </head>
  <body>
    <main>
      <header>
        <a href="${pagePath("/", lang)}" aria-label="${tr("Essoria, inicio", "Essoria home")}">${logo()}</a>
        ${controls(lang, "/dashboard")}
        <button id="operator-exit" class="secondary" hidden>${icon("exit")}${tr("Cerrar sesión", "Sign out")}</button>
      </header>
      <h1>Dashboard</h1>
      <p id="notice" role="status" class="app-notice"></p>
      <form id="login" class="app-form block" method="post" hidden>
        <label>${tr("Clave de acceso", "Access key")}<input id="access-key" type="password" autocomplete="current-password" required></label>
        <button>${tr("Entrar", "Sign in")}</button>
        <a href="${pagePath("/entrar", lang)}">${tr("Iniciar sesión como cliente", "Sign in as a customer")}</a>
      </form>
      <section id="workspace" hidden>
        <nav id="operator-nav" aria-label="Dashboard" hidden>
          <button id="show-users" aria-controls="users" aria-pressed="true">${icon("user")}${tr("Usuarios", "Users")}</button>
          <button id="show-instances" aria-controls="instances" aria-pressed="false">${icon("grid")}${tr("Instancias", "Instances")}</button>
          <button id="show-support" aria-controls="support" aria-pressed="false">${icon("chat")}${tr("Soporte", "Support")}<span id="support-count" hidden></span></button>
        </nav>
        <section id="users" aria-labelledby="show-users" hidden>
          <dl id="user-totals" hidden>
            <div><dt>${tr("Registrados", "Registered users")}</dt><dd id="registered-count"></dd></div>
            <div><dt>${tr("Gratis o en prueba", "Free or trial")}</dt><dd id="trial-count"></dd></div>
            <div><dt>${tr("Con plan pagado", "Paid plan")}</dt><dd id="paid-count"></dd></div>
            <div><dt>${tr("Números vinculados", "Linked numbers")}</dt><dd id="linked-count"></dd></div>
          </dl>
          <div id="qr-availability" hidden>
            <div><strong id="qr-free"></strong><p id="qr-detail"></p></div>
            <progress id="qr-load" aria-label="${tr("Plazas QR ocupadas", "QR slots in use")}"></progress>
          </div>
          <p id="backup-status" role="status" hidden></p>
          <div class="user-actions">
            <label class="user-search">
              <svg class="icon" aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><circle cx="10" cy="10" r="7"/><path d="m15 15 6 6"/></svg>
              <input id="user-search" type="search" aria-label="${tr("Buscar por nombre, correo, teléfono o marca", "Search by name, email, phone or brand")}" placeholder="${tr("Nombre, correo, teléfono o ref=marca", "Name, email, phone or ref=brand")}" autocomplete="off" spellcheck="false">
            </label>
            <select id="user-filter" aria-label="${tr("Filtrar por acceso", "Filter by access")}">
              <option value="all">${tr("Todos los accesos", "All access levels")}</option>
              <option value="trial">${tr("Gratis o en prueba", "Free or trial")}</option>
              <option value="paid">${tr("Plan pagado", "Paid plan")}</option>
              <option value="owner">${tr("Propietario", "Owner")}</option>
              <option value="inactive">${tr("Sin acceso activo", "No active access")}</option>
            </select>
            <button id="refresh-users" class="secondary">
              <svg class="icon" aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M20 4v6h-6m6-1a8.5 8.5 0 1 0 0 6"/></svg>${tr("Actualizar", "Refresh")}
            </button>
          </div>
          <p id="users-status" role="status"></p>
          <div id="user-directory" hidden>
            <div class="directory-columns" aria-hidden="true">
              <span>${tr("Usuario", "User")}</span><span>${tr("Registro", "Signed up")}</span><span>Plan</span><span>${tr("Consumo", "Usage")}</span><span>WhatsApp</span>
            </div>
            <div id="user-rows"></div>
          </div>
          <div id="user-pages" hidden>
            <button class="secondary" id="previous-users">${tr("Anterior", "Previous")}</button>
            <span id="page-count"></span>
            <button class="secondary" id="next-users">${tr("Siguiente", "Next")}</button>
          </div>
        </section>
        <section id="instances" hidden>
          <form id="create" class="block" method="post">
            <label>${tr("Nombre de la instancia", "Instance name")}<input id="account-name" maxlength="64" required></label>
            <button>${tr("Crear instancia", "Create instance")}</button>
          </form>
          <div class="section-bar"><h2>${tr("Instancias", "Instances")}</h2><button id="refresh" class="secondary">${tr("Actualizar estados", "Refresh statuses")}</button></div>
          <section id="pairing" class="block" hidden>
            <h2 id="pairing-title"></h2>
            <p id="pairing-state" role="status"></p>
            <img id="qr" alt="${tr("Código QR de vinculación", "QR code to link a device")}" hidden>
            <p>${tr("WhatsApp → Dispositivos vinculados → Vincular un dispositivo", "WhatsApp → Linked devices → Link a device")}</p>
            <button id="close-pairing" class="secondary">${tr("Cerrar", "Close")}</button>
          </section>
          <div id="accounts"></div>
        </section>
        <section id="support" aria-labelledby="show-support" hidden>
          <div class="support-bar">
            <h2>${tr("Solicitudes de soporte", "Support requests")}</h2>
            <select id="support-filter" aria-label="${tr("Filtrar solicitudes", "Filter requests")}">
              <option value="all">${tr("Todas", "All")}</option>
              <option value="meta">${tr("Acceso temprano a Meta", "Early Meta access")}</option>
              <option value="open">${tr("Nuevas", "New")}</option>
              <option value="in_progress">${tr("En revisión", "Under review")}</option>
              <option value="resolved">${tr("Resueltas", "Resolved")}</option>
            </select>
            <button class="secondary" id="refresh-support">${tr("Actualizar", "Refresh")}</button>
          </div>
          <p id="support-status" role="status"></p>
          <div id="support-rows"></div>
          <div id="support-pages" hidden>
            <button class="secondary" id="previous-support">${tr("Anterior", "Previous")}</button>
            <span id="support-page"></span>
            <button class="secondary" id="next-support">${tr("Siguiente", "Next")}</button>
          </div>
          <template id="support-ticket">
            <details class="ticket">
              <summary><span><strong></strong><small></small></span><time></time><span class="user-badge"></span></summary>
              <div class="ticket-detail">
                <div class="ticket-actions">
                  <small></small>
                  <button class="secondary" data-status="in_progress">${tr("En revisión", "Under review")}</button>
                  <button class="secondary" data-status="resolved">${icon("check")}${tr("Resolver", "Resolve")}</button>
                  <button class="secondary" data-status="open">${tr("Reabrir", "Reopen")}</button>
                </div>
                <p class="ticket-message" dir="auto"></p>
                <div class="ticket-replies"></div>
                <p class="ticket-warning" hidden></p>
                <form autocomplete="off">
                  <label>${tr("Responder por correo", "Reply by email")}<textarea rows="3" maxlength="4000" required spellcheck="false"></textarea></label>
                  <button>${tr("Revisar respuesta", "Review reply")}</button>
                </form>
              </div>
            </details>
          </template>
          <dialog id="support-confirm" aria-labelledby="support-confirm-title">
            <h2 id="support-confirm-title">${tr("¿Enviar esta respuesta?", "Send this reply?")}</h2>
            <p>${tr("Se enviará por correo a", "This will be emailed to")} <strong id="support-to"></strong>.</p>
            <p>${tr("La dirección del formulario no está verificada. No compartas datos privados.", "The address on the form is unverified. Don’t share private data.")}</p>
            <p class="ticket-message" id="support-preview" dir="auto"></p>
            <div class="dialog-actions">
              <button id="support-edit" class="secondary" autofocus>${tr("Seguir editando", "Keep editing")}</button>
              <button id="support-send">${tr("Enviar respuesta", "Send reply")}</button>
            </div>
          </dialog>
        </section>
      </section>
      <footer>${tr("Essoria en tu servidor ·", "Essoria on your server ·")} <a href="${pagePath("/estado", lang)}">${tr("Estado del servicio", "Service status")}</a></footer>
    </main>
  </body>
</html>`;
}

export const adminCss = `
body{padding:0;background:var(--canvas,#f6f9f9)}
main{width:min(100% - 40px,1160px);padding:36px 0 48px}
main:has(#login:not([hidden])){max-width:480px}
header,.account-title{display:flex;align-items:center;justify-content:space-between;gap:16px;flex-wrap:wrap}
h1{font-size:clamp(1.9rem,5vw,2.35rem);margin:40px 0 24px}
.app-form.block{display:grid;gap:20px}
#login>a,footer a{color:var(--brand-ink);font-weight:550}
#login>a{text-align:center;font-size:.92rem}
#create{display:flex;align-items:flex-end;gap:18px;margin-bottom:28px}
#create label{flex:1;font-weight:550}
#create input{margin-top:6px}
.section-bar{margin-bottom:16px;gap:12px;align-items:center}
.account p,#pairing p{font-size:.94rem;margin-top:10px}
.account button,#pairing button{margin:18px 12px 0 0}
#qr{display:block;width:min(290px,100%);margin:20px auto}
footer{color:var(--body);font-size:.86rem;margin-top:28px}
@media(max-width:550px){
 #create{flex-direction:column;align-items:stretch}
 .brand{width:115px}
 header button{padding-inline:12px}
}
`;

export const adminJs = `
import { tr } from "/assets/language.js?v=1";
import { uiMessage } from "/assets/errors.js?v=1";
import { createUserDirectory } from "/assets/operator-users.js?v=1.9";
import { createSupportInbox } from "/assets/operator-support.js?v=1.3";
(() => {
  const sessionPath = "/api/operator/session";
  const tabKey = "essoriaDashboard";
  let auth = null,
    signingIn = null,
    allowed = new Set(),
    selected = null,
    timer = null,
    sequence = 0,
    expiry = 0,
    controller = null;
  const el = (id) => document.getElementById(id),
    notice = (text) => (el("notice").textContent = text);
  async function call(name, args = {}, signal) {
    const current = auth;
    if (!current) throw new Error(tr("Tu acceso terminó.", "Your access has ended."));
    const r = await fetch(current.Authorization ? "/api/tools/call" : "/api/operator/tools", {
      method: "POST",
      headers: { ...current, "Content-Type": "application/json" },
      redirect: "error",
      signal,
      body: JSON.stringify({ name, arguments: args }),
    });
    if (current === auth && (r.status === 401 || r.status === 403)) {
      unauthorized();
      throw new Error(el("notice").textContent);
    }
    if (!r.ok)
      throw new Error(
        tr("Acceso denegado o servicio no disponible (", "Access denied or service unavailable (") + r.status + ")",
      );
    const value = await r.json();
    if (current !== auth) throw new Error(tr("La sesión cambió.", "Session changed."));
    if (value.isError) throw new Error(uiMessage(value.content[0].text));
    return value;
  }
  function data(value) {
    return JSON.parse(value.content.find((c) => c.type === "text").text);
  }
  const states = {
    disconnected:tr("Sin vincular", "Not linked"),connecting:tr("Conectando", "Connecting"),open:tr("Conectado", "Connected"),qr:tr("Pendiente de escaneo", "Waiting for scan"),
    reconnecting:tr("Reconectando", "Reconnecting"),connection_rejected:tr("Conexión rechazada", "Connection rejected"),paused:tr("Pausado", "Paused"),logged_out:tr("Desvinculado", "Unlinked"),
    error:tr("Requiere atención", "Needs attention"),identity_mismatch:tr("Número diferente", "Different number"),replaced:tr("Conexión reemplazada", "Connection replaced")
  };
  function remember(section) {
    const tab = auth?.["X-Essoria-Dashboard"];
    const state = tab && section ? { tab, section } : null;
    try {
      if (state) sessionStorage.setItem(tabKey, JSON.stringify(state));
      else sessionStorage.removeItem(tabKey);
      if (history.state?.tab) history.replaceState(null, "");
    } catch {
      history.replaceState(state, "");
    }
  }
  function unauthorized() {
    remember();
    clearSession();
    notice(tr("Tu acceso terminó. Vuelve a ingresar con tu clave.", "Your access has ended. Sign in with your key again."));
  }
  const directory = createUserDirectory(states, unauthorized);
  const support = createSupportInbox(() => auth, unauthorized);
  function showSection(section) {
    if (!auth || (section !== "instances" && el("operator-nav").hidden)) return;
    if (!el("operator-nav").hidden) remember(section);
    notice("");
    for (const id of ["users", "instances", "support"]) {
      el(id).hidden = section !== id;
      el("show-" + id).setAttribute("aria-pressed", String(section === id));
    }
    if (section !== "instances") {
      stopPair();
      el("accounts").replaceChildren();
    }
    if (section === "users") void directory.load(auth);
    else directory.clear();
    if (section === "instances") void refresh().catch(e => notice(e.message));
    if (!el("operator-nav").hidden) support.load();
  }
  el("show-users").onclick = () => showSection("users");
  el("show-instances").onclick = () => showSection("instances");
  el("show-support").onclick = () => showSection("support");
  el("refresh-users").onclick = () => showSection("users");
  async function refresh() {
    const rows = data(await call("whatsapp_account_list")).accounts;
    if (!auth || el("instances").hidden) return;
    el("accounts").replaceChildren();
    if(!rows.length) el("accounts").textContent=tr("No hay instancias disponibles para esta clave.", "No instances are available for this key.");
    for (const a of rows) {
      const row = document.createElement("article");
      row.className = "account block";
      const heading = document.createElement("div");
      heading.className="account-title";
      const title = document.createElement("h3");
      title.textContent = a.label || a.name;
      const badge = document.createElement("span");
      badge.className="wa-status";
      badge.dataset.state=a.state;
      badge.textContent=states[a.state] || a.state;
      heading.append(title,badge);
      const state = document.createElement("p");
      state.textContent = [
        a.label ? a.name : "",
        a.selfJid && !["logged_out","identity_mismatch","qr"].includes(a.state)
          ? "+"+a.selfJid.split("@")[0].split(":")[0] : tr("Sin teléfono vinculado", "No phone linked"),
        ({latest_batch_received:tr("Último lote de historial recibido", "Latest history batch received"),syncing:tr("Sincronizando mensajes", "Syncing messages"),partial:tr("Historial parcial", "Partial history"),available:tr("Historial disponible · Total sin confirmar", "History available · Total unconfirmed")})[a.syncStatus] || tr("Historial sin sincronizar", "History not synced")
      ].filter(Boolean).join(" · ");
      row.append(heading, state);
      if (allowed.has("whatsapp_pairing_start")) {
        const pair = document.createElement("button");
        pair.textContent = a.state === "open" ? tr("Comprobar conexión", "Check connection") : tr("Vincular con QR", "Link with QR");
        pair.onclick = () => pairAccount(a);
        row.append(pair);
      }
      if (allowed.has("whatsapp_account_disconnect")) {
        const pause = document.createElement("button");
        pause.textContent = tr("Pausar", "Pause");
        pause.className="secondary";
        pause.onclick = async () => {
          try {
            if (selected?.id === a.id) stopPair();
            await call("whatsapp_account_disconnect", { account: a.id });
            await refresh();
          } catch (e) {
            notice(e.message);
          }
        };
        row.append(pause);
      }
      el("accounts").append(row);
    }
  }
  function stopPair() {
    sequence++;
    if (timer) clearInterval(timer);
    timer = null;
    expiry = 0;
    controller?.abort();
    controller = null;
    selected = null;
    el("pairing").hidden = true;
    el("qr").hidden = true;
    el("qr").removeAttribute("src");
  }
  async function pairAccount(account) {
    stopPair();
    selected = account;
    const seq = sequence;
    el("pairing").hidden = false;
    el("pairing-title").textContent = account.label || account.name;
    el("pairing-state").textContent=tr("Consultando la conexión…", "Checking connection…");
    el("pairing").scrollIntoView({block:"nearest"});
    notice("");
    try {
      await call("whatsapp_pairing_start", { account: account.id });
      if (seq !== sequence) return;
      await refresh();
      if (seq !== sequence) return;
      timer = setInterval(() => {
        if (expiry && performance.now() >= expiry) {
          el("qr").hidden = true;
          el("qr").removeAttribute("src");
        }
        void poll();
      }, 2000);
      await poll();
    } catch (e) {
      notice(e.message);
    }
  }
  async function poll() {
    if (!selected || controller) return;
    const local = selected,
      seq = sequence, started = performance.now();
    const request = new AbortController();
    controller = request;
    try {
      const result = await call("whatsapp_pairing_get", { account: local.id }, request.signal);
      const d = data(result);
      if (seq !== sequence || selected?.id !== local.id) return;
      const image = result.content.find((c) => c.type === "image");
      const remaining = typeof d.expiresInMs === "number"
        ? d.expiresInMs - (performance.now() - started) : d.expiresAt - Date.now();
      if (image && remaining > 0) {
        expiry = performance.now() + remaining;
        el("qr").src = "data:image/png;base64," + image.data;
        el("qr").hidden = false;
        el("pairing-state").textContent =
          tr("Escanea el código. Se renueva automáticamente.", "Scan the code. It refreshes automatically.");
      } else {
        el("qr").hidden = true;
        el("qr").removeAttribute("src");
        el("pairing-state").textContent = d.state === "connection_rejected"
          ? tr("WhatsApp rechazó la conexión (405). Comprueba si hay actualizaciones.", "WhatsApp rejected the connection (405). Check for updates.")
          : d.linked && (d.state === "connecting" || d.state === "reconnecting")
            ? tr("Reconectando el dispositivo vinculado.", "Reconnecting the linked device.") : states[d.state] || tr("Esperando el código QR…", "Waiting for the QR code…");
        if (["open", "connection_rejected", "logged_out", "replaced", "identity_mismatch", "paused"].includes(d.state)) {
          clearInterval(timer);
          await refresh();
        }
      }
    } catch (e) {
      if (e.name !== "AbortError" && seq === sequence) notice(e.message);
    } finally {
      if (controller === request) controller = null;
    }
  }
  const submitLogin = el("login").querySelector("button");
  async function signIn(key) {
    let saved = history.state;
    try { saved ??= JSON.parse(sessionStorage.getItem(tabKey)); } catch {}
    const restoring = key === undefined;
    if (restoring && !saved?.tab) {
      el("login").hidden = false;
      return;
    }
    if (restoring) {
      el("login").hidden = true;
      notice(tr("Recuperando sesión…", "Restoring session…"));
    }
    const request = new AbortController();
    signingIn = request;
    submitLogin.disabled = true;
    const headers = restoring
      ? { "X-Essoria-Dashboard": saved.tab }
      : { Authorization: "Bearer " + key };
    try {
      const r = await fetch(sessionPath, {
        method: restoring ? "GET" : "POST",
        headers, cache: "no-store", redirect: "error", signal: request.signal,
      });
      if (request.signal.aborted) return;
      if (r.status === 401 || r.status === 403) {
        if (restoring) return unauthorized();
        throw new Error(tr("La clave de acceso no es válida.", "Invalid access key."));
      }
      if (!r.ok) throw new Error();
      const access = await r.json();
      if (request.signal.aborted) return;
      auth = access.tab ? { "X-Essoria-Dashboard": access.tab } : headers;
      allowed = new Set(access.tools);
      el("operator-nav").hidden = access.operator !== true;
      el("workspace").hidden = false;
      el("operator-exit").hidden = false;
      el("login").hidden = true;
      el("create").hidden = !allowed.has("whatsapp_account_create");
      const section = restoring && ["instances", "support"].includes(saved.section)
        ? saved.section : "users";
      showSection(access.operator ? section : "instances");
    } catch (e) {
      if (request.signal.aborted) return;
      clearSession();
      notice(restoring ? tr("No pudimos recuperar la sesión. Recarga la página para reintentar.", "We couldn’t restore your session. Reload the page to try again.")
        : e.message || tr("No se pudo iniciar sesión. Vuelve a intentarlo.", "Couldn’t sign in. Please try again."));
    } finally {
      if (signingIn === request) {
        signingIn = null;
        submitLogin.disabled = false;
      }
    }
  }
  el("login").onsubmit = (e) => {
    e.preventDefault();
    if (submitLogin.disabled) return;
    remember();
    const key = el("access-key").value.trim();
    el("access-key").value = "";
    void signIn(key);
  };
  el("create").onsubmit = async (e) => {
    e.preventDefault();
    const submit=el("create").querySelector("button");
    if (submit.disabled) return;
    submit.disabled=true;
    try {
      await call("whatsapp_account_create", { name: el("account-name").value });
      el("account-name").value = "";
      await refresh();
    } catch (e) {
      notice(e.message);
    } finally { submit.disabled=false; }
  };
  function clearSession(){
    signingIn?.abort();
    auth = null;
    allowed.clear();
    directory.clear();
    support.clear();
    el("support").hidden = true;
    el("operator-nav").hidden = true;
    el("users").hidden = true;
    el("instances").hidden = true;
    stopPair();
    el("login").reset();
    el("create").reset();
    el("accounts").replaceChildren();
    el("pairing-title").textContent="";
    el("pairing-state").textContent="";
    el("workspace").hidden=true;
    el("operator-exit").hidden=true;
    el("login").hidden=false;
    notice("");
  }
  el("operator-exit").onclick = async () => {
    const headers = auth;
    remember();
    clearSession();
    if (!headers?.["X-Essoria-Dashboard"]) return;
    submitLogin.disabled = true;
    try {
      const r = await fetch(sessionPath, {
        method: "DELETE", headers, keepalive: true, redirect: "error",
      });
      if (!r.ok && r.status !== 401) throw new Error();
    } catch {
      notice(tr("No pudimos confirmar el cierre de sesión en el servidor.", "We couldn’t confirm sign-out on the server."));
    } finally { submitLogin.disabled = false; }
  };
  el("refresh").onclick=async()=>{
    el("refresh").disabled=true;
    try {await refresh();notice(tr("Estados actualizados.", "Statuses updated."))}
    catch(e){notice(e.message)}
    finally{el("refresh").disabled=false}
  };
  window.addEventListener("pagehide",clearSession);
  window.addEventListener("pageshow", (event) => {
    if (event.persisted) void signIn();
  });
  void signIn();
  el("close-pairing").onclick = stopPair;
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden && selected) void poll();
    if (!document.hidden && !el("operator-nav").hidden && el("support").hidden) support.load();
  });
})();
`;
