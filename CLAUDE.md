# CLAUDE.md: imoveis-mcp

Local MCP server for Brazilian real-estate search (QuintoAndar; ZAP/VivaReal opt-in). Usage,
budget and legal notes are in the [README](README.md). `AGENTS.md` is a link to this file.

## When a user clones this and asks you to set it up

1. `bun install`, then start the server in the background (`bun run start`, port 4848) and, if the
   tools are not already available, give them
   `claude mcp add --scope user --transport http deco-imoveis http://localhost:4848/mcp`.
   They need to restart Claude Code once for the tools to appear.
2. Ask, in one short message: city and state (UF), up to 4 neighborhoods, rent or buy, max budget
   (rent = total monthly cost), min bedrooms/area, apartment or house, pets, and what they love
   or hate in a home (outdoor area, view, light, renovated, size, layout).
3. Write `~/.deco/imoveis/profile.json` from their answers. Start from
   [`profile.example.json`](profile.example.json); only include the top-level keys you change
   (`groups`, `size`, `condition`, ...). Keep terms lowercase without accents.
4. Check each neighborhood against `QA_CENTERS` in `server/lib/sources.ts` (keys are normalized
   names; non-São Paulo cities use `"bairro|cidade"`, e.g. `"urca|rio de janeiro"`). If missing,
   add `[lat, lng]` for its center (optionally `[lat, lng, dLat, dLng]` for a tighter box), with
   coordinates you are confident about; then `bun run check`.
5. Save their search(es) with `SEARCH_CREATE`, then `SEARCH_RUN` once. Show the top cards (score,
   why, total, area, link) and the per-source status. If a source failed or is disabled, say so;
   never present it as "no listings".
6. Iterate: `get_listing` only on promising candidates, record their reactions with
   `RATE_LISTING`, and adjust `profile.json` weights when scores disagree with their ratings.
   For the shortlist only, `get_photos` downloads the photos; look at them yourself and record
   1–5 `condition` / `outdoor` / `light` / `layout` with `RATE_PHOTOS` (it weighs heavily).
7. ZAP/VivaReal: only if the user asks, after explaining the README's legal note, set
   `{ "impersonate": true }` in `~/.deco/imoveis/config.json` (needs `uv`). Scheduled runs:
   `bun run install-launchd`, and let the user run the printed `launchctl` command.

## Rules (do not break)

- **Never raise the request budget** (`GLOBAL_REQUEST_CAP`, host spacing, cache TTLs, 24 h pause,
  max 4 neighborhoods, no retries). Do not run searches in a loop; prefer cache and `bun test`.
- Every network call goes through `request()` in `server/lib/http.ts` with the run's `Budget`.
- A failed source is reported as failed, never as "0 new". Failed units never mark listings gone.
- **Never store advertiser PII** (names, phones, e-mails, CRECI) in cards, cache, state or replies.
  Details go through a field whitelist; descriptions through `cleanDescription`.
- Do not load the LaunchAgent yourself; the user does.

## Dev

```bash
bun run dev      # hot reload, http://localhost:4848/mcp
bun run check    # tsc --noEmit, keep it green
bun test         # server/core.test.ts, no network
```

State in `~/.deco/imoveis/` (`IMOVEIS_HOME` overrides; tests use it): `searches/`, `cache/`,
`pauses.json`, `inbox.json`, `listings.json`, `config.json`, `profile.json`, `ratings.json`,
`texts.json`, `visual.json`, `photos/<source>-<id>/`.

- `server/lib/sources.ts`: portal adapters, `QA_CENTERS`, parse to card, `cleanDescription`.
- `server/lib/http.ts`: the only network path (budget, spacing, block detection, pauses, sidecar).
- `server/lib/search.ts`: `runQuery` (cache, negative cache, per-source status), `runSaved` (diff, inbox).
- `server/lib/score.ts`: default profile, `loadProfile`, `scoreListing`.
- `server/lib/photos.ts`: `get_photos` (gallery URLs from card/detail, ≤10 per listing, 100 images per call).
- `server/lib/diff.ts`: cross-portal dedupe and seen-diff (pure, tested).
- `server/tools/`: the MCP tools.
