import { createTool } from "@decocms/runtime/tools";
import { z } from "zod";
import { BlockedError, Budget, pausedUntil, pauseSource } from "../lib/http.ts";
import { MAX_NEIGHBORHOODS, runQuery } from "../lib/search.ts";
import { loadProfile, scoreListing } from "../lib/score.ts";
import { getPhotos, ImageBudget, MAX_PHOTOS } from "../lib/photos.ts";
import { gluePage, quintoandarDetail } from "../lib/sources.ts";
import { getIndexed, LISTING_ID_RE, loadConfig, loadRatings, loadTexts, loadVisual, saveRating, saveText, saveVisual } from "../lib/storage.ts";
import { SOURCES } from "../lib/types.ts";

export const querySchema = z.object({
  city: z.string().default("São Paulo"),
  state: z.string().length(2).default("SP").describe("UF, e.g. SP, RJ"),
  neighborhoods: z
    .array(z.string())
    .min(1)
    .max(MAX_NEIGHBORHOODS)
    .describe('Bairros, ex. ["Pinheiros", "Vila Madalena"] (máx. 4)'),
  mode: z.enum(["rent", "buy"]).default("rent"),
  maxPrice: z
    .number()
    .optional()
    .describe("rent: custo mensal total máximo (aluguel+condomínio+IPTU); buy: preço máximo"),
  minBedrooms: z.number().int().optional(),
  minArea: z.number().optional().describe("m² úteis mínimos"),
  pets: z.boolean().optional().describe("Só anúncios que dizem aceitar pets"),
  propertyType: z
    .enum(["apartment", "house", "any"])
    .default("apartment")
    .describe("house = casa, casa de vila, sobrado, casa de condomínio (cobertura é apartamento)"),
  sources: z.array(z.enum(SOURCES as [string, ...string[]])).default([...SOURCES]),
});

export const SEARCH_LISTINGS = createTool({
  id: "search_listings",
  description:
    "Busca imóveis — apartamentos por padrão, casas com propertyType=house (aluguel ou compra) no QuintoAndar, ZAP e VivaReal. Lê 1 página por fonte por bairro (até 4 bairros), cache de 6h por consulta idêntica. Retorna cards compactos e o status de cada fonte (ok/failed/paused) — uma fonte que falhou NÃO significa que não há imóveis.",
  annotations: { title: "Search listings", readOnlyHint: true },
  inputSchema: querySchema,
  execute: async ({ context }) => {
    const budget = new Budget();
    const r = await runQuery(context as z.infer<typeof querySchema> & { sources: typeof SOURCES }, budget);
    const [texts, ratings, visual, profile] = await Promise.all([loadTexts(), loadRatings(), loadVisual(), loadProfile()]);
    return {
      count: r.listings.length,
      requests: budget.used,
      sources: r.sources,
      failures: r.failures,
      listings: r.listings.map(({ unit, features, photos, ...card }) => {
        const key = `${card.source}:${card.id}`;
        const t = texts[key];
        const merged = { ...card, features: [...(features ?? []), ...(t?.features ?? [])] };
        return { ...card, ...scoreListing(merged, t?.description, visual[key], profile), rating: ratings[key]?.score };
      }),
    };
  },
});

export const GET_LISTING = createTool({
  id: "get_listing",
  description:
    "Detalhe de um anúncio, ao vivo (1 request): QuintoAndar via página do imóvel; ZAP/VivaReal só a descrição da página. A descrição fica salva localmente e alimenta o score/why dos cards. Use só para candidatos.",
  annotations: { title: "Get listing", readOnlyHint: true },
  inputSchema: z.object({
    source: z.enum(SOURCES as [string, ...string[]]),
    id: z.string().regex(LISTING_ID_RE),
  }),
  execute: async ({ context }) => {
    const key = `${context.source}:${context.id}`;
    const card = await getIndexed(key);
    const source = context.source as (typeof SOURCES)[number];
    if (source !== "quintoandar" && !card) return { ok: false, error: "não visto em nenhuma busca local ainda" };
    const pause = await pausedUntil(source);
    if (pause) return { ok: false, card, error: `${source} pausado até ${pause.until}` };
    if (source !== "quintoandar" && !(await loadConfig()).impersonate)
      return { ok: false, card, error: "impersonate=false em ~/.deco/imoveis/config.json" };
    const [visual, profile] = await Promise.all([loadVisual().then((v) => v[key]), loadProfile()]);
    try {
      if (source !== "quintoandar") {
        const { description, photos } = await gluePage(card!.url, new Budget(1));
        await saveText(key, { description, photos });
        return { ok: true, live: true, listing: card, description, photos: photos.length, ...scoreListing(card!, description, visual, profile) };
      }
      const detail = await quintoandarDetail(context.id, new Budget(1), card?.mode);
      const { description, features, photos } = detail;
      await saveText(key, { description, features, photos });
      const scored = card ? scoreListing({ ...card, features: [...(card.features ?? []), ...features] }, description, visual, profile) : undefined;
      return { ok: true, live: true, card, detail, ...scored };
    } catch (e) {
      if (e instanceof BlockedError) await pauseSource(source, e.message);
      return { ok: false, card, error: `${source} falhou: ${(e as Error).message}` };
    }
  },
});

export const RATE_LISTING = createTool({
  id: "RATE_LISTING",
  description:
    "Guarda a nota do usuário (1–5) e notas livres para um anúncio (~/.deco/imoveis/ratings.json, chave source:id). As notas aparecem nos cards como `rating` e servem para recalibrar o perfil de gosto em ~/.deco/imoveis/profile.json.",
  annotations: { title: "Rate listing" },
  inputSchema: z.object({
    source: z.enum(SOURCES as [string, ...string[]]),
    id: z.string().regex(LISTING_ID_RE),
    score: z.number().min(1).max(5),
    notes: z.string().optional(),
  }),
  execute: async ({ context }) => {
    const key = `${context.source}:${context.id}`;
    await saveRating(key, context.score, context.notes);
    return { ok: true, key, score: context.score };
  },
});

const ref = { source: z.enum(SOURCES as [string, ...string[]]), id: z.string().regex(LISTING_ID_RE) };

export const GET_PHOTOS = createTool({
  id: "get_photos",
  description: `Baixa as fotos de um anúncio (variantes ≤800px) para ~/.deco/imoveis/photos/<source>-<id>/ (cache para sempre) e devolve os caminhos locais, para olhar e dar RATE_PHOTOS. URLs vêm do card/detalhe em cache; só busca a página do anúncio (1 request do orçamento) se não houver fotos guardadas. Máx. ${MAX_PHOTOS} fotos por anúncio, espalhadas pela galeria. Use só na shortlist.`,
  annotations: { title: "Get photos", readOnlyHint: true },
  inputSchema: z.object({ ...ref, max: z.number().int().min(1).max(MAX_PHOTOS).default(8) }),
  execute: async ({ context }) => {
    const budget = new Budget();
    try {
      const r = await getPhotos(context.source as (typeof SOURCES)[number], context.id, context.max, budget, new ImageBudget());
      return { ok: true, requests: budget.used, ...r };
    } catch (e) {
      return { ok: false, requests: budget.used, error: `${context.source} falhou: ${(e as Error).message}` };
    }
  },
});

const axis = (what: string) => z.number().int().min(1).max(5).describe(what);
export const RATE_PHOTOS = createTool({
  id: "RATE_PHOTOS",
  description:
    "Guarda a avaliação visual das fotos (cada eixo 1–5) em ~/.deco/imoveis/visual.json; entra no score/why dos cards com peso alto (reforma e área externa; no aluguel, reforma < 3 pesa muito).",
  annotations: { title: "Rate photos" },
  inputSchema: z.object({
    ...ref,
    condition: axis("1 = precisa de reforma total/acabada, 5 = reformada, pronta para morar"),
    outdoor: axis("área externa: tamanho e qualidade (gramado, jardim, piscina, terraço)"),
    light: axis("luz/amplitude"),
    layout: axis("1 = recortada, 5 = integrada/aberta"),
    notes: z.string().max(120).optional().describe("≤15 palavras, pt-BR: o que as fotos mostram"),
  }),
  execute: async ({ context }) => {
    const { source, id, ...v } = context;
    const key = `${source}:${id}`;
    await saveVisual(key, v);
    const [card, texts, profile] = await Promise.all([getIndexed(key), loadTexts(), loadProfile()]);
    const t = texts[key];
    const scored = card ? scoreListing({ ...card, features: [...(card.features ?? []), ...(t?.features ?? [])] }, t?.description, v, profile) : undefined;
    return { ok: true, key, ...scored };
  },
});
