// Tests des préférences partagées (couleurs des VLAN).
//   npm test

import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { lireConfig } from '../src/config.js';
import { demarrer } from './aide.js';

describe('préférences : couleurs des VLAN', () => {
  let dossier, fichier, web, url;

  before(async () => {
    dossier = await mkdtemp(join(tmpdir(), 'webconfig-'));
    fichier = join(dossier, 'sous-dossier', 'preferences.json');
    const config = { ...lireConfig({}), fichierPreferences: fichier };
    web = await demarrer(config, async () => { throw new Error('API non utilisée'); });
    url = `${web.url}/preferences/couleurs-vlan`;
  });
  after(async () => {
    await web.fermer();
    await rm(dossier, { recursive: true, force: true });
  });

  const envoyer = (corps) => web.f(url, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(corps) });

  it('renvoie {} tant que rien n\'est enregistré', async () => {
    const r = await web.f(url);
    assert.equal(r.status, 200);
    assert.deepEqual(await r.json(), {});
  });

  it('enregistre une couleur (en minuscules) et la relit', async () => {
    const r = await envoyer({ 10: '#3FA7D6' });
    assert.equal(r.status, 200);
    assert.deepEqual(await r.json(), { 10: '#3fa7d6' });
    assert.deepEqual(await (await web.f(url)).json(), { 10: '#3fa7d6' });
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
