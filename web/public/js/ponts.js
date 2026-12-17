// Bloc "Ponts et boucles" : ce que l'API a trouvé sur le switch choisi
// (switch pirate, hub, racine du spanning-tree déplacée, ports coupés) et
// les contre-mesures à poser sur les ports d'accès.
//
// Chaque port à problème est montré comme une étiquette de consignation,
// celle qu'on accroche sur un port qu'on a coupé dans une vraie baie.

import { el } from './dom.js';
import { maintenirPourConfirmer } from './interactions.js';

const NIVEAUX = {
  bloque: { titre: 'Coupé', texte: 'le switch a coupé ce port' },
  pont: { titre: 'Pont', texte: 'un switch parle spanning-tree derrière' },
  suspect: { titre: 'Suspect', texte: 'plusieurs machines derrière, sans BPDU' },
};

const PROTECTIONS = [
  ['bpduguard', 'BPDU Guard', 'coupe le port dès qu’un switch y envoie un BPDU (PortFast activé avec)'],
  ['rootguard', 'Root Guard', 'un switch branché ici ne peut jamais devenir racine'],
  ['stormControl', 'Storm-control', 'coupe le port si le broadcast dépasse un seuil (boucle)'],
  ['portSecurity', 'Port-security', 'limite le nombre d’adresses MAC (petit switch, hub)'],
];

// Réglages du formulaire : gardés entre deux affichages (le bloc est redessiné après chaque scan)
const reglages = {
  bpduguard: true,
  rootguard: true,
  stormControl: false,
  niveauStorm: 5,
  portSecurity: false,
  macMax: 2,
  reactivation: false,
  secondes: 300,
  cible: 'acces',
};

/** Corps envoyé à POST /ponts/protection. */
function corpsProtection(ports) {
  const corps = { ports };
  if (reglages.bpduguard) corps.bpduguard = true;
  if (reglages.rootguard) corps.rootguard = true;
  if (reglages.stormControl) corps.stormControl = Number(reglages.niveauStorm);
  if (reglages.portSecurity) corps.portSecurity = Number(reglages.macMax);
  if (reglages.reactivation) corps.reactivationAuto = Number(reglages.secondes);
  return corps;
}

/** Les lignes IOS envoyées pour UN port (même construction que l'API). */
function apercuCommandes() {
  const l = ['interface <port>'];
  if (reglages.bpduguard) l.push(' spanning-tree portfast', ' spanning-tree bpduguard enable');
  if (reglages.rootguard) l.push(' spanning-tree guard root');
  if (reglages.stormControl) l.push(` storm-control broadcast level ${Number(reglages.niveauStorm).toFixed(2)}`, ' storm-control action shutdown');
  if (reglages.portSecurity) {
    l.push(' switchport mode access', ` switchport port-security maximum ${reglages.macMax}`, ' switchport port-security violation shutdown', ' switchport port-security');
  }
  if (l.length === 1) l.length = 0;
  if (reglages.reactivation) l.push('errdisable recovery cause bpduguard | psecure-violation | storm-control', `errdisable recovery interval ${reglages.secondes}`);
  return l.join('\n');
}

/**
 * @param {HTMLElement} conteneur
 * @param {object} actions  { choisirPort(port), couper(port), proteger(ports, corps), reactiver(port) } : promesses
 */
export function creerPanneauPonts(conteneur, actions) {
  let message = { texte: '', erreur: false };
  let derniers = null; // derniers paramètres, pour redessiner après un message

  function dire(texte, erreur = false) {
    message = { texte, erreur };
    const p = conteneur.querySelector('.ponts__message');
    if (p) {
      p.textContent = texte;
      p.classList.toggle('form-message--erreur', erreur);
    }
  }

  /** Lance une action et affiche son résultat sous le formulaire. */
  async function lancer(travail, succes) {
    dire('Envoi au switch…');
    try {
      const r = await travail();
      dire(succes(r));
    } catch (err) {
      dire(err.message, true);
    }
  }

  function afficher(p) {
    derniers = p;
    const { sw, ponts, occupe, erreur, selection } = p;
    const cle = JSON.stringify([sw?.nom, ponts?.quand, occupe && !ponts, erreur, selection]);
    if (conteneur.dataset.cle === cle) return;
    conteneur.dataset.cle = cle;

    if (!sw) return conteneur.replaceChildren(el('p', { class: 'aide' }, 'Choisir un switch dans la baie.'));
    if (!ponts) {
      return conteneur.replaceChildren(
        el('p', { class: 'aide' }, erreur ? `Lecture impossible : ${erreur}` : `Lecture du spanning-tree de ${sw.nom}…`),
      );
    }

    const aProbleme = ponts.ports.filter((x) => NIVEAUX[x.niveau]);
    const aSurveiller = ponts.ports.filter((x) => x.niveau === 'info');
    conteneur.replaceChildren(...[
      el('p', { class: 'ponts__quand' }, `${sw.nom} · lu à ${new Date(ponts.quand).toLocaleTimeString('fr-FR')}`),
      racines(sw, ponts),
      ...ponts.alertes.filter((a) => a.niveau === 'attention').map((a) => el('p', { class: 'ponts__alerte' }, a.message)),
      aProbleme.length
        ? el('ul', { class: 'etiquettes' }, aProbleme.map(etiquette))
        : el('p', { class: 'ponts__rien' }, `Aucun pont ni boucle sur les ${ponts.resume.portsAcces} ports d'accès.`),
      aSurveiller.length
        ? el('p', { class: 'ponts__surveiller' }, 'À surveiller : ', aSurveiller.map((x) => `${x.port} (${x.raisons.join(', ')})`).join(' · '))
        : null,
      contreMesures(ponts, selection),
    ].filter(Boolean));
  }

  /** La racine du spanning-tree, VLAN par VLAN (regroupés quand c'est la même). */
  function racines(sw, ponts) {
    if (!ponts.stp.vlans.length) {
      return el('p', { class: 'chaine chaine--critique' }, ponts.alertes[0]?.message ?? 'Pas de spanning-tree.');
    }
    const groupes = new Map();
    for (const v of ponts.stp.vlans) {
      const cle = v.racine.estRacine ? 'moi' : `${v.racine.adresse}|${v.racine.portRacine}`;
      const g = groupes.get(cle) ?? { racine: v.racine, vlans: [] };
      g.vlans.push(v.vlan);
      groupes.set(cle, g);
    }
    return el(
      'div',
      { class: 'racines' },
      el('h3', { class: 'ponts__sous-titre' }, 'Racine du spanning-tree'),
      [...groupes.values()].map(({ racine, vlans }) => {
        const vl = `VLAN ${vlans.join(', ')}`;
        if (racine.estRacine) {
          return el('p', { class: 'chaine chaine--ok' },
            el('span', { class: 'chaine__noeud chaine__noeud--racine' }, sw.nom),
            el('span', { class: 'chaine__texte' }, `est la racine · ${vl}`));
        }
        const port = ponts.ports.find((x) => x.port === racine.portRacine);
        const usurpee = port && !port.liaison;
        return el('p', { class: `chaine ${usurpee ? 'chaine--critique' : ''}` },
          el('span', { class: 'chaine__noeud' }, sw.nom),
          el('button', { type: 'button', class: 'chaine__lien', onclick: () => actions.choisirPort(racine.portRacine), title: `Voir ${racine.portRacine}` }, racine.portRacine),
          el('span', { class: 'chaine__noeud chaine__noeud--racine' }, racine.adresse, el('small', {}, `priorité ${racine.priorite}`)),
          el('span', { class: 'chaine__texte' }, usurpee ? `racine prise par un switch branché sur un port d'accès · ${vl}` : vl));
      }),
    );
  }

  /** Une étiquette de consignation par port à problème. */
  function etiquette(x) {
    const n = NIVEAUX[x.niveau];
    const boutons = [];
    if (x.niveau === 'bloque') {
      const b = el('button', { type: 'button', class: 'bouton bouton--petit', title: 'Maintenir : shutdown puis no shutdown' }, 'Réactiver');
      maintenirPourConfirmer(b, {
        duree: 900,
        action: () => lancer(() => actions.reactiver(x.port), (r) => `${x.port} réactivé. ${r.avertissement ?? ''}`),
      });
      boutons.push(b);
    } else {
      const couper = el('button', { type: 'button', class: 'bouton bouton--petit bouton--danger', title: 'Maintenir : shutdown' }, 'Couper le port');
      maintenirPourConfirmer(couper, {
        duree: 900,
        action: () => lancer(() => actions.couper(x.port), () => `${x.port} coupé (shutdown).`),
      });
      // Contre-mesure adaptée : BPDU Guard pour un switch qui parle STP, port-security pour un hub
      const corps = x.niveau === 'pont'
        ? { ports: [x.port], bpduguard: true, rootguard: true }
        : { ports: [x.port], portSecurity: 2 };
      const proteger = el('button', { type: 'button', class: 'bouton bouton--petit' }, x.niveau === 'pont' ? 'BPDU Guard ici' : 'Limiter à 2 MAC');
      maintenirPourConfirmer(proteger, {
        duree: 900,
        action: () => lancer(() => actions.proteger(corps), () => `${x.port} protégé : le switch le coupera tant que l'intrus reste branché.`),
      });
      boutons.push(proteger, couper);
    }
    return el(
      'li',
      { class: `etiquette etiquette--${x.niveau}` },
      el('span', { class: 'etiquette__oeillet', 'aria-hidden': 'true' }),
      el('div', { class: 'etiquette__tete' },
        el('span', { class: 'etiquette__niveau' }, n.titre),
        el('button', { type: 'button', class: 'etiquette__port', onclick: () => actions.choisirPort(x.port), title: 'Voir ce port sur la façade' }, x.port),
        x.description ? el('span', { class: 'etiquette__desc' }, x.description) : null),
      el('ul', { class: 'etiquette__raisons' }, x.raisons.map((r) => el('li', {}, r))),
      x.adressesMac.length > 1 ? el('p', { class: 'etiquette__macs' }, x.adressesMac.join('  ')) : null,
      el('p', { class: 'etiquette__boutons' }, boutons),
    );
  }

  /** Couverture actuelle + formulaire des contre-mesures. */
  function contreMesures(ponts, selection) {
    const acces = ponts.ports.filter((x) => !x.liaison);
    const choisis = selection.filter((nom) => acces.some((x) => x.port === nom));
    if (reglages.cible === 'selection' && !choisis.length) reglages.cible = 'acces';
    const total = ponts.resume.portsAcces;

    const couverture = el(
      'ul',
      { class: 'couverture' },
      PROTECTIONS.map(([cle, nom]) => {
        const n = ponts.resume.avec[cle];
        return el('li', { class: 'couverture__ligne', style: { '--part': total ? n / total : 0 } },
          el('span', { class: 'couverture__nom' }, nom),
          el('span', { class: 'couverture__barre', 'aria-hidden': 'true' }),
          el('span', { class: 'couverture__nombre' }, `${n}/${total}`));
      }),
    );

    const changer = (cle, conversion = (v) => v) => (e) => {
      reglages[cle] = e.target.type === 'checkbox' ? e.target.checked : conversion(e.target.value);
      apercu.textContent = apercuCommandes() || '(rien de choisi)';
      majBouton();
    };
    const caseProtection = (cle, nom, aide, champ) =>
      el('div', { class: 'contre__ligne' },
        el('label', { class: 'case' }, el('input', { type: 'checkbox', checked: reglages[cle], onchange: changer(cle) }), el('strong', {}, nom)),
        champ,
        el('span', { class: 'contre__aide' }, aide));

    const apercu = el('pre', { class: 'apercu' }, apercuCommandes() || '(rien de choisi)');
    const appliquer = el('button', { type: 'button', class: 'bouton bouton--fort' });
    const portsCibles = () => (reglages.cible === 'selection' ? choisis : 'acces');
    function majBouton() {
      const n = reglages.cible === 'selection' ? choisis.length : total;
      const rien = !['bpduguard', 'rootguard', 'stormControl', 'portSecurity', 'reactivation'].some((c) => reglages[c]);
      appliquer.disabled = rien;
      appliquer.textContent = `Maintenir pour protéger ${n} port${n > 1 ? 's' : ''}`;
    }
    majBouton();
    maintenirPourConfirmer(appliquer, {
      duree: 1200,
      action: () => lancer(
        () => actions.proteger(corpsProtection(portsCibles())),
        (r) => `${r.ports.length} port(s) protégé(s)${r.ignores?.length ? ` · liaisons laissées telles quelles : ${r.ignores.join(', ')}` : ''}.`,
      ),
    });

    return el(
      'div',
      { class: 'contre' },
      el('h3', { class: 'ponts__sous-titre' }, 'Contre-mesures'),
      couverture,
      el('fieldset', { class: 'contre__cible' },
        el('legend', {}, 'Sur'),
        el('label', { class: 'case' }, el('input', { type: 'radio', name: 'cible-ponts', checked: reglages.cible === 'acces', onchange: () => { reglages.cible = 'acces'; majBouton(); } }), `tous les ports d'accès (${total})`),
        el('label', { class: 'case' }, el('input', { type: 'radio', name: 'cible-ponts', disabled: !choisis.length, checked: reglages.cible === 'selection', onchange: () => { reglages.cible = 'selection'; majBouton(); } }),
          choisis.length ? `les ports choisis sur la façade (${choisis.join(', ')})` : 'les ports choisis sur la façade (Ctrl + clic)')),
      caseProtection('bpduguard', 'BPDU Guard', PROTECTIONS[0][2]),
      caseProtection('rootguard', 'Root Guard', PROTECTIONS[1][2]),
      caseProtection('stormControl', 'Storm-control', 'broadcast au-delà de ce % du débit : port coupé',
        el('input', { type: 'number', class: 'contre__nombre', min: 0.5, max: 100, step: 0.5, value: reglages.niveauStorm, 'aria-label': 'Seuil de broadcast en %', oninput: changer('niveauStorm', Number) }),
      ),
      caseProtection('portSecurity', 'Port-security', 'adresses MAC au plus : au-delà, port coupé',
        el('input', { type: 'number', class: 'contre__nombre', min: 1, max: 64, step: 1, value: reglages.macMax, 'aria-label': 'Nombre maximum d’adresses MAC', oninput: changer('macMax', Number) }),
      ),
      caseProtection('reactivation', 'Réactivation auto', `secondes avant de rallumer un port coupé${ponts.global.recuperation.causes.length ? ` (réglé : ${ponts.global.recuperation.intervalle ?? 300} s)` : ''}`,
        el('input', { type: 'number', class: 'contre__nombre', min: 30, max: 86400, step: 30, value: reglages.secondes, 'aria-label': 'Secondes avant réactivation', oninput: changer('secondes', Number) }),
      ),
      el('p', { class: 'apercu__titre' }, 'Commandes envoyées'),
      apercu,
      el('p', { class: 'contre__boutons' }, appliquer),
      el('p', { class: `form-message ponts__message ${message.erreur ? 'form-message--erreur' : ''}`, role: 'status' }, message.texte),
      el('p', { class: 'contre__note' }, 'Les trunks et les liaisons protégées (serveur API, uplink) ne sont jamais touchés : BPDU Guard y couperait le lien vers l’autre switch.'),
    );
  }

  return {
    afficher,
    /** Oublie le message (changement de switch). */
    oublier() {
      message = { texte: '', erreur: false };
      if (derniers) conteneur.dataset.cle = '';
    },
  };
}
