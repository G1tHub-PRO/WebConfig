// Serveur SSH qui fait semblant d'être un ou plusieurs switchs Cisco.
// Permet de lancer l'API et le serveur web sans matériel :
//
//   npm run simulateur
//
// puis, dans le .env de l'API : SSH_PORT=2222 et dans config/switchs.json
// des switchs avec l'IP 127.0.0.1 (voir config/switchs.simulateur.json).
// Utilisateur et mot de passe : ceux de SSH_UTILISATEUR / SSH_MOT_DE_PASSE.

import { generateKeyPairSync, timingSafeEqual } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import ssh2 from 'ssh2';
import { brancherTerminal, FauxSwitch } from './faux-switch.js';

const { Server } = ssh2;

function egaux(a, b) {
  const tA = Buffer.from(String(a));
  const tB = Buffer.from(String(b));
  return tA.length === tB.length && timingSafeEqual(tA, tB);
}

/**
 * Démarre un faux switch SSH.
 * @returns {Promise<{ serveur, port: number, sw: FauxSwitch }>}
 */
export function demarrerSimulateur({ port = 2222, hote = '127.0.0.1', utilisateur, motDePasse, nom = 'SW1', algorithmes }) {
  // Clé d'hôte générée à chaque démarrage (pas de fichier à gérer)
  const { privateKey } = generateKeyPairSync('rsa', {
    modulusLength: 2048,
    privateKeyEncoding: { type: 'pkcs1', format: 'pem' },
    publicKeyEncoding: { type: 'pkcs1', format: 'pem' },
  });
  const sw = new FauxSwitch(nom);

  // "algorithmes" (facultatif) limite le serveur à certains algorithmes SSH,
  // par exemple pour imiter les seuls algorithmes anciens d'un vrai 2960.
  const serveur = new Server({ hostKeys: [privateKey], algorithms: algorithmes }, (client) => {
    client.on('authentication', (ctx) => {
      if (ctx.method === 'password' && egaux(ctx.username, utilisateur) && egaux(ctx.password, motDePasse)) {
        ctx.accept();
      } else {
        ctx.reject(['password']);
      }
    });
    client.on('ready', () => {
      client.on('session', (accepter) => {
        const session = accepter();
        session.on('pty', (ok) => ok && ok());
        session.on('shell', (ok) => {
          const flux = ok();
          sw.mode = 'exec';
          const recevoir = brancherTerminal(sw, (t) => flux.write(t), () => flux.exit(0) || flux.end());
          flux.on('data', recevoir);
        });
      });
    });
    client.on('error', () => {}); // client parti brutalement : on ignore
  });

  return new Promise((resoudre) => {
    serveur.listen(port, hote, () => resoudre({ serveur, port: serveur.address().port, sw }));
  });
}

// Lancement direct : node simulateur/serveur-ssh.js
if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  await import('dotenv/config');
  const port = Number(process.env.SIMULATEUR_PORT ?? 2222);
  const { port: portReel, sw } = await demarrerSimulateur({
    port,
    utilisateur: process.env.SSH_UTILISATEUR ?? 'api-admin',
    motDePasse: process.env.SSH_MOT_DE_PASSE ?? 'simulateur',
  });
  console.log(`Faux switch SSH en écoute sur 127.0.0.1:${portReel}`);
  // Le même faux switch, aussi en Telnet (pour l'ajout d'un switch en Telnet)
  const { demarrerSimulateurTelnet } = await import('./serveur-telnet.js');
  const { port: portTelnet } = await demarrerSimulateurTelnet({
    port: Number(process.env.SIMULATEUR_TELNET_PORT ?? 2323),
    utilisateur: process.env.SSH_UTILISATEUR ?? 'api-admin',
    motDePasse: process.env.SSH_MOT_DE_PASSE ?? 'simulateur',
    sw,
  });
  console.log(`Faux switch Telnet en écoute sur 127.0.0.1:${portTelnet}`);
}
