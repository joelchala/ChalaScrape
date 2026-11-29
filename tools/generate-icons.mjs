/**
 * Generador de iconos PNG de ChalaScrape a partir de src/icons/icon.svg:
 * - src/icons/icon{16,32,48,128}.png (fondo transparente)
 * - store/icono-tienda-128.png (128x128 con margen transparente de 16 px)
 * - store/logo-300x300.png (300x300 opaco negro + naranja + blanco)
 */
import { spawn } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, "..");
const ICONS_DIR = path.join(ROOT, "src", "icons");
const STORE_DIR = path.join(ROOT, "store");
const ICON_SVG_PATH = path.join(ICONS_DIR, "icon.svg");

function getIconDataUri() {
  const svg = fs.readFileSync(ICON_SVG_PATH, "utf8");
  return `data:image/svg+xml;base64,${Buffer.from(svg, "utf8").toString("base64")}`;
}

function findBrowserBinary() {
  const candidates = [
    process.env.CHROME_PATH,
    "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
    "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
    "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
    "/usr/bin/microsoft-edge",
    "/usr/bin/google-chrome",
    "/usr/bin/chromium"
  ].filter(Boolean);
  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }
  throw new Error("No local Edge or Chrome binary found.");
}

function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const { port } = srv.address();
      srv.close((err) => (err ? reject(err) : resolve(port)));
    });
  });
}

async function waitForTargetWsUrl(port, timeoutMs = 15000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/json/list`);
      if (res.ok) {
        const targets = await res.json();
        const page = targets.find((t) => t.type === "page" && t.webSocketDebuggerUrl);
        if (page) return page.webSocketDebuggerUrl;
      }
    } catch {
      // Starting
    }
    await new Promise((r) => setTimeout(r, 120));
  }
  throw new Error("Timed out waiting for headless browser DevTools.");
}

class CdpClient {
  constructor(wsUrl) {
    this.ws = new WebSocket(wsUrl);
    this.nextId = 1;
    this.pending = new Map();
    this.readyPromise = new Promise((resolve, reject) => {
      this.ws.addEventListener("open", () => resolve());
      this.ws.addEventListener("error", (err) => reject(err));
    });
    this.ws.addEventListener("message", (event) => {
      const msg = JSON.parse(String(event.data));
      if (typeof msg.id === "number" && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) reject(new Error(`CDP ${msg.error.code}: ${msg.error.message}`));
        else resolve(msg.result);
      }
    });
  }
  async connect() { await this.readyPromise; }
  send(method, params = {}) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }
  close() {
    try { this.ws.close(); } catch {}
  }
}

function assertPngDimensions(filePath, expectedWidth, expectedHeight) {
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const buf = fs.readFileSync(filePath);
  if (!buf.subarray(0, 8).equals(sig)) throw new Error(`Invalid PNG: ${filePath}`);
  const w = buf.readUInt32BE(16);
  const h = buf.readUInt32BE(20);
  if (w !== expectedWidth || h !== expectedHeight) {
    throw new Error(`Dimension mismatch ${filePath}: ${w}x${h} != ${expectedWidth}x${expectedHeight}`);
  }
}

function buildSquareIconHtml(size, pad, iconUri) {
  const inner = size - pad * 2;
  return `<!DOCTYPE html>
<html>
<head>
<meta charset="UTF-8" />
<style>
  * { box-sizing: border-box; margin: 0; padding: 0; }
  html, body {
    width: ${size}px;
    height: ${size}px;
    overflow: hidden;
    background: transparent;
    display: grid;
    place-items: center;
  }
  img {
    width: ${inner}px;
    height: ${inner}px;
    display: block;
  }
</style>
</head>
<body><img src="${iconUri}" alt="" /></body>
</html>`;
}

function buildStoreLogo300(iconUri) {
  return `<!DOCTYPE html>
<html lang="es">
<head>
<meta charset="UTF-8" />
<style>
  * { box-sizing: border-box; margin: 0; padding: 0; }
  html, body {
    width: 300px;
    height: 300px;
    overflow: hidden;
    font-family: "Segoe UI", system-ui, -apple-system, Roboto, sans-serif;
    background: radial-gradient(circle at 50% 34%, rgba(255, 107, 0, 0.20), transparent 58%),
                linear-gradient(145deg, #0A0A0A 0%, #141414 100%);
    color: #FFFFFF;
    -webkit-font-smoothing: antialiased;
  }
  .wrap {
    width: 300px;
    height: 300px;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 24px;
    padding: 24px;
  }
  img {
    width: 118px;
    height: 118px;
    display: block;
    filter: drop-shadow(0 12px 24px rgba(0, 0, 0, 0.55));
  }
  .title {
    font-size: 38px;
    font-weight: 800;
    letter-spacing: -0.025em;
    line-height: 1;
  }
  .title span { color: #FF6B00; }
</style>
</head>
<body>
  <div class="wrap">
    <img src="${iconUri}" alt="" />
    <div class="title">Chala<span>Scrape</span></div>
  </div>
</body>
</html>`;
}

async function renderIcon(cdp, tmpDir, outPath, size, html, transparent) {
  const htmlPath = path.join(tmpDir, `${path.basename(outPath)}.html`);
  fs.writeFileSync(htmlPath, html, "utf8");
  await cdp.send("Emulation.setDeviceMetricsOverride", {
    width: size,
    height: size,
    deviceScaleFactor: 1,
    mobile: false
  });
  await cdp.send(
    "Emulation.setDefaultBackgroundColorOverride",
    transparent ? { color: { r: 0, g: 0, b: 0, a: 0 } } : {}
  );
  await cdp.send("Page.navigate", { url: pathToFileURL(htmlPath).href });
  await new Promise((r) => setTimeout(r, 180));
  const { data } = await cdp.send("Page.captureScreenshot", {
    format: "png",
    fromSurface: true,
    omitBackground: transparent
  });
  fs.writeFileSync(outPath, Buffer.from(data, "base64"));
  assertPngDimensions(outPath, size, size);
  console.log(`Generated ${outPath} (${size}x${size})`);
}

async function main() {
  fs.mkdirSync(ICONS_DIR, { recursive: true });
  fs.mkdirSync(STORE_DIR, { recursive: true });

  const browserBin = findBrowserBinary();
  const port = await getFreePort();
  const tmpProfile = fs.mkdtempSync(path.join(os.tmpdir(), "chalascrape-icons-"));
  const iconUri = getIconDataUri();

  const browserProc = spawn(browserBin, [
    "--headless=new",
    "--disable-gpu",
    "--hide-scrollbars",
    "--no-first-run",
    "--no-default-browser-check",
    `--remote-debugging-port=${port}`,
    `--user-data-dir=${tmpProfile}`,
    "about:blank"
  ], { stdio: "ignore" });

  let cdp;
  try {
    const wsUrl = await waitForTargetWsUrl(port);
    cdp = new CdpClient(wsUrl);
    await cdp.connect();
    await cdp.send("Page.enable");

    for (const size of [16, 32, 48, 128]) {
      await renderIcon(
        cdp,
        tmpProfile,
        path.join(ICONS_DIR, `icon${size}.png`),
        size,
        buildSquareIconHtml(size, 0, iconUri),
        true
      );
    }

    await renderIcon(
      cdp,
      tmpProfile,
      path.join(STORE_DIR, "icono-tienda-128.png"),
      128,
      buildSquareIconHtml(128, 16, iconUri),
      true
    );

    await renderIcon(
      cdp,
      tmpProfile,
      path.join(STORE_DIR, "logo-300x300.png"),
      300,
      buildStoreLogo300(iconUri),
      false
    );
  } finally {
    if (cdp) cdp.close();
    await new Promise((r) => {
      browserProc.once("exit", r);
      browserProc.kill();
      setTimeout(r, 1500);
    });
    try { fs.rmSync(tmpProfile, { recursive: true, force: true, maxRetries: 5, retryDelay: 150 }); } catch {}
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
