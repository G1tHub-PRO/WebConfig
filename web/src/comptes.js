// Comptes de connexion au site : un ou plusieurs admins, et des utilisateurs.
//
// Fichier data/comptes.json (ignoré par git, droits 600) :
//   { "comptes": [ { "nom": "admin", "role": "admin", "hash": "scrypt$16384$8$1$<sel>$<empreinte>" } ] }
//
// Les mots de passe ne sont jamais enregistrés : seulement leur empreinte scrypt
// (avec un sel différent par compte). Retrouver le mot de passe à partir du
// fichier demanderait de tester les mots de passe un par un, très lentement.

import { randomBytes, scrypt as scryptRappel, timingSafeEqual } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { promisify } from 'node:util';

const scrypt = promisify(scryptRappel);
const N = 16384;
const R = 8;
const P = 1;
const LONGUEUR = 64;

export const ROLES = ['admin', 'utilisateur'];
export const MOT_DE_PASSE_MIN = 10;
const REGEX_NOM = /^[A-Za-z0-9._-]{2,32}$/;

export class ErreurCompte extends Error {
  constructor(message, statut = 400) {
    super(message);
    this.statut = statut;
  }
}

/** Empreinte scrypt d'un mot de passe, avec un sel neuf. */
export async function empreinte(motDePasse) {
  const sel = randomBytes(16);
  const hash = await scrypt(motDePasse, sel, LONGUEUR, { N, r: R, p: P });
  return ['scrypt', N, R, P, sel.toString('base64'), hash.toString('base64')].join('$');
}

/** Compare un mot de passe à une empreinte, en temps constant. */
export async function verifierEmpreinte(motDePasse, stockee) {
  const [algo, n, r, p, sel, hash] = String(stockee).split('$');
  if (algo !== 'scrypt' || !sel || !hash) return false;
  const attendu = Buffer.from(hash, 'base64');
  const calcule = await scrypt(motDePasse, Buffer.from(sel, 'base64'), attendu.length, {
    N: Number(n), r: Number(r), p: Number(p), maxmem: 64 * 1024 * 1024,
  });
  return calcule.length === attendu.length && timingSafeEqual(calcule, attendu);
}

export function verifierNom(nom) {
  if (typeof nom !== 'string' || !REGEX_NOM.test(nom)) {
    throw new ErreurCompte('Identifiant : 2 à 32 caractères, lettres, chiffres, ".", "_" ou "-"');
  }
}

export function verifierMotDePasse(motDePasse, nom) {
  if (typeof motDePasse !== 'string' || motDePasse.length < MOT_DE_PASSE_MIN || motDePasse.length > 128) {
    throw new ErreurCompte(`Mot de passe : ${MOT_DE_PASSE_MIN} à 128 caractères`);
  }
  if (/[\x00-\x1f\x7f]/.test(motDePasse)) throw new ErreurCompte('Mot de passe : caractères invisibles refusés');
  if (nom && motDePasse.toLowerCase().includes(nom.toLowerCase())) {
    throw new ErreurCompte("Le mot de passe ne doit pas contenir l'identifiant");
  }
}

/**
 * Gestion des comptes, sur un fichier.
 * Les écritures passent l'une après l'autre et remplacent le fichier d'un coup.
 */
export function creerComptes(fichier) {
  let file = Promise.resolve();
  // Empreinte factice : un identifiant inconnu prend le même temps qu'un mauvais mot de passe
  const factice = empreinte('compte-inexistant-' + randomBytes(8).toString('hex'));

  async function lire() {
    try {
      const json = JSON.parse(await readFile(fichier, 'utf8'));
      return Array.isArray(json.comptes) ? json.comptes : [];
    } catch (err) {
      if (err.code === 'ENOENT') return [];
      throw err;
    }
  }

  async function ecrire(comptes) {
    await mkdir(dirname(fichier), { recursive: true });
    const temp = `${fichier}.${process.pid}.tmp`;
    await writeFile(temp, JSON.stringify({ comptes }, null, 2) + '\n', { mode: 0o600 });
    await rename(temp, fichier);
  }

  /** Modification en file d'attente : fn(comptes) modifie la liste, qui est ensuite écrite. */
  function modifier(fn) {
    const tache = file.then(async () => {
      const comptes = await lire();
      const resultat = await fn(comptes);
      await ecrire(comptes);
      return resultat;
    });
    file = tache.catch(() => {});
    return tache;
  }

  return {
    /** Liste sans les empreintes. */
    async lister() {
      return (await lire()).map(({ nom, role }) => ({ nom, role }));
    },

    /** Renvoie { nom, role } si le mot de passe est bon, sinon null. */
    async verifier(nom, motDePasse) {
      if (typeof nom !== 'string' || typeof motDePasse !== 'string' || motDePasse.length > 128) return null;
      const compte = (await lire()).find((c) => c.nom.toLowerCase() === nom.toLowerCase());
      const ok = await verifierEmpreinte(motDePasse, compte?.hash ?? (await factice));
      return compte && ok ? { nom: compte.nom, role: compte.role } : null;
    },

    async role(nom) {
      return (await lire()).find((c) => c.nom === nom)?.role ?? null;
    },

    ajouter(nom, motDePasse, role) {
      verifierNom(nom);
      verifierMotDePasse(motDePasse, nom);
      if (!ROLES.includes(role)) throw new ErreurCompte(`Rôle inconnu : ${role} (admin ou utilisateur)`);
      return modifier(async (comptes) => {
        if (comptes.some((c) => c.nom.toLowerCase() === nom.toLowerCase())) {
          throw new ErreurCompte(`Le compte ${nom} existe déjà`, 409);
        }
        comptes.push({ nom, role, hash: await empreinte(motDePasse) });
        return { nom, role };
      });
    },

    supprimer(nom) {
      return modifier((comptes) => {
        const i = comptes.findIndex((c) => c.nom === nom);
        if (i === -1) throw new ErreurCompte(`Compte inconnu : ${nom}`, 404);
        if (comptes[i].role === 'admin' && comptes.filter((c) => c.role === 'admin').length === 1) {
          throw new ErreurCompte('Impossible de supprimer le dernier compte admin', 409);
        }
        comptes.splice(i, 1);
      });
    },

    changerMotDePasse(nom, motDePasse) {
      verifierMotDePasse(motDePasse, nom);
      return modifier(async (comptes) => {
        const compte = comptes.find((c) => c.nom === nom);
        if (!compte) throw new ErreurCompte(`Compte inconnu : ${nom}`, 404);
        compte.hash = await empreinte(motDePasse);
      });
    },
  };
}
