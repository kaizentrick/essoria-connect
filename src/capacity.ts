import { statfsSync } from "node:fs";
import { maxQuantity } from "./plan.js";
import type { Store } from "./store.js";

export const checkoutWindow = 35 * 60_000;

// A registration is cheap. An enabled device, a paid place, or a pending
// Checkout needs headroom. The same line can move between all three states.
export class QrCapacity {
  constructor(
    private store: Store,
    private directory: string,
    readonly limit = 0,
    private reserveMiB = 0,
  ) {
    if (
      ![limit, reserveMiB].every((v) => Number.isSafeInteger(v) && v >= 0) ||
      limit > maxQuantity ||
      (reserveMiB > 0 && limit === 0)
    )
      throw new Error("Configuración de capacidad QR no válida.");
    store.db.exec(`
      CREATE TABLE IF NOT EXISTS qr_commitments(
        user_id TEXT PRIMARY KEY REFERENCES customers(id) ON DELETE CASCADE,
        subscribed INTEGER NOT NULL DEFAULT 0,
        requested INTEGER NOT NULL DEFAULT 0, expires INTEGER NOT NULL DEFAULT 0
      );
      CREATE INDEX IF NOT EXISTS reserved_company ON customers(billing_quantity) WHERE billing_quantity>0;
      CREATE INDEX IF NOT EXISTS account_in_use ON accounts(id) WHERE autostart=1 OR state='open' OR (self_jid IS NOT NULL AND state IN ('paused','replaced'));
    `);
  }

  private space() {
    if (!this.reserveMiB) return true;
    try {
      const disk = statfsSync(this.directory);
      return disk.bavail * disk.bsize >= this.reserveMiB * 1048576;
    } catch {
      return false;
    }
  }

  private read(company?: string, account?: string) {
    const now = Date.now();
    const result = this.store.db
      .prepare(
        `
      WITH devices AS (
        SELECT a.id AS device,COALESCE(p.id,n.customer) AS company,a.state
        FROM accounts a
        LEFT JOIN customers p ON p.account=a.id
        LEFT JOIN company_numbers n ON n.account=a.id
        WHERE a.autostart=1 OR a.state='open' OR (a.self_jid IS NOT NULL AND a.state IN ('paused','replaced'))
      ), claims AS (
        SELECT d.company,COUNT(*) AS qty,COUNT(*) AS devices,
          SUM(d.device=?) AS present
        FROM devices d LEFT JOIN customers c ON c.id=d.company
        WHERE d.state NOT IN ('paused','replaced') OR d.company IS NULL
          OR c.owner_access=1 OR c.trial_until>? OR c.paid_until>?
        GROUP BY d.company
        UNION ALL SELECT id,billing_quantity,0,0 FROM customers
          WHERE billing_quantity>0 AND paid_until>?
        UNION ALL SELECT user_id,quantity,0,0 FROM billing_attempts
          WHERE session IS NOT NULL OR id NOT LIKE 'essoria-qr-%' OR created>?
        UNION ALL SELECT user_id,MAX(subscribed,CASE WHEN expires>? THEN requested ELSE 0 END),0,0
          FROM qr_commitments
      ), totals AS (
        SELECT company,MAX(qty) AS seats,MAX(devices) AS devices,MAX(present) AS present
        FROM claims GROUP BY company
      )
      SELECT COALESCE(SUM(seats),0) AS used,COALESCE(SUM(devices),0) AS devices,
        COALESCE(MAX(CASE WHEN company=? THEN seats ELSE 0 END),0) AS own,
        COALESCE(MAX(CASE WHEN company=? THEN devices ELSE 0 END),0) AS ownDevices,
        COALESCE(MAX(present),0) AS present FROM totals
    `,
      )
      .get(
        account ?? "",
        now,
        now,
        now,
        now - checkoutWindow - 60_000,
        now,
        company ?? "",
        company ?? "",
      )!;
    const used = Number(result.used);
    const diskReady = this.space();
    return {
      used,
      limit: this.limit,
      devices: Number(result.devices),
      available: diskReady ? Math.max(0, this.limit - used) : 0,
      diskReady,
      own: Number(result.own),
      ownDevices: Number(result.ownDevices),
      present: !!result.present,
    };
  }

  status() {
    if (!this.limit) return undefined;
    const { used, devices, available, limit, diskReady } = this.read();
    return { used, devices, available, limit, diskReady };
  }

  maximum(company: string) {
    if (!this.limit) return maxQuantity;
    const { own, available } = this.read(company);
    return Math.min(maxQuantity, own + available);
  }

  private unavailable() {
    return Object.assign(
      new Error(
        "No hay espacio para más números QR en este momento. Vuelve a intentarlo más tarde o contacta a soporte. No se realizó ningún cobro.",
      ),
      { status: 409 },
    );
  }

  beforePairing(account: string, company?: string) {
    if (!this.limit) return;
    // Active autostart devices already count toward capacity, even at the limit.
    if (
      this.store.db
        .prepare(
          "SELECT 1 FROM accounts WHERE id=? AND autostart=1 AND state NOT IN ('paused','replaced')",
        )
        .get(account)
    )
      return;
    const { present, own, ownDevices, available } = this.read(company, account);
    if (!present && ownDevices >= own && !available) throw this.unavailable();
  }

  checkOrder(company: string, quantity: number) {
    if (quantity > this.maximum(company)) throw this.unavailable();
  }

  // A portal link does not grant access. Reserve its possible increase before
  // handing off to Stripe. Other tabs must still cover the largest open offer.
  reserveChange(company: string, quantity: number) {
    if (!this.limit) return;
    return this.store.transaction(() => {
      this.checkOrder(company, quantity);
      const now = Date.now();
      const previous = this.store.db
        .prepare("SELECT requested,expires FROM qr_commitments WHERE user_id=?")
        .get(company);
      this.store.db
        .prepare(
          `
        INSERT INTO qr_commitments(user_id,requested,expires) VALUES(?,?,?)
        ON CONFLICT(user_id) DO UPDATE SET
          requested=MAX(excluded.requested,CASE WHEN expires>? THEN requested ELSE 0 END),
          expires=excluded.expires
      `,
        )
        .run(company, quantity, now + 86400000, now);
      // A failed portal creation could not have handed out a new link.
      // Do not touch subscription changes received while waiting on Stripe.
      return () =>
        this.store.db
          .prepare(
            "UPDATE qr_commitments SET requested=?,expires=? WHERE user_id=? AND expires=?",
          )
          .run(
            previous?.requested ?? 0,
            previous?.expires ?? 0,
            company,
            now + 86400000,
          );
    });
  }

  // Only the verified Stripe subscription changes the committed quantity.
  // Pending or disputed payments can still be resolved. Holding a place must
  // never grant access before the invoice itself is paid.
  reconcile(company: string, quantity: number) {
    const db = this.store.db;
    if (!quantity) {
      db.prepare("DELETE FROM qr_commitments WHERE user_id=?").run(company);
      return;
    }
    db.prepare(
      `
      INSERT INTO qr_commitments(user_id,subscribed) VALUES(?,?)
      ON CONFLICT(user_id) DO UPDATE SET subscribed=excluded.subscribed,
        requested=CASE WHEN requested<=excluded.subscribed THEN 0 ELSE requested END
    `,
    ).run(company, quantity);
  }
}
