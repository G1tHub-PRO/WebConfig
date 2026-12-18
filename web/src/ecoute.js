// Ouverture des ports du serveur web.
// - Avec un certificat (HTTPS_CERT / HTTPS_CLE) : HTTPS servi directement par Node,
//   et si PORT_REDIRECTION_HTTP est rempli, un petit serveur HTTP qui renvoie vers HTTPS.
// - Sans certificat : HTTP simple (développement).

import { readFileSync } from 'node:fs';
import http from 'node:http';
import https from 'node:https';

/**
 * Démarre l'écoute. Renvoie { principal, redirection } (serveurs Node) une fois les ports ouverts.
 * @param {import('express').Express} app
 * @param {ReturnType<import('./config.js').lireConfig>} config
 */
export async function ecouter(app, config) {
  const principal = config.certificatHttps
    ? https.createServer(
        {
          cert: readFileSync(config.certificatHttps),
          key: readFileSync(config.cleHttps),
          minVersion: 'TLSv1.2', // TLS 1.0 et 1.1 refusés
        },
        app,
      )
    : http.createServer(app);
  await ouvrir(principal, config.port, config.hote);

  let redirection = null;
  if (config.certificatHttps && config.portRedirection != null) {
    redirection = http.createServer((req, res) => {
      // On garde le nom ou l'IP tapé par l'utilisateur, on change seulement le protocole et le port
      const hote = nomHote(req.headers.host) ?? 'localhost';
      const portHttps = principal.address().port;
      const port = portHttps === 443 ? '' : `:${portHttps}`;
      res.writeHead(301, { Location: `https://${hote}${port}${req.url ?? '/'}`, 'Cache-Control': 'no-store' });
      res.end();
    });
    await ouvrir(redirection, config.portRedirection, config.hote);
  }
  return { principal, redirection };
}

function ouvrir(serveur, port, hote) {
  return new Promise((ok, echec) => {
    serveur.once('error', echec);
    serveur.listen(port, hote, () => {
      serveur.off('error', echec);
      ok();
    });
  });
}

/** Nom d'hôte sans le port, et seulement s'il est propre (pas d'injection d'en-tête). */
function nomHote(entete) {
  if (!entete) return null;
  const m = /^(\[[0-9a-fA-F:.]+\]|[A-Za-z0-9.-]+)(?::\d+)?$/.exec(entete);
  return m ? m[1] : null;
}
