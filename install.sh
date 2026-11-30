#!/usr/bin/env bash
set -euo pipefail
source "$(dirname -- "${BASH_SOURCE[0]}")/deploy/common.sh"

if [[ ${1:-} == --help && $# == 1 ]]; then
    printf 'Usage: ./install.sh [--skip-caddy]\nInstall the production web service and configure host Caddy.\n'
    exit 0
fi
[[ $# == 0 || ( $# == 1 && $1 == --skip-caddy ) ]] || die 'Usage: ./install.sh [--skip-caddy]'
lock_deploy
[[ -z $(git status --porcelain) ]] || die 'Use a clean deployment checkout.'
revision=$(git rev-parse HEAD)
if [[ ${1:-} != --skip-caddy ]]; then
    command -v caddy >/dev/null || die 'Install host Caddy before running ./install.sh. See README.md.'
    command -v jq >/dev/null || die 'Install jq before running ./install.sh with Caddy.'
fi

if [[ ! -f .env ]]; then
    password=$(openssl rand -hex 24)
    {
        sed '/^ADMIN_PASSWORD=/d' .env.example
        printf "ADMIN_PASSWORD='%s'\n" "$password"
    } | create_env .env
fi
port=$(production_port)
old=$(web_container)
check_installed_port "$port" "$old"
reconcile_deployment "$port"
if [[ ${1:-} != --skip-caddy ]]; then
    sudo bash deploy/caddy.sh check "$port"
fi
deploy_web "$port" "$revision" "$old"
if [[ ${1:-} == --skip-caddy ]]; then
    exit 0
fi

sudo bash deploy/caddy.sh apply "$port"
for domain in "${site_domains[@]}"; do
    url="https://$domain/healthz"
    for (( attempt=1; attempt<=20; attempt++ )); do
        if [[ $(curl --fail --silent --noproxy '*' --max-time 5 --resolve "$domain:443:127.0.0.1" "$url") == '{"status":"ok"}' ]]; then
            break
        fi
        (( attempt < 20 )) || die "Local Caddy is not ready for $url. Check DNS, ports 80/443, and journalctl -u caddy."
        sleep 3
    done
    [[ $(curl --fail --silent --show-error --noproxy '*' --max-time 5 "$url") == '{"status":"ok"}' ]] \
        || die "Local Caddy is ready but public DNS or HTTPS failed at $url."
    printf 'Local and public HTTPS are ready at %s\n' "$url"
done
