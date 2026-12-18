// Sessions de connexion (en mémoire) et limite des essais de connexion.
//
// Une session = un jeton aléatoire de 256 bits, envoyé au navigateur dans un
// cookie HttpOnly (illisible par le JavaScript de la page) et SameSite=Strict
// (jamais envoyé par un autre site). Elle expire après 30 min sans activité,
// et au plus tard 8 h après la connexion. Redémarrer le serveur web déconnecte tout le monde.

import { randomBytes } from 'node:crypto';

export const COOKIE = 'webconfig_session';

export function creerSessions({ inactiviteMs = 30 * 60_000, dureeMaxMs = 8 * 3600_000, maintenant = Date.now } = {}) {
  const sessions = new Map();

  function valide(s, t) {
    return t - s.derniere < inactiviteMs && t - s.debut < dureeMaxMs;
  }

  // Ménage régulier des sessions expirées
  const menage = setInterval(() => {
    const t = maintenant();
    for (const [jeton, s] of sessions) if (!valide(s, t)) sessions.delete(jeton);
  }, 60_000);
  menage.unref();

  return {
    dureeMaxMs,
    creer({ nom, role }) {
      const jeton = randomBytes(32).toString('base64url');
      const t = maintenant();
      sessions.set(jeton, { nom, role, debut: t, derniere: t });
      return jeton;
    },
    /** La session du jeton (et on note l'activité), ou null. */
    lire(jeton) {
      const s = typeof jeton === 'string' ? sessions.get(jeton) : undefined;
      if (!s) return null;
      const t = maintenant();
      if (!valide(s, t)) {
        sessions.delete(jeton);
        return null;
      }
      s.derniere = t;
      return s;
    },
    supprimer(jeton) {
      sessions.delete(jeton);
    },
    /** Déconnecte toutes les sessions d'un compte (supprimé, mot de passe changé), sauf `garder`. */
    supprimerCompte(nom, garder) {
      for (const [jeton, s] of sessions) if (s.nom === nom && jeton !== garder) sessions.delete(jeton);
    },
    /** Nombre de sessions ouvertes. */
    nombre: () => sessions.size,
  };
}

/**
 * Limite les essais ratés : après `essais` échecs en `fenetreMs` pour une même clé
 * (adresse IP, ou identifiant), la clé est bloquée `blocageMs`.
 */
export function creerLimiteur({ essais = 5, fenetreMs = 15 * 60_000, blocageMs = 15 * 60_000, maintenant = Date.now } = {}) {
  const cles = new Map();
  return {
    /** Millisecondes restantes de blocage (0 = pas bloqué). */
    bloque(cle) {
      const e = cles.get(cle);
      if (!e?.jusqua) return 0;
      const reste = e.jusqua - maintenant();
      if (reste <= 0) {
        cles.delete(cle);
        return 0;
      }
      return reste;
    },
    echec(cle) {
      const t = maintenant();
      let e = cles.get(cle);
      if (!e || t - e.debut > fenetreMs) e = { debut: t, n: 0 };
      e.n += 1;
      if (e.n >= essais) e.jusqua = t + blocageMs;
      cles.set(cle, e);
      if (cles.size > 10_000) cles.delete(cles.keys().next().value); // pas de croissance sans fin
    },
    reussite(cle) {
      cles.delete(cle);
    },
  };
}

/** Lit un cookie dans l'en-tête Cookie. */
export function lireCookie(entete, nom) {
  for (const morceau of String(entete ?? '').split(';')) {
    const i = morceau.indexOf('=');
    if (i > 0 && morceau.slice(0, i).trim() === nom) return morceau.slice(i + 1).trim();
  }
  return null;
}
