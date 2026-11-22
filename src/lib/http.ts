/** Webhook で共通の HTTP 処理 */

/** 受け付ける本文の上限（バイト）。LINE・Pub/Sub の通常の通知は数KB程度 */
export const MAX_BODY_BYTES = 1_000_000;

export function jsonResponse(status: number, body: unknown, headers: Readonly<Record<string, string>> = {}): Response {
  return Response.json(body, { status, headers: { "cache-control": "no-store", ...headers } });
}

export function emptyResponse(status: number): Response {
  return new Response(null, { status, headers: { "cache-control": "no-store" } });
}

export function methodNotAllowed(allow: string): Response {
  return jsonResponse(405, { ok: false, error: "method_not_allowed" }, { allow });
}

export type RawBody = { readonly ok: true; readonly bytes: Buffer; readonly text: string };
export type RawBodyError = { readonly ok: false; readonly response: Response };

/**
 * 本文を生のバイト列として読む（署名の検証には、受け取ったバイト列そのものが必要）。
 * 上限を超える場合は 413 を返す。
 */
export async function readRawBody(request: Request, maxBytes = MAX_BODY_BYTES): Promise<RawBody | RawBodyError> {
  const declared = Number(request.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > maxBytes) {
    return { ok: false, response: jsonResponse(413, { ok: false, error: "payload_too_large" }) };
  }
  const bytes = Buffer.from(await request.arrayBuffer());
  if (bytes.length > maxBytes) {
    return { ok: false, response: jsonResponse(413, { ok: false, error: "payload_too_large" }) };
  }
  return { ok: true, bytes, text: bytes.toString("utf8") };
}

/** JSON として読めなければ undefined */
export function parseJson(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}
