#!/usr/bin/env bash
set -euo pipefail
source "$(dirname -- "${BASH_SOURCE[0]}")/deploy/common.sh"

if [[ ${1:-} == --help && $# == 1 ]]; then
    printf 'Usage: ./install.sh [--skip-caddy]\nInstall the production web service and configure host Caddy.\n'
    exit 0
fi
[[ $# == 0 || ( $# == 1 && $1 == --skip-caddy ) ]] || die 'Usage: ./install.sh [--skip-caddy]'
lock_deploy
if [[ ${1:-} != --skip-caddy ]]; then
    command -v caddy >/dev/null || die 'Install host Caddy before running ./install.sh. See README.md.'
fi

if [[ ! -f .env ]]; then
    password=$(openssl rand -hex 24)
    sed "s/^ADMIN_PASSWORD=.*/ADMIN_PASSWORD='$password'/" .env.example | create_env .env
fi
port=$(production_port)
deploy_web "$port"
if [[ ${1:-} == --skip-caddy ]]; then
    exit 0
fi

sudo bash deploy/caddy.sh "$port"
for domain in "${site_domains[@]}"; do
    url="https://$domain/healthz"
    for (( attempt=1; attempt<=20; attempt++ )); do
        if [[ $(curl --fail --silent --noproxy '*' --max-time 5 "$url") == '{"status":"ok"}' ]]; then
            printf 'HTTPS is ready at %s\n' "$url"
            break
        fi
        (( attempt < 20 )) || die "HTTPS is not ready at $url. Check DNS, ports 80/443, and journalctl -u caddy."
        sleep 3
    done
done
