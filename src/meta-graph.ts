import { createHmac } from "node:crypto";
import { z } from "zod";
import {
  downloadMeta,
  MediaLimitError,
  socialMedia,
  safeMime,
  type Attachment,
  type ParsedMedia,
} from "./media.js";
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
  archived?: Kind[];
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
    ...(a.archived?.includes(kind) && { archived: true }),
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
    const form = data instanceof URLSearchParams || data instanceof FormData;
    if (data && !form) headers.set("Content-Type", "application/json");
    const operation = method ?? (data ? "POST" : "GET");
    try {
      const result = await (c.transport ?? fetch)(url, {
        method: operation,
        redirect: "error",
        headers,
        signal: AbortSignal.timeout(data instanceof FormData ? 45000 : 11500),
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
  async profile(a: Asset, kind: Kind) {
    const identity = kind === "instagram" ? a.instagram?.id : a.id;
    if (!identity || (kind === "whatsapp") !== (a.kind === "whatsapp"))
      throw new GraphError(100);
    const profile = z.object({
      id: z.literal(identity),
      name: z.string().max(512).nullish(),
      username: z.string().nullish(),
      picture: z
        .object({
          data: z.object({
            url: z.string().optional(),
            is_silhouette: z.boolean().optional(),
          }),
        })
        .nullish(),
      profile_picture_url: z.string().nullish(),
      verified_name: z.string().nullish(),
      status: z.string().optional(),
      is_on_biz_app: z.boolean().optional(),
      instagram_business_account: z.object({ id: graphId }).nullish(),
    });
    const fields =
      kind === "instagram"
        ? "id,name,username,profile_picture_url"
        : kind === "messenger"
          ? "id,name,picture.type(small){url,is_silhouette},instagram_business_account{id,username}"
          : "id,status,verified_name,is_on_biz_app";
    const data = await this.call(identity, profile, a.token, { fields });
    const name = (
      data.name?.trim() ||
      data.verified_name?.trim() ||
      (data.username ? "@" + data.username : "")
    ).slice(0, 160);
    const photo =
      kind === "instagram"
        ? data.profile_picture_url
        : !data.picture?.data.is_silhouette
          ? data.picture?.data.url
          : undefined;
    return {
      name,
      photo: photo ?? undefined,
      handle: data.username ? "@" + data.username.slice(0, 60) : undefined,
      instagram: data.instagram_business_account?.id,
      status: data.status,
      coexistence: data.is_on_biz_app,
    };
  }
  async businessPicture(a: Asset) {
    const data = await this.call(
      a.id + "/whatsapp_business_profile",
      z.object({
        data: z.array(z.object({ profile_picture_url: z.string().nullish() })),
      }),
      a.token,
      { fields: "profile_picture_url" },
    );
    return data.data[0]?.profile_picture_url ?? undefined;
  }
  async subscribed(a: Asset) {
    const apps = await this.call(a.parent + "/subscribed_apps", list, a.token, {
      limit: "100",
    });
    const matches = apps.data.some(
      (row: any) =>
        row?.id === this.config.appId ||
        row?.whatsapp_business_api_data?.id === this.config.appId,
    );
    if (matches) return true;
    if (
      apps.paging?.next ||
      apps.data.some(
        (row: any) => !row?.id && !row?.whatsapp_business_api_data?.id,
      )
    )
      return undefined;
    return false;
  }
  async avatar(url: string) {
    const { bytes, mimeType } = await downloadMeta(
      url,
      512 * 1024,
      this.config.transport ?? fetch,
    );
    if (
      !mimeType ||
      !["image/jpeg", "image/png", "image/webp"].includes(mimeType)
    )
      throw new Error("Formato de foto no disponible.");
    return { bytes, mimeType };
  }
  async messageAttachments(a: Asset, remoteId: string) {
    if (a.kind !== "pages" || !conversationId.safeParse(remoteId).success)
      throw new GraphError(100);
    const data = await this.call(
      encodeURIComponent(remoteId),
      z.object({ id: z.literal(remoteId), attachments: z.unknown() }),
      a.token,
      { fields: "id,attachments" },
    );
    return socialMedia(data.attachments);
  }
  async download(a: Asset, attachment: Attachment, limit: number) {
    if (attachment.size && attachment.size > limit)
      throw new MediaLimitError(limit, attachment.size);
    const cloud = a.kind === "whatsapp";
    let url = attachment.url,
      mime = attachment.mimeType;
    if (cloud && attachment.cloudId) {
      const id = graphId.parse(attachment.cloudId);
      const data = await this.call(
        id,
        z.object({
          url: z.string(),
          mime_type: z.string().optional(),
          file_size: z.number().optional(),
          id: z.literal(id).optional(),
        }),
        a.token,
        { phone_number_id: a.id },
      );
      if (data.file_size && data.file_size > limit)
        throw new MediaLimitError(limit, data.file_size);
      url = data.url;
      mime = safeMime(data.mime_type) ?? mime;
    }
    if (!url || (cloud && !attachment.cloudId))
      throw new Error("Ese archivo no está disponible en Meta.");
    const d = await downloadMeta(
      url,
      limit,
      this.config.transport ?? fetch,
      cloud ? a.token : undefined,
    );
    return {
      bytes: d.bytes,
      mimeType:
        d.mimeType && d.mimeType !== "application/octet-stream"
          ? d.mimeType
          : (mime ?? "application/octet-stream"),
      fileName: attachment.fileName,
    };
  }
  async upload(a: Asset, kind: Kind, m: ParsedMedia) {
    const form = new FormData(),
      file = new Blob([new Uint8Array(m.bytes)], { type: m.mimeType });
    if (a.kind === "whatsapp") {
      if (kind !== "whatsapp") throw new GraphError(100);
      form.set("messaging_product", "whatsapp");
      form.set("type", m.mimeType);
      form.set("file", file, m.fileName);
      return (
        await this.call(
          a.id + "/media",
          z.object({ id: graphId }),
          a.token,
          {},
          form,
        )
      ).id;
    }
    if (kind === "whatsapp" || (kind === "instagram" && !a.instagram))
      throw new GraphError(100);
    if (kind === "instagram") form.set("platform", "instagram");
    form.set(
      "message",
      JSON.stringify({
        attachment: {
          type: m.kind === "document" ? "file" : m.kind,
          payload: { is_reusable: false },
        },
      }),
    );
    form.set("filedata", file, m.fileName);
    return (
      await this.call(
        a.id + "/message_attachments",
        z.object({ attachment_id: msgId }),
        a.token,
        {},
        form,
      )
    ).attachment_id;
  }
  async replyMedia(
    a: Asset,
    peer: string,
    request: string,
    m: ParsedMedia,
    uploadId: string,
    caption: string,
  ) {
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
          type: m.kind,
          [m.kind]: {
            id: uploadId,
            ...(m.kind === "document" && { filename: m.fileName }),
            ...(caption && m.kind !== "audio" && { caption }),
          },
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
        message: {
          attachment: {
            type: m.kind === "document" ? "file" : m.kind,
            payload: { attachment_id: uploadId },
          },
        },
      },
    );
    return sent.message_id;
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
    const getPage = (attachments: boolean) =>
      this.call(
        conversation
          ? encodeURIComponent(conversation) + "/messages"
          : graphId.parse(a.id) + "/conversations",
        list,
        a.token,
        {
          ...(conversation
            ? {
                fields:
                  "id,created_time,from,to,message" +
                  (attachments ? ",attachments" : ""),
              }
            : { fields: "id,updated_time,participants", platform }),
          limit: "20",
          ...(after ? { after } : {}),
        },
      );
    let attachmentFields = true;
    const result = await getPage(true).catch((error) => {
      if (
        !conversation ||
        !(error instanceof GraphError) ||
        ![100, 10, 200].includes(error.code)
      )
        throw error;
      attachmentFields = false;
      return getPage(false);
    });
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
    return {
      data: result.data,
      next,
      incomplete: !attachmentFields || (more && !next),
    };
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
