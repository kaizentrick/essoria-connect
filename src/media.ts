import { z } from "zod";
import type { Locale } from "./locale.js";

export const mediaKind = z.enum(["image", "audio", "video", "document"]);
export type MediaKind = z.infer<typeof mediaKind>;
export const mediaFields = {
  kind: mediaKind,
  base64: z
    .string()
    .min(4)
    .max(36 * 1024 * 1024),
  mimeType: z
    .string()
    .min(3)
    .max(100)
    .regex(/^[\w.+-]+\/[\w.+-]+$/),
  fileName: z.string().max(150).optional(),
};
export const mediaShape = z.strictObject(mediaFields);
export type Upload = z.infer<typeof mediaShape>;
export type Attachment = {
  kind: MediaKind;
  mimeType?: string;
  fileName?: string;
  size?: number;
  // Provider handles only live in authenticated, encrypted storage.
  cloudId?: string;
  url?: string;
};
export function cleanName(name: unknown) {
  return typeof name === "string"
    ? name
        .replaceAll("\\", "/")
        .split("/")
        .pop()
        ?.replace(/[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/g, "")
        .trim()
        .slice(0, 150) || undefined
    : undefined;
}
export function safeMime(mime: unknown) {
  const s =
    typeof mime === "string" ? mime.split(";")[0]?.trim().toLowerCase() : "";
  return s &&
    /^[\w.+-]+\/[\w.+-]+$/.test(s) &&
    s.length <= 100 &&
    !["image/svg+xml", "text/html", "application/xhtml+xml"].includes(s)
    ? s
    : undefined;
}
export class MediaLimitError extends Error {
  constructor(
    readonly limitBytes: number,
    readonly bytes?: number,
  ) {
    super(
      "El archivo supera el límite de " +
        (limitBytes % 1048576 === 0
          ? limitBytes / 1048576 + " MiB"
          : limitBytes + " bytes") +
        ". Prueba con un archivo más pequeño.",
    );
  }
  describe() {
    return {
      code: "MEDIA_TOO_LARGE",
      message: this.message,
      limitBytes: this.limitBytes,
      bytes: this.bytes,
    };
  }
}
export function parseUpload(m: Upload, limit: number) {
  if (m.base64?.length > Math.ceil(limit / 3) * 4)
    throw new MediaLimitError(limit);
  if (
    !m.base64 ||
    m.base64.length % 4 !== 0 ||
    // Reject a malformed prefix before allocating a large file.
    !/^[A-Za-z0-9+/]+={0,2}$/.test(m.base64.slice(0, 1024)) ||
    // Node also accepts URL-safe symbols and truncates UTF-16 to low bytes.
    /[-_\u0100-\uffff]/.test(m.base64)
  )
    throw new Error("Media base64 is invalid.");
  const bytes = Buffer.from(m.base64, "base64");
  // Any character skipped by the decoder or early padding shortens the result.
  const padding = m.base64.endsWith("==") ? 2 : m.base64.endsWith("=") ? 1 : 0;
  if (bytes.length !== (m.base64.length / 4) * 3 - padding)
    throw new Error("Media base64 is invalid.");
  if (bytes.length > limit) throw new MediaLimitError(limit, bytes.length);
  // Alphabet, length and placement of padding were validated above. Only
  // the last quartet can contain noncanonical padding bits.
  const lastBlock = (m.base64.length / 4 - 1) * 3;
  if (
    !bytes.length ||
    bytes.toString("base64", lastBlock) !== m.base64.slice(-4)
  )
    throw new Error("Media is not canonical base64.");
  const mimeType = safeMime(m.mimeType);
  if (
    !mediaKind.safeParse(m.kind).success ||
    !mimeType ||
    (m.kind !== "document" && !mimeType.startsWith(m.kind + "/"))
  )
    throw new Error("El tipo MIME no corresponde al archivo.");
  const ext = (
    {
      "image/jpeg": "jpg",
      "application/pdf": "pdf",
      "video/mp4": "mp4",
      "audio/mpeg": "mp3",
      "audio/ogg": "ogg",
      "image/png": "png",
    } as Record<string, string>
  )[mimeType];
  return {
    kind: m.kind,
    mimeType,
    fileName: cleanName(m.fileName) ?? "attachment" + (ext ? "." + ext : ""),
    bytes,
  };
}
export type ParsedMedia = ReturnType<typeof parseUpload>;
export function summarizeAttachment({
  kind,
  mimeType,
  fileName,
  size,
}: Attachment) {
  return {
    kind,
    ...(mimeType && { mimeType }),
    ...(fileName && { fileName }),
    ...(size && { bytes: size }),
  };
}
export const mediaLabel = (k: MediaKind, lang: Locale = "es") =>
  ({
    image: lang === "en" ? "Photo" : "Foto",
    audio: "Audio",
    video: "Video",
    document: lang === "en" ? "File" : "Archivo",
  })[k];
export const mediaResult = (
  m: { bytes: Buffer; mimeType: string; fileName?: string | null },
  kind: MediaKind,
) => {
  const mime = safeMime(m.mimeType) ?? "application/octet-stream";
  return {
    __blob: m.bytes.toString("base64"),
    kind:
      (kind === "audio" || kind === "image") && mime.startsWith(kind + "/")
        ? kind
        : "resource",
    mediaType: kind,
    mimeType: mime,
    fileName: cleanName(m.fileName) ?? null,
    bytes: m.bytes.length,
  };
};

// Never follow redirects, accept caller-supplied URLs or send a token to a
// social CDN. WhatsApp's bearer goes exclusively to its Graph-issued host.
export function metaUrl(raw: unknown, cloud = false) {
  if (typeof raw !== "string" || raw.length > 8192) return;
  try {
    const url = new URL(raw);
    if (
      url.protocol !== "https:" ||
      url.port ||
      url.username ||
      url.password ||
      url.hash
    )
      return;
    if (
      cloud
        ? url.hostname !== "lookaside.fbsbx.com"
        : !/(^|\.)(fbcdn\.net|cdninstagram\.com|fbsbx\.com)$/.test(url.hostname)
    )
      return;
    return url;
  } catch {
    return;
  }
}
export async function downloadMeta(
  raw: string,
  limit: number,
  transport: typeof fetch,
  token?: string,
) {
  const url = metaUrl(raw, !!token);
  if (!url) throw new Error("Este archivo no tiene un enlace de Meta válido.");
  const tooLarge = () => new MediaLimitError(limit);
  let response;
  try {
    response = await transport(url, {
      method: "GET",
      headers: token ? { Authorization: "Bearer " + token } : {},
      redirect: "error",
      signal: AbortSignal.timeout(20000),
    });
  } catch {
    throw new Error("No se pudo descargar el archivo de Meta.");
  }
  if (!response.ok || !response.body || response.redirected) {
    await response.body?.cancel().catch(() => {});
    throw new Error("El archivo venció o ya no está disponible en Meta.");
  }
  const header = Number(response.headers.get("content-length"));
  if (header > limit) {
    await response.body.cancel().catch(() => {});
    throw new MediaLimitError(
      limit,
      Number.isSafeInteger(header) ? header : undefined,
    );
  }
  const chunks: Buffer[] = [];
  let total = 0;
  const reader = response.body.getReader();
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > limit) {
        await reader.cancel().catch(() => {});
        throw tooLarge();
      }
      chunks.push(Buffer.from(value));
    }
  } catch {
    throw total > limit
      ? tooLarge()
      : new Error("No se completó la descarga del archivo.");
  } finally {
    reader.releaseLock();
  }
  if (!total) throw new Error("Meta no devolvió datos para este archivo.");
  return {
    bytes: Buffer.concat(chunks, total),
    mimeType: safeMime(response.headers.get("content-type")),
  };
}
export function socialMedia(value: any): Attachment[] {
  const list = Array.isArray(value) ? value : value?.data;
  if (!Array.isArray(list)) return [];
  return list.slice(0, 10).flatMap((a: any): Attachment[] => {
    const raw =
      a?.payload?.url ??
      a?.image_data?.url ??
      a?.video_data?.url ??
      a?.audio_data?.url ??
      a?.file_url ??
      a?.url;
    const url = metaUrl(raw);
    if (!url) return [];
    const mimeType = safeMime(a?.mime_type ?? a?.payload?.mime_type);
    const rawType =
      a?.type ??
      (a?.image_data
        ? "image"
        : a?.video_data
          ? "video"
          : a?.audio_data
            ? "audio"
            : (mimeType?.split("/")[0] ?? "file"));
    const parsed = mediaKind.safeParse(
      rawType === "file" || rawType === "application" ? "document" : rawType,
    );
    if (!parsed.success) return [];
    return [
      {
        kind: parsed.data,
        mimeType,
        fileName: cleanName(a?.name ?? a?.payload?.name),
        size: Number.isSafeInteger(a?.size) && a.size > 0 ? a.size : undefined,
        url: url.toString(),
      },
    ];
  });
}
export function cloudMedia(msg: any): Attachment[] {
  const type = mediaKind.safeParse(msg?.type);
  if (!type.success) return [];
  const data = msg[type.data];
  if (
    typeof data?.id !== "string" ||
    !/^\d{3,26}$/.test(data.id) ||
    data.view_once === true
  )
    return [];
  return [
    {
      kind: type.data,
      mimeType: safeMime(data.mime_type),
      fileName: cleanName(data.filename),
      cloudId: data.id,
    },
  ];
}

export function oneMedia(input: Partial<Upload> & { source?: unknown }) {
  return input.source !== undefined
    ? input.kind === undefined &&
        input.mimeType === undefined &&
        input.base64 === undefined &&
        input.fileName === undefined
    : !!(input.kind && input.base64 && input.mimeType);
}
