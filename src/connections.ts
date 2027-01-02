import type { Store } from "./store.js";
import type { Outbox } from "./mail.js";
import type { Channel, Reason, Track } from "./operations.js";

export type ConnectionChange =
  "connected" | "interrupted" | "relink" | "paused";
type Incident = {
  at: number;
  reason: Reason;
  relink: boolean;
  ended?: number;
  paused?: boolean;
};
type Watch = {
  channel: Channel;
  incidents: Incident[];
  mail?: string;
  reportedAt?: number;
};
const repeatWindow = 2 * 60 * 60 * 1000;
const kind = "connection-watch",
  retention = 30 * 86400000;
function visible(state: Watch | undefined) {
  return (
    state?.incidents.filter(
      (x) => !x.ended || x.ended > Date.now() - retention,
    ) ?? []
  );
}
export class Connections {
  constructor(
    private store: Store,
    private outbox: Outbox,
    private track?: Track,
  ) {}
  private keys(customer: string) {
    return this.store.db
      .prepare("SELECT id FROM slots WHERE kind=? AND account=?")
      .all(kind, customer)
      .map((r) => String(r.id));
  }
  enabled(customer: string) {
    return this.store.get("connection-settings", customer, "mail") === true;
  }
  configure(customer: string, email: boolean) {
    if (email && !this.outbox.enabled)
      throw new Error("El envío de correo no está disponible.");
    this.store.transaction(() => {
      this.store.put("connection-settings", customer, "mail", email);
      if (!email) {
        this.outbox.setup?.cancel(customer);
        for (const key of this.keys(customer)) {
          const state = this.store.get<Watch>(kind, customer, key);
          if (state?.mail) this.outbox.cancelAlert(state.mail);
        }
      }
    });
    this.track?.({
      event: "alert",
      outcome: email ? "enabled" : "disabled",
      source: "web",
    });
  }
  list(customer: string, describe?: (key: string) => string | undefined) {
    const entries = this.keys(customer)
      .flatMap((key) => {
        const state = this.store.get<Watch>(kind, customer, key);
        const label =
          state && state.channel !== "qr" ? describe?.(key) : undefined;
        return state
          ? visible(state).map((item) => ({
              key,
              channel: state.channel,
              ...(label && { label }),
              ...item,
            }))
          : [];
      })
      .sort((a, b) => b.at - a.at);
    return {
      email: this.enabled(customer),
      active: entries.filter((x) => !x.ended && x.relink),
      recent: entries.slice(0, 30),
    };
  }
  current(customer: string, key: string) {
    const item = this.store.get<Watch>(kind, customer, key)?.incidents[0];
    return item && !item.ended ? item : undefined;
  }
  remove(customer: string, key?: string) {
    this.outbox.setup?.cancel(customer);
    if (!key) this.store.clear("connection-settings", customer);
    for (const id of key ? [key] : this.keys(customer)) {
      const state = this.store.get<Watch>(kind, customer, id);
      if (state?.mail) this.outbox.cancelAlert(state.mail);
      this.store.remove(kind, customer, id);
    }
  }
  // One incident per outage, promoted to an alert only on confirmed loss of
  // credentials. No timer infers a logout from silence, rate limits or crashes.
  record(
    customer: string,
    key: string,
    channel: Channel,
    change: ConnectionChange,
    reason: Reason = "network",
    uptimeMs?: number,
  ) {
    const at = Date.now();
    this.store.transaction(() => {
      // Keep a completed link terminal even after logout or channel removal.
      if (change !== "paused") this.outbox.setup?.cancel(customer);
      const state: Watch = this.store.get<Watch>(kind, customer, key) ?? {
        channel,
        incidents: [],
      };
      state.incidents = visible(state);
      const open = state.incidents[0]?.ended ? undefined : state.incidents[0];
      if (change === "connected" || change === "paused") {
        if (!open) return;
        open.ended = at;
        if (change === "paused") open.paused = true;
        if (state.mail) this.outbox.cancelAlert(state.mail);
        delete state.mail;
        this.track?.({
          event: "connection",
          channel,
          outcome: change === "paused" ? "paused" : "recovered",
          reason: open.reason,
          duration_ms: Math.max(0, at - open.at),
        });
      } else {
        if (open && (open.relink || change === "interrupted")) return;
        const relink = change === "relink";
        if (open) Object.assign(open, { relink, reason });
        else state.incidents.unshift({ at, reason, relink });
        state.incidents.length = Math.min(20, state.incidents.length);
        // Count distinct outages on this connection only. Three in two hours
        // covers two 50 min intervals. In-flight retries share the open incident.
        let interruptions: number | undefined;
        let repeated = false;
        if (channel === "qr" && !relink && reason !== "restart_required") {
          interruptions = state.incidents.filter(
            (x) =>
              x.at > at - repeatWindow &&
              x.at <= at &&
              !x.relink &&
              !x.paused &&
              x.reason !== "restart_required",
          ).length;
          if (
            interruptions >= 3 &&
            (state.reportedAt === undefined ||
              state.reportedAt <= at - repeatWindow)
          ) {
            state.reportedAt = at;
            repeated = true;
          }
        }
        this.track?.({
          event: "connection",
          channel,
          outcome: change,
          reason,
          ...(uptimeMs !== undefined && { uptime_ms: uptimeMs }),
          ...(interruptions && { interruptions_2h: interruptions }),
          ...(repeated && { repeated: true }),
        });
        if (relink && this.enabled(customer)) {
          const row = this.store.db
            .prepare("SELECT email FROM customers WHERE id=?")
            .get(customer);
          if (row)
            state.mail = this.outbox.enqueue(
              String(row.email),
              channel === "qr" ? "relinkQR" : "relinkMeta",
            );
          this.track?.({
            event: "alert",
            channel,
            source: "mail",
            outcome: state.mail ? "queued" : "skipped",
          });
        }
        if (relink)
          this.track?.({
            event: "alert",
            channel,
            source: "web",
            outcome: "created",
          });
      }
      this.store.put(
        kind,
        customer,
        key,
        state,
        state.incidents[0]?.ended ? at + retention : 0,
      );
    });
  }
}

// This error only describes failures before handing any message to the
// provider. Never suggest a retry if the provider might already have sent it.
export class ConnectionError extends Error {
  constructor(
    readonly code:
      | "RELINK_REQUIRED"
      | "RECONNECTING"
      | "RESUME_REQUIRED"
      | "CONNECTOR_REJECTED"
      | "META_UNAVAILABLE"
      | "CONSENT_REQUIRED",
    message: string,
    readonly path: string,
    readonly retryAfterSeconds?: number,
  ) {
    super(message);
  }
  describe(origin: string, send: boolean) {
    return {
      code: this.code,
      message: this.message,
      ...(send
        ? {
            sent: false,
            retry: "Recupera la conexión y usa el mismo requestId.",
          }
        : {}),
      ...(this.retryAfterSeconds
        ? { retryAfterSeconds: this.retryAfterSeconds }
        : {}),
      url: origin + this.path,
    };
  }
}
export const qrOffline = (id: string, state: string) => {
  const link = "/app/conexiones?instancia=" + encodeURIComponent(id);
  if (["qr", "logged_out", "identity_mismatch"].includes(state))
    return new ConnectionError(
      "RELINK_REQUIRED",
      "Vuelve a vincular el mismo WhatsApp por QR y revisa el permiso del agente.",
      link,
    );
  if (["paused", "replaced", "disconnected"].includes(state))
    return new ConnectionError(
      "RESUME_REQUIRED",
      "Abre la instancia y pulsa Reconectar teléfono. Comprueba que no esté abierta en otro dispositivo.",
      link,
    );
  if (state === "connection_rejected")
    return new ConnectionError(
      "CONNECTOR_REJECTED",
      "WhatsApp rechazó el conector. Revisa su versión antes de reanudar.",
      link,
    );
  return new ConnectionError(
    "RECONNECTING",
    "Essoria está reconectando WhatsApp. Comprueba whatsapp_account_status hasta que indique open.",
    link,
    5,
  );
};
export const metaOffline = (relink: boolean) =>
  new ConnectionError(
    relink ? "RELINK_REQUIRED" : "META_UNAVAILABLE",
    relink
      ? "Renueva el acceso del canal en Meta y revisa el permiso del agente."
      : "Revisa el estado del canal en Conexiones antes de reintentar.",
    "/app/canales",
    relink ? undefined : 30,
  );
