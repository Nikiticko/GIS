#!/bin/bash
set -euo pipefail
umask 077

root=/opt/gis-calendar
revision=e46d0014763a7f1a589583ef76b0dc990b40b72d
old="$root/releases/$revision"
prefix=${1:?Вкажіть префікс образів, наприклад ghcr.io/owner}
[[ "$prefix" =~ ^ghcr\.io/[a-z0-9._-]+$ ]] || exit 1
test -f "$old/Dockerfile" -a -f "$old/package-lock.json" -a -f "$old/compose.yaml"
exec 9> /tmp/gis-calendar-operation.lock
flock -n 9 || { echo "Інша операція GIS виконується" >&2; exit 1; }

api_container=$(docker inspect --type container --format '{{.Id}}' gis-calendar-api-1)
web_container=$(docker inspect --type container --format '{{.Id}}' gis-calendar-web-1)
api_source=$(docker inspect --type container --format '{{.Image}}' "$api_container")
web_source=$(docker inspect --type container --format '{{.Image}}' "$web_container")
[[ "$api_source" == sha256:b3973d8e5a2d6c0ba67e230972b9fa66f0347f5ba82077ee68aec49a22f38a20 ]]
[[ "$web_source" == sha256:2fd07d492da4fed01c4035789ea3c9555fa65260c7aa5e836d8cd9c9da60286f ]]
for service in api web; do
  name="gis-calendar-$service-1"
  [[ "$(docker inspect --type container --format '{{.State.Health.Status}}' "$name")" == healthy ]]
  [[ "$(docker inspect --type container --format '{{index .Config.Labels "com.docker.compose.service"}}' "$name")" == "$service" ]]
done

api_ref="$prefix/gis-api:legacy-$revision"
web_ref="$prefix/gis-web:legacy-$revision"
docker build -f "$old/Dockerfile" --target api -t "$api_ref" "$old"
docker build -f "$old/Dockerfile" --target web -t "$web_ref" "$old"

docker run --rm --network none --entrypoint node "$api_ref" --check dist-api/index.js
docker run --rm --network none --entrypoint node "$api_ref" --input-type=module -e "await import('pg'); await import('drizzle-orm')"
docker run --rm --network none -e DOMAIN=gis-calendar.tech --entrypoint caddy "$web_ref" validate --config /etc/caddy/Caddyfile
docker run --rm --network none --entrypoint sh "$web_ref" -c 'test -s /srv/index.html'

# Read-only schema probes for every column required when the old API starts.
docker exec gis-calendar-db-1 psql -U gis -d gis -X -v ON_ERROR_STOP=1 -q -c '
  BEGIN READ ONLY;
  SELECT key_code, confidential_access FROM users LIMIT 0;
  SELECT subject_user_id, payload FROM notifications LIMIT 0;
  SELECT storage_deleted_at FROM attachments LIMIT 0;
  SELECT project_id, cost, comment FROM project_confidential LIMIT 0;
  SELECT storage_key FROM confidential_attachments LIMIT 0;
  SELECT count FROM login_attempts LIMIT 0;
  SELECT telegram_user_id FROM telegram_links LIMIT 0;
  SELECT notification_id FROM telegram_attachment_deliveries LIMIT 0;
  SELECT storage_key FROM storage_deletion_jobs LIMIT 0;
  SELECT created_at FROM drizzle.__drizzle_migrations LIMIT 0;
  ROLLBACK;
' >/dev/null

[[ "$(docker inspect --type container --format '{{.Id}}' gis-calendar-api-1)" == "$api_container" ]]
[[ "$(docker inspect --type container --format '{{.Id}}' gis-calendar-web-1)" == "$web_container" ]]
api_id=$(docker image inspect --format '{{.Id}}' "$api_ref")
web_id=$(docker image inspect --format '{{.Id}}' "$web_ref")
[[ "$api_id" =~ ^sha256:[a-f0-9]{64}$ && "$web_id" =~ ^sha256:[a-f0-9]{64}$ ]]
install -d -m 700 "$root/legacy-rollback"
printf '%s %s %s\n' "$api_container" "$api_source" "$api_id" > "$root/legacy-rollback/api.record.tmp"
printf '%s %s %s\n' "$web_container" "$web_source" "$web_id" > "$root/legacy-rollback/web.record.tmp"
chmod 600 "$root/legacy-rollback/"*.record.tmp
mv "$root/legacy-rollback/api.record.tmp" "$root/legacy-rollback/api.record"
mv "$root/legacy-rollback/web.record.tmp" "$root/legacy-rollback/web.record"
echo "Образи старого випуску перевірено; записи відкату підготовлено."
echo "API: $api_ref $api_id"
echo "Web: $web_ref $web_id"
