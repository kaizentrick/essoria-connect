import { themeButton } from "./theme.js";
import { icon, logo } from "./home.js";

export const sections = [
  ["/app/conexiones", "Instancias", "grid"],
  ["/app/canales", "Conexiones", "link"],
  ["/app/mensajes", "Mensajes", "chat"],
  ["/app/agentes", "Agentes", "agent"],
  ["/app/cuenta", "Mi cuenta", "user"],
] as const;

export function sectionName(path: string) {
  return sections.find(([href]) => href === path)?.[1] ?? "Instancias";
}

export function workspaceHeader(path: string) {
  const active = sectionName(path === "/app/whatsapp" ? "/app/canales" : path);
  return `<header class="rail">
    <div class="rail-top"><a class="home-link" href="/" aria-label="Essoria, inicio">${logo()}</a>${themeButton}</div>
    <nav class="workspace-nav" aria-label="Mi espacio">
      ${sections
        .map(
          ([url, name, glyph]) =>
            `<a href="${url}"${active === name ? ' aria-current="page"' : ""}>${icon(glyph)}${name}</a>`,
        )
        .join("")}
    </nav>
    <nav class="tools" aria-label="Recursos">
      <a href="/docs" target="_blank" rel="noopener">${icon("guide")} Guía de conexión ${icon("up")}</a>
      <a href="/contacto" target="_blank" rel="noopener">${icon("chat")} Soporte ${icon("up")}</a>
    </nav>
    <div class="identity" id="profile" hidden>
      <span class="avatar" id="initials" aria-hidden="true"></span>
      <span class="owner"><strong id="account-identity"></strong><span id="account-email"></span></span>
      <button class="icon-btn" id="sign-out" type="button" title="Cerrar sesión" aria-label="Cerrar sesión">${icon("exit")}</button>
    </div>
  </header>`;
}

export function workspaceBody(guideList: string) {
  return `<template id="agent-guide">${guideList}</template>
    <div class="app-notice" id="app-notice" role="status"></div>
    <div id="connection-alerts" role="status"></div>
    <div id="workspace-content">
      <div class="loading" role="status">Consultando tu espacio…</div>
    </div>
    <dialog id="confirm-action" aria-labelledby="confirm-title" aria-describedby="confirm-detail">
      <h2 id="confirm-title"></h2><p id="confirm-detail"></p>
      <form method="dialog" class="dialog-actions">
        <button class="secondary" value="cancel" autofocus>Cancelar</button>
        <button class="danger" value="ok" id="confirm-button"></button>
      </form>
    </dialog>`;
}

export const workspaceFooter = `<footer class="workspace-footer">
  <nav aria-label="Información">
    <a href="/docs" class="mobile-resource">Guía de conexión</a><a href="/contacto" class="mobile-resource">Soporte</a>
    <a href="/estado">Estado</a><a href="/seguridad">Seguridad</a>
    <a href="/privacidad">Privacidad</a><a href="/terminos">Términos</a>
  </nav>
  <p>La conexión por QR utiliza un servicio no oficial. Essoria no está afiliada a WhatsApp ni a Meta.</p>
</footer>`;
