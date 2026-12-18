// HTTPS servi directement par Node, et redirection HTTP -> HTTPS.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { lireConfig } from '../src/config.js';
import { ecouter } from '../src/ecoute.js';

let dossier, serveurs;

before(async () => {
  dossier = mkdtempSync(join(tmpdir(), 'webconfig-tls-'));
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1', '-subj', '/CN=localhost',
    '-keyout', join(dossier, 'cle.pem'), '-out', join(dossier, 'cert.pem')], { stdio: 'ignore' });
  const app = express();
  app.get('/', (req, res) => res.json({ secure: req.secure }));
  const config = { ...lireConfig({ HTTPS_CERT: join(dossier, 'cert.pem'), HTTPS_CLE: join(dossier, 'cle.pem') }), port: 0, portRedirection: 0 };
  serveurs = await ecouter(app, config);
});

after(() => {
  serveurs?.principal.close();
  serveurs?.redirection?.close();
  rmSync(dossier, { recursive: true, force: true });
});

function requete(module, options) {
  return new Promise((ok, echec) => {
    const req = module.get(options, (res) => {
      let corps = '';
      res.on('data', (d) => (corps += d));
      res.on('end', () => ok({ statut: res.statusCode, entetes: res.headers, corps }));
    });
    req.on('error', echec);
  });
}

test('HTTPS : la page est servie en TLS et Express la voit sécurisée', async () => {
  const { port } = serveurs.principal.address();
  const r = await requete(https, { host: '127.0.0.1', port, path: '/', rejectUnauthorized: false });
  assert.equal(r.statut, 200);
  assert.deepEqual(JSON.parse(r.corps), { secure: true });
});

test('TLS 1.1 est refusé', async () => {
  const { port } = serveurs.principal.address();
  await assert.rejects(requete(https, { host: '127.0.0.1', port, path: '/', rejectUnauthorized: false, maxVersion: 'TLSv1.1', minVersion: 'TLSv1' }));
});

test('HTTP renvoie vers HTTPS en gardant le chemin', async () => {
  const portHttps = serveurs.principal.address().port;
  const { port } = serveurs.redirection.address();
  const r = await requete(http, { host: '127.0.0.1', port, path: '/doc.html?x=1', headers: { Host: `172.20.220.10:${port}` } });
  assert.equal(r.statut, 301);
  assert.equal(r.entetes.location, `https://172.20.220.10:${portHttps}/doc.html?x=1`);
});

test('un en-tête Host bizarre ne se retrouve pas dans la redirection', async () => {
  const { port } = serveurs.redirection.address();
  const r = await requete(http, { host: '127.0.0.1', port, path: '/', headers: { Host: 'evil.com/x' } });
  assert.match(r.entetes.location, /^https:\/\/localhost:/);
});

test('certificat sans clé : configuration refusée', () => {
  assert.throws(() => lireConfig({ HTTPS_CERT: '/x.pem' }), /HTTPS_CLE/);
});
