# Política de privacidad de ChalaScrape

*Última actualización: 27 de noviembre de 2026* · [English version below](#chalascrape-privacy-policy)

ChalaScrape es una extensión de navegador perteneciente a la **Suite Chala** que extrae tablas, listas y tarjetas de páginas web hacia Excel (`.xlsx`), CSV, JSON y portapapeles (TSV) desde el Panel Lateral. Publicada por Joel Chala bajo la licencia MIT.

## Resumen

**ChalaScrape no recopila, transmite, vende ni comparte ningún dato personal ni de navegación.** En su modo actual (`MONETIZATION_ENABLED = false`) es 100 % gratuita con todas las funciones incluidas, no incluye analítica ni telemetría, no muestra publicidad y no envía datos a servidores de ChalaScrape ni de terceros. Todo el procesamiento se ejecuta **100 % en local** dentro de tu navegador.

## Qué datos se manejan y dónde

- **Contenido extraído (`IndexedDB`):** las filas y columnas que detecta la extensión se guardan localmente en `IndexedDB` (`ChalaScrapeDB`) para que no se pierdan al cerrar el panel lateral. Nunca salen de tu navegador. Se borran con el botón «Limpiar» o al desinstalar la extensión.
- **Preferencias y plantillas (`chrome.storage.local`):** guarda localmente nombres/tipos de columnas, modo de paginación, tiempo de espera, deduplicación, limpieza de tipos y plantillas por sitio creadas por el usuario.
- **Archivos exportados:** los archivos `.xlsx`, `.csv`, `.json` y copias TSV se generan localmente en tu navegador (mediante la librería local SheetJS en `src/lib/xlsx.full.min.js`) y se descargan directamente en tu equipo.

## Conexiones de red

En su funcionamiento normal, ChalaScrape **no envía ningún dato a servidores de ChalaScrape ni a terceros** y no solicita `<all_urls>` ni `host_permissions`.

- **Paginación en segundo plano (mismo origen):** para paginar listados basados en enlaces `<a href>`, ChalaScrape puede solicitar las páginas siguientes del **mismo sitio** que ya estás visitando usando tu sesión del navegador; esas páginas se analizan localmente con `DOMParser` sin enviar nada a ChalaScrape ni a terceros.
- **Sitio oficial (`chaladev.site`):** nuestro proveedor de alojamiento (Hostinger) puede conservar registros técnicos estándar cuando alguien visita la ficha del producto o el centro de privacidad en la web, pero la extensión no realiza solicitudes a nuestros servidores.

## Permisos que solicita la extensión

| Permiso | Para qué se usa |
|---|---|
| `sidePanel` | Mostrar la interfaz de vista previa, edición de columnas, paginación y exportación en el Panel Lateral del navegador |
| `activeTab` | Conceder acceso temporal bajo demanda únicamente a la pestaña activa cuando haces clic en el icono de ChalaScrape |
| `scripting` | Inyectar bajo demanda el detector y resaltador (`src/content/dom.js`, `src/content/detector.js`, `src/content/overlay.css`) en la pestaña activa |
| `storage` | Guardar localmente en `chrome.storage.local` preferencias de extracción y plantillas por sitio sin sincronización externa |

ChalaScrape **no** solicita `<all_urls>` ni `host_permissions`. Ninguno de los permisos solicitados se utiliza para recopilar o transmitir información.

## Tu responsabilidad y cambios

Tú decides qué páginas extraer; respeta los términos de uso de cada sitio y la normativa de protección de datos y propiedad intelectual aplicable. Cualquier cambio a esta política se publicará en este mismo archivo y en <https://chaladev.site/privacy>.

## Contacto

Para consultas de privacidad escribe a <mailto:info@chaladev.site> o abre un reporte en <https://github.com/joelchala/ChalaScrape/issues>.

---

# ChalaScrape Privacy Policy

*Last updated: November 27, 2026*

ChalaScrape is a browser extension from the **Chala Suite** that extracts tables, lists, and repeated cards from web pages into Excel (`.xlsx`), CSV, JSON, and clipboard TSV from the browser Side Panel. Published by Joel Chala under the MIT license.

## Summary

**ChalaScrape does not collect, transmit, sell, or share any personal or browsing data.** In its current free mode (`MONETIZATION_ENABLED = false`), it is 100% free with all features unlocked, includes no analytics or telemetry, shows no ads, and sends no data to ChalaScrape servers or third parties. All processing runs **100% locally** inside your browser.

## What data is handled, and where

- **Extracted content (`IndexedDB`):** detected rows and columns are kept locally in `IndexedDB` (`ChalaScrapeDB`) so they persist when the side panel closes. They never leave your browser and are deleted with the "Clear" button or when uninstalling the extension.
- **Preferences and templates (`chrome.storage.local`):** locally stores column names/types, pagination mode, delay, deduplication, type-cleaning settings, and user-created site templates.
- **Exported files:** `.xlsx`, `.csv`, `.json` files and TSV clipboard copies are built locally in your browser (using bundled SheetJS in `src/lib/xlsx.full.min.js`) and saved straight to your device.

## Network connections

In normal operation, ChalaScrape **sends no data to ChalaScrape servers or third parties** and requests no `<all_urls>` or `host_permissions`.

- **Same-origin background pagination:** to paginate `<a href>` listings without leaving the tab, ChalaScrape may fetch subsequent pages from the **same origin** you are already viewing using your browser session; those pages are parsed locally with `DOMParser`, and nothing is sent to ChalaScrape or third parties.
- **Official website (`chaladev.site`):** our hosting provider (Hostinger) may retain standard technical logs when someone visits the product page or privacy center on the web, while the extension itself makes no requests to our servers.

## Permissions requested by the extension

| Permission | What it is used for |
|---|---|
| `sidePanel` | Rendering the preview table, column editor, pagination controls, and export buttons in the browser Side Panel |
| `activeTab` | Granting temporary, on-demand access only to the active tab when you click the ChalaScrape toolbar icon |
| `scripting` | Injecting the bundled detector and highlight overlay (`src/content/dom.js`, `src/content/detector.js`, `src/content/overlay.css`) into the active tab on demand |
| `storage` | Storing extraction preferences and site templates locally in `chrome.storage.local` without external sync |

ChalaScrape does **not** request `<all_urls>` or `host_permissions`. None of the requested permissions is used to collect or transmit information.

## Responsibility and changes

You decide which pages to extract; respect each site's terms of use and applicable data-protection and intellectual-property laws. Updates to this policy are published in this file and at <https://chaladev.site/privacy>.

## Contact

For privacy questions, email <mailto:info@chaladev.site> or open an issue at <https://github.com/joelchala/ChalaScrape/issues>.
