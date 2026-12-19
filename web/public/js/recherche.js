// Recherche d'un port, dans l'en-tête : la loupe se déplie en champ de saisie.
// On peut taper :
//   - un numéro de port :  5      (Fa0/5 et, s'il existe, Gi0/5)
//   - un nom de port :     fa0/5   gi0/2
//   - un VLAN :            vlan 10   ou  v10
//   - un bout de description : salle 12   imprimante
// Les ports trouvés s'entourent sur la façade, les autres s'assombrissent.
// Entrée = ouvrir la fiche du premier port trouvé. Échap = fermer.

const normaliser = (texte) =>
  texte.toLowerCase().replace(/\s+/g, '').replace('fastethernet', 'fa').replace('gigabitethernet', 'gi');

/** Le port correspond-il à ce qui est tapé ? */
export function correspond(port, recherche) {
  const t = recherche.trim().toLowerCase();
  if (t === '') return false;
  const vlan = /^(?:vlan|v)\s*(\d+)$/.exec(t);
  if (vlan) return port.vlan === vlan[1];
  if (/^\d+$/.test(t)) return port.port.split('/')[1] === t;
  if (normaliser(port.port) === normaliser(t)) return true;
  return (port.description ?? '').toLowerCase().includes(t);
}

/**
 * @param {object} source
 * @param {() => Array<{nom: string, ports: Map|null}>} source.switchs  ports connus de chaque switch
 * @param {(sw: string, port: string) => void} source.choisir            ouvre la fiche d'un port
 */
export function brancherRecherche({ switchs, choisir }) {
  const boite = document.getElementById('recherche');
  const loupe = boite.querySelector('.recherche__loupe');
  const champ = document.getElementById('recherche-champ');
  const compte = document.getElementById('recherche-compte');
  let trouves = [];

  function ouvrir() {
    boite.classList.add('recherche--ouverte');
    loupe.setAttribute('aria-expanded', 'true');
    champ.focus();
  }

  function fermer() {
    champ.value = '';
    filtrer();
    boite.classList.remove('recherche--ouverte');
    loupe.setAttribute('aria-expanded', 'false');
  }

  function filtrer() {
    const recherche = champ.value;
    trouves = [];
    for (const { nom, ports } of switchs()) {
      const unite = document.querySelector(`.unite[data-switch="${CSS.escape(nom)}"]`);
      for (const bouton of unite?.querySelectorAll('.port[data-port]') ?? []) {
        const port = ports?.get(bouton.dataset.port);
        const ok = Boolean(port && correspond(port, recherche));
        bouton.classList.toggle('port--trouve', ok);
        unite.querySelector(`.cordon[data-cordon="${CSS.escape(bouton.dataset.port)}"]`)?.classList.toggle('cordon--trouve', ok);
        if (ok) trouves.push([nom, port.port]);
      }
    }
    const actif = recherche.trim() !== '';
    document.getElementById('switchs').classList.toggle('en-recherche', actif);
    compte.textContent = actif ? (trouves.length ? `${trouves.length} port(s)` : 'aucun port') : '';
  }

  loupe.addEventListener('click', () => (boite.classList.contains('recherche--ouverte') ? fermer() : ouvrir()));
  champ.addEventListener('input', filtrer);
  champ.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      fermer();
      loupe.focus();
    }
    if (e.key === 'Enter' && trouves.length) {
      const [sw, port] = trouves[0];
      fermer();
      choisir(sw, port);
    }
  });
  // On referme si on quitte le champ sans rien avoir tapé
  champ.addEventListener('blur', () => {
    if (champ.value.trim() === '') setTimeout(fermer, 150);
  });
  // Raccourci clavier : "/" ouvre la recherche (sauf si on tape déjà dans un champ)
  document.addEventListener('keydown', (e) => {
    if (e.key === '/' && !e.target.closest('input, textarea, select')) {
      e.preventDefault();
      ouvrir();
    }
  });
  // Les ports sont relus toutes les 30 s : on garde la sélection à jour
  return { filtrer };
}
