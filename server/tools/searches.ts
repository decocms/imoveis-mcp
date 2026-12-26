import { createTool } from "@decocms/runtime/tools";
import { z } from "zod";
import { Budget } from "../lib/http.ts";
import { runSaved, summarize } from "../lib/search.ts";
import {
  deleteSearch,
  listSearches,
  loadInbox,
  loadSearch,
  SEARCH_ID_RE,
  saveInbox,
  saveSearch,
} from "../lib/storage.ts";
import type { Query, SavedSearch } from "../lib/types.ts";
import { querySchema } from "./listings.ts";

const brief = (s: SavedSearch) => ({
  id: s.id,
  name: s.name,
  query: s.query,
  lastRunAt: s.lastRunAt,
  tracked: Object.keys(s.seen).length,
  lastRun: s.history[0],
});

export const SEARCH_CREATE = createTool({
  id: "SEARCH_CREATE",
  description: "Salva uma busca para rodar depois (SEARCH_RUN ou o job do launchd).",
  annotations: { title: "Create saved search" },
  inputSchema: z.object({ name: z.string(), query: querySchema }),
  execute: async ({ context }) => {
    const now = new Date().toISOString();
    const s: SavedSearch = {
      id: crypto.randomUUID().slice(0, 8),
      name: context.name,
      query: context.query as Query,
      createdAt: now,
      updatedAt: now,
      seen: {},
      history: [],
    };
    await saveSearch(s);
    return brief(s);
  },
});

export const SEARCH_LIST = createTool({
  id: "SEARCH_LIST",
  description: "Lista as buscas salvas com o resumo da última rodada.",
  annotations: { title: "List saved searches", readOnlyHint: true },
  inputSchema: z.object({}),
  execute: async () => ({ searches: (await listSearches()).map(brief) }),
});

export const SEARCH_GET = createTool({
  id: "SEARCH_GET",
  description: "Uma busca salva com histórico de rodadas (até 30).",
  annotations: { title: "Get saved search", readOnlyHint: true },
  inputSchema: z.object({ id: z.string().regex(SEARCH_ID_RE) }),
  execute: async ({ context }) => {
    const s = await loadSearch(context.id);
    return s ? { ...brief(s), history: s.history } : { error: "não encontrada" };
  },
});

export const SEARCH_UPDATE = createTool({
  id: "SEARCH_UPDATE",
  description: "Atualiza nome e/ou consulta de uma busca salva (o histórico de vistos é mantido).",
  annotations: { title: "Update saved search" },
  inputSchema: z.object({
    id: z.string().regex(SEARCH_ID_RE),
    name: z.string().optional(),
    query: querySchema.partial().optional(),
  }),
  execute: async ({ context }) => {
    const s = await loadSearch(context.id);
    if (!s) return { error: "não encontrada" };
    if (context.name) s.name = context.name;
    if (context.query) {
      const patch = Object.fromEntries(Object.entries(context.query).filter(([, v]) => v !== undefined));
      s.query = { ...s.query, ...patch } as Query;
    }
    s.updatedAt = new Date().toISOString();
    await saveSearch(s);
    return brief(s);
  },
});

export const SEARCH_DELETE = createTool({
  id: "SEARCH_DELETE",
  description: "Apaga uma busca salva.",
  annotations: { title: "Delete saved search", destructiveHint: true },
  inputSchema: z.object({ id: z.string().regex(SEARCH_ID_RE) }),
  execute: async ({ context }) => ({ deleted: await deleteSearch(context.id) }),
});

export const SEARCH_RUN = createTool({
  id: "SEARCH_RUN",
  description:
    'Roda uma busca salva (id) ou todas ("all"): compara com os anúncios já vistos e retorna novos, baixas de preço e sumidos; joga novidades no inbox. Teto de 30 requests por rodada; consultas idênticas em <6h vêm do cache. Fonte que falhou aparece em "failed" — não é "0 novos".',
  annotations: { title: "Run saved searches" },
  inputSchema: z.object({ id: z.union([z.literal("all"), z.string().regex(SEARCH_ID_RE)]).describe('id da busca ou "all"') }),
  execute: async ({ context }) => {
    const list =
      context.id === "all"
        ? await listSearches()
        : [await loadSearch(context.id)].filter((s): s is SavedSearch => !!s);
    if (!list.length) return { error: "nenhuma busca encontrada" };
    const budget = new Budget();
    const runs = await runSaved(list, budget);
    return {
      summary: summarize(runs),
      requests: budget.used,
      runs: runs.map((r) => ({
        ...r,
        newListings: r.newListings.map(({ unit, ...c }) => c),
        drops: r.drops.map(({ listing: { unit, ...c }, from }) => ({ listing: c, from })),
      })),
    };
  },
});

export const INBOX_NEW = createTool({
  id: "INBOX_NEW",
  description: "Novidades (anúncios novos e baixas de preço) desde o último INBOX_ACK.",
  annotations: { title: "Inbox", readOnlyHint: true },
  inputSchema: z.object({}),
  execute: async () => {
    const items = await loadInbox();
    return { count: items.length, items };
  },
});

export const INBOX_ACK = createTool({
  id: "INBOX_ACK",
  description: "Marca o inbox como lido (esvazia). Opcional: só itens até `before` (ISO).",
  annotations: { title: "Acknowledge inbox" },
  inputSchema: z.object({ before: z.string().optional() }),
  execute: async ({ context }) => {
    const items = await loadInbox();
    const keep = context.before ? items.filter((i) => i.at > context.before!) : [];
    await saveInbox(keep);
    return { acked: items.length - keep.length, remaining: keep.length };
  },
});
