// Lecture des sorties des commandes "show" pour les transformer en JSON.
// Les formats sont ceux d'IOS 15 sur Catalyst 2960 / 2960 Plus.
// Si une ligne ne correspond à rien, elle est simplement ignorée :
// la sortie brute est de toute façon renvoyée aussi par l'API.

/** Renvoie le 1er groupe capturé par la regex, ou null. */
function chercher(texte, regex) {
  const m = regex.exec(texte);
  return m ? m[1].trim() : null;
}

/** "show version" -> nom, version IOS, modèle, uptime... */
export function analyserShowVersion(sortie) {
  return {
    nom: chercher(sortie, /^(\S+) uptime is /m),
    versionIos: chercher(sortie, /Cisco IOS Software.*?Version ([^,\s]+)/),
    image: chercher(sortie, /System image file is "([^"]+)"/),
    modele: chercher(sortie, /^Model number\s*:\s*(\S+)/m),
    numeroSerie: chercher(sortie, /^System serial number\s*:\s*(\S+)/m),
    adresseMac: chercher(sortie, /^Base ethernet MAC Address\s*:\s*(\S+)/m),
    uptime: chercher(sortie, /^\S+ uptime is (.+)$/m),
  };
}

/**
 * "show ip interface brief" -> une entrée par interface.
 * Exemple de ligne :
 *   FastEthernet0/1        unassigned      YES unset  administratively down down
 */
export function analyserShowIpIntBrief(sortie) {
  const regex =
    /^(\S+)\s+(\S+)\s+(?:YES|NO)\s+\S+\s+(up|down|administratively down)\s+(up|down)\s*$/;
  const interfaces = [];
  for (const ligne of sortie.split(/\r?\n/)) {
    const m = regex.exec(ligne.trimEnd());
    if (!m) continue; // en-tête ou ligne vide
    interfaces.push({
      interface: m[1],
      ip: m[2] === 'unassigned' ? null : m[2],
      statut: m[3],
      protocole: m[4],
    });
  }
  return interfaces;
}

/**
 * "show vlan brief" -> liste des VLAN avec leurs ports.
 * Les ports peuvent continuer sur les lignes suivantes (lignes qui
 * commencent par des espaces).
 */
export function analyserShowVlanBrief(sortie) {
  const vlans = [];
  let courant = null;
  for (const ligne of sortie.split(/\r?\n/)) {
    const m = /^(\d+)\s+(\S+)\s+(active|suspended|act\/lshut|sus\/lshut|act\/unsup)\s*(.*)$/.exec(ligne);
    if (m) {
      courant = { id: Number(m[1]), nom: m[2], statut: m[3], ports: [] };
      vlans.push(courant);
      ajouterPorts(courant, m[4]);
    } else if (courant && /^\s{10,}\S/.test(ligne)) {
      ajouterPorts(courant, ligne);
    } else {
      courant = null;
    }
  }
  return vlans;
}

function ajouterPorts(vlan, texte) {
  for (const port of texte.split(',')) {
    if (port.trim() !== '') vlan.ports.push(port.trim());
  }
}

/**
 * "show interfaces status" -> état, VLAN, duplex et vitesse de chaque port.
 *
 *   Port      Name               Status       Vlan       Duplex  Speed Type
 *   Fa0/1     PC salle 12        connected    10         a-full  a-100 10/100BaseTX
 *   Gi0/2                        notconnect   1            auto   auto Not Present
 *
 * La description (Name) peut contenir des espaces : on repère donc la
 * colonne Status grâce à sa liste de valeurs possibles.
 * Duplex/vitesse : "a-full" / "a-100" = négocié automatiquement.
 */
const STATUTS_PORT = 'connected|notconnect|disabled|err-disabled|inactive|monitoring|suspended|sfpAbsent|faulty';
const REGEX_LIGNE_STATUS = new RegExp(
  `^((?:Fa|Gi)\\d+/\\d+)\\s+(.*?)\\s*\\b(${STATUTS_PORT})\\s+(\\S+)\\s+(\\S+)\\s+(\\S+)\\s*(.*)$`,
);

export function analyserShowIntStatus(sortie) {
  const ports = [];
  for (const ligne of sortie.split(/\r?\n/)) {
    const m = REGEX_LIGNE_STATUS.exec(ligne.trimEnd());
    if (!m) continue;
    ports.push({
      port: m[1],
      description: m[2],
      statut: m[3],
      vlan: m[4], // numéro, ou "trunk"
      duplex: m[5],
      vitesse: m[6],
      type: m[7],
    });
  }
  return ports;
}

/**
 * "show interfaces" -> utilisation de chaque port physique (Fa/Gi) :
 * débit entrant/sortant sur 5 minutes, charge, erreurs, compteurs.
 * Le pourcentage d'utilisation est calculé avec la bande passante (BW).
 */
export function analyserShowInterfaces(sortie) {
  const ports = [];
  // Chaque bloc commence par "FastEthernet0/1 is up, line protocol is up ..."
  const blocs = sortie.split(/\r?\n(?=\S+ is (?:up|down|administratively down),)/);
  for (const bloc of blocs) {
    const entete = /^(FastEthernet|GigabitEthernet)(0\/\d+) is ([^,]+), line protocol is (\S+)/m.exec(bloc);
    if (!entete) continue; // Vlan99, etc. : pas des ports physiques
    const nombre = (regex) => {
      const m = regex.exec(bloc);
      return m ? Number(m[1]) : null;
    };
    const bandePassanteKbps = nombre(/BW (\d+) Kbit/);
    const entreeBps = nombre(/input rate (\d+) bits\/sec/);
    const sortieBps = nombre(/output rate (\d+) bits\/sec/);
    // % d'utilisation = débit / bande passante, arrondi à 2 décimales.
    // (bps * 10 / Kbps) donne directement le pourcentage x 100, sans erreur d'arrondi.
    const pourcentage = (bps) =>
      bps === null || !bandePassanteKbps ? null : Math.round((bps * 10) / bandePassanteKbps) / 100;

    ports.push({
      port: `${entete[1] === 'FastEthernet' ? 'Fa' : 'Gi'}${entete[2]}`,
      statut: entete[3],
      protocole: entete[4],
      duplexVitesse: chercher(bloc, /^\s*((?:Full|Half|Auto)-duplex, [^,]+)/m),
      bandePassanteKbps,
      debitEntreeBps: entreeBps,
      debitSortieBps: sortieBps,
      utilisationEntreePct: pourcentage(entreeBps),
      utilisationSortiePct: pourcentage(sortieBps),
      chargeRx: chercher(bloc, /rxload (\d+\/255)/), // charge vue par IOS, sur 255
      chargeTx: chercher(bloc, /txload (\d+\/255)/),
      paquetsEntree: nombre(/(\d+) packets input/),
      octetsEntree: nombre(/packets input, (\d+) bytes/),
      paquetsSortie: nombre(/(\d+) packets output/),
      octetsSortie: nombre(/packets output, (\d+) bytes/),
      erreursEntree: nombre(/(\d+) input errors/),
      erreursCrc: nombre(/(\d+) CRC/),
      erreursSortie: nombre(/(\d+) output errors/),
      collisions: nombre(/(\d+) collisions/),
      derniereRaz: chercher(bloc, /Last clearing of "show interface" counters (.+)$/m),
    });
  }
  return ports;
}

/**
 * "show interfaces counters" : octets reçus et envoyés par port, depuis la
 * dernière remise à zéro. Deux tableaux (In... puis Out...) :
 *   Port            InOctets    InUcastPkts    InMcastPkts    InBcastPkts
 *   Fa0/1          389451209        1236519           8120          10234
 *   ...
 *   Port           OutOctets   OutUcastPkts   OutMcastPkts   OutBcastPkts
 * @returns {Map<string, { entree: number, sortie: number }>}  port court -> octets
 */
export function analyserShowIntCounters(sortie) {
  const ports = new Map();
  let sens = null;
  for (const ligne of sortie.split('\n')) {
    if (/^Port\s+InOctets/.test(ligne)) sens = 'entree';
    else if (/^Port\s+OutOctets/.test(ligne)) sens = 'sortie';
    else if (/^Port\s/.test(ligne)) sens = null; // autre tableau (erreurs...) : ignoré
    else {
      const m = /^([A-Z][a-z]\d+(?:\/\d+){1,2})\s+(\d+)/.exec(ligne);
      if (m && sens) {
        const port = ports.get(m[1]) ?? { entree: null, sortie: null };
        port[sens] = Number(m[2]);
        ports.set(m[1], port);
      }
    }
  }
  return ports;
}

// ------------------------------------------------------------------------
// Ponts et boucles : spanning-tree, ports coupés (err-disabled), table MAC
// ------------------------------------------------------------------------

/** "FastEthernet0/7" -> "Fa0/7" (les noms courts servent de clé partout). */
export function nomCourt(nom) {
  return String(nom)
    .replace(/^TenGigabitEthernet/i, 'Te')
    .replace(/^GigabitEthernet/i, 'Gi')
    .replace(/^FastEthernet/i, 'Fa');
}

/** "00:02:10" -> 130 secondes ; "1d02h" ou "2w1d" -> valeur approchée. */
function dureeEnSecondes(texte) {
  if (!texte) return null;
  const hms = /^(\d+):(\d+):(\d+)$/.exec(texte);
  if (hms) return Number(hms[1]) * 3600 + Number(hms[2]) * 60 + Number(hms[3]);
  let total = 0;
  for (const [, n, unite] of texte.matchAll(/(\d+)([wdhm])/g)) {
    total += Number(n) * { w: 604800, d: 86400, h: 3600, m: 60 }[unite];
  }
  return total || null;
}

/**
 * "show spanning-tree detail" -> un résumé par VLAN et une entrée par (port, VLAN).
 *
 *  VLAN0001 is executing the ieee compatible Spanning Tree protocol
 *   Bridge Identifier has priority 32768, sysid 1, address 0011.2233.4400
 *   Current root has priority 4097, address 00aa.bb01.0700
 *   Root port is 7 (FastEthernet0/7), cost of root path is 19
 *   Number of topology changes 3 last change occurred 00:02:10 ago
 *           from FastEthernet0/7
 *
 *  Port 7 (FastEthernet0/7) of VLAN0001 is root forwarding
 *    Designated bridge has priority 4097, address 00aa.bb01.0700
 *    BPDU: sent 12, received 3456
 *
 * Un port bloqué par Root Guard s'affiche "is broken  (Root Inconsistent)".
 */
export function analyserSpanningTreeDetail(sortie) {
  const vlans = [];
  const ports = [];
  let vlan = null;
  let port = null;
  let attenteDepuis = false;
  for (const ligne of sortie.split(/\r?\n/)) {
    let m;
    if ((m = /^\s*VLAN0*(\d+) is executing the (\S+) compatible Spanning Tree protocol/.exec(ligne))) {
      vlan = {
        vlan: Number(m[1]),
        protocole: m[2], // ieee (PVST+) ou rstp (Rapid PVST+)
        pont: null,
        racine: { estRacine: false, priorite: null, adresse: null, portRacine: null },
        changements: { nombre: null, ilYaSecondes: null, depuisPort: null },
      };
      vlans.push(vlan);
      port = null;
      continue;
    }
    if ((m = /^\s*Port \d+ \((\S+)\) of VLAN0*(\d+) is (.+?)\s*$/.exec(ligne))) {
      const texte = m[3];
      const casse = /broken|inconsistent/i.test(texte);
      const [role, etatStp] = texte.split(/\s+/);
      port = {
        port: nomCourt(m[1]),
        vlan: Number(m[2]),
        role: casse ? 'casse' : role, // designated, root, alternate, backup, casse
        etat: casse ? 'bloque' : (etatStp ?? null), // forwarding, blocking, listening, learning
        raison: /\(([^)]+)\)/.exec(texte)?.[1] ?? null, // ex. "Root Inconsistent"
        bpduEnvoyes: null,
        bpduRecus: null,
        pontDesigne: null,
        portfast: false,
        bpduguard: false,
        rootguard: false,
      };
      ports.push(port);
      continue;
    }
    if (port) {
      if ((m = /BPDU: sent (\d+), received (\d+)/.exec(ligne))) {
        port.bpduEnvoyes = Number(m[1]);
        port.bpduRecus = Number(m[2]);
      } else if ((m = /Designated bridge has priority (\d+), address (\S+)/.exec(ligne))) {
        port.pontDesigne = { priorite: Number(m[1]), adresse: m[2] };
      } else if (/portfast mode|edge port/i.test(ligne)) {
        port.portfast = true;
      } else if (/Bpdu guard is enabled/i.test(ligne)) {
        port.bpduguard = true;
      } else if (/Root guard is enabled/i.test(ligne)) {
        port.rootguard = true;
      }
      continue;
    }
    if (!vlan) continue;
    if ((m = /Bridge Identifier has priority (\d+), sysid (\d+), address (\S+)/.exec(ligne))) {
      vlan.pont = { priorite: Number(m[1]) + Number(m[2]), adresse: m[3] };
    } else if (/We are the root of the spanning tree/.test(ligne)) {
      vlan.racine = { estRacine: true, priorite: vlan.pont?.priorite ?? null, adresse: vlan.pont?.adresse ?? null, portRacine: null };
    } else if ((m = /Current root has priority (\d+), address (\S+)/.exec(ligne))) {
      vlan.racine.priorite = Number(m[1]);
      vlan.racine.adresse = m[2];
    } else if ((m = /Root port is \d+ \((\S+)\)/.exec(ligne))) {
      vlan.racine.portRacine = nomCourt(m[1]);
    } else if ((m = /Number of topology changes (\d+)(?: last change occurred (\S+) ago)?/.exec(ligne))) {
      vlan.changements.nombre = Number(m[1]);
      vlan.changements.ilYaSecondes = dureeEnSecondes(m[2]);
      attenteDepuis = true;
      continue;
    } else if (attenteDepuis && (m = /^\s*from (\S+)/.exec(ligne))) {
      vlan.changements.depuisPort = nomCourt(m[1]);
    }
    attenteDepuis = false;
  }
  return { vlans, ports };
}

/**
 * "show interfaces status err-disabled" -> port -> raison.
 *   Port      Name               Status       Reason               Err-disabled Vlans
 *   Fa0/7                        err-disabled bpduguard
 * @returns {Map<string, string>}
 */
export function analyserErrDisabled(sortie) {
  const ports = new Map();
  for (const ligne of sortie.split(/\r?\n/)) {
    const m = /^((?:Fa|Gi|Te)\d+(?:\/\d+){1,2})\s.*?\berr-disabled\s+(\S+)/.exec(ligne);
    if (m) ports.set(m[1], m[2]);
  }
  return ports;
}

/**
 * "show mac address-table dynamic" -> port -> adresses MAC apprises.
 *   Vlan    Mac Address       Type        Ports
 *     10    0050.7966.6800    DYNAMIC     Fa0/1
 * @returns {Map<string, { vlan: number, mac: string }[]>}
 */
export function analyserTableMac(sortie) {
  const ports = new Map();
  for (const ligne of sortie.split(/\r?\n/)) {
    const m = /^\s*(\d+)\s+([0-9a-f]{4}\.[0-9a-f]{4}\.[0-9a-f]{4})\s+\S+\s+((?:Fa|Gi|Te)\d+(?:\/\d+){1,2})\s*$/i.exec(ligne);
    if (!m) continue;
    const liste = ports.get(m[3]) ?? [];
    liste.push({ vlan: Number(m[1]), mac: m[2].toLowerCase() });
    ports.set(m[3], liste);
  }
  return ports;
}
