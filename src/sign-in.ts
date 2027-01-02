import { setupCopy } from "./setup-mail.js";
import { art, icon, welcomeOffer, type Availability } from "./home.js";
import {
  isTrialPartner,
  monthlyFree,
  trialDays,
  welcomeAmount,
} from "./plan.js";

export const signInPages = {
  entrar: ["Inicia sesión.", "", "Entrar"],
  registro: [
    "Crea tu cuenta.",
    `${trialDays()} días sin tarjeta`,
    "Crear mi cuenta",
  ],
  recuperar: [
    "Recupera tu acceso.",
    "Te enviaremos un enlace para crear una nueva contraseña.",
    "Enviar enlace",
  ],
  acceso: ["Confirma tu acceso.", "", "Entrar a Essoria"],
  confirmar: ["Completa tu perfil.", "", "Crear mi cuenta"],
  restablecer: [
    "Nueva contraseña.",
    "Se cerrarán tus otras sesiones.",
    "Guardar contraseña",
  ],
  "alta-google": ["Completa tu perfil.", "", "Crear mi cuenta"],
} as const;
export type LoginPage = keyof typeof signInPages;
export const isSignIn = (path: string) =>
  Object.hasOwn(signInPages, path.slice(1));
const nameField =
  '<label for="name">Tu nombre o negocio</label><input id="name" name="name" autocomplete="organization" minlength="2" maxlength="80" required>';
const terms =
  '<label class="check-row"><input type="checkbox" name="acceptedTerms" required><span>Acepto los <a href="/terminos" target="_blank" rel="noopener">términos</a> y la <a href="/privacidad" target="_blank" rel="noopener">política de privacidad</a> de Essoria.</span></label>';
const google = `<button type="button" id="google-signin" disabled><span aria-hidden="true"><img src="/assets/platforms/google-signin.png" width="40" height="40" alt=""></span>Continuar con Google</button>
<div class="signin-divider">o con tu correo</div>`;

export function signInBody(mode: LoginPage, state: Availability) {
  const [title, info, submit] = signInPages[mode];
  const register = mode === "registro",
    login = mode === "entrar",
    recovery = mode === "recuperar";
  const enroll =
    (register && !state.mail) || mode === "confirmar" || mode === "alta-google";
  const needsPassword =
    login || mode === "restablecer" || (enroll && mode !== "alta-google");
  const email = register || login || recovery;
  const action = register && state.mail ? "Continuar con correo" : submit;
  const full = (enroll || register) && state.qrAvailable?.() === false;
  const ref = isTrialPartner(state.trialRef, state)
    ? state.trialRef
    : undefined;
  const duration = ref ? ` de ${trialDays(ref)} días` : "";
  const inviter =
    ref === "kaizentrick"
      ? "KaizenTrick"
      : ref?.startsWith("essoria-")
        ? "Essoria"
        : ref;
  const gift = register && welcomeOffer(state);
  const intro =
    state.messagePricing && (register || enroll)
      ? (full ? "Por ahora no hay plazas QR libres. " : "") +
        (register ? `${monthlyFree} envíos gratis cada mes. Sin tarjeta.` : "")
      : full
        ? `Ahora mismo no hay plazas QR libres. La prueba${duration} empieza al crear tu cuenta.`
        : register && ref
          ? `${inviter} · ${trialDays(ref)} días sin tarjeta`
          : info;
  return `<div class="auth-layout sign-in${gift ? " invite" : ""}"><div>
    ${
      gift
        ? `${art}
      <h1><span>${welcomeAmount}</span> créditos gratis</h1>
      <p class="lead">Un crédito por mensaje enviado.<br>Leer y recibir mensajes es gratis.</p>
      <div class="invite-terms">${icon("check")}Sin caducidad <span>·</span> Sin tarjeta</div>
      ${full ? '<p class="lead">Por ahora no hay plazas QR libres.</p>' : ""}`
        : `<h1>${title}</h1>${intro ? `<p class="lead">${intro}</p>` : ""}`
    }
    ${full ? '<a href="/contacto">Consultar disponibilidad</a>' : ""}
    ${recovery || mode === "acceso" || mode === "restablecer" || mode === "confirmar" ? `<p class="access-note">${icon("time")} Enlace de un solo uso · 15 min</p>` : ""}
    </div>
    <form action="" method="post" id="auth-form" class="account-form" data-mode="${mode}" data-mail="${!!state.mail}"${login && ref ? ` data-ref="${ref}"` : ""}>
      <div id="signin-fields">
        ${gift ? "<h2>Crea tu cuenta</h2>" : ""}
        ${register && ref ? `<input type="hidden" name="ref" value="${ref}">` : ""}
        ${(login || register) && state.google ? google : ""}
        ${mode === "alta-google" ? '<p class="google-identity" id="google-identity">Comprobando tu cuenta…</p>' : ""}
        ${enroll ? nameField : ""}
        ${email ? '<label for="email">Correo</label><input id="email" name="email" placeholder="tu@empresa.com" type="email" autocomplete="email" required maxlength="200">' : ""}
        ${needsPassword ? `<label for="password">${login ? "Contraseña" : "Nueva contraseña"}</label><input id="password" name="password" type="password" autocomplete="${login ? "current-password" : "new-password"}" required minlength="8" maxlength="200"${login ? "" : ' aria-describedby="password-help"'}>${login ? (state.mail ? '<a class="forgot-password" href="/recuperar">¿Olvidaste tu contraseña?</a>' : "") : '<p id="password-help">Usa al menos 8 caracteres.</p>'}` : ""}
        ${enroll ? terms : ""}
        ${enroll && state.setupHelp ? `<label class="check-row"><input type="checkbox" name="skipSetupHelp" value="yes"><span>${setupCopy.es.skip}</span></label>` : ""}
        <button class="button primary" type="submit" disabled>${action}${icon("next")}</button>
        ${login && state.mail ? '<button type="button" id="email-signin" disabled>Recibir un enlace de acceso</button>' : ""}
      </div>
      <p id="form-status" role="status" tabindex="-1"></p>
      <noscript>Activa JavaScript para continuar.</noscript>
      <div class="auth-links">${login ? `<a href="${state.signupOpen ? "/registro" : "/solicitar-acceso"}">${state.signupOpen ? "Crear una cuenta" : "Solicitar acceso"}</a>` : '<a href="/entrar">Iniciar sesión</a>'}
      <a href="${mode === "restablecer" ? "/recuperar" : mode === "confirmar" ? "/registro" : "/contacto"}">${mode === "restablecer" || mode === "confirmar" ? "Pedir otro enlace" : "Necesito ayuda"}</a></div>
    </form></div>`;
}
