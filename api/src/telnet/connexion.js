// Connexion Telnet à un switch, pour ceux qui n'ont pas SSH.
//
// Telnet est un simple flux TCP, avec quelques séquences de négociation
// (octet 255 "IAC" suivi d'une commande). On répond à ces négociations,
// on se connecte (Username: / Password:), puis on réutilise exactement le
// même dialogue que pour SSH (dialogue.js) : attendre le prompt, envoyer
// les commandes une par une.
//
// ATTENTION : Telnet n'est pas chiffré. Le mot de passe et la configuration
// passent en clair sur le réseau. À réserver aux switchs sans SSH.

import net from 'node:net';
import { Duplex } from 'node:stream';
import { ErreurDelai, ErreurSsh } from '../erreurs.js';
import { ouvrirDialogue } from '../ssh/dialogue.js';

// Octets de la négociation Telnet (RFC 854)
const IAC = 255;
const DONT = 254;
const DO = 253;
const WONT = 252;
const WILL = 251;
const SB = 250;
const SE = 240;
const ECHO = 1;
const SGA = 3; // "suppress go ahead"

/**
 * Lit les octets reçus : sépare le texte des négociations Telnet et
 * prépare les réponses. Le switch fait l'écho (WILL ECHO : on accepte),
 * pour tout le reste on refuse poliment.
 * @returns {(octets: Buffer) => { texte: string, reponse: Buffer }}
 */
export function creerDecodeurTelnet() {
  let reste = Buffer.alloc(0); // séquence coupée entre deux paquets
  return (octets) => {
    const donnees = Buffer.concat([reste, octets]);
    reste = Buffer.alloc(0);
    const texte = [];
    const reponse = [];
    let i = 0;
    while (i < donnees.length) {
      const o = donnees[i];
      if (o !== IAC) {
        texte.push(o);
        i++;
        continue;
      }
      if (i + 1 >= donnees.length) break; // IAC seul en fin de paquet
      const commande = donnees[i + 1];
      if (commande === IAC) {
        texte.push(IAC); // 255 littéral
        i += 2;
      } else if ([DO, DONT, WILL, WONT].includes(commande)) {
        if (i + 2 >= donnees.length) break;
        const option = donnees[i + 2];
        if (commande === WILL) reponse.push(IAC, option === ECHO || option === SGA ? DO : DONT, option);
        else if (commande === DO) reponse.push(IAC, option === SGA ? WILL : WONT, option);
        i += 3;
      } else if (commande === SB) {
        const fin = donnees.indexOf(Buffer.from([IAC, SE]), i + 2);
        if (fin === -1) break;
        i = fin + 2; // sous-négociation ignorée
      } else {
        i += 2; // autres commandes (NOP, GA...) ignorées
      }
    }
    if (i < donnees.length) reste = donnees.subarray(i);
    return { texte: Buffer.from(texte).toString('latin1'), reponse: Buffer.from(reponse) };
  };
}

function traduireErreur(err, sw) {
  if (err.code === 'ECONNREFUSED') {
    return new ErreurSsh(`${sw.nom} (${sw.ip}) refuse la connexion Telnet (vérifier "transport input telnet" sur les lignes VTY)`);
  }
  if (err.code === 'ETIMEDOUT') return new ErreurDelai(`${sw.nom} (${sw.ip}) ne répond pas en Telnet`);
  if (err.code === 'EHOSTUNREACH' || err.code === 'ENETUNREACH') {
    return new ErreurSsh(`${sw.nom} (${sw.ip}) injoignable sur le réseau`);
  }
  return new ErreurSsh(`${sw.nom} : erreur Telnet (${err.message})`);
}

/**
 * Ouvre une session Telnet et la garde ouverte (même forme que ouvrirSessionSsh).
 * @param {{ nom: string, ip: string, utilisateur?: string, motDePasse?: string }} sw
 * @param {object} ssh  config.ssh (portTelnet, delaiMs, debug, utilisateur, motDePasse())
 * @returns {Promise<{ envoyer, fermer, fermee: Promise<Error> }>}
 */
export function ouvrirSessionTelnet(sw, ssh) {
  return new Promise((resoudre, rejeter) => {
    const utilisateur = sw.utilisateur ?? ssh.utilisateur;
    const motDePasse = sw.motDePasse ?? ssh.motDePasse(sw.nom);
    const decoder = creerDecodeurTelnet();
    let prete = false;
    let signalerFin;
    const fermee = new Promise((r) => (signalerFin = r));

    const socket = net.connect({ host: sw.ip, port: ssh.portTelnet });
    socket.setNoDelay(true);

    // Le flux donné au dialogue : il lit le texte sans négociation et écrit
    // des fins de ligne Telnet (CR LF).
    const flux = new Duplex({
      read() {},
      write(morceau, _encodage, suite) {
        socket.write(morceau.toString().replace(/\r?\n/g, '\r\n'), suite);
      },
    });

    function echec(err) {
      socket.destroy();
      if (prete) signalerFin(err);
      else rejeter(err);
      prete = true; // une seule fois
    }

    const minuteur = setTimeout(
      () => echec(new ErreurDelai(`${sw.nom} (${sw.ip}) : pas d'invite de connexion Telnet après ${ssh.delaiMs} ms`)),
      ssh.delaiMs,
    );
    socket.on('error', (err) => echec(traduireErreur(err, sw)));
    socket.on('close', () => echec(new ErreurSsh(`${sw.nom} : connexion Telnet fermée par le switch`)));

    // 1. Connexion : Username: / Password: , puis le prompt
    let texteConnexion = '';
    let etape = 'connexion'; // connexion | dialogue
    let motDePasseEnvoye = 0;
    socket.on('data', (octets) => {
      const { texte, reponse } = decoder(octets);
      if (reponse.length) socket.write(reponse);
      if (ssh.debug && texte) console.log('[Telnet reçu]', JSON.stringify(texte));
      if (etape === 'dialogue') {
        flux.push(texte);
        return;
      }
      texteConnexion += texte;
      const propre = texteConnexion.replace(/\r/g, '');
      if (/% ?(Login invalid|Authentication failed|Bad passwords)/i.test(propre) || motDePasseEnvoye > 1) {
        clearTimeout(minuteur);
        return echec(new ErreurSsh(`${sw.nom} : authentification Telnet refusée (vérifier l'utilisateur et le mot de passe)`));
      }
      if (/(Username|Login):\s*$/i.test(propre)) {
        texteConnexion = '';
        socket.write(`${utilisateur}\r\n`);
      } else if (/Password:\s*$/i.test(propre)) {
        texteConnexion = '';
        motDePasseEnvoye++;
        socket.write(`${motDePasse}\r\n`);
      } else if (/[#>]\s*$/.test(propre)) {
        // Connecté : la suite est confiée au dialogue (avec le prompt déjà reçu)
        clearTimeout(minuteur);
        etape = 'dialogue';
        flux.push(texteConnexion);
        ouvrirDialogue(flux, { delaiMs: ssh.delaiMs, debug: ssh.debug })
          .then(({ envoyer }) => {
            prete = true;
            resoudre({
              envoyer,
              fermee,
              fermer() {
                socket.end('exit\r\n');
                setTimeout(() => socket.destroy(), 1000).unref();
              },
            });
          })
          .catch((e) => echec(e));
      }
    });
  });
}
