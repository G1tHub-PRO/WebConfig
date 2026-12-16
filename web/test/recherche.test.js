// Tests de la recherche de port (fonction pure, sans navigateur).
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { correspond } from '../public/js/recherche.js';

const fa5 = { port: 'Fa0/5', vlan: '10', description: 'PC salle 12' };
const gi2 = { port: 'Gi0/2', vlan: 'trunk', description: '' };

describe('recherche de port', () => {
  it('par numéro', () => {
    assert.equal(correspond(fa5, '5'), true);
    assert.equal(correspond(fa5, '15'), false);
  });
  it('par nom court ou long, sans tenir compte de la casse', () => {
    assert.equal(correspond(fa5, 'fa0/5'), true);
    assert.equal(correspond(fa5, 'FastEthernet0/5'), true);
    assert.equal(correspond(gi2, 'gi0/2'), true);
    assert.equal(correspond(fa5, 'fa0/50'), false);
  });
  it('par VLAN', () => {
    assert.equal(correspond(fa5, 'vlan 10'), true);
    assert.equal(correspond(fa5, 'v10'), true);
    assert.equal(correspond(fa5, 'vlan 20'), false);
  });
  it('par morceau de description', () => {
    assert.equal(correspond(fa5, 'salle 12'), true);
    assert.equal(correspond(fa5, 'imprimante'), false);
  });
  it('rien tapé = rien trouvé', () => {
    assert.equal(correspond(fa5, '   '), false);
  });
});
