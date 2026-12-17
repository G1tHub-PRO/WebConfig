#!/usr/bin/env bash
# =====================================================================
#  WebConfig - Installation sur un serveur Linux (Debian / Ubuntu)
#
#  Fait d'un coup ce que décrivent docs/installation-linux.md et
#  docs/installation-web.md :
#    1. Node.js 22 (NodeSource) si Node.js 20+ n'est pas déjà là
#    2. npm ci dans api/ et web/
#    3. api/.env et web/.env (créés seulement s'ils n'existent pas)
#    4. services systemd webconfig-api et webconfig-web
#    5. Apache en reverse proxy : http://<serveur>/webconfig/
#
#  Apache doit déjà être installé (serveur LAMP) : le script ne
#  l'installe pas, ne le met pas à jour et ne touche à aucun site
#  existant. Il ajoute seulement le fichier
#  /etc/apache2/conf-available/webconfig.conf, active les modules
#  proxy et proxy_http, puis recharge Apache (sans le redémarrer).
#
#  Relançable sans casse : les .env existants sont gardés, le reste
#  est simplement réécrit à l'identique.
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

# Si une clé d'API est remplie côté API, le serveur web doit avoir la même.
cle_api="$(lire_env "$ENV_API" API_KEY)"
if [[ -n "$cle_api" && -z "$(lire_env "$ENV_WEB" API_KEY)" ]]; then
  ecrire_env "$ENV_WEB" API_KEY "$cle_api"
  ok "API_KEY de api/.env recopiée dans web/.env"
fi
unset cle_api

info "switchs connus : api/config/switchs.json (vérifier les IP)"

# ---------------------------------------------------------------------
#  4. Services systemd
# ---------------------------------------------------------------------
etape "Services systemd"

ecrire_service() {
  local nom="$1" description="$2" dossier="$3" apres="$4"
  en_root tee "/etc/systemd/system/$nom.service" >/dev/null <<FIN
[Unit]
Description=$description
After=$apres

[Service]
WorkingDirectory=$dossier
ExecStart=$NODE src/server.js
Restart=on-failure
User=$UTILISATEUR

[Install]
WantedBy=multi-user.target
FIN
}

ecrire_service webconfig-api "WebConfig API"               "$DOSSIER/api" "network-online.target"
ecrire_service webconfig-web "WebConfig serveur web"       "$DOSSIER/web" "network-online.target webconfig-api.service"

en_root systemctl daemon-reload
for service in webconfig-api webconfig-web; do
  en_root systemctl enable "$service" >/dev/null 2>&1
  en_root systemctl restart "$service"
done
ok "webconfig-api et webconfig-web activés et (re)démarrés"

# ---------------------------------------------------------------------
#  5. Apache (reverse proxy sur /webconfig/)
# ---------------------------------------------------------------------
etape "Apache"

CONF_APACHE=/etc/apache2/conf-available/webconfig.conf
en_root tee "$CONF_APACHE" >/dev/null <<'FIN'
# WebConfig : /webconfig/ est relayé vers le serveur web Node.js (127.0.0.1:8080).
# Fichier écrit par install.sh. Pour retirer WebConfig d'Apache :
#   sudo a2disconf webconfig && sudo systemctl reload apache2
<IfModule mod_proxy.c>
    RedirectMatch ^/webconfig$ /webconfig/
    ProxyTimeout 90
    # flushpackets=on : les débits en temps réel arrivent tout de suite
    ProxyPass        /webconfig/ http://127.0.0.1:8080/ flushpackets=on
    ProxyPassReverse /webconfig/ http://127.0.0.1:8080/
</IfModule>
FIN

en_root a2enmod -q proxy proxy_http
en_root a2enconf -q webconfig

if en_root apache2ctl configtest; then
  en_root systemctl reload apache2
  ok "Apache rechargé : WebConfig sur /webconfig/"
else
  # On n'applique rien : Apache garde la config qui tourne actuellement.
  en_root a2disconf -q webconfig
  erreur "apache2ctl configtest refuse la configuration. webconfig.conf a été désactivé et Apache n'a pas été rechargé (il tourne comme avant)."
fi

if command -v ufw >/dev/null && [[ "$(en_root ufw status 2>/dev/null)" == *"Status: active"* ]]; then
  en_root ufw allow 80/tcp >/dev/null
  ok "pare-feu ufw : port 80 ouvert"
fi

# ---------------------------------------------------------------------
#  Vérification finale
# ---------------------------------------------------------------------
etape "Vérification"

attendre() {
  local url="$1" essai
  for essai in $(seq 1 15); do
    [[ "$(curl -fsS --max-time 3 "$url" 2>/dev/null || true)" == *'"ok"'* ]] && return 0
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
verifier "API          " http://127.0.0.1:3000/api/sante      "journalctl -u webconfig-api -n 50"
verifier "serveur web  " http://127.0.0.1:8080/api/sante      "journalctl -u webconfig-web -n 50"
verifier "Apache       " http://127.0.0.1/webconfig/api/sante "sudo tail /var/log/apache2/error.log"

ip_serveur="$(hostname -I 2>/dev/null | tr ' ' '\n' | grep '^172\.20\.' | head -n 1 || true)"
echo
if (( resultat == 0 )); then
  printf '\033[1;32mWebConfig est installé.\033[0m\n'
else
  printf '\033[1;33mInstallation terminée, mais une vérification a échoué (voir ci-dessus).\033[0m\n'
fi
echo "Ouvrir depuis un poste du réseau : http://${ip_serveur:-<IP du serveur>}/webconfig/"
exit "$resultat"
