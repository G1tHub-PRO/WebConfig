// Fenêtre CONSOLE (ouverte par le port console de la façade) : quatre onglets
//   Lire       la running-config, colorée, les interfaces sont des liens
//   Éditer     la running-config modifiable : seules les lignes changées partent
//   Commandes  des commandes IOS tapées à la main, filtrées par l'API
//   Réglages   nom, IP de gestion, passerelle, bannière
// Toujours sombre : c'est un terminal, dans les deux thèmes.

import { el } from './dom.js';
import { couleurVlan } from './couleurs.js';
import { maintenirPourConfirmer } from './interactions.js';
import { INVITES, modeApres, suggerer } from './suggestions.js';

const ONGLETS = [
  ['lire', 'Lire'],
  ['editer', 'Éditer'],
  ['commandes', 'Commandes'],
  ['reglages', 'Réglages'],
];

/**
 * @param {object} o
 * @param {HTMLDialogElement} o.dialogue
 * @param {object} o.api
 * @param {(nom: string, travail: () => Promise) => Promise} o.avecSsh  fait clignoter la LED SYST
 * @param {object} o.journal
 * @param {(nom: string) => void} o.apresModification  compte la modif et relit le switch
 * @param {(nom: string, port: string) => void} o.ouvrirPort
 * @param {() => object} o.protections  { vlanGestion, ... }
 * @param {(nom: string) => {ports: string[], vlans: object[]}} o.contexte  ports et VLAN connus du switch (suggestions)
 * @returns {(nom: string, onglet?: string) => void}  ouvre la console
 */
export function creerConsole({ dialogue, api, avecSsh, journal, apresModification, ouvrirPort, protections, contexte }) {
  const titre = dialogue.querySelector('#console-titre');
  const barre = dialogue.querySelector('#console-onglets');
  const panneau = dialogue.querySelector('#console-panneau');
  dialogue.querySelector('#console-fermer').addEventListener('click', () => dialogue.close());

  const etat = { nom: null, config: null, erreur: null, onglet: 'lire', historique: [], messageEdition: '' };

  async function lireConfig() {
    etat.config = null;
    etat.erreur = null;
    // L'onglet Commandes n'affiche pas la config : on ne le redessine pas, sinon le texte
    // en cours de frappe serait perdu quand la lecture se termine
    if (etat.onglet !== 'commandes') afficher();
    try {
      etat.config = (await avecSsh(etat.nom, () => api.config(etat.nom))).config;
    } catch (err) {
      etat.erreur = err.message;
    }
    if (etat.onglet !== 'commandes') afficher();
  }

  function choisirOnglet(id) {
    etat.onglet = id;
    afficher();
    panneau.querySelector('textarea, input')?.focus();
  }

  function afficher() {
    titre.textContent = `${etat.nom}# ${{ lire: 'show running-config', editer: 'configure (édition)', commandes: 'console', reglages: 'réglages' }[etat.onglet]}`;
    barre.replaceChildren(
      ...ONGLETS.map(([id, libelle]) =>
        el(
          'button',
          {
            type: 'button',
            role: 'tab',
            class: 'onglet',
            'aria-selected': String(id === etat.onglet),
            onclick: () => choisirOnglet(id),
          },
          libelle,
        ),
      ),
    );
    // Les commandes ne demandent pas la config : le reste l'attend
    if (etat.onglet !== 'commandes') {
      if (etat.erreur) return panneau.replaceChildren(el('pre', { class: 'console__texte' }, `% ${etat.erreur}`));
      if (etat.config === null) return panneau.replaceChildren(el('pre', { class: 'console__texte' }, 'Lecture en SSH…'));
    }
    const construire = { lire: panneauLire, editer: panneauEditer, commandes: panneauCommandes, reglages: panneauReglages };
    panneau.replaceChildren(construire[etat.onglet]());
  }

  // ---------------------------------------------------------------- Lire
  function panneauLire() {
    return el('pre', { class: 'console__texte' }, colorerConfig(etat.config));
  }

  /** Les "interface FastEthernet0/x" deviennent des liens, les VLAN prennent leur couleur. */
  function colorerConfig(config) {
    return config.split(/\r?\n/).map((ligne) => {
      const iface = /^interface ((?:Fast|Gigabit|TenGigabit)Ethernet)([\d/]+)$/.exec(ligne);
      if (iface) {
        const court = `${{ FastEthernet: 'Fa', GigabitEthernet: 'Gi', TenGigabitEthernet: 'Te' }[iface[1]]}${iface[2]}`;
        return el(
          'button',
          {
            type: 'button',
            class: 'ligne-config ligne-config--interface',
            onclick: () => {
              dialogue.close();
              ouvrirPort(etat.nom, court);
            },
          },
          ligne,
        );
      }
      const vlan = /^(vlan |\s*switchport access vlan )(\d+)/.exec(ligne);
      if (vlan) return el('span', { class: 'ligne-config', style: { '--cordon': couleurVlan(vlan[2]).hex } }, ligne);
      return el('span', { class: `ligne-config${ligne.startsWith('!') ? ' ligne-config--sep' : ''}` }, ligne);
    });
  }

  // ---------------------------------------------------------------- Éditer
  function panneauEditer() {
    const editeur = el('textarea', {
      class: 'console__editeur',
      spellcheck: 'false',
      autocapitalize: 'off',
      'aria-label': 'running-config modifiable',
    });
    editeur.value = etat.config;
    const apercu = el('pre', { class: 'console__apercu' }, 'Modifier le texte, puis « Voir les lignes à envoyer ».');
    // Le message survit au rechargement de la config après un envoi
    const message = el('p', { class: 'console__message console__message--ok', role: 'status' }, etat.messageEdition);
    etat.messageEdition = '';
    let lignesPretes = null; // aperçu valide pour le texte actuel

    editeur.addEventListener('input', () => {
      lignesPretes = null;
      envoyer.disabled = true;
    });

    const voir = el('button', { type: 'button', class: 'bouton' }, 'Voir les lignes à envoyer');
    voir.addEventListener('click', async () => {
      message.textContent = '';
      try {
        const { lignes } = await api.apercuConfig(etat.nom, etat.config, editeur.value);
        lignesPretes = lignes;
        apercu.textContent = lignes.length ? ['configure terminal', ...lignes, 'end'].join('\n') : 'Aucun changement.';
        envoyer.disabled = lignes.length === 0;
      } catch (err) {
        apercu.textContent = `% ${err.message}`;
        apercu.classList.add('console__apercu--refus');
        return;
      }
      apercu.classList.remove('console__apercu--refus');
    });

    const envoyer = el('button', { type: 'button', class: 'bouton bouton--fort', disabled: true }, 'Maintenir pour envoyer');
    maintenirPourConfirmer(envoyer, {
      duree: 1000,
      action: async () => {
        if (!lignesPretes?.length) return;
        envoyer.disabled = true;
        try {
          const reponse = await avecSsh(etat.nom, () => api.envoyerConfig(etat.nom, etat.config, editeur.value));
          journal.notif('CONFIG', 'EDITION', `${etat.nom} : ${reponse.lignes.length} ligne(s) envoyée(s) (${reponse.blocs.join(', ')})`);
          apresModification(etat.nom);
          etat.messageEdition = `Envoyé : ${reponse.lignes.length} ligne(s). Le texte ci-contre est la nouvelle running-config.`;
          await lireConfig();
        } catch (err) {
          message.classList.remove('console__message--ok');
          message.textContent = `% ${err.message}`;
          envoyer.disabled = false;
        }
      },
    });
    const annuler = el('button', { type: 'button', class: 'bouton bouton--discret' }, 'Annuler mes changements');
    annuler.addEventListener('click', () => {
      editeur.value = etat.config;
      editeur.dispatchEvent(new Event('input'));
      apercu.textContent = 'Changements annulés.';
    });

    return el(
      'div',
      { class: 'console__edition' },
      editeur,
      el(
        'div',
        { class: 'console__cote' },
        el('p', { class: 'console__aide' }, 'Seules les lignes changées sont envoyées. Les ports et VLAN protégés, les comptes et les mots de passe ne peuvent pas être modifiés ici.'),
        el('div', { class: 'console__boutons' }, voir, envoyer, annuler),
        apercu,
        message,
      ),
    );
  }

  // ---------------------------------------------------------------- Commandes
  function panneauCommandes() {
    const sortie = el('pre', { class: 'console__texte console__historique', 'aria-live': 'polite' });
    const ecrire = () => {
      sortie.replaceChildren(
        ...etat.historique.map(({ texte, classe }) => el('span', { class: `ligne-config ${classe ?? ''}` }, texte)),
      );
      sortie.scrollTop = sortie.scrollHeight;
    };
    if (etat.historique.length === 0) {
      etat.historique.push({
        texte: '! Permis : show, ping, traceroute, configure terminal puis la config.\n! Bloqués : reload, erase, copy, write, username, enable, line, crypto...\n! Ports et VLAN protégés intouchables. Ctrl + Entrée pour envoyer.\n! Suggestions pendant la frappe : Tab pour compléter, flèches pour choisir.',
        classe: 'ligne-config--sep',
      });
    }
    ecrire();

    const saisie = el('textarea', {
      class: 'console__saisie',
      rows: 3,
      spellcheck: 'false',
      autocapitalize: 'off',
      placeholder: 'show vlan brief',
      'aria-label': 'Commandes IOS, une par ligne',
    });
    const bouton = el('button', { type: 'submit', class: 'bouton bouton--fort' }, 'Envoyer');
    const invite = el('span', { class: 'console__prompt' }, `${etat.nom}#`);
    const liste = el('div', { class: 'suggestions', role: 'listbox', id: 'console-suggestions', hidden: true });
    const form = el(
      'form',
      { class: 'console__ligne' },
      invite,
      el('div', { class: 'console__zone' }, liste, saisie),
      bouton,
    );
    saisie.setAttribute('aria-controls', 'console-suggestions');
    saisie.setAttribute('aria-autocomplete', 'list');

    // ---- Suggestions pendant la frappe
    const propositions = { options: [], choix: 0, debut: 0 };

    function contexteSwitch() {
      const p = protections() ?? {};
      return { ...(contexte?.(etat.nom) ?? {}), protegees: p.interfaces ?? [], vlansProteges: p.vlans ?? [] };
    }

    function majSuggestions() {
      const avant = saisie.value.slice(0, saisie.selectionStart);
      // L'invite suit le mode de la ligne où se trouve le curseur, comme sur le switch
      invite.textContent = `${etat.nom}${INVITES[modeApres(avant.split('\n').slice(0, -1))]}`;
      if (document.activeElement !== saisie || saisie.selectionStart !== saisie.selectionEnd) return fermerSuggestions();
      const r = suggerer(avant, contexteSwitch());
      propositions.options = r.options;
      propositions.debut = r.debut;
      propositions.choix = Math.min(propositions.choix, Math.max(0, r.options.length - 1));
      if (!r.options.length && !r.syntaxe) return fermerSuggestions();
      liste.replaceChildren(
        ...(r.syntaxe ? [el('p', { class: 'suggestions__syntaxe' }, r.syntaxe)] : []),
        ...r.options.map((o, i) =>
          el(
            'div',
            {
              class: `suggestions__option${i === propositions.choix ? ' suggestions__option--choisie' : ''}${o.protege ? ' suggestions__option--protege' : ''}`,
              role: 'option',
              id: `suggestion-${i}`,
              'aria-selected': String(i === propositions.choix),
              onmousedown: (e) => {
                e.preventDefault(); // garder le focus dans la saisie
                accepter(i);
              },
            },
            el('span', { class: 'suggestions__mot' }, el('b', {}, o.texte.slice(0, r.partiel.length)), o.texte.slice(r.partiel.length)),
            el('span', { class: 'suggestions__aide' }, o.aide ?? ''),
          ),
        ),
      );
      liste.hidden = false;
      if (r.options.length) saisie.setAttribute('aria-activedescendant', `suggestion-${propositions.choix}`);
      else saisie.removeAttribute('aria-activedescendant');
      liste.querySelector('.suggestions__option--choisie')?.scrollIntoView({ block: 'nearest' });
    }

    function fermerSuggestions() {
      liste.hidden = true;
      propositions.options = [];
      saisie.removeAttribute('aria-activedescendant');
    }

    /** Remplace le mot en cours par la suggestion, puis une espace si la commande continue. */
    function accepter(i) {
      const o = propositions.options[i];
      if (!o) return;
      const curseur = saisie.selectionStart;
      const avant = saisie.value.slice(0, propositions.debut) + o.texte + (o.suite ? ' ' : '');
      saisie.value = avant + saisie.value.slice(curseur).replace(/^\S*/, '');
      saisie.setSelectionRange(avant.length, avant.length);
      propositions.choix = 0;
      majSuggestions();
    }

    saisie.addEventListener('input', () => {
      propositions.choix = 0;
      majSuggestions();
    });
    saisie.addEventListener('click', majSuggestions);
    saisie.addEventListener('focus', majSuggestions);
    saisie.addEventListener('blur', fermerSuggestions);

    saisie.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
        e.preventDefault();
        fermerSuggestions();
        form.requestSubmit();
        return;
      }
      const ouverte = !liste.hidden && propositions.options.length > 0;
      if (e.key === 'Tab' && ouverte && !e.shiftKey) {
        e.preventDefault();
        accepter(propositions.choix);
      } else if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && ouverte) {
        e.preventDefault();
        const nb = propositions.options.length;
        propositions.choix = (propositions.choix + (e.key === 'ArrowDown' ? 1 : nb - 1)) % nb;
        majSuggestions();
      } else if (e.key === 'Escape' && !liste.hidden) {
        e.preventDefault(); // ferme la liste, pas la fenêtre
        e.stopPropagation();
        fermerSuggestions();
      } else if (e.key === 'ArrowLeft' || e.key === 'ArrowRight' || e.key === 'Home' || e.key === 'End') {
        requestAnimationFrame(majSuggestions);
      } else if (e.key === 'Enter') {
        // Nouvelle ligne : le mode peut changer (conf t, int ...), on recalcule après la frappe
        requestAnimationFrame(majSuggestions);
      }
    });
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const texte = saisie.value.trim();
      if (!texte) return;
      bouton.disabled = true;
      try {
        const { resultats } = await avecSsh(etat.nom, () => api.commandes(etat.nom, texte));
        for (const { commande, sortie: s } of resultats) {
          etat.historique.push({ texte: `${etat.nom}# ${commande}`, classe: 'ligne-config--commande' });
          if (s) etat.historique.push({ texte: s });
        }
        saisie.value = '';
        invite.textContent = `${etat.nom}#`;
        // Entrée en config : la running-config a pu changer
        if (resultats.some(({ commande }) => /^conf/i.test(commande))) {
          journal.notif('CONFIG', 'CONSOLE', `${etat.nom} : ${resultats.length} commande(s) envoyée(s) depuis la console`);
          apresModification(etat.nom);
          etat.config = null;
          lireConfig();
        }
      } catch (err) {
        etat.historique.push({ texte: `% WebConfig : ${err.message}`, classe: 'ligne-config--refus' });
      } finally {
        bouton.disabled = false;
        ecrire();
        saisie.focus();
      }
    });
    return el('div', { class: 'console__commandes' }, sortie, form);
  }

  // ---------------------------------------------------------------- Réglages
  function panneauReglages() {
    const vlanGestion = protections()?.vlanGestion ?? 99;
    const actuel = lireReglages(etat.config, vlanGestion);
    const champ = (nom, libelle, valeur, attributs = {}) =>
      el(
        'label',
        { class: 'console__champ' },
        libelle,
        el('input', { type: 'text', name: nom, value: valeur ?? '', spellcheck: 'false', autocomplete: 'off', ...attributs }),
      );
    const motifIp = '\\d{1,3}(\\.\\d{1,3}){3}';
    const avertissement = el('p', { class: 'console__message', hidden: true },
      "Changer l'IP de gestion coupe la connexion de l'API à ce switch : il faudra le joindre à la nouvelle adresse.");
    const message = el('p', { class: 'console__message', role: 'status' });
    const bouton = el('button', { type: 'submit', class: 'bouton bouton--fort' }, 'Appliquer');
    const form = el(
      'form',
      { class: 'console__reglages' },
      champ('hostname', 'Nom (hostname)', actuel.hostname, { pattern: '[A-Za-z][A-Za-z0-9\\-]{0,62}', required: true }),
      el(
        'div',
        { class: 'console__deux' },
        champ('ip', `IP de gestion (interface Vlan${vlanGestion})`, actuel.ip, { pattern: motifIp }),
        champ('masque', 'Masque', actuel.masque, { pattern: motifIp }),
      ),
      champ('passerelle', 'Passerelle (ip default-gateway)', actuel.passerelle, { pattern: motifIp }),
      champ('banniere', 'Bannière (banner motd, une ligne, sans #)', actuel.banniere, { maxlength: 200, pattern: "[A-Za-z0-9 _.,:;!'\\(\\)\\/@=+*\\-]*" }),
      avertissement,
      el('div', { class: 'console__boutons' }, bouton),
      message,
    );

    // Seuls les champs modifiés sont envoyés
    const lire = () => {
      const v = Object.fromEntries(new FormData(form));
      const reglages = {};
      if (v.hostname !== (actuel.hostname ?? '')) reglages.hostname = v.hostname;
      if (v.ip !== (actuel.ip ?? '') || v.masque !== (actuel.masque ?? '')) reglages.gestion = { ip: v.ip, masque: v.masque };
      if (v.passerelle !== (actuel.passerelle ?? '')) reglages.passerelle = v.passerelle;
      if (v.banniere !== (actuel.banniere ?? '')) reglages.banniere = v.banniere;
      return reglages;
    };
    const ipChange = () => lire().gestion !== undefined;
    form.addEventListener('input', () => {
      avertissement.hidden = !ipChange();
      bouton.textContent = ipChange() ? "Maintenir pour changer l'IP" : 'Appliquer';
    });

    const appliquer = async () => {
      const reglages = lire();
      if (Object.keys(reglages).length === 0) {
        message.textContent = 'Rien à changer.';
        return;
      }
      bouton.disabled = true;
      try {
        const reponse = await avecSsh(etat.nom, () => api.systeme(etat.nom, reglages));
        journal.notif('SYS', 'REGLAGES', `${etat.nom} : ${reponse.commandes.slice(1, -1).join(' ; ')}`);
        apresModification(etat.nom);
        if (reponse.avertissement) journal.erreur('SYS', 'IP', reponse.avertissement);
        await lireConfig();
      } catch (err) {
        message.textContent = `% ${err.message}`;
      } finally {
        bouton.disabled = false;
      }
    };
    maintenirPourConfirmer(bouton, { duree: 1200, quand: ipChange, action: appliquer });
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      if (!ipChange()) appliquer();
    });
    return form;
  }

  return function ouvrir(nom, onglet = 'lire') {
    if (etat.nom !== nom) etat.historique = [];
    etat.nom = nom;
    etat.onglet = onglet;
    if (!dialogue.open) dialogue.showModal();
    lireConfig();
  };
}

/** Valeurs actuelles lues dans la running-config. */
export function lireReglages(config, vlanGestion) {
  const hostname = /^hostname (\S+)/m.exec(config)?.[1];
  const passerelle = /^ip default-gateway (\S+)/m.exec(config)?.[1];
  const bloc = new RegExp(`^interface Vlan${vlanGestion}\\n((?: .*\\n?)*)`, 'm').exec(config.replace(/\r/g, ''));
  const adresse = bloc && /^ ip address (\S+) (\S+)/m.exec(bloc[1]);
  const banniere = /^banner motd (\^C|.)([\s\S]*?)\1/m.exec(config)?.[2].replace(/\s*\n\s*/g, ' ').trim();
  return { hostname, ip: adresse?.[1], masque: adresse?.[2], passerelle, banniere };
}
