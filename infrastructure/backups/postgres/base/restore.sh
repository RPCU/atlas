#!/bin/bash
# Puts the live database back to a backup, in ONE transaction: it either fully
# works or changes nothing. Runs as the app's own role, which owns everything
# in the database but the extensions, so those are left alone.
set -euo pipefail
dump=/restore/db.dump sql=/restore/db.sql

# Extensions, and what belongs to them (owner postgres: PostGIS' spatial_ref_sys)
pg_restore --list "$dump" | grep -vE '^[0-9]+; [0-9]+ [0-9]+ ((EXTENSION|COMMENT) - |.* postgres$)' >/restore/list
pg_restore --use-list=/restore/list --file="$sql" "$dump"
rm "$dump"

export PGOPTIONS='-c lock_timeout=60s -c client_min_messages=warning'
psql --no-psqlrc --quiet --set=ON_ERROR_STOP=1 --single-transaction --output=/dev/null \
  --command="SELECT pg_terminate_backend(pid) FROM pg_stat_activity
             WHERE datname = current_database() AND usename = current_user AND pid <> pg_backend_pid()" \
  --command='DROP OWNED BY CURRENT_USER CASCADE' \
  --file="$sql"
echo "restored $PGDATABASE"
PGOPTIONS='-c client_min_messages=error' vacuumdb --analyze-only --quiet || echo 'could not refresh the statistics, autovacuum will'
