# Installer le serveur API sur Linux

Guide pas à pas pour installer le serveur API WebConfig sur un serveur **Debian ou Ubuntu**, une fois le switch configuré avec [`config/switch-cisco-2960-plus.txt`](../config/switch-cisco-2960-plus.txt).

Adresses du projet : serveur API `172.20.220.10`, SW1 `172.20.220.11`, SW2 `172.20.220.12` (réseau 172.20.0.0/16, passerelle 172.20.1.1).

> **Installation automatique** : depuis le dossier du projet cloné, `./install.sh` fait tout ce guide et [installation-web.md](installation-web.md) d'un coup (Node.js, `npm ci`, `.env`, services systemd, Apache sur `/webconfig/`). Il ne réinstalle pas Apache et ne touche à aucun site existant. On peut le relancer : les `.env` déjà remplis sont gardés.

## 1. Installer Node.js 22

Le paquet `nodejs` des dépôts Ubuntu/Debian est souvent trop ancien (il faut Node.js 20 minimum). On utilise celui de NodeSource :

```bash
sudo apt update && sudo apt install -y curl git
curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash -
sudo apt install -y nodejs
node -v   # doit afficher v22.x
```

## 2. Récupérer le projet

```bash
git clone https://github.com/G1tHub-PRO/WebConfig.git
cd WebConfig/api
npm install
```

## 3. Vérifier que le serveur joint le switch

Le serveur doit avoir une adresse dans 172.20.0.0/16 (prévu : 172.20.220.10).

```bash
ping 172.20.220.11
ssh -o KexAlgorithms=+diffie-hellman-group14-sha1 -o HostKeyAlgorithms=+ssh-rsa api-admin@172.20.220.11
```

On doit arriver directement sur le prompt `SW1#` (privilège 15). Taper `exit` pour sortir.

Les options `-o …` sont nécessaires parce que l'IOS 15.0 du 2960 Plus ne propose que des algorithmes SSH anciens. Si OpenSSH refuse encore, ajouter `-o Ciphers=+aes128-cbc`. L'API, elle, active déjà ces algorithmes toute seule.

## 4. Configurer

```bash
cp .env.example .env
nano .env
```

Dans `.env` :

- `API_KEY` : laisser vide (pas de clé d'API). Pour en mettre une plus tard, voir [api/README.md](../api/README.md#routes).
- `SSH_MOT_DE_PASSE` : le mot de passe de `api-admin` sur le switch.

Vérifier aussi les IP dans [`api/config/switchs.json`](../api/config/switchs.json). S'il n'y a qu'un switch, supprimer la ligne SW2.

Le fichier `.env` n'est jamais commité (il est dans `.gitignore`).

## 5. Lancer et tester

```bash
npm start
```

Dans un deuxième terminal :

```bash
curl http://localhost:3000/api/sante
curl http://localhost:3000/api/switchs/SW1/infos
curl http://localhost:3000/api/switchs/SW1/ports
```

On doit recevoir le modèle `WS-C2960+24TC-L`, la version IOS, puis l'état et la vitesse des ports.
Si un champ revient à `null` ou vide, noter la réponse et la sortie de la commande `show` correspondante sur le switch : le format est peut-être un peu différent de celui prévu.

En cas d'erreur, voir la partie [Dépannage](../api/README.md#dépannage) du README de l'API.

## 6. (Facultatif) Démarrage automatique avec systemd

À lancer depuis le dossier `WebConfig/api` :

```bash
sudo tee /etc/systemd/system/webconfig-api.service >/dev/null <<EOF
[Unit]
Description=WebConfig API
After=network-online.target

[Service]
WorkingDirectory=$(pwd)
ExecStart=$(which node) src/server.js
Restart=on-failure
User=$USER

[Install]
WantedBy=multi-user.target
