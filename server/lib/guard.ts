// The MCP endpoint is for local clients only (Claude Code etc.). Browsers always send `Origin` on
// cross-origin requests, and a DNS-rebinding page arrives with its own hostname in `Host`; refuse both.
const LOCAL_HOST = /^(localhost|127\.0\.0\.1|\[::1\])(:\d{1,5})?$/i;

export function isLocalRequest(req: Request): boolean {
  if (req.headers.has("origin")) return false;
  const host = req.headers.get("host");
  return host != null && LOCAL_HOST.test(host);
}

export const forbidden = () => new Response("forbidden", { status: 403 });
