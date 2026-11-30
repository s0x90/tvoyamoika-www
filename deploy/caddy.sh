#!/usr/bin/env bash
set -euo pipefail
source "$(dirname -- "${BASH_SOURCE[0]}")/common.sh"

port=${1:-}
[[ $# == 1 && $port =~ ^[1-9][0-9]{0,4}$ ]] && (( port <= 65535 )) \
    || die 'Usage: deploy/caddy.sh PORT'

directory=/etc/caddy
main=$directory/Caddyfile
snippet=$directory/conf.d/tvoyamoika-www.caddy
template=deploy/tvoyamoika-www.caddy
import="import $directory/conf.d/*.caddy"
read -r marker < "$template"

# Use the same lock as the other sites on the shared host.
exec 8> "$directory/.bk-atv-rent.lock"
flock 8
systemctl is-active --quiet caddy || die 'Start the host Caddy service first.'
install -d -m 755 -- "$directory/conf.d"
if [[ -e $snippet || -L $snippet ]]; then
    [[ ! -L $snippet && $(head -n 1 -- "$snippet") == "$marker" ]] \
        || die "Move the existing operator-managed $snippet before running this installer."
fi

backup=$(mktemp -d "$directory/.tvoyamoika.XXXXXX")
main_changed=false
snippet_changed=false
cleanup() {
    local result=$?
    if (( result != 0 )); then
        if $main_changed; then
            if [[ -e $backup/main ]]; then mv -f -- "$backup/main" "$main"; else rm -f -- "$main"; fi
        fi
        if $snippet_changed; then
            if [[ -e $backup/snippet ]]; then mv -f -- "$backup/snippet" "$snippet"; else rm -f -- "$snippet"; fi
        fi
    fi
    rm -f -- "$backup/main" "$backup/snippet" "$backup/main.new" "$backup/snippet.new"
    rmdir -- "$backup"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

printf -v names '%s, ' "${site_domains[@]}"
sed -e "s/@SITE_NAMES@/${names%, }/" -e "s/@UPSTREAM_PORT@/$port/" "$template" > "$backup/snippet.new"
chmod 644 "$backup/snippet.new"
if [[ ! -f $snippet ]] || ! cmp -s -- "$snippet" "$backup/snippet.new"; then
    if [[ -f $snippet ]]; then cp -p -- "$snippet" "$backup/snippet"; fi
    snippet_changed=true
    mv -f -- "$backup/snippet.new" "$snippet"
fi

if ! grep -qE '^[[:space:]]*import[[:space:]]+(/etc/caddy/)?conf\.d/\*\.caddy([[:space:]]*(#.*)?)?$' "$main" 2>/dev/null; then
    [[ ! -L $main ]] || die "Add '$import' to the Caddyfile that $main points to, then retry."
    : > "$backup/main.new"
    chmod 644 "$backup/main.new"
    if [[ -f $main ]]; then
        cp -p -- "$main" "$backup/main"
        cp -p -- "$main" "$backup/main.new"
    fi
    printf '\n%s\n' "$import" >> "$backup/main.new"
    main_changed=true
    mv -f -- "$backup/main.new" "$main"
fi

runuser -u caddy -- caddy validate --config "$main" --adapter caddyfile
systemctl reload caddy
