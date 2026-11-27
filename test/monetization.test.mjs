/*
 * Archivo: monetization.test.mjs
 * Autor: Joel Chala
 * Versión: 1.0
 * Descripción: Pruebas unitarias y de empaquetado para el interruptor de monetización.
 * Ruta: ChalaScrape/test/monetization.test.mjs
 */

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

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
  const { MONETIZATION_ENABLED } = await import(pathToFileURL(path.join(ROOT, 'sidepanel/config.js')).href);
  assert.equal(MONETIZATION_ENABLED, false, 'MONETIZATION_ENABLED debe iniciar en false');

  let fetchCount = 0;
  globalThis.fetch = async () => {
    fetchCount++;
    throw new Error('No debe haber llamadas de red cuando MONETIZATION_ENABLED = false');
  };

  const { elements, bodyClasses } = setupMocks({
    initialStorage: { license: { key: 'OLDKEY00000001', checked: 0 } },
  });
  const mod = await import(pathToFileURL(path.join(ROOT, 'sidepanel/license.js')).href + `?off=${Date.now()}`);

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
    fs.copyFileSync(path.join(ROOT, 'sidepanel/license.js'), path.join(tmpDir, 'license.js'));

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
    assert.ok(elements.get('licBuy').href.includes('scrape.chaladev.site'), 'licBuy apunta al servidor');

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

// Audita los ZIP generados por scripts/pack.ps1 para garantizar eliminación de DEV_KEY y manifiesto correcto.
function testPackages() {
  const pkgVersion = JSON.parse(fs.readFileSync(path.join(ROOT, 'manifest.json'), 'utf8')).version;
  const tarExe = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe');
  const chromiumZip = path.join(ROOT, 'dist', `ChalaScrape-${pkgVersion}.zip`);
  const firefoxZip = path.join(ROOT, 'dist', `ChalaScrape-${pkgVersion}-firefox.zip`);

  assert.ok(fs.existsSync(chromiumZip), `debe existir ${chromiumZip}`);
  assert.ok(fs.existsSync(firefoxZip), `debe existir ${firefoxZip}`);

  const inspect = (zipPath) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chalascrape-zip-'));
    try {
      execFileSync(tarExe, ['-xf', zipPath, '-C', dir]);
      const licenseJs = fs.readFileSync(path.join(dir, 'sidepanel/license.js'), 'utf8');
      const configJs = fs.readFileSync(path.join(dir, 'sidepanel/config.js'), 'utf8');
      const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8'));

      // Recorre todo archivo dentro del paquete para auditar contenido, ausencia de test/ y libs nuevas.
      const allFiles = [];
      const textFiles = [];
      const walk = (base) => {
        for (const entry of fs.readdirSync(base, { withFileTypes: true })) {
          const full = path.join(base, entry.name);
          if (entry.isDirectory()) walk(full);
          else {
            const rel = path.relative(dir, full).replace(/\\/g, '/');
            allFiles.push(rel);
            if (/\.(js|mjs|html|css|json|md)$/i.test(entry.name)) {
              textFiles.push({ file: rel, text: fs.readFileSync(full, 'utf8') });
            }
          }
        }
      };
      walk(dir);

      return { licenseJs, configJs, manifest, allFiles, textFiles };
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  };

  // Recolecta todo archivo referenciado desde manifest.json, sidepanel/index.html, imports ES y background.js.
  const collectReferencedFiles = (zipPath, manifest) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chalascrape-refs-'));
    try {
      execFileSync(tarExe, ['-xf', zipPath, '-C', dir]);
      const refs = new Set();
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
      if (panelPath && fs.existsSync(path.join(dir, panelPath))) {
        const html = fs.readFileSync(path.join(dir, panelPath), 'utf8');
        const panelDir = path.posix.dirname(panelPath);
        for (const m of html.matchAll(/(?:src|href)=["']([^"']+)["']/gi)) {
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
        const fullJs = path.join(dir, relJs);
        if (!fs.existsSync(fullJs)) continue;
        const code = fs.readFileSync(fullJs, 'utf8');
        const baseDir = path.posix.dirname(relJs);
        for (const m of code.matchAll(/(?:import|export)\s+[^'"]*?from\s+['"](\.[^'"]+)['"]/g)) {
          const resolved = path.posix.normalize(path.posix.join(baseDir, m[1]));
          addRef(resolved);
          if (resolved.endsWith('.js')) jsQueue.push(resolved);
        }
      }

      const bgPath = manifest.background?.service_worker || manifest.background?.scripts?.[0];
      if (bgPath && fs.existsSync(path.join(dir, bgPath))) {
        const bgCode = fs.readFileSync(path.join(dir, bgPath), 'utf8');
        for (const m of bgCode.matchAll(/(?:CSS_FILES|CONTENT_FILES|files)\s*[:=]\s*\[([^\]]+)\]/g)) {
          for (const f of m[1].matchAll(/['"]([^'"]+\.(?:js|css))['"]/g)) addRef(f[1]);
        }
      }

      return [...refs];
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  };

  for (const [label, zipPath, pkg] of [
    ['Chromium', chromiumZip, inspect(chromiumZip)],
    ['Firefox', firefoxZip, inspect(firefoxZip)],
  ]) {
    for (const ref of collectReferencedFiles(zipPath, pkg.manifest)) {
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
    assert.equal(
      pkg.allFiles.some((f) => /^(test|server|store|scripts|\.claude)\//.test(f)),
      false,
      `ZIP ${label} no debe incluir test/, server/, store/, scripts/ ni .claude/`
    );
    assert.deepEqual(
      pkg.allFiles.filter((f) => f.startsWith('lib/')),
      ['lib/xlsx.full.min.js'],
      `ZIP ${label} solo debe incluir lib/xlsx.full.min.js sin librerías nuevas`
    );
    for (const { file, text } of pkg.textFiles) {
      assert.ok(!text.includes('CHALA-DEV-2026'), `${label}/${file} no debe contener CHALA-DEV-2026`);
      assert.ok(!text.includes('chalascrape.vercel.app'), `${label}/${file} no debe contener chalascrape.vercel.app`);
      assert.ok(!text.includes('scrape.chaladev.site'), `${label}/${file} no debe contener scrape.chaladev.site`);
    }
    if (label === 'Chromium') {
      assert.deepEqual(pkg.manifest.permissions, ['sidePanel', 'activeTab', 'scripting', 'storage']);
    } else {
      assert.deepEqual(pkg.manifest.permissions, ['activeTab', 'scripting', 'storage']);
      assert.equal(pkg.manifest.browser_specific_settings?.gecko?.strict_min_version, '140.0', 'Firefox debe exigir 140.0+');
      assert.deepEqual(
        pkg.manifest.browser_specific_settings?.gecko?.data_collection_permissions,
        { required: ['none'] },
        'Firefox con monetización apagada debe declarar required: ["none"] sin optional'
      );
    }
  }
}

await testMonetizationDisabled();
await testMonetizationEnabled();
testPackages();
console.log('monetization: TODO OK');
