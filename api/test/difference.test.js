// Tests de l'édition de la running-config : seules les lignes changées partent.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { differenceConfig, empreinteConfig } from '../src/cisco/difference.js';
import { ErreurValidation } from '../src/erreurs.js';

const AVANT = `Building configuration...

Current configuration : 2048 bytes
!
version 15.0
hostname SW1
!
vlan 10
 name ELEVES
!
interface FastEthernet0/5
 description PC salle 12
 switchport access vlan 10
!
interface FastEthernet0/6
!
ip default-gateway 172.20.1.1
banner motd ^C
Acces reserve
^C
end`;

const modifier = (remplacements) => remplacements.reduce((t, [a, b]) => t.replace(a, b), AVANT);

test('aucun changement : aucune ligne', () => {
  assert.deepEqual(differenceConfig(AVANT, AVANT).lignes, []);
});

test('ligne enfant modifiée : on entre dans le bloc, puis la nouvelle valeur', () => {
  const { lignes } = differenceConfig(AVANT, modifier([[' description PC salle 12', ' description IMPRIMANTE']]));
  assert.deepEqual(lignes, ['interface FastEthernet0/5', 'description IMPRIMANTE', 'exit']);
});

test('ligne retirée : "no", ligne ajoutée : telle quelle', () => {
  const { lignes } = differenceConfig(AVANT, modifier([[' switchport access vlan 10\n', ''], ['interface FastEthernet0/6\n', 'interface FastEthernet0/6\n shutdown\n']]));
  assert.deepEqual(lignes, ['interface FastEthernet0/5', 'no switchport access vlan 10', 'exit', 'interface FastEthernet0/6', 'shutdown', 'exit']);
});

test('valeur unique remplacée sans "no" (hostname, passerelle)', () => {
  const { lignes } = differenceConfig(AVANT, modifier([['hostname SW1', 'hostname SW-A'], ['ip default-gateway 172.20.1.1', 'ip default-gateway 172.20.1.254']]));
  assert.deepEqual(lignes, ['hostname SW-A', 'ip default-gateway 172.20.1.254']);
});

test('bloc VLAN ajouté et supprimé', () => {
  const ajout = differenceConfig(AVANT, modifier([['!\ninterface FastEthernet0/5', '!\nvlan 20\n name PROFS\n!\ninterface FastEthernet0/5']]));
  assert.deepEqual(ajout.lignes, ['vlan 20', 'name PROFS', 'exit']);
  const retrait = differenceConfig(AVANT, modifier([['vlan 10\n name ELEVES\n', '']]));
  assert.deepEqual(retrait.lignes, ['no vlan 10']);
});

test('refuse de supprimer un port physique ou de toucher la bannière', () => {
  assert.throws(() => differenceConfig(AVANT, modifier([['interface FastEthernet0/6\n', '']])), ErreurValidation);
  assert.throws(() => differenceConfig(AVANT, modifier([['Acces reserve', 'Bienvenue']])), ErreurValidation);
});

test("l'empreinte ignore l'en-tête qui change à chaque lecture", () => {
  assert.equal(empreinteConfig(AVANT), empreinteConfig(AVANT.replace('2048 bytes', '2050 bytes')));
});
