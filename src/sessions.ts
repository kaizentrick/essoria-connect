import {
  cleanName,
  safeMime,
  parseUpload,
  MediaLimitError,
  type Upload,
  type ParsedMedia,
  type MediaKind,
} from "./media.js";
import {
  qrOffline,
  ConnectionError,
  type ConnectionChange,
} from "./connections.js";
import type { Track, Reason } from "./operations.js";
import type { Failure } from "./diagnostics.js";
import { setImmediate as yieldTurn } from "node:timers/promises";
import {
  generateMessageIDV2,
  getContentType,
  normalizeMessageContent,
  jidNormalizedUser,
  type AuthenticationState,
} from "@whiskeysockets/baileys";
import { Store, hash, type Account, type StoredMessage } from "./store.js";
import {
  baileysDriver,
  DisconnectReason,
  initAuthCreds,
  proto,
  type DriverFactory,
  type SocketPort,
  type EventBatch,
} from "./driver.js";

type SeatSweep = {
  version?: string;
  starts: number;
  seats: Map<string, string[]>;
};
type Runtime = {
  socket?: SocketPort;
  creds: any;
  closed: boolean;
  sealed?: boolean;
  generation: number;
  qrTimer?: NodeJS.Timeout;
  qr?: Readonly<{
    account: string;
    value: string;
    generation: number;
    createdAt: number;
    expiresAt: number;
  }>;
  queue: Promise<void>;
  groupReads: Map<string | undefined, Promise<any>>;
  retry?: NodeJS.Timeout;
  attempts: number;
  started: number;
  opened?: number;
  drained?: boolean;
  loggingOut?: boolean;
};
function clearQr(rt: Runtime) {
  clearTimeout(rt.qrTimer);
  rt.qrTimer = undefined;
  rt.qr = undefined;
}
// Only the protocol category leaves this function. The original node may
// include message IDs, recipients, or other private provider data.
function disconnectReason(error: any): Reason {
  const node = error?.data;
  if (node?.tag === "ack") {
    switch (node.attrs?.class) {
      case "status":
        return "status_ack";
      case "message":
        return "message_ack";
      case "receipt":
        return "receipt_ack";
      default:
        return "other_ack";
    }
  }
  switch (error?.output?.statusCode) {
    case DisconnectReason.restartRequired:
      return "restart_required";
    case DisconnectReason.timedOut:
      return "timeout";
    case DisconnectReason.connectionClosed:
      return "connection_closed";
    case DisconnectReason.unavailableService:
      return "service_unavailable";
    default:
      return "unknown_disconnect";
  }
}
function qrMediaDetails(stored: StoredMessage) {
  const raw = (stored.raw as any)?.message;
  let content = raw;
  for (let i = 0; i < 6 && content; i++) {
    if (
      content.viewOnceMessage ||
      content.viewOnceMessageV2 ||
      content.viewOnceMessageV2Extension
    )
      return { once: true };
    content =
      content.ephemeralMessage?.message ??
      content.documentWithCaptionMessage?.message;
  }
  const normalized = normalizeMessageContent(raw);
  const data = normalized && (normalized as any)[stored.type];
  const mediaType: MediaKind | undefined = (
    {
      audioMessage: "audio",
      imageMessage: "image",
      videoMessage: "video",
      documentMessage: "document",
      ptvMessage: "video",
      stickerMessage: "image",
    } as Record<string, MediaKind>
  )[stored.type];
  const size = Number(data?.fileLength);
  return {
    once: !!data?.viewOnce,
    mediaType,
    fileName: cleanName(data?.fileName),
    mimeType: safeMime(data?.mimetype),
    bytes: Number.isSafeInteger(size) && size > 0 ? size : undefined,
  };
}
export function qrAttachment(m: StoredMessage) {
  const { once, mediaType, ...details } = qrMediaDetails(m);
  return mediaType && !once
    ? { attachment: { kind: mediaType, ...details } }
    : once
      ? { viewOnce: true }
      : {};
}
const errorText = (error: unknown) =>
  error instanceof Error ? error.message : "Provider operation failed";
export class SendConflict extends Error {}
export class SendUncertain extends Error {}
export class ChatUnavailable extends Error {}
export class Sessions {
  private active = new Map<string, Runtime>();
  private starting = new Map<string, Promise<Account>>();
  private sending = new Map<string, Promise<unknown>>();
  private sendQueues = new Map<string, Promise<unknown>>();
  private importQueue = Promise.resolve();
  private removing = new Set<string>();
  private stopped = false;
  private closing?: Promise<void>;
  private drainFailed = false;
  constructor(
    readonly store: Store,
    private driver: DriverFactory = baileysDriver,
    readonly maxMediaBytes = 5 * 1024 * 1024,
    private beforeSend?: (
      account: string,
      requestId: string,
      key: string,
    ) => void,
    private failure?: Failure,
  ) {}
  track?: Track;
  settleSend?: (key: string, accepted: boolean) => void;
  onConnection?: (
    id: string,
    change: ConnectionChange,
    reason: Reason,
    uptimeMs?: number,
  ) => void;
  private notify(
    id: string,
    change: ConnectionChange,
    reason: Reason,
    uptimeMs?: number,
  ) {
    try {
      this.onConnection?.(id, change, reason, uptimeMs);
    } catch (e) {
      this.failure?.("connections", "Database", e);
    }
  }
  onIncoming?: (
    account: string,
    message: StoredMessage,
    newChat: boolean,
  ) => void;
  canRun?: (id: string, sweep?: SeatSweep) => boolean;
  beforePairing?: (id: string) => void;
  async resume(): Promise<void> {
    await this.reconcileAccess(true, true);
  }
  // Pause idle sockets without logging the phone out. Remember only already
  // linked sessions that opted into autostart. A manual pause always wins.
  async reconcileAccess(allowResume: boolean, startup = false): Promise<void> {
    // Only the seat order is reusable, and only for this pass.
    const seats = new Map<string, string[]>();
    const sweep = { seats, starts: 0 };
    const state = this.store.db.prepare(
      "SELECT state FROM accounts WHERE id=? AND autostart=1",
    );
    for (const account of this.store.db
      .prepare("SELECT id FROM accounts WHERE autostart=1 ORDER BY name")
      .all()) {
      const id = String(account.id);
      if (this.stopped) return;
      if (
        this.removing.has(id) ||
        this.starting.has(id) ||
        this.sendQueues.has(id)
      )
        continue;
      const row = state.get(id);
      if (!row) continue;
      const rt = this.active.get(id);
      // An abandoned QR must not reconnect forever. Never time out a linked
      // device, an active socket, or a pairing that already received credentials.
      if (
        this.beforePairing &&
        rt &&
        !rt.creds?.me?.id &&
        Date.now() - rt.started >= 5 * 60000 &&
        row.state !== "open" &&
        !this.hasLinkedSession(id)
      ) {
        seats.clear();
        await this.pause(id, false);
        continue;
      }
      if (this.canRun && !this.canRun(id, sweep)) {
        if (row.state !== "paused") {
          seats.clear();
          await this.pause(id, this.hasLinkedSession(id));
        }
      } else if (allowResume && (startup || row.state === "paused")) {
        if (!startup) seats.clear();
        await this.startAccount(id, startup ? sweep : undefined).catch(() =>
          seats.clear(),
        );
      }
    }
  }
  start(nameOrId: string): Promise<Account> {
    return this.startAccount(nameOrId);
  }
  private startAccount(nameOrId: string, sweep?: SeatSweep): Promise<Account> {
    if (this.stopped)
      return Promise.reject(new Error("Service is shutting down"));
    const account = this.store.account(nameOrId),
      pending = this.starting.get(account.id);
    this.checkRemoval(account.id);
    if (this.canRun && !this.canRun(account.id, sweep))
      return Promise.reject(new Error("La cuenta no tiene acceso activo."));
    if (pending) return pending;
    const work = this.connect(account, sweep).finally(() =>
      this.starting.delete(account.id),
    );
    this.starting.set(account.id, work);
    return work;
  }
  private async connect(account: Account, sweep?: SeatSweep): Promise<Account> {
    this.store.assertLease();
    const old = this.active.get(account.id);
    if (old && !old.closed) return this.store.account(account.id);
    if (old) {
      if (old.retry) clearTimeout(old.retry);
      await old.socket?.close();
      if (this.active.get(account.id) !== old || this.stopped)
        throw new Error("Pairing was cancelled");
    }
    // No await between admission and recording autostart. The single writer
    // sees a new slot before a concurrent pairing can consume it.
    this.beforePairing?.(account.id);
    const rt: Runtime = {
      started: old?.started ?? Date.now(),
      creds: this.store.get("auth", account.id, "creds") ?? initAuthCreds(),
      closed: false,
      generation: (old?.generation ?? 0) + 1,
      queue: Promise.resolve(),
      groupReads: new Map(),
      attempts: old?.attempts ?? 0,
    };
    this.active.set(account.id, rt);
    const updated = this.store.updateAccount(account.id, {
      state: "connecting",
      autoStart: true,
      lastError: null,
    });
    if (sweep && updated) sweep.starts++;
    const guard = () => {
      if (this.active.get(account.id) !== rt || rt.closed || rt.sealed)
        throw new Error("Stale WhatsApp session");
      this.store.assertLease();
    };
    const auth: AuthenticationState = {
      creds: rt.creds,
      keys: {
        get: async (type, ids) => {
          guard();
          const out: any = {};
          for (const id of ids) {
            let value = this.store.get("auth", account.id, `${type}:${id}`);
            if (type === "app-state-sync-key" && value)
              value = proto.Message.AppStateSyncKeyData.fromObject(value);
            if (value !== undefined) out[id] = value;
          }
          return out;
        },
        set: async (data) => {
          guard();
          this.store.transaction(() => {
            for (const [kind, entries] of Object.entries(data))
              for (const [id, value] of Object.entries(entries ?? {})) {
                if (value == null)
                  this.store.remove("auth", account.id, `${kind}:${id}`);
                else this.store.put("auth", account.id, `${kind}:${id}`, value);
              }
          });
        },
      },
    };
    try {
      rt.socket = await this.driver({
        auth,
        getMessage: async (key) =>
          (
            this.store.messages(account.id, {
              id: key.id,
              chat: key.remoteJid,
              fromMe: key.fromMe,
              limit: 1,
              offset: 0,
            })[0]?.raw as any
          )?.message,
        onEvents: (events) => {
          if (rt.sealed || rt.closed || this.active.get(account.id) !== rt)
            return Promise.resolve();
          rt.queue = rt.queue
            .catch(() => {})
            .then(() => this.events(account.id, rt, events));
          return rt.queue.catch((error) => {
            // A later successful batch must not mask a failed commit at shutdown.
            if (this.stopped) this.drainFailed = true;
            this.providerError(account.id, rt, error);
          });
        },
        onError: (error) => {
          if (!rt.sealed) this.providerError(account.id, rt, error);
        },
      });
      if (this.active.get(account.id) !== rt) {
        await rt.socket.close();
        throw new Error("Pairing was cancelled");
      }
      if (this.stopped) throw new Error("Service is shutting down");
      return this.store.account(account.id);
    } catch (error) {
      if (this.stopped) throw error;
      this.providerError(account.id, rt, error);
      if (this.active.get(account.id) === rt) {
        rt.closed = true;
        clearQr(rt);
        if (rt.creds.me?.id) this.notify(account.id, "interrupted", "network");
        this.retry(account.id, rt);
      }
      throw error;
    }
  }
  private retry(id: string, rt: Runtime, immediate = false): void {
    if (this.stopped) return;
    if (rt.retry) clearTimeout(rt.retry);
    if (rt.opened && Date.now() - rt.opened >= 60000) rt.attempts = 0;
    const attempt = rt.attempts++;
    const wait =
      immediate && attempt === 0
        ? 250
        : Math.min(60000, 1000 * 2 ** Math.min(attempt, 6)) +
          Math.floor(Math.random() * 500);
    rt.retry = setTimeout(() => {
      if (this.active.get(id) === rt && !this.stopped)
        void this.start(id).catch(() => {});
    }, wait);
    rt.retry.unref();
  }
  private providerError(id: string, rt: Runtime, error: unknown): void {
    if (this.active.get(id) !== rt) return;
    try {
      this.store.assertLease();
    } catch {
      return;
    }
    this.failure?.("connections", "Provider", error);
    this.store.updateAccount(id, {
      // A nonfatal batch error must not leave a working transport offline.
      ...(!rt.opened && !rt.closed ? { state: "error" } : {}),
      lastError: "No se pudo procesar un evento de WhatsApp.",
    });
  }
  // Share one short synchronous turn between all phones. Yielding separately
  // on each socket still allows a burst of imports to starve HTTP and the lease.
  private async writeBatch(
    id: string,
    rt: Runtime,
    rows: any[],
    apply: (row: any) => void,
  ): Promise<void> {
    const valid = () => this.active.get(id) === rt && !rt.closed;
    if (!rows.length || !valid()) return;
    if (rows.length === 1) {
      this.store.assertLease();
      apply(rows[0]);
      return;
    }
    let offset = 0;
    while (offset < rows.length && valid()) {
      const work = this.importQueue.then(async () => {
        await yieldTurn();
        if (!valid()) return;
        this.store.assertLease();
        this.store.transaction(() => {
          const end = Math.min(rows.length, offset + 64);
          const until = performance.now() + 8;
          do {
            apply(rows[offset++]);
          } while (offset < end && performance.now() < until);
        });
      });
      this.importQueue = work.catch(() => {});
      await work;
    }
  }
  private async events(
    id: string,
    rt: Runtime,
    events: EventBatch,
  ): Promise<void> {
    if (this.active.get(id) !== rt || rt.closed) return;
    this.store.assertLease();
    if (events["creds.update"]) {
      Object.assign(rt.creds, events["creds.update"]);
      this.store.put("auth", id, "creds", rt.creds);
    }
    const connection = events["connection.update"];
    if (connection?.qr && !this.stopped) {
      clearQr(rt);
      const at = Date.now(),
        ttl = 43000;
      rt.qr = Object.freeze({
        account: id,
        value: connection.qr,
        generation: ++rt.generation,
        createdAt: at,
        expiresAt: at + ttl,
      });
      rt.qrTimer = setTimeout(clearQr, ttl, rt).unref();
      this.store.updateAccount(id, { state: "qr" });
    }
    if (connection?.connection === "open") {
      clearQr(rt);
      rt.opened = Date.now();
      const user = rt.socket?.user();
      const account = this.store.account(id);
      const selfJid = user?.id ? jidNormalizedUser(user.id) : null;
      const changed = account.selfJid && selfJid && account.selfJid !== selfJid;
      if (changed) {
        rt.closed = true;
        this.active.delete(id);
        this.store.clear("auth", id);
        this.store.updateAccount(id, {
          state: "identity_mismatch",
          autoStart: false,
          epoch: account.epoch + 1,
          syncStatus: "unknown",
          syncProgress: null,
          lastError:
            "This account belongs to a different number. Create a new account for the new number.",
        });
        this.notify(id, "relink", "identity_changed");
        void rt.socket
          ?.logout()
          .catch(() => {})
          .finally(() => rt.socket?.close().catch(() => {}));
        return;
      }
      this.store.updateAccount(id, {
        state: "open",
        selfJid,
        // A WhatsApp profile name is only a fallback for an unnamed instance.
        label: account.label ?? user?.name ?? null,
        lastError: null,
        ...(account.syncStatus === "unknown" && { syncStatus: "syncing" }),
      });
      this.store.put("auth", id, "creds", rt.creds);
      this.track?.({
        event: "connection",
        channel: "qr",
        outcome: "connected",
        source: "provider",
      });
      this.notify(id, "connected", "startup");
    }
    // WhatsApp confirmed that the queued notifications finished. This does
    // not prove that the phone shared its complete chat history.
    if (connection?.receivedPendingNotifications === true && !rt.drained) {
      rt.drained = true;
      this.track?.({
        event: "connection",
        channel: "qr",
        source: "provider",
        outcome: "backlog_drained",
        ...(rt.opened && { uptime_ms: Math.max(0, Date.now() - rt.opened) }),
      });
    }
    const history = events["messaging-history.set"];
    const batchStarted = Date.now();
    const hasHistory = !!(
      history &&
      (history.chats?.length ||
        history.messages?.length ||
        typeof history.progress === "number")
    );
    await this.writeBatch(
      id,
      rt,
      [
        ...(history?.contacts ?? []),
        ...(events["contacts.upsert"] ?? []),
        ...(events["contacts.update"] ?? []),
      ],
      (contact) => {
        if (!contact.id) return;
        this.store.saveContact(
          id,
          contact.id,
          contact.name ?? contact.notify ?? contact.verifiedName ?? null,
          contact.phoneNumber ?? null,
          contact.lid ?? (contact.id.endsWith("@lid") ? contact.id : null),
        );
      },
    );
    await this.writeBatch(
      id,
      rt,
      [
        ...(history?.lidPnMappings ?? []),
        ...(events["lid-mapping.update"]
          ? [events["lid-mapping.update"]].flat()
          : []),
      ],
      (mapping) => {
        if (mapping.pn && mapping.lid)
          this.store.alias(id, mapping.pn, mapping.lid);
      },
    );
    const historyChats = new Set(history?.chats ?? []);
    await this.writeBatch(
      id,
      rt,
      [
        ...(history?.chats ?? []),
        ...(events["chats.upsert"] ?? []),
        ...(events["chats.update"] ?? []),
      ],
      (chat) => {
        if (chat.id)
          this.store.saveChat(
            id,
            chat.id,
            chat.name || chat.displayName || chat.subject || null,
            Number(
              chat.conversationTimestamp ?? chat.lastMessageRecvTimestamp ?? 0,
            ),
            typeof chat.unreadCount === "number"
              ? Math.max(0, chat.unreadCount)
              : undefined,
            historyChats.has(chat),
          );
      },
    );
    const imported = history?.messages?.length
      ? history.messages
      : (history?.chats ?? []).flatMap((chat: any) =>
          (chat.messages ?? []).map((m: any) => m.message),
        );
    await this.writeBatch(id, rt, imported, (row) => this.ingest(id, row));
    await this.writeBatch(
      id,
      rt,
      events["messages.upsert"]?.messages ?? [],
      (row) =>
        this.ingest(id, row, events["messages.upsert"]?.type === "notify"),
    );
    if (this.active.get(id) !== rt || rt.closed) return;
    const advance = (
      account: string,
      key: { id: string; remoteJid?: string; fromMe?: boolean },
      status: string,
      participant?: string,
    ) => {
      if (
        key.id &&
        key.fromMe !== false &&
        key.remoteJid &&
        ["SERVER_ACK", "DELIVERY_ACK", "READ", "PLAYED"].includes(status)
      )
        this.settleSend?.(hash("qr:" + account + ":" + key.id), true);
      if (!this.store.receipt(account, key, status, participant)) return;
      const outcome = (
        { DELIVERY_ACK: "delivered", READ: "read", PLAYED: "played" } as const
      )[status as "DELIVERY_ACK" | "READ" | "PLAYED"];
      if (outcome)
        this.track?.({
          event: "receipt",
          channel: "qr",
          outcome,
          source: "phone",
          count: 1,
        });
    };
    await this.writeBatch(id, rt, events["messages.update"] ?? [], (update) => {
      if (update.update?.status !== undefined)
        advance(
          id,
          update.key,
          ["ERROR", "PENDING", "SERVER_ACK", "DELIVERY_ACK", "READ", "PLAYED"][
            Number(update.update.status)
          ] ?? String(update.update.status),
        );
    });
    await this.writeBatch(
      id,
      rt,
      events["message-receipt.update"] ?? [],
      (receipt) => {
        if (receipt.receipt?.readTimestamp)
          advance(id, receipt.key, "READ", receipt.receipt.userJid ?? "");
        else if (receipt.receipt?.receiptTimestamp)
          advance(
            id,
            receipt.key,
            "DELIVERY_ACK",
            receipt.receipt.userJid ?? "",
          );
      },
    );
    await this.writeBatch(
      id,
      rt,
      [...(events["groups.upsert"] ?? []), ...(events["groups.update"] ?? [])],
      (group) => {
        if (group.id) {
          this.invalidateGroup(rt, id, group.id);
          this.store.saveChat(id, group.id, group.subject ?? null);
        }
      },
    );
    if (this.active.get(id) !== rt || rt.closed) return;
    if (hasHistory) {
      this.recordHistoryBatch(id, history);
      this.track?.({
        event: "history",
        channel: "qr",
        outcome: history.progress === 100 ? "ok" : "partial",
        source: "phone",
        chats: history.chats?.length ?? 0,
        messages: imported.length,
        duration_ms: Date.now() - batchStarted,
      });
    }
    if (events["group-participants.update"]?.id)
      this.invalidateGroup(rt, id, events["group-participants.update"].id);
    if (connection?.connection === "close") {
      rt.closed = true;
      clearQr(rt);
      const code = connection.lastDisconnect?.error?.output?.statusCode;
      const linked = !!(rt.creds?.me?.id || rt.opened);
      const report = (reason: Reason, relink = false) => {
        if (linked && !rt.loggingOut)
          this.notify(
            id,
            relink ? "relink" : "interrupted",
            reason,
            rt.opened === undefined
              ? undefined
              : Math.max(0, Date.now() - rt.opened),
          );
      };
      if (code === 405) {
        report("client_rejected");
        // A rejected client cannot recover by reopening the same socket.
        // Keep the linked device and its startup preference for the next release.
        this.store.updateAccount(id, {
          state: "connection_rejected",
          lastError:
            "WhatsApp rejected this client (405). Check the connector version.",
        });
        return;
      }
      if (
        code === DisconnectReason.loggedOut ||
        code === DisconnectReason.forbidden
      ) {
        report("session_closed", true);
        this.store.clear("auth", id);
        this.store.updateAccount(id, {
          state: "logged_out",
          autoStart: false,
          lastError: "WhatsApp requires a new QR pairing",
          epoch: this.store.account(id).epoch + 1,
          syncStatus: "unknown",
          syncProgress: null,
        });
        return;
      }
      if (code === DisconnectReason.connectionReplaced) {
        report("replaced");
        this.store.updateAccount(id, {
          state: "replaced",
          autoStart: false,
          lastError:
            "Another device replaced this connection; resume manually.",
        });
        return;
      }
      report(disconnectReason(connection.lastDisconnect?.error));
      this.store.updateAccount(id, { state: "reconnecting", lastError: null });
      this.retry(id, rt, code === DisconnectReason.restartRequired);
    }
  }
  ingest(account: string, raw: any, live = false): void {
    const key = raw?.key;
    if (!key?.id || !key.remoteJid || !raw.message) return;
    // Status stories can also arrive with a group JID or in a history batch.
    if (
      typeof key.remoteJid !== "string" ||
      raw.statusKind ||
      raw.isGroupStatus ||
      key.remoteJid === "status@broadcast" ||
      key.remoteJid.endsWith("@newsletter")
    )
      return;
    const message = normalizeMessageContent(raw.message) ?? raw.message,
      type = getContentType(message) ?? "unknown";
    const value = (message as any)[type];
    const text =
      typeof value === "string" ? value : (value?.text ?? value?.caption ?? "");
    if (key.remoteJidAlt) {
      const lid = key.remoteJid.endsWith("@lid")
        ? key.remoteJid
        : key.remoteJidAlt.endsWith("@lid")
          ? key.remoteJidAlt
          : null;
      const pn = key.remoteJid.endsWith("@s.whatsapp.net")
        ? key.remoteJid
        : key.remoteJidAlt.endsWith("@s.whatsapp.net")
          ? key.remoteJidAlt
          : null;
      if (lid && pn) this.store.alias(account, pn, lid);
    }
    const stored: StoredMessage = {
      id: key.id,
      chatId: key.remoteJid,
      fromMe: !!key.fromMe,
      participant: key.participant,
      participantAlt: key.participantAlt,
      remoteJidAlt: key.remoteJidAlt,
      timestamp: Number(raw.messageTimestamp ?? 0),
      type,
      text,
      status: key.fromMe ? "PENDING" : "RECEIVED",
      raw,
    };
    if (
      live &&
      (this.onIncoming || this.track) &&
      !stored.fromMe &&
      /@(s\.whatsapp\.net|lid|g\.us)$/.test(stored.chatId) &&
      ![
        "protocolMessage",
        "senderKeyDistributionMessage",
        "reactionMessage",
      ].includes(type)
    ) {
      this.store.transaction(() => {
        const chat = this.store.canonical(account, stored.chatId);
        const seen = this.store.db
          .prepare(
            "SELECT 1 FROM qr_messages WHERE account=? AND target=? AND id=? AND from_me=0",
          )
          .get(account, chat, stored.id);
        const prior = this.store.db
          .prepare("SELECT 1 FROM messages WHERE account=? AND chat=? LIMIT 1")
          .get(account, chat);
        this.store.saveMessage(account, stored, !!seen);
        if (!seen) {
          this.onIncoming?.(account, stored, !prior);
          const { once, mediaType } = qrMediaDetails(stored);
          if (!once) {
            this.track?.({
              event: "message",
              outcome: "received",
              channel: "qr",
              source: "phone",
            });
            if (mediaType)
              this.track?.({
                event: "media",
                outcome: "received",
                channel: "qr",
                source: "phone",
                media: mediaType,
              });
          }
        }
      });
    } else this.store.saveMessage(account, stored);
  }
  private recordHistoryBatch(id: string, history: EventBatch) {
    const { INITIAL_BOOTSTRAP, RECENT, FULL } =
      proto.HistorySync.HistorySyncType;
    const phases = [INITIAL_BOOTSTRAP, RECENT, FULL];
    const syncType = history.syncType ?? undefined;
    // Manual requests and contact updates have their own progress.
    if (
      history.peerDataRequestSessionId ||
      (syncType !== undefined && !phases.includes(syncType))
    )
      return;
    const { epoch } = this.store.account(id);
    const last = this.store.historyBatch(id, epoch);
    const progress =
      Number.isFinite(history.progress) &&
      history.progress >= 0 &&
      history.progress <= 100
        ? history.progress
        : null;
    const chunkOrder =
      Number.isSafeInteger(history.chunkOrder) && history.chunkOrder >= 0
        ? history.chunkOrder
        : undefined;
    if (last) {
      if (
        last.syncType !== undefined &&
        phases.indexOf(syncType) < phases.indexOf(last.syncType)
      )
        return;
      if (
        last.syncType === syncType &&
        ((last.chunkOrder != null &&
          chunkOrder != null &&
          chunkOrder < last.chunkOrder) ||
          (last.progress != null &&
            (progress == null || progress < last.progress)))
      )
        return;
    }
    this.store.transaction(() => {
      this.store.assertLease();
      this.store.updateAccount(id, {
        syncStatus: progress === 100 ? "latest_batch_received" : "partial",
        syncProgress: progress,
      });
      this.store.put("history", id, "latest", {
        at: Date.now(),
        epoch,
        syncType,
        chunkOrder,
        progress,
      });
    });
  }
  historyStatus(
    a: Account,
    summary?: { messages: number; lastBatch: number | null },
  ) {
    if (a.syncStatus !== "syncing") return a.syncStatus;
    const hasMessages = summary
      ? summary.messages > 0
      : this.store.db
          .prepare("SELECT 1 FROM messages WHERE account=? LIMIT 1")
          .get(a.id);
    if (!hasMessages) {
      const last = summary
        ? summary.lastBatch
        : this.store.historyBatch(a.id, a.epoch)?.at;
      const since = last ?? this.active.get(a.id)?.opened ?? 0;
      if (Date.now() - since <= 120000) return "syncing";
    }
    return a.syncProgress === 100 ? "latest_batch_received" : "partial";
  }
  historySummary(id: string) {
    const account = this.store.account(id);
    const batch = this.store.historyBatch(id, account.epoch);
    const summary = {
      ...this.store.historyCounts(id),
      lastBatch: batch?.at ?? null,
      batchProgress: batch?.progress ?? null,
    };
    return {
      ...summary,
      status: this.historyStatus(account, summary),
    };
  }
  async requestHistory(id: string, jid: string, count: number) {
    const a = this.store.account(id),
      sock = this.socket(a.id);
    if (!sock.history || !Number.isInteger(count) || count < 1 || count > 50)
      throw new Error(
        "Solicita de 1 a 50 mensajes en una instancia vinculada.",
      );
    const oldest = this.store.oldest(a.id, jid);
    const key = (oldest?.raw as any)?.key;
    if (
      !oldest ||
      !key?.id ||
      !key.remoteJid ||
      this.store.canonical(a.id, key.remoteJid) !==
        this.store.canonical(a.id, jid)
    )
      throw new Error("Necesitas un mensaje previo en ese chat.");
    const lock = hash(this.store.canonical(a.id, jid));
    if (
      this.store.get("history-request", a.id, lock) ||
      this.store.get("history-request", a.id, "recent")
    )
      throw new Error(
        "Hay una solicitud reciente. Espera un minuto y revisa el chat.",
      );
    this.store.put("history-request", a.id, lock, true, Date.now() + 60000);
    this.store.put("history-request", a.id, "recent", true, Date.now() + 5000);
    try {
      // WA Web timestamps use seconds but the history request field expects milliseconds.
      await sock.history(count, key, oldest.timestamp * 1000);
      this.track?.({
        event: "history",
        source: "manual",
        outcome: "requested",
        channel: "qr",
        count,
      });
      return {
        requested: true,
        count,
        check: "whatsapp_message_list",
        note: "WhatsApp decidirá qué historial puede compartir. Los mensajes llegarán por lotes.",
      };
    } catch {
      this.track?.({
        event: "history",
        source: "manual",
        outcome: "error",
        channel: "qr",
        reason: "provider",
      });
      throw new Error(
        "WhatsApp no confirmó la solicitud. Revisa la conexión y los mensajes antes de repetirla.",
      );
    }
  }
  hasLinkedSession(accountId: string): boolean {
    const rt = this.active.get(accountId);
    const creds =
      rt && !rt.closed ? rt.creds : this.store.get("auth", accountId, "creds");
    return !!creds?.me?.id;
  }
  qr(nameOrId: string) {
    const a = this.store.account(nameOrId),
      qr = this.active.get(a.id)?.qr;
    return qr && qr.expiresAt > Date.now() ? qr : null;
  }
  private socket(id: string): SocketPort {
    const a = this.store.account(id),
      rt = this.active.get(a.id);
    if (a.state !== "open" || !rt?.socket || rt.closed || rt.sealed)
      throw qrOffline(id, a.state);
    this.store.assertLease();
    return rt.socket;
  }
  async disconnect(id: string): Promise<Account> {
    return this.pause(id, false);
  }
  private async pause(id: string, autoStart: boolean): Promise<Account> {
    const a = this.store.account(id),
      rt = this.active.get(a.id);
    this.active.delete(a.id);
    if (rt) clearQr(rt);
    if (rt?.retry) clearTimeout(rt.retry);
    this.store.updateAccount(a.id, { autoStart, state: "paused" });
    this.notify(a.id, "paused", autoStart ? "inactive" : "manual");
    this.track?.({
      event: "connection",
      channel: "qr",
      outcome: "paused",
      reason: autoStart ? "inactive" : "manual",
    });
    await rt?.socket?.close();
    return this.store.account(a.id);
  }
  async logout(id: string): Promise<Account> {
    const a = this.store.account(id),
      socket = this.socket(a.id);
    const rt = this.active.get(a.id)!;
    rt.loggingOut = true;
    try {
      await socket.logout();
    } finally {
      rt.loggingOut = false;
    }
    await this.disconnect(a.id);
    this.store.clear("auth", a.id);
    this.store.updateAccount(a.id, {
      state: "logged_out",
      epoch: a.epoch + 1,
      syncStatus: "unknown",
      syncProgress: null,
    });
    return this.store.account(a.id);
  }
  private checkRemoval(id: string): void {
    if (this.removing.has(id))
      throw Object.assign(new Error("Ya se está eliminando esta instancia."), {
        status: 409,
      });
  }
  async remove(
    id: string,
    erase: () => void,
  ): Promise<"not_linked" | "requested" | "check_phone"> {
    this.checkRemoval(id);
    this.store.assertLease();
    const account = this.store.account(id);
    const rt = this.active.get(id);
    const linked = this.hasLinkedSession(id) || account.state === "open";
    const open =
      account.state === "open" && !rt?.closed ? rt?.socket : undefined;
    this.removing.add(id);
    try {
      this.store.updateAccount(id, { state: "paused", autoStart: false });
      this.active.delete(id);
      if (rt) clearQr(rt);
      if (rt?.retry) clearTimeout(rt.retry);
      // Drain operations already writing this number before purging its local data.
      await Promise.allSettled([
        this.starting.get(id),
        rt?.queue,
        this.sendQueues.get(id),
      ]);
      this.store.assertLease();
      erase();
      if (!linked) return "not_linked";
      if (!open) return "check_phone";
      try {
        await open.logout();
        return "requested";
      } catch {
        return "check_phone";
      }
    } finally {
      await rt?.socket?.close().catch(() => {});
      this.removing.delete(id);
    }
  }
  async check(id: string, numbers: string[]) {
    if (numbers.some((n) => !/^\d{7,16}$/.test(n)))
      throw new Error("Use digits with country code");
    return this.socket(id).check(numbers);
  }
  private async destination(id: string, target: string): Promise<string> {
    if (/^[\w:.-]+@(g\.us|lid|s\.whatsapp\.net)$/.test(target)) {
      if (target.endsWith("@g.us") || target.endsWith("@lid")) return target;
      target = target.split("@")[0]!;
    }
    if (!/^\+?\d{7,16}$/.test(target))
      throw new Error("Use a WhatsApp phone number or JID");
    target = target.replace(/^\+/, "");
    const self = this.store.account(id).selfJid;
    if (self?.split("@")[0] === target) return self;
    const rows = await this.check(id, [target]);
    const found = rows[0];
    if (!found?.exists || !found.jid)
      throw new Error("Recipient is not registered on WhatsApp");
    return found.jid;
  }
  async send(
    id: string,
    target: string,
    requestId: string,
    content: {
      text?: string;
      media?: Upload;
      source?: { messageId: string; chat?: string };
    },
    verify?: () => void,
    source: "agent" | "web" = "agent",
  ): Promise<any> {
    const a = this.store.account(id);
    this.checkRemoval(a.id);
    const opKey = a.id + ":" + requestId;
    const previous = this.store.get<any>("outbox", a.id, requestId);
    // Older media requests retain their original replay identity. New ones
    // avoid serializing the entire upload again when checking idempotency.
    const fingerprint =
      content.media &&
      (!previous || previous.fingerprint?.startsWith("media2:"))
        ? "media2:" +
          hash(
            JSON.stringify({
              target,
              content: {
                ...content,
                media: { ...content.media, base64: hash(content.media.base64) },
              },
            }),
          )
        : hash(JSON.stringify({ target, content }));
    if (previous) {
      if (previous.fingerprint !== fingerprint)
        throw new SendConflict(
          "requestId was already used for a different message",
        );
      if (previous.state === "sent") return previous.result;
      if (previous.state === "rejected")
        throw new Error(
          "Previous request was rejected before sending. Correct the input and use a new requestId.",
        );
      if (this.sending.has(opKey)) return this.sending.get(opKey);
      throw new SendUncertain(
        "Previous send outcome is unknown. Check message_status before retrying; use no new requestId automatically.",
      );
    }
    // Preserve the request ID when failure is known to precede submission.
    if (this.stopped) throw qrOffline(a.id, "reconnecting");
    this.socket(a.id);
    const providerId = generateMessageIDV2(a.selfJid ?? undefined);
    this.store.assertLease();
    this.store.put("outbox", a.id, requestId, {
      fingerprint,
      state: "queued",
      providerId,
      target,
      createdAt: Date.now(),
    });
    const run = (this.sendQueues.get(a.id) ?? Promise.resolve())
      .catch(() => {})
      .then(async () => {
        this.store.assertLease();
        const socket = this.socket(a.id);
        verify?.();
        let jid: string;
        try {
          jid = await this.destination(a.id, target);
          if (source === "web") {
            // A reply is bound to the displayed chat, even if a phone lookup
            // returns a different number. Group permissions can change live.
            if (
              this.store.canonical(a.id, jid) !==
              this.store.canonical(a.id, target)
            )
              throw new ChatUnavailable(
                "El destinatario cambió. Actualiza la conversación.",
              );
            if (jid.endsWith("@g.us")) {
              const group = await socket.group(jid);
              if (
                group?.id !== jid ||
                group.announce ||
                group.isCommunity ||
                group.isCommunityAnnounce ||
                group.suspended
              )
                throw new ChatUnavailable(
                  "No se puede responder en este grupo de WhatsApp.",
                );
            }
          }
        } catch (error) {
          this.socket(a.id);
          throw error;
        }
        if (this.socket(a.id) !== socket) throw qrOffline(a.id, "reconnecting");
        let payload: any = { text: content.text ?? "", linkPreview: undefined };
        let file: ParsedMedia | undefined;
        if (content.media)
          file = parseUpload(content.media, this.maxMediaBytes);
        else if (content.source) {
          const src = await this.media(
            a.id,
            content.source.messageId,
            content.source.chat,
            false,
          );
          file = {
            kind: src.mediaType,
            bytes: src.bytes,
            mimeType: src.mimeType,
            fileName: cleanName(src.fileName) ?? "attachment",
          };
        }
        if (file) {
          if (file.kind === "audio" && content.text)
            throw new Error("WhatsApp no admite texto junto al audio.");
          payload = {
            [file.kind]: file.bytes,
            mimetype: file.mimeType,
            fileName: file.fileName,
            caption: content.text,
            jpegThumbnail: Buffer.alloc(0),
          };
        }
        if (this.socket(a.id) !== socket) throw qrOffline(a.id, "reconnecting");
        this.checkRemoval(a.id);
        verify?.();
        const stopTyping = await socket.typing?.(jid, source);
        try {
          // A QR session or grant can change while WhatsApp shows "typing".
          if (this.socket(a.id) !== socket)
            throw qrOffline(a.id, "reconnecting");
          this.checkRemoval(a.id);
          verify?.();
          const credit = hash("qr:" + a.id + ":" + providerId);
          this.store.transaction(() => {
            this.beforeSend?.(a.id, requestId, credit);
            this.store.put("outbox", a.id, requestId, {
              fingerprint,
              state: "sending",
              providerId,
              target: jid,
              createdAt: Date.now(),
            });
          });
          try {
            this.store.assertLease();
            const sent = await socket.send(jid, payload, providerId);
            if (!sent?.key?.id)
              throw new Error("Provider did not return a message ID");
            this.settleSend?.(credit, true);
            this.ingest(a.id, sent);
            this.track?.({
              event: file ? "media" : "message",
              channel: "qr",
              source,
              outcome: "accepted",
              ...(file && { media: file.kind, bytes: file.bytes.length }),
            });
            const result = {
              requestId,
              messageId: sent.key.id,
              chatId: sent.key.remoteJid,
              status: "accepted",
              note: "Accepted by WhatsApp transport; delivery is reported separately.",
            };
            this.store.put("outbox", a.id, requestId, {
              fingerprint,
              state: "sent",
              providerId: sent.key.id,
              target: jid,
              result,
            });
            return result;
          } catch (error) {
            this.settleSend?.(credit, false);
            this.store.put("outbox", a.id, requestId, {
              fingerprint,
              state: "unknown",
              providerId,
              target: jid,
              error: errorText(error),
            });
            this.track?.({
              event: file ? "media" : "message",
              channel: "qr",
              source,
              outcome: "uncertain",
              reason: "unknown_delivery",
            });
            this.failure?.("send", "DeliveryUnknown", error);
            throw new SendUncertain(
              "Send outcome is unknown. Query message_status; do not blindly retry.",
            );
          }
        } finally {
          await stopTyping?.().catch(() => {});
        }
      });
    this.sendQueues.set(a.id, run);
    this.sending.set(opKey, run);
    try {
      return await run;
    } catch (error) {
      const op = this.store.get<any>("outbox", a.id, requestId);
      if (
        op?.state === "queued" &&
        (error instanceof ConnectionError ||
          (source === "web" &&
            (error instanceof ChatUnavailable ||
              (error as { status?: number })?.status === 429)))
      )
        this.store.remove("outbox", a.id, requestId);
      else if (op?.state === "queued")
        this.store.put("outbox", a.id, requestId, {
          ...op,
          state: "rejected",
          error: errorText(error),
        });
      throw error;
    } finally {
      this.sending.delete(opKey);
      if (this.sendQueues.get(a.id) === run) this.sendQueues.delete(a.id);
    }
  }
  private invalidateGroup(rt: Runtime, id: string, jid: string) {
    rt.groupReads.delete(undefined); // Membership or size can also change the list.
    rt.groupReads.delete(jid);
    this.store.remove("group", id, jid);
  }
  private readGroups(nameOrId: string, jid?: string) {
    const { id } = this.store.account(nameOrId);
    if (jid) {
      const value = this.store.get<any>("group", id, jid);
      if (value) return value;
    }
    const socket = this.socket(nameOrId),
      rt = this.active.get(id)!,
      pending = rt.groupReads.get(jid);
    if (pending) return pending;
    const read = (jid ? socket.group(jid) : socket.groups())
      .then((value) => {
        if (!jid) return Object.values(value);
        if (
          !rt.closed &&
          this.active.get(id) === rt &&
          rt.groupReads.get(jid) === read
        )
          this.store.put("group", id, jid, value, Date.now() + 60000);
        return value;
      })
      .finally(() => {
        if (rt.groupReads.get(jid) === read) rt.groupReads.delete(jid);
      });
    rt.groupReads.set(jid, read);
    return read;
  }
  async groups(id: string) {
    const groups: any[] = await this.readGroups(id);
    return groups.map((g) => ({
      id: g.id,
      name: g.subject,
      size: g.size ?? g.participants?.length,
    }));
  }
  async group(id: string, jid: string) {
    if (!jid.endsWith("@g.us")) throw new Error("Expected a group JID");
    return this.readGroups(id, jid);
  }
  async markViewed(id: string, messages: StoredMessage[]) {
    if (!this.store.get("preferences", id, "read-receipts")) return;
    const keys = messages
      .filter(
        (m) =>
          !m.fromMe &&
          !["protocolMessage", "senderKeyDistributionMessage"].includes(m.type),
      )
      .map((m) => (m.raw as any)?.key)
      .filter((k) => k?.id && k.remoteJid);
    if (!keys.length) return;
    try {
      await this.socket(id).readMessages(keys);
    } catch {
      /* Stored messages remain available offline. */
    }
  }
  async media(
    id: string,
    messageId: string,
    chatId?: string,
    mark = true,
    verify?: () => void,
    web?: { fromMe: boolean },
  ) {
    const source = web ? "web" : "agent";
    const a = this.store.account(id),
      m = this.store.messages(a.id, {
        id: messageId,
        chat: chatId,
        fromMe: web?.fromMe,
        limit: 2,
        offset: 0,
      });
    if (m.length !== 1) throw new Error("Provide a unique message ID and chat");
    const stored = m[0]!,
      details = qrMediaDetails(stored);
    if (web && (details.once || !details.mediaType))
      throw new ChatUnavailable(
        "Este mensaje no tiene un adjunto descargable.",
      );
    if (details.once)
      throw new Error(
        "Este adjunto es de una sola vista y no está disponible para agentes.",
      );
    const tooLarge = (bytes?: number) => {
      this.track?.({
        event: "media",
        channel: "qr",
        source,
        media: details.mediaType,
        outcome: "rejected",
        reason: "size",
      });
      return new MediaLimitError(this.maxMediaBytes, bytes);
    };
    if (details.bytes && details.bytes > this.maxMediaBytes)
      throw tooLarge(details.bytes);
    let stream: AsyncIterable<Uint8Array>;
    const socket = this.socket(a.id);
    const chunks: Buffer[] = [];
    let size = 0;
    try {
      stream = await socket.media(stored.raw);
      for await (const chunk of stream) {
        size += chunk.length;
        if (size > this.maxMediaBytes) {
          (stream as any).destroy?.();
          throw new MediaLimitError(this.maxMediaBytes);
        }
        chunks.push(Buffer.from(chunk));
      }
    } catch {
      if (size > this.maxMediaBytes) throw tooLarge();
      this.socket(a.id);
      this.track?.({
        event: "media",
        channel: "qr",
        source,
        media: details.mediaType,
        outcome: "error",
        reason: "provider",
      });
      throw new Error(
        "No se pudo descargar el adjunto. Puede haber vencido en WhatsApp.",
      );
    }
    if (!size) throw new Error("El adjunto de WhatsApp está vacío.");
    const mediaType = details.mediaType ?? "document",
      mimeType = details.mimeType ?? "application/octet-stream";
    if (this.socket(a.id) !== socket) throw qrOffline(a.id, "reconnecting");
    verify?.();
    if (mark) await this.markViewed(a.id, [stored]);
    verify?.();
    this.track?.({
      event: "media",
      outcome: "received",
      channel: "qr",
      source,
      bytes: size,
      media: mediaType,
    });
    return {
      bytes: Buffer.concat(chunks, size),
      mimeType,
      fileName: details.fileName ?? null,
      mediaType,
    };
  }
  shutdown(): Promise<void> {
    return (this.closing ??= this.drain());
  }
  private async drain(): Promise<void> {
    this.stopped = true;
    const closing = [...this.active].map(async ([id, rt]) => {
      if (rt.retry) clearTimeout(rt.retry);
      clearQr(rt);
      // Finish admitted sends while this phone can still receive receipts.
      const starting = this.starting.get(id),
        sending = this.sendQueues.get(id);
      if (starting || sending) await Promise.allSettled([starting, sending]);
      if (this.active.get(id) !== rt) return;
      // Seal input after the final flush. Accepted batches keep this generation
      // through their last SQLite commit, including across event-loop yields.
      try {
        rt.socket?.flush?.();
      } finally {
        rt.sealed = true;
        try {
          await rt.socket?.close();
        } catch (error) {
          this.failure?.("connections", "Provider", error);
        }
        await rt.queue.catch(() => {});
        if (this.active.get(id) === rt) this.active.delete(id);
      }
    });
    const results = await Promise.allSettled(closing);
    await Promise.allSettled([
      ...this.starting.values(),
      ...this.sending.values(),
    ]);
    if (this.drainFailed || results.some((r) => r.status === "rejected"))
      throw new Error("Failed to drain WhatsApp events during shutdown");
  }
}
