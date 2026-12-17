// Tests de bout en bout des routes v2 : vraie API + vraie connexion SSH
// vers le faux switch du simulateur.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { creerApp } from '../src/app.js';
import { lireConfig } from '../src/config.js';
import { executerSsh } from '../src/ssh/connexion.js';
import { avecFileAttente } from '../src/ssh/file-attente.js';
import { demarrerSimulateur } from '../simulateur/serveur-ssh.js';

let simulateur, simulateur2, serveurHttp, base, dossier, fichierAjoutes;

before(async () => {
  simulateur = await demarrerSimulateur({ port: 0, utilisateur: 'api-admin', motDePasse: 'mdp-de-test' });
  // 2e faux switch (pour l'ajout depuis le web), même port, autre adresse locale
  simulateur2 = await demarrerSimulateur({ port: simulateur.port, hote: '127.0.0.2', utilisateur: 'api-admin', motDePasse: 'mdp-de-test', nom: 'SW3' });
  dossier = await mkdtemp(join(tmpdir(), 'webconfig-api-'));
  fichierAjoutes = join(dossier, 'data', 'switchs-ajoutes.json');
  const config = lireConfig({
    SSH_UTILISATEUR: 'api-admin',
    SSH_MOT_DE_PASSE: 'mdp-de-test',
    SSH_PORT: String(simulateur.port),
    SSH_DELAI_MS: '5000',
    FICHIER_SWITCHS: 'config/switchs.simulateur.json',
    FICHIER_SWITCHS_AJOUTES: fichierAjoutes,
    FICHIER_SWITCHS_RETIRES: join(dossier, 'data', 'switchs-retires.json'),
  });
  const executer = avecFileAttente((sw, commandes) => executerSsh(sw, commandes, config.ssh));
  serveurHttp = creerApp(config, executer).listen(0, '127.0.0.1');
  await new Promise((r) => serveurHttp.once('listening', r));
  base = `http://127.0.0.1:${serveurHttp.address().port}/api`;
});

after(async () => {
  serveurHttp?.close();
  simulateur?.serveur.close();
  simulateur2?.serveur.close();
  await rm(dossier, { recursive: true, force: true });
});

async function appeler(methode, chemin, corps) {
  const reponse = await fetch(base + chemin, {
    method: methode,
    headers: { 'Content-Type': 'application/json' },
    body: corps === undefined ? undefined : JSON.stringify(corps),
  });
  return { statut: reponse.status, json: await reponse.json() };
}

test('protections exposées pour griser l\'interface', async () => {
  const { json } = await appeler('GET', '/protections');
  assert.deepEqual(json, { interfaces: ['Fa0/24', 'Gi0/1'], vlans: [1, 99], vlanGestion: 99 });
});

test('supprimer un VLAN (et refuser les protégés et réservés)', async () => {
  await appeler('POST', '/switchs/SW1/vlans', { id: 42, nom: 'A_SUPPRIMER' });
  const { statut, json } = await appeler('DELETE', '/switchs/SW1/vlans/42');
  assert.equal(statut, 200, JSON.stringify(json));
  assert.ok(!simulateur.sw.vlans.has(42));
  assert.equal((await appeler('DELETE', '/switchs/SW1/vlans/99')).statut, 403);
  assert.equal((await appeler('DELETE', '/switchs/SW1/vlans/1002')).statut, 400);
  assert.equal((await appeler('DELETE', '/switchs/SW1/vlans/abc')).statut, 400);
});

test('console : commandes envoyées et sorties renvoyées', async () => {
  const { statut, json } = await appeler('POST', '/switchs/SW1/commandes', { commandes: 'show vlan brief\nconfigure terminal\nvlan 77\nname CONSOLE' });
  assert.equal(statut, 200, JSON.stringify(json));
  assert.match(json.resultats[0].sortie, /MGMT/);
  assert.equal(json.resultats.at(-1).commande, 'end'); // ajouté par le filtre
  assert.equal(simulateur.sw.vlans.get(77), 'CONSOLE');
});

test('console : commande bloquée = rien envoyé', async () => {
  const avant = simulateur.sw.journal.length;
  const { statut, json } = await appeler('POST', '/switchs/SW1/commandes', { commandes: ['show vlan brief', 'reload'] });
  assert.equal(statut, 403);
  assert.match(json.erreur, /Ligne 2/);
  assert.equal(simulateur.sw.journal.length, avant);
});

test('édition de la running-config : aperçu puis envoi des seules lignes changées', async () => {
  const { json: lue } = await appeler('GET', '/switchs/SW1/config');
  const nouvelle = lue.config.replace('interface FastEthernet0/7\n', 'interface FastEthernet0/7\n description EDITEE\n');
  const apercu = await appeler('POST', '/switchs/SW1/config/apercu', { ancienne: lue.config, nouvelle });
  assert.deepEqual(apercu.json.lignes, ['interface FastEthernet0/7', 'description EDITEE', 'exit']);
  const envoi = await appeler('POST', '/switchs/SW1/config', { ancienne: lue.config, nouvelle });
  assert.equal(envoi.statut, 200, JSON.stringify(envoi.json));
  assert.equal(simulateur.sw.descriptions.get('Fa0/7'), 'EDITEE');
  // Même envoi avec l'ancienne lecture : la config a changé entre-temps -> 409
  const nouvelle2 = lue.config.replace('interface FastEthernet0/8\n', 'interface FastEthernet0/8\n description X\n');
  assert.equal((await appeler('POST', '/switchs/SW1/config', { ancienne: lue.config, nouvelle: nouvelle2 })).statut, 409);
});

test('édition de la running-config : port protégé refusé', async () => {
  const { json: lue } = await appeler('GET', '/switchs/SW1/config');
  const nouvelle = lue.config.replace('interface FastEthernet0/24\n', 'interface FastEthernet0/24\n shutdown\n');
  const { statut } = await appeler('POST', '/switchs/SW1/config/apercu', { ancienne: lue.config, nouvelle });
  assert.equal(statut, 403);
});

test('réglages : passerelle et bannière, puis hostname', async () => {
  const { statut, json } = await appeler('PATCH', '/switchs/SW1/systeme', { passerelle: '172.20.1.254', banniere: 'Acces reserve' });
  assert.equal(statut, 200, JSON.stringify(json));
  assert.equal(simulateur.sw.passerelle, '172.20.1.254');
  assert.equal(simulateur.sw.banniere, 'Acces reserve');
  assert.equal((await appeler('PATCH', '/switchs/SW1/systeme', { banniere: 'avec # dedans' })).statut, 400);
  assert.equal((await appeler('PATCH', '/switchs/SW1/systeme', { hostname: 'SW-TEST' })).statut, 200);
  assert.equal(simulateur.sw.nom, 'SW-TEST');
  // le prompt a changé : les commandes suivantes marchent quand même
  assert.equal((await appeler('PATCH', '/switchs/SW1/systeme', { hostname: 'SW1' })).statut, 200);
});

test('ajouter un switch : connexion vérifiée, identifiants gardés hors dépôt', async () => {
  // même IP qu'un switch existant : refusé
  assert.equal((await appeler('POST', '/switchs', { nom: 'SW3', ip: '127.0.0.1', utilisateur: 'a', motDePasse: 'b' })).statut, 400);
  // mauvais mot de passe : refusé, rien d'enregistré
  const refus = await appeler('POST', '/switchs', { nom: 'SW3', ip: '127.0.0.2', utilisateur: 'api-admin', motDePasse: 'faux' });
  assert.equal(refus.statut, 502);
  assert.equal((await appeler('GET', '/switchs')).json.length, 1);

  // l'IP 127.0.0.1 est déjà prise par SW1 : on teste avec une autre adresse locale
  const { statut, json } = await appeler('POST', '/switchs', {
    nom: 'SW3', ip: '127.0.0.2', utilisateur: 'api-admin', motDePasse: 'mdp-de-test', description: 'Salle 12',
  });
  assert.equal(statut, 201, JSON.stringify(json));
  assert.equal(json.modele, 'WS-C2960+24TC-L');
  assert.equal(json.motDePasse, undefined);

  const liste = (await appeler('GET', '/switchs')).json;
  assert.deepEqual(liste.map((s) => [s.nom, s.ajoute]), [['SW1', false], ['SW3', true]]);
  assert.ok(!JSON.stringify(liste).includes('mdp-de-test'));

  // fichier : droits 600
  const droits = (await stat(fichierAjoutes)).mode & 0o777;
  assert.equal(droits, 0o600);
  assert.equal(JSON.parse(await readFile(fichierAjoutes, 'utf8'))[0].nom, 'SW3');

  // le switch ajouté répond avec SES identifiants
  assert.equal((await appeler('GET', '/switchs/SW3/infos')).statut, 200);
  // doublons refusés
  assert.equal((await appeler('POST', '/switchs', { nom: 'sw3', ip: '127.0.0.3', utilisateur: 'a', motDePasse: 'b' })).statut, 400);

  // retirer un switch ajouté : ses identifiants sont effacés
  assert.equal((await appeler('DELETE', '/switchs/SW3')).statut, 200);
  assert.deepEqual(JSON.parse(await readFile(fichierAjoutes, 'utf8')), []);
});

test('débits en temps réel : flux SSE calculé sur les compteurs d\'octets', async () => {
  // Serveur dédié avec une surveillance rapide (période 1 s)
  const { creerSurveillanceDebits } = await import('../src/debits.js');
  const { ouvrirSessionSsh } = await import('../src/ssh/connexion.js');
  const config = lireConfig({
    SSH_UTILISATEUR: 'api-admin', SSH_MOT_DE_PASSE: 'mdp-de-test', SSH_PORT: String(simulateur.port),
    SSH_DELAI_MS: '5000', FICHIER_SWITCHS: 'config/switchs.simulateur.json', FICHIER_SWITCHS_AJOUTES: fichierAjoutes,
  });
  const surveillance = creerSurveillanceDebits({ ouvrirSession: (sw) => ouvrirSessionSsh(sw, config.ssh), periodeMs: 1000, delaiFermetureMs: 0 });
  const serveur = creerApp(config, async () => [], surveillance).listen(0, '127.0.0.1');
  await new Promise((r) => serveur.once('listening', r));
  const controle = new AbortController();
  try {
    const reponse = await fetch(`http://127.0.0.1:${serveur.address().port}/api/switchs/SW1/debits`, { signal: controle.signal });
    assert.equal(reponse.headers.get('content-type'), 'text/event-stream; charset=utf-8');
    const lecteur = reponse.body.pipeThrough(new TextDecoderStream()).getReader();
    let texte = '';
    while (!texte.includes('event: debits')) texte += (await lecteur.read()).value;
    const donnees = JSON.parse(/event: debits\ndata: (.+)\n/.exec(texte)[1]);
    // Fa0/1 est relié dans le simulateur (~1 Mb/s en entrée), Fa0/2 non
    assert.ok(donnees.ports['Fa0/1'].entreeBps > 100_000, JSON.stringify(donnees.ports['Fa0/1']));
    assert.equal(donnees.ports['Fa0/2'].entreeBps, 0);
  } finally {
    controle.abort();
    surveillance.toutArreter();
    serveur.close();
  }
});

test('retirer un switch de switchs.json : noté à part, switchs.json intact, toujours absent au redémarrage', async () => {
  const fichierRetires = join(dossier, 'data', 'switchs-retires.json');
  const avant = await readFile(new URL('../config/switchs.simulateur.json', import.meta.url), 'utf8');
  const { statut } = await appeler('DELETE', '/switchs/SW1');
  assert.equal(statut, 200);
  assert.deepEqual((await appeler('GET', '/switchs')).json, []);
  assert.equal((await appeler('GET', '/switchs/SW1/infos')).statut, 404);
  assert.deepEqual(JSON.parse(await readFile(fichierRetires, 'utf8')), ['sw1']);
  assert.equal(await readFile(new URL('../config/switchs.simulateur.json', import.meta.url), 'utf8'), avant);
  // redémarrage : SW1 reste retiré
  const config = lireConfig({
    SSH_UTILISATEUR: 'a', SSH_MOT_DE_PASSE: 'b', FICHIER_SWITCHS: 'config/switchs.simulateur.json',
    FICHIER_SWITCHS_AJOUTES: fichierAjoutes, FICHIER_SWITCHS_RETIRES: fichierRetires,
  });
  assert.equal(config.switchs.length, 0);
});
