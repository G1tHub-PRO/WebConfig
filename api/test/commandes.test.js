import { test } from 'node:test';
import assert from 'node:assert/strict';
import { commandesConfigInterface, commandesCreationVlan, commandesPorts } from '../src/cisco/commandes.js';
import { normaliserInterface, validerConfigInterface } from '../src/validation.js';

test('création de VLAN', () => {
  assert.deepEqual(commandesCreationVlan({ id: 10, nom: 'ELEVES' }), ['configure terminal', 'vlan 10', 'name ELEVES', 'end']);
});

test('interface en access', () => {
  const reglages = validerConfigInterface({ interface: 'Fa0/5', mode: 'access', vlan: 10, description: 'PC', active: false });
  assert.deepEqual(commandesConfigInterface(reglages), [
    'configure terminal',
    'interface FastEthernet0/5',
    'description PC',
    'switchport mode access',
    'switchport access vlan 10',
    'shutdown',
    'end',
  ]);
});

test('interface en trunk et description effacée', () => {
  const reglages = validerConfigInterface({ interface: 'Gi0/2', mode: 'trunk', vlansAutorises: [10, 20], vlanNatif: 99, description: '' });
  assert.deepEqual(commandesConfigInterface(reglages), [
    'configure terminal',
    'interface GigabitEthernet0/2',
    'no description',
    'switchport mode trunk',
    'switchport trunk allowed vlan 10,20',
    'switchport trunk native vlan 99',
    'end',
  ]);
});

test('commandes des ports : tous ou un seul', () => {
  assert.deepEqual(commandesPorts(), ['show interfaces status', 'show interfaces']);
  assert.deepEqual(commandesPorts(normaliserInterface('fa0/3')), [
    'show interfaces FastEthernet0/3 status',
    'show interfaces FastEthernet0/3',
  ]);
});
