import { norm } from "./sources.ts";
import type { Listing, SeenEntry, Source } from "./types.ts";

export const keyOf = (l: { source: Source; id: string }) => `${l.source}:${l.id}`;
const keysOf = (l: Listing) => [keyOf(l), ...(l.alsoOn ?? []).map(keyOf)];

/** Same apartment on several portals: same neighborhood + bedrooms, area ±2 m², total (buy: price) ±5%.
 *  Input order wins (callers pass QuintoAndar, ZAP, VivaReal). ponytail: O(n²), fine below ~1k cards. */
export function dedupe(cards: Listing[]): Listing[] {
  const out: Listing[] = [];
  for (const c of cards) {
    const twin = out.find(
      (o) =>
        (o.source === c.source && o.id === c.id) ||
        (o.source !== c.source &&
          norm(o.neighborhood) === norm(c.neighborhood) &&
          o.bedrooms === c.bedrooms &&
          o.area != null && c.area != null && Math.abs(o.area - c.area) <= 2 &&
          close(cost(o), cost(c))),
    );
    if (!twin) out.push({ ...c, alsoOn: [] });
    else if (!(twin.source === c.source && twin.id === c.id))
      twin.alsoOn!.push({ source: c.source, id: c.id, url: c.url });
  }
  return out.map((c) => (c.alsoOn?.length ? c : { ...c, alsoOn: undefined }));
}
// buy: compare the sale price — totalMonthly there is only condo+IPTU, which portals report differently
const cost = (l: Listing) => (l.mode === "buy" ? l.price : (l.totalMonthly ?? l.price));
const close = (a?: number, b?: number) =>
  a != null && b != null && Math.abs(a - b) <= 0.05 * Math.max(a, b);

export interface Diff {
  fresh: Listing[];
  drops: { listing: Listing; from: number }[];
  gone: string[];
  seen: Record<string, SeenEntry>;
}

/** okUnits: "source|neighborhood" pairs that answered this run. Listings from units that
 *  failed are never marked gone — "upstream failed" is not "it disappeared". */
export function diff(
  prev: Record<string, SeenEntry>,
  cards: Listing[],
  okUnits: Set<string>,
  now: string,
): Diff {
  const seen: Record<string, SeenEntry> = structuredClone(prev);
  const fresh: Listing[] = [];
  const drops: Diff["drops"] = [];
  const present = new Set<string>();
  for (const c of cards) {
    const keys = keysOf(c);
    keys.forEach((k) => present.add(k));
    const known = keys.find((k) => seen[k]);
    const cost = c.totalMonthly ?? c.price;
    if (!known) fresh.push(c);
    else {
      const was = seen[known].total ?? seen[known].price;
      if (cost != null && was != null && cost < was) drops.push({ listing: c, from: was });
    }
    for (const k of keys)
      seen[k] = {
        firstSeen: seen[k]?.firstSeen ?? now,
        lastSeen: now,
        total: c.totalMonthly,
        price: c.price,
      };
  }
  const gone: string[] = [];
  for (const [k, e] of Object.entries(seen)) {
    if (present.has(k) || e.gone || !e.unit) continue;
    if (okUnits.has(e.unit)) {
      e.gone = now;
      gone.push(k);
    }
  }
  // record which unit each card came from (needed for the gone check next time)
  for (const c of cards)
    for (const l of [c, ...(c.alsoOn ?? [])]) seen[keyOf(l)].unit = `${l.source}|${norm(c.unit)}`;
  return { fresh, drops, gone, seen };
}
