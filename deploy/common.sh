#!/usr/bin/env bash

cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.."
site_domains=(tvoyamoika.ru www.tvoyamoika.ru)

die() { printf 'Error: %s\n' "$*" >&2; exit 1; }

# Publish an entire private env file at once, even when two invocations race.
create_env() (
    umask 077
    local target=$1 staged
    staged=$(mktemp "${target}.XXXXXX")
    trap 'rm -f -- "$staged"' EXIT
    cat > "$staged"
    if ln -- "$staged" "$target" 2>/dev/null; then
        printf 'Created %s\n' "$target"
    elif [[ ! -f $target ]]; then
        die "Could not create $target"
    fi
)

production() {
    env -u COMPOSE_PROJECT_NAME -u PORT -u ADMIN_USER -u ADMIN_PASSWORD \
        docker compose --env-file .env -f compose.yaml -f compose.production.yaml "$@"
}

lock_deploy() {
    local git_dir
    git_dir=$(git rev-parse --absolute-git-dir)
    exec 9> "$git_dir/tvoyamoika-deploy.lock"
    flock -n 9 || die 'Another install or update is running in this checkout.'
}

production_port() {
    local port
    port=$(production config --environment | sed -n 's/^PORT=//p')
    [[ $port =~ ^[1-9][0-9]{0,4}$ ]] && (( port <= 65535 )) \
        || die 'Set PORT in .env to a TCP port from 1 to 65535.'
    printf '%s\n' "$port"
}

deploy_web() {
    local port=$1
    production build web
    if ! production up -d --no-build --wait --wait-timeout 90 \
        || ! curl --fail --silent --show-error --noproxy '*' --max-time 5 \
            "http://127.0.0.1:$port/healthz" >/dev/null; then
        production ps
        die 'The web service failed readiness. Run docker compose -f compose.yaml -f compose.production.yaml logs web for details.'
    fi
    printf 'Web service is ready on 127.0.0.1:%s\n' "$port"
}
