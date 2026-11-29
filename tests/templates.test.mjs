/*
 * Archivo: templates.test.mjs
 * Autor: Joel Chala
 * Versión: 1.0
 * Descripción: Pruebas de plantillas por sitio, wildcard anti-ReDoS, roundtrip y rechazo de JSON malicioso.
 * Ruta: ChalaScrape/tests/templates.test.mjs
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import vm from 'node:vm';

const ROOT = path.resolve(import.meta.dirname, '..');

const {
  MAX_IMPORT_BYTES,
  MAX_TEMPLATES,
  TEMPLATE_SCHEMA_VERSION,
  buildTemplateFromState,
  findBestTemplate,
  findSensitiveTemplatePatterns,
  loadTemplates,
  matchUrlPattern,
  mergeImportedTemplates,
  parseTemplatesImportJson,
  patternSpecificity,
  saveTemplates,
  serializeTemplatesBundle,
  suggestUrlPattern,
  validateTemplate,
} = await import(pathToFileURL(path.join(ROOT, 'src/sidepanel/templates.js')).href);

// Verifica coincidencia con comodín *, especificidad y ausencia de ReDoS ante patrones hostiles.
function testUrlMatchingAndAntiRedos() {
  assert.equal(matchUrlPattern('https://books.toscrape.com/*', 'https://books.toscrape.com/catalogue/page-2.html'), true);
  assert.equal(matchUrlPattern('https://books.toscrape.com/catalogue/*', 'https://books.toscrape.com/index.html'), false);
  assert.equal(suggestUrlPattern('https://books.toscrape.com/catalogue/page-2.html?x=1'), 'https://books.toscrape.com/catalogue/page-2.html*');
  assert.equal(
    suggestUrlPattern('https://app.test/list?token=abc&email=user@test.com#sec'),
    'https://app.test/list*',
    'suggestUrlPattern debe eliminar query y hash por privacidad'
  );
  assert.equal(suggestUrlPattern('chrome://extensions'), '');

  const safeTpl = { name: 'Segura', urlPattern: 'https://shop.test/list?page=2&sort=asc&side=left*', group: { frameUrl: '' } };
  const sensTpl = {
    name: 'Sensible',
    urlPattern: 'https://app.test/list?token=xyz&session=1&sid=2&key=3&auth=4&password=5&email=a@b&user=u&access_token=t&api_key=k',
    group: { frameUrl: '' },
  };
  const hits = findSensitiveTemplatePatterns([safeTpl, sensTpl]);
  assert.equal(hits.length, 1);
  assert.equal(hits[0].name, 'Sensible');
  for (const p of ['token', 'session', 'sid', 'key', 'auth', 'password', 'email', 'user', 'access_token', 'api_key']) {
    assert.ok(hits[0].params.includes(p), `debe detectar parámetro sensible: ${p}`);
  }

  const generic = { name: 'Genérica', urlPattern: 'https://shop.test/*' };
  const specific = { name: 'Específica', urlPattern: 'https://shop.test/catalogo/ofertas/*' };
  assert.ok(patternSpecificity(specific.urlPattern) > patternSpecificity(generic.urlPattern));
  assert.equal(findBestTemplate([generic, specific], 'https://shop.test/catalogo/ofertas/2')?.name, 'Específica');
  assert.equal(findBestTemplate([generic, specific], 'https://otro.test/'), null);

  // Patrón con docenas de comodines que haría backtracking exponencial en regex mal construido.
  const hostilePattern = 'a*'.repeat(30) + 'b';
  const hostileInput = 'a'.repeat(120) + 'c';
  const start = performance.now();
  const matched = matchUrlPattern(hostilePattern, hostileInput);
  const elapsed = performance.now() - start;
  assert.equal(matched, false);
  assert.ok(elapsed < 50, `el matcher wildcard debe terminar en < 50 ms (tardó ${elapsed} ms)`);
}

// Verifica creación desde estado, almacenamiento, exportación/importación ida y vuelta y resolución de conflictos.
async function testRoundtripAndStorage() {
  const baseTpl = buildTemplateFromState({
    name: 'Catálogo Libros',
    urlPattern: 'https://books.toscrape.com/*',
    state: {
      cols: [{ key: '>h3>a', name: 'Título' }, { key: '>p.price', name: 'Precio' }],
      hidden: ['>button.btn'],
      colTypes: { '>p.price': 'currency:en' },
      group: { sel: '#books', key: 'li.col-xs-6', frameId: 99, frameSel: '', frameUrl: '', manual: false },
      next: { sel: 'li.next>a', tag: 'a', cls: '', label: 'next' },
      mode: 'next',
      delay: 1.5,
      dedupe: true,
      cleanTypes: true,
      keyVersion: 2,
    },
  });

  // Confirma que frameId efímero no se serializa dentro de la plantilla.
  assert.equal('frameId' in baseTpl.group, false);
  assert.equal(baseTpl.schemaVersion, TEMPLATE_SCHEMA_VERSION);

  const json = serializeTemplatesBundle([baseTpl]);
  const parsed = parseTemplatesImportJson(json);
  assert.deepEqual(parsed, [baseTpl]);

  const store = {};
  const fakeStorage = {
    get: async (k) => ({ [k]: store[k] }),
    set: async (o) => { Object.assign(store, structuredClone(o)); },
  };
  await saveTemplates([baseTpl], fakeStorage);
  assert.deepEqual(await loadTemplates(fakeStorage), [baseTpl]);

  // Conflictos de nombre: duplicate vs replace.
  const updated = { ...baseTpl, delay: 2.5 };
  const duplicated = mergeImportedTemplates([baseTpl], [updated], 'duplicate');
  assert.equal(duplicated.length, 2);
  assert.equal(duplicated[1].name, 'Catálogo Libros (2)');

  const replaced = mergeImportedTemplates([baseTpl], [updated], 'replace');
  assert.equal(replaced.length, 1);
  assert.equal(replaced[0].delay, 2.5);
}

// Verifica rechazo estricto de JSON malicioso, tamaños extremos, XSS literal y selectores inválidos en queryDeep.
function testMaliciousImportsAndSelectors() {
  const validTpl = buildTemplateFromState({
    name: 'Base',
    urlPattern: 'https://example.test/*',
    state: {
      cols: [{ key: 'c0', name: 'Col' }],
      hidden: [],
      colTypes: {},
      group: { sel: '#tbl', key: 'tr' },
      next: null,
      mode: 'next',
      delay: 2,
      dedupe: true,
      cleanTypes: true,
      keyVersion: 2,
    },
  });

  // 1. Campos desconocidos en paquete o plantilla.
  assert.throws(() => parseTemplatesImportJson(JSON.stringify({ schemaVersion: 1, templates: [], extra: 1 })), /Campo no permitido/);
  assert.throws(
    () => parseTemplatesImportJson(JSON.stringify({ schemaVersion: 1, templates: [{ ...validTpl, evil: true }] })),
    /Campo no permitido/
  );

  // 2. schemaVersion inválido.
  assert.throws(() => parseTemplatesImportJson(JSON.stringify({ schemaVersion: 99, templates: [] })), /schemaVersion/);
  assert.throws(() => validateTemplate({ ...validTpl, schemaVersion: 2 }), /schemaVersion/);

  // 3. Prototipos peligrosos (__proto__ / constructor).
  assert.throws(() => parseTemplatesImportJson('{"schemaVersion":1,"templates":[],"__proto__":{"polluted":true}}'), /Campo no permitido/);
  assert.throws(
    () => parseTemplatesImportJson(JSON.stringify({ schemaVersion: 1, templates: [{ ...validTpl, renamedCols: JSON.parse('{"__proto__":"x"}') }] })),
    /prohibida/i
  );

  // 4. Tipos incorrectos y longitudes excesivas.
  assert.throws(() => validateTemplate({ ...validTpl, delay: '2' }), /delay/);
  assert.throws(() => validateTemplate({ ...validTpl, dedupe: 'true' }), /dedupe/);
  assert.throws(() => validateTemplate({ ...validTpl, name: 'x'.repeat(121) }), /Longitud inválida/);
  assert.throws(() => validateTemplate({ ...validTpl, colTypes: { c0: 'eval:alert(1)' } }), /Tipo inválido/);

  // 5. Patrones de URL hostiles.
  assert.throws(() => validateTemplate({ ...validTpl, urlPattern: 'javascript:alert(1)' }), /peligroso/);
  assert.throws(() => validateTemplate({ ...validTpl, urlPattern: 'data:text/html,<script>alert(1)</script>' }), /peligroso/);
  assert.throws(() => validateTemplate({ ...validTpl, urlPattern: 'https://a.test/\n' }), /control/);

  // 6. Límites de tamaño (> 1 MB) y cantidad (> 200).
  const hugePayload = JSON.stringify({
    schemaVersion: 1,
    templates: Array.from({ length: 2500 }, (_, i) => ({ ...validTpl, name: `P${i}`, urlPattern: `https://example.test/${'a'.repeat(400)}/${i}` })),
  });
  assert.ok(Buffer.byteLength(hugePayload, 'utf8') > MAX_IMPORT_BYTES);
  assert.throws(() => parseTemplatesImportJson(hugePayload), /demasiado grande/i);

  const tooMany = JSON.stringify({
    schemaVersion: 1,
    templates: Array.from({ length: MAX_TEMPLATES + 1 }, (_, i) => ({ ...validTpl, name: `T${i}` })),
  });
  assert.throws(() => parseTemplatesImportJson(tooMany), /200/);

  // 7. Nombres con <script> o <img onerror> pasan validación como datos puros porque UI usa textContent.
  const xssName = '<script>alert(1)</script><img src=x onerror=alert(2)>';
  const xssBundle = parseTemplatesImportJson(serializeTemplatesBundle([{ ...validTpl, name: xssName }]));
  assert.equal(xssBundle[0].name, xssName);

  // 8. Selectores CSS inválidos importados no rompen queryDeep() en src/content/dom.js.
  const domSource = fs.readFileSync(path.join(ROOT, 'src/content/dom.js'), 'utf8');
  const ctx = {
    window: {},
    document: {
      documentElement: {},
      body: {},
      querySelector: (sel) => { throw new SyntaxError(`Selector inválido: ${sel}`); },
      querySelectorAll: () => [],
    },
    location: { href: 'https://example.test' },
    CSS: { escape: (s) => s },
    URL,
  };
  ctx.window = ctx;
  vm.runInNewContext(domSource, ctx);
  assert.equal(ctx.__chalaScrapeDom.queryDeep('div[unclosed'), null);
}

testUrlMatchingAndAntiRedos();
await testRoundtripAndStorage();
testMaliciousImportsAndSelectors();
console.log('templates: TODO OK');
