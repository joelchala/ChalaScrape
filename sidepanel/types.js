/*
 * Archivo: types.js
 * Autor: Joel Chala
 * Versión: 1.1
 * Descripción: Inferencia no destructiva por columna y conversión tipada para exportación Excel (.xlsx).
 * Ruta: ChalaScrape/sidepanel/types.js
 */

export const PREVIEW_INFER_SAMPLE = 1000;

const CURRENCY_TOKENS = [
  'RD$', 'US$', 'MX$', 'CA$', 'AU$', 'NZ$', 'HK$', 'AR$', 'CL$', 'CO$',
  'USD', 'EUR', 'GBP', 'DOP', 'MXN', 'COP', 'ARS', 'CLP', 'PEN', 'BRL', 'CAD', 'JPY', 'CHF',
  'R$', 'S/', '$', '€', '£', '¥', '₡', '₱', '₹', '₩',
];
const ISO_CODES = new Set(['USD', 'EUR', 'GBP', 'DOP', 'MXN', 'COP', 'ARS', 'CLP', 'PEN', 'BRL', 'CAD', 'JPY', 'CHF']);
const NUM_FORMATS = ['en', 'es', 'fr'];
const DATE_FORMATS = ['dmy', 'mdy', 'iso'];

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
    const iso = text.match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (iso && isValidYmd(Number(iso[1]), Number(iso[2]), Number(iso[3]))) return false;
    return true;
  }
  return false;
}

// Cuenta dígitos significativos reales y verifica si supera el límite de 15 dígitos de precisión en Excel.
function hasTooManySignificantDigits(coreNum) {
  const digits = coreNum.replace(/\D/g, '');
  const trimmed = digits.replace(/^0+/, '');
  return trimmed.length > 15;
}

// Analiza un núcleo numérico sin signo ni símbolo y determina formatos válidos más miles/decimales observados.
function parseCoreNumberCandidates(rawCore) {
  const core = rawCore.replace(/\s+/g, ' ').trim();
  if (!core || !/\d/.test(core)) return null;
  if (/^0\d+$/.test(core)) return null; // Ceros a la izquierda (p. ej. "00123"): conservar como texto.
  if (hasTooManySignificantDigits(core)) return null;

  // Entero simple sin separadores ni decimales: mismo valor en en, es y fr.
  if (/^\d+$/.test(core)) {
    const val = Number(core);
    if (!Number.isSafeInteger(val)) return null;
    const m = { hasThousands: false, decimals: 0 };
    return { values: { en: val, es: val, fr: val }, meta: { en: m, es: m, fr: m }, ambiguousValue: false };
  }

  // Miles separados por espacios ("1 234,50", "1 234.50", "1 234").
  const spaceMatch = core.match(/^(\d{1,3}(?: \d{3})+)(?:([.,])(\d+))?$/);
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

  // Mezcla explícita de miles y decimal ("1.234,50" -> es, "1,234.50" -> en).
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

  // Múltiples puntos o múltiples comas: solo válido como separador de miles en bloques exactos de 3 dígitos.
  if (hasDot) {
    const parts = core.split('.');
    if (parts.length > 2) {
      if (!/^\d{1,3}(?:\.\d{3}){2,}$/.test(core)) return null; // Descarta IPs o versiones tipo "1.2.3".
      const val = Number(core.replace(/\./g, ''));
      return Number.isFinite(val)
        ? { values: { es: val }, meta: { es: { hasThousands: true, decimals: 0 } }, ambiguousValue: false }
        : null;
    }
    const [a, b] = parts;
    if (!/^\d+$/.test(a) || !/^\d+$/.test(b)) return null;
    if (/^0\d+/.test(a)) return null;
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
    const parts = core.split(',');
    if (parts.length > 2) {
      if (!/^\d{1,3}(?:,\d{3}){2,}$/.test(core)) return null;
      const val = Number(core.replace(/,/g, ''));
      return Number.isFinite(val)
        ? { values: { en: val }, meta: { en: { hasThousands: true, decimals: 0 } }, ambiguousValue: false }
        : null;
    }
    const [a, b] = parts;
    if (!/^\d+$/.test(a) || !/^\d+$/.test(b)) return null;
    if (/^0\d+/.test(a)) return null;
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

  let symbol = '';
  let symbolPosition = 'prefix';

  const leadSignMatch = text.match(/^([+\-\u2212])\s*(.+)$/);
  if (leadSignMatch) {
    if (hasExplicitSign) return null;
    hasExplicitSign = true;
    if (leadSignMatch[1] !== '+') sign *= -1;
    text = leadSignMatch[2].trim();
  }

  for (const tok of CURRENCY_TOKENS) {
    const isIso = ISO_CODES.has(tok);
    const prefixRe = isIso
      ? new RegExp(`^${tok}\\s+(.+)$`, 'i')
      : new RegExp(`^${tok.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*(.+)$`);
    const pm = text.match(prefixRe);
    if (pm) {
      symbol = tok;
      symbolPosition = 'prefix';
      text = pm[1].trim();
      break;
    }
    const suffixRe = isIso
      ? new RegExp(`^(.+?)\\s+${tok}$`, 'i')
      : new RegExp(`^(.+?)\\s*${tok.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`);
    const sm = text.match(suffixRe);
    if (sm) {
      symbol = tok;
      symbolPosition = 'suffix';
      text = sm[1].trim();
      break;
    }
  }

  // Soporta formato "$ (1,234.50)" o "RD$ -50.00" donde el símbolo antecede al signo o paréntesis.
  if (text.startsWith('(') && text.endsWith(')')) {
    if (hasExplicitSign) return null;
    const inner = text.slice(1, -1).trim();
    if (!inner || /[()]/.test(inner)) return null;
    sign = -1;
    hasExplicitSign = true;
    text = inner;
  }
  const innerSignMatch = text.match(/^([+\-\u2212])\s*(.+)$/);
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

  const isoMatch = text.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (isoMatch) {
    const [, y, m, d] = isoMatch.map(Number);
    if (!isValidYmd(y, m, d)) return null;
    const serial = ymdToExcelSerial(y, m, d);
    return { formats: { iso: serial, dmy: serial, mdy: serial }, strictFormat: 'iso', ambiguousOrder: false };
  }

  const sepMatch = text.match(/^(\d{1,2})([/.-])(\d{1,2})\2(\d{4})$/);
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

// Recolecta hasta `maxSample` valores no vacíos normalizados sin asignar arreglos gigantes si hay miles de filas.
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
  for (const m of envs) {
    const info = m.meta?.[fmt];
    if (!info) continue;
    if (info.hasThousands) useThousands = true;
    if (info.decimals > maxDecimals) maxDecimals = info.decimals;
  }
  return { useThousands, decimals: Math.min(6, maxDecimals) };
}

// Infiere el tipo de una columna analizando valores no vacíos (o muestra acotada para vista previa).
export function inferColumnType(values = [], { maxSample = Infinity } = {}) {
  const nonEmpty = sampleNonEmpty(values, maxSample);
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

  // 1. Intenta fechas primero (las fechas con "/" o "-" no deben confundirse con números).
  const dateMatches = nonEmpty.map((v) => parseDateCandidates(v)).filter(Boolean);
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
    const onlyIso = dateMatches.every((m) => m.strictFormat === 'iso');
    if (onlyIso) {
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

  // 2. Agrupa candidatos numéricos por familia: percent, currency o number.
  const numMatches = nonEmpty.map((v) => extractNumericEnvelope(v)).filter(Boolean);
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

  const pctCount = numMatches.filter((m) => m.family === 'percent').length;
  const curMatches = numMatches.filter((m) => m.family === 'currency');
  const plainCount = numMatches.filter((m) => m.family === 'number').length;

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

// Calcula el plan efectivo de inferencia/conversión para todas las columnas de la tabla actual.
export function resolveColumnPlans(cols = [], rows = [], colTypes = {}, cleanTypes = true, { maxSample = Infinity } = {}) {
  return cols.map((col, idx) => {
    const colSample = [];
    for (let r = 0; r < rows.length; r++) {
      const val = rows[r][idx];
      if (val !== undefined && val !== null && String(val).trim() !== '') {
        colSample.push(val);
        if (colSample.length >= maxSample) break;
      }
    }
    const inferred = inferColumnType(colSample, { maxSample });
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
      const stats = computeExplicitFormatStats(colSample, explicitType, explicitFormat);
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
  });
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
