/*
 * Archivo: paginate.js
 * Autor: Joel Chala
 * Versión: 1.0
 * Descripción: Resolución persistente de frames, verificación de compatibilidad de claves y bucle de paginación.
 * Ruta: ChalaScrape/sidepanel/paginate.js
 */

import { formatDupSuffix } from './merge.js';
import { KEY_VERSION, areColumnKeysCompatible } from './storage.js';

// Pausa asíncrona expresada en milisegundos.
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Resuelve el frameId actual de un grupo guardado usando su selector persistente o URL sin query/hash.
export async function resolveGroupFrameId(group, toAllFrames) {
  if (!group) return 0;
  if (!group.frameSel && !group.frameUrl) return group.frameId ?? 0;
  for (let i = 0; i < 15; i++) {
    try {
      const res = await toAllFrames({ type: 'frameInfo' });
      const frames = res?.frames || [];
      const bySel = group.frameSel ? frames.find((f) => f.data?.frameSel === group.frameSel) : null;
      const byUrl = !bySel && group.frameUrl ? frames.find((f) => f.data?.frameUrl === group.frameUrl) : null;
      const match = bySel || byUrl;
      if (match && (match.data?.readyState === 'complete' || i === 14)) {
        group.frameId = match.frameId;
        return match.frameId;
      }
    } catch {
      // Si el iframe está recargando, reintentamos tras una pausa breve.
    }
    await sleep(150);
  }
  return group.frameId ?? 0;
}

// Espera a que la pestaña termine de cargar tras navegar una página (máx. ~12 s).
export async function waitTabLoaded(tabId) {
  for (let i = 0; i < 40; i++) {
    if ((await chrome.tabs.get(tabId)).status === 'complete') return;
    await sleep(300);
  }
}

// Comprueba compatibilidad entre las columnas guardadas de una versión previa y una extracción actual.
export function checkKeyVersionCompatibility(state, extracted) {
  if ((state.keyVersion ?? 1) === KEY_VERSION) return { compatible: true, upgraded: false };
  if (areColumnKeysCompatible(state.cols, extracted?.cols)) {
    state.keyVersion = KEY_VERSION;
    return { compatible: true, upgraded: true };
  }
  return { compatible: false, upgraded: false };
}

// Ejecuta el bucle de paginación automática o scroll infinito hasta agotar resultados o detenerse.
export async function runPagination({
  getState,
  getTabId,
  isRunning,
  setRunning,
  getKeyVersionMismatch,
  setKeyVersionMismatch,
  isPro,
  openLicense,
  toTab,
  toAllFrames,
  merge,
  render,
  saveDatasetState,
  status,
  t,
}) {
  const state = getState();
  if (isRunning()) { setRunning(false); return; }
  if (!isPro()) return openLicense();
  if (getKeyVersionMismatch()) {
    status(t('warnKeyVersion'));
    render();
    return;
  }
  if (!state.group) return status(t('statusNone'));
  if (state.mode === 'next' && !state.next) return status(t('errPickNext'));

  const validateVersion = async (extracted) => {
    const res = checkKeyVersionCompatibility(state, extracted);
    if (res.compatible) {
      setKeyVersionMismatch(false);
      if (res.upgraded) saveDatasetState();
      return true;
    }
    setKeyVersionMismatch(true);
    status(t('warnKeyVersion'));
    setRunning(false);
    render();
    return false;
  };

  setRunning(true);
  render();
  let page = 1;
  let empty = 0;
  let totalSkipped = 0;
  try {
    let frameId = await resolveGroupFrameId(state.group, toAllFrames);
    if ((state.keyVersion ?? 1) !== KEY_VERSION) {
      const probe = await toTab({ type: 'extract', group: state.group }, frameId).catch(() => ({ cols: [] }));
      if (!(await validateVersion(probe))) return;
    }
    while (isRunning()) {
      frameId = await resolveGroupFrameId(state.group, toAllFrames);
      if (state.mode === 'next') {
        // Si el clic navega, la respuesta puede cortarse: se asume que avanzó y lo confirma la extracción.
        const r = await toTab({ type: 'clickNext', next: state.next }, frameId).catch(() => ({}));
        if (r?.done) break;
      } else {
        await toTab({ type: 'scroll', group: state.group }, frameId);
      }
      await sleep(state.delay * 1000);
      await waitTabLoaded(getTabId());
      if (!isRunning()) break;
      frameId = await resolveGroupFrameId(state.group, toAllFrames);
      const extracted = await toTab({ type: 'extract', group: state.group }, frameId);
      if (!(await validateVersion(extracted))) return;
      const { added, skipped } = merge(extracted, false, { scroll: state.mode === 'scroll' });
      totalSkipped += skipped;
      state.acc = true;
      render();
      saveDatasetState();
      status(`${t('statusPage', ++page, state.rows.length)}${formatDupSuffix(skipped, t)}`);
      empty = added ? 0 : empty + 1;
      // Sin filas nuevas = fin (el scroll infinito recibe un segundo intento por si la carga fue lenta).
      if (empty >= (state.mode === 'next' ? 1 : 2)) break;
    }
    status(`${t('statusDone', state.rows.length)}${formatDupSuffix(totalSkipped, t)}`);
  } catch (e) {
    status(`${t('errRun')} [${e.message}]`);
  }
  setRunning(false);
  render();
}
