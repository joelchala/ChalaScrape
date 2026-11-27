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
import {
  KEY_VERSION,
  areColumnKeysCompatible,
  clearDataset,
  loadAndMigrate,
  saveDataset,
  saveSettings,
} from './storage.js';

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
  keyVersion: KEY_VERSION,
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
let allCandidates = [];
let candIdx = 0;
let keyVersionMismatch = false;
let crossOriginNotice = false;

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
    keyVersion: state.keyVersion ?? KEY_VERSION,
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

async function toTab(payload, frameId = state.group?.frameId ?? 0) {
  tabId ??= await activeTab();
  if (tabId == null) throw new Error('no se encontró la pestaña');
  const res = await chrome.runtime.sendMessage({ toTab: tabId, frameId, payload });
  if (res === undefined) throw new Error('sin respuesta del service worker');
  if (res?.error) throw new Error(res.error);
  return res;
}

// Envía una orden a todos los frames del mismo origen accesibles en la pestaña activa.
async function toAllFrames(payload) {
  tabId ??= await activeTab();
  if (tabId == null) throw new Error('no se encontró la pestaña');
  const res = await chrome.runtime.sendMessage({ toAllFrames: tabId, payload });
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

// Formatea el sufijo de filas duplicadas omitidas para mostrarlo en el estado.
function formatDupSuffix(skipped) {
  if (!skipped) return '';
  return ` (${skipped === 1 ? t('dupSkippedOne') : t('dupSkippedMany', skipped)})`;
}

// Integra una extracción { cols, rows } alineando por clave de columna. Devuelve { added, skipped }.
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
      return { added: 0, skipped: 0 };
    }
    scrollOffset = mapped.length;
    lastBatchSigs = sigs;
  }

  const fresh = [];
  let skipped = 0;
  for (const [row, s] of candidate) {
    if (state.dedupe) {
      if (!seen.has(s)) {
        seen.add(s);
        fresh.push([row, s]);
      } else {
        skipped++;
      }
    } else {
      fresh.push([row, s]);
    }
  }

  for (const [row, s] of fresh) {
    state.rows.push(row);
    if (!state.dedupe) seen.add(s);
  }
  return { added: fresh.length, skipped };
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
  for (const id of ['detectBtn', 'cycleBtn', 'pickContainerBtn', 'autoModeBtn', 'pickBtn', 'clearBtn', 'mode', 'dedupe']) {
    $(id).disabled = busy;
  }
  $('autoModeBtn').hidden = !state.group?.manual;
  $('runBtn').disabled = exporting;
  $('csvBtn').disabled = $('xlsxBtn').disabled = $('jsonBtn').disabled = $('copyBtn').disabled = !has || busy;

  const notices = [];
  if (keyVersionMismatch) notices.push(t('warnKeyVersion'));
  if (crossOriginNotice) notices.push(t('warnCrossOrigin'));
  $('notice').textContent = notices.join(' ');
  $('notice').hidden = notices.length === 0;
}

// ---------- Detección ----------

// Resuelve el frameId actual de un grupo guardado usando su selector persistente o URL sin query/hash.
async function resolveGroupFrameId(group) {
  if (!group) return 0;
  if (!group.frameSel && !group.frameUrl) return group.frameId ?? 0;
  for (let i = 0; i < 15; i++) {
    try {
      const res = await toAllFrames({ type: 'frameInfo' });
      const frames = res?.frames || [];
      const bySel = group.frameSel ? frames.find((f) => f.data?.frameSel === group.frameSel) : null;
      const byUrl = !bySel && group.frameUrl ? frames.find((f) => f.data?.frameUrl === group.frameUrl) : null;
      const match = bySel || byUrl;
      if (match && (match.data?.readyState === 'complete' || i === 14)) {
        group.frameId = match.frameId;
        return match.frameId;
      }
    } catch {
      // Si el iframe está recargando, reintentamos tras una pausa breve.
    }
    await sleep(150);
  }
  return group.frameId ?? 0;
}

// Resalta y extrae un candidato concreto entre los detectados en todos los frames.
async function selectCandidate(index) {
  const cand = allCandidates[index];
  if (!cand) return;
  await toAllFrames({ type: 'clear' }).catch(() => {});
  const res = await toTab({ type: 'selectGroup', group: { sel: cand.sel, key: cand.key } }, cand.frameId);
  const { skipped } = merge(res, true);
  state.group = res.group
    ? {
      sel: res.group.sel,
      key: res.group.key,
      frameId: cand.frameId,
      frameSel: cand.frameSel || '',
      frameUrl: cand.frameUrl || '',
    }
    : null;
  state.keyVersion = KEY_VERSION;
  keyVersionMismatch = false;
  status(
    res.group ? `${t('statusGroup', index + 1, allCandidates.length)}${formatDupSuffix(skipped)}` : t('statusNone')
  );
}

// onTab: pestaña donde se acaba de hacer clic en el icono; sin él, "Detectar" usa la pestaña activa
// y "Cambiar selección" sigue en la última detectada.
async function detect(type, onTab) {
  if (!(await okToDiscard())) return;
  if (type === 'detect') tabId = onTab ?? null;
  try {
    if (type === 'detect') {
      const res = await toAllFrames({ type: 'detectAll' });
      const list = [];
      let cross = 0;
      let detectMs = 0;
      for (const f of res.frames || []) {
        cross += f.data?.crossOriginIframes || 0;
        detectMs = Math.max(detectMs, f.data?.elapsedMs || 0);
        const frameSel = f.data?.frameSel || '';
        const frameUrl = f.data?.frameUrl || '';
        for (const c of f.data?.candidates || []) {
          list.push({ ...c, frameId: f.frameId, frameSel, frameUrl });
        }
      }
      $('status').dataset.detectMs = String(detectMs);
      allCandidates = list.sort((a, b) => (b.score || 0) - (a.score || 0)).slice(0, 12);
      candIdx = 0;
      crossOriginNotice = cross > 0;
      if (allCandidates.length) {
        await selectCandidate(0);
      } else {
        await toAllFrames({ type: 'clear' }).catch(() => {});
        merge({ cols: [], rows: [] }, true);
        state.group = null;
        state.keyVersion = KEY_VERSION;
        keyVersionMismatch = false;
        status(t('statusNone'));
      }
    } else if (allCandidates.length) {
      candIdx = (candIdx + 1) % allCandidates.length;
      await selectCandidate(candIdx);
    } else {
      const res = await toTab({ type: 'cycle' });
      const { skipped } = merge(res, true);
      state.group = res.group ? { ...res.group, frameId: state.group?.frameId ?? 0 } : null;
      state.keyVersion = KEY_VERSION;
      keyVersionMismatch = false;
      status(res.total ? `${t('statusGroup', res.index + 1, res.total)}${formatDupSuffix(skipped)}` : t('statusNone'));
    }
  } catch (e) {
    noAccess(e);
  }
  render();
  saveDatasetState();
}

// Activa la selección manual de contenedor en todos los frames accesibles de la pestaña.
async function pickContainer() {
  try {
    await toAllFrames({ type: 'pickContainer' });
    status(t('statusPickContainer'));
  } catch (e) {
    noAccess(e);
  }
}

async function clearAll() {
  if (!(await okToDiscard())) return;
  merge({ cols: [], rows: [] }, true);
  state.group = state.next = null;
  state.keyVersion = KEY_VERSION;
  allCandidates = [];
  candIdx = 0;
  keyVersionMismatch = false;
  crossOriginNotice = false;
  status('');
  render();
  saveQueue = saveQueue.then(() => clearDataset()).catch(handleStorageError);
  toAllFrames({ type: 'clear' }).catch(() => {});
}

// ---------- Paginación automática ----------

async function pickNext() {
  try {
    const frameId = await resolveGroupFrameId(state.group);
    await toTab({ type: 'pickNext' }, frameId);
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

// Verifica si las claves de un dataset restaurado coinciden con las actuales antes de permitir paginar.
async function ensureCompatibleKeyVersion(extracted) {
  if ((state.keyVersion ?? 1) === KEY_VERSION) return true;
  if (areColumnKeysCompatible(state.cols, extracted?.cols)) {
    state.keyVersion = KEY_VERSION;
    keyVersionMismatch = false;
    return true;
  }
  keyVersionMismatch = true;
  status(t('warnKeyVersion'));
  render();
  return false;
}

async function run() {
  if (running) { running = false; return; }
  if (!isPro()) return openLicense();
  if (keyVersionMismatch) {
    status(t('warnKeyVersion'));
    render();
    return;
  }
  if (!state.group) return status(t('statusNone'));
  if (state.mode === 'next' && !state.next) return status(t('errPickNext'));

  running = true;
  render();
  let page = 1;
  let empty = 0;
  let totalSkipped = 0;
  try {
    let frameId = await resolveGroupFrameId(state.group);
    if ((state.keyVersion ?? 1) !== KEY_VERSION) {
      const probe = await toTab({ type: 'extract', group: state.group }, frameId).catch(() => ({ cols: [] }));
      if (!(await ensureCompatibleKeyVersion(probe))) {
        running = false;
        render();
        return;
      }
      saveDatasetState();
    }
    while (running) {
      frameId = await resolveGroupFrameId(state.group);
      if (state.mode === 'next') {
        // Si el clic navega, la respuesta puede cortarse: se asume que avanzó y lo confirma la extracción.
        const r = await toTab({ type: 'clickNext', next: state.next }, frameId).catch(() => ({}));
        if (r?.done) break;
      } else {
        await toTab({ type: 'scroll', group: state.group }, frameId);
      }
      await sleep(state.delay * 1000);
      await waitLoaded();
      if (!running) break;
      frameId = await resolveGroupFrameId(state.group);
      const extracted = await toTab({ type: 'extract', group: state.group }, frameId);
      if (!(await ensureCompatibleKeyVersion(extracted))) {
        running = false;
        render();
        return;
      }
      const { added, skipped } = merge(extracted, false, { scroll: state.mode === 'scroll' });
      totalSkipped += skipped;
      state.acc = true;
      render();
      saveDatasetState();
      status(`${t('statusPage', ++page, state.rows.length)}${formatDupSuffix(skipped)}`);
      empty = added ? 0 : empty + 1;
      // Sin filas nuevas = fin (el scroll infinito recibe un segundo intento por si la carga fue lenta).
      if (empty >= (state.mode === 'next' ? 1 : 2)) break;
    }
    status(`${t('statusDone', state.rows.length)}${formatDupSuffix(totalSkipped)}`);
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
  $('pickContainerBtn').addEventListener('click', pickContainer);
  $('autoModeBtn').addEventListener('click', () => detect('detect'));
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

  // El content script avisa directo al panel cuando el usuario elige (o cancela) un botón o contenedor.
  chrome.runtime.onMessage.addListener(async (msg, sender) => {
    // Clic en el icono con el panel ya abierto: detecta en esa pestaña, salvo que haya un acumulado que cuidar.
    if (msg?.type === 'actionClicked' && !running && !state.acc) detect('detect', msg.tabId);
    if (msg?.type === 'nextPicked') {
      if (msg.next) state.next = msg.next;
      status('');
      render();
      saveDatasetState();
      return;
    }
    if (msg?.type === 'containerPicked') {
      toAllFrames({ type: 'cancelPick' }).catch(() => {});
      if (msg.group) {
        if (!(await okToDiscard())) {
          toAllFrames({ type: 'clear' }).catch(() => {});
          return;
        }
        const { skipped } = merge({ cols: msg.cols, rows: msg.rows }, true);
        state.group = {
          sel: msg.group.sel,
          key: msg.group.key,
          frameId: sender?.frameId ?? 0,
          frameSel: msg.group.frameSel || '',
          frameUrl: msg.group.frameUrl || '',
          manual: true,
        };
        state.keyVersion = KEY_VERSION;
        keyVersionMismatch = false;
        status(`${t('statusManual', state.rows.length)}${formatDupSuffix(skipped)}`);
        render();
        saveDatasetState();
      } else {
        status(msg.failed ? t('statusManualFail') : '');
      }
    }
  });

  await initLicense((isProNow) => { pro = isProNow; render(); });

  try {
    const { settings, dataset } = await loadAndMigrate();
    state = { ...state, ...settings, ...dataset };
    keyVersionMismatch = false;
    seen = new Set(state.rows.map(sig));
    lastBatchSigs = state.rows.map(sig);
    scrollOffset = state.rows.length;
    if (state.rows.length) {
      if ((state.keyVersion ?? 1) !== KEY_VERSION && state.group) {
        try {
          const frameId = await resolveGroupFrameId(state.group);
          const probe = await toTab({ type: 'extract', group: state.group }, frameId);
          if (probe?.cols?.length && (await ensureCompatibleKeyVersion(probe))) saveDatasetState();
        } catch {
          // Si la pestaña actual no corresponde al dataset restaurado, se evaluará al paginar.
        }
      }
      status(keyVersionMismatch ? t('warnKeyVersion') : t('statusRestored'));
      render();
      return;
    }
  } catch (err) {
    handleStorageError(err);
  }
  await detect('detect', await clickedTab()); // un solo clic: el icono abre el panel y ya detecta
}

init();
