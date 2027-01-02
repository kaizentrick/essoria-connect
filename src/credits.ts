import { addLocaleColumn } from "./locale.js";
import { createHmac } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { monthlyFree, welcomeCredits } from "./plan.js";
import type { Outbox } from "./mail.js";

const day = 86400000;
export type Grace = {
  user_id: string;
  ends: number;
  converted: number;
  whatsapp: string | null;
  messenger: string | null;
  instagram: string | null;
};

// One writer serves QR and Meta. Reserve in the same transaction as the send,
// then settle only an operation we actually submitted from this workspace.
export class Credits {
  private db: DatabaseSync;
  constructor(private outbox: Outbox) {
    this.db = outbox.store.db;
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS invitation_credits(
        email_key BLOB PRIMARY KEY NOT NULL,google_key BLOB UNIQUE,
        user_id TEXT UNIQUE REFERENCES customers(id) ON DELETE SET NULL,
        credits INTEGER NOT NULL CHECK(credits>0));
      CREATE TABLE IF NOT EXISTS message_orders(
        id TEXT PRIMARY KEY,user_id TEXT NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
        messages INTEGER NOT NULL,cents INTEGER NOT NULL,created INTEGER NOT NULL,
        session TEXT UNIQUE,intent TEXT UNIQUE,state TEXT NOT NULL DEFAULT 'open',
        credited INTEGER NOT NULL DEFAULT 0,blocked TEXT);
      CREATE INDEX IF NOT EXISTS message_owner ON message_orders(user_id,state);
      CREATE UNIQUE INDEX IF NOT EXISTS message_pending ON message_orders(user_id)
        WHERE state IN ('open','processing');
      CREATE TABLE IF NOT EXISTS message_sends(
        id TEXT PRIMARY KEY,user_id TEXT NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
        cycle TEXT NOT NULL,accepted INTEGER NOT NULL DEFAULT 0);
      CREATE INDEX IF NOT EXISTS message_usage ON message_sends(user_id,cycle,accepted);
      UPDATE message_sends SET accepted=-1 WHERE accepted=0;
      CREATE TABLE IF NOT EXISTS message_grace(
        user_id TEXT PRIMARY KEY REFERENCES customers(id) ON DELETE CASCADE,
        ends INTEGER NOT NULL, warned INTEGER NOT NULL DEFAULT 0,
        converted INTEGER NOT NULL DEFAULT 0,
        whatsapp TEXT, messenger TEXT, instagram TEXT);
      CREATE INDEX IF NOT EXISTS message_deadline ON message_grace(ends) WHERE converted=0;
    `);
    addLocaleColumn(this.db, "message_orders");
  }

  grace(user: string) {
    return this.db
      .prepare("SELECT * FROM message_grace WHERE user_id=?")
      .get(user) as Grace | undefined;
  }

  // Refunds can exhaust a balance too. Pending sends never start this clock.
  adjusted(user: string, email: string, added: boolean) {
    if (added) {
      this.db.prepare("DELETE FROM message_grace WHERE user_id=?").run(user);
      this.outbox.cancel(email, "balance");
    }
    const { cycle, total, used } = this.balance(user);
    if (cycle === "paid" && used >= total) this.exhausted(user);
  }

  private exhausted(user: string) {
    const ends = Date.now() + 15 * day;
    if (
      this.db
        .prepare(
          "INSERT OR IGNORE INTO message_grace(user_id,ends) VALUES(?,?)",
        )
        .run(user, ends).changes
    )
      this.notice(user, ends, false);
  }

  due() {
    const now = Date.now();
    return this.db
      .prepare(
        "SELECT * FROM message_grace WHERE converted=0 AND ends<=? AND (warned=0 OR ends<=?)",
      )
      .all(now + 3 * day, now) as Grace[];
  }

  notice(user: string, ends: number, reminder: boolean) {
    // The preceding customer's provider check may have yielded to a recharge.
    if (
      reminder &&
      !this.db
        .prepare(
          "UPDATE message_grace SET warned=1 WHERE user_id=? AND ends=? AND warned=0 AND converted=0",
        )
        .run(user, ends).changes
    )
      return;
    const row = this.db
      .prepare("SELECT email FROM customers WHERE id=? AND owner_access=0")
      .get(user);
    if (row?.email)
      this.outbox.enqueue(
        String(row.email),
        reminder ? "balanceReminder" : "balanceEmpty",
        undefined,
        undefined,
        ends,
      );
  }

  // Only verified registrations reach this point. Retain the redemption, not
  // the email or Google identifier, when the customer deletes the account.
  private keys(email: string, masterKey: Buffer, google?: string) {
    let [address = "", domain] = email.split("@");
    if (domain === "gmail.com" || domain === "googlemail.com") {
      address = address.split("+")[0]!.replaceAll(".", "");
      domain = "gmail.com";
    }
    const key = (id: string) =>
      createHmac("sha256", masterKey)
        .update("essoria:invitation:" + id)
        .digest();
    return [
      key("email:" + address + "@" + domain),
      google ? key("google:" + google) : null,
    ] as const;
  }

  eligible(email: string, masterKey: Buffer, google?: string) {
    return !this.db
      .prepare(
        "SELECT 1 FROM invitation_credits WHERE email_key=? OR google_key=?",
      )
      .get(...this.keys(email, masterKey, google));
  }

  redeem(user: string, email: string, masterKey: Buffer, google?: string) {
    return (
      this.db
        .prepare(
          "INSERT INTO invitation_credits(email_key,google_key,user_id,credits) VALUES(?,?,?,?) ON CONFLICT DO NOTHING",
        )
        .run(...this.keys(email, masterKey, google), user, welcomeCredits)
        .changes === 1
    );
  }

  private prepaid(user: string) {
    return this.db
      .prepare(
        `SELECT SUM(amount) AS total FROM (
           SELECT CASE WHEN blocked IS NULL THEN credited ELSE 0 END AS amount
           FROM message_orders WHERE user_id=? AND state='paid'
           UNION ALL SELECT credits FROM invitation_credits WHERE user_id=?
         )`,
      )
      .get(user, user)!.total as number | null;
  }

  free(user: string) {
    return this.prepaid(user) === null || this.grace(user)?.converted === 1;
  }

  balance(user: string) {
    const grace = this.grace(user);
    const paid = grace?.converted ? null : this.prepaid(user);
    const now = new Date();
    const wait =
      !!grace?.converted &&
      new Date(grace.ends).toISOString().slice(0, 7) ===
        now.toISOString().slice(0, 7);
    const cycle = paid === null ? now.toISOString().slice(0, 7) : "paid";
    const { used, pending } = this.db
      .prepare(
        "SELECT COUNT(*) FILTER (WHERE accepted=1) AS used, COUNT(*) FILTER (WHERE accepted=0) AS pending FROM message_sends WHERE user_id=? AND cycle=? AND accepted>=0",
      )
      .get(user, cycle)!;
    const total = wait ? 0 : (paid ?? monthlyFree);
    return {
      graceEnds: grace && !grace.converted ? grace.ends : null,
      waiting: wait,
      cycle,
      total,
      used: Number(used),
      pending: Number(pending),
      remaining: Math.max(0, total - Number(used) - Number(pending)),
      renews:
        paid === null
          ? Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1)
          : null,
    };
  }

  reserve(user: string, id: string) {
    const balance = this.balance(user);
    if (!balance.remaining)
      throw Object.assign(
        new Error(
          balance.renews
            ? "Sin envíos disponibles. Espera la renovación mensual o recarga en Mi cuenta."
            : "Sin saldo para enviar. Recarga mensajes en Mi cuenta.",
        ),
        { status: 429, code: "message_limit" },
      );
    this.db
      .prepare("INSERT INTO message_sends(id,user_id,cycle) VALUES(?,?,?)")
      .run(id, user, balance.cycle);
  }

  // A delayed acknowledgement may resolve an uncertain send, never debit it twice.
  settle(id: string, accepted: boolean) {
    const send = this.db
      .prepare(
        "SELECT user_id,cycle FROM message_sends WHERE id=? AND accepted<>1",
      )
      .get(id);
    if (!send) return;
    this.outbox.store.transaction(() => {
      this.db
        .prepare("UPDATE message_sends SET accepted=? WHERE id=?")
        .run(accepted ? 1 : -1, id);
      if (!accepted || send.cycle !== "paid") return;
      // Only confirmed debits cross a threshold. Concurrent reservations can fail.
      const user = String(send.user_id);
      const { total, used, cycle } = this.balance(user);
      if (cycle !== "paid") return;
      const left = total - used;
      if (left === 0) return this.exhausted(user);
      if (left !== 100 && left !== 50) return;
      const owner = this.db
        .prepare("SELECT email FROM customers WHERE id=?")
        .get(user);
      if (owner?.email)
        this.outbox.enqueue(
          String(owner.email),
          left === 100 ? "balance100" : "balance50",
        );
    });
  }
}
