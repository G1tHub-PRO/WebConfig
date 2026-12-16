// Validation de TOUTES les données reçues avant de construire une commande IOS.
//
// Pourquoi c'est important : les valeurs reçues (nom de VLAN, description...)
// sont recopiées dans des commandes envoyées au switch. Sans contrôle, un
// client pourrait envoyer "PC\nno vlan 99" et le "\n" ferait exécuter une
// deuxième commande. On utilise donc des LISTES BLANCHES : seuls les
// caractères et les valeurs prévus sont acceptés, tout le reste est refusé.

import { ErreurValidation } from './erreurs.js';

// Modèle du projet : 2960 Plus 24 ports (Fa0/1 à Fa0/24) + 2 Gigabit (Gi0/1, Gi0/2)
export const NB_PORTS_FASTETHERNET = 24;
export const NB_PORTS_GIGABIT = 2;

// VLAN normaux d'un 2960 (1002 à 1005 sont réservés, 1006+ = étendus, non gérés ici)
const VLAN_MIN = 2;
const VLAN_MAX = 1001;

// Nom de VLAN : lettres, chiffres, "_" et "-" (pas d'espace), 32 caractères max
const REGEX_NOM_VLAN = /^[A-Za-z0-9_-]{1,32}$/;

// Description d'interface : texte simple. Pas de "?" (IOS afficherait l'aide),
// pas de retour à la ligne, pas d'accent. 80 caractères max.
const REGEX_DESCRIPTION = /^[A-Za-z0-9 _.,:()/-]{0,80}$/;

// Nom de switch (sert aussi pour le nom de variable SSH_MOT_DE_PASSE_<NOM>)
const REGEX_NOM_SWITCH = /^[A-Za-z0-9_-]{1,32}$/;

/** Vérifie qu'une valeur est un entier compris entre min et max. */
function entier(valeur, min, max, champ) {
  if (!Number.isInteger(valeur) || valeur < min || valeur > max) {
    throw new ErreurValidation(`"${champ}" doit être un entier entre ${min} et ${max}`);
  }
  return valeur;
}

/** Refuse les champs inconnus (évite les fautes de frappe silencieuses). */
function refuserChampsInconnus(corps, autorises) {
  const inconnus = Object.keys(corps).filter((cle) => !autorises.includes(cle));
  if (inconnus.length > 0) {
    throw new ErreurValidation(`Champ(s) inconnu(s) : ${inconnus.join(', ')}`, {
      champsAutorises: autorises,
    });
  }
}

/** Le corps de la requête doit être un objet JSON. */
function verifierObjet(corps) {
  if (corps === null || typeof corps !== 'object' || Array.isArray(corps)) {
    throw new ErreurValidation('Le corps de la requête doit être un objet JSON');
  }
}

export function verifierNomSwitch(nom) {
  if (typeof nom !== 'string' || !REGEX_NOM_SWITCH.test(nom)) {
    throw new ErreurValidation(`Nom de switch invalide : ${JSON.stringify(nom)}`);
  }
  return nom;
}

/**
 * Transforme "fa0/5", "Fa0/5", "FastEthernet0/5", "gi0/1"... en
 * { court: "Fa0/5", complet: "FastEthernet0/5" }.
 * Refuse tout port qui n'existe pas sur le 2960 Plus 24 ports.
 */
export function normaliserInterface(valeur) {
  const m =
    typeof valeur === 'string' &&
    /^(fa|fastethernet|gi|gigabitethernet)\s*0\/(\d{1,2})$/i.exec(valeur.trim());
  if (!m) {
    throw new ErreurValidation(
      `Interface invalide : ${JSON.stringify(valeur)} (attendu Fa0/1 à Fa0/${NB_PORTS_FASTETHERNET} ou Gi0/1 à Gi0/${NB_PORTS_GIGABIT})`,
    );
  }
  const gigabit = m[1].toLowerCase().startsWith('gi');
  const numero = Number(m[2]);
  const max = gigabit ? NB_PORTS_GIGABIT : NB_PORTS_FASTETHERNET;
  if (numero < 1 || numero > max) {
    throw new ErreurValidation(`Le port ${valeur} n'existe pas sur un 2960 Plus 24 ports`);
  }
  return gigabit
    ? { court: `Gi0/${numero}`, complet: `GigabitEthernet0/${numero}` }
    : { court: `Fa0/${numero}`, complet: `FastEthernet0/${numero}` };
}

/**
 * Corps attendu pour créer un VLAN : { "id": 10, "nom": "ELEVES" }
 * @returns {{ id: number, nom: string }}
 */
export function validerCreationVlan(corps) {
  verifierObjet(corps);
  refuserChampsInconnus(corps, ['id', 'nom']);
  const id = entier(corps.id, VLAN_MIN, VLAN_MAX, 'id');
  if (typeof corps.nom !== 'string' || !REGEX_NOM_VLAN.test(corps.nom)) {
    throw new ErreurValidation(
      '"nom" doit faire 1 à 32 caractères : lettres, chiffres, "_" ou "-" (sans espace)',
    );
  }
  return { id, nom: corps.nom };
}

/**
 * Corps attendu pour configurer une interface, par exemple :
 *   { "interface": "Fa0/5", "mode": "access", "vlan": 10,
 *     "description": "PC salle 12", "active": true }
 *   { "interface": "Gi0/2", "mode": "trunk", "vlansAutorises": [10, 20, 99], "vlanNatif": 99 }
 * Seul "interface" est obligatoire, plus au moins un réglage.
 */
export function validerConfigInterface(corps) {
  verifierObjet(corps);
  refuserChampsInconnus(corps, [
    'interface',
    'mode',
    'vlan',
    'vlansAutorises',
    'vlanNatif',
    'description',
    'active',
  ]);

  const resultat = { interface: normaliserInterface(corps.interface) };

  if (corps.mode !== undefined) {
    if (corps.mode !== 'access' && corps.mode !== 'trunk') {
      throw new ErreurValidation('"mode" doit valoir "access" ou "trunk"');
    }
    resultat.mode = corps.mode;
  }

  // Réglages réservés au mode access
  if (corps.vlan !== undefined) {
    if (resultat.mode !== 'access') {
      throw new ErreurValidation('"vlan" s\'utilise avec "mode": "access"');
    }
    resultat.vlan = entier(corps.vlan, 1, VLAN_MAX, 'vlan');
  }

  // Réglages réservés au mode trunk
  if (corps.vlansAutorises !== undefined || corps.vlanNatif !== undefined) {
    if (resultat.mode !== 'trunk') {
      throw new ErreurValidation('"vlansAutorises" et "vlanNatif" s\'utilisent avec "mode": "trunk"');
    }
  }
  if (corps.vlansAutorises !== undefined) {
    if (!Array.isArray(corps.vlansAutorises) || corps.vlansAutorises.length === 0) {
      throw new ErreurValidation('"vlansAutorises" doit être une liste non vide de numéros de VLAN');
    }
    // Tri et suppression des doublons : [20, 10, 10] -> [10, 20]
    resultat.vlansAutorises = [
      ...new Set(corps.vlansAutorises.map((v) => entier(v, 1, 4094, 'vlansAutorises'))),
    ].sort((a, b) => a - b);
  }
  if (corps.vlanNatif !== undefined) {
    resultat.vlanNatif = entier(corps.vlanNatif, 1, 4094, 'vlanNatif');
  }

  if (corps.description !== undefined) {
    if (typeof corps.description !== 'string' || !REGEX_DESCRIPTION.test(corps.description)) {
      throw new ErreurValidation(
        '"description" : 80 caractères max, lettres sans accent, chiffres, espace et _ . , : ( ) / -',
      );
    }
    resultat.description = corps.description.trim();
  }

  if (corps.active !== undefined) {
    if (typeof corps.active !== 'boolean') {
      throw new ErreurValidation('"active" doit valoir true ou false');
    }
    resultat.active = corps.active;
  }

  if (Object.keys(resultat).length === 1) {
    throw new ErreurValidation('Aucun réglage à appliquer : préciser au moins un champ en plus de "interface"');
  }
  return resultat;
}
