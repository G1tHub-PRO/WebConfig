# WebConfig

Application web pour **gérer et configurer un ou plusieurs switchs Cisco Catalyst 2960** à travers des API, sans passer à la main par la console de chaque switch.

> 🚧 **Projet en phase de planification** : il n'y a pas encore de code. Ce README décrit ce qui est prévu et sera complété au fur et à mesure.

## Sommaire

- [Architecture](#architecture)
- [Cas d'utilisation](#cas-dutilisation)
- [Fonctionnement détaillé](#fonctionnement-détaillé)
- [API prévues](#api-prévues)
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

## API prévues

| API | Rôle | Commandes IOS utilisées |
|---|---|---|
| Créer un VLAN | Créer un nouveau VLAN sur un switch | `vlan <id>`, `name <nom>` |
| Configurer une interface | Modifier un port (access/trunk, VLAN, description, activation…) | `interface <port>`, `switchport …`, `shutdown` / `no shutdown` |
| Voir la configuration | Afficher la configuration du switch | `show running-config` |
| Voir les infos | Afficher les infos générales du switch | `show version`, `show ip interface brief`, `show vlan brief` |

Les routes exactes (URL, méthodes HTTP, format JSON) restent à définir.

## Technologies

- [Node.js](https://nodejs.org/) pour le serveur API et le serveur Web
- SSH pour la communication avec les switchs
- Framework web et bibliothèque SSH : _à choisir_

## Installation et lancement

_À compléter quand le code sera en place._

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
