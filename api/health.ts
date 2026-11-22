/**
 * 動作確認用のエンドポイント（GET /api/health）。
 * 環境変数や外部サービスには触れず、秘密情報も返さない。
 */
export function GET(): Response {
  return Response.json(
    { ok: true, service: "case5-multichannel-notification" },
    { headers: { "cache-control": "no-store" } },
  );
}
