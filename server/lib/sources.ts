import { type Budget, request } from "./http.ts";
import type { Kind, Listing, Query, Source } from "./types.ts";

export const norm = (s: string) =>
  s.normalize("NFKD").replace(/[̀-ͯ]/g, "").toLowerCase().trim();
const slug = (s: string) => norm(s).replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
const num = (v: unknown): number | undefined => {
  const n = Array.isArray(v) ? Number(v[0]) : Number(v);
  return Number.isFinite(n) && v !== null && v !== "" ? n : undefined;
};

/** Bucket a portal type. Cobertura/penthouse is an apartment, not a house. */
export function kindOf(type?: string): Kind | undefined {
  if (!type) return;
  const t = norm(type);
  // apartment first: "penthouse" contains "house"
  if (/apart|cobertura|penthouse|flat|kitnet|studio|loft|duplex|triplex/.test(t)) return "apartment";
  if (/casa|sobrado|home|house|condominium/.test(t)) return "house";
  return "other";
}

// ---------------- QuintoAndar ----------------
// The API is viewport-based. Approximate centers for common neighborhoods; the box is
// center ± [dLat, dLng] (default ~1.1 km x 1.2 km). Unknown neighborhoods use the HTML page.
// Keys are "neighborhood" (SP) or "neighborhood|city" for other cities.
// ponytail: hand-made gazetteer; add a geocoder if people search outside it often.
const QA_CENTERS: Record<string, [number, number] | [number, number, number, number]> = {
  // Rio: Urca is small and walled by Botafogo on the west — keep its box tight (~0.8 x 0.8 km)
  "urca|rio de janeiro": [-22.9495, -43.166, 0.0075, 0.0085],
  "botafogo|rio de janeiro": [-22.951, -43.184],
  pinheiros: [-23.566, -46.692],
  "vila madalena": [-23.553, -46.69],
  "alto de pinheiros": [-23.553, -46.712],
  "itaim bibi": [-23.584, -46.68],
  "vila nova conceicao": [-23.59, -46.669],
  "vila olimpia": [-23.596, -46.686],
  "jardim paulista": [-23.571, -46.665],
  jardins: [-23.571, -46.665],
  "jardim america": [-23.567, -46.675],
  "jardim europa": [-23.578, -46.683],
  perdizes: [-23.536, -46.678],
  pompeia: [-23.53, -46.689],
  "vila mariana": [-23.589, -46.634],
  moema: [-23.601, -46.663],
  brooklin: [-23.616, -46.69],
  "campo belo": [-23.622, -46.669],
  consolacao: [-23.553, -46.66],
  "bela vista": [-23.561, -46.648],
  paraiso: [-23.575, -46.645],
  higienopolis: [-23.545, -46.656],
  "santa cecilia": [-23.537, -46.651],
  lapa: [-23.522, -46.704],
  butanta: [-23.571, -46.708],
  sumare: [-23.546, -46.678],
};
const QA_SITE = "https://www.quintoandar.com.br";
const QA_API = "https://apigw.prod.quintoandar.com.br/house-listing-search/v2/search/list";
const QA_FIELDS = [
  "id", "area", "rentPrice", "totalCost", "salePrice", "condoIptu", "condoPrice", "iptu",
  "address", "regionName", "type", "forRent", "forSale", "bedrooms", "bathrooms",
  "parkingSpaces", "neighbourhood", "location", "amenities", "coverImage",
];
const qaPhoto = (file?: string) => (file ? `${QA_SITE}/img/med/${file}` : undefined);

export function qaCard(h: Record<string, unknown>, q: Query, unit: string): Listing | undefined {
  if (h.id == null) return;
  if (q.mode === "rent" && h.forRent === false) return;
  if (q.mode === "buy" && h.forSale === false) return;
  const amen = (h.amenities as string[] | undefined) ?? [];
  const condoIptu = num(h.condoIptu);
  const total = num(h.totalCost);
  const sale = num(h.salePrice) || undefined;
  const cover =
    (h.coverImage as string | undefined) ??
    ((h.photos as { url?: string }[] | undefined)?.[0]?.url);
  return {
    source: "quintoandar",
    id: String(h.id),
    url: `${QA_SITE}/imovel/${h.id}${q.mode === "buy" ? "/comprar" : ""}`,
    mode: q.mode,
    unit,
    totalMonthly: q.mode === "rent" ? total : condoIptu,
    price: q.mode === "rent" ? (num(h.rentPrice) ?? (total && condoIptu != null ? total - condoIptu : undefined)) : sale,
    condo: num(h.condoPrice),
    iptuMonthly: num(h.iptu),
    area: num(h.area),
    bedrooms: num(h.bedrooms),
    bathrooms: num(h.bathrooms),
    parking: num(h.parkingSpaces),
    neighborhood: String(h.neighbourhood ?? h.regionName ?? "").trim(),
    type: h.type == null ? undefined : String(h.type),
    kind: kindOf(h.type as string | undefined),
    photo: qaPhoto(cover),
    pets: amen.includes("PODE_TER_ANIMAIS_DE_ESTIMACAO") || undefined,
    features: amen.length ? amen : undefined,
  };
}

/** Walks a parsed __NEXT_DATA__ for house-like objects (pages differ in shape). */
function findHouses(o: unknown, out: Record<string, unknown>[] = []) {
  if (Array.isArray(o)) for (const x of o) findHouses(x, out);
  else if (o && typeof o === "object") {
    const r = o as Record<string, unknown>;
    if (r.id != null && r.area != null && ("totalCost" in r || "salePrice" in r)) out.push(r);
    else for (const v of Object.values(r)) findHouses(v, out);
  }
  return out;
}
const nextData = (html: string) => {
  const m = html.match(/<script id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/);
  if (!m) throw new Error("__NEXT_DATA__ não encontrado");
  return JSON.parse(m[1]);
};

async function quintoandar(q: Query, nb: string, budget: Budget): Promise<Listing[]> {
  const center = QA_CENTERS[`${norm(nb)}|${norm(q.city)}`] ?? (norm(q.city) === "sao paulo" ? QA_CENTERS[norm(nb)] : undefined);
  let houses: Record<string, unknown>[];
  if (center) {
    const [lat, lng, dLat = 0.01, dLng = 0.012] = center;
    const filters: Record<string, unknown> = {
      businessContext: q.mode === "rent" ? "RENT" : "SALE",
      location: {
        coordinate: { lat, lng },
        viewport: { north: lat + dLat, south: lat - dLat, east: lng + dLng, west: lng - dLng },
        neighborhoods: [],
        countryCode: "BR",
      },
      houseSpecs: {
        area: { range: { min: q.minArea ?? 0 } },
        houseTypes: (q.propertyType ?? "apartment") === "apartment" ? ["APARTMENT"] : [], // [] = all
        ...(q.minBedrooms ? { bedrooms: { range: { min: q.minBedrooms } } } : {}),
      },
    };
    // Verified for rent (TOTAL_COST). Buy filters price client-side.
    if (q.mode === "rent" && q.maxPrice)
      filters.priceRange = [{ costType: "TOTAL_COST", range: { min: 0, max: q.maxPrice } }];
    const body = await request(
      {
        method: "POST",
        url: QA_API,
        headers: { "Content-Type": "application/json", Origin: QA_SITE, Referer: `${QA_SITE}/` },
        body: JSON.stringify({
          context: { mapShowing: true, listShowing: true, numPhotos: 1, isSSR: false },
          filters,
          sorting: { criteria: "MOST_RECENT", order: "DESC" },
          pagination: { pageSize: 36, offset: 0 },
          slug: `${slug(nb)}-${slug(q.city)}-${q.state.toLowerCase()}-brasil`,
          fields: QA_FIELDS,
        }),
      },
      budget,
    );
    const data = JSON.parse(body) as { hits?: { hits?: { _source: Record<string, unknown> }[] } };
    houses = (data.hits?.hits ?? []).map((h) => h._source);
  } else {
    // Fallback: neighborhood page; filters are ignored there, applied client-side.
    const path = q.mode === "rent" ? "alugar" : "comprar";
    const html = await request(
      { url: `${QA_SITE}/${path}/imovel/${slug(nb)}-${slug(q.city)}-${q.state.toLowerCase()}-brasil` },
      budget,
    );
    houses = findHouses(nextData(html));
  }
  return houses.flatMap((h) => qaCard(h, q, nb) ?? []);
}

export async function quintoandarDetail(id: string, budget: Budget, mode: "rent" | "buy" = "rent") {
  // sale listings 404 on /imovel/<id>; they live under /comprar
  const html = await request({ url: `${QA_SITE}/imovel/${id}${mode === "buy" ? "/comprar" : ""}` }, budget);
  const info = findHouseInfo(nextData(html));
  if (!info) throw new Error("anúncio não encontrado na página");
  // Whitelist: nothing about the advertiser/agent leaves this function (LGPD).
  const pick = Object.fromEntries(QA_DETAIL_FIELDS.filter((k) => k in info).map((k) => [k, info[k]]));
  const photos = (info.photos as { url?: string }[] | undefined) ?? [];
  // detail amenities are [{key, text, value: SIM|NAO|NAO_INFORMADO}]; the text is QA's own generated copy
  type Item = { key: string; value?: string };
  const yes = (v: unknown) => ((v as Item[] | undefined) ?? []).filter((a) => a.value === "SIM").map((a) => a.key);
  const gen = info.generatedDescription as { longDescription?: string; shortDescription?: string } | undefined;
  return {
    ...pick,
    photos: photos.slice(0, 40).map((p) => qaPhoto(p.url)).filter((u): u is string => !!u),
    description: cleanDescription(gen?.longDescription ?? gen?.shortDescription ?? ""),
    features: yes(info.amenities), // installations = building-level, not the unit
  };
}
const QA_DETAIL_FIELDS = [
  "id", "address", "region", "city", "area", "bedrooms", "bathrooms", "parkingSpaces",
  "rentPrice", "condoPrice", "iptu", "totalCost", "salePrice", "acceptsPets", "hasFurniture",
  "amenities", "installations", "generatedDescription", "lastPublishedDate",
  "constructionYear", "isNearSubway", "rangeFloor", "forRent", "forSale",
];
function findHouseInfo(o: unknown): Record<string, unknown> | undefined {
  if (!o || typeof o !== "object") return;
  const r = o as Record<string, unknown>;
  if (r.houseInfo && typeof r.houseInfo === "object") return r.houseInfo as Record<string, unknown>;
  for (const v of Object.values(r)) {
    const f = findHouseInfo(v);
    if (f) return f;
  }
}

// ---------------- ZAP / VivaReal (glue-api, needs Chrome TLS fingerprint) ----------------
const GLUE = {
  zap: { api: "https://glue-api.zapimoveis.com.br/v2/listings", site: "https://www.zapimoveis.com.br", domain: ".zapimoveis.com.br" },
  vivareal: { api: "https://glue-api.vivareal.com/v2/listings", site: "https://www.vivareal.com.br", domain: ".vivareal.com.br" },
};
const UF: Record<string, string> = {
  AC: "Acre", AL: "Alagoas", AP: "Amapá", AM: "Amazonas", BA: "Bahia", CE: "Ceará",
  DF: "Distrito Federal", ES: "Espírito Santo", GO: "Goiás", MA: "Maranhão", MT: "Mato Grosso",
  MS: "Mato Grosso do Sul", MG: "Minas Gerais", PA: "Pará", PB: "Paraíba", PR: "Paraná",
  PE: "Pernambuco", PI: "Piauí", RJ: "Rio de Janeiro", RN: "Rio Grande do Norte",
  RS: "Rio Grande do Sul", RO: "Rondônia", RR: "Roraima", SC: "Santa Catarina", SP: "São Paulo",
  SE: "Sergipe", TO: "Tocantins",
};

type GlueItem = {
  link?: { href?: string };
  medias?: { url?: string; type?: string }[];
  listing: Record<string, unknown> & {
    unitTypes?: string[];
    pricingInfos?: Record<string, unknown>[];
    address?: { neighborhood?: string };
    amenities?: string[];
    unitSubTypes?: string[];
  };
};

export function glueCard(it: GlueItem, source: "zap" | "vivareal", q: Query, unit: string): Listing | undefined {
  const l = it.listing;
  const want = q.mode === "rent" ? "RENTAL" : "SALE";
  const p = l.pricingInfos?.find((x) => x.businessType === want);
  if (!p || l.id == null) return;
  const price = num(p.price);
  const condo = num(p.monthlyCondoFee);
  const iptuMonthly = num(p.yearlyIptu) != null ? Math.round(num(p.yearlyIptu)! / 12) : undefined;
  const rentTotal = num((p.rentalInfo as Record<string, unknown> | undefined)?.monthlyRentalTotalPrice);
  const fees = (condo ?? 0) + (iptuMonthly ?? 0);
  const site = GLUE[source].site;
  const feats = [...(l.amenities ?? []), ...(l.unitSubTypes ?? [])];
  const photos = (it.medias ?? []).filter((m) => m.type === "IMAGE" && m.url).slice(0, 10).map((m) => glueImg(m.url!));
  return {
    source,
    id: String(l.id),
    url: it.link?.href ? site + it.link.href : `${site}/imovel/id-${l.id}/`,
    mode: q.mode,
    unit,
    // portal's own total often leaves IPTU out; ours is always aluguel+condomínio+IPTU
    totalMonthly: q.mode === "rent" ? (price != null ? price + fees : rentTotal) : fees || undefined,
    price,
    condo,
    iptuMonthly,
    area: num(l.usableAreas) ?? num(l.totalAreas),
    bedrooms: num(l.bedrooms),
    bathrooms: num(l.bathrooms),
    parking: num(l.parkingSpaces),
    neighborhood: (l.address?.neighborhood ?? "").trim(),
    type: l.unitTypes?.[0],
    kind: kindOf(l.unitTypes?.[0]),
    photo: photos[0],
    photos: photos.length ? photos : undefined,
    pets: l.amenities?.includes("PETS_ALLOWED") || undefined,
    features: feats.length ? feats : undefined,
  };
}

/** Glue media template (…/<hash>/{description}.webp?action={action}&dimension={width}x{height}) → ≤800px JPEG. */
export const glueImg = (tpl: string) =>
  `${tpl.match(/^https:\/\/[^/]+\/img\/vr-listing\/[0-9a-f]{32}\//)?.[0] ?? tpl.split("{")[0]}foto.jpg?action=fit-in&dimension=800x600`;

/** ZAP/VivaReal listing page → description + gallery (the phone/advertiser blocks are never read). */
export async function gluePage(url: string, budget: Budget): Promise<{ description?: string; photos: string[] }> {
  const html = await request({ url, impersonate: true }, budget);
  const m = html.match(/data-testid="description-content"[^>]*>([\s\S]*?)<\/p>/);
  // gallery = the first medias.images array in the (escaped) flight data; similar listings come later
  const gallery = html.match(/medias\\?":\{\\?"images\\?":\[([\s\S]*?)\]/)?.[1] ?? "";
  const photos = [...new Set(gallery.match(/https:\/\/resizedimgs\.[a-z.]+\/img\/vr-listing\/[0-9a-f]{32}\//g) ?? [])]
    .slice(0, 40).map(glueImg);
  if (!m && !photos.length) throw new Error("descrição e fotos não encontradas na página");
  return { description: m ? cleanDescription(m[1]) : undefined, photos };
}

/** LGPD: drop lines that talk about the advertiser/contact, strip phones, e-mails, CRECI. */
export function cleanDescription(raw: string): string {
  const text = raw
    .replace(/<br\s*\/?>/gi, "\n").replace(/<[^>]+>/g, " ")
    .replace(/&amp;/g, "&").replace(/&quot;/g, '"').replace(/&#x27;|&#39;/g, "'").replace(/&nbsp;/g, " ");
  return text
    .split(/\n|(?<=[.!?])\s+/)
    .filter((s) => !/corretor|imobili[aá]ria|creci|contato|ligue|whats|telefone|fale com|agende|e-?mail/i.test(s))
    .join("\n")
    .replace(/[\w.+-]+@[\w-]+\.[\w.]+/g, "")
    .replace(/\(?\d{2}\)?\s?9?\d{4}[-.\s]?\d{4}/g, "")
    .replace(/\n\s*\n+/g, "\n")
    .trim()
    .slice(0, 2000);
}

async function glue(source: "zap" | "vivareal", q: Query, nb: string, budget: Budget): Promise<Listing[]> {
  const g = GLUE[source];
  const params = new URLSearchParams({
    business: q.mode === "rent" ? "RENTAL" : "SALE",
    categoryPage: "RESULT",
    addressCity: q.city,
    addressState: UF[q.state.toUpperCase()] ?? q.state,
    addressNeighborhood: nb,
    listingType: "USED",
    from: "0",
    size: "24",
    sort: "createdAt DESC",
  });
  if ((q.propertyType ?? "apartment") === "apartment") params.set("unitTypes", "APARTMENT");
  // priceMax filters the base price (aluguel/venda) — a safe prefilter for total.
  if (q.maxPrice) params.set("priceMax", String(q.maxPrice));
  if (q.minBedrooms) params.set("bedrooms", [1, 2, 3, 4, 5].filter((n) => n >= q.minBedrooms!).join(","));
  if (q.minArea) params.set("usableAreasMin", String(q.minArea));
  const body = await request(
    {
      url: `${g.api}?${params}`,
      headers: { "x-domain": g.domain, Origin: g.site, Referer: `${g.site}/`, Accept: "application/json" },
      impersonate: true,
    },
    budget,
  );
  const data = JSON.parse(body) as { search?: { result?: { listings?: GlueItem[] } } };
  return (data.search?.result?.listings ?? []).flatMap((it) => glueCard(it, source, q, nb) ?? []);
}

export function fetchUnit(source: Source, q: Query, nb: string, budget: Budget) {
  return source === "quintoandar" ? quintoandar(q, nb, budget) : glue(source, q, nb, budget);
}

/** Client-side filters: portals apply some server-side, this makes them uniform. */
export function matches(l: Listing, q: Query): boolean {
  const cost = q.mode === "rent" ? l.totalMonthly : l.price;
  if (q.maxPrice && cost != null && cost > q.maxPrice) return false;
  if (q.minBedrooms && l.bedrooms != null && l.bedrooms < q.minBedrooms) return false;
  if (q.minArea && l.area != null && l.area < q.minArea) return false;
  if (q.pets && !l.pets) return false;
  if (q.propertyType === "house" && l.kind !== "house") return false;
  return true;
}
