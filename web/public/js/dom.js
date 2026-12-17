// Petit utilitaire pour créer des éléments sans écrire de HTML dans des chaînes
// (donc sans risque d'injection : le texte passe toujours par textContent).
//
//   el('button', { class: 'port', 'data-port': 'Fa0/1', onclick: f }, 'texte', autreElement)

const SVG_NS = 'http://www.w3.org/2000/svg';

function remplir(noeud, attributs, enfants) {
  for (const [cle, valeur] of Object.entries(attributs ?? {})) {
    if (valeur === undefined || valeur === null || valeur === false) continue;
    if (cle.startsWith('on') && typeof valeur === 'function') {
      noeud.addEventListener(cle.slice(2), valeur);
    } else if (cle === 'style' && typeof valeur === 'object') {
      for (const [prop, v] of Object.entries(valeur)) noeud.style.setProperty(prop, v);
    } else {
      noeud.setAttribute(cle, valeur === true ? '' : String(valeur));
    }
  }
  for (const enfant of enfants.flat(Infinity)) {
    if (enfant === null || enfant === undefined || enfant === false) continue;
    noeud.append(enfant instanceof Node ? enfant : document.createTextNode(String(enfant)));
  }
  return noeud;
}

export const el = (tag, attributs, ...enfants) => remplir(document.createElement(tag), attributs, enfants);
export const svg = (tag, attributs, ...enfants) => remplir(document.createElementNS(SVG_NS, tag), attributs, enfants);
