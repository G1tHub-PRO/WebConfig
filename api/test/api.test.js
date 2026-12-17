// Tests de bout en bout : vraie API Express + vraie connexion SSH (ssh2)
// vers le faux switch du simulateur. Aucun matériel nécessaire.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { creerApp } from '../src/app.js';
import { lireConfig } from '../src/config.js';
import { executerSsh } from '../src/ssh/connexion.js';
import { avecFileAttente } from '../src/ssh/file-attente.js';
import { demarrerSimulateur } from '../simulateur/serveur-ssh.js';

const CLE = 'cle-de-test-0123456789';
let simulateur;
let serveurHttp;
let base;

before(async () => {
  simulateur = await demarrerSimulateur({ port: 0, utilisateur: 'api-admin', motDePasse: 'mdp-de-test' });
  const config = lireConfig({
    API_KEY: CLE,
    SSH_UTILISATEUR: 'api-admin',
    SSH_MOT_DE_PASSE: 'mdp-de-test',
    SSH_PORT: String(simulateur.port),
    SSH_DELAI_MS: '5000',
    FICHIER_SWITCHS: 'config/switchs.simulateur.json',
  });
  const executer = avecFileAttente((sw, commandes) => executerSsh(sw, commandes, config.ssh));
  serveurHttp = creerApp(config, executer).listen(0, '127.0.0.1');
  await new Promise((r) => serveurHttp.once('listening', r));
  base = `http://127.0.0.1:${serveurHttp.address().port}/api`;
});

after(() => {
  serveurHttp?.close();
  simulateur?.serveur.close();
});

/** Petite aide pour appeler l'API. */
async function appeler(methode, chemin, corps, cle = CLE) {
  const reponse = await fetch(base + chemin, {
    method: methode,
    headers: { 'Content-Type': 'application/json', ...(cle ? { 'X-API-Key': cle } : {}) },
    body: corps === undefined ? undefined : JSON.stringify(corps),
  });
  return { statut: reponse.status, json: await reponse.json() };
}

test('sans clé d\'API : 401 (sauf /api/sante)', async () => {
  assert.equal((await appeler('GET', '/switchs', undefined, null)).statut, 401);
  assert.equal((await appeler('GET', '/switchs', undefined, 'mauvaise-cle')).statut, 401);
  assert.equal((await appeler('GET', '/sante', undefined, null)).statut, 200);
});

test('liste des switchs et switch inconnu', async () => {
  const { statut, json } = await appeler('GET', '/switchs');
  assert.equal(statut, 200);
  assert.equal(json[0].nom, 'SW1');
  assert.equal((await appeler('GET', '/switchs/SW9/infos')).statut, 404);
});

test('voir les infos', async () => {
  const { statut, json } = await appeler('GET', '/switchs/SW1/infos');
  assert.equal(statut, 200);
  assert.equal(json.modele, 'WS-C2960+24TC-L');
  assert.ok(json.interfaces.some((i) => i.interface === 'Vlan99'));
  assert.ok(json.vlans.some((v) => v.id === 99 && v.nom === 'MGMT'));
});

test('créer un VLAN puis le retrouver dans la configuration', async () => {
  const creation = await appeler('POST', '/switchs/SW1/vlans', { id: 10, nom: 'ELEVES' });
  assert.equal(creation.statut, 201);
  assert.equal(simulateur.sw.vlans.get(10), 'ELEVES');
  const { json } = await appeler('GET', '/switchs/sw1/config');
  assert.match(json.config, /vlan 10\n name ELEVES/);
});

test('VLAN protégé ou invalide refusé avant tout envoi au switch', async () => {
  const avant = simulateur.sw.journal.length;
  assert.equal((await appeler('POST', '/switchs/SW1/vlans', { id: 99, nom: 'PIRATE' })).statut, 403);
  assert.equal((await appeler('POST', '/switchs/SW1/vlans', { id: 20, nom: 'A\nno vlan 99' })).statut, 400);
  assert.equal(simulateur.sw.journal.length, avant);
});

test('configurer une interface', async () => {
  const { statut, json } = await appeler('PATCH', '/switchs/SW1/interfaces', {
    interface: 'fa0/5', mode: 'access', vlan: 10, description: 'PC salle 12', active: true,
  });
  assert.equal(statut, 200);
  assert.equal(json.interface, 'Fa0/5');
  assert.equal(simulateur.sw.vlanDesPorts.get(5), 10);
  assert.equal(simulateur.sw.descriptions.get('Fa0/5'), 'PC salle 12');
});

test('retirer un port de son VLAN : il revient dans le VLAN 1 (le VLAN 99 reste interdit)', async () => {
  const { statut, json } = await appeler('PATCH', '/switchs/SW1/interfaces', { interface: 'Fa0/5', mode: 'access', vlan: 1 });
  assert.equal(statut, 200);
  assert.deepEqual(json.commandes, ['configure terminal', 'interface FastEthernet0/5', 'switchport mode access', 'no switchport access vlan', 'end']);
  assert.equal(simulateur.sw.vlanDesPorts.get(5), 1);
  assert.equal((await appeler('PATCH', '/switchs/SW1/interfaces', { interface: 'Fa0/5', mode: 'access', vlan: 99 })).statut, 403);
});

test('interface protégée (lien vers l\'API) refusée', async () => {
  const { statut } = await appeler('PATCH', '/switchs/SW1/interfaces', { interface: 'Fa0/24', active: false });
  assert.equal(statut, 403);
});

test('vitesse et utilisation des ports', async () => {
  const tous = await appeler('GET', '/switchs/SW1/ports');
  assert.equal(tous.statut, 200);
  assert.equal(tous.json.ports.length, 26);
  const un = await appeler('GET', '/switchs/SW1/ports?interface=Fa0/1');
  assert.equal(un.json.ports.length, 1);
  assert.equal(un.json.ports[0].vitesse, 'a-100');
  assert.equal(typeof un.json.ports[0].utilisationEntreePct, 'number');
  assert.equal((await appeler('GET', '/switchs/SW1/ports?interface=Fa0/99')).statut, 400);
});

test('sauvegarder', async () => {
  const { statut, json } = await appeler('POST', '/switchs/SW1/sauvegarder');
  assert.equal(statut, 200);
  assert.match(json.sortie, /\[OK\]/);
});

test('mauvais mot de passe SSH : 502 avec message clair', async () => {
  const config = lireConfig({
    API_KEY: CLE, SSH_UTILISATEUR: 'api-admin', SSH_MOT_DE_PASSE: 'faux', SSH_PORT: String(simulateur.port),
    FICHIER_SWITCHS: 'config/switchs.simulateur.json',
  });
  const app = creerApp(config, (sw, c) => executerSsh(sw, c, config.ssh)).listen(0, '127.0.0.1');
  await new Promise((r) => app.once('listening', r));
  const reponse = await fetch(`http://127.0.0.1:${app.address().port}/api/switchs/SW1/infos`, { headers: { 'X-API-Key': CLE } });
  app.close();
  assert.equal(reponse.status, 502);
  assert.match((await reponse.json()).erreur, /authentification/);
});

test('API_KEY vide : clé désactivée, routes accessibles sans en-tête', async () => {
  const config = lireConfig({
    API_KEY: '', SSH_UTILISATEUR: 'api-admin', SSH_MOT_DE_PASSE: 'mdp-de-test', SSH_PORT: String(simulateur.port),
    FICHIER_SWITCHS: 'config/switchs.simulateur.json',
  });
  assert.equal(config.cleApi, null);
  const app = creerApp(config, () => Promise.resolve([])).listen(0, '127.0.0.1');
  await new Promise((r) => app.once('listening', r));
  const reponse = await fetch(`http://127.0.0.1:${app.address().port}/api/switchs`);
  app.close();
  assert.equal(reponse.status, 200);
});

test('API_KEY trop courte : refusée au démarrage', () => {
  assert.throws(() => lireConfig({ API_KEY: 'court', SSH_UTILISATEUR: 'a', SSH_MOT_DE_PASSE: 'b' }), /trop courte/);
});
