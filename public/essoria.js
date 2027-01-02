import { tr } from "./language.js?v=1";
import { uiMessage } from "./errors.js?v=1";
export { byId, route, request, notice };
const byId = (id) => document.getElementById(id),
  route = document.body.dataset.route;
async function request(path, body, signal, previous) {
  const same = body === undefined && previous?.path === path && previous.value;
  const tag = same && previous.etag;
  const res = await fetch(path, {
    method: body === undefined ? "GET" : "POST",
    headers: tag
      ? { "Cache-Control": "no-store", "If-None-Match": tag }
      : body === undefined
        ? {}
        : { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
    cache: "no-store",
    signal,
  }).catch((error) => {
    if (error.name === "AbortError") throw error;
    if (!document.hidden && navigator.onLine)
      document.dispatchEvent(new Event("essoria:network"));
    throw new Error(
      tr(
        "No se pudo conectar con Essoria. Comprueba tu conexión y vuelve a intentarlo.",
        "Couldn’t connect to Essoria. Check your internet connection and try again.",
      ),
    );
  });
  if (tag && res.status === 304) return previous;
  const value = await res.json().catch((error) => {
    if (error.name === "AbortError") throw error;
    return {};
  });
  if (res.ok && (!value || Object.keys(value).length === 0))
    document.dispatchEvent(new Event("essoria:invalid-response"));
  if (!res.ok || !value || Object.keys(value).length === 0) {
    if (res.status === 401 && route.startsWith("/app")) {
      document.dispatchEvent(new CustomEvent("sessionexpired"));
    }
    throw new Error(
      uiMessage(value?.error) ||
        tr(
          "No se pudo completar la operación.",
          "Couldn’t complete this action.",
        ),
    );
  }
  // Only inbox polls opt in with null for the first page or the prior result.
  if (body === undefined && previous !== undefined) {
    const etag = res.headers.get("etag");
    if (
      same &&
      previous.etag === etag &&
      JSON.stringify(previous.value) === JSON.stringify(value)
    )
      return previous;
    return { path, etag, value };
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
    button.textContent = tr("Copiado", "Copied");
  } catch {
    button.textContent = tr(
      "Selecciona y copia el texto de arriba",
      "Select and copy the text above",
    );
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
  if (section === "canales") return "/app/canales";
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
    ref = auth.elements.ref?.value,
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
  if (pending) {
    for (const a of auth.querySelectorAll(".auth-links a")) {
      if (
        a.origin !== location.origin ||
        !["/registro", "/entrar", "/en/sign-up", "/en/sign-in"].includes(
          a.pathname,
        )
      )
        continue;
      const params = new URLSearchParams(a.search);
      params.set("oauth", pending);
      a.search = params;
    }
  }
  const confirm = {
    confirmar: "register",
    restablecer: "reset",
    acceso: "login",
  }[mode];
  if (confirm && location.hash) {
    history.replaceState(null, "", location.pathname);
    // Keep the one-time link in memory, never in a rendered href or query.
    if (/^[\w-]{43}$/.test(token))
      document
        .querySelector("[data-language]")
        ?.addEventListener("click", (event) => {
          event.preventDefault();
          location.replace(event.currentTarget.href + "#" + token);
        });
  }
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
      ref,
      to,
    });
    acknowledge(
      tr("Revisa tu correo.", "Check your inbox."),
      (purpose === "register"
        ? tr("Te enviamos el siguiente paso a ", "We sent the next step to ")
        : tr(
            "Si tienes una cuenta, recibirás un enlace en ",
            "If you have an account, you’ll get a link at ",
          )) +
        email.value.trim() +
        tr(
          ". Vence en 15 minutos. Revisa también tu carpeta de spam.",
          ". It expires in 15 minutes. Check your spam folder too.",
        ),
    );
  };
  const run = async (action) => {
    if (submit.disabled || fields.hidden) return;
    busy(true);
    notice(tr("Un momento…", "One moment…"));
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
    notice(
      tr(
        "Este enlace está incompleto. Solicita uno nuevo desde Essoria.",
        "This link is incomplete. Request a new one from Essoria.",
      ),
    );
  } else if (mode === "alta-google") {
    request("/api/app/google/pending")
      .then((v) => {
        byId("google-identity").textContent =
          "Google · " +
          v.email +
          " · " +
          (v.credits
            ? v.credits.toLocaleString(tr("es-MX", "en-US")) +
              tr(" créditos de invitación", " invitation credits")
            : v.trialDays
              ? v.trialDays + tr(" días de prueba", " days free")
              : tr("Plan gratis mensual", "Free monthly plan"));
        busy(false);
      })
      .catch(() => {
        fields.hidden = true;
        notice(
          tr(
            "Tu sesión venció. Vuelve a entrar con Google.",
            "Your session expired. Sign in with Google again.",
          ),
        );
      });
  } else busy(false);
  if (query.has("google")) {
    const result = query.get("google");
    const messages = new Map([
      [
        "cancelado",
        tr(
          "Cancelaste el acceso con Google. Puedes elegir otra forma de entrar.",
          "You canceled Google sign-in. You can choose another way to sign in.",
        ),
      ],
      [
        "vincular",
        tr(
          "Tu correo ya tiene cuenta. Entra con tu contraseña o enlace de acceso y vincula Google en Mi cuenta.",
          "There’s already an account with this email. Sign in with your password or an email link, then link Google in My account.",
        ),
      ],
      [
        "correo",
        tr(
          "Primero confirma tu correo. Después podrás vincular Google en Mi cuenta.",
          "Confirm your email first. Then you can link Google in My account.",
        ),
      ],
    ]);
    notice(
      messages.get(result) ||
        tr(
          "No pudimos confirmar tu cuenta de Google. Vuelve a intentarlo.",
          "We couldn’t verify your Google account. Please try again.",
        ),
    );
  }
  if (query.get("cambio") === "1")
    notice(
      tr(
        "Contraseña guardada. Inicia sesión con tu nueva contraseña.",
        "Password saved. Sign in with your new password.",
      ),
    );
  google?.addEventListener("click", () =>
    run(async () => {
      const { url } = await request("/api/app/google/start", {
        to,
        ref: ref ?? auth.dataset.ref,
      });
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
    notice(tr("Enviando…", "Sending…"));
    try {
      const v = Object.fromEntries(new FormData(contact));
      v.consent = contact.elements.consent.checked;
      const r = await request("/api/app/contact", v);
      const title = document.createElement("strong");
      title.textContent =
        contact.dataset.purpose === "access"
          ? tr(
              "Recibimos tu solicitud de acceso.",
              "We received your access request.",
            )
          : tr("Recibimos tu consulta.", "We received your message.");
      status.replaceChildren(
        title,
        document.createElement("br"),
        tr(
          "El equipo la revisará. Conserva esta referencia.",
          "Our team will review it. Save this reference number.",
        ),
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
          tr(
            "El servicio web y su almacenamiento responden. Versión ",
            "The website and storage are responding. Version ",
          ) +
          r.version +
          "."),
    )
    .catch(
      () =>
        (byId("service-state").textContent = tr(
          "No se pudo comprobar la disponibilidad. Intenta más tarde o contacta al equipo.",
          "We couldn’t check availability. Try again later or contact our team.",
        )),
    );
