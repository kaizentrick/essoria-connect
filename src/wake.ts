import type { Failure } from "./diagnostics.js";
import https from "node:https";
import { lookup } from "node:dns";
import { isIP } from "node:net";
import { createHmac, randomUUID } from "node:crypto";
import ipaddr from "ipaddr.js";
import { z } from "zod";
import type { Store, StoredMessage } from "./store.js";

export const wakeSettings = z
  .object({
    url: z.string().url().max(2048).optional(),
    cursorKey: z.string().max(4096).optional(),
    mode: z.enum(["all", "new", "contacts"]),
    contacts: z.array(z.string().regex(/^\+?[1-9]\d{5,14}$/)).max(100),
    signingKey: z.string().max(256).optional(),
  })
  .strict();
type SettingsInput = z.infer<typeof wakeSettings>;
type Settings = SettingsInput & { url: string };

function isCursorWebhook(url: URL) {
  return (
    url.origin === "https://api2.cursor.sh" &&
    /^\/automations\/webhook\/[A-Za-z0-9_-]+\/?$/.test(url.pathname) &&
    !url.search
  );
}

function cursorToken(input: string) {
  if (/[\r\n]/.test(input))
    throw new Error("Pega únicamente la cabecera de autorización de Cursor.");
  const token = input
    .trim()
    .replace(/^(?:Authorization:[ \t]*)?Bearer[ \t]+/i, "");
  if (!/^[A-Za-z0-9._~+/-]+=*$/.test(token))
    throw new Error(
      "Copia la clave del webhook desde tu automatización de Cursor.",
    );
  return token;
}
export function receiver(value: string) {
  const u = new URL(value);
  if (
    u.protocol !== "https:" ||
    u.port ||
    u.username ||
    u.password ||
    u.hash ||
    isIP(u.hostname.replace(/^\[|\]$/g, "")) ||
    !u.hostname.includes(".")
  )
    throw new Error("Usa una URL HTTPS pública con nombre de dominio.");
  return u;
}
export function signatureHeaders(
  body: string,
  id: string,
  key?: string,
  signedAt = Date.now(),
): Record<string, string> {
  if (!key) return {};
  if (key.startsWith("whsec_")) {
    const timestamp = String(Math.floor(signedAt / 1000));
    const signature = createHmac("sha256", Buffer.from(key.slice(6), "base64"))
      .update(id + "." + timestamp + "." + body)
      .digest("base64");
    return {
      "webhook-id": id,
      "webhook-timestamp": timestamp,
      "webhook-signature": "v1," + signature,
    };
  }
  return {
    "X-Essoria-Signature":
      "sha256=" + createHmac("sha256", key).update(body).digest("hex"),
  };
}
export type HookResponse = { status: number; body: string };
export async function postWebhook(
  url: string,
  body: string,
  headers: Record<string, string>,
  readBody = false,
): Promise<HookResponse> {
  return new Promise((resolve, reject) => {
    const req = https.request(
      receiver(url),
      {
        method: "POST",
        agent: false,
        family: 4,
        signal: AbortSignal.timeout(6000),
        lookup(host, opts, done) {
          lookup(host, { all: true }, (err, rows) => {
            if (
              err ||
              !rows.length ||
              rows.some((r) => ipaddr.parse(r.address).range() !== "unicast")
            )
              return done(new Error("Destino no público"), "", 4);
            const r = rows.find((r) => r.family === 4);
            if (!r) return done(new Error("Sin dirección IPv4 pública"), "", 4);
            done(null, r.address, r.family);
          });
        },
        headers: {
          "Content-Type": "application/json",
          "Content-Length": Buffer.byteLength(body),
          ...headers,
        },
      },
      (res) => {
        const status = res.statusCode ?? 0;
        if (!readBody || status < 200 || status >= 300) {
          res.destroy();
          resolve({ status, body: "" });
          return;
        }
        const chunks: Buffer[] = [];
        let size = 0;
        res.on("error", reject);
        res.on("data", (chunk: Buffer) => {
          size += chunk.length;
          if (size > 4096) {
            res.destroy();
            reject(new Error("Respuesta demasiado grande"));
          } else chunks.push(chunk);
        });
        res.on("end", () =>
          resolve({ status, body: Buffer.concat(chunks).toString("utf8") }),
        );
      },
    );
    req.on("error", reject);
    req.end(body);
  });
}
export async function deliverWake(
  s: Settings,
  event: { eventId: unknown; [key: string]: unknown },
  post = postWebhook,
) {
  const cursor = isCursorWebhook(receiver(s.url));
  const id = String(event.eventId);
  const body = JSON.stringify(
    cursor
      ? {
          ...event,
          context:
            "Llegó un WhatsApp. Consulta el mensaje en Essoria por MCP con los campos account, chat y messageId de este aviso.",
        }
      : event,
  );
  let headers: Record<string, string>;
  if (cursor) {
    if (!s.cursorKey) throw new Error("Falta la clave del webhook de Cursor.");
    headers = { Authorization: "Bearer " + s.cursorKey, "Idempotency-Key": id };
  } else {
    headers = signatureHeaders(body, id, s.signingKey);
  }
  const response = await post(s.url, body, headers);
  if (response.status < 200 || response.status >= 300)
    throw new Error("Receptor no confirmó");
}

export class Wake {
  private readonly addNumbers;
  private readonly validNumber;
  private timer?: NodeJS.Timeout;
  private running?: Promise<void>;
  constructor(
    private store: Store,
    private send = deliverWake,
    private failure?: Failure,
  ) {
    store.db.exec(`
      CREATE TABLE IF NOT EXISTS wake_queue(id TEXT PRIMARY KEY,connection TEXT,account TEXT REFERENCES accounts(id) ON DELETE CASCADE,chat TEXT,message TEXT,attempt INTEGER,due INTEGER);
      CREATE INDEX IF NOT EXISTS wake_due ON wake_queue(due);
      CREATE TEMP TABLE IF NOT EXISTS wake_numbers(id TEXT,account TEXT,PRIMARY KEY(id,account)) WITHOUT ROWID;
      CREATE TEMP TRIGGER IF NOT EXISTS wake_grant_written AFTER INSERT ON main.slots WHEN NEW.kind='access-key'
        BEGIN DELETE FROM wake_numbers WHERE id=NEW.id; END;
      CREATE TEMP TRIGGER IF NOT EXISTS wake_grant_removed AFTER DELETE ON main.slots WHEN OLD.kind IN ('wake','access-key')
        BEGIN DELETE FROM wake_numbers WHERE id=OLD.id; END;
      CREATE TEMP TRIGGER IF NOT EXISTS wake_grant_updated AFTER UPDATE ON main.slots WHEN OLD.kind='access-key' OR NEW.kind='access-key'
        BEGIN DELETE FROM wake_numbers WHERE id IN (OLD.id,NEW.id); END;
    `);
    this.validNumber = store.db.prepare(
      "SELECT 1 FROM accounts WHERE id=? AND epoch=?",
    );
    this.addNumbers = store.db.prepare(
      "INSERT OR IGNORE INTO wake_numbers SELECT ?,json_extract(value,'$.id') FROM json_each(?)",
    );
  }
  private allowed(connection: string, account: string, remember = false) {
    const grant = this.store.get<any>("access-key", "", connection);
    if (!grant || !grant.permissions.includes("read")) return false;
    const selected = grant.numbers ?? [
      { id: grant.accountId, epoch: grant.epoch },
    ];
    // Only narrow candidates. Every enqueue and delivery still checks the current grant.
    if (remember) this.addNumbers.run(connection, JSON.stringify(selected));
    return (
      selected.some((n: any) => n.id === account) &&
      selected.every((n: any) => this.validNumber.get(n.id, n.epoch))
    );
  }
  configure(id: string, input: SettingsInput | null) {
    let settings: Settings | null = null;
    if (input) {
      const saved = this.store.get<Settings>("wake", "", id);
      const address = input.url ?? saved?.url;
      if (!address) throw new Error("Pega la URL del webhook de tu agente.");
      const url = receiver(address);
      const previous =
        saved && receiver(saved.url).href === url.href ? saved : undefined;
      if (input.mode === "contacts" && !input.contacts.length)
        throw new Error("Indica al menos un contacto.");
      settings = { url: url.href, mode: input.mode, contacts: input.contacts };
      if (isCursorWebhook(url)) {
        if (input.signingKey)
          throw new Error("Cursor necesita la clave de su webhook.");
        const key = input.cursorKey ?? previous?.cursorKey;
        if (!key) throw new Error("Falta la clave del webhook de Cursor.");
        settings.cursorKey = cursorToken(key);
      } else {
        if (url.hostname === "api2.cursor.sh" || input.cursorKey)
          throw new Error(
            "Pega la URL completa del webhook de Cursor Automations.",
          );
        settings.signingKey = input.signingKey ?? previous?.signingKey;
      }
    }
    this.store.transaction(() => {
      this.store.db
        .prepare("DELETE FROM wake_queue WHERE connection=?")
        .run(id);
      if (settings) this.store.put("wake", "", id, settings);
      else this.store.remove("wake", "", id);
    });
  }
  settings(id: string) {
    const s = this.store.get<Settings>("wake", "", id);
    if (!s) return null;
    const url = receiver(s.url);
    return {
      mode: s.mode,
      contacts: s.contacts,
      host: url.hostname,
      ...(isCursorWebhook(url) ? { hasCursorKey: !!s.cursorKey } : {}),
      ...(s.signingKey ? { hasSigningKey: true } : {}),
    };
  }
  enqueue(account: string, m: StoredMessage, newChat: boolean) {
    const chat = this.store.canonical(account, m.chatId);
    for (const row of this.store.db
      .prepare(
        `SELECT s.id,n.account FROM slots s LEFT JOIN wake_numbers n ON n.id=s.id
        WHERE s.kind='wake' AND (n.account IS NULL OR n.account=?)`,
      )
      .all(account)) {
      const id = String(row.id),
        cold = row.account === null;
      // Learn the grant's numbers once, even when this message won't match.
      if (cold && !this.allowed(id, account, true)) continue;
      const s = this.store.get<Settings>("wake", "", id);
      if (!s || (s.mode === "new" && !newChat)) continue;
      if (!cold && !this.allowed(id, account)) continue;
      const sender = this.store.canonical(account, m.participant ?? m.chatId);
      if (
        s.mode === "contacts" &&
        !s.contacts.some(
          (n) =>
            this.store.canonical(
              account,
              n.replace(/^\+/, "") + "@s.whatsapp.net",
            ) === sender ||
            n.replace(/^\+/, "") + "@s.whatsapp.net" ===
              (m.participantAlt ?? m.remoteJidAlt),
        )
      )
        continue;
      this.store.db
        .prepare("INSERT INTO wake_queue VALUES(?,?,?,?,?,0,?)")
        .run(randomUUID(), id, account, chat, m.id, Date.now());
    }
  }
  async drain() {
    const queued = this.store.db.prepare("SELECT * FROM wake_queue WHERE id=?");
    for (const row of this.store.db
      .prepare("SELECT id FROM wake_queue WHERE due<=? ORDER BY due LIMIT 10")
      .all(Date.now())) {
      // A settings change may discard other queued events while a delivery is in flight.
      const r = queued.get(row.id!);
      if (!r) continue;
      const id = String(r.connection),
        s = this.store.get<Settings>("wake", "", id);
      try {
        if (s && this.allowed(id, String(r.account)))
          await this.send(s, {
            type: "whatsapp.message.received",
            eventId: r.id,
            account: r.account,
            chat: r.chat,
            messageId: r.message,
          });
      } catch (error) {
        const attempt = Number(r.attempt) + 1;
        if (attempt < 6) {
          this.store.db
            .prepare("UPDATE wake_queue SET attempt=?,due=? WHERE id=?")
            .run(attempt, Date.now() + 1000 * 2 ** attempt, String(r.id));
          continue;
        }
        this.failure?.("worker", "DeliveryRejected", error);
      }
      this.store.db
        .prepare("DELETE FROM wake_queue WHERE id=?")
        .run(String(r.id));
    }
  }
  start() {
    this.timer = setInterval(() => {
      this.running ??= this.drain()
        .catch((error) => this.failure?.("worker", "Queue", error))
        .finally(() => {
          this.running = undefined;
        });
    }, 500);
    this.timer.unref();
  }
  async stop() {
    clearInterval(this.timer);
    await this.running;
  }
}
