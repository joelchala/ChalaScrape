/*
 * Archivo: detector.test.mjs
 * Autor: Joel Chala
 * Versión: 1.0
 * Descripción: Pruebas unitarias de clasificación de clases CSS, huella estructural, Shadow DOM y estabilidad de claves.
 * Ruta: ChalaScrape/tests/detector.test.mjs
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

const ROOT = path.resolve(import.meta.dirname, '..');
const domSource = fs.readFileSync(path.join(ROOT, 'src/content/dom.js'), 'utf8');

// Carga content/dom.js en un contexto aislado con mocks mínimos de window/document/location.
function loadDomHelpers() {
  const ctx = {
    window: {},
    document: {
      documentElement: {},
      body: {},
      createElement: () => ({ setAttribute() {}, textContent: '' }),
      querySelector: () => null,
      querySelectorAll: () => [],
    },
    location: { href: 'https://example.test/page', origin: 'https://example.test' },
    CSS: { escape: (s) => s },
    URL,
    TextDecoder,
  };
  ctx.window = ctx;
  vm.runInNewContext(domSource, ctx);
  return ctx.__chalaScrapeDom;
}

const D = loadDomHelpers();

// Crea un nodo simulado para probar seg(), reliableClass() y structKey().
function makeEl(localName, classes = [], children = [], { id = '', width = 120, height = 40 } = {}) {
  return {
    localName,
    id,
    classList: classes,
    children,
    childNodes: [],
    parentElement: null,
    getAttribute: (k) => (k === 'class' ? classes.join(' ') : null),
    getBoundingClientRect: () => ({ width, height }),
    getRootNode() { return null; },
  };
}

// Verifica que las clases utilitarias/hash se marcan no confiables y las semánticas se conservan intactas.
function testClassReliability() {
  for (const bad of [
    '', 'a', 'css-1x2y3z', 'sc-AbCdEf', '_card_1x9z2_14',
    'flex', 'grid-cols-2', 'bg-white/90', 'md:p-6', 'p-4', 'w-[200px]', 'rounded-lg',
    'd-flex', 'd-inline-flex', 'd-md-grid', 'flex-column',
  ]) {
    assert.equal(D.isUnreliableClass(bad), true, `debe marcar como no confiable: "${bad}"`);
  }
  for (const good of ['col-xs-6', 'product_pod', 'image_container', 'thumbnail', 'price_color', 'instock', 'btn', 'card', 'vrow', 'offer']) {
    assert.equal(D.isUnreliableClass(good), false, `debe conservar como confiable: "${good}"`);
  }

  // Estabilidad: books.toscrape conserva exactamente seg() de v1.1.0.
  const bookLi = makeEl('li', ['col-xs-6', 'col-sm-4']);
  assert.equal(D.seg(bookLi), 'li.col-xs-6');

  // Si la primera clase es un hash pero existe otra confiable después, elige la confiable.
  const mixed = makeEl('div', ['css-9z8y7x', 'product_pod']);
  assert.equal(D.seg(mixed), 'div.product_pod');

  // Si todas las clases son utilitarias/hash, seg() cae solo en la etiqueta.
  const pureTailwind = makeEl('div', ['css-1a2b3c', 'flex', 'p-4', 'bg-white']);
  assert.equal(D.seg(pureTailwind), 'div');
}

// Verifica generación de huella estructural para tarjetas Tailwind/hash y tablas div sin roles.
function testStructuralKey() {
  const card = makeEl('div', ['css-1a2b3c', 'flex'], [
    makeEl('img', []),
    makeEl('h3', []),
    makeEl('p', []),
    makeEl('span', []),
  ]);
  assert.equal(D.structKey(card), 'div~[img,h3,p,span]');

  // Wrapper div único con múltiples hijos internos desciende 1 nivel para describir su estructura real.
  const wrapped = makeEl('div', ['sc-AbCdEf'], [
    makeEl('div', ['p-4'], [makeEl('span', []), makeEl('span', [])]),
  ]);
  assert.equal(D.structKey(wrapped), 'div~[span,span]');

  // Elemento sin hijos visibles devuelve cadena vacía.
  const leaf = makeEl('div', [], []);
  assert.equal(D.structKey(leaf), '');
}

// Verifica la lógica de navegación profunda queryDeep() sobre límites " >>> " de Shadow DOM abierto.
function testQueryDeep() {
  const target = { ok: true };
  const shadow = { querySelector: (s) => (s === '.offers' ? target : null) };
  const host = { shadowRoot: shadow };
  const fakeDoc = { querySelector: (s) => (s === '#host' ? host : null) };
  assert.equal(D.queryDeep('#host >>> .offers', fakeDoc), target);
  assert.equal(D.queryDeep('#missing >>> .offers', fakeDoc), null);
}

// Verifica utilidades para documentos inertes (isInertVisible, abs con base y sameOriginHref).
function testInertAndSameOriginHref() {
  assert.equal(D.abs('page-2.html', 'https://example.test/dir/page-1.html'), 'https://example.test/dir/page-2.html');

  const visNode = { hidden: false, getAttribute: () => 'color: red;' };
  const hiddenAttr = { hidden: true, getAttribute: () => '' };
  const hiddenCss = { hidden: false, getAttribute: () => 'padding: 4px; display: none;' };
  assert.equal(D.isInertVisible(visNode), true);
  assert.equal(D.isInertVisible(hiddenAttr), false);
  assert.equal(D.isInertVisible(hiddenCss), false);

  const link = (href, { disabled = false } = {}) => ({
    localName: 'a',
    getAttribute: (k) => (k === 'href' ? href : null),
    closest: (sel) => (disabled && sel.includes('disabled') ? {} : null),
  });

  assert.equal(D.sameOriginHref(link('link-pages-2.html'), 'https://example.test/list.html'), 'https://example.test/link-pages-2.html');
  assert.equal(D.sameOriginHref(link('?page=2#top'), 'https://example.test/list.html'), 'https://example.test/list.html?page=2');
  assert.equal(D.sameOriginHref(link('#next'), 'https://example.test/list.html'), '');
  assert.equal(D.sameOriginHref(link('javascript:void(0)'), 'https://example.test/list.html'), '');
  assert.equal(D.sameOriginHref(link('https://other.test/p2'), 'https://example.test/list.html'), '');
  assert.equal(D.sameOriginHref(link('list.html'), 'https://example.test/list.html'), '');
  assert.equal(D.sameOriginHref(link('link-pages-2.html', { disabled: true }), 'https://example.test/list.html'), '');

  // Botón hijo envuelto en un <a href> padre del mismo origen.
  const wrappedBtn = {
    localName: 'button',
    getAttribute: () => null,
    closest: (sel) => (sel === 'a[href]' ? link('/next') : null),
  };
  assert.equal(D.sameOriginHref(wrappedBtn, 'https://example.test/p1'), 'https://example.test/next');
}

// Verifica decodificación HTML según Content-Type, <meta charset>, <meta http-equiv="Content-Type"> y UTF-8.
function testDecodeHtmlBytes() {
  // Codificador simple windows-1252 para bytes de prueba con tildes, ñ y €.
  const toWin1252 = (str) => Uint8Array.from([...str].map((ch) => {
    const cp = ch.codePointAt(0);
    if (cp === 0x20AC) return 0x80;
    if (cp <= 0xFF) return cp;
    throw new Error('No CP1252: ' + ch);
  }));

  const sample = 'España y León · Niño · 14,50 €';
  const body1 = `<p>${sample}</p>`;
  assert.equal(
    D.decodeHtmlBytes(toWin1252(body1), 'text/html; charset=windows-1252'),
    body1,
    'debe decodificar windows-1252 desde Content-Type'
  );

  const metaCharset = `<html><head><meta charset="windows-1252"></head><body>${sample}</body></html>`;
  assert.equal(
    D.decodeHtmlBytes(toWin1252(metaCharset), 'text/html'),
    metaCharset,
    'debe detectar <meta charset="windows-1252">'
  );

  const metaHttpEquiv =
    `<html><head><meta http-equiv="Content-Type" content="text/html; charset=windows-1252"></head><body>${sample}</body></html>`;
  assert.equal(
    D.decodeHtmlBytes(toWin1252(metaHttpEquiv), ''),
    metaHttpEquiv,
    'debe detectar <meta http-equiv="Content-Type">'
  );

  const utf8Bytes = new TextEncoder().encode(`<p>${sample}</p>`);
  assert.equal(D.decodeHtmlBytes(utf8Bytes, 'text/html'), `<p>${sample}</p>`, 'sin charset debe usar UTF-8');
  assert.equal(
    D.decodeHtmlBytes(utf8Bytes, 'text/html; charset=desconocido-xyz'),
    `<p>${sample}</p>`,
    'charset inválido debe caer en UTF-8 sin lanzar excepción'
  );
}

testClassReliability();
testStructuralKey();
testQueryDeep();
testInertAndSameOriginHref();
testDecodeHtmlBytes();
console.log('detector: TODO OK');
