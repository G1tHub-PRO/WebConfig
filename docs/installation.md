# Installer WebConfig en production

Ce guide installe WebConfig sur le serveur Linux du projet (le serveur LAMP, `172.20.220.10`). À la fin, le site s'ouvre sur **`https://172.20.220.10/webconfig/`** avec un compte admin, et redémarre tout seul avec le serveur.

Durée : une quinzaine de minutes, plus la préparation des switchs.

```
navigateur ──HTTPS──> Apache :443 ──> serveur web Node 127.0.0.1:8080 ──> API 127.0.0.1:3000 ──SSH──> switchs
               (http:80 redirigé)     (connexion, comptes, pages)          (commandes IOS)
```

Seul Apache est joignable depuis le réseau. Le serveur web et l'API n'écoutent que sur la machine elle-même.

---

## 1. Ce qu'il faut avant de commencer

| Quoi | Vérifier avec |
|---|---|
| Un serveur **Debian 12** ou **Ubuntu 22.04 / 24.04**, avec une adresse dans `172.20.0.0/16` | `hostname -I` |
| **Apache** déjà installé (serveur LAMP) | `apache2 -v` |
| Un compte qui peut utiliser `sudo` (pas `root` directement) | `sudo -v` |
| L'accès à Internet pour Node.js et les paquets npm (pendant l'installation seulement) | `curl -I https://registry.npmjs.org` |
| Des switchs **préparés** : IP dans le VLAN 99, compte `api-admin` en `privilege 15`, SSH | voir l'étape 2 |

L'installeur n'installe pas Apache, ne le met pas à jour et ne modifie aucun site existant. Il n'utilise ni PHP ni MySQL.

## 2. Préparer les switchs

Chaque switch doit être joignable par le serveur avant d'être géré. La marche à suivre complète, commande par commande, est dans le site lui-même (bouton **Doc**, chapitre 12 « Préparer un switch »), et en version texte dans [`config/switch-cisco-2960-plus.txt`](../config/switch-cisco-2960-plus.txt).

En résumé, par le câble console (9600 bauds) : nom, `username api-admin privilege 15 secret …`, VLAN 99 avec l'IP du switch, `Fa0/24` en accès VLAN 99, clés RSA et `transport input ssh`, puis `write memory`.

Vérifier depuis le serveur :

```bash
ping 172.20.220.11
ssh -o KexAlgorithms=+diffie-hellman-group14-sha1 -o HostKeyAlgorithms=+ssh-rsa api-admin@172.20.220.11
```

On doit arriver directement au prompt `SW1#`. Taper `exit`.

## 3. Récupérer le projet

Dans le dossier personnel du compte qui fera tourner WebConfig (jamais dans `/var/www/html`) :

```bash
sudo apt update && sudo apt install -y git curl
cd ~
git clone https://github.com/G1tHub-PRO/WebConfig.git
cd WebConfig
```

Vérifier la liste des switchs dans `api/config/switchs.json` (nom et IP de chacun). On pourra aussi en ajouter depuis le site plus tard.

## 4. Lancer l'installeur

```bash
./install.sh
```

Il pose trois questions :

1. le mot de passe `sudo` du compte ;
2. le **mot de passe SSH** du compte `api-admin` des switchs (celui de l'étape 2) ;
3. l'**identifiant** du compte admin du site (`admin` si on appuie sur Entrée) et son **mot de passe**, deux fois (10 caractères minimum).

Rien ne s'affiche pendant qu'on tape un mot de passe : c'est normal.

Ce qu'il fait, dans l'ordre :

| Étape | Détail |
|---|---|
| Node.js | installe Node.js 22 (dépôt NodeSource) si Node.js 20 ou plus n'est pas déjà là |
| Dépendances | `npm ci` dans `api/` et `web/` |
| Configuration | crée `api/.env` et `web/.env` (droits `600`), fait écouter l'API sur `127.0.0.1` seulement, génère une clé d'API partagée entre l'API et le site |
| Compte admin | crée le premier compte admin du site (mot de passe enregistré en empreinte scrypt, jamais en clair) |
| Services | `webconfig-api` et `webconfig-web` dans systemd : démarrage automatique, redémarrage en cas de plantage, système en lecture seule pour eux sauf leur dossier `data/` |
| Certificat | crée un certificat HTTPS pour les adresses IP et le nom du serveur, valable 825 jours, dans `/etc/ssl/webconfig/` |
| Apache | active les modules `proxy`, `proxy_http`, `headers`, `ssl` ; ajoute `/webconfig/` ; redirige `http://` vers `https://` ; ajoute un site HTTPS sur le port 443 s'il n'y en a pas encore ; vérifie la configuration (`configtest`) avant de recharger Apache |
| Pare-feu | si `ufw` est actif : ouvre 80 et 443 (3000 et 8080 restent fermés) |
| Vérification | teste l'API, le serveur web, Apache en HTTPS et la redirection HTTP |

La fin ressemble à ceci :

```
WebConfig est installé.
Ouvrir depuis un poste du réseau : https://172.20.220.10/webconfig/

Le navigateur va prévenir que le certificat n'est pas reconnu : il a été créé
pour ce serveur, sans autorité de certification. Vérifier que l'empreinte
SHA-256 montrée par le navigateur est bien celle-ci, puis accepter :
  CF:3C:9E:…:84:A9
```

**Noter cette empreinte** : elle sert à vérifier le certificat à la première connexion (étape 5).

Si une vérification échoue, l'installeur le dit et donne la commande pour voir le journal. Voir [Dépannage](#9-dépannage).

## 5. Première connexion

1. Depuis un poste du réseau, ouvrir `https://172.20.220.10/webconfig/`.
2. Le navigateur prévient que la connexion n'est pas privée. C'est attendu : le certificat a été créé par le serveur lui-même, aucune autorité ne l'a signé.
   - Chrome / Edge : cliquer le message d'avertissement → **Le certificat n'est pas valide** → onglet **Détails** : l'empreinte SHA-256 doit être celle notée à l'étape 4. Puis **Paramètres avancés** → **Continuer vers le site**.
   - Firefox : **Avancé** → **Afficher le certificat** pour l'empreinte, puis **Accepter le risque et poursuivre**.
3. Se connecter avec le compte admin créé à l'étape 4.

Si l'empreinte ne correspond pas, ne pas continuer : quelqu'un s'intercale entre le poste et le serveur.

Pour ne plus avoir l'avertissement sur les postes de la salle, on peut installer le certificat comme « autorité de confiance » sur chaque poste (fichier `/etc/ssl/webconfig/webconfig.crt` du serveur, à copier ; il ne contient rien de secret), ou le remplacer par un certificat de l'établissement (étape 8).

## 6. Créer les comptes de l'équipe

Dans le site, cliquer son identifiant en haut à droite. La fenêtre du compte permet à l'admin de :

- créer un compte : identifiant, mot de passe (10 caractères minimum), rôle ;
- donner un nouveau mot de passe à quelqu'un qui l'a oublié ;
- supprimer un compte (bouton à maintenir).

| Rôle | Peut |
|---|---|
| **utilisateur** | voir tous les switchs et les ports, régler les ports (VLAN d'accès, description, activer / couper), sauf les ports protégés ; faire `write memory` ; changer les couleurs des VLAN |
| **admin** | tout : en plus, la console IOS, l'édition de la running-config, les réglages du switch (nom, IP, passerelle, bannière), créer / supprimer des VLAN, les boucles, ajouter / retirer des switchs, gérer les comptes |

Chacun change son propre mot de passe dans la même fenêtre. Les droits sont vérifiés par le serveur : un utilisateur qui tenterait une action admin à la main reçoit un refus.

La même gestion existe en ligne de commande sur le serveur, utile si le mot de passe admin est perdu :

```bash
cd ~/WebConfig/web
npm run compte -- lister
npm run compte -- mot-de-passe admin
npm run compte -- ajouter prenom.nom utilisateur
npm run compte -- ajouter autre.admin admin
npm run compte -- supprimer prenom.nom
```

## 7. Mettre à jour

```bash
cd ~/WebConfig
git pull
./install.sh
```

L'installeur garde les `.env`, les comptes, les switchs ajoutés depuis le site, les couleurs et le certificat. Il remet à jour les dépendances, les services et la configuration d'Apache, puis redémarre WebConfig. Les personnes connectées devront se reconnecter.

## 8. Démarrer et arrêter WebConfig

L'installeur crée deux services, `webconfig-api` et `webconfig-web`, qui démarrent avec la machine.

```bash
sudo systemctl stop webconfig-api webconfig-web     # arrêter
sudo systemctl start webconfig-api webconfig-web    # démarrer
sudo systemctl restart webconfig-api webconfig-web  # redémarrer
systemctl status webconfig-api webconfig-web        # voir s'ils tournent
```

**Ne pas démarrer avec la machine** (lancer WebConfig seulement à la demande) :

```bash
sudo systemctl disable --now webconfig-api webconfig-web   # arrête et coupe le démarrage auto
sudo systemctl enable --now webconfig-api webconfig-web    # pour le remettre
```

- Relancer `./install.sh` remet le démarrage automatique : refaire `disable` ensuite si on n'en veut pas.
- Apache continue de tourner (il sert les autres sites du LAMP) : WebConfig arrêté, `/webconfig/` répond 503.
- Ne pas lancer `npm start` à la main en plus des services : le port serait déjà pris.

## 9. Réglages utiles

Après chaque modification d'un `.env` : `sudo systemctl restart webconfig-api webconfig-web`.

| Fichier | Variable | Rôle |
|---|---|---|
| `api/.env` | `SSH_MOT_DE_PASSE` | mot de passe de `api-admin` sur les switchs |
| `api/.env` | `INTERFACES_PROTEGEES`, `VLAN_PROTEGES` | ports et VLAN que personne ne peut modifier depuis le site |
| `api/.env` | `TELNET_PORT` | port Telnet des switchs ajoutés en Telnet (23) |
| `web/.env` | `SESSION_INACTIVITE_MIN` | déconnexion après N minutes sans activité (30) |
| `web/.env` | `SESSION_MAX_HEURES` | durée maximale d'une session (8) |

**Utiliser un autre certificat** (par exemple fourni par l'établissement) : remplacer les deux fichiers, puis recharger Apache.

```bash
sudo cp mon-certificat.crt /etc/ssl/webconfig/webconfig.crt
sudo cp ma-cle.key /etc/ssl/webconfig/webconfig.key
sudo chmod 600 /etc/ssl/webconfig/webconfig.key
sudo systemctl reload apache2
```

**Refaire le certificat** (l'adresse IP du serveur a changé) : `sudo rm -r /etc/ssl/webconfig` puis `./install.sh`.

**Si le serveur avait déjà un site HTTPS** sur le port 443, l'installeur ne crée pas le sien : `/webconfig/` est ajouté au site existant, avec son certificat.

## 10. Dépannage

| Symptôme | À faire |
|---|---|
| L'installeur dit « API ne répond pas » | `journalctl -u webconfig-api -n 50` (souvent : `.env` mal rempli) |
| L'installeur dit « serveur web ne répond pas » | `journalctl -u webconfig-web -n 50` |
| L'installeur dit « Apache HTTPS ne répond pas » | `sudo tail -n 30 /var/log/apache2/error.log` et `sudo apache2ctl -S` |
| `apache2ctl configtest` refuse la configuration | l'installeur a retiré WebConfig d'Apache, qui tourne comme avant ; le message d'Apache dit la ligne en cause |
| La page reste sur la connexion, « % Login invalid » | identifiant ou mot de passe faux ; après 5 essais, 15 minutes de blocage. Mot de passe perdu : `npm run compte -- mot-de-passe <nom>` sur le serveur |
| « Serveur API injoignable » dans la page | `sudo systemctl restart webconfig-api`, puis son journal |
| Un switch n'apparaît pas | il ne répond pas : bouton orange « N switchs inaccessibles » ; voir Doc, chapitre 13 |
| Les débits en direct ne bougent pas | vérifier que la ligne `ProxyPass` de `/etc/apache2/conf-available/webconfig.conf` a `flushpackets=on` |
| Le navigateur refuse le site même après « Continuer » | le site envoie `Strict-Transport-Security` : après un changement de certificat, effacer les données du site dans le navigateur |

Voir l'état des services : `systemctl status webconfig-api webconfig-web`. Suivre le journal en direct : `journalctl -u webconfig-web -f` (chaque ligne donne l'IP, le compte, l'action et le résultat).

## 11. Sauvegarder

Ces fichiers ne sont pas dans Git. Les copier régulièrement en lieu sûr (ils contiennent des secrets : pas sur une clé USB qui traîne) :

| Fichier | Contenu |
|---|---|
| `api/.env`, `web/.env` | mots de passe SSH, clé d'API, réglages |
| `api/data/switchs-ajoutes.json` | switchs ajoutés depuis le site, avec leur mot de passe |
| `web/data/comptes.json` | comptes du site (empreintes des mots de passe) |
| `web/data/preferences.json` | couleurs des VLAN |
| `/etc/ssl/webconfig/` | certificat HTTPS et sa clé |

```bash
cd ~/WebConfig
tar czf ~/webconfig-sauvegarde-$(date +%F).tar.gz api/.env web/.env api/data web/data
chmod 600 ~/webconfig-sauvegarde-*.tar.gz
```

## 12. Désinstaller

```bash
sudo systemctl disable --now webconfig-api webconfig-web
sudo rm /etc/systemd/system/webconfig-api.service /etc/systemd/system/webconfig-web.service
sudo systemctl daemon-reload
sudo a2disconf webconfig
sudo a2dissite webconfig-ssl
sudo systemctl reload apache2
sudo rm -r /etc/ssl/webconfig /etc/apache2/conf-available/webconfig.conf /etc/apache2/sites-available/webconfig-ssl.conf
rm -r ~/WebConfig
```

Les modules Apache activés (`proxy`, `proxy_http`, `headers`, `ssl`) restent activés : ils peuvent servir à d'autres sites. Node.js reste installé (`sudo apt remove nodejs` pour l'enlever).

---

Pour aller plus loin : le fonctionnement de l'API ([api/README.md](../api/README.md)), de l'interface ([web/README.md](../web/README.md)), et le test de sécurité du site ([securite.md](securite.md)).
