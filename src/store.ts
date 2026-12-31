import { DatabaseSync, type StatementSync } from "node:sqlite";
import { chmodSync } from "node:fs";
import {
  randomBytes,
  randomUUID,
  createCipheriv,
  createDecipheriv,
  createHash,
} from "node:crypto";

export const hash = (s: string) => createHash("sha256").update(s).digest("hex");
const foldLetters = (v: string) =>
  v.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
export const fold = (v: string) => foldLetters(v).replace(/\s+/g, " ").trim();
export function matchName(
  query: string,
  ...values: (string | null | undefined)[]
) {
  // No term contains whitespace, so the searched text needs no space cleanup.
  const raw = values.join(" "),
    haystack = /\P{ASCII}/u.test(raw) ? foldLetters(raw) : raw.toLowerCase();
  if (
    /\s/.test(query)
      ? query.split(/\s+/).every((term) => haystack.includes(term))
      : haystack.includes(query)
  )
    return true;
  const digits = /^[\d+ ().-]+$/.test(query) && query.replace(/\D/g, "");
  return !!digits && values.some((v) => v?.replace(/\D/g, "").includes(digits));
}
const encode = (value: unknown, compactBuffers: boolean) =>
  JSON.stringify(value, function (key, v) {
    // Buffer.toJSON runs first. Only compact real Buffers without invoking getters again.
    if (compactBuffers && v?.type === "Buffer") {
      const b = Object.getOwnPropertyDescriptor(this, key)?.value;
      if (
        Buffer.isBuffer(b) &&
        b.length &&
        b.toJSON === Buffer.prototype.toJSON
      )
        return { __bytes: b.toString("base64") };
    }
    if (!(v instanceof Uint8Array)) return v;
    // Older readers treat an empty base64 string as a missing marker.
    if (compactBuffers && !v.length) return { type: "Buffer", data: [] };
    return { __bytes: Buffer.from(v).toString("base64") };
  });
const decode = (value: string) =>
  JSON.parse(value, (_k, v) => restoreBinaryValue(v));
const restoreBinaryValue = (v: any) =>
  v && v.__bytes
    ? Buffer.from(v.__bytes, "base64")
    : v?.type === "Buffer" && Array.isArray(v.data)
      ? Buffer.from(v.data)
      : v;
// Skip per-byte reviver calls for large binary payloads.
function restoreBuffers(v: any): any {
  if (!v || typeof v !== "object") return v;
  if (Array.isArray(v)) {
    for (let i = 0; i < v.length; i++)
      if (typeof v[i] === "object") v[i] = restoreBuffers(v[i]);
  } else {
    for (const key of Object.keys(v)) v[key] = restoreBuffers(v[key]);
  }
  return restoreBinaryValue(v);
}
export type Account = {
  id: string;
  name: string;
  selfJid: string | null;
  label: string | null;
  state: string;
  autoStart: boolean;
  epoch: number;
  profileId: string;
  syncStatus: string;
  syncProgress: number | null;
  lastError: string | null;
};
export type StoredMessage = {
  id: string;
  chatId: string;
  fromMe: boolean;
  participant?: string;
  participantAlt?: string;
  remoteJidAlt?: string;
  timestamp: number;
  type: string;
  text: string;
  status: string;
  raw: unknown;
};
type Row = Record<string, unknown>;
const inboxContent =
  "type NOT IN ('unknown','protocolMessage','senderKeyDistributionMessage','messageContextInfo')";
// Only phone JIDs can become aliases. SQLite needs the same predicate on both lookups.
const phoneReceipt = "chat GLOB '*@s.whatsapp.net'";
const rank = (s: string) =>
  ["ERROR", "PENDING", "SERVER_ACK", "DELIVERY_ACK", "READ", "PLAYED"].indexOf(
    s,
  );

// Only a matching outgoing provider ID can establish an echo. Never match on body alone.
const echoes = `SELECT DISTINCT p.account,p.chat AS alias,l.chat AS canonical
  FROM messages p JOIN messages l ON l.account=p.account AND l.id=p.id AND l.from_me=p.from_me
  WHERE p.from_me=1 AND p.chat GLOB '*@s.whatsapp.net' AND l.chat GLOB '*@lid'
  AND p.text=l.text AND p.text<>'' AND l.${inboxContent}`;

export class Store {
  readonly db: DatabaseSync;
  private lease?: { owner: string; fence: number };
  private readonly unreadIndex: boolean;
  private chatWrite?: StatementSync;
  private messageWrite?: StatementSync;
  readonly fullText: boolean;
  constructor(
    file: string,
    private readonly key: Buffer,
  ) {
    this.db = new DatabaseSync(file);
    if (file !== ":memory:" && process.platform !== "win32")
      chmodSync(file, 0o600);
    this.db
      .exec(`PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;
      CREATE TABLE IF NOT EXISTS accounts(id TEXT PRIMARY KEY,name TEXT UNIQUE NOT NULL,self_jid TEXT,label TEXT,state TEXT NOT NULL DEFAULT 'disconnected',autostart INTEGER NOT NULL DEFAULT 0,epoch INTEGER NOT NULL DEFAULT 0,profile_id TEXT NOT NULL,sync_status TEXT NOT NULL DEFAULT 'unknown',sync_progress REAL,last_error TEXT);
      CREATE INDEX IF NOT EXISTS account_resume ON accounts(name) WHERE autostart=1;
      CREATE TABLE IF NOT EXISTS slots(kind TEXT NOT NULL,account TEXT NOT NULL,id TEXT NOT NULL,data BLOB NOT NULL,expires INTEGER NOT NULL DEFAULT 0,updated INTEGER NOT NULL,PRIMARY KEY(kind,account,id));
      CREATE TABLE IF NOT EXISTS aliases(account TEXT,alias TEXT,canonical TEXT,PRIMARY KEY(account,alias));
      CREATE TABLE IF NOT EXISTS chats(account TEXT,jid TEXT,name TEXT,kind TEXT,ts INTEGER DEFAULT 0,unread INTEGER DEFAULT 0,PRIMARY KEY(account,jid));
      CREATE INDEX IF NOT EXISTS chat_page ON chats(account,ts DESC,jid);
      CREATE TABLE IF NOT EXISTS contacts(account TEXT,jid TEXT,name TEXT,phone TEXT,lid TEXT,PRIMARY KEY(account,jid));
      CREATE INDEX IF NOT EXISTS contacts_lid ON contacts(account,lid);
      CREATE INDEX IF NOT EXISTS contacts_phone ON contacts(account,phone);
      CREATE INDEX IF NOT EXISTS alias_by_contact ON aliases(account,canonical);
      CREATE TABLE IF NOT EXISTS messages(account TEXT,id TEXT,chat TEXT,from_me INTEGER,ts INTEGER,type TEXT,text TEXT,status TEXT,raw BLOB,PRIMARY KEY(account,id,chat,from_me));
      CREATE INDEX IF NOT EXISTS message_page ON messages(account,ts DESC,id DESC);
      CREATE INDEX IF NOT EXISTS message_chat ON messages(account,chat,ts DESC,id DESC);
      CREATE TABLE IF NOT EXISTS receipts(account TEXT,id TEXT,chat TEXT,participant TEXT NOT NULL DEFAULT '',status TEXT,updated INTEGER,PRIMARY KEY(account,id,chat,participant));
      CREATE TABLE IF NOT EXISTS lease(id INTEGER PRIMARY KEY CHECK(id=1),owner TEXT,expires INTEGER,fence INTEGER);`);
    try {
      this.db.exec(
        `CREATE INDEX IF NOT EXISTS receipt_chat ON receipts(account,chat) WHERE ${phoneReceipt}`,
      );
    } catch (error) {
      const sqlite = error as { code?: string; errcode?: number };
      if (sqlite?.code !== "ERR_SQLITE_ERROR" || sqlite.errcode !== 13)
        throw error; // SQLITE_FULL
      console.warn(
        "Essoria: insufficient space for receipt index, retrying on next open",
      );
    }
    try {
      this.db.exec(
        "CREATE INDEX IF NOT EXISTS chat_unread ON chats(account,ts DESC,jid) WHERE unread>0",
      );
      this.unreadIndex = true;
    } catch (error) {
      const sqlite = error as { code?: string; errcode?: number };
      if (sqlite?.code !== "ERR_SQLITE_ERROR" || sqlite.errcode !== 13)
        throw error;
      this.unreadIndex = false;
      console.warn(
        "Essoria: insufficient space for unread chat index, retrying on next open",
      );
    }
    this.db.function(
      "essoria_match",
      { deterministic: true, varargs: true },
      (q, ...values) =>
        Number(
          matchName(
            String(q),
            ...values.map((v) => (v == null ? null : String(v))),
          ),
        ),
    );
    try {
      this.db.exec(
        "CREATE INDEX IF NOT EXISTS contact_directory ON contacts(account,name,jid)",
      );
      this.largeDirectory = this.db.prepare(
        "SELECT 1 FROM contacts WHERE account=? LIMIT 1 OFFSET ?",
      );
    } catch (error) {
      const sqlite = error as { code?: string; errcode?: number };
      if (sqlite?.code !== "ERR_SQLITE_ERROR" || sqlite.errcode !== 13)
        throw error; // SQLITE_FULL
      console.warn(
        "Essoria: insufficient space for contact index, retrying on next open",
      );
    }
    this.fullText = !!this.db
      .prepare("SELECT sqlite_compileoption_used('ENABLE_FTS5') enabled")
      .get()?.enabled;
    // Only QR text was already stored for search. Meta content never enters
    // this index. External content keeps the body in its original table.
    if (this.fullText)
      this.transaction(() => {
        const fresh = !this.db
          .prepare("SELECT 1 FROM sqlite_master WHERE name='qr_text'")
          .get();
        this.db.exec(`
       CREATE VIRTUAL TABLE IF NOT EXISTS qr_text USING fts5(text,content='messages',content_rowid='rowid',tokenize='unicode61 remove_diacritics 2');
       CREATE TRIGGER IF NOT EXISTS qr_search_create AFTER INSERT ON messages BEGIN
         INSERT INTO qr_text(rowid,text) VALUES(new.rowid,new.text);
       END;
       CREATE TRIGGER IF NOT EXISTS qr_search_remove AFTER DELETE ON messages BEGIN
         INSERT INTO qr_text(qr_text,rowid,text) VALUES('delete',old.rowid,old.text);
       END;
       CREATE TRIGGER IF NOT EXISTS qr_search_replace AFTER UPDATE OF text ON messages WHEN new.text IS NOT old.text BEGIN
         INSERT INTO qr_text(qr_text,rowid,text) VALUES('delete',old.rowid,old.text);
         INSERT INTO qr_text(rowid,text) VALUES(new.rowid,new.text);
       END;`);
        if (fresh)
          this.db.exec("INSERT INTO qr_text(qr_text) VALUES('rebuild')");
      });
    // REPLACE can silently remove either a primary-key match or an explicit rowid.
    // Invalidate those counts first. data_version covers writes on other connections.
    this.db.exec(`
      CREATE TEMP TABLE history_counts(account TEXT PRIMARY KEY,version,chats,messages,oldest,newest) WITHOUT ROWID;
      CREATE TEMP TRIGGER history_chats_add AFTER INSERT ON main.chats
        BEGIN UPDATE history_counts SET chats=NULL WHERE account=NEW.account; END;
      CREATE TEMP TRIGGER history_messages_replace BEFORE INSERT ON main.messages
        WHEN EXISTS (SELECT 1 FROM history_counts) BEGIN
        DELETE FROM history_counts WHERE account=NEW.account AND EXISTS (
          SELECT 1 FROM messages WHERE account=NEW.account AND id=NEW.id AND chat=NEW.chat AND from_me=NEW.from_me);
      END;
      CREATE TEMP TRIGGER history_messages_add AFTER INSERT ON main.messages BEGIN
        UPDATE history_counts SET messages=messages+1,
          oldest=CASE WHEN NEW.ts>0 AND (oldest IS NULL OR NEW.ts<oldest) THEN NEW.ts ELSE oldest END,
          newest=CASE WHEN newest IS NULL OR NEW.ts>newest THEN NEW.ts ELSE newest END
        WHERE account=NEW.account;
      END;`);
    for (const table of ["chats", "messages"])
      this.db.exec(`
        CREATE TEMP TRIGGER history_${table}_row BEFORE INSERT ON main.${table}
          WHEN EXISTS (SELECT 1 FROM history_counts) BEGIN
          DELETE FROM history_counts WHERE account=(SELECT account FROM ${table} WHERE rowid=NEW.rowid);
        END;
        CREATE TEMP TRIGGER history_${table}_remove AFTER DELETE ON main.${table}
          BEGIN DELETE FROM history_counts WHERE account=OLD.account; END;
        CREATE TEMP TRIGGER history_${table}_change BEFORE UPDATE OF
          rowid,oid,_rowid_,account,${table === "messages" ? "id,chat,from_me,ts" : "jid"} ON main.${table} BEGIN
          DELETE FROM history_counts WHERE account IN (OLD.account,NEW.account) OR OLD.rowid!=NEW.rowid;
        END;`);
    // The envelope is bound to the original chat. Keep both rows and their signed IDs intact.
    this.db.exec(`
      CREATE TEMP TABLE phone_links(account TEXT,alias TEXT,canonical TEXT,inferred INTEGER,
        PRIMARY KEY(account,alias),UNIQUE(account,canonical));
      CREATE TEMP VIEW qr_aliases AS
        SELECT rowid AS rowid,* FROM main.aliases UNION ALL
        SELECT rowid AS rowid,account,alias,canonical FROM phone_links WHERE inferred;
      CREATE TEMP VIEW qr_messages AS
        SELECT m.rowid AS rowid,m.*,COALESCE(x.canonical,m.chat) AS target
        FROM main.messages m LEFT JOIN phone_links x ON x.account=m.account AND x.alias=m.chat
        WHERE x.alias IS NULL OR NOT EXISTS (
          SELECT 1 FROM main.messages l WHERE l.account=m.account AND l.id=m.id
            AND l.chat=x.canonical AND l.from_me=m.from_me AND l.text=m.text AND m.text<>'');
      CREATE TEMP VIEW qr_chats AS
        SELECT c.rowid AS rowid,c.account,c.jid,COALESCE(NULLIF(c.name,''),p.name,c.name) AS name,
          c.kind,MAX(c.ts,COALESCE(p.ts,c.ts)) AS ts,MAX(c.unread,COALESCE(p.unread,0)) AS unread
        FROM main.chats c LEFT JOIN phone_links x ON x.account=c.account AND x.canonical=c.jid
        LEFT JOIN main.chats p ON p.account=x.account AND p.jid=x.alias
        WHERE NOT EXISTS (SELECT 1 FROM phone_links WHERE account=c.account AND alias=c.jid);
      CREATE TEMP TRIGGER linked_history AFTER INSERT ON phone_links
        BEGIN DELETE FROM history_counts WHERE account=NEW.account; END;
      CREATE TEMP TRIGGER unlinked_history AFTER DELETE ON phone_links
        BEGIN DELETE FROM history_counts WHERE account=OLD.account; END;
      CREATE TEMP TRIGGER edited_echo AFTER UPDATE OF text ON main.messages
        WHEN NEW.text IS NOT OLD.text AND EXISTS (
          SELECT 1 FROM phone_links WHERE account=NEW.account AND (alias=NEW.chat OR canonical=NEW.chat))
        BEGIN DELETE FROM history_counts WHERE account=NEW.account; END;
    `);
    for (const row of this.db.prepare(echoes).all())
      this.linkEcho(
        String(row.account),
        String(row.alias),
        String(row.canonical),
      );
  }
  transaction<T>(fn: () => T): T {
    // A history chunk may itself contain an atomic alias migration.
    const nested = this.db.isTransaction;
    this.db.exec(nested ? "SAVEPOINT inner_write" : "BEGIN IMMEDIATE");
    try {
      const r = fn();
      this.db.exec(nested ? "RELEASE inner_write" : "COMMIT");
      return r;
    } catch (e) {
      this.db.exec(
        nested ? "ROLLBACK TO inner_write; RELEASE inner_write" : "ROLLBACK",
      );
      throw e;
    }
  }
  private seal(value: unknown, aad: string, compactBuffers: boolean): Buffer {
    const iv = randomBytes(12),
      cipher = createCipheriv("aes-256-gcm", this.key, iv);
    cipher.setAAD(Buffer.from(aad));
    const data = Buffer.concat([
      cipher.update(encode(value, compactBuffers)),
      cipher.final(),
    ]);
    return Buffer.concat([iv, cipher.getAuthTag(), data]);
  }
  private open(value: Uint8Array, aad: string, syncState = false): any {
    const b = Buffer.from(value),
      dec = createDecipheriv("aes-256-gcm", this.key, b.subarray(0, 12));
    dec.setAAD(Buffer.from(aad));
    dec.setAuthTag(b.subarray(12, 28));
    const json = Buffer.concat([
      dec.update(b.subarray(28)),
      dec.final(),
    ]).toString();
    return syncState ||
      ((aad.startsWith("message:") || aad.startsWith("meta-avatar:")) &&
        json.includes('"type":"Buffer","data":['))
      ? restoreBuffers(JSON.parse(json))
      : decode(json);
  }
  private slotWrite?: StatementSync;
  put(
    kind: string,
    account: string,
    id: string,
    value: unknown,
    expires = 0,
  ): void {
    (this.slotWrite ??= this.db.prepare(
      "INSERT OR REPLACE INTO slots VALUES(?,?,?,?,?,?)",
    ))
      // Reuse the statement to offset the index cost, sealing each value afresh.
      .run(
        kind,
        account,
        id,
        this.seal(value, `${kind}:${account}:${id}`, kind === "meta-avatar"),
        expires,
        Date.now(),
      );
    if (kind === "auth" && id.startsWith("lid-mapping:"))
      this.mappingChanged(account, id, value);
  }
  get<T = any>(kind: string, account: string, id: string): T | undefined {
    const r = this.db
      .prepare(
        "SELECT data,expires FROM slots WHERE kind=? AND account=? AND id=?",
      )
      .get(kind, account, id) as Row | undefined;
    if (!r || (Number(r.expires) > 0 && Number(r.expires) <= Date.now()))
      return undefined;
    return this.open(
      r.data as Uint8Array,
      `${kind}:${account}:${id}`,
      kind === "auth" && id.startsWith("app-state-sync-version:"),
    ) as T;
  }
  remove(kind: string, account: string, id: string): void {
    this.db
      .prepare("DELETE FROM slots WHERE kind=? AND account=? AND id=?")
      .run(kind, account, id);
    if (kind === "auth" && id.startsWith("lid-mapping:"))
      this.mappingChanged(account, id);
  }
  clear(kind: string, account: string): void {
    this.db
      .prepare("DELETE FROM slots WHERE kind=? AND account=?")
      .run(kind, account);
    if (kind === "auth")
      this.db
        .prepare("DELETE FROM phone_links WHERE account=? AND inferred")
        .run(account);
  }
  createAccount(name: string): Account {
    if (!/^[\p{L}\p{N} _.-]{1,64}$/u.test(name) || name !== name.trim())
      throw new Error(
        "Use a trimmed account name with 1-64 letters, numbers, spaces, dots or hyphens",
      );
    const id = randomUUID();
    this.db
      .prepare("INSERT INTO accounts(id,name,profile_id) VALUES(?,?,?)")
      .run(id, name, randomUUID());
    return this.account(id);
  }
  account(nameOrId: string): Account {
    const r = this.db
      .prepare("SELECT * FROM accounts WHERE id=? OR name=?")
      .get(nameOrId, nameOrId) as Row | undefined;
    if (!r) throw new Error("Account not found");
    return this.accountFromRow(r);
  }
  private accountFromRow(r: Row): Account {
    const id = String(r.id);
    // Older releases saved a percentage before committing the batch.
    const unverified =
      r.sync_progress != null &&
      r.sync_status === "syncing" &&
      !this.historyBatch(id, Number(r.epoch))?.at;
    return {
      id,
      name: String(r.name),
      selfJid: r.self_jid as string | null,
      label: r.label as string | null,
      state: String(r.state),
      autoStart: !!r.autostart,
      epoch: Number(r.epoch),
      profileId: String(r.profile_id),
      syncStatus:
        unverified &&
        this.db
          .prepare("SELECT 1 FROM messages WHERE account=? LIMIT 1")
          .get(id)
          ? "available"
          : String(r.sync_status),
      syncProgress: unverified ? null : (r.sync_progress as number | null),
      lastError: r.last_error as string | null,
    };
  }
  historyBatch(id: string, epoch: number) {
    const batch = this.get<{
      at: number;
      progress: number | null;
      epoch?: number;
      syncType?: number;
      chunkOrder?: number;
    }>("history", id, "latest");
    return (batch?.epoch ?? 0) === epoch ? batch : undefined;
  }
  accountPage(limit: number, offset: number) {
    // Keep the ordered cursor scope and page in one SQLite read snapshot.
    const scope = this.db.prepare(
      "SELECT json_group_array(id) ids FROM (SELECT id FROM accounts ORDER BY name)",
    );
    for (const row of scope.iterate()) {
      const rows = this.db
        .prepare("SELECT * FROM accounts ORDER BY name LIMIT ? OFFSET ?")
        .all(limit, offset);
      return {
        scope: hash(row.ids as string),
        accounts: rows.map((r) => this.accountFromRow(r)),
      };
    }
  }
  accounts(ids?: string[]): Account[] {
    const rows = ids
      ? this.db
          .prepare(
            "SELECT * FROM accounts WHERE id IN (SELECT value FROM json_each(?)) ORDER BY name",
          )
          .all(JSON.stringify(ids))
      : this.db.prepare("SELECT * FROM accounts ORDER BY name").all();
    return rows.map((r) => this.accountFromRow(r));
  }
  updateAccount(id: string, patch: Partial<Account>): boolean {
    const fields: Record<string, string> = {
      selfJid: "self_jid",
      label: "label",
      state: "state",
      autoStart: "autostart",
      epoch: "epoch",
      profileId: "profile_id",
      syncStatus: "sync_status",
      syncProgress: "sync_progress",
      lastError: "last_error",
    };
    const entries = Object.entries(patch).filter(([k]) => fields[k]);
    if (!entries.length) return false;
    const result = this.db
      .prepare(
        `UPDATE accounts SET ${entries.map(([k]) => fields[k] + "=?").join(",")} WHERE id=?`,
      )
      .run(
        ...(entries.map(([, v]) =>
          typeof v === "boolean" ? Number(v) : (v ?? null),
        ) as any[]),
        id,
      );
    return result.changes === 1;
  }
  private aliasLookup?: StatementSync;
  canonical(account: string, jid: string): string {
    this.aliasLookup ??= this.db.prepare(
      "SELECT canonical FROM qr_aliases WHERE account=? AND alias=? LIMIT 1",
    );
    return String(this.aliasLookup.get(account, jid)?.canonical ?? jid);
  }
  private linkEcho(account: string, alias: string, canonical: string) {
    const known = this.db
      .prepare("SELECT canonical FROM aliases WHERE account=? AND alias=?")
      .get(account, alias);
    if (known) {
      if (known.canonical === canonical)
        this.db
          .prepare("INSERT OR IGNORE INTO phone_links VALUES(?,?,?,0)")
          .run(account, alias, canonical);
      return;
    }
    const phone = /^(\d+)@s\.whatsapp\.net$/.exec(alias)?.[1],
      lid = /^(\d+)@lid$/.exec(canonical)?.[1];
    if (
      !phone ||
      !lid ||
      this.get("auth", account, "lid-mapping:" + phone) !== lid ||
      this.get("auth", account, "lid-mapping:" + lid + "_reverse") !== phone
    )
      return;
    this.db
      .prepare(
        `INSERT OR IGNORE INTO phone_links SELECT ?,?,?,1
      WHERE NOT EXISTS (SELECT 1 FROM aliases WHERE account=? AND canonical=?)`,
      )
      .run(account, alias, canonical, account, canonical);
  }
  private echoExists?: StatementSync;
  private hasEcho(account: string, phone: string, lid: string) {
    this.echoExists ??= this.db.prepare(
      echoes + " AND p.account=? AND p.chat=? AND l.chat=? LIMIT 1",
    );
    return this.echoExists.get(account, phone, lid);
  }
  private mappingChanged(account: string, id: string, value?: unknown) {
    const key = /^lid-mapping:(\d+)(_reverse)?$/.exec(id);
    if (!key) return;
    const reverse = !!key[2];
    const phone = (reverse ? value : key[1]) + "@s.whatsapp.net";
    const lid = (reverse ? key[1] : value) + "@lid";
    this.db
      .prepare(
        `DELETE FROM phone_links WHERE inferred AND account=? AND ${reverse ? "canonical" : "alias"}=?`,
      )
      .run(account, reverse ? lid : phone);
    if (typeof value === "string" && this.hasEcho(account, phone, lid))
      this.linkEcho(account, phone, lid);
  }
  alias(account: string, alias: string, canonical: string): void {
    if (/^\d+$/.test(alias)) alias += "@s.whatsapp.net";
    if (!alias.endsWith("@s.whatsapp.net") || !canonical.endsWith("@lid"))
      return;
    if (this.canonical(account, alias) === canonical) return;
    if (
      this.db
        .prepare(
          "SELECT 1 FROM phone_links WHERE account=? AND (alias=? OR canonical=?)",
        )
        .get(account, alias, canonical)
    )
      return;
    this.transaction(() => {
      // A direct provider mapping can arrive after both physical copies, before the key store.
      if (this.hasEcho(account, alias, canonical)) {
        this.db
          .prepare("INSERT OR IGNORE INTO aliases VALUES(?,?,?)")
          .run(account, alias, canonical);
        this.linkEcho(account, alias, canonical);
        return;
      }
      this.db
        .prepare("INSERT OR REPLACE INTO aliases VALUES(?,?,?)")
        .run(account, alias, canonical);
      // Snapshot IDs and statuses before writing to messages. Including status
      // keeps the original non-covering scan order even after ANALYZE.
      const snapshot = this.db.prepare(
        "SELECT rowid,status FROM messages WHERE account=? AND chat=?",
      );
      snapshot.setReadBigInts(true);
      let load: StatementSync | undefined;
      for (const { rowid, status } of snapshot.all(account, alias)) {
        load ??= this.db.prepare(
          "SELECT id,chat,from_me,raw FROM messages WHERE rowid=? AND account=? AND chat=?",
        );
        const r = load.get(rowid!, account, alias)!;
        const m = this.open(
          r.raw as Uint8Array,
          `message:${account}:${r.id}:${r.chat}:${r.from_me}`,
        );
        this.saveMessage(account, { ...m, status });
      }
      this.db
        .prepare("DELETE FROM messages WHERE account=? AND chat=?")
        .run(account, alias);
      const chat = this.db
        .prepare("SELECT * FROM chats WHERE account=? AND jid=?")
        .get(account, alias) as Row | undefined;
      if (chat) {
        this.saveChat(
          account,
          canonical,
          chat.name as string | null,
          Number(chat.ts),
          Number(chat.unread),
          true,
        );
        this.db
          .prepare("DELETE FROM chats WHERE account=? AND jid=?")
          .run(account, alias);
      }
      for (const r of this.db
        .prepare(
          `SELECT * FROM receipts WHERE account=? AND chat=? AND ${phoneReceipt}`,
        )
        .all(account, alias) as Row[])
        this.receipt(
          account,
          { id: String(r.id), remoteJid: canonical },
          String(r.status),
          String(r.participant),
        );
      this.db
        .prepare(
          `DELETE FROM receipts WHERE account=? AND chat=? AND ${phoneReceipt}`,
        )
        .run(account, alias);
    });
  }
  private contactWrite?: StatementSync;
  saveContact(
    account: string,
    jid: string,
    name: string | null,
    phone: string | null = null,
    lid: string | null = null,
  ): void {
    this.contactWrite ??= this.db.prepare(
      `INSERT INTO contacts VALUES(?,?,?,?,?) ON CONFLICT(account,jid) DO UPDATE SET
        name=COALESCE(excluded.name,contacts.name),phone=COALESCE(excluded.phone,contacts.phone),lid=COALESCE(excluded.lid,contacts.lid)
        WHERE (excluded.name IS NOT NULL AND excluded.name IS NOT contacts.name)
           OR (excluded.phone IS NOT NULL AND excluded.phone IS NOT contacts.phone)
           OR (excluded.lid IS NOT NULL AND excluded.lid IS NOT contacts.lid)`,
    );
    this.contactWrite.run(account, jid, name, phone, lid);
    if (lid && (phone || jid.endsWith("@s.whatsapp.net")))
      this.alias(account, phone ?? jid, lid);
  }
  contacts(
    account: string,
    query: string,
    limit: number,
    offset: number,
  ): Row[] {
    return this.searchContacts([account], query, limit, offset).map(
      ({ account, ...c }) => c,
    );
  }
  private readonly largeDirectory?: StatementSync;
  searchContacts(
    accounts: string[],
    query: string,
    limit: number,
    offset: number,
  ) {
    const q = fold(query);
    const page = (source: string, ...scope: string[]) =>
      this.db
        .prepare(
          `SELECT account,jid,name,phone,lid FROM ${source}
           WHERE (?='' OR essoria_match(?,name,phone,jid,lid))
           ORDER BY name,account,jid LIMIT ? OFFSET ?`,
        )
        .all(...scope, q, q, limit, offset) as {
        account: string;
        jid: string;
        name: string | null;
        phone: string | null;
        lid: string | null;
      }[];
    // Merge ordered directories for small scopes. Bound the compound statement.
    if (accounts.length && accounts.length <= 16) {
      const ids = [...new Set(accounts)];
      const source = ids
        .map(() => "SELECT * FROM contacts WHERE account=?")
        .join(" UNION ALL ");
      if (!q) return page(`(${source})`, ...ids);
      // A full page in the ordered prefix cannot be displaced by later rows.
      // Keep each probe below 1/16 of a directory so misses stay bounded.
      for (const size of [128, 1024]) {
        if (offset + limit > size) continue;
        if (!ids.some((id) => this.largeDirectory?.get(id, size * 16))) break;
        const rows = page(
          `(${source} ORDER BY name,account,jid LIMIT ${size})`,
          ...ids,
        );
        if (rows.length === limit) return rows;
      }
    }
    return page(
      "(SELECT * FROM contacts WHERE account IN(SELECT value FROM json_each(?)))",
      JSON.stringify(accounts),
    );
  }
  saveChat(
    account: string,
    jid: string,
    name: string | null,
    ts = 0,
    unread?: number,
    historical = false,
  ): void {
    jid = this.canonical(account, jid);
    this.chatWrite ??= this.db.prepare(
      `INSERT INTO chats VALUES(?,?,?,?,?,COALESCE(?,0)) ON CONFLICT(account,jid) DO UPDATE SET
       name=COALESCE(excluded.name,chats.name),ts=MAX(chats.ts,excluded.ts),
       unread=CASE WHEN ? THEN MAX(chats.unread,excluded.unread) ELSE COALESCE(?,chats.unread) END`,
    );
    this.chatWrite.run(
      account,
      jid,
      name,
      jid.endsWith("@g.us") ? "group" : "direct",
      ts,
      unread ?? null,
      Number(historical),
      unread ?? null,
    );
    if (unread !== undefined && !historical && jid.endsWith("@lid"))
      this.db
        .prepare(
          `UPDATE chats SET unread=? WHERE account=? AND unread>?
        AND jid=(SELECT alias FROM phone_links WHERE account=? AND canonical=?)`,
        )
        .run(unread, account, unread, account, jid);
  }
  chats(
    account: string,
    limit: number,
    offset: number,
    query = "",
    unreadOnly = false,
  ): Row[] {
    // Resolve saved names lazily, including chats synced before contacts or
    // the phone-to-LID mapping. Keep aliases private to their account.
    return this.searchChats([account], limit, offset, query, unreadOnly).map(
      ({ account, ...row }) => row,
    );
  }
  // Seek past an entire conversation in message_chat, even when its history
  // is large. Only the probe stops early. The actual read stays complete
  // if another writer adds threads between the two statements.
  private static readonly inboxKeys = `WITH RECURSIVE keys(account,chat) AS NOT MATERIALIZED (
    SELECT account,MIN(chat) FROM messages WHERE account=?
    UNION ALL
    SELECT account,(SELECT MIN(m.chat) FROM messages m
      WHERE m.account=keys.account AND m.chat>keys.chat)
    FROM keys WHERE chat IS NOT NULL
  )`;
  private inboxProbe?: StatementSync;
  private sparseInbox(account: string) {
    // Probe farther into large syncs only if recent chats have no messages.
    this.inboxProbe ??= this.db.prepare(`
      ${Store.inboxKeys}
      SELECT 1 WHERE
        EXISTS (SELECT 1 FROM chats WHERE account=? LIMIT 1 OFFSET 512)
        AND (NOT EXISTS (SELECT 1 FROM keys WHERE chat IS NOT NULL LIMIT 1 OFFSET 50)
          OR (NOT EXISTS (
            SELECT 1 FROM (SELECT account,jid FROM chats WHERE account=? ORDER BY ts DESC,jid LIMIT 2048) c
            WHERE EXISTS (SELECT 1 FROM messages WHERE account=c.account AND chat=c.jid)
          ) AND EXISTS (SELECT 1 FROM chats WHERE account=? LIMIT 1 OFFSET 8192)
          AND NOT EXISTS (SELECT 1 FROM keys WHERE chat IS NOT NULL LIMIT 1 OFFSET 512)))`);
    return this.inboxProbe.get(account, account, account, account);
  }
  searchChats(
    accounts: string[],
    limit: number,
    offset: number,
    query = "",
    unreadOnly = false,
    inbox = false,
  ) {
    // During partial sync start from message-bearing chats, keeping real
    // row IDs. The probe only picks the plan. The query rechecks all rows.
    const linked = this.db
      .prepare(
        "SELECT 1 FROM phone_links WHERE account IN (SELECT value FROM json_each(?)) LIMIT 1",
      )
      .get(JSON.stringify(accounts));
    const sparse =
      !linked &&
      inbox &&
      accounts.length === 1 &&
      this.sparseInbox(accounts[0]!);
    const q = fold(query),
      // Merge at most offset + limit rows per account before resolving names.
      browse =
        accounts.length > 1 &&
        !q &&
        !inbox &&
        (!unreadOnly || this.unreadIndex),
      ids = JSON.stringify(accounts),
      single = accounts.length === 1;
    // Apply the filter in index order per source, then merge the matching pages.
    const merge =
      accounts.length > 1 &&
      !!q &&
      !inbox &&
      accounts.length * (offset + limit) <= 4096;
    return this.db
      .prepare(
        `
      ${
        linked
          ? "WITH chats AS (SELECT * FROM qr_chats), aliases AS (SELECT * FROM qr_aliases)"
          : sparse
            ? `${Store.inboxKeys}, chats AS MATERIALIZED (
        SELECT t.rowid AS rowid,t.*
        FROM keys m CROSS JOIN main.chats t ON t.account=m.account AND t.jid=m.chat
      )`
            : ""
      }
      SELECT account,jid,display AS name,kind,ts,unread${inbox ? ",rid" : ""} FROM (
        ${merge ? "WITH matches AS NOT MATERIALIZED (SELECT * FROM (" : ""}
        SELECT c.account,c.jid,c.kind,c.ts,c.unread,${inbox || merge ? "c.rowid AS rid," : ""}
          COALESCE(NULLIF(c.name,''),
           (SELECT name FROM contacts WHERE account=c.account AND jid=c.jid AND name<>'' LIMIT 1),
           (SELECT name FROM contacts WHERE account=c.account AND lid=c.jid AND name<>'' LIMIT 1),
           (SELECT name FROM contacts WHERE account=c.account AND phone=c.jid AND name<>'' LIMIT 1),
           -- Start with this chat's aliases, never the account-wide directory.
           (SELECT x.name FROM aliases a CROSS JOIN contacts x ON x.account=a.account AND x.jid=a.alias
           WHERE a.account=c.account AND a.canonical=c.jid AND x.name<>'' ORDER BY a.rowid LIMIT 1)) display
        FROM chats c WHERE ${
          browse
            ? `c.rowid IN (
               SELECT t.rowid FROM (SELECT DISTINCT value FROM json_each(?)) src CROSS JOIN chats t
               WHERE t.rowid IN (SELECT rowid FROM chats WHERE account=src.value
                 ${unreadOnly ? "AND unread>0" : ""} ORDER BY ts DESC,jid LIMIT ?)
               ORDER BY t.ts DESC,t.account,t.jid LIMIT ? OFFSET ?)`
            : `c.account ${single ? "=?" : "IN (SELECT value FROM json_each(?))"}${unreadOnly ? " AND c.unread>0" : ""}`
        }
        ${
          inbox
            ? `AND (c.jid GLOB '*@s.whatsapp.net' OR c.jid GLOB '*@lid' OR c.jid GLOB '*@g.us')
        AND EXISTS (SELECT 1 FROM messages WHERE account=c.account AND chat=c.jid AND ${inboxContent})`
            : ""
        }
      ) AS d WHERE (?='' OR essoria_match(?,display,jid)
        OR EXISTS (SELECT 1 FROM aliases WHERE account=d.account AND canonical=d.jid AND essoria_match(?,alias))
        OR EXISTS (SELECT 1 FROM contacts WHERE account=d.account AND lid=d.jid AND essoria_match(?,phone,jid)))
      ${
        merge
          ? `)
        SELECT m.* FROM (SELECT DISTINCT value FROM json_each(?)) src CROSS JOIN matches m
        WHERE m.rid IN (SELECT rid FROM matches WHERE account=src.value ORDER BY ts DESC,jid LIMIT ?)
      )`
          : ""
      }
      ORDER BY ts DESC,${single ? "" : "account,"}jid LIMIT ? OFFSET ?
    `,
      )
      .all(
        ...(sparse ? accounts : []),
        single ? accounts[0]! : ids,
        ...(browse ? [offset + limit, limit, offset] : []),
        q,
        q,
        q,
        q,
        ...(merge ? [ids, offset + limit] : []),
        limit,
        browse ? 0 : offset,
      ) as {
      account: string;
      jid: string;
      name: string | null;
      kind: string;
      ts: number;
      unread: number;
      rid?: number;
    }[];
  }
  historyCounts(account: string) {
    const current =
      "account=? AND version=(SELECT data_version FROM pragma_data_version)";
    const { chats, messages, oldest, newest } =
      this.db
        .prepare(
          `SELECT * FROM history_counts WHERE ${current} AND chats IS NOT NULL`,
        )
        .get(account) ??
      // Recount chats once per batch, leaving the larger message totals intact.
      this.db
        .prepare(
          `UPDATE history_counts SET chats=(SELECT count(*) FROM qr_chats WHERE account=?)
          WHERE ${current} RETURNING *`,
        )
        .get(account, account) ??
      this.db
        .prepare(
          `
        INSERT OR REPLACE INTO history_counts
        SELECT ?,data_version,
          (SELECT count(*) FROM qr_chats WHERE account=?),
          (SELECT count(*) FROM qr_messages WHERE account=?),
          (SELECT min(ts) FROM qr_messages WHERE account=? AND ts>0),
          (SELECT max(ts) FROM qr_messages WHERE account=?)
        FROM pragma_data_version RETURNING *`,
        )
        .get(account, account, account, account, account)!;
    return {
      chats: Number(chats),
      messages: Number(messages),
      oldest: oldest ? Number(oldest) : null,
      newest: newest ? Number(newest) : null,
    };
  }
  oldest(account: string, jid: string) {
    const chat = this.canonical(account, jid);
    const row = this.db
      .prepare(
        `SELECT id,from_me FROM qr_messages WHERE account=? AND chat IN (?,(SELECT alias FROM phone_links WHERE account=? AND canonical=?))
         AND ts>0 AND type NOT IN ('protocolMessage','senderKeyDistributionMessage') ORDER BY +ts,id LIMIT 1`,
      )
      .get(account, chat, account, chat);
    return row
      ? this.messages(account, {
          id: String(row.id),
          chat,
          fromMe: !!row.from_me,
          limit: 1,
          offset: 0,
        })[0]
      : undefined;
  }
  private messageLookup?: StatementSync;
  private echoLookup?: StatementSync;
  saveMessage(account: string, m: StoredMessage, replay?: boolean): void {
    const target = this.canonical(account, m.chatId);
    // A replay of an unpaired phone row must update that row, never create a second one.
    const phone = target.endsWith("@lid")
      ? this.phoneCopy(account, m.id, target, m.fromMe)
      : undefined;
    const chat =
      phone && (!phone.paired || phone.chat === m.chatId)
        ? String(phone.chat)
        : target;
    const raw = this.seal(
      m,
      `message:${account}:${m.id}:${chat}:${Number(m.fromMe)}`,
      true,
    );
    // A send echoes as an append. Check standalone writes before INSERT
    // invalidates history totals, without adding a lookup per bulk import row.
    if (replay === undefined && !this.db.isTransaction) {
      this.messageLookup ??= this.db.prepare(
        "SELECT 1 FROM messages WHERE account=? AND id=? AND chat=? AND from_me=?",
      );
      replay = !!this.messageLookup.get(account, m.id, chat, Number(m.fromMe));
    }
    if (
      !replay ||
      !this.db
        .prepare(
          "UPDATE messages SET raw=?,text=?,type=? WHERE account=? AND id=? AND chat=? AND from_me=?",
        )
        .run(raw, m.text, m.type, account, m.id, chat, Number(m.fromMe)).changes
    )
      (this.messageWrite ??= this.db.prepare(
        "INSERT INTO messages VALUES(?,?,?,?,?,?,?,?,?) ON CONFLICT(account,id,chat,from_me) DO UPDATE SET raw=excluded.raw,text=excluded.text,type=excluded.type",
      )).run(
        account,
        m.id,
        chat,
        Number(m.fromMe),
        m.timestamp,
        m.type,
        m.text,
        m.status,
        raw,
      );
    this.saveChat(account, chat, null, m.timestamp);
    // During an existing alias rewrite the source and destination coexist briefly.
    if (
      m.fromMe &&
      !phone &&
      chat === m.chatId &&
      (chat.endsWith("@lid") || chat.endsWith("@s.whatsapp.net"))
    ) {
      this.echoLookup ??= this.db.prepare(
        echoes + " AND p.account=? AND p.id=?",
      );
      for (const row of this.echoLookup.all(account, m.id))
        this.linkEcho(account, String(row.alias), String(row.canonical));
    }
    if (m.fromMe) {
      const destination = this.canonical(account, target);
      this.advanceStatus(
        account,
        m.id,
        destination,
        this.withReceipts(account, m.id, destination, m.status),
      );
    }
  }
  messages(
    account: string,
    options: {
      chat?: string;
      id?: string;
      fromMe?: boolean;
      before?: number;
      limit: number;
      offset: number;
    },
  ): StoredMessage[] {
    let sql = "SELECT * FROM qr_messages WHERE account=?";
    const args: (string | number)[] = [account];
    if (options.chat) {
      const c = this.canonical(account, options.chat);
      // Older stores may still have phone rows. Keep their original order across aliases.
      const legacy = this.db
        .prepare(
          `SELECT 1 FROM qr_aliases a WHERE a.account=? AND a.canonical=?
           AND EXISTS (SELECT 1 FROM messages m WHERE m.account=a.account AND m.chat=a.alias)`,
        )
        .get(account, c);
      if (legacy) {
        sql +=
          " AND (chat=? OR chat IN (SELECT alias FROM qr_aliases WHERE account=? AND canonical=?))";
        args.push(c, account, c);
      } else {
        sql += " AND chat=?";
        args.push(c);
      }
    }
    if (options.id) {
      sql += " AND id=?";
      args.push(options.id);
    }
    if (options.fromMe !== undefined) {
      sql += " AND from_me=?";
      args.push(Number(options.fromMe));
    }
    if (options.before !== undefined) {
      sql += " AND ts<?";
      args.push(options.before);
    }
    // For exact IDs, +ts avoids a full timeline scan. Keep its rowid order on ties.
    sql += options.id
      ? " ORDER BY +ts DESC,rowid LIMIT ? OFFSET ?"
      : " ORDER BY ts DESC,id DESC LIMIT ? OFFSET ?";
    args.push(options.limit, options.offset);
    return this.db
      .prepare(sql)
      .all(...args)
      .map((r) => this.messageRow(account, r));
  }
  private inboxPage?: StatementSync;
  inboxMessages(account: string, chat: string, limit: number, offset = 0) {
    // Merge two ordered index ranges instead of scanning the account timeline for each preview.
    this.inboxPage ??= this.db.prepare(`
      SELECT rowid AS rid,* FROM qr_messages WHERE account=? AND chat=? AND ${inboxContent}
      UNION ALL
      SELECT rowid AS rid,* FROM qr_messages WHERE account=?
      AND chat=(SELECT alias FROM phone_links WHERE account=? AND canonical=?) AND ${inboxContent}
      ORDER BY ts DESC,rid DESC LIMIT ? OFFSET ?`);
    chat = this.canonical(account, chat);
    return this.inboxPage
      .all(account, chat, account, account, chat, limit, offset)
      .map((r) => ({
        ...this.messageRow(account, r),
        rid: Number(r.rid),
      }));
  }
  private messageRow(account: string, r: Row): StoredMessage {
    const twin =
      r.from_me && r.chat === r.target
        ? this.phoneCopy(account, String(r.id), String(r.chat))
        : undefined;
    let status = String(r.status);
    if (twin && rank(String(twin.status)) > rank(status))
      status = String(twin.status);
    if (r.from_me && String(r.target).endsWith("@lid"))
      status = this.withReceipts(
        account,
        String(r.id),
        String(r.target),
        status,
      );
    return {
      ...this.open(
        r.raw as Uint8Array,
        `message:${account}:${r.id}:${r.chat}:${r.from_me}`,
      ),
      status,
    };
  }
  private phoneLookup?: StatementSync;
  private phoneCopy(account: string, id: string, chat: string, fromMe = true) {
    this.phoneLookup ??= this.db
      .prepare(`SELECT m.chat,m.status,l.id IS NOT NULL AS paired FROM phone_links x
      CROSS JOIN messages m ON m.account=x.account AND m.chat=x.alias
      LEFT JOIN messages l ON l.account=m.account AND l.id=m.id AND l.chat=x.canonical AND l.from_me=m.from_me
      WHERE x.account=? AND x.canonical=? AND m.id=? AND m.from_me=? AND (l.id IS NULL OR l.text=m.text)`);
    return this.phoneLookup.get(account, chat, id, Number(fromMe));
  }
  private outgoingStatus?: StatementSync;
  private outgoingWrite?: StatementSync;
  private advanceStatus(
    account: string,
    id: string,
    chat: string,
    status: string,
  ): boolean {
    this.outgoingStatus ??= this.db.prepare(
      "SELECT status FROM messages WHERE account=? AND id=? AND chat=? AND from_me=1",
    );
    const primary = this.outgoingStatus.get(account, id, chat);
    const twin = this.phoneCopy(account, id, chat);
    const row = primary ?? twin;
    if (twin && rank(status) <= rank(String(twin.status))) return false;
    if (!primary && twin) chat = String(twin.chat);
    if (!row || rank(status) <= rank(String(row.status))) return false;
    this.outgoingWrite ??= this.db.prepare(
      "UPDATE messages SET status=? WHERE account=? AND id=? AND chat=? AND from_me=1",
    );
    this.outgoingWrite.run(status, account, id, chat);
    return true;
  }
  private receiptStatus?: StatementSync;
  private receiptWrite?: StatementSync;
  receipt(
    account: string,
    key: { id: string; remoteJid?: string; fromMe?: boolean },
    status: string,
    participant = "",
  ): boolean {
    if (!key.id || !key.remoteJid || key.fromMe === false) return false;
    const chat = this.canonical(account, key.remoteJid);
    this.receiptStatus ??= this.db.prepare(
      "SELECT status FROM receipts WHERE account=? AND id=? AND chat=? AND participant=?",
    );
    const previous = this.receiptStatus.get(account, key.id, chat, participant);
    if (!previous || rank(status) > rank(String(previous.status))) {
      this.receiptWrite ??= this.db.prepare(
        "INSERT OR REPLACE INTO receipts VALUES(?,?,?,?,?,?)",
      );
      this.receiptWrite.run(
        account,
        key.id,
        chat,
        participant,
        status,
        Date.now(),
      );
    }
    if (!participant || !chat.endsWith("@g.us"))
      return this.advanceStatus(account, key.id, chat, status);
    return false;
  }
  private withReceipts(
    account: string,
    id: string,
    chat: string,
    status: string,
  ) {
    // A receipt can arrive before the message or before its address is resolved.
    for (const r of this.receipts(account, id)) {
      if (
        r.chat === chat &&
        (!r.participant || !chat.endsWith("@g.us")) &&
        rank(String(r.status)) > rank(status)
      )
        status = String(r.status);
    }
    return status;
  }
  private receiptList?: StatementSync;
  receipts(account: string, id: string): Row[] {
    this.receiptList ??= this.db.prepare(
      `SELECT r.id,COALESCE(x.canonical,r.chat) AS chat,r.participant,r.status,r.updated
          FROM receipts r LEFT JOIN phone_links x ON x.account=r.account AND x.alias=r.chat
          WHERE r.account=? AND r.id=? ORDER BY chat,r.participant,r.updated DESC`,
    );
    const rows = this.receiptList.all(account, id) as Row[];
    const result: Row[] = [];
    for (const row of rows) {
      const last = result.at(-1);
      if (
        !last ||
        last.chat !== row.chat ||
        last.participant !== row.participant
      )
        result.push(row);
      else if (rank(String(row.status)) > rank(String(last.status)))
        result[result.length - 1] = row;
    }
    return result;
  }
  acquireLease(owner: string): number {
    return this.transaction(() => {
      const r = this.db.prepare("SELECT * FROM lease WHERE id=1").get() as
        Row | undefined;
      if (r && Number(r.expires) > Date.now() && r.owner !== owner)
        throw new Error("Another service owns this data directory");
      const fence = Number(r?.fence ?? 0) + 1;
      this.db
        .prepare("INSERT OR REPLACE INTO lease VALUES(1,?,?,?)")
        .run(owner, Date.now() + 20000, fence);
      this.lease = { owner, fence };
      return fence;
    });
  }
  heartbeat(): void {
    this.assertLease();
    this.db
      .prepare("UPDATE lease SET expires=? WHERE id=1 AND owner=? AND fence=?")
      .run(Date.now() + 20000, this.lease!.owner, this.lease!.fence);
  }
  assertLease(): void {
    const r = this.db.prepare("SELECT * FROM lease WHERE id=1").get() as
      Row | undefined;
    if (
      !this.lease ||
      !r ||
      r.owner !== this.lease.owner ||
      Number(r.fence) !== this.lease.fence ||
      Number(r.expires) <= Date.now()
    )
      throw new Error("Service writer lease lost");
  }
  releaseLease(): void {
    if (this.lease)
      this.db
        .prepare(
          "UPDATE lease SET expires=0 WHERE id=1 AND owner=? AND fence=?",
        )
        .run(this.lease.owner, this.lease.fence);
    this.lease = undefined;
  }
  close(): void {
    this.releaseLease();
    this.db.close();
  }
}
