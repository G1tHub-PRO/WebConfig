// Choix du protocole de chaque switch : SSH (par défaut) ou Telnet.
// Les deux renvoient une session de même forme { envoyer, fermer, fermee }.

import { ouvrirSessionSsh } from './ssh/connexion.js';
import { ouvrirSessionTelnet } from './telnet/connexion.js';

/** Ouvre une session gardée ouverte (débits en temps réel). */
export function ouvrirSession(sw, ssh) {
  return sw.protocole === 'telnet' ? ouvrirSessionTelnet(sw, ssh) : ouvrirSessionSsh(sw, ssh);
}

/** Se connecte, exécute les commandes, ferme, et renvoie leurs sorties. */
export async function executerCommandes(sw, commandes, ssh) {
  const session = await ouvrirSession(sw, ssh);
  // Si la session se coupe pendant l'envoi, on le signale au lieu d'attendre le délai
  const coupure = session.fermee.then((err) => Promise.reject(err));
  try {
    return await Promise.race([session.envoyer(commandes), coupure]);
  } finally {
    coupure.catch(() => {});
    session.fermer();
  }
}
