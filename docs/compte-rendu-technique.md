# Compte rendu technique : WebConfig

Ce document explique comment WebConfig fonctionne : comment les programmes communiquent entre eux, comment l'API parle aux switchs Cisco 2960 Plus, comment le serveur web relaie tout cela au navigateur, puis comment chaque fonctionnalité marche de bout en bout.

Il décrit le code de la branche `main` au 17 décembre 2026. Les schémas sont des images générées avec PlantUML (sources dans [`docs/diagrams/`](diagrams/), fichiers `cr-*.puml`).

## Sommaire

1. [Vue d'ensemble](#1-vue-densemble)
2. [Les trois programmes et leurs rôles](#2-les-trois-programmes-et-leurs-rôles)
3. [Communication API ↔ switchs (SSH)](#3-communication-api--switchs-ssh)
4. [Organisation interne du serveur API](#4-organisation-interne-du-serveur-api)
5. [Communication serveur web ↔ API](#5-communication-serveur-web--api)
6. [Communication navigateur ↔ serveur web (Apache)](#6-communication-navigateur--serveur-web-apache)
7. [Trajet complet d'une requête](#7-trajet-complet-dune-requête)
8. [Fonctionnement de chaque fonctionnalité](#8-fonctionnement-de-chaque-fonctionnalité)
9. [Sécurité](#9-sécurité)
10. [Tests et simulateur](#10-tests-et-simulateur)
11. [Limites connues et suites possibles](#11-limites-connues-et-suites-possibles)
12. [Annexe : liste des routes de l'API](#annexe--liste-des-routes-de-lapi)

---

## 1. Vue d'ensemble

WebConfig permet de configurer un ou plusieurs switchs Cisco 2960 Plus depuis un navigateur, sans taper de commandes IOS. La page dessine la baie réseau vue de face : chaque switch avec ses ports, ses LED et des cordons de la couleur de leur VLAN.

![Architecture de WebConfig](images/cr-architecture.png)

Tout tourne sur **une seule machine Linux** (le serveur LAMP, `172.20.220.10`) :

| Élément | Écoute sur | Rôle |
|---|---|---|
| Apache | port 80, ouvert au réseau | Porte d'entrée : reçoit les navigateurs et transmet tout au serveur web (reverse proxy) |
| Serveur web Node.js (`web/`) | `127.0.0.1:8080` (machine seule) | Sert la page (HTML, CSS, JS) et relaie les appels `/api/...` vers l'API |
| Serveur API Node.js (`api/`) | port 3000 | Seul programme qui parle aux switchs, en SSH |
| Switchs SW1, SW2 | `172.20.220.11`, `.12` (VLAN 99) | Reçoivent les commandes IOS |

Plan d'adressage : réseau `172.20.0.0/16`, passerelle `172.20.1.1`, seule la plage `172.20.220.X` est utilisée par le projet.

Technologies : Node.js 20 ou plus, Express 5, la librairie `ssh2` pour le SSH, `dotenv` pour lire les fichiers `.env`. La page est en HTML/CSS/JavaScript sans framework. WebConfig n'utilise ni PHP ni MySQL, même si la machine a un LAMP complet.

## 2. Les trois programmes et leurs rôles

On a volontairement séparé le travail en couches qui ne se parlent que par HTTP :

- **Le navigateur** affiche et réagit aux clics. Il ne connaît ni les switchs ni le SSH. Il appelle seulement des adresses `api/...` sur le serveur qui lui a donné la page.
- **Le serveur web** ne fait aucune logique réseau. Il sert les fichiers de `web/public/` et relaie vers l'API une liste fermée de routes. Il garde aussi un petit fichier partagé, les couleurs des VLAN.
- **Le serveur API** fait tout le travail : il vérifie les demandes, les traduit en commandes IOS, se connecte aux switchs en SSH, lit leurs réponses et les renvoie en JSON.

Pourquoi deux serveurs Node au lieu d'un ? L'API peut être utilisée seule (avec `curl`, un script, un autre client) et testée sans interface. Le serveur web, lui, reste simple et peut être remplacé sans toucher au code qui parle aux switchs.

## 3. Communication API ↔ switchs (SSH)

C'est la partie la plus délicate, car un switch Cisco n'a pas d'API : il faut « taper » des commandes dans son terminal comme un humain et lire ce qu'il affiche.

### 3.1 Connexion (`api/src/ssh/connexion.js`)

- La librairie `ssh2` ouvre une connexion SSH v2 sur le port 22 du switch, avec l'utilisateur `api-admin` (privilège 15) et le mot de passe lu dans `api/.env`.
- L'IOS 15 des 2960 Plus ne propose que des algorithmes anciens (`diffie-hellman-group14-sha1`, `ssh-rsa`, `aes128-cbc`...). `ssh2` les refuse par défaut : on les **ajoute** à la liste, en gardant les algorithmes modernes prioritaires.
- On ouvre un *shell* interactif avec un terminal très large (511 colonnes) pour que le switch ne coupe pas les longues lignes.
- Les erreurs réseau sont traduites en messages lisibles : mot de passe refusé, switch qui ne répond pas (504), connexion refusée ou réseau injoignable (502).

### 3.2 Dialogue avec le terminal (`api/src/ssh/dialogue.js`)

Le principe : on envoie une commande, puis on lit tout ce que le switch renvoie **jusqu'à revoir le prompt** (`SW1#`, `SW1(config)#`, `SW1(config-if)#`...). Ce qui est entre les deux est la sortie de la commande.

1. Attendre le premier prompt après la bannière. Si rien n'arrive en 2 s, on envoie un retour à la ligne (certains IOS attendent Entrée).
2. Envoyer `terminal length 0` pour désactiver la pagination (`--More--`), sinon les `show` longs seraient coupés.
3. Pour chaque commande : l'écrire, attendre l'écho de la commande puis le prompt, nettoyer la sortie (retours chariot, séquences ANSI, écho, prompt).
4. Si la sortie contient `% Invalid input`, `% Incomplete command`, etc., on arrête tout, on envoie `end` pour ne pas laisser le switch en mode configuration, et on renvoie une erreur 422 qui dit quelle commande a été refusée et lesquelles étaient déjà passées.
5. Si le prompt est `SW1>` (mode utilisateur), on signale que le compte SSH n'a pas le privilège 15.
6. Chaque attente a un délai maximum (`SSH_DELAI_MS`, 15 s par défaut).

Ce module ne dépend pas de `ssh2` : il travaille sur n'importe quel flux, ce qui permet de le tester avec un faux switch. `DEBUG_SSH=1` affiche dans le terminal tout ce que le switch envoie, pour diagnostiquer.

### 3.3 Une requête à la fois par switch (`api/src/ssh/file-attente.js`)

Deux demandes vers le **même** switch passent l'une après l'autre : on n'aura jamais deux `configure terminal` mélangés. Des switchs **différents** sont traités en parallèle.

Pour les requêtes normales, la connexion est ouverte puis fermée à chaque requête (simple et suffisant pour quelques switchs). Seuls les débits en temps réel gardent une session ouverte (voir 8.4).

### 3.4 Traduction JSON ↔ IOS

- `cisco/commandes.js` construit les commandes à partir de données déjà validées. Exemple pour un port en accès : `configure terminal`, `interface FastEthernet0/5`, `switchport mode access`, `switchport access vlan 10`, `end`.
- `cisco/analyse.js` transforme les sorties texte des `show` en JSON : `show version` (modèle, IOS, numéro de série, uptime), `show ip interface brief`, `show vlan brief`, `show interfaces status`, `show interfaces` (compteurs, erreurs, bande passante), `show interfaces counters` (octets, pour les débits).

L'API n'envoie **jamais** `write memory` d'elle-même : les changements restent dans la running-config jusqu'à ce que l'utilisateur clique sur « write memory ».

## 4. Organisation interne du serveur API

![Modules du serveur API](images/cr-couches-api.png)

| Fichier | Rôle |
|---|---|
| `server.js` | Point d'entrée : lit la config, prépare le SSH avec la file d'attente et la surveillance des débits, démarre Express |
| `config.js` | Lit `api/.env`, `config/switchs.json`, puis ajoute les switchs de `data/switchs-ajoutes.json` et enlève ceux de `data/switchs-retires.json` |
| `app.js` | Application Express : JSON (200 ko max), journal des requêtes, `/api/sante`, clé d'API, routes, gestion des erreurs |
| `middlewares/auth.js` | Vérifie l'en-tête `X-API-Key` si `API_KEY` est remplie (comparaison en temps constant). Vide = pas de clé |
| `routes/switchs.js` | Une fonction par route (voir l'annexe) |
| `validation.js` | Listes blanches : noms de ports, numéros de VLAN, noms, IP, descriptions. Tout champ inconnu est refusé |
| `cisco/filtre.js` | Filtre des commandes tapées dans la console web |
| `cisco/difference.js` | Compare deux running-config et calcule les lignes à envoyer |
| `debits.js` | Débits en temps réel |
| `switchs-ajoutes.js` | Lecture et écriture des switchs ajoutés ou retirés depuis le web |
| `erreurs.js`, `middlewares/erreurs.js` | Chaque erreur porte son code HTTP, transformé en réponse `{ "erreur": "..." }` |

Codes d'erreur utilisés, que la page sait interpréter :

| Code | Signification |
|---|---|
| 400 | Données invalides (VLAN 5000, port inconnu, champ en trop...) |
| 403 | Action interdite volontairement (port ou VLAN protégé, commande bloquée) |
| 404 | Switch ou route inconnus |
| 409 | La config du switch a changé pendant l'édition |
| 422 | Le switch a refusé une commande (`% Invalid input`) |
| 502 | SSH impossible (refusé, mot de passe faux, réseau) |
| 504 | Le switch n'a pas répondu à temps |

## 5. Communication serveur web ↔ API

Le serveur web (`web/src/app.js`) relaie les appels du navigateur vers l'API (`API_URL`, par défaut `http://127.0.0.1:3000`).

- **Liste blanche** : seules les routes prévues passent (méthode + chemin vérifiés par expressions régulières). Tout le reste renvoie 404 sans contacter l'API.
- **Clé d'API** : si elle est activée, c'est le serveur web qui ajoute l'en-tête `X-API-Key`. Le navigateur ne la voit jamais.
- **Réponse transmise telle quelle** : même code HTTP, même JSON, pour que les messages d'erreur de l'API arrivent jusqu'à l'utilisateur.
- **Délai** : 60 s max par requête (`API_DELAI_MS`). Si l'API est arrêtée, le message dit « Serveur API injoignable : est-il démarré ? ».
- **Flux en continu** : la route des débits est relayée morceau par morceau, sans délai max, et la connexion vers l'API est coupée dès que la page se ferme.

Le serveur web a aussi ses propres routes `GET` et `PUT /preferences/couleurs-vlan`, qui lisent et écrivent `web/data/preferences.json`. Ce fichier est sur le serveur (et non dans le navigateur) pour que toute l'équipe voie les mêmes couleurs.

## 6. Communication navigateur ↔ serveur web (Apache)

Apache est déjà installé sur la machine LAMP. Il écoute sur le port 80 et transmet toutes les requêtes à Node (`web/apache/webconfig.conf`) :

```apache
ProxyRequests Off
ProxyPreserveHost On
ProxyTimeout 90
ProxyPass        / http://127.0.0.1:8080/ flushpackets=on
ProxyPassReverse / http://127.0.0.1:8080/
```

- `ProxyTimeout 90` : un `show interfaces` sur un vrai switch peut prendre plusieurs secondes.
- `flushpackets=on` : les débits en temps réel arrivent tout de suite, sans être retenus par Apache.
- Node n'écoute que sur `127.0.0.1` : on ne peut pas le joindre sans passer par Apache.
- Une variante permet de mettre WebConfig dans un sous-dossier (`/webconfig/`) d'un site existant ([installation-web.md](installation-web.md)).

Côté page, `web/public/js/api.js` regroupe tous les appels (`fetch('api/switchs/...')`). Le chemin est relatif, donc la page fonctionne aussi dans un sous-dossier. Le serveur web envoie aussi des en-têtes de sécurité : `Content-Security-Policy` (la page ne charge que ses propres fichiers), `X-Content-Type-Options`, `Referrer-Policy`.

## 7. Trajet complet d'une requête

Exemple : l'utilisateur met le port Fa0/5 de SW1 dans le VLAN 10.

![Trajet complet d'une requête](images/cr-sequence-requete.png)

En résumé : **navigateur → Apache → serveur web (liste blanche) → API (clé, validation, protections, traduction IOS) → file d'attente → SSH → switch**, puis la réponse refait le chemin inverse. La page relit ensuite les ports pour afficher l'état réel du switch, et non ce qu'elle suppose.

## 8. Fonctionnement de chaque fonctionnalité

![Interface web](images/interface-web.png)

### 8.1 Ouverture de la page et construction de la baie

![Ouverture de la page](images/cr-sequence-demarrage-page.png)

1. `theme-initial.js` applique le thème avant l'affichage (pas de flash noir).
2. La page charge les couleurs des VLAN, les ports et VLAN protégés (`GET /api/protections`), puis la liste des switchs (`GET /api/switchs`, sans aucune connexion SSH).
3. Chaque switch est interrogé **en parallèle** (`GET /infos` puis `GET /ports`). La façade est dessinée d'après les ports que le switch annonce : un 24 ports, un 8 ports ou un 48 ports ont chacun la bonne façade.
4. Les switchs qui ne répondent pas sont cachés. Un bouton « N switchs inaccessibles » les montre, avec l'erreur en info-bulle.
5. Le premier switch qui répond devient le switch choisi. Ses ports sont relus toutes les 30 s si l'onglet est visible (bouton « Relire les ports » pour le faire tout de suite).

### 8.2 Voir les infos et la façade

- **Fiche du switch** (clic sur l'étiquette du nom) : modèle, version IOS, numéro de série, uptime, interfaces IP, VLAN. Route `GET /infos` (`show version`, `show ip interface brief`, `show vlan brief`).
- **Façade** (`facade.js`) : ports impairs en haut, pairs en bas, uplinks (Gi0/1, Gi0/2) à part, port console. Les cordons partent vers le passe-câbles du haut ou du bas pour ne jamais cacher un port. Blanc rayé = port en trunk.
- **LED** (`leds.js`) : même logique qu'un vrai 2960 Plus. Le bouton MODE change ce que montrent les LED de port :
  - STAT : verte = lien, clignote = trafic (plus vite si le port est chargé), orange = port bloqué ;
  - DUPLX : verte = full duplex ;
  - SPEED : éteinte = 10 Mb/s, verte = 100 Mb/s, clignote = 1000 Mb/s.
- **LED SYST** : clignote pendant chaque dialogue SSH, orange si le switch ne répond pas.

### 8.3 Ports : vitesse, utilisation et configuration

- **Lecture** : `GET /ports` envoie `show interfaces status` et `show interfaces`, puis fusionne les deux en une entrée par port : statut, VLAN, vitesse, duplex, description, compteurs, erreurs, bande passante.
- **Configuration** : la fiche d'un port propose mode (access / trunk), VLAN, VLAN autorisés et natif en trunk, description, activé / shutdown. La page montre les commandes IOS **avant** l'envoi. Route `PATCH /interfaces`.
- **Plusieurs ports à la fois** : Ctrl + clic (Cmd + clic sur Mac) ajoute un port à la sélection. Les mêmes réglages sont envoyés port par port. Un port refusé (protégé, par exemple) n'empêche pas les autres, et la page dit combien ont réussi.
- **Shutdown** : couper un port demande de maintenir le bouton 1,2 s, pour éviter un clic de travers.
- **Protections** : Fa0/24 (lien vers le serveur API) et Gi0/1 (uplink) ne peuvent pas être modifiés, et aucun port ne peut être mis dans le VLAN 1 ou 99. Réglable dans `api/.env` (`INTERFACES_PROTEGEES`, `VLAN_PROTEGES`). L'API refuse avec un 403 et la page grise ces ports.

### 8.4 Débits en temps réel (toutes les 2 s)

Les débits de `show interfaces` sont des moyennes IOS sur 5 minutes : trop lentes pour voir un téléchargement commencer. WebConfig lit donc les compteurs d'octets bruts et calcule lui-même :

> débit (bit/s) = (octets maintenant − octets avant) × 8 / secondes écoulées

![Débits en temps réel](images/cr-sequence-debits.png)

- Le navigateur ouvre un flux **Server-Sent Events** (`EventSource`) sur `GET /debits`. C'est une connexion HTTP qui reste ouverte et dans laquelle le serveur écrit un message à chaque mesure.
- L'API garde **une seule session SSH par switch**, partagée par toutes les pages qui le regardent, et envoie `show interfaces counters` toutes les 2 s (`DEBITS_PERIODE_MS`).
- Une ligne vide est envoyée toutes les 15 s pour que la connexion ne soit pas coupée par Apache.
- La page garde les 60 dernières mesures (environ 2 minutes) et trace une courbe entrée / sortie dans la fiche du port. Les LED clignotent selon l'utilisation réelle.
- Quand l'onglet est caché ou qu'on change de switch, le flux est fermé. Après le départ du dernier abonné, l'API attend 10 s puis ferme la session SSH.
- En cas d'erreur, les essais sont espacés (2 s, 4 s, 8 s... jusqu'à 30 s). Le navigateur se reconnecte seul.

### 8.5 VLAN : créer, supprimer, couleurs

- **Créer** : formulaire « numéro + nom » sous la liste des VLAN. Route `POST /vlans` (`vlan 30`, `name IMPRIMANTES`). VLAN 1 et 99 refusés.
- **Supprimer** : croix à côté du VLAN, en maintenant appuyé 1 s. Route `DELETE /vlans/:id` (`no vlan 30`). Les ports encore dans ce VLAN deviennent inactifs : la page le signale.
- **Couleur du cordon** : clic sur la bobine d'un VLAN, roue des couleurs (`roue.js`) : l'angle donne la teinte, la distance au centre la saturation, un curseur la luminosité, et on peut taper un code `#RRGGBB`. La couleur est enregistrée sur le serveur web (`PUT /preferences/couleurs-vlan`), donc la même pour toute l'équipe. Par défaut, ce sont les couleurs des cordons RJ45 du commerce.

### 8.6 Modifier la configuration : la console à 3 modes

Le port CONSOLE de la façade ouvre une fenêtre à quatre onglets (`console.js`). Le premier sert à lire, les trois autres sont les trois façons de modifier la configuration.

**Lire** : la running-config colorée (`GET /config`). Les noms d'interfaces sont des liens qui ouvrent la fiche du port.

**Mode 1, Éditer** : on modifie directement le texte de la running-config. Seules les lignes changées sont envoyées.

![Édition de la running-config](images/cr-sequence-edition-config.png)

- `difference.js` découpe la config en blocs (une ligne parent comme `interface Fa0/5` et ses lignes indentées), compare l'ancienne et la nouvelle version, et produit les commandes : une ligne ajoutée est envoyée, une ligne retirée devient `no ...`, une valeur unique (`hostname`, `description`, `switchport access vlan`...) est simplement remplacée.
- Un aperçu montre les lignes qui partiront (`POST /config/apercu`, rien n'est envoyé).
- À l'envoi (maintenir 1 s), l'API relit la config du switch. Si quelqu'un l'a modifiée entre temps, elle refuse (409) au lieu d'écraser son travail.
- Les lignes produites passent aussi par le filtre de la console (mode 2).
- On ne peut pas supprimer un port physique, et la bannière se change dans l'onglet Réglages.

**Mode 2, Commandes** : on tape des commandes IOS comme dans un terminal (Ctrl + Entrée pour envoyer). Route `POST /commandes`. Elles sont filtrées avant d'être envoyées :

![Filtre des commandes](images/cr-activite-filtre.png)

- En mode exec, seules `show`, `ping`, `traceroute` et `configure terminal` passent.
- En mode config, tout passe sauf une liste de commandes dangereuses : redémarrage et effacement (`reload`, `erase`, `delete`, `write`, `copy`, `boot`), accès au switch (`username`, `enable`, `line`, `crypto`, `aaa`), contournement du filtre (`alias`, `macro`, `tclsh`), `vtp` (peut effacer tous les VLAN), `snmp-server`, `ip ssh`...
- Les abréviations IOS sont reconnues (`rel` = `reload`, `int` = `interface`), ainsi que les plages (`interface range fa0/20 - 24`).
- Les ports et VLAN protégés restent intouchables.
- Si une seule ligne est refusée, **rien** n'est envoyé, et le message donne le numéro de ligne et la raison.
- Si on finit en mode config, l'API ajoute `end`.

**Mode 3, Réglages** : formulaires pour le nom du switch, l'IP de gestion (interface VLAN 99), la passerelle et la bannière. Route `PATCH /systeme`. L'IP de gestion est changée en dernier, car la session SSH se coupe alors : l'API considère cette coupure comme normale, met à jour l'IP si le switch a été ajouté depuis le web, et sinon rappelle de corriger `config/switchs.json`. Changer l'IP demande de maintenir le bouton.

### 8.7 Sauvegarder (write memory)

Toutes les modifications restent dans la running-config : un redémarrage les ferait perdre. L'en-tête affiche « N modif. pas encore dans la startup-config ». Le bouton « write memory » doit être maintenu 1 s, puis envoie `write memory` (`POST /sauvegarder`).

### 8.8 Ajouter et retirer un switch

![Ajout et retrait d'un switch](images/cr-sequence-ajout-switch.png)

- **Ajouter** : l'emplacement vide en bas de la baie ouvre un formulaire (nom, IP, utilisateur et mot de passe SSH, description). L'API teste d'abord la connexion avec `show version` : un switch injoignable n'est pas enregistré. Les identifiants sont gardés dans `api/data/switchs-ajoutes.json`, sur le serveur API, avec les droits 600 et hors du dépôt git. Le mot de passe n'est jamais renvoyé à la page. Un onglet Telnet est présent mais marqué « en construction ».
- **Retirer** : bouton sur l'unité, à maintenir 1,2 s, puis fenêtre de confirmation. Rien n'est envoyé au switch : WebConfig arrête seulement de le gérer. Un switch ajouté depuis le web est effacé avec ses identifiants. Un switch de `config/switchs.json` est noté dans `data/switchs-retires.json` (on ne modifie pas le fichier du dépôt pour éviter les conflits au `git pull`).

### 8.9 Recherche d'un port

La loupe de l'en-tête (raccourci `/`) accepte un numéro (`5`), un nom (`fa0/5`), un VLAN (`vlan 10` ou `v10`) ou un bout de description (`salle 12`). Les ports trouvés sont entourés, les autres assombris. Entrée ouvre la fiche du premier, Échap ferme. Tout se fait dans la page, sans nouvel appel à l'API.

### 8.10 Tuto pas à pas (F1)

`tuto.js` montre chaque élément de la page un par un dans une bulle, en éclairant l'élément et en assombrissant le reste (18 étapes). Il s'ouvre seul à la première visite, une fois la façade dessinée, puis avec F1 ou le bouton « ? ». Flèches gauche / droite pour naviguer, Échap pour quitter. Une étape dont l'élément n'est pas affiché est sautée. Le fait d'avoir vu le tuto est gardé dans le navigateur (`localStorage`).

### 8.11 Thèmes, disposition et journal

- **Thèmes** (`theme.js`) : sombre (baie noire), clair (baie gris clair, la couleur des vraies baies de brassage) ou système (suit le réglage de l'appareil). Choix gardé dans le navigateur. La console reste toujours sombre, comme un terminal.
- **Disposition** (`disposition.js`) : le bouton « Disposition » permet de déplacer les blocs (baie, fiche, VLAN, journal) par glisser-déposer ou au clavier, et de choisir leur largeur (1/3, 1/2, 2/3, toute la ligne). Gardé dans le navigateur.
- **Journal** (`journal.js`) : tout ce qui est fait est écrit en bas de page comme un message syslog Cisco, par exemple `%VLAN-5-CREE: VLAN 30 (IMPRIMANTES) créé sur SW1`, avec les niveaux IOS (3 = erreur, 5 = notification, 6 = information).
- **Maintenir pour confirmer** (`interactions.js`) : les actions risquées (write memory, shutdown, suppression de VLAN, envoi de config, retrait de switch, changement d'IP) ne partent que si on garde le bouton appuyé, à la souris, au doigt ou au clavier.

### 8.12 En cours : détection des ponts et boucles

Une fonctionnalité de détection des ponts et des boucles entre switchs est en cours de développement. Elle n'est pas encore sur `main` et n'est donc pas décrite ici.

## 9. Sécurité

| Mesure | Où |
|---|---|
| Aucun mot de passe dans le code ni dans le dépôt (public) : tout est dans les `.env`, ignorés par git | `api/.env.example`, `web/.env.example` |
| Toute donnée reçue est validée par liste blanche avant de devenir une commande IOS : aucun texte libre ne peut glisser une deuxième commande | `validation.js` |
| Ports et VLAN protégés (lien vers le serveur, uplink, VLAN 1 et 99) | `.env`, routes, filtre |
| Commandes dangereuses bloquées dans la console et l'édition | `cisco/filtre.js` |
| Une seule requête à la fois par switch | `ssh/file-attente.js` |
| Pas de sauvegarde automatique : `write memory` est un geste volontaire | routes, page |
| Le navigateur ne parle qu'au serveur web, qui ne relaie que les routes prévues | `web/src/app.js` |
| Clé d'API facultative, gardée côté serveur | `X-API-Key` |
| Node n'écoute que sur `127.0.0.1` derrière Apache | `web/.env` |
| La page ne charge que ses propres fichiers (CSP) et construit le HTML sans injection (`textContent`) | `web/src/app.js`, `dom.js` |
| Identifiants des switchs ajoutés : fichier en droits 600, jamais renvoyés à la page | `switchs-ajoutes.js` |

Points à connaître : l'API n'a pas d'authentification des utilisateurs (toute personne qui ouvre la page peut configurer les switchs ; on peut protéger la page par mot de passe dans Apache, voir [installation-web.md](installation-web.md)). La clé d'hôte SSH des switchs n'est pas vérifiée. Les mots de passe des switchs ajoutés sont en clair sur le serveur API (protégés seulement par les droits du fichier).

## 10. Tests et simulateur

- `npm test` dans `api/` et dans `web/` lance les tests (`node:test`, sans librairie de test) : validation, analyse des `show`, construction des commandes, dialogue SSH, file d'attente, filtre, différence de config, routes de l'API, relais du serveur web, préférences, recherche.
- `npm run simulateur` dans `api/` lance un faux serveur SSH qui imite un ou plusieurs 2960 (prompts, `show`, erreurs `% Invalid input`). Avec `config/switchs.simulateur.json` et `SSH_PORT=2222`, on peut faire tourner l'API et la page complète sans matériel.

## 11. Limites connues et suites possibles

- Une connexion SSH par requête : suffisant pour quelques switchs, à revoir (sessions gardées ouvertes) pour un grand nombre.
- Pas de comptes utilisateurs ni d'historique de qui a changé quoi (le journal n'est que dans la page).
- Telnet pas encore fait (onglet « en construction »).
- Vérification de l'empreinte SSH des switchs possible avec l'option `hostVerifier` de `ssh2`.
- Détection des ponts et boucles en cours.

## Annexe : liste des routes de l'API

Toutes sont sous `/api`. Les routes sous `/switchs/:nom` se connectent au switch en SSH, sauf indication contraire.

| Méthode | Route | Commandes IOS | Rôle |
|---|---|---|---|
| GET | `/sante` | aucune | Le serveur tourne-t-il ? |
| GET | `/protections` | aucune | Ports et VLAN protégés |
| GET | `/switchs` | aucune | Liste des switchs (sans mot de passe) |
| POST | `/switchs` | `show version` (test) | Ajouter un switch |
| DELETE | `/switchs/:nom` | aucune | Retirer un switch de la baie |
| GET | `/switchs/:nom/infos` | `show version`, `show ip interface brief`, `show vlan brief` | Infos du switch |
| GET | `/switchs/:nom/config` | `show running-config` | Configuration |
| GET | `/switchs/:nom/ports` | `show interfaces status`, `show interfaces` | Ports, vitesse, utilisation |
| GET | `/switchs/:nom/debits` | `show interfaces counters` toutes les 2 s | Débits en temps réel (SSE) |
| POST | `/switchs/:nom/vlans` | `vlan`, `name` | Créer un VLAN |
| DELETE | `/switchs/:nom/vlans/:id` | `no vlan` | Supprimer un VLAN |
| PATCH | `/switchs/:nom/interfaces` | `interface`, `switchport...`, `description`, `shutdown` | Configurer un port |
| POST | `/switchs/:nom/commandes` | celles tapées, filtrées | Console |
| POST | `/switchs/:nom/config/apercu` | aucune | Lignes qui seraient envoyées |
| POST | `/switchs/:nom/config` | `show running-config` + lignes changées | Édition de la running-config |
| PATCH | `/switchs/:nom/systeme` | `hostname`, `banner motd`, `ip default-gateway`, `interface Vlan99` | Réglages généraux |
| POST | `/switchs/:nom/sauvegarder` | `write memory` | Sauvegarder |

Et sur le serveur web uniquement : `GET` et `PUT /preferences/couleurs-vlan`.
