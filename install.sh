#!/usr/bin/env bash
# =====================================================================
#  WebConfig - Installation / mise à jour sur un serveur Linux
#  (Debian ou Ubuntu, avec Apache déjà installé : serveur LAMP)
#
#  Guide complet : docs/installation.md
#
#  Ce que fait le script :
#    1. Node.js 22 (NodeSource) si Node.js 20+ n'est pas déjà là
#    2. npm ci dans api/ et web/
#    3. api/.env et web/.env (créés s'ils n'existent pas) ; l'API n'écoute
#       qu'en local et une clé d'API est partagée entre l'API et le site
#    4. le compte admin du site (s'il n'y en a pas encore)
#    5. services systemd webconfig-api et webconfig-web (durcis)
#    6. Apache : https://<serveur>/webconfig/ avec un certificat créé
#       pour le serveur, http:// redirigé vers https://
#
#  Apache n'est ni installé, ni mis à jour, ni redémarré (seulement
#  rechargé). Aucun site existant n'est modifié : le script ajoute
#    /etc/apache2/conf-available/webconfig.conf      (le relais /webconfig/)
#    /etc/apache2/sites-available/webconfig-ssl.conf (seulement si aucun
#        site n'écoute déjà en HTTPS sur le port 443)
#    /etc/ssl/webconfig/                             (le certificat)
#  et active les modules proxy, proxy_http, headers et ssl.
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
if ! command -v apache2ctl >/dev/null || ! command -v a2enconf >/dev/null; then
  erreur "Apache (apache2) n'est pas installé. Ce script ne l'installe pas : il s'appuie sur le LAMP déjà en place."
fi

if [[ $EUID -ne 0 ]]; then
  info "sudo va demander le mot de passe de $UTILISATEUR."
  sudo -v || erreur "sudo est nécessaire (services systemd, Apache)."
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
    alerte "remplir SSH_MOT_DE_PASSE dans $ENV_API puis : sudo systemctl restart webconfig-api"
  fi
fi

if [[ -f "$ENV_WEB" ]]; then
  ok "web/.env existe déjà : gardé tel quel"
else
  en_utilisateur cp "$DOSSIER/web/.env.example" "$ENV_WEB"
  en_utilisateur chmod 600 "$ENV_WEB"
  ok "web/.env créé (écoute 127.0.0.1:8080, API http://127.0.0.1:3000)"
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
#  5. Services systemd
# ---------------------------------------------------------------------
etape "Services systemd"

# Services durcis : le système est en lecture seule pour eux, sauf leur dossier data/.
ecrire_service() {
  local nom="$1" description="$2" dossier="$3" apres="$4"
  en_root tee "/etc/systemd/system/$nom.service" >/dev/null <<FIN
# Écrit par install.sh (WebConfig). Relancer install.sh après une mise à jour.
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
CapabilityBoundingSet=

[Install]
WantedBy=multi-user.target
FIN
}

ecrire_service webconfig-api "WebConfig API"         "$DOSSIER/api" "network-online.target"
ecrire_service webconfig-web "WebConfig serveur web" "$DOSSIER/web" "network-online.target webconfig-api.service"

en_root systemctl daemon-reload
for service in webconfig-api webconfig-web; do
  en_root systemctl enable "$service" >/dev/null 2>&1
  en_root systemctl restart "$service"
done
ok "webconfig-api et webconfig-web activés et (re)démarrés"

# ---------------------------------------------------------------------
#  6. Certificat HTTPS
# ---------------------------------------------------------------------
etape "Certificat HTTPS"

DOSSIER_CERT=/etc/ssl/webconfig
CERT="$DOSSIER_CERT/webconfig.crt"
CLE="$DOSSIER_CERT/webconfig.key"

if en_root test -s "$CERT" && en_root test -s "$CLE"; then
  ok "certificat existant gardé : $CERT"
else
  # Le certificat couvre les adresses IP du serveur et son nom.
  noms="DNS:$(hostname),DNS:localhost,IP:127.0.0.1"
  for ip in $(hostname -I 2>/dev/null); do
    [[ "$ip" == *:* ]] && continue # IPv6 ignorée
    noms="$noms,IP:$ip"
  done
  en_root mkdir -p "$DOSSIER_CERT"
  en_root chmod 755 "$DOSSIER_CERT"
  en_root openssl req -x509 -newkey rsa:3072 -sha256 -nodes -days 825 \
    -subj "/CN=WebConfig $(hostname)/O=WebConfig" \
    -addext "subjectAltName=$noms" \
    -addext "keyUsage=digitalSignature,keyEncipherment" \
    -addext "extendedKeyUsage=serverAuth" \
    -keyout "$CLE" -out "$CERT" 2>/dev/null
  en_root chmod 600 "$CLE"
  en_root chmod 644 "$CERT"
  ok "certificat créé pour : ${noms//DNS:/}"
fi
EMPREINTE="$(en_root openssl x509 -in "$CERT" -noout -fingerprint -sha256 | cut -d= -f2)"

# ---------------------------------------------------------------------
#  7. Apache (reverse proxy sur /webconfig/, en HTTPS)
# ---------------------------------------------------------------------
etape "Apache"

en_root a2enmod -q proxy proxy_http headers ssl

CONF_APACHE=/etc/apache2/conf-available/webconfig.conf
en_root tee "$CONF_APACHE" >/dev/null <<'FIN'
# WebConfig : /webconfig/ est relayé vers le serveur web Node.js (127.0.0.1:8080).
# Fichier écrit par install.sh. Pour retirer WebConfig d'Apache :
#   sudo a2disconf webconfig && sudo a2dissite webconfig-ssl && sudo systemctl reload apache2
<IfModule mod_proxy.c>
    RedirectMatch ^/webconfig$ /webconfig/

    # En HTTP, on renvoie vers HTTPS : le mot de passe ne passe jamais en clair
    <If "%{HTTPS} != 'on' && %{REQUEST_URI} =~ m#^/webconfig/#">
        Redirect permanent "https://%{HTTP_HOST}%{REQUEST_URI}"
    </If>

    ProxyTimeout 90
    # flushpackets=on : les débits en temps réel arrivent tout de suite
    ProxyPass        /webconfig/ http://127.0.0.1:8080/ flushpackets=on
    ProxyPassReverse /webconfig/ http://127.0.0.1:8080/
    ProxyPassReverseCookiePath / /webconfig/

    <Location /webconfig/>
        # Le serveur web sait que la page est en HTTPS (cookie "Secure")
        RequestHeader set X-Forwarded-Proto "expr=%{REQUEST_SCHEME}"
        <If "%{HTTPS} == 'on'">
            Header always set Strict-Transport-Security "max-age=31536000"
        </If>
    </Location>
</IfModule>
FIN
en_root a2enconf -q webconfig

SITE_SSL=/etc/apache2/sites-available/webconfig-ssl.conf
if en_root apache2ctl -S 2>/dev/null | grep -E ':443[[:space:]]' | grep -qv 'webconfig-ssl.conf'; then
  # Un site HTTPS existe déjà : /webconfig/ y est servi (webconfig.conf vaut pour tous les sites)
  ok "un site HTTPS existe déjà sur le port 443 : WebConfig y est ajouté, son certificat est gardé"
  CERT_UTILISE=""
else
  en_root tee "$SITE_SSL" >/dev/null <<FIN
# Site HTTPS écrit par install.sh (WebConfig). Il sert le même dossier que le site
# HTTP par défaut (/var/www/html) et WebConfig sur /webconfig/.
<IfModule mod_ssl.c>
<VirtualHost *:443>
    DocumentRoot /var/www/html
    SSLEngine on
    SSLCertificateFile    $CERT
    SSLCertificateKeyFile $CLE
    SSLProtocol -all +TLSv1.2 +TLSv1.3
    SSLHonorCipherOrder off
    SSLSessionTickets off
    ErrorLog \${APACHE_LOG_DIR}/webconfig-ssl-error.log
    CustomLog \${APACHE_LOG_DIR}/webconfig-ssl-access.log combined
</VirtualHost>
</IfModule>
FIN
  en_root a2ensite -q webconfig-ssl
  CERT_UTILISE="$CERT"
fi

if en_root apache2ctl configtest; then
  en_root systemctl reload apache2
  ok "Apache rechargé : WebConfig sur https://…/webconfig/"
else
  # On n'applique rien : Apache garde la config qui tourne actuellement.
  en_root a2disconf -q webconfig
  en_root a2dissite -q webconfig-ssl 2>/dev/null || true
  erreur "apache2ctl configtest refuse la configuration. WebConfig a été retiré d'Apache, qui n'a pas été rechargé (il tourne comme avant)."
fi

if command -v ufw >/dev/null && [[ "$(en_root ufw status 2>/dev/null)" == *"Status: active"* ]]; then
  en_root ufw allow 80/tcp >/dev/null
  en_root ufw allow 443/tcp >/dev/null
  ok "pare-feu ufw : ports 80 et 443 ouverts (3000 et 8080 restent fermés)"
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
verifier "API          " http://127.0.0.1:3000/api/sante        "journalctl -u webconfig-api -n 50"
verifier "serveur web  " http://127.0.0.1:8080/api/sante        "journalctl -u webconfig-web -n 50"
verifier "Apache HTTPS " https://127.0.0.1/webconfig/api/sante  "sudo tail /var/log/apache2/error.log"

code_http="$(curl -s -o /dev/null -w '%{http_code}' --max-time 3 http://127.0.0.1/webconfig/ || true)"
if [[ "$code_http" == 301 ]]; then
  ok "http://…/webconfig/ redirige vers https://"
else
  alerte "http://127.0.0.1/webconfig/ répond $code_http au lieu de 301 (redirection vers HTTPS)"
  resultat=1
fi

ip_serveur="$(hostname -I 2>/dev/null | tr ' ' '\n' | grep '^172\.20\.' | head -n 1 || true)"
echo
if (( resultat == 0 )); then
  printf '\033[1;32mWebConfig est installé.\033[0m\n'
else
  printf '\033[1;33mInstallation terminée, mais une vérification a échoué (voir ci-dessus).\033[0m\n'
fi
echo "Ouvrir depuis un poste du réseau : https://${ip_serveur:-<IP du serveur>}/webconfig/"
if [[ -n "${CERT_UTILISE:-}" ]]; then
  echo
  echo "Le navigateur va prévenir que le certificat n'est pas reconnu : il a été créé"
  echo "pour ce serveur, sans autorité de certification. Vérifier que l'empreinte"
  echo "SHA-256 montrée par le navigateur est bien celle-ci, puis accepter :"
  echo "  $EMPREINTE"
fi
exit "$resultat"
