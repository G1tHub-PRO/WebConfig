// Connexion SSH à un switch avec la librairie ssh2.
// Ouvre une session, envoie les commandes (voir dialogue.js), puis ferme.
// Une connexion par requête : simple et suffisant pour quelques switchs.

import { Client } from 'ssh2';
import { ErreurDelai, ErreurSsh } from '../erreurs.js';
import { dialoguer } from './dialogue.js';

// Les IOS des 2960 ne proposent que des algorithmes anciens que ssh2
// désactive par défaut. On les AJOUTE (append) à la liste par défaut :
// les algorithmes modernes restent prioritaires s'ils sont disponibles.
const ALGORITHMES_ANCIENS = {
  kex: {
    append: [
      'diffie-hellman-group14-sha1',
      'diffie-hellman-group-exchange-sha1',
      'diffie-hellman-group1-sha1',
    ],
  },
  serverHostKey: { append: ['ssh-rsa'] },
  cipher: { append: ['aes128-cbc', 'aes256-cbc', '3des-cbc'] },
  hmac: { append: ['hmac-sha1'] },
};

/** Traduit les erreurs réseau de ssh2 en message compréhensible. */
function traduireErreur(err, sw) {
  if (err.level === 'client-authentication') {
    return new ErreurSsh(`${sw.nom} : authentification SSH refusée (vérifier l'utilisateur et le mot de passe${sw.ajoute ? '' : ' du .env'})`);
  }
  if (err.level === 'client-timeout' || err.code === 'ETIMEDOUT') {
    return new ErreurDelai(`${sw.nom} (${sw.ip}) ne répond pas en SSH`);
  }
  if (err.code === 'ECONNREFUSED') {
    return new ErreurSsh(`${sw.nom} (${sw.ip}) refuse la connexion SSH (SSH activé sur le switch ?)`);
  }
  if (err.code === 'EHOSTUNREACH' || err.code === 'ENETUNREACH') {
    return new ErreurSsh(`${sw.nom} (${sw.ip}) injoignable sur le réseau`);
  }
  return new ErreurSsh(`${sw.nom} : erreur SSH (${err.message})`);
}

/**
 * Se connecte au switch, exécute les commandes et renvoie leurs sorties.
 * @param {{ nom: string, ip: string }} sw
 * @param {string[]} commandes
 * @param {object} ssh  config.ssh (utilisateur, motDePasse(), port, delaiMs)
 */
export function executerSsh(sw, commandes, ssh) {
  return new Promise((resoudre, rejeter) => {
    const client = new Client();
    let termine = false;

    // Termine une seule fois, que ce soit un succès ou une erreur
    function finir(err, resultat) {
      if (termine) return;
      termine = true;
      client.end();
      if (err) rejeter(err);
      else resoudre(resultat);
    }

    client.on('error', (err) => finir(traduireErreur(err, sw)));
    client.on('close', () => finir(new ErreurSsh(`${sw.nom} : connexion SSH fermée par le switch`)));

    client.on('ready', () => {
      // Terminal large pour éviter que le switch coupe les longues lignes
      client.shell({ term: 'vt100', cols: 511, rows: 24 }, (err, flux) => {
        if (err) return finir(new ErreurSsh(`${sw.nom} : impossible d'ouvrir un shell (${err.message})`));
        flux.on('close', () => finir(new ErreurSsh(`${sw.nom} : session fermée pendant l'envoi des commandes`)));
        dialoguer(flux, commandes, { delaiMs: ssh.delaiMs, debug: ssh.debug })
          .then((resultats) => {
            flux.end('exit\n');
            finir(null, resultats);
          })
          .catch((e) => finir(e));
      });
    });

    client.connect({
      host: sw.ip,
      port: ssh.port,
      // Switch ajouté depuis l'interface web : ses propres identifiants
      username: sw.utilisateur ?? ssh.utilisateur,
      password: sw.motDePasse ?? ssh.motDePasse(sw.nom),
      readyTimeout: ssh.delaiMs,
      algorithms: ALGORITHMES_ANCIENS,
      // Les switchs n'ont pas de vérification de clé d'hôte configurée ici.
      // Amélioration possible : vérifier l'empreinte avec l'option hostVerifier.
    });
  });
}
