#!/usr/bin/env bash
# Lance le projet avec Docker sur le premier port libre parmi une liste.
# Usage : ./start.sh            (essaie 2727, puis 7272, 2772, 7227)
#         BLACKJACK_PORT=9000 ./start.sh   (impose un port)
set -euo pipefail
cd "$(dirname "$0")"

if [[ -n "${BLACKJACK_PORT:-}" ]]; then
  candidates=("$BLACKJACK_PORT")
else
  candidates=(2727 7272 2772 7227)
fi

# Vrai si quelque chose écoute déjà sur ce port (test sans dépendance, via bash).
port_busy() {
  (: </dev/tcp/127.0.0.1/"$1") 2>/dev/null
}

docker compose build

for port in "${candidates[@]}"; do
  if port_busy "$port"; then
    echo "Port $port déjà utilisé, essai du suivant…"
    continue
  fi
  # Double sécurité : si Docker n'arrive pas à publier le port, on passe au suivant.
  if BLACKJACK_PORT="$port" docker compose up -d; then
    echo
    echo "Blackjack lancé : http://localhost:$port"
    echo "Arrêt : docker compose down"
    exit 0
  fi
  echo "Impossible de publier le port $port, essai du suivant…"
  docker compose down >/dev/null 2>&1 || true
done

echo "Aucun port libre parmi : ${candidates[*]}." >&2
echo "Choisir un port à la main : BLACKJACK_PORT=<port> ./start.sh" >&2
exit 1
