#!/usr/bin/env bash
set -euo pipefail
source "$(dirname -- "${BASH_SOURCE[0]}")/deploy/common.sh"

if [[ ${1:-} == --help && $# == 1 ]]; then
    printf 'Usage: ./update.sh\nFast-forward master from origin and deploy the updated web service.\n'
    exit 0
fi
[[ $# == 0 ]] || die 'Usage: ./update.sh'
lock_deploy
[[ -f .env ]] || die 'Run ./install.sh before updating.'
[[ $(git symbolic-ref --quiet --short HEAD) == master ]] || die 'Switch the deployment checkout to master before updating.'
[[ -z $(git status --porcelain) ]] || die 'Commit or move local changes out of the deployment checkout before updating.'
port=$(production_port)

previous=$(git rev-parse HEAD)
git fetch --no-tags origin refs/heads/master
target=$(git rev-parse FETCH_HEAD)
git merge-base --is-ancestor "$previous" "$target" || die 'Local master cannot fast-forward to origin/master.'
git merge --ff-only "$target"
printf 'Deploying revision %s (previous %s)\n' "$target" "$previous"
deploy_web "$port"
