import { join } from "node:path";
import { readJson, STATE_DIR, writeJson } from "./storage.ts";
import type { Source } from "./types.ts";

// Generic desktop Chrome. Nothing personal goes into requests.
export const UA =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

export const GLOBAL_REQUEST_CAP = 30; // per run
const HOST_SPACING_MS = 2500;
export const PAUSE_MS = 24 * 3600_000; // after 403/captcha
const SIDECAR = join(import.meta.dir, "..", "..", "scripts", "impersonate.py");

/** One budget per run (tool call or CLI run). No retries anywhere. */
export class Budget {
  used = 0;
  constructor(readonly limit = GLOBAL_REQUEST_CAP) {}
  take(): boolean {
    if (this.used >= this.limit) return false;
    this.used++;
    return true;
  }
}

/** Thrown when the portal blocks us; the source gets paused for 24h. */
export class BlockedError extends Error {}

const lastHit = new Map<string, number>();
async function spaceHost(url: string) {
  const host = new URL(url).host;
  const wait = (lastHit.get(host) ?? 0) + HOST_SPACING_MS - Date.now();
  if (wait > 0) await Bun.sleep(wait);
  lastHit.set(host, Date.now());
}

export interface Req {
  method?: "GET" | "POST";
  url: string;
  headers?: Record<string, string>;
  body?: string;
  impersonate?: boolean;
}

/** Single request, no retry. Throws BlockedError on 403/captcha, Error on anything else non-2xx. */
export async function request(req: Req, budget: Budget): Promise<string> {
  if (!budget.take()) throw new Error("orçamento de requests da rodada esgotado");
  await spaceHost(req.url);
  const headers = {
    "User-Agent": UA,
    "Accept-Language": "pt-BR,pt;q=0.9",
    ...req.headers,
  };
  let status: number;
  let body: string;
  if (req.impersonate) {
    const proc = Bun.spawn(["uv", "run", "-q", "--script", SIDECAR], {
      stdin: new TextEncoder().encode(JSON.stringify({ ...req, headers })),
      stdout: "pipe",
      stderr: "pipe",
    });
    const out = await new Response(proc.stdout).text();
    await proc.exited;
    if (!out) {
      const err = await new Response(proc.stderr).text();
      throw new Error(`sidecar curl_cffi falhou: ${err.slice(0, 200)}`);
    }
    ({ status, body } = JSON.parse(out) as { status: number; body: string });
    if (status === 0) throw new Error(`rede: ${body.slice(0, 200)}`);
  } else {
    const r = await fetch(req.url, {
      method: req.method ?? "GET",
      headers,
      body: req.body,
      signal: AbortSignal.timeout(30_000),
    });
    status = r.status;
    body = await r.text();
  }
  const captcha =
    /attention required|just a moment|captcha|cf-chl/i.test(body.slice(0, 3000)) &&
    !body.trimStart().startsWith("{");
  if (status === 403 || status === 429 || captcha)
    throw new BlockedError(`HTTP ${status}${captcha ? " (captcha/Cloudflare)" : ""}`);
  if (status < 200 || status >= 300)
    throw new Error(`HTTP ${status}: ${body.slice(0, 160)}`);
  return body;
}

// --- per-source pause (negative cache for blocks) ---
const PAUSES = join(STATE_DIR, "pauses.json");
type Pauses = Partial<Record<Source, { until: string; reason: string }>>;
export async function pausedUntil(s: Source) {
  const p = (await readJson<Pauses>(PAUSES, {}))[s];
  return p && Date.parse(p.until) > Date.now() ? p : undefined;
}
export async function pauseSource(s: Source, reason: string) {
  const all = await readJson<Pauses>(PAUSES, {});
  all[s] = { until: new Date(Date.now() + PAUSE_MS).toISOString(), reason };
  await writeJson(PAUSES, all);
}
