// ChalaScrape — panel lateral: vista previa editable, paginación automática y exportación.
import { MONETIZATION_ENABLED } from './config.js';
import {
  EXPORT_CHUNK_SIZE,
  buildCsvAsync,
  buildJsonAsync,
  buildTsvAsync,
  buildXlsxAsync,
  copyTextToClipboard,
  needsLargeExportConfirm,
} from './export.js';
import { initLicense, isPro, openLicense } from './license.js';
import { selectScrollRows } from './scroll.js';
import { clearDataset, loadAndMigrate, saveDataset, saveSettings } from './storage.js';

const FREE_ROWS = 50;     // tope de filas por archivo en el plan Free
const PREVIEW_ROWS = 100; // filas que se pintan en la vista previa

const t = (k, ...subs) => chrome.i18n.getMessage(k, subs.map(String));
const $ = (id) => document.getElementById(id);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Las filas viven en IndexedDB (storage.js) y las preferencias en chrome.storage.local.
let state = {
  cols: [],
  rows: [],
  hidden: [],
  group: null,
  next: null,
  mode: 'next',
  delay: 2,
  dedupe: true,
  acc: false,
};
let pro = isPro();
let tabId = null;
let running = false;
let exporting = false;
let seen = new Set(); // firmas de filas ya acumuladas (evita duplicados entre páginas / scrolls)
let lastBatchSigs = [];
let scrollOffset = 0;
let headKey = null;
let saveQueue = Promise.resolve();

const status = (text) => { $('status').textContent = text; };

// Muestra un mensaje claro si IndexedDB o storage.local alcanza su límite de cuota.
function handleStorageError(err) {
  status(t(err?.code === 'QUOTA' ? 'errQuota' : 'errStorage'));
}

// Persiste el dataset en IndexedDB en orden secuencial para evitar carreras entre páginas.
function saveDatasetState() {
  const snapshot = {
    cols: state.cols,
    rows: state.rows,
    hidden: state.hidden,
    group: state.group,
    next: state.next,
    acc: state.acc,
  };
  saveQueue = saveQueue.then(() => saveDataset(snapshot)).catch(handleStorageError);
  return saveQueue;
}

// Persiste únicamente las preferencias livianas del panel en chrome.storage.local.
function saveSettingsState() {
  return saveSettings({ mode: state.mode, delay: state.delay, dedupe: state.dedupe }).catch(handleStorageError);
}

// ---------- Comunicación con la pestaña (vía background.js) ----------

const clickedTab = async () => (await chrome.storage.session.get('clickedTab')).clickedTab;

// Pestaña activa de la ventana; si el navegador no la resuelve desde el panel, la última donde se hizo clic en el icono.
async function activeTab() {
  const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  return tab?.id ?? clickedTab();
}

async function toTab(payload) {
  tabId ??= await activeTab();
  if (tabId == null) throw new Error('no se encontró la pestaña');
  const res = await chrome.runtime.sendMessage({ toTab: tabId, payload });
  if (res === undefined) throw new Error('sin respuesta del service worker');
  if (res?.error) throw new Error(res.error);
  return res;
}

// Mensaje para el usuario + detalle técnico del navegador (útil para soporte).
const noAccess = (e) => status(`${t('errNoAccess')} [${e.message}]`);

// ---------- Datos ----------

// Firma independiente del orden y de columnas vacías: sigue valiendo cuando aparecen columnas nuevas.
const sig = (row) => state.cols.map((c, i) => (row[i] ? `${c.key}\u0001${row[i]}` : '')).filter(Boolean).join('\u0002');

function uniqueName(name) {
  const base = name || t('colDefault');
  let out = base;
  for (let n = 2; state.cols.some((c) => c.name === out); n++) out = `${base} ${n}`;
  return out;
}

// Integra una extracción { cols, rows } alineando por clave de columna. Devuelve cuántas filas nuevas entraron.
function merge(res, replace = false, { scroll = false } = {}) {
  if (replace) {
    Object.assign(state, { cols: [], rows: [], hidden: [], acc: false });
    seen = new Set();
    lastBatchSigs = [];
    scrollOffset = 0;
  }
  const map = res.cols.map((c) => {
    if (state.hidden.includes(c.key)) return -1;
    const i = state.cols.findIndex((x) => x.key === c.key);
    return i >= 0 ? i : state.cols.push({ key: c.key, name: uniqueName(c.name) }) - 1;
  });

  const mapped = [];
  for (const src of res.rows) {
    const row = Array(state.cols.length).fill('');
    src.forEach((v, j) => { if (map[j] >= 0) row[map[j]] = v; });
    const s = sig(row);
    if (s) mapped.push([row, s]);
  }

  let candidate = mapped;
  if (!replace && scroll) {
    const selected = selectScrollRows(mapped, scrollOffset, lastBatchSigs);
    scrollOffset = selected.nextOffset;
    lastBatchSigs = selected.nextSigs;
    candidate = selected.items;
  } else {
    const sigs = mapped.map(([, s]) => s);
    // En paginación por botón con "Quitar duplicados" apagado, corta si la página repite exactamente el lote previo.
    if (!replace && !state.dedupe && sigs.length === lastBatchSigs.length &&
      sigs.every((x, i) => x === lastBatchSigs[i])) {
      return 0;
    }
    scrollOffset = mapped.length;
    lastBatchSigs = sigs;
  }

  // En reemplazo o modo "next" con dedupe=true conserva duplicados legítimos dentro del mismo lote nuevo.
  const fresh = [];
  for (const [row, s] of candidate) {
    if (state.dedupe) {
      if (!seen.has(s)) fresh.push([row, s]);
    } else {
      fresh.push([row, s]);
    }
  }

  for (const [row, s] of fresh) {
    state.rows.push(row);
    seen.add(s);
  }
  return fresh.length;
}

// Elimina filas repetidas ya presentes cuando el usuario reactiva "Quitar duplicados".
function dedupeExistingRows() {
  const nextRows = [];
  const nextSeen = new Set();
  for (const row of state.rows) {
    const s = sig(row);
    if (!s || nextSeen.has(s)) continue;
    nextSeen.add(s);
    nextRows.push(row);
  }
  state.rows = nextRows;
  seen = nextSeen;
}

function deleteCol(i) {
  state.hidden.push(state.cols[i].key);
  state.cols.splice(i, 1);
  state.rows.forEach((r) => r.splice(i, 1));
  if (state.dedupe) dedupeExistingRows();
  else seen = new Set(state.rows.map(sig));
  render();
  saveDatasetState();
}

// Muestra el modal propio de confirmación y resuelve con true si el usuario acepta o false si cancela.
function askConfirm(message) {
  const dlg = $('confirmDlg');
  const okBtn = $('confirmOk');
  const cancelBtn = $('confirmCancel');
  if (dlg.open) dlg.close();
  $('confirmMsg').textContent = message;

  return new Promise((resolve) => {
    let done = false;
    const finish = (accepted) => {
      if (done) return;
      done = true;
      okBtn.removeEventListener('click', onOk);
      cancelBtn.removeEventListener('click', onCancel);
      dlg.removeEventListener('cancel', onDialogCancel);
      dlg.removeEventListener('close', onClose);
      if (dlg.open) dlg.close();
      resolve(accepted);
    };
    const onOk = () => finish(true);
    const onCancel = () => finish(false);
    const onDialogCancel = (e) => { e.preventDefault(); finish(false); };
    const onClose = () => finish(false);

    okBtn.addEventListener('click', onOk);
    cancelBtn.addEventListener('click', onCancel);
    dlg.addEventListener('cancel', onDialogCancel);
    dlg.addEventListener('close', onClose);
    dlg.showModal();
  });
}

const okToDiscard = async () => !state.acc || askConfirm(t('confirmReplace'));

// ---------- Vista ----------

function renderHead() {
  const tr = document.createElement('tr');
  state.cols.forEach((col, i) => {
    const th = document.createElement('th');
    const input = document.createElement('input');
    const del = document.createElement('button');
    const label = () => {
      input.value = col.name;
      del.title = t('deleteCol', col.name);
      del.setAttribute('aria-label', del.title);
    };
    input.setAttribute('aria-label', t('renameCol'));
    input.addEventListener('change', () => {
      col.name = input.value.trim() || col.name;
      label();
      saveDatasetState();
    });
    del.type = 'button';
    del.className = 'col-del';
    del.textContent = '×';
    del.addEventListener('click', () => deleteCol(i));
    label();
    th.append(input, del);
    tr.append(th);
  });
  $('grid').tHead.replaceChildren(tr);
}

function render() {
  const { cols, rows } = state;
  // El encabezado solo se reconstruye si cambian las columnas, para no pisar un renombrado en curso.
  const key = cols.map((c) => c.key).join('\u0002');
  if (key !== headKey) {
    headKey = key;
    renderHead();
  }
  $('grid').tBodies[0].replaceChildren(...rows.slice(0, PREVIEW_ROWS).map((row) => {
    const tr = document.createElement('tr');
    cols.forEach((_, i) => {
      const td = document.createElement('td');
      td.textContent = td.title = row[i] ?? '';
      tr.append(td);
    });
    return tr;
  }));

  const has = rows.length > 0;
  $('empty').hidden = has;
  $('tableWrap').hidden = !has;
  $('counts').textContent = has ? t('counts', rows.length, cols.length) : '';
  $('more').textContent = rows.length > PREVIEW_ROWS ? t('previewMore', PREVIEW_ROWS, rows.length) : '';

  const hasPro = isPro();
  document.body.classList.toggle('is-pro', hasPro);
  document.body.classList.toggle('monetization-off', !MONETIZATION_ENABLED);
  $('planBtn').hidden = !MONETIZATION_ENABLED;
  if (MONETIZATION_ENABLED) $('planBtn').textContent = t(hasPro ? 'planPro' : 'planFree');
  $('mode').value = state.mode;
  $('delay').value = state.delay;
  $('delayOut').textContent = `${Number(state.delay).toFixed(1)} s`;
  $('dedupe').checked = state.dedupe;
  $('nextRow').hidden = state.mode !== 'next';
  $('nextLabel').textContent = state.next ? `${t('nextPicked')}: ${state.next.label || state.next.tag}` : t('nextNone');
  $('runBtn').textContent = t(running ? 'stop' : 'start');
  const busy = running || exporting;
  for (const id of ['detectBtn', 'cycleBtn', 'pickBtn', 'clearBtn', 'mode', 'dedupe']) $(id).disabled = busy;
  $('runBtn').disabled = exporting;
  $('csvBtn').disabled = $('xlsxBtn').disabled = $('jsonBtn').disabled = $('copyBtn').disabled = !has || busy;
}

// ---------- Detección ----------

// onTab: pestaña donde se acaba de hacer clic en el icono; sin él, "Detectar" usa la pestaña activa
// y "Cambiar selección" sigue en la última detectada.
async function detect(type, onTab) {
  if (!(await okToDiscard())) return;
  if (type === 'detect') tabId = onTab ?? null;
  try {
    const res = await toTab({ type });
    merge(res, true);
    state.group = res.group;
    status(res.total ? t('statusGroup', res.index + 1, res.total) : t('statusNone'));
  } catch (e) {
    noAccess(e);
  }
  render();
  saveDatasetState();
}

async function clearAll() {
  if (!(await okToDiscard())) return;
  merge({ cols: [], rows: [] }, true);
  state.group = state.next = null;
  status('');
  render();
  saveQueue = saveQueue.then(() => clearDataset()).catch(handleStorageError);
  toTab({ type: 'clear' }).catch(() => {});
}

// ---------- Paginación automática ----------

async function pickNext() {
  try {
    await toTab({ type: 'pickNext' });
    status(t('statusPicking'));
  } catch (e) {
    noAccess(e);
  }
}

async function waitLoaded() {
  for (let i = 0; i < 40; i++) { // máx. ~12 s
    if ((await chrome.tabs.get(tabId)).status === 'complete') return;
    await sleep(300);
  }
}

async function run() {
  if (running) { running = false; return; }
  if (!isPro()) return openLicense();
  if (!state.group) return status(t('statusNone'));
  if (state.mode === 'next' && !state.next) return status(t('errPickNext'));

  running = true;
  render();
  let page = 1;
  let empty = 0;
  try {
    while (running) {
      if (state.mode === 'next') {
        // Si el clic navega, la respuesta puede cortarse: se asume que avanzó y lo confirma la extracción.
        const r = await toTab({ type: 'clickNext', next: state.next }).catch(() => ({}));
        if (r?.done) break;
      } else {
        await toTab({ type: 'scroll', group: state.group });
      }
      await sleep(state.delay * 1000);
      await waitLoaded();
      if (!running) break;
      const added = merge(await toTab({ type: 'extract', group: state.group }), false, { scroll: state.mode === 'scroll' });
      state.acc = true;
      render();
      saveDatasetState();
      status(t('statusPage', ++page, state.rows.length));
      empty = added ? 0 : empty + 1;
      // Sin filas nuevas = fin (el scroll infinito recibe un segundo intento por si la carga fue lenta).
      if (empty >= (state.mode === 'next' ? 1 : 2)) break;
    }
    status(t('statusDone', state.rows.length));
  } catch (e) {
    status(`${t('errRun')} [${e.message}]`);
  }
  running = false;
  render();
}

// ---------- Exportación ----------

function download(blob, filename) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
}

// Exporta las filas a CSV, Excel (.xlsx) o JSON procesando por lotes y mostrando progreso en datasets grandes.
async function exportFile(kind) {
  if (exporting) return;
  const hasPro = isPro();
  if (kind === 'xlsx' && !hasPro) return openLicense();
  const rows = hasPro ? state.rows : state.rows.slice(0, FREE_ROWS);

  if (needsLargeExportConfirm(kind, rows.length) && !(await askConfirm(t('confirmLargeXlsx', rows.length)))) {
    return;
  }

  const showProgress = rows.length > EXPORT_CHUNK_SIZE;
  const progressBar = $('exportProgress');
  const onProgress = (done, total, stage) => {
    if (!showProgress) return;
    progressBar.hidden = false;
    progressBar.value = total ? Math.round((done / total) * 100) : 100;
    status(stage === 'write' ? t('exportWriting') : t('exportProgress', done, total));
  };

  exporting = true;
  render();
  try {
    const name = `chalascrape-${new Date().toLocaleDateString('sv')}`;
    if (kind === 'xlsx') {
      const data = await buildXlsxAsync(XLSX, state.cols, rows, { onProgress });
      download(
        new Blob([data], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }),
        `${name}.xlsx`
      );
    } else if (kind === 'json') {
      const jsonText = await buildJsonAsync(state.cols, rows, { onProgress });
      download(new Blob([jsonText], { type: 'application/json;charset=utf-8' }), `${name}.json`);
    } else {
      const csvText = await buildCsvAsync(XLSX, state.cols, rows, { onProgress });
      download(new Blob([csvText], { type: 'text/csv;charset=utf-8' }), `${name}.csv`);
    }

    if (!hasPro && state.rows.length > FREE_ROWS) {
      status(t('freeLimit', FREE_ROWS, state.rows.length));
    } else if (showProgress) {
      status(t('exportDone', rows.length));
    }
  } finally {
    exporting = false;
    progressBar.hidden = true;
    progressBar.value = 0;
    render();
  }
}

// Copia la tabla actual en formato TSV al portapapeles para pegarla directo en Excel o Google Sheets.
async function copyTable() {
  if (exporting) return;
  const hasPro = isPro();
  const rows = hasPro ? state.rows : state.rows.slice(0, FREE_ROWS);
  if (!rows.length) return;
  if (needsLargeExportConfirm('tsv', rows.length) && !(await askConfirm(t('confirmLargeTsv', rows.length)))) {
    return;
  }

  const showProgress = rows.length > EXPORT_CHUNK_SIZE;
  const progressBar = $('exportProgress');
  const onProgress = (done, total) => {
    if (!showProgress) return;
    progressBar.hidden = false;
    progressBar.value = total ? Math.round((done / total) * 100) : 100;
    status(t('exportProgress', done, total));
  };

  exporting = true;
  render();
  try {
    const tsv = await buildTsvAsync(state.cols, rows, { onProgress });
    await copyTextToClipboard(tsv);
    status(t('copiedTsv', rows.length));
  } catch {
    status(t('errCopy'));
  } finally {
    exporting = false;
    progressBar.hidden = true;
    progressBar.value = 0;
    render();
  }
}

// ---------- Inicio ----------

async function init() {
  document.documentElement.lang = chrome.i18n.getUILanguage();
  for (const el of document.querySelectorAll('[data-i18n]')) el.textContent = t(el.dataset.i18n);

  $('detectBtn').addEventListener('click', () => detect('detect'));
  $('cycleBtn').addEventListener('click', () => detect('cycle'));
  $('clearBtn').addEventListener('click', clearAll);
  $('pickBtn').addEventListener('click', pickNext);
  $('runBtn').addEventListener('click', run);
  $('csvBtn').addEventListener('click', () => exportFile('csv'));
  $('xlsxBtn').addEventListener('click', () => exportFile('xlsx'));
  $('jsonBtn').addEventListener('click', () => exportFile('json'));
  $('copyBtn').addEventListener('click', copyTable);
  if (MONETIZATION_ENABLED) {
    $('planBtn').title = t('planTitle');
    $('planBtn').addEventListener('click', openLicense);
  }
  $('mode').addEventListener('change', (e) => {
    state.mode = e.target.value;
    render();
    saveSettingsState();
  });
  $('delay').addEventListener('input', (e) => {
    state.delay = Number(e.target.value);
    render();
    saveSettingsState();
  });
  $('dedupe').addEventListener('change', async (e) => {
    state.dedupe = e.target.checked;
    if (state.dedupe && state.rows.length > 0 && (await askConfirm(t('confirmDedupe')))) {
      dedupeExistingRows();
      saveDatasetState();
    }
    render();
    saveSettingsState();
  });

  // El content script avisa directo al panel cuando el usuario elige (o cancela) el botón "Siguiente".
  chrome.runtime.onMessage.addListener((msg) => {
    // Clic en el icono con el panel ya abierto: detecta en esa pestaña, salvo que haya un acumulado que cuidar.
    if (msg?.type === 'actionClicked' && !running && !state.acc) detect('detect', msg.tabId);
    if (msg?.type !== 'nextPicked') return;
    if (msg.next) state.next = msg.next;
    status('');
    render();
    saveDatasetState();
  });

  await initLicense((isProNow) => { pro = isProNow; render(); });

  try {
    const { settings, dataset } = await loadAndMigrate();
    state = { ...state, ...settings, ...dataset };
    seen = new Set(state.rows.map(sig));
    lastBatchSigs = state.rows.map(sig);
    scrollOffset = state.rows.length;
    if (state.rows.length) {
      status(t('statusRestored'));
      render();
      return;
    }
  } catch (err) {
    handleStorageError(err);
  }
  await detect('detect', await clickedTab()); // un solo clic: el icono abre el panel y ya detecta
}

init();
