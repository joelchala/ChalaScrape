/*
 * Archivo: types.js
 * Autor: Joel Chala
 * Versión: 1.2
 * Descripción: Inferencia no destructiva por columna (síncrona y asíncrona por lotes) y conversión tipada para Excel (.xlsx).
 * Ruta: ChalaScrape/sidepanel/types.js
 */

export const PREVIEW_INFER_SAMPLE = 1000;
export const EXPORT_INFER_SAMPLE = 5000;

const CURRENCY_TOKENS = [
  'RD$', 'US$', 'MX$', 'CA$', 'AU$', 'NZ$', 'HK$', 'AR$', 'CL$', 'CO$',
  'USD', 'EUR', 'GBP', 'DOP', 'MXN', 'COP', 'ARS', 'CLP', 'PEN', 'BRL', 'CAD', 'JPY', 'CHF',
  'R$', 'S/', '$', '€', '£', '¥', '₡', '₱', '₹', '₩',
];
const ISO_CODES = new Set(['USD', 'EUR', 'GBP', 'DOP', 'MXN', 'COP', 'ARS', 'CLP', 'PEN', 'BRL', 'CAD', 'JPY', 'CHF']);
const NUM_FORMATS = ['en', 'es', 'fr'];
const DATE_FORMATS = ['dmy', 'mdy', 'iso'];

// Regexes precompiladas una sola vez para evitar asignaciones por celda durante exportaciones masivas.
const CURRENCY_MATCHERS = CURRENCY_TOKENS.map((tok) => {
  const esc = tok.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const isIso = ISO_CODES.has(tok);
  return {
    tok,
    prefixRe: isIso ? new RegExp(`^${esc}\\s+(.+)$`, 'i') : new RegExp(`^${esc}\\s*(.+)$`),
    suffixRe: isIso ? new RegExp(`^(.+?)\\s+${esc}$`, 'i') : new RegExp(`^(.+?)\\s*${esc}$`),
  };
});

const LEAD_SIGN_RE = /^([+\-\u2212])\s*(.+)$/;
const ISO_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const SEP_DATE_RE = /^(\d{1,2})([/.-])(\d{1,2})\2(\d{4})$/;
const CHEAP_NUM_REVEAL_RE = /(?:\d[.,]\d{1,2}(?:$|\D)|\d[.,]\d{4,}|\d[\s\u00A0\u202F]\d{3}|[.,]\d+[.,])/;

const defaultYield = () => new Promise((resolve) => setTimeout(resolve, 0));

// Normaliza espacios invisibles/no separables (NBSP, thin space) a espacio ASCII simple.
const normalizeSpaces = (s) => String(s ?? '').replace(/[\u00A0\u202F\u2009\s]+/g, ' ').trim();

// Valida que año/mes/día existan en el calendario gregoriano sin desbordamientos.
export function isValidYmd(y, m, d) {
  if (y < 1900 || y > 9999 || m < 1 || m > 12 || d < 1 || d > 31) return false;
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

// Convierte una fecha (y, m, d) al número de serie de Excel en UTC para evitar desfases por zona horaria.
export function ymdToExcelSerial(y, m, d) {
  let serial = Math.round((Date.UTC(y, m - 1, d) - Date.UTC(1899, 11, 30)) / 86400000);
  // Excel mantiene el bug histórico de tratar 1900 como año bisiesto (29/02/1900 = serie 60).
  if (y === 1900 && m <= 2) serial -= 1;
  return serial;
}

// Genera el formato numérico SheetJS (`z`) preservando ausencia de miles y decimales exactos (nunca "#,##0.##").
export function buildNumberFormat(useThousands = false, decimals = 0) {
  const dec = Math.max(0, Math.min(6, Math.trunc(Number(decimals) || 0)));
  const intPart = useThousands ? '#,##0' : '0';
  return dec > 0 ? `${intPart}.${'0'.repeat(dec)}` : intPart;
}

// Genera el formato numérico SheetJS (`z`) para moneda respetando símbolo, posición, miles y decimales.
export function buildCurrencyFormat(symbol = '$', position = 'prefix', useThousands = true, decimals = 2) {
  const safe = String(symbol || '$').replace(/"/g, '\\"');
  const numFmt = buildNumberFormat(useThousands, decimals);
  return position === 'suffix' ? `${numFmt} "${safe}"` : `"${safe}"${numFmt}`;
}

// Detecta cadenas tipo teléfono (+1 (809)..., 809-555-1234) para conservarlas siempre como texto.
function isPhoneLike(text) {
  if (/^\+\d[\d\s().-]{6,}$/.test(text) && /[\s().-]/.test(text)) return true;
  if (/^\(\d{2,4}\)\s*\d[\d\s.-]{5,}$/.test(text)) return true;
  if (/^\d{2,4}(?:-\d{2,4}){2,}$/.test(text)) {
    const iso = text.match(ISO_DATE_RE);
    if (iso && isValidYmd(Number(iso[1]), Number(iso[2]), Number(iso[3]))) return false;
    return true;
  }
  return false;
}

// Cuenta dígitos significativos reales y verifica si supera el límite de 15 dígitos de precisión en Excel.
function hasTooManySignificantDigits(coreNum) {
  let sig = 0;
  let started = false;
  for (let i = 0; i < coreNum.length; i++) {
    const c = coreNum.charCodeAt(i);
    if (c < 48 || c > 57) continue;
    if (c !== 48 || started) {
      started = true;
      if (++sig > 15) return true;
    }
  }
  return false;
}

// Analiza un núcleo numérico sin signo ni símbolo y determina formatos válidos más miles/decimales observados.
function parseCoreNumberCandidates(rawCore) {
  const core = rawCore.includes(' ') ? rawCore.replace(/\s+/g, ' ').trim() : rawCore.trim();
  if (!core || !/\d/.test(core)) return null;
  if (/^0\d+$/.test(core)) return null; // Ceros a la izquierda (p. ej. "00123"): conservar como texto.
  if (hasTooManySignificantDigits(core)) return null;

  if (/^\d+$/.test(core)) {
    const val = Number(core);
    if (!Number.isSafeInteger(val)) return null;
    const m = { hasThousands: false, decimals: 0 };
    return { values: { en: val, es: val, fr: val }, meta: { en: m, es: m, fr: m }, ambiguousValue: false };
  }

  const spaceMatch = core.includes(' ') ? core.match(/^(\d{1,3}(?: \d{3})+)(?:([.,])(\d+))?$/) : null;
  if (spaceMatch) {
    const intPart = spaceMatch[1].replace(/ /g, '');
    const sep = spaceMatch[2];
    const dec = spaceMatch[3] || '';
    const val = Number(dec ? `${intPart}.${dec}` : intPart);
    if (!Number.isFinite(val)) return null;
    const m = { hasThousands: true, decimals: dec.length };
    if (!sep) return { values: { en: val, es: val, fr: val }, meta: { en: m, es: m, fr: m }, ambiguousValue: false };
    if (sep === ',') return { values: { es: val, fr: val }, meta: { es: m, fr: m }, ambiguousValue: false };
    return { values: { en: val }, meta: { en: m }, ambiguousValue: false };
  }
  if (core.includes(' ')) return null;

  const hasDot = core.includes('.');
  const hasComma = core.includes(',');

  if (hasDot && hasComma) {
    const lastDot = core.lastIndexOf('.');
    const lastComma = core.lastIndexOf(',');
    if (lastComma > lastDot && /^\d{1,3}(?:\.\d{3})+,\d+$/.test(core)) {
      const decLen = core.length - lastComma - 1;
      const val = Number(core.replace(/\./g, '').replace(',', '.'));
      return Number.isFinite(val)
        ? { values: { es: val }, meta: { es: { hasThousands: true, decimals: decLen } }, ambiguousValue: false }
        : null;
    }
    if (lastDot > lastComma && /^\d{1,3}(?:,\d{3})+\.\d+$/.test(core)) {
      const decLen = core.length - lastDot - 1;
      const val = Number(core.replace(/,/g, ''));
      return Number.isFinite(val)
        ? { values: { en: val }, meta: { en: { hasThousands: true, decimals: decLen } }, ambiguousValue: false }
        : null;
    }
    return null;
  }

  if (hasDot) {
    const firstDot = core.indexOf('.');
    const secondDot = core.indexOf('.', firstDot + 1);
    if (secondDot >= 0) {
      if (!/^\d{1,3}(?:\.\d{3}){2,}$/.test(core)) return null;
      const val = Number(core.replace(/\./g, ''));
      return Number.isFinite(val)
        ? { values: { es: val }, meta: { es: { hasThousands: true, decimals: 0 } }, ambiguousValue: false }
        : null;
    }
    const a = core.slice(0, firstDot);
    const b = core.slice(firstDot + 1);
    if (!/^\d+$/.test(a) || !/^\d+$/.test(b) || /^0\d+/.test(a)) return null;
    const decVal = Number(`${a}.${b}`);
    const decMeta = { hasThousands: false, decimals: b.length };
    if (a !== '0' && a.length <= 3 && b.length === 3) {
      const thouVal = Number(`${a}${b}`);
      const thouMeta = { hasThousands: true, decimals: 0 };
      return {
        values: { en: decVal, es: thouVal },
        meta: { en: decMeta, es: thouMeta },
        ambiguousValue: decVal !== thouVal,
      };
    }
    return { values: { en: decVal }, meta: { en: decMeta }, ambiguousValue: false };
  }

  if (hasComma) {
    const firstComma = core.indexOf(',');
    const secondComma = core.indexOf(',', firstComma + 1);
    if (secondComma >= 0) {
      if (!/^\d{1,3}(?:,\d{3}){2,}$/.test(core)) return null;
      const val = Number(core.replace(/,/g, ''));
      return Number.isFinite(val)
        ? { values: { en: val }, meta: { en: { hasThousands: true, decimals: 0 } }, ambiguousValue: false }
        : null;
    }
    const a = core.slice(0, firstComma);
    const b = core.slice(firstComma + 1);
    if (!/^\d+$/.test(a) || !/^\d+$/.test(b) || /^0\d+/.test(a)) return null;
    const decVal = Number(`${a}.${b}`);
    const decMeta = { hasThousands: false, decimals: b.length };
    if (a !== '0' && a.length <= 3 && b.length === 3) {
      const thouVal = Number(`${a}${b}`);
      const thouMeta = { hasThousands: true, decimals: 0 };
      return {
        values: { en: thouVal, es: decVal, fr: decVal },
        meta: { en: thouMeta, es: decMeta, fr: decMeta },
        ambiguousValue: decVal !== thouVal,
      };
    }
    return { values: { es: decVal, fr: decVal }, meta: { es: decMeta, fr: decMeta }, ambiguousValue: false };
  }

  return null;
}

// Extrae token y posición de moneda usando matchers precompilados, con atajo si extremos son dígitos.
function stripCurrency(text) {
  const firstCode = text.charCodeAt(0);
  const lastCode = text.charCodeAt(text.length - 1);
  if (firstCode >= 48 && firstCode <= 57 && ((lastCode >= 48 && lastCode <= 57) || lastCode === 37)) {
    return { text, symbol: '', symbolPosition: 'prefix' };
  }
  for (let i = 0; i < CURRENCY_MATCHERS.length; i++) {
    const { tok, prefixRe, suffixRe } = CURRENCY_MATCHERS[i];
    const pm = text.match(prefixRe);
    if (pm) return { text: pm[1].trim(), symbol: tok, symbolPosition: 'prefix' };
    const sm = text.match(suffixRe);
    if (sm) return { text: sm[1].trim(), symbol: tok, symbolPosition: 'suffix' };
  }
  return { text, symbol: '', symbolPosition: 'prefix' };
}

// Desempaqueta signo, contable "(...)", porcentaje "%" y símbolo de moneda alrededor del núcleo numérico.
function extractNumericEnvelope(rawText) {
  let text = normalizeSpaces(rawText);
  if (!text || isPhoneLike(text)) return null;

  let sign = 1;
  let hasExplicitSign = false;
  if (text.startsWith('(') && text.endsWith(')')) {
    const inner = text.slice(1, -1).trim();
    if (!inner || /[()]/.test(inner)) return null;
    sign = -1;
    hasExplicitSign = true;
    text = inner;
  }

  const leadSignMatch = text.match(LEAD_SIGN_RE);
  if (leadSignMatch) {
    if (hasExplicitSign) return null;
    hasExplicitSign = true;
    if (leadSignMatch[1] !== '+') sign *= -1;
    text = leadSignMatch[2].trim();
  }

  const cur = stripCurrency(text);
  text = cur.text;
  const { symbol, symbolPosition } = cur;

  if (text.startsWith('(') && text.endsWith(')')) {
    if (hasExplicitSign) return null;
    const inner = text.slice(1, -1).trim();
    if (!inner || /[()]/.test(inner)) return null;
    sign = -1;
    hasExplicitSign = true;
    text = inner;
  }
  const innerSignMatch = text.match(LEAD_SIGN_RE);
  if (innerSignMatch) {
    if (hasExplicitSign) return null;
    if (innerSignMatch[1] !== '+') sign *= -1;
    text = innerSignMatch[2].trim();
  }

  let isPercent = false;
  if (text.endsWith('%')) {
    if (symbol) return null;
    isPercent = true;
    text = text.slice(0, -1).trim();
  }

  const coreParsed = parseCoreNumberCandidates(text);
  if (!coreParsed) return null;

  const family = isPercent ? 'percent' : symbol ? 'currency' : 'number';
  const values = {};
  for (const [fmt, val] of Object.entries(coreParsed.values)) {
    const signed = val * sign;
    values[fmt] = isPercent ? Number((signed / 100).toPrecision(12)) : signed;
  }
  return {
    family,
    symbol,
    symbolPosition,
    values,
    meta: coreParsed.meta,
    ambiguousValue: coreParsed.ambiguousValue,
  };
}

// Analiza una cadena como fecha pura sin hora ni mes literal (ISO YYYY-MM-DD, dd/mm/yyyy o mm/dd/yyyy).
function parseDateCandidates(rawText) {
  const text = normalizeSpaces(rawText);
  if (!text) return null;

  const isoMatch = text.match(ISO_DATE_RE);
  if (isoMatch) {
    const [, y, m, d] = isoMatch.map(Number);
    if (!isValidYmd(y, m, d)) return null;
    const serial = ymdToExcelSerial(y, m, d);
    return { formats: { iso: serial, dmy: serial, mdy: serial }, strictFormat: 'iso', ambiguousOrder: false };
  }

  const sepMatch = text.match(SEP_DATE_RE);
  if (!sepMatch) return null;
  const a = Number(sepMatch[1]);
  const b = Number(sepMatch[3]);
  const y = Number(sepMatch[4]);
  const dmyOk = isValidYmd(y, b, a);
  const mdyOk = isValidYmd(y, a, b);
  if (!dmyOk && !mdyOk) return null;

  const formats = {};
  if (dmyOk) formats.dmy = ymdToExcelSerial(y, b, a);
  if (mdyOk) formats.mdy = ymdToExcelSerial(y, a, b);

  const strictFormat = dmyOk && !mdyOk ? 'dmy' : !dmyOk && mdyOk ? 'mdy' : null;
  const ambiguousOrder = Boolean(dmyOk && mdyOk && a !== b);
  return { formats, strictFormat, ambiguousOrder };
}

// Recolecta hasta `maxSample` valores no vacíos normalizados sin copiar arreglos grandes.
function sampleNonEmpty(values, maxSample = Infinity) {
  const out = [];
  for (let i = 0; i < values.length; i++) {
    const norm = normalizeSpaces(values[i]);
    if (!norm) continue;
    out.push(norm);
    if (out.length >= maxSample) break;
  }
  return out;
}

// Calcula si alguna celda usa separador de miles y cuál es el máximo de decimales observado en el formato dado.
function summarizeFormatStats(envs, fmt) {
  let useThousands = false;
  let maxDecimals = 0;
  for (let i = 0; i < envs.length; i++) {
    const info = envs[i].meta?.[fmt];
    if (!info) continue;
    if (info.hasThousands) useThousands = true;
    if (info.decimals > maxDecimals) maxDecimals = info.decimals;
  }
  return { useThousands, decimals: Math.min(6, maxDecimals) };
}

// Infiere el tipo de una columna a partir de los valores normalizados ya recolectados.
function inferFromNormalized(nonEmpty) {
  if (!nonEmpty.length) {
    return {
      type: 'text',
      format: null,
      ambiguous: false,
      currencySymbol: '',
      symbolPosition: 'prefix',
      useThousands: false,
      decimals: 0,
      ratio: 0,
    };
  }

  const threshold = nonEmpty.length * 0.8;

  const dateMatches = [];
  for (let i = 0; i < nonEmpty.length; i++) {
    const m = parseDateCandidates(nonEmpty[i]);
    if (m) dateMatches.push(m);
  }
  if (dateMatches.length >= threshold) {
    const validFormats = DATE_FORMATS.filter((fmt) => dateMatches.every((m) => fmt in m.formats));
    if (validFormats.length === 0) {
      return {
        type: 'date',
        format: null,
        ambiguous: true,
        currencySymbol: '',
        symbolPosition: 'prefix',
        useThousands: false,
        decimals: 0,
        ratio: dateMatches.length / nonEmpty.length,
      };
    }
    if (dateMatches.every((m) => m.strictFormat === 'iso')) {
      return {
        type: 'date',
        format: 'iso',
        ambiguous: false,
        currencySymbol: '',
        symbolPosition: 'prefix',
        useThousands: false,
        decimals: 0,
        ratio: dateMatches.length / nonEmpty.length,
      };
    }
    const nonIsoValid = ['dmy', 'mdy'].filter((fmt) => validFormats.includes(fmt));
    if (nonIsoValid.length === 1) {
      return {
        type: 'date',
        format: nonIsoValid[0],
        ambiguous: false,
        currencySymbol: '',
        symbolPosition: 'prefix',
        useThousands: false,
        decimals: 0,
        ratio: dateMatches.length / nonEmpty.length,
      };
    }
    const anyAmbiguous = dateMatches.some((m) => m.ambiguousOrder);
    return {
      type: 'date',
      format: anyAmbiguous ? null : 'dmy',
      ambiguous: anyAmbiguous,
      currencySymbol: '',
      symbolPosition: 'prefix',
      useThousands: false,
      decimals: 0,
      ratio: dateMatches.length / nonEmpty.length,
    };
  }

  const numMatches = [];
  for (let i = 0; i < nonEmpty.length; i++) {
    const m = extractNumericEnvelope(nonEmpty[i]);
    if (m) numMatches.push(m);
  }
  if (numMatches.length < threshold) {
    return {
      type: 'text',
      format: null,
      ambiguous: false,
      currencySymbol: '',
      symbolPosition: 'prefix',
      useThousands: false,
      decimals: 0,
      ratio: 0,
    };
  }

  let pctCount = 0;
  const curMatches = [];
  let plainCount = 0;
  for (let i = 0; i < numMatches.length; i++) {
    const m = numMatches[i];
    if (m.family === 'percent') pctCount++;
    else if (m.family === 'currency') curMatches.push(m);
    else plainCount++;
  }

  let chosenFamily = null;
  let scoped = [];
  if (pctCount >= threshold) {
    chosenFamily = 'percent';
    scoped = numMatches.filter((m) => m.family === 'percent');
  } else if (curMatches.length > 0 && curMatches.length + plainCount >= threshold) {
    chosenFamily = 'currency';
    scoped = numMatches.filter((m) => m.family === 'currency' || m.family === 'number');
  } else if (plainCount >= threshold) {
    chosenFamily = 'number';
    scoped = numMatches.filter((m) => m.family === 'number');
  } else {
    return {
      type: 'text',
      format: null,
      ambiguous: false,
      currencySymbol: '',
      symbolPosition: 'prefix',
      useThousands: false,
      decimals: 0,
      ratio: 0,
    };
  }

  const currencySymbol = curMatches[0]?.symbol || '';
  const symbolPosition = curMatches[0]?.symbolPosition || 'prefix';
  const commonFormats = NUM_FORMATS.filter((fmt) => scoped.every((m) => fmt in m.values));
  if (!commonFormats.length) {
    return {
      type: chosenFamily,
      format: null,
      ambiguous: true,
      currencySymbol,
      symbolPosition,
      useThousands: false,
      decimals: 0,
      ratio: scoped.length / nonEmpty.length,
    };
  }

  const valuesDifferAcrossCommon = scoped.some((m) => {
    const distinct = new Set(commonFormats.map((fmt) => m.values[fmt]));
    return distinct.size > 1;
  });
  if (valuesDifferAcrossCommon) {
    return {
      type: chosenFamily,
      format: null,
      ambiguous: true,
      currencySymbol,
      symbolPosition,
      useThousands: false,
      decimals: 0,
      ratio: scoped.length / nonEmpty.length,
    };
  }

  const preferred = commonFormats.includes('es') && !commonFormats.includes('en')
    ? 'es'
    : commonFormats.includes('fr') && !commonFormats.includes('en') && !commonFormats.includes('es')
      ? 'fr'
      : commonFormats[0];
  const stats = summarizeFormatStats(scoped, preferred);

  return {
    type: chosenFamily,
    format: preferred,
    ambiguous: false,
    currencySymbol,
    symbolPosition,
    useThousands: stats.useThousands,
    decimals: stats.decimals,
    ratio: scoped.length / nonEmpty.length,
  };
}

// Infiere el tipo de una columna analizando valores no vacíos (o muestra acotada para vista previa).
export function inferColumnType(values = [], { maxSample = Infinity } = {}) {
  return inferFromNormalized(sampleNonEmpty(values, maxSample));
}

// Convierte una celda individual usando un tipo y formato explícitos, devolviendo null si no es convertible.
export function parseCellValue(raw, type, format) {
  const text = normalizeSpaces(raw);
  if (!text || type === 'text') return null;

  if (type === 'date') {
    const parsed = parseDateCandidates(text);
    if (!parsed) return null;
    const fmt = format || parsed.strictFormat || (parsed.ambiguousOrder ? null : 'dmy');
    if (!fmt || !(fmt in parsed.formats)) return null;
    return { type: 'date', value: parsed.formats[fmt], serial: parsed.formats[fmt], format: fmt };
  }

  const env = extractNumericEnvelope(text);
  if (!env) return null;
  if (type === 'percent' && env.family !== 'percent') return null;
  if (type === 'currency' && env.family === 'percent') return null;
  if (type === 'number' && env.family !== 'number') return null;

  const fmt = format || 'en';
  if (!(fmt in env.values)) return null;
  const info = env.meta?.[fmt] || { hasThousands: false, decimals: 0 };
  return {
    type,
    value: env.values[fmt],
    symbol: env.symbol,
    symbolPosition: env.symbolPosition,
    hasThousands: info.hasThousands,
    decimals: info.decimals,
    format: fmt,
  };
}

// Calcula miles y decimales efectivos cuando el usuario fuerza manualmente un tipo/formato en la columna.
function computeExplicitFormatStats(values, type, format) {
  if (type !== 'number' && type !== 'currency') return { useThousands: false, decimals: 0 };
  let useThousands = false;
  let maxDecimals = 0;
  for (let i = 0; i < values.length; i++) {
    const parsed = parseCellValue(values[i], type, format);
    if (!parsed) continue;
    if (parsed.hasThousands) useThousands = true;
    if (parsed.decimals > maxDecimals) maxDecimals = parsed.decimals;
  }
  return { useThousands, decimals: Math.min(6, maxDecimals) };
}

// Construye el objeto plan final para una columna dado su resultado inferido y preferencia de usuario.
function buildPlanObject(col, sampleValues, inferred, colTypes, cleanTypes) {
  const userSpec = typeof colTypes?.[col.key] === 'string' ? colTypes[col.key] : 'auto';
  if (!cleanTypes || userSpec === 'text') {
    return {
      key: col.key,
      userSpec,
      inferred,
      effectiveType: 'text',
      effectiveFormat: null,
      needsChoice: false,
      currencySymbol: inferred.currencySymbol,
      symbolPosition: inferred.symbolPosition,
      useThousands: false,
      decimals: 0,
    };
  }

  if (userSpec !== 'auto') {
    const [explicitType, explicitFormat = null] = userSpec.split(':');
    const stats = computeExplicitFormatStats(sampleValues, explicitType, explicitFormat);
    return {
      key: col.key,
      userSpec,
      inferred,
      effectiveType: explicitType || 'text',
      effectiveFormat: explicitFormat,
      needsChoice: false,
      currencySymbol: inferred.currencySymbol || '$',
      symbolPosition: inferred.symbolPosition,
      useThousands: stats.useThousands,
      decimals: stats.decimals,
    };
  }

  const active = inferred.type !== 'text' && !inferred.ambiguous && Boolean(inferred.format);
  return {
    key: col.key,
    userSpec: 'auto',
    inferred,
    effectiveType: active ? inferred.type : 'text',
    effectiveFormat: active ? inferred.format : null,
    needsChoice: inferred.ambiguous,
    currencySymbol: inferred.currencySymbol,
    symbolPosition: inferred.symbolPosition,
    useThousands: inferred.useThousands,
    decimals: inferred.decimals,
  };
}

// Calcula el plan efectivo de inferencia/conversión de forma síncrona (vista previa muestreada o test directo).
export function resolveColumnPlans(cols = [], rows = [], colTypes = {}, cleanTypes = true, { maxSample = Infinity } = {}) {
  return cols.map((col, idx) => {
    const colSample = [];
    for (let r = 0; r < rows.length; r++) {
      const norm = normalizeSpaces(rows[r][idx]);
      if (norm) {
        colSample.push(norm);
        if (colSample.length >= maxSample) break;
      }
    }
    const inferred = inferFromNormalized(colSample);
    return buildPlanObject(col, colSample, inferred, colTypes, cleanTypes);
  });
}

// Verifica mediante regex barata si alguna fila más allá de la muestra revela un formato numérico o fecha único.
function inspectDisambiguatingCell(rawText, plan) {
  const text = normalizeSpaces(rawText);
  if (!text) return null;
  if (plan.inferred.type === 'date') {
    const m = text.match(SEP_DATE_RE);
    if (!m) return null;
    const a = Number(m[1]);
    const b = Number(m[3]);
    const y = Number(m[4]);
    const dmy = isValidYmd(y, b, a);
    const mdy = isValidYmd(y, a, b);
    if (dmy && !mdy) return 'dmy';
    if (mdy && !dmy) return 'mdy';
    return null;
  }
  if (!CHEAP_NUM_REVEAL_RE.test(text)) return null;
  const env = extractNumericEnvelope(text);
  if (!env || env.family !== plan.inferred.type) return null;
  const fmts = Object.keys(env.values);
  return fmts.length === 1 ? { fmt: fmts[0], info: env.meta[fmts[0]] } : null;
}

// Calcula los planes de columna asíncronamente por lotes con muestra de 5,000 filas, barrido barato y yieldToUi.
export async function resolveColumnPlansAsync(
  cols = [],
  rows = [],
  colTypes = {},
  cleanTypes = true,
  {
    maxSample = EXPORT_INFER_SAMPLE,
    chunkSize = 5000,
    onProgress,
    yieldFn = defaultYield,
  } = {}
) {
  if (!cleanTypes) {
    return cols.map((col) => buildPlanObject(col, [], inferFromNormalized([]), colTypes, false));
  }

  const samples = cols.map(() => []);
  const sampleIndices = cols.map(() => []);
  let remainingCols = cols.length;
  let lastScannedRow = 0;

  for (let offset = 0; offset < rows.length && remainingCols > 0; offset += chunkSize) {
    const end = Math.min(offset + chunkSize, rows.length);
    for (let r = offset; r < end; r++) {
      const row = rows[r];
      for (let c = 0; c < cols.length; c++) {
        if (samples[c].length >= maxSample) continue;
        const norm = normalizeSpaces(row[c]);
        if (!norm) continue;
        samples[c].push(norm);
        sampleIndices[c].push(r);
        if (samples[c].length === maxSample) remainingCols--;
      }
    }
    lastScannedRow = end;
    onProgress?.(end, rows.length, 'infer');
    if (rows.length > chunkSize) await yieldFn();
  }

  const plans = cols.map((col, c) => buildPlanObject(col, samples[c], inferFromNormalized(samples[c]), colTypes, true));

  // Si tras las 5,000 filas alguna columna sigue ambigua en modo 'auto', barre el resto con detección barata.
  const ambigCols = [];
  for (let c = 0; c < plans.length; c++) {
    if (plans[c].userSpec === 'auto' && plans[c].needsChoice) ambigCols.push(c);
  }
  if (ambigCols.length > 0 && lastScannedRow < rows.length) {
    const hints = new Map(ambigCols.map((c) => [c, new Set()]));
    const extraStats = new Map(ambigCols.map((c) => [c, { useThousands: false, decimals: 0 }]));

    for (let offset = lastScannedRow; offset < rows.length && hints.size > 0; offset += chunkSize) {
      const end = Math.min(offset + chunkSize, rows.length);
      for (let r = offset; r < end; r++) {
        const row = rows[r];
        for (const c of [...hints.keys()]) {
          const hit = inspectDisambiguatingCell(row[c], plans[c]);
          if (!hit) continue;
          const set = hints.get(c);
          if (typeof hit === 'string') {
            set.add(hit);
          } else {
            set.add(hit.fmt);
            const st = extraStats.get(c);
            if (hit.info?.hasThousands) st.useThousands = true;
            if (hit.info?.decimals > st.decimals) st.decimals = Math.min(6, hit.info.decimals);
          }
          if (set.size > 1) hints.delete(c); // Formatos en conflicto real -> se queda ambigua como texto.
        }
      }
      onProgress?.(end, rows.length, 'infer');
      await yieldFn();
    }

    for (const [c, set] of hints) {
      if (set.size !== 1) continue;
      const [fmt] = [...set];
      const p = plans[c];
      // Comprueba que las filas de la muestra también sean válidas bajo el formato revelado.
      const okSample = samples[c].every((v) => parseCellValue(v, p.inferred.type, fmt) !== null);
      if (!okSample) continue;
      const st = extraStats.get(c);
      const sampleStats = computeExplicitFormatStats(samples[c], p.inferred.type, fmt);
      p.inferred = {
        ...p.inferred,
        format: fmt,
        ambiguous: false,
        useThousands: sampleStats.useThousands || st.useThousands,
        decimals: Math.max(sampleStats.decimals, st.decimals),
      };
      p.effectiveType = p.inferred.type;
      p.effectiveFormat = fmt;
      p.needsChoice = false;
      p.useThousands = p.inferred.useThousands;
      p.decimals = p.inferred.decimals;
    }
  }

  // Precarga en caché las celdas de la muestra ya evaluadas para evitar doble análisis al construir la hoja.
  for (let c = 0; c < plans.length; c++) {
    const plan = plans[c];
    if (plan.effectiveType === 'text') continue;
    const convert = createColumnConverter(plan);
    const cache = new Map();
    const idxs = sampleIndices[c];
    for (let i = 0; i < idxs.length; i++) {
      cache.set(idxs[i], convert(samples[c][i], -1));
    }
    plan._sampleCache = cache;
  }

  return plans;
}

// Convierte rápidamente una celda numérica/porcentaje/moneda dada la especificación fija de columna.
function parseFastNumericByFormat(str, type, fmt, allowLeadingCurrency) {
  let s = str.trim();
  if (!s) return null;

  let sign = 1;
  let hasExplicitSign = false;
  if (s.charCodeAt(0) === 40 && s.charCodeAt(s.length - 1) === 41) {
    s = s.slice(1, -1).trim();
    if (!s || s.includes('(') || s.includes(')')) return null;
    sign = -1;
    hasExplicitSign = true;
  }

  const c0 = s.charCodeAt(0);
  if (c0 === 45 || c0 === 43 || c0 === 8722) {
    if (hasExplicitSign) return null;
    hasExplicitSign = true;
    if (c0 !== 43) sign *= -1;
    s = s.slice(1).trim();
  }

  let symbol = '';
  let symbolPosition = 'prefix';
  if (allowLeadingCurrency) {
    const cur = stripCurrency(s);
    s = cur.text;
    symbol = cur.symbol;
    symbolPosition = cur.symbolPosition;
    if (s.charCodeAt(0) === 40 && s.charCodeAt(s.length - 1) === 41) {
      if (hasExplicitSign) return null;
      s = s.slice(1, -1).trim();
      if (!s || s.includes('(') || s.includes(')')) return null;
      sign = -1;
      hasExplicitSign = true;
    }
    const cs = s.charCodeAt(0);
    if (cs === 45 || cs === 43 || cs === 8722) {
      if (hasExplicitSign) return null;
      if (cs !== 43) sign *= -1;
      s = s.slice(1).trim();
    }
  }

  if (type === 'percent') {
    if (!s.endsWith('%')) return null;
    s = s.slice(0, -1).trim();
  } else if (s.endsWith('%')) {
    return null;
  }

  if (!s || s.includes('-')) return null;
  // Atajo rápido para enteros/decimales simples en formato 'en' sin separadores complejos (caso más frecuente).
  if (fmt === 'en' && /^\d+(?:\.\d+)?$/.test(s) && !/^0\d/.test(s) && !hasTooManySignificantDigits(s)) {
    const val = Number(s) * sign;
    return Number.isFinite(val)
      ? { value: type === 'percent' ? Number((val / 100).toPrecision(12)) : val, symbol, symbolPosition }
      : null;
  }

  if (isPhoneLike(str.trim())) return null;
  const normalized = s.replace(/[\u00A0\u202F\u2009\s]+/g, ' ').trim();
  const core = parseCoreNumberCandidates(normalized);
  if (!core || !(fmt in core.values)) return null;
  const val = core.values[fmt] * sign;
  return {
    value: type === 'percent' ? Number((val / 100).toPrecision(12)) : val,
    symbol,
    symbolPosition,
  };
}

// Crea un conversor especializado por columna reutilizando su formato `z` y caché de muestra.
export function createColumnConverter(plan, cellMax = 32767) {
  if (!plan || plan.effectiveType === 'text') {
    return (rawValue) => {
      const s = String(rawValue ?? '');
      return s.trim() ? s.slice(0, cellMax) : '';
    };
  }

  const type = plan.effectiveType;
  const fmt = plan.effectiveFormat || (type === 'date' ? 'dmy' : 'en');
  const cache = plan._sampleCache;

  if (type === 'date') {
    const z = fmt === 'dmy' ? 'dd/mm/yyyy' : fmt === 'mdy' ? 'mm/dd/yyyy' : 'yyyy-mm-dd';
    return (rawValue, rowIdx) => {
      if (cache && rowIdx >= 0 && cache.has(rowIdx)) return cache.get(rowIdx);
      const str = String(rawValue ?? '').trim();
      if (!str) return '';
      const iso = str.match(ISO_DATE_RE);
      if (iso) {
        const [, y, m, d] = iso.map(Number);
        if (isValidYmd(y, m, d)) return { t: 'n', v: ymdToExcelSerial(y, m, d), z };
        return str.slice(0, cellMax);
      }
      if (fmt === 'iso') return str.slice(0, cellMax);
      const sep = str.match(SEP_DATE_RE);
      if (!sep) return str.slice(0, cellMax);
      const a = Number(sep[1]);
      const b = Number(sep[3]);
      const y = Number(sep[4]);
      const m = fmt === 'dmy' ? b : a;
      const d = fmt === 'dmy' ? a : b;
      return isValidYmd(y, m, d) ? { t: 'n', v: ymdToExcelSerial(y, m, d), z } : str.slice(0, cellMax);
    };
  }

  if (type === 'percent') {
    return (rawValue, rowIdx) => {
      if (cache && rowIdx >= 0 && cache.has(rowIdx)) return cache.get(rowIdx);
      const str = String(rawValue ?? '');
      if (!str.trim()) return '';
      const parsed = parseFastNumericByFormat(str, 'percent', fmt, false);
      return parsed ? { t: 'n', v: parsed.value, z: '0.00%' } : str.slice(0, cellMax);
    };
  }

  const useThousands = plan.useThousands ?? false;
  const decimals = plan.decimals ?? (type === 'currency' ? 2 : 0);
  if (type === 'currency') {
    const defaultSym = plan.currencySymbol || '$';
    const defaultPos = plan.symbolPosition || 'prefix';
    const defaultZ = buildCurrencyFormat(defaultSym, defaultPos, useThousands, decimals);
    return (rawValue, rowIdx) => {
      if (cache && rowIdx >= 0 && cache.has(rowIdx)) return cache.get(rowIdx);
      const str = String(rawValue ?? '');
      if (!str.trim()) return '';
      const parsed = parseFastNumericByFormat(str, 'currency', fmt, true);
      if (!parsed) return str.slice(0, cellMax);
      const z = !parsed.symbol || (parsed.symbol === defaultSym && parsed.symbolPosition === defaultPos)
        ? defaultZ
        : buildCurrencyFormat(parsed.symbol, parsed.symbolPosition, useThousands, decimals);
      return { t: 'n', v: parsed.value, z };
    };
  }

  const fixedZ = buildNumberFormat(useThousands, decimals);
  return (rawValue, rowIdx) => {
    if (cache && rowIdx >= 0 && cache.has(rowIdx)) return cache.get(rowIdx);
    const str = String(rawValue ?? '');
    if (!str.trim()) return '';
    const parsed = parseFastNumericByFormat(str, 'number', fmt, false);
    return parsed ? { t: 'n', v: parsed.value, z: fixedZ } : str.slice(0, cellMax);
  };
}

// Convierte una celda al objeto SheetJS { t: 'n', v, z } respetando miles/decimales de columna o devuelve texto.
export function convertCellForXlsx(rawValue, plan, cellMax = 32767) {
  const str = String(rawValue ?? '');
  if (!str.trim()) return '';
  if (!plan || plan.effectiveType === 'text') return str.slice(0, cellMax);

  const parsed = parseCellValue(str, plan.effectiveType, plan.effectiveFormat);
  if (!parsed) return str.slice(0, cellMax);

  if (parsed.type === 'date') {
    const z = parsed.format === 'dmy' ? 'dd/mm/yyyy' : parsed.format === 'mdy' ? 'mm/dd/yyyy' : 'yyyy-mm-dd';
    return { t: 'n', v: parsed.serial, z };
  }
  if (parsed.type === 'percent') {
    return { t: 'n', v: parsed.value, z: '0.00%' };
  }
  const useThousands = plan.useThousands ?? parsed.hasThousands;
  const decimals = plan.decimals ?? parsed.decimals;
  if (parsed.type === 'currency') {
    const sym = parsed.symbol || plan.currencySymbol || '$';
    const pos = parsed.symbol ? parsed.symbolPosition : plan.symbolPosition;
    return { t: 'n', v: parsed.value, z: buildCurrencyFormat(sym, pos, useThousands, decimals) };
  }
  return { t: 'n', v: parsed.value, z: buildNumberFormat(useThousands, decimals) };
}
