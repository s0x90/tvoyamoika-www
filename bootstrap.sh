#!/usr/bin/env bash
set -euo pipefail
set +a +x

installer_dir=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)
source "$installer_dir/deploy/common.sh"
deploy_user=moika
checkout=/home/moika/www
release=v0.2.4
fingerprint=009A7F7C48707172B62D6BD465ED842C921D2ADD
docker_socket=/var/run/docker.sock
apt_dir=/etc/apt
tmpfiles_dir=/etc/tmpfiles.d
lock_dir=/var/lock
systemd_runtime=/run/systemd/system
os_release=/etc/os-release

fetch() {
    curl -fsSL --connect-timeout 10 --max-time 30 --retry 2 --retry-max-time 75 "$@"
}

apt_install() { sudo apt-get install -y --no-install-recommends "$@"; }

compose_supported() {
    local version
    version=$(docker compose version --short 2>/dev/null) || return 1
    [[ $version =~ ^v?([0-9]+)\.([0-9]+) ]] &&
        (( BASH_REMATCH[1] > 2 || (BASH_REMATCH[1] == 2 && BASH_REMATCH[2] >= 24) ))
}

docker_engine_installed() { systemctl cat docker.service >/dev/null 2>&1; }

docker_source_state() {
    local repository=$1 file state disabled=false
    for file in "$apt_dir/sources.list" "$apt_dir/sources.list.d/"*.list "$apt_dir/sources.list.d/"*.sources; do
        [[ -f $file ]] || continue
        state=$(awk -v url="$repository" '
            function stanza() {
                if (found && disabled) seen_disabled = 1
                if (found && !disabled) seen_enabled = 1
                found = disabled = 0
            }
            /^[[:space:]]*$/ { stanza(); next }
            {
                sub(/#.*/, "")
                if (tolower($0) ~ /^enabled:[[:space:]]*no[[:space:]]*$/) disabled = 1
                if (tolower($0) ~ /^uris:/) sub(/^[^:]*:/, "")
                for (i = 1; i <= NF; i++) if ($i == url || $i == url "/") found = 1
            }
            END {
                stanza()
                if (seen_enabled) print "enabled"
                else if (seen_disabled) print "disabled"
            }
        ' "$file")
        case $state in
            enabled) printf '%s\n' enabled; return ;;
            disabled) disabled=true ;;
        esac
    done
    if $disabled; then printf '%s\n' disabled; fi
}

install_docker_packages() (
    local repository="https://download.docker.com/linux/$1" suite=$2 key_data source_state
    local source_file="$apt_dir/sources.list.d/$production_project-docker.sources"
    local key_file="$apt_dir/keyrings/$production_project-docker.asc"
    local keep_source=false

    source_state=$(docker_source_state "$repository")
    [[ $source_state != disabled ]] \
        || die "The Docker APT source is disabled. Enable it or install a supported Compose plugin from your existing Docker package family, then retry."
    if [[ -z $source_state ]]; then
        [[ ! -e $source_file && ! -L $source_file && ! -e $key_file && ! -L $key_file ]] \
            || die 'A managed Docker APT file already exists. Inspect the APT configuration and retry.'
        fetch --head --output /dev/null "$repository/dists/$suite/InRelease" \
            || die "Could not reach Docker's APT repository for $suite. Check Docker's supported releases and network access."
        key_data=$(fetch "$repository/gpg") && [[ -n $key_data ]] || die 'Could not download the Docker APT signing key.'
        trap 'if ! $keep_source; then sudo rm -f -- "$source_file" "$key_file"; fi' EXIT
        sudo install -d -m 0755 "$apt_dir/keyrings"
        printf '%s\n' "$key_data" | sudo tee "$key_file" >/dev/null
        sudo chmod 0644 "$key_file"
        sudo tee "$source_file" >/dev/null <<SOURCES
Types: deb
URIs: $repository
Suites: $suite
Components: stable
Architectures: amd64
Signed-By: $key_file
SOURCES
    fi

    sudo apt-get update -o APT::Update::Error-Mode=any \
        || die "Could not update APT for Docker on $suite."
    if docker_engine_installed; then
        apt_install docker-compose-plugin \
            || die "Could not install the Docker Compose plugin. Check the APT source and package family for the existing Docker installation."
    else
        apt_install docker-ce docker-ce-cli containerd.io docker-compose-plugin \
            || die "Could not install Docker Engine and Compose. Check the Docker APT source and any existing Docker packages for $suite."
    fi
    compose_supported || die 'Docker Compose v2.24 or newer is required.'
    keep_source=true
)

prepare_host() {
    local distro=$1 suite=$2 dependency
    local -a required=()
    for dependency in 'git:git' 'gpg:gnupg' 'curl:curl' 'jq:jq' 'openssl:openssl' 'ss:iproute2'; do
        command -v "${dependency%%:*}" >/dev/null || required+=("${dependency##*:}")
    done
    command -v caddy >/dev/null || required+=(caddy)
    [[ -s /etc/ssl/certs/ca-certificates.crt ]] || required+=(ca-certificates)
    if (( ${#required[@]} )); then
        sudo apt-get update
        apt_install "${required[@]}"
    fi
    if ! docker_engine_installed || ! compose_supported; then
        install_docker_packages "$distro" "$suite"
    fi
    sudo systemctl enable --now docker caddy
    [[ -S $docker_socket ]] || die 'The local Docker socket is unavailable.'
}

prepare_checkout() {
    [[ ! -L $checkout ]] || die 'The deployment checkout must be a real directory.'
    if [[ -d $checkout/.git ]]; then
        bootstrap_git -C "$checkout" rev-parse --verify HEAD >/dev/null \
            || die 'The deployment checkout has no valid HEAD. Inspect it before retrying.'
        case $(bootstrap_git -C "$checkout" config --get remote.origin.url) in
            "$production_repository" | "${production_repository%.git}" | "$production_ssh_repository") ;;
            *) die 'The deployment checkout has an unexpected Git origin.' ;;
        esac
    else
        bootstrap_git clone --branch master "$production_repository" "$checkout"
    fi
}

prepare_release_key() {
    local keyring=$1
    install -d -m 0700 "$keyring"
    fetch https://api.github.com/users/s0x90/gpg_keys |
        jq -er --arg key_id "${fingerprint: -16}" '.[] | select(.key_id == $key_id) | .raw_key' |
        gpg --homedir "$keyring" --batch --import ||
        die 'Could not download and import the release signing key.'
    gpg --homedir "$keyring" --batch --list-keys "$fingerprint" >/dev/null \
        || die 'The release signing key fingerprint did not match.'
    printf '%s:6:\n' "$fingerprint" | gpg --homedir "$keyring" --batch --import-ownertrust
}

main() {
    local usage='Usage: bash bootstrap.sh DOMAIN ADMIN_USERNAME'
    if [[ ${1:-} == --help && $# == 1 ]]; then
        printf '%s\nThe installer prompts for the website admin password.\n' "$usage"
        return 0
    fi
    [[ $# == 2 && -n $1 && -n $2 ]] || die "$usage"
    local keyring
    keyring=$(bootstrap_release_keyring) || die 'Set HOME to the deployment account home directory.'
    local bootstrap_config_dir=${keyring%/*}
    [[ $(uname -sm) == 'Linux x86_64' ]] || die 'Use a Linux x86-64 deployment host.'
    [[ $(id -un) == "$deploy_user" ]] || die "Run this installer as $deploy_user."
    [[ -d $systemd_runtime ]] || die 'Use a deployment host running systemd.'
    # shellcheck source=/dev/null
    source "$os_release"
    local suite=${UBUNTU_CODENAME:-${VERSION_CODENAME:-}}
    [[ $ID == debian || $ID == ubuntu ]] && [[ $suite =~ ^[a-z][a-z0-9-]*$ ]] \
        || die 'Use Debian or Ubuntu with systemd.'
    local domain=${1,,} admin_user=$2 target
    select_site_domains "$domain"
    target=$(realpath -m "$checkout")
    [[ $installer_dir/ != "$target/"* ]] || die 'Keep the installer files outside the deployment checkout for retries.'

    local admin_password confirmation
    export -n admin_password confirmation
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
    if ! command -v flock >/dev/null; then
        sudo apt-get update
        apt_install util-linux
    fi
    install -d -m 0700 "$bootstrap_config_dir"
    exec 7>> "$bootstrap_config_dir/bootstrap.lock"
    flock -n 7 || die 'Another first-deployment bootstrap is already running.'

    prepare_host "$ID" "$suite"
    local lock_config="$tmpfiles_dir/$production_project.conf"
    local deployment_lock
    deployment_lock="$(realpath "$lock_dir")/$production_project.deploy.lock"
    printf 'f %s 0600 %s - -\n' "$deployment_lock" "$deploy_user" | sudo tee "$lock_config" >/dev/null
    sudo systemd-tmpfiles --create "$lock_config"
    [[ -w $deployment_lock ]] || die 'The deployment lock is not writable by the deploy user.'
    prepare_checkout

    prepare_release_key "$keyring"
    local -a installer=(env -u DOCKER_CONTEXT "DOCKER_HOST=unix://$docker_socket" "GNUPGHOME=$keyring"
        bash "$installer_dir/install.sh" --release "$release" --bootstrap "$checkout" "$domain" "$admin_user")
    if ! env -u DOCKER_CONTEXT "DOCKER_HOST=unix://$docker_socket" docker version --format '{{.Server.Version}}' >/dev/null 2>&1; then
        [[ $(stat -c %G -- "$docker_socket") == docker ]] || die 'The deploy user has no access to the local Docker socket.'
        sudo usermod -aG docker "$deploy_user"
        # sg uses a POSIX shell. Hand the Bash-quoted arguments to Bash explicitly.
        local installer_command
        printf -v installer_command '%q ' "${installer[@]}"
        installer=(env "TVOYAMOIKA_BOOTSTRAP_COMMAND=exec $installer_command"
            sg docker -c 'exec bash -c "$TVOYAMOIKA_BOOTSTRAP_COMMAND"')
    fi
    printf '%s\n' "$admin_password" | "${installer[@]}"
    printf 'Admin is ready at https://%s/admin\n' "$domain"
}

if [[ ${BASH_SOURCE[0]} == "$0" ]]; then
    main "$@"
fi
