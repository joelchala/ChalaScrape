# INSTALACIÓN (dist)

## Google Chrome / Microsoft Edge

1. Descarga y descomprime `ChalaScrape_<version>.chromium.zip` (o `ChalaScrape_<version>.edge.zip` desde [Releases](https://github.com/joelchala/ChalaScrape/releases)), o ejecuta localmente:
   ```bash
   npm run build
   ```
2. Abre `chrome://extensions/` en Chrome o `edge://extensions/` en Microsoft Edge.
3. Activa el **Modo de desarrollador**.
4. Haz clic en **Cargar descomprimida**.
5. Selecciona la carpeta `dist/build/ChalaScrape.chromium/` (o `src/` durante desarrollo).

## Mozilla Firefox

1. Genera los paquetes con `npm run build`.
2. Abre `about:debugging#/runtime/this-firefox`.
3. Haz clic en **Cargar complemento temporal…** y selecciona `store/paquetes/ChalaScrape_<version>.firefox.zip`.

## Cómo conservar tus datos guardados al actualizar manualmente

- Conserva la extensión cargada desde la misma ruta local y reemplaza únicamente el contenido de la carpeta cuando actualices manualmente para mantener `IndexedDB` (`ChalaScrapeDB`) y `chrome.storage.local` (preferencias y plantillas por sitio).
