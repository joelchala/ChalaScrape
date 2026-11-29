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

// Detecta si la extensión corre en Mozilla Firefox a partir del agente de usuario.
export function isFirefoxBrowser() {
  return typeof navigator !== 'undefined' && /Firefox\//i.test(navigator.userAgent);
}

// Normaliza una URL sin fragmento para evitar ciclos infinitos durante la paginación por fetch.
function normalizePageUrl(url) {
  if (!url) return '';
  try {
    const parsed = new URL(url);
    parsed.hash = '';
    return parsed.href;
  } catch {
    return String(url);
  }
}

// Calcula el promedio de campos no vacíos por fila para detectar respuestas HTML incompletas (JS/SPA).
export function avgFilledFieldsPerRow(rows) {
  if (!Array.isArray(rows) || !rows.length) return 0;
  let filled = 0;
  for (const row of rows) {
    if (!Array.isArray(row)) continue;
    for (const cell of row) {
      if (String(cell ?? '').trim().length > 0) filled++;
    }
  }
  return filled / rows.length;
}

// Resuelve el frameId actual de un grupo guardado usando su selector persistente o URL sin query/hash.
export async function resolveGroupFrameId(group, toAllFrames) {
  if (!group) return 0;
  if (!group.frameSel && !(group.frameId > 0)) return 0;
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

// Ejecuta el bucle de paginación (fetch mismo origen cuando hay <a href>, o clic/scroll en el DOM vivo).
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
  isFirefox = isFirefoxBrowser,
}) {
  const state = getState();
  if (isRunning()) {
    setRunning(false);
    toTab({ type: 'abortFetch' }, state.group?.frameId ?? 0).catch(() => {});
    return;
  }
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
  let clickedNext = false;
  try {
    let frameId = await resolveGroupFrameId(state.group, toAllFrames);
    if ((state.keyVersion ?? 1) !== KEY_VERSION) {
      const probe = await toTab({ type: 'extract', group: state.group }, frameId).catch(() => ({ cols: [] }));
      if (!(await validateVersion(probe))) return;
    }

    let useClickLoop = state.mode !== 'next';
    let stoppedByError = false;
    const baselineFieldRate = avgFilledFieldsPerRow(state.rows);
    let successfulFetches = 0;

    if (state.mode === 'next') {
      const nextInfo = await toTab({ type: 'inspectNext', next: state.next }, frameId).catch(() => null);
      if (nextInfo?.done) {
        status(`${t('statusDone', state.rows.length)}${formatDupSuffix(totalSkipped, t)}`);
        setRunning(false);
        render();
        return;
      }

      if (nextInfo?.href) {
        const visited = new Set();
        const startNorm = normalizePageUrl(nextInfo.currentUrl);
        if (startNorm) visited.add(startNorm);
        let nextHref = nextInfo.href;

        while (isRunning() && nextHref) {
          const norm = normalizePageUrl(nextHref);
          if (norm && visited.has(norm)) break;
          if (norm) visited.add(norm);

          status(t('statusPageFetch', page + 1));
          await sleep(state.delay * 1000);
          if (!isRunning()) break;

          const res = await toTab({
            type: 'fetchPage',
            url: nextHref,
            group: state.group,
            next: state.next,
          }, frameId);
          if (!isRunning() || res?.aborted) break;

          if (res?.blocked) {
            // Bloqueo o desafío en el primer fetch: respaldar al navegador real antes de abortar el lote.
            if (successfulFetches === 0) {
              status(t('statusFallbackClick'));
              useClickLoop = true;
              break;
            }
            status(t('errRateLimit', res.status, state.rows.length));
            stoppedByError = true;
            break;
          }
          if (res?.httpError) {
            status(t('errHttpStatus', res.status, state.rows.length));
            stoppedByError = true;
            break;
          }
          if (res?.crossOrigin || res?.crossOriginRedirect) {
            status(t('errRun'));
            stoppedByError = true;
            break;
          }
          if (res?.error) throw new Error(res.error);

          // Si el primer fetch devuelve 0 filas o <50 % de densidad respecto a pág. 1, usar clic real.
          const fetchedFieldRate = avgFilledFieldsPerRow(res?.rows);
          const lowQualityFetch = baselineFieldRate > 0 && fetchedFieldRate < baselineFieldRate * 0.5;
          if (successfulFetches === 0 && (!res?.rows || res.rows.length === 0 || lowQualityFetch)) {
            status(t('statusFallbackClick'));
            useClickLoop = true;
            break;
          }

          if (!(await validateVersion(res))) return;
          successfulFetches++;
          const { added, skipped } = merge(res, false, { scroll: false });
          totalSkipped += skipped;
          state.acc = true;
          render();
          saveDatasetState();
          status(`${t('statusPage', ++page, state.rows.length)}${formatDupSuffix(skipped, t)}`);
          empty = added ? 0 : empty + 1;
          if (empty >= 1) break;
          nextHref = res.nextHref || '';
        }
      } else {
        useClickLoop = true;
      }
    }

    while (useClickLoop && isRunning()) {
      frameId = await resolveGroupFrameId(state.group, toAllFrames);
      if (state.mode === 'next') {
        // Si el clic navega, la respuesta puede cortarse: se asume que avanzó y lo confirma la extracción.
        clickedNext = true;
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

    if (!stoppedByError) {
      status(`${t('statusDone', state.rows.length)}${formatDupSuffix(totalSkipped, t)}`);
    }
  } catch (e) {
    if (state.mode === 'next' && clickedNext && isFirefox()) {
      status(t('errFirefoxActiveTab', state.rows.length));
    } else {
      status(`${t('errRun')} [${e.message}]`);
    }
  }
  setRunning(false);
  render();
}
