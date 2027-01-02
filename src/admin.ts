import { themeButton, themeHead } from "./theme.js";
import { brand, icon, logo } from "./home.js";

export const adminHtml = (diagnostics = false) => `<!doctype html>
<html lang="es">
  <head>
    <meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
    <meta name="robots" content="noindex">
    <title>Dashboard · Essoria</title>
    <link rel="icon" href="${brand}/mark-light.svg">
    <link rel="stylesheet" href="/assets/essoria.css?v=4.7">
    <link rel="stylesheet" href="/admin.css?v=3.1">
    <link rel="stylesheet" href="/assets/operator-users.css?v=1.4">
    <link rel="stylesheet" href="/assets/operator-support.css?v=1.0">
    ${diagnostics ? '<script src="/assets/diagnostics.js?v=1.2" defer></script>' : ""}
    <script src="/admin.js?v=4.1" type="module"></script>
    ${themeHead}
  </head>
  <body>
    <main>
      <header>
        <a href="/" aria-label="Essoria, inicio">${logo()}</a>
        ${themeButton}
        <button id="operator-exit" class="secondary" hidden>${icon("exit")}Cerrar sesión</button>
      </header>
      <h1>Dashboard</h1>
      <p id="notice" role="status" class="app-notice"></p>
      <form id="login" class="app-form block" method="post" hidden>
        <label>Clave de acceso<input id="access-key" type="password" autocomplete="current-password" required></label>
        <button>Entrar</button>
        <a href="/entrar">Iniciar sesión como cliente</a>
      </form>
      <section id="workspace" hidden>
        <nav id="operator-nav" aria-label="Dashboard" hidden>
          <button id="show-users" aria-controls="users" aria-pressed="true">${icon("user")}Usuarios</button>
          <button id="show-instances" aria-controls="instances" aria-pressed="false">${icon("grid")}Instancias</button>
          <button id="show-support" aria-controls="support" aria-pressed="false">${icon("chat")}Soporte<span id="support-count" hidden></span></button>
        </nav>
        <section id="users" aria-labelledby="show-users" hidden>
          <dl id="user-totals" hidden>
            <div><dt>Registrados</dt><dd id="registered-count"></dd></div>
            <div><dt>Gratis o en prueba</dt><dd id="trial-count"></dd></div>
            <div><dt>Con plan pagado</dt><dd id="paid-count"></dd></div>
            <div><dt>Números vinculados</dt><dd id="linked-count"></dd></div>
          </dl>
          <div id="qr-availability" hidden>
            <div><strong id="qr-free"></strong><p id="qr-detail"></p></div>
            <progress id="qr-load" aria-label="Plazas QR ocupadas"></progress>
          </div>
          <p id="backup-status" role="status" hidden></p>
          <div class="user-actions">
            <label class="user-search">
              <svg class="icon" aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><circle cx="10" cy="10" r="7"/><path d="m15 15 6 6"/></svg>
              <input id="user-search" type="search" aria-label="Buscar por nombre, correo, teléfono o marca" placeholder="Nombre, correo, teléfono o ref=marca" autocomplete="off" spellcheck="false">
            </label>
            <select id="user-filter" aria-label="Filtrar por acceso">
              <option value="all">Todos los accesos</option>
              <option value="trial">Gratis o en prueba</option>
              <option value="paid">Plan pagado</option>
              <option value="owner">Propietario</option>
              <option value="inactive">Sin acceso activo</option>
            </select>
            <button id="refresh-users" class="secondary">
              <svg class="icon" aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M20 4v6h-6m6-1a8.5 8.5 0 1 0 0 6"/></svg>Actualizar
            </button>
          </div>
          <p id="users-status" role="status"></p>
          <div id="user-directory" hidden>
            <div class="directory-columns" aria-hidden="true">
              <span>Usuario</span><span>Registro</span><span>Plan</span><span>Consumo</span><span>WhatsApp</span>
            </div>
            <div id="user-rows"></div>
          </div>
          <div id="user-pages" hidden>
            <button class="secondary" id="previous-users">Anterior</button>
            <span id="page-count"></span>
            <button class="secondary" id="next-users">Siguiente</button>
          </div>
        </section>
        <section id="instances" hidden>
          <form id="create" class="block" method="post">
            <label>Nombre de la instancia<input id="account-name" maxlength="64" required></label>
            <button>Crear instancia</button>
          </form>
          <div class="section-bar"><h2>Instancias</h2><button id="refresh" class="secondary">Actualizar estados</button></div>
          <section id="pairing" class="block" hidden>
            <h2 id="pairing-title"></h2>
            <p id="pairing-state" role="status"></p>
            <img id="qr" alt="Código QR de vinculación" hidden>
            <p>WhatsApp → Dispositivos vinculados → Vincular un dispositivo</p>
            <button id="close-pairing" class="secondary">Cerrar</button>
          </section>
          <div id="accounts"></div>
        </section>
        <section id="support" aria-labelledby="show-support" hidden>
          <div class="support-bar">
            <h2>Solicitudes de soporte</h2>
            <select id="support-filter" aria-label="Filtrar solicitudes">
              <option value="all">Todas</option>
              <option value="meta">Acceso temprano a Meta</option>
              <option value="open">Nuevas</option>
              <option value="in_progress">En revisión</option>
              <option value="resolved">Resueltas</option>
            </select>
            <button class="secondary" id="refresh-support">Actualizar</button>
          </div>
          <p id="support-status" role="status"></p>
          <div id="support-rows"></div>
          <div id="support-pages" hidden>
            <button class="secondary" id="previous-support">Anterior</button>
            <span id="support-page"></span>
            <button class="secondary" id="next-support">Siguiente</button>
          </div>
          <template id="support-ticket">
            <details class="ticket">
              <summary><span><strong></strong><small></small></span><time></time><span class="user-badge"></span></summary>
              <div class="ticket-detail">
                <div class="ticket-actions">
                  <small></small>
                  <button class="secondary" data-status="in_progress">En revisión</button>
                  <button class="secondary" data-status="resolved">${icon("check")}Resolver</button>
                  <button class="secondary" data-status="open">Reabrir</button>
                </div>
                <p class="ticket-message" dir="auto"></p>
                <div class="ticket-replies"></div>
                <p class="ticket-warning" hidden></p>
                <form autocomplete="off">
                  <label>Responder por correo<textarea rows="3" maxlength="4000" required spellcheck="false"></textarea></label>
                  <button>Revisar respuesta</button>
                </form>
              </div>
            </details>
          </template>
          <dialog id="support-confirm" aria-labelledby="support-confirm-title">
            <h2 id="support-confirm-title">¿Enviar esta respuesta?</h2>
            <p>Se enviará por correo a <strong id="support-to"></strong>.</p>
            <p>La dirección del formulario no está verificada. No compartas datos privados.</p>
            <p class="ticket-message" id="support-preview" dir="auto"></p>
            <div class="dialog-actions">
              <button id="support-edit" class="secondary" autofocus>Seguir editando</button>
              <button id="support-send">Enviar respuesta</button>
            </div>
          </dialog>
        </section>
      </section>
      <footer>Essoria en tu servidor · <a href="/estado">Estado del servicio</a></footer>
    </main>
  </body>
</html>`;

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
import { createUserDirectory } from "/assets/operator-users.js?v=1.9";
import { createSupportInbox } from "/assets/operator-support.js?v=1.2";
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
    if (!current) throw new Error("Tu acceso terminó.");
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
        "Acceso denegado o servicio no disponible (" + r.status + ")",
      );
    const value = await r.json();
    if (current !== auth) throw new Error("La sesión cambió.");
    if (value.isError) throw new Error(value.content[0].text);
    return value;
  }
  function data(value) {
    return JSON.parse(value.content.find((c) => c.type === "text").text);
  }
  const states = {
    disconnected:"Sin vincular",connecting:"Conectando",open:"Conectado",qr:"Pendiente de escaneo",
    reconnecting:"Reconectando",connection_rejected:"Conexión rechazada",paused:"Pausado",logged_out:"Desvinculado",
    error:"Requiere atención",identity_mismatch:"Número diferente",replaced:"Conexión reemplazada"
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
    notice("Tu acceso terminó. Vuelve a ingresar con tu clave.");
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
    if(!rows.length) el("accounts").textContent="No hay instancias disponibles para esta clave.";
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
          ? "+"+a.selfJid.split("@")[0].split(":")[0] : "Sin teléfono vinculado",
        ({latest_batch_received:"Último lote de historial recibido",syncing:"Sincronizando mensajes",partial:"Historial parcial",available:"Historial disponible · Total sin confirmar"})[a.syncStatus] || "Historial sin sincronizar"
      ].filter(Boolean).join(" · ");
      row.append(heading, state);
      if (allowed.has("whatsapp_pairing_start")) {
        const pair = document.createElement("button");
        pair.textContent = a.state === "open" ? "Comprobar conexión" : "Vincular con QR";
        pair.onclick = () => pairAccount(a);
        row.append(pair);
      }
      if (allowed.has("whatsapp_account_disconnect")) {
        const pause = document.createElement("button");
        pause.textContent = "Pausar";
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
    el("pairing-state").textContent="Consultando la conexión…";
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
          "Escanea el código. Se renueva automáticamente.";
      } else {
        el("qr").hidden = true;
        el("qr").removeAttribute("src");
        el("pairing-state").textContent = d.state === "connection_rejected"
          ? "WhatsApp rechazó la conexión (405). Comprueba si hay actualizaciones."
          : d.linked && (d.state === "connecting" || d.state === "reconnecting")
            ? "Reconectando el dispositivo vinculado." : states[d.state] || "Esperando el código QR…";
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
      notice("Recuperando sesión…");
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
        throw new Error("La clave de acceso no es válida.");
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
      notice(restoring ? "No pudimos recuperar la sesión. Recarga la página para reintentar."
        : e.message || "No se pudo iniciar sesión. Vuelve a intentarlo.");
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
      notice("No pudimos confirmar el cierre de sesión en el servidor.");
    } finally { submitLogin.disabled = false; }
  };
  el("refresh").onclick=async()=>{
    el("refresh").disabled=true;
    try {await refresh();notice("Estados actualizados.")}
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
