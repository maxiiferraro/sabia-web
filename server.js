import 'dotenv/config';
import express from 'express';
import helmet from 'helmet';
import cors from 'cors';
import rateLimit from 'express-rate-limit';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const env = process.env;

const PORT = Number(env.PORT) || 3000;
const TO = (env.WHATSAPP_TO || '5493835430927').replace(/\D/g, '');
const TOKEN = env.WHATSAPP_TOKEN || '';
const PHONE_ID = env.WHATSAPP_PHONE_NUMBER_ID || '';
const GRAPH = env.GRAPH_API_VERSION || 'v23.0';
const TEMPLATE = env.WHATSAPP_TEMPLATE_NAME || '';
const TEMPLATE_LANG = env.WHATSAPP_TEMPLATE_LANG || 'es_AR';
const DAILY_CAP = Number(env.DAILY_CAP) || 200;
const ALLOWED = (env.ALLOWED_ORIGINS || '').split(',').map(s => s.trim()).filter(Boolean);
const CLOUD_API = Boolean(TOKEN && PHONE_ID);

const LIMITS = { message: 1500, nombre: 80, empresa: 120 };
const MIN_FILL_MS = 3000;        // menos de 3 s llenando el formulario = bot
const MAX_FILL_MS = 6 * 3600e3;  // formulario abierto hace más de 6 h = sospechoso

const app = express();
app.disable('x-powered-by');
if (env.TRUST_PROXY) app.set('trust proxy', Number(env.TRUST_PROXY) || env.TRUST_PROXY);

// El HTML es un bundle autocontenido (React + Babel inline), por eso la CSP va desactivada para la página.
app.use(helmet({ contentSecurityPolicy: false, crossOriginEmbedderPolicy: false }));

// ---------- Página ----------
app.use(express.static(path.join(__dirname, 'public'), { index: 'index.html', maxAge: '1h' }));

// ---------- API ----------
const api = express.Router();

// Permitido: la misma página que sirve este backend, o los dominios de ALLOWED_ORIGINS
function originOk(req) {
  const origin = req.get('origin');
  if (!origin) return true; // curl / navegadores que no mandan Origin
  if (ALLOWED.includes(origin)) return true;
  try { return new URL(origin).host === req.get('host'); } catch { return false; }
}

api.use(cors((req, cb) => cb(null, { origin: originOk(req), methods: ['POST'], maxAge: 600 })));

api.use((req, res, next) => {
  if (!originOk(req)) return res.status(403).json({ ok: false, error: 'Origen no permitido.' });
  next();
});

api.use(express.json({ limit: '8kb', strict: true }));

const perIp = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 5,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  message: { ok: false, error: 'Demasiados envíos. Probá de nuevo en unos minutos.' },
});

let day = new Date().toDateString();
let sentToday = 0;
function dailyCapOk() {
  const today = new Date().toDateString();
  if (today !== day) { day = today; sentToday = 0; }
  return sentToday < DAILY_CAP;
}

// Limpia texto: quita caracteres de control, invisibles y marcado de WhatsApp para que no se pueda "formatear" el mensaje
function clean(value, max, { multiline = false } = {}) {
  if (typeof value !== 'string') return '';
  let s = value.normalize('NFKC')
    .replace(/[​-‏‪-‮⁠-⁩﻿]/g, '')
    .replace(multiline ? /[\x00-\x09\x0B-\x1F\x7F]/g : /[\x00-\x1F\x7F]/g, ' ')
    .replace(/[*_~`]/g, '')
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  return s.slice(0, max);
}

function validate(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return { error: 'Solicitud inválida.' };

  // Honeypot: campo oculto que una persona nunca completa
  if (typeof body.website === 'string' && body.website.trim() !== '') return { spam: true };

  const elapsed = Date.now() - Number(body.startedAt);
  if (!Number.isFinite(elapsed) || elapsed < MIN_FILL_MS || elapsed > MAX_FILL_MS) return { spam: true };

  const message = clean(body.message, LIMITS.message, { multiline: true });
  const nombre = clean(body.nombre, LIMITS.nombre);
  const empresa = clean(body.empresa, LIMITS.empresa);

  if (message.length < 5) return { error: 'Escribí tu consulta para continuar.' };
  if (!nombre && !empresa) return { error: 'Completá Nombre o Empresa.' };
  // Corta spam típico con muchos links
  if ((message.match(/https?:\/\/|www\./gi) || []).length > 2) return { error: 'La consulta tiene demasiados enlaces.' };

  return { data: { message, nombre, empresa } };
}

function buildText({ message, nombre, empresa }) {
  const lines = ['Nueva consulta desde la web SABIA', '', message];
  const extra = [];
  if (nombre) extra.push('• Nombre: ' + nombre);
  if (empresa) extra.push('• Empresa: ' + empresa);
  if (extra.length) lines.push('', ...extra);
  return lines.join('\n');
}

const fecha = () => new Date().toLocaleString('es-AR', { timeZone: 'America/Argentina/Catamarca', hour12: false });

// Las variables de plantilla no admiten saltos de línea, tabs ni más de 4 espacios seguidos
const param = (s, max = 900) => ({ type: 'text', text: (s || '-').replace(/\s*\n+\s*/g, ' / ').replace(/\s{2,}/g, ' ').slice(0, max) });

async function sendCloudApi(data) {
  const payload = TEMPLATE
    ? {
        messaging_product: 'whatsapp',
        to: TO,
        type: 'template',
        template: {
          name: TEMPLATE,
          language: { code: TEMPLATE_LANG },
          components: [{ type: 'body', parameters: [param(data.nombre), param(data.empresa), param(data.message), param(fecha())] }],
        },
      }
    : { messaging_product: 'whatsapp', to: TO, type: 'text', text: { preview_url: false, body: buildText(data) } };

  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 10_000);
  try {
    const r = await fetch(`https://graph.facebook.com/${GRAPH}/${PHONE_ID}/messages`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${TOKEN}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal: ctrl.signal,
    });
    const json = await r.json().catch(() => ({}));
    if (!r.ok) {
      const e = json.error || {};
      // Se loguea en el servidor; al cliente nunca le llega el detalle ni el token
      console.error('[whatsapp] error', r.status, e.code, e.message);
      return false;
    }
    return true;
  } catch (err) {
    console.error('[whatsapp] fallo de red', err.name);
    return false;
  } finally {
    clearTimeout(timer);
  }
}

const waLink = data => `https://wa.me/${TO}?text=${encodeURIComponent('Hola SABIA,\n\n' + buildText(data).split('\n').slice(2).join('\n'))}`;

api.post('/contact', perIp, async (req, res) => {
  const v = validate(req.body);
  // Al bot se le responde "ok" para no darle pistas
  if (v.spam) return res.json({ ok: true, mode: 'api' });
  if (v.error) return res.status(400).json({ ok: false, error: v.error });

  if (CLOUD_API && dailyCapOk()) {
    const sent = await sendCloudApi(v.data);
    if (sent) { sentToday++; return res.json({ ok: true, mode: 'api' }); }
  }
  // Sin credenciales, tope diario alcanzado o error de Meta: el usuario lo manda él mismo por wa.me
  return res.json({ ok: true, mode: 'link', url: waLink(v.data) });
});

api.get('/health', (req, res) => res.json({ ok: true, cloudApi: CLOUD_API }));

app.use('/api', api);

app.use((err, req, res, _next) => {
  if (err.type === 'entity.too.large') return res.status(413).json({ ok: false, error: 'Mensaje demasiado largo.' });
  if (err.type === 'entity.parse.failed') return res.status(400).json({ ok: false, error: 'Solicitud inválida.' });
  console.error(err);
  res.status(500).json({ ok: false, error: 'Error interno.' });
});

app.listen(PORT, () => {
  console.log(`SABIA contacto en http://localhost:${PORT} · modo ${CLOUD_API ? 'WhatsApp Cloud API' : 'link wa.me (sin credenciales)'}`);
});
