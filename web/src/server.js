// Point d'entrée du serveur web : lit le .env et démarre l'écoute.
//   npm start

import 'dotenv/config';
import { creerApp } from './app.js';
import { lireConfig } from './config.js';
import { ecouter } from './ecoute.js';

let config;
try {
  config = lireConfig();
} catch (err) {
  console.error(`Configuration invalide : ${err.message}`);
  process.exit(1);
}

try {
  const { redirection } = await ecouter(creerApp(config), config);
  const protocole = config.certificatHttps ? 'https' : 'http';
  console.log(`Serveur web WebConfig sur ${protocole}://${config.hote}:${config.port}`);
  if (redirection) console.log(`Redirection http://${config.hote}:${config.portRedirection} -> https`);
  console.log(`API relayée : ${config.apiUrl}${config.cleApi ? ' (avec clé)' : ''}`);
} catch (err) {
  if (err.code === 'EADDRINUSE') console.error(`Port ${err.port} déjà utilisé (Apache ? un autre WebConfig lancé à la main ?)`);
  else if (err.code === 'EACCES') console.error(`Pas le droit d'ouvrir le port ${err.port} (ports < 1024 : lancer par le service, voir docs/installation.md)`);
  else console.error(`Démarrage impossible : ${err.message}`);
  process.exit(1);
}
