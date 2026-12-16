// La fiche sous la baie :
//  - sans port choisi : l'étiquette d'identité du switch (show version) ;
//  - avec un port choisi : ses compteurs (show interfaces) et le formulaire
//    pour le configurer (mode, VLAN, description, shutdown).

import { el } from './dom.js';
import { couleurVlan, texteSur } from './couleurs.js';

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

// ------------------------------------------------------------------------
// Identité du switch
// ------------------------------------------------------------------------

export function ficheSwitch(sw, infos, ports) {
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
      relies === null ? 'Ports pas encore lus.' : `${relies} port(s) reliés sur 26. Cliquer un port pour le voir et le régler.`,
    ),
    // L'étiquette signalétique, comme celle collée sous le switch
    el(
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
 * @param {object} actions  { fermer, appliquer(reglages) }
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
      blocDebit('entrant', p.debitEntreeBps, p.utilisationEntreePct, p.chargeRx),
      blocDebit('sortant', p.debitSortieBps, p.utilisationSortiePct, p.chargeTx),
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

  return el('div', { class: 'fiche-port' }, entete, compteurs, formulairePort(p, vlans, actions));
}

/** Débit en gros, avec l'utilisation en % et la charge IOS (x/255). */
function blocDebit(sens, bps, pct, charge) {
  const largeur = Math.min(100, Math.max(pct ?? 0, pct > 0 ? 0.6 : 0));
  return el(
    'div',
    { class: 'debit' },
    el('p', { class: 'debit__sens' }, sens),
    el('p', { class: 'debit__valeur' }, debit(bps)),
    // Réglette 0-100 % : graduée tous les 10 %
    el('div', { class: 'reglette', role: 'img', 'aria-label': `utilisation ${pct ?? 0} %` },
      el('span', { class: 'reglette__remplie', style: { width: `${largeur}%` } })),
    el('p', { class: 'debit__pct' }, `${pct ?? '—'} % de la bande passante · charge ${charge ?? '—'}`),
  );
}

/** Commandes IOS que l'API enverra, dans le même ordre (aperçu ; c'est l'API qui fait foi). */
function apercuCommandes(nomPort, r) {
  const complet = nomPort.replace(/^Fa/, 'FastEthernet').replace(/^Gi/, 'GigabitEthernet');
  const c = ['configure terminal', `interface ${complet}`];
  if (r.description !== undefined) c.push(r.description ? ` description ${r.description}` : ' no description');
  if (r.mode === 'access') {
    c.push(' switchport mode access');
    if (r.vlan !== undefined) c.push(` switchport access vlan ${r.vlan}`);
  } else if (r.mode === 'trunk') {
    c.push(' switchport mode trunk');
    if (r.vlansAutorises) c.push(` switchport trunk allowed vlan ${r.vlansAutorises.join(',')}`);
    if (r.vlanNatif !== undefined) c.push(` switchport trunk native vlan ${r.vlanNatif}`);
  }
  if (r.active !== undefined) c.push(r.active ? ' no shutdown' : ' shutdown');
  c.push('end');
  return c.join('\n');
}

function formulairePort(p, vlans, actions) {
  const trunk = p.vlan === 'trunk';
  // VLAN 1002-1005 réservés par Cisco : on ne les propose pas
  const vlansTries = (vlans ?? []).filter((v) => v.id < 1002).sort((a, b) => a.id - b.id);

  // VLAN d'accès : chaque choix est un bout de cordon de la couleur du VLAN
  const choixVlan = el(
    'fieldset',
    { class: 'choix-cordons', 'data-pour': 'access' },
    el('legend', null, "VLAN d'accès"),
    vlansTries.map((v) => {
      const { hex } = couleurVlan(v.id);
      return el(
        'label',
        { class: 'choix-cordon', style: { '--cordon': hex, '--sur-cordon': texteSur(hex) } },
        el('input', { type: 'radio', name: 'vlan', value: v.id, checked: String(v.id) === p.vlan }),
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

  const apercu = el('pre', { class: 'apercu', 'aria-label': 'Commandes IOS envoyées' });
  const message = el('p', { class: 'form-message', role: 'status' });

  const form = el(
    'form',
    { class: 'form-port', autocomplete: 'off' },
    el('h3', { class: 'titre-section' }, 'Régler le port'),
    el(
      'fieldset',
      { class: 'interrupteur-mode' },
      el('legend', null, 'Mode'),
      el('label', null, el('input', { type: 'radio', name: 'mode', value: 'access', checked: !trunk }), 'access'),
      el('label', null, el('input', { type: 'radio', name: 'mode', value: 'trunk', checked: trunk }), 'trunk'),
    ),
    choixVlan,
    choixTrunk,
    el(
      'label',
      { class: 'champ champ--ruban' },
      'Description (étiquette)',
      el('input', {
        name: 'description',
        type: 'text',
        maxlength: 80,
        value: p.description ?? '',
        pattern: '[A-Za-z0-9 _.,:\\(\\)\\/\\-]*',
        title: 'Sans accent : lettres, chiffres, espace et _ . , : ( ) / -',
        placeholder: 'ex. PC salle 12',
      }),
    ),
    el(
      'label',
      { class: 'case case--grande' },
      el('input', { type: 'checkbox', name: 'active', checked: p.statut !== 'disabled' }),
      'Port activé (no shutdown)',
    ),
    el('p', { class: 'apercu__titre' }, 'Ce qui sera tapé sur le switch :'),
    apercu,
    el('div', { class: 'form-port__boutons' }, el('button', { type: 'submit', class: 'bouton bouton--fort' }, 'Appliquer')),
    message,
  );

  /** Lit le formulaire et ne garde que ce qui change. */
  function lire() {
    const donnees = new FormData(form);
    const r = { interface: p.port, mode: donnees.get('mode') };
    if (r.mode === 'access') {
      const vlan = donnees.get('vlan');
      if (vlan) r.vlan = Number(vlan);
    } else {
      const autorises = donnees.getAll('vlansAutorises').map(Number);
      if (autorises.length) r.vlansAutorises = autorises;
      if (donnees.get('vlanNatif')) r.vlanNatif = Number(donnees.get('vlanNatif'));
    }
    const description = donnees.get('description').trim();
    if (description !== (p.description ?? '')) r.description = description;
    const active = donnees.get('active') === 'on';
    if (active !== (p.statut !== 'disabled')) r.active = active;
    return r;
  }

  function rafraichir() {
    const mode = new FormData(form).get('mode');
    choixVlan.hidden = mode !== 'access';
    choixTrunk.hidden = mode !== 'trunk';
    apercu.textContent = apercuCommandes(p.port, lire());
  }

  form.addEventListener('input', rafraichir);
  form.addEventListener('change', rafraichir);
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const bouton = form.querySelector('button[type="submit"]');
    bouton.disabled = true;
    message.className = 'form-message';
    message.textContent = 'Envoi au switch…';
    try {
      await actions.appliquer(lire());
      message.textContent = '';
    } catch (err) {
      message.className = 'form-message form-message--erreur';
      message.textContent = err.message;
    } finally {
      bouton.disabled = false;
    }
  });
  rafraichir();
  return form;
}
