import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as pause } from 'node:timers/promises';
import { avecFileAttente } from '../src/ssh/file-attente.js';

test('un même switch : une tâche à la fois, même après une erreur', async () => {
  const ordre = [];
  let enCours = 0;
  const executer = avecFileAttente(async (sw, [c]) => {
    enCours++;
    assert.equal(enCours, 1, 'deux tâches en même temps sur le même switch');
    ordre.push(`début ${c}`);
    await pause(10);
    ordre.push(`fin ${c}`);
    enCours--;
    if (c === 'b') throw new Error('échec');
    return c;
  });
  const sw = { nom: 'SW1' };
  const resultats = await Promise.allSettled([executer(sw, ['a']), executer(sw, ['b']), executer(sw, ['c'])]);
  assert.deepEqual(resultats.map((r) => r.status), ['fulfilled', 'rejected', 'fulfilled']);
  assert.deepEqual(ordre, ['début a', 'fin a', 'début b', 'fin b', 'début c', 'fin c']);
});

test('deux switchs différents : en parallèle', async () => {
  let max = 0;
  let enCours = 0;
  const executer = avecFileAttente(async () => {
    max = Math.max(max, ++enCours);
    await pause(10);
    enCours--;
  });
  await Promise.all([executer({ nom: 'SW1' }, []), executer({ nom: 'SW2' }, [])]);
  assert.equal(max, 2);
});
