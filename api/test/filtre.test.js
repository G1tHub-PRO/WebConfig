// Tests du filtre de la console IOS : ce qui passe, ce qui est bloqué.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { filtrerCommandes } from '../src/cisco/filtre.js';
import { ErreurInterdit, ErreurValidation } from '../src/erreurs.js';

const PROTECTIONS = { interfacesProtegees: ['Fa0/24', 'Gi0/1'], vlanProteges: [1, 99] };
const filtrer = (lignes, options) => filtrerCommandes(lignes, PROTECTIONS, options).commandes;

test('laisse passer la lecture et la config courante', () => {
  assert.deepEqual(filtrer(['show vlan brief', 'sh run', 'ping 172.20.1.1']), ['show vlan brief', 'sh run', 'ping 172.20.1.1']);
  assert.deepEqual(
    filtrer(['conf t', 'int fa0/5', 'description PC salle 12', 'switchport access vlan 10', 'no shutdown']),
    ['conf t', 'int fa0/5', 'description PC salle 12', 'switchport access vlan 10', 'no shutdown', 'end'],
  );
  assert.deepEqual(filtrer(['configure terminal', 'vlan 30', 'name IMPRIMANTES', 'end']), ['configure terminal', 'vlan 30', 'name IMPRIMANTES', 'end']);
  assert.deepEqual(filtrer(['configure terminal', 'do show ip int brief']), ['configure terminal', 'do show ip int brief', 'end']);
});

test('bloque les commandes dangereuses, même abrégées', () => {
  const dangereuses = [
    ['reload'], ['rel'], ['erase startup-config'], ['wr erase'], ['delete flash:vlan.dat'], ['copy run start'],
    ['conf t', 'username pirate privilege 15 secret x'], ['conf t', 'enable secret x'], ['conf t', 'no enable secret'],
    ['conf t', 'line vty 0 15'], ['conf t', 'crypto key zeroize rsa'], ['conf t', 'no ip ssh version 2'],
    ['conf t', 'vtp mode transparent'], ['conf t', 'boot system flash:x.bin'], ['conf t', 'alias exec x reload'],
    ['conf t', 'do reload'], ['configure'], ['configure memory'], ['exit'], ['debug all'], ['terminal monitor'],
  ];
  for (const lignes of dangereuses) {
    assert.throws(() => filtrer(lignes), ErreurInterdit, lignes.join(' / '));
  }
});

test('protège les ports et VLAN protégés', () => {
  for (const lignes of [
    ['conf t', 'interface Fa0/24'], ['conf t', 'int gi0/1'], ['conf t', 'interface range fa0/20 - 24'],
    ['conf t', 'default interface fa0/24'], ['conf t', 'no vlan 99'], ['conf t', 'vlan 10,99'],
    ['conf t', 'interface vlan 99'], ['conf t', 'int fa0/3', 'switchport access vlan 99'],
  ]) {
    assert.throws(() => filtrer(lignes), ErreurInterdit, lignes.join(' / '));
  }
  // une plage qui évite les ports protégés passe
  assert.ok(filtrer(['conf t', 'interface range fa0/1 - 10', 'shutdown']));
});

test('refuse les caractères piégés et les envois vides', () => {
  for (const lignes of [['show run\nreload'], ['show ?'], ['show vlan\x1a'], ['shów'], [], [''], 'show']) {
    assert.throws(() => filtrer(lignes), ErreurValidation, JSON.stringify(lignes));
  }
});

test('un seul refus = rien envoyé, avec le numéro de ligne', () => {
  assert.throws(() => filtrer(['show vlan', 'reload']), /Ligne 2/);
});
