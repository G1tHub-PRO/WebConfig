// Aide aux tests : démarre le serveur web avec deux comptes (admin et utilisateur)
// dans un dossier temporaire, et donne un fetch déjà connecté pour chacun.

import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { creerApp } from '../src/app.js';
import { creerComptes } from '../src/comptes.js';

export const ADMIN = { nom: 'admin-test', motDePasse: 'motdepasse-admin-1' };
export const UTILISATEUR = { nom: 'util-test', motDePasse: 'motdepasse-util-1' };

export async function demarrer(configBase, faireFetch) {
  const dossier = await mkdtemp(join(tmpdir(), 'webconfig-'));
  const config = {
    ...configBase,
    fichierComptes: join(dossier, 'comptes.json'),
    fichierPreferences: configBase.fichierPreferences ?? join(dossier, 'preferences.json'),
  };
  const comptes = creerComptes(config.fichierComptes);
  await comptes.ajouter(ADMIN.nom, ADMIN.motDePasse, 'admin');
  await comptes.ajouter(UTILISATEUR.nom, UTILISATEUR.motDePasse, 'utilisateur');

  const serveur = await new Promise((ok) => {
    const s = creerApp(config, faireFetch).listen(0, '127.0.0.1', () => ok(s));
  });
  const url = `http://127.0.0.1:${serveur.address().port}`;

  /** Se connecte et renvoie le cookie de session (ou la réponse si refus). */
  async function connecter({ nom, motDePasse }) {
    const r = await fetch(`${url}/session`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ nom, motDePasse }),
    });
    return { reponse: r, cookie: r.headers.get('set-cookie')?.split(';')[0] ?? null };
  }
  const avecCookie = (cookie) => (u, o = {}) => fetch(u, { ...o, headers: { ...o.headers, cookie } });

  const admin = avecCookie((await connecter(ADMIN)).cookie);
  const utilisateur = avecCookie((await connecter(UTILISATEUR)).cookie);
  return {
    serveur,
    url,
    config,
    comptes,
    connecter,
    avecCookie,
    f: admin,
    admin,
    utilisateur,
    async fermer() {
      serveur.close();
      await rm(dossier, { recursive: true, force: true });
    },
  };
}
