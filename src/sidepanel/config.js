/*
 * Archivo: config.js
 * Autor: Joel Chala
 * Versión: 1.0
 * Descripción: Interruptor maestro de monetización de ChalaScrape.
 * Ruta: ChalaScrape/src/sidepanel/config.js
 */

// Interruptor maestro de monetización: única fuente de verdad para la extensión y tools/make-mv3.mjs.
// En false todas las funciones Pro quedan activas sin llamadas de red ni interfaz de pago.
export const MONETIZATION_ENABLED = false;
