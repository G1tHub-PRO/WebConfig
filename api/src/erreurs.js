// Erreurs "métier" de l'API.
// Chaque erreur porte le code HTTP à renvoyer au client :
// le middleware src/middlewares/erreurs.js s'en sert pour répondre.

export class ErreurApi extends Error {
  constructor(message, statut = 500, details = undefined) {
    super(message);
    this.name = this.constructor.name;
    this.statut = statut;
    this.details = details;
  }
}

/** Données envoyées par le client invalides (400). */
export class ErreurValidation extends ErreurApi {
  constructor(message, details) {
    super(message, 400, details);
  }
}

/** Ressource inconnue, par exemple un switch absent de config/switchs.json (404). */
export class ErreurIntrouvable extends ErreurApi {
  constructor(message) {
    super(message, 404);
  }
}

/** Action interdite volontairement (port ou VLAN protégé) (403). */
export class ErreurInterdit extends ErreurApi {
  constructor(message) {
    super(message, 403);
  }
}

/** Le switch a répondu "% Invalid input..." ou une autre erreur IOS (422). */
export class ErreurCisco extends ErreurApi {
  constructor(message, details) {
    super(message, 422, details);
  }
}

/** Impossible de joindre le switch en SSH ou d'utiliser la session (502). */
export class ErreurSsh extends ErreurApi {
  constructor(message) {
    super(message, 502);
  }
}

/** Le switch n'a pas répondu à temps (504). */
export class ErreurDelai extends ErreurApi {
  constructor(message) {
    super(message, 504);
  }
}

/** La configuration a changé entre la lecture et l'envoi (409). */
export class ErreurConflit extends ErreurApi {
  constructor(message) {
    super(message, 409);
  }
}
