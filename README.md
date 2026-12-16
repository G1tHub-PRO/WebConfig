# WebConfig

Application web pour **gérer et configurer un ou plusieurs switchs Cisco Catalyst 2960** à travers des API, sans passer à la main par la console de chaque switch.

> 🚧 **Projet en cours** : le serveur API est en place (dossier [`api/`](api/)), le serveur web reste à faire.

## Sommaire

- [Architecture](#architecture)
- [Cas d'utilisation](#cas-dutilisation)
- [Fonctionnement détaillé](#fonctionnement-détaillé)
- [API](#api)
- [Technologies](#technologies)
- [Installation et lancement](#installation-et-lancement)
- [Modifier les diagrammes](#modifier-les-diagrammes)
- [Équipe](#équipe)
- [Contribuer](#contribuer)
- [Licence](#licence)

## Architecture

![Diagramme de déploiement](docs/images/deploiement.png)

| Élément | Rôle |
|---|---|
| **Poste client** | L'utilisateur ouvre l'application dans son navigateur. |
| **Serveur Web (Node.js)** | Fournit l'interface web et transmet les demandes au serveur API. |
| **Serveur API (Node.js)** | Reçoit les demandes, se connecte aux switchs en SSH, envoie les commandes IOS et renvoie les résultats. |
| **Switchs Cisco 2960** | Les équipements à configurer, joignables en SSH. |

## Cas d'utilisation

![Diagramme de cas d'utilisation](docs/images/cas-utilisation.png)

## Fonctionnement détaillé

### Créer un VLAN

![Diagramme de séquence : créer un VLAN](docs/images/sequence-creer-vlan.png)

### Voir la configuration

![Diagramme de séquence : voir la configuration](docs/images/sequence-voir-config.png)

## API

| API | Route | Commandes IOS utilisées |
|---|---|---|
| Créer un VLAN | `POST /api/switchs/:nom/vlans` | `vlan <id>`, `name <nom>` |
| Configurer une interface | `PATCH /api/switchs/:nom/interfaces` | `interface <port>`, `switchport …`, `shutdown` / `no shutdown` |
| Voir la configuration | `GET /api/switchs/:nom/config` | `show running-config` |
| Voir les infos | `GET /api/switchs/:nom/infos` | `show version`, `show ip interface brief`, `show vlan brief` |
| Vitesse et utilisation des ports | `GET /api/switchs/:nom/ports` | `show interfaces status`, `show interfaces` |
| Sauvegarder | `POST /api/switchs/:nom/sauvegarder` | `write memory` |

Détails, exemples et format JSON : [api/README.md](api/README.md).

## Technologies

- [Node.js](https://nodejs.org/) pour le serveur API et le serveur Web
- SSH pour la communication avec les switchs
- Serveur API : [Express 5](https://expressjs.com/), [ssh2](https://github.com/mscdex/ssh2), [dotenv](https://github.com/motdotla/dotenv)
- Serveur web : _à choisir_

## Installation et lancement

Serveur API (Node.js 20+) :

```bash
cd api
npm install
cp .env.example .env   # remplir les identifiants (jamais commités)
npm start
```

Sans switch sous la main : `npm run simulateur` lance un faux switch SSH (voir [api/README.md](api/README.md)). Tests : `npm test`.

Serveur web : _à venir_.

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
