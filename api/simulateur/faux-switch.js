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
    if (cmd === 'show ip interface brief') return sorties.showIpIntBrief(this.ip);
    if (cmd === 'show vlan brief') return sorties.showVlanBrief(this.vlans, this.vlanDesPorts);
    if (cmd === 'show running-config') return this.runningConfig();
    if (cmd === 'show interfaces counters') return this.compteurs();
    if (cmd === 'show interfaces status') return sorties.showIntStatus(this.vlanDesPorts, this.descriptions);
    if (cmd === 'show interfaces') return this.tousLesPorts().map((p) => this.blocInterface(p)).join('\n');

    const un = /^show interfaces ((?:FastEthernet|GigabitEthernet)0\/\d+)( status)?$/.exec(cmd);
    if (un && this.tousLesPorts().includes(un[1])) {
      if (!un[2]) return this.blocInterface(un[1]);
      const court = un[1].replace('FastEthernet', 'Fa').replace('GigabitEthernet', 'Gi');
      const lignes = sorties.showIntStatus(this.vlanDesPorts, this.descriptions).split('\n');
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
      const actif = ['Fa0/1', 'Fa0/24', 'Gi0/1'].includes(court) && !this.ports.get(court)?.shutdown;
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
    const actif = ['Fa0/1', 'Fa0/24', 'Gi0/1'].includes(court) && !this.ports.get(court)?.shutdown;
    return sorties.blocShowInterface(nomComplet, actif, this.descriptions.get(court));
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
      if (this.ports.get(court)?.shutdown) lignes.push(' shutdown');
      lignes.push('!');
    }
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
  return (donnees) => {
    tampon += donnees.toString();
    let fin;
    while ((fin = tampon.search(/[\r\n]/)) !== -1) {
      const ligne = tampon.slice(0, fin);
      tampon = tampon.slice(fin + 1).replace(/^\n/, '');
      const { sortie, fermer: aFermer } = sw.executer(ligne);
      ecrire(crlf(`${ligne}\n${sortie ? `${sortie}\n` : ''}`));
      if (aFermer) return fermer();
      ecrire(sw.prompt());
    }
  };
}
