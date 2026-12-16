// Tests du dialogue CLI (prompt, écho, erreurs IOS) avec un faux flux.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { dialoguer } from '../src/ssh/dialogue.js';
import { brancherTerminal, FauxSwitch } from '../simulateur/faux-switch.js';
import { ErreurCisco, ErreurDelai, ErreurSsh } from '../src/erreurs.js';

/** Faux flux SSH relié à un FauxSwitch. */
function fluxVers(sw) {
  const flux = new EventEmitter();
  let recevoir;
  flux.write = (t) => setImmediate(() => recevoir(t));
  setImmediate(() => {
    recevoir = brancherTerminal(sw, (t) => flux.emit('data', Buffer.from(t)), () => {});
  });
  return flux;
}

test('envoie terminal length 0 puis les commandes, sans écho ni prompt dans la sortie', async () => {
  const sw = new FauxSwitch();
  const resultats = await dialoguer(fluxVers(sw), ['write memory']);
  assert.deepEqual(sw.journal, ['terminal length 0', 'write memory']);
  assert.deepEqual(resultats, [{ commande: 'write memory', sortie: 'Building configuration...\n[OK]' }]);
});

test('suit les prompts du mode configuration', async () => {
  const sw = new FauxSwitch();
  await dialoguer(fluxVers(sw), ['configure terminal', 'vlan 30', 'name TEST', 'end']);
  assert.equal(sw.vlans.get(30), 'TEST');
  assert.equal(sw.mode, 'exec');
});

test('erreur IOS : ErreurCisco et retour en mode privilégié', async () => {
  const sw = new FauxSwitch();
  await assert.rejects(dialoguer(fluxVers(sw), ['configure terminal', 'commande bidon', 'vlan 40']), (err) => {
    assert.ok(err instanceof ErreurCisco);
    assert.equal(err.details.commande, 'commande bidon');
    assert.deepEqual(err.details.commandesReussies, ['configure terminal']);
    return true;
  });
  assert.equal(sw.mode, 'exec');
  assert.equal(sw.vlans.has(40), false); // la suite n'a pas été envoyée
});

test('compte sans privilège 15 (prompt ">") : erreur claire', async () => {
  const flux = new EventEmitter();
  flux.write = () => {};
  setImmediate(() => flux.emit('data', 'Bienvenue\r\nSW1>'));
  await assert.rejects(dialoguer(flux, ['show version']), ErreurSsh);
});

test('switch muet : ErreurDelai', async () => {
  const flux = new EventEmitter();
  flux.write = () => {};
  await assert.rejects(dialoguer(flux, ['show version'], { delaiMs: 50 }), ErreurDelai);
});
