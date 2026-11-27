/*
 * Archivo: templates-ui.js
 * Autor: Joel Chala
 * Versión: 1.0
 * Descripción: Orquestación de UI, guardado, aplicación, validación de privacidad y export/import de plantillas.
 * Ruta: ChalaScrape/sidepanel/templates-ui.js
 */

import { resolveGroupFrameId } from './paginate.js';
import { KEY_VERSION, areColumnKeysCompatible } from './storage.js';
import {
  buildTemplateFromState,
  findBestTemplate,
  findSensitiveTemplatePatterns,
  loadTemplates,
  mergeImportedTemplates,
  parseTemplatesImportJson,
  saveTemplates,
  serializeTemplatesBundle,
  suggestUrlPattern,
} from './templates.js';
import { $, askConfirm, renderTemplateBanner, renderTemplatesList } from './ui.js';

// Crea el controlador de UI para plantillas por sitio manteniendo sidepanel/app.js enfocado en orquestación.
export function createTemplatesController({
  getState,
  getTabId,
  setTabId,
  activeTab,
  toTab,
  toAllFrames,
  okToDiscard,
  applyMerge,
  syncFromRestored,
  dedupeExistingRows,
  detect,
  invalidatePlans,
  clearKeyMismatch,
  render,
  saveDatasetState,
  saveSettingsState,
  download,
  handleStorageError,
  noAccess,
  status,
  t,
}) {
  let templates = [];
  let matchedTemplate = null;
  let dismissedTemplateName = null;

  // Resuelve de manera segura la URL actual de la pestaña activa sin requerir permisos extra.
  async function getCurrentTabUrl() {
    try {
      let id = getTabId();
      if (id == null) {
        id = await activeTab();
        if (id != null) setTabId(id);
      }
      const tab = id != null ? await chrome.tabs?.get?.(id) : null;
      return tab?.url || '';
    } catch {
      return '';
    }
  }

  // Re-renderiza la lista lateral de plantillas usando nodos creados vía textContent.
  function renderTemplates() {
    renderTemplatesList(templates, {
      t,
      onApply: (idx) => { if (templates[idx]) applyTemplate(templates[idx]); },
      onDelete: async (idx) => {
        const target = templates[idx];
        if (!target) return;
        templates.splice(idx, 1);
        await saveTemplates(templates).catch(handleStorageError);
        renderTemplates();
        await refreshMatched();
        status(t('tplDeleted', target.name));
      },
    });
  }

  // Evalúa si existe una plantilla coincidente con la URL actual y actualiza el aviso sin aplicarla en silencio.
  async function refreshMatched() {
    const tabUrl = await getCurrentTabUrl();
    matchedTemplate = findBestTemplate(templates, tabUrl);
    const visible = matchedTemplate && matchedTemplate.name !== dismissedTemplateName ? matchedTemplate : null;
    renderTemplateBanner(visible, t);
  }

  // Limpia el banner visible y olvida un descarte temporal previo tras limpiar el panel.
  function resetBanner() {
    renderTemplateBanner(null, t);
    dismissedTemplateName = null;
  }

  // Abre el modal de guardado prellenando nombre de host y patrón sanitizado sin query ni hash.
  async function openSaveDialog() {
    const state = getState();
    if (!state.group?.sel || !state.group?.key) return status(t('tplNoGroup'));
    const tabUrl = await getCurrentTabUrl();
    let defaultName = 'Plantilla';
    try {
      if (tabUrl) defaultName = new URL(tabUrl).hostname || defaultName;
    } catch { /* usa nombre por defecto */ }

    $('tplName').value = defaultName;
    $('tplPattern').value = suggestUrlPattern(tabUrl) || 'https://*';
    $('tplDlg').showModal();
  }

  // Aplica una plantilla guardada previa verificación estricta del contenedor y claves de columna.
  async function applyTemplate(tpl) {
    if (!tpl || !(await okToDiscard())) return;
    const state = getState();
    try {
      let id = getTabId();
      if (id == null) {
        id = await activeTab();
        if (id != null) setTabId(id);
      }
      const frameId = await resolveGroupFrameId({ ...tpl.group }, toAllFrames);
      const res = await toTab(
        { type: 'selectGroup', group: { sel: tpl.group.sel, key: tpl.group.key, strict: true } },
        frameId
      ).catch(() => null);
      const savedCols = [...new Set([
        ...Object.keys(tpl.renamedCols || {}),
        ...Object.keys(tpl.colTypes || {}),
        ...(tpl.hiddenCols || []),
      ])].map((key) => ({ key }));

      const compatible = Boolean(
        res?.group &&
        res?.rows?.length > 0 &&
        (!savedCols.length || areColumnKeysCompatible(savedCols, res.cols))
      );
      if (!compatible) {
        renderTemplateBanner(null, t);
        state.acc = false;
        await detect('detect', id);
        status(t('tplFallbackWarn', tpl.name));
        return;
      }

      applyMerge({ cols: res.cols, rows: res.rows }, true);
      const hiddenSet = new Set(tpl.hiddenCols || []);
      if (hiddenSet.size) {
        state.hidden = [...hiddenSet];
        for (let i = state.cols.length - 1; i >= 0; i--) {
          if (hiddenSet.has(state.cols[i].key)) {
            state.cols.splice(i, 1);
            state.rows.forEach((r) => r.splice(i, 1));
          }
        }
        syncFromRestored();
      }
      for (const col of state.cols) {
        if (tpl.renamedCols?.[col.key]) col.name = tpl.renamedCols[col.key];
      }
      state.colTypes = { ...(tpl.colTypes || {}) };
      state.group = {
        sel: res.group.sel,
        key: res.group.key,
        frameId,
        frameSel: tpl.group.frameSel || '',
        frameUrl: tpl.group.frameUrl || '',
        manual: Boolean(tpl.group.manual),
      };
      state.next = tpl.next ? { ...tpl.next } : null;
      state.mode = tpl.mode;
      state.delay = tpl.delay;
      state.dedupe = tpl.dedupe;
      state.cleanTypes = tpl.cleanTypes;
      state.keyVersion = tpl.keyVersion ?? KEY_VERSION;
      if (state.dedupe) dedupeExistingRows();
      clearKeyMismatch();
      invalidatePlans();
      renderTemplateBanner(null, t);
      status(t('tplApplied', tpl.name, state.rows.length));
      render();
      saveDatasetState();
      saveSettingsState();
    } catch (e) {
      noAccess(e);
    }
  }

  // Exporta todas las plantillas a JSON tras avisar si algún patrón contiene parámetros sensibles.
  async function exportTemplatesFile() {
    const sensitive = findSensitiveTemplatePatterns(templates);
    if (sensitive.length > 0) {
      const names = sensitive.map((s) => s.name).join(', ');
      const params = [...new Set(sensitive.flatMap((s) => s.params))].join(', ');
      if (!(await askConfirm(t('tplExportSensitiveWarn', names, params)))) return;
    }
    const json = serializeTemplatesBundle(templates);
    download(new Blob([json], { type: 'application/json;charset=utf-8' }), 'chalascrape-templates.json');
  }

  // Valida un JSON importado y resuelve colisiones de nombre con diálogo Reemplazar/Duplicar.
  async function handleImportText(rawText) {
    let imported;
    try {
      imported = parseTemplatesImportJson(rawText);
    } catch {
      status(t('tplImportErr'));
      return;
    }
    const existingNames = new Set(templates.map((item) => item.name));
    const conflicts = imported.filter((item) => existingNames.has(item.name));
    let strategy = 'duplicate';
    if (conflicts.length > 0) {
      const replace = await askConfirm(t('tplConflictMsg', conflicts.length), {
        okText: t('tplReplace'),
        cancelText: t('tplDuplicate'),
      });
      strategy = replace ? 'replace' : 'duplicate';
    }
    try {
      templates = mergeImportedTemplates(templates, imported, strategy);
      await saveTemplates(templates);
      renderTemplates();
      await refreshMatched();
      status(t('tplImportOk', imported.length));
    } catch (err) {
      if (err?.code) handleStorageError(err);
      else status(t('tplImportErr'));
    }
  }

  // Enlaza los botones, diálogo y selector de archivo de plantillas.
  function bindEvents() {
    $('applyTplBtn')?.addEventListener('click', () => { if (matchedTemplate) applyTemplate(matchedTemplate); });
    $('dismissTplBtn')?.addEventListener('click', () => {
      dismissedTemplateName = matchedTemplate?.name || null;
      renderTemplateBanner(null, t);
    });
    $('saveTplBtn')?.addEventListener('click', openSaveDialog);
    $('tplSaveCancel')?.addEventListener('click', () => $('tplDlg').close());
    $('tplForm')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      try {
        const tpl = buildTemplateFromState({
          name: $('tplName').value,
          urlPattern: $('tplPattern').value,
          state: getState(),
        });
        templates = mergeImportedTemplates(templates, [tpl], 'replace');
        await saveTemplates(templates);
        $('tplDlg').close();
        dismissedTemplateName = null;
        renderTemplates();
        await refreshMatched();
        status(t('tplSaved', tpl.name));
      } catch (err) {
        if (err?.code) handleStorageError(err);
        else status(t('tplImportErr'));
      }
    });
    $('exportTplBtn')?.addEventListener('click', exportTemplatesFile);
    $('importTplBtn')?.addEventListener('click', () => $('importTplFile')?.click());
    $('importTplFile')?.addEventListener('change', async (e) => {
      const file = e.target.files?.[0];
      e.target.value = '';
      if (!file) return;
      await handleImportText(await file.text());
    });
  }

  // Carga las plantillas guardadas al iniciar el panel y renderiza la lista.
  async function init() {
    templates = await loadTemplates().catch(() => []);
    renderTemplates();
  }

  return { init, bindEvents, refreshMatched, resetBanner };
}
