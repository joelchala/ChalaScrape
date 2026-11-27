/*
 * Archivo: templates.js
 * Autor: Joel Chala
 * Versión: 1.0
 * Descripción: Plantillas por sitio con coincidencia por comodín, validación estricta e importación/exportación segura.
 * Ruta: ChalaScrape/sidepanel/templates.js
 */

import { DEFAULT_SETTINGS, KEY_VERSION, makeStorageError } from './storage.js';

export const TEMPLATE_SCHEMA_VERSION = 1;
export const MAX_TEMPLATES = 200;
export const MAX_IMPORT_BYTES = 1_048_576; // 1 MB
export const TEMPLATES_KEY = 'templates';

export const VALID_TYPE_SPECS = new Set([
  'auto',
  'text',
  'number:en',
  'number:es',
  'number:fr',
  'currency:en',
  'currency:es',
  'percent:en',
  'percent:es',
  'date:dmy',
  'date:mdy',
  'date:iso',
]);

const TEMPLATE_KEYS = new Set([
  'schemaVersion', 'name', 'urlPattern', 'group', 'renamedCols',
  'hiddenCols', 'colTypes', 'next', 'mode', 'delay', 'dedupe', 'cleanTypes', 'keyVersion',
]);
const BUNDLE_KEYS = new Set(['schemaVersion', 'templates']);
const GROUP_KEYS = new Set(['sel', 'key', 'frameSel', 'frameUrl', 'manual']);
const NEXT_KEYS = new Set(['sel', 'tag', 'cls', 'label']);
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const DANGEROUS_SCHEME_RE = /^\s*(?:javascript|data|vbscript|file|about|chrome|moz-extension):/i;
const CONTROL_CHAR_RE = /[\x00-\x1F\x7F]/;
const SENSITIVE_PARAM_RE = /(?:^|[_-])(?:sid|key|user|auth)(?:$|[_-])|token|session|password|email|apikey|userid|sessid/i;

// Verifica que un valor sea un objeto plano sin propiedades peligrosas ni claves desconocidas.
function assertAllowedKeys(obj, allowed, ctx) {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) {
    throw new Error(`Se esperaba objeto en ${ctx}`);
  }
  for (const key of Object.getOwnPropertyNames(obj)) {
    if (FORBIDDEN_KEYS.has(key) || !allowed.has(key)) {
      throw new Error(`Campo no permitido en ${ctx}: ${key}`);
    }
  }
}

// Valida que un texto cumpla tipo string, rango de longitud y ausencia de caracteres de control.
function assertString(val, min, max, ctx, { allowControl = false } = {}) {
  if (typeof val !== 'string') throw new Error(`Se esperaba texto en ${ctx}`);
  if (val.length < min || val.length > max) throw new Error(`Longitud inválida en ${ctx}`);
  if (!allowControl && CONTROL_CHAR_RE.test(val)) throw new Error(`Caracteres de control no permitidos en ${ctx}`);
  return val;
}

// Coincidencia iterativa de comodín simple (*) en O(N*M), inmune a ReDoS (sin regex y compatible con Firefox 140+).
export function matchUrlPattern(pattern, url) {
  if (typeof pattern !== 'string' || typeof url !== 'string' || !pattern) return false;
  let p = 0;
  let u = 0;
  let star = -1;
  let match = 0;
  while (u < url.length) {
    if (p < pattern.length && pattern[p] === url[u]) {
      p++;
      u++;
    } else if (p < pattern.length && pattern[p] === '*') {
      star = p++;
      match = u;
    } else if (star >= 0) {
      p = star + 1;
      u = ++match;
    } else {
      return false;
    }
  }
  while (p < pattern.length && pattern[p] === '*') p++;
  return p === pattern.length;
}

// Mide la especificidad de un patrón contando sus caracteres literales (excluyendo "*").
export function patternSpecificity(pattern) {
  if (typeof pattern !== 'string') return 0;
  let count = 0;
  for (let i = 0; i < pattern.length; i++) {
    if (pattern[i] !== '*') count++;
  }
  return count;
}

// Sugiere un patrón de URL seguro (${origin}${pathname}*) a partir de la URL actual de la pestaña.
export function suggestUrlPattern(url) {
  try {
    const u = new URL(url);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return '';
    return `${u.origin}${u.pathname}*`;
  } catch {
    return '';
  }
}

// Devuelve la plantilla coincidente con la URL actual priorizando la más específica (y en empate la más reciente).
export function findBestTemplate(templates = [], url = '') {
  if (!url || !Array.isArray(templates) || !templates.length) return null;
  let best = null;
  let bestScore = -1;
  for (const tpl of templates) {
    if (!tpl || !matchUrlPattern(tpl.urlPattern, url)) continue;
    const score = patternSpecificity(tpl.urlPattern);
    if (score >= bestScore) {
      bestScore = score;
      best = tpl;
    }
  }
  return best;
}

// Detecta parámetros de query potencialmente sensibles (credenciales o datos personales) en plantillas guardadas.
export function findSensitiveTemplatePatterns(templates = []) {
  const hits = [];
  for (const tpl of templates || []) {
    const found = new Set();
    for (const candidate of [tpl?.urlPattern, tpl?.group?.frameUrl]) {
      if (typeof candidate !== 'string') continue;
      const qIdx = candidate.indexOf('?');
      if (qIdx < 0) continue;
      const queryPart = candidate.slice(qIdx + 1).split('#')[0];
      for (const pair of queryPart.split('&')) {
        const rawName = pair.split('=')[0].trim();
        if (!rawName) continue;
        let decoded = rawName;
        try { decoded = decodeURIComponent(rawName); } catch { /* mantiene nombre literal */ }
        if (SENSITIVE_PARAM_RE.test(decoded)) found.add(decoded);
      }
    }
    if (found.size > 0) hits.push({ name: tpl.name, params: [...found] });
  }
  return hits;
}

// Valida estrictamente el esquema completo de una plantilla descartando campos desconocidos y valores inválidos.
export function validateTemplate(raw) {
  assertAllowedKeys(raw, TEMPLATE_KEYS, 'plantilla');
  if (raw.schemaVersion !== TEMPLATE_SCHEMA_VERSION) {
    throw new Error('schemaVersion de plantilla no compatible');
  }

  const name = assertString(raw.name, 1, 120, 'name').trim();
  if (!name) throw new Error('Nombre de plantilla vacío');

  const urlPattern = assertString(raw.urlPattern, 1, 500, 'urlPattern').trim();
  if (!urlPattern || /\s/.test(urlPattern) || DANGEROUS_SCHEME_RE.test(urlPattern)) {
    throw new Error('Patrón de URL inválido o peligroso');
  }

  assertAllowedKeys(raw.group, GROUP_KEYS, 'group');
  const group = {
    sel: assertString(raw.group.sel, 1, 500, 'group.sel'),
    key: assertString(raw.group.key, 1, 300, 'group.key'),
    frameSel: raw.group.frameSel !== undefined ? assertString(raw.group.frameSel, 0, 500, 'group.frameSel') : '',
    frameUrl: raw.group.frameUrl !== undefined ? assertString(raw.group.frameUrl, 0, 500, 'group.frameUrl') : '',
    manual: Boolean(raw.group.manual),
  };
  if (group.frameUrl && DANGEROUS_SCHEME_RE.test(group.frameUrl)) {
    throw new Error('group.frameUrl no permitido');
  }

  const renamedCols = {};
  if (raw.renamedCols !== undefined) {
    if (!raw.renamedCols || typeof raw.renamedCols !== 'object' || Array.isArray(raw.renamedCols)) {
      throw new Error('renamedCols debe ser objeto');
    }
    const entries = Object.getOwnPropertyNames(raw.renamedCols);
    if (entries.length > 200) throw new Error('Demasiadas columnas renombradas');
    for (const colKey of entries) {
      if (FORBIDDEN_KEYS.has(colKey)) throw new Error('Clave prohibida en renamedCols');
      assertString(colKey, 1, 300, 'renamedCols.key');
      renamedCols[colKey] = assertString(raw.renamedCols[colKey], 1, 120, `renamedCols[${colKey}]`).trim();
      if (!renamedCols[colKey]) throw new Error('Nombre de columna vacío en renamedCols');
    }
  }

  const hiddenCols = [];
  if (raw.hiddenCols !== undefined) {
    if (!Array.isArray(raw.hiddenCols) || raw.hiddenCols.length > 200) {
      throw new Error('hiddenCols inválido');
    }
    for (const k of raw.hiddenCols) {
      hiddenCols.push(assertString(k, 1, 300, 'hiddenCols[]'));
    }
  }

  const colTypes = {};
  if (raw.colTypes !== undefined) {
    if (!raw.colTypes || typeof raw.colTypes !== 'object' || Array.isArray(raw.colTypes)) {
      throw new Error('colTypes debe ser objeto');
    }
    const entries = Object.getOwnPropertyNames(raw.colTypes);
    if (entries.length > 200) throw new Error('Demasiados tipos en colTypes');
    for (const colKey of entries) {
      if (FORBIDDEN_KEYS.has(colKey)) throw new Error('Clave prohibida en colTypes');
      assertString(colKey, 1, 300, 'colTypes.key');
      const spec = raw.colTypes[colKey];
      if (!VALID_TYPE_SPECS.has(spec)) throw new Error(`Tipo inválido en colTypes: ${spec}`);
      colTypes[colKey] = spec;
    }
  }

  let next = null;
  if (raw.next !== null && raw.next !== undefined) {
    assertAllowedKeys(raw.next, NEXT_KEYS, 'next');
    next = {
      sel: assertString(raw.next.sel, 1, 500, 'next.sel'),
      tag: assertString(raw.next.tag, 1, 40, 'next.tag'),
      cls: raw.next.cls !== undefined ? assertString(raw.next.cls, 0, 300, 'next.cls') : '',
      label: raw.next.label !== undefined ? assertString(raw.next.label, 0, 120, 'next.label') : '',
    };
  }

  if (raw.mode !== 'next' && raw.mode !== 'scroll') throw new Error('mode inválido');
  if (typeof raw.delay !== 'number' || !Number.isFinite(raw.delay) || raw.delay < 0.5 || raw.delay > 30) {
    throw new Error('delay fuera de rango');
  }
  if (typeof raw.dedupe !== 'boolean') throw new Error('dedupe debe ser booleano');
  if (typeof raw.cleanTypes !== 'boolean') throw new Error('cleanTypes debe ser booleano');
  if (!Number.isInteger(raw.keyVersion) || raw.keyVersion < 1 || raw.keyVersion > 10) {
    throw new Error('keyVersion inválido');
  }

  return {
    schemaVersion: TEMPLATE_SCHEMA_VERSION,
    name,
    urlPattern,
    group,
    renamedCols,
    hiddenCols,
    colTypes,
    next,
    mode: raw.mode,
    delay: raw.delay,
    dedupe: raw.dedupe,
    cleanTypes: raw.cleanTypes,
    keyVersion: raw.keyVersion,
  };
}

// Construye y valida una plantilla serializable desde el estado actual del panel (sin referencias al DOM).
export function buildTemplateFromState({ name, urlPattern, state }) {
  if (!state?.group?.sel || !state?.group?.key) {
    throw new Error('No hay contenedor seleccionado para guardar plantilla');
  }
  const renamedCols = {};
  for (const col of state.cols || []) {
    if (col?.key && col?.name) renamedCols[col.key] = String(col.name).trim().slice(0, 120);
  }
  const colTypes = {};
  for (const [k, v] of Object.entries(state.colTypes || {})) {
    if (VALID_TYPE_SPECS.has(v)) colTypes[k] = v;
  }

  return validateTemplate({
    schemaVersion: TEMPLATE_SCHEMA_VERSION,
    name: String(name || '').trim(),
    urlPattern: String(urlPattern || '').trim(),
    group: {
      sel: state.group.sel,
      key: state.group.key,
      frameSel: state.group.frameSel || '',
      frameUrl: state.group.frameUrl || '',
      manual: Boolean(state.group.manual),
    },
    renamedCols,
    hiddenCols: Array.isArray(state.hidden) ? [...state.hidden] : [],
    colTypes,
    next: state.next
      ? {
        sel: state.next.sel,
        tag: state.next.tag || 'a',
        cls: state.next.cls || '',
        label: state.next.label || '',
      }
      : null,
    mode: state.mode === 'scroll' ? 'scroll' : 'next',
    delay: Number(state.delay) || DEFAULT_SETTINGS.delay,
    dedupe: state.dedupe !== false,
    cleanTypes: state.cleanTypes !== false,
    keyVersion: state.keyVersion ?? KEY_VERSION,
  });
}

// Serializa el paquete completo de plantillas listo para exportar como archivo JSON.
export function serializeTemplatesBundle(templates = []) {
  const clean = templates.map((t) => validateTemplate(t));
  return JSON.stringify({ schemaVersion: TEMPLATE_SCHEMA_VERSION, templates: clean }, null, 2);
}

// Analiza y valida un archivo JSON importado (entrada NO confiable) con límites de tamaño, cantidad y esquema.
export function parseTemplatesImportJson(rawText) {
  if (typeof rawText !== 'string') throw new Error('Entrada JSON inválida');
  const byteSize = new TextEncoder().encode(rawText).byteLength;
  if (byteSize > MAX_IMPORT_BYTES) throw new Error('Archivo demasiado grande (máx. 1 MB)');

  let parsed;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    throw new Error('JSON mal formado');
  }

  assertAllowedKeys(parsed, BUNDLE_KEYS, 'paquete');
  if (parsed.schemaVersion !== TEMPLATE_SCHEMA_VERSION) {
    throw new Error('schemaVersion del paquete no compatible');
  }
  if (!Array.isArray(parsed.templates)) throw new Error('templates debe ser una lista');
  if (parsed.templates.length > MAX_TEMPLATES) throw new Error('Supera el límite máximo de 200 plantillas');

  return parsed.templates.map((item) => validateTemplate(item));
}

// Fusiona plantillas importadas resolviendo conflictos de nombre ("replace" o "duplicate") dentro del tope de 200.
export function mergeImportedTemplates(existing = [], incoming = [], strategy = 'duplicate') {
  const out = existing.map((t) => validateTemplate(t));
  const usedNames = new Set(out.map((t) => t.name));

  for (const rawTpl of incoming) {
    const tpl = validateTemplate(rawTpl);
    const idx = out.findIndex((t) => t.name === tpl.name);
    if (idx >= 0) {
      if (strategy === 'replace') {
        out[idx] = tpl;
        continue;
      }
      const base = tpl.name.slice(0, 110).trim() || 'Plantilla';
      let candidate = `${base} (2)`;
      for (let n = 3; usedNames.has(candidate); n++) candidate = `${base} (${n})`;
      tpl.name = candidate;
    }
    if (out.length >= MAX_TEMPLATES) {
      throw new Error('Se alcanzó el límite máximo de 200 plantillas');
    }
    usedNames.add(tpl.name);
    out.push(tpl);
  }
  return out;
}

// Carga y valida las plantillas almacenadas en chrome.storage.local (descarta entradas corruptas sin fallar).
export async function loadTemplates(storageLocal = chrome.storage.local) {
  try {
    const res = await storageLocal.get(TEMPLATES_KEY);
    const list = Array.isArray(res?.[TEMPLATES_KEY]) ? res[TEMPLATES_KEY] : [];
    const valid = [];
    for (const item of list) {
      try {
        valid.push(validateTemplate(item));
      } catch {
        // Ignora entradas dañadas sin bloquear la carga del resto.
      }
    }
    return valid;
  } catch (err) {
    throw makeStorageError(err);
  }
}

// Guarda las plantillas en chrome.storage.local (configuración del usuario, sin filas).
export async function saveTemplates(templates, storageLocal = chrome.storage.local) {
  const clean = templates.slice(0, MAX_TEMPLATES).map((t) => validateTemplate(t));
  try {
    await storageLocal.set({ [TEMPLATES_KEY]: clean });
  } catch (err) {
    throw makeStorageError(err);
  }
  return clean;
}
