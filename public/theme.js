(() => {
  const key = "essoria.theme",
    root = document.documentElement,
    modes = ["auto", "light", "dark"];
  const system = matchMedia("(prefers-color-scheme: dark)");
  let preference = "auto";
  const value = (v) => (modes.includes(v) ? v : "auto");
  try {
    preference = value(localStorage.getItem(key));
  } catch {}
  function apply() {
    const dark =
      preference === "dark" || (preference === "auto" && system.matches);
    const theme = dark ? "dark" : "light";
    root.dataset.theme = theme;
    root.dataset.appearance = preference;
    const label = dark ? "Cambiar a modo claro" : "Cambiar a modo oscuro";
    for (const button of document.querySelectorAll("[data-theme-toggle]")) {
      button.setAttribute("aria-label", label);
      button.title = label;
    }
    for (const field of document.querySelectorAll("[data-appearance-select]"))
      field.value = preference;
    const color = document.querySelector('meta[name="theme-color"]');
    if (color) color.content = dark ? "#111214" : "#ffffff";
    const icon = document.querySelector('link[rel="icon"][href*="/mark-"]');
    if (icon) icon.href = `/assets/brand/essoria/v2/mark-${theme}.svg`;
    // Use a real source as well as pre-paint CSS so Firefox and assistive
    // technology see the same vector as the visual preview.
    for (const img of document.querySelectorAll(
      'img[src^="/assets/brand/essoria/v2/"]',
    )) {
      const file = img.getAttribute("src");
      const next = file.replace(
        /\/(essoria|mark)-(?:light|dark)\.svg$/,
        `/$1-${img.closest(".plan") ? "dark" : theme}.svg`,
      );
      if (file !== next) img.setAttribute("src", next);
    }
  }
  function change(next) {
    preference = value(next);
    apply();
    try {
      localStorage.setItem(key, preference);
    } catch {}
    if (document.querySelector('script[src^="/assets/diagnostics.js"]')) {
      fetch("/api/diagnostics", {
        method: "POST",
        credentials: "omit",
        referrerPolicy: "no-referrer",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ theme: preference }),
        keepalive: true,
      }).catch(() => {});
    }
  }
  apply();
  system.addEventListener("change", apply);
  document.addEventListener("DOMContentLoaded", apply);
  window.addEventListener("pageshow", () => {
    try {
      preference = value(localStorage.getItem(key));
    } catch {}
    apply();
  });
  window.addEventListener("storage", (e) => {
    if (e.key === key || e.key === null) {
      preference = value(e.newValue);
      apply();
    }
  });
  document.addEventListener("click", (e) => {
    if (e.target.closest?.("[data-theme-toggle]"))
      change(root.dataset.theme === "dark" ? "light" : "dark");
  });
  document.addEventListener("change", (e) => {
    if (e.target.matches?.("[data-appearance-select]")) change(e.target.value);
  });
})();
