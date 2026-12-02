#!/bin/sh
set -eu

# Use a disposable Caddy container with only the scripts mounted read-only.
apk add --no-cache bash util-linux jq curl >/dev/null
adduser -D -H caddy
mkdir -p /tmp/bin /etc/caddy/conf.d
cat > /tmp/bin/systemctl <<'STUB'
#!/bin/sh
case "$1" in
    is-active) exit 0 ;;
    reload) test "${RELOAD_FAIL:-}" != 1 ;;
    *) exit 1 ;;
esac
STUB
chmod +x /tmp/bin/systemctl
export PATH="/tmp/bin:$PATH"
install_site() { bash /repo/deploy/caddy.sh "$@"; }
main=/etc/caddy/Caddyfile
snippet=/etc/caddy/conf.d/tvoyamoika-www.caddy

# This-first order. The sibling installer requires this exact marker and import.
cp "$main" /tmp/packaged
install_site check 18086
cmp /tmp/packaged "$main"
test ! -e "$snippet"
install_site apply 18086
grep -Fq '# managed by bk-atv-rent installers (conf.d scaffold)' "$main"
grep -Fxq 'import /etc/caddy/conf.d/*.caddy' "$main"
cp "$main" /tmp/scaffold

# Bootstrap can use a separate hostname without requesting a www certificate.
install_site check 18086 preview.example.test
install_site apply 18086 preview.example.test
grep -Fxq 'preview.example.test {' "$snippet"
cmp /tmp/scaffold "$main"
if install_site check 18086 'https://preview.example.test/path'; then exit 1; fi

# Sibling-first order. The installed scaffold and sibling site remain byte-identical.
rm -f -- "$snippet"
printf 'http://sibling.invalid {\n\trespond "sibling"\n}\n' > /etc/caddy/conf.d/sibling.caddy
cp /etc/caddy/conf.d/sibling.caddy /tmp/sibling
install_site apply 18086
cmp /tmp/scaffold "$main"
cmp /tmp/sibling /etc/caddy/conf.d/sibling.caddy
cp "$snippet" /tmp/installed
if RELOAD_FAIL=1 install_site apply 18087; then exit 1; fi
cmp /tmp/scaffold "$main"
cmp /tmp/installed "$snippet"

# An import inside an unused named snippet cannot serve either site.
printf '(unused) {\nimport conf.d/*.caddy\n}\nhttp://existing.invalid {\n\trespond "existing"\n}\n' > "$main"
cp "$main" /tmp/custom
if install_site check 18087; then exit 1; fi
cmp /tmp/custom "$main"
cmp /tmp/installed "$snippet"

cat > "$main" <<'CADDY'
http://tvoyamoika.ru, http://www.tvoyamoika.ru {
	reverse_proxy 127.0.0.1:18086
}
CADDY
cp "$main" /tmp/custom
if install_site check 18086; then exit 1; fi
cmp /tmp/custom "$main"

cat > "$main" <<'CADDY'
{
	local_certs
	http_port 18080
	https_port 18443
	servers {
		trusted_proxies static 127.0.0.1/32
	}
}
http://:18086 {
	bind 127.0.0.1
	header X-Seen-Client {http.request.header.X-Forwarded-For}
	respond /healthz "healthy"
}
import "conf.d/*.caddy"
CADDY
cp "$main" /tmp/custom
install_site apply 18086
cmp /tmp/custom "$main"
caddy start --config "$main" >/tmp/caddy.log 2>&1 || { cat /tmp/caddy.log; exit 1; }
for domain in tvoyamoika.ru www.tvoyamoika.ru; do
    curl -fsS --retry 5 --retry-all-errors --retry-delay 1 -D /tmp/headers -o /tmp/body \
        -H 'X-Forwarded-For: 192.0.2.1' --cacert /data/caddy/pki/authorities/local/root.crt \
        --resolve "$domain:18443:127.0.0.1" "https://$domain:18443/healthz"
    test "$(cat /tmp/body)" = healthy
    grep -qi '^x-seen-client: 127.0.0.1' /tmp/headers
done
