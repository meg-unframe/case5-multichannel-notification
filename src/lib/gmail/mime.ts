import type { GmailHeader, GmailMessage, GmailPart } from "./types.js";

/**
 * Gmail API のメッセージ（format=full）から、件名・送信元・本文・受信時刻を取り出す。
 *
 * - 本文は text/plain を優先し、なければ text/html からタグを取り除く。添付ファイルは使わない
 * - 本文データは base64url。文字コードは Content-Type の charset で解読し、
 *   解読に失敗した（置換文字が出た）場合は UTF-8 として読めるか試す
 */

export type ExtractedMail = {
  readonly subject: string | null;
  readonly fromAddress: string | null;
  readonly body: string;
  readonly receivedAt: Date;
};

export function getHeader(headers: readonly GmailHeader[] | undefined, name: string): string | null {
  const lower = name.toLowerCase();
  const found = headers?.find((h) => h.name.toLowerCase() === lower);
  return found ? found.value : null;
}

/** "山田 太郎 <taro@example.com>" や "taro@example.com" からメールアドレスだけを取り出す */
export function parseFromAddress(from: string | null): string | null {
  if (!from) return null;
  const angle = /<([^<>\s@]+@[^<>\s@]+)>/.exec(from);
  const address = angle?.[1] ?? /([^\s<>"@]+@[^\s<>"@]+)/.exec(from)?.[1];
  return address ? address.toLowerCase() : null;
}

function charsetOf(part: GmailPart): string {
  const contentType = getHeader(part.headers, "content-type") ?? "";
  const match = /charset\s*=\s*"?([^";\s]+)"?/i.exec(contentType);
  return match?.[1]?.toLowerCase() ?? "utf-8";
}

export function decodeBody(data: string, charset: string): string {
  const bytes = Buffer.from(data, "base64url");
  let decoded: string;
  try {
    decoded = new TextDecoder(charset).decode(bytes);
  } catch {
    // 対応していない文字コード名
    decoded = new TextDecoder("utf-8").decode(bytes);
  }
  if (decoded.includes("�") && charset !== "utf-8") {
    try {
      return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    } catch {
      // UTF-8 としても読めなければ、最初の結果を使う
    }
  }
  return decoded;
}

const ENTITIES: Readonly<Record<string, string>> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };

export function htmlToText(html: string): string {
  return html
    .replace(/<(script|style|head)\b[\s\S]*?<\/\1\s*>/gi, "")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|li|tr|h[1-6])\s*>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&(#\d+|#x[0-9a-f]+|[a-z]+);/gi, (entity, code: string) => {
      if (code.startsWith("#x") || code.startsWith("#X")) return String.fromCodePoint(parseInt(code.slice(2), 16));
      if (code.startsWith("#")) return String.fromCodePoint(parseInt(code.slice(1), 10));
      return ENTITIES[code.toLowerCase()] ?? entity;
    });
}

function normalizeText(text: string): string {
  return text
    .replace(/\r\n?/g, "\n")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function isAttachment(part: GmailPart): boolean {
  if (part.filename) return true;
  return /^\s*attachment/i.test(getHeader(part.headers, "content-disposition") ?? "");
}

/** 指定した MIME タイプの最初のパート（添付ファイルを除く、深さ優先） */
function findPart(part: GmailPart | undefined, mimeType: string): GmailPart | null {
  if (!part) return null;
  if (part.mimeType?.toLowerCase() === mimeType && !isAttachment(part) && part.body?.data) return part;
  for (const child of part.parts ?? []) {
    const found = findPart(child, mimeType);
    if (found) return found;
  }
  return null;
}

export function extractBody(payload: GmailPart | undefined): string {
  const plain = findPart(payload, "text/plain");
  if (plain?.body?.data) return normalizeText(decodeBody(plain.body.data, charsetOf(plain)));
  const html = findPart(payload, "text/html");
  if (html?.body?.data) return normalizeText(htmlToText(decodeBody(html.body.data, charsetOf(html))));
  return "";
}

export function extractMail(message: GmailMessage, now: () => Date = () => new Date()): ExtractedMail {
  const headers = message.payload?.headers;
  const subject = getHeader(headers, "subject")?.trim() || null;
  const internal = message.internalDate ? new Date(Number(message.internalDate)) : null;
  return {
    subject,
    fromAddress: parseFromAddress(getHeader(headers, "from")),
    body: extractBody(message.payload),
    receivedAt: internal && !Number.isNaN(internal.getTime()) ? internal : now(),
  };
}
