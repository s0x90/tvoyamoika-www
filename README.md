# Твоя Мойка

Russian-language website for a self-service car wash. The homepage shows the wash programs, instructions, published locations and FAQ. The Material Design 3 admin manages the site's catalog. The customer account is hosted at [lk.tvoyamoika.ru](https://lk.tvoyamoika.ru).

## Run with Docker Compose

Copy `.env.example` to `.env` and set `ADMIN_PASSWORD` to a unique single-line password of 16–256 characters. Keep literal values in single quotes so Compose preserves characters such as `$` and `#`. An exported shell variable takes precedence over the corresponding `.env` entry. The public site can run with an empty password. Admin sign-in is enabled when the password is set.

```sh
cp .env.example .env
docker compose up --build --wait
docker compose ps
curl --fail http://127.0.0.1:8086/healthz
```

- Homepage at <http://127.0.0.1:8086/>.
- Admin at <http://127.0.0.1:8086/admin>.
- The default admin username is `admin`. Change it with `ADMIN_USER`.
- `PORT` changes the loopback port. Set `SECURE_COOKIES=true` when the site is served through an HTTPS reverse proxy.
- Behind an HTTPS reverse proxy, set `TRUSTED_PROXY_ADDRESSES` to the proxy's source IP as seen by the container, or a comma-separated list of trusted IP addresses and CIDR ranges. Keep the upstream reachable only from the trusted proxy tier. Configure the proxy to replace `X-Forwarded-For`, `X-Forwarded-Host`, and `X-Forwarded-Proto` with its own values. Leave the setting empty for direct local access. [Express proxy configuration](https://expressjs.com/guide/behind-proxies/)
- The admin session expires after eight hours or when the web process restarts. Recreate the container with `docker compose up -d` after modifying credentials.
- The `content` volume stores the SQLite database across container rebuilds and restarts. Keep one web instance for this Compose stack.

## Deploy behind host Caddy

Run these commands on the Linux deployment host from a checkout of `master`. Use Docker Engine with the Compose plugin (v2.24 or newer), OpenSSL, `curl`, and `flock`. The deployment user needs access to the Docker daemon and permission to run the Caddy setup with `sudo`.

1. Install Caddy as a systemd service if the host doesn't already run it. On Debian or Ubuntu, install the [official Caddy package](https://caddyserver.com/docs/install#debian-ubuntu-raspbian). Point `tvoyamoika.ru` and `www.tvoyamoika.ru` to the host in DNS and allow inbound TCP ports 80 and 443. Any published IPv6 records also need to reach the host.
2. Run `./install.sh`. On first run it creates a private `.env` with a generated admin password. Read that file on the host and store the password in your password manager. Re-running the installer preserves existing credentials and SQLite content.
3. Run `./update.sh` for subsequent releases. It requires a clean `master` checkout, fast-forwards to `origin/master`, builds the new image, then waits for `/healthz` before reporting success. A failed build leaves the running container in place. Record a backup before updates so you can recover the SQLite data if a release changes its schema.

Caddy owns the public HTTPS endpoints and obtains and renews both certificates. The installer adds `/etc/caddy/conf.d/tvoyamoika-www.caddy`, preserves other sites, validates the full Caddyfile, and reloads Caddy. It checks `/healthz` over trusted HTTPS for both names. Production uses host networking so Express binds only to `127.0.0.1` and trusts proxy headers from that address. Admin cookies are secure in this configuration.

Set the production port in `.env` and rerun `./install.sh` whenever it changes. If Caddy is managed separately, run `./install.sh --skip-caddy` and point the host TLS proxy at the configured loopback port. Run `docker compose -f compose.yaml -f compose.production.yaml ps` or add `logs web` in place of `ps` to inspect the production service.

## Develop with Docker Compose

```sh
./dev.sh up       # Start the dev site and wait for readiness
./dev.sh watch    # Same startup, then rebuild on source edits until Ctrl-C
./dev.sh logs     # Follow logs
./dev.sh ps       # Show container status
./dev.sh down     # Stop containers and keep the dev database
```

The dev site opens at <http://127.0.0.1:8087/>. The script creates `.env.dev` on first run and uses a separate Compose project and SQLite volume. Set `ADMIN_PASSWORD` in `.env.dev` to enable the dev admin. The `watch` command runs in the foreground. The dev containers keep running until you run `./dev.sh down`.

## Manage content

Use «Адреса» to add a location with its city and street address. Hours are optional. Enable «Показывать на сайте» to publish it. With this box off, it stays in the admin as a draft. The site builds a map search link from the published address.

Use «Программы» to review the initial wash-program descriptions, add programs and enter verified tariffs. Lower values in «Порядок» appear first. Enter prices together with their unit when applicable, for example a price per minute. The list starts with general descriptions and empty tariffs. The location directory starts empty.

Make a consistent live backup of the content. The command verifies the new snapshot before replacing the previous backup.

```sh
(
  set -eu
  mkdir -p data
  staged=$(mktemp data/.content-backup.XXXXXX)
  trap 'rm -f "$staged"' EXIT
  docker compose exec -T web node --disable-warning=ExperimentalWarning server/backup.js > "$staged"
  test -s "$staged"
  mv -f "$staged" data/content-backup.sqlite
)
```

## Develop on the host

Requires Node.js 24 or later and the pnpm version pinned in `package.json`. With Corepack installed, run `corepack enable pnpm` to use that version automatically. Set the same variables in `.env`.

```sh
pnpm install --frozen-lockfile
pnpm build
node --env-file=.env --disable-warning=ExperimentalWarning server/index.js
```

The server renders the public site with EJS and serves the compiled Vue/Vuetify admin. Rebuild the admin with `pnpm build` after editing its source. Both surfaces read the palette from `shared/brand.js`.

## Run the tests

```sh
pnpm test                 # Node unit and integration tests
pnpm test:coverage        # Same tests with coverage thresholds
pnpm exec playwright install chromium
pnpm test:e2e             # Build the admin and run browser tests
```

The Node coverage check counts server, shared, and admin helper JavaScript and fails if any of those files is missing from the report. Chromium exercises the compiled admin entry and the public site with JavaScript disabled. Each browser test uses its own in-memory database and loopback port.

## Future hero motion

The homepage's `[data-hero-stage]` encloses the stable opening layout. Mount a future decorative player inside `[data-hero-media]`, alongside the existing responsive picture. The stage owns sizing and the media wrapper owns crop and edge fade. The HTML heading and «Найти мойку» remain outside the player.

Generate the future sequence from the approved opening still so frame zero shares the poster's geometry and framing. Keep the picture visible until a frame is ready. Derive frames from scroll position and add extra scroll space only for the active enhancement. Retain the full static layout when scripts or media fail or the visitor requests reduced motion. The current stage ships with responsive WebP stills and ordinary document scrolling.

The implementation plan and reference review are in [plans/self-service-car-wash.md](plans/self-service-car-wash.md).
