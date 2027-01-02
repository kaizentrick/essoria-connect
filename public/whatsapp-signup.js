import { tr } from "./language.js?v=1";
import { byId, request, notice } from "./essoria.js?v=4.0";
const button = byId("start-wa");
const home = "/app/canales";
const allowed = new Set([
  "https://www.facebook.com",
  "https://web.facebook.com",
  "https://business.facebook.com",
]);
let start,
  details,
  code,
  active = false,
  finishing = false,
  poll;
async function finish() {
  if (!active || finishing || !code || !details) return;
  finishing = true;
  clearTimeout(poll);
  try {
    const { found } = await request("/api/app/meta/embedded", {
      state: start.state,
      code,
      ...details,
    });
    location.replace(home + "?meta=" + (found ? "seleccionar" : "sin-activos"));
  } catch (e) {
    end(e.message);
  }
}
function end(message) {
  active = false;
  clearTimeout(poll);
  code = null;
  details = null;
  notice(message);
  button.textContent = tr("Volver a preparar el registro", "Restart sign-up");
  button.disabled = false;
  button.onclick = () => location.reload();
}
window.addEventListener("message", (event) => {
  if (!active || !allowed.has(event.origin) || event.source === window) return;
  let message;
  try {
    message =
      typeof event.data === "string" ? JSON.parse(event.data) : event.data;
  } catch {
    return;
  }
  if (message?.type !== "WA_EMBEDDED_SIGNUP") return;
  if (message.event === "CANCEL")
    return end(
      tr(
        "Cancelaste el registro. Puedes regresar a Conexiones.",
        "You canceled sign-up. You can return to Connections.",
      ),
    );
  if (message.event === "ERROR")
    return end(
      tr(
        "Meta no completó el registro. Revisa los requisitos de tu negocio.",
        "Meta didn’t complete sign-up. Check the requirements for your business.",
      ),
    );
  if (
    ![
      "FINISH",
      "FINISH_ONLY_WABA",
      "FINISH_WHATSAPP_BUSINESS_APP_ONBOARDING",
    ].includes(message.event)
  )
    return;
  const data = message.data;
  if (!/^\d{3,26}$/.test(data?.waba_id)) return;
  details = {
    waba: String(data.waba_id),
    ...(data.phone_number_id ? { phone: String(data.phone_number_id) } : {}),
  };
  void finish();
});
function startFlow() {
  if (active) return;
  active = true;
  button.disabled = true;
  notice(
    tr(
      "Termina el registro en la ventana de Meta. Deja esta página abierta.",
      "Finish signing up in the Meta window. Leave this page open.",
    ),
  );
  poll = setTimeout(
    () =>
      end(
        tr(
          "La autorización venció. Comprueba tu cuenta en Meta antes de empezar de nuevo.",
          "Authorization expired. Check your Meta account before starting again.",
        ),
      ),
    9 * 60000,
  );
  try {
    window.FB.login(
      (response) => {
        if (!response.authResponse?.code)
          return end(
            tr(
              "Meta no devolvió una autorización. Comprueba si se bloqueó la ventana.",
              "Meta didn’t return an authorization. Check whether your browser blocked the pop-up.",
            ),
          );
        code = response.authResponse.code;
        void finish();
        if (!details) {
          clearTimeout(poll);
          poll = setTimeout(
            () =>
              end(
                tr(
                  "Falta confirmar el número. Consulta el registro en Meta y conecta la cuenta existente.",
                  "Your number still needs confirmation. Check the registration in Meta and connect your existing account.",
                ),
              ),
            15000,
          );
        }
      },
      {
        config_id: start.configId,
        response_type: "code",
        override_default_response_type: true,
        extras: { version: "v4" },
      },
    );
  } catch {
    end(
      tr(
        "El registro no se abrió. Permite ventanas de Meta y vuelve a intentarlo.",
        "Sign-up didn’t open. Allow pop-ups from Meta and try again.",
      ),
    );
  }
}
async function prepare() {
  try {
    start = await request("/api/app/meta/start", { flow: "embedded" });
    window.fbAsyncInit = () => {
      window.FB.init({
        appId: start.appId,
        version: start.version,
        cookie: false,
        xfbml: false,
        autoLogAppEvents: false,
        status: false,
      });
      button.textContent = tr(
        "Continuar con Facebook",
        "Continue with Facebook",
      );
      button.disabled = false;
      button.onclick = startFlow;
    };
    const sdk = document.createElement("script");
    sdk.async = true;
    sdk.src =
      "https://connect.facebook.net/" + tr("es_LA", "en_US") + "/sdk.js";
    sdk.onerror = () =>
      end(
        tr(
          "No se pudo cargar la conexión de Meta. Revisa los bloqueadores del navegador.",
          "Couldn’t load the Meta connection. Check your browser’s content blockers.",
        ),
      );
    document.head.appendChild(sdk);
  } catch (e) {
    notice(e.message);
    button.hidden = true;
  }
}
document.addEventListener("sessionexpired", () =>
  location.replace("/entrar?volver=canales"),
);
prepare();
