import { monitoring } from "./monitoring.js";
import { unexpected, type Diagnostics } from "./diagnostics.js";
import { metaOptions } from "./meta-graph.js";
import { identityOptions } from "./identity.js";
import { z } from "zod";
import { eventCapabilities, eventExtension, eventMethods } from "./events.js";
import {
  createMcpHandler,
  isLegacyRequest,
  McpServer,
} from "@modelcontextprotocol/server";
import { toNodeHandler, toWebRequest } from "@modelcontextprotocol/node";
import express, { type Request, type Response } from "express";
import { createServer, type Server as HttpServer } from "node:http";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import type { Config } from "./config.js";
import { Store } from "./store.js";
import { Sessions } from "./sessions.js";
import { Access, oauthScope, type Principal } from "./access.js";
import { Tools, instructions, toolMetadata } from "./mcp.js";
import { createOAuth } from "./oauth.mjs";
import type { DriverFactory } from "./driver.js";
import { adminHtml, adminCss, adminJs } from "./admin.js";
import { Portal, portalOptions, type PortalOptions } from "./portal.js";
import { siteRouter } from "./website.js";
import { codeModeServer } from "./codemode.js";

export class Service {
  readonly store: Store;
  readonly sessions: Sessions;
  readonly diagnostics: Diagnostics;
  readonly access: Access;
  readonly tools: Tools;
  readonly portal: Portal;
  readonly app = express();
  readonly http: HttpServer;
  private oauth: any;
  private heartbeat?: NodeJS.Timeout;
  private sessionCheck?: NodeJS.Timeout;
  private closing = false;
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
      (account, requestId) => this.portal.checkSend(account, requestId),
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
      companyNumbers: (req: Request) =>
        this.portal.numbers(this.portal.user(req)),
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
      res.type("html").send(adminHtml(this.diagnostics.enabled));
    });
    this.app.get("/admin.js", (_req, res) => res.type("js").send(adminJs));
    this.app.get("/admin.css", (_req, res) => res.type("css").send(adminCss));
    this.app.use(this.portal.router);
    const plan = this.portal.billing.publicState();
    this.app.use(
      siteRouter(config, {
        signupOpen: options.signupOpen,
        qrAvailable: this.portal.capacity.limit
          ? () => this.portal.capacity.status()!.available > 0
          : undefined,
        paidPlan: plan.enabled && plan.mode === "live",
        mail: !!options.mailer,
        google: !!options.google,
        diagnostics: this.diagnostics.enabled,
      }),
    );
    const body = express.json({
      limit: Math.ceil((config.maxMediaBytes * 4) / 3) + 1024 * 1024,
    });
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
      body,
      async (req, res) => {
        if (
          req.path === "/mcp" &&
          !(await isLegacyRequest(await toWebRequest(req, req.body), req.body))
        ) {
          const principal = res.locals.principal;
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
              ? codeModeServer(this.tools, res.locals.principal, async (p) => {
                  const current = await res.locals.resolve();
                  return current
                    ? {
                        ...current,
                        permissions: current.permissions.filter((v: any) =>
                          p.permissions.includes(v),
                        ),
                      }
                    : null;
                })
              : this.tools.server(res.locals.principal, this.portal.events),
          transport = new StreamableHTTPServerTransport({
            sessionIdGenerator: undefined,
            enableJsonResponse: true,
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
    this.app.get("/api/tools/list", requireAuth, (_req, res) =>
      res.json({
        tools: this.tools.visible(res.locals.principal).map((t) => t.name),
        ...(res.locals.operator && { operator: true }),
      }),
    );
    this.app.get("/api/operator/users", requireAuth, (req, res) => {
      if (!res.locals.operator)
        return void res
          .status(403)
          .json({ error: "Acceso de operador requerido." });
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
      res.set("Cache-Control", "private, no-store, no-transform");
      const page = this.portal.operatorUsers(cursor.data.before);
      this.diagnostics.track({
        event: "account",
        target: "dashboard",
        outcome: "ok",
        source: "web",
      });
      res.json(page);
    });
    this.app.post("/api/tools/call", requireAuth, body, async (req, res) => {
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
    this.app.use((_req, res) => res.status(404).json({ error: "Not found" }));
    this.app.use((error: any, req: Request, res: Response, _next: any) => {
      if (!error?.status || error.status >= 500)
        this.diagnostics.request(req, error, unexpected(error) ?? "Error");
      res.status(error?.type === "entity.too.large" ? 413 : 400).json({
        error:
          error?.type === "entity.too.large"
            ? "Request too large"
            : "Invalid request",
      });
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
          void this.close();
        }
      }, 5000);
      this.heartbeat.unref();
      if (this.config.autoStart) await this.sessions.resume();
      this.sessionCheck = setInterval(() => {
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
  async close(): Promise<void> {
    if (this.closing) return;
    this.closing = true;
    this.diagnostics.track({
      event: "service",
      outcome: "stopped",
      source: "worker",
    });
    if (this.heartbeat) clearInterval(this.heartbeat);
    if (this.sessionCheck) clearInterval(this.sessionCheck);
    this.http.closeAllConnections();
    await new Promise<void>((r) => this.http.close(() => r()));
    await this.sessions.shutdown();
    this.portal.meta.stop();
    await Promise.all([
      this.portal.wake.stop(),
      this.portal.events.stop(),
      this.portal.accounts.outbox.stop(),
    ]);
    this.oauth.store.db.close();
    this.store.close();
    await this.diagnostics.close();
  }
}
