// Appels au serveur web, qui les relaie au serveur API (voir src/app.js).
// Chaque fonction renvoie le JSON de la réponse, ou lève une ErreurApi
// avec le message renvoyé par l'API (ex. "Le VLAN 99 est protégé...").

export class ErreurApi extends Error {
  constructor(message, statut, details) {
    super(message);
    this.statut = statut;
    this.details = details;
  }
}

async function appeler(methode, chemin, corps) {
  let reponse;
  try {
    reponse = await fetch(`api${chemin}`, {
      method: methode,
      headers: corps ? { 'Content-Type': 'application/json' } : {},
      body: corps ? JSON.stringify(corps) : undefined,
    });
  } catch {
    throw new ErreurApi('Serveur web injoignable', 0);
  }
  const json = await reponse.json().catch(() => ({}));
  // Session expirée (30 min sans activité, 8 h au plus) : retour à la page de connexion
  if (reponse.status === 401 && json.connexion) {
    location.replace('connexion.html');
    throw new ErreurApi('Session expirée : reconnexion nécessaire', 401);
  }
  if (!reponse.ok) {
    throw new ErreurApi(json.erreur ?? `Erreur ${reponse.status}`, reponse.status, json.details);
  }
  return json;
}

const enc = encodeURIComponent;

export const api = {
  listeSwitchs: () => appeler('GET', '/switchs'),
  infos: (sw) => appeler('GET', `/switchs/${enc(sw)}/infos`),
  config: (sw) => appeler('GET', `/switchs/${enc(sw)}/config`),
  ports: (sw) => appeler('GET', `/switchs/${enc(sw)}/ports`),
  creerVlan: (sw, id, nom) => appeler('POST', `/switchs/${enc(sw)}/vlans`, { id, nom }),
  configurerPort: (sw, reglages) => appeler('PATCH', `/switchs/${enc(sw)}/interfaces`, reglages),
  sauvegarder: (sw) => appeler('POST', `/switchs/${enc(sw)}/sauvegarder`),
  // v2
  protections: () => appeler('GET', '/protections'),
  ajouterSwitch: (corps) => appeler('POST', '/switchs', corps),
  retirerSwitch: (sw) => appeler('DELETE', `/switchs/${enc(sw)}`),
  supprimerVlan: (sw, id) => appeler('DELETE', `/switchs/${enc(sw)}/vlans/${enc(id)}`),
  commandes: (sw, commandes) => appeler('POST', `/switchs/${enc(sw)}/commandes`, { commandes }),
  apercuConfig: (sw, ancienne, nouvelle) => appeler('POST', `/switchs/${enc(sw)}/config/apercu`, { ancienne, nouvelle }),
  envoyerConfig: (sw, ancienne, nouvelle) => appeler('POST', `/switchs/${enc(sw)}/config`, { ancienne, nouvelle }),
  systeme: (sw, reglages) => appeler('PATCH', `/switchs/${enc(sw)}/systeme`, reglages),
  // boucles
  ponts: (sw) => appeler('GET', `/switchs/${enc(sw)}/ponts`),
  reactiverPort: (sw, port) => appeler('POST', `/switchs/${enc(sw)}/ponts/reactiver`, { port }),
};
