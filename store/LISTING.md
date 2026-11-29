# Ficha de ChalaScrape para Microsoft Edge Add-ons

Todo lo que hay que copiar en Partner Center, en el orden en que lo pide el formulario.
Para Chrome Web Store, ver [CHROME.md](CHROME.md): usa estos mismos textos.

## 1. Paquete

Genera los paquetes con `npm run build` (`node tools/make-mv3.mjs`) y sube `store/paquetes/ChalaScrape_<versión>.edge.zip`:

```bash
npm run build
```

## 2. Disponibilidad

- **Visibilidad:** Pública.
- **Mercados:** todos.

## 3. Propiedades

- **Categoría:** Productividad (*Productivity*).
- **Contenido para adultos (Mature):** No.
- **URL del sitio web:** `https://chaladev.site/products/chalascrape`
- **Contacto de soporte:** `info@chaladev.site`

## 4. Privacidad

**URL de la política de privacidad:** `https://github.com/joelchala/ChalaScrape/blob/main/PRIVACY.md`

**Descripción de propósito único (Single purpose):**

> ChalaScrape has a single purpose: extracting the repeating data (tables, lists, cards) of the web page the user is viewing and exporting it to a CSV or Excel (.xlsx) file. Auto-pagination and the editable preview exist only to support that purpose.

**Justificación de permisos** (una por permiso):

| Permiso | Justificación (pegar en inglés) |
|---|---|
| `activeTab` | Grants temporary access to the current tab only when the user clicks the toolbar icon, so the extension can read the repeating data on that page. No access to any other tab or site, and no host permissions are requested. |
| `scripting` | Injects the bundled detector script and its highlight stylesheet into the tab the user activated, to find tables, lists and repeated cards, outline them on the page and return their text, links and image URLs. |
| `sidePanel` | The whole interface (data preview, column editing, pagination controls and export buttons) lives in the browser side panel so it stays visible next to the page being extracted. |
| `storage` | Stores locally (chrome.storage.local) the extracted rows so they survive closing the panel, along with the user's column names and pagination settings. Nothing is synced or transmitted. |

**¿Usa código remoto?** No. Todo el código va dentro del paquete. La única biblioteca de terceros es SheetJS Community Edition 0.20.3 (`lib/xlsx.full.min.js`, Apache-2.0), incluida sin modificar y minificada tal como la distribuye su autor; el resto del código no está minificado ni ofuscado.

**Uso de datos:**

- En `v1.3.1` (`MONETIZATION_ENABLED = false`), la extensión **no recopila ni transmite ningún dato** (`data_collection_permissions.required: ["none"]`): para paginar, ChalaScrape puede solicitar las páginas siguientes del mismo sitio que estás visitando usando tu sesión del navegador, procesándolas localmente sin enviar datos a ChalaScrape ni a terceros.
- **No marques** *Website content*, *Authentication information*, historial, actividad, ubicación ni información personal.

Certifica las tres declaraciones (no se venden datos, no se usan para fines ajenos al propósito, no se usan para solvencia crediticia).

## 5. Ficha de la tienda — Español

- **Nombre** (viene del manifest): ChalaScrape: datos web a Excel y CSV
- **Descripción corta** (viene del manifest): Extrae tablas, listas y tarjetas de cualquier web a Excel (.xlsx) o CSV con un clic. Tus datos se procesan en tu navegador.
- **Logo (300×300):** `store/logo-300x300.png`
- **Capturas (1280×800):** `store/01-deteccion-tarjetas.png`, `store/02-tabla-detectada.png`
- **Mosaico promocional pequeño (440×280):** `store/promo-440x280.png`
- **Mosaico promocional grande / destacada (1400×560):** `store/destacada-1400x560.png`
- **Términos de búsqueda:** `extraer datos web`, `web scraper`, `exportar a excel`, `tabla a csv`, `extraer tabla`

**Descripción:**

```
ChalaScrape convierte los datos de una página web en un archivo de Excel (.xlsx) o CSV. Abre una página con una tabla, un listado o tarjetas de productos, haz clic en el icono y la extensión detecta sola los datos repetidos, los resalta en la página y te los muestra en una tabla lista para exportar.

100 % gratis con todas las funciones incluidas y procesamiento 100 % local en tu navegador, sin envío de datos.

QUÉ HACE
• Detección automática de tablas, listas y tarjetas repetidas (productos, directorios, resultados).
• Resalta en la página el bloque detectado. Con «Cambiar selección» alternas entre los grupos que encontró.
• Extrae el texto visible, los enlaces y las direcciones de las imágenes.
• Vista previa en el panel lateral: renombra columnas y elimina las que no necesites antes de exportar.
• Exporta filas ilimitadas a CSV (UTF-8, compatible con Excel: conserva tildes y ñ), Excel (.xlsx), JSON y copia directa al portapapeles (TSV).
• Paginación automática: selecciona el botón «Siguiente» de la página o activa el scroll infinito, y la extensión va acumulando las filas (con opción de conservar o quitar duplicados).

PRIVACIDAD
• Procesamiento local en tu navegador. Ningún dato se envía a ChalaScrape ni a terceros (sin recopilación de datos).
• Para paginar, ChalaScrape puede solicitar las páginas siguientes del mismo sitio que estás visitando, usando tu sesión del navegador; esas páginas se analizan localmente sin salir de tu equipo.
• Solo lee la pestaña en la que haces clic en el icono. No pide acceso a todos tus sitios.
• Sin cuentas, sin analítica y sin publicidad.

LO QUE DEBES SABER
• Tú decides qué páginas extraer. Respeta los términos de uso de cada sitio y las leyes de protección de datos que te apliquen.
• Las páginas internas del navegador y las tiendas de extensiones no se pueden leer.

Política de privacidad: https://github.com/joelchala/ChalaScrape/blob/main/PRIVACY.md
```

## 6. Ficha de la tienda — English

- **Search terms:** `web scraper`, `data extractor`, `export to excel`, `table to csv`, `scrape table`
- Mismas imágenes que en español.

**Description:**

```
ChalaScrape turns the data on a web page into an Excel (.xlsx) or CSV file. Open a page with a table, a listing or product cards, click the icon, and the extension automatically detects the repeating data, highlights it on the page and shows it in a table ready to export.

100% free with all features unlocked and 100% local processing in your browser, with zero data sent externally.

WHAT IT DOES
• Automatic detection of tables, lists and repeated cards (products, directories, search results).
• Highlights the detected block on the page. "Change selection" cycles through the groups it found.
• Extracts visible text, links and image URLs.
• Preview in the side panel: rename columns and delete the ones you do not need before exporting.
• Exports unlimited rows to CSV (UTF-8, Excel-compatible, keeps accented characters), native Excel (.xlsx), JSON, and direct clipboard copy (TSV).
• Auto-pagination: select the page's "Next" button or turn on infinite scroll, and the extension keeps collecting rows (with an option to remove or keep duplicates).

PRIVACY
• Local processing in your browser with zero data collection. No data is sent to ChalaScrape or to third parties.
• To paginate, ChalaScrape may request the next pages of the same site you are visiting, using your browser session; those pages are parsed locally on your device.
• It only reads the tab where you click the icon. It does not ask for access to all your sites.
• No accounts, no analytics and no ads.

GOOD TO KNOW
• You decide which pages to extract. Respect each site's terms of use and the data-protection laws that apply to you.
• Internal browser pages and extension stores cannot be read.

Privacy policy: https://github.com/joelchala/ChalaScrape/blob/main/PRIVACY.md
```

## 7. Notas para certificación (pegar en inglés)

```
No account, credentials, or payments are needed. ChalaScrape v1.3.1 is 100% free with all features unlocked and processes all data locally in the browser with zero data collection.

How to test:
1. Open any page with a table or a listing, for example https://books.toscrape.com/ or a Wikipedia article with a table.
2. Click the ChalaScrape toolbar icon. The side panel opens, the repeating data is outlined in orange on the page and its rows appear in the preview table.
3. Click "Change selection" to cycle through other groups detected on the same page.
4. Rename a column by typing in its header, or remove one with the × button.
5. Click "Export CSV", "Export Excel", "Export JSON", or "Copy" (TSV) to export all detected rows locally without limits.
6. Optionally test "Auto-pagination" ("Next" button selection or infinite scroll) and the "Remove duplicates" toggle.

Permissions: only activeTab, scripting, sidePanel and storage. No host permissions and no content scripts declared in the manifest; the detector script is injected into a tab only after the user clicks the toolbar icon on it.

Server dependency / network traffic: no ChalaScrape server dependency and zero data sent to ChalaScrape or third parties. To paginate link-based listings without leaving the active tab, the extension may fetch next-page URLs from the same origin the user is already visiting (using the browser session) and parse them locally with DOMParser. Storage (IndexedDB) and file generation happen 100% locally.

Remote code: none. lib/xlsx.full.min.js is the unmodified SheetJS Community Edition 0.20.3 library (Apache-2.0), bundled locally to build the .xlsx and .csv files.

Data: no analytics, no ads, no personal data collected or transmitted.
```

## 8. Antes de pulsar «Publicar»

- [x] El zip se genera con `npm run build` (`tools/make-mv3.mjs`) y la extensión extraída (`dist/build/ChalaScrape.chromium/`) pasa `tests/e2e.mjs` en Chrome/Edge.
- [x] La política de privacidad está en línea en `https://github.com/joelchala/ChalaScrape/blob/main/PRIVACY.md`.
- [ ] El buzón `info@chaladev.site` recibe correo (contacto de soporte).
- [ ] `https://chaladev.site/products/chalascrape` y `https://chaladev.site/privacy` estarán en línea durante toda la revisión.
- [ ] La ficha no menciona otros navegadores ni otras tiendas.

## 9. Estado del envío

- **Publicada:** versión **1.0.1** publicada en Microsoft Edge Add-ons (`onapjfkfnjifcegfkcdnjdobfddmddgi`) y enviada a Mozilla Firefox AMO (`3141737`). URL: `https://microsoftedge.microsoft.com/addons/detail/chalascrape-datos-web-a-/onapjfkfnjifcegfkcdnjdobfddmddgi`.
- **Store ID:** `0RDCKC32CR7V` · **CRX ID:** `onapjfkfnjifcegfkcdnjdobfddmddgi` · **Product ID:** `b99d44ce-b19b-4c06-a5f2-9b1657ae771d`
- **Borrador original:** 14/11/2026 (`1.0.0`).
- **Pendiente de publicación:** `1.3.1` (modo 100 % gratuito y procesamiento local, sin recopilación de datos ni envío a ChalaScrape o terceros).

## 10. Mozilla Firefox (AMO) y versión actual (`1.3.1`)

- **Permisos de recolección de datos (`manifest.json` de Firefox):** `data_collection_permissions.required: ["none"]` (sin recopilación de datos ni envío a servidores externos).
- **Limitación conocida en Firefox:** los sitios cuya paginación requiere JavaScript y recarga la página completa no se pueden paginar automáticamente en Firefox porque `activeTab` se revoca al navegar a un nuevo documento (usar el modo **Scroll infinito** o volver a pulsar el icono de ChalaScrape en la nueva página). En enlaces `<a href>` del mismo origen, ChalaScrape pagina descargando y analizando localmente sin recargar la pestaña.

1. Verifica que `https://github.com/joelchala/ChalaScrape/blob/main/PRIVACY.md` y `https://chaladev.site/products/chalascrape` están actualizados (modo gratuito, sin cobros).
2. Genera los paquetes con `npm run build` (`store/paquetes/ChalaScrape_1.3.1.chromium.zip`, `store/paquetes/ChalaScrape_1.3.1.edge.zip` y `store/paquetes/ChalaScrape_1.3.1.firefox.zip`).
3. Sube el ZIP correspondiente en Edge Add-ons (**Update**), Firefox AMO (`.firefox.zip`) y Chrome Web Store (`.chromium.zip`) cuando haya cupo, pegando las notas de certificación de la sección 7.
