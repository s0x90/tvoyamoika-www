#!/usr/bin/env bash
set -euo pipefail
cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.."
repo="$PWD"
scratch=$(mktemp -d /tmp/tvoyamoika-signed-release.XXXXXXXX)
trap 'status=$?; if [[ $status != 0 ]]; then for result in "$scratch"/*.log; do [[ ! -f $result ]] || cat "$result"; done; fi; find "$scratch" -depth -delete' EXIT
export RELEASE_FIXTURE_LOCK="$scratch/deployment.lock"
export RELEASE_FIXTURE_IMAGE=sha256:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef
export RELEASE_FIXTURE_VERSION=v0.0.0-verify.1
mkdir -p "$scratch/origin/deploy"
cd "$scratch/origin"
cp "$repo/install.sh" "$repo/.gitignore" .
cp "$repo/deploy/common.sh" deploy/common.sh
cat >> deploy/common.sh <<'FIXTURE'
lock_deploy() {
    exec 9>>"$RELEASE_FIXTURE_LOCK"
    flock -n 9 || die 'A deployment is already running.'
}
production_port() { printf '%s\n' 18086; }
web_container() { :; }
check_installed_port() { [[ $1 == 18086 && -z $2 ]]; }
deploy_web() { die 'The starting checkout helper was used after switching releases.'; }
FIXTURE
git init -q -b master
git config user.email release-check@example.test
git config user.name 'Local release verification'
git add -- .gitignore install.sh deploy/common.sh
git check-ignore -q .env
test "$(git diff --cached --name-only)" = $'.gitignore\ndeploy/common.sh\ninstall.sh'
git -c commit.gpgsign=false commit -qm 'Prepare local installer fixture'
git branch bootstrap
cat >> deploy/common.sh <<'FIXTURE'
# Simulate a published release from before configurable Caddy domains.
unset -f select_site_domains
deploy_web() {
    [[ $1 == 18086 && $2 == "$RELEASE_FIXTURE_REVISION" && -z $3 && $4 == "$RELEASE_FIXTURE_IMAGE" ]]
    if flock -n "$RELEASE_FIXTURE_LOCK" true; then die 'The deployment lock did not survive the checkout.'; fi
    printf '%s\n' 'Tagged helper received the verified image ID under the deployment lock.'
}
FIXTURE
git add -- deploy/common.sh
test "$(git diff --cached --name-only)" = deploy/common.sh
git -c commit.gpgsign=false commit -qm 'Exercise target release helper'
export RELEASE_FIXTURE_REVISION
RELEASE_FIXTURE_REVISION=$(git rev-parse HEAD)
ssh-keygen -q -t ed25519 -N '' -f "$scratch/signing-key"
git -c gpg.format=ssh -c gpg.ssh.program=ssh-keygen -c user.signingkey="$scratch/signing-key" tag -s "$RELEASE_FIXTURE_VERSION" -m 'Local signed fixture'
git clone -q --no-tags --branch bootstrap "$scratch/origin" "$scratch/checkout"
cd "$scratch/checkout"
git config gpg.format ssh
git config gpg.ssh.program ssh-keygen
git config gpg.ssh.allowedSignersFile "$scratch/allowed-signers"
: > "$scratch/allowed-signers"
printf 'PORT=18086\n' > .env
docker() {
    case "$1 $2" in
      'pull --platform')
        [[ $3 == linux/amd64 && $4 == "ghcr.io/s0x90/tvoyamoika-www:$RELEASE_FIXTURE_VERSION" ]]
        ;;
      'image inspect')
        [[ $5 == "ghcr.io/s0x90/tvoyamoika-www:$RELEASE_FIXTURE_VERSION" ]] || return 1
        printf '%s %s %s\n' "$RELEASE_FIXTURE_IMAGE" "$RELEASE_FIXTURE_REVISION" "${RELEASE_FIXTURE_IMAGE_LABEL:-$RELEASE_FIXTURE_VERSION}"
        ;;
      *) return 1 ;;
    esac
}
export -f docker
if bash ./install.sh --skip-caddy --release "$RELEASE_FIXTURE_VERSION" > "$scratch/untrusted.log" 2>&1; then
    echo 'An unauthorized signing key was accepted.' >&2
    exit 1
fi
grep -Fq 'Could not verify a trusted signature' "$scratch/untrusted.log"
printf 'release-check@example.test %s\n' "$(cat "$scratch/signing-key.pub")" > "$scratch/allowed-signers"
if RELEASE_FIXTURE_IMAGE_LABEL=v0.0.0 bash ./install.sh --skip-caddy --release "$RELEASE_FIXTURE_VERSION" > "$scratch/wrong-image.log" 2>&1; then
    echo 'An image from the wrong tag was accepted.' >&2
    exit 1
fi
grep -Fq 'does not match the signed release' "$scratch/wrong-image.log"
test "$(git symbolic-ref --short HEAD)" = bootstrap
bash ./install.sh --skip-caddy --release "$RELEASE_FIXTURE_VERSION" > "$scratch/valid.log" 2>&1
grep -F 'Tagged helper received the verified image ID' "$scratch/valid.log"
test "$(git rev-parse HEAD)" = "$RELEASE_FIXTURE_REVISION"

mkdir -p "$scratch/installer/deploy"
cp "$repo/install.sh" "$scratch/installer/"
cp "$repo/deploy/caddy.sh" "$repo/deploy/tvoyamoika-www.caddy" "$scratch/installer/deploy/"
git -C "$scratch/origin" show bootstrap:deploy/common.sh > "$scratch/installer/deploy/common.sh"
cat > "$scratch/installer/deploy/bootstrap-settings.sh" <<'FIXTURE'
bootstrap_settings() {
    local supplied
    IFS= read -r supplied
    [[ $1 == preview.example.test && $2 == operator && $3 == "$RELEASE_FIXTURE_IMAGE" && $supplied == 'fixture password input' ]]
}
FIXTURE
caddy() { :; }
sudo() {
    [[ $1 == bash && $2 == */deploy/caddy.sh && -f $2 && $4 == 18086 && $5 == preview.example.test ]]
    printf 'Caddy %s for %s\n' "$3" "$5"
}
curl() {
    [[ ${*: -1} == https://preview.example.test/healthz ]]
    printf '{"status":"ok"}'
}
export -f caddy sudo curl
printf '%s\n' 'fixture password input' |
    bash "$scratch/installer/install.sh" --release "$RELEASE_FIXTURE_VERSION" \
        --bootstrap "$PWD" preview.example.test operator > "$scratch/bootstrap.log" 2>&1
grep -Fx 'Caddy check for preview.example.test' "$scratch/bootstrap.log"
grep -Fx 'Caddy apply for preview.example.test' "$scratch/bootstrap.log"
