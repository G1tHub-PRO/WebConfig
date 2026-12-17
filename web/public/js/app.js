// Programme principal de l'interface : garde l'état (switch choisi, ports,
// VLAN, modifications non sauvegardées) et relie les boutons aux appels d'API.

import { api } from './api.js';
import { el } from './dom.js';
import { chargerCouleurs, couleurParDefaut, couleurVlan, enregistrerCouleur, texteSur } from './couleurs.js';
import { creerUnite, dessinerCordons, mettreAJour } from './facade.js';
import { fichePlusieurs, fichePort, ficheSwitch } from './fiche.js';
import { MODES } from './leds.js';
import * as journal from './journal.js';
import { maintenirPourConfirmer } from './interactions.js';
import { brancherRecherche } from './recherche.js';
import { brancherTheme } from './theme.js';
import { brancherDisposition } from './disposition.js';
import { brancherTuto } from './tuto.js';
import { choisirCouleur } from './roue.js';

const RELECTURE_MS = 30_000; // relecture automatique des ports du switch choisi
let recherche = null; // recherche de port (branchée au démarrage)

const etat = {
  switchs: [], // [{ nom, ip, description }]
  actif: null, // nom du switch choisi
  donnees: new Map(), // nom -> { infos, ports: Map, occupe: nombre, enErreur }
  selection: new Set(), // ports choisis sur le switch actif (Ctrl + clic pour en ajouter)
  modeLed: 'STAT',
  nonSauve: new Map(), // nom -> nombre de modifications depuis le dernier write memory
  succes: null, // { sw, port, quand } : dernier réglage de port réussi (bouton "Appliqué")
};

const $ = (id) => document.getElementById(id);
const donneesDe = (nom) => {
  if (!etat.donnees.has(nom)) etat.donnees.set(nom, { infos: null, ports: null, occupe: 0, enErreur: null });
  return etat.donnees.get(nom);
};

// ------------------------------------------------------------------------
// Actions déclenchées depuis la façade
// ------------------------------------------------------------------------

const actions = {
  choisirSwitch(nom) {
    if (etat.actif !== nom) {
      etat.actif = nom;
      etat.selection.clear();
      const d = donneesDe(nom);
      if (!d.ports) chargerSwitch(nom);
    } else {
      etat.selection.clear(); // re-cliquer l'étiquette = revenir à la fiche du switch
    }
    afficher();
  },

  /** Clic sur un port. ajouter = Ctrl/Cmd enfoncé : ajoute ou retire le port de la sélection. */
  choisirPort(nomSwitch, nomPort, ajouter = false) {
    if (nomSwitch !== etat.actif) {
      actions.choisirSwitch(nomSwitch);
      ajouter = false; // la sélection ne mélange pas deux switchs
    }
    if (ajouter) {
      if (etat.selection.has(nomPort)) etat.selection.delete(nomPort);
      else etat.selection.add(nomPort);
    } else {
      etat.selection = new Set([nomPort]);
    }
    afficher();
    $('fiche').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  },

  changerModeLed() {
    etat.modeLed = MODES[(MODES.indexOf(etat.modeLed) + 1) % MODES.length];
    afficher();
  },

  ouvrirConsole,
};

// ------------------------------------------------------------------------
// Chargement des données (chaque appel = une session SSH côté API)
// ------------------------------------------------------------------------

/** Exécute une requête en faisant clignoter la LED SYST du switch. */
async function avecSsh(nom, travail) {
  const d = donneesDe(nom);
  d.occupe++;
  afficher();
  try {
    const resultat = await travail();
    d.enErreur = null;
    return resultat;
  } catch (err) {
    if (err.statut === 0 || err.statut >= 500) {
      // Problème de connexion (API arrêtée, switch injoignable, SSH refusé) : LED SYST orange
      d.enErreur = err.message;
      journal.erreur('SSH', 'ECHEC', `${nom} : ${err.message}`);
    } else {
      // Demande refusée (port protégé, valeur invalide...) : le switch, lui, va bien
      d.enErreur = null;
      journal.erreur('API', 'REFUS', `${nom} : ${err.message}`);
    }
    throw err;
  } finally {
    d.occupe--;
    afficher();
  }
}

async function chargerInfos(nom) {
  const infos = await avecSsh(nom, () => api.infos(nom));
  donneesDe(nom).infos = infos;
  afficher();
}

async function chargerPorts(nom) {
  const { ports } = await avecSsh(nom, () => api.ports(nom));
  donneesDe(nom).ports = new Map(ports.map((p) => [p.port, p]));
  afficher();
}

async function chargerSwitch(nom) {
  try {
    await chargerInfos(nom);
    await chargerPorts(nom);
    const relies = [...donneesDe(nom).ports.values()].filter((p) => p.statut === 'connected').length;
    journal.info('PORTS', 'LUS', `${nom} : ${relies} port(s) reliés`);
  } catch {
    // déjà dans le journal
  }
}

// ------------------------------------------------------------------------
// Modifications
// ------------------------------------------------------------------------

function compterModification(nom) {
  etat.nonSauve.set(nom, (etat.nonSauve.get(nom) ?? 0) + 1);
}

/**
 * Applique les mêmes réglages à un ou plusieurs ports, l'un après l'autre.
 * Un port refusé (port protégé...) n'empêche pas les autres.
 * @param {string[]} noms  ports à régler
 * @param {object} reglages  champs du formulaire (sans "interface")
 * @param {(fait: number, total: number) => void} progression
 */
async function appliquerPorts(noms, reglages, progression) {
  const nom = etat.actif;
  const refus = [];
  let reussis = 0;
  for (const [i, port] of noms.entries()) {
    progression?.(i, noms.length);
    try {
      const reponse = await avecSsh(nom, () => api.configurerPort(nom, { interface: port, ...reglages }));
      reussis++;
      // On garde les commandes entre "interface ..." et "end" pour le journal
      journal.notif('PORT', 'CONFIG', `${nom} ${reponse.interface} : ${reponse.commandes.slice(2, -1).join(' ; ')}`);
    } catch (err) {
      refus.push(`${port} : ${err.message}`);
      if (err.statut === 0 || err.statut >= 500) break; // switch injoignable : inutile d'insister
    }
  }
  if (reussis) {
    compterModification(nom);
    etat.succes = { sw: nom, ports: noms.join(','), quand: Date.now() };
    await chargerSwitch(nom);
  }
  if (refus.length) {
    throw new Error(reussis ? `${reussis} port(s) réglés, ${refus.length} refusé(s) : ${refus.join(' · ')}` : refus.join(' · '));
  }
}

async function creerVlan(e) {
  e.preventDefault();
  const form = e.target;
  const nom = etat.actif;
  if (!nom) return;
  const id = Number(form.elements.id.value);
  const nomVlan = form.elements.nom.value.trim();
  const bouton = form.querySelector('button');
  bouton.disabled = true;
  try {
    await avecSsh(nom, () => api.creerVlan(nom, id, nomVlan));
    compterModification(nom);
    journal.notif('VLAN', 'CREE', `VLAN ${id} (${nomVlan}) créé sur ${nom}`);
    form.reset();
    await chargerInfos(nom);
  } catch {
    // message déjà dans le journal
  } finally {
    bouton.disabled = false;
    afficher();
  }
}

async function sauvegarder() {
  const nom = etat.actif;
  if (!nom) return;
  const bouton = $('bouton-sauver');
  bouton.disabled = true;
  try {
    await avecSsh(nom, () => api.sauvegarder(nom));
    etat.nonSauve.set(nom, 0);
    journal.notif('SYS', 'WRITE', `${nom} : running-config copiée dans la startup-config [OK]`);
  } catch {
    // dans le journal
  } finally {
    bouton.disabled = false;
    afficher();
  }
}

// ------------------------------------------------------------------------
// Console : show running-config
// ------------------------------------------------------------------------

async function ouvrirConsole(nom) {
  const dialogue = $('console');
  const texte = $('console-texte');
  $('console-titre').textContent = `${nom}# show running-config`;
  texte.replaceChildren('Lecture en SSH…');
  dialogue.showModal();
  try {
    const { config } = await avecSsh(nom, () => api.config(nom));
    texte.replaceChildren(...colorerConfig(nom, config));
  } catch (err) {
    texte.replaceChildren(`% ${err.message}`);
  }
}

/**
 * Transforme la running-config en lignes : les "interface FastEthernet0/x"
 * deviennent des liens vers le port, les "vlan N" prennent la couleur du cordon.
 */
function colorerConfig(nom, config) {
  return config.split(/\r?\n/).map((ligne) => {
    const iface = /^interface (FastEthernet|GigabitEthernet)(0\/\d+)$/.exec(ligne);
    if (iface) {
      const court = `${iface[1] === 'FastEthernet' ? 'Fa' : 'Gi'}${iface[2]}`;
      return el(
        'button',
        {
          type: 'button',
          class: 'ligne-config ligne-config--interface',
          onclick: () => {
            $('console').close();
            etat.actif = nom;
            etat.selection = new Set([court]);
            afficher();
          },
        },
        ligne,
      );
    }
    const vlan = /^(vlan |\s*switchport access vlan )(\d+)/.exec(ligne);
    if (vlan) {
      return el('span', { class: 'ligne-config', style: { '--cordon': couleurVlan(vlan[2]).hex } }, ligne);
    }
    return el('span', { class: `ligne-config${ligne.startsWith('!') ? ' ligne-config--sep' : ''}` }, ligne);
  });
}

// ------------------------------------------------------------------------
// Affichage
// ------------------------------------------------------------------------

function afficher() {
  // Les unités de la baie
  for (const unite of document.querySelectorAll('.unite')) {
    const nom = unite.dataset.switch;
    const d = donneesDe(nom);
    mettreAJour(unite, {
      ports: d.ports,
      infos: d.infos,
      modeLed: etat.modeLed,
      selection: etat.selection,
      actif: nom === etat.actif,
      occupe: d.occupe > 0,
      enErreur: d.enErreur,
    });
  }

  const sw = etat.switchs.find((s) => s.nom === etat.actif);
  const d = sw ? donneesDe(sw.nom) : null;

  // Bandeau "non sauvegardé"
  const n = sw ? (etat.nonSauve.get(sw.nom) ?? 0) : 0;
  $('non-sauve').hidden = n === 0;
  $('non-sauve-nombre').textContent = n;
  $('bouton-sauver').textContent = sw ? `write memory ${sw.nom}` : 'write memory';

  // Fiche : switch, un port, ou plusieurs ports
  const fiche = $('fiche');
  const choisis = [...etat.selection].map((nomPort) => d?.ports?.get(nomPort)).filter(Boolean);
  const enLecture = d ? d.occupe > 0 : false;
  const cle = choisis.length
    ? `ports:${sw.nom}:${JSON.stringify(choisis)}:${JSON.stringify(d.infos?.vlans?.map((v) => v.id))}`
    : `sw:${sw?.nom}:${!!d?.infos}:${!!d?.ports}:${enLecture && !d?.infos}`;
  // On ne redessine la fiche que si son contenu change (sinon on perdrait la saisie en cours)
  if (fiche.dataset.cle !== cle) {
    fiche.dataset.cle = cle;
    const actionsFiche = {
      fermer: () => {
        etat.selection.clear();
        afficher();
      },
      appliquer: appliquerPorts,
      // Réglage réussi il y a moins de 3 s sur ces ports : le bouton s'affiche "Appliqué"
      succesRecent:
        etat.succes?.sw === sw?.nom &&
        etat.succes.ports === choisis.map((p) => p.port).join(',') &&
        Date.now() - etat.succes.quand < 3000,
    };
    if (choisis.length === 1) {
      fiche.replaceChildren(fichePort(choisis[0], d.infos?.vlans, actionsFiche));
    } else if (choisis.length > 1) {
      fiche.replaceChildren(fichePlusieurs(choisis, d.infos?.vlans, actionsFiche));
    } else if (sw) {
      fiche.replaceChildren(ficheSwitch(sw, d.infos, d.ports, enLecture));
    }
  }

  afficherBobines(d);
  recherche?.filtrer(); // garde les ports trouvés à jour après une relecture
}

/** Les VLAN du switch choisi, chacun avec sa couleur de cordon. */
function afficherBobines(d) {
  const liste = $('liste-bobines');
  // Pendant la première lecture : trois bobines "squelette"
  if (!d?.infos && d?.occupe > 0) {
    if (liste.dataset.cle === 'squelette') return;
    liste.dataset.cle = 'squelette';
    liste.replaceChildren(
      ...[9, 6, 11].map((largeur) =>
        el(
          'li',
          { class: 'bobine bobine--squelette', 'aria-hidden': 'true' },
          el('span', { class: 'bobine__id squelette', style: { width: '2ch' } }),
          el('span', { class: 'bobine__nom squelette', style: { width: `${largeur}ch` } }),
        ),
      ),
    );
    return;
  }
  // Les VLAN 1002 à 1005 (fddi, token-ring) sont réservés par Cisco : on ne les montre pas
  const vlans = (d?.infos?.vlans ?? []).filter((v) => v.id < 1002);
  const cle = JSON.stringify(vlans) + JSON.stringify(vlans.map((v) => couleurVlan(v.id).hex));
  if (liste.dataset.cle === cle) return;
  liste.dataset.cle = cle;
  liste.replaceChildren(
    ...vlans.map((v) => {
      const { hex, nom } = couleurVlan(v.id);
      return el(
        'li',
        { class: 'bobine', style: { '--cordon': hex, '--sur-cordon': texteSur(hex) } },
        // La bobine est un bouton : elle ouvre la roue des couleurs
        el('button', {
          type: 'button',
          class: 'bobine__roue',
          title: 'Choisir la couleur du cordon',
          'aria-label': `Couleur du VLAN ${v.id}`,
          onclick: () =>
            choisirCouleur({
              titre: `VLAN ${v.id} · ${v.nom}`,
              hex,
              hexDefaut: couleurParDefaut(v.id).hex,
              enregistrer: async (couleur) => {
                await enregistrerCouleur(v.id, couleur);
                journal.info('VLAN', 'COULEUR', `VLAN ${v.id} : cordon ${couleur ?? 'par défaut'}`);
                // Toute la page change de couleur : fiche et bobines redessinées
                $('fiche').dataset.cle = '';
                afficher();
              },
            }),
        }),
        el('span', { class: 'bobine__id' }, v.id),
        el('span', { class: 'bobine__nom' }, v.nom),
        el('span', { class: 'bobine__ports' }, v.ports.length ? `${v.ports.length} port(s)` : 'aucun port'),
        el('span', { class: 'bobine__couleur' }, `cordon ${nom}`),
      );
    }),
  );
}

// ------------------------------------------------------------------------
// Démarrage
// ------------------------------------------------------------------------

async function demarrer() {
  // Thème, disposition des blocs, tuto (F1)
  brancherTheme($('choix-theme'), () => afficher());
  brancherDisposition($('plan'), $('bouton-disposition'), () => {
    for (const unite of document.querySelectorAll('.unite')) {
      dessinerCordons(unite, donneesDe(unite.dataset.switch).ports);
    }
  });
  let pagePrete;
  brancherTuto($('bouton-aide'), new Promise((ok) => (pagePrete = ok)));
  // Échap : vide la sélection de ports
  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && etat.selection.size && !document.querySelector('dialog[open], .tuto')) {
      etat.selection.clear();
      afficher();
    }
  });
  await chargerCouleurs();

  // write memory : il faut maintenir le bouton (pas de sauvegarde par un clic de travers)
  maintenirPourConfirmer($('bouton-sauver'), { duree: 1000, action: sauvegarder });
  $('bouton-relire').addEventListener('click', () => etat.actif && chargerSwitch(etat.actif));
  $('form-vlan').addEventListener('submit', creerVlan);
  $('console-fermer').addEventListener('click', () => $('console').close());

  // Les cordons dépendent de la position des ports : on les redessine si la fenêtre change
  let attente;
  window.addEventListener('resize', () => {
    clearTimeout(attente);
    attente = setTimeout(() => {
      for (const unite of document.querySelectorAll('.unite')) {
        dessinerCordons(unite, donneesDe(unite.dataset.switch).ports);
      }
    }, 100);
  });

  try {
    etat.switchs = await api.listeSwitchs();
  } catch (err) {
    journal.erreur('WEB', 'API', `Liste des switchs impossible : ${err.message}`);
    $('fiche').replaceChildren(el('p', { class: 'fiche__resume' }, `Serveur API injoignable : ${err.message}`));
    return;
  }
  $('switchs').replaceChildren(...etat.switchs.map((sw) => creerUnite(sw, actions)));
  $('switchs-vide').hidden = etat.switchs.length > 0;
  journal.info('WEB', 'DEMARRAGE', `${etat.switchs.length} switch(s) dans la baie`);
  if (etat.switchs.length) {
    actions.choisirSwitch(etat.switchs[0].nom);
    // Le tuto attend que la façade soit dessinée (ports lus) pour pouvoir la montrer
    const attente = setInterval(() => {
      if (document.querySelector('.unite--active .port[data-port]') || donneesDe(etat.actif).enErreur) {
        clearInterval(attente);
        pagePrete();
      }
    }, 200);
  } else {
    pagePrete();
  }

  // Recherche d'un port (numéro, description ou VLAN) dans l'en-tête
  recherche = brancherRecherche({
    switchs: () => etat.switchs.map((sw) => ({ nom: sw.nom, ports: donneesDe(sw.nom).ports })),
    choisir: (nomSwitch, nomPort) => actions.choisirPort(nomSwitch, nomPort),
  });

  // Relecture régulière des ports du switch choisi (si l'onglet est visible)
  setInterval(() => {
    const d = etat.actif && donneesDe(etat.actif);
    if (d && !document.hidden && d.occupe === 0 && d.ports) {
      chargerPorts(etat.actif).catch(() => {});
    }
  }, RELECTURE_MS);
}

demarrer();
