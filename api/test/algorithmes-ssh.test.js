// Vérifie que l'API sait se connecter à un switch qui ne propose QUE les
// algorithmes SSH anciens d'IOS 15.0 sur 2960 Plus (constaté sur le vrai switch :
// OpenSSH a eu besoin de diffie-hellman-group14-sha1, ssh-rsa et aes-cbc).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { demarrerSimulateur } from '../simulateur/serveur-ssh.js';
import { executerSsh } from '../src/ssh/connexion.js';

for (const cipher of ['aes128-cbc', 'aes256-cbc']) {
  test(`connexion avec seulement diffie-hellman-group14-sha1 + ssh-rsa + ${cipher}`, async () => {
    const { serveur, port } = await demarrerSimulateur({
      port: 0,
      utilisateur: 'api-admin',
      motDePasse: 'mdp-de-test',
      algorithmes: {
        kex: ['diffie-hellman-group14-sha1'],
        serverHostKey: ['ssh-rsa'],
        cipher: [cipher],
        hmac: ['hmac-sha1'],
      },
    });
    try {
      const ssh = { utilisateur: 'api-admin', motDePasse: () => 'mdp-de-test', port, delaiMs: 5000 };
      const [resultat] = await executerSsh({ nom: 'SW1', ip: '127.0.0.1' }, ['write memory'], ssh);
      assert.match(resultat.sortie, /\[OK\]/);
    } finally {
      serveur.close();
    }
  });
}
