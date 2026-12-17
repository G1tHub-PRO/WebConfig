// Création de l'application Express.
// La fonction "executer" (qui parle aux switchs) est passée en paramètre :
// en production c'est la vraie connexion SSH, dans les tests un faux switch.

import express from 'express';
import { verifierCleApi } from './middlewares/auth.js';
import { gererErreurs } from './middlewares/erreurs.js';
import { routesSwitchs } from './routes/switchs.js';

/**
 * @param {object} config
 * @param {Function} executer  executer(sw, commandes)
 * @param {object} [surveillance]  débits en temps réel (voir debits.js), absent = route désactivée
 */
export function creerApp(config, executer, surveillance) {
  const app = express();
  app.disable('x-powered-by');
  // 200 ko : assez pour une running-config complète (édition de la config)
  app.use(express.json({ limit: '200kb' }));

  // Journal simple : méthode, URL, code de réponse, durée
  app.use((req, res, next) => {
    const debut = Date.now();
    res.on('finish', () => {
      console.log(`${new Date().toISOString()} ${req.method} ${req.originalUrl} ${res.statusCode} ${Date.now() - debut}ms`);
    });
    next();
  });

  // Route de santé, sans clé : permet de vérifier que le serveur tourne
  app.get('/api/sante', (req, res) => res.json({ statut: 'ok' }));

  // Si API_KEY est définie dans le .env, toutes les autres routes demandent la clé.
  // Si elle est vide, l'API est ouverte à toute machine qui peut joindre le serveur.
  if (config.cleApi) app.use('/api', verifierCleApi(config.cleApi));
  // Ports et VLAN protégés : l'interface s'en sert pour griser ce qui est intouchable
  app.get('/api/protections', (req, res) => {
    res.json({ interfaces: config.interfacesProtegees, vlans: config.vlanProteges, vlanGestion: config.vlanGestion });
  });
  app.use('/api/switchs', routesSwitchs(config, executer, surveillance));

  app.use((req, res) => res.status(404).json({ erreur: `Route inconnue : ${req.method} ${req.path}` }));
  app.use(gererErreurs);
  return app;
}
