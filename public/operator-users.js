const byId = (id) => document.getElementById(id);
const format = (n) => n.toLocaleString("es-MX");
const date = (value, time = false) =>
  value
    ? new Date(value).toLocaleString("es-MX", {
        day: "numeric",
        month: "short",
        year: "numeric",
        ...(time && { hour: "2-digit", minute: "2-digit", hourCycle: "h23" }),
      })
    : "Sin fecha";
function renderBackup(receipt) {
  const node = byId("backup-status");
  node.hidden = !receipt;
  node.textContent = "";
  if (!receipt) return;
  const reasons = {
    budget: "Se detuvo la carga para proteger el margen gratuito de R2.",
    storage: "Falta espacio en el servidor.",
    local: "No se pudo verificar la copia del servidor.",
    access: "No se pudo consultar el depósito de R2.",
    upload: "No se confirmó la carga a R2.",
    verify: "No se pudo verificar la copia de R2.",
    late: "Han pasado más de 26 horas sin una copia verificada.",
  };
  node.dataset.warning = String(receipt.state !== "ok");
  node.textContent =
    receipt.state === "ok"
      ? "Respaldo en R2 verificado el " +
        date(receipt.at, true) +
        " · " +
        format(Math.round(receipt.size / 1e6)) +
        " MB · " +
        format(Math.ceil(receipt.used / 1e7) / 100) +
        " de 8 GB en uso"
      : "Revisa el respaldo diario. " +
        (reasons[receipt.state] ||
          "No se pudo confirmar el estado del servicio.");
}
const subscriptionStates = {
  active: "Activa",
  trialing: "En prueba",
  past_due: "Pago pendiente",
  unpaid: "Pago pendiente",
  awaiting_payment: "Pago pendiente",
  incomplete: "Pago incompleto",
  incomplete_expired: "Pago vencido",
  canceled: "Cancelada",
  paused: "Pausada",
  disputed: "Pago en revisión",
  refunded: "Reembolsada",
  fraud_warning: "Pago en revisión",
};
const officialStates = {
  pending: "Registro pendiente",
  expired: "Acceso vencido",
  connected: "Vinculado",
  unconfirmed: "Por confirmar",
};
function el(type, className, text) {
  const node = document.createElement(type);
  if (className) node.className = className;
  if (text != null) node.textContent = text;
  return node;
}
function field(label, value) {
  const group = el("div");
  group.append(el("dt", "", label), el("dd", "", value));
  return group;
}
function access({ billing: b }) {
  if (b.ownerAccess) return "owner";
  if (!b.accessActive) return "inactive";
  return b.paid || b.balance?.cycle === "paid" ? "paid" : "trial";
}
function billingLabel({ billing: b }) {
  if (b.ownerAccess) return "Propietario";
  if (b.balance) return b.balance.renews ? "Gratis" : "Prepago";
  if (b.state === "beta" || b.state === "trialing")
    return b.accessActive ? "En prueba" : "Prueba vencida";
  if (b.state === "active") {
    if (!b.accessActive) return "Sin acceso activo";
    if (b.cancelAt) return "Fin programado";
  }
  return subscriptionStates[b.state] || "Por confirmar";
}
function trialEnd(user) {
  return user.billing.state === "trialing"
    ? user.billing.paidUntil
    : user.trialUntil;
}
function period(user) {
  const b = user.billing;
  if (b.balance?.graceEnds)
    return "Pasa a gratis el " + date(b.balance.graceEnds);
  if (b.balance)
    return b.balance.renews
      ? "Renueva el " + date(b.balance.renews)
      : "Sin vencimiento";
  if (b.ownerAccess) return "Sin vencimiento";
  if (b.paid && b.cancelAt) return "Fin el " + date(b.cancelAt);
  if (b.paid) return "Hasta el " + date(b.paidUntil);
  if (access(user) === "trial") return "Hasta el " + date(trialEnd(user));
  return "Acceso inactivo";
}
function links(user) {
  return [
    ...user.numbers.filter((n) => n.linked).map((n) => n.phone || "Vinculado"),
    ...user.officialPhones
      .filter((n) => n.state === "connected")
      .map((n) => n.name),
  ];
}
function quota(u) {
  return (
    format(u.requests) +
    (u.monthlyLimit > 0 ? " de " + format(u.monthlyLimit) : "")
  );
}
function usageLines({ billing: b, usage: u }) {
  if (b.balance)
    return [
      format(b.balance.remaining) + " disponibles",
      format(b.balance.used) + " enviados",
    ];
  const meter = quota(u);
  if (u.cycle === "month") return [meter + " por QR", "Este mes · UTC"];
  return [format(b.qrUsed) + " por QR", meter + " oficiales"];
}
function userDetails(user, states, stopSetup) {
  const b = user.billing,
    u = user.usage;
  const body = el("div", "user-detail");
  const account = el("dl", "user-facts");
  account.append(field("Fecha de registro", date(user.created, true)));
  if (user.referral) account.append(field("Enlace de registro", user.referral));
  account.append(
    field(
      "Acceso",
      b.ownerAccess ? "Permanente" : b.accessActive ? "Activo" : "Inactivo",
    ),
  );
  const subscription = [b.plan, b.monthlyPrice && b.monthlyPrice + " al mes"]
    .filter(Boolean)
    .join(" · ");
  account.append(
    b.balance
      ? field("Plan", billingLabel(user))
      : field("Suscripción", subscription || "Sin suscripción"),
  );
  if (u.cycle === "subscription") {
    account.append(field("Inicio del ciclo", date(b.paidFrom, true)));
    if (b.paidUntil)
      account.append(field("Período cubierto hasta", date(b.paidUntil, true)));
    if (b.cancelAt)
      account.append(field("Cancelación programada", date(b.cancelAt, true)));
    if (b.quantity)
      account.append(field("Instancias contratadas", format(b.quantity)));
  } else if (b.trial || b.state === "trialing") {
    account.append(field("Fin de la prueba", date(trialEnd(user), true)));
  }
  if (b.balance) {
    account.append(
      field("Envíos disponibles", format(b.balance.remaining)),
      field("Envíos aceptados", format(b.balance.used)),
    );
  } else if (u.cycle === "month") {
    account.append(
      field(
        "Solicitudes por QR del mes UTC",
        format(u.requests) + " · Sin límite",
      ),
    );
  } else {
    account.append(
      field(
        "Solicitudes por QR",
        format(b.qrUsed) + (b.accessActive ? " · Sin tope mensual" : ""),
      ),
      field("Respuestas oficiales", quota(u)),
    );
  }
  const numbers = el("div", "user-numbers");
  numbers.append(el("h3", "", "Números de WhatsApp"));
  function line(name, description, state, badge) {
    const row = el("div", "user-line");
    const number = el("div");
    number.append(el("strong", "", name), el("small", "", description));
    const status = el("span", "wa-status", badge);
    status.dataset.state = state;
    row.append(number, status);
    numbers.append(row);
  }
  user.numbers.forEach((n, i) => {
    const label =
      n.label || (n.primary ? "Instancia principal" : "Instancia " + (i + 1));
    line(
      n.phone || (n.linked ? "Número no disponible" : "Sin número vinculado"),
      label + (n.primary && n.label ? " · Principal" : "") + " · QR",
      n.state,
      states[n.state] || "Por confirmar",
    );
  });
  for (const n of user.officialPhones)
    line(
      n.name,
      "WhatsApp Business Platform",
      n.state === "connected" ? "open" : "paused",
      officialStates[n.state],
    );
  if (!user.numbers.length && !user.officialPhones.length)
    numbers.append(el("p", "", "Sin instancias ni números vinculados."));
  if (user.setupJob) {
    const stop = el("button", "secondary", "Detener correos de ayuda");
    stop.type = "button";
    stop.onclick = () => stopSetup(user, stop);
    numbers.append(stop);
  }
  body.append(account, numbers);
  return body;
}
function userRow(user, states, stopSetup) {
  const row = el("details", "user-row");
  const summary = el("summary", "directory-columns");
  const person = el("span", "user-identity");
  const name = user.name || "Sin nombre";
  const initials = name
    .trim()
    .split(/\s+/)
    .slice(0, 2)
    .map((w) => w[0])
    .join("")
    .toUpperCase();
  const avatar = el("span", "user-initials", initials);
  avatar.setAttribute("aria-hidden", "true");
  const identity = el("span");
  identity.append(el("strong", "", name), el("small", "", user.email));
  person.append(avatar, identity);
  const registration = el("span", "user-registration");
  registration.append(
    el("span", "column-label", "Registro "),
    date(user.created),
  );
  const plan = el("span", "user-subscription");
  const badge = el("span", "user-badge", billingLabel(user));
  badge.dataset.access = access(user);
  plan.append(badge, el("small", "", period(user)));
  const used = el("span", "user-usage");
  const [first, second] = usageLines(user);
  used.append(
    el("span", "column-label", "Consumo "),
    el("strong", "", first),
    el("small", "", second),
  );
  const phones = el("span", "user-phones");
  const linked = links(user);
  phones.append(
    el("span", "column-label", "WhatsApp "),
    el("strong", "", linked[0] || "Sin vincular"),
  );
  if (linked.length > 1)
    phones.append(el("small", "", "+ " + format(linked.length - 1) + " más"));
  summary.append(person, registration, plan, used, phones);
  row.append(summary, userDetails(user, states, stopSetup));
  return row;
}
const normalize = (text) =>
  text.toLowerCase().normalize("NFD").replace(/\p{M}/gu, "");
const digits = (text) => text.replace(/\D/g, "");
function matches(user, query) {
  if (query.startsWith("ref=")) return user.referral === query.slice(4);
  if (
    !query ||
    user.referral?.includes(query) ||
    normalize(user.name + " " + user.email).includes(query)
  )
    return true;
  const phone = digits(query);
  if (!phone || !/^[+\d\s().-]+$/.test(query)) return false;
  return (
    user.numbers.some((n) => n.phone && digits(n.phone).includes(phone)) ||
    user.officialPhones.some((n) =>
      digits(n.name.split(" · ").at(-1)).includes(phone),
    )
  );
}

export function createUserDirectory(states, unauthorized) {
  const search = byId("user-search"),
    filter = byId("user-filter"),
    refresh = byId("refresh-users"),
    status = byId("users-status"),
    rows = byId("user-rows"),
    size = 20;
  let users = [],
    displayed = [],
    page = 0,
    request = null,
    updated = "";
  async function stopSetup(user, button) {
    if (
      !user.setupJob ||
      !request ||
      button.disabled ||
      !confirm("Detener los correos de ayuda para conectar WhatsApp?")
    )
      return;
    const { signal } = request.controller;
    button.disabled = true;
    const response = await fetch("/api/operator/users/stop-setup", {
      method: "POST",
      headers: { ...request.headers, "Content-Type": "application/json" },
      signal,
      redirect: "error",
      body: JSON.stringify({ job: user.setupJob }),
    }).catch(() => null);
    if (signal.aborted) return;
    if (response?.status === 401 || response?.status === 403)
      return unauthorized();
    if (response?.status === 204) {
      delete user.setupJob;
      button.textContent = "Correos de ayuda detenidos";
    } else {
      button.disabled = false;
      status.textContent =
        "No se pudo confirmar el cambio. Actualiza la lista.";
    }
  }
  function showRows(items, previouslyOpen) {
    if (
      items.length === displayed.length &&
      items.every(
        (u, i) =>
          u === displayed[i] &&
          rows.children[i].open === previouslyOpen.has(u.email),
      )
    )
      return;
    displayed = items;
    rows.replaceChildren(
      ...items.map((u) => {
        const row = userRow(u, states, stopSetup);
        row.open = previouslyOpen.has(u.email);
        return row;
      }),
    );
    byId("user-directory").hidden = !items.length;
  }
  function render(previouslyOpen = new Set(), reuseFirstPage = false) {
    const query = normalize(search.value.trim());
    const found = users.filter(
      (u) =>
        (filter.value === "all" || access(u) === filter.value) &&
        matches(u, query),
    );
    const pages = Math.ceil(found.length / size);
    page = Math.max(0, Math.min(page, pages - 1));
    const start = page * size;
    if (!reuseFirstPage || page || query || filter.value !== "all")
      showRows(found.slice(start, start + size), previouslyOpen);
    byId("user-pages").hidden = pages < 2;
    byId("previous-users").disabled = page === 0;
    byId("next-users").disabled = page + 1 >= pages;
    byId("page-count").textContent = page + 1 + " de " + pages;
    const result = !users.length
      ? "Todavía no hay usuarios registrados."
      : !found.length
        ? "No hay usuarios que coincidan con la búsqueda."
        : query || filter.value !== "all"
          ? format(found.length) + " de " + format(users.length) + " usuarios"
          : "Registros más recientes primero";
    status.textContent = result + " · Actualizado a las " + updated;
  }
  function reset() {
    renderBackup();
    request?.controller.abort();
    request = null;
    users = [];
    displayed = [];
    rows.replaceChildren();
    byId("qr-availability").hidden = true;
    byId("qr-free").textContent = byId("qr-detail").textContent = "";
    byId("qr-load").removeAttribute("value");
    byId("qr-load").removeAttribute("aria-valuetext");
    byId("qr-load").removeAttribute("max");
    delete byId("qr-availability").dataset.low;
    for (const id of ["user-totals", "user-directory", "user-pages"])
      byId(id).hidden = true;
    for (const counter of byId("user-totals").querySelectorAll("dd"))
      counter.textContent = "";
    status.textContent = "";
    byId("page-count").textContent = "";
    search.disabled = filter.disabled = refresh.disabled = false;
  }
  function clear() {
    reset();
    search.value = "";
    filter.value = "all";
    page = 0;
  }
  async function load(headers) {
    const expanded = new Set(
      Array.from(
        rows.querySelectorAll("details[open] .user-identity small"),
        (node) => node.textContent,
      ),
    );
    reset();
    const controller = new AbortController();
    request = { controller, headers };
    const { signal } = controller;
    search.disabled = filter.disabled = refresh.disabled = true;
    status.textContent = "Consultando usuarios…";
    try {
      const data = [];
      let next = null,
        capacity;
      do {
        const response = await fetch(
          "/api/operator/users" +
            (next ? "?before=" + encodeURIComponent(next) : ""),
          {
            headers,
            signal,
            cache: "no-store",
            redirect: "error",
          },
        );
        if (signal.aborted) return;
        if (response.status === 401 || response.status === 403)
          return unauthorized();
        if (!response.ok) throw new Error();
        const batch = await response.json();
        if (signal.aborted) return;
        if (!next) {
          capacity = batch.capacity;
          renderBackup(batch.backup);
          // Later batches only append older users. Keep totals and filters pending.
          if (
            batch.next &&
            batch.users.length >= size &&
            page === 0 &&
            !search.value.trim() &&
            filter.value === "all"
          )
            showRows(batch.users.slice(0, size), expanded);
        }
        data.push(...batch.users);
        next = batch.next;
      } while (next);
      users = data;
      updated = new Date().toLocaleTimeString("es-MX", { hourCycle: "h23" });
      byId("registered-count").textContent = format(users.length);
      byId("trial-count").textContent = format(
        users.filter((u) => access(u) === "trial").length,
      );
      byId("paid-count").textContent = format(
        users.filter((u) => access(u) === "paid").length,
      );
      byId("linked-count").textContent = format(
        users.reduce((n, u) => n + links(u).length, 0),
      );
      byId("user-totals").hidden = false;
      if (capacity) {
        const { used, devices, available, limit, diskReady } = capacity;
        byId("qr-free").textContent = !diskReady
          ? "Espacio de almacenamiento bajo"
          : available === 1
            ? "Una plaza QR libre"
            : format(available) + " plazas QR libres";
        byId("qr-detail").textContent =
          format(used) +
          " de " +
          format(limit) +
          " ocupadas · " +
          format(devices) +
          " en uso o vinculación · " +
          format(used - devices) +
          " apartadas para planes y pagos";
        const meter = byId("qr-load");
        meter.max = limit;
        meter.value = used;
        meter.setAttribute(
          "aria-valuetext",
          format(used) + " de " + format(limit),
        );
        byId("qr-availability").dataset.low = String(available <= limit * 0.2);
        byId("qr-availability").hidden = false;
      }
      render(expanded, rows.childElementCount > 0);
    } catch {
      if (!signal.aborted) {
        reset();
        status.textContent =
          "No se pudieron consultar los usuarios. Pulsa Actualizar para reintentar.";
      }
    } finally {
      if (request?.controller === controller) {
        search.disabled = filter.disabled = refresh.disabled = false;
      }
    }
  }
  search.oninput = filter.onchange = () => {
    page = 0;
    if (users.length) render();
  };
  function move(step) {
    page += step;
    render();
    rows.querySelector("summary")?.focus();
  }
  byId("previous-users").onclick = () => move(-1);
  byId("next-users").onclick = () => move(1);
  return { load, clear };
}
