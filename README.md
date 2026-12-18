# WebConfig

Application web pour **gérer et configurer un ou plusieurs switchs Cisco Catalyst 2960 Plus** à travers des API, sans passer à la main par la console de chaque switch.

## Avancement

| Partie | État | Où |
|---|---|---|
| Configuration de base des switchs (SSH, VLAN 99) | ✅ Prête | [`config/switch-cisco-2960-plus.txt`](config/switch-cisco-2960-plus.txt) |
| Serveur API Node.js (6 API + simulateur de switch + tests) | ✅ Prêt | [`api/`](api/) |
| Serveur Web Node.js (interface utilisateur) | ✅ Prêt | [`web/`](web/) |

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
| **Poste client** | L'utilisateur ouvre l'application dans son navigateur. |
| **Serveur Web (Node.js)** | Fournit l'interface web et appelle le serveur API. Le navigateur ne parle jamais directement à l'API. |
| **Serveur API (Node.js)** | Reçoit les demandes en HTTP/JSON, se connecte aux switchs en SSH, envoie les commandes IOS et renvoie les résultats en JSON. |
| **Switchs Cisco 2960 Plus** | 24 ports FastEthernet + 2 ports Gigabit, IOS 15 avec image k9 (SSH). Administrés par le VLAN 99. |

## Plan d'adressage

Réseau `172.20.0.0/16` (masque `255.255.0.0`), passerelle `172.20.1.1`. Seule la plage `172.20.220.X` est utilisée par le projet.

| Adresse | Machine |
|---|---|
| `172.20.1.1` | Passerelle (existante) |
| `172.20.220.10` | Serveur API (port 3000) |
| `172.20.220.20` | Serveur Web (pour l'instant sur la même machine que l'API, en `.10`, derrière Apache) |
| `172.20.220.11` | SW1 (interface VLAN 99) |
| `172.20.220.12` | SW2 (interface VLAN 99) |
| `172.20.220.13` à `.19` | Switchs suivants |
| `172.20.220.30` et + | Postes de test / clients |

## Cas d'utilisation

![Diagramme de cas d'utilisation](docs/images/cas-utilisation.png)

## API

`:nom` est le nom du switch (`SW1`, `SW2`…). En production, l'API n'écoute que sur `127.0.0.1` et demande la clé `X-API-Key` générée par l'installeur (voir [api/README.md](api/README.md)).

| API | Route | Commandes IOS utilisées |
|---|---|---|
| Liste des switchs | `GET /api/switchs` | aucune |
| Voir les infos | `GET /api/switchs/:nom/infos` | `show version`, `show ip interface brief`, `show vlan brief` |
| Voir la configuration | `GET /api/switchs/:nom/config` | `show running-config` |
| Vitesse et utilisation des ports | `GET /api/switchs/:nom/ports` | `show interfaces status`, `show interfaces` |
| Créer un VLAN | `POST /api/switchs/:nom/vlans` | `vlan <id>`, `name <nom>` |
| Configurer une interface | `PATCH /api/switchs/:nom/interfaces` | `interface <port>`, `switchport …`, `description …`, `shutdown` / `no shutdown` |
| Sauvegarder | `POST /api/switchs/:nom/sauvegarder` | `write memory` |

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

Pour ajouter une API : une fonction dans `cisco/commandes.js`, si besoin une fonction d'analyse dans `cisco/analyse.js`, la route dans `routes/switchs.js`, et un test dans `api/test/`.

## Démarrage rapide

### 1. Préparer les switchs

Se connecter en console (9600 bauds) et coller le bloc de [`config/switch-cisco-2960-plus.txt`](config/switch-cisco-2960-plus.txt) après avoir remplacé les valeurs d'exemple (nom, IP, mots de passe). Le fichier liste aussi les vérifications à faire.

### 2. Lancer le serveur API

**Mise en production : [docs/installation.md](docs/installation.md).** Sur le serveur LAMP, `./install.sh` installe l'API et le site d'un coup, crée le compte admin et le certificat HTTPS ; la page s'ouvre sur `https://172.20.220.10/webconfig/`.

Pour développer, avec Node.js 20 ou plus récent :

```bash
cd api
npm install
cp .env.example .env   # remplir le mot de passe SSH
npm start
```

### 3. Tester sans switch

Un simulateur imite un switch 2960 Plus en SSH, pour développer sans matériel :

```bash
cd api
npm run simulateur     # faux switch sur 127.0.0.1:2222
npm test               # tests automatiques
```

Réglages du `.env` pour brancher l'API sur le simulateur : voir [api/README.md](api/README.md#tester-sans-switch--le-simulateur).

### 4. Serveur Web

![Interface web](docs/images/interface-web.png)

La page dessine la baie : la façade de chaque switch, ses LED de port et un cordon de la couleur du VLAN sur chaque port relié. Cliquer un port pour voir son débit et le régler, le port CONSOLE pour la running-config.

```bash
cd web
npm install
cp .env.example .env
npm start              # http://127.0.0.1:8080
```

Mode d'emploi : [web/README.md](web/README.md), et la documentation complète dans le site (bouton **Doc**). En développement, créer d'abord un compte : `npm run compte -- ajouter admin admin`. Installation sur le serveur : [docs/installation.md](docs/installation.md).

## Sécurité

- **Mots de passe** : uniquement dans `api/.env`, qui est ignoré par Git. Ne jamais commiter de vrai mot de passe, ni dans le `.env` ni dans la config des switchs.
- **Connexion au site** : obligatoire. Compte **admin** (tout, y compris la gestion des comptes) et comptes **utilisateur** (régler les ports et `write memory`, sans console, édition de config, VLAN, boucles ni ajout de switch). Les droits sont vérifiés par le serveur.
- **HTTPS** : l'installeur crée un certificat et Apache redirige `http://` vers `https://`.
- **Clé d'API** : l'API n'écoute que sur `127.0.0.1` et l'installeur génère une clé partagée avec le site.
- **Rapport du test de sécurité** (failles trouvées, corrigées, risques restants) : [docs/securite.md](docs/securite.md).
- **Accès SSH aux switchs** : pas de filtrage par IP, n'importe quel PC du réseau peut se connecter en SSH avec le compte `api-admin`. La sécurité repose donc sur un **mot de passe fort** pour `api-admin` et sur le blocage après 5 essais ratés (`login block-for 120 attempts 5 within 60`).
- **Pas d'injection de commandes** : toutes les valeurs reçues sont vérifiées avant d'être envoyées au switch.
- **Ports et VLAN protégés** : l'API refuse de toucher à `Fa0/24` (lien vers le serveur API), `Gi0/1` (uplink) et aux VLAN 1 et 99 (management), pour ne pas couper son propre accès.

## Structure du dépôt

| Dossier / fichier | Contenu |
|---|---|
| [`api/`](api/) | Serveur API Node.js, simulateur de switch et tests |
| [`config/`](config/) | Configuration de base à coller sur les switchs |
| [`install.sh`](install.sh) | Installeur (API + site + Apache HTTPS + compte admin) |
| [`docs/installation.md`](docs/installation.md) | Guide d'installation complet |
| [`docs/securite.md`](docs/securite.md) | Rapport du test de sécurité |
| [`docs/diagrams/`](docs/diagrams/) | Sources des diagrammes UML (PlantUML) |
| [`docs/images/`](docs/images/) | Diagrammes générés (PNG) |
| [`web/`](web/) | Serveur Web Node.js (interface) et ses tests |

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
