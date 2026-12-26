const el = (id) => document.getElementById(id);
const states = {
  open: "Nueva",
  in_progress: "En revisión",
  resolved: "Resuelta",
};
const delivery = {
  accepted: "Correo aceptado por el servidor",
  sending: "Envío en curso",
  unknown: "Envío sin confirmar",
};
const date = new Intl.DateTimeFormat("es-MX", {
  dateStyle: "medium",
  timeStyle: "short",
  hourCycle: "h23",
});

export function createSupportInbox(getKey, unauthorized) {
  const rows = el("support-rows"),
    status = el("support-status"),
    badge = el("support-count"),
    filter = el("support-filter"),
    refresh = el("refresh-support"),
    previous = el("previous-support"),
    next = el("next-support"),
    dialog = el("support-confirm"),
    drafts = new Map();
  let request,
    cursor,
    pages = [null];

  function closePreview() {
    dialog.close();
    el("support-send").onclick = null;
    el("support-to").textContent = el("support-preview").textContent = "";
  }
  el("support-edit").onclick = dialog.oncancel = closePreview;

  function ticket(item, canReply) {
    const { id, email, message, created, updated, replies } = item;
    const row = el("support-ticket").content.firstElementChild.cloneNode(true);
    const find = (selector) => row.querySelector(selector);
    row.dataset.status = item.status;
    find("strong").textContent = email;
    find("summary small").textContent =
      message.length > 120 ? message.slice(0, 120) + "…" : message;
    find("time").textContent = date.format(created);
    find("time").dateTime = new Date(created).toISOString();
    find(".user-badge").textContent = states[item.status];
    find(".ticket-actions small").textContent = "Folio " + id;
    find(".ticket-message").textContent = message;
    const resolved = item.status === "resolved";
    for (const button of row.querySelectorAll("[data-status]")) {
      const state = button.dataset.status;
      button.hidden =
        state === "open" ? !resolved : resolved || state === item.status;
      button.onclick = () => load({ id, updated, status: state });
    }
    const history = find(".ticket-replies");
    for (const reply of replies) {
      const info = document.createElement("small"),
        body = document.createElement("p");
      info.textContent =
        delivery[reply.state] + " · " + date.format(reply.created);
      body.textContent = reply.text;
      body.dir = "auto";
      history.append(info, body);
    }
    const last = replies.at(-1)?.state;
    const warning =
      last === "unknown"
        ? "No se confirmó el envío. Verifica el correo antes de responder por otra vía."
        : last === "sending"
          ? "Actualiza la bandeja para comprobar el envío."
          : !canReply && !resolved
            ? "El envío por correo no está disponible."
            : "";
    if (warning) {
      find(".ticket-warning").hidden = false;
      find(".ticket-warning").textContent = warning;
    }
    const form = find("form");
    form.hidden = resolved || !!warning;
    const input = find("textarea");
    // The server may have accepted a reply after the operator switched tabs.
    if (drafts.has(id) && drafts.get(id).trim() === replies.at(-1)?.text)
      drafts.delete(id);
    input.value = drafts.get(id) || "";
    input.oninput = () => {
      input.setCustomValidity("");
      if (input.value) drafts.set(id, input.value);
      else drafts.delete(id);
    };
    form.onsubmit = (event) => {
      event.preventDefault();
      const text = input.value.trim();
      if (!text) {
        input.setCustomValidity("Escribe una respuesta.");
        return input.reportValidity();
      }
      el("support-to").textContent = email;
      el("support-preview").textContent = text;
      el("support-send").onclick = () => {
        closePreview();
        void load({ id, updated, text });
      };
      dialog.showModal();
    };
    return row;
  }

  function counts({ open, in_progress, resolved }) {
    const total = open + in_progress;
    badge.hidden = false;
    badge.textContent = total > 99 ? "99+" : total;
    badge.title = total === 1 ? "1 pendiente" : total + " pendientes";
    const totals = { all: total + resolved, open, in_progress, resolved };
    for (const option of filter.options) {
      option.label = option.textContent + " (" + totals[option.value] + ")";
    }
  }

  function reset() {
    rows.replaceChildren();
    status.textContent = el("support-page").textContent = "";
    el("support-pages").hidden = true;
    cursor = null;
  }
  function clear() {
    request?.abort();
    closePreview();
    reset();
    drafts.clear();
    badge.hidden = true;
    badge.textContent = badge.title = "";
    filter.value = "all";
    for (const option of filter.options) option.removeAttribute("label");
    pages = [null];
  }
  async function load(change, moving = false) {
    const summary = el("support").hidden;
    request?.abort();
    request = new AbortController();
    const { signal } = request;
    const options = {
      headers: { Authorization: "Bearer " + getKey() },
      credentials: "omit",
      cache: "no-store",
      redirect: "error",
      signal,
    };
    const base = "/api/operator/support";
    if (summary) {
      pages = [null];
      reset();
    } else {
      status.textContent = change?.text
        ? "Enviando respuesta…"
        : "Actualizando solicitudes…";
      for (const control of [filter, refresh, previous, next])
        control.disabled = true;
      rows.inert = true;
    }
    let feedback = "";
    try {
      if (change) {
        const reply = !!change.text;
        const response = await fetch(base + (reply ? "/reply" : "/status"), {
          ...options,
          method: "POST",
          headers: { ...options.headers, "Content-Type": "application/json" },
          body: JSON.stringify(change),
        }).catch(() => null);
        if (signal.aborted) return;
        if (response?.status === 401 || response?.status === 403)
          return unauthorized();
        const result = await response?.json().catch(() => null);
        if (signal.aborted) return;
        if (response?.ok && result?.ok === true) {
          if (reply) drafts.delete(change.id);
          feedback = reply ? delivery.accepted + "." : "Estado actualizado.";
        } else if (
          [400, 404, 409, 503].includes(response?.status) &&
          result?.error
        ) {
          feedback = result.error;
        } else {
          feedback = reply
            ? "No se confirmó el envío. Revisa el historial antes de volver a responder."
            : "No se confirmó el cambio de estado.";
        }
      }
      const query = new URLSearchParams(
        summary
          ? { summary: 1 }
          : filter.value === "meta"
            ? { topic: "meta" }
            : { status: filter.value },
      );
      if (!summary && pages.at(-1)) query.set("before", pages.at(-1));
      const response = await fetch(base + "?" + query, options);
      if (signal.aborted) return;
      if (response.status === 401 || response.status === 403)
        return unauthorized();
      if (!response.ok) throw new Error();
      const data = await response.json();
      if (signal.aborted) return;
      counts(data.counts);
      if (summary) return;
      if (!data.requests.length && pages.length > 1) {
        pages.pop();
        return load();
      }
      cursor = data.next;
      rows.replaceChildren(
        ...data.requests.map((item) => {
          const row = ticket(item, data.canReply);
          row.open = change?.id === item.id;
          return row;
        }),
      );
      el("support-pages").hidden = pages.length === 1 && !cursor;
      el("support-page").textContent = "Página " + pages.length;
      status.textContent =
        feedback ||
        (data.requests.length
          ? "Más recientes primero"
          : filter.value === "all"
            ? "Las solicitudes del formulario de contacto aparecerán aquí."
            : filter.value === "meta"
              ? "Todavía no hay solicitudes de acceso temprano a Meta."
              : "No hay solicitudes con este estado.");
    } catch {
      if (signal.aborted) return;
      reset();
      badge.hidden = true;
      if (!summary)
        status.textContent = (
          feedback + " No se pudo consultar la bandeja. Pulsa Actualizar."
        ).trim();
    } finally {
      if (!signal.aborted && !summary) {
        rows.inert = filter.disabled = refresh.disabled = false;
        previous.disabled = pages.length === 1;
        next.disabled = !cursor;
        if (moving) rows.querySelector("summary")?.focus();
        else if (change)
          (rows.querySelector("details[open] summary") || filter).focus();
      }
    }
  }
  refresh.onclick = filter.onchange = () => {
    pages = [null];
    void load();
  };
  previous.onclick = () => {
    pages.pop();
    void load(null, true);
  };
  next.onclick = () => {
    pages.push(cursor);
    void load(null, true);
  };
  return { load, clear };
}
