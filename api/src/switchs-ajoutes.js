// Switchs ajoutés depuis l'interface web.
//
// Ils sont gardés dans data/switchs-ajoutes.json, SUR LE SERVEUR API :
//   - ce dossier est ignoré par git (le dépôt est public) ;
//   - le fichier est créé avec les droits 600 (lisible par le seul compte du service) ;
//   - le mot de passe n'est jamais renvoyé par l'API ni affiché dans la page.
// Les switchs de config/switchs.json, eux, utilisent les identifiants du .env.

import { chmod, mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { dirname } from 'node:path';

/** Lecture au démarrage (synchrone, comme config/switchs.json). */
export function chargerSwitchsAjoutes(fichier) {
  try {
    const liste = JSON.parse(readFileSync(fichier, 'utf8'));
    if (!Array.isArray(liste)) throw new Error(`${fichier} doit contenir un tableau`);
    return liste.map((sw) => ({ ...sw, ajoute: true }));
  } catch (err) {
    if (err.code === 'ENOENT') return [];
    throw err;
  }
}

// Écritures l'une après l'autre
let file = Promise.resolve();

/** Réécrit le fichier avec la liste des switchs ajoutés (écriture atomique, droits 600). */
export function enregistrerSwitchsAjoutes(fichier, switchs) {
  const contenu = switchs
    .filter((sw) => sw.ajoute)
    .map(({ nom, ip, description, utilisateur, motDePasse, protocole }) => ({ nom, ip, description, utilisateur, motDePasse, protocole: protocole ?? 'ssh' }));
  const tache = file.then(async () => {
    await mkdir(dirname(fichier), { recursive: true, mode: 0o700 });
    const temp = `${fichier}.${process.pid}.tmp`;
    await writeFile(temp, JSON.stringify(contenu, null, 2) + '\n', { mode: 0o600 });
    await chmod(temp, 0o600);
    await rename(temp, fichier);
  });
  file = tache.catch(() => {});
  return tache;
}

// ---------------------------------------------------------------------
// Switchs de config/switchs.json retirés depuis l'interface web.
// On ne réécrit pas config/switchs.json (il est dans le dépôt : un git pull
// entrerait en conflit) : on garde à part la liste des noms retirés.
// Pour remettre un switch : enlever son nom de data/switchs-retires.json.
// ---------------------------------------------------------------------

/** Noms des switchs retirés (lecture au démarrage). */
export function chargerSwitchsRetires(fichier) {
  try {
    const liste = JSON.parse(readFileSync(fichier, 'utf8'));
    return Array.isArray(liste) ? liste.map((n) => String(n).toLowerCase()) : [];
  } catch (err) {
    if (err.code === 'ENOENT') return [];
    throw err;
  }
}

let fileRetires = Promise.resolve();

/** Ajoute un nom à la liste des switchs retirés (écriture atomique). */
export function enregistrerSwitchRetire(fichier, nom) {
  const tache = fileRetires.then(async () => {
    const noms = new Set(chargerSwitchsRetires(fichier));
    noms.add(nom.toLowerCase());
    await mkdir(dirname(fichier), { recursive: true, mode: 0o700 });
    const temp = `${fichier}.${process.pid}.tmp`;
    await writeFile(temp, JSON.stringify([...noms], null, 2) + '\n', { mode: 0o600 });
    await rename(temp, fichier);
  });
  fileRetires = tache.catch(() => {});
  return tache;
}
