import { expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Listing } from "./lib/types.ts";

process.env.IMOVEIS_HOME = mkdtempSync(join(tmpdir(), "imoveis-test-"));
const { dedupe, diff } = await import("./lib/diff.ts");
const { runQuery } = await import("./lib/search.ts");
const { Budget, pausedUntil } = await import("./lib/http.ts");

const card = (p: Partial<Listing>): Listing => ({
  source: "zap", id: "1", url: "u", mode: "rent", unit: "Pinheiros",
  neighborhood: "Pinheiros", bedrooms: 2, area: 70, totalMonthly: 6000, ...p,
});

test("dedupe merges the same apartment across portals, keeps distinct ones", () => {
  const out = dedupe([
    card({ source: "quintoandar", id: "q1", totalMonthly: 6100 }),
    card({ source: "zap", id: "z1", area: 71 }), // twin of q1
    card({ source: "vivareal", id: "z1", area: 71 }), // twin too
    card({ source: "zap", id: "z2", bedrooms: 3 }), // different
  ]);
  expect(out.map((c) => c.id)).toEqual(["q1", "z2"]);
  expect(out[0].alsoOn?.map((a) => a.source)).toEqual(["zap", "vivareal"]);
});

test("diff: new, price drop, gone only for units that answered", () => {
  const t0 = "2026-01-01T00:00:00Z";
  const first = diff({}, [card({ id: "a" }), card({ id: "b", unit: "Vila Madalena", neighborhood: "Vila Madalena" })],
    new Set(["zap|pinheiros", "zap|vila madalena"]), t0);
  expect(first.fresh.length).toBe(2);

  // run 2: a got cheaper, b missing but its unit FAILED -> not gone
  const second = diff(first.seen, [card({ id: "a", totalMonthly: 5500 })], new Set(["zap|pinheiros"]), "t1");
  expect(second.fresh.length).toBe(0);
  expect(second.drops).toEqual([{ listing: expect.objectContaining({ id: "a" }), from: 6000 }]);
  expect(second.gone).toEqual([]);

  // run 3: b's unit answered and b isn't there -> gone
  const third = diff(second.seen, [card({ id: "a", totalMonthly: 5500 })],
    new Set(["zap|pinheiros", "zap|vila madalena"]), "t2");
  expect(third.gone).toEqual(["zap:b"]);
  expect(third.drops.length).toBe(0);
});

test("403 is reported as a failure and pauses the source (never '0 results')", async () => {
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async () => new Response("<html>Attention Required!</html>", { status: 403 })) as unknown as typeof fetch;
  try {
    const budget = new Budget();
    const r = await runQuery({ city: "São Paulo", state: "SP", neighborhoods: ["Pinheiros", "Moema"], mode: "rent", sources: ["quintoandar"] }, budget);
    expect(r.sources[0].status).toBe("failed");
    expect(budget.used).toBe(1); // stopped after the block, no retry, no fan-out
    expect(r.failures[0]).toStartWith("QuintoAndar falhou");
    expect(r.okUnits.size).toBe(0);
    expect(await pausedUntil("quintoandar")).toBeTruthy();
    // next run: paused, zero requests
    const again = await runQuery({ city: "São Paulo", state: "SP", neighborhoods: ["Pinheiros"], mode: "rent", sources: ["quintoandar"] }, new Budget());
    expect(again.sources[0].status).toBe("paused");
  } finally {
    globalThis.fetch = realFetch;
  }
});

test("kindOf: houses vs apartments (cobertura/penthouse is not a house)", async () => {
  const { kindOf } = await import("./lib/sources.ts");
  for (const t of ["Casa", "Casa em Condomínio", "HOME", "VILLAGE_HOUSE", "TWO_STORY_HOUSE", "CONDOMINIUM"])
    expect(kindOf(t)).toBe("house");
  for (const t of ["Apartamento", "PENTHOUSE", "Cobertura", "Kitnet/Studio", "FLAT"]) expect(kindOf(t)).toBe("apartment");
  expect(kindOf("COMMERCIAL_BUILDING")).toBe("other");
});

test("dedupe in buy mode matches on sale price, not on fees", () => {
  const out = dedupe([
    card({ source: "quintoandar", id: "q1", mode: "buy", price: 4_200_000, totalMonthly: 1049, area: 380, bedrooms: 4 }),
    card({ source: "zap", id: "z1", mode: "buy", price: 4_200_000, totalMonthly: 87, area: 380, bedrooms: 4 }),
  ]);
  expect(out).toHaveLength(1);
  expect(out[0].alsoOn?.[0].id).toBe("z1");
});

test("impersonation is off by default: ZAP/VivaReal are disabled, zero requests", async () => {
  const budget = new Budget();
  const r = await runQuery({ city: "São Paulo", state: "SP", neighborhoods: ["Pinheiros"], mode: "rent", sources: ["zap", "vivareal"] }, budget);
  expect(r.sources.map((s) => s.status)).toEqual(["disabled", "disabled"]);
  expect(budget.used).toBe(0);
});

test("example profile ranks a few rated fixtures in order", async () => {
  const { scoreListing } = await import("./lib/score.ts");
  const { cleanDescription } = await import("./lib/sources.ts");
  const P = await Bun.file(join(import.meta.dir, "..", "profile.example.json")).json();
  // rated 5: rent, 458 m², terrace + pool + bay view, needs work but outdoor/view win
  const r9 = scoreListing(
    { mode: "rent", kind: "house", type: "HOME", area: 458, bedrooms: 4, features: ["POOL", "BARBECUE_GRILL", "LARGE_WINDOW"] },
    "Linda casa, vista deslumbrante para a Baia de Guanabara! No 3º piso, lindo terraço com vista para o mar e uma grande piscina.",
    undefined,
    P,
  );
  // rated 4: buy, 273 m², totalmente reformada, área externa de 50 m²
  const r4 = scoreListing(
    { mode: "buy", kind: "house", type: "HOME", area: 273, bedrooms: 4 },
    "Casa à venda, totalmente reformada. A casa dispõe ainda de uma agradável área externa de 50 m².",
    undefined,
    P,
  );
  // rated 1: buy, 211 m², no outdoor area, no text
  const r1 = scoreListing({ mode: "buy", kind: "house", type: "Casa", area: 211, bedrooms: 4, features: ["VISTA_LIVRE", "BOX"] }, "", undefined, P);
  // rated 1: rent, 150 m² house
  const r7 = scoreListing({ mode: "rent", kind: "house", type: "HOME", area: 150, bedrooms: 3, features: ["AIR_CONDITIONING"] }, "", undefined, P);
  expect(r9.score).toBeGreaterThan(r4.score);
  expect(r4.score).toBeGreaterThan(r1.score);
  expect(r1.score).toBeGreaterThan(r7.score);
  expect(r9.why.join(" ")).toContain("piscina");
  // rent must be move-in ready: "para reformar" costs more on rent than on buy (built-in defaults)
  const fix = (mode: "rent" | "buy") => scoreListing({ mode, kind: "house", area: 100 }, "casa para reformar").score;
  expect(fix("buy") - fix("rent")).toBeGreaterThan(0);
  // LGPD: contact lines and phones never survive
  const d = cleanDescription("Casa com quintal.\nFale com o corretor João (21) 99999-1234.\nCRECI 12345");
  expect(d).toBe("Casa com quintal.");
});

test("photos: visual scores weigh heavily; rent needs move-in ready; gallery helpers", async () => {
  const { scoreListing } = await import("./lib/score.ts");
  const { spread } = await import("./lib/photos.ts");
  const { glueImg } = await import("./lib/sources.ts");
  const base = { mode: "rent" as const, kind: "house" as const, area: 300 };
  const v = (condition: number, outdoor: number) => ({ condition, outdoor, light: 3, layout: 3 });
  const plain = scoreListing(base).score;
  expect(scoreListing(base, "", v(5, 5)).score - plain).toBeGreaterThan(25);
  // rent, run-down: strong penalty, worse than the same photos on buy
  const rentBad = scoreListing(base, "", v(2, 3));
  expect(plain - rentBad.score).toBeGreaterThan(15);
  expect(scoreListing({ ...base, mode: "buy" }, "", v(2, 3)).score).toBeGreaterThan(rentBad.score);
  expect(rentBad.why.join(" ")).toContain("fotos: reforma 2");
  // photos beat words: "reformada" in the text does not rescue a run-down photo set
  expect(scoreListing(base, "casa reformada", v(1, 3)).score).toBeLessThan(plain);
  expect(spread(77, 8)).toEqual([0, 11, 22, 33, 43, 54, 65, 76]);
  expect(spread(3, 8)).toEqual([0, 1, 2]);
  expect(glueImg("https://resizedimgs.zapimoveis.com.br/img/vr-listing/8b126981133909200b4c18e335c4903f/{description}.webp?action={action}&dimension={width}x{height}"))
    .toBe("https://resizedimgs.zapimoveis.com.br/img/vr-listing/8b126981133909200b4c18e335c4903f/foto.jpg?action=fit-in&dimension=800x600");
});

test("ids: saved-search and listing ids cannot leave the state directory", async () => {
  const { STATE_DIR, deleteSearch, loadSearch, photosDir, saveSearch } = await import("./lib/storage.ts");
  const { mkdir } = await import("node:fs/promises");
  // a file outside the state dir that a crafted id would point at
  const outside = join(STATE_DIR, "..", `outside-${Date.now()}`);
  await mkdir(outside, { recursive: true });
  await Bun.write(join(outside, "victim.json"), "{}");
  const evil = `../../${outside.split("/").pop()}/victim`;
  expect(await deleteSearch(evil)).toBe(false);
  expect(await Bun.file(join(outside, "victim.json")).exists()).toBe(true);
  expect(await loadSearch(evil)).toBeNull();
  await expect(saveSearch({ id: evil } as never)).rejects.toThrow();
  // regular ids keep working
  const now = new Date().toISOString();
  const s = { id: "0a1b2c3d", name: "n", query: {} as never, createdAt: now, updatedAt: now, seen: {}, history: [] };
  await saveSearch(s);
  expect((await loadSearch("0a1b2c3d"))?.name).toBe("n");
  expect(await deleteSearch("0a1b2c3d")).toBe(true);
  // photos dir
  expect(() => photosDir("quintoandar", "../../x")).toThrow();
  expect(() => photosDir("quintoandar", "a/b")).toThrow();
  expect(photosDir("quintoandar", "893456789")).toBe(join(STATE_DIR, "photos", "quintoandar-893456789"));
});
