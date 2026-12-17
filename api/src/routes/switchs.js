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
//
//   v2 :
//   POST   /api/switchs                       ajouter un switch (IP, utilisateur, mot de passe SSH)
//   DELETE /api/switchs/:nom                  retirer un switch de la baie (rien n'est envoyé au switch)
//   DELETE /api/switchs/:nom/vlans/:id        supprimer un VLAN
//   POST   /api/switchs/:nom/commandes        console : commandes IOS filtrées
//   POST   /api/switchs/:nom/config/apercu    édition de la running-config : lignes qui seront envoyées
//   POST   /api/switchs/:nom/config           édition de la running-config : envoi des lignes changées
//   PATCH  /api/switchs/:nom/systeme          hostname, IP de gestion, passerelle, bannière
//   GET    /api/switchs/:nom/debits           débits en temps réel (flux Server-Sent Events)
//
//   Ponts et boucles :
//   GET    /api/switchs/:nom/ponts            détecter : BPDU reçus, racine STP, MAC multiples, ports coupés
//   POST   /api/switchs/:nom/ponts/protection contrer : BPDU Guard, Root Guard, storm-control, port-security
//   POST   /api/switchs/:nom/ponts/reactiver  remettre en service un port coupé (err-disabled)

import { Router } from 'express';
import { ErreurConflit, ErreurDelai, ErreurInterdit, ErreurIntrouvable, ErreurSsh, ErreurValidation } from '../erreurs.js';
import {
  normaliserInterface,
  validerAjoutSwitch,
  validerConfigInterface,
  validerCreationVlan,
  validerIdVlan,
  validerProtectionPonts,
  validerSysteme,
} from '../validation.js';
import { analyserProtections, commandesProtectionPonts, commandesReactivation, diagnostiquerPonts } from '../cisco/ponts.js';
import { filtrerCommandes } from '../cisco/filtre.js';
import { differenceConfig, empreinteConfig } from '../cisco/difference.js';
import { enregistrerSwitchRetire, enregistrerSwitchsAjoutes } from '../switchs-ajoutes.js';
import {
  commandesConfig,
  commandesConfigInterface,
  commandesCreationVlan,
  commandesInfos,
  commandesPorts,
  commandesSauvegarde,
} from '../cisco/commandes.js';
import {
  analyserErrDisabled,
  analyserShowInterfaces,
  analyserSpanningTreeDetail,
  analyserTableMac,
  analyserShowIntStatus,
  analyserShowIpIntBrief,
  analyserShowVersion,
  analyserShowVlanBrief,
} from '../cisco/analyse.js';

/**
 * @param {object} config     résultat de lireConfig()
 * @param {Function} executer  executer(sw, commandes) -> [{ commande, sortie }]
 */
export function routesSwitchs(config, executer, surveillance) {
  const routeur = Router();

  // Retrouve le switch demandé dans l'URL, sinon 404
  function trouverSwitch(nom) {
    const sw = config.switchs.find((s) => s.nom.toLowerCase() === String(nom).toLowerCase());
    if (!sw) throw new ErreurIntrouvable(`Switch inconnu : ${nom}`);
    return sw;
  }

  // ---- Liste des switchs (aucune connexion SSH, jamais de mot de passe) ----
  routeur.get('/', (req, res) => {
    res.json(config.switchs.map(({ nom, ip, description, ajoute }) => ({ nom, ip, description, ajoute: Boolean(ajoute) })));
  });

  // ---- Ajouter un switch depuis l'interface web ----
  // On vérifie d'abord qu'on peut s'y connecter : un switch injoignable n'est pas enregistré.
  routeur.post('/', async (req, res) => {
    const nouveau = { ...validerAjoutSwitch(req.body), ajoute: true };
    if (config.switchs.some((s) => s.nom.toLowerCase() === nouveau.nom.toLowerCase())) {
      throw new ErreurValidation(`Un switch s'appelle déjà ${nouveau.nom}`);
    }
    if (config.switchs.some((s) => s.ip === nouveau.ip)) {
      throw new ErreurValidation(`Le switch à l'adresse ${nouveau.ip} est déjà dans la baie`);
    }
    const [version] = await executer(nouveau, ['show version']);
    const { modele } = analyserShowVersion(version.sortie);
    config.switchs.push(nouveau);
    try {
      await enregistrerSwitchsAjoutes(config.fichierSwitchsAjoutes, config.switchs);
    } catch (err) {
      config.switchs.splice(config.switchs.indexOf(nouveau), 1);
      throw err;
    }
    res.status(201).json({ nom: nouveau.nom, ip: nouveau.ip, description: nouveau.description, ajoute: true, modele });
  });

  // ---- Retirer un switch de la baie ----
  // Rien n'est envoyé au switch : WebConfig arrête seulement de le gérer.
  //  - switch ajouté depuis le web : il est effacé de data/switchs-ajoutes.json (identifiants compris) ;
  //  - switch de config/switchs.json : son nom est noté dans data/switchs-retires.json
  //    (le fichier du dépôt n'est pas modifié).
  routeur.delete('/:nom', async (req, res) => {
    const sw = trouverSwitch(req.params.nom);
    config.switchs.splice(config.switchs.indexOf(sw), 1);
    try {
      if (sw.ajoute) await enregistrerSwitchsAjoutes(config.fichierSwitchsAjoutes, config.switchs);
      else await enregistrerSwitchRetire(config.fichierSwitchsRetires, sw.nom);
    } catch (err) {
      config.switchs.push(sw); // pas enregistré : le switch reste dans la baie
      throw err;
    }
    res.json({ nom: sw.nom, retire: true, ajoute: Boolean(sw.ajoute) });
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

  // ---- Supprimer un VLAN ----
  routeur.delete('/:nom/vlans/:id', async (req, res) => {
    const sw = trouverSwitch(req.params.nom);
    const id = validerIdVlan(req.params.id);
    if (config.vlanProteges.includes(id)) {
      throw new ErreurInterdit(`Le VLAN ${id} est protégé et ne peut pas être supprimé`);
    }
    const commandes = ['configure terminal', `no vlan ${id}`, 'end'];
    await executer(sw, commandes);
    // Les ports encore dans ce VLAN deviennent inactifs : on le signale
    res.json({ switch: sw.nom, vlan: id, supprime: true, commandes, sauvegarde: false });
  });

  const protections = () => ({ interfacesProtegees: config.interfacesProtegees, vlanProteges: config.vlanProteges });

  // ---- Console : commandes IOS tapées par l'utilisateur, filtrées ----
  routeur.post('/:nom/commandes', async (req, res) => {
    const sw = trouverSwitch(req.params.nom);
    const lignes = typeof req.body?.commandes === 'string' ? req.body.commandes.split('\n') : req.body?.commandes;
    const { commandes } = filtrerCommandes(lignes, protections());
    const resultats = await executer(sw, commandes);
    res.json({ switch: sw.nom, resultats, sauvegarde: false });
  });

  // Lignes à envoyer pour passer de la config "ancienne" à la "nouvelle"
  function preparerEdition(corps) {
    if (typeof corps?.ancienne !== 'string' || typeof corps?.nouvelle !== 'string') {
      throw new ErreurValidation('Corps attendu : { "ancienne": "<config lue>", "nouvelle": "<config modifiée>" }');
    }
    const { lignes, blocs } = differenceConfig(corps.ancienne, corps.nouvelle);
    if (lignes.length === 0) return { lignes, blocs, commandes: [] };
    const { commandes } = filtrerCommandes(['configure terminal', ...lignes], protections());
    return { lignes, blocs, commandes };
  }

  // ---- Édition de la running-config : aperçu (rien n'est envoyé) ----
  routeur.post('/:nom/config/apercu', (req, res) => {
    const sw = trouverSwitch(req.params.nom);
    const { lignes, blocs } = preparerEdition(req.body);
    res.json({ switch: sw.nom, lignes, blocs });
  });

  // ---- Édition de la running-config : envoi des lignes changées ----
  routeur.post('/:nom/config', async (req, res) => {
    const sw = trouverSwitch(req.params.nom);
    const { lignes, blocs, commandes } = preparerEdition(req.body);
    if (commandes.length === 0) return res.json({ switch: sw.nom, lignes, blocs, envoye: false });
    // Quelqu'un a-t-il changé la config depuis qu'elle a été lue ?
    const [actuelle] = await executer(sw, commandesConfig());
    if (empreinteConfig(actuelle.sortie) !== empreinteConfig(req.body.ancienne)) {
      throw new ErreurConflit('La configuration du switch a changé depuis sa lecture : relire la config et refaire la modification');
    }
    await executer(sw, commandes);
    res.json({ switch: sw.nom, lignes, blocs, envoye: true, sauvegarde: false });
  });

  // ---- Réglages généraux : hostname, IP de gestion, passerelle, bannière ----
  routeur.patch('/:nom/systeme', async (req, res) => {
    const sw = trouverSwitch(req.params.nom);
    const reglages = validerSysteme(req.body);
    const commandes = ['configure terminal'];
    if (reglages.hostname) commandes.push(`hostname ${reglages.hostname}`);
    if (reglages.banniere !== undefined) {
      commandes.push(reglages.banniere === '' ? 'no banner motd' : `banner motd #${reglages.banniere}#`);
    }
    if (reglages.passerelle) commandes.push(`ip default-gateway ${reglages.passerelle}`);
    // L'IP de gestion en dernier : si elle change, la session SSH peut se couper
    const ipChange = reglages.gestion && reglages.gestion.ip !== sw.ip;
    if (reglages.gestion) {
      commandes.push(`interface Vlan${config.vlanGestion}`, `ip address ${reglages.gestion.ip} ${reglages.gestion.masque}`);
    }
    commandes.push('end');

    let avertissement;
    try {
      await executer(sw, commandes);
    } catch (err) {
      // Connexion perdue juste après le changement d'IP : c'est attendu
      if (!(ipChange && (err instanceof ErreurSsh || err instanceof ErreurDelai))) throw err;
      avertissement = `Connexion perdue après le changement d'IP (attendu). Le switch répond maintenant sur ${reglages.gestion.ip}.`;
    }
    if (ipChange) {
      if (sw.ajoute) {
        sw.ip = reglages.gestion.ip;
        await enregistrerSwitchsAjoutes(config.fichierSwitchsAjoutes, config.switchs);
      } else {
        avertissement = `${avertissement ?? ''} Mettre aussi à jour l'IP de ${sw.nom} dans config/switchs.json sur le serveur API.`.trim();
      }
    }
    res.json({ switch: sw.nom, commandes, sauvegarde: false, avertissement });
  });

  // ---- Débits en temps réel : flux Server-Sent Events ----
  // La page reçoit un message "debits" toutes les ~2 s tant qu'elle reste ouverte.
  routeur.get('/:nom/debits', (req, res) => {
    const sw = trouverSwitch(req.params.nom);
    if (!surveillance) throw new ErreurIntrouvable('Débits en temps réel non disponibles');
    res.set({
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform', // pas de compression ni de mise en cache par un proxy
      'X-Accel-Buffering': 'no',
    });
    res.flushHeaders();
    res.write('retry: 5000\n\n'); // le navigateur se reconnecte seul après 5 s en cas de coupure
    const desabonner = surveillance.abonner(sw, (evenement) => {
      res.write(`event: ${evenement.type}\ndata: ${JSON.stringify(evenement)}\n\n`);
    });
    // Ligne vide régulière : garde la connexion ouverte à travers Apache
    const battement = setInterval(() => res.write(': ok\n\n'), 15_000);
    req.on('close', () => {
      clearInterval(battement);
      desabonner();
    });
  });

  // ---- Ponts et boucles : détection ----
  routeur.get('/:nom/ponts', async (req, res) => {
    const sw = trouverSwitch(req.params.nom);
    const [status, stp, errDisabled, macs, running] = await executer(sw, [
      'show interfaces status',
      'show spanning-tree detail',
      'show interfaces status err-disabled',
      'show mac address-table dynamic',
      'show running-config',
    ]);
    res.json({
      switch: sw.nom,
      quand: new Date().toISOString(),
      ...diagnostiquerPonts({
        statuts: analyserShowIntStatus(status.sortie),
        stp: analyserSpanningTreeDetail(stp.sortie),
        errDisabled: analyserErrDisabled(errDisabled.sortie),
        macs: analyserTableMac(macs.sortie),
        protections: analyserProtections(running.sortie),
        interfacesProtegees: config.interfacesProtegees,
      }),
    });
  });

  // ---- Ponts et boucles : contre-mesures ----
  // Seulement sur des ports d'accès : sur un trunk ou une liaison protégée,
  // BPDU Guard couperait le lien vers l'autre switch (ou vers le serveur API).
  routeur.post('/:nom/ponts/protection', async (req, res) => {
    const sw = trouverSwitch(req.params.nom);
    const reglages = validerProtectionPonts(req.body);
    let ports = [];
    let ignores = [];
    if (reglages.ports) {
      const [status, running] = await executer(sw, ['show interfaces status', 'show running-config']);
      const statuts = analyserShowIntStatus(status.sortie);
      const { interfaces } = analyserProtections(running.sortie);
      const estTrunk = (court) => statuts.find((s) => s.port === court)?.vlan === 'trunk' || interfaces.get(court)?.mode === 'trunk';
      if (reglages.ports === 'acces') {
        const tous = statuts.map((s) => normaliserInterface(s.port));
        ports = tous.filter((p) => !config.interfacesProtegees.includes(p.court) && !estTrunk(p.court));
        ignores = tous.filter((p) => !ports.includes(p)).map((p) => p.court);
      } else {
        for (const p of reglages.ports) {
          if (config.interfacesProtegees.includes(p.court)) {
            throw new ErreurInterdit(`L'interface ${p.court} est protégée (lien vers le serveur API ou uplink)`);
          }
          if (estTrunk(p.court)) {
            throw new ErreurInterdit(`${p.court} est un trunk (liaison entre switchs) : BPDU Guard ou port-security y couperaient le lien`);
          }
          if (!statuts.some((s) => s.port === p.court)) throw new ErreurValidation(`Le port ${p.court} n'existe pas sur ${sw.nom}`);
        }
        ports = reglages.ports;
      }
    }
    const commandes = commandesProtectionPonts(ports, reglages);
    await executer(sw, commandes);
    res.json({ switch: sw.nom, ports: ports.map((p) => p.court), ignores, commandes, sauvegarde: false });
  });

  // ---- Ponts et boucles : remettre en service un port coupé ----
  routeur.post('/:nom/ponts/reactiver', async (req, res) => {
    const sw = trouverSwitch(req.params.nom);
    if (req.body === null || typeof req.body !== 'object' || Object.keys(req.body).some((c) => c !== 'port')) {
      throw new ErreurValidation('Corps attendu : { "port": "Fa0/7" }');
    }
    const port = normaliserInterface(req.body.port);
    if (config.interfacesProtegees.includes(port.court)) {
      throw new ErreurInterdit(`L'interface ${port.court} est protégée (lien vers le serveur API ou uplink)`);
    }
    const commandes = commandesReactivation(port);
    await executer(sw, commandes);
    res.json({
      switch: sw.nom,
      port: port.court,
      commandes,
      avertissement: 'Si le switch ou le hub est toujours branché, le port sera coupé de nouveau.',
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
