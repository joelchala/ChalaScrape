/*
 * Archivo: storage.test.mjs
 * Autor: Joel Chala
 * Versión: 1.0
 * Descripción: Pruebas unitarias de persistencia en IndexedDB, settings en storage.local y migración.
 * Ruta: ChalaScrape/test/storage.test.mjs
 */

import assert from 'node:assert/strict';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const ROOT = path.resolve(import.meta.dirname, '..');

const {
  DATASET_KEY,
  STORE_NAME,
  clearDataset,
  loadAndMigrate,
  readDataset,
  saveDataset,
} = await import(pathToFileURL(path.join(ROOT, 'sidepanel/storage.js')).href);

// Crea un mock fiel de IndexedDB en memoria capaz de simular cuota excedida.
function createMockIndexedDb({ failOnPut = null } = {}) {
  const databases = new Map();

  const asyncReq = (fn) => {
    const req = { result: undefined, error: null, onsuccess: null, onerror: null, onupgradeneeded: null };
    queueMicrotask(() => fn(req));
    return req;
  };

  return {
    _databases: databases,
    open(name) {
      return asyncReq((openReq) => {
        let state = databases.get(name);
        const isNew = !state;
        if (!state) state = { stores: new Map() };
        databases.set(name, state);

        const db = {
          objectStoreNames: { contains: (s) => state.stores.has(s) },
          createObjectStore(s) { state.stores.set(s, new Map()); },
          close() {},
          transaction(storeName) {
            const tx = { error: null, oncomplete: null, onerror: null, onabort: null };
            const storeMap = state.stores.get(storeName);
            const scheduleComplete = () => queueMicrotask(() => { if (!tx.error) tx.oncomplete?.(); });
            return {
              get error() { return tx.error; },
              set oncomplete(fn) { tx.oncomplete = fn; },
              set onerror(fn) { tx.onerror = fn; },
              set onabort(fn) { tx.onabort = fn; },
              objectStore() {
                return {
                  get(key) {
                    return asyncReq((r) => {
                      r.result = storeMap.has(key) ? structuredClone(storeMap.get(key)) : undefined;
                      r.onsuccess?.();
                      scheduleComplete();
                    });
                  },
                  put(val, key) {
                    return asyncReq((r) => {
                      if (failOnPut) {
                        const err = Object.assign(new Error('Cuota llena'), { name: failOnPut });
                        r.error = tx.error = err;
                        r.onerror?.();
                        tx.onerror?.();
                        return;
                      }
                      storeMap.set(key, structuredClone(val));
                      r.result = key;
                      r.onsuccess?.();
                      scheduleComplete();
                    });
                  },
                  delete(key) {
                    return asyncReq((r) => {
                      storeMap.delete(key);
                      r.onsuccess?.();
                      scheduleComplete();
                    });
                  },
                };
              },
            };
          },
        };

        openReq.result = db;
        if (isNew) openReq.onupgradeneeded?.();
        openReq.onsuccess?.();
      });
    },
  };
}

// Crea un mock de chrome.storage.local compatible con claves string o array.
function createMockStorageLocal(initial = {}) {
  const data = structuredClone(initial);
  return {
    _raw: data,
    async get(keys) {
      const list = Array.isArray(keys) ? keys : [keys];
      const out = {};
      for (const k of list) if (k in data) out[k] = structuredClone(data[k]);
      return out;
    },
    async set(obj) {
      Object.assign(data, structuredClone(obj));
    },
    async remove(keys) {
      const list = Array.isArray(keys) ? keys : [keys];
      for (const k of list) delete data[k];
    },
  };
}

// Verifica migración legacy -> IndexedDB, lecturas posteriores y manejo de QuotaExceededError.
async function testStorageAndMigration() {
  const idb = createMockIndexedDb();
  const storageLocal = createMockStorageLocal({
    data: {
      cols: [{ key: 'c0', name: 'Nombre' }],
      rows: [['Producto 1'], ['Producto 2']],
      hidden: ['c1'],
      group: { sel: 'table', key: 'tr' },
      next: null,
      mode: 'scroll',
      delay: 2.5,
      acc: true,
    },
  });

  const first = await loadAndMigrate({ idb, storageLocal });
  assert.equal(first.migrated, true, 'migra desde storage.local.data en el primer arranque');
  assert.equal(first.dataset.rows.length, 2);
  assert.deepEqual(first.settings, { mode: 'scroll', delay: 2.5, dedupe: true });
  assert.equal('data' in storageLocal._raw, false, 'elimina clave legacy data tras migrar');
  assert.deepEqual(storageLocal._raw.settings, { mode: 'scroll', delay: 2.5, dedupe: true });

  const storedInIdb = await readDataset(idb);
  assert.equal(storedInIdb.rows.length, 2, 'las filas residen en IndexedDB');

  // Segundo arranque lee desde IndexedDB sin re-migrar.
  storageLocal._raw.settings.dedupe = false;
  const second = await loadAndMigrate({ idb, storageLocal });
  assert.equal(second.migrated, false);
  assert.equal(second.settings.dedupe, false);
  assert.equal(second.dataset.rows.length, 2);

  await clearDataset(idb);
  assert.equal(await readDataset(idb), null, 'clearDataset limpia IndexedDB');
  assert.equal(idb._databases.get('ChalaScrapeDB').stores.get(STORE_NAME).has(DATASET_KEY), false);

  // Cuota excedida en IndexedDB: lanza code === 'QUOTA' y NO borra la clave legacy durante migración.
  const fullIdb = createMockIndexedDb({ failOnPut: 'QuotaExceededError' });
  const legacyStorage = createMockStorageLocal({
    data: { cols: [{ key: 'c0', name: 'A' }], rows: [['1']] },
  });
  await assert.rejects(() => saveDataset({ cols: [], rows: [['x']] }, fullIdb), (err) => err.code === 'QUOTA');
  await assert.rejects(
    () => loadAndMigrate({ idb: fullIdb, storageLocal: legacyStorage }),
    (err) => err.code === 'QUOTA'
  );
  assert.ok(legacyStorage._raw.data, 'si falla IndexedDB por cuota, conserva data legacy sin perder filas');
}

await testStorageAndMigration();
console.log('storage: TODO OK');
