#!/usr/bin/env bash
set -euo pipefail
repo=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd -P)
scratch=$(mktemp -d /tmp/tvoyamoika-bootstrap-test.XXXXXXXX)
trap 'find "$scratch" -depth -delete' EXIT
export BOOTSTRAP_TEST_REPO="$repo"
env -u HOME bash "$repo/bootstrap.sh" --help | grep -q '^Usage:'
if env -u HOME bash "$repo/bootstrap.sh" preview.example.test operator > "$scratch/missing-home.log" 2>&1; then
    echo 'Bootstrap accepted an unset HOME.' >&2
    exit 1
fi
grep -Fq 'Set HOME' "$scratch/missing-home.log"
package_version=$(jq -er '.version' "$repo/package.json")
export BOOTSTRAP_TEST_RELEASE="v$package_version"
bash -c '
    source "$BOOTSTRAP_TEST_REPO/bootstrap.sh"
    [[ $(bootstrap_git ls-remote --get-url "$production_ssh_repository") == "$production_repository" ]]
'

cat > "$scratch/host.sh" <<'HOST'
set -euo pipefail
source "$BOOTSTRAP_TEST_REPO/bootstrap.sh"
export BOOTSTRAP_TEST_STATE=$1
mode=$2
state=$BOOTSTRAP_TEST_STATE
export PATH="$state/bin:$PATH"
installer_dir="$state/installer"
checkout="$state/home/www"
bootstrap_release_keyring() {
    printf '%s\n' "$state/home/.config/tvoyamoika/release-gnupg"
}
apt_dir="$state/apt"
tmpfiles_dir="$state/tmpfiles"
lock_dir="$state/lock"
systemd_runtime="$state/systemd"
os_release="$state/os-release"
docker_socket="$state/docker.sock"

uname() { printf '%s\n' 'Linux x86_64'; }
id() { printf '%s\n' moika; }
stat() { printf '%s\n' docker; }
caddy() { :; }
ss() { :; }
systemctl() { [[ $1 == cat && $2 == docker.service && -f $state/engine ]]; }
sudo() {
    [[ -z $(env | sed -n '/^admin_password=/p') ]]
    printf 'sudo %s\n' "$*" >> "$state/trace"
    case $1 in
        -v|systemctl) ;;
        apt-get)
            if [[ $mode == fail-index && $2 == update && -f $apt_dir/sources.list.d/tvoyamoika-www-docker.sources ]]; then
                return 42
            fi
            if [[ $2 == install && " $* " == *' docker-compose-plugin '* ]]; then
                touch "$state/compose" "$state/engine"
            fi
            ;;
        systemd-tmpfiles)
            read -r _ lock _ < "$3"
            touch "$lock"
            ;;
        usermod) touch "$state/docker-group" ;;
        install|tee|chmod|rm) "$@" ;;
        *) return 2 ;;
    esac
}
curl() {
    [[ " $* " == *' --connect-timeout 10 '* && " $* " == *' --max-time 30 '* ]]
    printf 'curl %s\n' "${*: -1}" >> "$state/trace"
    case ${*: -1} in
        */InRelease) [[ $mode != unsupported-suite ]] ;;
        */gpg) printf 'fixture-apt-key\n' ;;
        */gpg_keys)
            [[ $mode != fail-release-key ]] || return 42
            printf '[{"key_id":"65ED842C921D2ADD","raw_key":"fixture-release-key"}]\n'
            ;;
        *) return 2 ;;
    esac
}
gpg() {
    case ${*: -1} in
        --import) grep -Fxq fixture-release-key ;;
        --import-ownertrust) grep -Fxq "${fingerprint}:6:" ;;
        "$fingerprint") ;;
        *) return 2 ;;
    esac
}
bootstrap_git() {
    printf 'git %s\n' "$1" >> "$state/trace"
    case $1 in
        clone) mkdir -p "$checkout/.git" ;;
        -C)
            case $3 in
                rev-parse) printf 'fixture-head\n' ;;
                config) printf '%s\n' "$production_ssh_repository" ;;
                *) return 2 ;;
            esac ;;
        *) return 2 ;;
    esac
}
main preview.example.test "operator's name"
HOST

make_host() {
    local state=$scratch/$1
    mkdir -p "$state/apt/sources.list.d" "$state/bin" "$state/home" "$state/installer" \
        "$state/lock" "$state/systemd" "$state/tmpfiles"
    printf 'ID=debian\nVERSION_CODENAME=bookworm\n' > "$state/os-release"
    python3 - "$state/docker.sock" <<'PY'
import socket
import sys

with socket.socket(socket.AF_UNIX) as sock:
    sock.bind(sys.argv[1])
PY
    cat > "$state/bin/docker" <<'DOCKER'
#!/usr/bin/env bash
case "$1" in
    compose) test -f "$BOOTSTRAP_TEST_STATE/compose" && printf 'v2.39.0\n' ;;
    version) test -f "$BOOTSTRAP_TEST_STATE/docker-group" ;;
    *) exit 2 ;;
esac
DOCKER
    cat > "$state/bin/sg" <<'SG'
#!/usr/bin/env bash
set -eu
[[ $1 == docker && $2 == -c ]]
printf 'sg docker\n' >> "$BOOTSTRAP_TEST_STATE/trace"
exec sh -c "$3"
SG
    cat > "$state/installer/install.sh" <<'INSTALL'
set -eu
IFS= read -r supplied
[[ $1 == --release && $2 == "$BOOTSTRAP_TEST_RELEASE" && $3 == --bootstrap &&
    $4 == "$BOOTSTRAP_TEST_STATE/home/www" && $5 == preview.example.test && $6 == "operator's name" &&
    $supplied == 'fixture password input' &&
    $GNUPGHOME == "$BOOTSTRAP_TEST_STATE/home/.config/tvoyamoika/release-gnupg" &&
    $DOCKER_HOST == "unix://$BOOTSTRAP_TEST_STATE/docker.sock" ]]
printf 'installer called\n' >> "$BOOTSTRAP_TEST_STATE/trace"
INSTALL
    chmod +x "$state/bin/"*
}

run_host() (
    bash -a "$scratch/host.sh" "$scratch/$1" "${2:-success}" <<< 'fixture password input'
)

make_host fresh
run_host fresh
run_host fresh
fresh=$scratch/fresh
[[ $(grep -c '^git clone$' "$fresh/trace") == 1 ]]
[[ $(grep -c '^sg docker$' "$fresh/trace") == 1 ]]
[[ $(grep -c '^installer called$' "$fresh/trace") == 2 ]]
grep -Fq 'sudo apt-get install -y --no-install-recommends docker-ce docker-ce-cli containerd.io docker-compose-plugin' "$fresh/trace"

make_host existing
existing=$scratch/existing
touch "$existing/engine"
printf 'deb [signed-by=/operator/docker.gpg] https://download.docker.com/linux/debian bookworm stable\n' \
    > "$existing/apt/sources.list.d/operator.list"
run_host existing
grep -Fxq 'sudo apt-get install -y --no-install-recommends docker-compose-plugin' "$existing/trace"
[[ ! -e $existing/apt/sources.list.d/tvoyamoika-www-docker.sources ]]

make_host disabled
disabled=$scratch/disabled
touch "$disabled/engine"
printf 'Types: deb\nURIs:https://download.docker.com/linux/debian\nSuites: bookworm\nEnabled:no\n' \
    > "$disabled/apt/sources.list.d/operator.sources"
if run_host disabled > "$scratch/disabled.log" 2>&1; then exit 1; fi
grep -Fq 'The Docker APT source is disabled' "$scratch/disabled.log"
[[ ! -e $disabled/apt/sources.list.d/tvoyamoika-www-docker.sources ]]

for mode in fail-index unsupported-suite fail-release-key; do
    make_host "$mode"
    trace=$scratch/$mode/trace
    if run_host "$mode" "$mode"; then exit 1; fi
    if grep -Fq 'installer called' "$trace"; then exit 1; fi
    if [[ $mode != fail-release-key ]]; then
        [[ ! -e $scratch/$mode/apt/sources.list.d/tvoyamoika-www-docker.sources ]]
        [[ ! -e $scratch/$mode/apt/keyrings/tvoyamoika-www-docker.asc ]]
    fi
done

(
    exec 7>> "$fresh/home/.config/tvoyamoika/bootstrap.lock"
    flock -n 7
    if run_host fresh > "$scratch/blocked.log" 2>&1; then exit 1; fi
    grep -Fq 'Another first-deployment bootstrap' "$scratch/blocked.log"
)
