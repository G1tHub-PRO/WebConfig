// Filtre des commandes IOS tapées dans la console de l'interface web
// (et des lignes produites par l'édition de la running-config).
//
// Principe :
//   - en mode exec (SW1#), seules quelques commandes de lecture sont permises :
//     show, ping, traceroute, et "configure terminal" pour entrer en config ;
//   - en mode config, tout est permis SAUF une liste de commandes dangereuses
//     (comptes, mots de passe, SSH, démarrage, effacement...) ;
//   - les ports et VLAN protégés (.env) restent intouchables, comme dans le reste de l'API.
//
// IOS accepte les abréviations ("rel" pour reload, "int" pour interface) :
// chaque mot tapé est donc comparé au DÉBUT des mots-clés, pas seulement au mot entier.

import { ErreurInterdit, ErreurValidation } from '../erreurs.js';
import { normaliserInterface } from '../validation.js';

const MAX_LIGNES = 60;
const MAX_LONGUEUR = 240;

// Commandes permises en mode exec : [mot 1, mot 2 éventuel]
const EXEC_PERMISES = [['show'], ['ping'], ['traceroute']];

// Mots-clés interdits partout (premier mot de la ligne, après "no" / "default" / "do")
const INTERDITS = [
  // effacer, redémarrer, fichiers
  'reload', 'erase', 'delete', 'format', 'copy', 'write', 'rename', 'mkdir', 'rmdir', 'squeeze', 'fsck',
  'archive', 'boot', 'config-register', 'upgrade', 'software', 'license',
  // accès au switch : comptes, mots de passe, lignes VTY / console, SSH
  'username', 'enable', 'password', 'secret', 'privilege', 'aaa', 'line', 'crypto', 'key', 'login',
  // contournement du filtre ou flots de messages
  'alias', 'parser', 'macro', 'event', 'kron', 'tclsh', 'tclquit', 'debug', 'undebug', 'terminal', 'test',
  'telnet', 'ssh', 'connect', 'disconnect', 'setup', 'send', 'more',
  // VTP peut effacer tous les VLAN ; SNMP contient des secrets
  'vtp', 'snmp-server', 'service',
];

// Interdits sur deux mots : [mot 1, mot 2]
const INTERDITS_DEUX_MOTS = [
  ['ip', 'ssh'], ['ip', 'scp'], ['ip', 'http'], ['ip', 'domain-name'], ['ip', 'domain'], ['clock', 'set'],
];

const RAISONS = {
  reload: 'redémarre le switch',
  erase: 'efface la configuration',
  delete: 'supprime des fichiers de la flash',
  format: 'efface la flash',
  copy: 'copie des fichiers (utiliser le bouton write memory pour sauvegarder)',
  write: 'utiliser le bouton write memory pour sauvegarder',
  boot: "change l'image de démarrage",
  username: "touche aux comptes d'accès",
  enable: "touche au mot de passe enable",
  line: "touche aux lignes console / VTY (risque de couper l'accès SSH de l'API)",
  crypto: 'touche aux clés SSH du switch',
  vtp: 'peut effacer tous les VLAN',
  alias: 'permettrait de renommer une commande pour passer le filtre',
};

/** Le mot tapé est-il une abréviation (ou le mot entier) du mot-clé ? */
function abrege(tape, motCle, minimum = 2) {
  return tape.length >= Math.min(minimum, motCle.length) && motCle.startsWith(tape);
}

/**
 * Développe "fa0/1 - 3, gi0/1" (interface range) en liste de ports normalisés.
 * Renvoie null si la syntaxe n'est pas comprise : la ligne est alors refusée.
 */
function developperPlage(texte) {
  const ports = [];
  for (const morceau of texte.split(',')) {
    const m = /^\s*([a-z]+\s*[\d/]*\/)(\d+)\s*(?:-\s*(\d+))?\s*$/i.exec(morceau);
    if (!m) return null;
    const debut = Number(m[2]);
    const fin = m[3] !== undefined ? Number(m[3]) : debut;
    if (fin < debut || fin - debut > 64) return null;
    for (let n = debut; n <= fin; n++) {
      try {
        ports.push(normaliserInterface(`${m[1].replace(/\s+/g, '')}${n}`));
      } catch {
        return null;
      }
    }
  }
  return ports;
}

/** Liste de VLAN "10,20-25" -> [10, 20, 21, ...] (null si illisible). */
function developperVlans(texte) {
  const ids = [];
  for (const morceau of texte.split(',')) {
    const m = /^\s*(\d+)\s*(?:-\s*(\d+))?\s*$/.exec(morceau);
    if (!m) return null;
    const fin = Number(m[2] ?? m[1]);
    for (let n = Number(m[1]); n <= fin && ids.length < 4096; n++) ids.push(n);
  }
  return ids;
}

/**
 * Vérifie une liste de lignes et renvoie les lignes à envoyer.
 * Lève ErreurValidation (forme) ou ErreurInterdit (commande refusée), en
 * indiquant le numéro de ligne : RIEN n'est envoyé si une seule ligne est refusée.
 *
 * @param {string[]} lignes
 * @param {{ interfacesProtegees: string[], vlanProteges: number[] }} protections
 * @param {{ modeDepart?: 'exec' | 'config' }} options
 * @returns {{ commandes: string[] }}  avec "end" ajouté si on finit en mode config
 */
export function filtrerCommandes(lignes, protections, { modeDepart = 'exec' } = {}) {
  if (!Array.isArray(lignes)) throw new ErreurValidation('"commandes" doit être une liste de lignes');
  const propres = lignes.map((l) => (typeof l === 'string' ? l.trim() : l)).filter((l) => l !== '' && l !== '!');
  if (propres.length === 0) throw new ErreurValidation('Aucune commande à envoyer');
  if (propres.length > MAX_LIGNES) throw new ErreurValidation(`${MAX_LIGNES} lignes au maximum par envoi`);

  // Profondeur : 0 = exec, 1 = config, 2 = sous-mode (interface, vlan...)
  let profondeur = modeDepart === 'config' ? 1 : 0;
  const sortie = [];

  propres.forEach((ligne, index) => {
    const n = index + 1;
    const refuser = (raison) => {
      throw new ErreurInterdit(`Ligne ${n} refusée : "${ligne}" ${raison}`);
    };
    if (typeof ligne !== 'string' || ligne.length > MAX_LONGUEUR) {
      throw new ErreurValidation(`Ligne ${n} : texte de ${MAX_LONGUEUR} caractères maximum attendu`);
    }
    // Caractères invisibles (retour à la ligne caché, Ctrl+Z...) et "?" (aide IOS) refusés
    if (/[\x00-\x1f\x7f?]/.test(ligne) || /[^\x20-\x7e]/.test(ligne)) {
      throw new ErreurValidation(`Ligne ${n} : caractère non permis (accents, "?", caractères invisibles)`);
    }

    let mots = ligne.toLowerCase().split(/\s+/);
    if (mots[0] === 'do') {
      mots = mots.slice(1);
      if (profondeur === 0) refuser('"do" ne sert qu\'en mode config');
      verifierExec(mots, refuser);
      sortie.push(ligne);
      return;
    }

    // Fin du mode config
    if (abrege(mots[0], 'end', 3) && mots.length === 1) {
      profondeur = 0;
      sortie.push(ligne);
      return;
    }
    if (abrege(mots[0], 'exit', 3) && mots.length === 1) {
      if (profondeur === 0) refuser('fermerait la session SSH');
      profondeur = Math.max(0, profondeur - 1);
      sortie.push(ligne);
      return;
    }

    if (profondeur === 0) {
      // Entrée en mode config : uniquement "configure terminal" (sinon IOS pose une question)
      if (abrege(mots[0], 'configure', 4)) {
        if (mots.length !== 2 || !abrege(mots[1], 'terminal', 1)) refuser('utiliser "configure terminal"');
        profondeur = 1;
        sortie.push(ligne);
        return;
      }
      verifierExec(mots, refuser);
      sortie.push(ligne);
      return;
    }

    // ---- Mode config ----
    // "no" et "default" annulent ou remettent à zéro : on vérifie la commande qui suit
    let sansPrefixe = mots;
    if (sansPrefixe[0] === 'no' || abrege(sansPrefixe[0], 'default', 3)) sansPrefixe = sansPrefixe.slice(1);
    const [m1 = '', m2 = ''] = sansPrefixe;

    for (const motCle of INTERDITS) {
      if (abrege(m1, motCle, 3) || m1 === motCle) refuser(RAISONS[motCle] ?? 'fait partie des commandes bloquées');
    }
    for (const [a, b] of INTERDITS_DEUX_MOTS) {
      if (abrege(m1, a, 2) && m2 && abrege(m2, b, 2)) refuser('fait partie des commandes bloquées');
    }

    // Interfaces protégées
    if (abrege(m1, 'interface', 3)) {
      const reste = ligne.split(/\s+/).slice(mots.length - sansPrefixe.length + 1).join(' ');
      verifierInterface(reste, protections, refuser);
      if (sansPrefixe === mots) profondeur = 2;
      sortie.push(ligne);
      return;
    }

    // VLAN protégés : "vlan 99", "no vlan 99", "vlan 10,99"
    if (abrege(m1, 'vlan', 3)) {
      const ids = developperVlans(sansPrefixe.slice(1).join(''));
      if (!ids) refuser('liste de VLAN illisible');
      const protege = ids.find((id) => protections.vlanProteges.includes(id));
      if (protege !== undefined) refuser(`touche au VLAN protégé ${protege}`);
      if (sansPrefixe === mots) profondeur = 2;
      sortie.push(ligne);
      return;
    }

    // Port mis dans un VLAN protégé (comme PATCH /interfaces)
    const acces = /^switchport\s+(?:access|voice)\s+vlan\s+(\d+)$/i.exec(sansPrefixe.join(' '));
    if (acces && protections.vlanProteges.includes(Number(acces[1]))) {
      refuser(`met le port dans le VLAN protégé ${acces[1]}`);
    }

    sortie.push(ligne);
  });

  // On ne laisse jamais la session en mode config
  if (profondeur > 0) sortie.push('end');
  return { commandes: sortie };
}

/** Mode exec : seules les commandes de lecture passent. */
function verifierExec(mots, refuser) {
  const permise = EXEC_PERMISES.some(([a]) => abrege(mots[0] ?? '', a, 2));
  if (!permise) {
    const motCle = INTERDITS.find((m) => abrege(mots[0] ?? '', m, 3));
    refuser(
      motCle && RAISONS[motCle]
        ? `: ${RAISONS[motCle]}`
        : ': en mode exec, seules show, ping, traceroute et configure terminal sont permises',
    );
  }
}

/** "interface Fa0/24", "interface range fa0/20 - 24", "interface Vlan99" */
function verifierInterface(reste, protections, refuser) {
  const texte = reste.trim();
  const vlan = /^vlan\s*(\d+)$/i.exec(texte);
  if (vlan) {
    if (protections.vlanProteges.includes(Number(vlan[1]))) {
      refuser(`touche à l'interface du VLAN protégé ${vlan[1]} (utiliser l'onglet Réglages pour l'IP de gestion)`);
    }
    return;
  }
  if (/^(port-channel|po|loopback|lo|tunnel)\s*\d+$/i.test(texte)) return;

  const range = /^range\s+(.+)$/i.exec(texte);
  const ports = range ? developperPlage(range[1]) : developperPlage(texte);
  if (!ports) refuser(': interface non reconnue');
  const protege = ports.find((p) => protections.interfacesProtegees.includes(p.court));
  if (protege) refuser(`touche au port protégé ${protege.court} (lien vers le serveur API ou uplink)`);
}
