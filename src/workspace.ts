import { translator, type Locale, type Translate } from "./locale.js";
import { controls } from "./theme.js";
import { icon, logo } from "./home.js";

const sections = (tr: Translate) =>
  [
    ["/app/conexiones", tr("Instancias", "Instances"), "grid"],
    ["/app/canales", tr("Conexiones", "Connections"), "link"],
    ["/app/mensajes", tr("Mensajes", "Messages"), "chat"],
    ["/app/agentes", tr("Agentes", "Agents"), "agent"],
    ["/app/cuenta", tr("Mi cuenta", "My account"), "user"],
  ] as const;

export function sectionName(path: string, tr: Translate) {
  return (
    sections(tr).find(([href]) => href === path)?.[1] ??
    tr("Instancias", "Instances")
  );
}

export function workspaceHeader(path: string, lang: Locale) {
  const tr = translator(lang);
  const active = sectionName(
    path === "/app/whatsapp" ? "/app/canales" : path,
    tr,
  );
  return `<header class="rail">
    <div class="rail-top"><a class="home-link" href="/" aria-label="${tr("Essoria, inicio", "Essoria home")}">${logo()}</a>${controls(lang, path)}</div>
    <nav class="workspace-nav" aria-label="${tr("Mi espacio", "My workspace")}">
      ${sections(tr)
        .map(
          ([url, name, glyph]) =>
            `<a href="${url}"${active === name ? ' aria-current="page"' : ""}>${icon(glyph)}${name}</a>`,
        )
        .join("")}
    </nav>
    <nav class="tools" aria-label="${tr("Recursos", "Resources")}">
      <a href="/docs" target="_blank" rel="noopener">${icon("guide")} ${tr("Guía de conexión", "Setup guide")} ${icon("up")}</a>
      <a href="/contacto" target="_blank" rel="noopener">${icon("chat")} ${tr("Soporte", "Support")} ${icon("up")}</a>
    </nav>
    <div class="identity" id="profile" hidden>
      <span class="avatar" id="initials" aria-hidden="true"></span>
      <span class="owner"><strong id="account-identity"></strong><span id="account-email"></span></span>
      <button class="icon-btn" id="sign-out" type="button" title="${tr("Cerrar sesión", "Sign out")}" aria-label="${tr("Cerrar sesión", "Sign out")}">${icon("exit")}</button>
    </div>
  </header>`;
}

export function workspaceBody(guideList: string, tr: Translate) {
  return `<template id="agent-guide">${guideList}</template>
    <div class="app-notice" id="app-notice" role="status"></div>
    <div id="connection-alerts" role="status"></div>
    <div id="workspace-content">
      <div class="loading" role="status">${tr("Consultando tu espacio…", "Loading your workspace…")}</div>
    </div>
    <dialog id="confirm-action" aria-labelledby="confirm-title" aria-describedby="confirm-detail">
      <h2 id="confirm-title"></h2><p id="confirm-detail"></p>
      <form method="dialog" class="dialog-actions">
        <button class="secondary" value="cancel" autofocus>${tr("Cancelar", "Cancel")}</button>
        <button class="danger" value="ok" id="confirm-button"></button>
      </form>
    </dialog>`;
}

export const workspaceFooter = (
  tr: Translate,
) => `<footer class="workspace-footer">
  <nav aria-label="${tr("Información", "Information")}">
    <a href="/docs" class="mobile-resource">${tr("Guía de conexión", "Setup guide")}</a><a href="/contacto" class="mobile-resource">${tr("Soporte", "Support")}</a>
    <a href="/estado">${tr("Estado", "Status")}</a><a href="/seguridad">${tr("Seguridad", "Security")}</a>
    <a href="/privacidad">${tr("Privacidad", "Privacy")}</a><a href="/terminos">${tr("Términos", "Terms")}</a><a href="/eliminacion-de-datos">${tr("Eliminar datos", "Delete data")}</a>
  </nav>
</footer>`;
