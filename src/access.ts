import { randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import type { Config } from "./config.js";
import { Store, hash } from "./store.js";

export type Permission =
  "read" | "send" | "manage" | "meta:read" | "meta:reply" | "meta:history";
export const oauthScope = (permission: string) =>
  permission.startsWith("meta:") ? permission : "whatsapp:" + permission;
type NumberGrant = { id: string; epoch: number };
type ChannelGrant = {
  customerId: string;
  accountId: string;
  metaIds: string[];
  numbers: NumberGrant[];
  permissions: Permission[];
  name: string;
  pendingOAuth: boolean;
};
const customerAnchor = (id: string) => "customer:" + id;
export type Principal = {
  role: "owner" | "account";
  profileId: string;
  name: string;
  permissions: Permission[];
  accountId?: string;
  accountIds?: string[];
  customerId?: string;
  metaIds?: string[];
  epoch?: number;
  tokenHash?: string;
  credentialHash?: string;
};
export const equalSecret = (a: string, b: string) =>
  Buffer.byteLength(a) === Buffer.byteLength(b) &&
  timingSafeEqual(Buffer.from(a), Buffer.from(b));
export class Access {
  readonly ownerProfileId: string;
  private readonly listingVersion;
  private readonly accountEpoch;
  constructor(
    readonly store: Store,
    private config: Config,
  ) {
    // Cache only the lookup hint in this SQLite connection. The encrypted
    // grant, current epochs and permissions remain authoritative. A re-anchor,
    // rewrite or revocation invalidates the hint in the same transaction.
    store.db.exec(`
      CREATE TEMP TABLE IF NOT EXISTS grant_anchor(id TEXT PRIMARY KEY,account TEXT NOT NULL);
      CREATE TEMP TRIGGER IF NOT EXISTS invalidate_written_grant
        AFTER INSERT ON main.slots WHEN NEW.kind='access-key'
        BEGIN DELETE FROM grant_anchor WHERE id=NEW.id; END;
      CREATE TEMP TRIGGER IF NOT EXISTS invalidate_removed_grant
        AFTER DELETE ON main.slots WHEN OLD.kind='access-key'
        BEGIN DELETE FROM grant_anchor WHERE id=OLD.id; END;
    `);
    this.listingVersion = store.db.prepare(
      "SELECT data_version || ':' || total_changes() AS version FROM pragma_data_version",
    );
    this.accountEpoch = store.db.prepare(
      "SELECT 1 FROM accounts WHERE id=? AND epoch=?",
    );
    this.ownerProfileId =
      store.get<string>("meta", "", "owner-profile") ?? randomUUID();
    store.put("meta", "", "owner-profile", this.ownerProfileId);
  }
  owner(): Principal {
    return {
      role: "owner",
      profileId: this.ownerProfileId,
      name: "All WhatsApp accounts",
      permissions: ["read", "send", "manage"],
      credentialHash: hash(this.config.adminToken),
    };
  }
  issue(
    accountId: string,
    permissions: Permission[],
    days = 30,
    name = "Agent",
    numbers?: string[],
    pendingOAuth = false,
  ): { token: string; id: string; expiresAt: number } {
    const account = this.store.account(accountId);
    if (
      !permissions.includes("read") ||
      permissions.some((p) => !["read", "send", "manage"].includes(p))
    )
      throw new Error(
        "Permissions must include read and use only read,send,manage",
      );
    if (!Number.isInteger(days) || days < (pendingOAuth ? 0 : 1) || days > 365)
      throw new Error("Token lifetime must be 1-365 days");
    const token = "wa_" + randomBytes(32).toString("base64url"),
      id = hash(token),
      expiresAt = days ? Date.now() + days * 86400000 : 0;
    this.store.put(
      "access-key",
      "",
      id,
      {
        accountId: account.id,
        pendingOAuth,
        numbers: numbers?.map((id) => ({
          id,
          epoch: this.store.account(id).epoch,
        })),
        epoch: account.epoch,
        permissions,
        name,
        createdAt: Date.now(),
        lastUsedAt: null,
      },
      pendingOAuth ? Date.now() + 125000 : expiresAt,
    );
    return { token, id, expiresAt };
  }
  // Official inboxes belong to the customer, even when there is no QR slot.
  // These pending records have no reusable native key. Only OAuth activates them.
  issueChannels(
    customerId: string,
    numbers: string[],
    metaIds: string[],
    name: string,
    historyAvailable = false,
  ) {
    if (!metaIds.length) throw new Error("Selecciona un canal.");
    const id = hash(randomUUID());
    const record: ChannelGrant = {
      customerId,
      accountId: customerAnchor(customerId),
      metaIds,
      name,
      numbers: numbers.map((id) => ({
        id,
        epoch: this.store.account(id).epoch,
      })),
      permissions: numbers.length
        ? ["read", "send", "meta:read", "meta:reply"]
        : ["meta:read", "meta:reply"],
      pendingOAuth: true,
    };
    if (historyAvailable) record.permissions.push("meta:history");
    this.store.put(
      "access-key",
      "",
      id,
      {
        ...record,
        consentVersion: "2026-12-24",
        createdAt: Date.now(),
        lastUsedAt: null,
      },
      Date.now() + 125000,
    );
    return this.channelPrincipal(id, record);
  }
  private currentNumbers(record: ChannelGrant) {
    const valid = this.store.db
      .prepare(`SELECT 1 FROM accounts a JOIN customers c ON c.id=?
      WHERE a.id=? AND a.epoch=? AND (c.account=a.id OR EXISTS
      (SELECT 1 FROM company_numbers n WHERE n.customer=c.id AND n.account=a.id))`);
    return record.numbers.filter((n) =>
      valid.get(record.customerId, n.id, n.epoch),
    );
  }
  private channelPrincipal(
    id: string,
    record: ChannelGrant,
    original?: Principal,
  ): Principal | null {
    const customer = record.customerId;
    if (
      record.accountId !== customerAnchor(customer) ||
      !this.store.db
        .prepare("SELECT 1 FROM customers WHERE id=?")
        .get(customer) ||
      (original &&
        (original.customerId !== customer ||
          record.metaIds.some((m) => !original.metaIds?.includes(m))))
    )
      return null;
    const numbers = this.currentNumbers(record);
    if (original && numbers.some((n) => !original.accountIds?.includes(n.id)))
      return null;
    if (record.pendingOAuth && numbers.length !== record.numbers.length)
      return null;
    const permissions = record.permissions.filter(
      (p) =>
        (numbers.length || p.startsWith("meta:")) &&
        (!original || original.permissions.includes(p)),
    );
    return {
      role: "account",
      profileId: hash("profile:" + customer),
      name: record.name,
      customerId: customer,
      metaIds: record.metaIds,
      permissions,
      tokenHash: id,
      accountIds: numbers.map((n) => n.id),
      accountId: numbers[0]?.id,
      epoch: numbers[0]?.epoch,
    };
  }
  private epochsMatch(numbers?: NumberGrant[]) {
    if (numbers == null) return true;
    if (!Array.isArray(numbers)) return false;
    if (numbers.length < 2 || numbers.some((n) => typeof n.id !== "string"))
      return numbers.every((n) => this.store.account(n.id).epoch === n.epoch);
    // Use the array index so duplicates are checked independently. Defer
    // names, missing IDs and ID/name collisions to the usual lookup.
    const rows = this.store.db
      .prepare(
        `SELECT ref.key AS idx, CASE WHEN x.name IS NULL THEN a.epoch END AS epoch
        FROM json_each(?) ref
        LEFT JOIN accounts a ON a.id=ref.value
        LEFT JOIN accounts x ON x.name=ref.value`,
      )
      .iterate(JSON.stringify(numbers.map((n) => n.id)));
    let checked = 0;
    for (const { idx, epoch } of rows) {
      const n = numbers[Number(idx)]!;
      if (Number(epoch ?? this.store.account(n.id).epoch) !== n.epoch)
        return false;
      checked++;
    }
    return checked === numbers.length;
  }
  identify(token: string): Principal | null {
    if (equalSecret(token, this.config.adminToken)) return this.owner();
    const id = hash(token),
      record = this.store.get<any>("access-key", "", id);
    if (!record || record.customerId) return null;
    try {
      const account = this.store.account(record.accountId);
      if (account.epoch !== record.epoch || !this.epochsMatch(record.numbers))
        return null;
      this.touch(id, record);
      return {
        role: "account",
        profileId: account.profileId,
        name: account.label ?? account.name,
        accountId: account.id,
        epoch: account.epoch,
        permissions: record.permissions,
        accountIds: record.numbers?.map((n: { id: string }) => n.id),
        tokenHash: id,
      };
    } catch {
      return null;
    }
  }
  touch(id: string, record = this.store.get("access-key", "", id)) {
    const now = Date.now();
    if (!record || record.pendingOAuth || record.lastUsedAt > now - 10000)
      return;
    const row = this.store.db
      .prepare(
        "SELECT expires FROM slots WHERE kind='access-key' AND account='' AND id=?",
      )
      .get(id);
    if (row)
      this.store.put(
        "access-key",
        "",
        id,
        { ...record, lastUsedAt: now },
        Number(row.expires),
      );
  }
  resolve(principal: Principal): Principal | null {
    if (principal.role === "owner")
      return principal.credentialHash === hash(this.config.adminToken)
        ? this.owner()
        : null;
    if (!principal.tokenHash) return null;
    const record = this.store.get<any>("access-key", "", principal.tokenHash);
    if (!record) return null;
    if (record.customerId)
      return this.channelPrincipal(principal.tokenHash, record, principal);
    if (principal.customerId || principal.metaIds) return null;
    try {
      const account = this.store.account(record.accountId);
      if (account.epoch !== record.epoch || !this.epochsMatch(record.numbers))
        return null;
      const accountIds: string[] | undefined = record.numbers?.map(
        (n: { id: string }) => n.id,
      );
      const consent = principal.accountIds && new Set(principal.accountIds);
      // An existing grant may lose a removed number, including its original primary.
      // Never allow the stored grant to widen the original OAuth consent.
      if (
        consent
          ? !accountIds?.includes(account.id) ||
            accountIds.some((id) => !consent.has(id))
          : account.id !== principal.accountId || accountIds !== undefined
      )
        return null;
      return {
        ...principal,
        accountId: account.id,
        accountIds,
        epoch: account.epoch,
        profileId: account.profileId,
        name: account.label ?? account.name,
        permissions: record.permissions,
      };
    } catch {
      return null;
    }
  }
  channelTokens(customer: string) {
    return this.tokens([], customer);
  }
  tokens(accountIds: string | string[], customer?: string) {
    type Grant = {
      id: string;
      numberIds: string[];
      metaIds?: string[];
      unconfirmed: boolean;
      connection?: string;
      provider?: string;
      name: string;
      permissions: Permission[];
      createdAt: number;
      expiresAt: number;
      lastUsedAt: number | null;
    };
    // Preserve number order for ties, with customer channels last.
    const anchors = new Map<string, { epoch?: number; grants: Grant[] }>();
    const version = this.listingVersion.get()!.version;
    const validEpochs = (numbers: NumberGrant[]) => {
      // Only reuse canonical account epochs while local and external writes are unchanged.
      const current = version === this.listingVersion.get()!.version;
      return numbers.every(
        (n) =>
          (current &&
            Number.isSafeInteger(n.epoch) &&
            anchors.get(n.id)?.epoch === n.epoch) ||
          this.accountEpoch.get(n.id, n.epoch),
      );
    };
    for (const id of [accountIds].flat()) {
      const account = this.store.account(id);
      anchors.set(account.id, { epoch: account.epoch, grants: [] });
    }
    if (customer !== undefined)
      anchors.set(customerAnchor(customer), { grants: [] });
    // Check the lookup hint before reading the slot page for its expiry.
    for (const r of this.store.db
      .prepare(
        `SELECT s.id,s.expires,g.account AS anchor FROM slots s
          LEFT JOIN grant_anchor g ON g.id=s.id
          WHERE s.kind='access-key' AND s.account=''
          AND CASE WHEN g.account IS NULL OR g.account IN (SELECT value FROM json_each(?))
                   THEN s.expires=0 OR s.expires>? END`,
      )
      .all(JSON.stringify([...anchors.keys()]), Date.now()) as any[]) {
      const v = this.store.get<any>("access-key", "", r.id);
      if (v?.accountId && !r.anchor)
        this.store.db
          .prepare("INSERT OR REPLACE INTO grant_anchor VALUES(?,?)")
          .run(r.id, v.accountId);
      const anchor = anchors.get(v?.accountId);
      if (
        anchor &&
        !v.pendingOAuth &&
        v.epoch === anchor.epoch &&
        (v.customerId || !v.numbers || validEpochs(v.numbers))
      )
        anchor.grants.push({
          id: r.id,
          numberIds: v.customerId
            ? this.currentNumbers(v).map((n) => n.id)
            : (v.numbers?.map((n: NumberGrant) => n.id) ?? [v.accountId]),
          metaIds: v.metaIds,
          unconfirmed: !!v.numbers && !v.connection && v.pendingOAuth !== false,
          connection: v.connection,
          provider: v.provider,
          name: v.name ?? "Agent",
          permissions: v.permissions,
          createdAt: v.createdAt ?? 0,
          expiresAt: r.expires,
          lastUsedAt: v.lastUsedAt ?? null,
        });
    }
    return [...anchors.values()].flatMap((a) => a.grants);
  }
  revoke(id: string): void {
    this.store.remove("wake", "", id);
    this.store.remove("access-key", "", id);
  }
  // Disconnecting the last authorized route must also free the agent seat.
  removeChannels(customer: string, removed: string[]) {
    if (!removed.length) return;
    const revoked = new Set(removed);
    for (const {
      id,
      metaIds,
      numberIds,
      permissions,
      expiresAt,
    } of this.channelTokens(customer)) {
      if (!metaIds?.some((m) => revoked.has(m))) continue;
      const remaining = metaIds.filter((m) => !revoked.has(m));
      if (
        !remaining.length &&
        (!numberIds.length || !permissions.includes("read"))
      ) {
        this.revoke(id);
        continue;
      }
      const grant = this.store.get("access-key", "", id);
      if (grant?.customerId === customer)
        this.store.put(
          "access-key",
          "",
          id,
          {
            ...grant,
            metaIds: remaining,
            permissions: remaining.length
              ? permissions
              : permissions.filter((v) => !v.startsWith("meta:")),
          },
          expiresAt,
        );
    }
  }
  removeNumber(accountId: string): void {
    const validEpoch = (n: NumberGrant) =>
      !!this.accountEpoch.get(n.id, n.epoch);
    for (const row of this.store.db
      .prepare(
        "SELECT id,expires FROM slots WHERE kind='access-key' AND account='' AND (expires=0 OR expires>?)",
      )
      .all(Date.now())) {
      const id = String(row.id);
      const grant = this.store.get("access-key", "", id);
      if (!grant) continue;
      const numbers: { id: string; epoch: number }[] = grant.numbers ?? [];
      if (
        grant.accountId !== accountId &&
        !numbers.some((n) => n.id === accountId)
      )
        continue;
      const remaining = numbers.filter((n) => n.id !== accountId);
      if (grant.customerId && !grant.pendingOAuth) {
        if (
          !remaining.length &&
          (!grant.metaIds.length || !grant.permissions.includes("meta:read"))
        ) {
          this.revoke(id);
          continue;
        }
        if (!remaining.length) this.store.remove("wake", "", id);
        this.store.put(
          "access-key",
          "",
          id,
          { ...grant, numbers: remaining },
          Number(row.expires),
        );
        continue;
      }
      if (
        !remaining.length ||
        grant.pendingOAuth ||
        !validEpoch({ id: grant.accountId, epoch: grant.epoch }) ||
        !numbers.every(validEpoch)
      ) {
        this.revoke(id);
        continue;
      }
      const anchor =
        remaining.find((n) => n.id === grant.accountId) ?? remaining[0]!;
      this.store.put(
        "access-key",
        "",
        id,
        {
          ...grant,
          accountId: anchor.id,
          epoch: anchor.epoch,
          numbers: remaining,
        },
        Number(row.expires),
      );
    }
  }
}
