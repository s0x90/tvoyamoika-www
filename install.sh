#!/usr/bin/env bash
set -euo pipefail
source "$(dirname -- "${BASH_SOURCE[0]}")/deploy/common.sh"

usage='Usage: ./install.sh [--skip-caddy] [--release vX.Y.Z]'
if [[ ${1:-} == --help && $# == 1 ]]; then
    printf '%s\nInstall the production web service and configure host Caddy.\n' "$usage"
    exit 0
fi
configure_caddy=true
release=''
while (( $# )); do
    case "$1" in
        --skip-caddy) configure_caddy=false ;;
        --release)
            [[ $# -ge 2 && -z $release && $2 =~ ^v[0-9][A-Za-z0-9.-]{0,126}$ ]] || die "$usage"
            release=$2
            shift
            ;;
        *) die "$usage" ;;
    esac
    shift
done

lock_deploy
[[ -z $(git status --porcelain) ]] || die 'Use a clean deployment checkout.'
if $configure_caddy; then
    command -v caddy >/dev/null || die 'Install host Caddy before running ./install.sh. See README.md.'
    command -v jq >/dev/null || die 'Install jq before running ./install.sh with Caddy.'
fi

image=''
if [[ -n $release ]]; then
    if [[ -f $pending_deploy ]]; then
        port=$(production_port)
        reconcile_deployment "$port"
    fi
    tag_ref=refs/tags/$release
    git check-ref-format "$tag_ref" || die "Invalid release tag: $release."
    git fetch --no-tags origin "$tag_ref:$tag_ref" || die "Could not fetch release tag $release."
    git -c gpg.minTrustLevel=fully verify-tag "$tag_ref" || die "Could not verify a trusted signature for $release."
    revision=$(git rev-parse --verify "$tag_ref^{commit}") || die "Release tag $release does not identify a commit."
    # A legacy helper could ignore the image ID and build from source.
    git grep -q -G -e "^release_install_contract=${release_install_contract}$" "$revision" -- deploy/common.sh \
        || die "The deployment checkout and $release have incompatible release installers."
    locked_project=$production_project
    image=$(pull_release_image "$release" "$revision") || exit 1
    git switch --detach "$revision"
    source deploy/common.sh
    [[ $production_project == "$locked_project" ]] || die 'The release changed the locked production project.'
else
    revision=$(git rev-parse HEAD)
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
if $configure_caddy; then
    sudo bash deploy/caddy.sh check "$port"
fi
deploy_web "$port" "$revision" "$old" "$image"
if ! $configure_caddy; then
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
