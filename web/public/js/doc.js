// Documentation : bouton "copier" sur chaque bloc de commandes, et port du
// panneau de brassage allumé pour le chapitre en cours de lecture.

import { el } from './dom.js';

// ---- Copier les commandes ----
for (const bloc of document.querySelectorAll('pre.ios, pre.shell')) {
  const bouton = el('button', { type: 'button', class: 'copier' }, 'copier');
  bouton.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(bloc.querySelector('code').textContent);
      bouton.textContent = 'copié';
      bouton.dataset.fait = '';
    } catch {
      // Presse-papiers refusé (page en HTTP hors localhost) : on sélectionne le texte
      getSelection().selectAllChildren(bloc.querySelector('code'));
      bouton.textContent = 'Ctrl+C';
    }
    setTimeout(() => {
      bouton.textContent = 'copier';
      delete bouton.dataset.fait;
    }, 1600);
  });
  bloc.append(bouton);
}

// ---- Chapitre en cours ----
const liens = new Map(
  [...document.querySelectorAll('.brassage__ports a')].map((a) => [a.getAttribute('href').slice(1), a]),
);
const visibles = new Set();
const observateur = new IntersectionObserver((entrees) => {
  for (const e of entrees) {
    if (e.isIntersecting) visibles.add(e.target.id);
    else visibles.delete(e.target.id);
  }
  // Le premier chapitre visible dans l'ordre de la page
  const courant = [...liens.keys()].find((id) => visibles.has(id));
  for (const [id, a] of liens) a.setAttribute('aria-current', String(id === courant));
}, { rootMargin: '0px 0px -55% 0px' });
for (const id of liens.keys()) {
  const chapitre = document.getElementById(id);
  if (chapitre) observateur.observe(chapitre);
}
