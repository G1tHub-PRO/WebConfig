# WebConfig

Outil web pour **gérer et configurer un ou plusieurs switchs Cisco Catalyst 2960** à travers une API, sans passer à la main par la console de chaque switch.

> 🚧 **Projet en phase de planification** : il n'y a pas encore de code. Ce README décrit l'architecture prévue et sera complété au fur et à mesure.

## Architecture

```
                 SSH
  ┌──────────┐ ───────┐
  │ Switch 1 │        │     ┌──────────────┐        ┌──────────────┐        ┌────────┐
  └──────────┘        ├───▶ │ Serveur API  │ ◀────▶ │ Serveur Web  │ ◀───── │ Client │
  ┌──────────┐        │     │  (Node.js)   │        │  (Node.js)   │        │ (nav.) │
  │ Switch 2 │ ───────┘     └──────────────┘        └──────────────┘        └────────┘
  └──────────┘   SSH
```

- **Switchs Cisco 2960** : les équipements à configurer. Ils sont joignables en SSH.
- **Serveur API (Node.js)** : se connecte aux switchs en SSH, envoie les commandes IOS et renvoie les résultats.
- **Serveur Web (Node.js)** : fournit l'interface que l'utilisateur ouvre dans son navigateur et appelle le serveur API.
- **Client** : l'utilisateur, depuis son navigateur.

## Fonctionnalités prévues (API)

| API | Rôle |
|---|---|
| Créer un VLAN | Créer un nouveau VLAN sur un switch |
| Configurer une interface | Modifier un port (mode access/trunk, VLAN, description, activation…) |
| Voir la configuration | Afficher la configuration du switch (`show running-config`) |
| Voir les infos | Afficher les infos générales du switch (`show version`, état des interfaces, VLANs…) |

Les routes exactes (URL, méthodes HTTP, format JSON) restent à définir.

## Technologies

- [Node.js](https://nodejs.org/) pour le serveur API et le serveur Web
- SSH pour la communication avec les switchs
- Le framework web et la bibliothèque SSH restent à choisir

## Installation et lancement

_À compléter quand le code sera en place._

## Structure du dépôt

_À compléter (par exemple un dossier `api/` et un dossier `web/`)._

## Équipe

_À compléter : noms et pseudos GitHub des membres, et qui s'occupe de quoi._

## Contribuer

_À compléter : règles de travail en équipe (branches, pull requests, relecture)._

## Licence

Ce projet est distribué sous licence **GNU AGPL v3**. Voir le fichier [LICENSE](LICENSE).
