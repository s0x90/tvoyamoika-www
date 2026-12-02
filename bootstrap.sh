#!/usr/bin/env bash
set -euo pipefail
set +x

usage='Usage: bash bootstrap.sh DOMAIN ADMIN_USERNAME'
if [[ ${1:-} == --help && $# == 1 ]]; then
    printf '%s\nThe installer prompts for the website admin password.\n' "$usage"
    exit 0
fi
[[ $# == 2 && -n $1 && -n $2 ]] || { printf '%s\n' "$usage" >&2; exit 1; }

installer_dir=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)
source "$installer_dir/deploy/common.sh"
domain=${1,,}
admin_user=$2
select_site_domains "$domain"
deploy_user=moika
checkout=/home/moika/www
repository=https://github.com/s0x90/tvoyamoika-www.git
release=v0.1.0-rc.1
fingerprint=009A7F7C48707172B62D6BD465ED842C921D2ADD
docker_socket=/var/run/docker.sock
[[ $(uname -sm) == 'Linux x86_64' ]] || die 'Use a Linux x86-64 deployment host.'
[[ $(id -un) == "$deploy_user" ]] || die "Run this installer as $deploy_user."
source /etc/os-release
[[ $ID == debian || $ID == ubuntu ]] && [[ ${VERSION_CODENAME:-} =~ ^[a-z][a-z0-9-]*$ ]] \
    || die 'Use Debian or Ubuntu with systemd.'

unset admin_password confirmation
if [[ -t 0 ]]; then
    IFS= read -rsp 'Website admin password: ' admin_password || die 'Password input ended.'
    printf '\n' >&2
    IFS= read -rsp 'Confirm website admin password: ' confirmation || die 'Password confirmation ended.'
    printf '\n' >&2
    [[ $admin_password == "$confirmation" ]] || die 'The passwords differ.'
    unset confirmation
else
    IFS= read -r admin_password || die 'Provide the website admin password on standard input.'
fi
[[ -n $admin_password ]] || die 'An admin password is required.'

sudo -v
apt_install() { sudo apt-get install -y --no-install-recommends "$@"; }
required=()
for dependency in 'git:git' 'gpg:gnupg' 'curl:curl' 'jq:jq' 'openssl:openssl' 'flock:util-linux' 'ss:iproute2'; do
    command -v "${dependency%%:*}" >/dev/null || required+=("${dependency##*:}")
done
command -v caddy >/dev/null || required+=(caddy)
[[ -s /etc/ssl/certs/ca-certificates.crt ]] || required+=(ca-certificates)
if (( ${#required[@]} )); then
    sudo apt-get update
    apt_install "${required[@]}"
fi

compose_supported() {
    local version
    version=$(docker compose version --short 2>/dev/null) || return 1
    [[ $version =~ ^v?([0-9]+)\.([0-9]+) ]] &&
        (( BASH_REMATCH[1] > 2 || (BASH_REMATCH[1] == 2 && BASH_REMATCH[2] >= 24) ))
}

if ! command -v docker >/dev/null || ! compose_supported; then
    if [[ ! -f /etc/apt/sources.list.d/docker.sources && ! -f /etc/apt/sources.list.d/docker.list ]]; then
        sudo install -d -m 0755 /etc/apt/keyrings
        curl -fsSL "https://download.docker.com/linux/$ID/gpg" | sudo tee /etc/apt/keyrings/docker.asc >/dev/null
        sudo chmod 0644 /etc/apt/keyrings/docker.asc
        sudo tee /etc/apt/sources.list.d/docker.sources >/dev/null <<SOURCES
Types: deb
URIs: https://download.docker.com/linux/$ID
Suites: $VERSION_CODENAME
Components: stable
Architectures: amd64
Signed-By: /etc/apt/keyrings/docker.asc
SOURCES
    fi
    sudo apt-get update
    if command -v docker >/dev/null; then
        apt_install docker-compose-plugin
    else
        apt_install docker-ce docker-ce-cli containerd.io docker-compose-plugin
    fi
fi
compose_supported || die 'Docker Compose v2.24 or newer is required.'
sudo systemctl enable --now docker caddy
[[ -S $docker_socket ]] || die 'The local Docker socket is unavailable.'

refresh_docker_group=false
if ! env -u DOCKER_CONTEXT "DOCKER_HOST=unix://$docker_socket" docker version --format '{{.Server.Version}}' >/dev/null 2>&1; then
    [[ $(stat -c %G -- "$docker_socket") == docker ]] || die 'The deploy user has no access to the local Docker socket.'
    sudo usermod -aG docker "$deploy_user"
    refresh_docker_group=true
fi

lock_dir=$(realpath /var/lock)
lock_config="/etc/tmpfiles.d/$production_project.conf"
printf 'f %s/%s.deploy.lock 0600 %s - -\n' "$lock_dir" "$production_project" "$deploy_user" |
    sudo tee "$lock_config" >/dev/null
sudo systemd-tmpfiles --create "$lock_config"
[[ -w /var/lock/$production_project.deploy.lock ]] || die 'The deployment lock is not writable by the deploy user.'

[[ ! -L $checkout ]] || die 'The deployment checkout must be a real directory.'
if [[ -d $checkout/.git ]]; then
    case $(git -C "$checkout" config --get remote.origin.url) in
        "$repository" | "${repository%.git}" | git@github.com:s0x90/tvoyamoika-www.git) ;;
        *) die 'The deployment checkout has an unexpected Git origin.' ;;
    esac
else
    git clone --branch master "$repository" "$checkout"
fi

keyring="$HOME/.config/tvoyamoika/release-gnupg"
install -d -m 0700 "$keyring"
curl -fsSL https://api.github.com/users/s0x90/gpg_keys |
    jq -er --arg key_id "${fingerprint: -16}" '.[] | select(.key_id == $key_id) | .raw_key' |
    gpg --homedir "$keyring" --batch --import
gpg --homedir "$keyring" --batch --list-keys "$fingerprint" >/dev/null
printf '%s:6:\n' "$fingerprint" | gpg --homedir "$keyring" --batch --import-ownertrust

installer=(env -u DOCKER_CONTEXT
    "DOCKER_HOST=unix://$docker_socket" "GNUPGHOME=$keyring" \
    bash "$installer_dir/install.sh" --release "$release" --bootstrap "$checkout" "$domain" "$admin_user")
if $refresh_docker_group; then
    # sg uses a POSIX shell. Hand the Bash-quoted arguments to Bash explicitly.
    printf -v installer_command '%q ' "${installer[@]}"
    installer=(env "TVOYAMOIKA_BOOTSTRAP_COMMAND=exec $installer_command"
        sg docker -c 'exec bash -c "$TVOYAMOIKA_BOOTSTRAP_COMMAND"')
fi
printf '%s\n' "$admin_password" | "${installer[@]}"
printf 'Admin is ready at https://%s/admin\n' "$domain"
