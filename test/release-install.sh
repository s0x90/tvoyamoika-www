#!/usr/bin/env bash
set -euo pipefail
cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.."
repo="$PWD"
env -u HOME bash "$repo/install.sh" --help | grep -q '^Usage:'
scratch=$(mktemp -d /tmp/tm-release.XXXXXXXX)
trap 'status=$?; if [[ $status != 0 ]]; then for result in "$scratch"/*.log; do [[ ! -f $result ]] || cat "$result"; done; fi; find "$scratch" -depth -delete' EXIT
export RELEASE_FIXTURE_LOCK="$scratch/deployment.lock"
export RELEASE_FIXTURE_IMAGE=sha256:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef
export RELEASE_FIXTURE_VERSION=v0.0.0-verify.1
export RELEASE_FIXTURE_BOOTSTRAP_KEYRING="$scratch/bootstrap-gnupg"
mkdir -p "$scratch/origin/deploy"
cd "$scratch/origin"
cp "$repo/install.sh" "$repo/.gitignore" .
cp "$repo/deploy/common.sh" deploy/common.sh
cat >> deploy/common.sh <<'FIXTURE'
bootstrap_release_keyring() {
    [[ -n ${HOME:-} ]] || return 1
    printf '%s\n' "$RELEASE_FIXTURE_BOOTSTRAP_KEYRING"
}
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

(
    source deploy/common.sh
    export LC_ALL=C
    signing_keyring="$scratch/sign"
    bootstrap_keyring="$scratch/verify"
    export RELEASE_FIXTURE_BOOTSTRAP_KEYRING="$bootstrap_keyring"
    install -d -m 0700 "$signing_keyring" "$bootstrap_keyring" "$scratch/untrusted"
    trap 'for ring in "$signing_keyring" "$bootstrap_keyring" "$scratch/untrusted"; do
        gpgconf --homedir "$ring" --kill gpg-agent
    done' EXIT
    signer='OpenPGP fixture <openpgp@example.test>'
    gpg --homedir "$signing_keyring" --batch --pinentry-mode loopback --passphrase '' \
        --quick-generate-key "$signer" ed25519 sign 1d
    fingerprint=$(gpg --homedir "$signing_keyring" --batch --with-colons --list-keys "$signer" |
        awk -F: '$1 == "fpr" { print $10 }')
    GNUPGHOME="$signing_keyring" git -c gpg.format=openpgp -c gpg.openpgp.program=gpg \
        -c user.signingkey="$fingerprint" tag -s v0.0.0-openpgp.1 -m 'Local OpenPGP fixture'
    gpg --homedir "$signing_keyring" --batch --export "$fingerprint" > "$scratch/fixture.pub"
    gpg --homedir "$bootstrap_keyring" --batch --import "$scratch/fixture.pub"
    gpg --homedir "$scratch/untrusted" --batch --import "$scratch/fixture.pub"
    unset GNUPGHOME
    git config gpg.openpgp.program gpg
    if verify_release_tag v0.0.0-openpgp.1 > "$scratch/openpgp-untrusted.log" 2>&1; then
        echo 'A valid OpenPGP signature with unknown trust was accepted.' >&2
        exit 1
    fi
    grep -Fq 'Good signature' "$scratch/openpgp-untrusted.log"
    grep -Fq "Verification used bootstrap OpenPGP keyring $bootstrap_keyring." "$scratch/openpgp-untrusted.log"
    printf '%s:6:\n' "$fingerprint" | gpg --homedir "$bootstrap_keyring" --batch --import-ownertrust
    verify_release_tag v0.0.0-openpgp.1 > "$scratch/openpgp-trusted.log" 2>&1
    if GNUPGHOME="$scratch/untrusted" verify_release_tag v0.0.0-openpgp.1 > "$scratch/openpgp-override.log" 2>&1; then
        echo 'An untrusted explicit keyring fell back to bootstrap trust.' >&2
        exit 1
    fi
    grep -Fq 'Good signature' "$scratch/openpgp-override.log"
)

ssh-keygen -q -t ed25519 -N '' -f "$scratch/signing-key"
git -c gpg.format=ssh -c gpg.ssh.program=ssh-keygen -c user.signingkey="$scratch/signing-key" tag -s "$RELEASE_FIXTURE_VERSION" -m 'Local signed fixture'
git clone -q --no-tags --branch bootstrap "$scratch/origin" "$scratch/checkout"
cd "$scratch/checkout"
git config gpg.format ssh
git config gpg.ssh.program ssh-keygen
git config gpg.ssh.allowedSignersFile "$scratch/allowed-signers"
: > "$scratch/allowed-signers"
printf 'PORT=18086\n' > .env
unset GNUPGHOME
export RELEASE_FIXTURE_EXPECT_GNUPGHOME=''
git() {
    if [[ ${1:-} == -c && ${2:-} == gpg.minTrustLevel=fully && ${3:-} == verify-tag ]]; then
        [[ ${GNUPGHOME:-} == "$RELEASE_FIXTURE_EXPECT_GNUPGHOME" ]] || return 1
    fi
    command git "$@"
}
export -f git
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
if env -u HOME RELEASE_FIXTURE_IMAGE_LABEL=v0.0.0 bash ./install.sh --skip-caddy --release "$RELEASE_FIXTURE_VERSION" > "$scratch/wrong-image.log" 2>&1; then
    echo 'An image from the wrong tag was accepted.' >&2
    exit 1
fi
grep -Fq 'does not match the signed release' "$scratch/wrong-image.log"
bootstrap_keyring="$RELEASE_FIXTURE_BOOTSTRAP_KEYRING"
mkdir -p "$bootstrap_keyring" "$scratch/operator-keyring"
if GNUPGHOME="$scratch/operator-keyring" RELEASE_FIXTURE_EXPECT_GNUPGHOME="$scratch/operator-keyring" \
    RELEASE_FIXTURE_IMAGE_LABEL=v0.0.0 bash ./install.sh --skip-caddy --release "$RELEASE_FIXTURE_VERSION" > "$scratch/override.log" 2>&1; then
    echo 'An image from the wrong tag was accepted with an explicit keyring.' >&2
    exit 1
fi
grep -Fq 'does not match the signed release' "$scratch/override.log"
RELEASE_FIXTURE_EXPECT_GNUPGHOME="$bootstrap_keyring"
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
    [[ ${*: -1} == https://preview.example.test/healthz ]] || return 1
    local target=public
    [[ " $* " != *' --resolve '* ]] || target=local
    printf '%s\n' "$target" >> "$RELEASE_FIXTURE_HTTPS_ATTEMPTS"
    if [[ $target == public && ${RELEASE_FIXTURE_FAIL_PUBLIC:-0} == 1 ]]; then
        printf '{"status":"ok"}'
        return 18
    fi
    case "$target:$(grep -c "^$target$" "$RELEASE_FIXTURE_HTTPS_ATTEMPTS")" in
        local:1|public:2)
            printf '{"status":"ok"}'
            return 18
            ;;
        public:1)
            printf '{"status":'
            return 18
            ;;
        *) printf '{"status":"ok"}' ;;
    esac
}
sleep() { :; }
export -f caddy sudo curl sleep
export RELEASE_FIXTURE_HTTPS_ATTEMPTS="$scratch/https-attempts"
run_bootstrap() {
    : > "$RELEASE_FIXTURE_HTTPS_ATTEMPTS"
    printf '%s\n' 'fixture password input' |
        bash "$scratch/installer/install.sh" --release "$RELEASE_FIXTURE_VERSION" \
            --bootstrap "$PWD" preview.example.test operator
}
expected_attempts=$'local\nlocal\npublic\npublic\npublic'
readiness='Local and public HTTPS are ready at https://preview.example.test/healthz'
run_bootstrap > "$scratch/bootstrap.log" 2>&1
grep -Fx 'Caddy check for preview.example.test' "$scratch/bootstrap.log"
grep -Fx 'Caddy apply for preview.example.test' "$scratch/bootstrap.log"
grep -Fx "$readiness" "$scratch/bootstrap.log"
test "$(cat "$RELEASE_FIXTURE_HTTPS_ATTEMPTS")" = "$expected_attempts"
if RELEASE_FIXTURE_FAIL_PUBLIC=1 run_bootstrap > "$scratch/https-failure.log" 2>&1; then
    echo 'The installer accepted public HTTPS responses from failed transfers.' >&2
    exit 1
fi
grep -Fq 'Local Caddy is ready but public DNS or HTTPS failed at https://preview.example.test/healthz.' "$scratch/https-failure.log"
if grep -Fxq "$readiness" "$scratch/https-failure.log"; then
    echo 'The installer reported readiness after public HTTPS retries were exhausted.' >&2
    exit 1
fi
test "$(cat "$RELEASE_FIXTURE_HTTPS_ATTEMPTS")" = "$expected_attempts"
