import { pagePath, type Locale } from "./locale.js";
import { htmlEsc, mailLayout, type Message } from "./mail.js";

export type SetupStage = "setup24" | "setup72";

export const setupCopy = {
  es: {
    setup24: {
      subject: "Cómo conectar WhatsApp a Essoria",
      heading: "Ten tu celular a la mano",
      body: "Abre Essoria en tu computadora y elige «Vincular con QR». En tu celular, abre WhatsApp, entra a «Dispositivos vinculados» y toca «Vincular un dispositivo» para escanear el código.",
      action: "Conectar WhatsApp",
    },
    setup72: {
      subject: "Se te atoró algo al conectar WhatsApp?",
      heading: "En qué paso te quedaste?",
      body: "Si no apareció el QR o lo escaneaste y no pasó nada, cuéntanos qué viste en la pantalla. Con una descripción basta. No compartas tu QR.",
      action: "Pedir ayuda",
    },
    skip: "Prefiero no recibir los dos correos de ayuda para conectar WhatsApp.",
    privacy:
      "Si aún no conectas un canal, podemos enviarte dos correos automáticos para ayudarte a conectar WhatsApp, a las 24 y 72 horas del registro. Puedes rechazarlos al crear tu cuenta o detenerlos desde el mismo correo. Eso no cambia los avisos de acceso y seguridad.",
    note: "Correo automático de Essoria",
    stop: "Dejar de recibir estos correos",
    title: "Ayuda para conectar WhatsApp",
    detail: "Seguirás recibiendo los correos de acceso y seguridad.",
    done: "Listo. Ya no recibirás estos correos de ayuda.",
    error:
      "No pudimos confirmar el cambio. Abre de nuevo el enlace del correo.",
    script: "Activa JavaScript para confirmar el cambio.",
  },
  en: {
    setup24: {
      subject: "How to connect WhatsApp to Essoria",
      heading: "Have your phone handy",
      body: "Open Essoria on your computer and choose “Link with QR”. On your phone, open WhatsApp, go to “Linked devices” and tap “Link a device” to scan the code.",
      action: "Connect WhatsApp",
    },
    setup72: {
      subject: "Having trouble connecting WhatsApp?",
      heading: "Where did you get stuck?",
      body: "If the QR code didn’t appear or nothing happened when you scanned it, tell us what you saw on the screen. A short description is enough. Please don’t share your QR code.",
      action: "Get help",
    },
    skip: "I’d rather not get the two emails about connecting WhatsApp.",
    privacy:
      "If you haven’t connected a channel, we may send two automated emails to help you connect WhatsApp, 24 and 72 hours after signup. You can opt out when creating your account or stop the emails from either message. This won’t change your sign-in and security emails.",
    note: "Automated email from Essoria",
    stop: "Stop these emails",
    title: "Help connecting WhatsApp",
    detail: "You’ll still get sign-in and security emails.",
    done: "You won’t receive any more of these setup emails.",
    error:
      "We couldn’t confirm the change. Please reopen the link in your email.",
    script: "Enable JavaScript to confirm this change.",
  },
};

export function renderSetupMail(
  origin: string,
  to: string,
  stage: SetupStage,
  unsubscribe: string,
  lang: Locale = "es",
): Message {
  const { note, stop } = setupCopy[lang];
  const { subject, heading, body, action } = setupCopy[lang][stage];
  const url =
    origin +
    (stage === "setup24"
      ? "/app/conexiones" + (lang === "en" ? "?lang=en" : "")
      : pagePath("/contacto", lang));
  const text = [
    heading,
    body,
    action + "\n" + url,
    note,
    stop + "\n" + unsubscribe,
  ].join("\n\n");
  const html = mailLayout(
    origin,
    lang,
    subject,
    heading,
    body,
    action,
    url,
    `<p style="font-size:13px;line-height:1.6;border-top:1px solid #e5e7ea;padding-top:18px;margin:30px 0 0;color:#616970">${note}<br><a style="color:#333b40" href="${htmlEsc(unsubscribe)}">${stop}</a></p>`,
  );
  return { to, subject, text, html };
}

export function setupStopPage(lang: Locale) {
  const c = setupCopy[lang];
  return `<!doctype html><html lang="${lang}"><head>
    <meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
    <title>${c.title} · Essoria</title>
    <link rel="stylesheet" href="/assets/home.css?v=5.3">
    <script src="/assets/setup-stop.js?v=1" defer></script></head>
    <body><main class="page wrap"><div class="auth-layout sign-in">
    <div><p class="eyebrow"><img alt="Essoria" src="/assets/brand/essoria/v2/essoria-light.png" width="121"></p>
    <h1>${c.title}</h1></div>
    <section class="account-form"><p>${c.detail}</p>
    <button class="button primary" disabled>${c.stop}</button>
    <p role="status" id="form-status" data-done="${c.done}" data-error="${c.error}"></p>
    <noscript>${c.script}</noscript></section></div></main></body></html>`;
}
