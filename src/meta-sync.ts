import {
  assetDisplay,
  assetKey,
  assetRoutes,
  routeKey,
  GraphError,
  type MetaGraph,
  type Asset,
  type Kind,
} from "./meta-graph.js";
import { verifiedMessage, verifiedThread } from "./meta-history.js";
import type { CatalogEntry, MetaInbox } from "./meta-inbox.js";
import type { Connections } from "./connections.js";
import type { Diagnostics } from "./diagnostics.js";
import type { Store } from "./store.js";
import type { Reason } from "./operations.js";

const minute = 60000,
  day = 1440 * minute;
type Profile = {
  name?: string;
  handle?: string;
  coexistence?: boolean;
  status?: string;
  avatar?: number;
  checked: number;
};
type Sync = {
  after?: string;
  updated: number;
  started: number;
  chats: number;
  messages: number;
  skipped: number;
  incomplete?: boolean;
  finished: boolean;
};
type Settings = {
  customer: string;
  key: string;
  force: boolean;
  snapshot?: { revision: string; expires: number };
};
type Check = () => boolean;
type Social = "instagram" | "messenger";
type Health = { checked: number; subscribed?: boolean; unavailable?: boolean };
const rateLimited = (e: unknown) =>
  e instanceof GraphError && [4, 17, 32, 613, 80004, 429].includes(e.code);
const expired = (e: unknown) => e instanceof GraphError && e.code === 190;

// One bounded reader for the entire installation. Every awaited provider
// request is fenced by the customer, authorization, token and installation
// generation. A late result cannot recreate a removed channel.
export class MetaSync {
  private pending = new Map<string, Settings>();
  private busy?: Promise<void>;
  private stopped = false;
  private timer?: NodeJS.Timeout;
  private poll?: NodeJS.Timeout;
  constructor(
    private store: Store,
    private inbox: MetaInbox,
    private graph: MetaGraph | undefined,
    private connections: Connections,
    private allowed: (customer: string) => boolean,
    private diagnostics?: Diagnostics,
  ) {
    // SQLITE_FULL during indexing can roll back a caller's transaction.
    if (!graph || store.db.isTransaction) return;
    try {
      store.db.exec(
        "CREATE INDEX IF NOT EXISTS meta_catalog_expiry ON meta_catalog(route,expires)",
      );
    } catch (error) {
      const sqlite = error as { code?: string; errcode?: number };
      if (sqlite?.code !== "ERR_SQLITE_ERROR" || sqlite.errcode !== 13)
        throw error;
      console.warn(
        "Essoria: insufficient space for catalog index, retrying on next open",
      );
    }
  }
  start() {
    if (!this.graph) return;
    let fresh = new Map<string, number>(),
      version: number | undefined;
    const sweep = () => {
      try {
        // External commits can change the slots between the scan and the reads.
        const current =
          this.pending.size || this.store.db.isTransaction
            ? undefined
            : Number(
                this.store.db.prepare("PRAGMA data_version").get()
                  ?.data_version,
              );
        const previous = current === version ? fresh : undefined;
        version = current;
        fresh = new Map();
        const health =
          current === undefined
            ? ""
            : `,(SELECT hex(substr(h.data,1,12)) FROM slots h
               WHERE h.kind='meta-health' AND h.account=c.account AND h.id=c.id
                 AND h.expires=0 AND c.expires=0) AS health`;
        for (const row of this.store.db
          // Store.seal prefixes each write with a fresh nonce, even within one millisecond.
          .prepare(
            `SELECT account,id,hex(substr(data,1,12)) AS revision ${health}
             FROM slots c WHERE kind='meta-channel'`,
          )
          .all()) {
          const customer = String(row.account),
            key = String(row.id),
            id = customer + ":" + key,
            queued = this.pending.get(id)?.snapshot;
          // The worker still checks the live grant and installation before every refresh.
          if (
            queued &&
            queued.revision === row.revision &&
            queued.expires > Date.now()
          )
            continue;
          // A fresh check is valid only for the same asset and health writes.
          const stamp =
            row.health &&
            fresh.size < 16384 &&
            id + ":" + row.revision + ":" + row.health;
          const until = stamp && previous?.get(stamp);
          if (stamp && until && until > Date.now()) {
            fresh.set(stamp, until);
            continue;
          }
          const last = this.store.get<Health>("meta-health", customer, key);
          const asset = this.store.get<Asset>("meta-channel", customer, key);
          if (!asset?.token) continue;
          if (asset.expires <= Date.now()) {
            if (this.allowed(customer)) this.expired(customer, key);
          } else if (
            (!last || last.checked < Date.now() - 15 * minute) &&
            this.allowed(customer)
          )
            this.enqueue(customer, key, false, {
              revision: String(row.revision),
              expires: asset.expires,
            });
          else if (stamp && last)
            fresh.set(
              stamp,
              Math.min(last.checked + 15 * minute, asset.expires),
            );
        }
      } catch (e) {
        this.diagnostics?.failure("integration", "Provider", e);
      }
    };
    this.poll = setInterval(sweep, minute).unref();
    sweep();
  }
  stop() {
    this.stopped = true;
    clearTimeout(this.timer);
    clearInterval(this.poll);
    this.pending.clear();
  }
  enqueue(
    customer: string,
    key: string,
    force = true,
    snapshot?: Settings["snapshot"],
  ) {
    if (!this.graph || this.stopped) return;
    const id = customer + ":" + key;
    this.pending.set(id, {
      customer,
      key,
      force: force || !!this.pending.get(id)?.force,
      snapshot,
    });
    this.schedule();
  }
  private schedule() {
    if (this.stopped || this.busy || this.timer || !this.pending.size) return;
    this.timer = setTimeout(() => {
      this.timer = undefined;
      this.busy = this.next()
        .catch((e) => this.diagnostics?.failure("integration", "Provider", e))
        .finally(() => {
          this.busy = undefined;
          this.schedule();
        });
    }, 1200).unref();
  }
  private async next() {
    const next = this.pending.entries().next().value;
    if (!next) return;
    const [id, job] = next;
    this.pending.delete(id);
    await this.refresh(job.customer, job.key, job.force);
  }
  forget(customer: string, key: string) {
    this.pending.delete(customer + ":" + key);
    this.store.remove("meta-health", customer, key);
    this.connections.remove(customer, key);
  }
  expired(customer: string, key: string) {
    if (this.stopped) return;
    const a = this.store.get<Asset>("meta-channel", customer, key);
    if (a?.token)
      this.connections.record(
        customer,
        key,
        a.kind === "pages" ? "meta" : "whatsapp",
        "relink",
        "access_expired",
      );
  }
  offline(customer: string, route: string) {
    const link = this.store.get<{
      customer: string;
      key: string;
      archived?: boolean;
    }>("meta-route", "", route);
    if (link?.customer !== customer || link.archived) return "blocked" as const;
    if (this.connections.current(customer, link.key)?.relink)
      return "relink" as const;
    const h = this.store.get<Health>("meta-health", customer, link.key);
    if (h?.unavailable) return "blocked" as const;
    const p = this.profile(route);
    if (p?.status && !["CONNECTED", "REGISTERED"].includes(p.status))
      return "blocked" as const;
    return;
  }
  profile(route: string) {
    return this.store.get<Profile>("meta-profile", route, "current");
  }
  avatar(route: string) {
    return this.store.get<{ bytes: Buffer; mimeType: string }>(
      "meta-avatar",
      route,
      "current",
    );
  }
  display(customer: string, a: Asset, includeSummary = true) {
    const display = assetDisplay(a);
    const channels = display.channels.map((c) => {
      const p = this.profile(c.key),
        sync = includeSummary ? this.summary(c.key, c.kind) : undefined;
      return {
        ...c,
        name: p?.name || c.name,
        ...(p?.handle && { handle: p.handle }),
        ...(p?.avatar && {
          avatar: "/api/app/meta/avatar/" + c.key + "?v=" + p.avatar,
        }),
        ...(p && { checkedAt: p.checked }),
        sync,
        connection:
          this.offline(customer, c.key) ?? (p ? "available" : "unchecked"),
      };
    });
    return {
      ...display,
      channels,
      ...(a.kind === "pages" && { name: channels[0]?.name ?? a.name }),
      ...(a.kind === "whatsapp" && {
        status: this.profile(channels[0]!.key)?.status ?? a.status,
      }),
    };
  }
  summary(route: string, kind: Kind) {
    if (kind === "whatsapp") {
      const h = this.store.get<{ at: number; count: number }>(
        "meta-sync",
        route,
        "phone",
      );
      return {
        state: h
          ? "shared"
          : this.profile(route)?.coexistence
            ? "waiting"
            : "webhooks",
        updated: h?.at ?? null,
      };
    }
    const s = this.store.get<Sync>("meta-sync", route, "catalog");
    const rows = Number(
      this.store.db
        .prepare(
          "SELECT COUNT(*) n FROM meta_catalog WHERE route=? AND expires>?",
        )
        .get(route, Date.now())!.n,
    );
    return {
      state: !s
        ? "pending"
        : !s.finished
          ? "syncing"
          : s.incomplete || s.skipped
            ? "partial"
            : "ready",
      chats: rows,
      updated: s?.updated ?? null,
      skipped: s?.skipped ?? 0,
    };
  }
  async refresh(customer: string, key: string, force = true) {
    const graph = this.graph;
    if (!graph || this.stopped || !this.allowed(customer)) return;
    const a = this.store.get<Asset>("meta-channel", customer, key);
    if (!a?.token || assetKey(a) !== key) return;
    if (a.expires <= Date.now()) {
      this.expired(customer, key);
      return;
    }
    const channels = assetRoutes(a)
      .filter((c) => !a.archived?.includes(c.kind))
      .map((c) => ({
        ...c,
        route: routeKey(c.kind, c.id),
      }));
    const initial = channels.map((c) =>
      this.inbox.channelId(customer, key, c.route),
    );
    if (!initial.every(Boolean)) return;
    const valid = () => {
      if (this.stopped) return false;
      const latest = this.store.get<Asset>("meta-channel", customer, key);
      return (
        !!latest &&
        latest.token === a.token &&
        a.expires > Date.now() &&
        latest.expires === a.expires &&
        this.allowed(customer) &&
        channels.every(
          (c, i) => this.inbox.channelId(customer, key, c.route) === initial[i],
        )
      );
    };
    const family = a.kind === "whatsapp" ? "whatsapp" : "meta";
    let health: Health = { checked: Date.now() };
    const track = this.diagnostics?.track;
    let reason: Reason | undefined;
    try {
      const subscribed = await graph.subscribed(a);
      if (!valid()) return;
      health.subscribed = subscribed;
      if (subscribed === false) {
        health.unavailable = true;
        this.store.put("meta-health", customer, key, health);
        this.connections.record(customer, key, family, "relink", "unlinked");
        return;
      }
      for (const c of channels) {
        if (!valid()) return;
        const old = this.profile(c.route);
        const info = await graph.profile(a, c.kind);
        if (!valid()) return;
        if (
          c.kind === "messenger" &&
          a.instagram &&
          !a.archived?.includes("instagram") &&
          a.instagram.id !== info.instagram
        ) {
          // A missing field can be a permission change. Do not pull data from
          // a newly attached Instagram account without a fresh selection.
          const ig = channels.find((x) => x.kind === "instagram");
          if (ig)
            this.store.put(
              "meta-profile",
              ig.route,
              "current",
              {
                ...this.profile(ig.route),
                status: "UNAVAILABLE",
                checked: Date.now(),
              },
              Date.now() + day,
            );
          reason = "permissions";
        }
        if (
          c.kind === "whatsapp" &&
          info.status &&
          !["CONNECTED", "REGISTERED"].includes(info.status)
        )
          reason = "status";
        let avatar = old?.avatar,
          avatarFailure = false;
        const current: Profile = {
          name: info.name || c.name,
          handle: info.handle,
          status: info.status,
          coexistence: info.coexistence,
          checked: Date.now(),
        };
        if (force || !avatar || avatar < Date.now() - 6 * 60 * minute) {
          try {
            const url =
              c.kind === "whatsapp"
                ? await graph.businessPicture(a)
                : info.photo;
            if (!valid()) return;
            if (url) {
              const image = await graph.avatar(url);
              if (!valid()) return;
              avatar = Date.now();
              this.store.put(
                "meta-avatar",
                c.route,
                "current",
                image,
                avatar + day,
              );
            } else {
              this.store.remove("meta-avatar", c.route, "current");
              avatar = undefined;
            }
          } catch (e) {
            if (expired(e)) throw e;
            if (!valid()) return;
            if (!this.avatar(c.route)) avatar = undefined;
            avatarFailure = true;
          }
        }
        this.store.put(
          "meta-profile",
          c.route,
          "current",
          { ...current, avatar },
          Date.now() + day,
        );
        track?.({
          event: "profile",
          outcome: avatarFailure ? "partial" : "ok",
          avatar: !!avatar,
          ...(avatarFailure && { reason: "provider" as const }),
          channel: c.kind,
          source: "probe",
        });
        if (reason === "permissions") break;
      }
      if (!valid()) return;
      const prior = this.connections.current(customer, key);
      if (reason)
        this.connections.record(customer, key, family, "interrupted", reason);
      else if (subscribed === true || !prior?.relink)
        this.connections.record(customer, key, family, "connected", "startup");
      this.store.put("meta-health", customer, key, health);
      for (const c of channels) {
        if (
          c.kind === "whatsapp" ||
          (reason === "permissions" && c.kind === "instagram")
        )
          continue;
        if (!valid()) return;
        try {
          await this.collect(
            graph,
            customer,
            a,
            c.kind,
            c.route,
            c.id,
            valid,
            force,
          );
        } catch (e) {
          if (!valid()) return;
          if (expired(e) || rateLimited(e)) throw e;
          track?.({
            event: "history",
            outcome: "error",
            channel: c.kind,
            reason: "provider",
            source: "sync",
          });
          this.diagnostics?.failure("integration", "Provider", e);
        }
      }
    } catch (e) {
      if (!valid()) return;
      const last = this.store.get<Health>("meta-health", customer, key);
      this.store.put("meta-health", customer, key, {
        ...last,
        checked: Date.now(),
      });
      if (expired(e)) this.expired(customer, key);
      else {
        const reason = rateLimited(e)
          ? "rate_limit"
          : e instanceof GraphError && [10, 200, 3].includes(e.code)
            ? "permissions"
            : "network";
        this.connections.record(customer, key, family, "interrupted", reason);
        track?.({
          event: "profile",
          outcome: "error",
          channel: family,
          source: "probe",
          reason,
        });
        this.diagnostics?.failure("integration", "Provider", e);
      }
    }
  }
  private async collect(
    graph: MetaGraph,
    customer: string,
    a: Asset,
    kind: Social,
    route: string,
    self: string,
    valid: Check,
    force: boolean,
  ) {
    const prev = this.store.get<Sync>("meta-sync", route, "catalog");
    if (
      !force &&
      prev?.finished &&
      prev.updated >
        Date.now() - (prev.incomplete ? 30 * minute : 6 * 60 * minute)
    )
      return;
    const since = this.inbox.since(customer, route);
    const sync: Sync =
      prev && !prev.finished && prev.after && prev.started > Date.now() - day
        ? prev
        : {
            started: Date.now(),
            updated: Date.now(),
            finished: false,
            chats: 0,
            messages: 0,
            skipped: 0,
          };
    const started = Date.now(),
      visited = new Set<string>();
    this.store.put("meta-sync", route, "catalog", sync);
    let remaining = 24;
    try {
      for (let page = 0; page < 8 && valid(); page++) {
        if (sync.after && visited.has(sync.after)) {
          sync.incomplete = true;
          sync.finished = true;
          break;
        }
        if (sync.after) visited.add(sync.after);
        let result;
        try {
          result = await graph.historyPage(a, kind, sync.after);
        } catch (e) {
          if (sync.after && e instanceof GraphError && e.code === 100)
            sync.after = undefined;
          throw e;
        }
        if (!valid()) return;
        const entries: CatalogEntry[] = [];
        this.store.transaction(() => {
          for (const value of result.data) {
            const row = verifiedThread(value, self);
            if (!row) {
              sync.skipped++;
              continue;
            }
            this.inbox.catalog(customer, route, row);
            entries.push(row);
            sync.chats++;
          }
        });
        for (const thread of entries) {
          if (!valid()) return;
          // Pre-link chats only require a metadata lookup. A recent inbound
          // can establish a reply window, but its text never enters storage.
          const cutoff = Math.max(
            Date.now() - 30 * day,
            Math.min(since - 2000, Date.now() - day),
          );
          if (
            thread.stamp < cutoff ||
            (!force && prev?.finished && thread.stamp < prev.started - 60000)
          )
            continue;
          if (remaining <= 0) {
            sync.incomplete = true;
            continue;
          }
          let cursor: string | undefined;
          try {
            for (let batch = 0; batch < 4 && remaining > 0; batch++) {
              remaining--;
              const msgs = await graph.historyPage(
                a,
                kind,
                cursor,
                thread.conversation,
              );
              if (!valid()) return;
              let older = false;
              this.store.transaction(() => {
                for (const value of msgs.data) {
                  const m = verifiedMessage(value, self, thread.peer);
                  if (!m?.mid) {
                    sync.incomplete = true;
                    continue;
                  }
                  if (m.at < cutoff) {
                    older = true;
                    continue;
                  }
                  if (
                    this.inbox.saveHistory(
                      customer,
                      route,
                      m.mid,
                      m.at,
                      {
                        peer: thread.peer,
                        label: thread.label,
                        anonymous: thread.anonymous,
                        text: m.text,
                        placeholder: m.placeholder,
                        attachments: m.attachments,
                      },
                      m.outgoing,
                    )
                  )
                    sync.messages++;
                }
              });
              if (msgs.incomplete) sync.incomplete = true;
              if (older || !msgs.next) break;
              cursor = msgs.next;
              if (batch === 3 || !remaining) sync.incomplete = true;
            }
          } catch (e) {
            if (!valid()) return;
            if (expired(e) || rateLimited(e)) throw e;
            sync.incomplete = true;
          }
        }
        if (!valid()) return;
        if (result.incomplete) sync.incomplete = true;
        sync.after = result.next;
        sync.finished = !result.next;
        sync.updated = Date.now();
        this.store.put("meta-sync", route, "catalog", sync);
        if (sync.finished) break;
      }
    } catch (e) {
      if (valid()) {
        sync.incomplete = true;
        sync.finished = !sync.after;
        sync.updated = Date.now();
        this.store.put("meta-sync", route, "catalog", sync);
      }
      throw e;
    }
    if (!valid()) return;
    this.store.put("meta-sync", route, "catalog", sync);
    this.diagnostics?.track({
      event: "history",
      source: "sync",
      outcome:
        sync.incomplete || sync.skipped || !sync.finished ? "partial" : "ok",
      channel: kind,
      chats: sync.chats,
      messages: sync.messages,
      duration_ms: Date.now() - started,
    });
  }
}
