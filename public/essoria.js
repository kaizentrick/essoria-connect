export { byId, route, request, notice };
const byId = (id) => document.getElementById(id),
  route = document.body.dataset.route;
async function request(path, body) {
  const res = await fetch(path, {
    method: body === undefined ? "GET" : "POST",
    headers: body === undefined ? {} : { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
    cache: "no-store",
  }).catch(() => {
    throw new Error(
      "No se pudo conectar con Essoria. Comprueba tu conexión y vuelve a intentarlo.",
    );
  });
  const value = await res.json().catch(() => ({}));
  if (!res.ok || Object.keys(value).length === 0) {
    if (res.status === 401 && route.startsWith("/app")) {
      document.dispatchEvent(new CustomEvent("sessionexpired"));
    }
    throw new Error(value.error || "No se pudo completar la operación.");
  }
  return value;
}
function notice(text) {
  const e = byId("app-notice") || byId("form-status");
  if (e) e.textContent = text;
}
document.addEventListener("click", async (e) => {
  const button = e.target.closest?.("[data-guide-copy]");
  if (!button) return;
  try {
    await navigator.clipboard.writeText(
      button.previousElementSibling.textContent,
    );
    button.textContent = "Copiado";
  } catch {
    button.textContent = "Selecciona y copia el texto de arriba";
  }
});
if (route === "/agentes") {
  const openLinkedGuide = () => {
    const guide = document.getElementById(location.hash.slice(1));
    if (guide instanceof HTMLDetailsElement) guide.open = true;
  };
  openLinkedGuide();
  window.addEventListener("hashchange", openLinkedGuide);
}
// A private link can only resume a known Essoria screen after login.
export function returnPath(query) {
  const section = query.get("volver");
  if (section === "agentes") return "/app/agentes";
  if (section === "cuenta") return "/app/cuenta";
  const id = query.get("instancia");
  if (section === "conexiones" && /^[a-f0-9-]{36}$/i.test(id))
    return "/app/conexiones?instancia=" + encodeURIComponent(id);
  return "/app/conexiones";
}
const auth = byId("auth-form");
if (auth) {
  auth.querySelector("button[type=submit]").disabled = false;
  const pending = new URLSearchParams(location.search).get("oauth");
  if (pending)
    document
      .querySelectorAll(
        '.auth-links a[href="/registro"],.auth-links a[href="/entrar"]',
      )
      .forEach((a) => (a.search = new URLSearchParams({ oauth: pending })));
  auth.addEventListener("submit", async (e) => {
    e.preventDefault();
    const button = auth.querySelector("button[type=submit]");
    button.disabled = true;
    notice("Procesando…");
    try {
      const v = Object.fromEntries(new FormData(auth));
      if (auth.dataset.mode === "registro")
        v.acceptedTerms = auth.elements.acceptedTerms.checked;
      await request(
        "/api/app/" + (auth.dataset.mode === "registro" ? "register" : "login"),
        v,
      );
      const pending = new URLSearchParams(location.search).get("oauth");
      location.assign(
        pending
          ? "/oauth/choose?request=" + encodeURIComponent(pending)
          : returnPath(new URLSearchParams(location.search)),
      );
    } catch (error) {
      notice(error.message);
    } finally {
      button.disabled = false;
    }
  });
  if (auth.dataset.mode === "registro")
    request("/api/app/config")
      .then((c) => {
        if (!c.signupOpen) {
          auth.querySelector("button[type=submit]").disabled = true;
          notice(
            "El registro está cerrado mientras preparamos el servicio. Puedes consultar disponibilidad en Contacto.",
          );
        }
      })
      .catch(() =>
        notice("No se pudo comprobar el registro. Intenta de nuevo."),
      );
}
const contact = byId("contact-form");
if (contact) {
  const b = contact.querySelector("button");
  const status = byId("form-status");
  b.disabled = false;
  contact.onsubmit = async (e) => {
    e.preventDefault();
    if (b.disabled) return;
    b.disabled = true;
    notice("Enviando…");
    try {
      const v = Object.fromEntries(new FormData(contact));
      v.consent = contact.elements.consent.checked;
      const r = await request("/api/app/contact", v);
      const title = document.createElement("strong");
      title.textContent =
        contact.dataset.purpose === "access"
          ? "Recibimos tu solicitud de acceso."
          : "Recibimos tu consulta.";
      status.replaceChildren(
        title,
        document.createElement("br"),
        "El equipo la revisará. Conserva esta referencia.",
        document.createElement("br"),
        r.id,
      );
      status.dataset.saved = "";
      contact.reset();
      for (const field of contact.querySelectorAll(
        "label, input, textarea, small, button",
      ))
        field.hidden = true;
      status.focus();
    } catch (error) {
      notice(error.message);
      b.disabled = false;
    }
  };
}
if (route === "/estado")
  fetch("/health", { cache: "no-store" })
    .then((r) => {
      if (!r.ok) throw new Error();
      return r.json();
    })
    .then(
      (r) =>
        (byId("service-state").textContent =
          "El servicio web y su almacenamiento responden. Versión " +
          r.version +
          "."),
    )
    .catch(
      () =>
        (byId("service-state").textContent =
          "No se pudo comprobar la disponibilidad. Intenta más tarde o contacta al equipo."),
    );
const motionFrame = byId("connection-motion"),
  motionButton = byId("motion-play");
if (motionFrame && motionButton) {
  motionFrame.parentElement.hidden = false;
  const mobile = matchMedia("(max-width:650px)");
  const reduced = matchMedia("(prefers-reduced-motion: reduce)");
  const caption = byId("motion-state");
  let state = "loading";
  const send = (action) =>
    motionFrame.contentWindow?.postMessage(
      { type: "essoria-motion", action },
      location.origin,
    );
  function display(next) {
    state = next;
    motionButton.disabled = next === "static" || next === "loading";
    motionButton.textContent = {
      loading: "Cargando…",
      static: "Movimiento reducido",
      ready: "Reproducir recorrido",
      playing: "Pausar recorrido",
      paused: "Continuar recorrido",
      complete: "Repetir recorrido",
    }[next];
    caption.textContent =
      next === "static"
        ? "Vista estática según tu preferencia de movimiento."
        : "Demostración · 8 segundos";
  }
  function play() {
    if (reduced.matches || state === "loading") return;
    send(state === "paused" ? "resume" : "play");
    display("playing");
  }
  const observer =
    "IntersectionObserver" in window &&
    new IntersectionObserver(
      ([entry]) => {
        if (entry.isIntersecting && state === "ready") play();
      },
      { threshold: 0.48 },
    );
  function setMotion() {
    if (observer) observer.disconnect();
    if (reduced.matches) {
      send("static");
      display("static");
    } else {
      display("ready");
      if (observer) observer.observe(motionFrame);
    }
  }
  function loadMotion() {
    if (observer) observer.disconnect();
    display("loading");
    motionFrame.src = mobile.matches
      ? "/assets/motion/mobile/index.html?v=2.1"
      : "/assets/motion/index.html?v=2.1";
  }
  motionFrame.addEventListener("load", setMotion);
  motionButton.addEventListener("click", () => {
    if (state === "playing") {
      send("pause");
      display("paused");
    } else play();
  });
  window.addEventListener("message", (e) => {
    if (
      state === "playing" &&
      e.origin === location.origin &&
      e.source === motionFrame.contentWindow &&
      e.data?.type === "essoria-motion" &&
      e.data.state === "complete"
    )
      display("complete");
  });
  mobile.addEventListener("change", loadMotion);
  reduced.addEventListener("change", setMotion);
  loadMotion();
}
