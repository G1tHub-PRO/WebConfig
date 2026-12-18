# Serveur web WebConfig

Interface navigateur pour configurer les switchs Cisco 2960 Plus. Serveur **Node.js** (Express) + pages **HTML / CSS / JavaScript** sans framework ni étape de compilation.

![Aperçu de l'interface](../docs/images/interface-web.png)

## L'idée

La page est **la baie réseau vue de face** :

- chaque switch est dessiné comme sa vraie façade, **d'après les ports qu'il annonce** : 8, 24 ou 48 ports en deux rangées (impairs en haut), uplinks, port console. Tout se redimensionne avec la fenêtre ;
- les **LED de port** suivent la même logique que sur le switch, avec le bouton **MODE** qui passe de `STAT` à `DUPLX` puis `SPEED` ;
  - `STAT` : verte = lien, clignote = trafic (plus le port est chargé, plus elle clignote vite), vert/orange alterné = erreurs sur le lien, orange = `err-disabled` ;
  - `DUPLX` : verte = full duplex ;
  - `SPEED` : éteinte = 10 Mb/s, verte = 100 Mb/s, clignotante = 1000 Mb/s ;
- chaque port relié a son **cordon** dans la couleur de son VLAN (VLAN 1 gris, VLAN 99 rouge, les autres selon le numéro, ou la couleur choisie sur la roue). Un cordon blanc rayé = port en trunk ;
- la LED **SYST** clignote pendant que l'API dialogue en SSH avec le switch, et passe à l'orange si le switch est injoignable.

| Je veux… | Je clique sur… |
|---|---|
| Voir les infos du switch (modèle, IOS, n° de série, uptime) | l'étiquette avec le nom du switch (`SW1`) |
| Voir l'état, la vitesse, le débit et les erreurs d'un port | le port (débits entrant et sortant **en direct**, mis à jour toutes les 2 s, avec la trace des 2 dernières minutes) |
| Changer le VLAN, le mode, la description ou faire un `shutdown` | le port, puis « Régler le port » |
| Retirer un port de son VLAN (il revient dans le VLAN 1) | le port, puis « Retirer du VLAN N » sous les cordons (ou choisir le cordon 1) |
| Créer un VLAN | « Nouveau VLAN » à droite |
| Voir la configuration (`show running-config`) | le port **CONSOLE** (les lignes `interface …` sont cliquables) |
| Sauvegarder (`write memory`) | le bouton en haut à droite, **maintenu appuyé 1 s** |
| Trouver un port (numéro, `fa0/5`, `vlan 10`, morceau de description) | la loupe en haut, ou la touche `/` |
| Relire l'état des ports | « Relire les ports » (sinon relecture automatique toutes les 30 s) |
| Régler plusieurs ports d'un coup | **Ctrl + clic** sur chaque port, puis le formulaire « Régler les N ports » |
| Changer la couleur d'un VLAN | la bobine du VLAN : roue des couleurs + code hexadécimal (partagé par toute l'équipe) |
| Supprimer un VLAN | la croix à droite de la bobine, **maintenue** (absente sur les VLAN protégés) |
| Modifier la config du switch | le port **CONSOLE**, onglets **Éditer** (la running-config, seules les lignes changées partent), **Commandes** (console IOS, commandes dangereuses bloquées) et **Réglages** (nom, IP de gestion, passerelle, bannière) |
| Trouver une boucle (deux câbles vers le même switch) | le bloc **Ponts et boucles** : une étiquette par boucle avec les ports concernés et un bouton **maintenu** pour couper le câble en trop (ou réactiver un port coupé par le switch). Un switch branché normalement n'est pas signalé. Sur la façade, le numéro des ports en boucle est marqué en jaune |
| Ajouter un switch | l'**emplacement vide** sous les switchs : IP, utilisateur et mot de passe ; onglet **SSH** ou **Telnet** (pour un switch sans SSH : tout passe en clair, voir l'avertissement) |
| Retirer un switch de la baie | sa fiche (clic sur son étiquette) : bouton **maintenu**, puis **confirmation** dans une fenêtre (Entrée = Annuler) |
| Voir les switchs qui ne répondent pas | le bouton orange « N switchs inaccessibles » (ils sont cachés sinon) |
| Changer de thème | Sombre / Clair / Système en haut à droite |
| Réorganiser la page | « Disposition » : glisser les blocs, choisir leur largeur (gardé dans le navigateur) |
| Revoir le tuto | le bouton **?** ou la touche **F1** (il s'ouvre seul à la première visite) |

Avant chaque modification, la fiche du port montre **les commandes IOS qui vont être tapées** sur le switch. En bas de page, un journal écrit comme les messages syslog d'IOS garde la trace de ce qui a été fait.

Les actions qu'on ne veut pas faire par erreur demandent de **maintenir le bouton** (il se remplit d'orange) : `write memory`, couper un port (`shutdown`), supprimer un VLAN, envoyer une config modifiée, changer l'IP de gestion, retirer un switch (qui demande en plus une confirmation). Un clic trop court ne fait rien.

Les modifications ne sont **pas** sauvegardées automatiquement : un compteur orange rappelle qu'il faut faire `write memory`.

## Fonctionnement

```
navigateur ──HTTPS :443──> serveur web Node ──> serveur API 127.0.0.1:3000 ──SSH──> switchs
                           (pages + relais /api)
```

Le navigateur ne parle qu'au serveur web. Celui-ci :

1. sert les fichiers de `public/`, en HTTPS (certificat dans `data/tls/`, voir [`src/ecoute.js`](src/ecoute.js)) ;
2. relaie les appels `/api/...` vers le serveur API, **seulement** pour les routes prévues (liste blanche dans [`src/app.js`](src/app.js)) ;
3. ajoute la clé d'API si elle est configurée : elle reste sur le serveur, jamais dans la page ;
4. vérifie la connexion et le rôle (admin ou utilisateur) avant de relayer quoi que ce soit.

## Installation

Sur le serveur : `./install.sh` à la racine du projet, voir [docs/installation.md](../docs/installation.md).

En résumé :

```bash
cd web
npm install
cp .env.example .env    # API_URL=http://127.0.0.1:3000 par défaut
npm run compte -- ajouter admin admin   # premier compte (mot de passe demandé)
npm start               # http://127.0.0.1:8080
```

## Tester sans switch

Avec le simulateur de switch de l'API (3 terminaux) :

```bash
# 1. faux switch
cd api && SSH_UTILISATEUR=api-admin SSH_MOT_DE_PASSE=test npm run simulateur
# 2. API branchée sur le simulateur (dans api/.env : SSH_PORT=2222,
#    FICHIER_SWITCHS=config/switchs.simulateur.json, même mot de passe)
cd api && npm start
# 3. serveur web
cd web && npm start
```

Puis ouvrir http://127.0.0.1:8080. Dans le simulateur, seuls Fa0/1, Fa0/24 et Gi0/1 sont reliés.

Tests automatiques du serveur web (le serveur API est simulé, pas besoin de le lancer) :

```bash
npm test
```

## Organisation du code

```
web/
├── .env.example             réglages (port, adresse de l'API, clé facultative)
├── src/
│   ├── server.js            point d'entrée (lit le .env, démarre)
│   ├── ecoute.js            HTTPS (ou HTTP en développement) + redirection http -> https
│   ├── app.js               Express : fichiers statiques + relais vers l'API
│   ├── config.js            lecture du .env
│   └── preferences.js       couleurs des VLAN choisies (data/preferences.json, hors git)
├── public/                  ce que reçoit le navigateur
│   ├── index.html
│   ├── css/baie.css         tout le style
│   ├── polices/             Barlow Condensed et Martian Mono (licence OFL), servies en local
│   └── js/
│       ├── app.js           état de la page, chargement, actions
│       ├── api.js           appels au serveur
│       ├── facade.js        dessin du switch, des LED et des cordons
│       ├── leds.js          logique des LED (STAT / DUPLX / SPEED)
│       ├── fiche.js         fiche du switch, fiche et formulaire d'un port
│       ├── couleurs.js      couleur de cordon de chaque VLAN
│       ├── journal.js       journal façon syslog
│       ├── interactions.js  « maintenir pour confirmer »
│       ├── recherche.js     recherche d'un port
│       ├── console.js       fenêtre CONSOLE : lire, éditer, commandes, réglages
│       ├── tuto.js          tuto pas à pas (F1)
│       ├── roue.js          roue des couleurs
│       ├── theme.js         thèmes sombre / clair / système (+ theme-initial.js)
│       ├── disposition.js   blocs déplaçables
│       └── dom.js           création d'éléments (sans innerHTML)
└── test/                    tests (npm test)
```

Pour ajouter une fonction : la route dans l'API d'abord, puis l'autoriser dans `ROUTES_AUTORISEES` ([`src/app.js`](src/app.js)), une fonction dans [`public/js/api.js`](public/js/api.js), et l'affichage.

## Sécurité

- En production, le site est servi en HTTPS par Node lui-même (TLS 1.2 et 1.3 seulement) et le port 80 renvoie vers `https://`. En développement (sans certificat dans le `.env`), il écoute en HTTP sur `127.0.0.1` seulement.
- Seules les routes de l'API prévues passent ; les autres reçoivent une 404 sans que l'API soit appelée.
- La page ne charge que ses propres fichiers (en-tête `Content-Security-Policy`), aucune police ni script externe : elle marche sans Internet.
- Le texte venant des switchs (descriptions, config) est toujours inséré comme texte, jamais comme HTML.
- Le mot de passe d'un switch ajouté passe du navigateur à l'API **une seule fois**, en HTTPS, puis reste sur le serveur API ; il n'est jamais réaffiché.
- **Connexion obligatoire** ([`src/comptes.js`](src/comptes.js), [`src/sessions.js`](src/sessions.js)) : mots de passe en empreinte scrypt dans `data/comptes.json` (droits `600`), blocage 15 min après 5 essais ratés, cookie `HttpOnly` + `SameSite=Strict` (+ `Secure` en HTTPS), fin de session après 30 min sans activité.
- **Deux rôles** : chaque route relayée a un rôle minimum dans `ROUTES_AUTORISEES`. Un utilisateur règle les ports et fait `write memory` ; console, config, VLAN, boucles, switchs et comptes sont réservés à l'admin.
- **Requêtes d'un autre site refusées** (`Origin`, `Sec-Fetch-Site`, corps JSON obligatoire).
- Comptes en ligne de commande : `npm run compte -- lister | ajouter <nom> [admin|utilisateur] | mot-de-passe <nom> | supprimer <nom>`.
- Rapport complet : [docs/securite.md](../docs/securite.md).
