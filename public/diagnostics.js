// Report a location in Essoria's own code. Never collect text, URLs, form data,
// storage, cookies, page titles, user identifiers or third-party stack frames.
(() => {
  const path = location.pathname;
  const section =
    {
      "/app": "workspace",
      "/app/agentes": "agents",
      "/app/mensajes": "inbox",
      "/app/canales": "connections",
      "/app/whatsapp": "inbox",
      "/app/conexiones": "connections",
      "/app/cuenta": "settings",
      "/dashboard": "operator",
      "/authorize": "consent",
      "/oauth/consent": "consent",
      "/oauth/choose": "consent",
    }[path] ||
    (/^\/(entrar|registro|acceso|confirmar|recuperar|restablecer|alta-google|en\/(?:sign-in|sign-up|access|confirm|forgot-password|reset-password|google-sign-up))$/.test(
      path,
    )
      ? "access"
      : "website");
  const allowed =
    /^\/(?:assets\/((?:essoria|home|product|messages|consent|theme|operator-users|operator-support)\.(?:css|js)|(?:workspace|whatsapp-signup|language|errors|diagnostics)\.js)|(admin\.(?:css|js)))$/;
  function fileOf(source) {
    if (typeof source !== "string" || !source) return;
    try {
      const url = new URL(source, location.origin);
      if (url.origin !== location.origin) return;
      const hit = allowed.exec(url.pathname);
      if (hit) return hit[1] || hit[2];
    } catch {}
  }
  function typeOf(error, fallback) {
    try {
      if (
        error instanceof Error &&
        [
          "Error",
          "TypeError",
          "ReferenceError",
          "SyntaxError",
          "RangeError",
          "AggregateError",
          "URIError",
        ].includes(error.name)
      )
        return error.name;
    } catch {}
    return fallback;
  }
  const sent = new Set();
  const bound = (n) => (Number.isInteger(n) && n > 0 && n <= 8192 ? n : 0);
  function report(kind, file, row, col, test = false) {
    if (!file || sent.size >= 6) return;
    const line = bound(row),
      column = bound(col);
    const key = [kind, file, line, test].join("/");
    if (sent.has(key)) return;
    sent.add(key);
    try {
      fetch("/api/diagnostics", {
        method: "POST",
        credentials: "omit",
        referrerPolicy: "no-referrer",
        cache: "no-store",
        redirect: "error",
        keepalive: true,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ section, kind, file, line, column, test }),
      }).catch(() => {});
    } catch {}
  }
  window.addEventListener(
    "error",
    (event) => {
      if (event instanceof ErrorEvent) {
        report(
          typeOf(event.error, "Error"),
          fileOf(event.filename),
          event.lineno,
          event.colno,
          !event.isTrusted,
        );
      } else if (
        event.target instanceof HTMLScriptElement ||
        event.target instanceof HTMLLinkElement
      ) {
        report(
          "AssetLoad",
          fileOf(event.target.src || event.target.href),
          0,
          0,
          !event.isTrusted,
        );
      }
    },
    true,
  );
  window.addEventListener("unhandledrejection", (event) => {
    try {
      const e = event.reason;
      if (!(e instanceof Error) || typeof e.stack !== "string") return;
      for (const row of e.stack.slice(0, 8192).split("\n")) {
        const frame =
          /(?:^|[\s(@])(https?:\/\/[^\s()]+):(\d{1,4}):(\d{1,4})\)?$/.exec(row);
        const file = frame && fileOf(frame[1]);
        if (!file) continue;
        report(
          typeOf(e, "PromiseRejected"),
          file,
          Number(frame[2]),
          Number(frame[3]),
          !event.isTrusted,
        );
        return;
      }
    } catch {}
  });
  document.addEventListener("essoria:network", () =>
    report("Network", "essoria.js", 0, 0),
  );
  document.addEventListener("essoria:invalid-response", () =>
    report("InvalidResponse", "essoria.js", 0, 0),
  );
})();
