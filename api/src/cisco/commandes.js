// Construction des commandes IOS envoyées aux switchs.
// Les fonctions reçoivent des données DÉJÀ validées (voir src/validation.js).
// Chaque fonction renvoie une liste de lignes, envoyées une par une.

/** Commandes pour "Voir les infos". */
export function commandesInfos() {
  return ['show version', 'show ip interface brief', 'show vlan brief'];
}

/** Commande pour "Voir la configuration". */
export function commandesConfig() {
  return ['show running-config'];
}

/**
 * Commandes pour "Voir les ports" (vitesse, duplex, utilisation).
 * @param {{ complet: string } | undefined} port  un seul port, ou tous si absent
 */
export function commandesPorts(port) {
  if (port) {
    return [`show interfaces ${port.complet} status`, `show interfaces ${port.complet}`];
  }
  return ['show interfaces status', 'show interfaces'];
}

/** Sauvegarde de la configuration (running-config -> startup-config). */
export function commandesSauvegarde() {
  return ['write memory'];
}

/**
 * Créer un VLAN.
 * @param {{ id: number, nom: string }} vlan
 */
export function commandesCreationVlan({ id, nom }) {
  return ['configure terminal', `vlan ${id}`, `name ${nom}`, 'end'];
}

/**
 * Configurer une interface.
 * @param {object} reglages  résultat de validerConfigInterface()
 */
export function commandesConfigInterface(reglages) {
  const lignes = ['configure terminal', `interface ${reglages.interface.complet}`];

  if (reglages.description !== undefined) {
    // Description vide = on l'efface
    lignes.push(reglages.description === '' ? 'no description' : `description ${reglages.description}`);
  }

  if (reglages.mode === 'access') {
    lignes.push('switchport mode access');
    // VLAN 1 : on retire le port de son VLAN, il revient dans le VLAN par défaut
    if (reglages.vlan === 1) lignes.push('no switchport access vlan');
    else if (reglages.vlan !== undefined) lignes.push(`switchport access vlan ${reglages.vlan}`);
  }

  if (reglages.mode === 'trunk') {
    // Le 2960 Plus ne connaît que 802.1Q : pas besoin de "switchport trunk encapsulation"
    lignes.push('switchport mode trunk');
    if (reglages.vlansAutorises !== undefined) {
      lignes.push(`switchport trunk allowed vlan ${reglages.vlansAutorises.join(',')}`);
    }
    if (reglages.vlanNatif !== undefined) {
      lignes.push(`switchport trunk native vlan ${reglages.vlanNatif}`);
    }
  }

  if (reglages.active === true) lignes.push('no shutdown');
  if (reglages.active === false) lignes.push('shutdown');

  lignes.push('end');
  return lignes;
}
