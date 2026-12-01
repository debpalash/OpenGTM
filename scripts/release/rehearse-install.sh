#!/usr/bin/env bash
# Fresh-install rehearsal (release gate for issue #120): bring up the default Compose stack from a clean state,
# complete first-run setup through the API the way the /setup page does, log in, seed the demo workbook and
# read it back, and check the UI and /healthz. Prints PASS/FAIL per step; exits non-zero on any failure.
#
#   scripts/release/rehearse-install.sh
#
# Environment (all optional):
#   REHEARSAL_NO_BUILD=1       reuse the images from an earlier rehearsal instead of building
#   REHEARSAL_KEEP=1           leave the stack running after the run (prints the cleanup command)
#   REHEARSAL_PRUNE_IMAGES=1   also remove the rehearsal images at the end
#   REHEARSAL_HEALTH_TIMEOUT   seconds to wait for health (default 240)
#   REHEARSAL_TMPDIR           where the work dir (generated env file) lives (default ~/.cache)
#   REHEARSAL_EXPECT_ARCH      fail unless the built images are this platform (e.g. linux/arm64)
#
# The stack runs as project opengtm-rehearsal-<pid> on random free loopback ports and its own subnet. It is
# always removed on exit (`down -v`, scoped to that project). See docs/operations/release-rehearsals.md.
set -uo pipefail
. "$(dirname "${BASH_SOURCE[0]}")/rehearsal-lib.sh"

rh_init "Fresh-install rehearsal"
START=$SECONDS

# The rehearsal generates its own env file (random ports, its own subnet). What a user gets is the `.env`
# scripts/install.sh writes: run the installer with --no-start in a scratch copy (it never touches this checkout)
# and let Compose validate that file against the real docker-compose.yml.
installer_env() {
  local d="$RH_WORK/installer" k out
  mkdir -p "$d/scripts" && cp "$RH_ROOT/docker-compose.yml" "$RH_ROOT/.env.example" "$d/" && cp "$RH_ROOT/scripts/install.sh" "$d/scripts/" || return 1
  (cd "$d" && bash scripts/install.sh --no-start) >"$RH_WORK/installer.out" 2>&1 || { echo "scripts/install.sh --no-start failed:"; tail -n 10 "$RH_WORK/installer.out"; return 1; }
  [[ -s "$d/.env" ]] || { echo "the installer wrote no .env"; return 1; }
  for k in SECRET_KEY INTERNAL_SERVICE_TOKEN BROWSER_SERVICE_TOKEN POSTGRES_PASSWORD YUPCHA_RUNTIME_DB_PASSWORD; do
    grep -Eq "^$k=[0-9a-f]{32,}$" "$d/.env" || { echo "the installer's .env has no generated $k of at least 32 characters"; return 1; }
  done
  out="$(cd "$RH_ROOT" && docker compose -p "$RH_PROJECT-installer" --env-file "$d/.env" -f docker-compose.yml config -q 2>&1)" \
    || { echo "Compose rejects the .env scripts/install.sh generates: $(tail -n 3 <<<"$out")"; return 1; }
  echo "scripts/install.sh --no-start wrote a .env with the five generated secrets; docker compose config accepts it"
}

rh_step "scripts/install.sh writes a .env Compose accepts"  installer_env
rh_step "Dockerfile Go version matches go.mod's toolchain" rh_toolchain_pin
rh_step "build or reuse the stack images"                 rh_build
rh_step "images are built for one platform"               rh_image_arch
rh_step "start the default stack from clean volumes"      rh_up
rh_step "stack becomes healthy (migrate ok, /healthz)"    rh_wait_healthy
rh_step "first-run setup through the API (setup token)"   rh_first_run_setup
rh_step "log in and read /auth/me"                        rh_login
rh_step "seed the demo workbook (compose demo profile)"   rh_seed_demo
rh_step "read the seeded workbook back through the API"   rh_check_demo_workbook
rh_step "UI index and bundle are served"                  rh_check_ui
rh_step "/healthz"                                        rh_check_healthz
rh_step "the API reports the CHANGELOG's release version"  rh_check_version
rh_info "elapsed $((SECONDS - START))s"
rh_finish
