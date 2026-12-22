import { randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import type { Config } from "./config.js";
import { Store, hash } from "./store.js";

export type Permission = "read" | "send" | "manage";
export type Principal = {
  role: "owner" | "account";
  profileId: string;
  name: string;
  permissions: Permission[];
  accountId?: string;
  accountIds?: string[];
  epoch?: number;
  tokenHash?: string;
  credentialHash?: string;
};
export const equalSecret = (a: string, b: string) =>
  Buffer.byteLength(a) === Buffer.byteLength(b) &&
  timingSafeEqual(Buffer.from(a), Buffer.from(b));
export class Access {
  readonly ownerProfileId: string;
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
  identify(token: string): Principal | null {
    if (equalSecret(token, this.config.adminToken)) return this.owner();
    const id = hash(token),
      record = this.store.get<any>("access-key", "", id);
    if (!record) return null;
    try {
      const account = this.store.account(record.accountId);
      if (
        record.numbers?.some(
          (n: { id: string; epoch: number }) =>
            this.store.account(n.id).epoch !== n.epoch,
        )
      )
        return null;
      if (account.epoch !== record.epoch) return null;
      const row = this.store.db
        .prepare(
          "SELECT expires FROM slots WHERE kind='access-key' AND account='' AND id=?",
        )
        .get(id) as any;
      if (!record.lastUsedAt || record.lastUsedAt < Date.now() - 10000) {
        record.lastUsedAt = Date.now();
        this.store.put("access-key", "", id, record, Number(row.expires));
      }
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
  resolve(principal: Principal): Principal | null {
    if (principal.role === "owner")
      return principal.credentialHash === hash(this.config.adminToken)
        ? this.owner()
        : null;
    if (!principal.tokenHash) return null;
    const record = this.store.get<any>("access-key", "", principal.tokenHash);
    if (!record) return null;
    try {
      const account = this.store.account(record.accountId);
      if (
        record.numbers?.some(
          (n: { id: string; epoch: number }) =>
            this.store.account(n.id).epoch !== n.epoch,
        )
      )
        return null;
      const accountIds: string[] | undefined = record.numbers?.map(
        (n: { id: string }) => n.id,
      );
      // An existing grant may lose a removed number, including its original primary.
      // Never allow the stored grant to widen the original OAuth consent.
      if (
        account.epoch !== record.epoch ||
        (principal.accountIds
          ? !accountIds?.includes(account.id) ||
            accountIds.some((id) => !principal.accountIds!.includes(id))
          : account.id !== principal.accountId || accountIds !== undefined)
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
  tokens(accountId: string): {
    id: string;
    numberIds: string[];
    unconfirmed: boolean;
    connection?: string;
    provider?: string;
    name: string;
    permissions: Permission[];
    createdAt: number;
    expiresAt: number;
    lastUsedAt: number | null;
  }[] {
    const account = this.store.account(accountId),
      out = [];
    for (const r of this.store.db
      .prepare(
        `SELECT s.id,s.expires,g.account AS anchor FROM slots s
          LEFT JOIN grant_anchor g ON g.id=s.id
          WHERE s.kind='access-key' AND s.account='' AND (s.expires=0 OR s.expires>?)
          AND (g.account IS NULL OR g.account=?)`,
      )
      .all(Date.now(), account.id) as any[]) {
      const v = this.store.get<any>("access-key", "", r.id);
      if (v?.accountId && !r.anchor)
        this.store.db
          .prepare("INSERT OR REPLACE INTO grant_anchor VALUES(?,?)")
          .run(r.id, v.accountId);
      if (
        v?.accountId === account.id &&
        !v.pendingOAuth &&
        v.epoch === account.epoch &&
        (!v.numbers ||
          v.numbers.every((n: { id: string; epoch: number }) =>
            this.store.db
              .prepare("SELECT 1 FROM accounts WHERE id=? AND epoch=?")
              .get(n.id, n.epoch),
          ))
      )
        out.push({
          id: r.id,
          numberIds: v.numbers?.map((n: { id: string }) => n.id) ?? [
            account.id,
          ],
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
    return out;
  }
  revoke(id: string): void {
    this.store.remove("wake", "", id);
    this.store.remove("access-key", "", id);
  }
  removeNumber(accountId: string): void {
    const epoch = this.store.db.prepare(
      "SELECT 1 FROM accounts WHERE id=? AND epoch=?",
    );
    const validEpoch = (n: { id: string; epoch: number }) =>
      !!epoch.get(n.id, n.epoch);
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
