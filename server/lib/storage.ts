import { mkdir, readdir, unlink } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import type { InboxItem, Listing, SavedSearch } from "./types.ts";

// IMOVEIS_HOME lets tests use a scratch dir.
export const STATE_DIR =
  process.env.IMOVEIS_HOME || join(homedir(), ".deco", "imoveis");
const SEARCHES_DIR = join(STATE_DIR, "searches");
export const CACHE_DIR = join(STATE_DIR, "cache");

export async function readJson<T>(path: string, fallback: T): Promise<T> {
  const f = Bun.file(path);
  if (!(await f.exists())) return fallback;
  try {
    return (await f.json()) as T;
  } catch {
    return fallback;
  }
}

export async function writeJson(path: string, data: unknown): Promise<void> {
  await mkdir(join(path, ".."), { recursive: true });
  await Bun.write(path, JSON.stringify(data, null, 2));
}

export interface Config {
  /** ZAP/VivaReal need a Chrome TLS fingerprint (curl_cffi sidecar). Off by default: opt in (see README). */
  impersonate: boolean;
}
export async function loadConfig(): Promise<Config> {
  const c = await readJson<Partial<Config>>(join(STATE_DIR, "config.json"), {});
  return { impersonate: c.impersonate ?? false };
}

// --- saved searches ---
/** Saved-search ids are `crypto.randomUUID().slice(0, 8)`: 8 lowercase hex chars, nothing else. */
export const SEARCH_ID_RE = /^[0-9a-f]{8}$/;
/** Portal listing ids (numeric or short slugs): safe to embed in a path segment or URL path. */
export const LISTING_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const searchPath = (id: string) => {
  if (!SEARCH_ID_RE.test(id)) throw new Error("id de busca inválido");
  return join(SEARCHES_DIR, `${id}.json`);
};
export const saveSearch = async (s: SavedSearch) => writeJson(searchPath(s.id), s);
export const loadSearch = async (id: string) =>
  SEARCH_ID_RE.test(id) ? readJson<SavedSearch | null>(searchPath(id), null) : null;
export async function listSearches(): Promise<SavedSearch[]> {
  await mkdir(SEARCHES_DIR, { recursive: true });
  const files = (await readdir(SEARCHES_DIR)).filter((f) => f.endsWith(".json"));
  const all = await Promise.all(
    files.map((f) => readJson<SavedSearch | null>(join(SEARCHES_DIR, f), null)),
  );
  return all.filter((s): s is SavedSearch => !!s);
}
export async function deleteSearch(id: string): Promise<boolean> {
  if (!SEARCH_ID_RE.test(id)) return false;
  try {
    await unlink(searchPath(id));
    return true;
  } catch {
    return false;
  }
}

// --- inbox ---
const INBOX = join(STATE_DIR, "inbox.json");
export const loadInbox = () => readJson<InboxItem[]>(INBOX, []);
export const saveInbox = (items: InboxItem[]) => writeJson(INBOX, items);

// --- listing index (last card seen per source:id, for get_listing) ---
// ponytail: grows unbounded; prune by date if it ever gets big.
const INDEX = join(STATE_DIR, "listings.json");
export async function indexListings(cards: Listing[]): Promise<void> {
  if (!cards.length) return;
  const idx = await readJson<Record<string, Listing>>(INDEX, {});
  for (const c of cards) idx[`${c.source}:${c.id}`] = c;
  await writeJson(INDEX, idx);
}
export async function getIndexed(key: string): Promise<Listing | undefined> {
  return (await readJson<Record<string, Listing>>(INDEX, {}))[key];
}

// --- listing text (detail pages, fetched only for candidates) and the user's ratings ---
export type ListingText = { at: string; description?: string; features?: string[]; photos?: string[] };
const TEXTS = join(STATE_DIR, "texts.json");
export const loadTexts = () => readJson<Record<string, ListingText>>(TEXTS, {});
export async function saveText(key: string, t: Omit<ListingText, "at">): Promise<void> {
  const all = await loadTexts();
  all[key] = { ...all[key], ...t, at: new Date().toISOString() };
  await writeJson(TEXTS, all);
}

export type Rating = { score: number; notes?: string; at: string };
const RATINGS = join(STATE_DIR, "ratings.json");
export const loadRatings = () => readJson<Record<string, Rating>>(RATINGS, {});
export async function saveRating(key: string, score: number, notes?: string): Promise<void> {
  const all = await loadRatings();
  all[key] = { score, notes, at: new Date().toISOString() };
  await writeJson(RATINGS, all);
}

// --- visual assessment from the listing photos (RATE_PHOTOS), each axis 1–5 ---
export type Visual = { condition: number; outdoor: number; light: number; layout: number; notes?: string; at: string };
const VISUAL = join(STATE_DIR, "visual.json");
export const loadVisual = () => readJson<Record<string, Visual>>(VISUAL, {});
export async function saveVisual(key: string, v: Omit<Visual, "at">): Promise<void> {
  const all = await loadVisual();
  all[key] = { ...v, at: new Date().toISOString() };
  await writeJson(VISUAL, all);
}
export const photosDir = (source: string, id: string) => {
  if (!LISTING_ID_RE.test(id) || !LISTING_ID_RE.test(source)) throw new Error("id de anúncio inválido");
  return join(STATE_DIR, "photos", `${source}-${id}`);
};
