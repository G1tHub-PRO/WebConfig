// Sorties d'exemple d'un Cisco 2960 Plus 24 ports (IOS 15.0, LAN Base k9).
// Utilisées par le simulateur de switch et par les tests des fonctions d'analyse.
// Les numéros de série / MAC sont fictifs.

export function showVersion(nom) {
  return `Cisco IOS Software, C2960 Software (C2960-LANBASEK9-M), Version 15.0(2)SE11, RELEASE SOFTWARE (fc3)
Technical Support: http://www.cisco.com/techsupport
Copyright (c) 1986-2017 by Cisco Systems, Inc.
Compiled Sat 19-Aug-17 09:34 by prod_rel_team

ROM: Bootstrap program is C2960 boot loader
BOOTLDR: C2960 Boot Loader (C2960-HBOOT-M) Version 12.2(53r)SEY3, RELEASE SOFTWARE (fc1)

${nom} uptime is 2 days, 3 hours, 41 minutes
System returned to ROM by power-on
System image file is "flash:/c2960-lanbasek9-mz.150-2.SE11.bin"

cisco WS-C2960+24TC-L (PowerPC405) processor (revision B0) with 65536K bytes of memory.
Processor board ID FOC0000X0AB
Last reset from power-on
1 Virtual Ethernet interface
24 FastEthernet interfaces
2 Gigabit Ethernet interfaces

Base ethernet MAC Address       : 00:11:22:33:44:00
Motherboard assembly number     : 73-14000-04
Model revision number           : B0
Model number                    : WS-C2960+24TC-L
System serial number            : FOC0000X0AB

Switch Ports Model              SW Version            SW Image
------ ----- -----              ----------            ----------
*    1 26    WS-C2960+24TC-L    15.0(2)SE11           C2960-LANBASEK9-M

Configuration register is 0xF`;
}

// État par défaut des ports (sans faux switch) : Fa0/1, Fa0/24 et Gi0/1 reliés
const ETAT_DEFAUT = (court) => (['Fa0/1', 'Fa0/24', 'Gi0/1'].includes(court) ? 'connected' : 'notconnect');

/**
 * @param {string} ipSwitch
 * @param {(court: string) => string} etatDe  connected | notconnect | disabled | err-disabled
 */
export function showIpIntBrief(ipSwitch, etatDe = ETAT_DEFAUT) {
  const statutIp = (court) => {
    const e = etatDe(court);
    return e === 'connected' ? ['up', 'up'] : e === 'disabled' ? ['administratively down', 'down'] : ['down', 'down'];
  };
  const lignes = ['Interface              IP-Address      OK? Method Status                Protocol'];
  lignes.push(`Vlan1                  unassigned      YES NVRAM  administratively down down    `);
  lignes.push(`Vlan99                 ${ipSwitch.padEnd(15)} YES NVRAM  up                    up      `);
  for (let i = 1; i <= 24; i++) {
    const [statut, protocole] = statutIp(`Fa0/${i}`);
    lignes.push(`${`FastEthernet0/${i}`.padEnd(22)} unassigned      YES unset  ${statut.padEnd(21)} ${protocole.padEnd(8)}`);
  }
  for (const gi of ['Gi0/1', 'Gi0/2']) {
    const [statut, protocole] = statutIp(gi);
    lignes.push(`${gi.replace('Gi', 'GigabitEthernet').padEnd(22)} unassigned      YES unset  ${statut.padEnd(21)} ${protocole.padEnd(8)}`);
  }
  return lignes.join('\n');
}

/**
 * @param {Map<number, string>} vlans  id -> nom
 * @param {Map<number, number>} vlanDesPorts  numéro de port Fa -> VLAN
 */
export function showVlanBrief(vlans, vlanDesPorts) {
  const lignes = [
    '',
    'VLAN Name                             Status    Ports',
    '---- -------------------------------- --------- -------------------------------',
  ];
  const tous = new Map([...vlans, [1002, 'fddi-default'], [1003, 'token-ring-default'], [1004, 'fddinet-default'], [1005, 'trnet-default']]);
  for (const [id, nom] of [...tous].sort((a, b) => a[0] - b[0])) {
    const ports = [];
    for (const [port, vlan] of vlanDesPorts) if (vlan === id) ports.push(`Fa0/${port}`);
    if (id === 1) ports.push('Gi0/2');
    const statut = id >= 1002 ? 'act/unsup' : 'active   ';
    // 4 ports par ligne, les suivants sur des lignes de continuation
    const paquets = [];
    for (let i = 0; i < ports.length; i += 4) paquets.push(ports.slice(i, i + 4).join(', '));
    lignes.push(`${String(id).padEnd(4)} ${nom.padEnd(32)} ${statut} ${paquets[0] ?? ''}`.trimEnd());
    for (const suite of paquets.slice(1)) lignes.push(`${' '.repeat(48)}${suite}`);
  }
  return lignes.join('\n');
}

/**
 * @param {Map<number, number>} vlanDesPorts
 * @param {Map<string, string>} descriptions  "Fa0/1" -> description
 */
export function showIntStatus(vlanDesPorts, descriptions, etatDe = ETAT_DEFAUT) {
  const lignes = ['', 'Port      Name               Status       Vlan       Duplex  Speed Type '];
  for (let i = 1; i <= 24; i++) {
    const port = `Fa0/${i}`;
    const statut = etatDe(port);
    const actif = statut === 'connected';
    lignes.push(
      `${port.padEnd(9)} ${(descriptions.get(port) ?? '').slice(0, 18).padEnd(18)} ${statut.padEnd(12)} ${String(vlanDesPorts.get(i) ?? 1).padEnd(10)} ${(actif ? 'a-full' : 'auto').padStart(6)} ${(actif ? 'a-100' : 'auto').padStart(6)} 10/100BaseTX`,
    );
  }
  const gi1 = etatDe('Gi0/1');
  lignes.push(`Gi0/1     ${(descriptions.get('Gi0/1') ?? '').slice(0, 18).padEnd(18)} ${gi1.padEnd(12)} trunk      ${gi1 === 'connected' ? ' a-full a-1000' : '   auto   auto'} 10/100/1000BaseTX`);
  lignes.push(`Gi0/2     ${(descriptions.get('Gi0/2') ?? '').slice(0, 18).padEnd(18)} ${etatDe('Gi0/2').padEnd(12)} 1              auto   auto Not Present`);
  return lignes.join('\n');
}

/** Bloc "show interfaces" pour un port physique. */
export function blocShowInterface(nomComplet, actif, description) {
  const gigabit = nomComplet.startsWith('Gigabit');
  const bw = gigabit ? 1000000 : 100000;
  const entree = actif ? (gigabit ? 2456000 : 815000) : 0;
  const sortieBps = actif ? (gigabit ? 1280000 : 342000) : 0;
  return `${nomComplet} is ${actif ? 'up' : 'down'}, line protocol is ${actif ? 'up (connected)' : 'down (notconnect)'}
  Hardware is ${gigabit ? 'Gigabit Ethernet' : 'Fast Ethernet'}, address is 0011.2233.44${gigabit ? '1a' : '01'} (bia 0011.2233.44${gigabit ? '1a' : '01'})
${description ? `  Description: ${description}\n` : ''}  MTU 1500 bytes, BW ${bw} Kbit/sec, DLY ${gigabit ? 10 : 100} usec,
     reliability 255/255, txload 1/255, rxload ${actif ? 2 : 1}/255
  Encapsulation ARPA, loopback not set
  Keepalive set (10 sec)
  ${actif ? `Full-duplex, ${gigabit ? '1000Mb/s' : '100Mb/s'}` : 'Auto-duplex, Auto-speed'}, media type is ${gigabit ? '10/100/1000BaseTX' : '10/100BaseTX'}
  input flow-control is off, output flow-control is unsupported
  ARP type: ARPA, ARP Timeout 04:00:00
  Last input never, output 00:00:01, output hang never
  Last clearing of "show interface" counters never
  Input queue: 0/75/0/0 (size/max/drops/flushes); Total output drops: 0
  Queueing strategy: fifo
  Output queue: 0/40 (size/max)
  5 minute input rate ${entree} bits/sec, ${Math.round(entree / 4000)} packets/sec
  5 minute output rate ${sortieBps} bits/sec, ${Math.round(sortieBps / 4000)} packets/sec
     ${actif ? 1254873 : 0} packets input, ${actif ? 389451209 : 0} bytes, 0 no buffer
     Received ${actif ? 10234 : 0} broadcasts (${actif ? 8120 : 0} multicasts)
     0 runts, 0 giants, 0 throttles
     ${actif ? 3 : 0} input errors, ${actif ? 2 : 0} CRC, 0 frame, 0 overrun, 0 ignored
     0 watchdog, ${actif ? 8120 : 0} multicast, 0 pause input
     0 input packets with dribble condition detected
     ${actif ? 987654 : 0} packets output, ${actif ? 123456789 : 0} bytes, 0 underruns
     0 output errors, 0 collisions, 1 interface resets
     0 unknown protocol drops
     0 babbles, 0 late collision, 0 deferred
     0 lost carrier, 0 no carrier, 0 pause output
     0 output buffer failures, 0 output buffers swapped out`;
}
