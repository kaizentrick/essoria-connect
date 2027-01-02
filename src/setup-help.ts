import { opaque } from "./identity.js";
import type { Portal } from "./portal.js";
import { renderSetupMail, type SetupStage } from "./setup-mail.js";
import { hash } from "./store.js";

const hour = 3_600_000;
const grace = 6 * hour;
const delays = { setup24: 24 * hour, setup72: 72 * hour };
const jobId = (stage: SetupStage, user: string, email: string) =>
  hash(stage + ":" + user + ":" + email);

export class SetupHelp {
  constructor(private portal: Portal) {
    const { db } = portal.store;
    db.exec(`CREATE TABLE IF NOT EXISTS setup_mail(
      job TEXT PRIMARY KEY REFERENCES mail_outbox(id) ON DELETE CASCADE,
      user_id TEXT NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
      stop_hash TEXT UNIQUE);
      CREATE INDEX IF NOT EXISTS setup_user ON setup_mail(user_id);
      CREATE TRIGGER IF NOT EXISTS setup_contact AFTER INSERT ON support_requests BEGIN
        DELETE FROM setup_mail WHERE user_id=(SELECT id FROM customers WHERE email=lower(new.email));
      END;
      CREATE TRIGGER IF NOT EXISTS cancel_setup AFTER DELETE ON setup_mail BEGIN
        UPDATE mail_outbox SET state='cancelled' WHERE id=old.job AND state='queued';
      END;`);
    // A disabled installation must never replay a previous cohort on reactivation.
    if (!this.enabled) db.exec("DELETE FROM setup_mail");
    else
      db.exec(`DELETE FROM setup_mail WHERE user_id IN
      (SELECT s.user_id FROM setup_mail s JOIN mail_outbox m ON m.id=s.job
       WHERE m.state='uncertain')`);
  }

  get enabled() {
    const { setupHelp, mailer, signupOpen } = this.portal.options;
    return !!(setupHelp && mailer && signupOpen);
  }

  private excluded(email: string) {
    const { meta, setupExclude } = this.portal.options;
    return (
      /(?:@|\.)(?:test|example|invalid|localhost|example\.(?:com|net|org))$/i.test(
        email,
      ) ||
      meta?.reviewPass?.email.toLowerCase() === email ||
      meta?.reviewers.some((s) => s.toLowerCase() === email) ||
      setupExclude?.includes(email)
    );
  }

  // Called only in the transaction that creates a new verified account.
  enroll(user: string, email: string, created: number) {
    if (!this.enabled || this.excluded(email)) return;
    const { db } = this.portal.store;
    for (const stage of ["setup24", "setup72"] as const) {
      const job = jobId(stage, user, email);
      if (
        db
          .prepare(
            `INSERT INTO mail_outbox(id,template,created,due,state)
        VALUES(?,?,?,?,'queued') ON CONFLICT(id) DO NOTHING`,
          )
          .run(job, stage, created, created + delays[stage]).changes
      )
        db.prepare("INSERT INTO setup_mail(job,user_id) VALUES(?,?)").run(
          job,
          user,
        );
    }
  }

  // Avoid repeatedly sorting a stale queue on the single SQLite writer.
  expire(now: number) {
    if (!this.enabled) return;
    this.portal.store.db
      .prepare(
        `DELETE FROM setup_mail WHERE user_id IN (
      SELECT s.user_id FROM mail_outbox m JOIN setup_mail s ON s.job=m.id
      WHERE m.state='queued' AND m.due<=? AND
        ((m.template='setup24' AND m.created<=?) OR
         (m.template='setup72' AND m.created<=?)))`,
      )
      .run(now, now - delays.setup24 - grace, now - delays.setup72 - grace);
  }

  cancel(user: string) {
    this.portal.store.db
      .prepare("DELETE FROM setup_mail WHERE user_id=?")
      .run(user);
  }

  stopJob(job: string) {
    this.portal.store.db
      .prepare(
        `DELETE FROM setup_mail WHERE user_id=
      (SELECT user_id FROM setup_mail WHERE job=?)`,
      )
      .run(job);
  }

  unsubscribe(key: string) {
    this.portal.store.db
      .prepare(
        `DELETE FROM setup_mail WHERE user_id=
      (SELECT user_id FROM setup_mail WHERE stop_hash=?)`,
      )
      .run(hash(key));
  }

  pending(user: string) {
    if (!this.enabled) return;
    return this.portal.store.db
      .prepare(
        `SELECT job FROM setup_mail s JOIN mail_outbox m ON m.id=s.job
      WHERE user_id=? AND m.state='queued' LIMIT 1`,
      )
      .get(user)?.job;
  }

  private eligible(
    user: Record<string, unknown>,
    stage: SetupStage,
    job: string,
  ) {
    const { store, sessions, capacity } = this.portal;
    const { db } = store;
    const id = String(user.id),
      email = String(user.email);
    const age = Date.now() - Number(user.created);
    if (
      !this.enabled ||
      !user.account ||
      user.owner_access ||
      this.excluded(email) ||
      job !== jobId(stage, id, email) ||
      !(age >= delays[stage] && age < delays[stage] + grace) ||
      !this.portal.entitled(user) ||
      (stage === "setup72" &&
        !db
          .prepare("SELECT 1 FROM mail_outbox WHERE id=? AND state='accepted'")
          .get(jobId("setup24", id, email))) ||
      store.get("connection-settings", id, "mail") === false ||
      db
        .prepare(
          "SELECT 1 FROM support_requests WHERE email=? COLLATE NOCASE LIMIT 1",
        )
        .get(email) ||
      db
        .prepare(
          "SELECT 1 FROM slots WHERE kind='meta-channel' AND account=? LIMIT 1",
        )
        .get(id) ||
      capacity.maximum(id) < 1
    )
      return false;
    // Match exact IDs only. An instance name can also look like an ID.
    const numbers = db
      .prepare(
        `SELECT a.id, a.self_jid IS NOT NULL OR
          a.state IN ('open','logged_out','replaced','identity_mismatch') OR
          EXISTS(SELECT 1 FROM messages WHERE account=a.id) AS used
        FROM accounts a WHERE a.id=? OR a.id IN
          (SELECT account FROM company_numbers WHERE customer=?)`,
      )
      .all(String(user.account), id);
    return (
      numbers.some((a) => a.id === user.account) &&
      !numbers.some((a) => a.used || sessions.hasLinkedSession(String(a.id)))
    );
  }

  // No asynchronous work between this check, the outbox reservation and SMTP.
  prepare(job: string, stage: SetupStage) {
    const { store, config, options } = this.portal;
    store.assertLease();
    if (store.get("meta", "", "setup-mail-pacing")) return "defer" as const;
    const user = store.db
      .prepare(
        `SELECT c.id,c.email,c.created,c.account,c.owner_access,c.trial_until,
          c.billing_state,c.stripe_subscription,c.paid_from,c.paid_until,c.billing_quantity
        FROM setup_mail s JOIN customers c ON c.id=s.user_id WHERE s.job=?`,
      )
      .get(job);
    if (!user) return;
    const lang =
      options.setupLanguage?.(String(user.id)) === "en" ? "en" : "es";
    if (!this.eligible(user, stage, job)) {
      this.cancel(String(user.id));
      return;
    }
    const key = opaque();
    const stop =
      config.publicUrl + "/ayuda-whatsapp/baja?lang=" + lang + "#" + key;
    const message = renderSetupMail(
      config.publicUrl,
      String(user.email),
      stage,
      stop,
      lang,
    );
    if (
      !store.db
        .prepare("UPDATE setup_mail SET stop_hash=? WHERE job=?")
        .run(hash(key), job).changes
    )
      return;
    store.put("meta", "", "setup-mail-pacing", true, Date.now() + 60_000);
    return message;
  }
}
