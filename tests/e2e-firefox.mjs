/*
 * Archivo: e2e-firefox.mjs
 * Autor: Joel Chala
 * Versión: 1.0
 * Descripción: Suite E2E real en Mozilla Firefox vía Marionette sobre store/paquetes/ChalaScrape_<version>.firefox.zip.
 * Ruta: ChalaScrape/tests/e2e-firefox.mjs
 */

import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { loadXlsx } from './load-xlsx.mjs';

const TESTS_DIR = import.meta.dirname;
const ROOT = path.resolve(TESTS_DIR, '..');
const XLSX = loadXlsx();
const DEFAULT_FIREFOX = 'C:\\Program Files\\Mozilla Firefox\\firefox.exe';
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8' };

// Obtiene un puerto TCP libre en localhost para la sesión Marionette de Firefox.
function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });
}

// Levanta el servidor HTTP local con fixtures, cookies de sesión y registro de peticiones fetch.
async function startTestServer() {
  const cookieLog = [];
  const server = http.createServer((req, res) => {
    const clean = (req.url || '/').split('?')[0].replace(/^\/+/, '');
    const full = path.resolve(TESTS_DIR, clean);
    if (!full.startsWith(TESTS_DIR) || !fs.existsSync(full) || fs.statSync(full).isDirectory()) {
      res.writeHead(404);
      res.end('Not found');
      return;
    }
    const headers = { 'Content-Type': MIME[path.extname(full)] || 'text/html; charset=utf-8' };
    if (clean === 'fixtures/link-pages-1.html') {
      headers['Set-Cookie'] = [
        'ff_plain=yes1; Path=/; SameSite=Lax',
        'ff_sess=secret999; Path=/; HttpOnly; SameSite=Lax',
      ];
    } else if (clean === 'fixtures/link-pages-2.html' || clean === 'fixtures/link-pages-3.html') {
      cookieLog.push({ page: clean, cookie: req.headers.cookie || '' });
    }
    res.writeHead(200, headers);
    fs.createReadStream(full).pipe(res);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return { server, baseUrl: `http://127.0.0.1:${server.address().port}`, cookieLog };
}

// Crea una conexión TCP cliente al protocolo Marionette de Firefox.
function connectMarionette(port) {
  return new Promise((resolve, reject) => {
    const deadline = Date.now() + 20000;
    const tryConnect = () => {
      const sock = net.connect(port, '127.0.0.1');
      sock.once('connect', () => resolve(sock));
      sock.once('error', () => {
        sock.destroy();
        if (Date.now() > deadline) reject(new Error('Tiempo agotado esperando Marionette en Firefox'));
        else setTimeout(tryConnect, 200);
      });
    };
    tryConnect();
  });
}

// Envuelve el socket Marionette con framing de longitud:<json> y llamadas RPC secuenciales.
function createMarionetteClient(sock) {
  let buf = '';
  const waiters = [];
  sock.on('data', (chunk) => {
    buf += chunk.toString('utf8');
    while (true) {
      const colon = buf.indexOf(':');
      if (colon < 0) break;
      const len = parseInt(buf.slice(0, colon), 10);
      const rest = Buffer.from(buf.slice(colon + 1), 'utf8');
      if (rest.length < len) break;
      const msgStr = rest.subarray(0, len).toString('utf8');
      buf = rest.subarray(len).toString('utf8');
      const parsed = JSON.parse(msgStr);
      const w = waiters.shift();
      if (w) w(parsed);
    }
  });
  const nextMsg = () => new Promise((r) => waiters.push(r));
  let cmdId = 1;
  const call = async (name, params = {}) => {
    const id = cmdId++;
    const body = JSON.stringify([0, id, name, params]);
    sock.write(`${Buffer.byteLength(body, 'utf8')}:${body}`);
    while (true) {
      const msg = await nextMsg();
      if (Array.isArray(msg) && msg[0] === 1 && msg[1] === id) {
        if (msg[2]) throw new Error(JSON.stringify(msg[2]));
        return msg[3];
      }
    }
  };
  return { nextMsg, call };
}

const SIDEBAR_DOC = [
  'const win = Services.wm.getMostRecentWindow("navigator:browser");',
  'const b2 = win.SidebarController?.browser?.contentDocument?.getElementById("webext-panels-browser");',
  'const doc = b2?.contentDocument || win.SidebarController?.browser?.contentDocument;',
].join('\n');

const READ_PANEL = SIDEBAR_DOC + `
  const $ = (id) => doc?.getElementById(id);
  return doc ? {
    url: doc.URL || '',
    rows: doc.querySelectorAll('#grid tbody tr').length,
    counts: $('counts')?.textContent || '',
    status: $('status')?.textContent || '',
    next: $('nextLabel')?.textContent || '',
    running: Boolean($('detectBtn')?.disabled),
    dlgOpen: Boolean($('confirmDlg')?.open),
  } : null;
`;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Espera hasta que una función devuelva un valor verdadero o agote el tiempo límite.
async function until(fn, ms = 15000, step = 200) {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(step)) {
    const val = await Promise.resolve().then(fn).catch(() => null);
    if (val) return val;
  }
  return null;
}

// Pulsa el botón real de ChalaScrape en la barra de Firefox (otorga activeTab y abre/enfoca el sidebar).
async function clickExtensionAction(call) {
  await call('Marionette:SetContext', { value: 'chrome' });
  const direct = await call('WebDriver:ExecuteScript', {
    script: [
      'const win = Services.wm.getMostRecentWindow("navigator:browser");',
      'const btn = win.document.querySelector("toolbarbutton#chalascrape_chaladev_site-browser-action");',
      'if (btn && btn.getBoundingClientRect().width > 0) { btn.click(); return "direct"; }',
      'const panel = win.document.getElementById("unified-extensions-panel");',
      'if (!panel || panel.state !== "open") win.document.getElementById("unified-extensions-button")?.click();',
      'return "menu";',
    ].join('\n'),
    args: [],
  });
  if (direct?.value === 'menu') {
    await until(async () => (await call('WebDriver:ExecuteScript', {
      script: [
        'const win = Services.wm.getMostRecentWindow("navigator:browser");',
        'const el = win.document.querySelector("[data-extensionid=\\"chalascrape@chaladev.site\\"] .unified-extensions-item-action-button");',
        'return Boolean(el && win.document.getElementById("unified-extensions-panel")?.state === "open");',
      ].join('\n'),
      args: [],
    }))?.value, 4000, 100);
    await call('WebDriver:ExecuteScript', {
      script: [
        'const win = Services.wm.getMostRecentWindow("navigator:browser");',
        'const el = win.document.querySelector("[data-extensionid=\\"chalascrape@chaladev.site\\"] .unified-extensions-item-action-button");',
        'if (el) el.click();',
      ].join('\n'),
      args: [],
    });
  }
}

// Espera hasta que un archivo descargado termine de escribirse en disco (.part ausente y tamaño > 0).
async function waitDownload(dlDir, ext) {
  return until(() => {
    const files = fs.readdirSync(dlDir);
    const match = files.find((f) => f.endsWith(ext) && !files.includes(`${f}.part`));
    if (!match) return null;
    const size = fs.statSync(path.join(dlDir, match)).size;
    return size > 0 ? match : null;
  });
}

// Limpia el estado del panel lateral (aceptando confirmación si hay acumulado) y verifica 0 filas.
async function clearSidebar(call) {
  await call('Marionette:SetContext', { value: 'chrome' });
  await until(async () => !(await call('WebDriver:ExecuteScript', {
    script: SIDEBAR_DOC + 'return Boolean(doc?.getElementById("clearBtn")?.disabled);',
    args: [],
  }))?.value, 5000);
  await call('WebDriver:ExecuteScript', {
    script: SIDEBAR_DOC + 'doc.getElementById("clearBtn").click();',
    args: [],
  });
  await sleep(250);
  await call('WebDriver:ExecuteScript', {
    script: SIDEBAR_DOC + 'if (doc.getElementById("confirmDlg")?.open) doc.getElementById("confirmOk").click();',
    args: [],
  });
  await until(async () => {
    const st = (await call('WebDriver:ExecuteScript', { script: READ_PANEL, args: [] }))?.value;
    return st && st.rows === 0 && !st.dlgOpen ? st : null;
  }, 5000);
}

// Ejecuta toda la batería E2E en Mozilla Firefox sobre el ZIP empaquetado de la extensión.
async function main() {
  const firefoxExe = process.argv[2] || DEFAULT_FIREFOX;
  const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'src', 'manifest.json'), 'utf8'));
  const pkgZip = path.join(ROOT, 'store', 'paquetes', `ChalaScrape_${manifest.version}.firefox.zip`);
  const buildZip = path.join(ROOT, 'dist', 'build', `ChalaScrape_${manifest.version}.firefox.zip`);
  const ffZip = fs.existsSync(pkgZip) ? pkgZip : buildZip;
  if (!fs.existsSync(ffZip)) throw new Error(`Falta paquete Firefox: ${pkgZip}`);

  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'chala-ff-e2e-'));
  const extDir = path.join(work, 'ext');
  const profDir = path.join(work, 'prof');
  const dlDir = path.join(work, 'downloads');
  fs.mkdirSync(extDir, { recursive: true });
  fs.mkdirSync(profDir, { recursive: true });
  fs.mkdirSync(dlDir, { recursive: true });

  execFileSync(path.join(process.env.SystemRoot || 'C:\\Windows', 'System32/tar.exe'), ['-xf', ffZip, '-C', extDir]);
  const { server, baseUrl, cookieLog } = await startTestServer();
  const mPort = await getFreePort();

  fs.writeFileSync(path.join(profDir, 'user.js'), [
    `user_pref("marionette.port", ${mPort});`,
    'user_pref("xpinstall.signatures.required", false);',
    'user_pref("extensions.webextensions.remote", false);',
    'user_pref("browser.download.folderList", 2);',
    `user_pref("browser.download.dir", ${JSON.stringify(dlDir)});`,
    'user_pref("browser.download.useDownloadDir", true);',
    'user_pref("browser.helperApps.neverAsk.saveToDisk", "text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,application/json");',
  ].join('\n'));

  const ff = spawn(firefoxExe, ['--headless', '--no-remote', '--marionette', '--profile', profDir], {
    stdio: ['ignore', 'ignore', 'ignore'],
    env: { ...process.env, MOZ_REMOTE_ALLOW_SYSTEM_ACCESS: '1' },
  });

  let failed = 0;
  const ok = (cond, name) => {
    console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}`);
    if (!cond) failed++;
  };

  try {
    const sock = await connectMarionette(mPort);
    const { nextMsg, call } = createMarionetteClient(sock);
    await nextMsg();
    await call('WebDriver:NewSession', { capabilities: {} });
    await call('Addon:Install', { path: extDir, temporary: true });

    // 1. Detección + paginación por fetch con cookies sin navegar la pestaña.
    await call('WebDriver:Navigate', { url: `${baseUrl}/fixtures/link-pages-1.html` });
    await call('WebDriver:ExecuteScript', { script: 'window.__ffStay = "intact";', args: [] });
    await clickExtensionAction(call);

    const initSt = await until(async () => {
      const v = (await call('WebDriver:ExecuteScript', { script: READ_PANEL, args: [] }))?.value;
      return v?.rows === 8 ? v : null;
    });
    ok(initSt?.rows === 8, `Firefox: detección inicial con un clic (${initSt?.rows || 0} filas)`);

    await call('WebDriver:ExecuteScript', {
      script: SIDEBAR_DOC + 'doc.getElementById("pickBtn").click();',
      args: [],
    });
    await sleep(350);
    await call('Marionette:SetContext', { value: 'content' });
    await call('WebDriver:ExecuteScript', {
      script: [
        'const a = document.querySelector(".next-link");',
        'a.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));',
        'a.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));',
      ].join('\n'),
      args: [],
    });

    await call('Marionette:SetContext', { value: 'chrome' });
    await until(async () => {
      const v = (await call('WebDriver:ExecuteScript', { script: READ_PANEL, args: [] }))?.value;
      return /Siguiente/i.test(v?.next || '') ? v : null;
    }, 5000);

    await call('WebDriver:ExecuteScript', {
      script: [
        SIDEBAR_DOC,
        'const d = doc.getElementById("delay"); d.value = "1.0";',
        'd.dispatchEvent(new doc.defaultView.Event("input"));',
        'doc.getElementById("runBtn").click();',
      ].join('\n'),
      args: [],
    });
    const seenBg = await until(async () => {
      const v = (await call('WebDriver:ExecuteScript', { script: READ_PANEL, args: [] }))?.value;
      return /descargando en segundo plano|downloading in background/i.test(v?.status || '');
    }, 5000, 100);
    const linkFinal = await until(async () => {
      const v = (await call('WebDriver:ExecuteScript', { script: READ_PANEL, args: [] }))?.value;
      return v && !v.running && parseInt(v.counts, 10) >= 24 ? v : null;
    }, 20000, 250);

    await call('Marionette:SetContext', { value: 'content' });
    const pageInfo = (await call('WebDriver:ExecuteScript', {
      script: 'return { href: location.href, marker: window.__ffStay };',
      args: [],
    }))?.value;
    const hasCookies = cookieLog.length === 2 &&
      cookieLog.every((c) => c.cookie.includes('ff_plain=yes1') && c.cookie.includes('ff_sess=secret999'));
    ok(
      Boolean(seenBg) &&
        parseInt(linkFinal?.counts || '0', 10) === 24 &&
        pageInfo?.href?.endsWith('/fixtures/link-pages-1.html') &&
        pageInfo?.marker === 'intact' &&
        hasCookies,
      `Firefox: fetch acumula 24 filas con cookies sin navegar y muestra descarga en segundo plano`,
    );

    // 2. Exportación CSV y XLSX reales en Firefox.
    await call('Marionette:SetContext', { value: 'chrome' });
    await call('WebDriver:ExecuteScript', { script: SIDEBAR_DOC + 'doc.getElementById("csvBtn").click();', args: [] });
    const csvName = await waitDownload(dlDir, '.csv');
    const csvBuf = csvName ? fs.readFileSync(path.join(dlDir, csvName)) : Buffer.alloc(0);
    ok(
      csvBuf[0] === 0xEF && csvBuf[1] === 0xBB && csvBuf[2] === 0xBF &&
        csvBuf.toString('utf8').trim().split(/\r?\n/).length === 25,
      `Firefox: CSV exportado con BOM y 24 filas (${csvName})`,
    );

    await call('WebDriver:ExecuteScript', { script: SIDEBAR_DOC + 'doc.getElementById("xlsxBtn").click();', args: [] });
    const xlsxName = await waitDownload(dlDir, '.xlsx');
    const wb = xlsxName ? XLSX.read(fs.readFileSync(path.join(dlDir, xlsxName))) : null;
    const xRows = wb ? XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { header: 1 }) : [];
    ok(xRows.length === 25 && xRows[24][0] === 'LP-24', `Firefox: XLSX exportado con 24 filas (${xlsxName})`);

    // 3. Modo scroll infinito en Firefox.
    await clearSidebar(call);
    await call('Marionette:SetContext', { value: 'content' });
    await call('WebDriver:Navigate', { url: `${baseUrl}/infinite-scroll.html` });
    await clickExtensionAction(call);
    const scrInit = await until(async () => {
      const v = (await call('WebDriver:ExecuteScript', { script: READ_PANEL, args: [] }))?.value;
      return v?.rows === 9 ? v : null;
    }, 8000);
    ok(scrInit?.rows === 9, `Firefox: infinite-scroll detecta 9 filas únicas iniciales (${scrInit?.rows || 0})`);
    await call('WebDriver:ExecuteScript', {
      script: [
        SIDEBAR_DOC,
        'const m = doc.getElementById("mode"); m.value = "scroll";',
        'm.dispatchEvent(new doc.defaultView.Event("change"));',
        'const d = doc.getElementById("delay"); d.value = "0.8";',
        'd.dispatchEvent(new doc.defaultView.Event("input"));',
        'doc.getElementById("runBtn").click();',
      ].join('\n'),
      args: [],
    });
    const scrFinal = await until(async () => {
      const v = (await call('WebDriver:ExecuteScript', { script: READ_PANEL, args: [] }))?.value;
      return v && !v.running && parseInt(v.counts, 10) >= 26 ? v : null;
    }, 20000, 250);
    ok(parseInt(scrFinal?.counts || '0', 10) === 26, `Firefox: modo scroll acumula 26 filas (${scrFinal?.counts})`);

    // 4. Botón sin href que navega: activeTab se revoca y aparece aviso errFirefoxActiveTab.
    await clearSidebar(call);
    await call('Marionette:SetContext', { value: 'content' });
    await call('WebDriver:Navigate', { url: `${baseUrl}/fixtures/btn-nav-1.html` });
    await clickExtensionAction(call);
    await until(async () => {
      const v = (await call('WebDriver:ExecuteScript', { script: READ_PANEL, args: [] }))?.value;
      return v?.rows === 8 ? v : null;
    }, 8000);
    await call('WebDriver:ExecuteScript', { script: SIDEBAR_DOC + 'doc.getElementById("pickBtn").click();', args: [] });
    await sleep(350);
    await call('Marionette:SetContext', { value: 'content' });
    await call('WebDriver:ExecuteScript', {
      script: [
        'const b = document.querySelector(".js-next");',
        'b.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));',
        'b.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));',
      ].join('\n'),
      args: [],
    });
    await call('Marionette:SetContext', { value: 'chrome' });
    await until(async () => {
      const v = (await call('WebDriver:ExecuteScript', { script: READ_PANEL, args: [] }))?.value;
      return /Siguiente/i.test(v?.next || '') ? v : null;
    }, 5000);
    await call('WebDriver:ExecuteScript', {
      script: [
        SIDEBAR_DOC,
        'const m = doc.getElementById("mode"); m.value = "next";',
        'm.dispatchEvent(new doc.defaultView.Event("change"));',
        'const d = doc.getElementById("delay"); d.value = "0.8";',
        'd.dispatchEvent(new doc.defaultView.Event("input"));',
        'doc.getElementById("runBtn").click();',
      ].join('\n'),
      args: [],
    });
    const ffWarn = await until(async () => {
      const v = (await call('WebDriver:ExecuteScript', { script: READ_PANEL, args: [] }))?.value;
      return v && !v.running ? v : null;
    }, 15000, 250);
    const hasFfMsg = /activeTab|página nueva|new page|Scroll infinito|Infinite scroll/i.test(ffWarn?.status || '') &&
      /Firefox/i.test(ffWarn?.status || '');
    ok(hasFfMsg && ffWarn?.rows === 8, `Firefox: botón sin href muestra errFirefoxActiveTab (${ffWarn?.status})`);

    sock.destroy();
  } catch (err) {
    ok(false, `excepción en E2E Firefox: ${err.message}`);
  } finally {
    ff.kill();
    server.close();
    try { fs.rmSync(work, { recursive: true, force: true }); } catch {}
  }

  console.log(failed ? `\n${failed} FALLARON` : '\ne2e-firefox: TODO OK');
  process.exit(failed ? 1 : 0);
}

main();
