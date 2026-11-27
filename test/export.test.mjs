/*
 * Archivo: export.test.mjs
 * Autor: Joel Chala
 * Versión: 1.0
 * Descripción: Pruebas unitarias de exportación TSV, JSON, CSV, portapapeles y lotes XLSX >50k.
 * Ruta: ChalaScrape/test/export.test.mjs
 */

import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const ROOT = path.resolve(import.meta.dirname, '..');
const require = createRequire(import.meta.url);
const XLSX = require(path.join(ROOT, 'lib/xlsx.full.min.js'));

const {
  LARGE_EXPORT_ROWS,
  buildJson,
  buildJsonAsync,
  buildTsv,
  buildTsvAsync,
  buildXlsxAsync,
  copyTextToClipboard,
  needsLargeExportConfirm,
} = await import(pathToFileURL(path.join(ROOT, 'sidepanel/export.js')).href);

// Verifica generación de TSV segura para Excel/Sheets y lotes por encima de chunkSize.
async function testTsv() {
  const cols = [{ name: 'Nombre' }, { name: 'Fórmula' }, { name: 'Saldo' }];
  const rows = [
    ['Ana\tPérez\nDemo', '=SUM(1,2)', '-5.00'],
    ['Luis', '@CMD', '100%'],
  ];
  const expected = "Nombre\tFórmula\tSaldo\r\nAna Pérez Demo\t'=SUM(1,2)\t-5.00\r\nLuis\t'@CMD\t100%";
  assert.equal(buildTsv(cols, rows), expected);

  const ticks = [];
  const asyncTsv = await buildTsvAsync(cols, rows, {
    chunkSize: 1,
    onProgress: (done, total) => ticks.push([done, total]),
  });
  assert.equal(asyncTsv, expected);
  assert.deepEqual(ticks, [[1, 2], [2, 2]]);
}

// Verifica generación de JSON y desambiguación de encabezados duplicados.
async function testJson() {
  const cols = [{ name: 'Título' }, { name: 'Título' }, { name: 'Precio' }];
  const rows = [['A', 'B', '10'], ['C', 'D', '20']];
  const parsed = JSON.parse(buildJson(cols, rows));
  assert.deepEqual(parsed, [
    { 'Título': 'A', 'Título 2': 'B', Precio: '10' },
    { 'Título': 'C', 'Título 2': 'D', Precio: '20' },
  ]);

  const ticks = [];
  const asyncText = await buildJsonAsync(cols, rows, {
    chunkSize: 1,
    onProgress: (done, total) => ticks.push([done, total]),
  });
  assert.deepEqual(JSON.parse(asyncText), parsed);
  assert.deepEqual(ticks, [[1, 2], [2, 2]]);
}

// Verifica la copia principal con Clipboard API y el respaldo con textarea + execCommand('copy').
async function testClipboard() {
  let written = null;
  await copyTextToClipboard('A\tB', null, {
    clipboard: { writeText: async (txt) => { written = txt; } },
  });
  assert.equal(written, 'A\tB', 'usa navigator.clipboard.writeText cuando está disponible');

  let removedCount = 0;
  let copiedCmd = null;
  let selectedText = '';
  const fakeDoc = {
    hasFocus: () => true,
    body: {
      appendChild(el) { this.last = el; },
      removeChild() { throw new Error('NotFoundError: ya fue removido con ta.remove()'); },
    },
    createElement(tag) {
      assert.equal(tag, 'textarea');
      return {
        value: '',
        style: {},
        setAttribute() {},
        focus() {},
        select() { selectedText = this.value; },
        setSelectionRange() {},
        remove() { removedCount++; },
      };
    },
    execCommand(cmd) {
      copiedCmd = cmd;
      return true;
    },
  };
  await copyTextToClipboard('X\tY', fakeDoc, {
    clipboard: { writeText: async () => { throw new Error('sin foco'); } },
  });
  assert.equal(copiedCmd, 'copy', 'usa respaldo execCommand("copy") si writeText falla');
  assert.equal(selectedText, 'X\tY');
  assert.equal(removedCount, 1, 'limpia el textarea temporal una sola vez sin llamar removeChild tras remove()');
}

// Verifica confirmación >50,000 filas en XLSX y TSV, procesamiento por lotes con progreso y archivo XLSX válido.
async function testLargeExports() {
  assert.equal(LARGE_EXPORT_ROWS, 50_000);
  assert.equal(needsLargeExportConfirm('xlsx', 50_000), false);
  assert.equal(needsLargeExportConfirm('xlsx', 50_001), true);
  assert.equal(needsLargeExportConfirm('tsv', 50_000), false);
  assert.equal(needsLargeExportConfirm('tsv', 50_001), true);
  assert.equal(needsLargeExportConfirm('csv', 60_000), false);
  assert.equal(needsLargeExportConfirm('json', 60_000), false);

  const cols = [{ name: 'ID' }, { name: 'Texto' }];
  const totalRows = 55_000;
  const rows = Array.from({ length: totalRows }, (_, i) => [String(i + 1), `Fila ${i + 1}`]);
  const events = [];
  const data = await buildXlsxAsync(XLSX, cols, rows, {
    onProgress: (done, total, stage) => events.push({ done, total, stage }),
  });

  const bytes = new Uint8Array(data);
  assert.equal(bytes[0], 0x50);
  assert.equal(bytes[1], 0x4B);
  assert.ok(events.filter((e) => e.stage === 'prepare').length >= 11, 'procesa en múltiples lotes');
  assert.equal(events.at(-1)?.stage, 'write', 'reporta fase de escritura final');
  assert.equal(events.at(-1)?.done, totalRows);
}

await testTsv();
await testJson();
await testClipboard();
await testLargeExports();
console.log('export: TODO OK');
