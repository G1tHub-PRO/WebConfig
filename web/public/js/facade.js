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
  texteEtat.textContent = occupe ? ' · lecture en SSH…' : enErreur ? ` · échec SSH : ${enErreur}` : '';

  dessinerCordons(unite, ports);
}

/**
 * Dessine les cordons : du connecteur jusqu'au bord de la baie, en passant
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
      trouve: bouton.classList.contains('port--trouve'),
      x: trou.left - boite.left + trou.width / 2,
      y: trou.top - boite.top + trou.height / 2,
      largeur: trou.width,
      hauteur: trou.height,
    });
  }

  const ECART = 5; // distance entre deux couloirs
  for (const haut of [true, false]) {
    const rangee = relies.filter((c) => c.haut === haut);
    // Les cordons vont vers le bord le plus proche
    const versGauche = rangee.filter((c) => c.x < boite.width / 2).sort((a, b) => a.x - b.x);
    const versDroite = rangee.filter((c) => c.x >= boite.width / 2).sort((a, b) => b.x - a.x);
    for (const [groupe, xBord] of [[versGauche, -4], [versDroite, boite.width + 4]]) {
      groupe.forEach((c, i) => {
        // Le cordon le plus proche du bord prend le couloir le plus près de la façade
        const yCouloir = haut ? yHautFacade - 10 - i * ECART : yBasFacade + 10 + i * ECART;
        calque.append(cordon(c, yCouloir, xBord, haut));
      });
    }
  }
}

/** Un cordon : la fiche RJ45 (manchon coloré) puis le câble arrondi. */
function cordon(c, yCouloir, xBord, haut) {
  const trunk = c.port.vlan === 'trunk';
  const couleur = trunk ? '#e4e4dc' : couleurVlan(c.port.vlan).hex;
  const sens = haut ? -1 : 1;
  const rayon = Math.min(14, Math.abs(yCouloir - c.y) - 4);
  const versDroite = xBord > c.x;
  const xCourbe = c.x + (versDroite ? rayon : -rayon);
  // Chemin : descente/montée verticale, quart de cercle, puis horizontale jusqu'au bord
  const d = [
    `M ${c.x} ${c.y}`,
    `L ${c.x} ${yCouloir - sens * rayon}`,
    `Q ${c.x} ${yCouloir} ${xCourbe} ${yCouloir}`,
    `L ${xBord} ${yCouloir}`,
  ].join(' ');

  const groupe = svg('g', { class: c.trouve ? 'cordon cordon--trouve' : 'cordon', 'data-cordon': c.port.port });
  groupe.append(
    svg('path', { d, class: 'cordon__ombre' }),
    svg('path', { d, class: 'cordon__gaine', stroke: couleur }),
  );
  // Trunk : liseré noir pointillé, pour le distinguer d'un port d'accès
  if (trunk) groupe.append(svg('path', { d, class: 'cordon__rayure' }));
  // Le manchon de la fiche, qui sort du port
  const l = c.largeur * 0.7;
  const h = c.hauteur * 0.8;
  groupe.append(
    svg('rect', {
      x: c.x - l / 2,
      y: haut ? c.y - h * 0.75 : c.y - h * 0.25,
      width: l,
      height: h,
      rx: 1.5,
      class: 'cordon__manchon',
      fill: couleur,
    }),
  );
  return groupe;
}
