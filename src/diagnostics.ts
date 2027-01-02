import { lstatSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import {
  eventReason,
  operationRecord,
  type Track,
  type OperationRecord,
} from "./operations.js";
import { randomUUID } from "node:crypto";
import type { Express } from "express";
import express from "express";
import { z } from "zod";

// A report cannot express free text, paths, URLs, customer IDs, provider
// payloads or arbitrary exception messages. Enforce that at both boundaries.
const jsTypes = [
  "Error",
  "TypeError",
  "ReferenceError",
  "RangeError",
  "URIError",
  "SyntaxError",
  "AggregateError",
] as const;
const browser = z.strictObject({
  section: z.enum([
    "website",
    "access",
    "workspace",
    "inbox",
    "connections",
    "agents",
    "settings",
    "operator",
    "consent",
  ]),
  kind: z.enum([
    ...jsTypes,
    "AssetLoad",
    "PromiseRejected",
    "Network",
    "InvalidResponse",
  ]),
  file: z.enum([
    "home.js",
    "product.js",
    "essoria.js",
    "workspace.js",
    "messages.js",
    "whatsapp-signup.js",
    "admin.js",
    "consent.js",
    "home.css",
    "product.css",
    "essoria.css",
    "messages.css",
    "consent.css",
    "admin.css",
    "diagnostics.js",
    "language.js",
    "errors.js",
    "theme.css",
    "theme.js",
    "operator-users.css",
    "operator-users.js",
    "operator-support.css",
    "operator-support.js",
  ]),
  line: z.int().min(0).max(8192),
  column: z.int().min(0).max(8192),
  test: z.boolean(),
});
const serverSource = z.enum([
  "access",
  "accounts",
  "admin",
  "billing",
  "cli",
  "codemode",
  "config",
  "driver",
  "events",
  "home",
  "guides",
  "identity",
  "mail",
  "mcp",
  "meta",
  "meta-graph",
  "meta-history",
  "meta-sync",
  "meta-tools",
  "operations",
  "search",
  "connections",
  "media",
  "meta-media",
  "meta-inbox",
  "oauth",
  "portal",
  "service",
  "sessions",
  "sign-in",
  "store",
  "support",
  "theme",
  "wake",
  "website",
  "workspace",
]);
const serverKind = z.enum([
  ...jsTypes,
  "Database",
  "Crypto",
  "Http5xx",
  "UnhandledRejection",
  "UncaughtException",
  "Provider",
  "DeliveryUnknown",
  "DeliveryRejected",
  "Callback",
  "Queue",
  "Lease",
  "SmokeTest",
  "WhatsAppReconnectLoop",
]);
const serverSection = z.enum([
  "service",
  "portal",
  "access",
  "mail",
  "connections",
  "send",
  "tools",
  "webhook",
  "storage",
  "integration",
  "oauth",
  "worker",
]);
export type ServerKind = z.infer<typeof serverKind>;
export type ServerSection = z.infer<typeof serverSection>;
export type Failure = (
  section: ServerSection,
  kind: ServerKind,
  error?: unknown,
) => void;
const backend = z.strictObject({
  section: serverSection,
  kind: serverKind,
  connection: z
    .strictObject({
      reference: z.uuidv4(),
      reason: eventReason,
      interruptions: z.int().min(3).max(20),
    })
    .optional(),
  file: z.enum(
    serverSource.options.map((n) => (n === "oauth" ? "oauth.mjs" : n + ".js")),
  ),
  line: z.int().min(0).max(8192),
  column: z.int().min(0).max(8192),
  test: z.boolean(),
});
const details = z.discriminatedUnion("surface", [
  browser.extend({ surface: z.literal("browser") }),
  backend.extend({ surface: z.literal("server") }),
]);
export const report = z.strictObject({
  fault: details,
  reference: z.uuidv4(),
  occurredAt: z.int().positive(),
  revision: z.union([
    z.string().regex(/^[a-f0-9]{40}$/),
    z.literal("development"),
  ]),
});
export type Report = z.infer<typeof report>;
export const mcpUser = z.object({
  id: z.uuid(),
  email: z.email().max(200),
  name: z.string().min(1).max(80),
});
export type McpUser = z.infer<typeof mcpUser> & {
  firstSession: (session: string) => { id: string; sent: () => void } | null;
};
type ResolveMcpUser = (authorization: string) => McpUser | null;
type ResolveTool = (name: string) => { inputSchema: unknown } | undefined;
export type Destination = {
  write: (entry: Report) => void;
  operation?: (entry: OperationRecord) => void;
  instrumentMcp?: (
    server: unknown,
    revision: string,
    resolveUser: ResolveMcpUser,
    resolve?: ResolveTool,
  ) => void;
  close: () => Promise<unknown>;
};

function position(error: unknown) {
  if (error instanceof Error && typeof error.stack === "string") {
    // Only take numeric locations from our own distribution frames. Never
    // include an exception message (which may itself contain line breaks).
    for (const row of error.stack.slice(0, 8192).split("\n").slice(1)) {
      const found =
        /^\s+at .+\/dist\/([a-z-]+)\.m?js:(\d{1,4}):(\d{1,4})\)?$/.exec(row);
      if (!found || !serverSource.safeParse(found[1]).success) continue;
      return {
        file: found[1] === "oauth" ? "oauth.mjs" : found[1] + ".js",
        line: Math.min(8192, Number(found[2])),
        column: Math.min(8192, Number(found[3])),
      };
    }
  }
  return { file: "service.js", line: 0, column: 0 };
}
export function unexpected(e: unknown): ServerKind | undefined {
  if (
    e instanceof TypeError ||
    e instanceof SyntaxError ||
    e instanceof ReferenceError ||
    e instanceof RangeError ||
    e instanceof URIError ||
    e instanceof AggregateError
  ) {
    return jsTypes.find((t) => t === e.name) || "Error";
  }
  if (e instanceof Error && "code" in e && typeof e.code === "string") {
    if (/^(ERR_SQLITE|SQLITE_)/.test(e.code)) return "Database";
    if (e.code.startsWith("ERR_CRYPTO")) return "Crypto";
  }
  return undefined;
}
export function sectionFor(path: string): ServerSection {
  if (path.startsWith("/api/operator/support")) return "portal";
  if (path === "/api/meta/webhook") return "webhook";
  if (path.startsWith("/api/app/meta") || path.startsWith("/api/meta/"))
    return "integration";
  if (path.startsWith("/api/app/numbers")) return "connections";
  if (
    /^\/api\/app\/(login|email|password|google|register|logout)(\/|$)/.test(
      path,
    )
  )
    return "access";
  if (path.startsWith("/api/app/")) return "portal";
  if (path.startsWith("/api/tools/") || path === "/mcp") return "tools";
  if (
    path.startsWith("/auth/") ||
    path.startsWith("/oauth/") ||
    path === "/token" ||
    path === "/authorize"
  )
    return "oauth";
  return "service";
}

export class Diagnostics {
  readonly enabled: boolean;
  private readonly revision: string;
  private readonly recent = new Map<string, number>();
  private readonly budgets = {
    browser: { hour: 0, count: 0, day: 0, total: 0 },
    server: { hour: 0, count: 0, day: 0, total: 0 },
  };
  private readonly seen = new WeakSet<object>();
  private readonly handled = new WeakSet<object>();
  private closed = false;
  private started = false;
  constructor(
    private outputs: Destination[] = [],
    revision = process.env.ESSORIA_REVISION ?? "",
    private crashFile?: string,
  ) {
    this.enabled = outputs.length > 0;
    this.revision = /^[a-f0-9]{40}$/.test(revision) ? revision : "development";
  }
  instrumentMcp(
    server: unknown,
    resolveUser: ResolveMcpUser,
    resolve?: ResolveTool,
  ) {
    if (this.closed) return;
    for (const out of this.outputs) {
      try {
        out.instrumentMcp?.(server, this.revision, resolveUser, resolve);
      } catch {
        /* Optional analytics must not block MCP requests. */
      }
    }
  }
  track: Track = (activity) => {
    if (this.closed || !this.enabled) return;
    try {
      const result = operationRecord.safeParse({
        activity,
        reference: randomUUID(),
        occurredAt: Date.now(),
        revision: this.revision,
      });
      if (!result.success) return;
      for (const out of this.outputs) {
        try {
          out.operation?.(result.data);
        } catch {
          /* Optional diagnostics cannot impede the service. */
        }
      }
      const { activity: op, reference } = result.data;
      if (
        op.event === "connection" &&
        op.channel === "qr" &&
        op.outcome === "interrupted" &&
        op.repeated &&
        op.interruptions_2h &&
        op.reason
      ) {
        this.publish({
          surface: "server",
          section: "connections",
          kind: "WhatsAppReconnectLoop",
          file: "connections.js",
          line: 0,
          column: 0,
          test: false,
          connection: {
            reference,
            reason: op.reason,
            interruptions: op.interruptions_2h,
          },
        });
      }
    } catch {
      /* No fallback to logging raw data. */
    }
  };
  private publish(fault: z.infer<typeof details>) {
    if (this.closed || !this.enabled) return;
    const entry = report.safeParse({
      fault,
      revision: this.revision,
      reference: randomUUID(),
      occurredAt: Date.now(),
    });
    if (!entry.success) return;
    const key = [
      fault.surface,
      fault.section,
      fault.kind,
      fault.file,
      fault.line,
      fault.test,
    ].join("/");
    const now = Date.now(),
      slot = this.budgets[fault.surface],
      hour = Math.floor(now / 3600000);
    if (slot.hour !== hour) {
      slot.hour = hour;
      slot.count = 0;
    }
    const day = Math.floor(hour / 24);
    if (slot.day !== day) {
      slot.day = day;
      slot.total = 0;
    }
    if (
      slot.count >= 16 ||
      slot.total >= 48 ||
      (this.recent.get(key) ?? 0) > now
    )
      return;
    for (const [k, until] of this.recent)
      if (until <= now) this.recent.delete(k);
    this.recent.set(key, now + 120000);
    slot.count++;
    slot.total++;
    this.deliver(entry.data);
  }
  private deliver(entry: Report) {
    for (const output of this.outputs) {
      try {
        output.write(entry);
      } catch {
        /* The other destination and the request must proceed. */
      }
    }
  }
  failure: Failure = (section, kind, error) => {
    if (!this.enabled || this.closed) return;
    try {
      if (typeof error === "object" && error !== null) {
        if (this.seen.has(error)) return;
        this.seen.add(error);
      }
      this.publish({
        surface: "server",
        section,
        kind,
        ...position(error),
        test: kind === "SmokeTest",
      });
    } catch {
      /* Even a hostile Error.stack getter cannot break the caller. */
    }
  };
  request(req: express.Request, err: unknown, kind: ServerKind) {
    this.handled.add(req);
    this.failure(sectionFor(req.path), kind, err);
  }
  install(app: Express, origin: string, rate: (req: express.Request) => void) {
    if (!this.enabled) return;
    app.post(
      "/api/diagnostics",
      (req, res, next) => {
        if (
          req.headers.origin !== origin ||
          !req.is("application/json") ||
          (req.headers["sec-fetch-site"] &&
            req.headers["sec-fetch-site"] !== "same-origin")
        ) {
          res.sendStatus(403);
          return;
        }
        try {
          rate(req);
        } catch {
          res.sendStatus(429);
          return;
        }
        next();
      },
      express.json({ limit: 512, inflate: false }),
      (req, res) => {
        const theme = z
          .strictObject({ theme: z.enum(["light", "dark", "auto"]) })
          .safeParse(req.body);
        if (theme.success) {
          this.track({
            event: "theme",
            outcome: theme.data.theme,
            source: "web",
          });
          res.status(204).end();
          return;
        }
        const event = browser.safeParse(req.body);
        if (!event.success) {
          res.sendStatus(400);
          return;
        }
        this.publish({ ...event.data, surface: "browser" });
        res.status(204).end();
      },
    );
    app.use((req, res, next) => {
      res.once("finish", () => {
        if (res.statusCode >= 500 && !this.handled.has(req))
          this.failure(sectionFor(req.path), "Http5xx");
      });
      next();
    });
  }
  private fatal = (e: Error, origin: string) => {
    // A fatal process cannot wait on a network flush. Preserve at most one
    // validated event for the next start, leaving Node's exit behavior intact.
    const kind =
      origin === "unhandledRejection"
        ? "UnhandledRejection"
        : "UncaughtException";
    if (this.crashFile) {
      try {
        const event = report.parse({
          reference: randomUUID(),
          occurredAt: Date.now(),
          revision: this.revision,
          fault: {
            surface: "server",
            section: "service",
            kind,
            ...position(e),
            test: false,
          },
        });
        writeFileSync(this.crashFile, JSON.stringify(event), {
          mode: 0o600,
          flag: "wx",
        });
        return;
      } catch {
        /* read-only data directory or another event already pending */
      }
    }
    this.failure("service", kind, e);
  };
  private resumeCrash() {
    const file = this.crashFile;
    if (!file) return;
    try {
      const st = lstatSync(file);
      if (!st.isFile() || st.size > 1024 || st.mode & 0o077) return;
      const entry = report.safeParse(JSON.parse(readFileSync(file, "utf8")));
      if (
        !entry.success ||
        entry.data.fault.surface !== "server" ||
        !["UncaughtException", "UnhandledRejection"].includes(
          entry.data.fault.kind,
        )
      )
        return;
      unlinkSync(file);
      this.deliver(entry.data);
    } catch {
      /* No pending report or inaccessible file. */
    }
  }
  start() {
    if (this.started || this.closed || !this.enabled) return;
    this.started = true;
    // Do not intercept the runtime's normal crash/restart behavior.
    process.on("uncaughtExceptionMonitor", this.fatal);
    this.resumeCrash();
  }
  async close() {
    if (this.closed) return;
    this.closed = true;
    if (this.started) process.off("uncaughtExceptionMonitor", this.fatal);
    if (!this.outputs.length) return;
    let timer: NodeJS.Timeout | undefined;
    try {
      await Promise.race([
        Promise.allSettled(this.outputs.map(async (o) => o.close())),
        new Promise<void>((res) => {
          timer = setTimeout(res, 1800);
          timer.unref();
        }),
      ]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }
}
