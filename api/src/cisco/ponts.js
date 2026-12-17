// Détecter et contrer les ponts (switchs ou hubs branchés sur un port d'accès)
// et les boucles.
//
// Ce qu'on regarde :
//   - BPDU reçus sur un port d'accès : un switch (ou un pont) parle spanning-tree derrière ;
//   - rôle spanning-tree du port : "root" (la racine est passée derrière ce port),
//     "alternate" / "backup" (deuxième chemin = boucle bloquée par le spanning-tree) ;
//   - plusieurs adresses MAC sur un port d'accès : petit switch ou hub NON géré
//     (il n'envoie pas de BPDU, seul le nombre de MAC le trahit) ;
//   - ports déjà coupés par le switch (err-disabled) et pourquoi ;
//   - protections présentes dans la running-config (BPDU Guard, Root Guard,
//     storm-control, port-security).
//
// Les ports protégés (.env) et les trunks sont des liaisons entre switchs :
// recevoir des BPDU y est normal, on ne les signale pas et on ne les touche pas.

import { nomCourt } from './analyse.js';

// Plus de MAC que ça sur un port d'accès = suspect (PC + téléphone IP = 2)
const MAC_NORMALES = 2;

/**
 * Lit, dans la running-config, les protections de chaque port et les réglages globaux.
 * @returns {{ interfaces: Map<string, object>, global: object }}
 */
export function analyserProtections(runningConfig) {
  const interfaces = new Map();
  const global = { modeStp: null, bpduguardDefaut: false, portfastDefaut: false, recuperation: { causes: [], intervalle: null } };
  let courante = null;
  for (const ligne of runningConfig.split(/\r?\n/)) {
    let m;
    if ((m = /^interface (\S+)/.exec(ligne))) {
      const nom = nomCourt(m[1]);
      courante = /^(Fa|Gi|Te)\d/.test(nom)
        ? { mode: null, shutdown: false, portfast: false, bpduguard: false, rootguard: false, storm: null, portSecurity: null }
        : null;
      if (courante) interfaces.set(nom, courante);
      continue;
    }
    if (!/^\s/.test(ligne)) courante = null;
    if (courante) {
      const l = ligne.trim();
      if ((m = /^switchport mode (access|trunk)/.exec(l))) courante.mode = m[1];
      else if (l === 'shutdown') courante.shutdown = true;
      else if (/^spanning-tree portfast(?: edge)?(?: trunk)?$/.test(l)) courante.portfast = true;
      else if (l === 'spanning-tree bpduguard enable') courante.bpduguard = true;
      else if (l === 'spanning-tree guard root') courante.rootguard = true;
      else if ((m = /^storm-control broadcast level (\S+)/.exec(l))) courante.storm = { ...courante.storm, niveau: Number(m[1]) };
      else if ((m = /^storm-control action (\S+)/.exec(l))) courante.storm = { ...courante.storm, action: m[1] };
      else if (l === 'switchport port-security') courante.portSecurity = { max: 1, violation: 'shutdown', ...courante.portSecurity, actif: true };
      else if ((m = /^switchport port-security maximum (\d+)/.exec(l))) courante.portSecurity = { ...courante.portSecurity, max: Number(m[1]) };
      else if ((m = /^switchport port-security violation (\S+)/.exec(l))) courante.portSecurity = { ...courante.portSecurity, violation: m[1] };
      continue;
    }
    if ((m = /^spanning-tree mode (\S+)/.exec(ligne))) global.modeStp = m[1];
    else if (/^spanning-tree portfast(?: edge)? bpduguard default/.test(ligne)) global.bpduguardDefaut = true;
    else if (/^spanning-tree portfast(?: edge)? default/.test(ligne)) global.portfastDefaut = true;
    else if ((m = /^errdisable recovery cause (\S+)/.exec(ligne))) global.recuperation.causes.push(m[1]);
    else if ((m = /^errdisable recovery interval (\d+)/.exec(ligne))) global.recuperation.intervalle = Number(m[1]);
  }
  // "switchport port-security maximum 3" sans "switchport port-security" : pas actif
  for (const p of interfaces.values()) {
    if (p.portSecurity && !p.portSecurity.actif) p.portSecurity = null;
    else if (p.portSecurity) delete p.portSecurity.actif;
    if (p.storm && p.storm.niveau === undefined) p.storm = null;
  }
  return { interfaces, global };
}

const RAISONS_ERRDISABLE = {
  bpduguard: 'coupé par BPDU Guard : un switch a été branché ici',
  'psecure-violation': "coupé par port-security : trop d'adresses MAC (petit switch ou hub)",
  'storm-control': 'coupé par storm-control : tempête de broadcast (boucle probable)',
  loopback: 'coupé : le port reçoit ses propres trames (boucle sur le câble)',
  'udld': 'coupé par UDLD : liaison à sens unique',
};

/**
 * Rassemble toutes les lectures en un diagnostic par port.
 * @param {object} p
 * @param {object[]} p.statuts      analyserShowIntStatus()
 * @param {object}   p.stp          analyserSpanningTreeDetail()
 * @param {Map}      p.errDisabled  analyserErrDisabled()
 * @param {Map}      p.macs         analyserTableMac()
 * @param {object}   p.protections  analyserProtections()
 * @param {string[]} p.interfacesProtegees
 */
export function diagnostiquerPonts({ statuts, stp, errDisabled, macs, protections, interfacesProtegees }) {
  const alertes = [];
  const parPort = new Map();
  for (const s of stp.ports) {
    const liste = parPort.get(s.port) ?? [];
    liste.push(s);
    parPort.set(s.port, liste);
  }

  const estLiaison = (nom) => {
    const statut = statuts.find((s) => s.port === nom);
    return interfacesProtegees.includes(nom) || statut?.vlan === 'trunk' || protections.interfaces.get(nom)?.mode === 'trunk';
  };

  // ---- Racine du spanning-tree ----
  if (stp.vlans.length === 0) {
    alertes.push({
      niveau: 'critique',
      message: 'Aucune instance spanning-tree : une boucle ne serait pas bloquée et ferait tomber le réseau.',
    });
  }
  for (const v of stp.vlans) {
    const r = v.racine;
    if (!r.estRacine && r.portRacine && !estLiaison(r.portRacine)) {
      alertes.push({
        niveau: 'critique',
        vlan: v.vlan,
        port: r.portRacine,
        message: `VLAN ${v.vlan} : la racine du spanning-tree est passée derrière ${r.portRacine} (pont ${r.adresse}, priorité ${r.priorite}). Un switch branché sur un port d'accès a pris la main sur la topologie.`,
      });
    }
    if (v.changements.ilYaSecondes !== null && v.changements.ilYaSecondes < 60 && v.changements.depuisPort && !estLiaison(v.changements.depuisPort)) {
      alertes.push({
        niveau: 'attention',
        vlan: v.vlan,
        port: v.changements.depuisPort,
        message: `VLAN ${v.vlan} : changement de topologie il y a ${v.changements.ilYaSecondes} s, venu de ${v.changements.depuisPort}.`,
      });
    }
  }

  // ---- Un diagnostic par port physique ----
  const ports = statuts.map((st) => {
    const nom = st.port;
    const conf = protections.interfaces.get(nom) ?? {};
    const instances = parPort.get(nom) ?? [];
    const liaison = estLiaison(nom);
    const bpduRecus = instances.reduce((n, i) => n + (i.bpduRecus ?? 0), 0);
    const roles = [...new Set(instances.map((i) => i.role))];
    const adresses = macs.get(nom) ?? [];
    const raisonErr = errDisabled.get(nom) ?? (st.statut === 'err-disabled' ? 'inconnue' : null);
    const casse = instances.find((i) => i.role === 'casse');
    const pontVoisin = instances.find((i) => i.bpduRecus > 0 && i.pontDesigne)?.pontDesigne ?? null;

    const prot = {
      portfast: Boolean(conf.portfast || instances.some((i) => i.portfast) || (protections.global.portfastDefaut && conf.mode === 'access')),
      bpduguard: Boolean(conf.bpduguard || instances.some((i) => i.bpduguard)),
      rootguard: Boolean(conf.rootguard || instances.some((i) => i.rootguard)),
      storm: conf.storm ?? null,
      portSecurity: conf.portSecurity ?? null,
    };
    // BPDU Guard global : actif sur tous les ports en PortFast
    if (protections.global.bpduguardDefaut && prot.portfast) prot.bpduguard = true;

    const raisons = [];
    let niveau = 'ok';
    const monter = (n) => {
      const ordre = ['ok', 'info', 'suspect', 'pont', 'bloque'];
      if (ordre.indexOf(n) > ordre.indexOf(niveau)) niveau = n;
    };

    if (liaison) {
      niveau = 'liaison';
      if (pontVoisin) raisons.push(`voisin spanning-tree ${pontVoisin.adresse} (priorité ${pontVoisin.priorite})`);
    } else {
      if (raisonErr) {
        monter('bloque');
        raisons.push(RAISONS_ERRDISABLE[raisonErr] ?? `coupé par le switch (err-disabled : ${raisonErr})`);
      }
      if (casse) {
        monter('bloque');
        raisons.push(
          /root/i.test(casse.raison ?? '')
            ? 'bloqué par Root Guard : un switch branché ici voulait devenir racine'
            : `bloqué par le spanning-tree (${casse.raison ?? 'incohérence'})`,
        );
      }
      if (bpduRecus > 0) {
        monter('pont');
        raisons.push(`reçoit des BPDU (${bpduRecus}) : un switch ou un pont parle spanning-tree derrière ce port${pontVoisin ? ` (${pontVoisin.adresse})` : ''}`);
      }
      if (roles.includes('root')) {
        monter('pont');
        raisons.push('la racine du spanning-tree est derrière ce port');
      }
      if (roles.includes('alternate') || roles.includes('backup')) {
        monter('pont');
        raisons.push('port bloqué par le spanning-tree : deuxième chemin vers le même réseau (boucle)');
      }
      if (adresses.length > MAC_NORMALES && niveau !== 'pont') {
        monter('suspect');
        raisons.push(`${adresses.length} adresses MAC : petit switch ou hub non géré (ils n'envoient pas de BPDU)`);
      } else if (adresses.length === MAC_NORMALES && niveau === 'ok') {
        monter('info');
        raisons.push('2 adresses MAC (téléphone IP + PC ?)');
      }
    }

    // Protections conseillées absentes (ports d'accès seulement)
    const manque = liaison ? [] : [
      !prot.bpduguard && 'bpduguard',
      !prot.rootguard && 'rootguard',
      !prot.portSecurity && 'portSecurity',
      !prot.storm && 'stormControl',
    ].filter(Boolean);

    return {
      port: nom,
      description: st.description,
      statut: st.statut,
      vlan: st.vlan,
      liaison,
      protege: interfacesProtegees.includes(nom),
      niveau,
      raisons,
      bpduRecus,
      roles,
      macs: adresses.length,
      adressesMac: adresses.map((a) => a.mac).slice(0, 8),
      errDisabled: raisonErr,
      protections: prot,
      manque,
    };
  });

  const acces = ports.filter((p) => !p.liaison);
  const compter = (test) => acces.filter(test).length;
  return {
    alertes,
    stp: {
      mode: protections.global.modeStp ?? stp.vlans[0]?.protocole ?? null,
      vlans: stp.vlans.map(({ vlan, racine, pont, changements }) => ({ vlan, racine, pont, changements })),
    },
    ports,
    resume: {
      ponts: compter((p) => p.niveau === 'pont'),
      suspects: compter((p) => p.niveau === 'suspect'),
      bloques: compter((p) => p.niveau === 'bloque'),
      portsAcces: acces.length,
      avec: {
        bpduguard: compter((p) => p.protections.bpduguard),
        rootguard: compter((p) => p.protections.rootguard),
        portSecurity: compter((p) => p.protections.portSecurity),
        stormControl: compter((p) => p.protections.storm),
      },
    },
    global: protections.global,
  };
}

// Causes err-disabled réactivées seules si "reactivationAuto" est demandé
export const CAUSES_RECUPERATION = ['bpduguard', 'psecure-violation', 'storm-control'];

/**
 * Commandes IOS des contre-mesures.
 * @param {{ complet: string }[]} ports  ports d'accès déjà vérifiés (ni protégés, ni trunks)
 * @param {object} reglages              résultat de validerProtectionPonts()
 */
export function commandesProtectionPonts(ports, reglages) {
  const lignes = ['configure terminal'];
  for (const port of ports) {
    lignes.push(`interface ${port.complet}`);
    if (reglages.bpduguard === true) lignes.push('spanning-tree portfast', 'spanning-tree bpduguard enable');
    if (reglages.bpduguard === false) lignes.push('no spanning-tree bpduguard enable');
    if (reglages.rootguard === true) lignes.push('spanning-tree guard root');
    if (reglages.rootguard === false) lignes.push('no spanning-tree guard root');
    if (reglages.stormControl > 0) {
      lignes.push(`storm-control broadcast level ${reglages.stormControl.toFixed(2)}`, 'storm-control action shutdown');
    }
    if (reglages.stormControl === 0) lignes.push('no storm-control broadcast level', 'no storm-control action shutdown');
    if (reglages.portSecurity > 0) {
      // port-security n'existe que sur un port en mode access "en dur" (pas en négociation DTP)
      lignes.push(
        'switchport mode access',
        `switchport port-security maximum ${reglages.portSecurity}`,
        'switchport port-security violation shutdown',
        'switchport port-security',
      );
    }
    if (reglages.portSecurity === 0) lignes.push('no switchport port-security');
    lignes.push('exit');
  }
  if (reglages.reactivationAuto > 0) {
    for (const cause of CAUSES_RECUPERATION) lignes.push(`errdisable recovery cause ${cause}`);
    lignes.push(`errdisable recovery interval ${reglages.reactivationAuto}`);
  }
  if (reglages.reactivationAuto === 0) {
    for (const cause of CAUSES_RECUPERATION) lignes.push(`no errdisable recovery cause ${cause}`);
  }
  lignes.push('end');
  return lignes;
}

/** Remettre en service un port coupé (err-disabled) : shutdown puis no shutdown. */
export function commandesReactivation(port) {
  return ['configure terminal', `interface ${port.complet}`, 'shutdown', 'no shutdown', 'end'];
}
