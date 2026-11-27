// ChalaScrape Pro — único backend (Vercel Function, sin base de datos ni dependencias).
// La clave de licencia es el ID del cobro (capture) en PayPal: validar = consultarle a PayPal si ese
// cobro existe, está completado y es de este producto. Un reembolso lo invalida solo.
//
//   GET  /api/paypal             → configuración pública para la página de compra
//   POST /api/paypal?do=create   → crea la orden (el precio lo fija el servidor, no el navegador)
//   POST /api/paypal?do=capture  → cobra la orden aprobada y devuelve la clave { key }
//   POST /api/paypal?do=license  → { key } → { valid }   (lo llama la extensión)
//
// shortcut: sin base de datos no hay tope de activaciones por clave (una clave compartida sirve en
// cualquier navegador). Para limitarlo, guardar activaciones por clave en un KV (p. ej. Upstash Redis).

const PRODUCT = 'chalascrape-pro';
const PAYPAL_ID = /^[A-Z0-9]{10,25}$/; // los IDs se interpolan en la URL de PayPal: se validan siempre
// Mensaje devuelto cuando las compras están apagadas en el servidor.
const PURCHASES_DISABLED_MSG = 'Las compras están deshabilitadas temporalmente: ChalaScrape es gratuito con todas las funciones.';
const CORS = {
  'Access-Control-Allow-Origin': '*', // la extensión llama desde chrome-extension://…; no se usan cookies
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type',
};

const env = () => ({
  id: process.env.PAYPAL_CLIENT_ID,
  secret: process.env.PAYPAL_CLIENT_SECRET,
  base: process.env.PAYPAL_ENV === 'live' ? 'https://api-m.paypal.com' : 'https://api-m.sandbox.paypal.com',
  price: process.env.PRICE || '9.99',
  currency: process.env.CURRENCY || 'USD',
  purchasesEnabled: process.env.PURCHASES_ENABLED === 'true',
});

const json = (data, status = 200) => Response.json(data, { status, headers: CORS });

async function paypal(path, method = 'GET', body) {
  const { id, secret, base } = env();
  // Con el secreto vacío PayPal igual entrega un token, pero limitado: crea órdenes y luego responde 403 al cobrarlas.
  if (!id || !secret) throw new Error('Falta PAYPAL_CLIENT_ID o PAYPAL_CLIENT_SECRET');
  const auth = await fetch(`${base}/v1/oauth2/token`, {
    method: 'POST',
    headers: {
      Authorization: 'Basic ' + Buffer.from(`${id}:${secret}`).toString('base64'),
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body: 'grant_type=client_credentials',
  });
  if (!auth.ok) throw new Error(`PayPal auth ${auth.status}`);
  const { access_token, scope } = await auth.json();
  const res = await fetch(base + path, {
    method,
    headers: { Authorization: `Bearer ${access_token}`, 'Content-Type': 'application/json' },
    body: body && JSON.stringify(body),
  });
  return { status: res.status, data: await res.json().catch(() => ({})), scope };
}

const actions = {
  async create() {
    if (!env().purchasesEnabled) return json({ error: PURCHASES_DISABLED_MSG }, 503);
    const { price, currency } = env();
    const { status, data } = await paypal('/v2/checkout/orders', 'POST', {
      intent: 'CAPTURE',
      purchase_units: [{ amount: { currency_code: currency, value: price }, custom_id: PRODUCT, description: 'ChalaScrape Pro' }],
    });
    if (!data.id) throw new Error(`PayPal create ${status}`);
    return json({ id: data.id });
  },

  async capture({ orderID }) {
    if (!env().purchasesEnabled) return json({ error: PURCHASES_DISABLED_MSG }, 503);
    if (!PAYPAL_ID.test(orderID)) return json({ error: 'orden inválida' }, 400);
    const { status, data, scope } = await paypal(`/v2/checkout/orders/${orderID}/capture`, 'POST');
    const capture = data.purchase_units?.[0]?.payments?.captures?.[0];
    if (data.status !== 'COMPLETED' || !capture) {
      // Sin esto un cobro rechazado no deja rastro; los permisos (scope) del token explican los 403.
      console.error('PayPal capture', status, data.name, data.details?.[0]?.issue, data.status, 'scope:', scope);
      return json({ error: 'el pago no se completó' }, 402);
    }
    return json({ key: capture.id });
  },

  async license({ key }) {
    const id = String(key || '').trim().toUpperCase();
    if (!PAYPAL_ID.test(id)) return json({ valid: false });
    const { status, data } = await paypal(`/v2/payments/captures/${id}`);
    if (status === 404) return json({ valid: false });
    // Cualquier otro fallo (credenciales, límite de tasa, caída) NO es "clave inválida":
    // responder false le quitaría Pro a clientes que sí pagaron.
    if (status !== 200) throw new Error(`PayPal capture ${status} ${JSON.stringify(data).slice(0, 300)}`);
    // PENDING = PayPal retiene el pago en revisión (horas): el cliente ya pagó, así que vale.
    // Si la revisión falla el estado pasa a DECLINED/FAILED y la revalidación diaria le quita Pro.
    const valid = ['COMPLETED', 'PENDING'].includes(data.status) && data.custom_id === PRODUCT;
    // Deja rastro de por qué un cobro real no vale como licencia (pendiente, reembolsado, de otro producto).
    if (!valid) console.warn('PayPal license', id, data.status, data.status_details?.reason, data.custom_id);
    return json({ valid });
  },
};

export default {
  async fetch(request) {
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });
    const { id, price, currency } = env();
    if (request.method === 'GET') return json({ clientId: id, price, currency });
    const action = actions[new URL(request.url).searchParams.get('do')];
    if (request.method !== 'POST' || !action) return json({ error: 'no encontrado' }, 404);
    try {
      return await action(await request.json().catch(() => ({})));
    } catch (e) {
      console.error(e);
      return json({ error: 'PayPal no disponible' }, 502);
    }
  },
};
