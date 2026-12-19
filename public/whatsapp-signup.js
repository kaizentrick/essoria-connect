import { byId, request, notice } from "./essoria.js?v=3.0";
const button = byId("start-wa");
const home = "/app/mensajes";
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
  button.textContent = "Volver a preparar el registro";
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
    return end("Cancelaste el registro. Puedes regresar a Mensajes.");
  if (message.event === "ERROR")
    return end(
      "Meta no completó el registro. Revisa los requisitos de tu negocio.",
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
    "Termina el registro en la ventana de Meta. Deja esta página abierta.",
  );
  poll = setTimeout(
    () =>
      end(
        "La autorización venció. Comprueba tu cuenta en Meta antes de empezar de nuevo.",
      ),
    9 * 60000,
  );
  try {
    window.FB.login(
      (response) => {
        if (!response.authResponse?.code)
          return end(
            "Meta no devolvió una autorización. Comprueba si se bloqueó la ventana.",
          );
        code = response.authResponse.code;
        void finish();
        if (!details) {
          clearTimeout(poll);
          poll = setTimeout(
            () =>
              end(
                "Falta confirmar el número. Consulta el registro en Meta y conecta la cuenta existente.",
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
      "El registro no se abrió. Permite ventanas de Meta y vuelve a intentarlo.",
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
      button.textContent = "Continuar con Facebook";
      button.disabled = false;
      button.onclick = startFlow;
    };
    const sdk = document.createElement("script");
    sdk.async = true;
    sdk.src = "https://connect.facebook.net/es_LA/sdk.js";
    sdk.onerror = () =>
      end(
        "No se pudo cargar la conexión de Meta. Revisa los bloqueadores del navegador.",
      );
    document.head.appendChild(sdk);
  } catch (e) {
    notice(e.message);
    button.hidden = true;
  }
}
document.addEventListener("sessionexpired", () =>
  location.replace("/entrar?volver=mensajes"),
);
prepare();
