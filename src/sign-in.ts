import { icon, type Availability } from "./home.js";
import { isTrialPartner, plan, trialDays } from "./plan.js";

const trialTerms = `Incluye un número de WhatsApp por QR sin tope mensual de envíos. Puedes enviar hasta ${plan.qrHourlyRequests} por hora, con al menos ${plan.qrIntervalSeconds} segundos entre envíos. Los canales oficiales de Meta siguen en prueba privada.`;

export const signInPages = {
  entrar: [
    "Inicia sesión.",
    "Accede a tus conexiones y administra los permisos de tu equipo.",
    "Entrar",
  ],
  registro: [
    "Crea tu cuenta.",
    `Prueba Essoria siete días sin tarjeta. ${trialTerms}`,
    "Crear mi cuenta",
  ],
  recuperar: [
    "Recupera tu acceso.",
    "Te enviaremos un enlace para crear una nueva contraseña.",
    "Enviar enlace",
  ],
  acceso: [
    "Confirma tu acceso.",
    "Abre tu espacio de Essoria en este navegador.",
    "Entrar a Essoria",
  ],
  confirmar: [
    "Ya casi estás.",
    "Completa tu perfil para comenzar la prueba sin tarjeta.",
    "Crear mi cuenta",
  ],
  restablecer: [
    "Nueva contraseña.",
    "Elige una contraseña única. Se cerrarán las sesiones que tengas abiertas.",
    "Guardar contraseña",
  ],
  "alta-google": [
    "Completa tu perfil.",
    "Elige cómo te identificará Essoria. Tu prueba no requiere tarjeta.",
    "Crear mi cuenta",
  ],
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

export function signInBody(
  mode: LoginPage,
  state: Availability,
  source?: unknown,
) {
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
  const ref =
    register && isTrialPartner(source, state.trialPartners)
      ? source
      : undefined;
  const duration = ref ? ` de ${trialDays(ref)} días` : "";
  const inviter =
    ref === "kaizentrick"
      ? "KaizenTrick"
      : ref?.startsWith("essoria-")
        ? "Essoria"
        : ref;
  const intro = full
    ? `Ahora mismo no hay plazas QR libres. La prueba${duration} empieza al crear tu cuenta. Si necesitas conectar WhatsApp, te recomendamos esperar.`
    : ref
      ? `Con la invitación de ${inviter} tienes ${trialDays(ref)} días de prueba sin tarjeta al crear tu cuenta. ${trialTerms}`
      : info;
  return `<div class="auth-layout sign-in"><div>
    <h1>${title}</h1><p class="lead">${intro}</p>
    ${full ? '<a href="/contacto">Consultar disponibilidad</a>' : ""}
    ${register && !full ? '<a class="text-link" href="/guias/whatsapp-qr-o-api">Riesgos de la conexión QR no oficial</a>' : ""}
    ${register ? `<p class="access-note">${icon("lock")} Tu cuenta es privada. Tú decides qué conectar.</p>` : recovery || mode === "acceso" || mode === "restablecer" || mode === "confirmar" ? `<p class="access-note">${icon("time")} El enlace es de un solo uso y dura 15 minutos.</p>` : ""}
    </div>
    <form action="" method="post" id="auth-form" class="account-form" data-mode="${mode}" data-mail="${!!state.mail}">
      <div id="signin-fields">
        ${ref ? `<input type="hidden" name="ref" value="${ref}">` : ""}
        ${(login || register) && state.google ? google : ""}
        ${mode === "alta-google" ? '<p class="google-identity" id="google-identity">Comprobando tu cuenta…</p>' : ""}
        ${enroll ? nameField : ""}
        ${email ? '<label for="email">Correo</label><input id="email" name="email" placeholder="tu@empresa.com" type="email" autocomplete="email" required maxlength="200">' : ""}
        ${needsPassword ? `<label for="password">${login ? "Contraseña" : "Nueva contraseña"}</label><input id="password" name="password" type="password" autocomplete="${login ? "current-password" : "new-password"}" required minlength="8" maxlength="200"${login ? "" : ' aria-describedby="password-help"'}>${login ? (state.mail ? '<a class="forgot-password" href="/recuperar">¿Olvidaste tu contraseña?</a>' : "") : '<p id="password-help">Usa al menos 8 caracteres.</p>'}` : ""}
        ${enroll ? terms : ""}
        ${register && state.mail ? "<small>Te enviaremos un enlace para confirmar tu correo.</small>" : ""}
        <button class="button primary" type="submit" disabled>${action}${icon("next")}</button>
        ${login && state.mail ? '<button type="button" id="email-signin" disabled>Recibir un enlace de acceso</button>' : ""}
      </div>
      <p id="form-status" role="status" tabindex="-1"></p>
      <noscript>Activa JavaScript para continuar.</noscript>
      <div class="auth-links">${login ? `<a href="${state.signupOpen ? "/registro" : "/solicitar-acceso"}">${state.signupOpen ? "Crear una cuenta" : "Solicitar acceso"}</a>` : '<a href="/entrar">Iniciar sesión</a>'}
      <a href="${mode === "restablecer" ? "/recuperar" : mode === "confirmar" ? "/registro" : "/contacto"}">${mode === "restablecer" || mode === "confirmar" ? "Pedir otro enlace" : "Necesito ayuda"}</a></div>
    </form></div>`;
}
