/*
 * Archivo: storage.js
 * Autor: Joel Chala
 * Versión: 1.0
 * Descripción: Persistencia de filas en IndexedDB, configuración en chrome.storage.local y migración.
 * Ruta: ChalaScrape/sidepanel/storage.js
 */

export const DB_NAME = 'ChalaScrapeDB';
export const DB_VERSION = 1;
export const STORE_NAME = 'dataset';
export const DATASET_KEY = 'current';
export const KEY_VERSION = 2;
export const DEFAULT_SETTINGS = { mode: 'next', delay: 2, dedupe: true, cleanTypes: true };
export const EMPTY_DATASET = {
  cols: [],
  rows: [],
  hidden: [],
  colTypes: {},
  group: null,
  next: null,
  acc: false,
  keyVersion: KEY_VERSION,
};

// Determina si un error de almacenamiento corresponde a cuota excedida.
export function isQuotaError(err) {
  const name = String(err?.name || '');
  const msg = String(err?.message || '').toLowerCase();
  return name === 'QuotaExceededError' || name === 'NS_ERROR_DOM_QUOTA_REACHED' ||
    err?.code === 22 || msg.includes('quota');
}

// Normaliza cualquier fallo de IndexedDB o storage.local con un código predecible para la UI.
export function makeStorageError(err) {
  const code = isQuotaError(err) ? 'QUOTA' : 'STORAGE';
  const out = new Error(err?.message || code, { cause: err });
  out.code = code;
  return out;
}

// Normaliza un objeto de dataset garantizando todas las claves esperadas y copias seguras.
function normalizeDataset(raw, defaultKeyVersion = 1) {
  return {
    cols: Array.isArray(raw?.cols) ? raw.cols : [],
    rows: Array.isArray(raw?.rows) ? raw.rows : [],
    hidden: Array.isArray(raw?.hidden) ? raw.hidden : [],
    colTypes: raw?.colTypes && typeof raw.colTypes === 'object' && !Array.isArray(raw.colTypes) ? raw.colTypes : {},
    group: raw?.group ?? null,
    next: raw?.next ?? null,
    acc: Boolean(raw?.acc),
    keyVersion: typeof raw?.keyVersion === 'number' ? raw.keyVersion : defaultKeyVersion,
  };
}

// Abre (e inicializa si es la primera vez) la base IndexedDB donde residen las filas extraídas.
export function openDb(idb = globalThis.indexedDB) {
  if (!idb) return Promise.reject(makeStorageError(new Error('IndexedDB no disponible')));
  return new Promise((resolve, reject) => {
    const req = idb.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) db.createObjectStore(STORE_NAME);
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(makeStorageError(req.error));
  });
}

// Lee el dataset actual desde IndexedDB; devuelve null si todavía no existe registro.
export async function readDataset(idb = globalThis.indexedDB) {
  const db = await openDb(idb);
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readonly');
    const req = tx.objectStore(STORE_NAME).get(DATASET_KEY);
    let value = null;
    req.onsuccess = () => { value = req.result ? normalizeDataset(req.result) : null; };
    req.onerror = () => reject(makeStorageError(req.error));
    tx.oncomplete = () => { db.close?.(); resolve(value); };
    tx.onerror = () => { db.close?.(); reject(makeStorageError(tx.error)); };
    tx.onabort = () => { db.close?.(); reject(makeStorageError(tx.error)); };
  });
}

// Persiste el dataset completo en IndexedDB evitando los límites de ~10 MB de chrome.storage.local.
export async function saveDataset(dataset, idb = globalThis.indexedDB) {
  const db = await openDb(idb);
  const payload = normalizeDataset(dataset, KEY_VERSION);
  return new Promise((resolve, reject) => {
    let settled = false;
    const fail = (err) => {
      if (settled) return;
      settled = true;
      db.close?.();
      reject(makeStorageError(err));
    };
    const tx = db.transaction(STORE_NAME, 'readwrite');
    const req = tx.objectStore(STORE_NAME).put(payload, DATASET_KEY);
    req.onerror = () => fail(req.error);
    tx.oncomplete = () => {
      if (settled) return;
      settled = true;
      db.close?.();
      resolve();
    };
    tx.onerror = () => fail(tx.error);
    tx.onabort = () => fail(tx.error);
  });
}

// Vacía el registro de dataset en IndexedDB al pulsar Limpiar.
export async function clearDataset(idb = globalThis.indexedDB) {
  const db = await openDb(idb);
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    const req = tx.objectStore(STORE_NAME).delete(DATASET_KEY);
    req.onerror = () => reject(makeStorageError(req.error));
    tx.oncomplete = () => { db.close?.(); resolve(); };
    tx.onerror = () => { db.close?.(); reject(makeStorageError(tx.error)); };
    tx.onabort = () => { db.close?.(); reject(makeStorageError(tx.error)); };
  });
}

// Guarda únicamente las preferencias livianas del panel en chrome.storage.local (sin filas).
export async function saveSettings(settings, storageLocal = chrome.storage.local) {
  const clean = {
    mode: settings?.mode === 'scroll' ? 'scroll' : 'next',
    delay: Number(settings?.delay) || DEFAULT_SETTINGS.delay,
    dedupe: settings?.dedupe !== false,
    cleanTypes: settings?.cleanTypes !== false,
  };
  try {
    await storageLocal.set({ settings: clean });
  } catch (err) {
    throw makeStorageError(err);
  }
  return clean;
}

// Compara las claves de columna guardadas con una nueva extracción para validar compatibilidad sin bloquear por versión.
export function areColumnKeysCompatible(savedCols = [], incomingCols = []) {
  const savedKeys = [...new Set((savedCols || []).map((c) => c?.key).filter(Boolean))];
  const incomingKeys = new Set((incomingCols || []).map((c) => c?.key).filter(Boolean));
  if (!savedKeys.length || !incomingKeys.size) return false;
  let matches = 0;
  for (const key of savedKeys) {
    if (incomingKeys.has(key)) matches++;
  }
  if (matches === savedKeys.length) return true;
  return matches > 0 && (matches / savedKeys.length) >= 0.5;
}

// Carga configuración y dataset; si existen datos legacy en storage.local.data los migra a IndexedDB.
export async function loadAndMigrate({ idb = globalThis.indexedDB, storageLocal = chrome.storage.local } = {}) {
  const res = await storageLocal.get(['settings', 'data']);
  const legacy = res?.data;

  if (legacy && typeof legacy === 'object') {
    const settings = {
      ...DEFAULT_SETTINGS,
      ...(res.settings || {}),
      mode: legacy.mode ?? res.settings?.mode ?? DEFAULT_SETTINGS.mode,
      delay: legacy.delay ?? res.settings?.delay ?? DEFAULT_SETTINGS.delay,
      dedupe: res.settings?.dedupe ?? DEFAULT_SETTINGS.dedupe,
    };
    const dataset = normalizeDataset(legacy, legacy.rows?.length ? 1 : KEY_VERSION);
    // Se confirma el guardado en IndexedDB y settings antes de borrar la clave legacy para no perder datos.
    await saveDataset(dataset, idb);
    await saveSettings(settings, storageLocal);
    await storageLocal.remove('data');
    return {
      settings,
      dataset,
      migrated: true,
      keyVersionMismatch: dataset.rows.length > 0 && dataset.keyVersion !== KEY_VERSION,
    };
  }

  const settings = { ...DEFAULT_SETTINGS, ...(res?.settings || {}) };
  const dataset = (await readDataset(idb)) || normalizeDataset(EMPTY_DATASET, KEY_VERSION);
  return {
    settings,
    dataset,
    migrated: false,
    keyVersionMismatch: dataset.rows.length > 0 && dataset.keyVersion !== KEY_VERSION,
  };
}
