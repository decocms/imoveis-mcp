import { createHash } from "node:crypto";
import { join } from "node:path";
import { dedupe, diff } from "./diff.ts";
import { BlockedError, type Budget, pausedUntil, pauseSource } from "./http.ts";
import { fetchUnit, matches, norm } from "./sources.ts";
import {
  CACHE_DIR,
  indexListings,
  loadConfig,
  loadInbox,
  readJson,
  saveInbox,
  saveSearch,
  writeJson,
} from "./storage.ts";
import {
  type InboxItem,
  type Listing,
  type Query,
  type RunSummary,
  type SavedSearch,
  SOURCE_LABEL,
  type SourceStatus,
} from "./types.ts";

export const MAX_NEIGHBORHOODS = 4;
const OK_TTL_MS = 6 * 3600_000; // identical query → served from cache
const FAIL_TTL_MS = 30 * 60_000; // negative cache: a failing unit is not retried for 30 min

type CacheEntry = { at: string; ok: boolean; listings: Listing[]; error?: string };

function cachePath(source: string, q: Query, nb: string) {
  // house and any fetch the same thing (no type filter upstream) → share one entry;
  // apartment keeps the old key so existing caches stay valid
  const typed = (q.propertyType ?? "apartment") === "apartment" ? [] : ["any"];
  const k = JSON.stringify([source, q.mode, norm(q.city), q.state, norm(nb), q.maxPrice, q.minBedrooms, q.minArea, ...typed]);
  return join(CACHE_DIR, `${createHash("sha256").update(k).digest("hex").slice(0, 16)}.json`);
}

export interface QueryResult {
  listings: Listing[];
  sources: SourceStatus[];
  okUnits: Set<string>;
  failures: string[]; // "ZAP falhou: …" — never rendered as "0 novos"
}

/** ≤1 page per source per neighborhood, no retry. Budget is shared across the whole run. */
export async function runQuery(q: Query, budget: Budget): Promise<QueryResult> {
  const cfg = await loadConfig();
  const nbs = q.neighborhoods.slice(0, MAX_NEIGHBORHOODS);
  const all: Listing[] = [];
  const okUnits = new Set<string>();
  const statuses: SourceStatus[] = [];

  for (const source of q.sources) {
    const st: SourceStatus = { source, status: "ok", count: 0, requests: 0, cached: 0, errors: [] };
    statuses.push(st);
    if (source !== "quintoandar" && !cfg.impersonate) {
      st.status = "disabled";
      st.errors.push("impersonate=false em ~/.deco/imoveis/config.json");
      continue;
    }
    const pause = await pausedUntil(source);
    if (pause) {
      st.status = "paused";
      st.errors.push(`pausado até ${pause.until} (${pause.reason})`);
      continue;
    }
    let okCount = 0;
    for (const nb of nbs) {
      const path = cachePath(source, q, nb);
      const hit = await readJson<CacheEntry | null>(path, null);
      const age = hit ? Date.now() - Date.parse(hit.at) : Infinity;
      let entry: CacheEntry;
      if (hit && age < (hit.ok ? OK_TTL_MS : FAIL_TTL_MS)) {
        st.cached++;
        entry = hit;
      } else {
        const before = budget.used;
        try {
          const listings = await fetchUnit(source, q, nb, budget);
          entry = { at: new Date().toISOString(), ok: true, listings };
          await indexListings(listings);
        } catch (e) {
          const msg = (e as Error).message;
          entry = { at: new Date().toISOString(), ok: false, listings: [], error: msg };
          if (e instanceof BlockedError) {
            await pauseSource(source, msg);
            st.errors.push(`${nb}: ${msg} — fonte pausada por 24h`);
            st.requests += budget.used - before;
            break; // blocked: don't touch the source again this run
          }
        }
        st.requests += budget.used - before;
        // budget exhaustion is not the upstream's fault: don't negative-cache it
        if (entry.ok || !entry.error?.includes("orçamento")) await writeJson(path, entry);
      }
      if (entry.ok) {
        okCount++;
        okUnits.add(`${source}|${norm(nb)}`);
        const kept = entry.listings.filter((l) => matches(l, q));
        st.count += kept.length;
        all.push(...kept);
      } else st.errors.push(`${nb}: ${entry.error}${entry === hit ? " (cache de falha)" : ""}`);
    }
    if (st.status === "ok" && okCount < nbs.length) st.status = okCount ? "partial" : "failed";
  }

  const failures = statuses
    .filter((s) => s.status !== "ok")
    .map((s) => `${SOURCE_LABEL[s.source]} ${s.status === "partial" ? "falhou em parte" : s.status === "paused" ? "pausado" : s.status === "disabled" ? "desligado" : "falhou"}: ${s.errors.join("; ")}`);
  // QuintoAndar first so it wins dedupe (its total includes all fees).
  const order = { quintoandar: 0, zap: 1, vivareal: 2 };
  all.sort((a, b) => order[a.source] - order[b.source]);
  const cost = (l: Listing) => (q.mode === "rent" ? l.totalMonthly : l.price) ?? Infinity;
  const listings = dedupe(all).sort((a, b) => cost(a) - cost(b));
  return { listings, sources: statuses, okUnits, failures };
}

const HISTORY_CAP = 30;

/** Runs saved searches sequentially on one shared budget; diffs, updates inbox + history. */
export async function runSaved(searches: SavedSearch[], budget: Budget) {
  const out: (RunSummary & { id: string; name: string; newListings: Listing[]; drops: { listing: Listing; from: number }[] })[] = [];
  for (const s of searches) {
    const now = new Date().toISOString();
    const before = budget.used;
    const r = await runQuery(s.query, budget);
    const d = diff(s.seen, r.listings, r.okUnits, now);
    const summary: RunSummary = {
      at: now,
      requests: budget.used - before,
      listings: r.listings.length,
      new: d.fresh.length,
      priceDrops: d.drops.length,
      gone: d.gone.length,
      failed: r.failures,
    };
    s.seen = d.seen;
    s.lastRunAt = now;
    s.history = [summary, ...s.history].slice(0, HISTORY_CAP);
    await saveSearch(s);
    const inbox = await loadInbox();
    const base = { at: now, searchId: s.id, searchName: s.name };
    const items: InboxItem[] = [
      ...d.fresh.map((listing) => ({ ...base, kind: "new" as const, listing })),
      ...d.drops.map(({ listing, from }) => ({ ...base, kind: "price_drop" as const, from, listing })),
    ];
    if (items.length) await saveInbox([...inbox, ...items]);
    out.push({ ...summary, id: s.id, name: s.name, newListings: d.fresh, drops: d.drops });
  }
  return out;
}

/** One line per search. A failed source is always spelled out, never shown as "0 novos". */
export function summarize(runs: Awaited<ReturnType<typeof runSaved>>): string {
  return runs
    .map((r) => {
      const head = `${r.name}: ${r.new} novos, ${r.priceDrops} baixas de preço, ${r.gone} sumiram (${r.listings} anúncios, ${r.requests} requests)`;
      return r.failed.length ? `${head}\n  FALHA: ${r.failed.join("\n  FALHA: ")}` : head;
    })
    .join("\n");
}
