import type { SetupHelp } from "./setup-help.js";
import type { Track } from "./operations.js";
import type { Failure } from "./diagnostics.js";
import nodemailer from "nodemailer";
import { randomUUID } from "node:crypto";
import { setImmediate } from "node:timers/promises";
import { hash, type Store } from "./store.js";
import { monthlyFree, plan, welcomeAmount } from "./plan.js";

export const actions = ["register", "login", "reset"] as const;
export type Action = (typeof actions)[number];
type Template =
  | Action
  | "welcome"
  | "access"
  | "changed"
  | "linked"
  | "unlinked"
  | "relinkQR"
  | "relinkMeta"
  | "balance100"
  | "balance50"
  | "balanceEmpty"
  | "balanceReminder";
type Letter = {
  to: string;
  template: Template;
  token?: string;
  trialDays?: number;
  invitation?: boolean;
  deadline?: number;
  issued: number;
};
export type Message = {
  to: string;
  subject: string;
  html: string;
  text: string;
};
export type Mailer = (message: Message) => Promise<void>;

export function purelymail(user: string, pass: string): Mailer {
  const smtp = nodemailer.createTransport({
    host: "smtp.purelymail.com",
    port: 465,
    secure: true,
    auth: { user, pass },
    tls: { minVersion: "TLSv1.2", rejectUnauthorized: true },
    connectionTimeout: 8000,
    greetingTimeout: 8000,
    socketTimeout: 15000,
    disableFileAccess: true,
    disableUrlAccess: true,
  });
  return async (message) => {
    const outcome = await smtp.sendMail({
      ...message,
      from: { name: "Essoria", address: user },
    });
    if (outcome.accepted.length !== 1 || outcome.rejected.length)
      throw new Error("SMTP rejected");
  };
}

type Copy = [string, string, string, string, string];
const balanceNotice = (remaining: 100 | 50): Copy => [
  `Te quedan ${remaining} envíos en Essoria`,
  `Te quedan ${remaining} envíos`,
  "Si se agota tu saldo, tendrás 15 días para recargar. Después volverás al plan gratis con una cuenta por canal.",
  "Ver saldo y recargar",
  "/app/cuenta#facturacion",
];
const copy: Record<Template, Copy> = {
  balance100: balanceNotice(100),
  balance50: balanceNotice(50),
  balanceEmpty: [
    "Se agotó tu saldo de Essoria",
    "Tienes 15 días para recargar",
    "Tus cuentas siguen conectadas. Puedes leer y recibir mensajes. Recarga para volver a enviar.",
    "Recargar o elegir cuentas",
    "/app/cuenta#facturacion",
  ],
  balanceReminder: [
    "Tu cuenta de Essoria pasará al plan gratis",
    "Últimos días para conservar tus conexiones",
    "Aún puedes recargar para reactivar los envíos y mantener todas tus cuentas conectadas.",
    "Recargar o elegir cuentas",
    "/app/cuenta#facturacion",
  ],
  register: [
    "Confirma tu correo para crear tu cuenta de Essoria",
    "Confirma tu correo",
    "Elige un nombre y una contraseña para activar tu cuenta.",
    "Continuar el registro",
    "/confirmar",
  ],
  login: [
    "Tu enlace de acceso a Essoria",
    "Entra a tu espacio",
    "Solicitaste entrar sin contraseña. Abre el enlace y confirma el acceso en tu navegador.",
    "Iniciar sesión",
    "/acceso",
  ],
  reset: [
    "Crea una nueva contraseña para Essoria",
    "Recupera el acceso",
    "Elige una nueva contraseña. Al guardarla cerraremos las sesiones abiertas de tu cuenta.",
    "Restablecer contraseña",
    "/restablecer",
  ],
  welcome: [
    "Te damos la bienvenida a Essoria",
    "Tu espacio está listo",
    "Ya puedes vincular tu primer número desde Instancias. Después elige qué puede consultar cada agente.",
    "Abrir mi espacio",
    "/app/conexiones",
  ],
  access: [
    "Nuevo inicio de sesión en Essoria",
    "Se inició una sesión",
    "Si fuiste tú, puedes ignorar este aviso. Si no reconoces este acceso, cambia tu contraseña y revisa las conexiones de tu cuenta.",
    "Revisar seguridad",
    "/app/cuenta",
  ],
  changed: [
    "Se actualizó tu contraseña de Essoria",
    "Contraseña actualizada",
    "Cerramos las otras sesiones de tu cuenta. Si no hiciste el cambio, recupera el acceso y revisa tus conexiones.",
    "Recuperar acceso",
    "/recuperar",
  ],
  linked: [
    "Vinculaste Google a Essoria",
    "Google está vinculado",
    "Ahora puedes iniciar sesión en Essoria con tu cuenta de Google. Si no lo solicitaste, revisa los métodos de acceso de tu cuenta.",
    "Revisar cuenta",
    "/app/cuenta",
  ],
  relinkQR: [
    "Vuelve a vincular WhatsApp en Essoria",
    "WhatsApp cerró una sesión",
    "La instancia afectada dejó de recibir y enviar mensajes. En Instancias, abre la alerta y vincula de nuevo el mismo número desde Dispositivos vinculados. Revisa después el acceso de tus agentes.",
    "Abrir instancias",
    "/app/conexiones",
  ],
  relinkMeta: [
    "Renueva el acceso de Meta en Essoria",
    "Un canal de Meta requiere tu atención",
    "Meta dejó de autorizar una de tus conexiones. Abre Conexiones, vuelve a conectar la cuenta indicada y revisa los permisos de tus agentes.",
    "Abrir conexiones",
    "/app/canales",
  ],
  unlinked: [
    "Desvinculaste Google de Essoria",
    "Google se ha desvinculado",
    "Podrás seguir entrando con tu correo. Si no reconoces esta acción, revisa los métodos de acceso de tu cuenta.",
    "Revisar cuenta",
    "/app/cuenta",
  ],
};
export const htmlEsc = (s: string) =>
  s
    .replaceAll("&", "&amp;")
    .replaceAll('"', "&quot;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
export function supportReply(id: string, to: string, text: string): Message {
  const subject = "Soporte de Essoria · Folio " + id;
  return {
    to,
    subject,
    text: text + "\n\n" + subject,
    html: `<p>${htmlEsc(text).replaceAll("\n", "<br>")}</p><p>${htmlEsc(subject)}</p>`,
  };
}
export function renderLetter(origin: string, letter: Letter): Message {
  const { template, to, token, issued } = letter;
  const [subject, heading, body, label, path] = copy[template];
  const detail = letter.deadline
    ? body +
      " Si no recargas antes del " +
      new Date(letter.deadline).toLocaleString("es-MX", {
        dateStyle: "long",
        timeStyle: "medium",
        timeZone: "UTC",
      }) +
      " UTC, pasarás al plan gratis. Elige una cuenta por canal. Se desconectarán las demás sin borrar tu historial. Los 50 envíos gratis empezarán el mes siguiente."
    : template === "register" || template === "welcome"
      ? body +
        (letter.invitation
          ? template === "welcome"
            ? ` Recibiste ${welcomeAmount} créditos sin caducidad. Cada mensaje enviado usa un crédito. Leer y recibir mensajes es gratis.`
            : ` Tu invitación incluye ${welcomeAmount} créditos sin caducidad para cuentas nuevas. Se puede usar una sola vez.`
          : letter.trialDays === 0
            ? ` El plan gratis incluye ${monthlyFree} envíos cada mes, compartidos entre tus canales. No necesitas tarjeta.`
            : ` Tienes ${letter.trialDays ?? plan.trialDays} días de prueba sin tarjeta.`)
      : body;
  const url = origin + path + (token ? "#" + token : "");
  const help = origin + "/contacto";
  const timestamp =
    new Intl.DateTimeFormat("es-MX", {
      dateStyle: "medium",
      timeStyle: "short",
      timeZone: "UTC",
    }).format(issued) + " UTC";
  const note = token
    ? "Este enlace solo se puede usar una vez y vence en 15 minutos. Si no lo pediste, ignora este correo y no compartas el enlace."
    : "Aviso de tu cuenta · " + timestamp;
  const fallback = token
    ? "Si el botón no funciona, copia la dirección completa en tu navegador."
    : "";
  const text = [
    heading,
    detail,
    label + "\n" + url,
    note,
    "Ayuda · " + help,
    "Essoria · KaizenTrick",
  ].join("\n\n");
  const html = mailLayout(
    origin,
    "es",
    subject,
    heading,
    detail,
    label,
    url,
    `<p style="font-size:14px;color:#525b61;line-height:1.55;margin:24px 0">${note}</p>
    ${token ? `<p style="font-size:12px;color:#525b61;line-height:1.55">${fallback}<br><a style="word-break:break-all;color:#235755" href="${htmlEsc(url)}">${htmlEsc(url)}</a></p>` : ""}
    <p style="font-size:13px;border-top:1px solid #e5e7ea;padding-top:21px;margin:0;color:#616970">Essoria · KaizenTrick &nbsp; · &nbsp; <a style="color:#333b40" href="${htmlEsc(help)}">Ayuda</a></p>`,
  );
  return { to, subject, text, html };
}

export function mailLayout(
  origin: string,
  lang: string,
  subject: string,
  heading: string,
  detail: string,
  label: string,
  url: string,
  footer: string,
) {
  return `<!doctype html><html lang="${lang}"><head><meta name="viewport" content="width=device-width"><meta charset="utf-8"><title>${subject}</title></head>
  <body style="background:#f5f6f7;margin:0;padding:28px 12px;color:#131619;font-family:Arial,Helvetica,sans-serif">
    <table role="presentation" align="center" width="100%" cellpadding="0" cellspacing="0" style="background:white;border:1px solid #e1e6e6;max-width:524px;border-radius:20px"><tr><td style="padding:32px 28px">
    <img alt="Essoria" width="121" src="${htmlEsc(origin)}/assets/brand/essoria/v2/essoria-light.png" style="display:block;width:121px;max-width:100%;height:auto">
    <h1 style="font-size:29px;letter-spacing:-1px;margin:32px 0 12px;line-height:1.14">${heading}</h1>
    <p style="line-height:1.6;color:#454e53;margin:0 0 24px">${detail}</p>
    <a href="${htmlEsc(url)}" style="display:inline-block;color:white;background:#121717;padding:15px 20px;border-radius:12px;font-weight:600;text-decoration:none;font-size:15px">${label} &nbsp;→</a>
    ${footer}
    </td></tr></table></body></html>`;
}

// Confidential payloads live only in the encrypted queue until SMTP handoff.
// A network interruption after DATA is ambiguous. Do not repeat that message.
export class Outbox {
  private timer?: NodeJS.Timeout;
  private active?: Promise<void>;
  private stopped = false;
  constructor(
    readonly store: Store,
    readonly origin: string,
    private send?: Mailer,
    private failure?: Failure,
  ) {
    store.db.exec(`CREATE TABLE IF NOT EXISTS mail_outbox(
      id TEXT PRIMARY KEY, template TEXT NOT NULL, created INTEGER NOT NULL,
      due INTEGER NOT NULL, attempts INTEGER NOT NULL DEFAULT 0,
      state TEXT NOT NULL, code INTEGER);
      CREATE INDEX IF NOT EXISTS mail_due ON mail_outbox(state,due);
      UPDATE mail_outbox SET state='uncertain' WHERE state='sending';
      DELETE FROM slots WHERE kind='auth-mail' AND id IN (SELECT id FROM mail_outbox WHERE state='uncertain');`);
    // SQLITE_FULL can roll back the caller's transaction.
    if (!send || store.db.isTransaction) return;
    try {
      store.db.exec(
        "CREATE INDEX IF NOT EXISTS mail_retention ON mail_outbox(created)",
      );
    } catch (error) {
      const sqlite = error as { code?: string; errcode?: number };
      if (sqlite?.code !== "ERR_SQLITE_ERROR" || sqlite.errcode !== 13)
        throw error;
      console.warn(
        "Essoria: insufficient space for mail retention index, retrying on next open",
      );
    }
  }
  get enabled() {
    return !!this.send;
  }
  start() {
    if (!this.send) return;
    this.timer = setInterval(() => this.kick(), 15000);
    this.timer.unref();
    this.kick();
  }
  async stop() {
    this.stopped = true;
    clearInterval(this.timer);
    await this.active;
  }
  track?: Track;
  setup?: SetupHelp;
  cancelAlert(id: string) {
    const row = this.store.db
      .prepare(
        "SELECT s.account FROM slots s JOIN mail_outbox m ON m.id=s.id WHERE s.kind='auth-mail' AND m.id=? AND m.template IN ('relinkQR','relinkMeta') AND m.state='queued'",
      )
      .get(id);
    if (!row) return;
    this.store.remove("auth-mail", String(row.account), id);
    this.store.db
      .prepare("DELETE FROM mail_outbox WHERE id=? AND state='queued'")
      .run(id);
  }
  enqueue(
    to: string,
    template: Template,
    token?: string,
    offer?: number | "invitation",
    deadline?: number,
  ) {
    if (!this.send) return;
    const id = randomUUID(),
      issued = Date.now();
    this.store.put(
      "auth-mail",
      hash(to),
      id,
      {
        to,
        template,
        token,
        issued,
        trialDays: typeof offer === "number" ? offer : undefined,
        invitation: offer === "invitation",
        deadline,
      },
      Math.min(deadline ?? Infinity, issued + (token ? 15 * 60000 : 86400000)),
    );
    this.store.db
      .prepare(
        "INSERT INTO mail_outbox(id,template,created,due,state) VALUES(?,?,?,?,'queued')",
      )
      .run(id, template, issued, issued);
    queueMicrotask(() => this.kick());
    return id;
  }
  cancel(to: string, all: boolean | "balance" = false) {
    const a = hash(to);
    const scope =
      all === "balance"
        ? "m.state='queued' AND m.template IN ('balance100','balance50','balanceEmpty','balanceReminder')"
        : all
          ? "1"
          : "m.template IN ('login','register','reset')";
    const ids = this.store.db
      .prepare(
        `SELECT s.id FROM slots s JOIN mail_outbox m ON s.id=m.id
    WHERE s.kind='auth-mail' AND s.account=? AND ${scope}`,
      )
      .all(a);
    for (const { id } of ids) {
      this.store.db
        .prepare("DELETE FROM mail_outbox WHERE id=?")
        .run(String(id));
      this.store.remove("auth-mail", a, String(id));
    }
  }
  private kick() {
    if (this.stopped || this.active || !this.send) return;
    this.active = this.drain()
      .catch((error) => {
        this.failure?.("mail", "Queue", error);
        console.error("Essoria mail queue unavailable");
      })
      .finally(() => {
        this.active = undefined;
      });
  }
  private async drain() {
    const { db } = this.store;
    db.prepare("DELETE FROM slots WHERE kind='auth-mail' AND expires<=?").run(
      Date.now(),
    );
    db.prepare("DELETE FROM mail_outbox WHERE created<?").run(
      Date.now() - 7 * 86400000,
    );
    this.setup?.expire(Date.now());
    while (!this.stopped) {
      const next = this.store.transaction(() => {
        const job = db
          .prepare(
            `SELECT m.*,s.account FROM (
            SELECT id,attempts,template FROM mail_outbox
            WHERE state='queued' AND due<=?
            ORDER BY template IN ('setup24','setup72'),created LIMIT 1
          ) m LEFT JOIN slots s ON m.id=s.id AND s.kind='auth-mail'`,
          )
          .get(Date.now());
        if (!job) return;
        const id = String(job.id),
          account = String(job.account);
        const template = job.template;
        const setup = template === "setup24" || template === "setup72";
        let deliver: (() => Promise<void>) | undefined;
        if (setup) {
          const prepared = this.setup?.prepare(id, template);
          if (prepared === "defer") return;
          if (prepared) deliver = () => this.send!(prepared);
        } else {
          const letter = this.store.get<Letter>("auth-mail", account, id);
          if (
            letter &&
            (!letter.token ||
              this.store.get("auth-link", account, hash(letter.token)))
          )
            deliver = () => this.send!(renderLetter(this.origin, letter));
        }
        if (
          deliver &&
          !db
            .prepare(
              "UPDATE mail_outbox SET state='sending', attempts=attempts+1 WHERE id=? AND state='queued'",
            )
            .run(id).changes
        )
          return;
        return { job, id, account, deliver, setup };
      });
      if (!next) return;
      const { job, id, account, deliver, setup } = next;
      let state = "expired",
        code: number | null = null;
      if (deliver) {
        try {
          await deliver();
          state = "accepted";
        } catch (error: any) {
          code =
            typeof error?.responseCode === "number" ? error.responseCode : null;
          const retryable =
            (code !== null && code >= 400 && code < 500) ||
            (!setup && ["EDNS", "ECONNECTION"].includes(error?.code));
          state =
            retryable && Number(job.attempts) < 3
              ? "queued"
              : code || retryable
                ? "rejected"
                : "uncertain";
          this.failure?.(
            "mail",
            state === "uncertain"
              ? "DeliveryUnknown"
              : state === "rejected"
                ? "DeliveryRejected"
                : "Provider",
            error,
          );
          console.warn("Essoria SMTP", state, job.template, code ?? "network");
        }
      }
      if (job.template === "relinkQR" || job.template === "relinkMeta") {
        this.track?.({
          event: "alert",
          channel: job.template === "relinkQR" ? "qr" : "meta",
          source: "mail",
          outcome:
            state === "accepted"
              ? "accepted"
              : state === "queued"
                ? "retry"
                : state === "rejected"
                  ? "rejected"
                  : state === "uncertain"
                    ? "uncertain"
                    : "expired",
        });
      }
      this.store.transaction(() => {
        // A stop during a rejected handoff must not resurrect a retry.
        if (
          setup &&
          state === "queued" &&
          !db.prepare("SELECT 1 FROM setup_mail WHERE job=?").get(id)
        )
          state = "cancelled";
        const updated = db
          .prepare(
            "UPDATE mail_outbox SET state=?,code=?,due=? WHERE id=? AND state=?",
          )
          .run(
            state,
            code,
            Date.now() + 30000 * 3 ** Number(job.attempts),
            id,
            deliver ? "sending" : "queued",
          );
        if (!updated.changes || state === "queued") return;
        if (!setup) this.store.remove("auth-mail", account, id);
        else if (state !== "accepted" || job.template === "setup72")
          this.setup?.stopJob(id);
      });
      // Let sign-in requests through even when a backlog only needs cancelling.
      if (setup && !deliver) await setImmediate();
    }
  }
}
