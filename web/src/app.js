// Application Express du serveur web.
//
// Deux rôles seulement :
//   1. servir les fichiers de l'interface (dossier public/ : HTML, CSS, JS, polices)
//   2. relayer les appels /api/... du navigateur vers le serveur API
//
// Pourquoi relayer au lieu de laisser le navigateur appeler l'API directement ?
//   - le navigateur ne parle qu'à une seule adresse (pas de problème de CORS) ;
//   - la clé d'API éventuelle reste sur le serveur, jamais dans la page ;
//   - seules les routes prévues passent (liste blanche ci-dessous).

import express from 'express';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { enregistrerCouleurs, lirePreferences, verifierCouleurs } from './preferences.js';

const DOSSIER_PUBLIC = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'public');

// Routes de l'API que le navigateur a le droit d'appeler : [méthode, regex du chemin]
const ROUTES_AUTORISEES = [
  ['GET', /^\/sante$/],
  ['GET', /^\/protections$/],
  ['GET', /^\/switchs$/],
  ['POST', /^\/switchs$/],
  ['DELETE', /^\/switchs\/[\w-]+$/],
  ['GET', /^\/switchs\/[\w-]+\/(infos|config|ports|ponts)$/],
  ['POST', /^\/switchs\/[\w-]+\/(vlans|sauvegarder|commandes|config|config\/apercu|ponts\/protection|ponts\/reactiver)$/],
  ['DELETE', /^\/switchs\/[\w-]+\/vlans\/\d{1,4}$/],
  ['PATCH', /^\/switchs\/[\w-]+\/(interfaces|systeme)$/],
  ['GET', /^\/switchs\/[\w-]+\/debits$/],
];

// Flux en continu (débits en temps réel) : relayés morceau par morceau, sans délai max
const ROUTE_FLUX = /^\/switchs\/[\w-]+\/debits$/;

/**
 * @param {object} config  résultat de lireConfig()
 * @param {typeof fetch} faireFetch  fetch (remplaçable dans les tests)
 */
export function creerApp(config, faireFetch = fetch) {
  const app = express();
  app.disable('x-powered-by');
  // Derrière Apache : l'IP du client est dans X-Forwarded-For
  app.set('trust proxy', 'loopback');

  // En-têtes de sécurité : la page ne charge que ses propres fichiers
  app.use((req, res, next) => {
    res.set({
      'Content-Security-Policy':
        "default-src 'self'; img-src 'self' data:; style-src 'self'; script-src 'self'; frame-ancestors 'none'",
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
    });
    next();
  });

  // Journal simple : méthode, URL, code, durée
  app.use((req, res, next) => {
    const debut = Date.now();
    res.on('finish', () => {
      console.log(`${new Date().toISOString()} ${req.ip} ${req.method} ${req.originalUrl} ${res.statusCode} ${Date.now() - debut}ms`);
    });
    next();
  });

  // ---- Relais vers le serveur API ----
  app.use('/api', express.json({ limit: '200kb' }), // 200 ko : une running-config complète
   async (req, res) => {
    const autorisee = ROUTES_AUTORISEES.some(([methode, regex]) => methode === req.method && regex.test(req.path));
    if (!autorisee) {
      return res.status(404).json({ erreur: `Route inconnue : ${req.method} /api${req.path}` });
    }

    // On reconstruit l'URL de l'API avec la même query (?interface=Fa0/5)
    const url = `${config.apiUrl}${req.originalUrl}`;
    const entetes = { Accept: 'application/json' };
    if (config.cleApi) entetes['X-API-Key'] = config.cleApi;
    let corps;
    if (req.method !== 'GET') {
      entetes['Content-Type'] = 'application/json';
      corps = JSON.stringify(req.body ?? {});
    }

    if (req.method === 'GET' && ROUTE_FLUX.test(req.path)) {
      return relayerFlux(url, entetes, req, res, config, faireFetch);
    }

    try {
      const reponse = await faireFetch(url, {
        method: req.method,
        headers: entetes,
        body: corps,
        signal: AbortSignal.timeout(config.delaiApiMs),
      });
      // On renvoie tel quel le code et le JSON de l'API
      const texte = await reponse.text();
      res.status(reponse.status).type('application/json').send(texte);
    } catch (err) {
      // Le serveur API ne répond pas (arrêté, mauvais port, trop lent)
      const delai = err.name === 'TimeoutError';
      console.error(`Relais vers ${url} impossible : ${err.message}`);
      res.status(delai ? 504 : 502).json({
        erreur: delai
          ? "Le serveur API n'a pas répondu à temps"
          : `Serveur API injoignable (${config.apiUrl}) : est-il démarré ?`,
      });
    }
  });

  // ---- Préférences partagées (couleurs des VLAN) ----
  app.get('/preferences/couleurs-vlan', async (req, res) => {
    try {
      res.json((await lirePreferences(config.fichierPreferences)).couleursVlan);
    } catch (err) {
      console.error(`Lecture des préférences impossible : ${err.message}`);
      res.status(500).json({ erreur: 'Préférences illisibles sur le serveur web' });
    }
  });
  app.put('/preferences/couleurs-vlan', express.json({ limit: '4kb' }), async (req, res) => {
    const erreur = verifierCouleurs(req.body);
    if (erreur) return res.status(400).json({ erreur });
    try {
      res.json(await enregistrerCouleurs(config.fichierPreferences, req.body));
    } catch (err) {
      console.error(`Écriture des préférences impossible : ${err.message}`);
      res.status(500).json({ erreur: "Impossible d'enregistrer la couleur sur le serveur web" });
    }
  });

  // ---- Fichiers de l'interface ----
  app.use(express.static(DOSSIER_PUBLIC, { maxAge: '1h' }));

  app.use((req, res) => res.status(404).type('text/plain').send('Page introuvable'));
  return app;
}

/**
 * Relaie un flux Server-Sent Events de l'API vers le navigateur, au fil de l'eau.
 * La connexion vers l'API est coupée dès que la page se ferme.
 */
async function relayerFlux(url, entetes, req, res, config, faireFetch) {
  const arret = new AbortController();
  req.on('close', () => arret.abort());
  let reponse;
  try {
    reponse = await faireFetch(url, { headers: { ...entetes, Accept: 'text/event-stream' }, signal: arret.signal });
  } catch (err) {
    if (arret.signal.aborted) return;
    console.error(`Relais du flux ${url} impossible : ${err.message}`);
    return res.status(502).json({ erreur: `Serveur API injoignable (${config.apiUrl}) : est-il démarré ?` });
  }
  if (!reponse.ok || !reponse.body) {
    return res.status(reponse.status).type('application/json').send(await reponse.text());
  }
  res.status(200).set({
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    'X-Accel-Buffering': 'no',
  });
  res.flushHeaders();
  try {
    for await (const morceau of reponse.body) res.write(morceau);
  } catch {
    // page fermée ou API arrêtée : on termine simplement
  }
  res.end();
}
