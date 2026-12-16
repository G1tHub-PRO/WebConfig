// Routes de l'API, toutes sous /api/switchs.
//
//   GET    /api/switchs                       liste des switchs
//   GET    /api/switchs/:nom/infos            voir les infos
//   GET    /api/switchs/:nom/config           voir la configuration
//   GET    /api/switchs/:nom/ports            vitesse et utilisation des ports
//                                             (?interface=Fa0/5 pour un seul port)
//   POST   /api/switchs/:nom/vlans            créer un VLAN
//   PATCH  /api/switchs/:nom/interfaces       configurer une interface
//   POST   /api/switchs/:nom/sauvegarder      write memory

import { Router } from 'express';
import { ErreurInterdit, ErreurIntrouvable } from '../erreurs.js';
import { normaliserInterface, validerConfigInterface, validerCreationVlan } from '../validation.js';
import {
  commandesConfig,
  commandesConfigInterface,
  commandesCreationVlan,
  commandesInfos,
  commandesPorts,
  commandesSauvegarde,
} from '../cisco/commandes.js';
import {
  analyserShowInterfaces,
  analyserShowIntStatus,
  analyserShowIpIntBrief,
  analyserShowVersion,
  analyserShowVlanBrief,
} from '../cisco/analyse.js';

/**
 * @param {object} config     résultat de lireConfig()
 * @param {Function} executer  executer(sw, commandes) -> [{ commande, sortie }]
 */
export function routesSwitchs(config, executer) {
  const routeur = Router();

  // Retrouve le switch demandé dans l'URL, sinon 404
  function trouverSwitch(nom) {
    const sw = config.switchs.find((s) => s.nom.toLowerCase() === String(nom).toLowerCase());
    if (!sw) throw new ErreurIntrouvable(`Switch inconnu : ${nom}`);
    return sw;
  }

  // ---- Liste des switchs (aucune connexion SSH) ----
  routeur.get('/', (req, res) => {
    res.json(config.switchs.map(({ nom, ip, description }) => ({ nom, ip, description })));
  });

  // ---- Voir les infos ----
  routeur.get('/:nom/infos', async (req, res) => {
    const sw = trouverSwitch(req.params.nom);
    const [version, interfaces, vlans] = await executer(sw, commandesInfos());
    res.json({
      switch: sw.nom,
      ...analyserShowVersion(version.sortie),
      interfaces: analyserShowIpIntBrief(interfaces.sortie),
      vlans: analyserShowVlanBrief(vlans.sortie),
    });
  });

  // ---- Voir la configuration ----
  routeur.get('/:nom/config', async (req, res) => {
    const sw = trouverSwitch(req.params.nom);
    const [resultat] = await executer(sw, commandesConfig());
    res.json({ switch: sw.nom, config: resultat.sortie });
  });

  // ---- Voir la vitesse et l'utilisation des ports ----
  routeur.get('/:nom/ports', async (req, res) => {
    const sw = trouverSwitch(req.params.nom);
    // Paramètre facultatif ?interface=Fa0/5 (validé comme le reste)
    const port = req.query.interface !== undefined ? normaliserInterface(req.query.interface) : undefined;
    const [status, details] = await executer(sw, commandesPorts(port));

    // On fusionne les deux commandes : une entrée par port
    const utilisation = new Map(analyserShowInterfaces(details.sortie).map((p) => [p.port, p]));
    const ports = analyserShowIntStatus(status.sortie).map((p) => {
      const { port: _doublon, statut: _s, ...compteurs } = utilisation.get(p.port) ?? {};
      return { ...p, ...compteurs };
    });
    res.json({ switch: sw.nom, ports });
  });

  // ---- Créer un VLAN ----
  routeur.post('/:nom/vlans', async (req, res) => {
    const sw = trouverSwitch(req.params.nom);
    const vlan = validerCreationVlan(req.body);
    if (config.vlanProteges.includes(vlan.id)) {
      throw new ErreurInterdit(`Le VLAN ${vlan.id} est protégé et ne peut pas être modifié par l'API`);
    }
    const commandes = commandesCreationVlan(vlan);
    await executer(sw, commandes);
    res.status(201).json({ switch: sw.nom, vlan, commandes, sauvegarde: false });
  });

  // ---- Configurer une interface ----
  routeur.patch('/:nom/interfaces', async (req, res) => {
    const sw = trouverSwitch(req.params.nom);
    const reglages = validerConfigInterface(req.body);
    if (config.interfacesProtegees.includes(reglages.interface.court)) {
      throw new ErreurInterdit(
        `L'interface ${reglages.interface.court} est protégée (lien vers le serveur API ou uplink)`,
      );
    }
    if (reglages.vlan !== undefined && config.vlanProteges.includes(reglages.vlan)) {
      throw new ErreurInterdit(`Impossible de mettre un port dans le VLAN protégé ${reglages.vlan}`);
    }
    const commandes = commandesConfigInterface(reglages);
    await executer(sw, commandes);
    res.json({
      switch: sw.nom,
      interface: reglages.interface.court,
      commandes,
      sauvegarde: false,
    });
  });

  // ---- Sauvegarder (running-config -> startup-config) ----
  routeur.post('/:nom/sauvegarder', async (req, res) => {
    const sw = trouverSwitch(req.params.nom);
    const [resultat] = await executer(sw, commandesSauvegarde());
    res.json({ switch: sw.nom, sauvegarde: true, sortie: resultat.sortie });
  });

  return routeur;
}
