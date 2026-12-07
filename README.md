# imoveis-mcp

A small local MCP server that searches Brazilian real-estate portals (rent and buy) for you,
remembers what you have already seen, and tells you what is new or cheaper. Built for
Claude Code: clone it, let your agent set it up for your city and taste, and ask it things like
"anything new in Pinheiros under R$ 8k this week?".

- **Sources:** [QuintoAndar](https://www.quintoandar.com.br) (on by default),
  [ZAP Imóveis](https://www.zapimoveis.com.br) and [VivaReal](https://www.vivareal.com.br) (off by
  default, see below).
- **Local only.** Bun + [`@decocms/runtime`](https://www.npmjs.com/package/@decocms/runtime). No
  API keys, no database, no cloud. State is JSON in `~/.deco/imoveis/`.
- **Taste scoring.** Every card gets a `score` (0–100) and a short `why`, from a keyword/number
  profile you own (`~/.deco/imoveis/profile.json`). No ML.

## Quickstart

Needs [Bun](https://bun.sh) ≥ 1.3.

```bash
git clone https://github.com/decocms/imoveis-mcp && cd imoveis-mcp
bun install
bun run start        # http://localhost:4848/mcp  (PORT=<n> to change)
claude mcp add --scope user --transport http deco-imoveis http://localhost:4848/mcp
```

Then open Claude Code in this folder and say "set me up". [`CLAUDE.md`](CLAUDE.md) tells the agent
to ask your city, neighborhoods, rent or buy, budget and taste, write your profile, save your
searches and run the first one.

```bash
bun run check        # tsc --noEmit
bun test             # dedupe, diff, 403 handling, scoring (no network)
bun run run-searches # run every saved search once (what the scheduled job calls)
```

## Tools

| Tool | What it does |
| --- | --- |
| `search_listings` | One-off search: city, state, neighborhoods (max 4), `rent`/`buy`, max price (rent = total monthly cost), min bedrooms, min area, pets, `propertyType` (`apartment`, `house`, `any`), sources. Returns compact cards plus per-source status. |
| `get_listing` | Live detail for one candidate (1 request). Saves the cleaned description locally; it feeds the score. |
| `RATE_LISTING` | Your 1–5 rating and notes for a listing (`ratings.json`). Shows on cards as `rating`; use it to tune your profile. |
| `get_photos` | Downloads up to 10 photos of one listing (default 8, spread across the gallery) to `~/.deco/imoveis/photos/<source>-<id>/`, cached forever, and returns the local paths. Use it **only on your shortlist**: URLs come from the cached card/detail; with none saved it costs 1 page request from the budget. Max 100 image downloads per call. |
| `RATE_PHOTOS` | The calling agent looks at the downloaded photos and records 1–5 for `condition`, `outdoor`, `light`, `layout` (+ short `notes`) in `visual.json`. Photos beat words: this replaces the text signals for outdoor area, light and renovation (view still comes from text) and weighs heavily in the score; rent with condition < 3 takes an extra penalty. |
| `SEARCH_CREATE` / `LIST` / `GET` / `UPDATE` / `DELETE` | Saved searches (`searches/<id>.json`). |
| `SEARCH_RUN` | Run one saved search or `"all"`: diff against what was seen, keep 30 runs of history, push news to the inbox. |
| `INBOX_NEW` / `INBOX_ACK` | New listings and price drops since your last ack. |

Rent `totalMonthly` = rent + condo + IPTU/12 (QuintoAndar's own `totalCost`, which also includes
fees/insurance). Buy: `price` = sale price, `totalMonthly` = condo + IPTU. Duplicates across portals
(same neighborhood + bedrooms, area ±2 m², price ±5%) are merged into one card with `alsoOn[]`.

## Your taste profile

Built-in defaults in [`server/lib/score.ts`](server/lib/score.ts) are neutral (outdoor area, view,
light, renovated, 70–150 m²). Put yours in `~/.deco/imoveis/profile.json`; any top-level key there
replaces the default. [`profile.example.json`](profile.example.json) is a full example (a large house
with outdoor area and a sea view in Rio). It is re-read on every call, no restart needed.

## Legal and terms of use: read this

This tool reads the same public listing data your browser shows, from endpoints the portals' own
websites use. It is **not** affiliated with or endorsed by any portal, and their terms of use may
forbid automated access. It is meant for **personal use at low volume**: a handful of searches a
day for your own home hunt. Do not use it to resell, republish or bulk-collect data, and do not
raise the request limits below.

**ZAP and VivaReal are off by default.** Their APIs sit behind Cloudflare and return 403 to plain
`fetch`. They answer to a Chrome TLS fingerprint, which this repo can send through a tiny Python
sidecar ([`scripts/impersonate.py`](scripts/impersonate.py), using `curl_cffi`, run by
[`uv`](https://docs.astral.sh/uv/)). That is impersonating a browser to get past bot protection, a
step further than plain requests, and more likely to conflict with those sites' terms. Turning it on
is your decision and your risk. To opt in, install `uv` and write `~/.deco/imoveis/config.json`:

```json
{ "impersonate": true }
```

With it off, ZAP and VivaReal show up as `disabled` in every response and send zero requests.

**Privacy (LGPD):** advertiser names, phones, e-mails and CRECI lines are never stored. QuintoAndar
details pass a field whitelist; descriptions are cleaned before they are saved.

## Request budget (worst case)

- 1 page per source per neighborhood, max 4 neighborhoods, **no retries**.
- **Hard cap of 30 requests per run** (one tool call or one `run-searches`), shared by every saved
  search. Past the cap, the remaining units are reported as failures, never as "0 results".
- 2.5 s spacing per host. 6 h cache per identical query. Failures (5xx, network, parse) are cached
  for 30 min.
- Photos: only on explicit `get_photos` calls (shortlist), cached forever, max 10 per listing and
  100 image downloads per call, no retries.
- 403 / 429 / captcha pauses that source for 24 h (`~/.deco/imoveis/pauses.json`) and stops it for
  the rest of the run.

Worst case per run: 3 sources × 4 neighborhoods = **12 requests per search** (4 with only
QuintoAndar), cut at **30** across all searches. If everything 403s: 1 request per source, then 0 for
24 h. If everything fails otherwise: 12, then 0 for 30 min. A source that failed is always reported
as failed ("ZAP falhou"), and a failed source never marks listings as gone.

## Run on a schedule (optional, macOS)

```bash
bun run install-launchd   # writes ~/Library/LaunchAgents/cx.deco.imoveis.plist with your paths
```

It runs all saved searches at 9h and 18h. The script only writes the file and prints the
`launchctl bootstrap` / `bootout` commands; nothing is loaded until you run them.

## Known limits

- QuintoAndar searches a map rectangle. Neighborhood centers live in `QA_CENTERS` in
  [`server/lib/sources.ts`](server/lib/sources.ts) (~25 in São Paulo, a few in Rio). A neighborhood
  missing there falls back to the HTML page, which is less tested; add it to the table (see
  `CLAUDE.md`).
- "Gone" means it was not on the first page (newest first) of a source that answered. Weak signal.
- `pets: true` keeps only listings that say they accept pets.

## Em português

MCP local para buscar imóveis (aluguel e compra) no QuintoAndar, ZAP e VivaReal, com buscas salvas,
inbox de novidades e nota de gosto. Instale com `bun install && bun run start`, adicione ao Claude
Code com o comando acima e diga "me configura". Uso pessoal e em baixo volume; ZAP/VivaReal vêm
desligados porque exigem imitar o TLS de um navegador (veja a seção legal). Nunca suba o limite de
30 requests por rodada.

## License

MIT, see [LICENSE](LICENSE).
