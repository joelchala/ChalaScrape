/*
 * Archivo: monetization.test.mjs
 * Autor: Joel Chala
 * Versión: 1.0
 * Descripción: Pruebas unitarias y de empaquetado para el interruptor de monetización.
 * Ruta: ChalaScrape/tests/monetization.test.mjs
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { extractZipEntry, listZipEntries } from '../tools/make-mv3.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');

// Crea mocks mínimos de DOM, almacenamiento y chrome.* para probar sidepanel/license.js en Node.
function setupMocks({ updateUrl = undefined, initialStorage = {} } = {}) {
  const store = structuredClone(initialStorage);
  const bodyClasses = new Set();
  const elements = new Map();

  const makeEl = (id) => {
    const listeners = {};
    const attrs = {};
    return {
      id,
      hidden: false,
      disabled: false,
      open: false,
      value: '',
      href: '',
      textContent: '',
      classList: {
        _set: new Set(),
        toggle(cls, force) {
          if (force === undefined) this._set.has(cls) ? this._set.delete(cls) : this._set.add(cls);
          else force ? this._set.add(cls) : this._set.delete(cls);
        },
        contains(cls) { return this._set.has(cls); },
      },
      setAttribute(k, v) { attrs[k] = v; if (k === 'href') this.href = v; },
      removeAttribute(k) { delete attrs[k]; if (k === 'href') this.href = ''; },
      hasAttribute(k) { return k in attrs || (k === 'href' && Boolean(this.href)); },
      addEventListener(ev, fn) { (listeners[ev] ||= []).push(fn); },
      async trigger(ev, eventObj = { preventDefault() {} }) {
        for (const fn of listeners[ev] || []) await fn(eventObj);
      },
      showModal() { this.open = true; },
      close() { this.open = false; },
    };
  };

  for (const id of ['planBtn', 'licenseDlg', 'licBuy', 'licForm', 'licActive', 'licKey', 'licActivate', 'licRemove', 'licClose', 'licMsg']) {
    elements.set(id, makeEl(id));
  }

  globalThis.document = {
    body: {
      classList: {
        toggle(cls, force) {
          if (force === undefined) bodyClasses.has(cls) ? bodyClasses.delete(cls) : bodyClasses.add(cls);
          else force ? bodyClasses.add(cls) : bodyClasses.delete(cls);
        },
        contains(cls) { return bodyClasses.has(cls); },
      },
    },
    getElementById: (id) => elements.get(id) || null,
  };

  globalThis.chrome = {
    i18n: { getMessage: (k) => k },
    runtime: { getManifest: () => (updateUrl ? { update_url: updateUrl } : {}) },
    storage: {
      local: {
        get: async (k) => ({ [k]: store[k] }),
        set: async (obj) => { Object.assign(store, structuredClone(obj)); },
        remove: async (k) => { delete store[k]; },
      },
    },
  };

  return { store, elements, bodyClasses };
}

// Verifica que la configuración por defecto mantiene la monetización desactivada y sin tráfico de red.
async function testMonetizationDisabled() {
  const { MONETIZATION_ENABLED } = await import(pathToFileURL(path.join(ROOT, 'src/sidepanel/config.js')).href);
  assert.equal(MONETIZATION_ENABLED, false, 'MONETIZATION_ENABLED debe iniciar en false');

  let fetchCount = 0;
  globalThis.fetch = async () => {
    fetchCount++;
    throw new Error('No debe haber llamadas de red cuando MONETIZATION_ENABLED = false');
  };

  const { elements, bodyClasses } = setupMocks({
    initialStorage: { license: { key: 'OLDKEY00000001', checked: 0 } },
  });
  const mod = await import(pathToFileURL(path.join(ROOT, 'src/sidepanel/license.js')).href + `?off=${Date.now()}`);

  let callbackVal = null;
  await mod.initLicense((v) => { callbackVal = v; });

  assert.equal(callbackVal, true, 'initLicense debe activar funciones completas');
  assert.equal(mod.isPro(), true, 'isPro() debe devolver true siempre');
  assert.equal(bodyClasses.has('monetization-off'), true, 'debe aplicar clase monetization-off');
  assert.equal(elements.get('planBtn').hidden, true, 'planBtn debe permanecer oculto');
  assert.equal(elements.get('licenseDlg').hidden, true, 'licenseDlg debe permanecer oculto');
  assert.equal(elements.get('licBuy').hidden, true, 'licBuy debe permanecer oculto');
  assert.equal(elements.get('licBuy').hasAttribute('href'), false, 'licBuy no debe exponer href');

  mod.openLicense();
  assert.equal(elements.get('licenseDlg').open, false, 'openLicense no debe abrir el modal');
  assert.equal(await mod.getLicense(), null, 'getLicense devuelve null sin hacer fetch');
  await mod.activate('CUALQUIER-CLAVE');
  assert.equal(fetchCount, 0, 'cero llamadas fetch cuando la monetización está apagada');
}

// Crea una copia temporal con MONETIZATION_ENABLED = true para validar el flujo completo de licencias.
async function testMonetizationEnabled() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'chalascrape-mon-'));
  try {
    fs.writeFileSync(path.join(tmpDir, 'config.js'), 'export const MONETIZATION_ENABLED = true;\n', 'utf8');
    fs.copyFileSync(path.join(ROOT, 'src/sidepanel/license.js'), path.join(tmpDir, 'license.js'));

    const calls = [];
    let serverMode = 'valid';
    globalThis.fetch = async (url, init = {}) => {
      calls.push({ url, body: init.body });
      if (serverMode === 'network_error') throw new Error('offline');
      if (serverMode === 'invalid') return new Response(JSON.stringify({ valid: false }), { status: 200 });
      return new Response(JSON.stringify({ valid: true }), { status: 200 });
    };

    const { store, elements, bodyClasses } = setupMocks();
    const modUrl = pathToFileURL(path.join(tmpDir, 'license.js')).href + `?on=${Date.now()}`;
    const mod = await import(modUrl);

    let lastPro = null;
    await mod.initLicense((v) => { lastPro = v; });

    assert.equal(bodyClasses.has('monetization-off'), false, 'no debe tener monetization-off');
    assert.equal(mod.isPro(), false, 'sin licencia previa inicia en Free');
    assert.equal(lastPro, false);
    assert.equal(elements.get('planBtn').hidden, false, 'planBtn visible');
    assert.ok(elements.get('licBuy').href.includes('chaladev.site'), 'licBuy apunta al servidor');

    mod.openLicense();
    assert.equal(elements.get('licenseDlg').open, true, 'openLicense abre el modal');

    // Clave rechazada por el servidor.
    serverMode = 'invalid';
    elements.get('licKey').value = 'CLAVE-MALA';
    await elements.get('licForm').trigger('submit');
    assert.equal(mod.isPro(), false, 'clave inválida mantiene Free');
    assert.equal(elements.get('licMsg').classList.contains('error'), true);
    assert.equal(calls.length, 1, 'consulta /api/paypal?do=license');

    // Clave aprobada por el servidor.
    serverMode = 'valid';
    elements.get('licKey').value = 'GOODCAPTURE0000001';
    await elements.get('licForm').trigger('submit');
    assert.equal(mod.isPro(), true, 'clave válida activa Pro');
    assert.equal(store.license?.key, 'GOODCAPTURE0000001');

    // Revalidación tras >24 h: fallo de red conserva licencia (fail-open).
    store.license.checked = Date.now() - (25 * 60 * 60 * 1000);
    serverMode = 'network_error';
    assert.ok(await mod.getLicense(), 'fallo de red conserva licencia activa');

    // Revalidación tras >24 h: reembolso/inválida revoca Pro.
    store.license.checked = Date.now() - (25 * 60 * 60 * 1000);
    serverMode = 'invalid';
    assert.equal(await mod.getLicense(), null, 'respuesta valid:false revoca licencia');

    // DEV_KEY no debe funcionar si el manifiesto tiene update_url (instalación de tienda).
    setupMocks({ updateUrl: 'https://clients2.google.com/service/update2/crx' });
    const storeMod = await import(pathToFileURL(path.join(tmpDir, 'license.js')).href + `?store=${Date.now()}`);
    serverMode = 'invalid';
    await assert.rejects(() => storeMod.activate('CHALA-DEV-2026'), /licInvalid/);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

// Audita los ZIP generados por tools/make-mv3.mjs para garantizar eliminación de DEV_KEY y manifiesto correcto.
function testPackages() {
  const manifestVersion = JSON.parse(fs.readFileSync(path.join(ROOT, 'src/manifest.json'), 'utf8')).version;
  const distVersionPath = path.join(ROOT, 'dist', 'version');
  const distVersion = fs.existsSync(distVersionPath) ? fs.readFileSync(distVersionPath, 'utf8').trim() : '';
  const pkgVersion = (process.env.VERSION || '').trim() || distVersion || manifestVersion;

  const chromiumZip = path.join(ROOT, 'store', 'paquetes', `ChalaScrape_${pkgVersion}.chromium.zip`);
  const edgeZip = path.join(ROOT, 'store', 'paquetes', `ChalaScrape_${pkgVersion}.edge.zip`);
  const firefoxZip = path.join(ROOT, 'store', 'paquetes', `ChalaScrape_${pkgVersion}.firefox.zip`);

  assert.ok(fs.existsSync(chromiumZip), `debe existir ${chromiumZip}`);
  assert.ok(fs.existsSync(edgeZip), `debe existir ${edgeZip}`);
  assert.ok(fs.existsSync(firefoxZip), `debe existir ${firefoxZip}`);

  const inspect = (zipPath) => {
    const zipBuffer = fs.readFileSync(zipPath);
    const allFiles = listZipEntries(zipBuffer);
    const readEntry = (rel) => {
      const buf = extractZipEntry(zipBuffer, rel);
      assert.ok(buf !== null, `Falta ${rel} dentro de ${path.basename(zipPath)}`);
      return buf.toString('utf8');
    };

    const licenseJs = readEntry('sidepanel/license.js');
    const configJs = readEntry('sidepanel/config.js');
    const manifest = JSON.parse(readEntry('manifest.json'));
    const textFiles = [];
    for (const rel of allFiles) {
      if (/\.(js|mjs|html|css|json|md)$/i.test(rel)) {
        textFiles.push({ file: rel, text: readEntry(rel) });
      }
    }

    return { zipBuffer, licenseJs, configJs, manifest, allFiles, textFiles };
  };

  // Recolecta todo archivo referenciado desde manifest.json, sidepanel/index.html, imports ES y background.js.
  const collectReferencedFiles = (zipBuffer, manifest) => {
    const refs = new Set();
    const readText = (rel) => extractZipEntry(zipBuffer, rel)?.toString('utf8') ?? null;
    const addRef = (rel) => {
      if (!rel || /^(https?:|data:|chrome-extension:)/i.test(rel)) return;
      refs.add(rel.replace(/^\.\//, '').replace(/\\/g, '/'));
    };
    const addIconMap = (map) => {
      if (map && typeof map === 'object') Object.values(map).forEach(addRef);
    };

    addIconMap(manifest.icons);
    addIconMap(manifest.action?.default_icon);
    addIconMap(manifest.sidebar_action?.default_icon);
    if (manifest.background?.service_worker) addRef(manifest.background.service_worker);
    if (Array.isArray(manifest.background?.scripts)) manifest.background.scripts.forEach(addRef);
    const panelPath = manifest.side_panel?.default_path || manifest.sidebar_action?.default_panel;
    if (panelPath) addRef(panelPath);
    if (manifest.default_locale) addRef(`_locales/${manifest.default_locale}/messages.json`);

    const jsQueue = [];
    const panelHtml = panelPath ? readText(panelPath) : null;
    if (panelHtml !== null) {
      const panelDir = path.posix.dirname(panelPath);
      for (const m of panelHtml.matchAll(/(?:src|href)=["']([^"']+)["']/gi)) {
        const target = m[1];
        if (/^(https?:|data:|#)/i.test(target)) continue;
        const resolved = path.posix.normalize(path.posix.join(panelDir, target));
        addRef(resolved);
        if (resolved.endsWith('.js')) jsQueue.push(resolved);
      }
    }

    const visitedJs = new Set();
    while (jsQueue.length) {
      const relJs = jsQueue.shift();
      if (visitedJs.has(relJs)) continue;
      visitedJs.add(relJs);
      const code = readText(relJs);
      if (code === null) continue;
      const baseDir = path.posix.dirname(relJs);
      for (const m of code.matchAll(/(?:import|export)\s+[^'"]*?from\s+['"](\.[^'"]+)['"]/g)) {
        const resolved = path.posix.normalize(path.posix.join(baseDir, m[1]));
        addRef(resolved);
        if (resolved.endsWith('.js')) jsQueue.push(resolved);
      }
    }

    const bgPath = manifest.background?.service_worker || manifest.background?.scripts?.[0];
    const bgCode = bgPath ? readText(bgPath) : null;
    if (bgCode !== null) {
      for (const m of bgCode.matchAll(/(?:CSS_FILES|CONTENT_FILES|files)\s*[:=]\s*\[([^\]]+)\]/g)) {
        for (const f of m[1].matchAll(/['"]([^'"]+\.(?:js|css))['"]/g)) addRef(f[1]);
      }
    }

    return [...refs];
  };

  for (const [label, pkg] of [
    ['Chromium', inspect(chromiumZip)],
    ['Edge', inspect(edgeZip)],
    ['Firefox', inspect(firefoxZip)],
  ]) {
    for (const ref of collectReferencedFiles(pkg.zipBuffer, pkg.manifest)) {
      assert.ok(pkg.allFiles.includes(ref), `ZIP ${label} debe incluir archivo referenciado: ${ref}`);
    }
    assert.ok(!pkg.licenseJs.includes('CHALA-DEV-2026'), `ZIP ${label} no debe incluir CHALA-DEV-2026`);
    assert.ok(pkg.licenseJs.includes("const DEV_KEY = '';"), `ZIP ${label} debe neutralizar DEV_KEY`);
    assert.ok(pkg.licenseJs.includes("const SERVER = '';"), `ZIP ${label} debe neutralizar SERVER con monetización apagada`);
    assert.ok(pkg.configJs.includes('MONETIZATION_ENABLED = false'), `ZIP ${label} incluye config.js`);
    assert.equal(pkg.manifest.version, pkgVersion);
    assert.equal(pkg.manifest.host_permissions, undefined, `sin host_permissions en ${label}`);
    assert.ok(pkg.allFiles.includes('content/dom.js'), `ZIP ${label} incluye content/dom.js`);
    assert.ok(pkg.allFiles.includes('content/detector.js'), `ZIP ${label} incluye content/detector.js`);
    assert.ok(pkg.allFiles.includes('THIRD_PARTY_NOTICES.md'), `ZIP ${label} incluye THIRD_PARTY_NOTICES.md`);
    assert.equal(
      pkg.allFiles.some((f) => /^(test|tests|server|store|scripts|tools|\.claude|\.github)\//.test(f)),
      false,
      `ZIP ${label} no debe incluir test/, tests/, server/, store/, scripts/, tools/, .claude/ ni .github/`
    );
    assert.deepEqual(
      pkg.allFiles.filter((f) => f.startsWith('lib/')),
      ['lib/xlsx.full.min.js'],
      `ZIP ${label} solo debe incluir lib/xlsx.full.min.js sin librerías nuevas`
    );
    assert.ok(!pkg.licenseJs.includes('chaladev.site'), `ZIP ${label} no debe contener chaladev.site en license.js`);
    for (const { file, text } of pkg.textFiles) {
      assert.ok(!text.includes('CHALA-DEV-2026'), `${label}/${file} no debe contener CHALA-DEV-2026`);
      assert.ok(!text.includes('chalascrape.vercel.app'), `${label}/${file} no debe contener chalascrape.vercel.app`);
      assert.ok(!text.includes('scrape.chaladev.site'), `${label}/${file} no debe contener scrape.chaladev.site`);
    }
    if (label === 'Firefox') {
      assert.deepEqual(pkg.manifest.permissions, ['activeTab', 'scripting', 'storage']);
      assert.equal(pkg.manifest.browser_specific_settings?.gecko?.strict_min_version, '140.0', 'Firefox debe exigir 140.0+');
      assert.deepEqual(
        pkg.manifest.browser_specific_settings?.gecko?.data_collection_permissions,
        { required: ['none'] },
        'Firefox con monetización apagada debe declarar required: ["none"] sin optional'
      );
    } else {
      assert.deepEqual(pkg.manifest.permissions, ['sidePanel', 'activeTab', 'scripting', 'storage']);
    }
  }
}

await testMonetizationDisabled();
await testMonetizationEnabled();
testPackages();
console.log('monetization: TODO OK');
