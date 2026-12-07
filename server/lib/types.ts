export type Source = "quintoandar" | "zap" | "vivareal";
export const SOURCES: Source[] = ["quintoandar", "zap", "vivareal"];
export const SOURCE_LABEL: Record<Source, string> = {
  quintoandar: "QuintoAndar",
  zap: "ZAP",
  vivareal: "VivaReal",
};

export type Mode = "rent" | "buy";
/** apartment = old default (server-side filter). house/any: sources queried without type, filtered here. */
export type PropertyType = "apartment" | "house" | "any";
export type Kind = "house" | "apartment" | "other";

export interface Query {
  city: string;
  state: string; // UF, e.g. "SP"
  neighborhoods: string[]; // max 4
  mode: Mode;
  maxPrice?: number; // rent: total mensal; buy: preço de venda
  minBedrooms?: number;
  minArea?: number;
  pets?: boolean;
  propertyType?: PropertyType; // default "apartment"
  sources: Source[];
}

/** Compact card. No advertiser name/phone (LGPD). */
export interface Listing {
  source: Source;
  id: string;
  url: string;
  mode: Mode;
  /** Query neighborhood that produced it (for "gone" detection per unit). */
  unit: string;
  totalMonthly?: number; // rent: aluguel+condomínio+IPTU; buy: condomínio+IPTU
  price?: number; // rent: aluguel; buy: venda
  condo?: number;
  iptuMonthly?: number;
  area?: number;
  bedrooms?: number;
  bathrooms?: number;
  parking?: number;
  neighborhood: string;
  /** Raw type from the portal (e.g. "Casa", "VILLAGE_HOUSE") and our bucket. */
  type?: string;
  kind?: Kind;
  photo?: string;
  /** ≤10 gallery URLs (≤800px variants) when the source gives them in the list. */
  photos?: string[];
  pets?: boolean;
  /** Portal amenity codes (unit-level), e.g. QUINTAL, POOL, PENTHOUSE — input to the scorer. */
  features?: string[];
  alsoOn?: { source: Source; id: string; url: string }[];
}

export type SourceStatus = {
  source: Source;
  status: "ok" | "failed" | "partial" | "paused" | "disabled";
  count: number;
  requests: number;
  cached: number;
  errors: string[];
};

export interface SeenEntry {
  total?: number;
  price?: number;
  firstSeen: string;
  lastSeen: string;
  gone?: string;
  unit?: string; // "source|neighborhood"
}

export interface RunSummary {
  at: string;
  requests: number;
  listings: number;
  new: number;
  priceDrops: number;
  gone: number;
  failed: string[]; // human messages, e.g. "ZAP falhou: HTTP 403"
}

export interface SavedSearch {
  id: string;
  name: string;
  query: Query;
  createdAt: string;
  updatedAt: string;
  lastRunAt?: string;
  seen: Record<string, SeenEntry>;
  history: RunSummary[];
}

export interface InboxItem {
  at: string;
  searchId: string;
  searchName: string;
  kind: "new" | "price_drop";
  from?: number;
  listing: Listing;
}
