/*
 * Archivo: scroll.js
 * Autor: Joel Chala
 * Versión: 1.0
 * Descripción: Selección incremental de filas nuevas durante scroll infinito.
 * Ruta: ChalaScrape/sidepanel/scroll.js
 */

// Selecciona solo las filas nuevas tras un scroll, evitando multiplicar el prefijo o ventana previa.
// En listas acumulativas (prefijo [0..prevOffset-1] intacto) corta exactamente en prevOffset.
// En ventanas deslizantes con nodos reciclados toma el mayor solapamiento sufijo→prefijo (k máximo).
// Nota sobre el caso ambiguo en borde (p. ej. ['A','X','X'] -> ['X','X','B']): al elegir el
// solapamiento máximo (k=2 -> ['B']) se prioriza no duplicar filas ya vistas aunque exista una
// tercera fila idéntica consecutiva en la frontera de la ventana reciclada.
export function selectScrollRows(mapped, prevOffset, prevSigs) {
  const sigs = mapped.map(([, s]) => s);
  if (!prevSigs.length) return { items: mapped, nextOffset: mapped.length, nextSigs: sigs };

  if (prevOffset > 0 && mapped.length >= prevOffset && prevSigs.length >= prevOffset) {
    let prefixMatch = true;
    for (let i = 0; i < prevOffset; i++) {
      if (sigs[i] !== prevSigs[i]) { prefixMatch = false; break; }
    }
    if (prefixMatch) {
      return { items: mapped.slice(prevOffset), nextOffset: mapped.length, nextSigs: sigs };
    }
  }

  for (let k = Math.min(prevSigs.length, sigs.length); k > 0; k--) {
    let overlap = true;
    const start = prevSigs.length - k;
    for (let j = 0; j < k; j++) {
      if (prevSigs[start + j] !== sigs[j]) { overlap = false; break; }
    }
    if (overlap) {
      return { items: mapped.slice(k), nextOffset: mapped.length, nextSigs: sigs };
    }
  }

  return { items: mapped, nextOffset: mapped.length, nextSigs: sigs };
}
