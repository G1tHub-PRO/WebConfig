// Couleur de câble de chaque VLAN.
// Dans une baie, la couleur du cordon dit souvent à quel réseau il appartient :
// on reprend cette habitude. Par défaut : couleurs des cordons RJ45 du commerce.
// Chaque VLAN peut recevoir sa propre couleur (roue des couleurs) : elle est
// enregistrée sur le serveur web, donc la même pour toute l'équipe.

const CORDONS = [
  { nom: 'bleu', hex: '#2c6fd1' },
  { nom: 'jaune', hex: '#f0c419' },
  { nom: 'vert', hex: '#2e9e52' },
  { nom: 'orange', hex: '#e8772e' },
  { nom: 'violet', hex: '#8550c4' },
  { nom: 'rose', hex: '#e2588f' },
  { nom: 'blanc', hex: '#e4e4dc' },
  { nom: 'cyan', hex: '#24b3b8' },
  { nom: 'noir', hex: '#3a3c40' },
];

/** Couleurs choisies par l'équipe : { "10": "#ff8800", ... } */
let personnalisees = {};

/** Couleur par défaut : VLAN 1 gris, VLAN 99 (management) rouge, les autres selon le numéro. */
export function couleurParDefaut(id) {
  const n = Number(id);
  if (n === 1 || Number.isNaN(n)) return { nom: 'gris', hex: '#8d9298' };
  if (n === 99) return { nom: 'rouge', hex: '#d23b32' };
  return CORDONS[n % CORDONS.length];
}

export function couleurVlan(id) {
  const perso = personnalisees[String(Number(id))];
  return perso ? { nom: perso, hex: perso, perso: true } : couleurParDefaut(id);
}

/** Couleur du texte lisible sur ce cordon (noir sur les couleurs claires). */
export function texteSur(hex) {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
  return 0.299 * r + 0.587 * g + 0.114 * b > 150 ? '#111' : '#fff';
}

/** Lit les couleurs enregistrées sur le serveur web. */
export async function chargerCouleurs() {
  try {
    const reponse = await fetch('preferences/couleurs-vlan');
    if (reponse.ok) personnalisees = await reponse.json();
  } catch {
    // pas grave : on garde les couleurs par défaut
  }
}

/**
 * Enregistre la couleur d'un VLAN (hex = null : revenir à la couleur par défaut).
 * @returns {Promise<void>}
 */
export async function enregistrerCouleur(id, hex) {
  const reponse = await fetch('preferences/couleurs-vlan', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ [String(id)]: hex }),
  });
  const json = await reponse.json().catch(() => ({}));
  if (!reponse.ok) throw new Error(json.erreur ?? `Erreur ${reponse.status}`);
  personnalisees = json;
}
