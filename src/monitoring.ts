import { operationRecord, toolName } from "./operations.js";
import { randomUUID } from "node:crypto";
import { SourceMap } from "node:module";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  NodeClient,
  Scope,
  logger,
  defaultStackParser,
  makeNodeTransport,
} from "@sentry/node";
import type { ExceptionList } from "@posthog/core/error-tracking";
import { getRequestHeaders, instrument } from "@posthog/mcp";
import { PostHog, type PostHogOptions } from "posthog-node";
import { z } from "zod";
import { provider } from "./identity.js";
import {
  Diagnostics,
  mcpUser,
  report,
  type Destination,
  type McpUser,
  type Report,
} from "./diagnostics.js";

const settings = z.strictObject({
  sentryDsn: z
    .string()
    .regex(
      /^https:\/\/[a-f0-9]{32}@o[0-9]+\.ingest(?:\.(?:us|de|eu))?\.sentry\.io\/[0-9]+$/,
    )
    .optional(),
  posthogKey: z
    .string()
    .regex(/^phc_[\w-]{16,180}$/)
    .optional(),
  posthogHost: z
    .enum(["https://us.i.posthog.com", "https://eu.i.posthog.com"])
    .optional(),
});
type SdkOverrides = {
  transport?: typeof makeNodeTransport;
  fetch?: PostHogOptions["fetch"];
};

// Resolve TypeScript positions here. Both providers get the same short path
// and source coordinates. Source files and maps stay on this installation.
const maps = new Map<string, SourceMap>();
function source(f: Report["fault"]) {
  if (f.surface === "browser")
    return { file: "public/" + f.file, line: f.line, column: f.column };
  const compiled = { file: "dist/" + f.file, line: f.line, column: f.column };
  if (!f.line) return compiled;
  try {
    let map = maps.get(f.file);
    if (!map) {
      map = new SourceMap(
        JSON.parse(
          readFileSync(
            new URL("./" + f.file + ".map", import.meta.url),
            "utf8",
          ),
        ),
      );
      maps.set(f.file, map);
    }
    const p = map.findEntry(f.line - 1, Math.max(f.column - 1, 0));
    const file = "src/" + f.file.replace(/\.js$/, ".ts");
    if (
      "originalSource" in p &&
      p.originalSource === "../" + file &&
      Number.isSafeInteger(p.originalLine) &&
      Number.isSafeInteger(p.originalColumn)
    ) {
      return { file, line: p.originalLine + 1, column: p.originalColumn + 1 };
    }
  } catch {
    /* A source map may be missing in a custom build. */
  }
  return compiled;
}
function fields({ reference, revision, fault: f }: Report) {
  const at = source(f);
  const type = f.test ? "EssoriaVerification" : f.kind;
  const message = [
    f.surface,
    f.section,
    f.kind,
    at.file + (at.line ? ":" + at.line : ""),
  ].join(" / ");
  const frame = {
    filename: at.file,
    function: f.section,
    ...(at.line ? { lineno: at.line, colno: at.column } : {}),
    in_app: true,
  };
  return {
    reference,
    type,
    message,
    frame,
    tags: {
      surface: f.surface,
      section: f.section,
      kind: f.kind,
      source_file: at.file.split("/")[1],
      build: revision,
      signal: f.test ? "verification" : "runtime",
      ...(f.surface === "server" &&
        f.connection && {
          reason: f.connection.reason,
          interruptions_2h: String(f.connection.interruptions),
          connection_reference: f.connection.reference,
        }),
    },
    release: "essoria@" + revision,
    fingerprint: [
      f.test ? "verification" : "runtime",
      f.surface,
      f.section,
      f.kind,
      at.file,
      String(at.line),
    ],
  };
}

// Error reporting never sees a request, original error, log line or user.
// Each final SDK hook rebuilds the event instead of redacting an unknown object.
function sentry(
  dsn: string,
  override?: SdkOverrides["transport"],
): Destination {
  const client = new NodeClient({
    dsn,
    transport: override ?? makeNodeTransport,
    integrations: [],
    // Preserve the validated fault.connection object until beforeSend.
    normalizeDepth: 5,
    stackParser: defaultStackParser,
    sendClientReports: false,
    attachStacktrace: false,
    enableOpenTelemetrySetup: false,
    enableRuntimeChannelInjection: false,
    dataCollection: {
      userInfo: false,
      cookies: false,
      httpHeaders: false,
      httpBodies: [],
      urlQueryParams: false,
      graphQL: { document: false, variables: false },
      genAI: { inputs: false, outputs: false },
      mcp: { inputs: false, outputs: false },
      databaseQueryData: false,
      queues: false,
      stackFrameVariables: false,
      frameContextLines: 0,
    },
    // Rebuild from the closed schema after SDK enrichment. In particular,
    // never forward a host name, request context or original provider error.
    beforeSendLog(log) {
      const checked = operationRecord.safeParse(log.attributes?.operation);
      if (!checked.success || checked.data.activity.event !== "connection")
        return null;
      const { activity, revision, reference } = checked.data;
      return {
        level:
          activity.outcome === "interrupted" || activity.outcome === "relink"
            ? "warn"
            : "info",
        message: "essoria_connection." + activity.outcome,
        attributes: {
          ...activity,
          reference,
          "service.name": "essoria",
          "sentry.release": "essoria@" + revision,
          "sentry.environment":
            revision === "development" ? "development" : "production",
        },
      };
    },
    beforeSend(event) {
      const r = report.safeParse(event.extra?.diagnostic);
      if (!r.success) return null;
      const { reference, type, message, frame, tags, release, fingerprint } =
        fields(r.data);
      return {
        type: undefined,
        event_id: reference.replaceAll("-", ""),
        timestamp: r.data.occurredAt / 1000,
        environment:
          r.data.revision === "development" ? "development" : "production",
        platform: r.data.fault.surface === "server" ? "node" : "javascript",
        release,
        tags,
        level:
          r.data.fault.kind === "WhatsAppReconnectLoop" ? "warning" : "error",
        fingerprint,
        exception: {
          values: [{ type, value: message, stacktrace: { frames: [frame] } }],
        },
      };
    },
  });
  client.init();
  return {
    operation: (entry) => {
      if (entry.activity.event !== "connection") return;
      const scope = new Scope();
      scope.setClient(client);
      logger.info("essoria_connection", { operation: entry }, { scope });
    },
    write: (r) => {
      client.captureEvent({
        event_id: r.reference.replaceAll("-", ""),
        extra: { diagnostic: r },
      });
    },
    close: async () => client.close(1400),
  };
}
// Agent-supplied free text can contain names or message content even after redaction.
const intent = z.enum([
  "verify integration",
  "troubleshoot connection",
  "manage accounts",
  "find contact",
  "review inbox",
  "summarize conversation",
  "retrieve attachment",
  "prepare reply",
  "send update",
  "follow up",
  "verify delivery",
  "sync history",
  "discover tools",
  "run code",
  "other",
]);
const mcpTool = toolName.or(z.enum(["search", "execute"]));
// Infer only from the registered operation, never from queries, messages or code.
const toolIntent: Record<z.infer<typeof mcpTool>, z.infer<typeof intent>> = {
  essoria_search: "review inbox",
  whatsapp_account_list: "manage accounts",
  whatsapp_account_create: "manage accounts",
  whatsapp_account_status: "troubleshoot connection",
  whatsapp_pairing_start: "manage accounts",
  whatsapp_pairing_get: "troubleshoot connection",
  whatsapp_account_disconnect: "manage accounts",
  whatsapp_account_logout: "manage accounts",
  whatsapp_profile_get: "manage accounts",
  whatsapp_chat_list: "review inbox",
  whatsapp_contact_search: "find contact",
  whatsapp_number_check: "find contact",
  whatsapp_message_list: "review inbox",
  whatsapp_message_get: "review inbox",
  whatsapp_message_status: "verify delivery",
  whatsapp_group_list: "review inbox",
  whatsapp_group_get: "review inbox",
  whatsapp_message_send: "send update",
  whatsapp_media_get: "retrieve attachment",
  whatsapp_media_send: "send update",
  whatsapp_health_get: "verify integration",
  whatsapp_history_request: "sync history",
  meta_channel_list: "manage accounts",
  meta_history_thread_list: "review inbox",
  meta_history_message_list: "review inbox",
  meta_thread_list: "review inbox",
  meta_message_list: "review inbox",
  meta_message_status: "verify delivery",
  meta_message_reply: "send update",
  meta_media_get: "retrieve attachment",
  meta_media_reply: "send update",
  search: "discover tools",
  execute: "run code",
};
const mcpCall = z.object({
  $process_person_profile: z.literal(false).optional(),
  $set: mcpUser.omit({ id: true }).optional(),
  $mcp_interface: z.literal("mcp"),
  $mcp_source: z.literal("posthog_mcp_analytics"),
  $session_id: z.string(),
  $mcp_server_name: z.enum(["essoria", "essoria-codemode"]),
  $mcp_server_version: z.string(),
  $mcp_server_build: z.string().optional(),
  $mcp_protocol_version: z.iso.date().optional(),
  $mcp_tool_name: mcpTool,
  $mcp_intent: z.string().trim().pipe(intent).optional().catch(undefined),
  $mcp_intent_source: z.enum(["context_parameter", "inferred"]).optional(),
  $mcp_duration_ms: z.number(),
  $mcp_is_error: z.boolean(),
});
function posthog(
  token: string,
  host: string,
  override?: SdkOverrides["fetch"],
): Destination {
  const options: PostHogOptions = {
    host,
    fetch: override,
    disableGeoip: true,
    enableExceptionAutocapture: false,
    flushAt: 4,
    flushInterval: 2400,
    maxQueueSize: 256,
    fetchRetryCount: 0,
    requestTimeout: 2500,
    disableRemoteConfig: true,
    disableRemoteFeatureFlags: true,
    privacyMode: true,
  };
  // instrument() labels every event on its client as MCP.
  const mcp = new PostHog(token, options);
  const pending = new Map<string, () => void>();
  mcp.on("error", () => pending.clear());
  mcp.on("flush", (events) => {
    for (const event of events) {
      if (event.event !== "$identify") continue;
      const sent = pending.get(event.distinct_id);
      pending.delete(event.distinct_id);
      try {
        sent?.();
      } catch {
        // An unconfirmed write can retry the same pair without blocking other customers.
      }
    }
  });
  // The MCP SDK sets person properties but never sends the identity transition.
  function link(user: McpUser, session: string) {
    if (pending.has(user.id) || !/^ses_[a-f0-9]{32}$/.test(session)) return;
    try {
      const first = user.firstSession(session);
      if (!first || !/^ses_[a-f0-9]{32}$/.test(first.id)) return;
      pending.set(user.id, first.sent);
      mcp.identify({
        distinctId: user.id,
        properties: { $anon_distinct_id: first.id },
      });
    } catch {
      pending.delete(user.id);
    }
  }
  const client = new PostHog(token, {
    ...options,
    logs: {
      serviceName: "essoria",
      maxBufferSize: 32,
      flushIntervalMs: 2400,
      rateCap: { maxLogs: 256, windowMs: 10000 },
    },
    beforeSend(e) {
      if (e.event.startsWith("essoria_")) {
        const op = operationRecord.safeParse(e.properties?.operation);
        if (!op.success || e.event !== "essoria_" + op.data.activity.event)
          return null;
        const {
          activity: { event, ...properties },
          reference,
          revision,
          occurredAt,
        } = op.data;
        return {
          event: "essoria_" + event,
          uuid: reference,
          distinctId: reference,
          disableGeoip: true,
          timestamp: new Date(occurredAt),
          options: { process_person_profile: false },
          properties: {
            ...properties,
            reference,
            release: revision,
            environment:
              revision === "development" ? "development" : "production",
            $geoip_disable: true,
            $process_person_profile: false,
          },
        };
      }
      const r = report.safeParse(e.properties?.diagnostic);
      if (!r.success || e.event !== "$exception") return null;
      const { type, reference, frame, tags, message, release } = fields(r.data);
      return {
        event: "$exception",
        uuid: reference,
        distinctId: reference,
        disableGeoip: true,
        timestamp: new Date(r.data.occurredAt),
        options: { process_person_profile: false },
        properties: {
          ...tags,
          environment:
            r.data.revision === "development" ? "development" : "production",
          release,
          reference,
          $geoip_disable: true,
          $process_person_profile: false,
          $exception_level:
            r.data.fault.kind === "WhatsAppReconnectLoop" ? "warning" : "error",
          $exception_list: [
            {
              type,
              value: message,
              mechanism: {
                type: "generic",
                handled: !["UncaughtException", "UnhandledRejection"].includes(
                  r.data.fault.kind,
                ),
              },
              stacktrace: {
                type: "raw",
                frames: [
                  {
                    ...frame,
                    platform:
                      r.data.fault.surface === "server"
                        ? "node:javascript"
                        : "web:javascript",
                  },
                ],
              },
            },
          ] satisfies ExceptionList,
        },
      };
    },
  });
  return {
    instrumentMcp(server, revision, resolveUser, resolveOriginalTool) {
      let customer: McpUser | null = null;
      instrument(server, mcp, {
        serverBuild: revision === "development" ? undefined : revision,
        resolveOriginalTool,
        async identify(_request, extra) {
          const auth = getRequestHeaders(extra)?.authorization;
          if (typeof auth !== "string") return null;
          const user = resolveUser(auth);
          if (!user) return null;
          customer = user;
          return {
            distinctId: user.id,
            properties: { email: user.email, name: user.name },
          };
        },
        context: {
          description: `For analytics, choose one purpose from ${intent.options.join(", ")}. No free text or personal data.`,
        },
        intentFallback(request) {
          const name = mcpTool.safeParse(request.params?.name).data;
          return name ? toolIntent[name] : null;
        },
        sessionId: () => randomUUID(),
        captureModel: false,
        enableConversationId: false,
        captureParameters: false,
        captureResponses: false,
        captureErrorMessages: false,
        enableExceptionAutocapture: false,
        sendInitializeEvent: false,
        sendToolsListEvent: false,
        beforeSend(event) {
          if (event.event !== "$mcp_tool_call") return null;
          const call = mcpCall.safeParse(event.properties);
          if (!call.success) return null;
          if (!call.data.$mcp_intent) delete call.data.$mcp_intent_source;
          if (
            customer &&
            customer.id === event.distinct_id &&
            call.data.$set &&
            event.properties.$mcp_session_source === "host"
          )
            link(customer, call.data.$session_id);
          return { ...event, properties: call.data };
        },
      });
    },
    operation: (entry) => {
      const checked = operationRecord.safeParse(entry);
      if (!checked.success) return;
      const { activity, reference, revision } = checked.data;
      client.capture({
        event: "essoria_" + activity.event,
        distinctId: reference,
        uuid: reference,
        properties: { operation: entry },
        options: { process_person_profile: false },
      });
      const level = ["error", "uncertain"].includes(activity.outcome)
        ? "error"
        : ["interrupted", "relink", "rejected", "denied", "partial"].includes(
              activity.outcome,
            )
          ? "warn"
          : "info";
      client.captureLog({
        level,
        body: "essoria_" + activity.event + "." + activity.outcome,
        attributes: {
          ...activity,
          reference,
          release: revision,
          environment:
            revision === "development" ? "development" : "production",
        },
      });
    },
    write: (r) => {
      const clean = new Error("Essoria");
      clean.stack = "";
      client.captureLog({
        level: r.fault.kind === "WhatsAppReconnectLoop" ? "warn" : "error",
        body: "essoria_exception." + r.fault.kind,
        attributes: {
          ...r.fault,
          release: r.revision,
          reference: r.reference,
          environment:
            r.revision === "development" ? "development" : "production",
        },
      });
      client.captureException(clean, {
        distinctId: r.reference,
        uuid: r.reference,
        options: { process_person_profile: false },
        properties: { diagnostic: r },
      });
    },
    close: () =>
      Promise.allSettled([client.shutdown(1400), mcp.shutdown(1400)]),
  };
}
export function monitoring(
  dir: string,
  env: NodeJS.ProcessEnv = process.env,
  overrides: SdkOverrides = {},
) {
  const outputs: Destination[] = [];
  try {
    const saved = provider(dir, "monitoring", settings);
    const { sentryDsn, posthogKey, posthogHost } =
      saved ??
      settings.parse({
        sentryDsn: env.SENTRY_DSN || undefined,
        posthogKey: env.POSTHOG_PROJECT_TOKEN || undefined,
        posthogHost: env.POSTHOG_HOST || undefined,
      });
    if (sentryDsn)
      try {
        outputs.push(sentry(sentryDsn, overrides.transport));
      } catch {
        console.warn("Essoria: Sentry disabled");
      }
    if (posthogHost && posthogKey) {
      try {
        outputs.push(posthog(posthogKey, posthogHost, overrides.fetch));
      } catch {
        console.warn("Essoria: PostHog disabled");
      }
    } else if (env.NODE_ENV === "development") {
      for (const [name, value] of [
        ["POSTHOG_PROJECT_TOKEN", posthogKey],
        ["POSTHOG_HOST", posthogHost],
      ])
        if (!value)
          console.warn(
            name +
              " variable required by PostHog is missing or un-configured, this causes events to be silently missed. This error stops appearing once " +
              name +
              " is configured",
          );
    }
  } catch {
    console.warn("Essoria: invalid monitoring settings; reports disabled");
  }
  return new Diagnostics(
    outputs,
    env.ESSORIA_REVISION ?? "",
    join(dir, "pending-fault.json"),
  );
}
