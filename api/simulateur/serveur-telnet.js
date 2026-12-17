// Faux switch en Telnet (port 2323 par défaut) : même faux switch que le
// simulateur SSH, pour essayer l'ajout d'un switch en Telnet sans matériel.
// Comme un vrai IOS : négociation (WILL ECHO, WILL SGA), "Username:",
// "Password:", puis le prompt.

import net from 'node:net';
import { timingSafeEqual } from 'node:crypto';
import { brancherTerminal, FauxSwitch } from './faux-switch.js';
import { creerDecodeurTelnet } from '../src/telnet/connexion.js';

const IAC = 255;
const WILL = 251;

function egaux(a, b) {
  const tA = Buffer.from(String(a));
  const tB = Buffer.from(String(b));
  return tA.length === tB.length && timingSafeEqual(tA, tB);
}

/**
 * @param {object} options  { port, hote, utilisateur, motDePasse, sw (FauxSwitch partagé, facultatif), nom }
 * @returns {Promise<{ serveur: net.Server, port: number, sw: FauxSwitch }>}
 */
export function demarrerSimulateurTelnet({ port = 2323, hote = '127.0.0.1', utilisateur, motDePasse, sw, nom = 'SW1' }) {
  const fauxSwitch = sw ?? new FauxSwitch(nom);
  const serveur = net.createServer((socket) => {
    const decoder = creerDecodeurTelnet();
    socket.write(Buffer.from([IAC, WILL, 1, IAC, WILL, 3])); // WILL ECHO, WILL SGA
    socket.write('\r\nUser Access Verification\r\n\r\nUsername: ');
    let etape = 'utilisateur';
    let nomSaisi = '';
    let tampon = '';
    let essais = 0;
    let recevoir = null;
    socket.on('error', () => {});
    socket.on('data', (octets) => {
      const { texte } = decoder(octets);
      if (recevoir) return recevoir(texte.replace(/\r\n?/g, '\n'));
      tampon += texte;
      let fin;
      while (!recevoir && (fin = tampon.search(/[\r\n]/)) !== -1) {
        const ligne = tampon.slice(0, fin);
        tampon = tampon.slice(fin + 1).replace(/^[\r\n\0]/, '');
        if (etape === 'utilisateur') {
          nomSaisi = ligne;
          etape = 'mot de passe';
          socket.write(`${ligne}\r\nPassword: `); // écho du nom, pas du mot de passe
        } else if (egaux(nomSaisi, utilisateur) && egaux(ligne, motDePasse)) {
          socket.write('\r\n');
          recevoir = brancherTerminal(fauxSwitch, (t) => socket.write(t), () => socket.end());
        } else {
          essais++;
          socket.write('\r\n% Login invalid\r\n\r\n');
          if (essais >= 3) return socket.end();
          etape = 'utilisateur';
          socket.write('Username: ');
        }
      }
    });
  });
  return new Promise((resoudre) => {
    serveur.listen(port, hote, () => resoudre({ serveur, port: serveur.address().port, sw: fauxSwitch }));
  });
}
