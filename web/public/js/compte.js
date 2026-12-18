// Compte connecté : bouton en haut de la page, fenêtre "Compte" avec
//   - changer son mot de passe ;
//   - (admin) les comptes du site : créer, nouveau mot de passe, supprimer ;
//   - se déconnecter.

import { el } from './dom.js';
import { maintenirPourConfirmer } from './interactions.js';

async function appeler(methode, chemin, corps) {
  const r = await fetch(chemin, {
    method: methode,
    headers: corps ? { 'Content-Type': 'application/json' } : {},
    body: corps ? JSON.stringify(corps) : undefined,
  });
  if (r.status === 401) {
    location.replace('connexion.html');
    throw new Error('Session expirée');
  }
  const json = r.status === 204 ? {} : await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(json.erreur ?? `Erreur ${r.status}`);
  return json;
}

/**
 * @param {HTMLButtonElement} bouton  bouton du haut de page (affiche le nom)
 * @param {HTMLDialogElement} dialogue
 * @param {{ nom: string, role: string }} moi
 * @param {object} journal
 */
export function brancherCompte(bouton, dialogue, moi, journal) {
  bouton.textContent = moi.nom;
  bouton.title = moi.role === 'admin' ? 'Compte admin' : 'Compte utilisateur';
  bouton.dataset.role = moi.role;
  bouton.addEventListener('click', () => {
    remplir();
    dialogue.showModal();
  });

  function message(noeud, texte, ok = false) {
    noeud.textContent = texte;
    noeud.classList.toggle('form-message--ok', ok);
    noeud.classList.toggle('form-message--erreur', !ok);
  }

  function remplir() {
    const fermer = el('button', { type: 'button', class: 'bouton', onclick: () => dialogue.close() }, 'Fermer');
    const deconnexion = el('button', {
      type: 'button',
      class: 'bouton bouton--fort',
      onclick: async () => {
        await fetch('session', { method: 'DELETE' }).catch(() => {});
        location.replace('connexion.html');
      },
    }, 'Se déconnecter');

    dialogue.replaceChildren(
      el('header', { class: 'compte__entete' },
        el('h2', {}, moi.nom),
        el('span', { class: `compte__role compte__role--${moi.role}` }, moi.role),
        fermer),
      formulaireMotDePasse(),
      moi.role === 'admin' ? sectionComptes() : null,
      el('p', { class: 'compte__pied' }, deconnexion),
    );
  }

  /** Changer son propre mot de passe : l'ancien est demandé. */
  function formulaireMotDePasse() {
    const retour = el('p', { class: 'form-message', role: 'status' });
    const form = el('form', { class: 'compte__form', autocomplete: 'off' },
      el('h3', {}, 'Mon mot de passe'),
      el('label', {}, 'Mot de passe actuel', el('input', { name: 'ancien', type: 'password', required: true, autocomplete: 'current-password' })),
      el('label', {}, 'Nouveau (10 caractères minimum)', el('input', { name: 'nouveau', type: 'password', required: true, minlength: 10, maxlength: 128, autocomplete: 'new-password' })),
      el('label', {}, 'Le retaper', el('input', { name: 'encore', type: 'password', required: true, autocomplete: 'new-password' })),
      el('button', { type: 'submit', class: 'bouton' }, 'Changer'),
      retour,
    );
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const { ancien, nouveau, encore } = form.elements;
      if (nouveau.value !== encore.value) return message(retour, 'Les deux nouveaux mots de passe sont différents');
      try {
        await appeler('PUT', 'session/mot-de-passe', { ancien: ancien.value, nouveau: nouveau.value });
        form.reset();
        message(retour, 'Mot de passe changé. Les autres appareils connectés avec ce compte sont déconnectés.', true);
        journal.notif('WEB', 'COMPTE', `${moi.nom} : mot de passe changé`);
      } catch (err) {
        message(retour, err.message);
      }
    });
    return form;
  }

  /** Admin : liste des comptes, création, nouveau mot de passe, suppression. */
  function sectionComptes() {
    const liste = el('ul', { class: 'compte__liste' }, el('li', {}, 'Lecture des comptes…'));
    const retour = el('p', { class: 'form-message', role: 'status' });

    async function charger() {
      try {
        const comptes = await appeler('GET', 'comptes');
        liste.replaceChildren(...comptes.map(ligne));
      } catch (err) {
        liste.replaceChildren(el('li', {}, err.message));
      }
    }

    function ligne(c) {
      const enfants = [
        el('span', { class: 'compte__nom' }, c.nom),
        el('span', { class: `compte__role compte__role--${c.role}` }, c.role),
      ];
      if (c.nom !== moi.nom) {
        const nouveau = el('button', { type: 'button', class: 'bouton bouton--petit' }, 'Nouveau mot de passe');
        nouveau.addEventListener('click', () => {
          const champ = el('input', { type: 'password', minlength: 10, maxlength: 128, required: true, autocomplete: 'new-password', 'aria-label': `Nouveau mot de passe de ${c.nom}` });
          const form = el('form', { class: 'compte__reset' }, champ, el('button', { type: 'submit', class: 'bouton bouton--petit' }, 'Valider'));
          form.addEventListener('submit', async (e) => {
            e.preventDefault();
            try {
              await appeler('PUT', `comptes/${encodeURIComponent(c.nom)}/mot-de-passe`, { motDePasse: champ.value });
              message(retour, `Mot de passe de ${c.nom} changé : ses sessions ouvertes sont fermées.`, true);
              journal.notif('WEB', 'COMPTE', `${c.nom} : nouveau mot de passe donné par ${moi.nom}`);
              charger();
            } catch (err) {
              message(retour, err.message);
            }
          });
          nouveau.replaceWith(form);
          champ.focus();
        });
        const supprimer = el('button', { type: 'button', class: 'bouton bouton--petit bouton--danger', title: 'Maintenir pour supprimer' }, 'Supprimer');
        maintenirPourConfirmer(supprimer, {
          duree: 1000,
          action: async () => {
            try {
              await appeler('DELETE', `comptes/${encodeURIComponent(c.nom)}`);
              message(retour, `Compte ${c.nom} supprimé.`, true);
              journal.notif('WEB', 'COMPTE', `${c.nom} supprimé par ${moi.nom}`);
              charger();
            } catch (err) {
              message(retour, err.message);
            }
          },
        });
        enfants.push(el('span', { class: 'compte__actions' }, nouveau, supprimer));
      } else {
        enfants.push(el('span', { class: 'compte__actions compte__vous' }, 'vous'));
      }
      return el('li', {}, ...enfants);
    }

    const ajout = el('form', { class: 'compte__form compte__form--ajout', autocomplete: 'off' },
      el('h3', {}, 'Nouveau compte'),
      el('label', {}, 'Identifiant', el('input', { name: 'nom', required: true, maxlength: 32, pattern: '[A-Za-z0-9._\\-]{2,32}', autocomplete: 'off' })),
      el('label', {}, 'Mot de passe (10 min.)', el('input', { name: 'motDePasse', type: 'password', required: true, minlength: 10, maxlength: 128, autocomplete: 'new-password' })),
      el('label', {}, 'Rôle',
        el('select', { name: 'role' },
          el('option', { value: 'utilisateur' }, 'utilisateur : ports et write memory'),
          el('option', { value: 'admin' }, 'admin : tout'))),
      el('button', { type: 'submit', class: 'bouton bouton--fort' }, 'Créer'),
    );
    ajout.addEventListener('submit', async (e) => {
      e.preventDefault();
      const { nom, motDePasse, role } = ajout.elements;
      try {
        const c = await appeler('POST', 'comptes', { nom: nom.value.trim(), motDePasse: motDePasse.value, role: role.value });
        ajout.reset();
        message(retour, `Compte ${c.nom} (${c.role}) créé.`, true);
        journal.notif('WEB', 'COMPTE', `${c.nom} (${c.role}) créé par ${moi.nom}`);
        charger();
      } catch (err) {
        message(retour, err.message);
      }
    });

    charger();
    return el('section', { class: 'compte__comptes' },
      el('h3', {}, 'Comptes du site'),
      el('p', { class: 'aide' }, 'Utilisateur : voit les switchs, règle les ports (sauf ports protégés) et fait write memory. Admin : tout, y compris la console, la config, les VLAN, les boucles, les switchs et les comptes.'),
      liste,
      retour,
      ajout,
    );
  }
}
