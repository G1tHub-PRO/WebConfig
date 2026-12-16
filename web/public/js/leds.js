// État des LED de port, avec la même logique que la façade d'un 2960 Plus.
// Le bouton MODE du switch change ce que montrent les LED de port :
//   STAT  : verte = lien, verte qui clignote = trafic, orange = port bloqué
//           (err-disabled), vert/orange alterné = erreurs sur le lien, éteinte = pas de lien
//   DUPLX : verte = full duplex, éteinte = half duplex
//   SPEED : éteinte = 10 Mb/s, verte = 100 Mb/s, verte clignotante = 1000 Mb/s
// Ici la vitesse de clignotement suit l'utilisation réelle du port (débit / bande passante).

export const MODES = ['STAT', 'DUPLX', 'SPEED'];

/** Durée d'un clignotement (en secondes) selon le % d'utilisation, ou null = fixe. */
function dureeClignotement(port) {
  const pct = Math.max(port.utilisationEntreePct ?? 0, port.utilisationSortiePct ?? 0);
  if (!(pct > 0)) return null;
  if (pct >= 50) return 0.12;
  if (pct >= 10) return 0.25;
  if (pct >= 1) return 0.5;
  return 1.2;
}

/**
 * @param {object} port  un élément de GET /ports
 * @param {string} mode  'STAT' | 'DUPLX' | 'SPEED'
 * @returns {{ couleur: 'verte'|'orange'|'alternee'|'eteinte', duree: number|null }}
 */
export function etatLed(port, mode) {
  if (!port) return { couleur: 'eteinte', duree: null };
  const relie = port.statut === 'connected';

  if (mode === 'DUPLX') {
    return { couleur: relie && /full/i.test(port.duplex) ? 'verte' : 'eteinte', duree: null };
  }
  if (mode === 'SPEED') {
    if (!relie) return { couleur: 'eteinte', duree: null };
    if (/1000/.test(port.vitesse)) return { couleur: 'verte', duree: 0.5 };
    if (/100/.test(port.vitesse)) return { couleur: 'verte', duree: null };
    return { couleur: 'eteinte', duree: null };
  }

  // Mode STAT
  if (port.statut === 'err-disabled') return { couleur: 'orange', duree: null };
  if (!relie) return { couleur: 'eteinte', duree: null };
  if ((port.erreursCrc ?? 0) > 0 || (port.erreursEntree ?? 0) > 0) return { couleur: 'alternee', duree: 0.8 };
  return { couleur: 'verte', duree: dureeClignotement(port) };
}

/** Phrase courte qui explique la LED (bulle d'aide). */
export function expliquerLed(port, mode) {
  const { couleur, duree } = etatLed(port, mode);
  if (mode === 'DUPLX') return couleur === 'verte' ? 'full duplex' : 'half duplex ou pas de lien';
  if (mode === 'SPEED') {
    if (couleur === 'eteinte') return port?.statut === 'connected' ? '10 Mb/s' : 'pas de lien';
    return duree ? '1000 Mb/s' : '100 Mb/s';
  }
  if (couleur === 'orange') return 'port bloqué (err-disabled)';
  if (couleur === 'alternee') return 'lien avec erreurs';
  if (couleur === 'verte') return duree ? 'lien, trafic' : 'lien, pas de trafic';
  return port?.statut === 'disabled' ? 'désactivé (shutdown)' : 'pas de lien';
}
