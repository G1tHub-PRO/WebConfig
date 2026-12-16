// Petites interactions réutilisables.

/**
 * "Maintenir pour confirmer" : l'action ne part que si on garde le bouton
 * enfoncé pendant `duree` ms (souris, doigt, ou Espace/Entrée au clavier).
 * Un clic trop court ne fait rien et affiche une indication.
 * Utilisé pour les actions qu'on ne veut pas faire par erreur
 * (write memory, shutdown d'un port).
 *
 * @param {HTMLButtonElement} bouton
 * @param {object} options
 * @param {number} [options.duree]   durée du maintien en ms
 * @param {() => boolean} [options.quand]  false = bouton normal (pas de maintien)
 * @param {() => void} options.action  appelée quand le maintien est complet
 */
export function maintenirPourConfirmer(bouton, { duree = 1000, quand = () => true, action }) {
  let minuteur = null;
  let debut = 0;

  function demarrer() {
    if (!quand() || bouton.disabled || minuteur) return;
    debut = Date.now();
    bouton.style.setProperty('--maintien', `${duree}ms`);
    bouton.classList.add('en-maintien');
    minuteur = setTimeout(() => {
      minuteur = null;
      bouton.classList.remove('en-maintien');
      action();
    }, duree);
  }

  function annuler() {
    if (!minuteur) return;
    clearTimeout(minuteur);
    minuteur = null;
    bouton.classList.remove('en-maintien');
    // Relâché trop tôt : on rappelle qu'il faut maintenir
    if (Date.now() - debut < duree) {
      bouton.classList.add('maintien-trop-court');
      setTimeout(() => bouton.classList.remove('maintien-trop-court'), 1400);
    }
  }

  bouton.addEventListener('pointerdown', (e) => {
    if (e.button === 0) demarrer();
  });
  for (const evenement of ['pointerup', 'pointerleave', 'pointercancel']) {
    bouton.addEventListener(evenement, annuler);
  }
  bouton.addEventListener('keydown', (e) => {
    if ((e.key === ' ' || e.key === 'Enter') && quand()) {
      e.preventDefault();
      if (!e.repeat) demarrer();
    }
  });
  bouton.addEventListener('keyup', (e) => {
    if (e.key === ' ' || e.key === 'Enter') annuler();
  });
  // Le clic "normal" (et l'envoi du formulaire) est bloqué tant que le maintien est demandé
  bouton.addEventListener('click', (e) => {
    if (quand()) e.preventDefault();
  });
}
