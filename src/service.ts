import { MediaLimitError } from "./media.js";
import { monitoring } from "./monitoring.js";
import { unexpected, type Diagnostics } from "./diagnostics.js";
import { metaOptions } from "./meta-graph.js";
import { cookie, documentLocale, identityOptions, opaque } from "./identity.js";
import { z } from "zod";
import { eventCapabilities, eventExtension, eventMethods } from "./events.js";
import {
  createMcpHandler,
  isLegacyRequest,
  McpServer,
} from "@modelcontextprotocol/server";
import { toNodeHandler } from "@modelcontextprotocol/node";
import express, { type Request, type Response } from "express";
import { createServer, type Server as HttpServer } from "node:http";
import { join } from "node:path";
import { lstatSync, readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import type { Config } from "./config.js";
import { Store, hash } from "./store.js";
import { Sessions } from "./sessions.js";
import { Access, oauthScope, type Principal } from "./access.js";
import { Tools, instructions, toolMetadata } from "./mcp.js";
import { createOAuth } from "./oauth.mjs";
import type { DriverFactory } from "./driver.js";
import { adminHtml, adminCss, adminJs } from "./admin.js";
import { Portal, portalOptions, type PortalOptions } from "./portal.js";
import { Support } from "./support.js";
import { guideNavigation } from "./guides.js";
import { missingPage, siteRouter } from "./website.js";
import { codeModeServer } from "./codemode.js";

const backupReceipt = z.discriminatedUnion("state", [
  z.object({
    state: z.literal("ok"),
    at: z.int().positive(),
    size: z.int().positive(),
    used: z.int().positive(),
  }),
  z.object({
    state: z.enum([
      "local",
      "storage",
      "access",
      "budget",
      "upload",
      "verify",
      "service",
    ]),
    at: z.int().positive(),
  }),
]);

function backupStatus(dir: string) {
  const folder = join(dir, "maintenance");
  try {
    const parent = lstatSync(folder, { throwIfNoEntry: false });
    if (!parent) return;
    const path = join(folder, "backup.json");
    if (!parent.isDirectory()) return { state: "service" };
    const file = lstatSync(path);
    if (!file.isFile() || file.size > 512) return { state: "service" };
    const receipt = backupReceipt.parse(JSON.parse(readFileSync(path, "utf8")));
    if (receipt.at > Date.now() + 60_000) return { state: "service" };
    if (receipt.state === "ok" && Date.now() - receipt.at > 26 * 3600_000)
      return { state: "late", at: receipt.at };
    return receipt;
  } catch {
    return { state: "service" };
  }
}

// The SDK routes by method, headers and the parsed body. Building an entire
// second Request body here would duplicate uploads before either handler runs.
function classify(req: Request, origin: string) {
  const headers = new Headers();
  for (const [name, value] of Object.entries(req.headers)) {
    if (value === undefined || name.startsWith(":")) continue;
    for (const part of Array.isArray(value) ? value : [value])
      headers.append(name, part);
  }
  const envelope = new globalThis.Request(new URL(req.path, origin), {
    method: req.method,
    headers,
  });
  return isLegacyRequest(envelope, req.body);
}

export class Service {
  readonly store: Store;
  readonly sessions: Sessions;
  readonly diagnostics: Diagnostics;
  readonly access: Access;
  readonly tools: Tools;
  readonly portal: Portal;
  private readonly support: Support;
  readonly app = express();
  readonly http: HttpServer;
  private oauth: any;
  private heartbeat?: NodeJS.Timeout;
  private sessionCheck?: NodeJS.Timeout;
  private balanceCheck?: Promise<void>;
  private closing?: Promise<void>;
  constructor(
    readonly config: Config,
    driver?: DriverFactory,
    options: PortalOptions = {
      ...portalOptions(),
      ...identityOptions(config.dataDir),
      ...metaOptions(config.dataDir),
    },
  ) {
    this.store = new Store(
      join(config.dataDir, "whatsapp.sqlite"),
      config.masterKey,
    );
    try {
      this.store.acquireLease(randomUUID());
    } catch (error) {
      this.store.close();
      throw error;
    }
    this.diagnostics = options.diagnostics ?? monitoring(config.dataDir);
    this.sessions = new Sessions(
      this.store,
      driver,
      config.maxMediaBytes,
      (account, requestId, key) =>
        this.portal.checkSend(account, requestId, key),
      this.diagnostics.failure,
    );
    this.access = new Access(this.store, config);
    this.tools = new Tools(
      this.store,
      this.sessions,
      (name, p) => this.portal.guard(name, p),
      this.diagnostics.failure,
    );
    this.portal = new Portal(
      this.store,
      this.access,
      this.sessions,
      this.tools,
      config,
      { ...options, diagnostics: this.diagnostics },
    );
    this.oauth = createOAuth({
      track: this.diagnostics.track,
      diagnostics: this.diagnostics.enabled,
      config: { ...config, ownerProfileId: this.access.ownerProfileId },
      revokeCompany: (id: string) => this.access.revoke(id),
      companyNumbers: (req: Request) => {
        const user = this.portal.user(req);
        return this.portal
          .numbers(user)
          .filter((n) => this.portal.includedQr(user, n.id));
      },
      companyChannels: (req: Request) =>
        this.portal.meta.agentChannels(this.portal.user(req)),
      authorizeNumbers: (
        req: Request,
        ids: string[],
        name: string,
        days: number,
        connection?: string,
        metaIds?: string[],
      ) =>
        this.portal.authorizeNumbers(
          req,
          ids,
          name,
          days,
          true,
          connection,
          metaIds,
        ),
      activateConnection: this.portal.activateConnection.bind(this.portal),
      storePath: join(config.dataDir, "oauth.sqlite"),
      resolvePrincipal: async (p: Principal) => this.portal.resolveAgent(p),
    });
    this.app.disable("x-powered-by");
    this.app.set("trust proxy", "loopback");
    this.app.use((req, res, next) => {
      if (
        ["www.essoria.app", "essoria.kaizentrick.com.mx"].includes(
          req.hostname,
        ) &&
        config.publicUrl === "https://essoria.app"
      )
        return void res.redirect(308, config.publicUrl + req.originalUrl);
      next();
    });
    this.app.use((_req, res, next) => {
      res.set({
        "X-Content-Type-Options": "nosniff",
        "Referrer-Policy": "same-origin",
        "Cache-Control": "no-store",
      });
      next();
    });
    this.diagnostics.install(this.app, config.publicUrl, (req) =>
      this.portal.rate(req, "diagnostics", 12, 60000),
    );
    this.app.use((req, res, next) => {
      if (
        req.path.startsWith("/.well-known/") ||
        [
          "/authorize",
          "/token",
          "/register",
          "/revoke",
          "/oauth/consent",
          "/oauth/choose",
        ].includes(req.path)
      )
        return this.oauth.app(req, res);
      next();
    });
    this.app.get("/health", (_req, res) => {
      try {
        this.store.assertLease();
        res.set(
          "X-Essoria-Revision",
          process.env.ESSORIA_REVISION ?? "development",
        );
        res.json({ status: "ok", version: "0.3.0" });
      } catch {
        res.status(503).json({ status: "unavailable" });
      }
    });
    this.app.get(["/dashboard", "/operator", "/admin"], (req, res) => {
      res.set({
        "X-Robots-Tag": "noindex",
        "Referrer-Policy": "no-referrer",
        "Cache-Control": "no-store, no-transform",
        "Content-Security-Policy":
          "default-src 'none'; script-src 'self'; style-src 'self'; font-src 'self'; img-src 'self' data:; connect-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
      });
      if (req.path !== "/dashboard")
        return void res.redirect(308, "/dashboard");
      res
        .type("html")
        .send(adminHtml(this.diagnostics.enabled, documentLocale(req, res)));
    });
    this.app.get("/admin.js", (_req, res) => res.type("js").send(adminJs));
    this.app.get("/admin.css", (_req, res) => res.type("css").send(adminCss));
    // Large MCP payloads coexist as bytes, base64 and JSON. Reserve capacity
    // before parsing large uploads and retain it until the HTTP response drains.
    // Ordinary text calls and account searches have no reservation.
    let largeTransfer = false;
    const claimMedia = (req: Request, res: Response) => {
      if (config.maxMediaBytes <= 5 * 1024 * 1024 || res.locals.mediaReserved)
        return true;
      if (largeTransfer || res.destroyed) {
        this.diagnostics.track({
          event: "media",
          source: req.path.startsWith("/api/app/") ? "web" : "agent",
          outcome: "denied",
          reason: "busy",
        });
        return false;
      }
      largeTransfer = res.locals.mediaReserved = true;
      const release = () => {
        if (res.locals.mediaReserved) {
          largeTransfer = res.locals.mediaReserved = false;
        }
      };
      res.once("finish", release);
      res.once("close", release);
      return true;
    };
    const reserveMedia = (req: Request, res: Response) => {
      if (claimMedia(req, res)) return true;
      res.set("Retry-After", "3").status(429).json({
        code: "MEDIA_BUSY",
        retryAfterSeconds: 3,
        error:
          "Hay otra transferencia en curso. Espera unos segundos. Para un envío conserva el mismo requestId.",
      });
      return false;
    };
    this.portal.meta.reserveMedia = reserveMedia;
    this.app.use(this.portal.router);
    if (this.diagnostics.enabled)
      this.app.get(
        [
          "/guias",
          "/guias/:slug",
          "/registro",
          "/solicitar-acceso",
          "/en/guides",
          "/en/guides/:slug",
          "/en/sign-up",
          "/en/request-access",
        ],
        (req, res, next) => {
          // The site router rewrites English URLs. Only count the final document.
          const path = req.path;
          res.once("finish", () => {
            if (res.statusCode === 200)
              guideNavigation(
                req,
                path,
                config.publicUrl,
                this.diagnostics.track,
              );
          });
          next();
        },
      );
    const plan = this.portal.billing.publicState();
    this.app.use(
      siteRouter(config, {
        signupOpen: options.signupOpen,
        messagePricing: options.messagePricing,
        trialPartners: options.trialPartners,
        qrAvailable: this.portal.capacity.limit
          ? () => this.portal.capacity.status()!.available > 0
          : undefined,
        paidPlan: plan.enabled && plan.mode === "live",
        mail: !!options.mailer,
        setupHelp: this.portal.accounts.outbox.setup?.enabled,
        google: !!options.google,
        diagnostics: this.diagnostics.enabled,
      }),
    );
    const body = [
      (req: Request, res: Response, next: () => void) => {
        const size = Number(req.headers["content-length"]);
        if (
          size > 1024 * 1024 ||
          req.headers["content-encoding"] ||
          (!Number.isFinite(size) && req.headers["transfer-encoding"])
        ) {
          if (!reserveMedia(req, res)) return;
        }
        next();
      },
      express.json({
        limit: Math.ceil(config.maxMediaBytes / 3) * 4 + 1024 * 1024,
      }),
      (req: Request, res: Response, next: () => void) => {
        const name =
          req.path === "/api/tools/call"
            ? req.body?.name
            : req.body?.params?.name;
        if (
          typeof name === "string" &&
          /^(?:whatsapp|meta)_media_(?:get|send|reply)$/.test(name)
        ) {
          if (!reserveMedia(req, res)) return;
        }
        next();
      },
    ];
    const requireAuth = async (
      req: Request,
      res: Response,
      next: () => void,
    ) => {
      try {
        if (req.headers.origin && req.headers.origin !== config.publicUrl)
          return void res.status(403).json({
            error:
              "Origin denied. Use a server-side MCP client or same-origin admin.",
          });
        const token = req.headers.authorization?.startsWith("Bearer ")
          ? req.headers.authorization.slice(7)
          : "";
        let principal = token ? this.access.identify(token) : null;
        // A delegated OAuth grant must never unlock the customer directory,
        // even when its WhatsApp profile carries the owner role.
        res.locals.operator = principal?.role === "owner";
        if (!principal && token) {
          try {
            const auth = await this.oauth.provider.verifyAccessToken(token);
            const expected =
              config.publicUrl +
              (req.path === "/mcp/code" ? "/mcp/code" : "/mcp");
            if (auth.resource !== expected)
              throw new Error("Wrong OAuth resource");
            if (auth.principal.tokenHash)
              this.access.touch(auth.principal.tokenHash);
            principal = {
              ...auth.principal,
              permissions: auth.principal.permissions.filter((p: string) =>
                auth.scopes.includes(oauthScope(p)),
              ),
            };
          } catch {}
        }
        if (!principal) {
          if (token)
            this.diagnostics.track({
              event: "agent",
              outcome: "denied",
              reason: "authorization",
              target: req.path.startsWith("/api/operator/")
                ? "operator"
                : "access",
              source: req.path.startsWith("/api/operator/") ? "web" : "agent",
            });
          res.set(
            "WWW-Authenticate",
            req.path === "/mcp/code"
              ? this.oauth.challenge.replace(
                  "/oauth-protected-resource/mcp",
                  "/oauth-protected-resource/mcp/code",
                )
              : this.oauth.challenge,
          );
          return void res.status(401).json({ error: "Unauthorized" });
        }
        res.locals.resolve = async () => {
          const native = this.access.identify(token);
          if (native) return native;
          try {
            const auth = await this.oauth.provider.verifyAccessToken(token);
            return {
              ...auth.principal,
              permissions: auth.principal.permissions.filter((v: string) =>
                auth.scopes.includes(oauthScope(v)),
              ),
            };
          } catch {
            return null;
          }
        };
        res.locals.principal = principal;
        next();
      } catch {
        res.status(401).json({ error: "Unauthorized" });
      }
    };
    this.app.post(
      ["/mcp", "/mcp/code"],
      requireAuth,
      ...body,
      async (req, res) => {
        const principal: Principal = res.locals.principal;
        // Bind SDK headers to the native key or OAuth grant already checked by requireAuth.
        const resolveUser = (authorization: string) =>
          authorization === req.headers.authorization
            ? this.portal.agentUser(principal)
            : null;
        if (req.path === "/mcp" && !(await classify(req, config.publicUrl))) {
          const modern = createMcpHandler(
            () => {
              const server = new McpServer(
                { name: "essoria", version: "0.3.0" },
                {
                  instructions,
                },
              );
              if (this.portal.events.supports(principal)) {
                server.server.registerCapabilities(eventCapabilities);
                for (const method of eventMethods)
                  server.server.setRequestHandler(
                    method,
                    { params: z.looseObject({}) },
                    (params) =>
                      this.portal.events.handle(
                        method,
                        params,
                        principal,
                        !!req.body.params?._meta?.[
                          "io.modelcontextprotocol/clientCapabilities"
                        ]?.extensions?.[eventExtension],
                      ),
                  );
              }
              for (const spec of this.tools.visible(principal)) {
                server.registerTool(
                  spec.name,
                  {
                    description: spec.description,
                    inputSchema: spec.schema,
                    ...toolMetadata(spec),
                  },
                  async (args: any) =>
                    this.tools.execute(spec.name, args, principal),
                );
              }
              this.diagnostics.instrumentMcp(server, resolveUser);
              return server;
            },
            { legacy: "reject" },
          );
          try {
            await toNodeHandler(modern)(req, res, req.body);
          } finally {
            await modern.close();
          }
          return;
        }
        const server =
            req.path === "/mcp/code"
              ? codeModeServer(
                  this.tools,
                  principal,
                  async (p) => {
                    const current = await res.locals.resolve();
                    return current
                      ? {
                          ...current,
                          permissions: current.permissions.filter((v: any) =>
                            p.permissions.includes(v),
                          ),
                        }
                      : null;
                  },
                  () => claimMedia(req, res),
                )
              : this.tools.server(principal, this.portal.events),
          transport = new StreamableHTTPServerTransport({
            sessionIdGenerator: undefined,
            enableJsonResponse: true,
          });
        this.diagnostics.instrumentMcp(server, resolveUser, (name) => {
          const tool = this.tools
            .visible(principal)
            .find((t) => t.name === name);
          return tool && { inputSchema: tool.schema };
        });
        res.on("close", () => {
          void transport.close().catch(() => {});
          void server.close().catch(() => {});
        });
        try {
          await server.connect(transport);
          await transport.handleRequest(req, res, req.body);
        } catch {
          if (!res.headersSent)
            res.status(400).json({ error: "Invalid MCP request" });
          else res.end();
        }
      },
    );
    this.app.all(["/mcp", "/mcp/code"], requireAuth, (_req, res) =>
      res
        .set("Allow", "POST")
        .status(405)
        .json({ error: "Use MCP Streamable HTTP POST" }),
    );
    const listTools = (_req: Request, res: Response) =>
      res.json({
        tools: this.tools.visible(res.locals.principal).map((t) => t.name),
        ...(res.locals.operator && { operator: true }),
      });
    this.app.get("/api/tools/list", requireAuth, listTools);

    // A dashboard cookie alone must never grant access to another tab or to MCP.
    const dashboardSessions = new Map<
      string,
      { tab: string; principal: Principal; expires: number }
    >();
    const dashboardTools = [
      "whatsapp_account_list",
      "whatsapp_account_create",
      "whatsapp_account_disconnect",
      "whatsapp_pairing_start",
      "whatsapp_pairing_get",
    ];
    const sessionPath = "/api/operator/session";
    const cookieName = "essoria_operator";
    const cookieOptions = {
      path: "/api/operator",
      httpOnly: true,
      sameSite: "strict" as const,
      secure: config.publicUrl.startsWith("https:"),
    };
    const sameOrigin = (req: Request) =>
      (!req.get("Sec-Fetch-Site") ||
        req.get("Sec-Fetch-Site") === "same-origin") &&
      (req.headers.origin === config.publicUrl ||
        (req.method === "GET" && req.headers.origin === undefined));
    this.app.post(sessionPath, requireAuth, (req, res) => {
      if (!sameOrigin(req)) return void res.sendStatus(403);
      if (!res.locals.operator) return void listTools(req, res);
      const now = Date.now();
      for (const [id, session] of dashboardSessions)
        if (session.expires <= now) dashboardSessions.delete(id);
      const previous = cookie(req, cookieName);
      if (previous) dashboardSessions.delete(hash(previous));
      const id = opaque(),
        tab = opaque();
      dashboardSessions.set(hash(id), {
        tab,
        principal: res.locals.principal,
        expires: now + 8 * 3600_000,
      });
      res.cookie(cookieName, id, cookieOptions);
      res.json({ operator: true, tools: dashboardTools, tab });
    });
    const dashboardAuth = (req: Request, res: Response, next: () => void) => {
      if (!sameOrigin(req)) return void res.sendStatus(403);
      const id = cookie(req, cookieName);
      const session = id && dashboardSessions.get(hash(id));
      if (
        req.headers.authorization !== undefined ||
        !session ||
        session.expires <= Date.now() ||
        session.tab !== req.get("X-Essoria-Dashboard") ||
        !this.access.resolve(session.principal)
      )
        return void res.sendStatus(401);
      res.locals.operator = true;
      res.locals.principal = session.principal;
      next();
    };
    this.app.get(sessionPath, dashboardAuth, (_req, res) =>
      res.json({ operator: true, tools: dashboardTools }),
    );
    this.app.delete(sessionPath, dashboardAuth, (req, res) => {
      dashboardSessions.delete(hash(cookie(req, cookieName)!));
      res.clearCookie(cookieName, cookieOptions).sendStatus(204);
    });
    this.app.post(
      "/api/operator/tools",
      dashboardAuth,
      express.json({ limit: "8kb" }),
      async (req, res) => {
        if (!dashboardTools.includes(req.body?.name))
          return void res.sendStatus(403);
        res.json(
          await this.tools.execute(
            req.body.name,
            req.body.arguments,
            res.locals.principal,
          ),
        );
      },
    );
    const operator = [
      (req: Request, res: Response, next: () => void) =>
        req.headers.authorization === undefined &&
        req.get("X-Essoria-Dashboard")
          ? dashboardAuth(req, res, next)
          : requireAuth(req, res, next),
      (_req: Request, res: Response, next: () => void) => {
        if (!res.locals.operator)
          return void res
            .status(403)
            .json({ error: "Acceso de operador requerido." });
        res.set("Cache-Control", "private, no-store, no-transform");
        next();
      },
    ];
    this.support = new Support(this.store, options.mailer, this.diagnostics);
    this.app.get("/api/operator/support", ...operator, this.support.list);
    this.app.post(
      "/api/operator/support/:action",
      ...operator,
      express.json({ limit: "32kb" }),
      this.support.change,
    );
    this.app.post(
      "/api/operator/users/stop-setup",
      ...operator,
      express.json({ limit: "1kb" }),
      (req, res) => {
        const input = z
          .strictObject({ job: z.string().regex(/^[a-f0-9]{64}$/) })
          .safeParse(req.body);
        if (!input.success) return void res.sendStatus(400);
        this.store.assertLease();
        this.portal.accounts.outbox.setup?.stopJob(input.data.job);
        res.status(204).end();
      },
    );
    this.app.get("/api/operator/users", ...operator, (req, res) => {
      const cursor = z
        .object({
          before: z
            .string()
            .regex(/^\d{1,15}\.\d{1,15}$/)
            .optional(),
        })
        .strict()
        .safeParse(req.query);
      if (!cursor.success)
        return void res.status(400).json({ error: "Página no válida." });
      const page = this.portal.operatorUsers(cursor.data.before);
      this.diagnostics.track({
        event: "account",
        target: "dashboard",
        outcome: "ok",
        source: "web",
      });
      res.json({
        ...page,
        backup: cursor.data.before
          ? undefined
          : backupStatus(this.config.dataDir),
      });
    });
    this.app.post("/api/tools/call", requireAuth, ...body, async (req, res) => {
      if (typeof req.body?.name !== "string")
        return void res.status(400).json({ error: "Tool name required" });
      res.json(
        await this.tools.execute(
          req.body.name,
          req.body.arguments,
          res.locals.principal,
        ),
      );
    });
    this.app.use((req, res) => {
      if (
        req.method === "GET" &&
        req.get("accept")?.includes("text/html") &&
        !/^\/(?:api|assets|auth|oauth|mcp|\.well-known)(?:\/|$)/i.test(req.path)
      ) {
        const lang = documentLocale(
          req,
          res,
          /^\/en\//i.test(req.path) && !req.query.lang ? "en" : undefined,
        );
        return res
          .status(404)
          .set("X-Robots-Tag", "noindex")
          .type("html")
          .send(missingPage(lang));
      }
      return res.status(404).json({ error: "Not found" });
    });
    this.app.use((error: any, req: Request, res: Response, _next: any) => {
      if (!error?.status || error.status >= 500)
        this.diagnostics.request(req, error, unexpected(error) ?? "Error");
      if (error?.type === "entity.too.large") {
        const mediaEndpoint = ["/mcp", "/mcp/code", "/api/tools/call"].includes(
          req.path,
        );
        if (mediaEndpoint) {
          this.diagnostics.track({
            event: "media",
            source: "agent",
            outcome: "rejected",
            reason: "size",
          });
          const limit = new MediaLimitError(config.maxMediaBytes);
          res
            .status(413)
            .json({ error: "Request too large", ...limit.describe() });
        } else res.status(413).json({ error: "Request too large" });
        return;
      }
      res.status(400).json({ error: "Invalid request" });
    });
    this.http = createServer(this.app);
    this.http.requestTimeout = 60000;
    this.http.headersTimeout = 15000;
  }
  async start(): Promise<void> {
    try {
      await new Promise<void>((resolve, reject) => {
        this.http.once("error", reject);
        this.http.listen(this.config.port, this.config.host, () => {
          this.http.off("error", reject);
          resolve();
        });
      });
      if (this.closing) return;
      this.diagnostics.start();
      this.diagnostics.track({
        event: "service",
        outcome: "started",
        source: "startup",
      });
      this.portal.accounts.outbox.start();
      this.portal.meta.start();
      this.portal.wake.start();
      this.portal.events.start();
      this.heartbeat = setInterval(() => {
        try {
          this.store.heartbeat();
        } catch (error) {
          this.diagnostics.failure("storage", "Lease", error);
          clearInterval(this.heartbeat);
          void this.close().catch(() => {
            process.exitCode = 1;
          });
        }
      }, 5000);
      this.heartbeat.unref();
      const balances = () => {
        if (this.portal.credits && !this.balanceCheck && !this.closing)
          this.balanceCheck = this.portal
            .reviewBalances()
            .catch((error) =>
              this.diagnostics.failure("connections", "Provider", error),
            )
            .finally(() => {
              this.balanceCheck = undefined;
            });
        return this.balanceCheck;
      };
      await balances();
      if (this.config.autoStart && !this.closing) await this.sessions.resume();
      if (this.closing) return;
      this.sessionCheck = setInterval(() => {
        void balances();
        void this.portal.billing.recoverExpiredCheckout().catch(() => {
          if (!this.closing) this.diagnostics.failure("portal", "Provider");
        });
        void this.sessions
          .reconcileAccess(this.config.autoStart)
          .catch((error) => {
            this.diagnostics.failure("connections", "Provider", error);
          });
      }, 60000);
      this.sessionCheck.unref();
    } catch (error) {
      this.diagnostics.failure("service", unexpected(error) ?? "Error", error);
      await this.close();
      throw error;
    }
  }
  address(): string {
    const a = this.http.address();
    if (!a || typeof a === "string")
      throw new Error("Service is not listening");
    return `http://127.0.0.1:${a.port}`;
  }
  close(): Promise<void> {
    return (this.closing ??= this.stop());
  }
  private async stop(): Promise<void> {
    if (this.sessionCheck) clearInterval(this.sessionCheck);
    const httpClosed = new Promise<void>((r) => this.http.close(() => r()));
    this.http.closeAllConnections();
    const results = await Promise.allSettled([
      httpClosed,
      this.balanceCheck,
      this.sessions.shutdown(),
      this.portal.meta.stop(),
      this.portal.wake.stop(),
      this.portal.events.stop(),
      this.portal.accounts.outbox.stop(),
      this.support.stop(),
    ]);
    // Keep renewing the writer lease while any queued work can still commit.
    if (this.heartbeat) clearInterval(this.heartbeat);
    this.oauth.store.db.close();
    this.store.close();
    const failed = results.find((r) => r.status === "rejected");
    this.diagnostics.track({
      event: "service",
      outcome: failed ? "error" : "stopped",
      source: "worker",
    });
    await this.diagnostics.close();
    if (failed) throw failed.reason;
  }
}
