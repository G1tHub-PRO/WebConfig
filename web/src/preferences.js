// Préférences partagées de l'interface, gardées sur le serveur web
// (et non dans le navigateur) pour que toute l'équipe voie les mêmes couleurs.
// Fichier : data/preferences.json (ignoré par git).

import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';

const HEX = /^#[0-9a-f]{6}$/i;

/** Lit le fichier ; s'il n'existe pas encore, préférences vides. */
export async function lirePreferences(fichier) {
  try {
    const json = JSON.parse(await readFile(fichier, 'utf8'));
    return { couleursVlan: json.couleursVlan ?? {} };
  } catch (err) {
    if (err.code === 'ENOENT') return { couleursVlan: {} };
    throw err;
  }
}

/**
 * Vérifie une modification de couleurs : { "10": "#3fa7d6", "20": null }
 * (null = revenir à la couleur par défaut). Renvoie un message d'erreur ou null.
 */
export function verifierCouleurs(corps) {
  if (!corps || typeof corps !== 'object' || Array.isArray(corps)) return 'Corps JSON attendu : { "10": "#rrggbb" }';
  const entrees = Object.entries(corps);
  if (entrees.length === 0) return 'Aucune couleur fournie';
  if (entrees.length > 50) return 'Trop de couleurs à la fois';
  for (const [id, hex] of entrees) {
    const n = Number(id);
    if (!/^\d+$/.test(id) || n < 1 || n > 4094) return `VLAN invalide : ${id}`;
    if (hex !== null && !(typeof hex === 'string' && HEX.test(hex))) return `Couleur invalide pour le VLAN ${id} : #rrggbb attendu`;
  }
  return null;
}

// Les écritures passent l'une après l'autre (deux clics rapides ne s'écrasent pas)
let file = Promise.resolve();

/** Applique la modification et écrit le fichier de façon atomique. */
export function enregistrerCouleurs(fichier, corps) {
  const tache = file.then(async () => {
    const prefs = await lirePreferences(fichier);
    for (const [id, hex] of Object.entries(corps)) {
      if (hex === null) delete prefs.couleursVlan[id];
      else prefs.couleursVlan[id] = hex.toLowerCase();
    }
    await mkdir(dirname(fichier), { recursive: true });
    const temp = `${fichier}.${process.pid}.tmp`;
    await writeFile(temp, JSON.stringify(prefs, null, 2) + '\n', { mode: 0o640 });
    await rename(temp, fichier); // remplace d'un coup : jamais de fichier à moitié écrit
    return prefs.couleursVlan;
  });
  file = tache.catch(() => {});
  return tache;
}
