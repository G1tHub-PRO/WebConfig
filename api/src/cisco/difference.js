// Édition de la running-config : on compare la config lue et la config
// modifiée dans l'interface web, et on n'envoie QUE les lignes changées.
//
// Une running-config IOS est faite de blocs :
//   interface FastEthernet0/5        <- ligne "parent" (colonne 0)
//    description PC salle 12         <- lignes "enfants" (commencent par un espace)
//    switchport access vlan 10
//   !
// Pour une ligne enfant modifiée, il faut d'abord renvoyer la ligne parent
// (entrer dans l'interface), puis la nouvelle ligne.

import { ErreurValidation } from '../erreurs.js';

// Lignes d'en-tête ou d'information, jamais renvoyées au switch
const IGNOREES = [/^Building configuration/, /^Current configuration/, /^! ?Last configuration change/, /^! ?NVRAM config last updated/, /^version /, /^end$/];

// Commandes à valeur unique : la nouvelle valeur remplace l'ancienne sans "no" préalable
const REMPLACABLES = [
  /^hostname /, /^ip default-gateway /, /^description /, /^name /, /^switchport mode /,
  /^switchport access vlan /, /^switchport voice vlan /, /^switchport trunk native vlan /,
  /^switchport trunk allowed vlan /, /^speed /, /^duplex /, /^ip address /, /^spanning-tree mode /,
];

// Interfaces physiques : on ne peut pas les supprimer, seulement changer leurs lignes
const PHYSIQUE = /^interface (Fast|Gigabit|TenGigabit)?Ethernet/i;

/**
 * Découpe une config en blocs : Map(parent -> lignes enfants).
 * Les bannières sur plusieurs lignes (banner motd ^C ... ^C) forment une seule entrée.
 */
export function analyserConfig(texte) {
  const blocs = new Map();
  const lignes = String(texte).replace(/\r/g, '').split('\n');
  let courant = null;
  for (let i = 0; i < lignes.length; i++) {
    const brute = lignes[i].replace(/\s+$/, '');
    if (brute === '' || brute.startsWith('!') || IGNOREES.some((r) => r.test(brute))) {
      if (brute.startsWith('!')) courant = null;
      continue;
    }
    // Bannière : on regroupe jusqu'au délimiteur de fin
    const banniere = /^banner \S+ (\^C|.)/.exec(brute);
    if (banniere) {
      const delim = banniere[1];
      let texteBanniere = brute;
      const ouverte = brute.slice(brute.indexOf(delim) + delim.length);
      if (!ouverte.includes(delim)) {
        while (++i < lignes.length) {
          texteBanniere += `\n${lignes[i].replace(/\r/g, '')}`;
          if (lignes[i].includes(delim)) break;
        }
      }
      blocs.set(texteBanniere, []);
      courant = null;
      continue;
    }
    if (/^\s/.test(brute)) {
      if (courant === null) throw new ErreurValidation(`Ligne indentée sans bloc parent : "${brute.trim()}"`);
      blocs.get(courant).push(brute.trim());
    } else {
      courant = brute;
      if (!blocs.has(courant)) blocs.set(courant, []);
    }
  }
  return blocs;
}

/** Préfixe commun d'une commande à valeur unique ("hostname "), ou null. */
function cleRemplacable(ligne) {
  const r = REMPLACABLES.find((x) => x.test(ligne));
  return r ? ligne.match(r)[0] : null;
}

/**
 * Lignes à retirer et à ajouter dans une liste, avec "no" quand il faut.
 * @returns {string[]}
 */
function differenceLignes(avant, apres) {
  const retirees = avant.filter((l) => !apres.includes(l));
  const ajoutees = apres.filter((l) => !avant.includes(l));
  const clesAjoutees = new Set(ajoutees.map(cleRemplacable).filter(Boolean));
  const commandes = [];
  for (const ligne of retirees) {
    if (/^banner /.test(ligne)) throw new ErreurValidation('La bannière se change dans l\'onglet Réglages');
    // Valeur remplacée par une nouvelle : pas besoin du "no"
    if (clesAjoutees.has(cleRemplacable(ligne))) continue;
    // Retirer "no X" revient à remettre "X" ; retirer "X" se fait avec "no X"
    commandes.push(ligne.startsWith('no ') ? ligne.slice(3) : `no ${ligne}`);
  }
  for (const ligne of ajoutees) {
    if (/^banner /.test(ligne)) throw new ErreurValidation('La bannière se change dans l\'onglet Réglages');
    commandes.push(ligne);
  }
  return commandes;
}

/**
 * Compare deux running-config et renvoie les commandes à taper en mode config.
 * @returns {{ lignes: string[], resume: { ajoutees: number, retirees: number, blocs: string[] } }}
 */
export function differenceConfig(ancienne, nouvelle) {
  const avant = analyserConfig(ancienne);
  const apres = analyserConfig(nouvelle);
  const lignes = [];
  const blocsTouches = [];

  // Lignes et blocs qui n'existent plus
  for (const [parent, enfants] of avant) {
    if (apres.has(parent)) continue;
    if (PHYSIQUE.test(parent)) {
      throw new ErreurValidation(`On ne peut pas supprimer le port physique "${parent}" : modifier ou retirer ses lignes à la place`);
    }
    if (enfants.length === 0) {
      // ligne simple : remplacée par une nouvelle valeur ou supprimée
      const cle = cleRemplacable(parent);
      if (cle && [...apres.keys()].some((p) => p.startsWith(cle))) continue;
      lignes.push(...differenceLignes([parent], []));
    } else {
      lignes.push(`no ${parent}`);
    }
    blocsTouches.push(parent);
  }

  // Lignes et blocs nouveaux ou modifiés
  for (const [parent, enfants] of apres) {
    if (!avant.has(parent)) {
      if (enfants.length === 0) lignes.push(...differenceLignes([], [parent]));
      else lignes.push(parent, ...enfants, 'exit');
      blocsTouches.push(parent);
      continue;
    }
    const changements = differenceLignes(avant.get(parent), enfants);
    if (changements.length > 0) {
      lignes.push(parent, ...changements, 'exit');
      blocsTouches.push(parent);
    }
  }

  return { lignes, blocs: blocsTouches };
}

/** Config sans les lignes d'en-tête variables, pour comparer deux lectures. */
export function empreinteConfig(texte) {
  return [...analyserConfig(texte)].map(([p, e]) => [p, ...e].join('\n')).join('\n');
}
