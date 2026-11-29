/*
 * Archivo: ui.js
 * Autor: Joel Chala
 * Versión: 1.0
 * Descripción: Helpers de UI, diálogo propio de confirmación, avisos de estado y renderizado de la tabla.
 * Ruta: ChalaScrape/sidepanel/ui.js
 */

// Obtiene un elemento del panel lateral por su id.
export const $ = (id) => document.getElementById(id);

// Actualiza la línea de estado del panel lateral.
export function setStatus(text) {
  $('status').textContent = text;
}

// Registra en el DOM el tiempo empleado por la detección inicial para telemetría local de pruebas.
export function setDetectMs(ms) {
  $('status').dataset.detectMs = String(ms);
}

// Actualiza el contenedor de avisos no bloqueantes (#notice) a partir de las banderas activas.
export function renderNotices({ keyVersionMismatch, crossOriginNotice, t }) {
  const notices = [];
  if (keyVersionMismatch) notices.push(t('warnKeyVersion'));
  if (crossOriginNotice) notices.push(t('warnCrossOrigin'));
  $('notice').textContent = notices.join(' ');
  $('notice').hidden = notices.length === 0;
}

// Muestra el modal propio de confirmación (con etiquetas personalizables) y devuelve Promise<boolean>.
export function askConfirm(message, { okText = null, cancelText = null } = {}) {
  const dlg = $('confirmDlg');
  const okBtn = $('confirmOk');
  const cancelBtn = $('confirmCancel');
  if (dlg.open) dlg.close();
  const prevOk = okBtn.textContent;
  const prevCancel = cancelBtn.textContent;
  if (okText) okBtn.textContent = okText;
  if (cancelText) cancelBtn.textContent = cancelText;
  $('confirmMsg').textContent = message;

  return new Promise((resolve) => {
    let done = false;
    const finish = (accepted) => {
      if (done) return;
      done = true;
      okBtn.removeEventListener('click', onOk);
      cancelBtn.removeEventListener('click', onCancel);
      dlg.removeEventListener('cancel', onDialogCancel);
      dlg.removeEventListener('close', onClose);
      if (okText) okBtn.textContent = prevOk;
      if (cancelText) cancelBtn.textContent = prevCancel;
      if (dlg.open) dlg.close();
      resolve(accepted);
    };
    const onOk = () => finish(true);
    const onCancel = () => finish(false);
    const onDialogCancel = (e) => { e.preventDefault(); finish(false); };
    const onClose = () => finish(false);

    okBtn.addEventListener('click', onOk);
    cancelBtn.addEventListener('click', onCancel);
    dlg.addEventListener('cancel', onDialogCancel);
    dlg.addEventListener('close', onClose);
    dlg.showModal();
  });
}

// Muestra u oculta el aviso de plantilla coincidente usando textContent para evitar XSS.
export function renderTemplateBanner(tpl, t) {
  const banner = $('tplBanner');
  if (!banner) return;
  if (!tpl) {
    banner.hidden = true;
    return;
  }
  $('tplBannerText').textContent = t('tplBanner', tpl.name);
  banner.hidden = false;
}

// Renderiza la lista de plantillas guardadas construyendo nodos con textContent (nunca innerHTML).
export function renderTemplatesList(templates, { t, onApply, onDelete }) {
  const list = $('tplList');
  const empty = $('tplEmpty');
  if (!list || !empty) return;
  empty.hidden = templates.length > 0;
  list.replaceChildren(...templates.map((tpl, idx) => {
    const li = document.createElement('li');
    li.className = 'tpl-item';
    const info = document.createElement('div');
    info.className = 'tpl-item-info';
    const name = document.createElement('span');
    name.className = 'tpl-item-name';
    name.textContent = tpl.name;
    const pat = document.createElement('span');
    pat.className = 'tpl-item-pat';
    pat.textContent = tpl.urlPattern;
    info.append(name, pat);

    const applyBtn = document.createElement('button');
    applyBtn.type = 'button';
    applyBtn.className = 'primary';
    applyBtn.textContent = t('tplApply');
    applyBtn.addEventListener('click', () => onApply(idx));

    const delBtn = document.createElement('button');
    delBtn.type = 'button';
    delBtn.className = 'ghost';
    delBtn.textContent = t('tplDelete');
    delBtn.addEventListener('click', () => onDelete(idx));

    li.append(info, applyBtn, delBtn);
    return li;
  }));
}

const TYPE_OPTIONS = [
  ['auto', 'typeAuto'],
  ['text', 'typeText'],
  ['number:en', 'typeNumEn'],
  ['number:es', 'typeNumEs'],
  ['number:fr', 'typeNumFr'],
  ['currency:en', 'typeCurEn'],
  ['currency:es', 'typeCurEs'],
  ['percent:en', 'typePctEn'],
  ['percent:es', 'typePctEs'],
  ['date:dmy', 'typeDateDmy'],
  ['date:mdy', 'typeDateMdy'],
  ['date:iso', 'typeDateIso'],
];
const TYPE_NAME_KEYS = {
  text: 'typeText',
  number: 'typeNumber',
  currency: 'typeCurrency',
  percent: 'typePercent',
  date: 'typeDate',
};

// Crea el renderizador de vista previa y controles del panel lateral evitando reconstruir encabezados sin cambios.
export function createPanelRenderer({ previewRows, monetizationEnabled, t, onRenameCol, onDeleteCol, onChangeColType }) {
  let headKey = null;

  function renderHead(cols) {
    const tr = document.createElement('tr');
    cols.forEach((col, i) => {
      const th = document.createElement('th');
      const top = document.createElement('div');
      top.className = 'col-head-top';
      const input = document.createElement('input');
      const del = document.createElement('button');
      const label = () => {
        input.value = col.name;
        del.title = t('deleteCol', col.name);
        del.setAttribute('aria-label', del.title);
      };
      input.setAttribute('aria-label', t('renameCol'));
      input.addEventListener('change', () => onRenameCol(col, input.value, label));
      del.type = 'button';
      del.className = 'col-del';
      del.textContent = '×';
      del.addEventListener('click', () => onDeleteCol(i));
      label();
      top.append(input, del);

      const typeRow = document.createElement('div');
      typeRow.className = 'col-type-row';
      const select = document.createElement('select');
      select.className = 'col-type';
      select.setAttribute('aria-label', t('colTypeLabel', col.name));
      for (const [val, msgKey] of TYPE_OPTIONS) {
        const opt = document.createElement('option');
        opt.value = val;
        opt.textContent = t(msgKey);
        select.appendChild(opt);
      }
      select.addEventListener('change', () => onChangeColType?.(col.key, select.value));

      const ambig = document.createElement('span');
      ambig.className = 'col-ambig';
      ambig.textContent = '!';
      ambig.title = t('typeAmbiguousHint');
      ambig.hidden = true;
      typeRow.append(select, ambig);

      th.append(top, typeRow);
      tr.append(th);
    });
    $('grid').tHead.replaceChildren(tr);
  }

  function syncHeadTypes(cols, colPlans = [], cleanTypes = true, busy = false) {
    const ths = $('grid').tHead.querySelectorAll('th');
    cols.forEach((col, i) => {
      const th = ths[i];
      if (!th) return;
      const input = th.querySelector('input');
      if (input && document.activeElement !== input && input.value !== col.name) {
        input.value = col.name;
      }
      const select = th.querySelector('.col-type');
      const ambig = th.querySelector('.col-ambig');
      const plan = colPlans[i];
      if (select) {
        select.setAttribute('aria-label', t('colTypeLabel', col.name));
        const autoOpt = select.options[0];
        if (autoOpt) {
          if (!cleanTypes) autoOpt.textContent = t('typeAuto');
          else if (plan?.needsChoice) autoOpt.textContent = `${t('typeAuto')} · ${t('typeAmbiguous')}`;
          else if (plan) autoOpt.textContent = `${t('typeAuto')} (${t(TYPE_NAME_KEYS[plan.effectiveType] || 'typeText')})`;
        }
        select.value = plan?.userSpec || 'auto';
        select.disabled = busy || !cleanTypes;
      }
      if (ambig) ambig.hidden = !cleanTypes || !plan?.needsChoice;
    });
  }

  // Sincroniza tabla de vista previa, contadores, botones y avisos con el estado actual.
  return function render({ state, running, exporting, hasPro, keyVersionMismatch, crossOriginNotice, colPlans = [] }) {
    const { cols, rows } = state;
    // El encabezado solo se reconstruye si cambian las columnas, para no pisar un renombrado en curso.
    const key = cols.map((c) => c.key).join('\u0002');
    if (key !== headKey) {
      headKey = key;
      renderHead(cols);
    }
    const busy = running || exporting;
    const cleanTypes = state.cleanTypes !== false;
    syncHeadTypes(cols, colPlans, cleanTypes, busy);

    $('grid').tBodies[0].replaceChildren(...rows.slice(0, previewRows).map((row) => {
      const tr = document.createElement('tr');
      cols.forEach((_, i) => {
        const td = document.createElement('td');
        td.textContent = td.title = row[i] ?? '';
        tr.append(td);
      });
      return tr;
    }));

    const has = rows.length > 0;
    $('empty').hidden = has;
    $('tableWrap').hidden = !has;
    $('counts').textContent = has ? t('counts', rows.length, cols.length) : '';
    $('more').textContent = rows.length > previewRows ? t('previewMore', previewRows, rows.length) : '';

    document.body.classList.toggle('is-pro', hasPro);
    document.body.classList.toggle('monetization-off', !monetizationEnabled);
    $('planBtn').hidden = !monetizationEnabled;
    if (monetizationEnabled) $('planBtn').textContent = t(hasPro ? 'planPro' : 'planFree');
    $('mode').value = state.mode;
    $('delay').value = state.delay;
    $('delayOut').textContent = `${Number(state.delay).toFixed(1)} s`;
    $('dedupe').checked = state.dedupe;
    if ($('cleanTypes')) $('cleanTypes').checked = cleanTypes;
    $('nextRow').hidden = state.mode !== 'next';
    $('nextLabel').textContent = state.next ? `${t('nextPicked')}: ${state.next.label || state.next.tag}` : t('nextNone');
    $('runBtn').textContent = t(running ? 'stop' : 'start');
    for (const id of [
      'detectBtn', 'cycleBtn', 'pickContainerBtn', 'autoModeBtn', 'pickBtn',
      'clearBtn', 'mode', 'dedupe', 'cleanTypes', 'applyTplBtn', 'saveTplBtn', 'exportTplBtn', 'importTplBtn',
    ]) {
      if ($(id)) $(id).disabled = busy;
    }
    $('autoModeBtn').hidden = !state.group?.manual;
    $('runBtn').disabled = exporting;
    $('csvBtn').disabled = $('xlsxBtn').disabled = $('jsonBtn').disabled = $('copyBtn').disabled = !has || busy;

    renderNotices({ keyVersionMismatch, crossOriginNotice, t });
  };
}
