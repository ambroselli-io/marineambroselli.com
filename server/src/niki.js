// Liste d'attente de l'appli Niki Coach (page /niki/ du site).
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { db } from './db.js';
import { config } from './config.js';
import { sendMail } from './mail.js';
import { pushToHost } from './push.js';
import { layout } from './emails.js';

db.exec(`
CREATE TABLE IF NOT EXISTS niki_waitlist (
  email TEXT PRIMARY KEY COLLATE NOCASE,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
`);

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function badRequest(message) {
  const e = new Error(message);
  e.status = 400;
  return e;
}

// Anti-robots : la page demande un jeton en JS au chargement (GET /api/niki/jeton) et le renvoie avec
// l'inscription. Les robots vus en décembre 2026 (subscription bombing : adresses d'inconnus inscrites
// pour noyer leur boîte) chargent seulement le HTML, sans exécuter le JS, et postent 4 s plus tard.
// Le jeton est signé avec une clé tirée au démarrage (un redémarrage invalide les jetons en cours),
// à usage unique, et refusé s'il a moins de MIN_AGE (personne ne tape son email aussi vite).
const TOKEN_KEY = randomBytes(32);
const TOKEN_MIN_AGE = 3000;
const TOKEN_MAX_AGE = 24 * 3600000;
const usedTokens = new Map(); // jeton -> date d'émission
setInterval(() => {
  const now = Date.now();
  for (const [t, at] of usedTokens) if (now - at > TOKEN_MAX_AGE) usedTokens.delete(t);
}, 3600000).unref();

const sign = (issuedAt) => createHmac('sha256', TOKEN_KEY).update(String(issuedAt)).digest('base64url');

export function issueToken(issuedAt = Date.now()) {
  return `${issuedAt}.${sign(issuedAt)}`;
}

function checkToken(token, now = Date.now()) {
  const [at, sig] = String(token || '').split('.');
  const issuedAt = Number(at);
  const expected = Buffer.from(sign(issuedAt));
  const given = Buffer.from(String(sig || ''));
  const valid = Number.isSafeInteger(issuedAt) && given.length === expected.length && timingSafeEqual(given, expected);
  if (!valid || now - issuedAt > TOKEN_MAX_AGE || usedTokens.has(token)) {
    throw badRequest('La page a expiré. Merci de la recharger puis de réessayer.');
  }
  if (now - issuedAt < TOKEN_MIN_AGE) throw badRequest('Merci de réessayer dans quelques secondes.');
  usedTokens.set(token, issuedAt);
}

export function waitlistCount() {
  return db.prepare('SELECT COUNT(*) AS n FROM niki_waitlist').get().n;
}

export async function joinWaitlist(rawEmail, token) {
  const email = String(rawEmail || '').trim().toLowerCase();
  if (email.length > 254 || !EMAIL_RE.test(email)) throw badRequest('Cette adresse email ne semble pas valide. Pouvez-vous vérifier ?');
  checkToken(token);

  const { changes } = db.prepare('INSERT OR IGNORE INTO niki_waitlist (email) VALUES (?)').run(email);
  if (!changes) return { ok: true, already: true };

  const count = waitlistCount();
  // Les envois ne doivent pas faire échouer l'inscription.
  await Promise.allSettled([
    sendConfirmation(email).catch((e) => console.error('[niki] mail', e.message)),
    sendToHost(email, count).catch((e) => console.error('[niki] mail Marine', e.message)),
    pushToHost({
      title: 'Niki Coach : nouvelle inscription',
      body: `${email} veut être prévenue du lancement (${count} inscrite${count > 1 ? 's' : ''}).`,
      url: `${config.siteUrl}/niki/`,
    }),
  ]);
  return { ok: true, already: false };
}

const h = (s = '') => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

// Mail à Marine : « Répondre » écrit directement à la personne inscrite.
function sendToHost(email, count) {
  const when = new Date().toLocaleString('fr-FR', { timeZone: config.host.timeZone, dateStyle: 'long', timeStyle: 'short' });
  const total = `${count} inscrite${count > 1 ? 's' : ''} au total`;
  const html = layout(
    'Nouvelle inscription Niki Coach',
    `<p style="font-size:15px;line-height:1.6;margin:0 0 8px"><b style="color:#2f2a24">${h(email)}</b> veut être prévenue du lancement.</p>
<p style="font-size:14px;line-height:1.6;margin:0 0 16px;color:#6b6257">Le ${h(when)} (heure de Grèce) · ${total}</p>
<p style="font-size:14px;line-height:1.6;margin:0">Pour lui écrire, réponds simplement à ce mail.</p>`
  );
  const text = [`Nouvelle inscription Niki Coach : ${email}`, `Le ${when} (heure de Grèce) · ${total}`, '', 'Pour lui écrire, réponds simplement à ce mail.'].join('\n');
  return sendMail({
    to: { email: config.host.email, name: config.host.name },
    replyTo: { email },
    subject: `Niki Coach : nouvelle inscription de ${email}`,
    html,
    text,
    tags: ['niki-waitlist'],
  });
}

function sendConfirmation(email) {
  const html = layout(
    'Merci, vous êtes sur la liste !',
    `<p style="font-size:15px;line-height:1.6;margin:0 0 14px">Bonjour,</p>
<p style="font-size:15px;line-height:1.6;margin:0 0 14px">Merci pour votre inscription ! Vous faites partie des premières à attendre <b style="color:#2f2a24">Niki Coach</b>, l'appli pour accompagner votre SMOP (ex-SOPK) au naturel.</p>
<p style="font-size:15px;line-height:1.6;margin:0">Je vous écris dès que l'appli est disponible. D'ici là, n'hésitez pas à répondre à ce mail si vous avez une question.</p>`,
    { photo: true }
  );
  const text = [
    'Bonjour,',
    '',
    "Merci pour votre inscription ! Vous faites partie des premières à attendre Niki Coach, l'appli pour accompagner votre SMOP (ex-SOPK) au naturel.",
    "Je vous écris dès que l'appli est disponible. D'ici là, n'hésitez pas à répondre à ce mail si vous avez une question.",
    '',
    'À très vite,',
    'Marine',
  ].join('\n');
  return sendMail({
    to: { email },
    replyTo: { email: config.host.email, name: config.host.name },
    subject: 'Vous serez prévenue du lancement de Niki Coach',
    html,
    text,
    tags: ['niki-waitlist'],
  });
}
