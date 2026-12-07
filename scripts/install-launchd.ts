// Writes a macOS LaunchAgent that runs every saved search at 9h and 18h, with this machine's
// paths filled in. It does NOT load it; the printed commands do. Usage: bun run install-launchd
import { homedir } from "node:os";
import { join, resolve } from "node:path";

const LABEL = "cx.deco.imoveis";
const repo = resolve(import.meta.dir, "..");
const bun = process.execPath;
const uv = Bun.which("uv");
const log = join(homedir(), "Library", "Logs", "deco-imoveis.log");
const path = [...new Set([uv && resolve(uv, ".."), resolve(bun, ".."), "/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", "/bin"])]
  .filter(Boolean)
  .join(":");
const xml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;");

const plist = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>${LABEL}</string>
  <key>WorkingDirectory</key><string>${xml(repo)}</string>
  <key>ProgramArguments</key>
  <array><string>${xml(bun)}</string><string>run</string><string>server/run-searches.ts</string></array>
  <key>EnvironmentVariables</key>
  <dict><key>PATH</key><string>${xml(path)}</string></dict>
  <key>StartCalendarInterval</key>
  <array>
    <dict><key>Hour</key><integer>9</integer><key>Minute</key><integer>0</integer></dict>
    <dict><key>Hour</key><integer>18</integer><key>Minute</key><integer>0</integer></dict>
  </array>
  <key>RunAtLoad</key><false/>
  <key>StandardOutPath</key><string>${xml(log)}</string>
  <key>StandardErrorPath</key><string>${xml(log)}</string>
</dict>
</plist>
`;

const dest = join(homedir(), "Library", "LaunchAgents", `${LABEL}.plist`);
await Bun.write(dest, plist);
console.log(`wrote ${dest}${uv ? "" : "\n(uv not found on PATH: ZAP/VivaReal will fail if impersonate is on)"}
load:    launchctl bootstrap gui/$(id -u) "${dest}"
run now: launchctl kickstart gui/$(id -u)/${LABEL}
unload:  launchctl bootout gui/$(id -u)/${LABEL}
log:     tail "${log}"`);
