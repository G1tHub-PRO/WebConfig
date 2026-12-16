// Dialogue avec l'interpréteur de commandes (CLI) d'un switch Cisco.
//
// Principe : on envoie une commande, puis on lit tout ce que le switch
// renvoie jusqu'à revoir le prompt ("SW1#", "SW1(config)#"...).
// Ce qui se trouve entre les deux est la sortie de la commande.
//
// Ce fichier ne dépend pas de ssh2 : il travaille sur n'importe quel flux
// (stream) qu'on peut lire et écrire. Les tests peuvent donc simuler un
// switch avec un faux flux, sans matériel.

import { ErreurCisco, ErreurDelai, ErreurSsh } from '../erreurs.js';

// Prompt en mode privilégié : "SW1#", "SW1(config)#", "SW1(config-if)#"...
const REGEX_PROMPT = /(?:^|\n)([A-Za-z0-9._-]+(?:\([a-z0-9-]+\))?)#\s*$/;
// Prompt en mode utilisateur ("SW1>") : l'utilisateur n'a pas le privilège 15
const REGEX_PROMPT_UTILISATEUR = /(?:^|\n)[A-Za-z0-9._-]+>\s*$/;
// Pagination (normalement désactivée par "terminal length 0")
const REGEX_MORE = / --More-- $/;
// Messages d'erreur IOS, toujours en début de ligne et commençant par "% "
const REGEX_ERREUR_IOS = /^\s*% ?(Invalid input|Incomplete command|Ambiguous command|Unknown command|Bad )/m;

/**
 * Crée un lecteur qui accumule les données du flux et permet d'attendre le prompt.
 * @param {import('node:stream').Duplex} flux
 * @param {number} delaiMs  temps max d'attente du prompt
 */
function creerLecteur(flux, delaiMs) {
  let tampon = '';
  let attente = null; // { resoudre, rejeter, minuteur } quand on attend le prompt

  function verifier() {
    if (!attente) return;
    // Normalise les fins de ligne Cisco (\r\n) et retire les caractères de contrôle
    const texte = tampon.replace(/\r/g, '');
    if (REGEX_MORE.test(texte)) {
      flux.write(' '); // page suivante
      return;
    }
    if (REGEX_PROMPT.test(texte)) {
      const { resoudre, minuteur } = attente;
      attente = null;
      clearTimeout(minuteur);
      tampon = '';
      resoudre(texte);
    } else if (REGEX_PROMPT_UTILISATEUR.test(texte)) {
      const { rejeter, minuteur } = attente;
      attente = null;
      clearTimeout(minuteur);
      rejeter(
        new ErreurSsh(
          'Le switch est en mode utilisateur (prompt ">") : le compte SSH doit avoir "privilege 15"',
        ),
      );
    }
  }

  flux.on('data', (morceau) => {
    tampon += morceau.toString('utf8');
    verifier();
  });

  return {
    /** Attend le prompt et renvoie tout le texte reçu avant lui (prompt compris). */
    attendrePrompt(commande) {
      return new Promise((resoudre, rejeter) => {
        const minuteur = setTimeout(() => {
          attente = null;
          rejeter(new ErreurDelai(`Pas de réponse du switch après ${delaiMs} ms (commande : ${commande})`));
        }, delaiMs);
        attente = { resoudre, rejeter, minuteur };
        verifier(); // le prompt est peut-être déjà arrivé
      });
    },
  };
}

/**
 * Retire de la sortie brute l'écho de la commande (1re ligne) et le prompt (dernière ligne).
 */
function nettoyerSortie(brut, commande) {
  const lignes = brut.split('\n');
  if (lignes.length > 0 && lignes[0].includes(commande)) lignes.shift();
  lignes.pop(); // le prompt
  return lignes.join('\n').trim();
}

/**
 * Envoie les commandes une par une et renvoie leurs sorties.
 * S'arrête à la première erreur IOS (et revient en mode privilégié avec "end").
 *
 * @param {import('node:stream').Duplex} flux  flux "shell" ouvert sur le switch
 * @param {string[]} commandes
 * @param {{ delaiMs?: number }} options
 * @returns {Promise<{ commande: string, sortie: string }[]>}
 */
export async function dialoguer(flux, commandes, { delaiMs = 15000 } = {}) {
  const lecteur = creerLecteur(flux, delaiMs);

  // 1. Attendre le premier prompt (après la bannière)
  await lecteur.attendrePrompt('connexion');

  // 2. Désactiver la pagination pour recevoir les "show" en entier
  flux.write('terminal length 0\n');
  await lecteur.attendrePrompt('terminal length 0');

  // 3. Envoyer les commandes
  const resultats = [];
  for (const commande of commandes) {
    flux.write(`${commande}\n`);
    const sortie = nettoyerSortie(await lecteur.attendrePrompt(commande), commande);

    if (REGEX_ERREUR_IOS.test(sortie)) {
      // On quitte le mode configuration pour laisser le switch propre
      flux.write('end\n');
      await lecteur.attendrePrompt('end').catch(() => {});
      throw new ErreurCisco(`Le switch a refusé la commande "${commande}"`, {
        commande,
        sortie,
        commandesReussies: resultats.map((r) => r.commande),
      });
    }
    resultats.push({ commande, sortie });
  }
  return resultats;
}
