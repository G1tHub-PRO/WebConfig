// Tests des fonctions qui lisent les sorties "show" (exemples dans simulateur/sorties.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as analyse from '../src/cisco/analyse.js';
import * as sorties from '../simulateur/sorties.js';

const vlans = new Map([[1, 'default'], [10, 'ELEVES'], [99, 'MGMT']]);
const vlanDesPorts = new Map();
for (let i = 1; i <= 24; i++) vlanDesPorts.set(i, i <= 6 ? 10 : i === 24 ? 99 : 1);

test('show version', () => {
  const infos = analyse.analyserShowVersion(sorties.showVersion('SW1'));
  assert.equal(infos.nom, 'SW1');
  assert.equal(infos.versionIos, '15.0(2)SE11');
  assert.equal(infos.modele, 'WS-C2960+24TC-L');
  assert.equal(infos.uptime, '2 days, 3 hours, 41 minutes');
  assert.match(infos.image, /lanbasek9/);
});

test('show ip interface brief', () => {
  const interfaces = analyse.analyserShowIpIntBrief(sorties.showIpIntBrief('172.20.220.11'));
  assert.equal(interfaces.length, 28);
  assert.deepEqual(interfaces[0], { interface: 'Vlan1', ip: null, statut: 'administratively down', protocole: 'down' });
  assert.equal(interfaces[1].ip, '172.20.220.11');
});

test('show vlan brief avec lignes de continuation', () => {
  const resultat = analyse.analyserShowVlanBrief(sorties.showVlanBrief(vlans, vlanDesPorts));
  const eleves = resultat.find((v) => v.id === 10);
  assert.deepEqual(eleves.ports, ['Fa0/1', 'Fa0/2', 'Fa0/3', 'Fa0/4', 'Fa0/5', 'Fa0/6']);
  assert.equal(resultat.find((v) => v.id === 1).ports.length, 18); // Fa0/7-23 + Gi0/2
  assert.equal(resultat.find((v) => v.id === 1002).statut, 'act/unsup');
});

test('show interfaces status (description avec espaces, trunk, Not Present)', () => {
  const ports = analyse.analyserShowIntStatus(
    sorties.showIntStatus(vlanDesPorts, new Map([['Fa0/1', 'PC salle 12']])),
  );
  assert.equal(ports.length, 26);
  assert.deepEqual(ports[0], {
    port: 'Fa0/1', description: 'PC salle 12', statut: 'connected', vlan: '10', duplex: 'a-full', vitesse: 'a-100', type: '10/100BaseTX',
  });
  assert.equal(ports[24].vlan, 'trunk');
  assert.equal(ports[24].vitesse, 'a-1000');
  assert.equal(ports[25].type, 'Not Present');
});

test('show interfaces : débit, % d\'utilisation, erreurs', () => {
  const texte = [
    sorties.blocShowInterface('FastEthernet0/1', true, 'PC'),
    sorties.blocShowInterface('FastEthernet0/2', false),
    'Vlan99 is up, line protocol is up\n  Hardware is EtherSVI',
    sorties.blocShowInterface('GigabitEthernet0/1', true),
  ].join('\n');
  const ports = analyse.analyserShowInterfaces(texte);
  assert.equal(ports.length, 3); // Vlan99 ignoré
  const fa1 = ports[0];
  assert.equal(fa1.port, 'Fa0/1');
  assert.equal(fa1.duplexVitesse, 'Full-duplex, 100Mb/s');
  assert.equal(fa1.debitEntreeBps, 815000);
  assert.equal(fa1.utilisationEntreePct, 0.82); // 815 000 / 100 000 000
  assert.equal(fa1.erreursCrc, 2);
  assert.equal(ports[1].statut, 'down');
  assert.equal(ports[1].debitEntreeBps, 0);
  assert.equal(ports[2].port, 'Gi0/1');
  assert.equal(ports[2].bandePassanteKbps, 1000000);
});

test('show interfaces counters : octets par port, deux tableaux', async () => {
  const { analyserShowIntCounters } = await import('../src/cisco/analyse.js');
  const sortie = `
Port            InOctets    InUcastPkts    InMcastPkts    InBcastPkts
Fa0/1          389451209        1236519           8120          10234
Gi1/0/2                0              0              0              0

Port           OutOctets   OutUcastPkts   OutMcastPkts   OutBcastPkts
Fa0/1          123456789         987654           2048            512
Gi1/0/2              100              1              0              0`;
  const ports = analyserShowIntCounters(sortie);
  assert.deepEqual(ports.get('Fa0/1'), { entree: 389451209, sortie: 123456789 });
  assert.deepEqual(ports.get('Gi1/0/2'), { entree: 0, sortie: 100 });
});
