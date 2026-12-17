// The README's screenshots: Sheepy's window with made-up sessions
// (demo.tsx), drawn in headless Chrome and saved to docs/screenshots/.
//
//   npm run screenshots            # all of them
//   npm run screenshots -- chat    # the ones whose name starts so
//
// Needs Google Chrome (or CHROME=/path/to/chrome). No dependencies: Chrome
// is driven over its DevTools protocol with Node's own WebSocket.
import { spawn } from "node:child_process";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";

const here = dirname(fileURLToPath(import.meta.url));
const out = join(here, "../../docs/screenshots");
const CHROME = process.env.CHROME ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";

// name: [scene, theme]
const SHOTS = {
  "chat-light": ["chat", "light"],
  "chat-dark": ["chat", "dark"],
  "new-session": ["new-session", "light"],
  "viewer": ["viewer", "light"],
  "terminal": ["terminal", "dark"],
};
const only = process.argv[2];
const shots = Object.entries(SHOTS).filter(([name]) => !only || name.startsWith(only));

const server = await createServer({ configFile: join(here, "vite.config.ts"), logLevel: "error" });
await server.listen();
const base = server.resolvedUrls.local[0];

const profile = mkdtempSync(join(tmpdir(), "sheepy-shots-"));
const chrome = spawn(CHROME, ["--headless=new", "--remote-debugging-port=0", `--user-data-dir=${profile}`,
  "--hide-scrollbars", "--force-device-scale-factor=2", "--window-size=1280,880", "about:blank"], { stdio: ["ignore", "ignore", "pipe"] });
const wsUrl = await new Promise((ok, fail) => {
  let err = "";
  chrome.stderr.on("data", (d) => { err += d; const m = err.match(/ws:\/\/\S+/); if (m) ok(m[0]); });
  chrome.on("exit", () => fail(new Error(`Chrome quit: ${err.slice(-500)}`)));
});

// One page, driven by DevTools commands.
const targets = await (await fetch(new URL("/json/list", wsUrl.replace("ws:", "http:")))).json();
const ws = new WebSocket(targets.find((t) => t.type === "page").webSocketDebuggerUrl);
await new Promise((ok) => ws.addEventListener("open", ok, { once: true }));
let next = 0;
const waiting = new Map();
ws.addEventListener("message", (e) => {
  const m = JSON.parse(e.data);
  if (m.id && waiting.has(m.id)) { waiting.get(m.id)(m); waiting.delete(m.id); }
});
const send = (method, params = {}) => new Promise((ok, fail) => {
  const id = ++next;
  waiting.set(id, (m) => (m.error ? fail(new Error(`${method}: ${m.error.message}`)) : ok(m.result)));
  ws.send(JSON.stringify({ id, method, params }));
});
const pause = (ms) => new Promise((ok) => setTimeout(ok, ms));

try {
  mkdirSync(out, { recursive: true });
  await send("Page.enable");
  await send("Emulation.setDeviceMetricsOverride", { width: 1280, height: 880, deviceScaleFactor: 2, mobile: false });
  for (const [name, [scene, theme]] of shots) {
    await send("Page.navigate", { url: `${base}?scene=${scene}&theme=${theme}` });
    await pause(2500);
    const { data } = await send("Page.captureScreenshot", { format: "png" });
    writeFileSync(join(out, `${name}.png`), Buffer.from(data, "base64"));
    console.log(`docs/screenshots/${name}.png`);
  }
} finally {
  ws.close();
  chrome.kill();
  await server.close();
  rmSync(profile, { recursive: true, force: true });
}
