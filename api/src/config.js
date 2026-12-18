// Lecture de la configuration : variables d'environnement (.env)
// et liste des switchs (config/switchs.json).
// Aucun mot de passe n'est écrit dans le code : tout vient du .env.

import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { normaliserInterface, verifierNomSwitch } from './validation.js';
import { chargerSwitchsAjoutes, chargerSwitchsRetires } from './switchs-ajoutes.js';

// Dossier api/ (parent de src/)
const DOSSIER_API = resolve(dirname(fileURLToPath(import.meta.url)), '..');

/** Découpe "a,b, c" en ["a", "b", "c"]. */
function liste(valeur) {
  return (valeur ?? '')
    .split(',')
    .map((x) => x.trim())
    .filter((x) => x !== '');
}

/** Lit et vérifie le fichier JSON des switchs. */
export function chargerSwitchs(chemin) {
  const switchs = JSON.parse(readFileSync(chemin, 'utf8'));
  if (!Array.isArray(switchs)) {
    throw new Error(`${chemin} doit contenir un tableau de switchs`);
  }
  const noms = new Set();
  for (const sw of switchs) {
    verifierNomSwitch(sw.nom);
    if (typeof sw.ip !== 'string' || !/^\d{1,3}(\.\d{1,3}){3}$/.test(sw.ip)) {
      throw new Error(`IP invalide pour le switch ${sw.nom} dans ${chemin}`);
    }
    if (noms.has(sw.nom)) {
      throw new Error(`Switch ${sw.nom} présent deux fois dans ${chemin}`);
    }
    noms.add(sw.nom);
  }
  return switchs;
}

/**
 * Construit l'objet de configuration à partir de process.env.
 * @param {object} env  les variables (process.env par défaut, un objet en test)
 */
export function lireConfig(env = process.env) {
  // Clé d'API facultative : vide = pas de vérification.
  // Si on en met une, elle doit être assez longue pour ne pas être devinée.
  const cleApi = env.API_KEY?.trim() || null;
  if (cleApi && cleApi.length < 16) {
    throw new Error('API_KEY trop courte (16 caractères minimum), ou la laisser vide pour la désactiver');
  }
  if (!env.SSH_UTILISATEUR || !env.SSH_MOT_DE_PASSE) {
    throw new Error('SSH_UTILISATEUR et SSH_MOT_DE_PASSE doivent être définis dans le .env');
  }

  const fichierSwitchs = resolve(DOSSIER_API, env.FICHIER_SWITCHS ?? 'config/switchs.json');
  // Switchs ajoutés depuis l'interface web (fichier hors dépôt, droits 600)
  const fichierSwitchsAjoutes = resolve(DOSSIER_API, env.FICHIER_SWITCHS_AJOUTES ?? 'data/switchs-ajoutes.json');
  // Switchs de switchs.json retirés depuis l'interface web
  const fichierSwitchsRetires = resolve(DOSSIER_API, env.FICHIER_SWITCHS_RETIRES ?? 'data/switchs-retires.json');
  const retires = chargerSwitchsRetires(fichierSwitchsRetires);
  const switchs = chargerSwitchs(fichierSwitchs).filter((sw) => !retires.includes(sw.nom.toLowerCase()));
  for (const sw of chargerSwitchsAjoutes(fichierSwitchsAjoutes)) {
    if (switchs.some((s) => s.nom.toLowerCase() === sw.nom.toLowerCase())) {
      console.warn(`Switch ajouté ${sw.nom} ignoré : ce nom existe déjà dans ${fichierSwitchs}`);
      continue;
    }
    switchs.push(sw);
  }

  return {
    hote: env.HOTE_ECOUTE ?? '127.0.0.1',
    port: Number(env.PORT ?? 3000),
    cleApi, // null = clé d'API désactivée
    ssh: {
      utilisateur: env.SSH_UTILISATEUR,
      port: Number(env.SSH_PORT ?? 22),
      // Port Telnet des switchs ajoutés en Telnet (23 ; 2323 pour le simulateur)
      portTelnet: Number(env.TELNET_PORT ?? 23),
      delaiMs: Number(env.SSH_DELAI_MS ?? 15000),
      // DEBUG_SSH=1 : affiche dans le terminal tout ce que les switchs envoient
      debug: env.DEBUG_SSH === '1',
      // Mot de passe propre à un switch (SSH_MOT_DE_PASSE_SW2) ou mot de passe commun
      motDePasse: (nomSwitch) => env[`SSH_MOT_DE_PASSE_${nomSwitch}`] ?? env.SSH_MOT_DE_PASSE,
    },
    // Ports protégés, toujours au format court ("Fa0/24")
    interfacesProtegees: liste(env.INTERFACES_PROTEGEES ?? 'Fa0/24,Gi0/1').map(
      (i) => normaliserInterface(i).court,
    ),
    vlanProteges: liste(env.VLAN_PROTEGES ?? '1,99').map(Number),
    // VLAN dont l'interface porte l'IP de gestion du switch (onglet Réglages)
    vlanGestion: Number(env.VLAN_GESTION ?? 99),
    // Débits en temps réel : intervalle entre deux lectures des compteurs (ms)
    periodeDebitsMs: Math.max(1000, Number(env.DEBITS_PERIODE_MS ?? 2000)),
    switchs,
    fichierSwitchsAjoutes,
    fichierSwitchsRetires,
  };
}
