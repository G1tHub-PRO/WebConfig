// Suggestions de commandes dans la console (comme l'autocomplétion d'un jeu).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { modeApres, suggerer } from '../public/js/suggestions.js';

const ctx = {
  ports: ['Fa0/1', 'Fa0/2', 'Fa0/24', 'Gi0/1'],
  vlans: [{ id: 1, nom: 'default' }, { id: 10, nom: 'ELEVES' }, { id: 99, nom: 'MGMT' }],
  protegees: ['Fa0/24', 'Gi0/1'],
  vlansProteges: [1, 99],
};
const textes = (r) => r.options.map((o) => o.texte);

test('en SW#, "sh" propose show, et "show v" propose version et vlan', () => {
  assert.deepEqual(textes(suggerer('sh', ctx)), ['show']);
  assert.deepEqual(textes(suggerer('show v', ctx)), ['version', 'vlan']);
});

test('une ligne vide en SW# propose les commandes permises, rien de dangereux', () => {
  const t = textes(suggerer('', ctx));
  assert.deepEqual(t, ['show', 'ping', 'traceroute', 'configure']);
  assert.ok(!t.includes('reload') && !t.includes('write'));
});

test('les abréviations IOS sont comprises : "sh int " propose les sous-commandes et les ports', () => {
  const t = textes(suggerer('sh int ', ctx));
  assert.ok(t.includes('status') && t.includes('Fa0/1'));
});

test('le mode suit les lignes au-dessus', () => {
  assert.equal(modeApres(['conf t']), 'config');
  assert.equal(modeApres(['conf t', 'int fa0/1']), 'interface');
  assert.equal(modeApres(['conf t', 'vlan 20']), 'vlan');
  assert.equal(modeApres(['conf t', 'int fa0/1', 'exit']), 'config');
  assert.equal(modeApres(['conf t', 'int fa0/1', 'end']), 'exec');
  assert.equal(suggerer('conf t\nint fa0/1\nsw', ctx).options[0].texte, 'switchport');
});

test('les ports du switch sont proposés, les ports protégés marqués', () => {
  const r = suggerer('conf t\ninterface fa0/2', ctx);
  assert.deepEqual(textes(r), ['Fa0/2', 'Fa0/24']);
  assert.equal(r.options.find((o) => o.texte === 'Fa0/24').protege, true);
});

test('les VLAN du switch sont proposés avec leur nom', () => {
  const r = suggerer('conf t\nint fa0/1\nswitchport access vlan ', ctx);
  assert.deepEqual(textes(r), ['1', '10', '99']);
  assert.equal(r.options[1].aide, 'ELEVES');
  assert.match(r.syntaxe, /<vlan>/);
});

test('la syntaxe attendue est donnée quand il n\'y a rien à proposer', () => {
  const r = suggerer('conf t\nvlan 20\nname ', ctx);
  assert.deepEqual(r.options, []);
  assert.match(r.syntaxe, /<nom>/);
});

test('debut = position du mot à remplacer', () => {
  const r = suggerer('show ver', ctx);
  assert.equal(r.debut, 5);
  assert.equal(r.partiel, 'ver');
});

test('commande inconnue : aucune suggestion', () => {
  assert.deepEqual(suggerer('reload ', ctx).options, []);
});
