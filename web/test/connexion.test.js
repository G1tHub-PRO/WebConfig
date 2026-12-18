// Tests de la connexion, des rôles et des protections du serveur web.
//   npm test

import assert from 'node:assert/strict';
import { readFile, stat } from 'node:fs/promises';
import { after, before, describe, it } from 'node:test';
import { lireConfig } from '../src/config.js';
import { ADMIN, demarrer, UTILISATEUR } from './aide.js';

describe('connexion et rôles', () => {
  const appels = [];
  const fauxFetch = async (url, options) => {
    appels.push({ url, ...options });
    return new Response(JSON.stringify({ statut: 'ok' }), { status: 200 });
  };
  let web;
  before(async () => {
    web = await demarrer(lireConfig({ API_URL: 'http://api.test:3000' }), fauxFetch);
  });
  after(() => web.fermer());

  it('sans session : la baie et la doc renvoient vers la page de connexion', async () => {
    for (const page of ['/', '/index.html', '/doc.html']) {
      const r = await fetch(`${web.url}${page}`, { redirect: 'manual' });
      assert.equal(r.status, 303, page);
      assert.match(r.headers.get('location'), /^connexion\.html/);
    }
    const r = await fetch(`${web.url}/connexion.html`);
    assert.equal(r.status, 200);
  });

  it("sans session : l'API répond 401 sans être appelée (sauf /api/sante)", async () => {
    const avant = appels.length;
    for (const [methode, chemin] of [['GET', '/api/switchs'], ['PATCH', '/api/switchs/SW1/interfaces'], ['GET', '/preferences/couleurs-vlan'], ['GET', '/comptes']]) {
      const r = await fetch(`${web.url}${chemin}`, { method: methode });
      assert.equal(r.status, 401, `${methode} ${chemin}`);
    }
    assert.equal(appels.length, avant);
    assert.equal((await fetch(`${web.url}/api/sante`)).status, 200);
  });

  it('refuse un mauvais mot de passe, accepte le bon avec un cookie HttpOnly SameSite=Strict', async () => {
    const mauvais = await web.connecter({ nom: ADMIN.nom, motDePasse: 'pas-le-bon-mdp' });
    assert.equal(mauvais.reponse.status, 401);
    assert.equal(mauvais.cookie, null);
    const inconnu = await web.connecter({ nom: 'personne', motDePasse: 'pas-le-bon-mdp' });
    assert.equal(inconnu.reponse.status, 401);
    const bon = await web.connecter(ADMIN);
    assert.equal(bon.reponse.status, 200);
    const cookie = bon.reponse.headers.get('set-cookie');
    assert.match(cookie, /HttpOnly/);
    assert.match(cookie, /SameSite=Strict/);
    assert.deepEqual(await bon.reponse.json(), { nom: ADMIN.nom, role: 'admin' });
  });

  it("bloque l'identifiant après 5 essais ratés", async () => {
    const cible = { nom: UTILISATEUR.nom, motDePasse: 'mauvais-mot-de-passe' };
    for (let i = 0; i < 5; i++) await web.connecter(cible);
    const r = await web.connecter(UTILISATEUR); // même le bon mot de passe attend
    assert.equal(r.reponse.status, 429);
  });

  it("utilisateur : voit et règle les ports, write memory, mais pas le reste", async () => {
    const permis = [['GET', '/api/switchs'], ['GET', '/api/switchs/SW1/ports'], ['GET', '/api/switchs/SW1/infos'],
      ['PATCH', '/api/switchs/SW1/interfaces'], ['POST', '/api/switchs/SW1/sauvegarder']];
    for (const [methode, chemin] of permis) {
      const corps = methode === 'PATCH' ? JSON.stringify({ interface: 'Fa0/5', vlan: 10 }) : undefined;
      const r = await web.utilisateur(`${web.url}${chemin}`, { method: methode, body: corps, headers: corps ? { 'Content-Type': 'application/json' } : {} });
      assert.equal(r.status, 200, `${methode} ${chemin}`);
    }
    const avant = appels.length;
    const interdits = [['GET', '/api/switchs/SW1/config'], ['POST', '/api/switchs/SW1/commandes'], ['POST', '/api/switchs/SW1/config'],
      ['PATCH', '/api/switchs/SW1/systeme'], ['POST', '/api/switchs/SW1/vlans'], ['DELETE', '/api/switchs/SW1/vlans/10'],
      ['POST', '/api/switchs'], ['DELETE', '/api/switchs/SW1'], ['GET', '/api/switchs/SW1/ponts'], ['GET', '/comptes'], ['POST', '/comptes']];
    for (const [methode, chemin] of interdits) {
      const r = await web.utilisateur(`${web.url}${chemin}`, { method: methode, headers: { 'Content-Type': 'application/json' }, body: methode === 'GET' || methode === 'DELETE' ? undefined : '{}' });
      assert.equal(r.status, 403, `${methode} ${chemin}`);
    }
    assert.equal(appels.length, avant, "l'API ne doit pas être appelée");
  });

  it('admin : gère les comptes (les mots de passe ne sont jamais renvoyés ni stockés en clair)', async () => {
    const json = { 'Content-Type': 'application/json' };
    let r = await web.admin(`${web.url}/comptes`, { method: 'POST', headers: json, body: JSON.stringify({ nom: 'eleve1', motDePasse: 'un-mot-de-passe-long', role: 'utilisateur' }) });
    assert.equal(r.status, 201);
    r = await web.admin(`${web.url}/comptes`, { method: 'POST', headers: json, body: JSON.stringify({ nom: 'eleve2', motDePasse: 'court' }) });
    assert.equal(r.status, 400, 'mot de passe trop court');
    const liste = await (await web.admin(`${web.url}/comptes`)).json();
    assert.ok(liste.some((c) => c.nom === 'eleve1' && c.role === 'utilisateur'));
    assert.ok(liste.every((c) => !('hash' in c)));
    const fichier = await readFile(web.config.fichierComptes, 'utf8');
    assert.ok(!fichier.includes('un-mot-de-passe-long'));
    assert.match(fichier, /scrypt\$/);
    assert.equal((await stat(web.config.fichierComptes)).mode & 0o777, 0o600);
    // son propre compte et le dernier admin ne se suppriment pas
    r = await web.admin(`${web.url}/comptes/${ADMIN.nom}`, { method: 'DELETE' });
    assert.equal(r.status, 409);
    r = await web.admin(`${web.url}/comptes/eleve1`, { method: 'DELETE' });
    assert.equal(r.status, 204);
  });

  it("refuse les requêtes venant d'un autre site et les corps qui ne sont pas du JSON", async () => {
    let r = await web.admin(`${web.url}/api/switchs/SW1/sauvegarder`, { method: 'POST', headers: { Origin: 'http://site-pirate.example' } });
    assert.equal(r.status, 403);
    r = await web.admin(`${web.url}/api/switchs/SW1/sauvegarder`, { method: 'POST', headers: { 'Sec-Fetch-Site': 'cross-site' } });
    assert.equal(r.status, 403);
    r = await web.admin(`${web.url}/api/switchs/SW1/interfaces`, { method: 'PATCH', headers: { 'Content-Type': 'text/plain' }, body: '{"interface":"Fa0/5"}' });
    assert.equal(r.status, 415);
    r = await web.admin(`${web.url}/api/switchs/SW1/sauvegarder`, { method: 'POST', headers: { Origin: web.url } });
    assert.equal(r.status, 200, 'même site : accepté');
  });

  it("changer son mot de passe demande l'ancien et déconnecte les autres sessions", async () => {
    const c = await web.connecter(ADMIN);
    const autreAppareil = web.avecCookie(c.cookie);
    const json = { 'Content-Type': 'application/json' };
    let r = await web.admin(`${web.url}/session/mot-de-passe`, { method: 'PUT', headers: json, body: JSON.stringify({ ancien: 'faux-ancien-mdp', nouveau: 'nouveau-mot-de-passe' }) });
    assert.equal(r.status, 403);
    r = await web.admin(`${web.url}/session/mot-de-passe`, { method: 'PUT', headers: json, body: JSON.stringify({ ancien: ADMIN.motDePasse, nouveau: 'nouveau-mot-de-passe' }) });
    assert.equal(r.status, 204);
    assert.equal((await autreAppareil(`${web.url}/session`)).status, 401);
    assert.equal((await web.admin(`${web.url}/session`)).status, 200);
  });

  it('se déconnecter invalide la session', async () => {
    const c = await web.connecter(UTILISATEUR).catch(() => null);
    // l'utilisateur a été bloqué plus haut : on teste avec la session déjà ouverte
    assert.ok(c);
    const r = await web.utilisateur(`${web.url}/session`, { method: 'DELETE' });
    assert.equal(r.status, 204);
    assert.equal((await web.utilisateur(`${web.url}/session`)).status, 401);
  });

  it('ajoute les en-têtes de sécurité et ne met pas les réponses en cache', async () => {
    const r = await web.admin(`${web.url}/api/switchs`);
    assert.equal(r.headers.get('cache-control'), 'no-store');
    assert.equal(r.headers.get('x-frame-options'), 'DENY');
    assert.match(r.headers.get('content-security-policy'), /frame-ancestors 'none'/);
  });
});
