#!/bin/sh
# Применяет SQL-миграции и pg_dump-дампы через psql до старта приложения.
# Файлы: /app/db/migrations/*.sql, /app/db/dump.sql, /app/dump.sql.
# Каждый применённый файл регистрируется в schema_migrations (checksum = sha256),
# поэтому код-миграторы приложений пропускают их повторно.
set -e
if [ -z "$DATABASE_URL" ]; then
  exit 0
fi
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -c "CREATE TABLE IF NOT EXISTS schema_migrations (version TEXT PRIMARY KEY, name TEXT NOT NULL, checksum TEXT NOT NULL, applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW())" >/dev/null 2>&1 || true
for f in /app/db/migrations/*.sql /app/db/dump.sql /app/dump.sql; do
  [ -f "$f" ] || continue
  v=$(basename "$f" .sql)
  if [ "$(psql "$DATABASE_URL" -tAc "SELECT EXISTS (SELECT 1 FROM schema_migrations WHERE version='$v')" 2>/dev/null)" != "t" ]; then
    psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f "$f"
    s=$(sha256sum "$f" | cut -d" " -f1)
    psql "$DATABASE_URL" -q -c "INSERT INTO schema_migrations (version, name, checksum) VALUES ('$v', '$v', '$s') ON CONFLICT (version) DO NOTHING"
  fi
done
