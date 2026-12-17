// Connexion SSH à un switch avec la librairie ssh2.
// Ouvre une session, envoie les commandes (voir dialogue.js), puis ferme.
// Une connexion par requête : simple et suffisant pour quelques switchs.

import { Client } from 'ssh2';
import { ErreurDelai, ErreurSsh } from '../erreurs.js';
import { ouvrirDialogue } from './dialogue.js';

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
 * Ouvre une session SSH sur le switch et la garde ouverte.
 * @param {{ nom: string, ip: string }} sw
 * @param {object} ssh  config.ssh (utilisateur, motDePasse(), port, delaiMs)
 * @returns {Promise<{ envoyer: (commandes: string[]) => Promise, fermer: () => void, fermee: Promise<Error> }>}
 *   fermee : se résout (avec la raison) quand la session se coupe
 */
export function ouvrirSessionSsh(sw, ssh) {
  return new Promise((resoudre, rejeter) => {
    const client = new Client();
    let prete = false;
    let signalerFin;
    const fermee = new Promise((r) => (signalerFin = r));

    // Avant que la session soit prête : échec de l'ouverture. Après : fin de session.
    function echec(err) {
      client.end();
      if (prete) signalerFin(err);
      else rejeter(err);
      prete = true; // une seule fois
    }

    client.on('error', (err) => echec(traduireErreur(err, sw)));
    client.on('close', () => echec(new ErreurSsh(`${sw.nom} : connexion SSH fermée par le switch`)));

    client.on('ready', () => {
      // Terminal large pour éviter que le switch coupe les longues lignes
      client.shell({ term: 'vt100', cols: 511, rows: 24 }, (err, flux) => {
        if (err) return echec(new ErreurSsh(`${sw.nom} : impossible d'ouvrir un shell (${err.message})`));
        flux.on('close', () => echec(new ErreurSsh(`${sw.nom} : session fermée pendant l'envoi des commandes`)));
        ouvrirDialogue(flux, { delaiMs: ssh.delaiMs, debug: ssh.debug })
          .then(({ envoyer }) => {
            prete = true;
            resoudre({
              envoyer,
              fermee,
              fermer() {
                flux.end('exit\n');
                client.end();
              },
            });
          })
          .catch((e) => echec(e));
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

/**
 * Se connecte au switch, exécute les commandes, ferme, et renvoie leurs sorties.
 * Une connexion par requête : simple et suffisant pour quelques switchs.
 * @param {{ nom: string, ip: string }} sw
 * @param {string[]} commandes
 * @param {object} ssh  config.ssh
 */
export async function executerSsh(sw, commandes, ssh) {
  const session = await ouvrirSessionSsh(sw, ssh);
  // Si la session se coupe pendant l'envoi, on le signale au lieu d'attendre le délai
  const coupure = session.fermee.then((err) => Promise.reject(err));
  try {
    return await Promise.race([session.envoyer(commandes), coupure]);
  } finally {
    coupure.catch(() => {});
    session.fermer();
  }
}
