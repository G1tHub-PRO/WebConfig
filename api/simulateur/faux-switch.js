// Faux switch Cisco 2960 Plus : imite la CLI IOS (prompt, modes, quelques
// commandes) pour développer et tester l'API SANS matériel.
// Il garde en mémoire les VLAN créés et la config des ports.
// Ce n'est pas un vrai IOS : seules les commandes utilisées par l'API existent.

import * as sorties from './sorties.js';

const INVALIDE = "                ^\n% Invalid input detected at '^' marker.";

export class FauxSwitch {
  constructor(nom = 'SW1', ip = '172.20.220.11') {
    this.nom = nom;
    this.ip = ip;
    this.mode = 'exec'; // exec | config | config-if | config-vlan
    this.vlans = new Map([[1, 'default'], [99, 'MGMT']]);
    this.vlanDesPorts = new Map(); // numéro de port Fa -> VLAN d'accès
    for (let i = 1; i <= 24; i++) this.vlanDesPorts.set(i, i === 24 ? 99 : 1);
    this.descriptions = new Map([['Fa0/24', 'Vers serveur API WebConfig'], ['Gi0/1', 'Uplink vers autre switch']]);
    this.ports = new Map(); // "Fa0/5" -> { mode, shutdown, ... }
    this.interfaceCourante = null;
    this.vlanCourant = null;
    this.journal = []; // toutes les commandes reçues (utile dans les tests)
    this.passerelle = '172.20.1.1';
    this.debut = Date.now(); // les compteurs d'octets avancent avec le temps
    this.masque = '255.255.0.0';
    this.banniere = null;
    this.adresse = '0011.2233.4400'; // MAC du pont (spanning-tree)
    this.recuperation = { causes: new Set(), intervalle: 300 }; // errdisable recovery
    // Ce qui est branché derrière certains ports, pour la détection des boucles :
    //  - Fa0/7 : un autre switch, normal (pas d'alerte) ;
    //  - Fa0/13 et Fa0/15 : DEUX câbles vers le même switch (priorité 4096, il est
    //    la racine) : boucle, le spanning-tree bloque Fa0/15.
    const voisinDouble = { bpdu: true, priorite: 4096, adresse: 'ac7e.8af9.b800', macs: ['ac7e.8af9.b801'] };
    this.intrus = new Map([
      ['Fa0/7', { bpdu: true, priorite: 32768, adresse: '00ca.e5e1.5213', macs: ['00ca.e5e1.5213', '0050.56c0.0a07'] }],
      ['Fa0/13', voisinDouble],
      ['Fa0/15', voisinDouble],
    ]);
    // Voisin légitime sur l'uplink Gi0/1 (switch de cœur, priorité normale)
    this.voisinUplink = { priorite: 32768, adresse: '0011.2233.5500' };
  }

  /** connected | notconnect | disabled | err-disabled (nom court). */
  etatPort(court) {
    const p = this.ports.get(court);
    if (p?.shutdown) return 'disabled';
    this.verifierIntrus(court);
    if (p?.errDisabled) return 'err-disabled';
    return ['Fa0/1', 'Fa0/24', 'Gi0/1'].includes(court) || this.intrus.has(court) ? 'connected' : 'notconnect';
  }

  /** Un intrus derrière un port protégé fait couper ce port (comme le vrai switch). */
  verifierIntrus(court) {
    const intrus = this.intrus.get(court);
    const p = this.ports.get(court);
    if (!intrus || !p || p.shutdown || p.errDisabled) return;
    if (intrus.bpdu && p.bpduguard) p.errDisabled = 'bpduguard';
    else if (p.portSecurity?.actif && intrus.macs.length > (p.portSecurity.max ?? 1) && (p.portSecurity.violation ?? 'shutdown') === 'shutdown') {
      p.errDisabled = 'psecure-violation';
    }
  }

  prompt() {
    return this.mode === 'exec' ? `${this.nom}#` : `${this.nom}(${this.mode})#`;
  }

  /** Exécute une ligne et renvoie { sortie, fermer }. */
  executer(ligne) {
    const cmd = ligne.trim();
    this.journal.push(cmd);
    if (cmd === '') return { sortie: '' };
    if (cmd === 'end') {
      this.mode = 'exec';
      return { sortie: '' };
    }
    if (cmd === 'exit') {
      if (this.mode === 'exec') return { sortie: '', fermer: true };
      this.mode = this.mode === 'config' ? 'exec' : 'config';
      return { sortie: '' };
    }
    const methode = { exec: this.modeExec, config: this.modeConfig, 'config-if': this.modeInterface, 'config-vlan': this.modeVlan }[this.mode];
    const sortie = methode.call(this, cmd);
    return { sortie: sortie ?? INVALIDE };
  }

  modeExec(cmd) {
    // Quelques abréviations courantes tapées dans la console
    const abreviations = { 'sh run': 'show running-config', 'sh ver': 'show version', 'sh vlan br': 'show vlan brief', 'sh ip int br': 'show ip interface brief', 'sh int status': 'show interfaces status', 'conf t': 'configure terminal' };
    cmd = abreviations[cmd] ?? cmd;
    if (cmd === 'terminal length 0') return '';
    const ping = /^ping (\d+\.\d+\.\d+\.\d+)$/.exec(cmd);
    if (ping) {
      return `Type escape sequence to abort.\nSending 5, 100-byte ICMP Echos to ${ping[1]}, timeout is 2 seconds:\n!!!!!\nSuccess rate is 100 percent (5/5), round-trip min/avg/max = 1/1/4 ms`;
    }
    if (cmd === 'configure terminal') {
      this.mode = 'config';
      return 'Enter configuration commands, one per line.  End with CNTL/Z.';
    }
    if (cmd === 'write memory') return 'Building configuration...\n[OK]';
    if (cmd === 'show version') return sorties.showVersion(this.nom);
    if (cmd === 'show ip interface brief') return sorties.showIpIntBrief(this.ip, (c) => this.etatPort(c));
    if (cmd === 'show vlan brief') return sorties.showVlanBrief(this.vlans, this.vlanDesPorts);
    if (cmd === 'show running-config') return this.runningConfig();
    if (cmd === 'show interfaces counters') return this.compteurs();
    if (cmd === 'show interfaces status') return sorties.showIntStatus(this.vlanDesPorts, this.descriptions, (c) => this.etatPort(c));
    if (cmd === 'show interfaces status err-disabled') return this.errDisabled();
    if (cmd === 'show spanning-tree detail') return this.spanningTreeDetail();
    if (cmd === 'show mac address-table dynamic') return this.tableMac();
    if (cmd === 'show interfaces') return this.tousLesPorts().map((p) => this.blocInterface(p)).join('\n');

    const un = /^show interfaces ((?:FastEthernet|GigabitEthernet)0\/\d+)( status)?$/.exec(cmd);
    if (un && this.tousLesPorts().includes(un[1])) {
      if (!un[2]) return this.blocInterface(un[1]);
      const court = un[1].replace('FastEthernet', 'Fa').replace('GigabitEthernet', 'Gi');
      const lignes = sorties.showIntStatus(this.vlanDesPorts, this.descriptions, (c) => this.etatPort(c)).split('\n');
      return [lignes[0], lignes[1], lignes.find((l) => l.startsWith(`${court} `))].join('\n');
    }
    return undefined;
  }

  modeConfig(cmd) {
    let m;
    if ((m = /^no vlan (\d+)$/.exec(cmd))) {
      this.vlans.delete(Number(m[1]));
      return '';
    }
    if ((m = /^hostname ([A-Za-z][A-Za-z0-9-]*)$/.exec(cmd))) {
      this.nom = m[1];
      return '';
    }
    if ((m = /^ip default-gateway (\S+)$/.exec(cmd))) {
      this.passerelle = m[1];
      return '';
    }
    if ((m = /^banner motd #([^#]*)#$/.exec(cmd))) {
      this.banniere = m[1];
      return '';
    }
    if ((m = /^(no )?errdisable recovery cause (\S+)$/.exec(cmd))) {
      if (m[1]) this.recuperation.causes.delete(m[2]);
      else this.recuperation.causes.add(m[2]);
      return '';
    }
    if ((m = /^errdisable recovery interval (\d+)$/.exec(cmd))) {
      this.recuperation.intervalle = Number(m[1]);
      return '';
    }
    if (cmd === 'no banner motd') {
      this.banniere = null;
      return '';
    }
    if (/^interface Vlan\d+$/i.test(cmd)) {
      this.interfaceCourante = cmd.split(' ')[1];
      this.mode = 'config-if';
      return '';
    }
    m = /^vlan (\d+)$/.exec(cmd);
    if (m) {
      const id = Number(m[1]);
      if (!this.vlans.has(id)) this.vlans.set(id, `VLAN${String(id).padStart(4, '0')}`);
      this.vlanCourant = id;
      this.mode = 'config-vlan';
      return '';
    }
    m = /^interface ((?:FastEthernet|GigabitEthernet)0\/\d+)$/.exec(cmd);
    if (m && this.tousLesPorts().includes(m[1])) {
      this.interfaceCourante = m[1];
      this.mode = 'config-if';
      return '';
    }
    return undefined;
  }

  modeVlan(cmd) {
    const m = /^name (\S{1,32})$/.exec(cmd);
    if (m) {
      this.vlans.set(this.vlanCourant, m[1]);
      return '';
    }
    return undefined;
  }

  modeInterface(cmd) {
    if (/^vlan/i.test(this.interfaceCourante)) {
      const ip = /^ip address (\S+) (\S+)$/.exec(cmd);
      if (!ip) return undefined;
      this.ip = ip[1];
      this.masque = ip[2];
      return '';
    }
    const court = this.interfaceCourante.replace('FastEthernet', 'Fa').replace('GigabitEthernet', 'Gi');
    const etat = this.ports.get(court) ?? {};
    this.ports.set(court, etat);
    let m;
    if ((m = /^description (.+)$/.exec(cmd))) {
      this.descriptions.set(court, m[1]);
      return '';
    }
    if (cmd === 'no description') {
      this.descriptions.delete(court);
      return '';
    }
    if ((m = /^switchport mode (access|trunk)$/.exec(cmd))) {
      etat.mode = m[1];
      return '';
    }
    if ((m = /^switchport access vlan (\d+)$/.exec(cmd))) {
      const id = Number(m[1]);
      if (court.startsWith('Fa')) this.vlanDesPorts.set(Number(court.split('/')[1]), id);
      if (!this.vlans.has(id)) {
        this.vlans.set(id, `VLAN${String(id).padStart(4, '0')}`);
        return `% Access VLAN does not exist. Creating vlan ${id}`;
      }
      return '';
    }
    if (cmd === 'no switchport access vlan') {
      if (court.startsWith('Fa')) this.vlanDesPorts.set(Number(court.split('/')[1]), 1);
      return '';
    }
    if ((m = /^switchport trunk allowed vlan ([\d,]+)$/.exec(cmd))) {
      etat.vlansAutorises = m[1];
      return '';
    }
    if ((m = /^switchport trunk native vlan (\d+)$/.exec(cmd))) {
      etat.vlanNatif = Number(m[1]);
      return '';
    }
    if (cmd === 'shutdown' || cmd === 'no shutdown') {
      etat.shutdown = cmd === 'shutdown';
      if (etat.shutdown) etat.errDisabled = null; // shutdown / no shutdown remet un port err-disabled en service
      return '';
    }
    // Protections contre les ponts et les boucles
    if (cmd === 'spanning-tree portfast') {
      etat.portfast = true;
      return '%Warning: portfast should only be enabled on ports connected to a single\n host. Connecting hubs, concentrators, switches, bridges, etc... to this\n interface  when portfast is enabled, can cause temporary bridging loops.\n Use with CAUTION';
    }
    if ((m = /^(no )?spanning-tree bpduguard enable$/.exec(cmd))) {
      etat.bpduguard = !m[1];
      return '';
    }
    if ((m = /^(no )?spanning-tree guard root$/.exec(cmd))) {
      etat.rootguard = !m[1];
      return '';
    }
    if ((m = /^storm-control broadcast level (\d+(?:\.\d+)?)$/.exec(cmd))) {
      etat.storm = { ...etat.storm, niveau: m[1] };
      return '';
    }
    if (cmd === 'storm-control action shutdown') {
      etat.storm = { ...etat.storm, action: 'shutdown' };
      return '';
    }
    if (cmd === 'no storm-control broadcast level' || cmd === 'no storm-control action shutdown') {
      etat.storm = null;
      return '';
    }
    if ((m = /^switchport port-security maximum (\d+)$/.exec(cmd))) {
      etat.portSecurity = { ...etat.portSecurity, max: Number(m[1]) };
      return '';
    }
    if ((m = /^switchport port-security violation (shutdown|restrict|protect)$/.exec(cmd))) {
      etat.portSecurity = { ...etat.portSecurity, violation: m[1] };
      return '';
    }
    if (cmd === 'switchport port-security') {
      if (etat.mode !== 'access') return 'Command rejected: FastEthernet0/1 is a dynamic port.';
      etat.portSecurity = { ...etat.portSecurity, actif: true };
      return '';
    }
    if (cmd === 'no switchport port-security') {
      etat.portSecurity = null;
      return '';
    }
    return undefined;
  }

  tousLesPorts() {
    const ports = [];
    for (let i = 1; i <= 24; i++) ports.push(`FastEthernet0/${i}`);
    return [...ports, 'GigabitEthernet0/1', 'GigabitEthernet0/2'];
  }

  /**
   * Octets reçus / envoyés depuis le démarrage. Le débit des ports reliés
   * varie doucement (vagues + un peu de hasard) pour voir bouger l'affichage.
   */
  compteurs() {
    const t = (Date.now() - this.debut) / 1000;
    const lignes = { entree: [], sortie: [] };
    for (const nomComplet of this.tousLesPorts()) {
      const court = nomComplet.replace('FastEthernet', 'Fa').replace('GigabitEthernet', 'Gi');
      const actif = this.etatPort(court) === 'connected';
      const base = court.startsWith('Gi') ? 4e6 : 900e3; // bits/s moyens
      // intégrale de base * (1 + 0,6 sin(t/7)) : octets cumulés, plus du bruit
      const octets = (facteur) => actif
        ? Math.floor((base * facteur * (t + 4.2 * (1 - Math.cos(t / 7)))) / 8 + Math.random() * 20000) + 389451209
        : 0;
      lignes.entree.push(`${court.padEnd(14)} ${String(octets(1)).padStart(10)}        1236519           8120          10234 `);
      lignes.sortie.push(`${court.padEnd(14)} ${String(octets(0.4)).padStart(10)}         987654           2048            512 `);
    }
    return [
      'Port            InOctets    InUcastPkts    InMcastPkts    InBcastPkts ',
      ...lignes.entree,
      '',
      'Port           OutOctets   OutUcastPkts   OutMcastPkts   OutBcastPkts ',
      ...lignes.sortie,
    ].join('\n');
  }

  blocInterface(nomComplet) {
    const court = nomComplet.replace('FastEthernet', 'Fa').replace('GigabitEthernet', 'Gi');
    const actif = this.etatPort(court) === 'connected';
    return sorties.blocShowInterface(nomComplet, actif, this.descriptions.get(court));
  }

  errDisabled() {
    const lignes = ['', 'Port      Name               Status       Reason               Err-disabled Vlans'];
    for (const nomComplet of this.tousLesPorts()) {
      const court = nomComplet.replace('FastEthernet', 'Fa').replace('GigabitEthernet', 'Gi');
      if (this.etatPort(court) !== 'err-disabled') continue;
      lignes.push(`${court.padEnd(9)} ${(this.descriptions.get(court) ?? '').slice(0, 18).padEnd(18)} err-disabled ${this.ports.get(court).errDisabled}`);
    }
    return lignes.join('\n');
  }

  tableMac() {
    const lignes = ['          Mac Address Table', '-------------------------------------------', '', 'Vlan    Mac Address       Type        Ports', '----    -----------       --------    -----'];
    const vlanDe = (court) => (court.startsWith('Fa') ? this.vlanDesPorts.get(Number(court.split('/')[1])) : 1);
    const entrees = [];
    const fixes = { 'Fa0/1': ['0050.7966.6801'], 'Fa0/24': ['0050.56aa.0024'], 'Gi0/1': ['0011.2233.5500', '0011.2233.5501', '5254.0012.3456'] };
    for (const [court, macs] of [...Object.entries(fixes), ...[...this.intrus].map(([c, i]) => [c, i.macs])]) {
      if (this.etatPort(court) !== 'connected') continue;
      for (const mac of macs) entrees.push(`${String(vlanDe(court)).padStart(4)}    ${mac}    DYNAMIC     ${court}`);
    }
    lignes.push(...entrees, `Total Mac Addresses for this criterion: ${entrees.length}`);
    return lignes.join('\n');
  }

  /**
   * Spanning-tree (PVST+) : une instance par VLAN. La racine est le pont de plus
   * petite priorité (puis plus petite MAC) parmi ce switch, le voisin de l'uplink
   * et les intrus qui envoient des BPDU, sauf ceux bloqués par Root Guard.
   */
  spanningTreeDetail() {
    const blocs = [];
    const vlanDe = (court) => (court.startsWith('Fa') ? this.vlanDesPorts.get(Number(court.split('/')[1])) : 1);
    const comparer = (a, b) => a.priorite - b.priorite || a.adresse.localeCompare(b.adresse);
    const secondes = Math.floor((Date.now() - this.debut) / 1000);
    const hms = (s) => [Math.floor(s / 3600), Math.floor(s / 60) % 60, s % 60].map((n) => String(n).padStart(2, '0')).join(':');
    for (const id of [...this.vlans.keys()].sort((a, b) => a - b)) {
      const moi = { priorite: 32768 + id, adresse: this.adresse };
      // Ports actifs de ce VLAN (Gi0/1 est un trunk : il porte tous les VLAN)
      const ports = this.tousLesPorts()
        .map((n) => n.replace('FastEthernet', 'Fa').replace('GigabitEthernet', 'Gi'))
        .filter((c) => this.etatPort(c) === 'connected' && (c === 'Gi0/1' || vlanDe(c) === id));
      const voisins = []; // { port, priorite, adresse }
      if (ports.includes('Gi0/1')) voisins.push({ port: 'Gi0/1', priorite: this.voisinUplink.priorite + id, adresse: this.voisinUplink.adresse });
      for (const [court, intrus] of this.intrus) {
        if (intrus.bpdu && ports.includes(court)) voisins.push({ port: court, priorite: intrus.priorite + id, adresse: intrus.adresse });
      }
      const candidats = voisins.filter((v) => !this.ports.get(v.port)?.rootguard);
      const racine = [moi, ...candidats].sort(comparer)[0];
      const portRacine = racine === moi ? null : racine.port;
      const versIntrus = voisins.find((v) => v.port !== 'Gi0/1')?.port;

      const entete = [
        ` VLAN${String(id).padStart(4, '0')} is executing the ieee compatible Spanning Tree protocol`,
        `  Bridge Identifier has priority 32768, sysid ${id}, address ${this.adresse}`,
        '  Configured hello time 2, max age 20, forward delay 15, transmit hold-count 6',
        racine === moi
          ? '  We are the root of the spanning tree'
          : `  Current root has priority ${racine.priorite}, address ${racine.adresse}\n  Root port is ${portRacine.split('/')[1]} (${this.complet(portRacine)}), cost of root path is 19`,
        '  Topology change flag not set, detected flag not set',
        `  Number of topology changes ${versIntrus ? 3 : 1} last change occurred ${hms(versIntrus ? secondes + 130 : secondes + 7200)} ago`,
        `          from ${this.complet(versIntrus ?? 'Gi0/1')}`,
        '  Times:  hold 1, topology change 35, notification 2',
        '          hello 2, max age 20, forward delay 15',
        '  Timers: hello 0, topology change 0, notification 0, aging 300',
      ];
      blocs.push(entete.join('\n'));
      for (const court of ports) {
        const p = this.ports.get(court) ?? {};
        const voisin = voisins.find((v) => v.port === court);
        const casse = voisin && p.rootguard && comparer(voisin, moi) < 0;
        const meilleur = voisin && comparer(voisin, moi) < 0;
        const role = casse ? 'broken  (Root Inconsistent)'
          : court === portRacine ? 'root forwarding'
            : meilleur && voisin.adresse === racine.adresse ? 'alternate blocking' // 2e câble vers la racine : boucle bloquée
              : 'designated forwarding';
        const designe = court === portRacine || (voisin && comparer(voisin, moi) < 0) ? voisin : moi;
        const recus = voisin ? 1800 + secondes : 0;
        const lignes = [
          '',
          ` Port ${court.split('/')[1]} (${this.complet(court)}) of VLAN${String(id).padStart(4, '0')} is ${role}`,
          `   Port path cost 19, Port priority 128, Port Identifier 128.${court.split('/')[1]}.`,
          `   Designated root has priority ${racine.priorite}, address ${racine.adresse}`,
          `   Designated bridge has priority ${designe.priorite}, address ${designe.adresse}`,
          `   Designated port id is 128.${court.split('/')[1]}, designated path cost ${racine === moi ? 0 : 19}`,
          '   Timers: message age 0, forward delay 0, hold 0',
          '   Number of transitions to forwarding state: 1',
        ];
        if (p.portfast) lignes.push('   The port is in the portfast mode');
        lignes.push('   Link type is point-to-point by default');
        if (p.bpduguard) lignes.push('   Bpdu guard is enabled');
        if (p.rootguard) lignes.push('   Root guard is enabled on the port');
        lignes.push(`   BPDU: sent ${court === portRacine ? 4 : 2400 + secondes}, received ${recus}`);
        blocs.push(lignes.join('\n'));
      }
      blocs.push('');
    }
    return blocs.join('\n');
  }

  complet(court) {
    return court.replace(/^Fa/, 'FastEthernet').replace(/^Gi/, 'GigabitEthernet');
  }

  runningConfig() {
    const lignes = ['Building configuration...', '', 'Current configuration : 2048 bytes', '!', 'version 15.0', `hostname ${this.nom}`, '!'];
    for (const [id, nom] of this.vlans) if (id !== 1) lignes.push(`vlan ${id}`, ` name ${nom}`, '!');
    for (const nomComplet of this.tousLesPorts()) {
      const court = nomComplet.replace('FastEthernet', 'Fa').replace('GigabitEthernet', 'Gi');
      lignes.push(`interface ${nomComplet}`);
      if (this.descriptions.has(court)) lignes.push(` description ${this.descriptions.get(court)}`);
      const vlan = court.startsWith('Fa') ? this.vlanDesPorts.get(Number(court.split('/')[1])) : 1;
      if (vlan !== 1) lignes.push(` switchport access vlan ${vlan}`);
      const p = this.ports.get(court) ?? {};
      if (court === 'Gi0/1') lignes.push(' switchport mode trunk');
      else if (p.mode) lignes.push(` switchport mode ${p.mode}`);
      if (p.portSecurity?.max && p.portSecurity.max !== 1) lignes.push(` switchport port-security maximum ${p.portSecurity.max}`);
      if (p.portSecurity?.violation && p.portSecurity.violation !== 'shutdown') lignes.push(` switchport port-security violation ${p.portSecurity.violation}`);
      if (p.portSecurity?.actif) lignes.push(' switchport port-security');
      if (p.storm?.niveau) lignes.push(` storm-control broadcast level ${p.storm.niveau}`);
      if (p.storm?.action) lignes.push(` storm-control action ${p.storm.action}`);
      if (p.shutdown) lignes.push(' shutdown');
      if (p.portfast) lignes.push(' spanning-tree portfast');
      if (p.bpduguard) lignes.push(' spanning-tree bpduguard enable');
      if (p.rootguard) lignes.push(' spanning-tree guard root');
      lignes.push('!');
    }
    for (const cause of this.recuperation.causes) lignes.push(`errdisable recovery cause ${cause}`);
    if (this.recuperation.causes.size) lignes.push(`errdisable recovery interval ${this.recuperation.intervalle}`, '!');
    lignes.push('spanning-tree mode pvst', 'spanning-tree extend system-id', '!');
    lignes.push('interface Vlan99', ` ip address ${this.ip} ${this.masque}`, '!', `ip default-gateway ${this.passerelle}`, '!');
    if (this.banniere !== null) lignes.push(`banner motd ^C${this.banniere}^C`);
    lignes.push('end');
    return lignes.join('\n');
  }
}

/**
 * Relie un FauxSwitch à un canal de type terminal : gère l'écho des
 * caractères tapés, les fins de ligne "\r\n" et l'affichage du prompt,
 * comme le ferait un vrai switch.
 * @param {FauxSwitch} sw
 * @param {(texte: string) => void} ecrire  envoie du texte au client
 * @param {() => void} fermer               ferme la session
 * @returns {(donnees: Buffer|string) => void}  à appeler avec ce que le client envoie
 */
export function brancherTerminal(sw, ecrire, fermer) {
  const crlf = (t) => t.replace(/\r?\n/g, '\r\n');
  ecrire(crlf(`\nAcces reserve - switch gere par WebConfig (SIMULATEUR)\n\n${sw.prompt()}`));
  let tampon = '';
  // Chaque session SSH a son propre mode (exec, config...) : la session des débits
  // en temps réel ne doit pas sortir une autre session du mode configuration.
  const session = { mode: 'exec', interfaceCourante: null, vlanCourant: null };
  const executer = (ligne) => {
    Object.assign(sw, session);
    const resultat = sw.executer(ligne);
    for (const cle of Object.keys(session)) session[cle] = sw[cle];
    return resultat;
  };
  return (donnees) => {
    tampon += donnees.toString();
    let fin;
    while ((fin = tampon.search(/[\r\n]/)) !== -1) {
      const ligne = tampon.slice(0, fin);
      tampon = tampon.slice(fin + 1).replace(/^\n/, '');
      const { sortie, fermer: aFermer } = executer(ligne);
      ecrire(crlf(`${ligne}\n${sortie ? `${sortie}\n` : ''}`));
      if (aFermer) return fermer();
      Object.assign(sw, session);
      ecrire(sw.prompt());
    }
  };
}
