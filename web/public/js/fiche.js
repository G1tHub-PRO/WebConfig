// La fiche sous la baie :
//  - sans port choisi : l'étiquette d'identité du switch (show version) ;
//  - avec un port choisi : ses compteurs (show interfaces) et le formulaire
//    pour le configurer (mode, VLAN, description, shutdown).

import { el, svg } from './dom.js';
import { couleurVlan, texteSur } from './couleurs.js';
import { maintenirPourConfirmer } from './interactions.js';

/** 815000 -> "815 kb/s" */
export function debit(bps) {
  if (bps === null || bps === undefined) return '—';
  if (bps >= 1e9) return `${(bps / 1e9).toFixed(2)} Gb/s`;
  if (bps >= 1e6) return `${(bps / 1e6).toFixed(1)} Mb/s`;
  if (bps >= 1e3) return `${Math.round(bps / 1e3)} kb/s`;
  return `${bps} b/s`;
}

const nombre = (n) => (n === null || n === undefined ? '—' : n.toLocaleString('fr-FR'));

/** Ligne "clé : valeur" d'une étiquette. */
const ligne = (cle, valeur) => [el('dt', null, cle), el('dd', null, valeur ?? '—')];

/** Ligne en attente : une barre grise qui ondule pendant la lecture en SSH (squelette). */
const ligneSquelette = (cle, largeur) => [
  el('dt', null, cle),
  el('dd', null, el('span', { class: 'squelette', style: { width: `${largeur}ch` }, 'aria-hidden': 'true' })),
];

// ------------------------------------------------------------------------
// Identité du switch
// ------------------------------------------------------------------------

/**
 * @param {boolean} enLecture  true pendant la lecture en SSH : on affiche un squelette
 */
export function ficheSwitch(sw, infos, ports, enLecture = false) {
  const relies = ports ? [...ports.values()].filter((p) => p.statut === 'connected').length : null;
  const ipGestion = infos?.interfaces?.find((i) => i.ip)?.ip;
  return el(
    'div',
    { class: 'fiche-switch' },
    el('p', { class: 'fiche__surtitre' }, 'switch'),
    el('h2', { class: 'fiche__geant' }, sw.nom),
    el(
      'p',
      { class: 'fiche__resume' },
      relies !== null
        ? `${relies} port(s) reliés sur 26. Cliquer un port pour le voir et le régler.`
        : enLecture
          ? 'Lecture du switch en SSH…'
          : 'Ports pas encore lus.',
    ),
    // L'étiquette signalétique, comme celle collée sous le switch
    !infos && enLecture
      ? el(
          'dl',
          { class: 'signaletique', 'aria-busy': 'true' },
          [['Modèle', 15], ['IOS', 11], ['Image', 34], ['N° de série', 11], ['MAC', 17], ['IP de gestion', 13], ['Allumé depuis', 26]].map(
            ([cle, largeur]) => ligneSquelette(cle, largeur),
          ),
        )
      : el(
          'dl',
          { class: 'signaletique' },
          ligne('Modèle', infos?.modele),
          ligne('IOS', infos?.versionIos),
          ligne('Image', infos?.image),
          ligne('N° de série', infos?.numeroSerie),
          ligne('MAC', infos?.adresseMac),
          ligne('IP de gestion', ipGestion ?? sw.ip),
          ligne('Allumé depuis', infos?.uptime),
        ),
  );
}

// ------------------------------------------------------------------------
// Fiche d'un port
// ------------------------------------------------------------------------

/**
 * @param {object} p        le port (élément de GET /ports)
 * @param {Array} vlans     VLAN du switch (infos.vlans)
 * @param {object} actions  { fermer, appliquer(noms, reglages, progression), succesRecent }
 */
export function fichePort(p, vlans, actions) {
  const trunk = p.vlan === 'trunk';
  const relie = p.statut === 'connected';
  const statut = {
    connected: 'relié',
    notconnect: 'pas de lien',
    disabled: 'désactivé (shutdown)',
    'err-disabled': 'bloqué (err-disabled)',
  }[p.statut] ?? p.statut;

  const entete = el(
    'div',
    { class: 'fiche-port__entete' },
    el('p', { class: 'fiche__surtitre' }, p.type || 'port'),
    el('h2', { class: 'fiche__geant' }, p.port),
    el(
      'p',
      { class: `fiche-port__statut fiche-port__statut--${relie ? 'relie' : 'muet'}` },
      statut,
      ' · ',
      trunk ? 'trunk' : `VLAN ${p.vlan}`,
      p.description ? el('span', { class: 'ruban ruban--petit' }, p.description) : null,
    ),
    el('button', { type: 'button', class: 'bouton bouton--discret', onclick: actions.fermer }, '← retour au switch'),
  );

  // Compteurs (show interfaces) : gros chiffres pour les débits, petits pour le reste
  const compteurs = el(
    'div',
    { class: 'compteurs' },
    el(
      'div',
      { class: 'compteurs__debits' },
      blocDebit(p, 'entree'),
      blocDebit(p, 'sortie'),
    ),
    el(
      'dl',
      { class: 'compteurs__detail' },
      ligne('Vitesse', `${p.vitesse ?? '—'} ${p.vitesse?.startsWith('a-') ? '(auto)' : ''}`),
      ligne('Duplex', p.duplex),
      ligne('Erreurs entrée', nombre(p.erreursEntree)),
      ligne('Erreurs CRC', nombre(p.erreursCrc)),
      ligne('Erreurs sortie', nombre(p.erreursSortie)),
      ligne('Collisions', nombre(p.collisions)),
      ligne('Paquets reçus', nombre(p.paquetsEntree)),
      ligne('Paquets envoyés', nombre(p.paquetsSortie)),
      ligne('Compteurs remis à zéro', p.derniereRaz),
    ),
  );

  return el('div', { class: 'fiche-port' }, entete, compteurs, formulairePort([p], vlans, actions));
}

/**
 * Débit en gros, réglette d'utilisation et trace des 2 dernières minutes.
 * Les valeurs sont remplacées toutes les ~2 s par le flux temps réel (voir majDebits).
 */
function blocDebit(p, sens) {
  const entree = sens === 'entree';
  const bps = entree ? p.debitEntreeBps : p.debitSortieBps;
  const pct = entree ? p.utilisationEntreePct : p.utilisationSortiePct;
  return el(
    'div',
    { class: 'debit', 'data-port': p.port, 'data-sens': sens, 'data-bw': p.bandePassanteKbps ?? '' },
    el('p', { class: 'debit__sens' }, entree ? 'entrant' : 'sortant', el(
      'span',
      { class: 'debit__direct' },
      // l'état se lit en mots, pas seulement à la couleur de la LED
      el('span', { class: 'debit__direct-actif' }, 'direct'),
      el('span', { class: 'debit__direct-pause' }, 'en pause : reconnexion…'),
    )),
    el('p', { class: 'debit__valeur' }, debit(bps)),
    // Réglette 0-100 % : graduée tous les 10 %
    el('div', { class: 'reglette', role: 'img', 'aria-label': `utilisation ${pct ?? 0} %` },
      el('span', { class: 'reglette__remplie', style: { width: `${largeurReglette(pct)}%` } })),
    el('p', { class: 'debit__pct' }, `${pct ?? '—'} % de la bande passante`),
    // Trace : 60 points, comme l'écran d'un oscilloscope
    svg('svg', { class: 'debit__trace', viewBox: '0 0 59 20', preserveAspectRatio: 'none', 'aria-hidden': 'true' },
      svg('polyline', { points: '' })),
  );
}

const largeurReglette = (pct) => Math.min(100, Math.max(pct ?? 0, pct > 0 ? 0.6 : 0));

/**
 * Met à jour sur place les débits affichés (fiche d'un port ou tableau de plusieurs ports),
 * sans redessiner la fiche : la saisie en cours dans le formulaire est gardée.
 * @param {HTMLElement} fiche
 * @param {(port: string) => { entreeBps, sortieBps } | undefined} valeurs
 * @param {(port: string, sens: string) => number[]} historique  derniers débits (bit/s)
 */
export function majDebits(fiche, valeurs, historique) {
  for (const bloc of fiche.querySelectorAll('.debit[data-port]')) {
    const { port, sens, bw } = bloc.dataset;
    const v = valeurs(port);
    if (!v) continue;
    const bps = sens === 'entree' ? v.entreeBps : v.sortieBps;
    bloc.querySelector('.debit__valeur').textContent = debit(bps);
    const pct = bw && bps !== null ? Math.round((bps * 10) / Number(bw)) / 100 : null;
    bloc.querySelector('.reglette__remplie').style.setProperty('width', `${largeurReglette(pct)}%`);
    bloc.querySelector('.reglette').setAttribute('aria-label', `utilisation ${pct ?? 0} %`);
    bloc.querySelector('.debit__pct').textContent = `${pct ?? '—'} % de la bande passante`;
    const points = historique(port, sens);
    const max = Math.max(8000, ...points);
    const decalage = 60 - points.length;
    bloc.querySelector('polyline').setAttribute(
      'points',
      points.map((b, i) => `${i + decalage},${(19.5 - (b / max) * 18.5).toFixed(2)}`).join(' '),
    );
  }
  for (const cellule of fiche.querySelectorAll('td[data-port]')) {
    const v = valeurs(cellule.dataset.port);
    if (v) cellule.textContent = debit(cellule.dataset.sens === 'entree' ? v.entreeBps : v.sortieBps);
  }
}

/** Commandes IOS que l'API enverra, dans le même ordre (aperçu ; c'est l'API qui fait foi). */
function apercuCommandes(nomPort, r) {
  const complet = nomPort.replace(/^Fa/, 'FastEthernet').replace(/^Gi/, 'GigabitEthernet');
  const c = ['configure terminal', `interface ${complet}`];
  if (r.description !== undefined) c.push(r.description ? ` description ${r.description}` : ' no description');
  if (r.mode === 'access') {
    c.push(' switchport mode access');
    if (r.vlan === 1) c.push(' no switchport access vlan');
    else if (r.vlan !== undefined) c.push(` switchport access vlan ${r.vlan}`);
  } else if (r.mode === 'trunk') {
    c.push(' switchport mode trunk');
    if (r.vlansAutorises) c.push(` switchport trunk allowed vlan ${r.vlansAutorises.join(',')}`);
    if (r.vlanNatif !== undefined) c.push(` switchport trunk native vlan ${r.vlanNatif}`);
  }
  if (r.active !== undefined) c.push(r.active ? ' no shutdown' : ' shutdown');
  c.push('end');
  return c.join('\n');
}

/**
 * Formulaire de réglage d'un ou de plusieurs ports.
 * Avec plusieurs ports, chaque champ a une valeur "ne pas changer" : seuls
 * les champs touchés sont envoyés, à chaque port l'un après l'autre.
 * @param {object[]} ports  un ou plusieurs éléments de GET /ports
 */
function formulairePort(ports, vlans, actions) {
  const seul = ports.length === 1;
  const p = ports[0];
  const trunk = seul && p.vlan === 'trunk';
  // VLAN 1002-1005 réservés par Cisco : on ne les propose pas
  const vlansTries = (vlans ?? []).filter((v) => v.id < 1002).sort((a, b) => a.id - b.id);

  // VLAN d'accès : chaque choix est un bout de cordon de la couleur du VLAN
  const choixVlan = el(
    'fieldset',
    { class: 'choix-cordons', 'data-pour': 'access' },
    el('legend', null, seul ? "VLAN d'accès" : "VLAN d'accès (aucun choisi = ne pas changer)"),
    vlansTries.map((v) => {
      const { hex } = couleurVlan(v.id);
      return el(
        'label',
        { class: 'choix-cordon', style: { '--cordon': hex, '--sur-cordon': texteSur(hex) } },
        el('input', { type: 'radio', name: 'vlan', value: v.id, checked: seul && String(v.id) === p.vlan }),
        el('span', { class: 'choix-cordon__id' }, v.id),
        el('span', { class: 'choix-cordon__nom' }, v.nom),
      );
    }),
  );

  const choixTrunk = el(
    'fieldset',
    { class: 'choix-trunk', 'data-pour': 'trunk' },
    el('legend', null, 'VLAN autorisés sur le trunk (aucun coché = ne pas changer)'),
    el(
      'div',
      { class: 'choix-trunk__liste' },
      vlansTries.map((v) =>
        el('label', { class: 'case' }, el('input', { type: 'checkbox', name: 'vlansAutorises', value: v.id }), `${v.id} ${v.nom}`),
      ),
    ),
    el(
      'label',
      { class: 'champ' },
      'VLAN natif ',
      el(
        'select',
        { name: 'vlanNatif' },
        el('option', { value: '' }, 'ne pas changer'),
        vlansTries.map((v) => el('option', { value: v.id }, `${v.id} ${v.nom}`)),
      ),
    ),
  );

  // Retirer du VLAN : le port revient dans le VLAN 1 (no switchport access vlan)
  const aRetirer = ports.filter((x) => x.vlan !== 'trunk' && x.vlan !== '1');
  const boutonRetirer = aRetirer.length
    ? el('button', { type: 'button', class: 'bouton bouton--petit retirer-vlan' },
        seul ? `Retirer du VLAN ${p.vlan} (retour au VLAN 1)` : `Retirer ${aRetirer.length} port(s) de leur VLAN (retour au VLAN 1)`)
    : null;
  boutonRetirer?.addEventListener('click', async () => {
    boutonRetirer.disabled = true;
    message.className = 'form-message';
    message.textContent = 'Envoi au switch…';
    try {
      await actions.appliquer(aRetirer.map((x) => x.port), { mode: 'access', vlan: 1 });
    } catch (err) {
      message.className = 'form-message form-message--erreur';
      message.textContent = err.message;
      boutonRetirer.disabled = false;
    }
  });

  const apercu = el('pre', { class: 'apercu', 'aria-label': 'Commandes IOS envoyées' });
  const texteActif = el('span', { class: 'interrupteur__texte' });
  const bouton = el('button', { type: 'submit', class: 'bouton bouton--fort bouton--morphe' }, 'Appliquer');
  const message = el('p', { class: 'form-message', role: 'status' });

  // Mode : pour plusieurs ports, une 3e position "inchangé" (par défaut)
  const optionsMode = seul ? ['access', 'trunk'] : ['inchangé', 'access', 'trunk'];
  const modeInitial = seul ? (trunk ? 'trunk' : 'access') : 'inchangé';
  const champMode = el(
    'fieldset',
    { class: 'interrupteur-mode' },
    el('legend', null, 'Mode'),
    // Sélecteur à curseur : le curseur glisse sous l'option choisie (CSS)
    el(
      'div',
      { class: 'segmente', style: { '--options': optionsMode.length } },
      optionsMode.map((m) =>
        el('label', null, el('input', { type: 'radio', name: 'mode', value: m, checked: m === modeInitial }), m),
      ),
    ),
  );

  // Activer / couper : interrupteur pour un port, trois choix pour plusieurs
  const champActif = seul
    ? el(
        'label',
        { class: 'interrupteur' },
        el('input', { type: 'checkbox', role: 'switch', name: 'active', checked: p.statut !== 'disabled' }),
        el('span', { class: 'interrupteur__piste', 'aria-hidden': 'true' }),
        texteActif,
      )
    : el(
        'fieldset',
        { class: 'interrupteur-mode' },
        el('legend', null, 'Activation'),
        el(
          'div',
          { class: 'segmente', style: { '--options': 3 } },
          [
            ['', 'inchangé'],
            ['on', 'no shutdown'],
            ['off', 'shutdown'],
          ].map(([valeur, texte]) =>
            el('label', null, el('input', { type: 'radio', name: 'active', value: valeur, checked: valeur === '' }), texte),
          ),
        ),
      );

  const form = el(
    'form',
    { class: 'form-port', autocomplete: 'off' },
    el('h3', { class: 'titre-section' }, seul ? 'Régler le port' : `Régler les ${ports.length} ports`),
    champMode,
    choixVlan,
    boutonRetirer ? el('p', { class: 'retirer-vlan__ligne', 'data-pour': 'access' }, boutonRetirer) : null,
    choixTrunk,
    el(
      'label',
      { class: 'champ champ--ruban' },
      seul ? 'Description (étiquette)' : 'Description (vide = ne pas changer)',
      el('input', {
        name: 'description',
        type: 'text',
        maxlength: 80,
        value: seul ? (p.description ?? '') : '',
        pattern: '[A-Za-z0-9 _.,:\\(\\)\\/\\-]*',
        title: 'Sans accent : lettres, chiffres, espace et _ . , : ( ) / -',
        placeholder: 'ex. PC salle 12',
      }),
    ),
    champActif,
    el('p', { class: 'apercu__titre' }, seul ? 'Ce qui sera tapé sur le switch :' : `Ce qui sera tapé, pour chacun des ${ports.length} ports :`),
    apercu,
    el('div', { class: 'form-port__boutons' }, bouton),
    message,
  );

  /** Lit le formulaire et ne garde que ce qui change (sans le nom du port). */
  function lire() {
    const donnees = new FormData(form);
    const r = {};
    const mode = donnees.get('mode');
    if (mode === 'access') {
      r.mode = 'access';
      const vlan = donnees.get('vlan');
      if (vlan) r.vlan = Number(vlan);
    } else if (mode === 'trunk') {
      r.mode = 'trunk';
      const autorises = donnees.getAll('vlansAutorises').map(Number);
      if (autorises.length) r.vlansAutorises = autorises;
      if (donnees.get('vlanNatif')) r.vlanNatif = Number(donnees.get('vlanNatif'));
    }
    const description = donnees.get('description').trim();
    if (seul ? description !== (p.description ?? '') : description !== '') r.description = description;
    if (seul) {
      const active = donnees.get('active') === 'on';
      if (active !== (p.statut !== 'disabled')) r.active = active;
    } else if (donnees.get('active')) {
      r.active = donnees.get('active') === 'on';
    }
    return r;
  }

  /** Couper un port demande de maintenir le bouton (on peut couper un PC, une imprimante...). */
  const coupeLePort = () => lire().active === false;

  function rafraichir() {
    const donnees = new FormData(form);
    const mode = donnees.get('mode');
    choixVlan.hidden = mode !== 'access';
    const ligneRetirer = form.querySelector('.retirer-vlan__ligne');
    if (ligneRetirer) ligneRetirer.hidden = mode === 'trunk';
    choixTrunk.hidden = mode !== 'trunk';
    texteActif.textContent = donnees.get('active') === 'on' ? 'Port activé (no shutdown)' : 'Port coupé (shutdown)';
    apercu.textContent = apercuCommandes(p.port, lire());
    if (!bouton.dataset.etat) {
      const quoi = seul ? 'le port' : `les ${ports.length} ports`;
      bouton.textContent = coupeLePort() ? `Maintenir pour couper ${quoi}` : seul ? 'Appliquer' : `Appliquer aux ${ports.length} ports`;
    }
  }

  /** Le bouton change de forme : Appliquer -> Envoi au switch -> Appliqué. */
  function etatBouton(etat, texte) {
    bouton.dataset.etat = etat;
    if (etat === 'envoi') bouton.textContent = texte ?? 'Envoi au switch';
    if (etat === 'ok') bouton.textContent = '✓ Appliqué';
    if (etat === '') {
      delete bouton.dataset.etat;
      rafraichir();
    }
  }

  maintenirPourConfirmer(bouton, { duree: 1200, quand: coupeLePort, action: () => form.requestSubmit() });

  form.addEventListener('input', rafraichir);
  form.addEventListener('change', rafraichir);
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const reglages = lire();
    if (Object.keys(reglages).length === 0) {
      message.className = 'form-message';
      message.textContent = 'Rien à changer.';
      return;
    }
    bouton.disabled = true;
    message.className = 'form-message';
    message.textContent = '';
    etatBouton('envoi');
    try {
      // En cas de succès, la fiche est redessinée avec les nouvelles valeurs
      // (et le bouton y apparaît en état "Appliqué", voir succesRecent)
      await actions.appliquer(
        ports.map((port) => port.port),
        reglages,
        (fait, total) => etatBouton('envoi', `Envoi ${fait + 1} / ${total}`),
      );
    } catch (err) {
      message.className = 'form-message form-message--erreur';
      message.textContent = err.message;
      etatBouton('');
    } finally {
      bouton.disabled = false;
    }
  });
  rafraichir();
  if (actions.succesRecent) {
    etatBouton('ok');
    setTimeout(() => etatBouton(''), 1800);
  }
  return form;
}

// ------------------------------------------------------------------------
// Plusieurs ports choisis (Ctrl + clic)
// ------------------------------------------------------------------------

/**
 * @param {object[]} ports  les ports sélectionnés
 * @param {Array} vlans
 * @param {object} actions  { fermer, appliquer(noms, reglages, progression) }
 */
export function fichePlusieurs(ports, vlans, actions) {
  return el(
    'div',
    { class: 'fiche-port' },
    el(
      'div',
      { class: 'fiche-port__entete' },
      el('p', { class: 'fiche__surtitre' }, 'sélection · Ctrl + clic pour ajouter ou retirer un port'),
      el('h2', { class: 'fiche__geant' }, `${ports.length} ports`),
      el('button', { type: 'button', class: 'bouton bouton--discret', onclick: actions.fermer }, '← tout désélectionner'),
    ),
    // Petit tableau : un port par ligne
    el(
      'table',
      { class: 'tableau-ports' },
      el('thead', null, el('tr', null, ['Port', 'État', 'VLAN', 'Description', 'Entrant', 'Sortant'].map((t) => el('th', null, t)))),
      el(
        'tbody',
        null,
        ports.map((p) =>
          el(
            'tr',
            null,
            el('td', null, p.port),
            el('td', null, p.statut),
            el(
              'td',
              null,
              el('span', { class: 'pastille', style: { '--cordon': p.vlan === 'trunk' ? '#e4e4dc' : couleurVlan(p.vlan).hex } }),
              p.vlan,
            ),
            el('td', { class: 'tableau-ports__description' }, p.description || '—'),
            el('td', { 'data-port': p.port, 'data-sens': 'entree' }, debit(p.debitEntreeBps)),
            el('td', { 'data-port': p.port, 'data-sens': 'sortie' }, debit(p.debitSortieBps)),
          ),
        ),
      ),
    ),
    formulairePort(ports, vlans, actions),
  );
}
