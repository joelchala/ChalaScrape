/*
 * Archivo: scroll.test.mjs
 * Autor: Joel Chala
 * Versión: 1.0
 * Descripción: Pruebas unitarias para selectScrollRows en listas acumulativas y virtualizadas.
 * Ruta: ChalaScrape/tests/scroll.test.mjs
 */

import assert from 'node:assert/strict';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const ROOT = path.resolve(import.meta.dirname, '..');
const { selectScrollRows } = await import(pathToFileURL(path.join(ROOT, 'src/sidepanel/scroll.js')).href);

const toMapped = (sigs) => sigs.map((s, idx) => [[s, String(idx)], s]);
const toSigs = (items) => items.map(([, s]) => s);

// Verifica crecimiento acumulativo normal, lote sin cambios, duplicados internos y borde idéntico.
function testAccumulativeGrowth() {
  const first = selectScrollRows(toMapped(['A', 'B', 'B']), 0, []);
  assert.deepEqual(toSigs(first.items), ['A', 'B', 'B'], 'primer lote completo');
  assert.equal(first.nextOffset, 3);

  const second = selectScrollRows(toMapped(['A', 'B', 'B', 'C', 'C', 'D']), first.nextOffset, first.nextSigs);
  assert.deepEqual(toSigs(second.items), ['C', 'C', 'D'], 'conserva duplicados legítimos del nuevo lote');
  assert.equal(second.nextOffset, 6);

  const stalled = selectScrollRows(toMapped(['A', 'B', 'B', 'C', 'C', 'D']), second.nextOffset, second.nextSigs);
  assert.deepEqual(toSigs(stalled.items), [], 'sin cambios en el DOM devuelve 0 ítems nuevos');

  // Lista acumulativa con fila idéntica justo después del borde (corte exacto en prevOffset).
  const borderInit = selectScrollRows(toMapped(['A', 'X', 'X']), 0, []);
  const borderNext = selectScrollRows(
    toMapped(['A', 'X', 'X', 'X', 'B']),
    borderInit.nextOffset,
    borderInit.nextSigs
  );
  assert.deepEqual(toSigs(borderNext.items), ['X', 'B'], 'corta en prevOffset conservando X nueva');
}

// Verifica ventana deslizante con solapamiento y sin solapamiento.
function testSlidingWindow() {
  const win = selectScrollRows(toMapped(['C', 'D', 'E', 'F']), 4, ['A', 'B', 'C', 'D']);
  assert.deepEqual(toSigs(win.items), ['E', 'F'], 'ventana deslizante omite solapamiento C, D');
  assert.equal(win.nextOffset, 4);

  const disjoint = selectScrollRows(toMapped(['E', 'F']), 2, ['A', 'B']);
  assert.deepEqual(toSigs(disjoint.items), ['E', 'F'], 'sin solapamiento devuelve todo el lote nuevo');
}

// Verifica el comportamiento documentado ante filas idénticas en el borde de una ventana deslizante.
function testIdenticalBorderOverlap() {
  // Caso 1: ['A', 'X', 'X'] -> ['X', 'X', 'B'] elige k=2 (máximo solapamiento sufijo→prefijo).
  const doubleOverlap = selectScrollRows(toMapped(['X', 'X', 'B']), 3, ['A', 'X', 'X']);
  assert.deepEqual(toSigs(doubleOverlap.items), ['B'], 'prioriza no duplicar ambas X previas (k=2)');

  // Caso 2: ['A', 'X', 'X'] -> ['X', 'B'] elige k=1.
  const singleOverlap = selectScrollRows(toMapped(['X', 'B']), 3, ['A', 'X', 'X']);
  assert.deepEqual(toSigs(singleOverlap.items), ['B'], 'solapamiento de borde k=1 devuelve B');
}

testAccumulativeGrowth();
testSlidingWindow();
testIdenticalBorderOverlap();
console.log('scroll: TODO OK');
