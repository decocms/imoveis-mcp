import { join } from "node:path";
import { norm } from "./sources.ts";
import { readJson, STATE_DIR, type Visual } from "./storage.ts";
import type { Listing } from "./types.ts";

/**
 * A taste profile as a readable weighted keyword + numeric scorer (no ML). These are neutral
 * defaults; each user overrides them in ~/.deco/imoveis/profile.json (see profile.example.json,
 * loaded fresh on every call by `loadProfile`). Top-level keys in the file replace these.
 * Terms: regex over the normalized (lowercase, no accents) description + type → pt-BR label.
 * Codes: portal amenity codes (QuintoAndar, ZAP/VivaReal) → the same labels, so "jardim" in the
 * text and GARDEN in the amenities count once. Each distinct label is worth `w`, up to `cap`.
 */
type Group = { label: string; w: number; cap: number; terms: Record<string, string>; codes: Record<string, string> };

export const PROFILE = {
  base: 50,
  groups: {
    outdoor: {
      label: "área externa",
      w: 7, cap: 28,
      terms: {
        quintal: "quintal", "jardi?m": "jardim", gramado: "gramado", "area externa": "área externa",
        terraco: "terraço", piscina: "piscina", "area privativa": "área privativa", "\\bdeck\\b": "deck", solarium: "solário",
      },
      codes: {
        QUINTAL: "quintal", BACKYARD: "quintal", JARDIM: "jardim", GARDEN: "jardim", GRASS: "gramado",
        POOL: "piscina", PISCINA_PRIVATIVA: "piscina", VARANDA_GOURMET: "varanda gourmet",
        CHURRASQUEIRA: "churrasqueira", BARBECUE_GRILL: "churrasqueira",
      },
    },
    view: {
      label: "vista",
      w: 7, cap: 21,
      terms: {
        "\\bmar\\b": "mar", "\\bbaia\\b": "baía", "vista (?:panoramica|deslumbrante|maravilhosa|linda|eterna)": "vista",
      },
      codes: { SEA_VIEW: "mar", PANORAMIC_VIEW: "vista", MOUNTAIN_VIEW: "morro" },
    },
    bright: {
      label: "clara/ampla",
      w: 2, cap: 6,
      terms: {
        iluminad: "iluminada", luminos: "iluminada", "\\bampl[oa]s?\\b": "ampla", "pe[- ]direito": "pé-direito",
        integrad: "integrada", ventilad: "ventilada",
      },
      codes: {
        LUMINOSIDADE_NATURAL: "iluminada", VISTA_LIVRE: "vista livre", LARGE_ROOM: "ampla", LARGE_WINDOW: "iluminada",
        HIGH_CEILING_HEIGHT: "pé-direito", INTEGRATED_ENVIRONMENTS: "integrada", NATURAL_VENTILATION: "ventilada",
      },
    },
  } satisfies Record<string, Group>,
  /** In a plain apartment these codes usually describe the building, not the unit. */
  condoCodes: ["POOL", "GARDEN", "GRASS", "BARBECUE_GRILL", "CHURRASQUEIRA"],
  cobertura: { terms: ["cobertura", "terreo com area privativa", "garden"], codes: ["PENTHOUSE", "APARTAMENTO_COBERTURA"] },
  condition: {
    good: ["reformad", "renovad", "retrofit", "impecavel", "pronta para morar"],
    bad: ["para reformar", "a reformar", "precisa de reforma", "necessita (?:de )?reforma", "\\boriginal\\b", "reforma total"],
    // rent must be move-in ready; buying can absorb a renovation
    buy: { good: 12, bad: -8 },
    rent: { good: 10, bad: -20 },
  },
  choppy: { terms: ["planta recortada", "muitos comodos", "comodos pequenos"], w: -8, maxBedrooms: 5, manyRoomsW: -5 },
  size: { sweet: [70, 150] as [number, number], bonus: 10, floor: 45, ceil: 250, maxPenalty: 15 },
  kind: { house: 4, other: -25 },
  /**
   * Visual assessment from the photos (RATE_PHOTOS), each axis 1–5, points per step away from 3.
   * Photos beat words: with a visual, the text outdoor/bright/condition signals are ignored (view stays). Condition and outdoor
   * weigh most; renting needs move-in ready, so condition < 3 on rent costs an extra `rentBad`.
   */
  visual: { condition: { buy: 6, rent: 8 }, outdoor: 8, light: 3, layout: 3, rentBad: -15 },
};

export type Profile = typeof PROFILE;

/** PROFILE with ~/.deco/imoveis/profile.json on top (shallow: a key you set replaces the default). */
export async function loadProfile(): Promise<Profile> {
  return { ...PROFILE, ...(await readJson<Partial<Profile>>(join(STATE_DIR, "profile.json"), {})) };
}

export type Scored = { score: number; why: string[] };

function hits(g: Group, text: string, codes: Set<string>, skip: string[] = []): string[] {
  const out = Object.entries(g.terms).filter(([re]) => new RegExp(re).test(text)).map(([, label]) => label);
  for (const [c, label] of Object.entries(g.codes)) if (codes.has(c) && !skip.includes(c)) out.push(label);
  return [...new Set(out)];
}

/** Score 0–100 plus a short pt-BR reason list. `text` = cleaned description (may be empty). */
export function scoreListing(
  l: Pick<Listing, "type" | "kind" | "mode" | "area" | "bedrooms" | "features">,
  text = "",
  visual?: Omit<Visual, "at">,
  P: Profile = PROFILE,
): Scored {
  const t = norm(`${text} ${l.type ?? ""}`);
  const codes = new Set(l.features ?? []);
  const cobertura = P.cobertura.terms.some((x) => t.includes(x)) || P.cobertura.codes.some((c) => codes.has(c));
  const condoish = l.kind === "apartment" && !cobertura;
  let s = P.base;
  const why: string[] = [];

  // photos beat words: a visual assessment replaces the text's outdoor/bright (and condition) signals
  const groups = visual ? [P.groups.view] : (Object.values(P.groups) as Group[]);
  for (const g of groups as Group[]) {
    const h = hits(g, t, codes, condoish ? P.condoCodes : []);
    if (!h.length) continue;
    s += Math.min(g.cap, g.w * h.length);
    why.push(`+ ${g.label}: ${h.slice(0, 3).join(", ")}`);
  }
  if (cobertura && l.kind === "apartment") why.push("cobertura");

  if (visual) {
    const V = P.visual;
    s += (visual.condition - 3) * V.condition[l.mode] + (visual.outdoor - 3) * V.outdoor;
    s += (visual.light - 3) * V.light + (visual.layout - 3) * V.layout;
    if (l.mode === "rent" && visual.condition < 3) { s += V.rentBad; why.push("− fotos: precisa de reforma (aluguel)"); }
    why.push(`fotos: reforma ${visual.condition}, externa ${visual.outdoor}, luz ${visual.light}, planta ${visual.layout}${visual.notes ? ` — ${visual.notes}` : ""}`);
  } else {
    const c = P.condition[l.mode];
    const bad = P.condition.bad.some((x) => new RegExp(x).test(t));
    const good = P.condition.good.some((x) => t.includes(x));
    if (bad) { s += c.bad; why.push(`− precisa de reforma${l.mode === "rent" ? " (aluguel)" : ""}`); }
    else if (good) { s += c.good; why.push("+ reformada"); }
  }

  if (P.choppy.terms.some((x) => t.includes(x))) { s += P.choppy.w; why.push("− planta recortada"); }
  if ((l.bedrooms ?? 0) > P.choppy.maxBedrooms) { s += P.choppy.manyRoomsW; why.push(`− ${l.bedrooms} quartos`); }

  const a = l.area;
  const z = P.size;
  if (a != null) {
    if (a >= z.sweet[0] && a <= z.sweet[1]) { s += z.bonus; why.push(`+ ${a} m²`); }
    else if (a >= z.floor && a < z.sweet[0]) s += (z.bonus * (a - z.floor)) / (z.sweet[0] - z.floor);
    else if (a > z.sweet[1] && a <= z.ceil) s += z.bonus / 2;
    else if (a < z.floor) { s -= Math.min(z.maxPenalty, 5 + (z.floor - a) / 10); why.push(`− ${a} m² (pequeno)`); }
    else { s -= Math.min(z.maxPenalty, (a - z.ceil) / 10); why.push(`− ${a} m² (grande demais)`); }
  }
  if (l.kind === "house") s += P.kind.house;
  if (l.kind === "other") { s += P.kind.other; why.push("− comercial"); }
  if (!text) why.push("sem descrição");

  return { score: Math.max(0, Math.min(100, Math.round(s))), why };
}
