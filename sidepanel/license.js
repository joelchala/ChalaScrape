// ChalaScrape — plan Pro: activación de licencia y modal "Actualizar a ChalaScrape Pro".
// El cobro es con PayPal. La clave de licencia es el ID del cobro, y la valida el backend de server/
// (PayPal exige una credencial secreta para consultarlo, que no puede vivir dentro de la extensión).
import { MONETIZATION_ENABLED } from './config.js';

// ▼▼ Configuración: URL donde desplegaste la carpeta server/ (sin barra final) ▼▼
const SERVER = 'https://scrape.chaladev.site';
// ▲▲ Vacío = las claves reales se rechazan y solo funciona la clave de desarrollo ▲▲

const RECHECK_MS = 24 * 60 * 60 * 1000;

// Clave de prueba: solo vale en instalaciones "sin empaquetar" y se neutraliza en scripts/pack.ps1.
const DEV_KEY = 'CHALA-DEV-2026';
const isDevInstall = Boolean(DEV_KEY) && !chrome.runtime.getManifest().update_url;

let proActive = !MONETIZATION_ENABLED;

const t = (k) => chrome.i18n.getMessage(k);
const $ = (id) => document.getElementById(id);
const fail = (key) => new Error(key);

// Indica si las funciones Pro están habilitadas; devuelve true siempre cuando la monetización está apagada.
export function isPro() {
  return !MONETIZATION_ENABLED || proActive;
}

// ¿PayPal confirma este cobro? Lanza licNetwork si no se pudo preguntar (sin conexión, backend caído).
async function check(key) {
  try {
    const res = await fetch(`${SERVER}/api/paypal?do=license`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ key }),
    });
    if (!res.ok) throw 0;
    return (await res.json()).valid === true;
  } catch {
    throw fail('licNetwork');
  }
}

// Consulta la licencia local y revalida cada 24 h; sin monetización no hace lecturas ni red.
export async function getLicense() {
  if (!MONETIZATION_ENABLED) return null;
  const { license } = await chrome.storage.local.get('license');
  if (!license || license.dev || Date.now() - license.checked < RECHECK_MS) return license || null;
  // Una vez al día se vuelve a preguntar: un reembolso en PayPal revoca Pro.
  // Si no hay conexión se conserva la licencia; nunca se le quita a quien pagó por un fallo de red.
  if (!(await check(license.key).catch(() => true))) {
    await chrome.storage.local.remove('license');
    return null;
  }
  await chrome.storage.local.set({ license: { ...license, checked: Date.now() } });
  return license;
}

// Activa una clave de licencia contra el backend (o DEV_KEY en local) cuando la monetización está activa.
export async function activate(rawKey) {
  if (!MONETIZATION_ENABLED) return;
  const key = rawKey.trim().toUpperCase();
  let license;
  if (isDevInstall && key === DEV_KEY) {
    license = { key, dev: true };
  } else {
    if (!SERVER) throw fail('licNotConfigured');
    if (!(await check(key))) throw fail('licInvalid');
    license = { key, checked: Date.now() };
  }
  await chrome.storage.local.set({ license });
  proActive = true;
}

// Elimina la licencia guardada en el navegador si la monetización está encendida.
export function deactivate() {
  if (!MONETIZATION_ENABLED) return Promise.resolve();
  proActive = false;
  return chrome.storage.local.remove('license');
}

// ---------- Modal ----------

function message(text, isError = false) {
  $('licMsg').textContent = text;
  $('licMsg').classList.toggle('error', isError);
}

// Abre el diálogo de licencia únicamente cuando la monetización está habilitada.
export function openLicense() {
  if (!MONETIZATION_ENABLED) return;
  message('');
  $('licenseDlg').showModal();
}

// onChange(esPro) se llama al iniciar y cada vez que cambia el estado de la licencia.
export async function initLicense(onChange) {
  document.body.classList.toggle('monetization-off', !MONETIZATION_ENABLED);

  if (!MONETIZATION_ENABLED) {
    proActive = true;
    if ($('planBtn')) $('planBtn').hidden = true;
    if ($('licenseDlg')) {
      if ($('licenseDlg').open) $('licenseDlg').close();
      $('licenseDlg').hidden = true;
    }
    if ($('licBuy')) {
      $('licBuy').removeAttribute('href');
      $('licBuy').hidden = true;
    }
    onChange(true);
    return;
  }

  if ($('planBtn')) $('planBtn').hidden = false;
  if ($('licenseDlg')) $('licenseDlg').hidden = false;

  const refresh = async () => {
    const pro = !!(await getLicense());
    proActive = pro;
    $('licForm').hidden = pro;
    $('licActive').hidden = !pro;
    onChange(pro);
  };
  $('licBuy').href = SERVER;
  $('licBuy').hidden = !SERVER;
  $('licForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    $('licActivate').disabled = true;
    try {
      await activate($('licKey').value);
      $('licKey').value = '';
      message(t('licOk'));
    } catch (err) {
      message(t(err.message) || err.message, true);
    }
    $('licActivate').disabled = false;
    await refresh();
  });
  $('licRemove').addEventListener('click', async () => {
    await deactivate();
    message('');
    await refresh();
  });
  $('licClose').addEventListener('click', () => $('licenseDlg').close());
  await refresh();
}
