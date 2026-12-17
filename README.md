# WebConfig

Application web pour **gérer et configurer un ou plusieurs switchs Cisco Catalyst 2960 Plus** à travers des API, sans passer à la main par la console de chaque switch.

## Avancement

| Partie | État | Où |
|---|---|---|
| Configuration de base des switchs (SSH, VLAN 99) | ✅ Prête | [`config/switch-cisco-2960-plus.txt`](config/switch-cisco-2960-plus.txt) |
| Serveur API Node.js (SSH ou Telnet, débits en direct, détection des boucles, simulateur de switch, tests) | ✅ Prêt | [`api/`](api/) |
| Serveur Web Node.js v2 (façade du 2960 Plus, console, thèmes, tuto) | ✅ Prêt | [`web/`](web/) |
| Installation en une commande sur Linux | ✅ Prête | [`install.sh`](install.sh) |

## Sommaire

- [Architecture](#architecture)
- [Plan d'adressage](#plan-dadressage)
- [Cas d'utilisation](#cas-dutilisation)
- [API](#api)
- [Fonctionnement détaillé](#fonctionnement-détaillé)
- [Organisation du serveur API](#organisation-du-serveur-api)
- [Démarrage rapide](#démarrage-rapide)
- [Sécurité](#sécurité)
- [Structure du dépôt](#structure-du-dépôt)
- [Modifier les diagrammes](#modifier-les-diagrammes)
- [Équipe](#équipe)
- [Contribuer](#contribuer)
- [Licence](#licence)

## Architecture

![Diagramme de déploiement](docs/images/deploiement.png)

| Élément | Rôle |
|---|---|
| **Poste client** | L'utilisateur ouvre `http://172.20.220.10/webconfig/` dans son navigateur. |
| **Apache** | Déjà présent sur le serveur (LAMP). Relaie `/webconfig/` vers le serveur web Node.js (reverse proxy). |
| **Serveur Web (Node.js)** | Fournit l'interface et relaie vers l'API les seules routes autorisées. Le navigateur ne parle jamais directement à l'API. |
| **Serveur API (Node.js)** | Reçoit les demandes en HTTP/JSON, se connecte aux switchs en SSH (ou en Telnet pour un switch sans SSH), envoie les commandes IOS et renvoie les résultats en JSON. |
| **Switchs Cisco 2960 Plus** | 24 ports FastEthernet + 2 ports Gigabit, IOS 15 avec image k9 (SSH). Administrés par le VLAN 99. |

## Plan d'adressage

Réseau `172.20.0.0/16` (masque `255.255.0.0`), passerelle `172.20.1.1`. Seule la plage `172.20.220.X` est utilisée par le projet.

| Adresse | Machine |
|---|---|
| `172.20.1.1` | Passerelle (existante) |
| `172.20.220.10` | Serveur WebConfig : Apache (port 80, `/webconfig/`), serveur web (`127.0.0.1:8080`) et serveur API (port 3000) sur la même machine |
| `172.20.220.20` | Prévue au départ pour le serveur web, non utilisée |
| `172.20.220.11` | SW1 (interface VLAN 99) |
| `172.20.220.12` | SW2 (interface VLAN 99) |
| `172.20.220.13` à `.19` | Switchs suivants |
| `172.20.220.30` et + | Postes de test / clients |

## Cas d'utilisation

![Diagramme de cas d'utilisation](docs/images/cas-utilisation.png)

## API

`:nom` est le nom du switch (`SW1`, `SW2`…). Pas de clé d'API par défaut (facultative, voir [api/README.md](api/README.md)).

| API | Route | Commandes IOS utilisées |
|---|---|---|
| Liste des switchs | `GET /api/switchs` | aucune |
| Voir les infos | `GET /api/switchs/:nom/infos` | `show version`, `show ip interface brief`, `show vlan brief` |
| Voir la configuration | `GET /api/switchs/:nom/config` | `show running-config` |
| Vitesse et utilisation des ports | `GET /api/switchs/:nom/ports` | `show interfaces status`, `show interfaces` |
| Créer un VLAN | `POST /api/switchs/:nom/vlans` | `vlan <id>`, `name <nom>` |
| Configurer une interface | `PATCH /api/switchs/:nom/interfaces` | `interface <port>`, `switchport …`, `description …`, `shutdown` / `no shutdown` |
| Sauvegarder | `POST /api/switchs/:nom/sauvegarder` | `write memory` |
| Supprimer un VLAN | `DELETE /api/switchs/:nom/vlans/:id` | `no vlan <id>` |
| Débits en direct (toutes les 2 s) | `GET /api/switchs/:nom/debits` | `show interfaces counters` |
| Détecter les boucles | `GET /api/switchs/:nom/ponts` | `show interfaces status`, `show spanning-tree detail`, `show interfaces status err-disabled` |
| Réactiver un port coupé | `POST /api/switchs/:nom/ponts/reactiver` | `shutdown` puis `no shutdown` |
| Console (commandes filtrées) | `POST /api/switchs/:nom/commandes` | celles envoyées |
| Éditer la running-config | `POST /api/switchs/:nom/config/apercu`, `POST /api/switchs/:nom/config` | seulement les lignes changées |
| Réglages du switch (nom, IP de gestion, passerelle, bannière) | `PATCH /api/switchs/:nom/systeme` | `hostname`, `ip address`, `ip default-gateway`, `banner motd` |
| Ajouter un switch (SSH ou Telnet) | `POST /api/switchs` | `show version` (test de connexion) |
| Retirer un switch de la baie | `DELETE /api/switchs/:nom` | aucune |
| Ports et VLAN protégés | `GET /api/protections` | aucune |

Retirer un port de son VLAN passe par « Configurer une interface » : le port revient dans le VLAN 1.

Les modifications ne sont pas sauvegardées automatiquement : il faut appeler `/sauvegarder` pour qu'elles survivent à un redémarrage du switch.

Exemples, format JSON des réponses et codes d'erreur : [api/README.md](api/README.md).

## Fonctionnement détaillé

### Créer un VLAN

![Diagramme de séquence : créer un VLAN](docs/images/sequence-creer-vlan.png)

### Voir la configuration

![Diagramme de séquence : voir la configuration](docs/images/sequence-voir-config.png)

### Vitesse et utilisation des ports

![Diagramme de séquence : vitesse et utilisation des ports](docs/images/sequence-voir-ports.png)

## Organisation du serveur API

![Diagramme de composants du serveur API](docs/images/composants-api.png)

Pour ajouter une API : une fonction dans `cisco/commandes.js`, si besoin une fonction d'analyse dans `cisco/analyse.js`, la route dans `routes/switchs.js`, et un test dans `api/test/`. Pour qu'elle soit utilisable depuis la page, l'autoriser aussi dans `ROUTES_AUTORISEES` de [`web/src/app.js`](web/src/app.js).

## Démarrage rapide

### 1. Préparer les switchs

Se connecter en console (9600 bauds) et coller le bloc de [`config/switch-cisco-2960-plus.txt`](config/switch-cisco-2960-plus.txt) après avoir remplacé les valeurs d'exemple (nom, IP, mots de passe). Le fichier liste aussi les vérifications à faire.

### 2. Installer le serveur (API + web) avec `install.sh`

Sur le serveur Linux (Debian/Ubuntu) où Apache est déjà installé, depuis le dossier du projet cloné, avec un compte normal qui a le droit d'utiliser `sudo` :

```bash
./install.sh
```

Le script installe Node.js si besoin, les dépendances de `api/` et `web/`, crée les fichiers `.env` (sans écraser ceux qui existent), les services `webconfig-api` et `webconfig-web` (démarrage automatique), et ajoute `/webconfig/` à Apache sans toucher aux sites existants. Il peut être relancé sans risque.

Le script demande le mot de passe SSH du compte `api-admin` des switchs. Ensuite, ouvrir **`http://172.20.220.10/webconfig/`**.

Installation à la main : [docs/installation-linux.md](docs/installation-linux.md) (API) et [docs/installation-web.md](docs/installation-web.md) (web + Apache).

### 3. Lancer le serveur API à la main (développement)

Avec Node.js 20 ou plus récent :

```bash
cd api
npm install
cp .env.example .env   # remplir le mot de passe SSH
npm start
```

### 4. Tester sans switch

Un simulateur imite un switch 2960 Plus en SSH (et en Telnet sur le port 2323), pour développer sans matériel :

```bash
cd api
npm run simulateur     # faux switch sur 127.0.0.1:2222
npm test               # tests automatiques
```

Réglages du `.env` pour brancher l'API sur le simulateur : voir [api/README.md](api/README.md#tester-sans-switch--le-simulateur).

### 5. Serveur Web

![Interface web](docs/images/interface-web.png)

La page dessine la baie : la façade de chaque switch d'après ses ports, ses LED (modes `STAT`, `DUPLX`, `SPEED`) et un cordon de la couleur du VLAN sur chaque port relié. Ce qu'on peut y faire :

- cliquer un port pour voir sa vitesse, ses erreurs et ses **débits en direct** (mis à jour toutes les 2 s), puis le régler ; **Ctrl + clic** pour régler plusieurs ports d'un coup ;
- **retirer un port de son VLAN** (il revient dans le VLAN 1) ;
- créer un VLAN, le **supprimer**, choisir sa **couleur** sur la roue (partagée par l'équipe) ;
- ouvrir la **console** par le port CONSOLE, avec 3 onglets : **Éditer** la running-config, **Commandes** IOS (les dangereuses sont bloquées), **Réglages** (nom, IP de gestion, passerelle, bannière) ;
- voir les **boucles** (deux câbles vers le même switch) et couper le câble en trop ;
- **ajouter un switch** en SSH ou en **Telnet**, ou **retirer** un switch de la baie ;
- changer de **thème** (sombre, clair, système) et réorganiser les blocs ;
- revoir le **tuto** avec la touche **F1** (il s'ouvre seul à la première visite).

Les actions risquées (`write memory`, `shutdown`, supprimer un VLAN…) demandent de **maintenir le bouton**.

```bash
cd web
npm install
cp .env.example .env
npm start              # http://127.0.0.1:8080
```

Mode d'emploi : [web/README.md](web/README.md). Installation sur le serveur, derrière Apache : [docs/installation-web.md](docs/installation-web.md).

## Sécurité

- **Mots de passe** : uniquement dans `api/.env`, qui est ignoré par Git. Ne jamais commiter de vrai mot de passe, ni dans le `.env` ni dans la config des switchs.
- **Clé d'API** : désactivée par défaut, donc toute machine qui joint le serveur API peut l'utiliser. On peut la réactiver en remplissant `API_KEY` dans `api/.env` (en-tête `X-API-Key`).
- **Accès SSH aux switchs** : pas de filtrage par IP, n'importe quel PC du réseau peut se connecter en SSH avec le compte `api-admin`. La sécurité repose donc sur un **mot de passe fort** pour `api-admin` et sur le blocage après 5 essais ratés (`login block-for 120 attempts 5 within 60`).
- **Pas d'injection de commandes** : toutes les valeurs reçues sont vérifiées avant d'être envoyées au switch.
- **Ports et VLAN protégés** : l'API refuse de toucher à `Fa0/24` (lien vers le serveur API), `Gi0/1` (uplink) et aux VLAN 1 et 99 (management), pour ne pas couper son propre accès.
- **Console filtrée** : les commandes dangereuses (comptes, mots de passe, SSH, démarrage, effacement…) sont refusées.
- **Telnet** : pour un switch ajouté en Telnet, tout passe **en clair** sur le réseau, mot de passe compris. À réserver aux switchs sans SSH.
- **Pas de compte utilisateur sur la page** : toute personne qui ouvre `/webconfig/` peut configurer les switchs. Pour limiter l'accès, ajouter une authentification Apache (voir [docs/installation-web.md](docs/installation-web.md)).

## Structure du dépôt

| Dossier / fichier | Contenu |
|---|---|
| [`api/`](api/) | Serveur API Node.js, simulateur de switch et tests |
| [`config/`](config/) | Configuration de base à coller sur les switchs |
| [`docs/installation-linux.md`](docs/installation-linux.md) | Guide d'installation du serveur API sur Linux |
| [`docs/diagrams/`](docs/diagrams/) | Sources des diagrammes UML (PlantUML) |
| [`docs/images/`](docs/images/) | Diagrammes générés (PNG) |
| [`web/`](web/) | Serveur Web Node.js (interface) et ses tests |
| [`install.sh`](install.sh) | Installation de l'API et du serveur web sur Linux, derrière Apache |
| [`docs/installation-web.md`](docs/installation-web.md) | Guide d'installation du serveur web (Apache en reverse proxy) |

## Modifier les diagrammes

Les diagrammes UML sont écrits avec [PlantUML](https://plantuml.com/fr/). Les sources sont dans [`docs/diagrams/`](docs/diagrams/) et les images générées dans [`docs/images/`](docs/images/).

Pour régénérer les images après une modification (Java requis) :

```bash
cd docs/diagrams
java -jar plantuml.jar -charset UTF-8 -tpng -Sdpi=150 -o ../images *.puml
```

Le fichier `plantuml.jar` se télécharge sur [plantuml.com/fr/download](https://plantuml.com/fr/download). On peut aussi installer l'extension PlantUML de VS Code pour voir les diagrammes en direct.

## Équipe

_À compléter : noms et pseudos GitHub des membres, et qui s'occupe de quoi._

## Contribuer

_À compléter : règles de travail en équipe (branches, pull requests, relecture)._

## Licence

Ce projet est distribué sous licence **GNU AGPL v3**. Voir le fichier [LICENSE](LICENSE).
