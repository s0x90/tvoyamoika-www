#!/usr/bin/env bash
set -euo pipefail
source "$(dirname -- "${BASH_SOURCE[0]}")/common.sh"

mode=${1:-}
port=${2:-}
[[ ( $# == 2 || $# == 3 ) && ( $mode == check || $mode == apply ) && $port =~ ^[1-9][0-9]{0,4}$ ]] && (( port <= 65535 )) \
    || die 'Usage: deploy/caddy.sh {check|apply} PORT [DOMAIN]'
select_site_domains "${3:-}"

directory=/etc/caddy
main=$directory/Caddyfile
snippet=$directory/conf.d/tvoyamoika-www.caddy
template=deploy/tvoyamoika-www.caddy
read -r marker < "$template"

# Use the same lock as the other sites on the shared host.
exec 8>> "$directory/.bk-atv-rent.lock"
flock -n 8 || die "Another installer holds $directory/.bk-atv-rent.lock. Try again when it finishes."
systemctl is-active --quiet caddy || die 'Start the host Caddy service first.'
if [[ ! -d $directory/conf.d ]]; then install -d -m 755 -- "$directory/conf.d"; fi
if [[ -e $snippet || -L $snippet ]]; then
    [[ ! -L $snippet && $(head -n 1 -- "$snippet") == "$marker" ]] \
        || die "Move the existing operator-managed $snippet before running this installer."
fi

backup=$(mktemp -d "$directory/.tvoyamoika.XXXXXX")
main_changed=false
snippet_changed=false
committed=false
restore() {
    local staged=$1 target=$2
    if [[ -e $staged ]]; then mv -f -- "$staged" "$target"; else rm -f -- "$target"; fi
}
cleanup() {
    local failed=false
    if ! $committed; then
        if $main_changed; then restore "$backup/main" "$main" || failed=true; fi
        if $snippet_changed; then restore "$backup/snippet" "$snippet" || failed=true; fi
        if $failed; then
            die "Could not restore Caddy files. The remaining backups are in $backup."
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

packaged_default() {
    [[ $(head -n 1 -- "$main") == '# The Caddyfile is an easy way to configure your Caddy web server.' ]] || return 1
    awk '/^[[:space:]]*(#|$|:80[[:space:]]*\{[[:space:]]*$|root[[:space:]]+\*[[:space:]]+\/usr\/share\/caddy[[:space:]]*$|file_server[[:space:]]*$|\}[[:space:]]*$)/ { next } { exit 1 }' "$main"
}

if [[ ! -L $main ]] && { [[ ! -s $main ]] || packaged_default; }; then
    # Keep the shared scaffold byte-compatible with the sibling installers.
    cat > "$backup/main.new" <<'SCAFFOLD'
# managed by bk-atv-rent installers (conf.d scaffold) — do not edit by hand:
# each stack owns exactly one file in /etc/caddy/conf.d/ and rewrites it on
# (re-)install. Add manual vhosts as your own /etc/caddy/conf.d/*.caddy file.

import /etc/caddy/conf.d/*.caddy
SCAFFOLD
    chmod 644 "$backup/main.new"
    if [[ -f $main ]]; then
        cp -p -- "$main" "$backup/main"
    fi
    main_changed=true
    mv -f -- "$backup/main.new" "$main"
fi

config=$(runuser -u caddy -- caddy adapt --validate --config "$main" --adapter caddyfile) \
    || die 'Caddy rejected the candidate configuration. Restoring the previous files.'
for domain in "${site_domains[@]}"; do
    jq -e --arg host "$domain" --arg upstream "127.0.0.1:$port" '
        (.apps.http.https_port // 443 | tostring) as $https_port |
        any(.apps.http.servers[]?;
            any(.listen[]?; endswith(":" + $https_port)) and
            any(.routes[]?;
                any(.match[]?; keys == ["host"] and (.host | index($host) != null)) and
                any(.handle[]?.routes[]? | select((.match // []) == []) | .handle[]?;
                    .handler == "reverse_proxy" and .upstreams == [{dial: $upstream}] and
                    .headers.request.set["X-Forwarded-For"] == ["{http.request.remote.host}"])))
    ' <<< "$config" >/dev/null || die "Caddy did not load the managed HTTPS route for $domain. Add 'import $directory/conf.d/*.caddy' at site scope in $main."
done

if [[ $mode == apply ]]; then
    # Resolve the reload result before handling cancellation and restoring files.
    trap '' INT TERM
    systemctl reload caddy || die 'Caddy reload failed. Restoring the previous files. Check journalctl -u caddy.'
    committed=true
fi
