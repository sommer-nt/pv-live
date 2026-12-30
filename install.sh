#!/usr/bin/env bash
# Einrichtung auf dem Server – setzt den laufenden heatpump-live-Stack (InfluxDB) voraus.
set -euo pipefail
cd "$(dirname "$0")"
WP="${WP_DIR:-$HOME/heatpump-live}"
[ -f "$WP/.env" ] || { echo "Nicht gefunden: $WP/.env (heatpump-live). Pfad mit WP_DIR=... angeben."; exit 1; }
set -a; . "$WP/.env"; set +a
[ -n "${INFLUX_READ_TOKEN:-}" ] || { echo "INFLUX_READ_TOKEN fehlt in $WP/.env"; exit 1; }
printf 'INFLUX_TOKEN=%s\n' "$INFLUX_READ_TOKEN" > .env && chmod 600 .env
echo "→ Historie importieren (Tageswerte seit 04/2022, Stundenwerte seit 10/2024) …"
docker compose build pv
docker compose run --rm -v "$PWD/backfill:/backfill:ro" -e INFLUX_TOKEN="$INFLUX_ADMIN_TOKEN" pv python /backfill/import.py
echo "→ Seite starten …"
docker compose up -d pv
echo "Fertig: http://127.0.0.1:8502 (öffentlich nach nginx-Einrichtung unter https://pv.sommer-nt.de)"
