// Couleur de câble de chaque VLAN.
// Dans une baie, la couleur du cordon dit souvent à quel réseau il appartient :
// on reprend cette habitude. Les couleurs sont celles des cordons RJ45 du commerce.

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

/** VLAN 1 (par défaut) = cordon gris, VLAN 99 (management) = rouge, les autres selon le numéro. */
export function couleurVlan(id) {
  const n = Number(id);
  if (n === 1 || Number.isNaN(n)) return { nom: 'gris', hex: '#8d9298' };
  if (n === 99) return { nom: 'rouge', hex: '#d23b32' };
  return CORDONS[n % CORDONS.length];
}

/** Couleur du texte lisible sur ce cordon (noir sur les couleurs claires). */
export function texteSur(hex) {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
  return 0.299 * r + 0.587 * g + 0.114 * b > 150 ? '#111' : '#fff';
}
