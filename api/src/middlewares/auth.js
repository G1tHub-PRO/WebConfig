// Vérifie la clé d'API envoyée dans l'en-tête "X-API-Key".
// Seul le serveur web (qui connaît la clé) peut utiliser l'API.

import { timingSafeEqual } from 'node:crypto';

/** Compare deux textes en temps constant (évite de deviner la clé caractère par caractère). */
function egaux(a, b) {
  const tamponA = Buffer.from(a);
  const tamponB = Buffer.from(b);
  return tamponA.length === tamponB.length && timingSafeEqual(tamponA, tamponB);
}

export function verifierCleApi(cleAttendue) {
  return (req, res, next) => {
    const cle = req.get('X-API-Key');
    if (!cle || !egaux(cle, cleAttendue)) {
      return res.status(401).json({ erreur: 'Clé d\'API absente ou invalide (en-tête X-API-Key)' });
    }
    next();
  };
}
