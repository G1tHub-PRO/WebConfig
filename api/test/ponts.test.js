// Boucles : lecture des sorties IOS, diagnostic, puis les routes de bout en
// bout avec le faux switch (un switch normal sur Fa0/7, deux câbles vers le
// même switch sur Fa0/13 et Fa0/15).
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { analyserErrDisabled, analyserShowIntStatus, analyserSpanningTreeDetail } from '../src/cisco/analyse.js';
import { diagnostiquerBoucles } from '../src/cisco/ponts.js';
import { creerApp } from '../src/app.js';
import { lireConfig } from '../src/config.js';
import { executerSsh } from '../src/ssh/connexion.js';
import { avecFileAttente } from '../src/ssh/file-attente.js';
import { demarrerSimulateur } from '../simulateur/serveur-ssh.js';
import { FauxSwitch } from '../simulateur/faux-switch.js';

const STP_REEL = ` VLAN0010 is executing the rstp compatible Spanning Tree protocol
  Bridge Identifier has priority 32768, sysid 10, address 0019.e8a1.2b00
  Configured hello time 2, max age 20, forward delay 15, transmit hold-count 6
  Current root has priority 4106, address 00aa.bb01.0700
  Root port is 3 (FastEthernet0/3), cost of root path is 19
  Topology change flag not set, detected flag not set
  Number of topology changes 4 last change occurred 1d02h ago
          from FastEthernet0/3

 Port 3 (FastEthernet0/3) of VLAN0010 is root forwarding
   Designated bridge has priority 4106, address 00aa.bb01.0700
   The port is in the portfast mode
   BPDU: sent 5, received 9021

 Port 5 (FastEthernet0/5) of VLAN0010 is broken  (Root Inconsistent)
   Designated bridge has priority 32778, address 0019.e8a1.2b00
   Root guard is enabled on the port
   BPDU: sent 100, received 12

 Port 6 (FastEthernet0/6) of VLAN0010 is alternate blocking
   Bpdu guard is enabled
   BPDU: sent 1, received 300
`;

test('show spanning-tree detail : racine, rôles, BPDU reçus', () => {
  const { vlans, ports } = analyserSpanningTreeDetail(STP_REEL);
  assert.equal(vlans.length, 1);
  assert.deepEqual(vlans[0].racine, { estRacine: false, priorite: 4106, adresse: '00aa.bb01.0700', portRacine: 'Fa0/3' });
  assert.deepEqual(vlans[0].pont, { priorite: 32778, adresse: '0019.e8a1.2b00' });
  assert.deepEqual(vlans[0].changements, { nombre: 4, ilYaSecondes: 93600, depuisPort: 'Fa0/3' });
  assert.equal(vlans[0].protocole, 'rstp');
  const [f3, f5, f6] = ports;
  assert.equal(f3.role, 'root');
  assert.equal(f3.bpduRecus, 9021);
  assert.equal(f3.portfast, true);
  assert.equal(f5.role, 'casse');
  assert.equal(f5.raison, 'Root Inconsistent');
  assert.equal(f5.rootguard, true);
  assert.equal(f6.role, 'alternate');
  assert.equal(f6.etat, 'blocking');
  assert.equal(f6.bpduguard, true);
});

test('err-disabled', () => {
  const err = analyserErrDisabled('Port      Name               Status       Reason               Err-disabled Vlans\nFa0/7     salle 3            err-disabled loopback\nGi0/2                        err-disabled storm-control');
  assert.deepEqual([...err], [['Fa0/7', 'loopback'], ['Gi0/2', 'storm-control']]);
});

/** Diagnostic à partir du faux switch, sans SSH. */
function diagnostic(sw) {
  const lire = (c) => sw.executer(c).sortie;
  return diagnostiquerBoucles({
    statuts: analyserShowIntStatus(lire('show interfaces status')),
    stp: analyserSpanningTreeDetail(lire('show spanning-tree detail')),
    errDisabled: analyserErrDisabled(lire('show interfaces status err-disabled')),
    interfacesProtegees: ['Fa0/24', 'Gi0/1'],
  });
}

test('diagnostic : un switch branché ne donne pas d’alerte, deux câbles vers le même switch oui', () => {
  const d = diagnostic(new FauxSwitch());
  assert.equal(d.boucles.length, 1);
  const [b] = d.boucles;
  assert.equal(b.type, 'double-lien');
  assert.deepEqual(b.ports, ['Fa0/13', 'Fa0/15']);
  assert.equal(b.voisin.adresse, 'ac7e.8af9.b800');
  assert.equal(b.aCouper, 'Fa0/15'); // celui que le spanning-tree bloque déjà
  assert.equal(d.ports.find((p) => p.port === 'Fa0/7').boucle, false);
  assert.deepEqual(d.ports.find((p) => p.port === 'Fa0/15').roles, ['alternate']);
  assert.deepEqual(d.alertes, []);
});

test('diagnostic : le câble en trop coupé, plus de boucle', () => {
  const sw = new FauxSwitch();
  for (const l of ['configure terminal', 'interface FastEthernet0/15', 'shutdown', 'end']) sw.executer(l);
  assert.deepEqual(diagnostic(sw).boucles, []);
});

test('diagnostic : port relié à un autre port du même switch, port coupé pour boucle', () => {
  const stp = analyserSpanningTreeDetail(` VLAN0001 is executing the ieee compatible Spanning Tree protocol
  Bridge Identifier has priority 32768, sysid 1, address 0011.2233.4400
  We are the root of the spanning tree

 Port 5 (FastEthernet0/5) of VLAN0001 is designated forwarding
   Designated bridge has priority 32769, address 0011.2233.4400
   BPDU: sent 300, received 300

 Port 6 (FastEthernet0/6) of VLAN0001 is backup blocking
   Designated bridge has priority 32769, address 0011.2233.4400
   BPDU: sent 2, received 300
`);
  const d = diagnostiquerBoucles({ statuts: [], stp, errDisabled: new Map([['Fa0/9', 'loopback'], ['Fa0/10', 'bpduguard']]), interfacesProtegees: [] });
  assert.deepEqual(d.boucles.map((b) => [b.type, b.ports, b.aCouper, b.aReactiver]), [
    ['meme-switch', ['Fa0/6'], 'Fa0/6', null],
    ['coupe', ['Fa0/9'], null, 'Fa0/9'], // bpduguard (Fa0/10) n'est pas une boucle : ignoré
  ]);
  // Pas de spanning-tree du tout : rien ne bloquerait une boucle
  assert.equal(diagnostiquerBoucles({ statuts: [], stp: { vlans: [], ports: [] }, errDisabled: new Map(), interfacesProtegees: [] }).alertes.length, 1);
});

// ---- Routes de bout en bout ----

let simulateur, serveurHttp, base, dossier;

before(async () => {
  simulateur = await demarrerSimulateur({ port: 0, utilisateur: 'api-admin', motDePasse: 'mdp-de-test' });
  dossier = await mkdtemp(join(tmpdir(), 'webconfig-ponts-'));
  const config = lireConfig({
    SSH_UTILISATEUR: 'api-admin',
    SSH_MOT_DE_PASSE: 'mdp-de-test',
    SSH_PORT: String(simulateur.port),
    SSH_DELAI_MS: '5000',
    FICHIER_SWITCHS: 'config/switchs.simulateur.json',
    FICHIER_SWITCHS_AJOUTES: join(dossier, 'a.json'),
    FICHIER_SWITCHS_RETIRES: join(dossier, 'r.json'),
  });
  const executer = avecFileAttente((sw, commandes) => executerSsh(sw, commandes, config.ssh));
  serveurHttp = creerApp(config, executer).listen(0, '127.0.0.1');
  await new Promise((r) => serveurHttp.once('listening', r));
  base = `http://127.0.0.1:${serveurHttp.address().port}/api/switchs/SW1`;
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

test('API : détecter, couper le câble en trop, réactiver', async () => {
  let { statut, json } = await appeler('GET', '/ponts');
  assert.equal(statut, 200);
  assert.equal(json.boucles.length, 1);
  assert.equal(json.boucles[0].aCouper, 'Fa0/15');

  // Couper le câble en trop : route des interfaces habituelle
  assert.equal((await appeler('PATCH', '/interfaces', { interface: 'Fa0/15', active: false })).statut, 200);
  ({ json } = await appeler('GET', '/ponts'));
  assert.equal(json.boucles.length, 0);

  // Réactiver : refusé sur un port protégé, shutdown / no shutdown sinon
  assert.equal((await appeler('POST', '/ponts/reactiver', { port: 'Gi0/1' })).statut, 403);
  ({ statut, json } = await appeler('POST', '/ponts/reactiver', { port: 'fa0/15' }));
  assert.equal(statut, 200);
  assert.deepEqual(json.commandes, ['configure terminal', 'interface FastEthernet0/15', 'shutdown', 'no shutdown', 'end']);
  ({ json } = await appeler('GET', '/ponts'));
  assert.equal(json.boucles.length, 1); // le câble est toujours là
  assert.equal((await appeler('POST', '/ponts/protection', { ports: 'acces', bpduguard: true })).statut, 404);
});

test('simulateur : deux sessions SSH gardent chacune leur mode (débits + configuration)', async () => {
  const { brancherTerminal } = await import('../simulateur/faux-switch.js');
  const sw = new FauxSwitch();
  const sorties = { a: '', b: '' };
  const a = brancherTerminal(sw, (t) => (sorties.a += t), () => {});
  const b = brancherTerminal(sw, (t) => (sorties.b += t), () => {});
  a('configure terminal\ninterface FastEthernet0/2\n');
  b('show interfaces counters\n'); // la session des débits, pendant ce temps
  a('spanning-tree bpduguard enable\nend\n');
  assert.doesNotMatch(sorties.a + sorties.b, /Invalid input/);
  assert.equal(sw.ports.get('Fa0/2').bpduguard, true);
});
