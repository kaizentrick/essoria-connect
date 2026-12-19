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
    if (!document.hidden && navigator.onLine)
      document.dispatchEvent(new Event("essoria:network"));
    throw new Error(
      "No se pudo conectar con Essoria. Comprueba tu conexión y vuelve a intentarlo.",
    );
  });
  const value = await res.json().catch(() => ({}));
  if (res.ok && (!value || Object.keys(value).length === 0))
    document.dispatchEvent(new Event("essoria:invalid-response"));
  if (!res.ok || !value || Object.keys(value).length === 0) {
    if (res.status === 401 && route.startsWith("/app")) {
      document.dispatchEvent(new CustomEvent("sessionexpired"));
    }
    throw new Error(value?.error || "No se pudo completar la operación.");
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
  if (section === "mensajes") return "/app/mensajes";
  if (section === "cuenta") return "/app/cuenta";
  const id = query.get("instancia");
  if (section === "conexiones" && /^[a-f0-9-]{36}$/i.test(id))
    return "/app/conexiones?instancia=" + encodeURIComponent(id);
  return "/app/conexiones";
}
const auth = byId("auth-form");
if (auth) {
  const mode = auth.dataset.mode,
    mail = auth.dataset.mail === "true",
    query = new URLSearchParams(location.search),
    pending = query.get("oauth"),
    submit = auth.querySelector("button[type=submit]"),
    google = byId("google-signin"),
    link = byId("email-signin"),
    fields = byId("signin-fields"),
    status = byId("form-status"),
    token = location.hash.slice(1);
  const to = pending
    ? "/oauth/choose?request=" + encodeURIComponent(pending)
    : returnPath(query);
  if (pending)
    auth
      .querySelectorAll(
        '.auth-links a[href="/registro"],.auth-links a[href="/entrar"]',
      )
      .forEach((a) => (a.search = new URLSearchParams({ oauth: pending })));
  const confirm = {
    confirmar: "register",
    restablecer: "reset",
    acceso: "login",
  }[mode];
  if (confirm && location.hash)
    history.replaceState(null, "", location.pathname);
  const busy = (on) => {
    for (const b of auth.querySelectorAll("button")) b.disabled = on;
  };
  const acknowledge = (title, detail) => {
    fields.hidden = true;
    const strong = document.createElement("strong");
    strong.textContent = title;
    status.replaceChildren(strong, document.createTextNode(detail));
    status.dataset.saved = "";
    status.focus();
  };
  const sendLink = async (purpose) => {
    const email = auth.elements.email;
    if (!email.reportValidity()) return;
    await request("/api/app/email/request", {
      email: email.value.trim(),
      purpose,
      to,
    });
    acknowledge(
      "Revisa tu correo.",
      (purpose === "register"
        ? "Te enviamos el siguiente paso a "
        : "Si tienes una cuenta, recibirás un enlace en ") +
        email.value.trim() +
        ". Vence en 15 minutos. Revisa también tu carpeta de spam.",
    );
  };
  const run = async (action) => {
    if (submit.disabled || fields.hidden) return;
    busy(true);
    notice("Un momento…");
    try {
      await action();
    } catch (error) {
      notice(error.message);
      status.focus();
    } finally {
      if (!fields.hidden) busy(false);
    }
  };
  if (confirm && !/^[\w-]{43}$/.test(token)) {
    fields.hidden = true;
    notice("Este enlace está incompleto. Solicita uno nuevo desde Essoria.");
  } else if (mode === "alta-google") {
    request("/api/app/google/pending")
      .then((v) => {
        byId("google-identity").textContent = "Google · " + v.email;
        busy(false);
      })
      .catch(() => {
        fields.hidden = true;
        notice("Tu sesión venció. Vuelve a entrar con Google.");
      });
  } else busy(false);
  if (query.has("google")) {
    const result = query.get("google");
    const messages = new Map([
      [
        "cancelado",
        "Cancelaste el acceso con Google. Puedes elegir otra forma de entrar.",
      ],
      [
        "vincular",
        "Tu correo ya tiene cuenta. Entra con tu contraseña o enlace de acceso y vincula Google en Mi cuenta.",
      ],
      [
        "correo",
        "Primero confirma tu correo. Después podrás vincular Google en Mi cuenta.",
      ],
    ]);
    notice(
      messages.get(result) ||
        "No pudimos confirmar tu cuenta de Google. Vuelve a intentarlo.",
    );
  }
  if (query.get("cambio") === "1")
    notice("Contraseña guardada. Inicia sesión con tu nueva contraseña.");
  google?.addEventListener("click", () =>
    run(async () => {
      const { url } = await request("/api/app/google/start", { to });
      location.assign(url);
    }),
  );
  link?.addEventListener("click", () => run(() => sendLink("login")));
  auth.onsubmit = (e) => {
    e.preventDefault();
    run(async () => {
      if (mode === "recuperar") return sendLink("reset");
      if (mode === "registro" && mail) return sendLink("register");
      const data = Object.fromEntries(new FormData(auth));
      if (auth.elements.acceptedTerms)
        data.acceptedTerms = auth.elements.acceptedTerms.checked;
      const endpoint = confirm
        ? "email/consume"
        : mode === "alta-google"
          ? "google/complete"
          : mode === "registro"
            ? "register"
            : "login";
      if (confirm) Object.assign(data, { purpose: confirm, token });
      const result = await request("/api/app/" + endpoint, data);
      location.replace(result.to || to);
    });
  };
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
