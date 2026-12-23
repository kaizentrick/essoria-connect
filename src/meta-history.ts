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

type Context = {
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
  created_time: z.string(),
  from: z.object({ id: graphId }),
  to: z.object({ data: z.array(z.object({ id: graphId })).length(1) }),
  message: z.string().nullish(),
});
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
  private add({ grant, channel }: Context, ref: Ref) {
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
  async read(
    p: Principal,
    channel: string,
    cursor?: string,
    historyThread?: string,
  ) {
    const ctx = this.resolve(p, channel);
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
    const current = this.resolve(p, channel);
    if (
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
        const row = conversation.safeParse(value);
        if (
          !row.success ||
          !row.data.participants.data.some((m) => m.id === self)
        ) {
          incomplete = true;
          return [];
        }
        const peer = row.data.participants.data.find((m) => m.id !== self);
        if (!peer) {
          incomplete = true;
          return [];
        }
        const { thread, until } = this.inbox.synchronizedThread(
          ctx.customer,
          ctx.route,
          peer.id,
        );
        const updatedAt = Date.parse(row.data.updated_time ?? "");
        return [
          {
            historyThread: this.add(ctx, {
              type: "thread",
              conversation: row.data.id,
              peer: peer.id,
            }),
            label: (
              peer.name?.trim() ||
              peer.username?.trim() ||
              "Contacto"
            ).slice(0, 128),
            updatedAt: Number.isFinite(updatedAt) ? updatedAt : null,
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
        const row = message.safeParse(value);
        if (!row.success) {
          incomplete = true;
          return [];
        }
        const { data } = row;
        const at = Date.parse(data.created_time);
        const outgoing = data.from.id === self;
        if (
          !Number.isFinite(at) ||
          (!outgoing && data.from.id !== ref.peer) ||
          data.to.data[0]!.id !== (outgoing ? ref.peer : self)
        ) {
          incomplete = true;
          return [];
        }
        const text = data.message?.trim();
        if (!text || text.length > 6000) incomplete = true;
        return [
          {
            outgoing,
            at,
            text: text?.slice(0, 6000) || "Mensaje sin texto disponible.",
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
