// Bloc "Ponts et boucles" : les boucles trouvées sur le switch choisi.
// Un switch branché sur un port n'est pas signalé : seulement deux câbles qui
// mènent au même endroit, ou un port que le switch a coupé à cause d'une boucle.
//
// Chaque boucle est montrée comme une étiquette de consignation, celle qu'on
// accroche sur un port dans une vraie baie, avec le câble à couper.

import { el } from './dom.js';
import { maintenirPourConfirmer } from './interactions.js';

/**
 * @param {HTMLElement} conteneur
 * @param {object} actions  { choisirPort(port), couper(port), reactiver(port) } : promesses
 */
export function creerPanneauPonts(conteneur, actions) {
  let message = { texte: '', erreur: false };

  function dire(texte, erreur = false) {
    message = { texte, erreur };
    const p = conteneur.querySelector('.ponts__message');
    if (p) {
      p.textContent = texte;
      p.classList.toggle('form-message--erreur', erreur);
    }
  }

  async function lancer(travail, succes) {
    dire('Envoi au switch…');
    try {
      dire(succes(await travail()));
    } catch (err) {
      dire(err.message, true);
    }
  }

  function afficher({ sw, ponts, occupe, erreur }) {
    const cle = JSON.stringify([sw?.nom, ponts?.quand, occupe && !ponts, erreur]);
    if (conteneur.dataset.cle === cle) return;
    conteneur.dataset.cle = cle;

    if (!sw) return conteneur.replaceChildren(el('p', { class: 'aide' }, 'Choisir un switch dans la baie.'));
    if (!ponts) {
      return conteneur.replaceChildren(
        el('p', { class: 'aide' }, erreur ? `Lecture impossible : ${erreur}` : `Recherche de boucles sur ${sw.nom}…`),
      );
    }
    conteneur.replaceChildren(...[
      el('p', { class: 'ponts__quand' }, `${sw.nom} · lu à ${new Date(ponts.quand).toLocaleTimeString('fr-FR')}`),
      ...ponts.alertes.map((a) => el('p', { class: 'ponts__alerte' }, a)),
      ponts.boucles.length
        ? el('ul', { class: 'etiquettes' }, ponts.boucles.map(etiquette))
        : el('p', { class: 'ponts__rien' }, `Aucune boucle sur ${sw.nom}.`),
      el('p', { class: `form-message ponts__message ${message.erreur ? 'form-message--erreur' : ''}`, role: 'status' }, message.texte),
    ].filter(Boolean));
  }

  /** Une étiquette par boucle : les ports concernés et le câble à couper. */
  function etiquette(b) {
    const coupe = b.type === 'coupe';
    const ports = b.ports.flatMap((port, i) => [
      i ? el('span', { class: 'etiquette__entre', 'aria-hidden': 'true' }, '⇄') : null,
      el('button', { type: 'button', class: 'etiquette__port', onclick: () => actions.choisirPort(port), title: 'Voir ce port sur la façade' }, port),
    ]);
    let bouton = null;
    if (b.aReactiver) {
      bouton = el('button', { type: 'button', class: 'bouton bouton--petit', title: 'Maintenir : shutdown puis no shutdown' }, `Réactiver ${b.aReactiver}`);
      maintenirPourConfirmer(bouton, {
        duree: 900,
        action: () => lancer(() => actions.reactiver(b.aReactiver), (r) => `${b.aReactiver} réactivé. ${r.avertissement ?? ''}`),
      });
    } else if (b.aCouper) {
      bouton = el('button', { type: 'button', class: 'bouton bouton--petit bouton--danger', title: 'Maintenir : shutdown' }, `Couper ${b.aCouper}`);
      maintenirPourConfirmer(bouton, {
        duree: 900,
        action: () => lancer(() => actions.couper(b.aCouper), () => `${b.aCouper} coupé (shutdown) : la boucle est ouverte.`),
      });
    }
    return el(
      'li',
      { class: `etiquette etiquette--${coupe ? 'bloque' : 'boucle'}` },
      el('span', { class: 'etiquette__oeillet', 'aria-hidden': 'true' }),
      el('div', { class: 'etiquette__tete' }, el('span', { class: 'etiquette__niveau' }, coupe ? 'Coupé' : 'Boucle'), ports),
      el('p', { class: 'etiquette__texte' }, b.message),
      b.aCouper && !coupe ? el('p', { class: 'etiquette__conseil' }, `Câble à couper : ${b.aCouper}.`) : null,
      bouton ? el('p', { class: 'etiquette__boutons' }, bouton) : null,
    );
  }

  return {
    afficher,
    /** Oublie le message (changement de switch). */
    oublier() {
      message = { texte: '', erreur: false };
      conteneur.dataset.cle = '';
    },
  };
}
