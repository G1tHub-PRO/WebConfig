# Serveur API WebConfig

Serveur Node.js qui reçoit des requêtes HTTP (JSON), se connecte en **SSH** aux switchs Cisco 2960 Plus et leur envoie les commandes IOS.

Il est appelé par le serveur web, jamais directement par le navigateur.

## Installation

Sur le serveur : `./install.sh` à la racine du projet, voir [docs/installation.md](../docs/installation.md).

En résumé, avec Node.js 20 ou plus récent :

```bash
cd api
npm install
cp .env.example .env     # puis remplir .env (mot de passe SSH...)
npm start                # ou "npm run dev" pour redémarrer à chaque modification
```

La liste des switchs est dans [`config/switchs.json`](config/switchs.json) (nom + IP, **sans mot de passe**).
Les identifiants sont uniquement dans `.env`, qui n'est jamais commité.

## Tester sans switch : le simulateur

Un faux switch SSH imite la CLI d'un 2960 Plus (prompt, modes configuration, VLAN, ports, `show`...).

```bash
# Terminal 1 : faux switch sur 127.0.0.1:2222
npm run simulateur

# Terminal 2 : l'API branchée sur le faux switch
# dans .env : SSH_PORT=2222 et FICHIER_SWITCHS=config/switchs.simulateur.json
npm start
```

Les tests automatiques utilisent aussi ce simulateur, avec une vraie connexion SSH :

```bash
npm test
```

## Routes

Si `API_KEY` est remplie dans le `.env` (l'installeur la génère), toutes les routes (sauf `/api/sante`) demandent l'en-tête `X-API-Key: <API_KEY>`. Les exemples `curl` ci-dessous sont pour le développement : en production l'API n'écoute que sur `127.0.0.1` et seul le site l'appelle.
`:nom` est le nom du switch dans `config/switchs.json` (ex. `SW1`).

| Méthode | Route | Rôle | Commandes IOS |
|---|---|---|---|
| GET | `/api/sante` | Vérifier que le serveur tourne | aucune |
| GET | `/api/switchs` | Liste des switchs | aucune |
| GET | `/api/switchs/:nom/infos` | Voir les infos | `show version`, `show ip interface brief`, `show vlan brief` |
| GET | `/api/switchs/:nom/config` | Voir la configuration | `show running-config` |
| GET | `/api/switchs/:nom/ports` | Vitesse et utilisation des ports (`?interface=Fa0/5` pour un seul) | `show interfaces status`, `show interfaces` |
| POST | `/api/switchs/:nom/vlans` | Créer un VLAN | `vlan <id>`, `name <nom>` |
| PATCH | `/api/switchs/:nom/interfaces` | Configurer une interface | `interface …`, `switchport …`, `description …`, `shutdown` |
| POST | `/api/switchs/:nom/sauvegarder` | Sauvegarder la config | `write memory` |
| GET | `/api/protections` | Ports et VLAN protégés, VLAN de gestion | aucune |
| POST | `/api/switchs` | Ajouter un switch (`nom`, `ip`, `utilisateur`, `motDePasse`, `description`, `protocole` : `"ssh"` par défaut ou `"telnet"`) : la connexion est testée avant d'enregistrer. En Telnet (port `TELNET_PORT`, 23), tout passe **en clair** : à réserver aux switchs sans SSH | `show version` |
| DELETE | `/api/switchs/:nom` | Retirer un switch de la baie (rien n'est envoyé au switch). Ajouté depuis le web : effacé avec ses identifiants. Venant de `config/switchs.json` : son nom est noté dans `data/switchs-retires.json` (pour le remettre, l'enlever de ce fichier et redémarrer l'API) | aucune |
| DELETE | `/api/switchs/:nom/vlans/:id` | Supprimer un VLAN | `no vlan <id>` |
| POST | `/api/switchs/:nom/commandes` | Console : `{ "commandes": "show vlan\nconf t\n..." }`, filtrées (voir plus bas) | celles envoyées |
| POST | `/api/switchs/:nom/config/apercu` | Édition de la running-config : `{ ancienne, nouvelle }` → lignes qui seraient envoyées | aucune |
| POST | `/api/switchs/:nom/config` | Édition de la running-config : envoie **seulement les lignes changées** (409 si la config a changé depuis sa lecture) | lignes changées |
| GET | `/api/switchs/:nom/debits` | Débits **en temps réel** : flux Server-Sent Events, un message toutes les `DEBITS_PERIODE_MS` (2 s), calculé sur les compteurs d'octets. Une session SSH reste ouverte par switch tant qu'une page le regarde | `show interfaces counters` |
| GET | `/api/switchs/:nom/ponts` | Détecter les **boucles** : deux ports qui reçoivent les BPDU du même switch voisin (deux câbles vers lui), port en rôle backup (relié à un autre port du même switch), port bloqué par le spanning-tree, port coupé pour boucle (err-disabled `loopback` ou `storm-control`). Un switch branché normalement n'est **pas** signalé. Chaque boucle donne le port à couper (`aCouper`, jamais un port protégé) : le couper avec `PATCH /interfaces` et `"active": false` | `show interfaces status`, `show spanning-tree detail`, `show interfaces status err-disabled` |
| POST | `/api/switchs/:nom/ponts/reactiver` | `{ "port": "Fa0/7" }` : remet en service un port coupé | `shutdown` puis `no shutdown` |
| PATCH | `/api/switchs/:nom/systeme` | `hostname`, `gestion: { ip, masque }`, `passerelle`, `banniere` | `hostname`, `interface Vlan99` + `ip address`, `ip default-gateway`, `banner motd` |

Le simulateur (`npm run simulateur`) répond aussi en Telnet sur le port 2323 (`TELNET_PORT=2323` dans le `.env` pour l'essayer).

Pour essayer la détection sans matériel, le simulateur a un switch normal sur Fa0/7 (pas d'alerte) et deux câbles vers le même switch sur Fa0/13 et Fa0/15 (boucle : le spanning-tree bloque Fa0/15).

Les modifications ne sont **pas sauvegardées automatiquement** : appeler `/sauvegarder` pour qu'elles survivent à un redémarrage du switch.

### Exemples

```bash
# Infos du switch
curl http://172.20.220.10:3000/api/switchs/SW1/infos

# Créer le VLAN 10
curl -X POST -H "Content-Type: application/json" \
     -d '{"id": 10, "nom": "ELEVES"}' \
     http://172.20.220.10:3000/api/switchs/SW1/vlans

# Mettre Fa0/5 en access dans le VLAN 10
curl -X PATCH -H "Content-Type: application/json" \
     -d '{"interface": "Fa0/5", "mode": "access", "vlan": 10, "description": "PC salle 12", "active": true}' \
     http://172.20.220.10:3000/api/switchs/SW1/interfaces

# Passer Gi0/2 en trunk
curl -X PATCH -H "Content-Type: application/json" \
     -d '{"interface": "Gi0/2", "mode": "trunk", "vlansAutorises": [10, 20, 99], "vlanNatif": 99}' \
     http://172.20.220.10:3000/api/switchs/SW1/interfaces

# Vitesse et utilisation du port Fa0/1
curl "http://172.20.220.10:3000/api/switchs/SW1/ports?interface=Fa0/1"
```

Réponse de `/ports` (un élément par port) :

```json
{
  "port": "Fa0/1", "description": "PC salle 12", "statut": "connected", "vlan": "10",
  "duplex": "a-full", "vitesse": "a-100", "type": "10/100BaseTX",
  "debitEntreeBps": 815000, "debitSortieBps": 342000,
  "utilisationEntreePct": 0.82, "utilisationSortiePct": 0.34,
  "chargeRx": "2/255", "chargeTx": "1/255",
  "erreursEntree": 3, "erreursCrc": 2, "erreursSortie": 0, "collisions": 0
}
```

`a-full` / `a-100` : valeurs négociées automatiquement. Les débits sont des moyennes sur 5 minutes calculées par le switch.

### Champs pour configurer une interface

| Champ | Valeurs | Remarque |
|---|---|---|
| `interface` | `Fa0/1` à `Fa0/24`, `Gi0/1`, `Gi0/2` | obligatoire, `FastEthernet0/1` accepté |
| `mode` | `access` ou `trunk` | |
| `vlan` | 1 à 1001 | avec `mode: "access"` |
| `vlansAutorises` | liste de VLAN | avec `mode: "trunk"` |
| `vlanNatif` | numéro de VLAN | avec `mode: "trunk"` |
| `description` | 80 caractères max, sans accent ni `?` | `""` efface la description |
| `active` | `true` / `false` | `no shutdown` / `shutdown` |

### Codes de réponse

| Code | Signification |
|---|---|
| 200 / 201 | OK |
| 400 | Donnée invalide (le message dit laquelle) |
| 401 | Clé d'API absente ou fausse (seulement si `API_KEY` est remplie) |
| 403 | Port ou VLAN protégé |
| 404 | Switch ou route inconnus |
| 409 | La running-config a changé entre sa lecture et l'envoi des modifications |
| 422 | Le switch a refusé une commande (`% Invalid input…`), sortie dans `details` |
| 502 | Problème SSH (switch injoignable, mot de passe refusé…) |
| 504 | Le switch n'a pas répondu à temps |

## Sécurité

- **Pas d'injection de commandes IOS** : chaque valeur est vérifiée par une liste blanche ([`src/validation.js`](src/validation.js)) avant d'être mise dans une commande. Retours à la ligne, `?`, `;`, ports inexistants, VLAN hors limites et champs inconnus sont refusés.
- **Ports et VLAN protégés** (`INTERFACES_PROTEGEES`, `VLAN_PROTEGES` dans `.env`) : par défaut Fa0/24 (lien vers le serveur API), Gi0/1 (uplink) et les VLAN 1 et 99 (management). L'API ne peut donc pas couper son propre accès.
- **Écoute locale et clé d'API** : l'API écoute sur `127.0.0.1` par défaut (`HOTE_ECOUTE`) et l'installeur génère `API_KEY`, la même que dans `web/.env`. Seul le serveur web, sur la même machine, peut donc l'appeler.
- **Console filtrée** ([`src/cisco/filtre.js`](src/cisco/filtre.js)) : en mode exec, seules `show`, `ping`, `traceroute` et `configure terminal` passent. En config, tout passe sauf une liste de commandes dangereuses : `reload`, `erase`, `delete`, `copy`, `write`, `boot`, `username`, `enable`, `line`, `crypto`, `aaa`, `alias`, `vtp`, `ip ssh`… Les abréviations IOS sont reconnues (`rel` = `reload`). Les ports et VLAN protégés restent intouchables (`interface`, `interface range`, `vlan`, `switchport access vlan`). Si une seule ligne est refusée, **rien** n'est envoyé. La même vérification s'applique à l'édition de la running-config.
- **Switchs ajoutés depuis le web** : leurs identifiants SSH sont gardés dans `data/switchs-ajoutes.json` (ignoré par git, créé avec les droits `600` : lisible par le seul compte du service). Le mot de passe n'est jamais renvoyé par l'API. Il est en clair dans ce fichier : protéger le serveur API en conséquence.
- **Une seule session à la fois par switch** ([`src/ssh/file-attente.js`](src/ssh/file-attente.js)) pour éviter deux `configure terminal` simultanés.

## Organisation du code

```
api/
├── config/switchs.json          liste des switchs (sans mot de passe)
├── data/                        créé au 1er ajout depuis le web (hors git, droits 700/600)
├── simulateur/                  faux switch SSH pour développer et tester
├── src/
│   ├── server.js                point d'entrée (lit le .env, démarre)
│   ├── app.js                   application Express
│   ├── config.js                lecture du .env et de switchs.json
│   ├── validation.js            contrôle des données reçues
│   ├── erreurs.js               erreurs avec leur code HTTP
│   ├── routes/switchs.js        les routes
│   ├── cisco/commandes.js       construction des commandes IOS
│   ├── cisco/analyse.js         lecture des sorties "show" -> JSON
│   ├── cisco/filtre.js          filtre des commandes de la console
│   ├── cisco/difference.js      lignes changées entre deux running-config
│   ├── cisco/ponts.js           détection des boucles
│   ├── switchs-ajoutes.js       switchs ajoutés depuis le web (data/, hors git)
│   ├── debits.js                débits en temps réel (session SSH gardée ouverte)
│   ├── session.js               SSH ou Telnet selon le switch
│   ├── ssh/connexion.js         connexion SSH (ssh2)
│   ├── telnet/connexion.js      connexion Telnet (négociation, Username/Password)
│   ├── ssh/dialogue.js          envoi des commandes, attente du prompt
│   ├── ssh/file-attente.js      une session à la fois par switch
│   └── middlewares/             clé d'API, gestion des erreurs
└── test/                        tests (npm test)
```

Pour ajouter une API : une fonction dans `cisco/commandes.js`, éventuellement une fonction d'analyse dans `cisco/analyse.js`, la route dans `routes/switchs.js`, et un test.

## Dépannage

- **`Handshake failed` / `no matching key exchange`** : le switch propose des algorithmes SSH que ssh2 ne connaît pas. Les algorithmes anciens courants sont déjà ajoutés dans [`src/ssh/connexion.js`](src/ssh/connexion.js) ; vérifier sur le switch `show ip ssh` (version 2.0, clé RSA 2048).
- **`authentification SSH refusée`** : vérifier `SSH_UTILISATEUR` / `SSH_MOT_DE_PASSE` et `username api-admin privilege 15 secret …` sur le switch.
- **`refuse la connexion SSH`** : vérifier sur le switch que SSH est activé (`show ip ssh`) et que les lignes VTY acceptent SSH (`transport input ssh`).
- **`mode utilisateur (prompt ">")`** : le compte n'a pas le privilège 15.
