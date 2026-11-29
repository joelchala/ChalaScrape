/*
 * Archivo: paginate.test.mjs
 * Autor: Joel Chala
 * Versión: 1.0
 * Descripción: Pruebas unitarias de paginación por fetch del mismo origen, calidad de densidad, 429/403 y Firefox.
 * Ruta: ChalaScrape/tests/paginate.test.mjs
 */

import assert from 'node:assert/strict';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const ROOT = path.resolve(import.meta.dirname, '..');
const { runPagination, avgFilledFieldsPerRow } = await import(pathToFileURL(path.join(ROOT, 'src/sidepanel/paginate.js')).href);
const { KEY_VERSION } = await import(pathToFileURL(path.join(ROOT, 'src/sidepanel/storage.js')).href);

// Construye un arnés simulado para runPagination registrando llamadas de mensajes e historial de estados.
function makeHarness(handler, { isFirefox = false, initialRows = [['1', 'Item 1'], ['2', 'Item 2']] } = {}) {
  const state = {
    cols: [{ key: 'c0', name: 'ID' }, { key: 'c1', name: 'Nombre' }],
    rows: structuredClone(initialRows),
    group: { sel: 'table', key: 'tr', frameId: 0 },
    next: { sel: 'a.next', tag: 'a', cls: 'next', label: 'Siguiente' },
    mode: 'next',
    delay: 0.01,
    acc: false,
    keyVersion: KEY_VERSION,
  };
  let running = false;
  let mismatch = false;
  const statuses = [];
  const calls = [];
  const t = (k, ...subs) => `${k}:${subs.join(',')}`;

  const merge = (res) => {
    const added = (res?.rows || []).length;
    state.rows.push(...(res?.rows || []));
    return { added, skipped: 0 };
  };

  const toAllFrames = async () => ({ frames: [{ frameId: 0, data: { readyState: 'complete' } }] });
  const toTab = async (payload) => {
    calls.push(payload.type);
    return handler(payload, { setRunning: (v) => { running = v; }, state });
  };

  const run = () => runPagination({
    getState: () => state,
    getTabId: () => 1,
    isRunning: () => running,
    setRunning: (v) => { running = v; },
    getKeyVersionMismatch: () => mismatch,
    setKeyVersionMismatch: (v) => { mismatch = v; },
    isPro: () => true,
    openLicense: () => {},
    toTab,
    toAllFrames,
    merge,
    render: () => {},
    saveDatasetState: () => {},
    status: (s) => { statuses.push(s); },
    t,
    isFirefox: () => isFirefox,
  });

  return {
    state,
    calls,
    statuses,
    getStatus: () => statuses.at(-1) || '',
    run,
    setRunning: (v) => { running = v; },
  };
}

// Verifica paginación completa por fetch en 3 páginas, estado en segundo plano y corte por ciclo repetido.
async function testFetchThreePagesWithoutClick() {
  const fetched = [];
  const h = makeHarness((payload) => {
    if (payload.type === 'inspectNext') {
      return { done: false, href: 'https://site.test/p2', currentUrl: 'https://site.test/p1' };
    }
    if (payload.type === 'fetchPage') {
      fetched.push(payload.url);
      if (payload.url === 'https://site.test/p2') {
        return {
          cols: [{ key: 'c0' }, { key: 'c1' }],
          rows: [['3', 'Item 3'], ['4', 'Item 4']],
          nextHref: 'https://site.test/p3',
        };
      }
      if (payload.url === 'https://site.test/p3') {
        return {
          cols: [{ key: 'c0' }, { key: 'c1' }],
          rows: [['5', 'Item 5'], ['6', 'Item 6']],
          nextHref: 'https://site.test/p2',
        };
      }
    }
    throw new Error(`Mensaje inesperado: ${payload.type}`);
  });

  await h.run();
  assert.deepEqual(fetched, ['https://site.test/p2', 'https://site.test/p3']);
  assert.equal(h.calls.includes('clickNext'), false, 'no debe usar clickNext cuando fetch funciona');
  assert.ok(h.statuses.includes('statusPageFetch:2'), 'debe mostrar estado de descarga en pág. 2');
  assert.ok(h.statuses.includes('statusPageFetch:3'), 'debe mostrar estado de descarga en pág. 3');
  assert.equal(h.state.rows.length, 6);
  assert.equal(h.getStatus(), 'statusDone:6');
}

// Verifica que 403, 429 o página de desafío en el PRIMER fetch respaldan al modo clic sin detenerse.
async function testBlockedOnFirstFetchFallsBackToClick() {
  globalThis.chrome = { tabs: { get: async () => ({ status: 'complete' }) } };
  const cases = [
    { blocked: true, status: 403 },
    { blocked: true, status: 429 },
    { blocked: true, challenge: true, status: 200 },
  ];
  for (const firstResp of cases) {
    let clicks = 0;
    const h = makeHarness((payload) => {
      if (payload.type === 'inspectNext') {
        return { done: false, href: 'https://site.test/p2', currentUrl: 'https://site.test/p1' };
      }
      if (payload.type === 'fetchPage') return firstResp;
      if (payload.type === 'clickNext') {
        clicks++;
        return clicks === 1 ? { ok: true } : { done: true };
      }
      if (payload.type === 'extract') {
        return { cols: [{ key: 'c0' }, { key: 'c1' }], rows: [['3', 'Desde clic']] };
      }
      return {};
    });

    await h.run();
    assert.ok(clicks >= 1, `status ${firstResp.status} en primer fetch debe respaldar con clic`);
    assert.ok(!h.statuses.some((s) => s.startsWith('errRateLimit:')), 'no debe emitir errRateLimit en primer fetch');
    assert.ok(h.statuses.includes('statusFallbackClick:'), 'debe avisar transición a modo clic');
    assert.equal(h.state.rows.length, 3);
    assert.equal(h.getStatus(), 'statusDone:3');
  }
}

// Verifica que HTTP 429 y 403 DESPUÉS de al menos un fetch exitoso detienen el lote con errRateLimit.
async function testRateLimitAfterSuccessfulFetch() {
  for (const code of [429, 403]) {
    let step = 0;
    const h = makeHarness((payload) => {
      if (payload.type === 'inspectNext') {
        return { done: false, href: 'https://site.test/p2', currentUrl: 'https://site.test/p1' };
      }
      if (payload.type === 'fetchPage') {
        step++;
        if (step === 1) {
          return {
            cols: [{ key: 'c0' }, { key: 'c1' }],
            rows: [['3', 'Item 3'], ['4', 'Item 4']],
            nextHref: 'https://site.test/p3',
          };
        }
        return { blocked: true, status: code };
      }
      return {};
    });

    await h.run();
    assert.equal(h.calls.includes('clickNext'), false, 'no debe caer a clic tras haber tenido un fetch exitoso');
    assert.equal(h.state.rows.length, 4, `debe conservar las 4 filas acumuladas ante HTTP ${code}`);
    assert.equal(h.getStatus(), `errRateLimit:${code},4`);
  }
}

// Verifica que si la tasa de campos no vacíos del primer fetch es < 50% de la página 1, cambia a modo clic.
async function testLowFieldDensityFallsBackToClick() {
  globalThis.chrome = { tabs: { get: async () => ({ status: 'complete' }) } };
  let clicks = 0;
  const h = makeHarness((payload) => {
    if (payload.type === 'inspectNext') {
      return { done: false, href: 'https://site.test/p2', currentUrl: 'https://site.test/p1' };
    }
    // Página 1 tiene 3 campos llenos/fila; fetch devuelve solo 1 de 3 (~33.3 % < 50 %) porque JS rellena el resto.
    if (payload.type === 'fetchPage') {
      return {
        cols: [{ key: 'c0' }, { key: 'c1' }, { key: 'c2' }],
        rows: [['Prod 3', '', ''], ['Prod 4', '', '']],
        nextHref: 'https://site.test/p3',
      };
    }
    if (payload.type === 'clickNext') {
      clicks++;
      return clicks === 1 ? { ok: true } : { done: true };
    }
    if (payload.type === 'extract') {
      return {
        cols: [{ key: 'c0' }, { key: 'c1' }, { key: 'c2' }],
        rows: [['Prod 3', '$30', 'OK'], ['Prod 4', '$40', 'OK']],
      };
    }
    return {};
  }, { initialRows: [['Prod 1', '$10', 'OK'], ['Prod 2', '$20', 'OK']] });

  assert.equal(avgFilledFieldsPerRow(h.state.rows), 3);
  await h.run();
  assert.ok(clicks >= 1, 'baja densidad (< 50%) en primer fetch debe cambiar a modo clic');
  assert.ok(h.statuses.includes('statusFallbackClick:'), 'debe indicar cambio a modo clic en el estado');
  assert.equal(h.state.rows.length, 4);
  assert.equal(h.state.rows[2][1], '$30', 'no debe conservar filas incompletas del fetch descartado');
}

// Verifica que otros errores HTTP (por ejemplo 500) detienen la extracción con errHttpStatus.
async function testHttpErrorCutoff() {
  const h = makeHarness((payload) => {
    if (payload.type === 'inspectNext') {
      return { done: false, href: 'https://site.test/p2', currentUrl: 'https://site.test/p1' };
    }
    if (payload.type === 'fetchPage') return { httpError: true, status: 500 };
    return {};
  });

  await h.run();
  assert.equal(h.getStatus(), 'errHttpStatus:500,2');
}

// Verifica que pulsar Detener mientras está corriendo envía abortFetch y corta el ciclo sin filas extra.
async function testStopAbortsFetch() {
  const h = makeHarness((payload, ctx) => {
    if (payload.type === 'inspectNext') {
      return { done: false, href: 'https://site.test/p2', currentUrl: 'https://site.test/p1' };
    }
    if (payload.type === 'fetchPage') {
      ctx.setRunning(false);
      return { aborted: true };
    }
    return { ok: true };
  });

  const p = h.run();
  await new Promise((r) => setTimeout(r, 2));
  await h.run();
  await p;
  assert.ok(h.calls.includes('abortFetch'), 'Detener debe enviar abortFetch al content script');
  assert.equal(h.state.rows.length, 2);
}

// Verifica el aviso claro específico de Firefox cuando activeTab se revoca tras hacer clic sin href.
async function testFirefoxActiveTabLossMessage() {
  globalThis.chrome = { tabs: { get: async () => ({ status: 'complete' }) } };
  const h = makeHarness((payload) => {
    if (payload.type === 'inspectNext') return { done: false, href: '', currentUrl: 'https://site.test/p1' };
    if (payload.type === 'clickNext') return { ok: true };
    if (payload.type === 'extract') throw new Error('Could not establish connection');
    return {};
  }, { isFirefox: true });

  await h.run();
  assert.equal(h.getStatus(), 'errFirefoxActiveTab:2');
}

await testFetchThreePagesWithoutClick();
await testBlockedOnFirstFetchFallsBackToClick();
await testRateLimitAfterSuccessfulFetch();
await testLowFieldDensityFallsBackToClick();
await testHttpErrorCutoff();
await testStopAbortsFetch();
await testFirefoxActiveTabLossMessage();
console.log('paginate: TODO OK');
