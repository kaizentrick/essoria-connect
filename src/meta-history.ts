import type { Locale } from "./locale.js";
import { hash } from "./store.js";
import {
  socialMedia,
  summarizeAttachment,
  mediaLabel,
  type Attachment,
} from "./media.js";
import { randomBytes } from "node:crypto";
import { z } from "zod";
import type { Principal } from "./access.js";
import {
  conversationId,
  graphId,
  type Asset,
  type MetaGraph,
} from "./meta-graph.js";
import type { MetaInbox } from "./meta-inbox.js";

export type HistoryContext = {
  customer: string;
  grant: string;
  channel: string;
  route: string;
  kind: "messenger" | "instagram";
  canReply: boolean;
  asset: Asset;
  graph: MetaGraph;
};
type Ref =
  | { type: "thread"; peer: string; conversation: string }
  | { type: "media"; thread: string; attachments: Attachment[] }
  | { type: "cursor"; thread?: string; after: string };
type Entry = {
  grant: string;
  channel: string;
  expires: number;
  ref: Ref;
};
const participant = z.object({
  id: graphId,
  name: z.string().nullish(),
  username: z.string().nullish(),
});
const conversation = z.object({
  id: conversationId,
  participants: z.object({ data: z.array(participant).length(2) }),
  updated_time: z.string().nullish(),
});
const message = z.object({
  id: z.string().min(1).max(512).optional(),
  attachments: z.unknown().optional(),
  created_time: z.string(),
  from: z.object({ id: graphId }),
  to: z.object({ data: z.array(z.object({ id: graphId })).length(1) }),
  message: z.string().nullish(),
});
type Context = HistoryContext;
export function verifiedThread(value: unknown, self: string) {
  const row = conversation.safeParse(value);
  if (!row.success || !row.data.participants.data.some((m) => m.id === self))
    return;
  const peer = row.data.participants.data.find((m) => m.id !== self);
  if (!peer) return;
  const stamp = Date.parse(row.data.updated_time ?? "");
  return {
    conversation: row.data.id,
    peer: peer.id,
    anonymous: !peer.name?.trim() && !peer.username?.trim(),
    label: (peer.name?.trim() || peer.username?.trim() || "Contacto").slice(
      0,
      128,
    ),
    stamp: Number.isFinite(stamp) && stamp <= Date.now() + 60000 ? stamp : 0,
  };
}
export function verifiedMessage(value: unknown, self: string, peer: string) {
  const row = message.safeParse(value);
  if (!row.success) return;
  const data = row.data,
    at = Date.parse(data.created_time),
    outgoing = data.from.id === self;
  if (
    !Number.isFinite(at) ||
    at > Date.now() + 60000 ||
    (!outgoing && data.from.id !== peer) ||
    data.to.data[0]!.id !== (outgoing ? peer : self)
  )
    return;
  const text = data.message?.trim(),
    attachments = socialMedia(data.attachments);
  return {
    mid: data.id,
    at,
    outgoing,
    attachments,
    placeholder: !text
      ? attachments.length
        ? ("media" as const)
        : ("history" as const)
      : undefined,
    text:
      text?.slice(0, 6000) ||
      (attachments.length
        ? mediaLabel(attachments[0]!.kind)
        : "Mensaje sin texto disponible."),
    incomplete: (!text && !attachments.length) || (text?.length ?? 0) > 6000,
  };
}
const stale = () =>
  new Error(
    "Referencia de historial no disponible. Vuelve a listar las conversaciones de este canal.",
  );

// Ephemeral references are bound to one OAuth grant and one installation.
// Only the provider identifiers needed for the next GET live in memory.
export class MetaHistory {
  private refs = new Map<string, Entry>();
  private timer?: NodeJS.Timeout;
  constructor(
    private resolve: (p: Principal, channel: string) => Context,
    private inbox: MetaInbox,
    private count: (customer: string) => void,
  ) {}
  private purge() {
    for (const [key, entry] of this.refs) {
      if (entry.expires > Date.now()) break;
      this.refs.delete(key);
    }
    if (!this.refs.size) this.close();
  }
  forget(channels: string[]) {
    const removed = new Set(channels);
    for (const [key, entry] of this.refs)
      if (removed.has(entry.channel)) this.refs.delete(key);
  }
  close() {
    clearInterval(this.timer);
    this.timer = undefined;
    this.refs.clear();
  }
  private add(
    { grant, channel }: Pick<Context, "grant" | "channel">,
    ref: Ref,
  ) {
    if (!this.timer)
      this.timer = setInterval(() => this.purge(), 60000).unref();
    if (this.refs.size >= 4096)
      this.refs.delete(this.refs.keys().next().value!);
    const key = randomBytes(32).toString("hex");
    this.refs.set(key, {
      grant,
      channel,
      expires: Date.now() + 15 * 60000,
      ref,
    });
    return key;
  }
  private get(ctx: Context, key: string) {
    const entry = this.refs.get(key);
    if (
      !entry ||
      entry.grant !== ctx.grant ||
      entry.channel !== ctx.channel ||
      entry.expires <= Date.now()
    )
      throw stale();
    return entry.ref;
  }
  reference(
    ctx: Pick<Context, "customer" | "route" | "channel" | "grant">,
    thread: string,
  ) {
    const entry = this.inbox.directory(ctx.customer, ctx.route, thread);
    if (!entry) throw stale();
    return this.add(ctx, {
      type: "thread",
      conversation: entry.conversation,
      peer: entry.peer,
    });
  }
  matches(ctx: Context, historyThread: string, thread: string) {
    const parent = this.get(ctx, historyThread);
    return (
      parent.type === "thread" && hash(ctx.route + ":" + parent.peer) === thread
    );
  }
  attachment(
    ctx: Context,
    historyThread: string,
    messageId: string,
    index: number,
  ) {
    const parent = this.get(ctx, historyThread),
      item = this.get(ctx, messageId);
    if (
      parent.type !== "thread" ||
      item.type !== "media" ||
      item.thread !== historyThread ||
      !item.attachments[index]
    )
      throw stale();
    return item.attachments[index]!;
  }
  agentAttachment(
    p: Principal,
    channel: string,
    historyThread: string,
    messageId: string,
    index: number,
  ) {
    return this.attachment(
      this.resolve(p, channel),
      historyThread,
      messageId,
      index,
    );
  }
  read(p: Principal, channel: string, cursor?: string, historyThread?: string) {
    return this.readWith(() => this.resolve(p, channel), cursor, historyThread);
  }
  async readWith(
    resolve: () => Context,
    cursor?: string,
    historyThread?: string,
    lang: Locale = "es",
  ) {
    const ctx = resolve(),
      channel = ctx.channel;
    const ref = historyThread ? this.get(ctx, historyThread) : undefined;
    const page = cursor ? this.get(ctx, cursor) : undefined;
    if (
      (ref && ref.type !== "thread") ||
      (page && (page.type !== "cursor" || page.thread !== historyThread))
    )
      throw stale();
    this.count(ctx.customer);
    const result = await ctx.graph.historyPage(
      ctx.asset,
      ctx.kind,
      page?.after,
      ref?.conversation,
    );
    // An authorization, subscription or provider link can change during a GET.
    const current = resolve();
    if (
      current.channel !== ctx.channel ||
      current.grant !== ctx.grant ||
      current.customer !== ctx.customer ||
      current.asset.token !== ctx.asset.token ||
      current.route !== ctx.route ||
      (historyThread && this.get(current, historyThread) !== ref)
    )
      throw stale();
    const self =
      ctx.kind === "instagram" ? ctx.asset.instagram!.id : ctx.asset.id;
    const { kind } = ctx;
    const nextCursor = result.next
      ? this.add(ctx, {
          type: "cursor",
          thread: historyThread,
          after: result.next,
        })
      : null;
    const base = { channel, kind, nextCursor, more: !!nextCursor };
    let incomplete = result.incomplete;
    if (!ref) {
      const items = result.data.flatMap((value) => {
        const entry = verifiedThread(value, self);
        if (!entry) {
          incomplete = true;
          return [];
        }
        const { thread, until } = this.inbox.synchronizedThread(
          ctx.customer,
          ctx.route,
          entry.peer,
        );
        return [
          {
            historyThread: this.add(ctx, {
              type: "thread",
              conversation: entry.conversation,
              peer: entry.peer,
            }),
            label: lang === "en" && entry.anonymous ? "Contact" : entry.label,
            updatedAt: entry.stamp || null,
            thread,
            until,
            canReply: current.canReply && until > Date.now(),
          },
        ];
      });
      return {
        ...base,
        items,
        incomplete,
        unavailable: result.data.length - items.length,
      };
    }
    // Page sizes and text availability vary. Only continue when Graph itself
    // returns a next page and a usable cursor for this conversation.
    const items = result.data
      .flatMap((value) => {
        const row = verifiedMessage(value, self, ref.peer);
        if (!row) {
          incomplete = true;
          return [];
        }
        if (row.incomplete) incomplete = true;
        const { mid, at, text, outgoing, attachments } = row;
        return [
          {
            id: hash(
              ctx.route +
                (outgoing ? ":sync:" : ":in:") +
                (mid ?? hash(at + ":" + text)),
            ),
            at,
            text:
              lang === "en" && row.placeholder
                ? attachments.length
                  ? mediaLabel(attachments[0]!.kind, lang)
                  : "No text available."
                : text,
            outgoing,
            ...(attachments.length && {
              messageId: this.add(ctx, {
                type: "media",
                thread: historyThread!,
                attachments,
              }),
              attachments: attachments.map(summarizeAttachment),
            }),
          },
        ];
      })
      .reverse()
      .sort((a, b) => a.at - b.at);
    return {
      ...base,
      historyThread,
      items,
      incomplete,
      unavailable: result.data.length - items.length,
    };
  }
}
