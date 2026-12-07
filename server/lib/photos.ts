import { mkdir, readdir } from "node:fs/promises";
import { join } from "node:path";
import { BlockedError, type Budget, pausedUntil, pauseSource, UA } from "./http.ts";
import { gluePage, quintoandarDetail } from "./sources.ts";
import { getIndexed, loadConfig, loadTexts, photosDir, saveText } from "./storage.ts";
import type { Source } from "./types.ts";

export const MAX_PHOTOS = 10; // per listing
export const IMAGE_CAP = 100; // image downloads per call batch

/** Shared across one tool call / batch: image downloads are CDN hits, capped separately from the page budget. */
export class ImageBudget {
  used = 0;
  constructor(readonly limit = IMAGE_CAP) {}
}

/** `n` indexes spread across the gallery (first one always in): a façade-only first page tells little. */
export const spread = (len: number, n: number) =>
  len <= n ? [...Array(len).keys()] : [...new Set([...Array(n).keys()].map((i) => Math.round((i * (len - 1)) / (n - 1 || 1))))];

/** Gallery URLs: card (search) → texts.json (detail) → live page (1 request on `budget`, saved to texts.json). */
async function photoUrls(source: Source, id: string, budget: Budget): Promise<{ urls: string[]; live: boolean }> {
  const key = `${source}:${id}`;
  const [card, texts] = await Promise.all([getIndexed(key), loadTexts()]);
  const known = texts[key]?.photos ?? [];
  if (known.length > (card?.photos?.length ?? 0)) return { urls: known, live: false };
  if ((card?.photos?.length ?? 0) >= MAX_PHOTOS) return { urls: card!.photos!, live: false };
  if (source !== "quintoandar" && !card) throw new Error("não visto em nenhuma busca local ainda");
  const pause = await pausedUntil(source);
  if (pause) throw new Error(`${source} pausado até ${pause.until}`);
  if (source !== "quintoandar" && !(await loadConfig()).impersonate) throw new Error("impersonate=false em ~/.deco/imoveis/config.json");
  try {
    if (source === "quintoandar") {
      const d = await quintoandarDetail(id, budget, card?.mode ?? "buy");
      await saveText(key, { description: d.description, features: d.features, photos: d.photos });
      return { urls: d.photos, live: true };
    }
    const p = await gluePage(card!.url, budget);
    await saveText(key, { ...(p.description ? { description: p.description } : {}), photos: p.photos });
    return { urls: p.photos, live: true };
  } catch (e) {
    if (e instanceof BlockedError) await pauseSource(source, e.message);
    throw e;
  }
}

const ext = (type: string | null) => (type?.includes("webp") ? "webp" : type?.includes("png") ? "png" : "jpg");

/** Downloads ≤max photos into ~/.deco/imoveis/photos/<source>-<id>/ (cached forever: existing files are reused). */
export async function getPhotos(source: Source, id: string, max: number, budget: Budget, images: ImageBudget) {
  const dir = photosDir(source, id);
  await mkdir(dir, { recursive: true });
  const want = Math.min(Math.max(1, max), MAX_PHOTOS);
  const have = (await readdir(dir)).filter((f) => /\.(jpe?g|png|webp)$/.test(f)).sort();
  if (have.length >= want) return { dir, files: have.slice(0, want).map((f) => join(dir, f)), urls: [], downloaded: 0, live: false, errors: [] as string[] };
  const { urls, live } = await photoUrls(source, id, budget);
  const pick = spread(urls.length, want).map((i) => ({ i, url: urls[i] }));
  const errors: string[] = [];
  let downloaded = 0;
  for (const { i, url } of pick) {
    const name = String(i).padStart(2, "0");
    if (have.some((f) => f.startsWith(`${name}.`))) continue;
    if (images.used >= images.limit) { errors.push(`teto de ${images.limit} imagens por chamada`); break; }
    images.used++;
    try {
      const r = await fetch(url, { headers: { "User-Agent": UA, Accept: "image/jpeg,image/*" }, signal: AbortSignal.timeout(20_000) });
      if (!r.ok) { errors.push(`${name}: HTTP ${r.status}`); continue; } // no retry
      await Bun.write(join(dir, `${name}.${ext(r.headers.get("content-type"))}`), await r.arrayBuffer());
      downloaded++;
    } catch (e) {
      errors.push(`${name}: ${(e as Error).message}`);
    }
  }
  const files = (await readdir(dir)).filter((f) => /\.(jpe?g|png|webp)$/.test(f)).sort().map((f) => join(dir, f));
  return { dir, files, urls: pick.map((p) => p.url), downloaded, live, errors };
}
