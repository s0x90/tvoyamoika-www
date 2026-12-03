#!/usr/bin/env bash
set -euo pipefail
set +a +x
installer_dir=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)
source "$installer_dir/deploy/common.sh"

usage='Usage: ./install.sh [--skip-caddy] [--release vX.Y.Z]'
if [[ ${1:-} == --help && $# == 1 ]]; then
    printf '%s\nInstall the production web service and configure host Caddy.\n' "$usage"
    exit 0
fi
configure_caddy=true
release=''
checkout=''
site_domain=''
bootstrap_user=''
while (( $# )); do
    case "$1" in
        --skip-caddy) configure_caddy=false ;;
        --release)
            [[ $# -ge 2 && -z $release && $2 =~ ^v[0-9][A-Za-z0-9.-]{0,126}$ ]] || die "$usage"
            release=$2
            shift
            ;;
        --bootstrap)
            [[ $# -ge 4 && -z $checkout && -n $2 && -n $3 && -n $4 ]] || die "$usage"
            checkout=$2 site_domain=$3 bootstrap_user=$4
            shift 3
            ;;
        *) die "$usage" ;;
    esac
    shift
done

if [[ -n $checkout ]]; then
    [[ -n $release ]] || die 'Bootstrap requires a signed release.'
    unset bootstrap_password
    IFS= read -r bootstrap_password || die 'Provide the website admin password on standard input.'
    exec </dev/null
    source "$installer_dir/deploy/bootstrap-settings.sh"
    cd -- "$checkout"
fi
lock_deploy
[[ -z $(git status --porcelain) ]] || die 'Use a clean deployment checkout.'
if [[ -z $site_domain ]]; then
    site_domain=$(production_site_domain)
fi
select_site_domains "$site_domain"
requested_domains=("${site_domains[@]}")
caddy_script=deploy/caddy.sh
if $configure_caddy; then
    command -v caddy >/dev/null || die 'Install host Caddy before running ./install.sh. See README.md.'
    command -v jq >/dev/null || die 'Install jq before running ./install.sh with Caddy.'
    if [[ -n $site_domain ]]; then
        # Older signed releases only support the default Caddy hostnames.
        caddy_assets=$(mktemp -d)
        trap 'rm -f -- "$caddy_assets/deploy/common.sh" "$caddy_assets/deploy/caddy.sh" "$caddy_assets/deploy/tvoyamoika-www.caddy"; rmdir -- "$caddy_assets/deploy" "$caddy_assets" 2>/dev/null || true' EXIT
        mkdir -- "$caddy_assets/deploy"
        cp -- "$installer_dir/deploy/common.sh" "$installer_dir/deploy/caddy.sh" \
            "$installer_dir/deploy/tvoyamoika-www.caddy" "$caddy_assets/deploy/"
        caddy_script=$caddy_assets/deploy/caddy.sh
    fi
fi

configure_proxy() {
    if [[ -n $site_domain ]]; then
        sudo bash "$caddy_script" "$1" "$port" "$site_domain"
    else
        sudo bash "$caddy_script" "$1" "$port"
    fi
}

image=''
if [[ -n $release ]]; then
    if [[ -f $pending_deploy ]]; then
        port=$(production_port)
        reconcile_deployment "$port"
    fi
    tag_ref=refs/tags/$release
    git check-ref-format "$tag_ref" || die "Invalid release tag: $release."
    fetch_release=(git)
    if [[ -n $checkout ]]; then fetch_release=(bootstrap_git); fi
    "${fetch_release[@]}" fetch --no-tags origin "$tag_ref:$tag_ref" || die "Could not fetch release tag $release."
    verify_release_tag "$tag_ref" || die "Could not verify a trusted signature for $release."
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

if [[ -n $bootstrap_user ]]; then
    bootstrap_settings "$site_domain" "$bootstrap_user" "$image" <<< "$bootstrap_password"
    unset bootstrap_password
elif [[ ! -f .env ]]; then
    unset password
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
    configure_proxy check
fi
deploy_web "$port" "$revision" "$old" "$image"
if ! $configure_caddy; then
    exit 0
fi

configure_proxy apply
https_ready() {
    local body
    body=$(curl --fail --silent --noproxy '*' --max-time 5 "$@") &&
        [[ $body == '{"status":"ok"}' ]]
}

for domain in "${requested_domains[@]}"; do
    url="https://$domain/healthz"
    for (( attempt=1; attempt<=20; attempt++ )); do
        if https_ready --resolve "$domain:443:127.0.0.1" "$url"; then
            break
        fi
        (( attempt < 20 )) || die "Local Caddy is not ready for $url. Check DNS, ports 80/443, and journalctl -u caddy."
        sleep 3
    done
    for (( attempt=1; attempt<=3; attempt++ )); do
        if https_ready --show-error "$url"; then
            break
        fi
        (( attempt < 3 )) || die "Local Caddy is ready but public DNS or HTTPS failed at $url."
        sleep 2
    done
    printf 'Local and public HTTPS are ready at %s\n' "$url"
done
