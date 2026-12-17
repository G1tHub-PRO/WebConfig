// Disposition de la page : l'ordre et la largeur des blocs (baie, fiche,
// VLAN, journal) se règlent en mode "Disposition" et sont gardés dans le
// navigateur. Glisser un bloc par sa poignée pour le déplacer, ou utiliser
// les flèches (clavier) ; choisir sa largeur : 1/3, 1/2, 2/3 ou toute la ligne.

const CLE = 'webconfig.disposition';
const LARGEURS = [
  [4, '⅓'],
  [6, '½'],
  [8, '⅔'],
  [12, 'Plein'],
];
const DEFAUT = { ordre: ['baie', 'fiche', 'vlan', 'ponts', 'journal'], largeurs: { baie: 12, fiche: 8, vlan: 4, ponts: 12, journal: 12 } };

function lire() {
  try {
    const d = JSON.parse(localStorage.getItem(CLE));
    if (d && Array.isArray(d.ordre)) return d;
  } catch {
    // valeur abîmée : on repart de la disposition par défaut
  }
  return structuredClone(DEFAUT);
}

/**
 * @param {HTMLElement} plan       le conteneur des blocs (.plan)
 * @param {HTMLButtonElement} bouton  le bouton "Disposition" de l'en-tête
 * @param {() => void} apresChangement  appelé après un changement (pour redessiner les cordons)
 */
export function brancherDisposition(plan, bouton, apresChangement) {
  let disposition = lire();
  const blocs = () => [...plan.querySelectorAll(':scope > .bloc')];
  const blocDe = (nom) => plan.querySelector(`:scope > .bloc[data-bloc="${nom}"]`);

  function appliquer() {
    // Blocs inconnus de la disposition enregistrée : ajoutés à la fin
    // Blocs inconnus de la disposition enregistrée (nouveau bloc) : placés avant le journal
    for (const b of blocs()) {
      if (disposition.ordre.includes(b.dataset.bloc)) continue;
      const i = disposition.ordre.indexOf('journal');
      disposition.ordre.splice(i === -1 ? disposition.ordre.length : i, 0, b.dataset.bloc);
    }
    for (const nom of disposition.ordre) {
      const bloc = blocDe(nom);
      if (!bloc) continue;
      plan.append(bloc); // append déplace l'élément : on obtient l'ordre voulu
      const largeur = disposition.largeurs[nom] ?? 12;
      bloc.style.setProperty('--largeur', largeur);
      for (const b of bloc.querySelectorAll('.outils-bloc [data-largeur]')) {
        b.setAttribute('aria-pressed', String(Number(b.dataset.largeur) === largeur));
      }
    }
    apresChangement?.();
  }

  function enregistrer() {
    localStorage.setItem(CLE, JSON.stringify(disposition));
    appliquer();
  }

  function deplacer(nom, sens) {
    const i = disposition.ordre.indexOf(nom);
    const j = i + sens;
    if (j < 0 || j >= disposition.ordre.length) return;
    [disposition.ordre[i], disposition.ordre[j]] = [disposition.ordre[j], disposition.ordre[i]];
    enregistrer();
    blocDe(nom).querySelector('.outils-bloc__poignee').focus();
  }

  // Barre d'outils de chaque bloc (visible seulement en mode Disposition)
  for (const bloc of blocs()) {
    const nom = bloc.dataset.bloc;
    const barre = document.createElement('div');
    barre.className = 'outils-bloc';
    const poignee = document.createElement('button');
    poignee.type = 'button';
    poignee.className = 'outils-bloc__poignee';
    poignee.textContent = `⠿ ${bloc.dataset.titre ?? nom}`;
    poignee.title = 'Glisser pour déplacer (ou flèches haut / bas)';
    poignee.draggable = true;
    poignee.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowUp' || e.key === 'ArrowLeft') deplacer(nom, -1);
      if (e.key === 'ArrowDown' || e.key === 'ArrowRight') deplacer(nom, 1);
    });
    poignee.addEventListener('dragstart', (e) => {
      e.dataTransfer.setData('text/plain', nom);
      e.dataTransfer.effectAllowed = 'move';
      bloc.classList.add('bloc--deplace');
    });
    poignee.addEventListener('dragend', () => bloc.classList.remove('bloc--deplace'));
    barre.append(poignee);
    for (const [valeur, texte] of LARGEURS) {
      const b = document.createElement('button');
      b.type = 'button';
      b.dataset.largeur = valeur;
      b.textContent = texte;
      b.title = `Largeur : ${texte === 'Plein' ? 'toute la ligne' : texte}`;
      b.addEventListener('click', () => {
        disposition.largeurs[nom] = valeur;
        enregistrer();
      });
      barre.append(b);
    }
    bloc.prepend(barre);

    // Déposer un bloc sur un autre : il prend sa place
    bloc.addEventListener('dragover', (e) => {
      if (!plan.classList.contains('plan--edition')) return;
      e.preventDefault();
      bloc.classList.add('bloc--cible');
    });
    bloc.addEventListener('dragleave', () => bloc.classList.remove('bloc--cible'));
    bloc.addEventListener('drop', (e) => {
      e.preventDefault();
      bloc.classList.remove('bloc--cible');
      const deplace = e.dataTransfer.getData('text/plain');
      if (!deplace || deplace === nom) return;
      disposition.ordre = disposition.ordre.filter((n) => n !== deplace);
      disposition.ordre.splice(disposition.ordre.indexOf(nom), 0, deplace);
      enregistrer();
    });
  }

  // Bouton "Disposition" : entrer / sortir du mode édition
  bouton.addEventListener('click', () => {
    const actif = plan.classList.toggle('plan--edition');
    bouton.setAttribute('aria-pressed', String(actif));
    document.getElementById('disposition-aide').hidden = !actif;
  });
  document.getElementById('disposition-defaut').addEventListener('click', () => {
    disposition = structuredClone(DEFAUT);
    enregistrer();
  });

  appliquer();
}
