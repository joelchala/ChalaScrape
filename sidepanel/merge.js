/*
 * Archivo: merge.js
 * Autor: Joel Chala
 * Versión: 1.0
 * Descripción: Fusión de extracciones por clave de columna, firma de filas y deduplicación en memoria.
 * Ruta: ChalaScrape/sidepanel/merge.js
 */

import { selectScrollRows } from './scroll.js';

// Genera una firma independiente del orden y de columnas vacías: sigue valiendo cuando aparecen columnas nuevas.
export function rowSignature(cols, row) {
  return cols
    .map((c, i) => (row[i] ? `${c.key}\u0001${row[i]}` : ''))
    .filter(Boolean)
    .join('\u0002');
}

// Genera un nombre visible único para columnas nuevas sin colisionar con encabezados existentes.
export function uniqueColName(cols, name, defaultLabel) {
  const base = name || defaultLabel;
  let out = base;
  for (let n = 2; cols.some((c) => c.name === out); n++) out = `${base} ${n}`;
  return out;
}

// Formatea el sufijo de filas duplicadas omitidas para mostrarlo en el estado.
export function formatDupSuffix(skipped, t) {
  if (!skipped) return '';
  return ` (${skipped === 1 ? t('dupSkippedOne') : t('dupSkippedMany', skipped)})`;
}

// Crea el gestor de fusión y deduplicación enlazado al estado del panel.
export function createMerger({ getState, t }) {
  let seen = new Set(); // firmas de filas ya acumuladas (evita duplicados entre páginas / scrolls)
  let lastBatchSigs = [];
  let scrollOffset = 0;

  const sig = (row) => rowSignature(getState().cols, row);

  // Integra una extracción { cols, rows } alineando por clave de columna. Devuelve { added, skipped }.
  function merge(res, replace = false, { scroll = false } = {}) {
    const state = getState();
    if (replace) {
      Object.assign(state, { cols: [], rows: [], hidden: [], colTypes: {}, acc: false });
      seen = new Set();
      lastBatchSigs = [];
      scrollOffset = 0;
    }
    const map = res.cols.map((c) => {
      if (state.hidden.includes(c.key)) return -1;
      const i = state.cols.findIndex((x) => x.key === c.key);
      return i >= 0 ? i : state.cols.push({ key: c.key, name: uniqueColName(state.cols, c.name, t('colDefault')) }) - 1;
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
    const state = getState();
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

  // Oculta una columna por su clave y recorta sus celdas en las filas acumuladas.
  function deleteCol(i) {
    const state = getState();
    state.hidden.push(state.cols[i].key);
    state.cols.splice(i, 1);
    state.rows.forEach((r) => r.splice(i, 1));
    if (state.dedupe) dedupeExistingRows();
    else seen = new Set(state.rows.map(sig));
  }

  // Reconstruye el índice de firmas y desplazamiento de scroll tras restaurar datos de IndexedDB.
  function syncFromRestored() {
    const state = getState();
    seen = new Set(state.rows.map(sig));
    lastBatchSigs = state.rows.map(sig);
    scrollOffset = state.rows.length;
  }

  return { merge, dedupeExistingRows, deleteCol, syncFromRestored };
}
