#!/bin/sh
# Applies migrations for each service-owned database. Each service migrates
# with its own role, which owns its database; neither can touch the other.
set -eu

PRISMA=/app/node_modules/.bin/prisma

echo "Applying auth-service migrations"
DATABASE_URL="$AUTH_DATABASE_URL" "$PRISMA" migrate deploy --schema /app/services/auth-service/prisma/schema.prisma

echo "Applying task-service migrations"
DATABASE_URL="$TASK_DATABASE_URL" "$PRISMA" migrate deploy --schema /app/services/task-service/prisma/schema.prisma

echo "All migrations applied"
