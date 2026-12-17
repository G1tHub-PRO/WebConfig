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
 * Nettoie le texte reçu du switch : fins de ligne Cisco (\r\n), séquences
 * d'échappement du terminal (couleurs, curseur) et autres caractères de
 * contrôle invisibles qui empêcheraient de reconnaître le prompt.
 */
function nettoyerTexte(brut) {
  return brut
    .replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '') // séquences ANSI (ESC [ ...)
    .replace(/\r/g, '')
    .replace(/[\x00-\x08\x0b-\x1f\x7f]/g, ''); // autres caractères de contrôle
}

/**
 * Crée un lecteur qui accumule les données du flux et permet d'attendre le prompt.
 * @param {import('node:stream').Duplex} flux
 * @param {number} delaiMs  temps max d'attente du prompt
 * @param {boolean} debug   affiche tout ce que le switch envoie (DEBUG_SSH=1)
 */
function creerLecteur(flux, delaiMs, debug) {
  let tampon = '';
  // Quand on attend le prompt : { echo, resoudre, rejeter, minuteur }
  // "echo" = la commande envoyée : le switch la réaffiche avant sa sortie.
  // On ne cherche le prompt qu'APRÈS cet écho, pour ne pas confondre avec
  // un ancien prompt resté dans le tampon.
  let attente = null;

  function terminer(erreur, texte) {
    const { resoudre, rejeter, minuteur } = attente;
    attente = null;
    clearTimeout(minuteur);
    if (erreur) rejeter(erreur);
    else resoudre(texte);
  }

  function verifier() {
    if (!attente) return;
    let texte = nettoyerTexte(tampon);
    if (attente.echo) {
      const position = texte.indexOf(attente.echo);
      if (position === -1) return; // écho pas encore reçu
      texte = texte.slice(position);
    }
    if (REGEX_MORE.test(texte)) {
      flux.write(' '); // page suivante
      return;
    }
    if (REGEX_PROMPT.test(texte)) {
      tampon = '';
      terminer(null, texte);
    } else if (REGEX_PROMPT_UTILISATEUR.test(texte)) {
      terminer(
        new ErreurSsh('Le switch est en mode utilisateur (prompt ">") : le compte SSH doit avoir "privilege 15"'),
      );
    }
  }

  flux.on('data', (morceau) => {
    if (debug) console.log('[SSH reçu]', JSON.stringify(morceau.toString('utf8')));
    tampon += morceau.toString('utf8');
    verifier();
  });

  return {
    /**
     * Attend le prompt et renvoie le texte reçu (à partir de l'écho de la commande).
     * @param {string|null} echo  commande envoyée, ou null pour le premier prompt
     */
    attendrePrompt(echo) {
      return new Promise((resoudre, rejeter) => {
        const minuteur = setTimeout(() => {
          // On joint la fin de ce qui a été reçu, pour comprendre le blocage
          const recu = nettoyerTexte(tampon).slice(-300);
          terminer(
            new ErreurDelai(`Pas de réponse du switch après ${delaiMs} ms (commande : ${echo ?? 'connexion'})`),
          );
          if (debug || recu) console.error('[SSH] fin du texte reçu avant le délai :', JSON.stringify(recu));
        }, delaiMs);
        attente = { echo, resoudre, rejeter, minuteur };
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
 * Prépare une session : attend le premier prompt et désactive la pagination.
 * Renvoie { envoyer(commandes) }, utilisable plusieurs fois sur le même flux
 * (session SSH gardée ouverte pour les débits en temps réel).
 *
 * @param {import('node:stream').Duplex} flux  flux "shell" ouvert sur le switch
 * @param {{ delaiMs?: number, debug?: boolean }} options  debug : affiche ce que le switch envoie
 */
export async function ouvrirDialogue(flux, { delaiMs = 15000, debug = false } = {}) {
  const lecteur = creerLecteur(flux, delaiMs, debug);

  // 1. Attendre le premier prompt (après la bannière).
  // Certains IOS n'affichent le prompt qu'après un appui sur Entrée :
  // si rien n'arrive au bout de 2 s, on envoie un retour à la ligne.
  const relance = setTimeout(() => flux.write('\n'), 2000);
  try {
    await lecteur.attendrePrompt(null);
  } finally {
    clearTimeout(relance);
  }

  // 2. Désactiver la pagination pour recevoir les "show" en entier
  flux.write('terminal length 0\n');
  await lecteur.attendrePrompt('terminal length 0');

  /**
   * Envoie les commandes une par une et renvoie leurs sorties.
   * S'arrête à la première erreur IOS (et revient en mode privilégié avec "end").
   * @returns {Promise<{ commande: string, sortie: string }[]>}
   */
  async function envoyer(commandes) {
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
  return { envoyer };
}

/**
 * Ouvre le dialogue, envoie les commandes et renvoie leurs sorties.
 * @param {import('node:stream').Duplex} flux
 * @param {string[]} commandes
 * @param {{ delaiMs?: number, debug?: boolean }} options
 */
export async function dialoguer(flux, commandes, options) {
  const dialogue = await ouvrirDialogue(flux, options);
  return dialogue.envoyer(commandes);
}
