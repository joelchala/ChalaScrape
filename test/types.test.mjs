/*
 * Archivo: types.test.mjs
 * Autor: Joel Chala
 * Versión: 1.1
 * Descripción: Pruebas unitarias de inferencia por columna, formato z, roundtrip SheetJS (.xlsx) y benchmark 50k.
 * Ruta: ChalaScrape/test/types.test.mjs
 */

import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const ROOT = path.resolve(import.meta.dirname, '..');
const require = createRequire(import.meta.url);
const XLSX = require(path.join(ROOT, 'lib/xlsx.full.min.js'));

const { buildXlsxAsync, buildCsvAsync, buildTsv, buildJson } = await import(
  pathToFileURL(path.join(ROOT, 'sidepanel/export.js')).href
);
const { createPanelRenderer } = await import(pathToFileURL(path.join(ROOT, 'sidepanel/ui.js')).href);
const {
  EXPORT_INFER_SAMPLE,
  PREVIEW_INFER_SAMPLE,
  convertCellForXlsx,
  inferColumnType,
  parseCellValue,
  resolveColumnPlans,
  resolveColumnPlansAsync,
  ymdToExcelSerial,
} = await import(pathToFileURL(path.join(ROOT, 'sidepanel/types.js')).href);

// Verifica todos los casos de la tabla requerida: números, moneda, porcentajes, fechas, ambigüedad y texto protegido.
function testRequiredCases() {
  // Números es / en / fr (espacio y NBSP) / contable / negativo.
  assert.equal(parseCellValue('1.234,50', 'number', 'es').value, 1234.5);
  assert.equal(parseCellValue('1,234.50', 'number', 'en').value, 1234.5);
  assert.equal(parseCellValue('1 234,50', 'number', 'fr').value, 1234.5);
  assert.equal(parseCellValue('1\u00A0234,50', 'number', 'fr').value, 1234.5);
  assert.equal(parseCellValue('(1,234.50)', 'number', 'en').value, -1234.5);
  assert.equal(parseCellValue('-1.234,50', 'number', 'es').value, -1234.5);

  // "1.234" y "1,500" solos en columna se marcan ambiguos.
  const ambNum = inferColumnType(['1.234', '2.500']);
  assert.equal(ambNum.type, 'number');
  assert.equal(ambNum.ambiguous, true);
  assert.equal(parseCellValue('1.234', 'number', 'es').value, 1234);
  assert.equal(parseCellValue('1.234', 'number', 'en').value, 1.234);

  const ambComma = inferColumnType(['1,500']);
  assert.equal(ambComma.type, 'number');
  assert.equal(ambComma.ambiguous, true);
  assert.equal(parseCellValue('1,500', 'number', 'en').value, 1500);
  assert.equal(parseCellValue('1,500', 'number', 'es').value, 1.5);

  // Monedas con prefijo/sufijo, signo negativo antes/después del símbolo y formato SheetJS respetando miles/decimales.
  assert.deepEqual(convertCellForXlsx('RD$ 1,250.00', { effectiveType: 'currency', effectiveFormat: 'en' }), {
    t: 'n', v: 1250, z: '"RD$"#,##0.00',
  });
  assert.deepEqual(convertCellForXlsx('US$ 99.99', { effectiveType: 'currency', effectiveFormat: 'en' }), {
    t: 'n', v: 99.99, z: '"US$"0.00',
  });
  assert.deepEqual(convertCellForXlsx('$99.99', { effectiveType: 'currency', effectiveFormat: 'en' }), {
    t: 'n', v: 99.99, z: '"$"0.00',
  });
  assert.deepEqual(convertCellForXlsx('-RD$ 50.00', { effectiveType: 'currency', effectiveFormat: 'en' }), {
    t: 'n', v: -50, z: '"RD$"0.00',
  });
  assert.deepEqual(convertCellForXlsx('RD$ -50.00', { effectiveType: 'currency', effectiveFormat: 'en' }), {
    t: 'n', v: -50, z: '"RD$"0.00',
  });
  assert.deepEqual(convertCellForXlsx('€ 1.234,50', { effectiveType: 'currency', effectiveFormat: 'es' }), {
    t: 'n', v: 1234.5, z: '"€"#,##0.00',
  });
  assert.deepEqual(convertCellForXlsx('1.234,50 €', { effectiveType: 'currency', effectiveFormat: 'es' }), {
    t: 'n', v: 1234.5, z: '#,##0.00 "€"',
  });

  // Porcentajes.
  assert.deepEqual(convertCellForXlsx('15%', { effectiveType: 'percent', effectiveFormat: 'en' }), {
    t: 'n', v: 0.15, z: '0.00%',
  });
  assert.deepEqual(convertCellForXlsx('15,5 %', { effectiveType: 'percent', effectiveFormat: 'es' }), {
    t: 'n', v: 0.155, z: '0.00%',
  });
  assert.deepEqual(convertCellForXlsx('0.5%', { effectiveType: 'percent', effectiveFormat: 'en' }), {
    t: 'n', v: 0.005, z: '0.00%',
  });

  // Fechas: serial exacto en UTC sin desfase de un día.
  const expectedNov27 = ymdToExcelSerial(2026, 11, 27);
  assert.equal(expectedNov27, 46353);
  assert.equal(inferColumnType(['27/11/2026']).format, 'dmy');
  assert.equal(inferColumnType(['11/27/2026']).format, 'mdy');
  assert.equal(inferColumnType(['2026-11-27']).format, 'iso');
  assert.equal(parseCellValue('27/11/2026', 'date', 'dmy').serial, expectedNov27);
  assert.equal(parseCellValue('11/27/2026', 'date', 'mdy').serial, expectedNov27);
  assert.equal(parseCellValue('2026-11-27', 'date', 'iso').serial, expectedNov27);

  // "05/06/2026" sin días > 12 en la columna es ambiguo; el usuario elige dmy o mdy.
  const ambDate = inferColumnType(['05/06/2026', '01/02/2026']);
  assert.equal(ambDate.type, 'date');
  assert.equal(ambDate.ambiguous, true);
  assert.equal(parseCellValue('05/06/2026', 'date', 'dmy').serial, ymdToExcelSerial(2026, 6, 5));
  assert.equal(parseCellValue('05/06/2026', 'date', 'mdy').serial, ymdToExcelSerial(2026, 5, 6));

  // Casos que DEBEN quedarse como texto: códigos, tarjetas, teléfonos, IPs y fechas con hora o nombre de mes.
  for (const keepText of [
    '00123',
    '4111111111111111',
    '809-555-1234',
    '+1 (809) 555-1234',
    '1.2.3',
    '192.168.0.1',
    '2026-11-27 14:30',
    '27 nov 2026',
    'Nov 27, 2026',
    'N/A',
  ]) {
    assert.equal(inferColumnType([keepText]).type, 'text', `${keepText} debe inferirse como text`);
    assert.equal(parseCellValue(keepText, 'number', 'en'), null, `${keepText} no debe parsearse como número`);
    assert.equal(parseCellValue(keepText, 'date', 'iso'), null, `${keepText} no debe parsearse como fecha`);
  }
  assert.equal(convertCellForXlsx('', { effectiveType: 'number', effectiveFormat: 'en' }), '');
  assert.equal(convertCellForXlsx('N/A', { effectiveType: 'number', effectiveFormat: 'en' }), 'N/A');
}

// Verifica inferencia por columna, formato z exacto (años "0", enteros sin punto colgando) y umbral 80 %.
function testColumnInferenceAndFormats() {
  // Columna de años -> formato "0" sin separador de miles.
  const [yearPlan] = resolveColumnPlans(
    [{ key: 'yr', name: 'Año' }],
    [['2024'], ['2025'], ['2026']],
    {},
    true
  );
  assert.equal(yearPlan.effectiveType, 'number');
  assert.deepEqual(convertCellForXlsx('2026', yearPlan), { t: 'n', v: 2026, z: '0' });

  // Enteros 900 y 1234 -> sin punto decimal colgando ni "#,##0.##".
  const [intPlan] = resolveColumnPlans(
    [{ key: 'qty', name: 'Cantidad' }],
    [['900'], ['1234']],
    {},
    true
  );
  const cell900 = convertCellForXlsx('900', intPlan);
  const cell1234 = convertCellForXlsx('1234', intPlan);
  assert.equal(cell900.z, '0');
  assert.equal(cell1234.z, '0');
  assert.ok(!cell900.z.endsWith('.') && !cell900.z.includes('#,##0.##'));

  // Una sola celda con decimal/coma desambigua toda la columna ("1.234" pasa a es -> 1234 con z="#,##0.##" prohibido).
  const [esPlan] = resolveColumnPlans(
    [{ key: 'amt', name: 'Monto' }],
    [['1.234'], ['2.500,50'], ['900']],
    {},
    true
  );
  assert.equal(esPlan.effectiveFormat, 'es');
  assert.equal(esPlan.useThousands, true);
  assert.equal(esPlan.decimals, 2);
  assert.deepEqual(convertCellForXlsx('900', esPlan), { t: 'n', v: 900, z: '#,##0.00' });

  // Un solo día > 12 desambigua toda la columna de fechas hacia dd/mm/yyyy.
  const inferredDmy = inferColumnType(['05/06/2026', '27/11/2026']);
  assert.equal(inferredDmy.type, 'date');
  assert.equal(inferredDmy.format, 'dmy');
  assert.equal(inferredDmy.ambiguous, false);

  // Menos del 80 % convertible (3 de 4 = 75 %) no se convierte automáticamente, pero el usuario puede forzarlo.
  const cols = [{ key: 'c0', name: 'Dato' }];
  const rows = [['100'], ['200'], ['300'], ['N/A']];
  assert.equal(resolveColumnPlans(cols, rows, {}, true)[0].effectiveType, 'text');
  const forced = resolveColumnPlans(cols, rows, { c0: 'number:en' }, true)[0];
  assert.equal(forced.effectiveType, 'number');
  assert.equal(forced.effectiveFormat, 'en');
}

// Verifica no destructividad y roundtrip real en .xlsx con SheetJS (tipos, valores y sin desfase de fecha).
async function testNonDestructiveAndXlsxRoundtrip() {
  const cols = [
    { key: 'code', name: 'Código' },
    { key: 'price', name: 'Precio' },
    { key: 'pct', name: 'Margen' },
    { key: 'date', name: 'Fecha' },
    { key: 'amb', name: 'Monto' },
  ];
  const rows = [
    ['00123', 'RD$ 1,250.00', '15,5 %', '27/11/2026', '1.234'],
    ['00456', 'RD$ (250.00)', '10,0 %', '2026-11-28', '2.500'],
  ];

  const plansOn = resolveColumnPlans(cols, rows, { amb: 'number:es' }, true);
  assert.equal(plansOn[0].effectiveType, 'text');
  assert.equal(plansOn[1].effectiveType, 'currency');
  assert.equal(plansOn[2].effectiveType, 'percent');
  assert.equal(plansOn[3].effectiveType, 'date');
  assert.equal(plansOn[4].effectiveType, 'number');

  const xlsxOn = await buildXlsxAsync(XLSX, cols, rows, { colPlans: plansOn });
  const shOn = XLSX.read(new Uint8Array(xlsxOn), { type: 'array' }).Sheets.ChalaScrape;
  assert.equal(shOn.A2.t, 's');
  assert.equal(shOn.A2.v, '00123');
  assert.equal(shOn.B2.t, 'n');
  assert.equal(shOn.B2.v, 1250);
  assert.equal(shOn.B3.v, -250);
  assert.equal(shOn.C2.t, 'n');
  assert.equal(shOn.C2.v, 0.155);
  assert.equal(shOn.D2.t, 'n');
  assert.equal(shOn.D2.v, 46353);
  assert.equal(shOn.E2.t, 'n');
  assert.equal(shOn.E2.v, 1234);
  assert.equal(shOn.E2.z, undefined); // SheetJS.read default no puebla .z, validado en convertCellForXlsx:
  assert.equal(convertCellForXlsx('1.234', plansOn[4]).z, '#,##0');

  const shDates = XLSX.read(new Uint8Array(xlsxOn), { type: 'array', cellDates: true }).Sheets.ChalaScrape;
  assert.equal(shDates.D2.v.toISOString().slice(0, 10), '2026-11-27');
  assert.equal(shDates.D3.v.toISOString().slice(0, 10), '2026-11-28');

  // Limpieza desactivada: todo vuelve a salir como texto original.
  const plansOff = resolveColumnPlans(cols, rows, { amb: 'number:es' }, false);
  const xlsxOff = await buildXlsxAsync(XLSX, cols, rows, { colPlans: plansOff });
  const shOff = XLSX.read(new Uint8Array(xlsxOff), { type: 'array' }).Sheets.ChalaScrape;
  for (const ref of ['A2', 'B2', 'C2', 'D2', 'E2']) {
    assert.equal(shOff[ref].t, 's', `con limpieza apagada ${ref} debe ser texto`);
  }
  assert.equal(shOff.B2.v, 'RD$ 1,250.00');

  // CSV, TSV y JSON conservan siempre el texto original.
  const csv = await buildCsvAsync(XLSX, cols, rows);
  assert.ok(csv.includes('RD$ 1,250.00') && csv.includes('27/11/2026'));
  assert.ok(buildTsv(cols, rows).includes('00123\tRD$ 1,250.00'));
  assert.equal(JSON.parse(buildJson(cols, rows))[0].Precio, 'RD$ 1,250.00');
}

// Mide inferencia con muestra de vista previa (1,000), inferencia completa y exportación .xlsx con 50,000 filas.
async function benchmark50k() {
  const cols = [
    { key: 'id', name: 'ID' },
    { key: 'price', name: 'Precio' },
    { key: 'pct', name: 'Tasa' },
    { key: 'date', name: 'Fecha' },
  ];
  const rows = Array.from({ length: 50_000 }, (_, i) => [
    String(10000 + i),
    `RD$ ${(100 + (i % 900)).toFixed(2)}`,
    `${(i % 25) + 0.5}%`,
    '27/11/2026',
  ]);

  // Mide inferencia asíncrona por lotes (5,000 + barrido barato) y exportación .xlsx con 50k x 4 y 50k x 20.
  let yieldCount = 0;
  const countYield = async () => {
    yieldCount++;
    await new Promise((r) => setTimeout(r, 0));
  };

  const t0 = performance.now();
  const previewPlans = resolveColumnPlans(cols, rows, {}, true, { maxSample: PREVIEW_INFER_SAMPLE });
  const previewPlansMs = Math.round((performance.now() - t0) * 100) / 100;

  const t1 = performance.now();
  const asyncPlans = await resolveColumnPlansAsync(cols, rows, {}, true, {
    maxSample: EXPORT_INFER_SAMPLE,
    onProgress() {},
    yieldFn: countYield,
  });
  const inferAsyncMs = Math.round((performance.now() - t1) * 100) / 100;

  const t2 = performance.now();
  const xlsxData = await buildXlsxAsync(XLSX, cols, rows, { colPlans: asyncPlans });
  const xlsxExportMs = Math.round((performance.now() - t2) * 100) / 100;
  const total4Ms = Math.round((inferAsyncMs + xlsxExportMs) * 100) / 100;

  // Verifica desambiguación barata más allá de la muestra (fila 6,000 desambigua "1.234").
  const ambRows = Array.from({ length: 6500 }, (_, i) => [i === 6000 ? '2.500,50' : '1.234']);
  let ambYields = 0;
  const [resolvedAmb] = await resolveColumnPlansAsync(
    [{ key: 'amt', name: 'Monto' }],
    ambRows,
    {},
    true,
    { maxSample: EXPORT_INFER_SAMPLE, chunkSize: 2500, yieldFn: async () => { ambYields++; } }
  );
  assert.equal(resolvedAmb.effectiveType, 'number');
  assert.equal(resolvedAmb.effectiveFormat, 'es');
  assert.equal(resolvedAmb.needsChoice, false);
  assert.ok(ambYields >= 2, `la inferencia debe ceder el hilo entre lotes (${ambYields})`);

  // Benchmark 50k x 20 columnas.
  const cols20 = Array.from({ length: 20 }, (_, i) => ({ key: `c${i}`, name: `Col ${i + 1}` }));
  const rows20 = Array.from({ length: 50_000 }, (_, r) =>
    cols20.map((_, c) => {
      const m = c % 4;
      if (m === 0) return String(10000 + r);
      if (m === 1) return `RD$ ${(100 + (r % 900)).toFixed(2)}`;
      if (m === 2) return `${(r % 25) + 0.5}%`;
      return '27/11/2026';
    })
  );
  const w0 = performance.now();
  const plans20 = await resolveColumnPlansAsync(cols20, rows20, {}, true, { maxSample: EXPORT_INFER_SAMPLE });
  const infer20Ms = Math.round((performance.now() - w0) * 100) / 100;
  const w1 = performance.now();
  const xlsx20 = await buildXlsxAsync(XLSX, cols20, rows20, { colPlans: plans20 });
  const export20Ms = Math.round((performance.now() - w1) * 100) / 100;
  const total20Ms = Math.round((infer20Ms + export20Ms) * 100) / 100;
  assert.equal(new Uint8Array(xlsx20)[0], 0x50);

  // Mide render() sobre 50,000 filas (muestra + caché de planes + vista previa DOM acotada).
  const makeNode = (tag = 'div') => ({
    tagName: tag.toUpperCase(),
    textContent: '',
    title: '',
    value: '',
    checked: false,
    hidden: false,
    disabled: false,
    className: '',
    options: [{ textContent: '' }],
    _kids: [],
    classList: { toggle() {} },
    setAttribute() {},
    addEventListener() {},
    appendChild(kid) { this._kids.push(kid); },
    append(...kids) { this._kids = kids; },
    replaceChildren(...kids) { this._kids = kids; },
    querySelectorAll() { return []; },
    querySelector() { return null; },
  });
  const byId = new Map();
  for (const id of [
    'empty', 'tableWrap', 'counts', 'more', 'planBtn', 'mode', 'delay', 'delayOut',
    'dedupe', 'cleanTypes', 'nextRow', 'nextLabel', 'runBtn', 'detectBtn', 'cycleBtn',
    'pickContainerBtn', 'autoModeBtn', 'pickBtn', 'clearBtn', 'csvBtn', 'xlsxBtn',
    'jsonBtn', 'copyBtn', 'notice',
  ]) byId.set(id, makeNode());
  const grid = { ...makeNode('table'), tHead: makeNode('thead'), tBodies: [makeNode('tbody')] };
  grid.tHead.querySelectorAll = () => cols.map(() => ({
    querySelector: (s) => (s === '.col-type' ? makeNode('select') : makeNode('span')),
  }));
  byId.set('grid', grid);
  const prevDoc = globalThis.document;
  globalThis.document = {
    body: { classList: { toggle() {} } },
    createElement: (tag) => makeNode(tag),
    getElementById: (id) => byId.get(id) || makeNode(),
  };
  let renderColdMs = 0;
  let renderWarmMs = 0;
  try {
    const renderPanel = createPanelRenderer({
      previewRows: 100,
      monetizationEnabled: false,
      t: (k) => k,
      onRenameCol() {},
      onDeleteCol() {},
      onChangeColType() {},
    });
    const fakeState = { cols, rows, mode: 'next', delay: 2, dedupe: true, cleanTypes: true, group: null, next: null };
    const r0 = performance.now();
    const plansForRender = resolveColumnPlans(cols, rows, {}, true, { maxSample: PREVIEW_INFER_SAMPLE });
    renderPanel({ state: fakeState, running: false, exporting: false, hasPro: true, keyVersionMismatch: false, crossOriginNotice: false, colPlans: plansForRender });
    renderColdMs = Math.round((performance.now() - r0) * 100) / 100;

    const r1 = performance.now();
    renderPanel({ state: fakeState, running: false, exporting: false, hasPro: true, keyVersionMismatch: false, crossOriginNotice: false, colPlans: plansForRender });
    renderWarmMs = Math.round((performance.now() - r1) * 100) / 100;
  } finally {
    globalThis.document = prevDoc;
  }

  const bytes = new Uint8Array(xlsxData);
  assert.equal(previewPlans[0].effectiveType, 'number');
  assert.equal(previewPlans[1].effectiveType, 'currency');
  assert.equal(previewPlans[2].effectiveType, 'percent');
  assert.equal(previewPlans[3].effectiveType, 'date');
  assert.ok(yieldCount >= 1, `debe ceder el hilo en inferencia 50k (${yieldCount})`);
  assert.ok(total4Ms < 2000, `50k x 4 (infer + xlsx) debe tardar < 2000 ms (tardó ${total4Ms} ms)`);
  assert.equal(bytes[0], 0x50);
  assert.equal(bytes[1], 0x4B);
  console.log(
    `BENCHMARK 50k x 4: renderColdMs=${renderColdMs} renderWarmMs=${renderWarmMs} previewPlansMs=${previewPlansMs} inferAsyncMs=${inferAsyncMs} xlsxExportMs=${xlsxExportMs} totalMs=${total4Ms} yields=${yieldCount}`
  );
  console.log(
    `BENCHMARK 50k x 20: inferAsyncMs=${infer20Ms} xlsxExportMs=${export20Ms} totalMs=${total20Ms}`
  );
}

testRequiredCases();
testColumnInferenceAndFormats();
await testNonDestructiveAndXlsxRoundtrip();
await benchmark50k();
console.log('types: TODO OK');
