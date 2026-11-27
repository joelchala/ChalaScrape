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

// Muestra el modal propio de confirmación y resuelve con true si el usuario acepta o false si cancela.
export function askConfirm(message) {
  const dlg = $('confirmDlg');
  const okBtn = $('confirmOk');
  const cancelBtn = $('confirmCancel');
  if (dlg.open) dlg.close();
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

// Crea el renderizador de vista previa y controles del panel lateral evitando reconstruir encabezados sin cambios.
export function createPanelRenderer({ previewRows, monetizationEnabled, t, onRenameCol, onDeleteCol }) {
  let headKey = null;

  function renderHead(cols) {
    const tr = document.createElement('tr');
    cols.forEach((col, i) => {
      const th = document.createElement('th');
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
      th.append(input, del);
      tr.append(th);
    });
    $('grid').tHead.replaceChildren(tr);
  }

  // Sincroniza tabla de vista previa, contadores, botones y avisos con el estado actual.
  return function render({ state, running, exporting, hasPro, keyVersionMismatch, crossOriginNotice }) {
    const { cols, rows } = state;
    // El encabezado solo se reconstruye si cambian las columnas, para no pisar un renombrado en curso.
    const key = cols.map((c) => c.key).join('\u0002');
    if (key !== headKey) {
      headKey = key;
      renderHead(cols);
    }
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
    $('nextRow').hidden = state.mode !== 'next';
    $('nextLabel').textContent = state.next ? `${t('nextPicked')}: ${state.next.label || state.next.tag}` : t('nextNone');
    $('runBtn').textContent = t(running ? 'stop' : 'start');
    const busy = running || exporting;
    for (const id of [
      'detectBtn', 'cycleBtn', 'pickContainerBtn', 'autoModeBtn', 'pickBtn', 'clearBtn', 'mode', 'dedupe',
    ]) {
      $(id).disabled = busy;
    }
    $('autoModeBtn').hidden = !state.group?.manual;
    $('runBtn').disabled = exporting;
    $('csvBtn').disabled = $('xlsxBtn').disabled = $('jsonBtn').disabled = $('copyBtn').disabled = !has || busy;

    renderNotices({ keyVersionMismatch, crossOriginNotice, t });
  };
}
