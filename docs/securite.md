# Test de sécurité de WebConfig

Test fait le 18 décembre 2026 avant la mise en production, sur le code de la branche principale et sur une installation complète (HTTPS + services) dans une machine de test Ubuntu 24.04, avec le simulateur de switch.

## Ce qui a été testé

- **Accès** : pages et API sans connexion, avec un compte utilisateur, avec un compte admin.
- **Mots de passe** : stockage, essais en série, changement, sessions.
- **Requêtes d'un autre site** (CSRF) : `Origin` étranger, `Sec-Fetch-Site: cross-site`, corps en `text/plain`.
- **Injection de commandes IOS** : retour à la ligne caché dans une description, une interface, un nom de VLAN ; une trentaine de commandes dans la console (`reload` abrégé, `do reload`, `do copy`, `interface range` sur un port protégé, `default interface`, `no vlan 2-100`, `username`, `enable secret`, `line vty`…).
- **Injection de HTML / JavaScript** (XSS) : `<img onerror>` et `<script>` dans une description et un nom de VLAN ; recherche de `innerHTML` dans le code de la page.
- **Fichiers du serveur** : `../web/.env`, `%2e%2e/`, `data/comptes.json`, `src/app.js` à travers le site.
- **HTTPS** : versions de TLS acceptées, redirection HTTP, cookie `Secure`.
- **Dépendances** : `npm audit` sur l'API et le site.

Les tests automatiques correspondants sont dans `web/test/connexion.test.js` (connexion, rôles, CSRF, en-têtes) et `api/test/` (validation, filtre de la console).

## Failles trouvées et corrigées

| # | Gravité | Faille | Correction |
|---|---|---|---|
| 1 | **Critique** | Aucune connexion : toute personne du réseau qui ouvrait la page pouvait reconfigurer ou couper les switchs. | Connexion obligatoire, comptes **admin** et **utilisateur**, droits vérifiés par le serveur (une requête faite à la main est refusée aussi). |
| 2 | **Élevée** | L'API écoutait sur toutes les adresses (`0.0.0.0:3000`) sans clé : on pouvait l'appeler directement et contourner le site. | L'API n'écoute plus que sur `127.0.0.1`, et l'installeur génère une clé d'API partagée avec le site. |
| 3 | **Élevée** | Site en HTTP : le mot de passe d'un switch ajouté depuis la page passait en clair sur le réseau. | HTTPS servi directement par Node.js (TLS 1.2 et 1.3 seulement), `http://` redirigé vers `https://`, cookie `Secure`, en-tête HSTS. |
| 4 | **Moyenne** | Requêtes d'un autre site : une page piégée ouverte par un membre de l'équipe pouvait déclencher `write memory` (POST sans corps). | Cookie `SameSite=Strict`, refus des requêtes dont l'`Origin` ou `Sec-Fetch-Site` montre un autre site, corps JSON obligatoire. |
| 5 | **Moyenne** | La running-config (avec les mots de passe « type 7 », qui se décodent en une seconde, et les empreintes des comptes) était lisible par tous. | Réservée à l'admin, comme la console et l'édition. |
| 6 | **Faible** | En-têtes de sécurité incomplets, réponses de l'API gardées en cache par le navigateur. | `X-Frame-Options`, `Cross-Origin-Opener-Policy`, `Cross-Origin-Resource-Policy`, `Permissions-Policy`, CSP plus stricte (`form-action`, `base-uri`, `object-src`), `Cache-Control: no-store`. |
| 7 | **Faible** | Les services tournaient avec tous les droits du compte. | Services systemd durcis : système en lecture seule sauf `data/`, pas de nouveaux privilèges, aucune capacité sauf ouvrir les ports 80 et 443 pour le site, `/tmp` privé, fichiers créés en `600`. |

## Ce qui a tenu sans changement

- **Injection de commandes IOS** : aucune ligne n'a passé. Chaque valeur est vérifiée par une liste blanche de caractères avant d'aller au switch ; la console refuse les caractères invisibles, les commandes dangereuses (même abrégées ou derrière `do`) et toute commande qui touche un port ou un VLAN protégé.
- **XSS** : refusé dès l'API (caractères `<`, `>` non permis), et la page n'insère jamais de texte comme HTML (aucun `innerHTML`). La CSP n'autorise que les scripts du site.
- **Fichiers du serveur** : seuls les fichiers de `public/` sont servis (404 ou 400 pour le reste).
- **Dépendances** : `npm audit` ne trouve aucune vulnérabilité connue (API et site).

## Protections du compte

- Mots de passe enregistrés en empreinte **scrypt** avec un sel par compte (`web/data/comptes.json`, droits `600`), 10 caractères minimum, sans l'identifiant dedans.
- 5 essais ratés : identifiant et adresse IP bloqués 15 minutes. Un identifiant inconnu met le même temps à répondre qu'un mauvais mot de passe.
- Session : jeton aléatoire de 256 bits dans un cookie `HttpOnly` (illisible par le JavaScript), nouveau jeton à chaque connexion, fin après 30 minutes sans activité et au plus 8 heures.
- Changer un mot de passe ou supprimer un compte ferme ses autres sessions.
- Chaque requête est journalisée avec l'IP et le compte (`journalctl -u webconfig-web`).

## Risques qui restent (à connaître)

| Risque | Pourquoi il reste | Ce qu'on peut faire |
|---|---|---|
| **Telnet** pour les switchs sans SSH | Telnet ne chiffre rien : mot de passe et configuration en clair entre le serveur et le switch. | Ne l'utiliser que pour un switch sans image `k9`, sur un réseau de confiance. |
| Mots de passe des **switchs** lisibles sur le serveur | L'API doit les envoyer au switch : ils sont dans `api/.env` et `api/data/switchs-ajoutes.json` (droits `600`, lisibles par le seul compte du service). | Protéger l'accès au serveur ; ne pas mettre ces fichiers dans une sauvegarde non chiffrée. |
| **Clé SSH des switchs non vérifiée** | L'API accepte la clé que présente le switch. Quelqu'un qui se ferait passer pour un switch sur le réseau pourrait recevoir le mot de passe `api-admin`. | À ajouter plus tard : retenir l'empreinte de chaque switch à la première connexion et refuser si elle change. |
| **Certificat auto-signé** | Le réseau du projet n'a pas de nom de domaine public : pas de certificat signé par une autorité possible. | Vérifier l'empreinte à la première connexion, installer le certificat sur les postes, ou utiliser un certificat de l'établissement (voir [installation.md](installation.md#9-réglages-utiles)). |
| La console admin accepte `ip default-gateway` | C'est un réglage normal du switch ; une erreur peut rendre le switch injoignable depuis un autre réseau. | Réservé à l'admin ; la commande est montrée avant l'envoi. |
| Sessions en mémoire | Redémarrer le service web déconnecte tout le monde. | Voulu : rien de secret n'est écrit sur le disque pour les sessions. |
