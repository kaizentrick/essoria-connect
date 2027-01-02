import { tr } from "./language.js?v=1";
const byId = (id) => document.getElementById(id);
const format = (n) => n.toLocaleString(tr("es-MX", "en-US"));
const date = (value, time = false, timeZone) =>
  value
    ? new Date(value).toLocaleString(tr("es-MX", "en-US"), {
        timeZone,
        day: "numeric",
        month: "short",
        year: "numeric",
        ...(time && { hour: "2-digit", minute: "2-digit", hourCycle: "h23" }),
      })
    : tr("Sin fecha", "No date");
function renderBackup(receipt) {
  const node = byId("backup-status");
  node.hidden = !receipt;
  node.textContent = "";
  if (!receipt) return;
  const reasons = {
    budget: tr(
      "Se detuvo la carga para proteger el margen gratuito de R2.",
      "Upload stopped to stay within the free R2 allowance.",
    ),
    storage: tr(
      "Falta espacio en el servidor.",
      "Low disk space on the server.",
    ),
    local: tr(
      "No se pudo verificar la copia del servidor.",
      "Couldn’t verify the server backup.",
    ),
    access: tr(
      "No se pudo consultar el depósito de R2.",
      "Couldn’t check the R2 bucket.",
    ),
    upload: tr("No se confirmó la carga a R2.", "Upload to R2 unconfirmed."),
    verify: tr(
      "No se pudo verificar la copia de R2.",
      "Couldn’t verify the R2 backup.",
    ),
    late: tr(
      "Han pasado más de 26 horas sin una copia verificada.",
      "Over 26 hours since the last verified backup.",
    ),
  };
  node.dataset.warning = String(receipt.state !== "ok");
  node.textContent =
    receipt.state === "ok"
      ? tr("Respaldo en R2 verificado el ", "R2 backup verified on ") +
        date(receipt.at, true) +
        " · " +
        format(Math.round(receipt.size / 1e6)) +
        " MB · " +
        format(Math.ceil(receipt.used / 1e7) / 100) +
        tr(" de 8 GB en uso", " of 8 GB in use")
      : tr("Revisa el respaldo diario. ", "Check the daily backup. ") +
        (reasons[receipt.state] ||
          tr(
            "No se pudo confirmar el estado del servicio.",
            "Couldn’t confirm service status.",
          ));
}
const subscriptionStates = {
  active: tr("Activa", "Active"),
  trialing: tr("En prueba", "On trial"),
  past_due: tr("Pago pendiente", "Payment pending"),
  unpaid: tr("Pago pendiente", "Payment pending"),
  awaiting_payment: tr("Pago pendiente", "Payment pending"),
  incomplete: tr("Pago incompleto", "Payment incomplete"),
  incomplete_expired: tr("Pago vencido", "Payment overdue"),
  canceled: tr("Cancelada", "Canceled"),
  paused: tr("Pausada", "Paused"),
  disputed: tr("Pago en revisión", "Payment under review"),
  refunded: tr("Reembolsada", "Refunded"),
  fraud_warning: tr("Pago en revisión", "Payment under review"),
};
const officialStates = {
  pending: tr("Registro pendiente", "Registration pending"),
  expired: tr("Acceso vencido", "Access expired"),
  connected: tr("Vinculado", "Linked"),
  unconfirmed: tr("Por confirmar", "Unconfirmed"),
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
  if (b.ownerAccess) return tr("Propietario", "Owner");
  if (b.balance)
    return b.balance.renews ? tr("Gratis", "Free") : tr("Prepago", "Prepaid");
  if (b.state === "beta" || b.state === "trialing")
    return b.accessActive
      ? tr("En prueba", "On trial")
      : tr("Prueba vencida", "Trial ended");
  if (b.state === "active") {
    if (!b.accessActive) return tr("Sin acceso activo", "No active access");
    if (b.cancelAt) return tr("Fin programado", "Scheduled end");
  }
  return subscriptionStates[b.state] || tr("Por confirmar", "Unconfirmed");
}
function trialEnd(user) {
  return user.billing.state === "trialing"
    ? user.billing.paidUntil
    : user.trialUntil;
}
function period(user) {
  const b = user.billing;
  if (b.balance?.graceEnds)
    return (
      tr("Pasa a gratis el ", "Switches to free on ") +
      date(b.balance.graceEnds)
    );
  if (b.balance)
    return b.balance.renews
      ? tr("Renueva el ", "Renews on ") + date(b.balance.renews, false, "UTC")
      : tr("Sin vencimiento", "No expiration");
  if (b.ownerAccess) return tr("Sin vencimiento", "No expiration");
  if (b.paid && b.cancelAt) return tr("Fin el ", "Ends on ") + date(b.cancelAt);
  if (b.paid) return tr("Hasta el ", "Until ") + date(b.paidUntil);
  if (access(user) === "trial")
    return tr("Hasta el ", "Until ") + date(trialEnd(user));
  return tr("Acceso inactivo", "Inactive access");
}
function links(user) {
  return [
    ...user.numbers
      .filter((n) => n.linked)
      .map((n) => n.phone || tr("Vinculado", "Linked")),
    ...user.officialPhones
      .filter((n) => n.state === "connected")
      .map((n) => n.name),
  ];
}
function quota(u) {
  return (
    format(u.requests) +
    (u.monthlyLimit > 0 ? tr(" de ", " of ") + format(u.monthlyLimit) : "")
  );
}
function usageLines({ billing: b, usage: u }) {
  if (b.balance)
    return [
      format(b.balance.remaining) + tr(" disponibles", " available"),
      format(b.balance.used) + tr(" enviados", " sent"),
    ];
  const meter = quota(u);
  if (u.cycle === "month")
    return [
      meter + tr(" por QR", " via QR"),
      tr("Este mes · UTC", "This month · UTC"),
    ];
  return [
    format(b.qrUsed) + tr(" por QR", " via QR"),
    meter + tr(" oficiales", " on official channels"),
  ];
}
function userDetails(user, states, stopSetup) {
  const b = user.billing,
    u = user.usage;
  const body = el("div", "user-detail");
  const account = el("dl", "user-facts");
  account.append(
    field(tr("Fecha de registro", "Sign-up date"), date(user.created, true)),
  );
  if (user.referral)
    account.append(
      field(tr("Enlace de registro", "Sign-up link"), user.referral),
    );
  account.append(
    field(
      tr("Acceso", "Access"),
      b.ownerAccess
        ? tr("Permanente", "Permanent")
        : b.accessActive
          ? tr("Activo", "Active")
          : tr("Inactivo", "Inactive"),
    ),
  );
  const subscription = [
    b.plan,
    b.monthlyPrice && b.monthlyPrice + tr(" al mes", " per month"),
  ]
    .filter(Boolean)
    .join(" · ");
  account.append(
    b.balance
      ? field("Plan", billingLabel(user))
      : field(
          tr("Suscripción", "Subscription"),
          subscription || tr("Sin suscripción", "No subscription"),
        ),
  );
  if (u.cycle === "subscription") {
    account.append(
      field(tr("Inicio del ciclo", "Cycle start"), date(b.paidFrom, true)),
    );
    if (b.paidUntil)
      account.append(
        field(
          tr("Período cubierto hasta", "Period covered through"),
          date(b.paidUntil, true),
        ),
      );
    if (b.cancelAt)
      account.append(
        field(
          tr("Cancelación programada", "Cancellation scheduled"),
          date(b.cancelAt, true),
        ),
      );
    if (b.quantity)
      account.append(
        field(
          tr("Instancias contratadas", "Subscribed instances"),
          format(b.quantity),
        ),
      );
  } else if (b.trial || b.state === "trialing") {
    account.append(
      field(tr("Fin de la prueba", "Trial ends"), date(trialEnd(user), true)),
    );
  }
  if (b.balance) {
    account.append(
      field(
        tr("Envíos disponibles", "Sends available"),
        format(b.balance.remaining),
      ),
      field(tr("Envíos aceptados", "Accepted sends"), format(b.balance.used)),
    );
  } else if (u.cycle === "month") {
    account.append(
      field(
        tr("Solicitudes por QR del mes UTC", "Monthly QR requests (UTC)"),
        format(u.requests) + tr(" · Sin límite", " · Unlimited"),
      ),
    );
  } else {
    account.append(
      field(
        tr("Solicitudes por QR", "QR requests"),
        format(b.qrUsed) +
          (b.accessActive
            ? tr(" · Sin tope mensual", " · No monthly limit")
            : ""),
      ),
      field(tr("Respuestas oficiales", "Official channel replies"), quota(u)),
    );
  }
  const numbers = el("div", "user-numbers");
  numbers.append(el("h3", "", tr("Números de WhatsApp", "WhatsApp numbers")));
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
      n.label ||
      (n.primary
        ? tr("Instancia principal", "Primary instance")
        : tr("Instancia ", "Instance ") + (i + 1));
    line(
      n.phone ||
        (n.linked
          ? tr("Número no disponible", "Number unavailable")
          : tr("Sin número vinculado", "No number linked")),
      label +
        (n.primary && n.label ? tr(" · Principal", " · Primary") : "") +
        " · QR",
      n.state,
      states[n.state] || tr("Por confirmar", "Unconfirmed"),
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
    numbers.append(
      el(
        "p",
        "",
        tr(
          "Sin instancias ni números vinculados.",
          "No instances or linked numbers.",
        ),
      ),
    );
  if (user.setupJob) {
    const stop = el(
      "button",
      "secondary",
      tr("Detener correos de ayuda", "Stop setup emails"),
    );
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
  const name = user.name || tr("Sin nombre", "No name");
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
    el("span", "column-label", tr("Registro ", "Signed up ")),
    date(user.created),
  );
  const plan = el("span", "user-subscription");
  const badge = el("span", "user-badge", billingLabel(user));
  badge.dataset.access = access(user);
  plan.append(badge, el("small", "", period(user)));
  const used = el("span", "user-usage");
  const [first, second] = usageLines(user);
  used.append(
    el("span", "column-label", tr("Consumo ", "Usage ")),
    el("strong", "", first),
    el("small", "", second),
  );
  const phones = el("span", "user-phones");
  const linked = links(user);
  phones.append(
    el("span", "column-label", "WhatsApp "),
    el("strong", "", linked[0] || tr("Sin vincular", "Not linked")),
  );
  if (linked.length > 1)
    phones.append(
      el("small", "", "+ " + format(linked.length - 1) + tr(" más", " more")),
    );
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
      !confirm(
        tr(
          "Detener los correos de ayuda para conectar WhatsApp?",
          "Stop sending WhatsApp setup emails?",
        ),
      )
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
      button.textContent = tr(
        "Correos de ayuda detenidos",
        "Setup emails stopped",
      );
    } else {
      button.disabled = false;
      status.textContent = tr(
        "No se pudo confirmar el cambio. Actualiza la lista.",
        "Couldn’t confirm the change. Refresh the list.",
      );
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
    byId("page-count").textContent = page + 1 + tr(" de ", " of ") + pages;
    const result = !users.length
      ? tr("Todavía no hay usuarios registrados.", "No registered users yet.")
      : !found.length
        ? tr(
            "No hay usuarios que coincidan con la búsqueda.",
            "No users match your search.",
          )
        : query || filter.value !== "all"
          ? format(found.length) +
            tr(" de ", " of ") +
            format(users.length) +
            tr(" usuarios", " users")
          : tr("Registros más recientes primero", "Most recent sign-ups first");
    status.textContent =
      result + tr(" · Actualizado a las ", " · Updated at ") + updated;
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
    status.textContent = tr("Consultando usuarios…", "Loading users…");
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
      updated = new Date().toLocaleTimeString(tr("es-MX", "en-US"), {
        hourCycle: "h23",
      });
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
          ? tr("Espacio de almacenamiento bajo", "Low storage space")
          : available === 1
            ? tr("Una plaza QR libre", "One QR slot available")
            : format(available) +
              tr(" plazas QR libres", " QR slots available");
        byId("qr-detail").textContent =
          format(used) +
          tr(" de ", " of ") +
          format(limit) +
          tr(" ocupadas · ", " in use · ") +
          format(devices) +
          tr(" en uso o vinculación · ", " active or linking · ") +
          format(used - devices) +
          tr(
            " apartadas para planes y pagos",
            " reserved for plans and payments",
          );
        const meter = byId("qr-load");
        meter.max = limit;
        meter.value = used;
        meter.setAttribute(
          "aria-valuetext",
          format(used) + tr(" de ", " of ") + format(limit),
        );
        byId("qr-availability").dataset.low = String(available <= limit * 0.2);
        byId("qr-availability").hidden = false;
      }
      render(expanded, rows.childElementCount > 0);
    } catch {
      if (!signal.aborted) {
        reset();
        status.textContent = tr(
          "No se pudieron consultar los usuarios. Pulsa Actualizar para reintentar.",
          "Couldn’t load users. Select Refresh to try again.",
        );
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
