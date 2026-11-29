set -eu -o pipefail
umask 077
origin=$1
digest=$2
tls=$3
fail() { printf 'OGTM_ERROR %s\n' "$1"; exit 1; }
phase() { printf 'OGTM_PHASE %s\n' "$1"; }
phase preflight
[[ $(uname -s) == Linux ]] || fail linux
for tool in git docker tar sha256sum curl flock; do command -v "$tool" >/dev/null || fail prerequisites; done
docker compose version >/dev/null 2>&1 && docker info >/dev/null 2>&1 || fail docker
root="$HOME/opengtm-desktop-server"
[[ ! -L "$root" ]] || fail occupied
mkdir -p "$root"
[[ -O "$root" ]] || fail occupied
exec 9<"$root"
flock -n 9 || fail busy
if [[ ! -f "$root/.opengtm-ssh-install" ]]; then
  [[ -z "$(ls -A "$root")" ]] || fail occupied
  [[ -z "$(docker ps -aq --filter label=com.docker.compose.project=opengtm_ssh)" ]] || fail occupied
  [[ -z "$(docker volume ls -q --filter label=com.docker.compose.project=opengtm_ssh)" ]] || fail occupied
  touch "$root/.opengtm-ssh-install"
fi
stage=$(mktemp -d "$root/.upload.XXXXXX")
trap 'rm -rf -- "$stage"' EXIT
phase transfer
cat > "$stage/source.tgz"
echo "$digest  $stage/source.tgz" | sha256sum -c - >/dev/null || fail integrity
if [[ -d "$root/app" ]]; then
  [[ $(cat "$root/app/.opengtm-package") == "$digest $origin $tls" ]] || fail different
else
  mkdir "$stage/app"
  (umask 022; tar -xzf "$stage/source.tgz" --no-same-owner -C "$stage/app")
  cd "$stage/app"
  chmod -R u=rwX,go=rX .
  sed -i 's/\r$//' scripts/install.sh apps/browser-service/scripts/entrypoint.sh
  chmod 755 apps/browser-service/scripts/entrypoint.sh
  bash scripts/install.sh --no-start > "$root/install.log" 2>&1 || fail configure
  printf '\nAPP_ENV=production\nCOMPOSE_PROJECT_NAME=opengtm_ssh\nPORT=127.0.0.1:3000\nOUTREACH_PUBLIC_BASE_URL=%s\nCORS_ORIGINS=%s,opengtm-app://workspace,https://localhost,capacitor://localhost\n' "$origin" "$origin" >> .env
  # Compose normally shares source-build tags across projects on a host.
  printf 'services:\n' > docker-compose.override.yml
  for service in api-go worker-go migrate scheduler-go browser; do
    printf '  %s:\n    image: opengtm-ssh-%s:%s\n' "$service" "$service" "${digest:0:16}" >> docker-compose.override.yml
  done
  if [[ "$tls" == caddy ]]; then
    printf '%s {\n  reverse_proxy nginx:80\n}\n' "$origin" > Caddyfile
    cat >> docker-compose.override.yml <<'CADDY'
  edge:
    image: caddy:2-alpine
    restart: unless-stopped
    ports: ["80:80", "443:443"]
    volumes:
      - ./Caddyfile:/etc/caddy/Caddyfile:ro
      - edge_data:/data
      - edge_config:/config
    networks: [lead_net]
    depends_on: [nginx]
volumes:
  edge_data:
  edge_config:
CADDY
  fi
  printf '%s %s %s\n' "$digest" "$origin" "$tls" > .opengtm-package
  mv "$stage/app" "$root/app"
fi
cd "$root/app"
phase build
(umask 022; docker compose up -d --build) >> "$root/install.log" 2>&1 || fail build
phase health
for attempt in {1..60}; do
  if [[ $(docker inspect -f '{{.State.Health.Status}}' "$(docker compose ps -q browser)" 2>/dev/null) == healthy ]] &&
    [[ $(docker compose ps --status running -q worker-go scheduler-go | wc -l) -eq 2 ]] &&
    status=$(curl -fsS --max-time 3 http://127.0.0.1:3000/auth/setup/status) &&
    [[ "$status" == *'"setup_required"'* ]]; then
    if [[ "$status" =~ \"setup_required\"[[:space:]]*:[[:space:]]*true ]]; then
      token=$(docker compose logs --no-color --tail=250 api-go | sed -nE 's/.*"setup_token"[[:space:]]*:[[:space:]]*"([a-zA-Z0-9_-]{32})".*/\1/p; s/.*setup_token=([a-zA-Z0-9_-]{32})([[:space:]].*)?$/\1/p' | tail -1)
      [[ -z "$token" ]] || printf 'OGTM_TOKEN %s\n' "$token"
    fi
    printf 'OGTM_READY\n'
    exit 0
  fi
  sleep 2
done
fail health
