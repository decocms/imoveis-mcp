// CLI for launchd: run every saved search once, print + write a short summary.
import { join } from "node:path";
import { Budget } from "./lib/http.ts";
import { runSaved, summarize } from "./lib/search.ts";
import { listSearches, STATE_DIR } from "./lib/storage.ts";

const searches = await listSearches();
const budget = new Budget();
const runs = await runSaved(searches, budget);
const text = `${new Date().toISOString()} — ${searches.length} buscas, ${budget.used} requests\n${summarize(runs) || "(nenhuma busca salva)"}\n`;
await Bun.write(join(STATE_DIR, "last-run.txt"), text);
console.log(text);
// non-zero exit when any source failed, so launchd logs make it visible
process.exit(runs.some((r) => r.failed.length) ? 2 : 0);
