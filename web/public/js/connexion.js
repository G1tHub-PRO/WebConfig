// Page de connexion : envoie l'identifiant et le mot de passe au serveur web,
// qui pose un cookie de session puis on revient sur la baie (ou la doc).

const form = document.getElementById('form-connexion');
const message = document.getElementById('connexion-message');
const bouton = document.getElementById('connexion-bouton');

// Déjà connecté (retour arrière du navigateur) : directement à la baie
fetch('session').then((r) => r.ok && location.replace(cible()));

function cible() {
  return location.hash === '#doc' ? 'doc.html' : './';
}

form.addEventListener('submit', async (e) => {
  e.preventDefault();
  const donnees = new FormData(form);
  bouton.disabled = true;
  message.textContent = '';
  try {
    const r = await fetch('session', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ nom: donnees.get('nom').trim(), motDePasse: donnees.get('motDePasse') }),
    });
    if (r.ok) return location.replace(cible());
    const json = await r.json().catch(() => ({}));
    // Comme le switch : "% Login invalid", avec la raison du serveur
    message.textContent = r.status === 401 ? '% Login invalid' : `% ${json.erreur ?? `Erreur ${r.status}`}`;
    form.elements.motDePasse.value = '';
    form.elements.motDePasse.focus();
  } catch {
    message.textContent = '% Serveur web injoignable';
  } finally {
    bouton.disabled = false;
  }
});
