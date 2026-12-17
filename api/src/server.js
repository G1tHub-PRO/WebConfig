// Point d'entrée : lit le .env, prépare la connexion SSH et lance le serveur.
//   npm start

import 'dotenv/config';
import { creerApp } from './app.js';
import { lireConfig } from './config.js';
import { executerCommandes, ouvrirSession } from './session.js';
import { creerSurveillanceDebits } from './debits.js';
import { avecFileAttente } from './ssh/file-attente.js';

let config;
try {
  config = lireConfig();
} catch (err) {
  console.error(`Configuration invalide : ${err.message}`);
  console.error('Copier api/.env.example en api/.env et le compléter.');
  process.exit(1);
}

// Connexion réelle (SSH, ou Telnet pour les switchs ajoutés ainsi), une requête à la fois par switch
const executer = avecFileAttente((sw, commandes) => executerCommandes(sw, commandes, config.ssh));

// Débits en temps réel : une session SSH gardée ouverte par switch regardé
const surveillance = creerSurveillanceDebits({
  ouvrirSession: (sw) => ouvrirSession(sw, config.ssh),
  periodeMs: config.periodeDebitsMs,
});

creerApp(config, executer, surveillance).listen(config.port, config.hote, () => {
  console.log(`Serveur API WebConfig en écoute sur http://${config.hote}:${config.port}`);
  if (!config.cleApi) console.log('Clé d\'API désactivée (API_KEY vide) : aucune authentification sur l\'API');
  console.log(`Switchs gérés : ${config.switchs.map((s) => `${s.nom} (${s.ip})`).join(', ')}`);
});
