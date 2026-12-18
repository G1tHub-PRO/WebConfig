// Application Express du serveur web.
//
// Rôles :
//   1. connexion au site (comptes admin / utilisateur, voir comptes.js et sessions.js) ;
//   2. servir les fichiers de l'interface (dossier public/ : HTML, CSS, JS, polices) ;
//   3. relayer les appels /api/... du navigateur vers le serveur API, selon le rôle.
//
// Pourquoi relayer au lieu de laisser le navigateur appeler l'API directement ?
//   - le navigateur ne parle qu'à une seule adresse (pas de problème de CORS) ;
//   - la clé d'API reste sur le serveur, jamais dans la page ;
//   - seules les routes prévues passent, et seulement pour le bon rôle (liste blanche ci-dessous).

import express from 'express';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { creerComptes, ErreurCompte, ROLES } from './comptes.js';
import { enregistrerCouleurs, lirePreferences, verifierCouleurs } from './preferences.js';
import { COOKIE, creerLimiteur, creerSessions, lireCookie } from './sessions.js';

const DOSSIER_PUBLIC = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'public');

// Routes de l'API que le navigateur a le droit d'appeler : [méthode, regex du chemin, rôle minimum]
//   utilisateur : voir les switchs et les ports, régler les ports (sauf ports protégés, refusés par l'API),
//                 write memory ;
//   admin       : tout le reste (running-config, console, édition de la config, réglages du switch,
//                 VLAN, boucles, ajout et retrait de switchs).
const ROUTES_AUTORISEES = [
  ['GET', /^\/protections$/, 'utilisateur'],
  ['GET', /^\/switchs$/, 'utilisateur'],
  ['GET', /^\/switchs\/[\w-]+\/(infos|ports)$/, 'utilisateur'],
  ['GET', /^\/switchs\/[\w-]+\/debits$/, 'utilisateur'],
  ['PATCH', /^\/switchs\/[\w-]+\/interfaces$/, 'utilisateur'],
  ['POST', /^\/switchs\/[\w-]+\/sauvegarder$/, 'utilisateur'],
  ['POST', /^\/switchs$/, 'admin'],
  ['DELETE', /^\/switchs\/[\w-]+$/, 'admin'],
  ['GET', /^\/switchs\/[\w-]+\/(config|ponts)$/, 'admin'],
  ['POST', /^\/switchs\/[\w-]+\/(vlans|commandes|config|config\/apercu|ponts\/reactiver)$/, 'admin'],
  ['DELETE', /^\/switchs\/[\w-]+\/vlans\/\d{1,4}$/, 'admin'],
  ['PATCH', /^\/switchs\/[\w-]+\/systeme$/, 'admin'],
];

// Flux en continu (débits en temps réel) : relayés morceau par morceau, sans délai max
const ROUTE_FLUX = /^\/switchs\/[\w-]+\/debits$/;

// Pages qui demandent d'être connecté (le reste de public/ : styles, scripts, polices, page de connexion)
const PAGES_PROTEGEES = new Set(['/', '/index.html', '/doc.html']);

const autorise = (role, minimum) => minimum === 'utilisateur' || role === 'admin';

/**
 * @param {object} config  résultat de lireConfig()
 * @param {typeof fetch} faireFetch  fetch (remplaçable dans les tests)
 */
export function creerApp(config, faireFetch = fetch) {
  const app = express();
  const comptes = creerComptes(config.fichierComptes);
  const sessions = creerSessions({ inactiviteMs: config.sessionInactiviteMs, dureeMaxMs: config.sessionMaxMs });
  const limiteur = creerLimiteur();

  app.disable('x-powered-by');
  // Si un reverse proxy local est placé devant : l'IP du client est dans X-Forwarded-For, le protocole dans X-Forwarded-Proto
  app.set('trust proxy', 'loopback');

  // En-têtes de sécurité : la page ne charge que ses propres fichiers, jamais dans un cadre
  app.use((req, res, next) => {
    res.set({
      'Content-Security-Policy':
        "default-src 'self'; img-src 'self' data:; style-src 'self'; script-src 'self'; frame-ancestors 'none'; form-action 'self'; base-uri 'none'; object-src 'none'",
      'X-Content-Type-Options': 'nosniff',
      'X-Frame-Options': 'DENY',
      'Referrer-Policy': 'no-referrer',
      'Cross-Origin-Opener-Policy': 'same-origin',
      'Cross-Origin-Resource-Policy': 'same-origin',
      'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=()',
    });
    // En HTTPS : le navigateur ne repassera plus jamais en HTTP sur ce serveur
    if (req.secure) res.set('Strict-Transport-Security', 'max-age=31536000');
    next();
  });

  // Session : req.session = { nom, role } si le cookie est valide
  app.use((req, res, next) => {
    req.jeton = lireCookie(req.headers.cookie, COOKIE);
    req.session = req.jeton ? sessions.lire(req.jeton) : null;
    next();
  });

  // Journal simple : IP, compte, méthode, URL, code, durée
  app.use((req, res, next) => {
    const debut = Date.now();
    res.on('finish', () => {
      console.log(`${new Date().toISOString()} ${req.ip} ${req.session?.nom ?? '-'} ${req.method} ${req.originalUrl} ${res.statusCode} ${Date.now() - debut}ms`);
    });
    next();
  });

  // Requêtes qui modifient quelque chose : seulement depuis le site lui-même.
  // Un autre site ouvert dans le navigateur ne peut pas les déclencher (protection CSRF,
  // en plus du cookie SameSite=Strict) ; le corps doit être du JSON.
  app.use((req, res, next) => {
    if (req.method === 'GET' || req.method === 'HEAD') return next();
    if (req.get('sec-fetch-site') === 'cross-site') return res.status(403).json({ erreur: 'Requête venant d\'un autre site refusée' });
    const origine = req.get('origin');
    if (origine) {
      const hote = (req.get('x-forwarded-host') ?? req.get('host') ?? '').split(',')[0].trim();
      let hoteOrigine = null;
      try {
        hoteOrigine = new URL(origine).host;
      } catch {
        // origine illisible : refusée ci-dessous
      }
      if (hoteOrigine !== hote) return res.status(403).json({ erreur: 'Requête venant d\'un autre site refusée' });
    }
    const aUnCorps = (req.headers['content-length'] && req.headers['content-length'] !== '0') || req.headers['transfer-encoding'];
    if (aUnCorps && !req.is('application/json')) {
      return res.status(415).json({ erreur: 'Corps JSON attendu (Content-Type: application/json)' });
    }
    next();
  });

  // Toutes les réponses JSON sont personnelles : jamais gardées en cache
  const sansCache = (req, res, next) => {
    res.set('Cache-Control', 'no-store');
    next();
  };
  const connecte = (req, res, next) => {
    if (!req.session) return res.status(401).json({ erreur: 'Connexion nécessaire', connexion: true });
    next();
  };
  const admin = (req, res, next) => {
    if (req.session?.role !== 'admin') return res.status(403).json({ erreur: 'Réservé au compte admin' });
    next();
  };
  const json = express.json({ limit: '4kb' });
  const erreurCompte = (res, err) => {
    if (err instanceof ErreurCompte) return res.status(err.statut).json({ erreur: err.message });
    console.error(`Comptes : ${err.message}`);
    return res.status(500).json({ erreur: 'Erreur du serveur web sur les comptes' });
  };

  // ---- Connexion ----
  app.get('/session', sansCache, connecte, (req, res) => res.json({ nom: req.session.nom, role: req.session.role }));

  app.post('/session', sansCache, json, async (req, res) => {
    const { nom, motDePasse } = req.body ?? {};
    const cleNom = `nom:${String(nom).toLowerCase()}`;
    const cleIp = `ip:${req.ip}`;
    const attente = Math.max(limiteur.bloque(cleIp), limiteur.bloque(cleNom));
    if (attente > 0) {
      return res.status(429).json({ erreur: `Trop d'essais ratés : réessayer dans ${Math.ceil(attente / 60_000)} min` });
    }
    let compte;
    try {
      compte = await comptes.verifier(nom, motDePasse);
    } catch (err) {
      return erreurCompte(res, err);
    }
    if (!compte) {
      limiteur.echec(cleIp);
      limiteur.echec(cleNom);
      console.warn(`${new Date().toISOString()} connexion refusée pour "${String(nom).slice(0, 40)}" depuis ${req.ip}`);
      return res.status(401).json({ erreur: 'Identifiant ou mot de passe incorrect' });
    }
    limiteur.reussite(cleIp);
    limiteur.reussite(cleNom);
    if (req.jeton) sessions.supprimer(req.jeton); // nouveau jeton à chaque connexion
    const jeton = sessions.creer(compte);
    res.cookie(COOKIE, jeton, {
      httpOnly: true,
      sameSite: 'strict',
      secure: req.secure,
      path: '/',
      maxAge: sessions.dureeMaxMs,
    });
    res.json(compte);
  });

  app.delete('/session', sansCache, (req, res) => {
    if (req.jeton) sessions.supprimer(req.jeton);
    res.clearCookie(COOKIE, { path: '/' });
    res.status(204).end();
  });

  // Changer son propre mot de passe (l'ancien est demandé)
  app.put('/session/mot-de-passe', sansCache, connecte, json, async (req, res) => {
    const { ancien, nouveau } = req.body ?? {};
    try {
      if (!(await comptes.verifier(req.session.nom, ancien))) {
        return res.status(403).json({ erreur: 'Mot de passe actuel incorrect' });
      }
      await comptes.changerMotDePasse(req.session.nom, nouveau);
      sessions.supprimerCompte(req.session.nom, req.jeton); // les autres appareils sont déconnectés
      res.status(204).end();
    } catch (err) {
      erreurCompte(res, err);
    }
  });

  // ---- Comptes (admin) ----
  app.get('/comptes', sansCache, connecte, admin, async (req, res) => {
    try {
      res.json(await comptes.lister());
    } catch (err) {
      erreurCompte(res, err);
    }
  });
  app.post('/comptes', sansCache, connecte, admin, json, async (req, res) => {
    const { nom, motDePasse, role } = req.body ?? {};
    try {
      res.status(201).json(await comptes.ajouter(nom, motDePasse, ROLES.includes(role) ? role : 'utilisateur'));
    } catch (err) {
      erreurCompte(res, err);
    }
  });
  app.delete('/comptes/:nom', sansCache, connecte, admin, async (req, res) => {
    if (req.params.nom === req.session.nom) {
      return res.status(409).json({ erreur: 'Impossible de supprimer son propre compte' });
    }
    try {
      await comptes.supprimer(req.params.nom);
      sessions.supprimerCompte(req.params.nom);
      res.status(204).end();
    } catch (err) {
      erreurCompte(res, err);
    }
  });
  app.put('/comptes/:nom/mot-de-passe', sansCache, connecte, admin, json, async (req, res) => {
    try {
      await comptes.changerMotDePasse(req.params.nom, req.body?.motDePasse);
      sessions.supprimerCompte(req.params.nom, req.jeton);
      res.status(204).end();
    } catch (err) {
      erreurCompte(res, err);
    }
  });

  // ---- Relais vers le serveur API ----
  // /api/sante reste ouverte (vérification par l'installeur), elle ne dit rien d'autre que "ok"
  app.get('/api/sante', sansCache, (req, res) => {
    relayer(req, res, config, faireFetch, '/api/sante');
  });
  app.use('/api', sansCache, connecte, express.json({ limit: '200kb' }), // 200 ko : une running-config complète
   (req, res) => {
    const route = ROUTES_AUTORISEES.find(([methode, regex]) => methode === req.method && regex.test(req.path));
    if (!route) {
      return res.status(404).json({ erreur: `Route inconnue : ${req.method} /api${req.path}` });
    }
    if (!autorise(req.session.role, route[2])) {
      return res.status(403).json({ erreur: 'Action réservée au compte admin' });
    }
    if (req.method === 'GET' && ROUTE_FLUX.test(req.path)) {
      return relayerFlux(`${config.apiUrl}${req.originalUrl}`, entetesApi(config), req, res, config, faireFetch);
    }
    relayer(req, res, config, faireFetch, req.originalUrl);
  });

  // ---- Préférences partagées (couleurs des VLAN) ----
  app.get('/preferences/couleurs-vlan', sansCache, connecte, async (req, res) => {
    try {
      res.json((await lirePreferences(config.fichierPreferences)).couleursVlan);
    } catch (err) {
      console.error(`Lecture des préférences impossible : ${err.message}`);
      res.status(500).json({ erreur: 'Préférences illisibles sur le serveur web' });
    }
  });
  app.put('/preferences/couleurs-vlan', sansCache, connecte, json, async (req, res) => {
    const erreur = verifierCouleurs(req.body);
    if (erreur) return res.status(400).json({ erreur });
    try {
      res.json(await enregistrerCouleurs(config.fichierPreferences, req.body));
    } catch (err) {
      console.error(`Écriture des préférences impossible : ${err.message}`);
      res.status(500).json({ erreur: "Impossible d'enregistrer la couleur sur le serveur web" });
    }
  });

  // ---- Pages : sans session, direction la page de connexion ----
  app.get([...PAGES_PROTEGEES], (req, res, next) => {
    if (req.session) return next();
    res.set('Cache-Control', 'no-store');
    res.redirect(303, req.path === '/doc.html' ? 'connexion.html#doc' : 'connexion.html');
  });

  // ---- Fichiers de l'interface ----
  app.use(express.static(DOSSIER_PUBLIC, {
    maxAge: '1h',
    // les pages HTML sont toujours relues (pas de page de la baie gardée après déconnexion)
    setHeaders: (res, chemin) => {
      if (chemin.endsWith('.html')) res.set('Cache-Control', 'no-store');
    },
  }));

  app.use((req, res) => res.status(404).type('text/plain').send('Page introuvable'));
  return app;
}

function entetesApi(config) {
  const entetes = { Accept: 'application/json' };
  if (config.cleApi) entetes['X-API-Key'] = config.cleApi;
  return entetes;
}

/** Relaie une requête vers l'API et renvoie tel quel le code et le JSON. */
async function relayer(req, res, config, faireFetch, chemin) {
  // On reconstruit l'URL de l'API avec la même query (?interface=Fa0/5)
  const url = `${config.apiUrl}${chemin}`;
  const entetes = entetesApi(config);
  let corps;
  if (req.method !== 'GET') {
    entetes['Content-Type'] = 'application/json';
    corps = JSON.stringify(req.body ?? {});
  }
  try {
    const reponse = await faireFetch(url, {
      method: req.method,
      headers: entetes,
      body: corps,
      signal: AbortSignal.timeout(config.delaiApiMs),
    });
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
