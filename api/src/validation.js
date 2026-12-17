// Validation de TOUTES les données reçues avant de construire une commande IOS.
//
// Pourquoi c'est important : les valeurs reçues (nom de VLAN, description...)
// sont recopiées dans des commandes envoyées au switch. Sans contrôle, un
// client pourrait envoyer "PC\nno vlan 99" et le "\n" ferait exécuter une
// deuxième commande. On utilise donc des LISTES BLANCHES : seuls les
// caractères et les valeurs prévus sont acceptés, tout le reste est refusé.

import { ErreurValidation } from './erreurs.js';

// Le nombre de ports n'est plus fixe : 8, 24 ou 48 ports, modèles empilables
// (Gi1/0/1)... On vérifie seulement la FORME du nom ; si le port n'existe pas
// sur ce modèle, le switch répond "% Invalid input" et l'API le signale.
const PORT_MAX = 52;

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

// Familles de ports : préfixe court -> nom complet IOS
const FAMILLES = [
  ['Fa', 'FastEthernet', /^(fa|fastethernet)$/i],
  ['Gi', 'GigabitEthernet', /^(gi|gigabitethernet)$/i],
  ['Te', 'TenGigabitEthernet', /^(te|tengigabitethernet)$/i],
];

/**
 * Transforme "fa0/5", "FastEthernet0/5", "gi1/0/3"... en
 * { court: "Fa0/5", complet: "FastEthernet0/5" }.
 * Seuls des chiffres et des "/" suivent le type : aucune commande ne peut s'y glisser.
 */
export function normaliserInterface(valeur) {
  const m =
    typeof valeur === 'string' &&
    /^([a-z]+)\s*(\d)\/(\d{1,2})(?:\/(\d{1,2}))?$/i.exec(valeur.trim());
  const famille = m && FAMILLES.find(([, , regex]) => regex.test(m[1]));
  if (!famille) {
    throw new ErreurValidation(
      `Interface invalide : ${JSON.stringify(valeur)} (attendu par exemple Fa0/5, Gi0/1 ou Gi1/0/3)`,
    );
  }
  const numeros = m.slice(2).filter((x) => x !== undefined).map(Number);
  const port = numeros.at(-1);
  if (port < 1 || port > PORT_MAX) {
    throw new ErreurValidation(`Numéro de port invalide : ${valeur}`);
  }
  const suite = numeros.join('/');
  return { court: `${famille[0]}${suite}`, complet: `${famille[1]}${suite}` };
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

// =====================================================================
//  v2 : ajout de switch, suppression de VLAN, réglages du switch
// =====================================================================

/** Vérifie une adresse IPv4 (4 nombres de 0 à 255). */
export function verifierIp(valeur, champ) {
  const m = typeof valeur === 'string' && /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(valeur.trim());
  if (!m || m.slice(1).some((o) => Number(o) > 255 || (o.length > 1 && o.startsWith('0')))) {
    throw new ErreurValidation(`"${champ}" doit être une adresse IPv4, par exemple 172.20.220.13`);
  }
  return valeur.trim();
}

/** Masque de sous-réseau : des 1 puis des 0 (255.255.0.0 oui, 255.0.255.0 non). */
function verifierMasque(valeur) {
  const ip = verifierIp(valeur, 'masque');
  const bits = ip.split('.').map((o) => Number(o).toString(2).padStart(8, '0')).join('');
  if (!/^1+0*$/.test(bits)) throw new ErreurValidation(`Masque invalide : ${ip}`);
  return ip;
}

/**
 * Corps attendu pour ajouter un switch depuis l'interface web :
 *   { "nom": "SW3", "ip": "172.20.220.13", "utilisateur": "api-admin",
 *     "motDePasse": "...", "description": "Salle 12" }
 */
export function validerAjoutSwitch(corps) {
  verifierObjet(corps);
  refuserChampsInconnus(corps, ['nom', 'ip', 'utilisateur', 'motDePasse', 'description']);
  const nom = verifierNomSwitch(corps.nom);
  const ip = verifierIp(corps.ip, 'ip');
  if (typeof corps.utilisateur !== 'string' || !/^[A-Za-z0-9._-]{1,64}$/.test(corps.utilisateur)) {
    throw new ErreurValidation('"utilisateur" : 1 à 64 caractères, lettres, chiffres, . _ -');
  }
  // Le mot de passe n'est jamais recopié dans une commande : on refuse seulement
  // les caractères invisibles et les longueurs absurdes.
  if (typeof corps.motDePasse !== 'string' || corps.motDePasse.length < 1 || corps.motDePasse.length > 128
    || /[\x00-\x1f\x7f]/.test(corps.motDePasse)) {
    throw new ErreurValidation('"motDePasse" : 1 à 128 caractères, sans caractère de contrôle');
  }
  const description = corps.description ?? '';
  if (typeof description !== 'string' || !REGEX_DESCRIPTION.test(description)) {
    throw new ErreurValidation('"description" : 80 caractères max, lettres sans accent, chiffres, espace et _ . , : ( ) / -');
  }
  return { nom, ip, utilisateur: corps.utilisateur, motDePasse: corps.motDePasse, description: description.trim() };
}

/** Numéro de VLAN dans l'URL de suppression (2 à 1001, hors réservés 1002-1005). */
export function validerIdVlan(valeur) {
  const id = /^\d{1,4}$/.test(String(valeur)) ? Number(valeur) : NaN;
  if (id >= 1002 && id <= 1005) {
    throw new ErreurValidation(`Les VLAN 1002 à 1005 sont réservés par Cisco et ne peuvent pas être supprimés`);
  }
  return entier(id, VLAN_MIN, VLAN_MAX, 'id');
}

// Bannière : une seule ligne, sans le délimiteur "#" utilisé pour l'envoyer
const REGEX_BANNIERE = /^[A-Za-z0-9 _.,:;!'()/@=+*-]{0,200}$/;
// Nom d'hôte IOS : commence par une lettre, lettres, chiffres et tirets
const REGEX_HOSTNAME = /^[A-Za-z][A-Za-z0-9-]{0,62}$/;

/**
 * Corps attendu pour les réglages généraux du switch (tous facultatifs) :
 *   { "hostname": "SW1", "gestion": { "ip": "172.20.220.11", "masque": "255.255.0.0" },
 *     "passerelle": "172.20.1.1", "banniere": "Acces reserve" }
 */
export function validerSysteme(corps) {
  verifierObjet(corps);
  refuserChampsInconnus(corps, ['hostname', 'gestion', 'passerelle', 'banniere']);
  const resultat = {};
  if (corps.hostname !== undefined) {
    if (typeof corps.hostname !== 'string' || !REGEX_HOSTNAME.test(corps.hostname)) {
      throw new ErreurValidation('"hostname" : commence par une lettre, puis lettres, chiffres ou tirets (63 max)');
    }
    resultat.hostname = corps.hostname;
  }
  if (corps.gestion !== undefined) {
    verifierObjet(corps.gestion);
    refuserChampsInconnus(corps.gestion, ['ip', 'masque']);
    resultat.gestion = { ip: verifierIp(corps.gestion.ip, 'gestion.ip'), masque: verifierMasque(corps.gestion.masque) };
  }
  if (corps.passerelle !== undefined) resultat.passerelle = verifierIp(corps.passerelle, 'passerelle');
  if (corps.banniere !== undefined) {
    if (typeof corps.banniere !== 'string' || !REGEX_BANNIERE.test(corps.banniere)) {
      throw new ErreurValidation('"banniere" : une ligne de 200 caractères max, sans accent ni #');
    }
    resultat.banniere = corps.banniere.trim();
  }
  if (Object.keys(resultat).length === 0) throw new ErreurValidation('Aucun réglage à appliquer');
  return resultat;
}

/**
 * Contre-mesures contre les ponts et les boucles, sur des ports d'accès :
 * {
 *   "ports": ["Fa0/7", "Fa0/9"] ou "acces" (tous les ports d'accès non protégés),
 *   "bpduguard": true,          // PortFast + BPDU Guard : le port se coupe s'il reçoit un BPDU
 *   "rootguard": true,          // Root Guard : un switch branché ici ne peut pas devenir racine
 *   "stormControl": 5,          // % de broadcast au-delà duquel le port se coupe (0 = retirer)
 *   "portSecurity": 2,          // nombre max d'adresses MAC sur le port (0 = retirer)
 *   "reactivationAuto": 300     // err-disabled réactivé seul après N secondes (0 = jamais)
 * }
 * Chaque réglage est facultatif ; false / 0 retire la protection.
 */
export function validerProtectionPonts(corps) {
  verifierObjet(corps);
  const champs = ['ports', 'bpduguard', 'rootguard', 'stormControl', 'portSecurity', 'reactivationAuto'];
  refuserChampsInconnus(corps, champs);
  const reglages = {};

  if (corps.ports === 'acces') reglages.ports = 'acces';
  else if (Array.isArray(corps.ports) && corps.ports.length > 0 && corps.ports.length <= 64) {
    const vus = new Map();
    for (const p of corps.ports) {
      const port = normaliserInterface(p);
      vus.set(port.court, port);
    }
    reglages.ports = [...vus.values()];
  } else if (corps.ports !== undefined) {
    throw new ErreurValidation('"ports" doit être "acces" ou une liste de 1 à 64 ports');
  }

  for (const champ of ['bpduguard', 'rootguard']) {
    if (corps[champ] === undefined) continue;
    if (typeof corps[champ] !== 'boolean') throw new ErreurValidation(`"${champ}" doit valoir true ou false`);
    reglages[champ] = corps[champ];
  }
  if (corps.stormControl !== undefined) {
    const n = corps.stormControl;
    // IOS accepte 0.00 à 100.00 : deux décimales au plus
    if (typeof n !== 'number' || !Number.isFinite(n) || n < 0 || n > 100 || Math.round(n * 100) !== n * 100) {
      throw new ErreurValidation('"stormControl" doit être un pourcentage entre 0 et 100 (0 = retirer)');
    }
    reglages.stormControl = n;
  }
  if (corps.portSecurity !== undefined) reglages.portSecurity = entier(corps.portSecurity, 0, 64, 'portSecurity');
  if (corps.reactivationAuto !== undefined) {
    const s = corps.reactivationAuto;
    if (s !== 0) entier(s, 30, 86400, 'reactivationAuto');
    reglages.reactivationAuto = s;
  }

  const parPort = ['bpduguard', 'rootguard', 'stormControl', 'portSecurity'].some((c) => c in reglages);
  if (parPort && !reglages.ports) throw new ErreurValidation('"ports" est obligatoire pour une protection de port');
  if (!parPort && !('reactivationAuto' in reglages)) {
    throw new ErreurValidation('Rien à faire : choisir au moins une protection', { champsAutorises: champs });
  }
  return reglages;
}
