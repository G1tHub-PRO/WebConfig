// Journal en bas de page, écrit comme les messages syslog d'un switch Cisco :
//   *16 déc. 17:02:11: %VLAN-5-CREE: VLAN 30 (IMPRIMANTES) créé sur SW1
// Niveau : 3 = erreur, 5 = notification, 6 = information (comme IOS).

const liste = () => document.getElementById('journal');
const MAX_LIGNES = 40;

export function journaliser(niveau, categorie, mnemonique, message) {
  const maintenant = new Date();
  const date = maintenant.toLocaleDateString('fr-FR', { day: 'numeric', month: 'short' });
  const heure = maintenant.toLocaleTimeString('fr-FR');
  const li = document.createElement('li');
  li.className = `niveau-${niveau}`;
  const horodatage = document.createElement('span');
  horodatage.className = 'horodatage';
  horodatage.textContent = `*${date} ${heure}: `;
  const code = document.createElement('span');
  code.className = 'code';
  code.textContent = `%${categorie}-${niveau}-${mnemonique}: `;
  li.append(horodatage, code, document.createTextNode(message)); // textContent : pas d'injection HTML
  liste().prepend(li);
  while (liste().children.length > MAX_LIGNES) liste().lastElementChild.remove();
}

export const info = (cat, mnem, msg) => journaliser(6, cat, mnem, msg);
export const notif = (cat, mnem, msg) => journaliser(5, cat, mnem, msg);
export const erreur = (cat, mnem, msg) => journaliser(3, cat, mnem, msg);
