# Installer le serveur web sur Linux (avec Apache)

Le serveur web va sur **la même machine que le serveur API** (le serveur LAMP du projet). Il faut d'abord que l'API marche : voir [installation-linux.md](installation-linux.md).

> Le script `./install.sh` (à la racine du projet) fait l'installation de l'API et du serveur web d'un coup, avec l'option B ci-dessous (`/webconfig/`).

## Le choix : Node.js derrière Apache

Apache est déjà installé sur le serveur (LAMP) et occupe le port 80. On le garde comme **porte d'entrée** et on lui fait relayer les requêtes vers Node.js (« reverse proxy ») :

```
navigateur ──> Apache :80 ──> serveur web Node 127.0.0.1:8080 ──> API 127.0.0.1:3000 ──SSH──> switchs
```

Pourquoi :

- les clients tapent juste `http://172.20.220.10/` (pas de `:8080` à retenir) ;
- Node et l'API n'écoutent que sur `127.0.0.1` : on ne peut les joindre qu'en passant par Apache ;
- Apache peut ajouter plus tard un mot de passe ou le HTTPS sans toucher au code ;
- les autres sites du serveur LAMP continuent de marcher.

> Le plan d'adressage prévoyait le serveur web en `172.20.220.20`. Comme il est sur la même machine que l'API, on utilise `172.20.220.10`. Pour garder `.20`, il suffit d'ajouter cette 2e adresse IP à la carte réseau du serveur et de mettre `ServerName 172.20.220.20` dans la config Apache.

Sans Apache, c'est possible aussi : voir l'[option C](#option-c--nodejs-seul-sans-apache).

## 1. Installer le serveur web

Node.js 20 ou plus est déjà installé pour l'API. Depuis le dossier du projet :

```bash
cd WebConfig
git pull
cd web
npm install
cp .env.example .env
```

Le `.env` par défaut convient : écoute sur `127.0.0.1:8080`, API en `http://127.0.0.1:3000`, pas de clé d'API.
Si une clé a été mise dans `api/.env` (`API_KEY`), recopier la même valeur dans `web/.env`.

Côté API, on peut aussi la faire écouter seulement en local : dans `api/.env`, `HOTE_ECOUTE=127.0.0.1` (puis redémarrer l'API).

## 2. Tester

```bash
npm start
```

Dans un autre terminal :

```bash
curl http://127.0.0.1:8080/api/sante          # {"statut":"ok"} = le relais vers l'API marche
curl -s http://127.0.0.1:8080/ | head -5      # la page HTML
```

`Ctrl+C` pour arrêter.

## 3. Démarrage automatique (systemd)

À lancer depuis le dossier `WebConfig/web` :

```bash
sudo tee /etc/systemd/system/webconfig-web.service >/dev/null <<FIN
[Unit]
Description=WebConfig serveur web
After=network-online.target webconfig-api.service

[Service]
WorkingDirectory=$(pwd)
ExecStart=$(which node) src/server.js
Restart=on-failure
User=$USER

[Install]
WantedBy=multi-user.target
FIN

sudo systemctl daemon-reload
sudo systemctl enable --now webconfig-web
systemctl status webconfig-web       # doit être "active (running)"
```

Voir le journal en direct : `journalctl -u webconfig-web -f` (`Ctrl+C` pour sortir).

Le service écrit dans deux dossiers, créés tout seuls et ignorés par git :

- `web/data/preferences.json` : les couleurs de VLAN choisies dans la page ;
- `api/data/switchs-ajoutes.json` : les switchs ajoutés depuis la page, **avec leur mot de passe SSH** (droits `600`).

Les deux services doivent donc tourner avec un compte qui peut écrire dans `WebConfig/` (c'est le cas avec `User=$USER` ci-dessus). Ne jamais copier ces dossiers dans `/var/www/html`.

## 4. Brancher Apache

Activer les modules de proxy :

```bash
sudo a2enmod proxy proxy_http
```

Puis choisir **A** ou **B**.

### Option A : WebConfig sur tout le site

Les clients ouvrent `http://172.20.220.10/`. Un exemple prêt est dans [`web/apache/webconfig.conf`](../web/apache/webconfig.conf) :

```bash
sudo cp apache/webconfig.conf /etc/apache2/sites-available/webconfig.conf
sudo nano /etc/apache2/sites-available/webconfig.conf     # vérifier ServerName
sudo a2ensite webconfig
sudo a2dissite 000-default        # seulement si la page Apache par défaut ne sert à rien
sudo apache2ctl configtest        # doit dire "Syntax OK"
sudo systemctl reload apache2
```

### Option B : WebConfig dans un sous-dossier d'un site existant

Si le serveur LAMP sert déjà autre chose sur `/`, on met WebConfig sur `http://172.20.220.10/webconfig/`.
Ajouter dans le `<VirtualHost *:80>` existant (par exemple `/etc/apache2/sites-available/000-default.conf`) :

```apache
    # WebConfig : /webconfig/ est relayé vers le serveur web Node.js
    RedirectMatch ^/webconfig$ /webconfig/
    ProxyTimeout 90
    ProxyPass        /webconfig/ http://127.0.0.1:8080/ flushpackets=on
    ProxyPassReverse /webconfig/ http://127.0.0.1:8080/
```

La page n'utilise que des liens relatifs : elle marche aussi dans un sous-dossier. Ensuite :

```bash
sudo apache2ctl configtest && sudo systemctl reload apache2
```

### Vérifier

Depuis un poste client du réseau 172.20.0.0/16, ouvrir `http://172.20.220.10/` (option A) ou `http://172.20.220.10/webconfig/` (option B).
La façade de SW1 doit apparaître ; la LED SYST clignote pendant la lecture en SSH, puis les ports reliés s'allument.

Si le pare-feu `ufw` est actif : `sudo ufw allow 80/tcp`. Les ports 8080 et 3000 n'ont pas besoin d'être ouverts.

## (Facultatif) Protéger la page par un mot de passe

Sans protection, toute personne qui ouvre la page peut configurer les switchs. Pour demander un identifiant :

```bash
sudo apt install -y apache2-utils
sudo htpasswd -c /etc/apache2/webconfig.htpasswd admin     # choisir un mot de passe
```

Puis dans la config Apache (dans le `<VirtualHost>`, option A) :

```apache
    <Location />
        AuthType Basic
        AuthName "WebConfig"
        AuthUserFile /etc/apache2/webconfig.htpasswd
        Require valid-user
    </Location>
```

Pour l'option B, mettre `<Location /webconfig/>` à la place de `<Location />`. Le fichier `.htpasswd` reste sur le serveur, jamais dans le dépôt.

## Option C : Node.js seul, sans Apache

Dans `web/.env` : `HOTE_ECOUTE=0.0.0.0` et `PORT=8080`, puis redémarrer (`sudo systemctl restart webconfig-web`).
Les clients ouvrent `http://172.20.220.10:8080/`. Plus simple, mais sans la possibilité d'ajouter un mot de passe ou le HTTPS via Apache.

## Dépannage

| Symptôme | Cause probable |
|---|---|
| `502 Proxy Error` d'Apache | le serveur web Node n'est pas démarré : `systemctl status webconfig-web` |
| La page s'affiche mais « Serveur API injoignable » | l'API n'est pas démarrée, ou `API_URL` est faux dans `web/.env` |
| `401` dans le journal de la page | une clé est remplie dans `api/.env` mais pas (ou pas la même) dans `web/.env` |
| LED SYST orange + message SSH | l'API ne joint pas le switch : voir le [dépannage de l'API](../api/README.md#dépannage) |
| Option B : la page s'affiche sans style | l'adresse a été ouverte sans `/` final ; la ligne `RedirectMatch` corrige ça |
| « Ajouter un switch » répond `502 … authentification SSH refusée` | mauvais utilisateur / mot de passe, ou le compte n'a pas le privilège 15 sur le switch |
| Un switch a disparu de la baie | il ne répond pas en SSH : le bouton orange « N switchs inaccessibles » sous la baie le montre avec l'erreur |
| « Ligne N refusée » dans l'onglet Commandes | la commande est dans la liste bloquée de l'API (voir [`api/README.md`](../api/README.md#sécurité)) |
| Les débits ne bougent pas, le voyant « direct » reste orange | l'API ne lit pas les compteurs (voir son journal) ; ou Apache retient le flux : vérifier `flushpackets=on` sur la ligne `ProxyPass` |
| Une description est coupée dans la fiche du port | normal : `show interfaces status` n'affiche que le début de la description. La running-config (port CONSOLE) la montre en entier. |
