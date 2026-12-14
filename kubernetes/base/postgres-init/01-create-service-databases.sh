#!/bin/sh
# Runs once, on first start of an empty PostgreSQL volume.
# Creates one role and one database per service. Each role owns only its own
# database, and CONNECT is revoked from PUBLIC, so a service cannot open a
# connection to a database it does not own.
set -eu

psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname postgres \
  -v auth_password="$AUTH_DB_PASSWORD" -v task_password="$TASK_DB_PASSWORD" <<'SQL'
CREATE ROLE taskflow_auth LOGIN PASSWORD :'auth_password';
CREATE ROLE taskflow_tasks LOGIN PASSWORD :'task_password';

CREATE DATABASE taskflow_auth OWNER taskflow_auth;
CREATE DATABASE taskflow_tasks OWNER taskflow_tasks;

REVOKE ALL ON DATABASE taskflow_auth FROM PUBLIC;
REVOKE ALL ON DATABASE taskflow_tasks FROM PUBLIC;
GRANT CONNECT ON DATABASE taskflow_auth TO taskflow_auth;
GRANT CONNECT ON DATABASE taskflow_tasks TO taskflow_tasks;
SQL

for db in taskflow_auth taskflow_tasks; do
  psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname "$db" -c "ALTER SCHEMA public OWNER TO $db; REVOKE ALL ON SCHEMA public FROM PUBLIC;"
done
