#!/usr/bin/env bash
# =====================================================================
#  WebConfig - Installation / mise à jour sur un serveur Linux
#  (Debian ou Ubuntu). Pas besoin d'Apache ni de LAMP : le site est
#  servi en HTTPS directement par Node.js.
#
#  Guide complet : docs/installation.md
#
#  Ce que fait le script :
#    1. Node.js 22 (NodeSource) si Node.js 20+ n'est pas déjà là
#    2. npm ci dans api/ et web/
#    3. api/.env et web/.env (créés s'ils n'existent pas) ; l'API n'écoute
#       qu'en local et une clé d'API est partagée entre l'API et le site
#    4. le compte admin du site (s'il n'y en a pas encore)
#    5. un certificat HTTPS créé pour le serveur (web/data/tls/)
#    6. le port du site : 443 (+ 80 qui renvoie vers https) s'ils sont
#       libres, sinon 8443
#    7. services systemd webconfig-api et webconfig-web (durcis),
#       SANS démarrage automatique avec la machine
#
#  Ensuite, démarrer et arrêter WebConfig :
#     ./webconfig.sh demarrer | arreter | etat
#
#  Une ancienne installation derrière Apache (/webconfig/) est retirée
#  d'Apache. Apache lui-même n'est ni arrêté ni désinstallé.
#
#  Relançable sans casse (mise à jour) : les .env, les comptes et le
#  certificat existants sont gardés.
#
#  Utilisation, depuis le dossier du projet cloné :
#     ./install.sh
#  (avec un compte normal qui a le droit d'utiliser sudo)
# =====================================================================

set -euo pipefail

DOSSIER="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
NODE_MIN=20

etape()  { printf '\n\033[1;34m==> %s\033[0m\n' "$*"; }
info()   { printf '    %s\n' "$*"; }
ok()     { printf '    \033[32mOK\033[0m %s\n' "$*"; }
alerte() { printf '    \033[33m!!\033[0m %s\n' "$*"; }
erreur() { printf '\n\033[1;31mErreur :\033[0m %s\n' "$*" >&2; exit 1; }

# ---------------------------------------------------------------------
#  Vérifications avant de toucher à quoi que ce soit
# ---------------------------------------------------------------------
etape "Vérifications"

# Les services tournent avec le compte qui lance le script : il doit
# pouvoir écrire dans api/data/ et web/data/.
if [[ $EUID -eq 0 ]]; then
  if [[ -n "${SUDO_USER:-}" && "${SUDO_USER}" != "root" ]]; then
    UTILISATEUR="$SUDO_USER"
  else
    erreur "lancer le script avec un compte normal (./install.sh), pas en root : les services WebConfig tourneront avec ce compte."
  fi
else
  UTILISATEUR="$(id -un)"
fi

# Commandes lancées en root / en tant que l'utilisateur, quel que soit
# le compte qui a lancé le script.
if [[ $EUID -eq 0 ]]; then
  en_root()        { "$@"; }
  en_utilisateur() { sudo -u "$UTILISATEUR" -H "$@"; }
else
  en_root()        { sudo "$@"; }
  en_utilisateur() { "$@"; }
fi

command -v apt-get   >/dev/null || erreur "apt-get introuvable : ce script est prévu pour Debian ou Ubuntu."
command -v systemctl >/dev/null || erreur "systemctl introuvable : ce script a besoin de systemd."
[[ -f "$DOSSIER/api/package.json" && -f "$DOSSIER/web/package.json" ]] \
  || erreur "dossiers api/ et web/ introuvables à côté du script ($DOSSIER)."
if ! command -v openssl >/dev/null; then
  info "openssl absent : installation"
  en_root apt-get install -y openssl >/dev/null
fi

if [[ $EUID -ne 0 ]]; then
  info "sudo va demander le mot de passe de $UTILISATEUR."
  sudo -v || erreur "sudo est nécessaire (services systemd, pare-feu)."
fi
ok "projet : $DOSSIER"
ok "les services tourneront avec le compte : $UTILISATEUR"

# ---------------------------------------------------------------------
#  1. Node.js
# ---------------------------------------------------------------------
etape "Node.js"

version_node() {
  command -v node >/dev/null || { echo 0; return; }
  node -p 'process.versions.node.split(".")[0]' 2>/dev/null || echo 0
}

if (( $(version_node) >= NODE_MIN )); then
  ok "Node.js $(node -v) déjà installé"
else
  info "Node.js $NODE_MIN ou plus absent : installation de Node.js 22 (NodeSource)"
  en_root apt-get update
  en_root apt-get install -y ca-certificates curl
  curl -fsSL https://deb.nodesource.com/setup_22.x -o /tmp/nodesource_setup.sh
  en_root bash /tmp/nodesource_setup.sh
  rm -f /tmp/nodesource_setup.sh
  en_root apt-get install -y nodejs
  (( $(version_node) >= NODE_MIN )) || erreur "Node.js $NODE_MIN+ toujours introuvable après l'installation."
  ok "Node.js $(node -v) installé"
fi
NODE="$(command -v node)"

# ---------------------------------------------------------------------
#  2. Dépendances npm
# ---------------------------------------------------------------------
etape "Dépendances npm"
for partie in api web; do
  info "$partie/ : npm ci"
  (cd "$DOSSIER/$partie" && en_utilisateur npm ci --omit=dev --no-audit --no-fund --no-progress)
done
ok "dépendances installées"

# ---------------------------------------------------------------------
#  3. Fichiers .env
# ---------------------------------------------------------------------
etape "Configuration (.env)"

# Lit la valeur d'une variable dans un fichier .env (vide si absente).
lire_env() { sed -n "s/^$2=//p" "$1" | tail -n 1; }

# Remplace la valeur d'une variable dans un fichier .env, sans passer
# la valeur à sed (un mot de passe peut contenir n'importe quel caractère).
ecrire_env() {
  local fichier="$1" cle="$2" valeur="$3" tmp
  tmp="$(mktemp)"
  VALEUR_ENV="$valeur" awk -v cle="$cle" '
    BEGIN { valeur = ENVIRON["VALEUR_ENV"] }
    index($0, cle "=") == 1 { print cle "=" valeur; fait = 1; next }
    { print }
    END { if (!fait) print cle "=" valeur }
  ' "$fichier" > "$tmp"
  cat "$tmp" > "$fichier"
  rm -f "$tmp"
}

ENV_API="$DOSSIER/api/.env"
ENV_WEB="$DOSSIER/web/.env"

if [[ -f "$ENV_API" ]]; then
  ok "api/.env existe déjà : gardé tel quel"
else
  en_utilisateur cp "$DOSSIER/api/.env.example" "$ENV_API"
  en_utilisateur chmod 600 "$ENV_API"
  utilisateur_ssh="$(lire_env "$ENV_API" SSH_UTILISATEUR)"
  mdp=""
  if [[ -t 0 ]]; then
    while [[ -z "$mdp" ]]; do
      read -r -s -p "    Mot de passe SSH de $utilisateur_ssh sur les switchs : " mdp; echo
    done
    ecrire_env "$ENV_API" SSH_MOT_DE_PASSE "$mdp"
    unset mdp
    ok "api/.env créé (droits 600)"
  else
    alerte "api/.env créé, mais pas de terminal pour demander le mot de passe SSH :"
    alerte "remplir SSH_MOT_DE_PASSE dans $ENV_API puis : ./webconfig.sh redemarrer"
  fi
fi

if [[ -f "$ENV_WEB" ]]; then
  ok "web/.env existe déjà : gardé tel quel"
else
  en_utilisateur cp "$DOSSIER/web/.env.example" "$ENV_WEB"
  en_utilisateur chmod 600 "$ENV_WEB"
  ok "web/.env créé"
fi

# L'API n'écoute qu'en local : seul le serveur web (même machine) l'appelle,
# et c'est lui qui vérifie la connexion et les droits de chaque compte.
if [[ "$(lire_env "$ENV_API" HOTE_ECOUTE)" != "127.0.0.1" ]]; then
  ecrire_env "$ENV_API" HOTE_ECOUTE 127.0.0.1
  ok "api/.env : HOTE_ECOUTE=127.0.0.1 (l'API n'est plus joignable directement depuis le réseau)"
fi

# Clé d'API partagée entre l'API et le serveur web (générée si absente).
cle_api="$(lire_env "$ENV_API" API_KEY)"
if [[ -z "$cle_api" ]]; then
  cle_api="$(openssl rand -hex 32)"
  ecrire_env "$ENV_API" API_KEY "$cle_api"
  ok "api/.env : clé d'API générée"
fi
if [[ "$(lire_env "$ENV_WEB" API_KEY)" != "$cle_api" ]]; then
  ecrire_env "$ENV_WEB" API_KEY "$cle_api"
  ok "web/.env : même clé d'API que api/.env"
fi
unset cle_api

info "switchs connus : api/config/switchs.json (vérifier les IP)"

# Dossiers de données (comptes, switchs ajoutés, couleurs) : lisibles par le seul service
for partie in api web; do
  en_utilisateur mkdir -p "$DOSSIER/$partie/data"
  en_utilisateur chmod 700 "$DOSSIER/$partie/data"
done

# ---------------------------------------------------------------------
#  4. Compte admin du site
# ---------------------------------------------------------------------
etape "Compte admin du site"

compte_cli() { (cd "$DOSSIER/web" && en_utilisateur "$NODE" src/compte-cli.js "$@"); }

if compte_cli lister | grep -qE '[[:space:]]admin$'; then
  ok "un compte admin existe déjà : gardé ($(compte_cli lister | awk '$2 == "admin" { print $1 }' | paste -sd ' '))"
elif [[ -t 0 ]]; then
  read -r -p "    Identifiant du compte admin [admin] : " id_admin
  id_admin="${id_admin:-admin}"
  while true; do
    read -r -s -p "    Mot de passe de $id_admin (10 caractères minimum) : " mdp; echo
    read -r -s -p "    Le retaper : " mdp2; echo
    if [[ "$mdp" != "$mdp2" ]]; then alerte "les deux mots de passe sont différents"; continue; fi
    if printf '%s\n' "$mdp" | compte_cli ajouter "$id_admin" admin; then break; fi
  done
  unset mdp mdp2
  ok "compte admin $id_admin créé (les autres comptes se créent depuis le site, menu du compte)"
else
  alerte "pas de terminal pour créer le compte admin. Le créer ensuite avec :"
  alerte "  cd $DOSSIER/web && npm run compte -- ajouter admin admin"
fi

# ---------------------------------------------------------------------
#  5. Certificat HTTPS
# ---------------------------------------------------------------------
etape "Certificat HTTPS"

DOSSIER_TLS="$DOSSIER/web/data/tls"
CERT="$DOSSIER_TLS/webconfig.crt"
CLE="$DOSSIER_TLS/webconfig.key"
ANCIEN_CERT=/etc/ssl/webconfig # emplacement de l'ancienne installation avec Apache

en_utilisateur mkdir -p "$DOSSIER_TLS"
en_utilisateur chmod 700 "$DOSSIER_TLS"
if [[ -s "$CERT" && -s "$CLE" ]]; then
  ok "certificat existant gardé : web/data/tls/"
elif en_root test -s "$ANCIEN_CERT/webconfig.crt" && en_root test -s "$ANCIEN_CERT/webconfig.key"; then
  # Même certificat qu'avant : les navigateurs qui l'ont déjà accepté ne reposent pas la question
  en_root cat "$ANCIEN_CERT/webconfig.crt" | en_utilisateur tee "$CERT" >/dev/null
  en_root cat "$ANCIEN_CERT/webconfig.key" | en_utilisateur tee "$CLE" >/dev/null
  ok "certificat de l'ancienne installation repris ($ANCIEN_CERT)"
else
  # Le certificat couvre les adresses IP du serveur et son nom.
  noms="DNS:$(hostname),DNS:localhost,IP:127.0.0.1"
  for ip in $(hostname -I 2>/dev/null); do
    [[ "$ip" == *:* ]] && continue # IPv6 ignorée
    noms="$noms,IP:$ip"
  done
  en_utilisateur openssl req -x509 -newkey rsa:3072 -sha256 -nodes -days 825 \
    -subj "/CN=WebConfig $(hostname)/O=WebConfig" \
    -addext "subjectAltName=$noms" \
    -addext "keyUsage=digitalSignature,keyEncipherment" \
    -addext "extendedKeyUsage=serverAuth" \
    -keyout "$CLE" -out "$CERT" 2>/dev/null
  ok "certificat créé pour : ${noms//DNS:/}"
fi
en_utilisateur chmod 600 "$CLE" "$CERT"
EMPREINTE="$(openssl x509 -in "$CERT" -noout -fingerprint -sha256 | cut -d= -f2)"

# ---------------------------------------------------------------------
#  6. Ancienne installation derrière Apache
# ---------------------------------------------------------------------
# Les versions précédentes passaient par Apache (/webconfig/). On retire
# seulement ce que install.sh avait ajouté ; les autres sites ne bougent pas.
if [[ -f /etc/apache2/conf-available/webconfig.conf || -f /etc/apache2/sites-available/webconfig-ssl.conf ]]; then
  etape "Retrait de l'ancienne configuration Apache"
  en_root a2disconf -q webconfig 2>/dev/null || true
  en_root a2dissite -q webconfig-ssl 2>/dev/null || true
  en_root rm -f /etc/apache2/conf-available/webconfig.conf /etc/apache2/sites-available/webconfig-ssl.conf
  if systemctl is-active --quiet apache2; then
    en_root systemctl reload apache2 || true
  fi
  ok "WebConfig retiré d'Apache (Apache n'est ni arrêté ni désinstallé)"
fi

# ---------------------------------------------------------------------
#  7. Port du site
# ---------------------------------------------------------------------
etape "Port du site"

# Arrêter WebConfig avant de regarder les ports : il ne doit pas se gêner lui-même.
en_root systemctl stop webconfig-web webconfig-api 2>/dev/null || true

# Un port est occupé si quelque chose y écoute (ss, sinon on essaie de s'y connecter).
port_occupe() {
  if command -v ss >/dev/null; then ss -Hltn "sport = :$1" 2>/dev/null | grep -q .
  else (exec 3<>"/dev/tcp/127.0.0.1/$1") 2>/dev/null
  fi
}
qui_occupe() {
  local nom=""
  command -v ss >/dev/null && nom="$(en_root ss -Hltnp "sport = :$1" 2>/dev/null | grep -o 'users:(("[^"]*"' | head -n 1 | cut -d'"' -f2)"
  echo "${nom:-un autre programme}"
}

# WebConfig n'a plus besoin d'Apache. S'il occupe le port 443, on propose de l'arrêter
# (réponse par défaut : non, car il peut servir d'autres sites du serveur).
if port_occupe 443 && [[ "$(qui_occupe 443)" == apache2* ]] && [[ -t 0 ]]; then
  read -r -p "    Apache occupe le port 443. L'arrêter et ne plus le démarrer avec la machine ? [o/N] " reponse
  if [[ "$reponse" =~ ^[oOyY] ]]; then
    en_root systemctl disable --now apache2 >/dev/null 2>&1 || en_root systemctl stop apache2
    sleep 1
    ok "Apache arrêté et désactivé (pour le remettre : sudo systemctl enable --now apache2)"
  fi
fi

PORT_ACTUEL="$(lire_env "$ENV_WEB" PORT)"
if ! port_occupe 443; then
  PORT_HTTPS=443
  if port_occupe 80; then
    PORT_REDIR=""
    alerte "port 80 pris par $(qui_occupe 80) : pas de redirection http -> https (taper https:// dans l'adresse)"
  else
    PORT_REDIR=80
  fi
  ok "site sur le port 443"
else
  alerte "port 443 pris par $(qui_occupe 443)"
  alerte "pour avoir le port 443 : libérer le port (ex. sudo systemctl disable --now apache2) puis relancer ./install.sh"
  PORT_REDIR=""
  if [[ -n "$(lire_env "$ENV_WEB" HTTPS_CERT)" && -n "$PORT_ACTUEL" && "$PORT_ACTUEL" != 443 ]] && ! port_occupe "$PORT_ACTUEL"; then
    PORT_HTTPS="$PORT_ACTUEL"
  else
    PORT_HTTPS=8443
    port_occupe 8443 && erreur "le port 8443 est pris aussi ($(qui_occupe 8443))."
  fi
  ok "site sur le port $PORT_HTTPS"
fi

ecrire_env "$ENV_WEB" HOTE_ECOUTE 0.0.0.0
ecrire_env "$ENV_WEB" PORT "$PORT_HTTPS"
ecrire_env "$ENV_WEB" HTTPS_CERT "$CERT"
ecrire_env "$ENV_WEB" HTTPS_CLE "$CLE"
ecrire_env "$ENV_WEB" PORT_REDIRECTION_HTTP "$PORT_REDIR"
ok "web/.env : https sur 0.0.0.0:$PORT_HTTPS${PORT_REDIR:+, http :$PORT_REDIR renvoie vers https}"

# ---------------------------------------------------------------------
#  8. Services systemd
# ---------------------------------------------------------------------
etape "Services systemd"

# Services durcis : le système est en lecture seule pour eux, sauf leur dossier data/.
# capacite : vide, ou CAP_NET_BIND_SERVICE pour ouvrir un port < 1024 sans être root.
ecrire_service() {
  local nom="$1" description="$2" dossier="$3" apres="$4" capacite="$5"
  local ambiante=""
  [[ -n "$capacite" ]] && ambiante="AmbientCapabilities=$capacite"
  en_root tee "/etc/systemd/system/$nom.service" >/dev/null <<FIN
# Écrit par install.sh (WebConfig). Relancer install.sh après une mise à jour.
# Démarrer / arrêter : ./webconfig.sh demarrer | arreter (pas de démarrage automatique).
[Unit]
Description=$description
After=$apres
Wants=network-online.target

[Service]
Type=simple
WorkingDirectory=$dossier
ExecStart=$NODE src/server.js
Restart=on-failure
RestartSec=3
User=$UTILISATEUR
Environment=NODE_ENV=production
UMask=0077
$ambiante
CapabilityBoundingSet=$capacite
NoNewPrivileges=true
PrivateTmp=true
PrivateDevices=true
ProtectSystem=strict
ProtectHome=read-only
ReadWritePaths=$dossier/data
ProtectKernelTunables=true
ProtectKernelModules=true
ProtectKernelLogs=true
ProtectControlGroups=true
ProtectClock=true
ProtectHostname=true
RestrictSUIDSGID=true
RestrictRealtime=true
RestrictNamespaces=true
LockPersonality=true
RestrictAddressFamilies=AF_INET AF_INET6 AF_UNIX

[Install]
WantedBy=multi-user.target
FIN
}

capacite_web=""
if (( PORT_HTTPS < 1024 )) || { [[ -n "$PORT_REDIR" ]] && (( PORT_REDIR < 1024 )); }; then
  capacite_web=CAP_NET_BIND_SERVICE
fi
ecrire_service webconfig-api "WebConfig API"         "$DOSSIER/api" "network-online.target" ""
ecrire_service webconfig-web "WebConfig serveur web" "$DOSSIER/web" "network-online.target webconfig-api.service" "$capacite_web"

en_root systemctl daemon-reload
# Pas de démarrage automatique avec la machine : on lance WebConfig quand on en a besoin.
en_root systemctl disable webconfig-api webconfig-web >/dev/null 2>&1 || true
en_root systemctl restart webconfig-api webconfig-web
ok "services installés et démarrés (ils ne se lancent PAS tout seuls au démarrage de la machine)"

if command -v ufw >/dev/null && [[ "$(en_root ufw status 2>/dev/null)" == *"Status: active"* ]]; then
  en_root ufw allow "$PORT_HTTPS/tcp" >/dev/null
  [[ -n "$PORT_REDIR" ]] && en_root ufw allow "$PORT_REDIR/tcp" >/dev/null
  ok "pare-feu ufw : port $PORT_HTTPS${PORT_REDIR:+ et $PORT_REDIR} ouvert (3000 reste fermé)"
fi

# ---------------------------------------------------------------------
#  Vérification finale
# ---------------------------------------------------------------------
etape "Vérification"

attendre() {
  local url="$1" essai
  for essai in $(seq 1 15); do
    [[ "$(curl -fsSk --max-time 3 "$url" 2>/dev/null || true)" == *'"ok"'* ]] && return 0
    (( essai < 15 )) && sleep 1
  done
  return 1
}

resultat=0
verifier() {
  local nom="$1" url="$2" aide="$3"
  if attendre "$url"; then
    ok "$nom $url"
  else
    alerte "$nom ne répond pas sur $url : $aide"
    resultat=1
  fi
}
verifier "API         " http://127.0.0.1:3000/api/sante              "journalctl -u webconfig-api -n 50"
verifier "site (HTTPS)" "https://127.0.0.1:$PORT_HTTPS/api/sante"   "journalctl -u webconfig-web -n 50"

if [[ -n "$PORT_REDIR" ]]; then
  code_http="$(curl -s -o /dev/null -w '%{http_code}' --max-time 3 "http://127.0.0.1:$PORT_REDIR/" || true)"
  if [[ "$code_http" == 301 ]]; then
    ok "http:// redirige vers https://"
  else
    alerte "http://127.0.0.1:$PORT_REDIR/ répond $code_http au lieu de 301 (redirection vers HTTPS)"
    resultat=1
  fi
fi

ip_serveur="$(hostname -I 2>/dev/null | tr ' ' '\n' | grep '^172\.20\.' | head -n 1 || true)"
[[ -z "$ip_serveur" ]] && ip_serveur="$(hostname -I 2>/dev/null | awk '{ print $1 }')"
adresse="https://${ip_serveur:-<IP du serveur>}"
[[ "$PORT_HTTPS" != 443 ]] && adresse="$adresse:$PORT_HTTPS"
echo
if (( resultat == 0 )); then
  printf '\033[1;32mWebConfig est installé et démarré.\033[0m\n'
else
  printf '\033[1;33mInstallation terminée, mais une vérification a échoué (voir ci-dessus).\033[0m\n'
fi
echo "Ouvrir depuis un poste du réseau : $adresse/"
echo
echo "Démarrer / arrêter (pas de démarrage automatique avec la machine) :"
echo "  ./webconfig.sh demarrer     ./webconfig.sh arreter     ./webconfig.sh etat"
echo
echo "Le navigateur va prévenir que le certificat n'est pas reconnu : il a été créé"
echo "pour ce serveur, sans autorité de certification. Vérifier que l'empreinte"
echo "SHA-256 montrée par le navigateur est bien celle-ci, puis accepter :"
echo "  $EMPREINTE"
exit "$resultat"
