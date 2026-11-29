// ChalaScrape — panel lateral: orquestador de vista previa editable, paginación automática y exportación.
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
import { createMerger, formatDupSuffix } from './merge.js';
import { checkKeyVersionCompatibility, resolveGroupFrameId, runPagination } from './paginate.js';
import { KEY_VERSION, clearDataset, loadAndMigrate, saveDataset, saveSettings } from './storage.js';
import { createTemplatesController } from './templates-ui.js';
import { PREVIEW_INFER_SAMPLE, resolveColumnPlans, resolveColumnPlansAsync } from './types.js';
import { $, askConfirm, createPanelRenderer, setDetectMs, setStatus as status } from './ui.js';

const FREE_ROWS = 50;     // tope de filas por archivo en el plan Free
const PREVIEW_ROWS = 100; // filas que se pintan en la vista previa

const t = (k, ...subs) => chrome.i18n.getMessage(k, subs.map(String));

// Las filas viven en IndexedDB (storage.js) y las preferencias en chrome.storage.local.
let state = {
  cols: [],
  rows: [],
  hidden: [],
  colTypes: {},
  group: null,
  next: null,
  mode: 'next',
  delay: 2,
  dedupe: true,
  cleanTypes: true,
  acc: false,
  keyVersion: KEY_VERSION,
};
let pro = isPro();
let tabId = null;
let running = false;
let exporting = false;
let saveQueue = Promise.resolve();
let allCandidates = [];
let candIdx = 0;
let keyVersionMismatch = false;
let crossOriginNotice = false;
let planRev = 0;
let cachedPlansKey = '';
let cachedPlans = [];

const merger = createMerger({ getState: () => state, t });

// Envuelve merger.merge para invalidar la caché de tipos inferidos al mutar filas o columnas.
function applyMerge(...args) {
  planRev++;
  return merger.merge(...args);
}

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
    colTypes: state.colTypes || {},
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
  return saveSettings({
    mode: state.mode,
    delay: state.delay,
    dedupe: state.dedupe,
    cleanTypes: state.cleanTypes !== false,
  }).catch(handleStorageError);
}

// ---------- Comunicación con la pestaña (vía background.js) ----------

const clickedTab = async () => (await chrome.storage.session.get('clickedTab')).clickedTab;

// Pestaña activa de la ventana; si el navegador no la resuelve desde el panel, la última donde se hizo clic en el icono.
async function activeTab() {
  const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  return tab?.id ?? clickedTab();
}

// Envía un mensaje a un frame concreto de la pestaña activa o indicada.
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
const okToDiscard = async () => !state.acc || askConfirm(t('confirmReplace'));

// Orquestador UI de plantillas por sitio extraído a sidepanel/templates-ui.js.
const templatesCtrl = createTemplatesController({
  getState: () => state,
  getTabId: () => tabId,
  setTabId: (id) => { tabId = id; },
  activeTab,
  toTab,
  toAllFrames,
  okToDiscard,
  applyMerge,
  syncFromRestored: () => merger.syncFromRestored(),
  dedupeExistingRows: () => merger.dedupeExistingRows(),
  detect: (...args) => detect(...args),
  invalidatePlans: () => { planRev++; },
  clearKeyMismatch: () => { keyVersionMismatch = false; },
  render: () => render(),
  saveDatasetState,
  saveSettingsState,
  download: (blob, name) => download(blob, name),
  handleStorageError,
  noAccess,
  status,
  t,
});

// ---------- Vista ----------

const renderPanel = createPanelRenderer({
  previewRows: PREVIEW_ROWS,
  monetizationEnabled: MONETIZATION_ENABLED,
  t,
  onRenameCol: (col, value, refreshLabel) => {
    col.name = value.trim() || col.name;
    refreshLabel();
    saveDatasetState();
  },
  onDeleteCol: (i) => {
    planRev++;
    merger.deleteCol(i);
    render();
    saveDatasetState();
  },
  onChangeColType: (colKey, value) => {
    if (!state.colTypes || typeof state.colTypes !== 'object') state.colTypes = {};
    if (value === 'auto') delete state.colTypes[colKey];
    else state.colTypes[colKey] = value;
    planRev++;
    render();
    saveDatasetState();
  },
});

// Calcula y cachea los planes de columna usando una muestra acotada para mantener fluido render().
function getPreviewPlans() {
  const clean = state.cleanTypes !== false;
  const key = `${planRev}|${clean}`;
  if (key !== cachedPlansKey) {
    cachedPlansKey = key;
    cachedPlans = resolveColumnPlans(
      state.cols,
      state.rows,
      state.colTypes,
      clean,
      { maxSample: PREVIEW_INFER_SAMPLE }
    );
  }
  return cachedPlans;
}

// Redibuja el panel lateral sincronizando controles, tabla de vista previa y avisos.
function render() {
  renderPanel({
    state,
    running,
    exporting,
    hasPro: isPro(),
    keyVersionMismatch,
    crossOriginNotice,
    colPlans: getPreviewPlans(),
  });
}

// ---------- Detección ----------

// Resalta y extrae un candidato concreto entre los detectados en todos los frames.
async function selectCandidate(index) {
  const cand = allCandidates[index];
  if (!cand) return;
  await toAllFrames({ type: 'clear' }).catch(() => {});
  const res = await toTab({ type: 'selectGroup', group: { sel: cand.sel, key: cand.key } }, cand.frameId);
  const { skipped } = applyMerge(res, true);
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
    res.group ? `${t('statusGroup', index + 1, allCandidates.length)}${formatDupSuffix(skipped, t)}` : t('statusNone')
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
      setDetectMs(detectMs);
      allCandidates = list.sort((a, b) => (b.score || 0) - (a.score || 0)).slice(0, 12);
      candIdx = 0;
      crossOriginNotice = cross > 0;
      if (allCandidates.length) {
        await selectCandidate(0);
      } else {
        await toAllFrames({ type: 'clear' }).catch(() => {});
        applyMerge({ cols: [], rows: [] }, true);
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
      const { skipped } = applyMerge(res, true);
      state.group = res.group ? { ...res.group, frameId: state.group?.frameId ?? 0 } : null;
      state.keyVersion = KEY_VERSION;
      keyVersionMismatch = false;
      status(
        res.total ? `${t('statusGroup', res.index + 1, res.total)}${formatDupSuffix(skipped, t)}` : t('statusNone')
      );
    }
  } catch (e) {
    noAccess(e);
  }
  render();
  saveDatasetState();
  if (type === 'detect') await templatesCtrl.refreshMatched();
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

// Limpia el dataset en memoria e IndexedDB tras confirmación si había acumulación activa.
async function clearAll() {
  if (!(await okToDiscard())) return;
  applyMerge({ cols: [], rows: [] }, true);
  state.group = state.next = null;
  state.keyVersion = KEY_VERSION;
  allCandidates = [];
  candIdx = 0;
  keyVersionMismatch = false;
  crossOriginNotice = false;
  status('');
  render();
  saveQueue = saveQueue.then(() => clearDataset()).catch(handleStorageError);
  await toAllFrames({ type: 'clear' }).catch(() => {});
  templatesCtrl.resetBanner();
}

// ---------- Paginación automática ----------

// Activa el selector del botón "Siguiente" sobre el frame actual del grupo seleccionado.
async function pickNext() {
  try {
    const frameId = await resolveGroupFrameId(state.group, toAllFrames);
    await toTab({ type: 'pickNext' }, frameId);
    status(t('statusPicking'));
  } catch (e) {
    noAccess(e);
  }
}

// Inicia o detiene el flujo de paginación automática delegando el bucle en paginate.js.
function run() {
  return runPagination({
    getState: () => state,
    getTabId: () => tabId,
    isRunning: () => running,
    setRunning: (val) => { running = val; },
    getKeyVersionMismatch: () => keyVersionMismatch,
    setKeyVersionMismatch: (val) => { keyVersionMismatch = val; },
    isPro,
    openLicense,
    toTab,
    toAllFrames,
    merge: (...args) => applyMerge(...args),
    render,
    saveDatasetState,
    status,
    t,
  });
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
    const msg = stage === 'write'
      ? t('exportWriting')
      : stage === 'infer'
        ? t('exportInfer', done, total)
        : t('exportProgress', done, total);
    status(msg);
  };

  exporting = true;
  render();
  try {
    const name = `chalascrape-${new Date().toLocaleDateString('sv')}`;
    if (kind === 'xlsx') {
      const colPlans = await resolveColumnPlansAsync(
        state.cols,
        rows,
        state.colTypes,
        state.cleanTypes !== false,
        { onProgress },
      );
      const data = await buildXlsxAsync(XLSX, state.cols, rows, { onProgress, colPlans });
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
      planRev++;
      merger.dedupeExistingRows();
      saveDatasetState();
    }
    render();
    saveSettingsState();
  });
  $('cleanTypes')?.addEventListener('change', (e) => {
    state.cleanTypes = e.target.checked;
    planRev++;
    render();
    saveSettingsState();
  });
  templatesCtrl.bindEvents();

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
        const { skipped } = applyMerge({ cols: msg.cols, rows: msg.rows }, true);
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
        status(`${t('statusManual', state.rows.length)}${formatDupSuffix(skipped, t)}`);
        render();
        saveDatasetState();
      } else {
        status(msg.failed ? t('statusManualFail') : '');
      }
    }
  });

  await initLicense((isProNow) => { pro = isProNow; render(); });
  await templatesCtrl.init();

  try {
    const { settings, dataset } = await loadAndMigrate();
    state = { ...state, ...settings, ...dataset };
    keyVersionMismatch = false;
    planRev++;
    merger.syncFromRestored();
    if (state.rows.length) {
      if ((state.keyVersion ?? 1) !== KEY_VERSION && state.group) {
        try {
          const frameId = await resolveGroupFrameId(state.group, toAllFrames);
          const probe = await toTab({ type: 'extract', group: state.group }, frameId);
          if (probe?.cols?.length) {
            const compat = checkKeyVersionCompatibility(state, probe);
            keyVersionMismatch = !compat.compatible;
            if (compat.upgraded) saveDatasetState();
          }
        } catch {
          // Si la pestaña actual no corresponde al dataset restaurado, se evaluará al paginar.
        }
      }
      status(keyVersionMismatch ? t('warnKeyVersion') : t('statusRestored'));
      render();
      await templatesCtrl.refreshMatched();
      return;
    }
  } catch (err) {
    handleStorageError(err);
  }
  await detect('detect', await clickedTab()); // un solo clic: el icono abre el panel y ya detecta
}

init();
