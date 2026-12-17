import { fileURLToPath } from 'node:url';

// Lecture de la configuration du serveur web (variables du .env).
// Aucune valeur secrète n'est écrite dans le code.

/**
 * @param {object} env  les variables (process.env par défaut, un objet en test)
 */
export function lireConfig(env = process.env) {
  const apiUrl = (env.API_URL ?? 'http://127.0.0.1:3000').replace(/\/+$/, '');
  // On vérifie tout de suite que l'URL est correcte, pour une erreur claire au démarrage
  try {
    new URL(apiUrl);
  } catch {
    throw new Error(`API_URL invalide dans le .env : ${apiUrl}`);
  }

  return {
    hote: env.HOTE_ECOUTE ?? '127.0.0.1',
    port: Number(env.PORT ?? 8080),
    apiUrl,
    cleApi: env.API_KEY?.trim() || null, // null = pas de clé à transmettre
    delaiApiMs: Number(env.API_DELAI_MS ?? 60000),
    // Couleurs des VLAN choisies dans l'interface (fichier créé au 1er choix)
    fichierPreferences: env.FICHIER_PREFERENCES ?? fileURLToPath(new URL('../data/preferences.json', import.meta.url)),
  };
}
