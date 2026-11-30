#!/usr/bin/env bash
set -euo pipefail
source "$(dirname -- "${BASH_SOURCE[0]}")/deploy/common.sh"

if [[ ${1:-} == --help && $# == 1 ]]; then
    printf 'Usage: ./update.sh [--restore]\nFast-forward master and deploy, or restore a pending deployment from its SQLite snapshot.\n'
    exit 0
fi
[[ $# == 0 || ( $# == 1 && $1 == --restore ) ]] || die 'Usage: ./update.sh [--restore]'
lock_deploy
[[ -f .env ]] || die 'Run ./install.sh before updating.'
if [[ ${1:-} == --restore ]]; then
    restore_snapshot
    exit 0
fi
[[ $(git symbolic-ref --quiet --short HEAD) == master ]] || die 'Switch the deployment checkout to master before updating.'
[[ -z $(git status --porcelain) ]] || die 'Commit or move local changes out of the deployment checkout before updating.'
old=$(web_container)
[[ -n $old || -f $deployment_state ]] || die 'Run ./install.sh before updating.'
port=$(production_port)
check_installed_port "$port" "$old"
reconcile_deployment "$port"

previous=$(git rev-parse HEAD)
git fetch --no-tags origin refs/heads/master:refs/remotes/origin/master
target=$(git rev-parse refs/remotes/origin/master)
git merge-base --is-ancestor "$previous" "$target" || die 'Local master cannot fast-forward to origin/master.'
git merge --ff-only "$target"
source deploy/common.sh
port=$(production_port)
check_installed_port "$port" "$old"
printf 'Deploying revision %s\n' "$target"
deploy_web "$port" "$target" "$old"
