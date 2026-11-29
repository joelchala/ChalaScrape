/*
 * Archivo: load-xlsx.mjs
 * Autor: Joel Chala
 * Versión: 1.0
 * Descripción: Cargador en el mismo realm de src/lib/xlsx.full.min.js para pruebas ESM en Node.js.
 * Ruta: ChalaScrape/tests/load-xlsx.mjs
 */

import fs from 'node:fs';
import Module from 'node:module';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..');

/**
 * Carga SheetJS (src/lib/xlsx.full.min.js) usando Module._compile para evitar fallos con type="module".
 */
export function loadXlsx() {
  const xlsxPath = path.join(ROOT, 'src', 'lib', 'xlsx.full.min.js');
  const code = fs.readFileSync(xlsxPath, 'utf8');
  const mod = new Module(xlsxPath);
  mod.filename = xlsxPath;
  mod.paths = Module._nodeModulePaths(path.dirname(xlsxPath));
  mod._compile(code, xlsxPath);
  return mod.exports;
}
