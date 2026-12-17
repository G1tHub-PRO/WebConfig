// Roue des couleurs pour choisir la couleur de cordon d'un VLAN.
// - la roue donne la teinte (angle) et la saturation (distance au centre) ;
// - le curseur "Luminosité" assombrit la couleur ;
// - le champ hexadécimal (#RRGGBB) se met à jour, et on peut aussi y taper un code.

import { el } from './dom.js';
import { texteSur } from './couleurs.js';

const TAILLE = 220; // diamètre de la roue en pixels

/** HSV (h 0-360, s et v 0-1) -> "#rrggbb" */
export function hsvVersHex(h, s, v) {
  const f = (n) => {
    const k = (n + h / 60) % 6;
    return v - v * s * Math.max(0, Math.min(k, 4 - k, 1));
  };
  return `#${[f(5), f(3), f(1)].map((x) => Math.round(x * 255).toString(16).padStart(2, '0')).join('')}`;
}

/** "#rrggbb" -> { h, s, v } */
export function hexVersHsv(hex) {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
  const max = Math.max(r, g, b);
  const d = max - Math.min(r, g, b);
  let h = 0;
  if (d) {
    if (max === r) h = ((g - b) / d) % 6;
    else if (max === g) h = (b - r) / d + 2;
    else h = (r - g) / d + 4;
    h = (h * 60 + 360) % 360;
  }
  return { h, s: max ? d / max : 0, v: max };
}

/** Dessine la roue (teinte en angle, saturation du centre vers le bord) à la luminosité v. */
function dessinerRoue(canvas, v) {
  const ctx = canvas.getContext('2d');
  const image = ctx.createImageData(TAILLE, TAILLE);
  const rayon = TAILLE / 2;
  for (let y = 0; y < TAILLE; y++) {
    for (let x = 0; x < TAILLE; x++) {
      const dx = x - rayon;
      const dy = y - rayon;
      const d = Math.hypot(dx, dy);
      const i = (y * TAILLE + x) * 4;
      if (d > rayon) continue; // transparent hors du disque
      const hex = hsvVersHex(((Math.atan2(dy, dx) * 180) / Math.PI + 360) % 360, d / rayon, v);
      image.data[i] = parseInt(hex.slice(1, 3), 16);
      image.data[i + 1] = parseInt(hex.slice(3, 5), 16);
      image.data[i + 2] = parseInt(hex.slice(5, 7), 16);
      image.data[i + 3] = 255;
    }
  }
  ctx.putImageData(image, 0, 0);
}

/**
 * Ouvre la boîte de choix de couleur.
 * @param {object} options
 * @param {string} options.titre        ex. "VLAN 10 · ELEVES"
 * @param {string} options.hex          couleur actuelle
 * @param {string} options.hexDefaut    couleur par défaut du VLAN
 * @param {(hex: string|null) => Promise<void>} options.enregistrer  null = couleur par défaut
 */
export function choisirCouleur({ titre, hex, hexDefaut, enregistrer }) {
  let { h, s, v } = hexVersHsv(hex);
  const canvas = el('canvas', { width: TAILLE, height: TAILLE, class: 'roue__disque', 'aria-label': 'Roue des couleurs', role: 'img' });
  const repere = el('span', { class: 'roue__repere', 'aria-hidden': 'true' });
  const luminosite = el('input', { type: 'range', min: 0, max: 100, value: Math.round(v * 100), 'aria-label': 'Luminosité' });
  const champ = el('input', {
    type: 'text',
    class: 'roue__hex',
    value: hex,
    maxlength: 7,
    pattern: '#[0-9A-Fa-f]{6}',
    'aria-label': 'Code hexadécimal',
    spellcheck: 'false',
  });
  const apercu = el('span', { class: 'roue__apercu', 'aria-hidden': 'true' });
  const message = el('p', { class: 'form-message', role: 'status' });

  function mettreAJour(depuisChamp = false) {
    const couleur = hsvVersHex(h, s, v);
    if (!depuisChamp) champ.value = couleur;
    apercu.style.setProperty('--cordon', couleur);
    apercu.style.setProperty('--sur-cordon', texteSur(couleur));
    // Position du repère sur la roue
    const angle = (h * Math.PI) / 180;
    repere.style.left = `${TAILLE / 2 + Math.cos(angle) * s * (TAILLE / 2)}px`;
    repere.style.top = `${TAILLE / 2 + Math.sin(angle) * s * (TAILLE / 2)}px`;
  }

  function choisirDepuis(e) {
    const r = canvas.getBoundingClientRect();
    const x = ((e.clientX - r.left) / r.width) * TAILLE - TAILLE / 2;
    const y = ((e.clientY - r.top) / r.height) * TAILLE - TAILLE / 2;
    h = ((Math.atan2(y, x) * 180) / Math.PI + 360) % 360;
    s = Math.min(1, Math.hypot(x, y) / (TAILLE / 2));
    mettreAJour();
  }
  canvas.addEventListener('pointerdown', (e) => {
    canvas.setPointerCapture(e.pointerId);
    choisirDepuis(e);
  });
  canvas.addEventListener('pointermove', (e) => {
    if (canvas.hasPointerCapture(e.pointerId)) choisirDepuis(e);
  });
  luminosite.addEventListener('input', () => {
    v = Number(luminosite.value) / 100;
    dessinerRoue(canvas, v);
    mettreAJour();
  });
  champ.addEventListener('input', () => {
    if (/^#[0-9a-f]{6}$/i.test(champ.value)) {
      ({ h, s, v } = hexVersHsv(champ.value.toLowerCase()));
      luminosite.value = Math.round(v * 100);
      dessinerRoue(canvas, v);
      mettreAJour(true);
    }
  });

  const dialogue = el(
    'dialog',
    { class: 'roue', 'aria-labelledby': 'roue-titre' },
    el('h2', { id: 'roue-titre' }, `Couleur du cordon · ${titre}`),
    el('div', { class: 'roue__zone' }, canvas, repere),
    el('label', { class: 'roue__ligne' }, 'Luminosité', luminosite),
    el('div', { class: 'roue__ligne' }, apercu, champ),
    message,
    el(
      'div',
      { class: 'roue__boutons' },
      el('button', { type: 'button', class: 'bouton bouton--discret', 'data-action': 'defaut' }, `Couleur par défaut (${hexDefaut})`),
      el('button', { type: 'button', class: 'bouton', 'data-action': 'annuler' }, 'Annuler'),
      el('button', { type: 'button', class: 'bouton bouton--fort', 'data-action': 'ok' }, 'Enregistrer'),
    ),
  );

  async function valider(couleur) {
    try {
      await enregistrer(couleur);
      dialogue.close();
    } catch (err) {
      message.className = 'form-message form-message--erreur';
      message.textContent = err.message;
    }
  }
  dialogue.querySelector('[data-action="annuler"]').addEventListener('click', () => dialogue.close());
  dialogue.querySelector('[data-action="defaut"]').addEventListener('click', () => valider(null));
  dialogue.querySelector('[data-action="ok"]').addEventListener('click', () => {
    if (!/^#[0-9a-f]{6}$/i.test(champ.value)) {
      message.className = 'form-message form-message--erreur';
      message.textContent = 'Code attendu : # suivi de 6 caractères 0-9 / A-F, par ex. #2c6fd1';
      return;
    }
    valider(champ.value.toLowerCase());
  });
  dialogue.addEventListener('close', () => dialogue.remove());

  document.body.append(dialogue);
  dessinerRoue(canvas, v);
  mettreAJour();
  dialogue.showModal();
}
