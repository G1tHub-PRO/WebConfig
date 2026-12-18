# WebConfig

Application web pour **gérer et configurer un ou plusieurs switchs Cisco Catalyst 2960 Plus** à travers des API, sans passer à la main par la console de chaque switch.

## Avancement

| Partie | État | Où |
|---|---|---|
| Configuration de base des switchs (SSH, VLAN 99) | ✅ Prête | [`config/switch-cisco-2960-plus.txt`](config/switch-cisco-2960-plus.txt) |
| Serveur API Node.js (6 API + simulateur de switch + tests) | ✅ Prêt | [`api/`](api/) |
| Serveur Web Node.js (interface utilisateur) | ✅ Prêt | [`web/`](web/) |
| Connexion admin / utilisateur | ✅ Prête | [`web/`](web/) |
| Documentation dans le site (+ préparer un switch) | ✅ Prête | bouton **Doc** du site |
| HTTPS, installeur, guide d'installation | ✅ Prêts | [`install.sh`](install.sh), [`docs/installation.md`](docs/installation.md) |
| Test de sécurité | ✅ Fait | [`docs/securite.md`](docs/securite.md) |

## Sommaire

- [Installer en production](#installer-en-production)
- [Architecture](#architecture)
- [Plan d'adressage](#plan-dadressage)
- [Cas d'utilisation](#cas-dutilisation)
- [Comptes et droits](#comptes-et-droits)
- [API](#api)
- [Fonctionnement détaillé](#fonctionnement-détaillé)
- [Organisation du serveur API](#organisation-du-serveur-api)
- [Développer](#développer)
- [Sécurité](#sécurité)
- [Structure du dépôt](#structure-du-dépôt)
- [Modifier les diagrammes](#modifier-les-diagrammes)
- [Équipe](#équipe)
- [Contribuer](#contribuer)
- [Licence](#licence)

## Installer en production

Sur le serveur LAMP (Debian ou Ubuntu, Apache déjà installé), après avoir [préparé les switchs](#1-préparer-les-switchs) :

```bash
cd ~
git clone https://github.com/G1tHub-PRO/WebConfig.git
cd WebConfig
./install.sh
```

L'installeur installe l'API et le site, génère la clé d'API, demande le mot de passe du compte **admin**, crée le certificat HTTPS et ajoute WebConfig à Apache sans toucher aux autres sites. Le site s'ouvre ensuite sur `https://172.20.220.10/webconfig/`.

Guide complet (questions de l'installeur, certificat, comptes, mise à jour, dépannage, sauvegarde, désinstallation) : **[docs/installation.md](docs/installation.md)**.

Mettre à jour : `cd ~/WebConfig && git pull && ./install.sh` (les réglages, comptes et switchs ajoutés sont gardés).

### Démarrer et arrêter

L'installeur crée deux services, `webconfig-api` et `webconfig-web`, qui démarrent avec la machine :

```bash
sudo systemctl stop webconfig-api webconfig-web      # arrêter
sudo systemctl start webconfig-api webconfig-web     # démarrer
systemctl status webconfig-api webconfig-web         # voir s'ils tournent
sudo systemctl disable --now webconfig-api webconfig-web   # arrêter et ne plus démarrer avec la machine
sudo systemctl enable --now webconfig-api webconfig-web    # remettre le démarrage automatique
```

Relancer `./install.sh` remet le démarrage automatique. Détails : [docs/installation.md](docs/installation.md#8-démarrer-et-arrêter-webconfig), ou dans le site, **Doc → Démarrer, arrêter**.

## Architecture

![Diagramme de déploiement](docs/images/deploiement.png)

| Élément | Rôle |
|---|---|
| **Poste client** | L'utilisateur ouvre le site dans son navigateur, en HTTPS, et se connecte avec son compte. |
| **Apache** (déjà sur le serveur LAMP) | Porte d'entrée sur le port 443 : chiffre la connexion (HTTPS), redirige `http://` vers `https://` et relaie `/webconfig/` vers le serveur web. |
| **Serveur Web (Node.js)** | Sert les pages, gère les comptes et les sessions, vérifie les droits de chaque demande, puis l'envoie au serveur API. N'écoute que sur `127.0.0.1:8080`. |
| **Serveur API (Node.js)** | Reçoit les demandes en HTTP/JSON (avec la clé d'API), se connecte aux switchs en SSH ou en Telnet, envoie les commandes IOS et renvoie les résultats en JSON. N'écoute que sur `127.0.0.1:3000`. |
| **Switchs Cisco 2960 Plus** | 24 ports FastEthernet + 2 ports Gigabit, IOS 15 avec image k9 (SSH). Administrés par le VLAN 99. |

Les trois logiciels tournent sur la même machine : de l'extérieur, on ne peut joindre que Apache.

## Plan d'adressage

Réseau `172.20.0.0/16` (masque `255.255.0.0`), passerelle `172.20.1.1`. Seule la plage `172.20.220.X` est utilisée par le projet.

| Adresse | Machine |
|---|---|
| `172.20.1.1` | Passerelle (existante) |
| `172.20.220.10` | Serveur LAMP : site en HTTPS (`https://172.20.220.10/webconfig/`), serveur web et API en local |
| `172.20.220.11` | SW1 (interface VLAN 99) |
| `172.20.220.12` | SW2 (interface VLAN 99) |
| `172.20.220.13` à `.19` | Switchs suivants |
| `172.20.220.30` et + | Postes de test / clients |

## Cas d'utilisation

![Diagramme de cas d'utilisation](docs/images/cas-utilisation.png)

## Comptes et droits

Il faut se connecter pour ouvrir le site. Il y a deux rôles :

| | Utilisateur | Admin |
|---|:---:|:---:|
| Voir la baie, les infos, les débits en temps réel | ✅ | ✅ |
| Régler un port non protégé (VLAN, description, shutdown) | ✅ | ✅ |
| Sauvegarder (`write memory`) | ✅ | ✅ |
| Console IOS, édition de la running-config, réglages du switch | | ✅ |
| Créer ou supprimer un VLAN | | ✅ |
| Détecter et couper les boucles | | ✅ |
| Ajouter ou retirer un switch | | ✅ |
| Gérer les comptes du site | | ✅ |

Le compte admin est créé par l'installeur. L'admin crée les autres comptes depuis le site (bouton du compte, en haut à droite) ou en ligne de commande : `cd web && npm run compte -- ajouter <nom> utilisateur`.

## API

`:nom` est le nom du switch (`SW1`, `SW2`…). En production, l'API n'écoute que sur `127.0.0.1` et demande la clé `X-API-Key` générée par l'installeur (voir [api/README.md](api/README.md)).

| API | Route | Commandes IOS utilisées |
|---|---|---|
| Liste des switchs | `GET /api/switchs` | aucune |
| Ajouter / retirer un switch | `POST /api/switchs`, `DELETE /api/switchs/:nom` | connexion de test |
| Voir les infos | `GET /api/switchs/:nom/infos` | `show version`, `show ip interface brief`, `show vlan brief` |
| Voir la configuration | `GET /api/switchs/:nom/config` | `show running-config` |
| Vitesse et utilisation des ports | `GET /api/switchs/:nom/ports` | `show interfaces status`, `show interfaces` |
| Débits en temps réel | `GET /api/switchs/:nom/debits` (flux) | `show interfaces` |
| Créer / supprimer un VLAN | `POST /api/switchs/:nom/vlans`, `DELETE /api/switchs/:nom/vlans/:id` | `vlan <id>`, `name <nom>`, `no vlan <id>` |
| Configurer une interface | `PATCH /api/switchs/:nom/interfaces` | `interface <port>`, `switchport …`, `description …`, `shutdown` / `no shutdown` |
| Console IOS | `POST /api/switchs/:nom/commandes` | les commandes tapées (filtrées) |
| Modifier la running-config | `POST /api/switchs/:nom/config/apercu`, `POST /api/switchs/:nom/config` | les lignes modifiées (filtrées) |
| Réglages du switch | `PATCH /api/switchs/:nom/systeme` | `hostname`, `ip address`, `ip default-gateway`, `banner motd` |
| Boucles | `GET /api/switchs/:nom/ponts`, `POST /api/switchs/:nom/ponts/reactiver` | `show spanning-tree detail`, `shutdown` / `no shutdown` |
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

## Développer

### 1. Préparer les switchs

Se connecter en console (9600 bauds) et coller le bloc de [`config/switch-cisco-2960-plus.txt`](config/switch-cisco-2960-plus.txt) après avoir remplacé les valeurs d'exemple (nom, IP, mots de passe). Le guide pas à pas, avec les vérifications, est aussi dans le site : **Doc → Préparer un switch**.

### 2. Lancer le serveur API

Avec Node.js 20 ou plus récent :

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
npm run compte -- ajouter admin admin   # premier compte, le mot de passe est demandé
npm start                               # http://127.0.0.1:8080
```

Mode d'emploi : [web/README.md](web/README.md). La documentation complète est dans le site (bouton **Doc**).

## Sécurité

- **Mots de passe** : ceux des switchs uniquement dans `api/.env` et `api/data/`, ignorés par Git (droits `600`). Ne jamais commiter de vrai mot de passe : le dépôt est public.
- **Connexion au site** : obligatoire, avec les [deux rôles](#comptes-et-droits). Les droits sont vérifiés par le serveur, pas seulement cachés dans la page. Mots de passe des comptes en empreinte scrypt, blocage 15 minutes après 5 essais ratés, session fermée après 30 minutes sans activité.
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
