// Chargé en premier (script classique, bloquant) : met le bon thème avant
// l'affichage, pour éviter un flash noir quand on a choisi le thème clair.
(function () {
  var choix = localStorage.getItem('webconfig.theme') || 'systeme';
  var clair = choix === 'clair' || (choix === 'systeme' && window.matchMedia('(prefers-color-scheme: light)').matches);
  document.documentElement.dataset.theme = clair ? 'clair' : 'sombre';
})();
