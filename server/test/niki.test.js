// Liste d'attente Niki Coach : enregistrement, mail à la personne, mail et notif à Marine.
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { sent, resetSent, mailTo, startServer } from './helpers.js';
import { issueToken } from '../src/niki.js';

// Jeton comme celui que la page demande au chargement, émis il y a 10 s.
const token = () => issueToken(Date.now() - 10000);

const MARINE = 'marine@example.com';
let srv;
let api;
before(async () => {
  srv = await startServer();
  api = srv.api;
});
after(() => srv.close());
beforeEach(resetSent);

test('inscription : mail de confirmation, mail à Marine (répondre = la personne) et notif', async () => {
  const r = await api('POST', '/api/niki/inscription', { email: ' Lea@Example.com ', token: token() });
  assert.equal(r.status, 201);
  assert.equal(r.body.already, false);

  const [conf] = mailTo('lea@example.com');
  assert.ok(conf, 'mail de confirmation');
  assert.equal(conf.replyTo, MARINE);
  assert.ok(conf.text.includes('Niki Coach'));

  const [host] = mailTo(MARINE);
  assert.ok(host, 'mail à Marine');
  assert.equal(host.replyTo, 'lea@example.com');
  assert.match(host.subject, /lea@example\.com/);
  assert.ok(host.text.includes('lea@example.com'));
  assert.deepEqual(host.headers['X-TM-TAGS'], ['niki-waitlist']);

  assert.equal(sent.pushes.length, 1);
});

test('inscription en double : rien de renvoyé', async () => {
  await api('POST', '/api/niki/inscription', { email: 'double@example.com', token: token() });
  resetSent();
  const r = await api('POST', '/api/niki/inscription', { email: 'DOUBLE@example.com', token: token() });
  assert.equal(r.status, 200);
  assert.equal(r.body.already, true);
  assert.equal(sent.mails.length, 0);
  assert.equal(sent.pushes.length, 0);
});

test('email invalide ou robot : refusé', async () => {
  assert.equal((await api('POST', '/api/niki/inscription', { email: 'pasbon', token: token() })).status, 400);
  assert.equal((await api('POST', '/api/niki/inscription', { email: 'a@b.fr', website: 'x', token: token() })).status, 400);
  assert.equal(sent.mails.length, 0);
});

test('robot sans jeton, jeton faux, trop rapide, expiré ou réutilisé : refusé', async () => {
  const post = (t) => api('POST', '/api/niki/inscription', { email: 'robot@example.com', token: t });
  assert.equal((await post(undefined)).status, 400);
  assert.equal((await post(`${Date.now() - 10000}.faux`)).status, 400);
  assert.equal((await post(issueToken())).status, 400, 'envoyé moins de 3 s après le chargement');
  assert.equal((await post(issueToken(Date.now() - 25 * 3600000))).status, 400, 'jeton de plus de 24 h');
  assert.equal(sent.mails.length, 0);

  const t = token();
  assert.equal((await post(t)).status, 201);
  assert.equal((await api('POST', '/api/niki/inscription', { email: 'autre@example.com', token: t })).status, 400);
});

test('GET /api/niki/jeton : un jeton utilisable après 3 s', async () => {
  const r = await api('GET', '/api/niki/jeton');
  assert.equal(r.status, 200);
  assert.match(r.body.token, /^\d+\.[\w-]+$/);
});
