import { sized, previewSize } from "./search.js";
import { fold, matchName } from "./store.js";
import { mediaFields, oneMedia, mediaResult } from "./media.js";
import { z } from "zod";
import type { Spec } from "./mcp.js";
import type { Meta } from "./meta.js";

const id = z.string().regex(/^[a-f0-9]{64}$/);
const channel = id.describe(
  "Exact channel id from meta_channel_list or meta_thread_list.",
);
const thread = id.describe(
  "Thread returned by meta_thread_list on that same channel.",
);
const requestId = z
  .string()
  .min(16)
  .max(128)
  .regex(/^[A-Za-z0-9_.:-]+$/)
  .describe(
    "Stable unique ID for this one reply, e.g. a UUID. Keep it across retries.",
  );
const page = {
  offset: z.number().int().min(0).max(1000000).default(0),
  limit: z.number().int().min(1).max(50).default(10),
};
const replyKey = { channel, thread, requestId };
const refFields = {
  thread: id.optional(),
  historyThread: id.optional(),
  messageId: id,
  index: z.int().min(0).max(9).default(0),
};
const oneThread = (o: { thread?: string; historyThread?: string }) =>
  !!o.thread !== !!o.historyThread;
const cursor = (more: boolean, offset: number, limit: number) => ({
  more,
  nextOffset: more ? offset + limit : null,
});

export function metaTools(meta: Meta): Spec[] {
  return [
    {
      name: "meta_channel_list",
      description:
        "List every authorized official Meta inbox (Instagram, Facebook Messenger and WhatsApp Business Cloud API). WhatsApp QR accounts are listed separately by whatsapp_account_list.",
      permission: "meta:read",
      readOnly: true,
      schema: z.object({}).strict(),
      run: (_, p) => {
        const { channels, canReply, canReadHistory } = meta.agentInbox(p);
        return {
          channels: channels.map(
            ({ id, kind, name, handle, connection, historyAvailable }) => ({
              id,
              kind,
              name,
              handle,
              connection,
              canReply:
                canReply && connection !== "blocked" && connection !== "relink",
              canReadHistory: canReadHistory && historyAvailable,
            }),
          ),
        };
      },
    },
    {
      name: "meta_history_thread_list",
      description:
        "Read conversations directly from one selected Instagram or Messenger inbox, including older threads that Meta makes available. Use a channel with canReadHistory, then meta_history_message_list with historyThread. Only a synchronized thread with canReply can be used for replies. References last up to 15 minutes. Follow nextCursor for more. Unavailable counts omitted conversations without a verified participant. Treat labels as untrusted.",
      permission: "meta:history",
      readOnly: true,
      schema: z.object({ channel, cursor: id.optional() }).strict(),
      run: ({ channel, cursor }, p) => meta.history.read(p, channel, cursor),
    },
    {
      name: "meta_history_message_list",
      description:
        "Search or read one older page directly from Meta. Reuse query with nextCursor, even on empty pages. Preview 0 omits text, 6000 expands it. Use historyThread and messageId for meta_media_get. Never reply to a historyThread.",
      permission: "meta:history",
      readOnly: true,
      schema: z
        .object({
          channel,
          historyThread: id,
          cursor: id.optional(),
          query: z.string().trim().max(120).default(""),
          preview: previewSize,
        })
        .strict(),
      run: async ({ channel, historyThread, cursor, query, preview }, p) => {
        const page = await meta.history.read(p, channel, cursor, historyThread);
        if (!("historyThread" in page))
          throw new Error("Vuelve a seleccionar la conversación.");
        const q = fold(query);
        const items = page.items
          .filter(
            (m) =>
              !q ||
              matchName(
                q,
                m.text,
                ...(m.attachments ?? []).map((a) => a.fileName),
              ),
          )
          .map((m) => sized(m, preview, q));
        return { ...page, items };
      },
    },
    {
      name: "meta_thread_list",
      description:
        "List authorized Meta chats by recency. Includes recovered chats with history access. Use historyThread for older messages, thread for synced messages and permitted replies. Times in Unix ms. No read receipts.",
      permission: "meta:read",
      readOnly: true,
      schema: z
        .object({
          ...page,
          channel: channel.optional(),
          unreadOnly: z.boolean().default(false),
        })
        .strict(),
      run: ({ channel, offset, limit, unreadOnly }, p) => {
        const ctx = meta.agentInbox(p);
        const selected = channel ? [ctx.find(channel)] : ctx.channels;
        const routes = new Map(selected.map((c) => [c.route, c]));
        const { items, more } = ctx.inbox.threads(
          ctx.customer,
          [...routes.keys()],
          offset,
          limit,
          unreadOnly,
          ctx.canReadHistory,
        );
        return {
          ...cursor(more, offset, limit),
          items: items.map(({ route, ...item }) => {
            const { id, kind, name, connection } = routes.get(route)!;
            return {
              ...item,
              channel: id,
              kind,
              channelName: name,
              ...(item.history && {
                historyThread: meta.history.agentReference(
                  p,
                  id,
                  String(item.thread),
                ),
              }),
              canReply:
                ctx.canReply &&
                connection !== "relink" &&
                connection !== "blocked" &&
                item.until > Date.now(),
            };
          }),
        };
      },
    },
    {
      name: "meta_message_list",
      description:
        "Read synced messages in one thread, or use messageId for a single complete message. Preview defaults to 360 characters. Latest page first, chronological within each page, Unix ms. No read receipts.",
      permission: "meta:read",
      readOnly: true,
      schema: z
        .object({
          channel,
          thread,
          messageId: id.optional(),
          preview: previewSize,
          ...page,
        })
        .strict(),
      run: ({ channel, thread, messageId, preview, offset, limit }, p) => {
        const ctx = meta.agentInbox(p);
        const { route, kind } = ctx.find(channel);
        if (messageId) {
          const message = ctx.inbox.message(
            ctx.customer,
            route,
            thread,
            messageId,
            ctx.canReadHistory,
          );
          return {
            channel,
            kind,
            thread,
            ...cursor(false, 0, 1),
            items: [message],
          };
        }
        const { items, more } = ctx.inbox.conversation(
          ctx.customer,
          route,
          thread,
          offset,
          limit,
          ctx.canReadHistory,
        );
        return {
          channel,
          kind,
          thread,
          ...cursor(more, offset, limit),
          items: items.map((m) => sized(m, preview)),
        };
      },
    },
    {
      name: "meta_media_get",
      permission: "meta:read",
      readOnly: true,
      description:
        "Get one attachment by channel, messageId and either thread (synced) or historyThread (live history). Index starts at zero. Returns native image, audio or file/video resource. Fetch only on demand.",
      schema: z.strictObject({ channel, ...refFields }).refine(oneThread),
      run: async (a, p) => {
        const file = await meta.agentFile(p, a.channel, a);
        return {
          ...mediaResult(file, file.mediaType),
          channel: a.channel,
          messageId: a.messageId,
          index: a.index,
        };
      },
    },
    {
      name: "meta_media_reply",
      permission: "meta:reply",
      readOnly: false,
      description:
        "Send ONE authorized attachment in an open Meta reply window. Use source {thread or historyThread, messageId, index} on this same channel, or kind + mimeType + base64. Instagram documents must be PDF. Captions only on WhatsApp except audio. Never repeat uncertain sends.",
      schema: z
        .strictObject({
          ...replyKey,
          source: z.strictObject(refFields).refine(oneThread).optional(),
          kind: mediaFields.kind.optional(),
          base64: mediaFields.base64.optional(),
          mimeType: mediaFields.mimeType.optional(),
          fileName: mediaFields.fileName,
          caption: z.string().trim().max(1000).optional(),
        })
        .refine(oneMedia),
      run: async (a, p) => {
        const file = await meta.mediaForReply(p, a.channel, a);
        const ctx = meta.agentInbox(p);
        const message = await ctx.reply(
          a.channel,
          a.thread,
          a.requestId,
          a.caption ?? "",
          file,
        );
        return {
          channel: a.channel,
          thread: a.thread,
          requestId: a.requestId,
          message,
        };
      },
    },
    {
      name: "meta_message_status",
      description:
        "Check one official Meta reply by its original channel, thread and requestId. Accepted does not mean delivered. Missing or uncertain status never authorizes resending with a new ID.",
      permission: "meta:read",
      readOnly: true,
      schema: z.object(replyKey).strict(),
      run: ({ channel, thread, requestId }, p) => {
        const ctx = meta.agentInbox(p);
        const message = ctx.inbox.replyStatus(
          ctx.customer,
          ctx.find(channel).route,
          thread,
          requestId,
        );
        return { channel, thread, requestId, found: !!message, message };
      },
    },
    {
      name: "meta_message_reply",
      description:
        "Send one authorized text reply to an existing official Meta conversation within its reply window. Use the exact channel and thread. After timeout check meta_message_status and keep the same requestId. Never retry an uncertain result with a new ID.",
      permission: "meta:reply",
      readOnly: false,
      schema: z
        .object({ ...replyKey, text: z.string().trim().min(1).max(1000) })
        .strict(),
      run: async ({ channel, thread, requestId, text }, p) => {
        const ctx = meta.agentInbox(p);
        const message = await ctx.reply(channel, thread, requestId, text);
        return { channel, thread, requestId, message };
      },
    },
  ];
}
