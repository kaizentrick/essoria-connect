import { setupCopy } from "./setup-mail.js";
import { art, icon, welcomeOffer, type Availability } from "./home.js";
import {
  isTrialPartner,
  monthlyFree,
  trialDays,
  welcomeAmount,
} from "./plan.js";

import { translator, type Translate } from "./locale.js";

export const signInPages = (tr: Translate) =>
  ({
    entrar: [tr("Inicia sesión.", "Sign in."), "", tr("Entrar", "Sign in")],
    registro: [
      tr("Crea tu cuenta.", "Create your account."),
      `${trialDays()} ${tr("días sin tarjeta", "days free. No card required.")}`,
      tr("Crear mi cuenta", "Create my account"),
    ],
    recuperar: [
      tr("Recupera tu acceso.", "Recover your account."),
      tr(
        "Te enviaremos un enlace para crear una nueva contraseña.",
        "We’ll email you a link to reset your password.",
      ),
      tr("Enviar enlace", "Send link"),
    ],
    acceso: [
      tr("Confirma tu acceso.", "Confirm sign-in."),
      "",
      tr("Entrar a Essoria", "Sign in to Essoria"),
    ],
    confirmar: [
      tr("Completa tu perfil.", "Complete your profile."),
      "",
      tr("Crear mi cuenta", "Create my account"),
    ],
    restablecer: [
      tr("Nueva contraseña.", "New password."),
      tr(
        "Se cerrarán tus otras sesiones.",
        "You’ll be signed out of your other sessions.",
      ),
      tr("Guardar contraseña", "Save password"),
    ],
    "alta-google": [
      tr("Completa tu perfil.", "Complete your profile."),
      "",
      tr("Crear mi cuenta", "Create my account"),
    ],
  }) as const;
export type LoginPage = keyof ReturnType<typeof signInPages>;
const routes = signInPages(translator());
export const isSignIn = (path: string) => Object.hasOwn(routes, path.slice(1));
export function signInBody(mode: LoginPage, state: Availability) {
  const tr = translator(state.locale);
  const nameField = `<label for="name">${tr("Tu nombre o negocio", "Your name or business")}</label><input id="name" name="name" autocomplete="organization" minlength="2" maxlength="80" required>`;
  const terms = `<label class="check-row"><input type="checkbox" name="acceptedTerms" required><span>${tr("Acepto los", "I agree to Essoria’s")} <a href="/terminos" target="_blank" rel="noopener">${tr("términos", "terms")}</a> ${tr("y la", "and")} <a href="/privacidad" target="_blank" rel="noopener">${tr("política de privacidad", "privacy policy")}</a>${tr(" de Essoria.", ".")}</span></label>`;
  const google = `<button type="button" id="google-signin" disabled><span aria-hidden="true"><img src="/assets/platforms/google-signin.png" width="40" height="40" alt=""></span>${tr("Continuar con Google", "Continue with Google")}</button>
<div class="signin-divider">${tr("o con tu correo", "or use your email")}</div>`;

  const [title, info, submit] = signInPages(tr)[mode];
  const register = mode === "registro",
    login = mode === "entrar",
    recovery = mode === "recuperar";
  const enroll =
    (register && !state.mail) || mode === "confirmar" || mode === "alta-google";
  const needsPassword =
    login || mode === "restablecer" || (enroll && mode !== "alta-google");
  const email = register || login || recovery;
  const action =
    register && state.mail
      ? tr("Continuar con correo", "Continue with email")
      : submit;
  const full = (enroll || register) && state.qrAvailable?.() === false;
  const ref = isTrialPartner(state.trialRef, state)
    ? state.trialRef
    : undefined;
  const duration = ref
    ? ` ${tr("de", "of")} ${trialDays(ref)} ${tr("días", "days")}`
    : "";
  const inviter =
    ref === "kaizentrick"
      ? "KaizenTrick"
      : ref?.startsWith("essoria-")
        ? "Essoria"
        : ref;
  const gift = register && welcomeOffer(state);
  const intro =
    state.messagePricing && (register || enroll)
      ? (full
          ? tr(
              "Por ahora no hay plazas QR libres. ",
              "No QR slots are available right now. ",
            )
          : "") +
        (register
          ? `${monthlyFree} ${tr("envíos gratis cada mes. Sin tarjeta.", "free sends every month. No card required.")}`
          : "")
      : full
        ? `${tr("Ahora mismo no hay plazas QR libres. La prueba", "No QR slots are available right now. Your trial")}${duration} ${tr("empieza al crear tu cuenta.", "starts when you create your account.")}`
        : register && ref
          ? `${inviter} · ${trialDays(ref)} ${tr("días sin tarjeta", "days free. No card required.")}`
          : info;
  return `<div class="auth-layout sign-in${gift ? " invite" : ""}"><div>
    ${
      gift
        ? `${art(tr)}
      <h1><span>${welcomeAmount}</span> ${tr("créditos gratis", "free credits")}</h1>
      <p class="lead">${tr("Un crédito por mensaje enviado.", "One credit per message sent.")}<br>${tr("Leer y recibir mensajes es gratis.", "Reading and receiving messages is free.")}</p>
      <div class="invite-terms">${icon("check")}${tr("Sin caducidad", "No expiration")} <span>·</span> ${tr("Sin tarjeta", "No card required")}</div>
      ${full ? `<p class="lead">${tr("Por ahora no hay plazas QR libres.", "No QR slots are available right now.")}</p>` : ""}`
        : `<h1>${title}</h1>${intro ? `<p class="lead">${intro}</p>` : ""}`
    }
    ${full ? `<a href="/contacto">${tr("Consultar disponibilidad", "Check availability")}</a>` : ""}
    ${recovery || mode === "acceso" || mode === "restablecer" || mode === "confirmar" ? `<p class="access-note">${icon("time")} ${tr("Enlace de un solo uso · 15 min", "Single-use link · 15 min")}</p>` : ""}
    </div>
    <form action="" method="post" id="auth-form" class="account-form" data-mode="${mode}" data-mail="${!!state.mail}"${login && ref ? ` data-ref="${ref}"` : ""}>
      <div id="signin-fields">
        ${gift ? `<h2>${tr("Crea tu cuenta", "Create your account")}</h2><p class="hint">${tr("Recibe los créditos una sola vez al verificar tu cuenta nueva.", "Verify your new account to receive this one-time credit bonus.")}</p>` : ""}
        ${register && ref ? `<input type="hidden" name="ref" value="${ref}">` : ""}
        ${(login || register) && state.google ? google : ""}
        ${mode === "alta-google" ? `<p class="google-identity" id="google-identity">${tr("Comprobando tu cuenta…", "Checking your account…")}</p>` : ""}
        ${enroll ? nameField : ""}
        ${email ? `<label for="email">${tr("Correo", "Email")}</label><input id="email" name="email" placeholder="${tr("tu@empresa.com", "you@company.com")}" type="email" autocomplete="email" required maxlength="200">` : ""}
        ${needsPassword ? `<label for="password">${login ? tr("Contraseña", "Password") : tr("Nueva contraseña", "New password")}</label><input id="password" name="password" type="password" autocomplete="${login ? "current-password" : "new-password"}" required minlength="8" maxlength="200"${login ? "" : ' aria-describedby="password-help"'}>${login ? (state.mail ? `<a class="forgot-password" href="/recuperar">${tr("¿Olvidaste tu contraseña?", "Forgot your password?")}</a>` : "") : `<p id="password-help">${tr("Usa al menos 8 caracteres.", "Use at least 8 characters.")}</p>`}` : ""}
        ${enroll ? terms : ""}
        ${enroll && state.setupHelp ? `<label class="check-row"><input type="checkbox" name="skipSetupHelp" value="yes"><span>${tr(setupCopy.es.skip, setupCopy.en.skip)}</span></label>` : ""}
        <button class="button primary" type="submit" disabled>${action}${icon("next")}</button>
        ${login && state.mail ? `<button type="button" id="email-signin" disabled>${tr("Recibir un enlace de acceso", "Email me a sign-in link")}</button>` : ""}
      </div>
      <p id="form-status" role="status" tabindex="-1"></p>
      <noscript>${tr("Activa JavaScript para continuar.", "Enable JavaScript to continue.")}</noscript>
      <div class="auth-links">${login ? `<a href="${state.signupOpen ? "/registro" : "/solicitar-acceso"}">${state.signupOpen ? tr("Crear una cuenta", "Create an account") : tr("Solicitar acceso", "Request access")}</a>` : `<a href="/entrar">${tr("Iniciar sesión", "Sign in")}</a>`}
      <a href="${mode === "restablecer" ? "/recuperar" : mode === "confirmar" ? "/registro" : "/contacto"}">${mode === "restablecer" || mode === "confirmar" ? tr("Pedir otro enlace", "Request a new link") : tr("Necesito ayuda", "Get help")}</a></div>
    </form></div>`;
}
