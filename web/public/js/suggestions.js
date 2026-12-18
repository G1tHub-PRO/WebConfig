// Suggestions de commandes IOS pendant la frappe (onglet Commandes de la console).
// Comme dans un jeu : on tape le début d'un mot, la liste propose la suite,
// Tab complète, flèches haut / bas pour choisir.
//
// Le mode (SW1#, (config)#, (config-if)#, (config-vlan)#) est déduit des lignes
// déjà tapées au-dessus : "configure terminal", "interface ...", "vlan ...", "exit", "end".
// Seules des commandes que le filtre de l'API laisse passer sont proposées.
// Ce fichier ne touche pas à la page : il est testé dans web/test/suggestions.test.js.

// ------------------------------------------------------------- l'arbre des commandes
// Un nœud : { aide, mots: { mot: nœud }, arg: { type, aide, suite: nœud } }
// type d'argument : port, plage (ports), vlan, vlans (liste), nombre, ip, masque, texte, reste (fin de ligne libre)

const n = (aide, mots = {}, arg = null) => ({ aide, mots, arg });
const arg = (type, aide, suite = null) => ({ type, aide, suite });
const fin = (aide) => n(aide);

const SHOW = n('afficher', {
  'running-config': fin('configuration en cours'),
  'startup-config': fin('configuration sauvegardée'),
  version: fin('modèle, IOS, uptime'),
  vlan: n('VLAN', { brief: fin('liste courte') }),
  interfaces: n('interfaces', {
    status: fin('état des ports'),
    trunk: fin('ports en trunk'),
    description: fin('descriptions'),
    counters: fin('compteurs'),
  }, arg('port', '<port>', n('', { status: fin('état'), switchport: fin('mode, VLAN') }))),
  ip: n('IP', {
    interface: n('interfaces IP', { brief: fin('adresses des interfaces') }),
    route: fin('table de routage'),
  }),
  'mac': n('adresses MAC', { 'address-table': fin('table MAC') }),
  'spanning-tree': n('spanning tree', {
    summary: fin('résumé'),
    detail: fin('détail'),
    vlan: n('', {}, arg('vlan', '<vlan>')),
  }),
  cdp: n('voisins Cisco', { neighbors: n('voisins', { detail: fin('détail') }) }),
  etherchannel: n('EtherChannel', { summary: fin('résumé') }),
  inventory: fin('matériel'),
  clock: fin('heure'),
  logging: fin('journal'),
  users: fin('sessions ouvertes'),
});

const EXEC = n('', {
  show: SHOW,
  ping: n('tester une adresse', {}, arg('ip', '<adresse IP>')),
  traceroute: n('chemin vers une adresse', {}, arg('ip', '<adresse IP>')),
  configure: n('entrer en configuration', { terminal: fin('(config)#') }),
});

const VLAN_PORT = n('', {}, arg('vlan', '<vlan>'));

const INTERFACE = n('', {
  description: n('description du port', {}, arg('reste', '<texte>')),
  shutdown: fin('couper le port'),
  switchport: n('mode et VLAN', {
    mode: n('mode du port', { access: fin('un seul VLAN'), trunk: fin('plusieurs VLAN') }),
    access: n('mode access', { vlan: VLAN_PORT }),
    trunk: n('mode trunk', {
      'allowed': n('VLAN autorisés', { vlan: n('', { add: n('ajouter', {}, arg('vlans', '<liste>')), remove: n('retirer', {}, arg('vlans', '<liste>')), all: fin('tous') }, arg('vlans', '<liste ex. 10,20-30>')) }),
      native: n('VLAN natif', { vlan: VLAN_PORT }),
    }),
  }),
  speed: n('vitesse', { 10: fin('10 Mb/s'), 100: fin('100 Mb/s'), auto: fin('automatique') }),
  duplex: n('duplex', { full: fin('full'), half: fin('half'), auto: fin('automatique') }),
  'spanning-tree': n('spanning tree', { portfast: fin('démarrage rapide (poste)') }),
  ip: n('IP (interface Vlan)', { address: n('adresse', {}, arg('ip', '<adresse IP>', n('', {}, arg('masque', '<masque>')))) }),
  'do': null, // rempli plus bas (show depuis le mode config)
  exit: fin('revenir en (config)#'),
  end: fin('revenir en SW#'),
});

const VLAN = n('', {
  name: n('nom du VLAN', {}, arg('texte', '<nom>')),
  exit: fin('revenir en (config)#'),
  end: fin('revenir en SW#'),
});

const CONFIG = n('', {
  interface: n('régler un port', {
    range: n('plusieurs ports', {}, arg('plage', '<ports ex. Fa0/1 - 4>')),
    vlan: n('interface de gestion', {}, arg('vlan', '<vlan>')),
  }, arg('port', '<port>')),
  vlan: n('créer / régler un VLAN', {}, arg('nombre', '<2-1001>')),
  hostname: n('nom du switch', {}, arg('texte', '<nom>')),
  ip: n('IP', { 'default-gateway': n('passerelle', {}, arg('ip', '<adresse IP>')) }),
  banner: n('bannière', { motd: n('message du jour', {}, arg('reste', '#texte#')) }),
  'spanning-tree': n('spanning tree', {
    mode: n('mode', { pvst: fin('PVST+'), 'rapid-pvst': fin('Rapid PVST+') }),
    vlan: n('', {}, arg('vlan', '<vlan>', n('', { priority: n('priorité', {}, arg('nombre', '<0-61440, par 4096>')) }))),
  }),
  'do': null,
  exit: fin('revenir en SW#'),
  end: fin('revenir en SW#'),
});

// "no ..." : les mêmes commandes, précédées de no
CONFIG.mots.no = n('annuler une commande', {
  vlan: n('supprimer un VLAN', {}, arg('vlan', '<vlan>')),
  'spanning-tree': CONFIG.mots['spanning-tree'],
  ip: CONFIG.mots.ip,
  banner: n('', { motd: fin('retirer la bannière') }),
});
INTERFACE.mots.no = n('annuler une commande', {
  shutdown: fin('rallumer le port'),
  description: fin('retirer la description'),
  switchport: n('', { access: n('', { vlan: fin('retour au VLAN 1') }), mode: INTERFACE.mots.switchport.mots.mode }),
  'spanning-tree': INTERFACE.mots['spanning-tree'],
});
VLAN.mots.no = n('annuler une commande', { name: fin('retirer le nom') });

// "do show ..." depuis les modes de configuration
const DO = n('commande exec', { show: SHOW, ping: EXEC.mots.ping });
CONFIG.mots.do = DO;
INTERFACE.mots.do = DO;
VLAN.mots.do = DO;

const ARBRES = { exec: EXEC, config: CONFIG, interface: INTERFACE, vlan: VLAN };

// ------------------------------------------------------------- le mode courant

/** Le mot tapé désigne-t-il ce mot-clé ? (abréviations IOS : "conf" = configure) */
function abrege(tape, motCle) {
  return tape.length > 0 && motCle.startsWith(tape.toLowerCase());
}

/** Mode après avoir tapé ces lignes, en partant de SW#. */
export function modeApres(lignes) {
  let mode = 'exec';
  for (const brute of lignes) {
    const mots = brute.trim().split(/\s+/).filter(Boolean);
    if (!mots.length) continue;
    const [a, b] = mots;
    if (abrege(a, 'end')) mode = 'exec';
    else if (abrege(a, 'exit')) mode = mode === 'interface' || mode === 'vlan' ? 'config' : 'exec';
    else if (mode === 'exec' && a.length >= 4 && abrege(a, 'configure') && (!b || abrege(b, 'terminal'))) mode = 'config';
    else if (mode !== 'exec' && a.length >= 3 && abrege(a, 'interface')) mode = 'interface';
    else if (mode !== 'exec' && a.toLowerCase() === 'vlan' && /^\d/.test(b ?? '')) mode = 'vlan';
  }
  return mode;
}

export const INVITES = { exec: '#', config: '(config)#', interface: '(config-if)#', vlan: '(config-vlan)#' };

// ------------------------------------------------------------- les suggestions

/**
 * Ce qu'on peut proposer pour le texte tapé jusqu'au curseur.
 * @param {string} avantCurseur  tout le texte avant le curseur (plusieurs lignes possibles)
 * @param {{ ports?: string[], vlans?: {id:number, nom?:string}[], protegees?: string[], vlansProteges?: number[] }} contexte
 * @returns {{ mode: string, debut: number, partiel: string, options: {texte:string, aide:string, suite:boolean, protege?:boolean}[], syntaxe: string }}
 *   debut = position (dans avantCurseur) du mot en cours, à remplacer par l'option choisie
 */
export function suggerer(avantCurseur, contexte = {}) {
  const lignes = avantCurseur.split('\n');
  const ligne = lignes.pop();
  const mode = modeApres(lignes);
  const vide = { mode, debut: avantCurseur.length, partiel: '', options: [], syntaxe: '' };

  const mots = ligne.replace(/^\s+/, '').split(/\s+/);
  const partiel = mots.pop(); // mot en cours ('' si on vient de taper une espace)
  const debut = avantCurseur.length - partiel.length;

  let noeud = ARBRES[mode];
  const chemin = [];
  for (let i = 0; i < mots.length; i++) {
    const mot = mots[i];
    const suivant = descendre(noeud, mot);
    if (!suivant) return vide; // commande inconnue : rien à proposer
    if (suivant.reste) return { ...vide, syntaxe: [...chemin, suivant.libelle].join(' ') };
    chemin.push(suivant.libelle);
    noeud = suivant.noeud;
    if (!noeud) return vide;
  }

  const options = [];
  for (const [mot, fils] of Object.entries(noeud.mots)) {
    if (!fils || (partiel && !abrege(partiel, mot))) continue;
    options.push({ texte: mot, aide: fils.aide, suite: aSuite(fils) });
  }
  if (noeud.arg) options.push(...valeurs(noeud.arg, partiel, contexte));

  const attendu = [...Object.keys(noeud.mots).filter((m) => noeud.mots[m]), ...(noeud.arg ? [noeud.arg.aide] : [])];
  const syntaxe = attendu.length ? `${chemin.join(' ')} ${attendu.length > 4 ? '…' : attendu.join(' | ')}`.trim() : '';
  // Le mot est déjà complet et rien d'autre ne commence pareil : inutile d'afficher la liste
  if (options.length === 1 && options[0].texte.toLowerCase() === partiel.toLowerCase()) options.length = 0;
  return { mode, debut, partiel, options: options.slice(0, 40), syntaxe };
}

/** Passe un mot complet : mot-clé (même abrégé, s'il n'y a qu'un candidat) ou argument. */
function descendre(noeud, mot) {
  const exact = noeud.mots[mot.toLowerCase()];
  if (exact) return { noeud: exact, libelle: mot.toLowerCase() };
  const candidats = Object.keys(noeud.mots).filter((m) => noeud.mots[m] && abrege(mot, m));
  if (candidats.length === 1) return { noeud: noeud.mots[candidats[0]], libelle: candidats[0] };
  if (noeud.arg) {
    if (['reste', 'plage'].includes(noeud.arg.type)) return { reste: true, libelle: noeud.arg.aide };
    return { noeud: noeud.arg.suite ?? fin(''), libelle: mot };
  }
  return null;
}

function aSuite(noeud) {
  return Boolean(noeud && (noeud.arg || Object.values(noeud.mots).some(Boolean)));
}

/** Valeurs proposées pour un argument : les ports et VLAN du switch, sinon rien (la syntaxe suffit). */
function valeurs(a, partiel, contexte) {
  const p = partiel.toLowerCase();
  const suite = aSuite(a.suite);
  if (a.type === 'port' || a.type === 'plage') {
    const protegees = (contexte.protegees ?? []).map((x) => x.toLowerCase());
    return (contexte.ports ?? [])
      .filter((port) => port.toLowerCase().startsWith(p))
      .map((port) => {
        const protege = protegees.includes(port.toLowerCase());
        return { texte: port, aide: protege ? 'protégé : refusé' : 'port', suite, protege };
      });
  }
  if (a.type === 'vlan') {
    const proteges = contexte.vlansProteges ?? [];
    return (contexte.vlans ?? [])
      .filter((v) => String(v.id).startsWith(p))
      .map((v) => {
        const protege = proteges.includes(v.id) && v.id !== 1;
        return { texte: String(v.id), aide: protege ? `${v.nom ?? ''} — protégé`.trim() : v.nom ?? 'VLAN', suite, protege };
      });
  }
  return [];
}
