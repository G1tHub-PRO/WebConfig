// Gestion centralisée des erreurs : transforme toute erreur en réponse JSON.
// Express 5 transmet automatiquement ici les erreurs des routes async.

import { ErreurApi } from '../erreurs.js';

export function gererErreurs(err, req, res, _next) {
  // JSON mal formé envoyé par le client
  if (err.type === 'entity.parse.failed') {
    return res.status(400).json({ erreur: 'Corps JSON mal formé' });
  }

  if (err instanceof ErreurApi) {
    if (err.statut >= 500) console.error(`[${req.method} ${req.originalUrl}] ${err.message}`);
    const corps = { erreur: err.message };
    if (err.details !== undefined) corps.details = err.details;
    return res.status(err.statut).json(corps);
  }

  // Erreur imprévue : on la journalise mais on ne renvoie pas les détails internes
  console.error(`[${req.method} ${req.originalUrl}]`, err);
  res.status(500).json({ erreur: 'Erreur interne du serveur API' });
}
