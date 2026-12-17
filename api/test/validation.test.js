// Tests de la validation : c'est elle qui empêche l'injection de commandes IOS.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normaliserInterface, validerConfigInterface, validerCreationVlan } from '../src/validation.js';
import { ErreurValidation } from '../src/erreurs.js';

test('normaliserInterface accepte les écritures courantes', () => {
  assert.deepEqual(normaliserInterface('fa0/5'), { court: 'Fa0/5', complet: 'FastEthernet0/5' });
  assert.deepEqual(normaliserInterface('FastEthernet0/24'), { court: 'Fa0/24', complet: 'FastEthernet0/24' });
  assert.deepEqual(normaliserInterface('Gi0/2'), { court: 'Gi0/2', complet: 'GigabitEthernet0/2' });
});

test('normaliserInterface accepte tous les modèles (48 ports, empilables)', () => {
  assert.deepEqual(normaliserInterface('Fa0/48'), { court: 'Fa0/48', complet: 'FastEthernet0/48' });
  assert.deepEqual(normaliserInterface('gi1/0/3'), { court: 'Gi1/0/3', complet: 'GigabitEthernet1/0/3' });
  assert.deepEqual(normaliserInterface('Te1/1/1'), { court: 'Te1/1/1', complet: 'TenGigabitEthernet1/1/1' });
});

test('normaliserInterface refuse les ports inexistants ou piégés', () => {
  for (const mauvais of ['Fa0/0', 'Fa0/53', 'Et0/1', 'Vlan99', 'Fa0/1\nreload', 'Fa0/1 ; reload', 'Gi1/0/1/1', 42, null]) {
    assert.throws(() => normaliserInterface(mauvais), ErreurValidation, String(mauvais));
  }
});

test('validerCreationVlan : cas valide', () => {
  assert.deepEqual(validerCreationVlan({ id: 10, nom: 'ELEVES_1' }), { id: 10, nom: 'ELEVES_1' });
});

test('validerCreationVlan : refuse les valeurs dangereuses ou hors limites', () => {
  const mauvais = [
    { id: 1, nom: 'X' },
    { id: 1002, nom: 'X' },
    { id: '10', nom: 'X' },
    { id: 10.5, nom: 'X' },
    { id: 10, nom: 'A B' },
    { id: 10, nom: 'A\nno vlan 99' },
    { id: 10, nom: 'A?' },
    { id: 10, nom: 'X'.repeat(33) },
    { id: 10, nom: 'X', autre: 1 },
    null,
    [],
  ];
  for (const corps of mauvais) {
    assert.throws(() => validerCreationVlan(corps), ErreurValidation, JSON.stringify(corps));
  }
});

test('validerConfigInterface : access et trunk', () => {
  const access = validerConfigInterface({ interface: 'fa0/3', mode: 'access', vlan: 10, description: 'PC 3', active: true });
  assert.equal(access.interface.complet, 'FastEthernet0/3');
  assert.equal(access.vlan, 10);
  const trunk = validerConfigInterface({ interface: 'Gi0/2', mode: 'trunk', vlansAutorises: [20, 10, 10, 99], vlanNatif: 99 });
  assert.deepEqual(trunk.vlansAutorises, [10, 20, 99]);
});

test('validerConfigInterface : incohérences et injections refusées', () => {
  const mauvais = [
    { interface: 'Fa0/3' }, // aucun réglage
    { interface: 'Fa0/3', vlan: 10 }, // vlan sans mode access
    { interface: 'Fa0/3', mode: 'trunk', vlan: 10 },
    { interface: 'Fa0/3', mode: 'access', vlansAutorises: [10] },
    { interface: 'Fa0/3', mode: 'dynamic' },
    { interface: 'Fa0/3', mode: 'trunk', vlansAutorises: [] },
    { interface: 'Fa0/3', mode: 'trunk', vlansAutorises: ['10,20'] },
    { interface: 'Fa0/3', description: 'ok\nno shutdown' },
    { interface: 'Fa0/3', description: 'quoi ?' },
    { interface: 'Fa0/3', description: 'été' },
    { interface: 'Fa0/3', active: 'oui' },
  ];
  for (const corps of mauvais) {
    assert.throws(() => validerConfigInterface(corps), ErreurValidation, JSON.stringify(corps));
  }
});
