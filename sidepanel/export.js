/*
 * Archivo: export.js
 * Autor: Joel Chala
 * Versión: 1.0
 * Descripción: Exportación local a CSV, XLSX por lotes, JSON y copia TSV al portapapeles.
 * Ruta: ChalaScrape/sidepanel/export.js
 */

import { convertCellForXlsx } from './types.js';

export const XLSX_CELL_MAX = 32767;
export const LARGE_EXPORT_ROWS = 50_000;
export const EXPORT_CHUNK_SIZE = 5_000;

// Cede el hilo de la interfaz entre lotes para evitar congelar el panel en exportaciones grandes.
export const yieldToUi = () => new Promise((resolve) => setTimeout(resolve, 0));

// Neutraliza fórmulas peligrosas al abrir en Excel/Sheets sin alterar números negativos o porcentajes.
export function csvSafe(value) {
  const s = String(value ?? '');
  return /^[=+\-@\t\r]/.test(s) && !/^[+-]?[\d\s.,()%-]+$/.test(s) ? `'${s}` : s;
}

// Normaliza una celda para TSV reemplazando saltos/tabulaciones internas y protegiendo fórmulas.
export function tsvSafeCell(value) {
  return csvSafe(String(value ?? '').replace(/[\r\n\t]+/g, ' '));
}

// Garantiza nombres únicos de propiedad al convertir columnas editadas a objetos JSON.
export function uniqueColumnNames(cols) {
  const used = new Set();
  return cols.map((col, idx) => {
    const base = String(col?.name || `Columna ${idx + 1}`).trim() || `Columna ${idx + 1}`;
    let out = base;
    for (let n = 2; used.has(out); n++) out = `${base} ${n}`;
    used.add(out);
    return out;
  });
}

// Genera texto TSV (tabulado, CRLF) compatible con pegado directo en Excel y Google Sheets.
export function buildTsv(cols, rows) {
  const header = cols.map((c) => tsvSafeCell(c?.name ?? '')).join('\t');
  const lines = rows.map((row) => cols.map((_, i) => tsvSafeCell(row[i] ?? '')).join('\t'));
  return [header, ...lines].join('\r\n');
}

// Construye texto TSV por lotes para evitar congelar la UI en copias mayores a 50,000 filas.
export async function buildTsvAsync(cols, rows, { onProgress, chunkSize = EXPORT_CHUNK_SIZE } = {}) {
  if (rows.length <= chunkSize) return buildTsv(cols, rows);
  const parts = [cols.map((c) => tsvSafeCell(c?.name ?? '')).join('\t')];
  for (let offset = 0; offset < rows.length; offset += chunkSize) {
    const end = Math.min(offset + chunkSize, rows.length);
    for (let r = offset; r < end; r++) {
      const row = rows[r];
      parts.push(cols.map((_, i) => tsvSafeCell(row[i] ?? '')).join('\t'));
    }
    onProgress?.(end, rows.length, 'prepare');
    await yieldToUi();
  }
  return parts.join('\r\n');
}

// Genera una cadena JSON formateada con un objeto por fila usando los encabezados actuales.
export function buildJson(cols, rows) {
  const keys = uniqueColumnNames(cols);
  const records = rows.map((row) => {
    const item = {};
    keys.forEach((key, i) => { item[key] = row[i] ?? ''; });
    return item;
  });
  return JSON.stringify(records, null, 2);
}

// Construye JSON por lotes cediendo la UI en datasets grandes para mantener el panel fluido.
export async function buildJsonAsync(cols, rows, { onProgress, chunkSize = EXPORT_CHUNK_SIZE } = {}) {
  const keys = uniqueColumnNames(cols);
  if (rows.length <= chunkSize) return buildJson(cols, rows);

  const parts = [];
  for (let offset = 0; offset < rows.length; offset += chunkSize) {
    const slice = rows.slice(offset, offset + chunkSize);
    for (const row of slice) {
      const item = {};
      keys.forEach((key, i) => { item[key] = row[i] ?? ''; });
      parts.push(JSON.stringify(item, null, 2).replace(/^/gm, '  '));
    }
    onProgress?.(Math.min(offset + slice.length, rows.length), rows.length, 'prepare');
    await yieldToUi();
  }
  return `[\n${parts.join(',\n')}\n]`;
}

// Copia texto al portapapeles usando Clipboard API y respaldo con <textarea> + execCommand('copy').
export async function copyTextToClipboard(text, doc = globalThis.document, nav = globalThis.navigator) {
  const hasFocus = typeof doc?.hasFocus === 'function' ? doc.hasFocus() : true;
  if (hasFocus && nav?.clipboard?.writeText) {
    try {
      await nav.clipboard.writeText(text);
      return true;
    } catch {
      // Si el contexto deniega writeText, se intenta el respaldo clásico con execCommand.
    }
  }
  if (!doc?.createElement || !doc?.body || typeof doc.execCommand !== 'function') {
    throw new Error('Portapapeles no disponible');
  }
  const ta = doc.createElement('textarea');
  ta.value = text;
  ta.setAttribute('readonly', '');
  ta.style.cssText = 'position:fixed;left:-9999px;top:0;opacity:0;';
  doc.body.appendChild(ta);
  try {
    ta.focus?.();
    ta.select();
    ta.setSelectionRange?.(0, text.length);
    const copied = doc.execCommand('copy');
    if (!copied) throw new Error('execCommand copy devolvió false');
    return true;
  } finally {
    if (typeof ta.remove === 'function') ta.remove();
    else doc.body.removeChild?.(ta);
  }
}

// Indica si una exportación o copia debe pedir confirmación previa por superar el umbral de 50,000 filas.
export function needsLargeExportConfirm(kind, rowCount) {
  return (kind === 'xlsx' || kind === 'tsv') && rowCount > LARGE_EXPORT_ROWS;
}

// Construye un libro Excel (.xlsx) por lotes de filas para reportar progreso sin bloquear la UI.
export async function buildXlsxAsync(
  XLSX,
  cols,
  rows,
  { onProgress, chunkSize = EXPORT_CHUNK_SIZE, cellMax = XLSX_CELL_MAX, colPlans = null } = {}
) {
  const header = cols.map((c) => String(c?.name ?? '').slice(0, cellMax));
  const sheet = XLSX.utils.aoa_to_sheet([header]);

  for (let offset = 0; offset < rows.length; offset += chunkSize) {
    const end = Math.min(offset + chunkSize, rows.length);
    const batch = [];
    for (let r = offset; r < end; r++) {
      const row = rows[r];
      const line = Array(cols.length);
      for (let c = 0; c < cols.length; c++) {
        const plan = colPlans?.[c];
        line[c] = plan && plan.effectiveType !== 'text'
          ? convertCellForXlsx(row[c], plan, cellMax)
          : String(row[c] ?? '').slice(0, cellMax);
      }
      batch.push(line);
    }
    XLSX.utils.sheet_add_aoa(sheet, batch, { origin: -1 });
    onProgress?.(end, rows.length, 'prepare');
    if (rows.length > chunkSize) await yieldToUi();
  }

  onProgress?.(rows.length, rows.length, 'write');
  if (rows.length > chunkSize) await yieldToUi();

  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book, sheet, 'ChalaScrape');
  return XLSX.write(book, { bookType: 'xlsx', type: 'array' });
}

// Construye el texto CSV con BOM UTF-8 y protección contra inyección de fórmulas por lotes.
export async function buildCsvAsync(XLSX, cols, rows, { onProgress, chunkSize = EXPORT_CHUNK_SIZE } = {}) {
  const header = cols.map((c) => String(c?.name ?? ''));
  const sheet = XLSX.utils.aoa_to_sheet([header]);

  for (let offset = 0; offset < rows.length; offset += chunkSize) {
    const end = Math.min(offset + chunkSize, rows.length);
    const batch = [];
    for (let r = offset; r < end; r++) {
      const row = rows[r];
      const line = Array(cols.length);
      for (let c = 0; c < cols.length; c++) line[c] = csvSafe(row[c] ?? '');
      batch.push(line);
    }
    XLSX.utils.sheet_add_aoa(sheet, batch, { origin: -1 });
    onProgress?.(end, rows.length, 'prepare');
    if (rows.length > chunkSize) await yieldToUi();
  }

  // BOM UTF-8: sin él Excel abre el CSV como ANSI y rompe tildes y "ñ".
  return '\uFEFF' + XLSX.utils.sheet_to_csv(sheet, { RS: '\r\n' });
}
