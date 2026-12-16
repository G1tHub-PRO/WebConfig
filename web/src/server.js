// Point d'entrée du serveur web : lit le .env et démarre l'écoute.
//   npm start

import 'dotenv/config';
import { creerApp } from './app.js';
import { lireConfig } from './config.js';

let config;
try {
  config = lireConfig();
} catch (err) {
  console.error(`Configuration invalide : ${err.message}`);
  process.exit(1);
}

const app = creerApp(config);
app.listen(config.port, config.hote, () => {
  console.log(`Serveur web WebConfig sur http://${config.hote}:${config.port}`);
  console.log(`API relayée : ${config.apiUrl}${config.cleApi ? ' (avec clé)' : ''}`);
});
