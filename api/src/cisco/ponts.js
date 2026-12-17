// Détecter et contrer les boucles (deux câbles qui mènent au même endroit).
//
// Un switch branché sur un port n'est PAS une alerte : la baie en compte
// plusieurs. On signale seulement :
//   - deux ports (ou plus) qui reçoivent les BPDU du MÊME switch voisin :
//     deux câbles vers lui, donc une boucle (le spanning-tree en bloque un) ;
//   - un port en rôle "backup" : il reçoit les BPDU de ce switch lui-même,
//     deux de ses ports sont reliés entre eux (ou au même hub) ;
//   - un port en rôle "alternate" ou "backup" : le spanning-tree le bloque
//     parce qu'il forme une boucle ;
//   - un port coupé par le switch à cause d'une boucle (err-disabled
//     "loopback" ou "storm-control").
// Pour contrer : couper le câble en trop (shutdown) ou réactiver un port coupé.

// Raisons err-disabled qui viennent d'une boucle
const COUPES_BOUCLE = {
  loopback: 'coupé par le switch : le port reçoit ses propres trames (câble en boucle)',
  'storm-control': 'coupé par storm-control : tempête de broadcast (boucle probable)',
};

/** Tri Fa0/2 < Fa0/10 < Gi0/1. */
function parNumero(a, b) {
  return a.slice(0, 2).localeCompare(b.slice(0, 2)) || Number(a.split('/').at(-1)) - Number(b.split('/').at(-1));
}

/**
 * @param {object} p
 * @param {object[]} p.statuts      analyserShowIntStatus()
 * @param {object}   p.stp          analyserSpanningTreeDetail()
 * @param {Map}      p.errDisabled  analyserErrDisabled()
 * @param {string[]} p.interfacesProtegees
 */
export function diagnostiquerBoucles({ statuts, stp, errDisabled, interfacesProtegees }) {
  const monAdresse = stp.vlans.find((v) => v.pont)?.pont.adresse ?? null;
  const alertes = [];
  if (stp.vlans.length === 0) {
    alertes.push('Aucune instance spanning-tree : une boucle ne serait pas bloquée et ferait tomber le réseau.');
  }

  // Ce que le spanning-tree dit de chaque port, tous VLAN confondus
  const infos = new Map();
  for (const i of stp.ports) {
    const info = infos.get(i.port) ?? { roles: new Set(), bpduRecus: 0, voisins: new Map() };
    info.roles.add(i.role);
    info.bpduRecus += i.bpduRecus ?? 0;
    // Pont désigné = le voisin quand c'est lui qui envoie les BPDU sur ce câble.
    // (Quand c'est ce switch, on ne voit pas le voisin : le spanning-tree bloque alors de son côté.)
    if (i.bpduRecus > 0 && i.pontDesigne && i.pontDesigne.adresse !== monAdresse) {
      info.voisins.set(i.pontDesigne.adresse, i.pontDesigne.priorite);
    }
    infos.set(i.port, info);
  }
  const bloque = (port) => ['alternate', 'backup'].some((r) => infos.get(port)?.roles.has(r));

  const boucles = [];
  /** Le port à couper : celui que le spanning-tree bloque déjà, sinon le dernier ; jamais un port protégé. */
  function choisirACouper(ports) {
    const possibles = ports.filter((p) => !interfacesProtegees.includes(p));
    return possibles.find(bloque) ?? possibles.at(-1) ?? null;
  }
  function ajouter(type, ports, message, voisin = null) {
    ports.sort(parNumero);
    if (boucles.some((b) => b.ports.join() === ports.join())) return;
    boucles.push({ type, ports, voisin, message, aCouper: choisirACouper(ports), aReactiver: null });
  }

  // 1. Deux câbles (ou plus) vers le même switch voisin
  const parVoisin = new Map();
  for (const [port, info] of infos) {
    for (const [adresse, priorite] of info.voisins) {
      const g = parVoisin.get(adresse) ?? { priorite, ports: [] };
      g.ports.push(port);
      parVoisin.set(adresse, g);
    }
  }
  for (const [adresse, { priorite, ports }] of parVoisin) {
    if (ports.length < 2) continue;
    ajouter('double-lien', ports, `${ports.length} câbles vers le même switch (${adresse}) : ils forment une boucle.`, { adresse, priorite });
  }

  // 2. Deux ports de ce switch reliés entre eux : le port "backup" reçoit ses propres BPDU
  const versMoi = [...infos].filter(([, i]) => i.roles.has('backup')).map(([p]) => p);
  if (versMoi.length) {
    ajouter('meme-switch', versMoi, 'Le switch reçoit ses propres BPDU : ce port est relié à un autre port du même switch (directement ou par un hub).');
  }

  // 3. Port bloqué par le spanning-tree sans voisin repéré (boucle plus loin dans le réseau)
  for (const port of infos.keys()) {
    if (!bloque(port) || boucles.some((b) => b.ports.includes(port))) continue;
    ajouter('bloque-stp', [port], 'Bloqué par le spanning-tree : ce port forme un deuxième chemin vers le même réseau.');
  }

  // 4. Ports déjà coupés par le switch à cause d'une boucle
  for (const [port, raison] of errDisabled) {
    if (!COUPES_BOUCLE[raison]) continue;
    boucles.push({ type: 'coupe', ports: [port], voisin: null, message: `${COUPES_BOUCLE[raison]}.`, aCouper: null, aReactiver: port });
  }

  return {
    alertes,
    stp: { mode: stp.vlans[0]?.protocole ?? null, vlans: stp.vlans.map(({ vlan, racine, pont }) => ({ vlan, racine, pont })) },
    boucles,
    ports: statuts.map((st) => ({
      port: st.port,
      description: st.description,
      statut: st.statut,
      vlan: st.vlan,
      protege: interfacesProtegees.includes(st.port),
      roles: infos.has(st.port) ? [...infos.get(st.port).roles] : [],
      voisins: infos.has(st.port) ? [...infos.get(st.port).voisins.keys()] : [],
      errDisabled: errDisabled.get(st.port) ?? null,
      boucle: boucles.some((b) => b.ports.includes(st.port)),
    })),
  };
}

/** Remettre en service un port coupé (err-disabled) : shutdown puis no shutdown. */
export function commandesReactivation(port) {
  return ['configure terminal', `interface ${port.complet}`, 'shutdown', 'no shutdown', 'end'];
}
