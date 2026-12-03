#!/usr/bin/env bash
# Run the Wrapped pipeline ON the server, using only Docker (no npm / Python install).
# From the folder that has docker-compose.yml and .env:
#
#   analytics/wrapped/run-on-server.sh dry     # read-only: shows who qualifies, writes nothing
#   analytics/wrapped/run-on-server.sh write   # creates the user_wrapped table if needed, writes everyone
#
# Optional: YEAR=2026 (default: this year), ONLY=someone@email.com (one user).
set -euo pipefail

MODE=${1:-dry}
case "$MODE" in dry|write) ;; *) echo "usage: $0 dry|write"; exit 1;; esac
cd "$(dirname "$0")/../.."
[ -f .env ] || { echo "run this from the backend folder that has .env"; exit 1; }

# Read only the DB_* settings from .env (quotes stripped, nothing printed).
while IFS='=' read -r key value; do
  value=${value%$'\r'}; value=${value#\"}; value=${value%\"}; value=${value#\'}; value=${value%\'}
  export "$key=$value"
done < <(grep -E '^DB_(HOST|PORT|USER|PASSWORD|NAME|SSL)=' .env)

# Postgres in docker compose -> share its network and talk to it on localhost.
case "${DB_HOST:-}" in
  db|postgres_db|localhost|127.0.0.1)
    NET=(--network container:postgres_db); export DB_HOST=127.0.0.1 DB_SSL=false ;;
  *) NET=() ;;
esac
echo "DB: ${DB_NAME:-?} on ${DB_HOST:-?} (user ${DB_USER:-?}) · mode: $MODE"

YEAR=${YEAR:-$(date +%Y)}
ARGS="--year $YEAR --env /dev/null"
[ -n "${ONLY:-}" ] && ARGS="$ARGS --user $ONLY"
if [ "$MODE" = dry ]; then
  RUN="python -m wrapped $ARGS --sink none"
else
  RUN="python -c 'import psycopg; from wrapped.config import DbConfig; c = psycopg.connect(**DbConfig().connect_kwargs()); c.execute(open(\"/sql/add-user-wrapped.sql\").read()); c.commit(); print(\"user_wrapped table: ready\")' && python -m wrapped $ARGS --sink postgres"
fi

docker run --rm "${NET[@]}" \
  -e DB_HOST -e DB_PORT -e DB_USER -e DB_PASSWORD -e DB_NAME -e DB_SSL \
  -v "$PWD/analytics/wrapped:/w" -v "$PWD/scripts:/sql:ro" -w /w \
  python:3.12-slim sh -c "pip install -q --disable-pip-version-check --root-user-action=ignore -r requirements.txt && $RUN"
