// Débits en temps réel.
//
// Les débits de "show interfaces" sont des moyennes IOS sur 5 minutes : trop lents
// pour voir un téléchargement commencer. Ici on lit toutes les ~2 s les compteurs
// d'octets bruts ("show interfaces counters") et on calcule :
//     débit (bit/s) = (octets maintenant - octets avant) x 8 / secondes écoulées
//
// Une seule session SSH par switch, gardée ouverte tant qu'au moins une page
// regarde ce switch, puis fermée. Une page qui se ferme = un abonné de moins.

import { analyserShowIntCounters } from './cisco/analyse.js';

const COMMANDE = 'show interfaces counters';

/**
 * @param {object} o
 * @param {(sw) => Promise<{ envoyer, fermer, fermee }>} o.ouvrirSession  session SSH persistante
 * @param {number} [o.periodeMs]   intervalle entre deux lectures
 * @param {number} [o.delaiFermetureMs]  session gardée un moment après le dernier abonné
 */
export function creerSurveillanceDebits({ ouvrirSession, periodeMs = 2000, delaiFermetureMs = 10_000 }) {
  const surveillances = new Map(); // nom du switch -> état

  function demarrer(sw) {
    const s = {
      sw,
      abonnes: new Set(),
      session: null,
      precedent: null, // { quand, octets: Map }
      minuteur: null,
      arret: null,
      erreurs: 0,
      fini: false,
    };
    surveillances.set(sw.nom, s);
    lire(s);
    return s;
  }

  function diffuser(s, evenement) {
    for (const abonne of s.abonnes) abonne(evenement);
  }

  async function lire(s) {
    if (s.fini) return;
    const debutLecture = Date.now();
    try {
      if (!s.session) {
        s.session = await ouvrirSession(s.sw);
        // Session coupée par le switch : on en rouvrira une au prochain tour
        s.session.fermee.then(() => {
          s.session = null;
          s.precedent = null;
        });
        if (s.fini) return s.session.fermer();
      }
      const [{ sortie }] = await s.session.envoyer([COMMANDE]);
      const quand = Date.now();
      const octets = analyserShowIntCounters(sortie);
      if (s.precedent) {
        const secondes = (quand - s.precedent.quand) / 1000;
        const ports = {};
        for (const [port, o] of octets) {
          const avant = s.precedent.octets.get(port);
          if (!avant) continue;
          const bps = (apres, av) =>
            apres === null || av === null || apres < av ? null : Math.round(((apres - av) * 8) / secondes);
          ports[port] = { entreeBps: bps(o.entree, avant.entree), sortieBps: bps(o.sortie, avant.sortie) };
        }
        diffuser(s, { type: 'debits', quand, periodeMs: Math.round(secondes * 1000), ports });
      }
      s.precedent = { quand, octets };
      s.erreurs = 0;
    } catch (err) {
      s.erreurs++;
      s.session?.fermer();
      s.session = null;
      s.precedent = null;
      diffuser(s, { type: 'erreur', message: err.message });
    }
    if (s.fini) return;
    // Après des erreurs, on espace les essais (2 s, 4 s, 8 s... 30 s max)
    const attente = s.erreurs ? Math.min(30_000, periodeMs * 2 ** s.erreurs) : Math.max(200, periodeMs - (Date.now() - debutLecture));
    s.minuteur = setTimeout(() => lire(s), attente);
  }

  function arreter(s) {
    s.fini = true;
    clearTimeout(s.minuteur);
    s.session?.fermer();
    surveillances.delete(s.sw.nom);
  }

  return {
    /**
     * Abonne une page aux débits d'un switch.
     * @param {object} sw
     * @param {(evenement) => void} recevoir
     * @returns {() => void}  désabonnement
     */
    abonner(sw, recevoir) {
      const s = surveillances.get(sw.nom) ?? demarrer(sw);
      clearTimeout(s.arret);
      s.abonnes.add(recevoir);
      return () => {
        s.abonnes.delete(recevoir);
        if (s.abonnes.size === 0) s.arret = setTimeout(() => arreter(s), delaiFermetureMs);
      };
    },
    /** Arrête tout (fin des tests, arrêt du serveur). */
    toutArreter() {
      for (const s of [...surveillances.values()]) {
        clearTimeout(s.arret);
        arreter(s);
      }
    },
  };
}
