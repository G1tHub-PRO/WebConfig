// Dessin d'un switch dans la baie : sa façade (ports sur deux rangées,
// uplinks, port console) et les cordons branchés, dans la couleur de leur VLAN.
//
// La façade est construite d'après les ports que le switch annonce
// (show interfaces status) : un 2960 Plus 24 ports, un 8 ports ou un 48 ports
// ont chacun la bonne façade. Avant la première lecture, la zone des ports est vide.
//
// Rangées comme sur un vrai switch : ports impairs en haut, pairs en bas.
// Les cordons de la rangée du haut partent vers le passe-câbles du haut,
// ceux du bas vers le passe-câbles du bas : ils ne cachent jamais un port.

import { el, svg } from './dom.js';
import { etatLed, expliquerLed, MODES } from './leds.js';
import { couleurVlan } from './couleurs.js';

/** "Fa0/12" -> { type: 'Fa', numero: 12 } */
function decouper(nom) {
  const m = /^([A-Za-z]+)([\d/]*?)(\d+)$/.exec(nom);
  return m ? { type: m[1], numero: Number(m[3]) } : { type: nom, numero: 0 };
}

/**
 * Range les ports annoncés par le switch :
 *  - ports principaux = la famille la plus nombreuse (Fa sur un 2960 Plus, Gi sur un 2960X) ;
 *  - uplinks = les autres (Gi0/1, Gi0/2, Te1/0/1...).
 * @param {string[]} noms
 */
export function organiserPorts(noms) {
  const familles = new Map();
  for (const nom of noms) {
    const { type } = decouper(nom);
    if (!familles.has(type)) familles.set(type, []);
    familles.get(type).push(nom);
  }
  const parNumero = (a, b) => decouper(a).numero - decouper(b).numero;
  const triees = [...familles.values()].sort((a, b) => b.length - a.length);
  const principaux = (triees[0] ?? []).sort(parNumero);
  const uplinks = triees.slice(1).flat().sort(parNumero);
  const colonnes = Math.ceil(principaux.length / 2);
  // Groupes de 6 colonnes (12 ports) comme sur les Catalyst ; un 8 ports = 1 groupe de 4
  const parGroupe = colonnes <= 6 ? colonnes : 6;
  return { principaux, uplinks, colonnes, parGroupe };
}

/** Bouton d'un port RJ45. haut = rangée du haut (clip du connecteur vers le haut). */
function boutonPort(nom, haut, actions) {
  const numero = decouper(nom).numero;
  return el(
    'button',
    {
      type: 'button',
      class: `port ${haut ? 'port--haut' : 'port--bas'}`,
      'data-port': nom,
      'aria-label': `Port ${nom}`,
      // Ctrl+clic (ou Cmd+clic sur Mac) : ajoute le port à la sélection
      onclick: (e) => actions.choisirPort(nom, e.ctrlKey || e.metaKey),
    },
    el('span', { class: 'port__numero', 'aria-hidden': 'true' }, numero),
    el('span', { class: 'port__trou', 'aria-hidden': 'true' }),
    el('span', { class: 'led led--port', 'aria-hidden': 'true' }),
  );
}

/** Ports rangés en colonnes de deux (impair en haut, pair en bas). */
function colonnesDe(noms, actions) {
  const colonnes = [];
  for (let i = 0; i < noms.length; i += 2) {
    colonnes.push(
      el(
        'div',
        { class: 'colonne-ports' },
        boutonPort(noms[i], true, actions),
        noms[i + 1] ? boutonPort(noms[i + 1], false, actions) : null,
      ),
    );
  }
  return colonnes;
}

/** (Re)construit la zone des ports d'une unité à partir de la liste des ports. */
function construirePorts(unite, noms, actions) {
  const { principaux, uplinks, colonnes, parGroupe } = organiserPorts(noms);
  const toutes = colonnesDe(principaux, actions);
  const groupes = [];
  for (let i = 0; i < toutes.length; i += parGroupe) {
    groupes.push(el('div', { class: 'groupe-ports' }, toutes.slice(i, i + parGroupe)));
  }
  const facade = unite.querySelector('.facade');
  facade.style.setProperty('--colonnes', colonnes);
  facade.style.setProperty('--groupes', groupes.length);
  facade.style.setProperty('--uplinks', Math.max(1, Math.ceil(uplinks.length / 2)));
  facade.classList.toggle('facade--dense', colonnes > 12);
  unite.querySelector('.bloc-ports').replaceChildren(...groupes);

  // Uplinks : RJ45 + cage SFP à côté (ports "double usage" des 2960), en colonnes de deux au-delà de 2
  const blocUplinks = unite.querySelector('.bloc-uplinks');
  blocUplinks.hidden = uplinks.length === 0;
  blocUplinks.replaceChildren(
    ...(uplinks.length <= 2
      ? uplinks.map((nom) =>
          el('div', { class: 'uplink' }, boutonPort(nom, true, actions), el('span', { class: 'sfp', 'aria-hidden': 'true' })),
        )
      : colonnesDe(uplinks, actions)),
  );
  unite.dataset.signature = noms.join(',');
}

/** Crée l'unité 1U d'un switch (sans données : elles arrivent avec mettreAJour). */
export function creerUnite(sw, actionsBaie) {
  // Les ports de cette unité savent à quel switch ils appartiennent
  const actions = {
    ...actionsBaie,
    choisirPort: (port, ajouter) => actionsBaie.choisirPort(sw.nom, port, ajouter),
  };

  const facade = el(
    'div',
    { class: 'facade' },
    el('div', { class: 'oreille' }, el('span', { class: 'trou-vis' }), el('span', { class: 'trou-vis' })),
    el(
      'div',
      { class: 'zone-systeme' },
      // L'étiquette collée par le technicien avec le nom du switch
      el('button', { type: 'button', class: 'ruban ruban--nom', onclick: () => actions.choisirSwitch(sw.nom) }, sw.nom),
      el('span', { class: 'serigraphie serigraphie--modele', 'data-modele': '' }, '—'),
      el(
        'div',
        { class: 'leds-systeme' },
        el('span', { class: 'temoin' }, el('span', { class: 'led', 'data-led': 'SYST' }), 'SYST'),
        el('span', { class: 'temoin' }, el('span', { class: 'led', 'data-led': 'RPS' }), 'RPS'),
        MODES.map((m) =>
          el('span', { class: 'temoin' }, el('span', { class: 'led', 'data-led-mode': m }), m),
        ),
        el(
          'button',
          {
            type: 'button',
            class: 'bouton-mode',
            title: 'Change ce que montrent les LED de port (STAT, DUPLX, SPEED)',
            onclick: () => actions.changerModeLed(),
          },
          'MODE',
        ),
      ),
    ),
    el('div', { class: 'bloc-ports' }, el('p', { class: 'facade__attente' }, 'lecture des ports…')),
    el('div', { class: 'bloc-uplinks', hidden: true }),
    el(
      'button',
      {
        type: 'button',
        class: 'port-console',
        title: 'Ouvrir la configuration (running-config)',
        onclick: () => actions.ouvrirConsole(sw.nom),
      },
      el('span', { class: 'port__trou', 'aria-hidden': 'true' }),
      'CONSOLE',
    ),
    el('div', { class: 'oreille' }, el('span', { class: 'trou-vis' }), el('span', { class: 'trou-vis' })),
  );

  const unite = el(
    'article',
    { class: 'unite', 'data-switch': sw.nom, 'aria-label': `Switch ${sw.nom} (${sw.ip})` },
    el('div', { class: 'passe-cables passe-cables--haut' }),
    facade,
    el('div', { class: 'passe-cables passe-cables--bas' }),
    el(
      'p',
      { class: 'unite__legende' },
      el('span', { class: 'unite__ip' }, sw.ip),
      sw.description ? ` · ${sw.description}` : '',
      el('span', { class: 'unite__etat', 'data-etat': '' }),
    ),
    svg('svg', { class: 'cordons', 'aria-hidden': 'true' }),
  );
  unite.actions = actions; // gardé pour reconstruire les ports plus tard
  return unite;
}

/** Applique l'état d'une LED (classes + durée de clignotement en variable CSS). */
function allumer(led, { couleur, duree }) {
  led.classList.remove('led--verte', 'led--orange', 'led--alternee', 'led--clignote');
  if (couleur !== 'eteinte') led.classList.add(`led--${couleur}`);
  if (duree) {
    led.classList.add('led--clignote');
    led.style.setProperty('--duree', `${duree}s`);
  }
}

/**
 * Met à jour une unité avec les dernières données.
 * @param {HTMLElement} unite
 * @param {object} etat  { ports: Map, infos, modeLed, selection: Set, actif, occupe, enErreur }
 */
export function mettreAJour(unite, etat) {
  const { ports, infos, modeLed, selection, actif, occupe, enErreur, alertes } = etat;
  unite.classList.toggle('unite--active', actif);

  // Façade construite (ou reconstruite) dès qu'on connaît la liste des ports
  if (ports && unite.dataset.signature !== [...ports.keys()].join(',')) {
    construirePorts(unite, [...ports.keys()], unite.actions);
  }

  unite.querySelector('[data-modele]').textContent = infos?.modele ?? '—';

  // LED SYST : clignote pendant qu'on dialogue en SSH, orange si la dernière requête a échoué
  const syst = unite.querySelector('[data-led="SYST"]');
  if (occupe) allumer(syst, { couleur: 'verte', duree: 0.35 });
  else if (enErreur) allumer(syst, { couleur: 'orange', duree: null });
  else allumer(syst, { couleur: ports ? 'verte' : 'eteinte', duree: null });

  for (const m of MODES) {
    allumer(unite.querySelector(`[data-led-mode="${m}"]`), {
      couleur: actif && ports && m === modeLed ? 'verte' : 'eteinte',
      duree: null,
    });
  }

  for (const bouton of unite.querySelectorAll('.port[data-port]')) {
    const nom = bouton.dataset.port;
    const port = ports?.get(nom);
    allumer(bouton.querySelector('.led'), etatLed(port, modeLed));
    bouton.classList.toggle('port--choisi', actif && selection.has(nom));
    bouton.classList.toggle('port--coupe', port?.statut === 'disabled');
    // Marque "boucle" / "bloque" posée par la recherche des boucles
    const alerte = alertes?.get(nom);
    if (alerte) bouton.dataset.alerte = alerte.niveau;
    else delete bouton.dataset.alerte;
    // Petite marque de couleur sous le numéro : le VLAN du port, même sans câble
    const vlan = port?.vlan;
    bouton.style.setProperty('--vlan', vlan === 'trunk' ? '#e4e4dc' : vlan ? couleurVlan(vlan).hex : 'transparent');
    bouton.classList.toggle('port--trunk', vlan === 'trunk');
    bouton.title = port
      ? `${nom}${port.description ? ` · ${port.description}` : ''}\n${vlan === 'trunk' ? 'trunk' : `VLAN ${vlan}`} · ${expliquerLed(port, modeLed)}${alerte ? `\n⚠ ${alerte.raisons[0]}` : ''}`
      : nom;
  }

  const texteEtat = unite.querySelector('[data-etat]');
  // Pas encore de ports dessinés : on dit pourquoi
  const attente = unite.querySelector('.facade__attente');
  if (attente) attente.textContent = occupe ? 'lecture des ports…' : enErreur ? 'pas de réponse en SSH' : 'lecture des ports…';
  texteEtat.textContent = occupe ? ' · lecture en SSH…' : enErreur ? ` · ${enErreur}` : '';

  dessinerCordons(unite, ports);
}

// Branchement / débranchement animés (même animation que la présentation) :
// la fiche glisse le long du câble jusqu'au port (ou en ressort) et s'assombrit
// en s'enfonçant dans le trou. La façade est redessinée souvent (débits toutes
// les 2 s) : on retient l'heure de début de chaque animation pour la reprendre
// là où elle en était au lieu de la relancer.
const DUREE_ANIM = 1100; // ms, comme dans la présentation
const branchesConnus = new Map(); // switch -> Set des ports reliés au dernier dessin
const geometries = new Map(); // switch -> Map port -> dessin du cordon (pour le débrancher)
const animations = new Map(); // switch -> Map port -> { sens: 'branche'|'debranche', debut, geo }
let numeroMasque = 0;
const PROPORTION_FICHE = 0.8; // largeur de la fiche / largeur du trou
const RAYON = 12; // rayon du virage du câble (px)
const PASSE_CABLES = 76; // hauteur des passe-câbles (px), voir .passe-cables

/**
 * Dessine les cordons : du bord de la baie jusqu'au connecteur, en passant
 * par le passe-câbles. Chaque cordon a son "couloir" pour ne pas croiser les autres.
 */
export function dessinerCordons(unite, ports) {
  const calque = unite.querySelector('svg.cordons');
  calque.replaceChildren();
  if (!ports) return;

  const boite = unite.getBoundingClientRect();
  calque.setAttribute('viewBox', `0 0 ${boite.width} ${boite.height}`);
  calque.setAttribute('width', boite.width);
  calque.setAttribute('height', boite.height);
  const facade = unite.querySelector('.facade').getBoundingClientRect();
  const yHautFacade = facade.top - boite.top;
  const yBasFacade = facade.bottom - boite.top;

  // Ports reliés, avec la position de leur connecteur
  const relies = [];
  for (const bouton of unite.querySelectorAll('.port[data-port]')) {
    const port = ports.get(bouton.dataset.port);
    if (port?.statut !== 'connected') continue;
    const trou = bouton.querySelector('.port__trou').getBoundingClientRect();
    relies.push({
      port,
      haut: bouton.classList.contains('port--haut'),
      x: trou.left - boite.left + trou.width / 2,
      y: trou.top - boite.top + trou.height / 2,
      trou: { x: trou.left - boite.left, y: trou.top - boite.top, l: trou.width, h: trou.height },
    });
  }

  const geos = new Map();
  // La fiche dépasse du port : les câbles ne tournent qu'au-dessus (ou au-dessous)
  // de la fiche, comme un vrai cordon qui sort droit du switch.
  // sortie = du bord de la façade au premier couloir : ce qui dépasse de la fiche + le virage
  const t = relies[0]?.trou ?? { l: 0, h: 0, y: yHautFacade };
  const k = (t.l * PROPORTION_FICHE) / 42;
  const sortie = Math.max(10, 96 * k - 0.75 * t.h - (t.y - yHautFacade) + RAYON + 2);
  for (const haut of [true, false]) {
    const rangee = relies.filter((c) => c.haut === haut);
    const place = Math.max(10, PASSE_CABLES - 4 - sortie);
    const plusLong = Math.max(1, ...[rangee.filter((c) => c.x < boite.width / 2).length, rangee.filter((c) => c.x >= boite.width / 2).length]);
    const ECART = Math.min(5, place / plusLong); // distance entre deux couloirs
    // Les cordons vont vers le bord le plus proche
    const versGauche = rangee.filter((c) => c.x < boite.width / 2).sort((a, b) => a.x - b.x);
    const versDroite = rangee.filter((c) => c.x >= boite.width / 2).sort((a, b) => b.x - a.x);
    for (const [groupe, xBord] of [[versGauche, -4], [versDroite, boite.width + 4]]) {
      groupe.forEach((c, i) => {
        // Le cordon le plus proche du bord prend le couloir le plus près de la façade
        const yCouloir = haut ? yHautFacade - sortie - i * ECART : yBasFacade + sortie + i * ECART;
        geos.set(c.port.port, geometrie(c, yCouloir, xBord, haut));
      });
    }
  }

  // Ce qui a changé depuis le dernier dessin : câbles branchés, câbles retirés
  const nom = unite.dataset.switch;
  const maintenant = performance.now();
  const enCours = animations.get(nom) ?? new Map();
  animations.set(nom, enCours);
  for (const [p, a] of enCours) if (maintenant - a.debut >= DUREE_ANIM) enCours.delete(p);
  const avant = branchesConnus.get(nom);
  if (avant) {
    for (const p of geos.keys()) {
      if (!avant.has(p)) enCours.set(p, { sens: 'branche', debut: maintenant });
    }
    for (const p of avant) {
      const geo = geometries.get(nom)?.get(p);
      if (!geos.has(p) && geo) enCours.set(p, { sens: 'debranche', debut: maintenant, geo });
    }
  }
  // Un câble rebranché pendant qu'il sortait : on le dessine branché
  for (const [p, a] of enCours) if (a.sens === 'debranche' && geos.has(p)) enCours.delete(p);
  branchesConnus.set(nom, new Set(geos.keys()));
  geometries.set(nom, geos);

  for (const [p, geo] of geos) calque.append(cordon(geo, enCours.get(p), maintenant));
  for (const a of enCours.values()) {
    if (a.sens === 'debranche') calque.append(cordon(a.geo, a, maintenant));
  }
}

/** Le chemin du câble (du bord jusqu'au fond du trou) et ce qu'il faut pour le dessiner. */
function geometrie(c, yCouloir, xBord, haut) {
  const trunk = c.port.vlan === 'trunk';
  const couleur = trunk ? '#e4e4dc' : couleurVlan(c.port.vlan).hex;
  const sens = haut ? -1 : 1;
  const rayon = RAYON;
  const versDroite = xBord > c.x;
  const xCourbe = c.x + (versDroite ? rayon : -rayon);
  // La pointe de la fiche s'arrête aux trois quarts du trou (comme dans la présentation)
  const yFond = haut ? c.trou.y + c.trou.h * 0.75 : c.trou.y + c.trou.h * 0.25;
  // Chemin : horizontale depuis le bord, quart de cercle, puis droit dans le port
  const d = [
    `M ${xBord} ${yCouloir}`,
    `L ${xCourbe} ${yCouloir}`,
    `Q ${c.x} ${yCouloir} ${c.x} ${yCouloir - sens * rayon}`,
    `L ${c.x} ${yFond}`,
  ].join(' ');
  return { d, couleur, trunk, haut, trou: c.trou, port: c.port.port };
}

/** "#rrggbb" éclairci ou assombri (f > 1 ou < 1). */
function nuance(hex, f) {
  const n = parseInt(hex.slice(1), 16);
  return '#' + [16, 8, 0]
    .map((dec) => Math.max(0, Math.min(255, Math.round(((n >> dec) & 255) * f))).toString(16).padStart(2, '0'))
    .join('');
}

/**
 * Fiche RJ45 (même dessin que la présentation) : manchon de la couleur du câble,
 * corps transparent, fils vus à travers, 8 contacts dorés, languette.
 * Pointe en x = 0, tournée vers +x (le sens du câble) ; 42 unités de large.
 */
function ficheRj45(couleur) {
  return [
    svg('path', { d: 'M-96 -11 L-62 -15 L-62 15 L-96 11 Z', fill: nuance(couleur, 0.7) }), // manchon
    svg('rect', { x: -64, y: -17, width: 20, height: 34, rx: 3, fill: couleur }), // manchon, bord
    svg('rect', { x: -46, y: -21, width: 46, height: 42, rx: 2, fill: '#DCE3E6', 'fill-opacity': 0.9, stroke: '#8A979C', 'stroke-width': 2 }), // corps transparent
    svg('rect', { x: -40, y: -14, width: 30, height: 28, fill: couleur, 'fill-opacity': 0.35 }), // fils vus à travers
    ...Array.from({ length: 8 }, (_, k) =>
      svg('rect', { x: -9, y: (-17 + k * 4.6).toFixed(1), width: 7, height: 2.2, fill: '#C9A34A' })), // contacts dorés
    svg('path', { d: 'M-40 -21 L-40 -29 L-14 -25 L-14 -21 Z', fill: '#C4CDD1' }), // languette
  ];
}

/** Un cordon : le câble arrondi puis la fiche RJ45 enfoncée dans le port. */
function cordon(geo, anim, maintenant) {
  const { d, couleur, trunk, haut, trou } = geo;
  const groupe = svg('g', { class: 'cordon', 'data-cordon': geo.port });
  if (anim) {
    groupe.classList.add(`cordon--${anim.sens}`);
    // Reprise de l'animation là où elle en était (délai négatif)
    groupe.style.setProperty('--ecoule', `${-(maintenant - anim.debut)}ms`);
  }

  // Masque : ce qui entre dans le trou s'assombrit jusqu'au noir du fond
  const id = `trou-cordon-${++numeroMasque}`;
  const yBord = haut ? trou.y : trou.y + trou.h; // côté par où entre la fiche
  const yFond = haut ? trou.y + trou.h : trou.y;
  const degrade = svg('linearGradient', { id: `${id}-g`, gradientUnits: 'userSpaceOnUse', x1: 0, y1: yBord, x2: 0, y2: yFond },
    svg('stop', { offset: 0, 'stop-color': '#fff' }),
    svg('stop', { offset: 0.15, 'stop-color': '#fff' }),
    svg('stop', { offset: 0.25, 'stop-color': '#999' }),
    svg('stop', { offset: 0.7, 'stop-color': '#222' }),
    svg('stop', { offset: 1, 'stop-color': '#000' }));
  const masque = svg('mask', { id, maskUnits: 'userSpaceOnUse', x: -2000, y: -2000, width: 6000, height: 6000 },
    svg('rect', { x: -2000, y: -2000, width: 6000, height: 6000, fill: '#fff' }),
    degrade,
    svg('rect', { x: trou.x, y: trou.y, width: trou.l, height: trou.h, fill: `url(#${id}-g)` }));

  // Câble à la même échelle que la fiche (14 unités de large pour 42, comme la présentation)
  const echelle = (trou.l * PROPORTION_FICHE) / 42;
  const cable = svg('g', { class: 'cordon__cable' },
    svg('path', { d, class: 'cordon__ombre', pathLength: 1, style: { 'stroke-width': `${(18 * echelle).toFixed(2)}px` } }),
    svg('path', { d, class: 'cordon__gaine', stroke: nuance(couleur, 0.62), pathLength: 1, style: { 'stroke-width': `${(17 * echelle).toFixed(2)}px` } }),
    svg('path', { d, class: 'cordon__gaine', stroke: couleur, pathLength: 1, style: { 'stroke-width': `${(14 * echelle).toFixed(2)}px` } }));
  // Trunk : liseré noir pointillé, pour le distinguer d'un port d'accès
  if (trunk) cable.append(svg('path', { d, class: 'cordon__rayure' }));

  // La fiche suit le chemin du câble ; à l'arrêt, elle est au bout (dans le port)
  const fiche = svg('g', { class: 'cordon__fiche' },
    svg('g', { transform: `scale(${echelle.toFixed(3)})` }, ...ficheRj45(couleur)));
  fiche.style.setProperty('offset-path', `path('${d}')`);

  groupe.append(masque, svg('g', { mask: `url(#${id})` }, cable, fiche));
  return groupe;
}
