// Tuto pas à pas : une bulle montre chaque élément utilisable de la page,
// un par un, en éclairant l'élément et en assombrissant le reste.
// Il s'ouvre tout seul à la première visite, puis avec F1 ou le bouton "?".
// Flèches gauche/droite pour avancer/reculer, Échap pour quitter.

import { el } from './dom.js';

// Nouvelle clé à chaque grosse mise à jour du tuto : tout le monde le revoit une fois.
const CLE_VU = 'webconfig.tuto-vu-2';

// Chaque étape : l'élément à montrer (sélecteur CSS), un titre et un texte.
// Le texte peut changer selon le rôle : { admin: '...', utilisateur: '...' }.
// 4e valeur 'admin' : étape montrée seulement à l'admin.
// Une étape dont l'élément n'est pas affiché est sautée.
const ETAPES = [
  ['.titre', 'Bienvenue', {
    admin: "WebConfig dessine la baie réseau vue de face. Tu es connecté en admin : tu peux tout faire, y compris gérer les comptes. Ce tuto montre chaque élément utilisable. Touche F1 pour le revoir.",
    utilisateur: "WebConfig dessine la baie réseau vue de face. Avec un compte utilisateur, tu peux tout voir, régler les ports et sauvegarder. La console, les VLAN, les boucles et l'ajout de switch sont réservés à l'admin. Touche F1 pour revoir ce tuto.",
  }],
  ['.unite--active .facade', 'Le switch', "Sa façade, telle qu'il la décrit : nombre de ports, uplinks, port console. Les ports impairs sont en haut, les pairs en bas."],
  ['.unite--active .ruban--nom', 'Nom du switch', {
    admin: "Cliquer sur cette étiquette affiche la fiche du switch : modèle, version IOS, n° de série, uptime. En bas de la fiche, un bouton retire le switch de la baie (maintenir appuyé, puis confirmer).",
    utilisateur: 'Cliquer sur cette étiquette affiche la fiche du switch : modèle, version IOS, n° de série, uptime.',
  }],
  ['.unite--active .port[data-port]', 'Un port', 'Cliquer un port ouvre sa fiche (débit en temps réel, erreurs) et ses réglages : VLAN, description, activé ou coupé. « Retirer du VLAN » remet le port dans le VLAN 1. Ctrl + clic ajoute des ports à la sélection pour les régler ensemble. Les ports protégés (lien du serveur, uplink) ne se règlent pas.'],
  ['.unite--active .leds-systeme', 'LED et bouton MODE', "SYST clignote pendant le dialogue avec le switch, orange s'il ne répond pas. MODE change ce que montrent les LED de port : état, duplex ou vitesse."],
  ['.unite--active .passe-cables--bas', 'Les cordons', 'Chaque port relié a un cordon de la couleur de son VLAN. Blanc rayé : port en trunk.'],
  ['.unite--active .port-console', 'Port CONSOLE', 'Ouvre la configuration du switch. Quatre onglets : lire la running-config, la modifier directement (seules les lignes changées sont envoyées), taper des commandes IOS, avec des suggestions pendant la frappe (Tab pour compléter ; les commandes dangereuses sont bloquées), et les réglages : nom, IP de gestion, passerelle, bannière.', 'admin'],
  ['.emplacement-vide', 'Ajouter un switch', "L'emplacement vide en bas de la baie : donner l'IP, l'utilisateur et le mot de passe du switch, en SSH ou en Telnet. WebConfig vérifie la connexion avant de l'ajouter. Le switch doit être préparé avant : voir Doc, « Préparer un switch ».", 'admin'],
  ['#bouton-inaccessibles', 'Switchs inaccessibles', "Les switchs qui ne répondent pas sont cachés. Ce bouton les montre, avec l'erreur."],
  ['#recherche', 'Recherche', 'Trouver un port par son numéro, son VLAN (vlan 10) ou sa description. Raccourci : touche /.'],
  ['#bouton-relire', 'Relire les ports', "Relit l'état des ports tout de suite (sinon c'est fait toutes les 30 secondes)."],
  ['#bouton-sauver', 'write memory', "Enregistre la configuration dans le switch pour qu'elle survive à un redémarrage. Il faut maintenir le bouton appuyé une seconde. Tant que ce n'est pas fait, un compteur à côté montre le nombre de modifications pas encore sauvegardées."],
  ['[data-bloc="fiche"]', 'La fiche', 'Les détails du switch ou du port choisi, et le formulaire pour le régler. Les commandes IOS envoyées sont montrées avant.'],
  ['[data-bloc="vlan"]', 'Les VLAN', {
    admin: "Les VLAN du switch. Cliquer la bobine d'un VLAN pour choisir sa couleur de cordon. La croix supprime le VLAN (maintenir appuyé). Le formulaire du bas crée un VLAN.",
    utilisateur: "Les VLAN du switch. Cliquer la bobine d'un VLAN pour choisir sa couleur de cordon. Créer ou supprimer un VLAN est réservé à l'admin.",
  }],
  ['[data-bloc="ponts"]', 'Boucles', "Repère les boucles : deux câbles vers le même switch, ou un port coupé par le switch à cause d'une boucle. Le bouton coupe le câble en trop (maintenir appuyé). Les ports concernés sont marqués sur la façade.", 'admin'],
  ['[data-bloc="journal"]', 'Le journal', 'Tout ce qui a été fait, écrit comme les messages syslog du switch.'],
  ['#choix-theme', 'Thème', "Sombre, clair, ou comme l'appareil."],
  ['#bouton-disposition', 'Disposition', "Déplacer les blocs de la page et choisir leur largeur. C'est gardé dans ce navigateur."],
  ['a[href="doc.html"]', 'Documentation', "Le mode d'emploi complet, le guide pour préparer un switch avant de l'ajouter, et le dépannage."],
  ['#bouton-compte', 'Ton compte', {
    admin: "Changer ton mot de passe, créer ou supprimer les comptes de l'équipe (admin ou utilisateur), et te déconnecter. La session se ferme seule après 30 minutes sans activité.",
    utilisateur: 'Changer ton mot de passe et te déconnecter. La session se ferme seule après 30 minutes sans activité.',
  }],
  ['#bouton-aide', 'Aide', 'Relance ce tuto. Raccourci : F1.'],
];

let ouvert = null; // { index, etapes, voile, bulle, cadre }

/** Étapes dont l'élément est visible en ce moment. */
function etapesVisibles() {
  const role = document.documentElement.dataset.role === 'admin' ? 'admin' : 'utilisateur';
  return ETAPES.filter(([, , , reserve]) => !reserve || reserve === role)
    .map(([selecteur, titre, texte]) => ({
      cible: document.querySelector(selecteur),
      titre,
      texte: typeof texte === 'string' ? texte : texte[role],
    }))
    .filter((e) => e.cible && e.cible.getClientRects().length > 0);
}

function fermer() {
  if (!ouvert) return;
  ouvert.voile.remove();
  ouvert.retour?.focus?.();
  ouvert = null;
  localStorage.setItem(CLE_VU, '1');
  window.removeEventListener('resize', placer);
  window.removeEventListener('scroll', placer, true);
}

/** Place le cadre lumineux sur l'élément et la bulle à côté, sans sortir de l'écran. */
function placer() {
  if (!ouvert) return;
  const { cible } = ouvert.etapes[ouvert.index];
  const r = cible.getBoundingClientRect();
  const marge = 6;
  // La position passe par transform (composée par la carte graphique, l'animation reste fluide)
  Object.assign(ouvert.cadre.style, {
    transform: `translate(${r.left - marge}px, ${r.top - marge}px)`,
    width: `${r.width + marge * 2}px`,
    height: `${r.height + marge * 2}px`,
  });
  const bulle = ouvert.bulle;
  const largeur = bulle.offsetWidth;
  const hauteur = bulle.offsetHeight;
  const vw = document.documentElement.clientWidth;
  const vh = window.innerHeight;
  // Sous l'élément s'il y a la place, sinon au-dessus, sinon à côté
  let top = r.bottom + 14;
  if (top + hauteur > vh - 8) top = r.top - hauteur - 14;
  if (top < 8) top = Math.min(vh - hauteur - 8, Math.max(8, r.top));
  let left = r.left;
  if (r.width > vw * 0.6) left = r.left + r.width / 2 - largeur / 2;
  left = Math.min(vw - largeur - 8, Math.max(8, left));
  bulle.style.transform = `translate(${left}px, ${top}px)`;
}

function montrer(index) {
  ouvert.index = index;
  const { cible, titre, texte } = ouvert.etapes[index];
  const total = ouvert.etapes.length;
  cible.scrollIntoView({ block: 'center', behavior: 'instant' });

  ouvert.bulle.replaceChildren(
    el('p', { class: 'tuto__compteur' }, `${index + 1} / ${total}`),
    el('h2', { class: 'tuto__titre', id: 'tuto-titre' }, titre),
    el('p', { class: 'tuto__texte' }, texte),
    el(
      'div',
      { class: 'tuto__bas' },
      el(
        'ol',
        { class: 'tuto__points', 'aria-hidden': 'true' },
        ouvert.etapes.map((_, i) => el('li', { class: i < index ? 'fait' : i === index ? 'actuel' : '' })),
      ),
      el(
        'div',
        { class: 'tuto__boutons' },
        el('button', { type: 'button', class: 'bouton', onclick: fermer }, index === total - 1 ? 'Fermer' : 'Passer'),
        el('button', { type: 'button', class: 'bouton', 'aria-label': 'Précédent', disabled: index === 0, onclick: () => montrer(index - 1) }, '‹'),
        index === total - 1
          ? el('button', { type: 'button', class: 'bouton bouton--fort', onclick: fermer }, 'Terminer')
          : el('button', { type: 'button', class: 'bouton bouton--fort', onclick: () => montrer(index + 1) }, 'Suivant ›'),
      ),
    ),
  );
  placer();
  ouvert.bulle.querySelector('.tuto__boutons .bouton--fort').focus();
}

export function ouvrirTuto() {
  if (ouvert) return;
  const etapes = etapesVisibles();
  if (!etapes.length) return;
  const cadre = el('div', { class: 'tuto__cadre' });
  const bulle = el('div', { class: 'tuto__bulle', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'tuto-titre' });
  const voile = el('div', { class: 'tuto' }, cadre, bulle);
  // Clic en dehors de la bulle : on ne ferme pas (pour ne pas perdre le tuto par erreur)
  voile.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') fermer();
    if (e.key === 'ArrowRight' && ouvert.index < ouvert.etapes.length - 1) montrer(ouvert.index + 1);
    if (e.key === 'ArrowLeft' && ouvert.index > 0) montrer(ouvert.index - 1);
  });
  document.body.append(voile);
  ouvert = { index: 0, etapes, voile, bulle, cadre, retour: document.activeElement };
  window.addEventListener('resize', placer);
  window.addEventListener('scroll', placer, true);
  montrer(0);
}

/** F1 et bouton "?" ; ouverture automatique à la première visite. */
export function brancherTuto(boutonAide, premiereVisitePrete) {
  boutonAide.addEventListener('click', ouvrirTuto);
  window.addEventListener('keydown', (e) => {
    if (e.key === 'F1') {
      e.preventDefault(); // sinon le navigateur ouvre sa propre aide
      ouvrirTuto();
    }
  });
  if (!localStorage.getItem(CLE_VU)) premiereVisitePrete.then(ouvrirTuto);
}
