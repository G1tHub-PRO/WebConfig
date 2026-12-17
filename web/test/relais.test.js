// Tests du serveur web : fichiers statiques et relais vers l'API.
// L'API est remplacée par un faux "fetch" : pas besoin de la lancer.
//   npm test

import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { creerApp } from '../src/app.js';
import { lireConfig } from '../src/config.js';

/** Démarre l'app sur un port libre et renvoie son URL. */
function demarrer(config, faireFetch) {
  return new Promise((ok) => {
    const serveur = creerApp(config, faireFetch).listen(0, '127.0.0.1', () => {
      ok({ serveur, url: `http://127.0.0.1:${serveur.address().port}` });
    });
  });
}

describe('serveur web', () => {
  const appels = [];
  // Faux serveur API : enregistre l'appel et renvoie une réponse JSON
  const fauxFetch = async (url, options) => {
    appels.push({ url, ...options });
    return new Response(JSON.stringify({ recu: true }), { status: url.includes('SW9') ? 404 : 200 });
  };
  let web;

  before(async () => {
    web = await demarrer(lireConfig({ API_URL: 'http://api.test:3000/', API_KEY: 'cle-secrete-de-test-123' }), fauxFetch);
  });
  after(() => web.serveur.close());

  it("sert la page d'accueil avec une CSP", async () => {
    const r = await fetch(`${web.url}/`);
    assert.equal(r.status, 200);
    assert.match(await r.text(), /WebConfig/);
    assert.match(r.headers.get('content-security-policy'), /default-src 'self'/);
  });

  it("relaie un GET vers l'API avec la query et la clé", async () => {
    const r = await fetch(`${web.url}/api/switchs/SW1/ports?interface=Fa0/5`);
    assert.equal(r.status, 200);
    const appel = appels.at(-1);
    assert.equal(appel.url, 'http://api.test:3000/api/switchs/SW1/ports?interface=Fa0/5');
    assert.equal(appel.headers['X-API-Key'], 'cle-secrete-de-test-123');
  });

  it('relaie un PATCH avec son corps JSON', async () => {
    const corps = { interface: 'Fa0/5', mode: 'access', vlan: 10 };
    await fetch(`${web.url}/api/switchs/SW1/interfaces`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(corps),
    });
    const appel = appels.at(-1);
    assert.equal(appel.method, 'PATCH');
    assert.deepEqual(JSON.parse(appel.body), corps);
  });

  it("renvoie le code d'erreur de l'API tel quel", async () => {
    const r = await fetch(`${web.url}/api/switchs/SW9/infos`);
    assert.equal(r.status, 404);
  });

  it("refuse les routes qui ne sont pas dans la liste blanche, sans appeler l'API", async () => {
    const avant = appels.length;
    for (const [methode, chemin] of [
      ['DELETE', '/api/switchs/SW1/vlans'],
      ['GET', '/api/switchs/SW1/../../etc'],
      ['POST', '/api/switchs/SW1/infos'],
    ]) {
      const r = await fetch(`${web.url}${chemin}`, { method: methode });
      assert.equal(r.status, 404, `${methode} ${chemin}`);
    }
    assert.equal(appels.length, avant);
  });

  it('répond 502 avec un message clair si l\'API est arrêtée', async () => {
    const autre = await demarrer(lireConfig({ API_URL: 'http://api.test:3000' }), async () => {
      throw new TypeError('fetch failed');
    });
    const r = await fetch(`${autre.url}/api/switchs`);
    assert.equal(r.status, 502);
    assert.match((await r.json()).erreur, /injoignable/);
    autre.serveur.close();
  });
});

describe('configuration', () => {
  it('valeurs par défaut : écoute locale, API sur le port 3000, pas de clé', () => {
    const c = lireConfig({});
    assert.equal(c.hote, '127.0.0.1');
    assert.equal(c.port, 8080);
    assert.equal(c.apiUrl, 'http://127.0.0.1:3000');
    assert.equal(c.cleApi, null);
  });

  it('refuse une API_URL invalide', () => {
    assert.throws(() => lireConfig({ API_URL: 'pas une url' }), /API_URL invalide/);
  });
});

describe('relais du flux des débits', () => {
  it('relaie les événements au fil de l\'eau et coupe l\'API quand la page se ferme', async () => {
    let coupe = false;
    const fauxFetch = async (url, options) => {
      options.signal.addEventListener('abort', () => (coupe = true));
      const flux = new ReadableStream({
        start(c) {
          c.enqueue(new TextEncoder().encode('event: debits\ndata: {"ports":{}}\n\n'));
          // le flux reste ouvert, comme celui de l'API
        },
      });
      return new Response(flux, { headers: { 'Content-Type': 'text/event-stream' } });
    };
    const serveur = await new Promise((ok) => {
      const s = creerApp(lireConfig({}), fauxFetch).listen(0, '127.0.0.1', () => ok(s));
    });
    const controle = new AbortController();
    const reponse = await fetch(`http://127.0.0.1:${serveur.address().port}/api/switchs/SW1/debits`, { signal: controle.signal });
    assert.equal(reponse.headers.get('content-type'), 'text/event-stream; charset=utf-8');
    const { value } = await reponse.body.getReader().read();
    assert.match(new TextDecoder().decode(value), /event: debits/);
    controle.abort();
    await new Promise((r) => setTimeout(r, 100));
    assert.ok(coupe, "la connexion vers l'API doit être coupée");
    serveur.close();
  });
});
