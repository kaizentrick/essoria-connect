import { pagePath, translator, type Locale } from "./locale.js";
// A small blocking same-origin script applies the saved appearance before
// first paint. No inline scripts or relaxed CSP are required.
export const themeStyle =
  '<link rel="stylesheet" href="/assets/theme.css?v=2.0">';
export const themeHead =
  themeStyle + '<script src="/assets/theme.js?v=2.0"></script>';
export function languageSwitch(lang: Locale = "es", path = "", suffix = "") {
  const tr = translator(lang);
  const next = lang === "en" ? "es" : "en";
  const label = tr("Switch to English", "Cambiar a español");
  const target = pagePath(path, next) + suffix;
  const query =
    next === "es" || pagePath(path, "en") === path
      ? (suffix ? "&amp;" : "?") + "lang=" + next
      : "";
  return `<a class="language-switch" data-language="${next}" href="${target}${query}" hreflang="${next}" lang="${next}" aria-label="${label}" title="${label}"><span lang="es">ES</span><span aria-hidden="true">/</span><span lang="en">EN</span></a>`;
}
export function controls(lang: Locale = "es", path = "", suffix = "") {
  const tr = translator(lang);
  return `<div class="locale-controls">${languageSwitch(lang, path, suffix)}<button class="theme-control" type="button" data-theme-toggle title="${tr("Cambiar apariencia", "Change appearance")}" aria-label="${tr("Cambiar apariencia", "Change appearance")}">
<svg viewBox="0 0 24 24" width="19" height="19" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
<path class="theme-moon" d="M20.7 14a9 9 0 0 1-10.6-10.7A9 9 0 1 0 20.7 14Z"/>
<g class="theme-sun"><circle cx="12" cy="12" r="4.1"/><path d="M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.4 1.4m11.2 11.2L19 19M5 19l1.4-1.4M17.6 6.4 19 5"/></g></svg>
</button></div>`;
}
