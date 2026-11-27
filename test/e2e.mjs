// E2E real de ChalaScrape: lanza el navegador con perfil temporal, carga la extensión sin empaquetar
// por CDP (pipe), dispara el clic del icono y valida todos los escenarios sobre fixtures locales.
// Uso: node e2e.mjs <navegador.exe> <carpeta extensión> <carpeta de trabajo> [--live]
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import { createRequire } from 'node:module';
import path from 'node:path';

const require = createRequire(import.meta.url);
const XLSX = require(path.resolve(import.meta.dirname, '..', 'lib/xlsx.full.min.js'));

const args = process.argv.slice(2);
const liveMode = args.includes('--live');
const [exe, extDir, workDir] = args.filter((a) => a !== '--live');
const dlDir = path.join(workDir, 'downloads');
fs.rmSync(workDir, { recursive: true, force: true });
fs.mkdirSync(dlDir, { recursive: true });

// Lee el interruptor maestro directamente desde la extensión bajo prueba.
const configSrc = fs.readFileSync(path.join(extDir, 'sidepanel', 'config.js'), 'utf8');
const monetizationEnabled = /MONETIZATION_ENABLED\s*=\s*true\b/.test(configSrc);

// Servidor local para test/ (fixtures, demo.html e infinite-scroll.html) + segundo origen para cross-origin.
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
};
const mainSrv = http.createServer((req, res) => {
  const cleanUrl = (req.url || '/').split('?')[0].replace(/^\/+/, '');
  const full = path.resolve(extDir, 'test', cleanUrl);
  if (!full.startsWith(path.resolve(extDir, 'test')) || !fs.existsSync(full) || fs.statSync(full).isDirectory()) {
    res.writeHead(404);
    res.end('Not found');
    return;
  }
  let ctype = MIME[path.extname(full)] || 'text/html; charset=utf-8';
  if (cleanUrl === 'fixtures/latin1-pages-1.html' || cleanUrl === 'fixtures/latin1-pages-2.html') {
    ctype = 'text/html; charset=windows-1252';
  } else if (cleanUrl === 'fixtures/latin1-pages-3.html') {
    ctype = 'text/html'; // sin charset en header: debe usar <meta http-equiv="Content-Type">
  }
  res.writeHead(200, { 'Content-Type': ctype });
  fs.createReadStream(full).pipe(res);
});
const crossSrv = http.createServer((_req, res) => {
  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
  res.end('<!doctype html><table><tr><th>Externo</th></tr><tr><td>X1</td></tr><tr><td>X2</td></tr></table>');
});
await new Promise((r) => mainSrv.listen(0, '127.0.0.1', r));
await new Promise((r) => crossSrv.listen(0, '127.0.0.1', r));
const BASE_URL = `http://127.0.0.1:${mainSrv.address().port}`;
const CROSS_URL = `http://127.0.0.1:${crossSrv.address().port}/`;

const proc = spawn(exe, [
  `--user-data-dir=${path.join(workDir, 'profile')}`,
  '--remote-debugging-pipe', '--enable-unsafe-extension-debugging',
  '--no-first-run', '--no-default-browser-check', '--window-size=1300,900', 'about:blank',
], { stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'] });

let seq = 0;
let buf = '';
const pending = new Map();
const swLog = [];
const panelRequests = [];
let swSession = null;
let panelSession = null;
proc.stdio[4].setEncoding('utf8');
proc.stdio[4].on('data', (d) => {
  buf += d;
  for (let i; (i = buf.indexOf('\0')) >= 0;) {
    const m = JSON.parse(buf.slice(0, i));
    buf = buf.slice(i + 1);
    if (m.id) {
      const p = pending.get(m.id);
      pending.delete(m.id);
      m.error ? p.rej(new Error(`${p.method}: ${m.error.message}`)) : p.res(m.result);
    } else if (m.sessionId === panelSession && m.method === 'Network.requestWillBeSent') {
      panelRequests.push(m.params.request.url);
    } else if (m.sessionId === panelSession && m.method === 'Runtime.exceptionThrown') {
      swLog.push('[panel-exception] ' + (m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text));
    } else if (m.sessionId !== swSession) {
      // solo interesa la consola del service worker
    } else if (m.method === 'Runtime.consoleAPICalled' && ['error', 'warning'].includes(m.params.type)) {
      swLog.push(`[${m.params.type}] ` + m.params.args.map((a) => a.value ?? a.description).join(' '));
    } else if (m.method === 'Runtime.exceptionThrown') {
      swLog.push('[exception] ' + (m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text));
    }
  }
});

const send = (method, params = {}, sessionId) => new Promise((res, rej) => {
  const id = ++seq;
  pending.set(id, { res, rej, method });
  proc.stdio[3].write(JSON.stringify({ id, method, params, sessionId }) + '\0');
});
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms = 15000, step = 250) => {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(step)) {
    const v = await fn().catch(() => null);
    if (v) return v;
  }
  return null;
};
const targets = async () => (await send('Target.getTargets', { filter: [{}] })).targetInfos;
const attach = async (targetId) => {
  const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
  await send('Runtime.enable', {}, sessionId);
  return sessionId;
};
const ev = async (sessionId, expression, userGesture = false) => {
  const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, userGesture }, sessionId);
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
  return r.result.value;
};
const openTab = async (url) => {
  const { targetId } = await send('Target.createTarget', { url });
  const s = await attach(targetId);
  await until(() => ev(s, 'location.href !== "about:blank" && document.readyState === "complete"'), 30000);
  return { targetId, s };
};
const click = async (extId, page) => {
  const url = await ev(page.s, 'location.href');
  const tab = (await targets()).find((t) => t.type === 'tab' && t.url === url);
  if (!tab) throw new Error('sin target tab para ' + url);
  await send('Extensions.triggerAction', { id: extId, targetId: tab.targetId });
};

let failed = 0;
const ok = (cond, name) => { console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}`); if (!cond) failed++; };
const PANEL = `(() => { const $ = (i) => document.getElementById(i); return {
  status: $('status').textContent, detectMs: Number($('status').dataset.detectMs || 0),
  counts: $('counts').textContent, plan: $('planBtn').textContent,
  notice: $('notice').hidden ? '' : $('notice').textContent,
  autoHidden: $('autoModeBtn').hidden,
  rows: document.querySelectorAll('#grid tbody tr').length,
  heads: [...document.querySelectorAll('#grid thead input')].map((i) => i.value),
  first: [...document.querySelectorAll('#grid tbody tr:first-child td')].map((t) => t.textContent.slice(0, 40)),
  next: $('nextLabel').textContent, running: $('detectBtn').disabled, lang: document.documentElement.lang }; })()`;
const putIdbScript = (dataset) => `new Promise((res, rej) => {
  const req = indexedDB.open('ChalaScrapeDB', 1);
  req.onupgradeneeded = () => { if (!req.result.objectStoreNames.contains('dataset')) req.result.createObjectStore('dataset'); };
  req.onsuccess = () => {
    const db = req.result;
    const tx = db.transaction('dataset', 'readwrite');
    tx.objectStore('dataset').put(${JSON.stringify(dataset)}, 'current');
    tx.oncomplete = () => { db.close(); res(true); };
    tx.onerror = () => { db.close(); rej(tx.error); };
  };
  req.onerror = () => rej(req.error);
})`;
const IDB_DATA = `new Promise((res, rej) => {
  const req = indexedDB.open('ChalaScrapeDB', 1);
  req.onsuccess = () => {
    const db = req.result;
    const g = db.transaction('dataset', 'readonly').objectStore('dataset').get('current');
    g.onsuccess = () => { db.close(); res(g.result || null); };
    g.onerror = () => { db.close(); rej(g.error); };
  };
  req.onerror = () => rej(req.error);
})`;

// Limpia el panel (confirmando #confirmDlg si estaba abierto), abre la URL y dispara clic del icono.
async function resetAndDetect(extId, P, url, expectedRows = null) {
  for (let attempt = 0; attempt < 2; attempt++) {
    await until(() => ev(P, `!document.getElementById('clearBtn').disabled`), 4000);
    await ev(P, `document.getElementById('clearBtn').click()`);
    await until(() => ev(P, `document.getElementById('confirmDlg').open || document.querySelectorAll('#grid tbody tr').length === 0`), 2000);
    if (await ev(P, `document.getElementById('confirmDlg').open`)) {
      await ev(P, `document.getElementById('confirmOk').click()`);
    }
    const okClear = await until(
      async () => (await ev(P, PANEL)).rows === 0 && !(await ev(P, `document.getElementById('confirmDlg').open`)),
      4000
    );
    if (okClear) break;
  }
  const tab = await openTab(url);
  await click(extId, tab);
  const st = await until(async () => {
    const v = await ev(P, PANEL);
    if (expectedRows != null) return v.rows === expectedRows ? v : null;
    return v.rows > 0 || v.notice || /No se detect|No repeating/i.test(v.status) ? v : null;
  }, 8000) || await ev(P, PANEL);
  return { tab, st };
}

const timer = setTimeout(() => { console.log('FAIL  tiempo agotado (180 s)'); proc.kill(); process.exit(2); }, 180000);
try {
  const ver = await send('Browser.getVersion');
  console.log('navegador:', ver.product);
  const { id: extId } = await send('Extensions.loadUnpacked', { path: extDir });
  console.log('extensión cargada, id:', extId);

  const sw = await until(async () => (await targets()).find((t) => t.type === 'service_worker' && t.url.includes(extId)));
  ok(!!sw, 'service worker registrado');
  if (sw) swSession = await attach(sw.targetId);

  // --- 1. Regresión de books.html + exportación + paginación ---
  const books = await openTab(`${BASE_URL}/fixtures/books.html`);
  await click(extId, books);
  const panelT = await until(async () => (await targets()).find((t) => t.url.startsWith(`chrome-extension://${extId}/sidepanel/`)));
  ok(!!panelT, `el clic en el icono abre el panel lateral (target ${panelT?.type})`);
  if (!panelT) throw new Error('sin panel');
  const P = await attach(panelT.targetId);
  panelSession = P;
  await send('Network.enable', {}, P);

  let st = await until(async () => { const v = await ev(P, PANEL); return v.rows === 20 ? v : null; }) || await ev(P, PANEL);
  ok(st.rows === 20, `un clic: detecta los 20 libros (${st.rows})`);

  const booksIdb = await ev(P, IDB_DATA);
  const expectedColKeys = [
    '>article.product_pod>div.image_container>a>img.thumbnail@src',
    '>article.product_pod>div.image_container>a@href',
    '>article.product_pod>h3>a',
    '>article.product_pod>h3>a@href',
    '>article.product_pod>div.product_price>p.price_color',
    '>article.product_pod>div.product_price>p.instock',
    '>article.product_pod>div.product_price>form>button.btn',
  ];
  ok(booksIdb?.group?.key === 'li.col-xs-6' &&
    JSON.stringify(booksIdb?.cols?.map((c) => c.key)) === JSON.stringify(expectedColKeys),
    'regresión v1.1.0: books.html conserva exactamente group.key y col.key');

  // Paginación de 3 páginas en books.html (60 libros).
  await ev(P, `document.getElementById('pickBtn').click()`);
  await sleep(500);
  await ev(books.s, `(() => { const a = document.querySelector('li.next a');
    a.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
    a.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })); })()`);
  st = await until(async () => { const v = await ev(P, PANEL); return /next/i.test(v.next) ? v : null; }, 5000) || await ev(P, PANEL);
  ok(/next/i.test(st.next), `botón "Siguiente" elegido sin navegar (${st.next})`);
  await ev(P, `(() => {
    const m = document.getElementById('mode'); m.value = 'next'; m.dispatchEvent(new Event('change'));
    const d = document.getElementById('delay'); d.value = '1.5'; d.dispatchEvent(new Event('input'));
    document.getElementById('runBtn').click();
  })()`);
  await until(async () => !(await ev(P, PANEL)).running && (await ev(P, PANEL)).rows >= 60, 30000, 400);
  st = await ev(P, PANEL);
  ok(parseInt(st.counts, 10) === 60, `paginación en fixture books.html acumula 60 libros (${st.counts})`);

  // Exportaciones CSV/XLSX/JSON/TSV sobre las 60 filas acumuladas.
  await send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: dlDir });
  await ev(P, `document.getElementById('csvBtn').click()`);
  let file = await until(async () => fs.readdirSync(dlDir).find((f) => f.endsWith('.csv')));
  const csv = file ? fs.readFileSync(path.join(dlDir, file)) : Buffer.alloc(0);
  ok(csv[0] === 0xEF && csv[1] === 0xBB && csv[2] === 0xBF && csv.toString('utf8').trim().split('\r\n').length === 61,
    `CSV descargado con BOM y 60 filas (${file})`);

  if (!monetizationEnabled) {
    const uiCheck = await ev(P, `(() => ({
      planHidden: document.getElementById('planBtn').offsetParent === null,
      proTagsVisible: [...document.querySelectorAll('.pro-tag')].filter((e) => e.offsetParent !== null).length,
      buyHref: document.getElementById('licBuy').getAttribute('href'),
      dlgOpen: document.getElementById('licenseDlg').open,
    }))()`);
    ok(uiCheck.planHidden && uiCheck.proTagsVisible === 0 && !uiCheck.buyHref && !uiCheck.dlgOpen,
      'modo gratuito: insignia, etiquetas Pro y enlace de compra ocultos');
    await ev(P, `document.getElementById('xlsxBtn').click()`);
    file = await until(async () => fs.readdirSync(dlDir).find((f) => f.endsWith('.xlsx')));
    const xl = file ? fs.readFileSync(path.join(dlDir, file)) : Buffer.alloc(0);
    ok(xl[0] === 0x50 && xl[1] === 0x4B && xl.length > 5000, `XLSX descargado sin modal (${file})`);
  }
  await ev(P, `document.getElementById('jsonBtn').click()`);
  const jsonFile = await until(async () => fs.readdirSync(dlDir).find((f) => f.endsWith('.json')));
  const jsonRows = jsonFile ? JSON.parse(fs.readFileSync(path.join(dlDir, jsonFile), 'utf8')) : [];
  ok(Array.isArray(jsonRows) && jsonRows.length === 60, `JSON descargado (${jsonFile}, ${jsonRows.length} filas)`);

  const copyRect = await ev(P, `(() => {
    const el = document.getElementById('copyBtn'); el.scrollIntoView();
    const r = el.getBoundingClientRect();
    return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
  })()`);
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: copyRect.x, y: copyRect.y, button: 'left', clickCount: 1 }, P);
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: copyRect.x, y: copyRect.y, button: 'left', clickCount: 1 }, P);
  const copiedSt = await until(async () => {
    const s = await ev(P, `document.getElementById('status').textContent`);
    return /^Copiadas 60 filas|^Copied 60 rows/i.test(s) ? s : null;
  }, 5000) || await ev(P, `document.getElementById('status').textContent`);
  ok(/^Copiadas 60 filas|^Copied 60 rows/i.test(copiedSt), `copiar TSV al portapapeles (${copiedSt})`);
  const externalReqs = panelRequests.filter((u) => /^https?:/i.test(u));
  ok(externalReqs.length === 0, `cero peticiones externas desde el panel (${externalReqs.length})`);

  // --- 2. Clases Tailwind / hash (huella estructural) ---
  ({ st } = await resetAndDetect(extId, P, `${BASE_URL}/fixtures/tailwind-hash.html`, 8));
  ok(st.rows === 8 && st.heads.length >= 4 && !st.heads.some((h) => /css |sc |bg |p 4/i.test(h)),
    `tailwind-hash.html: detecta 8 tarjetas por huella estructural (${st.counts})`);

  // --- 3. Rejilla ARIA con columnheader ---
  ({ st } = await resetAndDetect(extId, P, `${BASE_URL}/fixtures/aria-grid.html`, 6));
  ok(st.rows === 6 && st.heads.slice(0, 2).join('|') === 'Código|Artículo',
    `aria-grid.html: 6 filas con cabeceras ARIA (${st.heads.join(' | ')})`);

  // --- 4. Tabla hecha solo con div sin roles ---
  ({ st } = await resetAndDetect(extId, P, `${BASE_URL}/fixtures/div-table.html`, 6));
  ok(st.rows === 6 && st.heads.length === 4,
    `div-table.html: detecta 6 filas de 4 columnas (${st.counts})`);

  // --- 5. Shadow DOM abierto ---
  const shadowRes = await resetAndDetect(extId, P, `${BASE_URL}/fixtures/shadow-dom.html`, 6);
  const shadowMarked = await ev(shadowRes.tab.s,
    `Boolean(document.getElementById('host').shadowRoot.querySelector('[data-chalascrape="container"]'))`);
  ok(shadowRes.st.rows === 6 && shadowMarked,
    `shadow-dom.html: detecta 6 tarjetas y resalta dentro de Shadow DOM abierto`);

  // --- 6. iframe del mismo origen ---
  const iframeRes = await resetAndDetect(extId, P, `${BASE_URL}/fixtures/iframe-host.html`, 8);
  const iframeIdb = await ev(P, IDB_DATA);
  ok(iframeRes.st.rows === 8 && iframeRes.st.heads[0] === 'País' && iframeIdb?.group?.frameId > 0,
    `iframe-host.html: detecta tabla de 8 filas en iframe (frameId=${iframeIdb?.group?.frameId})`);

  // --- 7. iframe de otro origen (aviso claro sin permisos) ---
  const crossRes = await resetAndDetect(extId, P, `${BASE_URL}/fixtures/iframe-cross.html?remote=${encodeURIComponent(CROSS_URL)}`);
  ok(crossRes.st.rows === 0 && /iframe/i.test(crossRes.st.notice),
    `iframe-cross.html: muestra aviso de iframe de otro origen ("${crossRes.st.notice}")`);

  // --- 8. Selección manual del contenedor + volver a automático ---
  const demoRes = await resetAndDetect(extId, P, `${BASE_URL}/demo.html`, 12);
  ok(demoRes.st.rows === 12 && demoRes.st.autoHidden, `demo.html: modo automático detecta 12 tarjetas`);
  await ev(P, `document.getElementById('pickContainerBtn').click()`);
  await sleep(400);
  await ev(demoRes.tab.s, `(() => {
    const td = document.querySelector('#branches td');
    td.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
    td.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
  })()`);
  st = await until(async () => { const v = await ev(P, PANEL); return v.rows === 6 && !v.autoHidden ? v : null; }, 5000) || await ev(P, PANEL);
  const manualIdb = await ev(P, IDB_DATA);
  ok(st.rows === 6 && !st.autoHidden && manualIdb?.group?.manual === true && typeof manualIdb?.group?.sel === 'string',
    `selección manual: elige tabla de 6 sucursales con selector serializable (${manualIdb?.group?.sel})`);
  await ev(P, `document.getElementById('autoModeBtn').click()`);
  st = await until(async () => { const v = await ev(P, PANEL); return v.rows === 12 && v.autoHidden ? v : null; }, 5000) || await ev(P, PANEL);
  ok(st.rows === 12 && st.autoHidden, `volver a automático: recupera 12 tarjetas`);

  // --- 9. Lista virtualizada (ventana deslizante): dedupe ON (42) y dedupe OFF (45) ---
  await resetAndDetect(extId, P, `${BASE_URL}/fixtures/virtual-list.html`, 9);
  await ev(P, `(() => {
    const m = document.getElementById('mode'); m.value = 'scroll'; m.dispatchEvent(new Event('change'));
    const dl = document.getElementById('delay'); dl.value = '1.5'; dl.dispatchEvent(new Event('input'));
    document.getElementById('runBtn').click();
  })()`);
  await until(async () => !(await ev(P, PANEL)).running && /^(Listo|Done):/i.test((await ev(P, PANEL)).status), 45000, 300);
  st = await ev(P, PANEL);
  ok(parseInt(st.counts, 10) === 42, `lista virtualizada con dedupe=true acumula 42 filas únicas (${st.counts})`);

  await ev(P, `(() => { const d = document.getElementById('dedupe'); d.checked = false; d.dispatchEvent(new Event('change')); })()`);
  await resetAndDetect(extId, P, `${BASE_URL}/fixtures/virtual-list.html`, 10);
  await ev(P, `(() => {
    const m = document.getElementById('mode'); m.value = 'scroll'; m.dispatchEvent(new Event('change'));
    const dl = document.getElementById('delay'); dl.value = '1.5'; dl.dispatchEvent(new Event('input'));
    document.getElementById('runBtn').click();
  })()`);
  await until(async () => !(await ev(P, PANEL)).running && /^(Listo|Done):/i.test((await ev(P, PANEL)).status), 45000, 300);
  st = await ev(P, PANEL);
  ok(parseInt(st.counts, 10) === 45, `lista virtualizada con dedupe=false acumula las 45 filas sin perder ni duplicar (${st.counts})`);

  // --- 10. Scroll infinito acumulativo + diálogo propio #confirmDlg ---
  await resetAndDetect(extId, P, `${BASE_URL}/infinite-scroll.html`, 10);
  await ev(P, `(() => {
    const m = document.getElementById('mode'); m.value = 'scroll'; m.dispatchEvent(new Event('change'));
    const dl = document.getElementById('delay'); dl.value = '1.5'; dl.dispatchEvent(new Event('input'));
    document.getElementById('runBtn').click();
  })()`);
  await until(async () => !(await ev(P, PANEL)).running && /^(Listo|Done):/i.test((await ev(P, PANEL)).status), 30000, 300);
  st = await ev(P, PANEL);
  ok(parseInt(st.counts, 10) === 30, `infinite-scroll.html con dedupe=false acumula 30 filas (${st.counts})`);

  await ev(P, `(() => { const d = document.getElementById('dedupe'); d.checked = true; d.dispatchEvent(new Event('change')); })()`);
  await until(() => ev(P, `document.getElementById('confirmDlg').open`), 4000);
  await ev(P, `document.getElementById('confirmCancel').click()`);
  await until(async () => !(await ev(P, `document.getElementById('confirmDlg').open`)), 4000);
  ok(parseInt((await ev(P, PANEL)).counts, 10) === 30, 'cancelar diálogo dedupe mantiene 30 filas');

  await ev(P, `(() => { const d = document.getElementById('dedupe'); d.checked = false; d.dispatchEvent(new Event('change')); })()`);
  await sleep(150);
  await ev(P, `(() => { const d = document.getElementById('dedupe'); d.checked = true; d.dispatchEvent(new Event('change')); })()`);
  ok(await until(() => ev(P, `document.getElementById('confirmDlg').open`), 4000), 'segundo diálogo dedupe abierto');
  await ev(P, `document.getElementById('confirmOk').click()`);
  await until(async () => !(await ev(P, `document.getElementById('confirmDlg').open`)) &&
    parseInt((await ev(P, PANEL)).counts, 10) === 26, 4000);
  const acceptCounts = (await ev(P, PANEL)).counts;
  ok(parseInt(acceptCounts, 10) === 26, `aceptar diálogo dedupe depura a 26 filas únicas (${acceptCounts})`);

  // --- 11. iframe paginado con recarga de URL (pág. 1 -> 3 = 24 filas) ---
  const ipRes = await resetAndDetect(extId, P, `${BASE_URL}/fixtures/iframe-paged-host.html`, 8);
  const ipIdb = await ev(P, IDB_DATA);
  ok(ipRes.st.rows === 8 && ipIdb?.group?.frameSel === '#dataFrame' &&
    /\/fixtures\/iframe-paged-table\.html$/.test(ipIdb?.group?.frameUrl || ''),
    `iframe-paged-host.html: guarda frameSel=${ipIdb?.group?.frameSel} y frameUrl=${ipIdb?.group?.frameUrl}`);
  await ev(P, `document.getElementById('pickBtn').click()`);
  await sleep(500);
  await ev(ipRes.tab.s, `(() => {
    const doc = document.getElementById('dataFrame').contentDocument;
    const a = doc.querySelector('a.next-page');
    a.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
    a.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
  })()`);
  st = await until(async () => { const v = await ev(P, PANEL); return /Siguiente|next/i.test(v.next) ? v : null; }, 5000) || await ev(P, PANEL);
  ok(/Siguiente|next/i.test(st.next), `iframe-paged: botón "Siguiente" seleccionado dentro del iframe (${st.next})`);
  await ev(P, `(() => {
    const m = document.getElementById('mode'); m.value = 'next'; m.dispatchEvent(new Event('change'));
    const d = document.getElementById('delay'); d.value = '1.5'; d.dispatchEvent(new Event('input'));
    document.getElementById('runBtn').click();
  })()`);
  await until(async () => {
    const v = await ev(P, PANEL);
    return !v.running && parseInt(v.counts, 10) >= 24 && /^(Listo|Done):/i.test(v.status);
  }, 30000, 400);
  st = await ev(P, PANEL);
  const ipFinalIdb = await ev(P, IDB_DATA);
  ok(parseInt(st.counts, 10) === 24 && ipFinalIdb?.rows?.[23]?.[0] === 'P3-8',
    `iframe-paged-host.html: pagina dentro del iframe hasta pág. 3 y acumula 24 filas (${st.counts})`);

  // --- 12. Duplicados en la misma página: aviso con dedupe ON y preservación con dedupe OFF ---
  await ev(P, `(() => { const d = document.getElementById('dedupe'); if (!d.checked) { d.checked = true; d.dispatchEvent(new Event('change')); } })()`);
  await sleep(100);
  const dupOn = await resetAndDetect(extId, P, `${BASE_URL}/fixtures/duplicates.html`, 4);
  ok(parseInt(dupOn.st.counts, 10) === 4 && /1 fila duplicada omitida|1 duplicate row skipped/i.test(dupOn.st.status),
    `duplicates.html con dedupe=true: conserva 4 filas y avisa ("${dupOn.st.status}")`);
  await ev(P, `(() => { const d = document.getElementById('dedupe'); d.checked = false; d.dispatchEvent(new Event('change')); })()`);
  await sleep(100);
  const dupOff = await resetAndDetect(extId, P, `${BASE_URL}/fixtures/duplicates.html`, 5);
  ok(parseInt(dupOff.st.counts, 10) === 5 && !/(omitida|skipped)/i.test(dupOff.st.status),
    `duplicates.html con dedupe=false: conserva las 5 filas ("${dupOff.st.status}")`);
  await ev(P, `(() => { const d = document.getElementById('dedupe'); d.checked = true; d.dispatchEvent(new Event('change')); })()`);
  await sleep(100);
  if (await ev(P, `document.getElementById('confirmDlg').open`)) {
    await ev(P, `document.getElementById('confirmOk').click()`);
    await until(async () => !(await ev(P, `document.getElementById('confirmDlg').open`)), 3000);
  }

  // --- 13. keyVersion por comparación de claves: v1 books compatible vs v1 li.d-flex incompatible ---
  await resetAndDetect(extId, P, `${BASE_URL}/fixtures/books.html`, 20);
  await ev(P, `(() => { const m = document.getElementById('mode'); m.value = 'next'; m.dispatchEvent(new Event('change')); })()`);
  await sleep(100);
  await ev(P, putIdbScript({
    cols: expectedColKeys.map((key, idx) => ({ key, name: `Col ${idx + 1}` })),
    rows: [['thumb.jpg', 'b1.html', 'Libro v1', 'b1.html', '£10.00', 'In stock', 'Add']],
    hidden: [],
    group: { sel: '#books', key: 'li.col-xs-6', frameId: 0 },
    next: { sel: 'li.next>a', tag: 'a', cls: '', label: 'next' },
    acc: false,
    keyVersion: 1,
  }));
  await ev(P, 'location.reload()');
  await until(() => ev(P, `document.readyState === 'complete' && document.querySelectorAll('#grid tbody tr').length === 1`), 5000);
  st = await ev(P, PANEL);
  ok(!st.notice, `v1 books restaurado sin aviso warnKeyVersion (notice="${st.notice}")`);
  await ev(P, `(() => {
    const m = document.getElementById('mode'); m.value = 'next'; m.dispatchEvent(new Event('change'));
    const d = document.getElementById('delay'); d.value = '1.0'; d.dispatchEvent(new Event('input'));
    document.getElementById('runBtn').click();
  })()`);
  await until(async () => {
    const v = await ev(P, PANEL);
    return !v.running && parseInt(v.counts, 10) >= 40 && /^(Listo|Done):/i.test(v.status);
  }, 25000, 400);
  const v1UpgradedIdb = await ev(P, IDB_DATA);
  st = await ev(P, PANEL);
  ok(!st.notice && parseInt(st.counts, 10) >= 40 && v1UpgradedIdb?.keyVersion === 2,
    `v1 books pagina sin aviso y actualiza a keyVersion=2 (${st.counts})`);

  await resetAndDetect(extId, P, `${BASE_URL}/fixtures/books.html`, 20);
  await ev(P, putIdbScript({
    cols: [{ key: '>li.d-flex>span', name: 'Item' }],
    rows: [['Item Bootstrap 1'], ['Item Bootstrap 2']],
    hidden: [],
    group: { sel: '#books', key: 'li.col-xs-6', frameId: 0 },
    next: { sel: 'li.next>a', tag: 'a', cls: '', label: 'next' },
    acc: false,
    keyVersion: 1,
  }));
  await ev(P, 'location.reload()');
  await until(() => ev(P, `document.readyState === 'complete' && document.querySelectorAll('#grid tbody tr').length === 2`), 5000);
  await until(async () => Boolean((await ev(P, PANEL)).notice), 4000);
  await ev(P, `document.getElementById('runBtn').click()`);
  await sleep(300);
  st = await ev(P, PANEL);
  ok(Boolean(st.notice) && parseInt(st.counts, 10) === 2,
    `v1 con clave tipo li.d-flex muestra warnKeyVersion y bloquea mezcla ("${st.notice}")`);

  // --- 14. Benchmark DOM grande (~20k nodos + shadow roots) ---
  const largeRes = await resetAndDetect(extId, P, `${BASE_URL}/fixtures/large-dom.html`);
  const largeNodes = await ev(largeRes.tab.s, 'window.__totalNodes');
  await until(async () => parseInt((await ev(P, PANEL)).counts, 10) === 300, 10000);
  st = await ev(P, PANEL);
  ok(largeNodes >= 20000 && parseInt(st.counts, 10) === 300,
    `large-dom.html: ${largeNodes} nodos, 300 filas detectadas en ${st.detectMs} ms`);
  console.log(`BENCHMARK large-dom.html: totalNodes=${largeNodes}, findCandidatesMs=${st.detectMs}`);

  // --- 15. Limpieza de tipos por columna y verificación SheetJS en .xlsx ---
  await resetAndDetect(extId, P, `${BASE_URL}/fixtures/typed-data.html`, 3);
  const ambigCount = await ev(P, `document.querySelectorAll('#grid th .col-ambig:not([hidden])').length`);
  ok(ambigCount === 2, `typed-data.html: detecta 2 columnas ambiguas (${ambigCount})`);

  await ev(P, `(() => {
    const selects = [...document.querySelectorAll('#grid th select.col-type')];
    selects[6].value = 'number:es';
    selects[6].dispatchEvent(new Event('change'));
    selects[7].value = 'date:dmy';
    selects[7].dispatchEvent(new Event('change'));
  })()`);
  await until(async () => (await ev(P, `document.querySelectorAll('#grid th .col-ambig:not([hidden])').length`)) === 0, 3000);
  const ambigAfter = await ev(P, `document.querySelectorAll('#grid th .col-ambig:not([hidden])').length`);
  const typedIdb = await ev(P, IDB_DATA);
  ok(ambigAfter === 0 && typedIdb?.rows?.[0]?.[3] === 'RD$ 1,250.00' && typedIdb?.rows?.[0]?.[4] === '15%',
    `typed-data.html: resuelve ambigüedad y conserva texto original en IndexedDB`);

  for (const f of fs.readdirSync(dlDir)) if (f.endsWith('.xlsx')) fs.unlinkSync(path.join(dlDir, f));
  await ev(P, `document.getElementById('xlsxBtn').click()`, true);
  const typedXlsxName = await until(async () => fs.readdirSync(dlDir).find((f) => f.endsWith('.xlsx')));
  const typedBuf = typedXlsxName ? fs.readFileSync(path.join(dlDir, typedXlsxName)) : Buffer.alloc(0);
  const wbTyped = XLSX.read(typedBuf, { type: 'buffer' });
  const shTyped = wbTyped.Sheets.ChalaScrape;
  const wbTypedDates = XLSX.read(typedBuf, { type: 'buffer', cellDates: true });
  const shTypedDates = wbTypedDates.Sheets.ChalaScrape;
  const xlsxTypedOk = Boolean(
    shTyped &&
    shTyped.A2?.t === 's' && shTyped.A2?.v === '00123' &&
    shTyped.B2?.t === 's' && shTyped.B2?.v === '4111111111111111' &&
    shTyped.C2?.t === 's' && shTyped.C2?.v === '809-555-1234' &&
    shTyped.D2?.t === 'n' && shTyped.D2?.v === 1250 &&
    shTyped.D4?.t === 'n' && shTyped.D4?.v === -250 &&
    shTyped.E2?.t === 'n' && shTyped.E2?.v === 0.15 &&
    shTyped.E3?.t === 'n' && shTyped.E3?.v === 0.155 &&
    shTyped.F2?.t === 'n' && shTyped.F2?.v === 46353 &&
    shTyped.G2?.t === 'n' && shTyped.G2?.v === 1234 &&
    shTypedDates.F2?.v?.toISOString().slice(0, 10) === '2026-11-27' &&
    shTypedDates.H2?.v?.toISOString().slice(0, 10) === '2026-06-05'
  );
  ok(xlsxTypedOk, `typed-data.html: .xlsx tipado verificado con SheetJS (${typedXlsxName})`);

  await ev(P, `(() => { const ct = document.getElementById('cleanTypes'); ct.checked = false; ct.dispatchEvent(new Event('change')); })()`);
  await sleep(100);
  for (const f of fs.readdirSync(dlDir)) if (f.endsWith('.xlsx')) fs.unlinkSync(path.join(dlDir, f));
  await ev(P, `document.getElementById('xlsxBtn').click()`, true);
  const rawXlsxName = await until(async () => fs.readdirSync(dlDir).find((f) => f.endsWith('.xlsx')));
  const rawBuf = rawXlsxName ? fs.readFileSync(path.join(dlDir, rawXlsxName)) : Buffer.alloc(0);
  const shRaw = XLSX.read(rawBuf, { type: 'buffer' }).Sheets.ChalaScrape;
  ok(Boolean(shRaw && shRaw.D2?.t === 's' && shRaw.D2?.v === 'RD$ 1,250.00' && shRaw.F2?.t === 's' && shRaw.F2?.v === '27/11/2026' && shRaw.G2?.t === 's' && shRaw.G2?.v === '1.234'),
    `typed-data.html: con cleanTypes=false exporta texto original sin pérdida (${rawXlsxName})`);
  await ev(P, `(() => { const ct = document.getElementById('cleanTypes'); ct.checked = true; ct.dispatchEvent(new Event('change')); })()`);

  // --- 16. Plantillas por sitio: guardar, banner no automático, aplicar, paginar, fallback y export/import XSS ---
  const tplBooks = await resetAndDetect(extId, P, `${BASE_URL}/fixtures/books.html`, 20);
  await ev(P, `(() => {
    const inp = document.querySelectorAll('#grid thead input')[2];
    inp.value = 'Libro';
    inp.dispatchEvent(new Event('change'));
  })()`);
  await ev(P, `document.getElementById('pickBtn').click()`);
  await sleep(400);
  await ev(
    tplBooks.tab.s,
    `(() => {
      const a = document.querySelector('li.next a');
      a.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
      a.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
    })()`
  );
  await until(async () => /next/i.test((await ev(P, PANEL)).next), 4000);
  await ev(P, `document.getElementById('saveTplBtn').click()`);
  await until(() => ev(P, `document.getElementById('tplDlg').open`), 3000);
  await ev(P, `(() => {
    document.getElementById('tplName').value = 'Books Demo';
    document.getElementById('tplPattern').value = '${BASE_URL}/fixtures/books.html*';
    document.getElementById('tplSaveConfirm').click();
  })()`);
  await until(async () => !(await ev(P, `document.getElementById('tplDlg').open`)), 3000);

  // Recarga books.html y valida que NO aplica en silencio, sino que muestra #tplBanner; al pulsar Aplicar renombra y pagina a 60.
  await resetAndDetect(extId, P, `${BASE_URL}/fixtures/books.html`, 20);
  const bannerState = await until(async () => await ev(P, `(() => {
    const b = document.getElementById('tplBanner');
    return !b.hidden ? document.getElementById('tplBannerText').textContent : null;
  })()`), 4000);
  st = await ev(P, PANEL);
  ok(Boolean(bannerState) && bannerState.includes('Books Demo') && !st.heads.includes('Libro') && !/next/i.test(st.next),
    `plantillas: muestra aviso sin aplicar en silencio ("${bannerState}")`);

  await ev(P, `document.getElementById('applyTplBtn').click()`);
  await until(async () => {
    const v = await ev(P, PANEL);
    return v.heads.includes('Libro') && /next/i.test(v.next);
  }, 5000);
  st = await ev(P, PANEL);
  ok(st.heads.includes('Libro') && /next/i.test(st.next),
    `plantillas: aplicar con 1 clic restaura cabecera "Libro" y botón "next"`);

  await ev(P, `(() => {
    const m = document.getElementById('mode'); m.value = 'next'; m.dispatchEvent(new Event('change'));
    const d = document.getElementById('delay'); d.value = '1.5'; d.dispatchEvent(new Event('input'));
    document.getElementById('runBtn').click();
  })()`);
  await until(async () => !(await ev(P, PANEL)).running && parseInt((await ev(P, PANEL)).counts, 10) >= 60, 30000, 400);
  st = await ev(P, PANEL);
  ok(parseInt(st.counts, 10) === 60, `plantillas: pagina con plantilla aplicada hasta 60 libros (${st.counts})`);

  // Export/import JSON de ida y vuelta + XSS literal en nombre + fallback con selector inexistente.
  for (const f of fs.readdirSync(dlDir)) if (f.endsWith('.json')) fs.unlinkSync(path.join(dlDir, f));
  await ev(P, `document.getElementById('exportTplBtn').click()`, true);
  const tplJsonName = await until(async () => fs.readdirSync(dlDir).find((f) => f.endsWith('.json')));
  const tplBundle = tplJsonName ? JSON.parse(fs.readFileSync(path.join(dlDir, tplJsonName), 'utf8')) : null;
  ok(tplBundle?.schemaVersion === 1 && tplBundle?.templates?.length === 1 && tplBundle.templates[0].name === 'Books Demo',
    `plantillas: exporta JSON válido (${tplJsonName})`);

  const xssName = '<img src=x onerror="window.__xss=1">';
  const brokenTpl = {
    ...tplBundle.templates[0],
    name: xssName,
    urlPattern: `${BASE_URL}/fixtures/books.html*`,
    group: { sel: '#no-existe-contenedor', key: 'li.nope', frameSel: '', frameUrl: '', manual: false },
  };
  const importPath = path.join(workDir, 'import-templates.json');
  fs.writeFileSync(importPath, JSON.stringify({ schemaVersion: 1, templates: [brokenTpl] }), 'utf8');

  const docNode = await send('DOM.getDocument', {}, P);
  const fileNode = await send('DOM.querySelector', { nodeId: docNode.root.nodeId, selector: '#importTplFile' }, P);
  await send('DOM.setFileInputFiles', { nodeId: fileNode.nodeId, files: [importPath] }, P);
  await until(async () => await ev(P, `document.querySelectorAll('#tplList .tpl-item').length === 2`), 4000);
  const xssCheck = await ev(P, `(() => ({
    xss: window.__xss,
    names: [...document.querySelectorAll('#tplList .tpl-item-name')].map((e) => e.textContent),
  }))()`);
  ok(xssCheck.xss === undefined && xssCheck.names.includes(xssName),
    `plantillas: importa JSON con texto literal seguro sin XSS (${xssCheck.names[1]})`);

  // Aplica la plantilla rota en el listado y verifica fallback automático con aviso claro.
  await resetAndDetect(extId, P, `${BASE_URL}/fixtures/books.html`, 20);
  await ev(P, `document.querySelectorAll('#tplList .tpl-item button.primary')[1].click()`);
  const fallbackSt = await until(async () => {
    const v = await ev(P, PANEL);
    return /ya no coincide|no longer matches/i.test(v.status) ? v : null;
  }, 6000) || await ev(P, PANEL);
  ok(/ya no coincide|no longer matches/i.test(fallbackSt.status) && fallbackSt.rows === 20,
    `plantillas: si el selector falla, avisa y vuelve a autodetección (${fallbackSt.status})`);

  // Aviso de privacidad al exportar plantilla con parámetro sensible (?token=abc).
  const sensPath = path.join(workDir, 'import-sensitive.json');
  fs.writeFileSync(sensPath, JSON.stringify({
    schemaVersion: 1,
    templates: [{ ...tplBundle.templates[0], name: 'Con Token', urlPattern: `${BASE_URL}/fixtures/books.html?token=abc` }],
  }), 'utf8');
  const docNode2 = await send('DOM.getDocument', {}, P);
  const fileNode2 = await send('DOM.querySelector', { nodeId: docNode2.root.nodeId, selector: '#importTplFile' }, P);
  await send('DOM.setFileInputFiles', { nodeId: fileNode2.nodeId, files: [sensPath] }, P);
  await until(async () => await ev(P, `document.querySelectorAll('#tplList .tpl-item').length === 3`), 4000);
  for (const f of fs.readdirSync(dlDir)) if (f.endsWith('.json')) fs.unlinkSync(path.join(dlDir, f));
  await ev(P, `document.getElementById('exportTplBtn').click()`, true);
  const warnOpen = await until(() => ev(P, `document.getElementById('confirmDlg').open`), 3000);
  const warnText = await ev(P, `document.getElementById('confirmMsg').textContent`);
  await ev(P, `document.getElementById('confirmCancel').click()`);
  await until(async () => !(await ev(P, `document.getElementById('confirmDlg').open`)), 3000);
  await sleep(150);
  const noneAfterCancel = fs.readdirSync(dlDir).filter((f) => f.endsWith('.json')).length === 0;
  ok(Boolean(warnOpen) && /token/i.test(warnText) && noneAfterCancel,
    `plantillas: export con parámetro ?token= muestra aviso y cancelar evita descarga`);
  await ev(P, `document.getElementById('exportTplBtn').click()`, true);
  await until(() => ev(P, `document.getElementById('confirmDlg').open`), 3000);
  await ev(P, `document.getElementById('confirmOk').click()`);
  const sensJsonName = await until(async () => fs.readdirSync(dlDir).find((f) => f.endsWith('.json')));
  ok(Boolean(sensJsonName), `plantillas: confirmar aviso permite exportar JSON (${sensJsonName})`);

  // --- Paginación por fetch del mismo origen sin navegar la pestaña (3 páginas) ---
  const { tab: linkTab } = await resetAndDetect(extId, P, `${BASE_URL}/fixtures/link-pages-1.html`, 8);
  await ev(linkTab.s, `window.__stayOnPage1 = 'intact'`);
  await ev(P, `document.getElementById('pickBtn').click()`);
  await sleep(400);
  await ev(linkTab.s, `(() => { const a = document.querySelector('.next-link');
    a.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
    a.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })); })()`);
  await until(() => ev(P, PANEL).then((v) => /Siguiente/i.test(v.next)), 5000);
  await ev(P, `(() => {
    const m = document.getElementById('mode'); m.value = 'next'; m.dispatchEvent(new Event('change'));
    const d = document.getElementById('delay'); d.value = '1.0'; d.dispatchEvent(new Event('input'));
    document.getElementById('runBtn').click();
  })()`);
  const seenFetchStatus = await until(
    async () => /descargando en segundo plano|downloading in background/i.test((await ev(P, PANEL)).status),
    5000,
    100,
  );
  await until(async () => !(await ev(P, PANEL)).running && parseInt((await ev(P, PANEL)).counts, 10) >= 24, 20000, 300);
  const linkSt = await ev(P, PANEL);
  const linkPageState = await ev(linkTab.s, `({ href: location.href, marker: window.__stayOnPage1 })`);
  ok(
    Boolean(seenFetchStatus) &&
      parseInt(linkSt.counts, 10) === 24 &&
      linkPageState.href.endsWith('/fixtures/link-pages-1.html') &&
      linkPageState.marker === 'intact',
    `link-pages: fetch mismo origen acumula 24 filas sin navegar y muestra descarga en segundo plano (${linkSt.counts})`,
  );

  // --- Codificación windows-1252 vía Content-Type y <meta http-equiv="Content-Type"> ---
  const { tab: latinTab } = await resetAndDetect(extId, P, `${BASE_URL}/fixtures/latin1-pages-1.html`, 4);
  await ev(P, `document.getElementById('pickBtn').click()`);
  await sleep(400);
  await ev(latinTab.s, `(() => { const a = document.querySelector('.next-link');
    a.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
    a.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })); })()`);
  await until(() => ev(P, PANEL).then((v) => /Siguiente/i.test(v.next)), 5000);
  await ev(P, `(() => {
    const d = document.getElementById('delay'); d.value = '0.8'; d.dispatchEvent(new Event('input'));
    document.getElementById('runBtn').click();
  })()`);
  await until(async () => !(await ev(P, PANEL)).running && parseInt((await ev(P, PANEL)).counts, 10) >= 12, 20000, 300);
  const latinIdb = await ev(P, IDB_DATA);
  const latinEndHref = await ev(latinTab.s, `location.href`);
  const expectedLatin2And3 = [
    ['L5', 'España y León', '14,50 €'],
    ['L6', 'Canción de cuna', '15,50 €'],
    ['L7', 'Corazón de melón', '16,50 €'],
    ['L8', 'Muñeca de paño', '17,50 €'],
    ['L9', 'Señal de tránsito', '18,50 €'],
    ['L10', 'Diseño gráfico', '19,50 €'],
    ['L11', 'Peña folclórica', '20,50 €'],
    ['L12', 'Año nuevo', '21,50 €'],
  ];
  const actualLatin2And3 = (latinIdb?.rows || []).slice(4).map((r) => [r[0], r[1], r[2]]);
  ok(
    latinEndHref.endsWith('/fixtures/latin1-pages-1.html') &&
      JSON.stringify(actualLatin2And3) === JSON.stringify(expectedLatin2And3),
    'latin1-pages (windows-1252): páginas 2 y 3 coinciden carácter por carácter sin navegar',
  );

  // --- Calidad de fetch: precios rellenados con JS (< 50 % campos llenos) cae a modo clic ---
  const { tab: jsTab } = await resetAndDetect(extId, P, `${BASE_URL}/fixtures/js-price-1.html`, 6);
  await ev(P, `document.getElementById('pickBtn').click()`);
  await sleep(400);
  await ev(jsTab.s, `(() => { const a = document.querySelector('.next-link');
    a.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
    a.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })); })()`);
  await until(() => ev(P, PANEL).then((v) => /Siguiente/i.test(v.next)), 5000);
  await ev(P, `(() => {
    const d = document.getElementById('delay'); d.value = '1.0'; d.dispatchEvent(new Event('input'));
    document.getElementById('runBtn').click();
  })()`);
  const seenJsFallback = await until(
    async () => /requiere JavaScript|requires JavaScript/i.test((await ev(P, PANEL)).status),
    6000,
    100,
  );
  await until(async () => !(await ev(P, PANEL)).running && parseInt((await ev(P, PANEL)).counts, 10) >= 18, 25000, 300);
  const jsIdb = await ev(P, IDB_DATA);
  const allPopulated = (jsIdb?.rows || []).length === 18 &&
    jsIdb.rows.every((r) => /^\$\d+\.\d{2}$/.test(r[1]) && r[2] === 'Disponible');
  ok(
    Boolean(seenJsFallback) && allPopulated,
    `js-price: densidad < 50% en fetch cambia a modo clic y extrae 18 filas completas`,
  );

  // --- Opcional --live: sitios reales ---
  if (liveMode) {
    const liveBooks = await resetAndDetect(extId, P, 'https://books.toscrape.com/', 20);
    const liveBooksIdb = await ev(P, IDB_DATA);
    const liveBookKeys = liveBooksIdb?.cols?.map((c) => c.key) || [];
    console.log(`LIVE books.toscrape.com: rows=${liveBooks.st.rows}, cols=${liveBookKeys.length}, groupKey=${liveBooksIdb?.group?.key}, keys=${liveBookKeys.join(', ')}`);
    ok(liveBooks.st.rows === 20 && liveBooksIdb?.group?.key === 'li.col-xs-6' &&
      JSON.stringify(liveBookKeys) === JSON.stringify(expectedColKeys),
      `--live books.toscrape.com coincide con v1.1.0 (20 filas, 7 cols, li.col-xs-6)`);
    const liveWiki = await resetAndDetect(extId, P, 'https://es.wikipedia.org/wiki/Anexo:Pa%C3%ADses_y_territorios_dependientes_por_poblaci%C3%B3n');
    const liveWikiIdb = await ev(P, IDB_DATA);
    console.log(`LIVE Wikipedia: counts="${liveWiki.st.counts}", groupKey=${liveWikiIdb?.group?.key}, cols=${liveWikiIdb?.cols?.map((c) => c.key).join(', ')}`);
    ok(parseInt(liveWiki.st.counts, 10) >= 200, `--live Wikipedia: ${liveWiki.st.counts}`);
  }
} catch (e) {
  ok(false, 'excepción: ' + e.message);
}
console.log('consola del service worker:', swLog.length ? '\n  ' + swLog.join('\n  ') : 'sin errores');
console.log(failed ? `\n${failed} FALLARON` : '\nTODO OK');
clearTimeout(timer);
mainSrv.close();
crossSrv.close();
await send('Browser.close').catch(() => {});
setTimeout(() => { proc.kill(); process.exit(failed ? 1 : 0); }, 1500);
