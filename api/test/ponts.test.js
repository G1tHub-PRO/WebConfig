// Ponts et boucles : lecture des sorties IOS, diagnostic, commandes,
// puis les routes de bout en bout avec le faux switch (switch pirate sur Fa0/7,
// petit switch non géré sur Fa0/9).
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { analyserErrDisabled, analyserShowIntStatus, analyserSpanningTreeDetail, analyserTableMac } from '../src/cisco/analyse.js';
import { analyserProtections, commandesProtectionPonts, diagnostiquerPonts } from '../src/cisco/ponts.js';
import { validerProtectionPonts } from '../src/validation.js';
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

test('err-disabled et table MAC', () => {
  const err = analyserErrDisabled('Port      Name               Status       Reason               Err-disabled Vlans\nFa0/7     salle 3            err-disabled bpduguard\nGi0/2                        err-disabled psecure-violation');
  assert.deepEqual([...err], [['Fa0/7', 'bpduguard'], ['Gi0/2', 'psecure-violation']]);
  const macs = analyserTableMac('Vlan    Mac Address       Type        Ports\n  10    0050.7966.6800    DYNAMIC     Fa0/1\n  10    0050.7966.6801    DYNAMIC     Fa0/1\n All    0100.0ccc.cccc    STATIC      CPU');
  assert.equal(macs.get('Fa0/1').length, 2);
  assert.equal(macs.has('CPU'), false);
});

test('running-config : protections par port et réglages globaux', () => {
  const { interfaces, global } = analyserProtections(`spanning-tree mode rapid-pvst
spanning-tree portfast bpduguard default
errdisable recovery cause bpduguard
errdisable recovery interval 120
!
interface FastEthernet0/3
 switchport mode access
 switchport port-security maximum 2
 switchport port-security
 storm-control broadcast level 5.00
 storm-control action shutdown
 spanning-tree portfast
 spanning-tree guard root
!
interface FastEthernet0/4
 switchport port-security maximum 3
!
interface Vlan99
 ip address 172.20.220.11 255.255.0.0`);
  assert.deepEqual(interfaces.get('Fa0/3'), {
    mode: 'access', shutdown: false, portfast: true, bpduguard: false, rootguard: true,
    storm: { niveau: 5, action: 'shutdown' }, portSecurity: { max: 2, violation: 'shutdown' },
  });
  assert.equal(interfaces.get('Fa0/4').portSecurity, null); // maximum sans "switchport port-security" : inactif
  assert.equal(interfaces.has('Vlan99'), false);
  assert.deepEqual(global, { modeStp: 'rapid-pvst', bpduguardDefaut: true, portfastDefaut: false, recuperation: { causes: ['bpduguard'], intervalle: 120 } });
});

/** Diagnostic à partir du faux switch, sans SSH. */
function diagnostic(sw) {
  const lire = (c) => sw.executer(c).sortie;
  return diagnostiquerPonts({
    statuts: analyserShowIntStatus(lire('show interfaces status')),
    stp: analyserSpanningTreeDetail(lire('show spanning-tree detail')),
    errDisabled: analyserErrDisabled(lire('show interfaces status err-disabled')),
    macs: analyserTableMac(lire('show mac address-table dynamic')),
    protections: analyserProtections(lire('show running-config')),
    interfacesProtegees: ['Fa0/24', 'Gi0/1'],
  });
}

test('diagnostic : switch pirate devenu racine, hub non géré, liaisons ignorées', () => {
  const d = diagnostic(new FauxSwitch());
  const port = (n) => d.ports.find((p) => p.port === n);
  assert.equal(port('Fa0/7').niveau, 'pont');
  assert.ok(port('Fa0/7').raisons.some((r) => r.includes('BPDU')));
  assert.deepEqual(port('Fa0/7').roles, ['root']);
  assert.equal(port('Fa0/9').niveau, 'suspect');
  assert.equal(port('Fa0/9').macs, 4);
  assert.equal(port('Fa0/1').niveau, 'ok');
  assert.equal(port('Gi0/1').niveau, 'liaison'); // BPDU du switch voisin : normal
  assert.equal(port('Fa0/24').niveau, 'liaison');
  assert.deepEqual(port('Fa0/1').manque, ['bpduguard', 'rootguard', 'portSecurity', 'stormControl']);
  assert.deepEqual(port('Gi0/1').manque, []);
  const critique = d.alertes.find((a) => a.niveau === 'critique');
  assert.match(critique.message, /racine.*Fa0\/7/);
  assert.equal(d.resume.ponts, 1);
  assert.equal(d.resume.suspects, 1);
  assert.equal(d.resume.portsAcces, 24); // 26 ports - Fa0/24 - Gi0/1
});

test('diagnostic : Root Guard bloque le pirate, BPDU Guard et port-security coupent les ports', () => {
  const sw = new FauxSwitch();
  for (const l of ['configure terminal', 'interface FastEthernet0/7', 'spanning-tree guard root', 'end']) sw.executer(l);
  let d = diagnostic(sw);
  assert.equal(d.ports.find((p) => p.port === 'Fa0/7').niveau, 'bloque');
  assert.match(d.ports.find((p) => p.port === 'Fa0/7').raisons[0], /Root Guard/);
  assert.equal(d.alertes.filter((a) => a.niveau === 'critique').length, 0); // SW1 redevient racine

  for (const l of commandesProtectionPonts([{ complet: 'FastEthernet0/7' }, { complet: 'FastEthernet0/9' }], { bpduguard: true, portSecurity: 2 })) {
    assert.doesNotMatch(sw.executer(l).sortie, /Invalid|rejected/, l);
  }
  d = diagnostic(sw);
  assert.equal(d.ports.find((p) => p.port === 'Fa0/7').errDisabled, 'bpduguard');
  assert.equal(d.ports.find((p) => p.port === 'Fa0/9').errDisabled, 'psecure-violation');
  assert.equal(d.resume.bloques, 2);
  assert.equal(d.resume.avec.bpduguard, 2);
});

test('validation des contre-mesures', () => {
  assert.deepEqual(validerProtectionPonts({ ports: 'acces', bpduguard: true }), { ports: 'acces', bpduguard: true });
  assert.equal(validerProtectionPonts({ ports: ['fa0/7', 'Fa0/7'], stormControl: 2.5 }).ports.length, 1);
  assert.deepEqual(validerProtectionPonts({ reactivationAuto: 300 }), { reactivationAuto: 300 });
  for (const mauvais of [
    {},
    { bpduguard: true }, // pas de ports
    { ports: 'tous', bpduguard: true },
    { ports: ['Fa0/7'], bpduguard: 'oui' },
    { ports: ['Fa0/7'], stormControl: 5.001 },
    { ports: ['Fa0/7'], portSecurity: 999 },
    { ports: ['Fa0/7\nreload'], bpduguard: true },
    { reactivationAuto: 5 },
    { ports: ['Fa0/7'], bpduguard: true, autre: 1 },
  ]) {
    assert.throws(() => validerProtectionPonts(mauvais), { name: 'ErreurValidation' }, JSON.stringify(mauvais));
  }
});

test('commandes des contre-mesures', () => {
  assert.deepEqual(commandesProtectionPonts([{ complet: 'FastEthernet0/3' }], { bpduguard: true, rootguard: false, stormControl: 5, reactivationAuto: 120 }), [
    'configure terminal',
    'interface FastEthernet0/3',
    'spanning-tree portfast',
    'spanning-tree bpduguard enable',
    'no spanning-tree guard root',
    'storm-control broadcast level 5.00',
    'storm-control action shutdown',
    'exit',
    'errdisable recovery cause bpduguard',
    'errdisable recovery cause psecure-violation',
    'errdisable recovery cause storm-control',
    'errdisable recovery interval 120',
    'end',
  ]);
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

test('API : détecter, contrer, réactiver', async () => {
  let { statut, json } = await appeler('GET', '/ponts');
  assert.equal(statut, 200);
  assert.equal(json.resume.ponts, 1);
  assert.equal(json.ports.find((p) => p.port === 'Fa0/7').niveau, 'pont');

  // Les liaisons protégées et les trunks sont refusés
  assert.equal((await appeler('POST', '/ponts/protection', { ports: ['Fa0/24'], bpduguard: true })).statut, 403);
  assert.equal((await appeler('POST', '/ponts/protection', { ports: ['Gi0/1'], bpduguard: true })).statut, 403);
  assert.equal((await appeler('POST', '/ponts/reactiver', { port: 'Gi0/1' })).statut, 403);

  // Tous les ports d'accès : BPDU Guard + Root Guard
  ({ statut, json } = await appeler('POST', '/ponts/protection', { ports: 'acces', bpduguard: true, rootguard: true, reactivationAuto: 300 }));
  assert.equal(statut, 200, JSON.stringify(json));
  assert.equal(json.ports.length, 24);
  assert.deepEqual(json.ignores, ['Fa0/24', 'Gi0/1']);
  assert.ok(json.commandes.includes('errdisable recovery interval 300'));

  ({ json } = await appeler('GET', '/ponts'));
  const f7 = json.ports.find((p) => p.port === 'Fa0/7');
  assert.equal(f7.niveau, 'bloque');
  assert.equal(f7.errDisabled, 'bpduguard');
  assert.equal(json.resume.avec.bpduguard, 24);
  assert.deepEqual(json.global.recuperation, { causes: ['bpduguard', 'psecure-violation', 'storm-control'], intervalle: 300 });
  assert.equal(json.alertes.filter((a) => a.niveau === 'critique').length, 0);

  // Réactiver : le pirate est toujours là, BPDU Guard recoupe le port
  ({ statut, json } = await appeler('POST', '/ponts/reactiver', { port: 'fa0/7' }));
  assert.equal(statut, 200);
  assert.deepEqual(json.commandes, ['configure terminal', 'interface FastEthernet0/7', 'shutdown', 'no shutdown', 'end']);
  assert.match(json.avertissement, /de nouveau/);
  // Le pirate débranché : le port reste en service
  simulateur.sw.intrus.delete('Fa0/7');
  await appeler('POST', '/ponts/reactiver', { port: 'Fa0/7' });
  ({ json } = await appeler('GET', '/ponts'));
  assert.equal(json.ports.find((p) => p.port === 'Fa0/7').statut, 'notconnect');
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
