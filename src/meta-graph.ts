import { createHmac } from "node:crypto";
import { z } from "zod";
import { provider } from "./identity.js";
import { hash } from "./store.js";

export const graphId = z.string().regex(/^\d{3,26}$/);
const configSchema = z
  .object({
    appId: graphId,
    appSecret: z.string().min(16),
    verifyToken: z.string().min(24),
    version: z.string().regex(/^v\d{2}\.\d$/),
    pagesConfigId: graphId,
    whatsappConfigId: graphId,
    existingConfigId: graphId,
    access: z.enum(["review", "public", "closed"]).default("closed"),
    reviewers: z.array(z.email()).default([]),
    reviewPass: z
      .object({ email: z.email(), through: z.number().int().positive() })
      .strict()
      .optional(),
  })
  .strict();

export type MetaConfig = z.infer<typeof configSchema> & {
  transport?: typeof fetch;
};
export const metaOptions = (dir: string) => ({
  meta: provider(dir, "meta", configSchema),
});
export type Kind = "messenger" | "instagram" | "whatsapp";
export type Flow = "pages" | "existing" | "embedded";
export type Asset = {
  kind: "pages" | "whatsapp";
  id: string;
  name: string;
  parent: string;
  business?: string;
  instagram?: { id: string; name: string };
  actor: string;
  token: string;
  expires: number;
  status?: string;
};
export function assetKey(a: Asset) {
  return hash(a.kind + ":" + a.id);
}
export function assetRoutes(
  a: Asset,
): { kind: Kind; id: string; name: string }[] {
  return a.kind === "whatsapp"
    ? [{ kind: "whatsapp", id: a.id, name: a.name }]
    : [
        { kind: "messenger", id: a.id, name: a.name },
        ...(a.instagram
          ? [{ kind: "instagram" as const, ...a.instagram }]
          : []),
      ];
}
export function routeKey(kind: Kind, id: string) {
  return hash("meta:" + kind + ":" + id);
}
export const assetDisplay = (a: Asset) => ({
  key: assetKey(a),
  type: a.kind,
  name: a.name,
  business: a.business,
  expires: a.expires,
  status: a.status,
  channels: assetRoutes(a).map(({ kind, id, name }) => ({
    kind,
    name,
    key: routeKey(kind, id),
  })),
});

export class GraphError extends Error {
  constructor(
    readonly code: number,
    readonly uncertain = false,
    readonly subcode?: number,
  ) {
    super(
      uncertain
        ? "No se pudo confirmar el resultado en Meta. Revisa la bandeja antes de repetir la acción."
        : code === 190
          ? "El acceso a Meta venció. Vuelve a conectar el canal."
          : [10, 200, 3].includes(code)
            ? "Meta no autorizó esta operación. Comprueba los permisos del negocio y del activo."
            : [4, 17, 32, 613, 80004].includes(code)
              ? "Se alcanzó el límite de Meta. Espera unos minutos."
              : code === 131047
                ? "Ya terminó la ventana de atención de WhatsApp."
                : "Meta no pudo completar la operación. Revisa el activo y sus permisos.",
    );
  }
}
const list = z.object({
  data: z.array(z.unknown()),
  paging: z
    .object({
      next: z.string().optional(),
      cursors: z.object({ after: z.string().optional() }).optional(),
    })
    .optional(),
});
const named = z.object({ id: graphId, name: z.string().max(512).optional() });
const page = named.extend({
  access_token: z.string().min(5),
  instagram_business_account: z
    .object({ id: graphId, username: z.string().optional() })
    .nullish(),
});
const phone = z.object({
  id: graphId,
  display_phone_number: z.string(),
  verified_name: z.string().nullish(),
  status: z.string().optional(),
});
const success = z.object({ success: z.literal(true) });
const access = z.object({
  access_token: z.string().min(5),
  expires_in: z.number().positive().optional(),
});
export const conversationId = z.string().regex(/^[a-zA-Z0-9_:+\/=-]{2,1024}$/);
const msgId = z.string().min(1).max(512);
const template = z.object({
  id: graphId,
  name: z.string(),
  status: z.string(),
  category: z.string().optional(),
  language: z.string(),
  components: z
    .array(z.object({ type: z.string(), text: z.string().optional() }))
    .optional(),
});
type Params = Record<string, string>;
type Grant = { token: string; actor: string; expires: number };
export class MetaGraph {
  constructor(
    readonly config: MetaConfig,
    private origin: string,
  ) {}
  get callback() {
    return this.origin + "/auth/meta/callback";
  }
  login(kind: Exclude<Flow, "embedded">, state: string) {
    const c = this.config;
    const q = new URLSearchParams({
      client_id: c.appId,
      redirect_uri: this.callback,
      state,
      response_type: "code",
      config_id: kind === "pages" ? c.pagesConfigId : c.existingConfigId,
    });
    return "https://www.facebook.com/" + c.version + "/dialog/oauth?" + q;
  }
  // Page access tokens, session codes and Graph-provided paging URLs must
  // never reach application clients, logs, redirects or third parties.
  private async call<T>(
    path: string,
    schema: z.ZodType<T>,
    token: string,
    query: Params = {},
    data?: object,
    method?: string,
  ): Promise<T> {
    const c = this.config;
    const url = new URL("https://graph.facebook.com/" + c.version + "/" + path);
    const headers = new Headers({ Accept: "application/json" });
    if (token) {
      headers.set("Authorization", "Bearer " + token);
      url.searchParams.set(
        "appsecret_proof",
        createHmac("sha256", c.appSecret).update(token).digest("hex"),
      );
    }
    for (const [k, v] of Object.entries(query)) url.searchParams.set(k, v);
    const form = data instanceof URLSearchParams;
    if (data && !form) headers.set("Content-Type", "application/json");
    const operation = method ?? (data ? "POST" : "GET");
    try {
      const result = await (c.transport ?? fetch)(url, {
        method: operation,
        redirect: "error",
        headers,
        signal: AbortSignal.timeout(11500),
        body: data ? (form ? data : JSON.stringify(data)) : undefined,
      });
      const raw = (await result.json()) as {
        error?: { code?: number; error_subcode?: number };
      };
      if (!result.ok || raw.error)
        throw new GraphError(
          Number(raw.error?.code) || result.status,
          result.status >= 500,
          Number(raw.error?.error_subcode) || undefined,
        );
      return schema.parse(raw);
    } catch (e) {
      if (e instanceof GraphError) throw e;
      throw new GraphError(0, true);
    }
  }
  private async all<T>(
    path: string,
    schema: z.ZodType<T>,
    token: string,
    fields: string,
    max = 500,
  ) {
    const records: T[] = [];
    let after = "";
    do {
      const payload = await this.call(path, list, token, {
        fields,
        limit: "100",
        ...(after ? { after } : {}),
      });
      for (const item of payload.data) records.push(schema.parse(item));
      const next = payload.paging?.next && payload.paging.cursors?.after;
      if (!next || next === after || !payload.data.length) break;
      if (records.length >= max)
        throw new Error(
          "Autoriza menos activos para mostrar la lista completa.",
        );
      after = next;
    } while (after);
    return records;
  }
  private async grant(code: string, embedded: boolean): Promise<Grant> {
    const { appSecret: client_secret, appId: client_id } = this.config;
    const params = {
      client_id,
      client_secret,
      code,
      ...(embedded ? {} : { redirect_uri: this.callback }),
    };
    let issued = await this.call(
      "oauth/access_token",
      access,
      "",
      {},
      new URLSearchParams(params),
    );
    if (!embedded && (issued.expires_in ?? 0) < 86400) {
      issued = await this.call(
        "oauth/access_token",
        access,
        "",
        {},
        new URLSearchParams({
          client_id,
          client_secret,
          grant_type: "fb_exchange_token",
          fb_exchange_token: issued.access_token,
        }),
      );
    }
    const actor = await this.call(
      "me",
      z.object({ id: graphId }),
      issued.access_token,
      { fields: embedded ? "id" : "id,name" },
    );
    return {
      actor: actor.id,
      token: issued.access_token,
      expires:
        Date.now() +
        Math.min(issued.expires_in ?? 60 * 86400, 60 * 86400) * 1000,
    };
  }
  async discover(
    kind: Flow,
    code: string,
    waba?: string,
    number?: string,
  ): Promise<Asset[]> {
    const grant = await this.grant(code, kind === "embedded");
    if (kind === "embedded") {
      const account = await this.call(graphId.parse(waba), named, grant.token, {
        fields: "id,name",
      });
      if (account.id !== waba) throw new GraphError(200);
      return this.phones(grant, account, number);
    }
    const businesses = await this.all(
      "me/businesses",
      named,
      grant.token,
      "id,name",
    );
    if (kind === "pages") {
      const rows = await this.all(
        "me/accounts",
        page,
        grant.token,
        "id,name,access_token,instagram_business_account{id,username}",
      );
      return rows.map((row) => {
        const ig = row.instagram_business_account;
        return {
          ...grant,
          kind: "pages",
          id: row.id,
          parent: row.id,
          name: row.name ?? "Página de Facebook",
          token: row.access_token,
          business: businesses.length === 1 ? businesses[0]?.name : undefined,
          ...(ig
            ? {
                instagram: {
                  id: ig.id,
                  name: ig.username
                    ? "@" + ig.username
                    : "Instagram profesional",
                },
              }
            : {}),
        };
      });
    }
    const accounts = new Map<string, z.infer<typeof named>>();
    for (const business of businesses) {
      for (const edge of [
        "owned_whatsapp_business_accounts",
        "client_whatsapp_business_accounts",
      ]) {
        try {
          const wabas = await this.all(
            business.id + "/" + edge,
            named,
            grant.token,
            "id,name",
          );
          for (const item of wabas) accounts.set(item.id, item);
        } catch (e) {
          if (!(e instanceof GraphError) || ![10, 100, 200].includes(e.code))
            throw e;
        }
      }
    }
    const assets: Asset[] = [];
    for (const item of accounts.values()) {
      try {
        assets.push(...(await this.phones(grant, item)));
      } catch (e) {
        if (!(e instanceof GraphError) || ![10, 100, 200].includes(e.code))
          throw e;
      }
    }
    return assets;
  }
  private async phones(
    grant: Grant,
    account: z.infer<typeof named>,
    target?: string,
  ): Promise<Asset[]> {
    const rows = await this.all(
      account.id + "/phone_numbers",
      phone,
      grant.token,
      "id,display_phone_number,verified_name,status",
    );
    return rows
      .filter((row) => !target || row.id === target)
      .map((row) => ({
        ...grant,
        kind: "whatsapp",
        id: row.id,
        parent: account.id,
        business: account.name,
        name: [row.verified_name, row.display_phone_number]
          .filter(Boolean)
          .join(" · "),
        status: row.status,
      }));
  }
  async subscribe(a: Asset) {
    const fields: Params =
      a.kind === "pages"
        ? { subscribed_fields: "messages,message_deliveries,message_reads" }
        : {};
    return this.call(
      a.parent + "/subscribed_apps",
      success,
      a.token,
      {},
      new URLSearchParams(fields),
    );
  }
  async unsubscribe(a: Asset) {
    return this.call(
      a.parent + "/subscribed_apps",
      success,
      a.token,
      {},
      undefined,
      "DELETE",
    );
  }
  async register(a: Asset, pin: string) {
    if (a.kind !== "whatsapp") throw new GraphError(100);
    return this.call(
      a.id + "/register",
      success,
      a.token,
      {},
      { messaging_product: "whatsapp", pin },
    );
  }
  async reply(a: Asset, peer: string, text: string, request: string) {
    if (a.kind === "whatsapp") {
      const sent = await this.call(
        a.id + "/messages",
        z.object({ messages: z.array(z.object({ id: msgId })).min(1) }),
        a.token,
        {},
        {
          messaging_product: "whatsapp",
          recipient_type: "individual",
          to: peer,
          type: "text",
          text: { preview_url: false, body: text },
          biz_opaque_callback_data: request,
        },
      );
      return sent.messages[0]!.id;
    }
    const sent = await this.call(
      a.id + "/messages",
      z.object({ message_id: msgId }),
      a.token,
      {},
      {
        messaging_type: "RESPONSE",
        recipient: { id: peer },
        message: { text },
      },
    );
    return sent.message_id;
  }
  // Provider IDs and paging URLs remain server-side. Rebuild each GET against
  // the configured Graph origin, even if the response includes a full URL.
  async historyPage(
    a: Asset,
    platform: "messenger" | "instagram",
    after?: string,
    conversation?: string,
  ) {
    if (a.kind !== "pages" || (platform === "instagram" && !a.instagram))
      throw new GraphError(200);
    if (
      conversation !== undefined &&
      !conversationId.safeParse(conversation).success
    )
      throw new GraphError(100);
    const result = await this.call(
      conversation
        ? encodeURIComponent(conversation) + "/messages"
        : graphId.parse(a.id) + "/conversations",
      list,
      a.token,
      {
        ...(conversation
          ? { fields: "id,created_time,from,to,message" }
          : { fields: "id,updated_time,participants", platform }),
        limit: "20",
        ...(after ? { after } : {}),
      },
    );
    const cursor = result.paging?.cursors?.after;
    const more = !!result.paging?.next;
    const next =
      more &&
      cursor &&
      cursor !== after &&
      cursor.length <= 4096 &&
      result.data.length
        ? cursor
        : undefined;
    return { data: result.data, next, incomplete: more && !next };
  }
  async templates(a: Asset) {
    const rows = await this.all(
      a.parent + "/message_templates",
      template,
      a.token,
      "id,name,status,category,language,components",
      2000,
    );
    return rows.map((row) => ({
      name: row.name,
      language: row.language,
      status: row.status,
      category: row.category,
      text: row.components?.find((c) => c.type === "BODY")?.text ?? "",
    }));
  }
  async createTemplate(a: Asset, name: string, text: string, language: string) {
    const result = await this.call(
      a.parent + "/message_templates",
      z.object({
        id: graphId,
        status: z.string(),
        category: z.string().optional(),
      }),
      a.token,
      {},
      {
        name,
        language,
        category: "UTILITY",
        components: [{ type: "BODY", text }],
      },
    );
    return {
      name,
      language,
      text,
      status: result.status,
      category: result.category ?? "UTILITY",
    };
  }
}
