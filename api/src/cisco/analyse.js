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
