// Thème de la page : sombre, clair, ou celui du système (Windows, Android...).
// Le choix est gardé dans le navigateur (localStorage).
//   sombre : baie noire          clair : baie gris clair (RAL 7035, la couleur
//   des baies de brassage)        système : suit le réglage de l'appareil

const CLE = 'webconfig.theme';
const requete = window.matchMedia('(prefers-color-scheme: light)');

export function themeChoisi() {
  return localStorage.getItem(CLE) ?? 'systeme';
}

/** Applique le thème : l'attribut data-theme de <html> change les variables CSS. */
export function appliquerTheme(choix = themeChoisi()) {
  const reel = choix === 'systeme' ? (requete.matches ? 'clair' : 'sombre') : choix;
  document.documentElement.dataset.theme = reel;
  document.documentElement.style.colorScheme = reel === 'clair' ? 'light' : 'dark';
}

/** Branche le sélecteur de thème de l'en-tête (trois boutons radio). */
export function brancherTheme(conteneur, quandChange) {
  for (const input of conteneur.querySelectorAll('input[name="theme"]')) {
    input.checked = input.value === themeChoisi();
    input.addEventListener('change', () => {
      localStorage.setItem(CLE, input.value);
      appliquerTheme(input.value);
      quandChange?.();
    });
  }
  // En mode "système", on suit l'appareil s'il change pendant que la page est ouverte
  requete.addEventListener('change', () => {
    if (themeChoisi() === 'systeme') {
      appliquerTheme();
      quandChange?.();
    }
  });
}

// Appliqué dès le chargement du module, avant le premier affichage
appliquerTheme();
