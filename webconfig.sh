#!/usr/bin/env bash
# =====================================================================
#  WebConfig - démarrer, arrêter, voir l'état
#
#     ./webconfig.sh demarrer     lance l'API et le site
#     ./webconfig.sh arreter      les arrête
#     ./webconfig.sh redemarrer   après une modification d'un .env
#     ./webconfig.sh etat         tournent-ils ? à quelle adresse ?
#     ./webconfig.sh journal      les 50 dernières lignes de chaque journal
#
#  Les services sont installés par ./install.sh. Ils ne démarrent pas
#  tout seuls avec la machine.
# =====================================================================

set -euo pipefail

DOSSIER="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SERVICES=(webconfig-api webconfig-web)

ok()     { printf '\033[32mOK\033[0m %s\n' "$*"; }
alerte() { printf '\033[33m!!\033[0m %s\n' "$*"; }

if [[ $EUID -eq 0 ]]; then en_root() { "$@"; }; else en_root() { sudo "$@"; }; fi

[[ -f /etc/systemd/system/webconfig-web.service ]] \
  || { echo "WebConfig n'est pas installé : lancer d'abord ./install.sh" >&2; exit 1; }

# Adresse du site, d'après web/.env
adresse() {
  local port ip
  port="$(sed -n 's/^PORT=//p' "$DOSSIER/web/.env" 2>/dev/null | tail -n 1)"
  ip="$(hostname -I 2>/dev/null | tr ' ' '\n' | grep '^172\.20\.' | head -n 1 || true)"
  [[ -z "$ip" ]] && ip="$(hostname -I 2>/dev/null | awk '{ print $1 }')"
  if [[ "${port:-443}" == 443 ]]; then echo "https://${ip:-<IP du serveur>}/"; else echo "https://${ip:-<IP du serveur>}:$port/"; fi
}

etat() {
  local tout_ok=0 s
  for s in "${SERVICES[@]}"; do
    if systemctl is-active --quiet "$s"; then ok "$s tourne"; else alerte "$s est arrêté"; tout_ok=1; fi
  done
  if (( tout_ok == 0 )); then echo "Site : $(adresse)"; fi
  if systemctl is-enabled --quiet webconfig-web 2>/dev/null; then
    echo "Démarrage automatique avec la machine : oui"
  else
    echo "Démarrage automatique avec la machine : non"
  fi
}

case "${1:-}" in
  demarrer|start)
    en_root systemctl start "${SERVICES[@]}"
    sleep 1
    etat
    ;;
  arreter|stop)
    en_root systemctl stop webconfig-web webconfig-api
    ok "WebConfig arrêté"
    ;;
  redemarrer|restart)
    en_root systemctl restart "${SERVICES[@]}"
    sleep 1
    etat
    ;;
  etat|status)
    etat
    ;;
  journal|logs)
    for s in "${SERVICES[@]}"; do
      echo "----- $s -----"
      en_root journalctl -u "$s" -n 50 --no-pager
    done
    ;;
  *)
    echo "Utilisation : ./webconfig.sh demarrer | arreter | redemarrer | etat | journal"
    exit 1
    ;;
esac
