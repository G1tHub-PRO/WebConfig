// Telnet : négociation, connexion, et ajout d'un switch en Telnet de bout en bout
// (vraie API + faux switch Telnet du simulateur).
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { creerDecodeurTelnet } from '../src/telnet/connexion.js';
import { creerApp } from '../src/app.js';
import { lireConfig } from '../src/config.js';
import { executerCommandes } from '../src/session.js';
import { avecFileAttente } from '../src/ssh/file-attente.js';
import { validerAjoutSwitch } from '../src/validation.js';
import { demarrerSimulateurTelnet } from '../simulateur/serveur-telnet.js';

test('négociation Telnet : on accepte l’écho du switch, on refuse le reste', () => {
  const decoder = creerDecodeurTelnet();
  // WILL ECHO, WILL SGA, DO TTYPE, sous-négociation, texte, IAC IAC (255 littéral)
  const { texte, reponse } = decoder(Buffer.from([255, 251, 1, 255, 251, 3, 255, 253, 24, 255, 250, 24, 1, 255, 240, 0x41, 0x42, 255, 255]));
  assert.equal(texte, 'AB\xff');
  assert.deepEqual([...reponse], [255, 253, 1, 255, 253, 3, 255, 252, 24]);
  // Séquence coupée entre deux paquets
  const d2 = creerDecodeurTelnet();
  assert.equal(d2(Buffer.from([0x53, 255])).texte, 'S');
  const suite = d2(Buffer.from([251, 1, 0x57]));
  assert.equal(suite.texte, 'W');
  assert.deepEqual([...suite.reponse], [255, 253, 1]);
});

test('protocole de l’ajout : ssh par défaut, telnet accepté, le reste refusé', () => {
  const base = { nom: 'SW5', ip: '172.20.220.15', utilisateur: 'admin', motDePasse: 'x' };
  assert.equal(validerAjoutSwitch(base).protocole, 'ssh');
  assert.equal(validerAjoutSwitch({ ...base, protocole: 'telnet' }).protocole, 'telnet');
  assert.throws(() => validerAjoutSwitch({ ...base, protocole: 'rsh' }), { name: 'ErreurValidation' });
});

let simulateur, serveurHttp, base, dossier, fichierAjoutes;

before(async () => {
  simulateur = await demarrerSimulateurTelnet({ port: 0, hote: '127.0.0.3', utilisateur: 'telnet-admin', motDePasse: 'mdp-telnet', nom: 'SW7' });
  dossier = await mkdtemp(join(tmpdir(), 'webconfig-telnet-'));
  fichierAjoutes = join(dossier, 'data', 'switchs-ajoutes.json');
  const config = lireConfig({
    SSH_UTILISATEUR: 'api-admin',
    SSH_MOT_DE_PASSE: 'inutile',
    TELNET_PORT: String(simulateur.port),
    SSH_DELAI_MS: '5000',
    FICHIER_SWITCHS: 'config/switchs.simulateur.json',
    FICHIER_SWITCHS_AJOUTES: fichierAjoutes,
    FICHIER_SWITCHS_RETIRES: join(dossier, 'data', 'switchs-retires.json'),
  });
  const executer = avecFileAttente((sw, commandes) => executerCommandes(sw, commandes, config.ssh));
  serveurHttp = creerApp(config, executer).listen(0, '127.0.0.1');
  await new Promise((r) => serveurHttp.once('listening', r));
  base = `http://127.0.0.1:${serveurHttp.address().port}/api`;
});

after(async () => {
  serveurHttp?.close();
  simulateur?.serveur.close();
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

test('ajouter un switch en Telnet puis le gérer comme les autres', async () => {
  const corps = { nom: 'SW7', ip: '127.0.0.3', utilisateur: 'telnet-admin', motDePasse: 'mdp-telnet', protocole: 'telnet' };
  // Mauvais mot de passe : refusé, rien n'est enregistré
  const refus = await appeler('POST', '/switchs', { ...corps, motDePasse: 'faux' });
  assert.equal(refus.statut, 502, JSON.stringify(refus.json));
  assert.match(refus.json.erreur, /Telnet refusée/);

  let { statut, json } = await appeler('POST', '/switchs', corps);
  assert.equal(statut, 201, JSON.stringify(json));
  assert.equal(json.protocole, 'telnet');
  assert.equal(json.modele, 'WS-C2960+24TC-L');
  const fichier = JSON.parse(await readFile(fichierAjoutes, 'utf8'));
  assert.equal(fichier[0].protocole, 'telnet');

  ({ json } = await appeler('GET', '/switchs'));
  assert.equal(json.find((s) => s.nom === 'SW7').protocole, 'telnet');

  ({ statut, json } = await appeler('GET', '/switchs/SW7/ports'));
  assert.equal(statut, 200);
  assert.equal(json.ports.length, 26);
  ({ statut } = await appeler('POST', '/switchs/SW7/vlans', { id: 70, nom: 'PAR_TELNET' }));
  assert.equal(statut, 201);
  assert.equal(simulateur.sw.vlans.get(70), 'PAR_TELNET');
});
