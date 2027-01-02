import { locale } from "./locale.js";
import type { Request, Response } from "express";
import { z } from "zod";
import type { Diagnostics } from "./diagnostics.js";
import { supportReply, type Mailer } from "./mail.js";
import type { Store } from "./store.js";

export const metaAccessRequest =
  "Acceso temprano a Meta. Quiero probar Instagram, Messenger o WhatsApp Business en Essoria.";

const status = z.enum(["open", "in_progress", "resolved"]);
const query = z.union([
  z.strictObject({ summary: z.literal("1") }),
  z.strictObject({
    status: z.enum([...status.options, "all"]).default("all"),
    topic: z.literal("meta").optional(),
    before: z
      .string()
      .regex(/^\d{1,15}\.\d{1,15}$/)
      .optional(),
  }),
]);
const version = { id: z.uuid(), updated: z.int().nonnegative() };
const setStatus = z.strictObject({ ...version, status });
const reply = z.strictObject({
  ...version,
  text: z
    .string()
    .trim()
    .min(1)
    .max(4000)
    .regex(/^[^\0]+$/),
});
type Reply = {
  text: string;
  created: number;
  state: "accepted" | "unknown" | "sending";
};
const tickets = `FROM support_requests r LEFT JOIN support_progress p ON r.id=p.id`;

export class Support {
  private pending = new Map<string, Promise<boolean>>();
  constructor(
    private store: Store,
    private mailer: Mailer | undefined,
    private diagnostics: Diagnostics,
  ) {
    // Earlier releases insert four unnamed values into support_requests.
    store.db.exec(`
      CREATE INDEX IF NOT EXISTS support_created ON support_requests(created);
      CREATE TABLE IF NOT EXISTS support_locales(
        id TEXT PRIMARY KEY REFERENCES support_requests(id) ON DELETE CASCADE,
        locale TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS support_progress(
        id TEXT PRIMARY KEY REFERENCES support_requests(id) ON DELETE CASCADE,
        status TEXT NOT NULL, updated INTEGER NOT NULL);
      CREATE TRIGGER IF NOT EXISTS support_cleanup AFTER DELETE ON support_requests BEGIN
        DELETE FROM slots WHERE kind='support-replies' AND account='' AND id=old.id;
      END;`);
  }
  private replies(id: string) {
    return this.store.get<Reply[]>("support-replies", "", id) ?? [];
  }
  list = (req: Request, res: Response) => {
    const parsed = query.safeParse(req.query);
    if (!parsed.success)
      return void res.status(400).json({ error: "Filtro no válido." });
    const { db } = this.store;
    // The foreign key binds each non-null progress ID to one ticket. Others start open.
    const counts = db
      .prepare(
        `SELECT
      (SELECT COUNT(*) FROM support_requests) - COUNT(*) AS open,
      COUNT(*) FILTER (WHERE p.status='in_progress') AS in_progress,
      COUNT(*) FILTER (WHERE p.status='resolved') AS resolved
      FROM support_progress p WHERE p.id IS NOT NULL AND p.status<>'open'`,
      )
      .get();
    if ("summary" in parsed.data) return void res.json({ counts });
    const { status, before, topic } = parsed.data;
    const [created, row] = before?.split(".").map(Number) ?? [];
    const size = 25;
    // A short page has to exhaust the ticket index. Only explicit statuses
    // can start from progress rows instead, since open tickets may lack one.
    const from =
      !before &&
      (status === "in_progress" || status === "resolved") &&
      Number(counts![status]) <= size
        ? "FROM support_progress p CROSS JOIN support_requests r ON r.id=p.id"
        : tickets;
    const rows = db
      .prepare(
        `SELECT r.rowid, r.id, r.email, r.message, r.created,
        COALESCE(p.status,'open') AS status, COALESCE(p.updated,r.created) AS updated
        ${from} WHERE (r.created,r.rowid)<(?,?) AND (?='all' OR COALESCE(p.status,'open')=?)
        AND (? IS NULL OR r.message=?)
        ORDER BY r.created DESC,r.rowid DESC LIMIT ?`,
      )
      .all(
        created ?? Number.MAX_SAFE_INTEGER,
        row ?? Number.MAX_SAFE_INTEGER,
        status,
        status,
        topic ?? null,
        metaAccessRequest,
        size + 1,
      );
    const last = rows[size - 1];
    const requests = rows.slice(0, size).map(({ rowid, ...ticket }) => {
      const id = String(ticket.id);
      const replies = this.replies(id);
      const latest = replies.at(-1);
      if (latest && this.pending.has(id)) latest.state = "sending";
      return { ...ticket, replies };
    });
    this.diagnostics.track({
      event: "support",
      source: "web",
      target: "dashboard",
      outcome: "ok",
    });
    res.json({
      requests,
      counts,
      canReply: !!this.mailer,
      next: rows.length > size && last ? `${last.created}.${last.rowid}` : null,
    });
  };
  change = async (req: Request, res: Response) => {
    const action = req.params.action;
    if (action !== "status" && action !== "reply")
      return void res.status(404).json({ error: "Acción no disponible." });
    const parsed = (action === "status" ? setStatus : reply).safeParse(
      req.body,
    );
    if (!parsed.success)
      return void res
        .status(400)
        .json({ error: "Revisa los datos de la solicitud." });
    const input = parsed.data;
    const { id, updated } = input;
    const { db } = this.store;
    const change = this.store.transaction(() => {
      this.store.assertLease();
      const ticket = db
        .prepare(
          `SELECT r.email, COALESCE(p.status,'open') AS status,
         COALESCE(p.updated,r.created) AS updated ${tickets} WHERE r.id=?`,
        )
        .get(id);
      if (!ticket) return { code: 404, error: "El folio no existe." };
      if (ticket.updated !== updated || this.pending.has(id))
        return {
          code: 409,
          error:
            "La solicitud cambió. Actualiza la bandeja antes de continuar.",
        };
      const created = Math.max(updated + 1, Date.now());
      let delivery;
      if ("text" in input) {
        if (ticket.status === "resolved")
          return { code: 409, error: "Reabre el folio antes de responder." };
        const to = z.email().max(200).safeParse(ticket.email);
        if (!to.success || !this.mailer)
          return {
            code: 503,
            error: "No se puede enviar correo a este folio.",
          };
        const history = this.replies(id);
        const previous = history.at(-1);
        if (previous?.state === "unknown")
          return {
            code: 409,
            error: "El envío anterior quedó sin confirmar. No lo repitas.",
          };
        if (previous?.text === input.text)
          return { code: 409, error: "Ya se envió esta respuesta." };
        // Reserve before SMTP. A crash during handoff must never replay this email.
        history.push({ text: input.text, created, state: "unknown" });
        this.store.put("support-replies", "", id, history);
        delivery = { to: to.data, history };
      }
      db.prepare(
        `INSERT INTO support_progress(id,status,updated) VALUES(?,?,?)
        ON CONFLICT(id) DO UPDATE SET status=excluded.status,updated=excluded.updated`,
      ).run(
        id,
        "status" in input ? input.status : status.parse(ticket.status),
        created,
      );
      return { delivery };
    });
    if (change.code)
      return void res.status(change.code).json({ error: change.error });
    if (change.delivery) {
      const job = this.send(id, change.delivery.to, change.delivery.history);
      this.pending.set(id, job);
      try {
        if (!(await job)) {
          this.diagnostics.request(req, new Error(), "DeliveryUnknown");
          return void res
            .status(502)
            .json({ error: "No pudimos confirmar el envío. No lo repitas." });
        }
      } finally {
        this.pending.delete(id);
      }
    } else {
      this.diagnostics.track({
        event: "support",
        source: "web",
        target: "dashboard",
        outcome: "updated",
      });
    }
    res.json({ ok: true });
  };
  private async send(id: string, to: string, history: Reply[]) {
    const latest = history.at(-1)!;
    try {
      const language = this.store.db
        .prepare("SELECT locale FROM support_locales WHERE id=?")
        .get(id);
      await this.mailer!(
        supportReply(id, to, latest.text, locale(language?.locale)),
      );
      this.store.assertLease();
      latest.state = "accepted";
      this.store.put("support-replies", "", id, history);
    } catch {
      this.diagnostics.track({
        event: "support",
        source: "mail",
        target: "dashboard",
        outcome: "uncertain",
        reason: "unknown_delivery",
      });
      return false;
    }
    this.diagnostics.track({
      event: "support",
      source: "mail",
      target: "dashboard",
      outcome: "accepted",
    });
    return true;
  }
  async stop() {
    await Promise.allSettled(this.pending.values());
  }
}
