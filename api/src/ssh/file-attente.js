// File d'attente par switch : deux requêtes vers le MÊME switch sont
// exécutées l'une après l'autre (jamais deux "configure terminal" en même
// temps). Des switchs différents restent traités en parallèle.

/**
 * Entoure une fonction executer(sw, commandes) pour sérialiser les appels par switch.
 */
export function avecFileAttente(executer) {
  const dernieres = new Map(); // nom du switch -> promesse de la dernière tâche

  return function executerEnFile(sw, commandes) {
    const precedente = dernieres.get(sw.nom) ?? Promise.resolve();
    // On attend la tâche précédente, qu'elle ait réussi ou échoué
    const tache = precedente.catch(() => {}).then(() => executer(sw, commandes));
    dernieres.set(sw.nom, tache);
    // Nettoyage quand plus rien n'attend derrière
    tache
      .catch(() => {})
      .finally(() => {
        if (dernieres.get(sw.nom) === tache) dernieres.delete(sw.nom);
      });
    return tache;
  };
}
