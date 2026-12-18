// Programme principal de l'interface : garde l'état (switch choisi, ports,
// VLAN, modifications non sauvegardées) et relie les boutons aux appels d'API.

import { api } from './api.js';
import { el } from './dom.js';
import { chargerCouleurs, couleurParDefaut, couleurVlan, enregistrerCouleur, texteSur } from './couleurs.js';
import { creerUnite, dessinerCordons, mettreAJour } from './facade.js';
import { fichePlusieurs, fichePort, ficheSwitch, majDebits } from './fiche.js';
import { MODES } from './leds.js';
import * as journal from './journal.js';
import { maintenirPourConfirmer } from './interactions.js';
import { brancherRecherche } from './recherche.js';
import { brancherTheme } from './theme.js';
import { brancherDisposition } from './disposition.js';
import { brancherTuto } from './tuto.js';
import { choisirCouleur } from './roue.js';
import { creerConsole } from './console.js';
import { creerPanneauPonts } from './ponts.js';
import { brancherCompte } from './compte.js';

const RELECTURE_MS = 30_000; // relecture automatique des ports du switch choisi
const POINTS_HISTORIQUE = 60; // trace des débits : 60 lectures (~2 min à 2 s)
const SCAN_PONTS_MS = 60_000; // nouveau scan des ponts du switch choisi
let panneauPonts = null; // bloc "Ponts et boucles"
let recherche = null; // recherche de port (branchée au démarrage)
let ouvrirConsole = () => {}; // fenêtre CONSOLE (créée au démarrage)

const etat = {
  moi: { nom: '', role: 'utilisateur' }, // compte connecté (lu sur /session au démarrage)
  switchs: [], // [{ nom, ip, description, ajoute }]
  protections: { interfaces: [], vlans: [1], vlanGestion: 99 }, // lus sur l'API
  montrerInaccessibles: false, // switchs qui ne répondent pas en SSH : cachés par défaut
  actif: null, // nom du switch choisi
  donnees: new Map(), // nom -> { infos, ports: Map, occupe: nombre, enErreur }
  selection: new Set(), // ports choisis sur le switch actif (Ctrl + clic pour en ajouter)
  modeLed: 'STAT',
  nonSauve: new Map(), // nom -> nombre de modifications depuis le dernier write memory
  succes: null, // { sw, port, quand } : dernier réglage de port réussi (bouton "Appliqué")
};

const $ = (id) => document.getElementById(id);
// Les actions réservées à l'admin ne sont pas montrées aux utilisateurs
// (le serveur web les refuse de toute façon).
const estAdmin = () => etat.moi.role === 'admin';
const donneesDe = (nom) => {
  // accessible : undefined = pas encore testé, true / false après la 1re lecture SSH
  if (!etat.donnees.has(nom)) etat.donnees.set(nom, { infos: null, ports: null, occupe: 0, enErreur: null, accessible: undefined });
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
      if (!d.ports) chargerSwitch(nom, { infos: !d.infos });
      else chargerPonts(nom);
      panneauPonts?.oublier();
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
    // Clic simple : on amène la fiche à l'écran. Ctrl + clic : on ne bouge pas la page,
    // l'utilisateur est en train de choisir d'autres ports sur la façade.
    if (!ajouter) $('fiche').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  },

  changerModeLed() {
    etat.modeLed = MODES[(MODES.indexOf(etat.modeLed) + 1) % MODES.length];
    afficher();
  },

  ouvrirConsole: (nom) => estAdmin() && ouvrirConsole(nom),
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
  const d = donneesDe(nom);
  d.ports = new Map(ports.map((p) => [p.port, p]));
  appliquerDirect(d);
  afficher();
}

async function chargerSwitch(nom, { infos = true } = {}) {
  try {
    if (infos) await chargerInfos(nom);
    await chargerPorts(nom);
    const relies = [...donneesDe(nom).ports.values()].filter((p) => p.statut === 'connected').length;
    journal.info('PORTS', 'LUS', `${nom} : ${relies} port(s) reliés`);
    if (nom === etat.actif) await chargerPonts(nom);
  } catch {
    // déjà dans le journal
  }
}

/** Recherche des boucles. Chaque NOUVELLE boucle est notée dans le journal. */
async function chargerPonts(nom) {
  if (!estAdmin()) return;
  const d = donneesDe(nom);
  try {
    const ponts = await avecSsh(nom, () => api.ponts(nom));
    const avant = d.ponts;
    d.ponts = ponts;
    d.erreurPonts = null;
    // Marques sur la façade : port en boucle, ou coupé à cause d'une boucle
    d.alertes = new Map();
    for (const b of ponts.boucles) {
      for (const port of b.ports) d.alertes.set(port, { niveau: b.type === 'coupe' ? 'bloque' : 'boucle', raisons: [b.message] });
      // Nouvelle boucle depuis le dernier scan : notée dans le journal
      if (!avant?.boucles.some((x) => x.ports.join() === b.ports.join() && x.type === b.type)) {
        journal.erreur('STP', b.type === 'coupe' ? 'ERR_DISABLE' : 'BOUCLE', `${nom} ${b.ports.join(' + ')} : ${b.message}`);
      }
    }
  } catch (err) {
    d.erreurPonts = err.message;
  }
  afficher();
}

/** Une action du bloc Ponts : modification comptée, puis ports et boucles relus. */
async function actionPonts(travail, texteJournal) {
  const nom = etat.actif;
  const r = await avecSsh(nom, () => travail(nom));
  compterModification(nom);
  journal.notif('STP', 'CONTRE', `${nom} : ${texteJournal(r)}`);
  await chargerPorts(nom).catch(() => {});
  await chargerPonts(nom);
  return r;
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
// VLAN : suppression ; switchs : ajout et retrait
// ------------------------------------------------------------------------

async function supprimerVlan(v) {
  const nom = etat.actif;
  try {
    await avecSsh(nom, () => api.supprimerVlan(nom, v.id));
    compterModification(nom);
    journal.notif('VLAN', 'SUPPRIME', `VLAN ${v.id} (${v.nom}) supprimé de ${nom}${v.ports.length ? ` : ${v.ports.length} port(s) sans VLAN, inactifs` : ''}`);
    await chargerSwitch(nom);
  } catch {
    // dans le journal
  }
}

/** Fenêtre "Ajouter un switch" (onglets SSH / Telnet en construction). */
function brancherAjout() {
  const dialogue = $('ajout');
  const form = $('form-ajout');
  const message = $('ajout-message');
  const valider = $('ajout-valider');
  // Onglets SSH / Telnet : mêmes champs, Telnet ajoute un avertissement (tout passe en clair)
  let protocole = 'ssh';
  for (const onglet of form.querySelectorAll('[data-protocole]')) {
    onglet.addEventListener('click', () => {
      protocole = onglet.dataset.protocole;
      for (const o of form.querySelectorAll('[data-protocole]')) o.setAttribute('aria-selected', String(o === onglet));
      $('ajout-telnet').hidden = protocole !== 'telnet';
    });
  }
  $('ajout-annuler').addEventListener('click', () => dialogue.close());
  // Le mot de passe ne reste jamais dans la page une fois la fenêtre fermée
  dialogue.addEventListener('close', () => {
    form.elements.motDePasse.value = '';
    message.textContent = '';
  });
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const v = Object.fromEntries(new FormData(form));
    valider.disabled = true;
    valider.textContent = protocole === 'telnet' ? 'Connexion Telnet…' : 'Connexion SSH…';
    message.textContent = '';
    message.classList.remove('form-message--erreur');
    try {
      const sw = await api.ajouterSwitch({
        nom: v.nom.trim(),
        ip: v.ip.trim(),
        utilisateur: v.utilisateur.trim(),
        motDePasse: v.motDePasse,
        description: v.description.trim(),
        protocole,
      });
      etat.switchs.push(sw);
      donneesDe(sw.nom).accessible = true;
      $('emplacement-vide').before(creerUnite(sw, actions));
      journal.notif('BAIE', 'AJOUT', `${sw.nom} (${sw.ip}, ${sw.modele ?? 'modèle inconnu'}, ${sw.protocole === 'telnet' ? 'Telnet' : 'SSH'}) ajouté à la baie`);
      form.reset();
      dialogue.close();
      actions.choisirSwitch(sw.nom);
    } catch (err) {
      message.textContent = err.message;
      message.classList.add('form-message--erreur');
    } finally {
      valider.disabled = false;
      valider.textContent = 'Tester et ajouter';
    }
  });
  return () => {
    message.textContent = '';
    dialogue.showModal();
    form.elements.nom.focus();
  };
}

/**
 * Fenêtre de confirmation. Renvoie true si l'utilisateur confirme.
 * "Annuler" a le focus : Entrée ou Échap ne retirent rien.
 */
function confirmer({ titre, texte, oui }) {
  const dialogue = $('confirmation');
  $('confirmation-titre').textContent = titre;
  $('confirmation-texte').textContent = texte;
  $('confirmation-oui').textContent = oui;
  dialogue.returnValue = 'non';
  dialogue.showModal();
  return new Promise((ok) => dialogue.addEventListener('close', () => ok(dialogue.returnValue === 'oui'), { once: true }));
}

async function confirmerRetrait(sw) {
  const accord = await confirmer({
    titre: `Retirer ${sw.nom} de la baie ?`,
    texte:
      `${sw.nom} (${sw.ip}) ne sera plus géré par WebConfig. Rien n'est envoyé au switch : sa configuration ne change pas. ` +
      (sw.ajoute
        ? 'Ses identifiants SSH seront effacés du serveur API : pour le remettre, il faudra le rajouter avec son mot de passe.'
        : "Il est défini dans config/switchs.json : pour le remettre, enlever son nom du fichier api/data/switchs-retires.json sur le serveur API, puis redémarrer l'API."),
    oui: `Oui, retirer ${sw.nom}`,
  });
  if (accord) await retirerSwitch(sw.nom);
}

async function retirerSwitch(nom) {
  try {
    await api.retirerSwitch(nom);
    etat.switchs = etat.switchs.filter((s) => s.nom !== nom);
    etat.donnees.delete(nom);
    document.querySelector(`.unite[data-switch="${CSS.escape(nom)}"]`)?.remove();
    journal.notif('BAIE', 'RETRAIT', `${nom} retiré de la baie`);
    etat.actif = null;
    const suivant = etat.switchs.find((s) => donneesDe(s.nom).accessible);
    if (suivant) actions.choisirSwitch(suivant.nom);
    else afficher();
  } catch (err) {
    journal.erreur('API', 'REFUS', `${nom} : ${err.message}`);
  }
}

/** Bouton "N switch(s) inaccessible(s)" et unités cachées. */
function afficherAccessibilite() {
  const inaccessibles = etat.switchs.filter((s) => donneesDe(s.nom).accessible === false);
  const bouton = $('bouton-inaccessibles');
  bouton.hidden = inaccessibles.length === 0;
  const n = inaccessibles.length;
  bouton.textContent = `${n} switch${n > 1 ? 's' : ''} inaccessible${n > 1 ? 's' : ''} · ${etat.montrerInaccessibles ? 'cacher' : 'afficher'}`;
  bouton.setAttribute('aria-pressed', String(etat.montrerInaccessibles));
  bouton.title = inaccessibles.map((s) => `${s.nom} : ${donneesDe(s.nom).enErreur ?? 'pas de réponse'}`).join('\n');
  for (const unite of document.querySelectorAll('.unite')) {
    unite.hidden = donneesDe(unite.dataset.switch).accessible === false && !etat.montrerInaccessibles;
  }
}

// ------------------------------------------------------------------------
// Affichage
// ------------------------------------------------------------------------

function afficher() {
  afficherAccessibilite();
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
      alertes: d.alertes,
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
    ? `ports:${sw.nom}:${JSON.stringify(choisis.map(sansDebits))}:${JSON.stringify(d.infos?.vlans?.map((v) => v.id))}`
    : `sw:${sw?.nom}:${!!d?.infos}:${!!d?.ports}:${enLecture && !d?.infos}:${etat.switchs.length}:${etat.switchs.filter((x) => donneesDe(x.nom).accessible !== undefined).length}`;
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
        sw && etat.succes?.sw === sw.nom &&
        etat.succes.ports === choisis.map((p) => p.port).join(',') &&
        Date.now() - etat.succes.quand < 3000,
    };
    if (choisis.length === 1) {
      fiche.replaceChildren(fichePort(choisis[0], d.infos?.vlans, actionsFiche));
    } else if (choisis.length > 1) {
      fiche.replaceChildren(fichePlusieurs(choisis, d.infos?.vlans, actionsFiche));
    } else if (sw) {
      fiche.replaceChildren(ficheSwitch(sw, d.infos, d.ports, enLecture));
      // Retirer le switch de la baie (admin) : maintenir le bouton, PUIS confirmer dans une fenêtre
      if (estAdmin()) {
        const retirer = el('button', { type: 'button', class: 'bouton bouton--retrait' }, `Maintenir pour retirer ${sw.nom} de la baie`);
        maintenirPourConfirmer(retirer, { duree: 1200, action: () => confirmerRetrait(sw) });
        fiche.append(el('p', { class: 'fiche__retrait' }, retirer));
      }
    } else {
      const enTest = etat.switchs.some((s) => donneesDe(s.nom).accessible === undefined);
      fiche.replaceChildren(
        el('p', { class: 'fiche__resume' },
          enTest ? 'Connexion SSH aux switchs…'
            : etat.switchs.length ? 'Aucun switch ne répond en SSH. Le bouton sous la baie montre les erreurs.'
              : "Aucun switch dans la baie : utiliser l'emplacement vide pour en ajouter un."),
      );
    }
  }

  if (d?.direct && fiche.dataset.cle === cle && fiche.dataset.dessinee !== cle) {
    fiche.dataset.dessinee = cle;
    majDebits(fiche, (port) => d.direct.ports[port], (port, sens) => d.historique?.get(port)?.[sens] ?? []);
  }
  suivreDebits();
  afficherBobines(d);
  panneauPonts?.afficher({
    sw,
    ponts: d?.ponts,
    occupe: d ? d.occupe > 0 : false,
    erreur: d?.erreurPonts,
  });
  recherche?.filtrer(); // garde les ports trouvés à jour après une relecture
}

/** Port sans ses champs de débit : ils changent toutes les 2 s sans qu'il faille redessiner la fiche. */
function sansDebits({ debitEntreeBps, debitSortieBps, utilisationEntreePct, utilisationSortiePct, ...reste }) {
  return reste;
}

// ------------------------------------------------------------------------
// Débits en temps réel (flux Server-Sent Events de l'API)
// ------------------------------------------------------------------------

let flux = null; // { nom, source }

/** Ouvre le flux du switch choisi, le ferme quand l'onglet est caché ou qu'on change de switch. */
function suivreDebits() {
  const nom = !document.hidden && etat.actif && donneesDe(etat.actif).accessible ? etat.actif : null;
  if (flux?.nom === nom) return;
  flux?.source.close();
  flux = null;
  $('fiche').dataset.direct = '';
  if (!nom) return;
  const source = new EventSource(`api/switchs/${encodeURIComponent(nom)}/debits`);
  flux = { nom, source };
  source.addEventListener('debits', (e) => recevoirDebits(nom, JSON.parse(e.data)));
  source.addEventListener('erreur', () => ($('fiche').dataset.direct = 'pause'));
  source.addEventListener('error', () => ($('fiche').dataset.direct = 'pause'));
}

function recevoirDebits(nom, { ports }) {
  const d = donneesDe(nom);
  d.direct = { quand: Date.now(), ports };
  d.historique ??= new Map();
  for (const [port, v] of Object.entries(ports)) {
    const h = d.historique.get(port) ?? { entree: [], sortie: [] };
    h.entree.push(v.entreeBps ?? 0);
    h.sortie.push(v.sortieBps ?? 0);
    if (h.entree.length > POINTS_HISTORIQUE) h.entree.shift(), h.sortie.shift();
    d.historique.set(port, h);
  }
  appliquerDirect(d);
  if (nom !== etat.actif) return;
  $('fiche').dataset.direct = 'actif';
  afficher(); // LED de port : leur clignotement suit le débit
  majDebits(
    $('fiche'),
    (port) => ports[port],
    (port, sens) => d.historique.get(port)?.[sens] ?? [],
  );
}

/** Recopie les débits temps réel dans les ports (pour les LED, la recherche, les fiches suivantes). */
function appliquerDirect(d) {
  if (!d.ports || !d.direct || Date.now() - d.direct.quand > 10_000) return;
  for (const [nomPort, v] of Object.entries(d.direct.ports)) {
    const p = d.ports.get(nomPort);
    if (!p) continue;
    const pct = (bps) => (bps === null || !p.bandePassanteKbps ? null : Math.round((bps * 10) / p.bandePassanteKbps) / 100);
    Object.assign(p, {
      debitEntreeBps: v.entreeBps,
      debitSortieBps: v.sortieBps,
      utilisationEntreePct: pct(v.entreeBps),
      utilisationSortiePct: pct(v.sortieBps),
    });
  }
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
  const cle = JSON.stringify(vlans) + JSON.stringify(vlans.map((v) => couleurVlan(v.id).hex)) + etat.actif;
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
        boutonSupprimerVlan(v),
      );
    }),
  );
}

/** Croix de suppression d'un VLAN (absente pour les VLAN protégés). Il faut la maintenir. */
function boutonSupprimerVlan(v) {
  if (!estAdmin()) return null;
  if (v.id === 1 || etat.protections.vlans.includes(v.id)) {
    return el('span', { class: 'bobine__protege', title: 'VLAN protégé : ne peut pas être supprimé' }, 'protégé');
  }
  const bouton = el(
    'button',
    {
      type: 'button',
      class: 'bobine__supprimer',
      'aria-label': `Supprimer le VLAN ${v.id}`,
      title: `Maintenir pour supprimer le VLAN ${v.id}${v.ports.length ? ` (${v.ports.length} port(s) deviendront inactifs)` : ''}`,
    },
    '×',
  );
  maintenirPourConfirmer(bouton, { duree: 1000, action: () => supprimerVlan(v) });
  return bouton;
}

// ------------------------------------------------------------------------
// Démarrage
// ------------------------------------------------------------------------

async function demarrer() {
  // Compte connecté : sans session valide, retour à la page de connexion
  try {
    const r = await fetch('session');
    if (!r.ok) return location.replace('connexion.html');
    etat.moi = await r.json();
  } catch {
    return location.replace('connexion.html');
  }
  document.documentElement.dataset.role = etat.moi.role;
  brancherCompte($('bouton-compte'), $('compte'), etat.moi, journal);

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
  ouvrirConsole = creerConsole({
    dialogue: $('console'),
    api,
    avecSsh,
    journal,
    apresModification: (nom) => {
      compterModification(nom);
      chargerSwitch(nom);
    },
    ouvrirPort: (nom, port) => actions.choisirPort(nom, port),
    protections: () => etat.protections,
    // Ports et VLAN du switch, pour les suggestions de la console
    contexte: (nom) => {
      const d = etat.donnees.get(nom);
      return {
        ports: [...(d?.ports?.keys() ?? [])],
        vlans: (d?.infos?.vlans ?? []).filter((v) => v.id < 1002).map(({ id, nom: n }) => ({ id, nom: n })),
      };
    },
  });
  const ouvrirAjout = brancherAjout();
  panneauPonts = creerPanneauPonts($('ponts'), {
    choisirPort: (port) => etat.actif && actions.choisirPort(etat.actif, port),
    couper: (port) => actionPonts((nom) => api.configurerPort(nom, { interface: port, active: false }), () => `${port} coupé (shutdown)`),
    reactiver: (port) => actionPonts((nom) => api.reactiverPort(nom, port), () => `${port} réactivé (shutdown / no shutdown)`),
  });
  $('bouton-scanner').addEventListener('click', () => etat.actif && chargerPonts(etat.actif));
  $('bouton-inaccessibles').addEventListener('click', () => {
    etat.montrerInaccessibles = !etat.montrerInaccessibles;
    afficher();
  });
  api.protections().then((p) => {
    etat.protections = p;
    $('liste-bobines').dataset.cle = '';
    afficher();
  }).catch(() => {});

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
  // L'emplacement vide en bas de la baie : on y ajoute un switch
  const emplacement = el(
    'div',
    { class: 'emplacement-vide', id: 'emplacement-vide' },
    el('span', { class: 'vis', 'aria-hidden': 'true' }),
    el('button', { type: 'button', class: 'emplacement-vide__bouton', onclick: ouvrirAjout }, '+ Ajouter un switch'),
    el('span', { class: 'vis', 'aria-hidden': 'true' }),
  );
  $('switchs').replaceChildren(...etat.switchs.map((sw) => creerUnite(sw, actions)), ...(estAdmin() ? [emplacement] : []));
  $('switchs-vide').hidden = etat.switchs.length > 0;
  journal.info('WEB', 'DEMARRAGE', `${etat.switchs.length} switch(s) dans la baie, test de la connexion SSH`);

  // Chaque switch est interrogé une fois : ceux qui ne répondent pas sont cachés.
  // Le premier qui répond devient le switch choisi.
  const sondes = etat.switchs.map(async (sw) => {
    const d = donneesDe(sw.nom);
    try {
      await chargerInfos(sw.nom);
      d.accessible = true;
      if (!etat.actif) actions.choisirSwitch(sw.nom);
      // Les autres switchs aussi : leur façade se dessine d'après leurs ports
      else if (!d.ports && !d.occupe) await chargerPorts(sw.nom);
    } catch (err) {
      d.accessible = false;
      if (err?.statut === undefined) console.error(err); // bogue de la page, pas du réseau
    }
    afficher();
  });
  Promise.allSettled(sondes).then(() => {
    const n = etat.switchs.filter((s) => donneesDe(s.nom).accessible === false).length;
    if (n) journal.erreur('WEB', 'ACCES', `${n} switch(s) inaccessible(s), cachés de la baie`);
    afficher();
  });
  // Le tuto attend que la façade soit dessinée (ports lus) pour pouvoir la montrer
  const attenteTuto = setInterval(() => {
    const finies = etat.switchs.every((s) => donneesDe(s.nom).accessible !== undefined);
    if (document.querySelector('.unite--active .port[data-port]') || (finies && !etat.actif)) {
      clearInterval(attenteTuto);
      pagePrete();
    }
  }, 200);

  // Recherche d'un port (numéro, description ou VLAN) dans l'en-tête
  recherche = brancherRecherche({
    switchs: () => etat.switchs.map((sw) => ({ nom: sw.nom, ports: donneesDe(sw.nom).ports })),
    choisir: (nomSwitch, nomPort) => actions.choisirPort(nomSwitch, nomPort),
  });

  // Scan régulier des ponts du switch choisi
  setInterval(() => {
    const d = etat.actif && donneesDe(etat.actif);
    if (d && !document.hidden && d.occupe === 0 && d.ponts) chargerPonts(etat.actif);
  }, SCAN_PONTS_MS);

  // Onglet caché : on coupe le flux des débits (la session SSH se ferme côté API)
  document.addEventListener('visibilitychange', suivreDebits);

  // Relecture régulière des ports du switch choisi (si l'onglet est visible)
  setInterval(() => {
    const d = etat.actif && donneesDe(etat.actif);
    if (d && !document.hidden && d.occupe === 0 && d.ports) {
      chargerPorts(etat.actif).catch(() => {});
    }
  }, RELECTURE_MS);
}

demarrer();
