import { withRuntime } from "@decocms/runtime";
import { forbidden, isLocalRequest } from "./lib/guard.ts";
import { GET_LISTING, GET_PHOTOS, RATE_LISTING, RATE_PHOTOS, SEARCH_LISTINGS } from "./tools/listings.ts";
import {
  INBOX_ACK,
  INBOX_NEW,
  SEARCH_CREATE,
  SEARCH_DELETE,
  SEARCH_GET,
  SEARCH_LIST,
  SEARCH_RUN,
  SEARCH_UPDATE,
} from "./tools/searches.ts";

const port = Number(process.env.PORT) || 4848;

const INSTRUCTIONS = `Busca de imóveis (aluguel e compra) no QuintoAndar, ZAP e VivaReal.
- search_listings para uma busca avulsa; SEARCH_CREATE + SEARCH_RUN para acompanhar ao longo do tempo; INBOX_NEW mostra o que apareceu.
- Cada resposta traz o status por fonte. Se uma fonte falhou ou está pausada, diga isso ao usuário ("ZAP falhou") — nunca "não há imóveis".
- Custo total no aluguel = aluguel + condomínio + IPTU (QuintoAndar inclui também taxas/seguro).
- Cards trazem score (0–100) e why (motivos) do perfil de gosto do usuário (~/.deco/imoveis/profile.json); get_listing num candidato baixa a descrição e melhora o score. RATE_LISTING guarda a nota do usuário. get_photos baixa as fotos (só shortlist); RATE_PHOTOS guarda a avaliação visual, que pesa forte no score.
- Orçamento: 1 página por fonte por bairro, máx. 4 bairros, 30 requests por rodada, cache de 6h. Não repita buscas idênticas à toa.`;

const mcpServer = withRuntime({
  serverInfo: { name: "deco-imoveis", version: "0.1.0", instructions: INSTRUCTIONS },
  tools: [
    SEARCH_LISTINGS,
    GET_LISTING,
    RATE_LISTING,
    GET_PHOTOS,
    RATE_PHOTOS,
    SEARCH_CREATE,
    SEARCH_LIST,
    SEARCH_GET,
    SEARCH_UPDATE,
    SEARCH_DELETE,
    SEARCH_RUN,
    INBOX_NEW,
    INBOX_ACK,
  ],
  cors: false, // local clients only: no cross-origin access
});

export default {
  // biome-ignore lint: runtime fetch signature
  fetch: (req: Request, env?: unknown, ctx?: unknown) =>
    isLocalRequest(req) ? (mcpServer.fetch as Function)(req, env, ctx) : forbidden(),
  hostname: "127.0.0.1",
  port,
  idleTimeout: 120, // SEARCH_RUN can take ~1 min with host spacing
};

console.log(`[deco-imoveis] MCP server running on http://localhost:${port}/mcp`);
console.log(
  `[deco-imoveis] Add to Claude Code (user scope):\n  claude mcp add --scope user --transport http deco-imoveis http://localhost:${port}/mcp`,
);
