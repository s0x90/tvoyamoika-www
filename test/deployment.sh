#!/usr/bin/env bash
set -euo pipefail
cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.."

scratch=$(mktemp -d /tmp/tvoyamoika-deployment.XXXXXXXX)
docker_ready=false
cleanup() {
    if $docker_ready; then production '' down --volumes >/dev/null || true; fi
    find "$scratch" -depth -delete
}
trap cleanup EXIT
cp -R -- admin public server shared deploy .dockerignore .env.example Dockerfile package.json pnpm-lock.yaml vite.config.js compose*.yaml "$scratch"
source "$scratch/deploy/common.sh"
production_project="tvoyamoika-test-$$"
require_local_docker
docker_ready=true
if (DOCKER_HOST=ssh://example.invalid DOCKER_CONTEXT= require_local_docker); then die 'A remote Docker endpoint was accepted.'; fi

cat > .env <<'EOF'
PORT=18086
ADMIN_USER=production-test
COMPOSE_PROJECT_NAME=other-test-project
EOF
cat > .env.dev <<'EOF'
PORT=18087
ADMIN_USER=development-test
EOF
export PORT=9999 ADMIN_USER=exported-user SECURE_COOKIES=false TRUSTED_PROXY_ADDRESSES=192.0.2.1
production '' config --format json | jq -e --arg project "$production_project" '
    .name == $project and .services.web.network_mode == "host" and
    (.services.web.ports // []) == [] and
    (.services.web.environment | .PORT == "18086" and .ADMIN_USER == "production-test" and
        .SECURE_COOKIES == "true" and .TRUSTED_PROXY_ADDRESSES == "127.0.0.1")
' >/dev/null
compose_for "$production_project-dev" .env.dev compose.dev.yaml '' config --format json | jq -e '
    .services.web.ports[0].published == "18087" and
    (.services.web.environment | .ADMIN_USER == "development-test" and .TRUSTED_PROXY_ADDRESSES == "")
' >/dev/null

# Keep the same Compose health probe while shortening waits for injected failures.
sed -e 's/interval: 10s/interval: 1s/' -e 's/retries: 5/retries: 2/' -e 's/start_period: 5s/start_period: 1s/' compose.yaml > compose.tmp
mv compose.tmp compose.yaml
port=$(production_port)
deploy_web "$port" good ''
old=$(web_container)
expected_image=$(docker inspect --format '{{.Image}}' "$old")
if (check_installed_port 18089 "$old"); then die 'A port change was accepted.'; fi

source deploy/bootstrap-settings.sh
test_bootstrap_settings() (
    # Treat the default port as occupied and exercise Compose's dotenv decoder.
    ss() { if [[ $3 == 'sport = :8086' ]]; then printf '%s\n' occupied; fi; }
    mv .env previous.bootstrap.env
    trap 'mv -f -- previous.bootstrap.env .env' EXIT
    fixture_domain=preview.example.test
    fixture_user='bootstrap$admin'
    fixture_password=$'1$abc\'#"\\n literal fixture\\'
    printf -v too_long '🙂%.0s' {1..129}
    if (bootstrap_settings "$fixture_domain" "$fixture_user" "$expected_image" <<< "$too_long"); then
        die 'Bootstrap accepted a password longer than the release allows.'
    fi
    if (bootstrap_settings "$fixture_domain" $'\xc2\xa0operator' "$expected_image" <<< "$fixture_password"); then
        die 'Bootstrap accepted a username that the release would trim.'
    fi
    if (bootstrap_settings "$fixture_domain" "$fixture_user" "$expected_image" <<< $'invalid fixture password \xff'); then
        die 'Bootstrap accepted malformed UTF-8.'
    fi
    [[ ! -e .env ]]
    bootstrap_settings "$fixture_domain" "$fixture_user" "$expected_image" <<< '🙂🙂🙂🙂🙂🙂🙂🙂'
    rm -- .env
    bootstrap_settings "$fixture_domain" "$fixture_user" "$expected_image" <<< "$fixture_password"
    [[ $(production_port) == 8087 ]]
    cp .env expected.bootstrap.env
    if (bootstrap_settings other.example.test "$fixture_user" "$expected_image" <<< "$fixture_password"); then
        die 'Bootstrap overwrote the installed domain.'
    fi
    if (bootstrap_settings "$fixture_domain" "$fixture_user" "$expected_image" <<< 'a different fixture password'); then
        die 'Bootstrap replaced existing admin credentials.'
    fi
    bootstrap_settings "$fixture_domain" "$fixture_user" "$expected_image" <<< "$fixture_password"
    cmp expected.bootstrap.env .env
)
test_bootstrap_settings

# A registry release must match the signed revision and use the exact image ID.
verify_release_image() (
    release_revision=approved-revision
    release_version=v1.2.3
    docker() {
        case "$1 $2" in
            'pull --platform')
                [[ $3 == linux/amd64 && $4 == "ghcr.io/s0x90/$production_project:v1.2.3" ]]
                ;;
            'image inspect')
                [[ $5 == "ghcr.io/s0x90/$production_project:v1.2.3" ]] || return 1
                printf '%s %s %s\n' "$expected_image" "$release_revision" "$release_version"
                ;;
            *) return 1 ;;
        esac
    }
    [[ $(pull_release_image v1.2.3 "$release_revision") == "$expected_image" ]]
    if (pull_release_image v1.2.3 other-revision); then die 'An image from the wrong revision was accepted.'; fi
    release_version=v1.2.2
    if (pull_release_image v1.2.3 "$release_revision"); then die 'An image from the wrong release was accepted.'; fi
)
verify_release_image

run_deploy() {
    bash -euo pipefail -c 'source deploy/common.sh; production_project=$1; shift; deploy_web "$@"' \
        -- "$production_project" "$@"
}
expect_previous() {
    local saved_port saved_image saved_config
    read -r saved_port saved_image saved_config < "$deployment_state"
    [[ $saved_port == "$port" && $saved_image == "$expected_image" ]]
    [[ $saved_config == "$(web_config_hash "$(web_container)")" ]]
}
if run_deploy "$port" missing-registry-image "$old" sha256:0000000000000000000000000000000000000000000000000000000000000000 > missing.log 2>&1; then
    die 'A missing registry image fell back to a source build.'
fi
grep -Fq 'Could not identify the image for missing-registry-image' missing.log
[[ $(web_container) == "$old" ]]
cp .env original.env
printf 'ADMIN_PASSWORD=too-short\n' >> .env
if run_deploy "$port" good "$old" > credentials.log 2>&1; then die 'Invalid production credentials were accepted.'; fi
if ! grep -Fq 'failed its startup check' credentials.log; then cat credentials.log; exit 1; fi
[[ $(web_container) == "$old" ]]
healthy_web "$port"
mv original.env .env

# Interrupt a healthy replacement of the same image before committing its new configuration.
printf 'ADMIN_USER=rotated-test\n' >> .env
if bash -euo pipefail -s -- "$production_project" "$port" > reconfigured.log 2>&1 <<'WORKER'
    source deploy/common.sh
    production_project=$1
    start_web() {
        production "$1" up -d --no-build --pull never --wait --wait-timeout 90 && healthy_web "$2"
        if [[ $1 == *:good ]]; then sh -c 'kill -TERM "$PPID"'; fi
    }
    deploy_web "$2" good "$(web_container)"
WORKER
then
    die 'An interrupted configuration change was accepted.'
fi
if ! grep -Fq 'Restored the previous image' reconfigured.log; then cat reconfigured.log; exit 1; fi
healthy_web "$port"
expect_previous
[[ ! -e $pending_deploy ]]
old=$(web_container)
[[ $(docker inspect --format '{{range .Config.Env}}{{println .}}{{end}}' "$old" | sed -n 's/^ADMIN_USER=//p') == production-test ]]
[[ -n $(find "$deployment_directory" -type f -name settings -perm 600 -print) ]]

sed "s/res.json({ status: 'ok' })/res.status(process.env.DB_PATH === ':memory:' ? 200 : 503).json({ status: 'ok' })/" server/app.js > app.tmp
mv app.tmp server/app.js
if run_deploy "$port" unhealthy "$old" > unhealthy.log 2>&1; then die 'An unhealthy release was accepted.'; fi
if ! grep -Fq 'Restored the previous image' unhealthy.log; then cat unhealthy.log; exit 1; fi
healthy_web "$port"
expect_previous
[[ ! -e $pending_deploy ]]

if bash -euo pipefail -s -- "$production_project" "$port" > interrupted.log 2>&1 <<'WORKER'
    source deploy/common.sh
    production_project=$1
    start_web() {
        production "$1" up -d --no-build --pull never
        if [[ $1 == *:unhealthy ]]; then sh -c 'kill -TERM "$PPID"'; fi
        production "$1" up -d --no-build --pull never --wait --wait-timeout 90 && healthy_web "$2"
    }
    deploy_web "$2" unhealthy "$(web_container)"
WORKER
then
    die 'An interrupted deployment was accepted.'
fi
if ! grep -Fq 'Restored the previous image' interrupted.log; then cat interrupted.log; exit 1; fi
healthy_web "$port"
expect_previous
[[ ! -e $pending_deploy ]]

sed -e 's/const schemaVersion = 2/const schemaVersion = 3/' \
    -e "s/db.exec('COMMIT;')/db.exec('PRAGMA user_version = 3; COMMIT;')/" server/content.js > content.tmp
mv content.tmp server/content.js
cp "$deployment_state" expected.last-good
if run_deploy "$port" incompatible "$(web_container)" > incompatible.log 2>&1; then die 'An unhealthy release was accepted.'; fi
if ! grep -Fq 'SQLite snapshot:' incompatible.log; then cat incompatible.log; exit 1; fi
[[ $(docker inspect --format '{{.State.Running}}' "$(web_container)") == false ]]
cmp expected.last-good "$deployment_state"
[[ -f $pending_deploy ]]

restore_snapshot
healthy_web "$port"
expect_previous
[[ ! -e $pending_deploy ]]

run_deploy "$port" registry-release "$(web_container)" "$expected_image"
expect_previous
if docker image inspect "$production_project:registry-release" >/dev/null 2>&1; then
    die 'A registry release was rebuilt from source.'
fi
