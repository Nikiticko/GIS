#!/bin/bash
set -euo pipefail
exec </dev/null
umask 077
trap 'status=$?; echo "Помилка розгортання на рядку $LINENO (код $status)." >&2' ERR

revision=${1:?Потрібен SHA коміту}
image_prefix=${2:?Потрібен префікс GHCR}
data_change=${3:-1}
api_change=${4:-1}
web_change=${5:-1}
[[ "$revision" =~ ^[a-f0-9]{40}$ ]] || { echo "Некоректний SHA" >&2; exit 1; }
[[ "$image_prefix" =~ ^ghcr\.io/[a-z0-9._-]+$ ]] || { echo "Некоректний шлях GHCR" >&2; exit 1; }
[[ "$data_change" =~ ^[01]$ ]] || { echo "Некоректний прапорець зміни даних" >&2; exit 1; }
[[ "$api_change" =~ ^[01]$ && "$web_change" =~ ^[01]$ ]] || { echo "Некоректні прапорці змін сервісів" >&2; exit 1; }

root=/opt/gis-calendar
source_dir=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
release="$root/releases/$revision"
test -f "$root/.env" || { echo "Не налаштовано середовище на VPS" >&2; exit 1; }
test -f "$source_dir/compose.yaml" -a -f "$source_dir/backup.sh" -a -f "$source_dir/rollback.sh" || { echo "Файли версії не передано" >&2; exit 1; }
available_kb=$(df -Pk "$root" | awk 'NR == 2 {print $4}')
(( available_kb >= 1048576 )) || { echo "Для розгортання потрібно щонайменше 1 ГіБ вільного місця" >&2; exit 1; }
exec 9> /tmp/gis-calendar-operation.lock
lock_started=$SECONDS
echo "$(date -Is) Очікування блокування деплою"
flock -w 3600 9 || { echo "Інша операція все ще виконується" >&2; exit 1; }
echo "$(date -Is) Блокування отримано за $((SECONDS - lock_started)) с"

stage() {
  local label=$1 started=$SECONDS result
  shift
  echo "$(date -Is) Етап: $label — початок" >&2
  if "$@"; then result=0; else result=$?; fi
  echo "$(date -Is) Етап: $label — завершено за $((SECONDS - started)) с (код $result)" >&2
  return "$result"
}

write_release_env() {
  printf 'GIS_IMAGE_PREFIX=%s\nGIS_API_TAG=%s\nGIS_WEB_TAG=%s\n' "$image_prefix" "$1" "$2" > "$release/release.env.tmp"
  chmod 600 "$release/release.env.tmp"
  mv "$release/release.env.tmp" "$release/release.env"
}
prepare_release() {
  install -d -m 700 "$release/scripts"
  install -m 644 "$source_dir/compose.yaml" "$release/compose.yaml"
  install -m 755 "$source_dir/backup.sh" "$release/scripts/backup.sh"
  install -m 755 "$source_dir/rollback.sh" "$release/scripts/rollback.sh"
  previous_api=$(sed -n 's/^GIS_API_TAG=//p' "$root/current/release.env" 2>/dev/null | head -n 1 || true)
  previous_web=$(sed -n 's/^GIS_WEB_TAG=//p' "$root/current/release.env" 2>/dev/null | head -n 1 || true)
  previous_revision=$(basename "$(readlink -f "$root/current" 2>/dev/null || true)")
  [[ "$previous_revision" =~ ^[a-f0-9]{40}$ ]] || previous_revision=
  [[ "$previous_api" =~ ^[a-f0-9]{40}$ ]] || previous_api=$previous_revision
  [[ "$previous_web" =~ ^[a-f0-9]{40}$ ]] || previous_web=$previous_revision
  write_release_env "${previous_api:-$revision}" "${previous_web:-$revision}"
}
stage "подготовка выпуска" prepare_release
compose=(docker compose -p gis-calendar --project-directory "$release" --env-file "$root/.env" --env-file "$release/release.env" -f "$release/compose.yaml")

stage "підготовка PostgreSQL" "${compose[@]}" up -d --wait db
pull_services=()
if [[ "$api_change" == 1 ]] || [[ -z "$("${compose[@]}" ps -q api)" ]]; then pull_services+=(api); fi
if [[ "$web_change" == 1 ]] || [[ -z "$("${compose[@]}" ps -q web)" ]]; then pull_services+=(web); fi
if ((${#pull_services[@]})); then
  stage "завантаження образів GHCR" env GIS_API_TAG="$revision" GIS_WEB_TAG="$revision" "${compose[@]}" pull "${pull_services[@]}"
fi
audit_api_tag=$previous_api
if [[ "$api_change" == 1 ]] || [[ -z "$("${compose[@]}" ps -q api)" ]]; then audit_api_tag=$revision; fi
report=$(stage "перевірка міграцій" env GIS_API_TAG="$audit_api_tag" "${compose[@]}" run --rm --no-deps -T api node server/pending-migrations.mjs)
pending_count=0 pending_tags= rollback_safe=1 data_exists=0
while IFS='=' read -r key value; do
  case "$key" in
    pending_count) pending_count=$value ;;
    pending_tags) pending_tags=$value ;;
    rollback_safe) rollback_safe=$value ;;
    data_exists) data_exists=$value ;;
  esac
done <<< "$report"
[[ "$pending_count" =~ ^[0-9]+$ && "$rollback_safe" =~ ^[01]$ && "$data_exists" =~ ^[01]$ ]] || { echo "Некоректний результат аудиту міграцій" >&2; exit 1; }
echo "Неприменённые миграции: ${pending_tags:-нет}"
if (( pending_count > 0 )) && [[ "$rollback_safe" != 1 ]]; then
  echo "Деплой остановлен: проверьте обратную совместимость и добавьте миграцию в deploy-policy.json только для аддитивного изменения." >&2
  exit 1
fi
rollback_image() {
  local service=$1 container image id tag recovery_ref source_label image_label
  container=$("${compose[@]}" ps -q "$service")
  [[ -n "$container" ]] || { echo "Немає запущеного контейнера $service для безпечного відновлення" >&2; return 1; }
  container=$(docker inspect --type container --format '{{.Id}}' "$container")
  image=$(docker inspect --type container --format '{{.Image}}' "$container")
  [[ "$image" =~ ^sha256:[a-f0-9]{64}$ ]] || { echo "Некоректний ID образу $service" >&2; return 1; }
  if id=$(docker image inspect --format '{{.Id}}' "$image" 2>/dev/null); then
    [[ "$id" == "$image" ]] || { echo "ID образу $service не збігається" >&2; return 1; }
  else
    recovery_ref="$image_prefix/gis-$service:recovered-${image#sha256:}"
    id=$(docker image inspect --format '{{.Id}}' "$recovery_ref" 2>/dev/null) || {
      echo "Образ $service ($image) відсутній. Потрібен перевірений локальний знімок працюючого контейнера." >&2
      return 1
    }
    source_label=$(docker image inspect --format '{{index .Config.Labels "gis.rollback.source_container"}}' "$recovery_ref")
    image_label=$(docker image inspect --format '{{index .Config.Labels "gis.rollback.source_image"}}' "$recovery_ref")
    [[ "$source_label" == "$container" && "$image_label" == "$image" ]] || {
      echo "Знімок $service не відповідає поточному контейнеру та його образу" >&2
      return 1
    }
    echo "$(date -Is) Використано локальний знімок контейнера $service для відкату" >&2
  fi
  [[ "$id" =~ ^sha256:[a-f0-9]{64}$ ]] || return 1
  tag="rollback-${id#sha256:}"
  docker image tag "$id" "$image_prefix/gis-$service:$tag"
  [[ "$(docker image inspect --format '{{.Id}}' "$image_prefix/gis-$service:$tag")" == "$id" ]] || return 1
  if [[ "$service" == api ]]; then rollback_api_tag=$tag; rollback_api_source=$image; rollback_api_id=$id; else rollback_web_tag=$tag; rollback_web_source=$image; rollback_web_id=$id; fi
}
stage "закріплення образів для відкату" rollback_image api
stage "закріплення образів web для відкату" rollback_image web
if [[ "$(readlink -f "$root/current" 2>/dev/null || true)" != "$release" || ! -f "$release/rollback.env" ]]; then
  printf 'GIS_PREVIOUS_API_TAG=%s\nGIS_PREVIOUS_WEB_TAG=%s\nGIS_ROLLBACK_SAFE=%s\n' \
    "$rollback_api_tag" "$rollback_web_tag" "$rollback_safe" > "$release/rollback.env"
  chmod 600 "$release/rollback.env"
fi

if [[ "$data_exists" == 1 ]] && { (( pending_count > 0 )) || [[ "$data_change" == 1 ]]; }; then
  backup_compose="$root/current/compose.yaml"
  backup_env="$root/current/release.env"
  if [[ ! -f "$backup_compose" ]]; then backup_compose="$release/compose.yaml"; backup_env="$release/release.env"; fi
  stage "резервная копия перед изменениями данных" env \
    GIS_COMPOSE_FILE="$backup_compose" \
    GIS_RELEASE_ENV="$backup_env" \
    GIS_BACKUP_REMOTE="${GIS_BACKUP_REMOTE:-gis-encrypted:backups}" \
    GIS_OPERATION_LOCK_HELD=1 bash "$source_dir/backup.sh"
fi
if (( pending_count > 0 )); then
  stage "применение совместимых миграций" env GIS_API_TAG="$revision" "${compose[@]}" run --rm --no-deps -T api node dist-api/migrate.js
fi

update_service() {
  local service=$1 previous=$2 source_id=$3 rollback_id=$4 current_id desired_id started=$SECONDS
  current_id=$(docker inspect --type container --format '{{.Image}}' "$("${compose[@]}" ps -q "$service")")
  desired_id=$(docker image inspect "$image_prefix/gis-$service:$revision" --format '{{.Id}}')
  if [[ -n "$current_id" && "$current_id" == "$desired_id" ]]; then
    echo "$(date -Is) Этап: $service — образ уже актуален, перезапуск пропущен ($((SECONDS - started)) с)"
    return 0
  fi
  [[ "$previous" =~ ^rollback-[a-f0-9]{64}$ ]] || { echo "Немає перевіреного образу відкату $service" >&2; return 1; }
  [[ "$current_id" == "$source_id" && "$(docker image inspect --format '{{.Id}}' "$image_prefix/gis-$service:$previous")" == "$rollback_id" ]] || { echo "Контейнер або образ відкату $service змінився" >&2; return 1; }
  echo "$(date -Is) Обновление $service"
  if env "GIS_${service^^}_TAG=$revision" "${compose[@]}" up -d --no-deps --wait --wait-timeout 120 "$service"; then
    echo "$(date -Is) Этап: $service — успешно за $((SECONDS - started)) с"
    return 0
  fi
  if [[ "$service" != api ]] || [[ "$rollback_safe" == 1 ]]; then
    echo "$(date -Is) Возврат $service к $previous"
    env "GIS_${service^^}_TAG=$previous" "${compose[@]}" up -d --no-deps --wait --wait-timeout 120 "$service" || { echo "Не удалось вернуть предыдущий образ $service" >&2; return 1; }
  else
    echo "Автоматический возврат $service запрещён: совместимость не подтверждена." >&2
  fi
  echo "$(date -Is) Этап: $service — ошибка через $((SECONDS - started)) с" >&2
  return 1
}

if [[ "$api_change" == 1 ]] || [[ -z "$("${compose[@]}" ps -q api)" ]]; then
  started=$SECONDS; echo "$(date -Is) Этап: обновление API — начало"
  update_service api "$rollback_api_tag" "$rollback_api_source" "$rollback_api_id"
  write_release_env "$revision" "$previous_web"
  ln -sfn "$release" "$root/current"
  echo "$(date -Is) Этап: обновление API — завершено за $((SECONDS - started)) с"
fi
if [[ "$web_change" == 1 ]] || [[ -z "$("${compose[@]}" ps -q web)" ]]; then
  started=$SECONDS; echo "$(date -Is) Этап: обновление web — начало"
  update_service web "$rollback_web_tag" "$rollback_web_source" "$rollback_web_id"
  api_tag=$(sed -n 's/^GIS_API_TAG=//p' "$release/release.env" | head -n 1)
  write_release_env "$api_tag" "$revision"
  ln -sfn "$release" "$root/current"
  echo "$(date -Is) Этап: обновление web — завершено за $((SECONDS - started)) с"
fi

stage "проверка состояния сервисов" bash -c '
  compose=(docker compose -p gis-calendar --project-directory "$1" --env-file "$2/.env" --env-file "$1/release.env" -f "$1/compose.yaml")
  for service in db api web; do
    container=$("${compose[@]}" ps -q "$service")
    [[ -n "$container" ]] || { echo "Контейнер $service отсутствует" >&2; exit 1; }
    state=$(docker inspect --format "{{.State.Status}} {{if .State.Health}}{{.State.Health.Status}}{{else}}none{{end}}" "$container")
    [[ "$state" == "running healthy" ]] || { echo "Контейнер $service: $state" >&2; exit 1; }
    echo "$service: $state"
  done
' _ "$release" "$root"
stage "проверка HTTPS и API" bash -c '
  curl --fail --silent --show-error --noproxy "*" --max-time 15 --retry 6 --retry-delay 5 --retry-all-errors --resolve gis-calendar.tech:443:127.0.0.1 https://gis-calendar.tech/ | grep "<div id=\"root\"" >/dev/null
  curl --fail --silent --show-error --noproxy "*" --max-time 15 --retry 6 --retry-delay 5 --retry-all-errors --resolve gis-calendar.tech:443:127.0.0.1 https://gis-calendar.tech/api/health | grep -E "\"status\"[[:space:]]*:[[:space:]]*\"ok\"" >/dev/null
'
ln -sfn "$release" "$root/current"
[[ "$(readlink "$root/current")" == "$release" ]] || { echo "Не удалось обновить current" >&2; exit 1; }
echo "GIS_DEPLOY_SUCCESS $revision"
