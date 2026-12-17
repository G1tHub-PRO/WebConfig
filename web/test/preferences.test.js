// Tests des préférences partagées (couleurs des VLAN).
//   npm test

import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { creerApp } from '../src/app.js';
import { lireConfig } from '../src/config.js';

describe('préférences : couleurs des VLAN', () => {
  let dossier, fichier, serveur, url;

  before(async () => {
    dossier = await mkdtemp(join(tmpdir(), 'webconfig-'));
    fichier = join(dossier, 'sous-dossier', 'preferences.json');
    const config = { ...lireConfig({}), fichierPreferences: fichier };
    await new Promise((ok) => {
      serveur = creerApp(config, async () => { throw new Error('API non utilisée'); }).listen(0, '127.0.0.1', ok);
    });
    url = `http://127.0.0.1:${serveur.address().port}/preferences/couleurs-vlan`;
  });
  after(async () => {
    serveur.close();
    await rm(dossier, { recursive: true, force: true });
  });

  const envoyer = (corps) => fetch(url, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(corps) });

  it('renvoie {} tant que rien n\'est enregistré', async () => {
    const r = await fetch(url);
    assert.equal(r.status, 200);
    assert.deepEqual(await r.json(), {});
  });

  it('enregistre une couleur (en minuscules) et la relit', async () => {
    const r = await envoyer({ 10: '#3FA7D6' });
    assert.equal(r.status, 200);
    assert.deepEqual(await r.json(), { 10: '#3fa7d6' });
    assert.deepEqual(await (await fetch(url)).json(), { 10: '#3fa7d6' });
    const surDisque = JSON.parse(await readFile(fichier, 'utf8'));
    assert.equal(surDisque.couleursVlan['10'], '#3fa7d6');
  });

  it('null remet la couleur par défaut', async () => {
    await envoyer({ 20: '#112233' });
    const r = await envoyer({ 10: null });
    assert.deepEqual(await r.json(), { 20: '#112233' });
  });

  it('refuse un VLAN ou une couleur invalide', async () => {
    for (const corps of [{ 0: '#112233' }, { 4095: '#112233' }, { abc: '#112233' }, { 10: 'rouge' }, { 10: '#12345' }, {}, [1]]) {
      const r = await envoyer(corps);
      assert.equal(r.status, 400, JSON.stringify(corps));
    }
  });
});
