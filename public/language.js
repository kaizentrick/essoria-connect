export const english = globalThis.document?.documentElement?.lang === "en";
export const tr = (es, en) => (english ? en : es);

// Keep private drafts in memory. A language switch reloads the page.
export function protectDrafts(hasDrafts, signal) {
  document.addEventListener(
    "essoria:language",
    (event) => {
      if (
        !event.defaultPrevented &&
        hasDrafts() &&
        !window.confirm(
          tr(
            "Cambiar de idioma descartará tus borradores. ¿Quieres continuar?",
            "Changing languages will discard your drafts. Continue?",
          ),
        )
      )
        event.preventDefault();
    },
    { signal },
  );
}
