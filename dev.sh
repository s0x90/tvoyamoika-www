#!/usr/bin/env bash
set -euo pipefail
source "$(dirname -- "${BASH_SOURCE[0]}")/deploy/common.sh"

usage() { printf 'Usage: ./dev.sh [up|watch|down|logs|ps]\n'; }
command=${1:-up}
if [[ $# -gt 0 ]]; then shift; fi
case "$command" in
    up|watch|down|logs|ps) ;;
    --help) usage; exit 0 ;;
    *) usage >&2; exit 1 ;;
esac
[[ $command == logs || $# == 0 ]] || die "Unexpected arguments for dev.sh $command."

if [[ ! -f .env.dev ]]; then
    case "$command" in
        up|watch) sed 's/^PORT=.*/PORT=8087/' .env.example | create_env .env.dev ;;
        *) die 'Start the development stand with ./dev.sh up first.' ;;
    esac
fi

compose=(docker compose -p tvoyamoika-dev --env-file .env.dev -f compose.yaml -f compose.dev.yaml)
case "$command" in
    up|watch)
        "${compose[@]}" up -d --build --wait --wait-timeout 90
        "${compose[@]}" port web 3000
        if [[ $command == watch ]]; then exec "${compose[@]}" watch --no-up; fi
        ;;
    down) "${compose[@]}" down ;;
    logs) "${compose[@]}" logs --follow "$@" ;;
    ps) "${compose[@]}" ps ;;
esac
