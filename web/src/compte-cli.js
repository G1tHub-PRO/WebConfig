// Gestion des comptes du site en ligne de commande (sur le serveur) :
//
//   npm run compte -- lister
//   npm run compte -- ajouter <nom> [admin|utilisateur]   (utilisateur par défaut)
//   npm run compte -- mot-de-passe <nom>
//   npm run compte -- supprimer <nom>
//
// Le mot de passe est demandé sans être affiché. Sans terminal (installeur),
// il est lu sur l'entrée standard (une ligne). Il n'est jamais passé en argument :
// il resterait dans l'historique du shell et dans la liste des processus.
// Si le serveur web tourne, les sessions déjà ouvertes restent valides jusqu'à
// leur expiration (redémarrer le service pour déconnecter tout le monde).

import 'dotenv/config';
import { createInterface } from 'node:readline';
import { lireConfig } from './config.js';
import { creerComptes, ErreurCompte, MOT_DE_PASSE_MIN } from './comptes.js';

function lireLigneCachee(question) {
  return new Promise((ok) => {
    if (!process.stdin.isTTY) {
      // entrée standard (installeur) : une ligne
      const rl = createInterface({ input: process.stdin });
      rl.once('line', (ligne) => {
        ok(ligne); // avant close() : close() déclenche tout de suite l'événement 'close'
        rl.close();
      });
      rl.once('close', () => ok(''));
      return;
    }
    process.stdout.write(question);
    const stdin = process.stdin;
    stdin.setRawMode(true);
    stdin.resume();
    stdin.setEncoding('utf8');
    let texte = '';
    const lire = (c) => {
      for (const car of c) {
        if (car === '\r' || car === '\n') {
          stdin.setRawMode(false);
          stdin.pause();
          stdin.off('data', lire);
          process.stdout.write('\n');
          return ok(texte);
        }
        if (car === '\u0003') process.exit(130); // Ctrl+C
        if (car === '\u007f' || car === '\b') texte = texte.slice(0, -1);
        else texte += car;
      }
    };
    stdin.on('data', lire);
  });
}

async function demanderMotDePasse() {
  const mdp = await lireLigneCachee(`Mot de passe (${MOT_DE_PASSE_MIN} caractères minimum) : `);
  if (process.stdin.isTTY) {
    const encore = await lireLigneCachee('Le retaper : ');
    if (encore !== mdp) throw new ErreurCompte('Les deux mots de passe sont différents');
  }
  return mdp;
}

const [action, nom, role = 'utilisateur'] = process.argv.slice(2);
const comptes = creerComptes(lireConfig().fichierComptes);

try {
  if (action === 'lister') {
    const liste = await comptes.lister();
    if (liste.length === 0) console.log('Aucun compte.');
    for (const c of liste) console.log(`${c.nom.padEnd(32)} ${c.role}`);
  } else if (action === 'ajouter' && nom) {
    const c = await comptes.ajouter(nom, await demanderMotDePasse(), role);
    console.log(`Compte ${c.nom} (${c.role}) créé.`);
  } else if (action === 'mot-de-passe' && nom) {
    await comptes.changerMotDePasse(nom, await demanderMotDePasse());
    console.log(`Mot de passe de ${nom} changé.`);
  } else if (action === 'supprimer' && nom) {
    await comptes.supprimer(nom);
    console.log(`Compte ${nom} supprimé.`);
  } else {
    console.log('Utilisation : npm run compte -- lister | ajouter <nom> [admin|utilisateur] | mot-de-passe <nom> | supprimer <nom>');
    process.exitCode = 2;
  }
} catch (err) {
  console.error(`Erreur : ${err.message}`);
  process.exitCode = 1;
}
