# Твоя Мойка

Russian-language website for a self-service car wash. The homepage shows the wash programs, instructions, published locations and FAQ. The Material Design 3 admin manages the site's catalog. The customer account is hosted at [lk.tvoyamoika.ru](https://lk.tvoyamoika.ru).

## Run locally with Docker Compose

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
- Standalone Compose uses project `tvoyamoika-local`. For an existing local checkout created before the project names were separated, `docker compose -p tvoyamoika-www` continues to use its original volume and container. A production installation adopts the `tvoyamoika-www` project and its volume.

## Deploy behind host Caddy

### Bootstrap the first deployment

On an x86-64 Debian or Ubuntu host with systemd, point the domain at the host and allow inbound TCP ports 80 and 443. For `tvoyamoika.ru`, also point `www.tvoyamoika.ru` at the host. If Caddy already uses a custom Caddyfile, give it the shared top-level `import /etc/caddy/conf.d/*.caddy`. If Docker or its Compose plugin needs installation, use a release supported by the [Docker Debian repository](https://docs.docker.com/engine/install/debian/) or [Docker Ubuntu repository](https://docs.docker.com/engine/install/ubuntu/).

Run this as the existing `moika` account with sudo access. Keep the installer files outside `/home/moika/www`, for example in `~/tvoyamoika-bootstrap`, so the deployment checkout can switch to the release. The installer prompts for the website admin password without echoing it. It installs missing dependencies, sets up the persistent lock and signing key, and deploys the signed version pinned in `bootstrap.sh` to `/home/moika/www`.

```bash
bash bootstrap.sh tvoyamoika.ru admin
```

Give the installer the same domain and credentials if you need to retry. It selects a free port on the first run and preserves those settings in the private `.env`.

### Manual deployment and recovery

Run these commands on the Linux deployment host from a clean checkout of `master`. Use Docker Engine with the Compose plugin (v2.24 or newer), OpenSSL, `curl`, and `flock`. Select a local Unix-socket Docker endpoint. The deployment user needs write access to `/var/lock/tvoyamoika-www.deploy.lock`. The managed Caddy setup also requires `jq` and `sudo`.

1. Install Caddy as a systemd service if the host doesn't already run it. On Debian or Ubuntu, install the [official Caddy package](https://caddyserver.com/docs/install#debian-ubuntu-raspbian). Point `tvoyamoika.ru` and `www.tvoyamoika.ru` to the host in DNS and allow inbound TCP ports 80 and 443. Any published IPv6 records also need to reach the host.
2. Run `./install.sh`. On first run it creates a private `.env` with a generated admin password. Read that file on the host and store the password in your password manager. To change production credentials, edit `.env` and rerun `./install.sh`.
3. Run `./update.sh` for subsequent releases. It fast-forwards to `origin/master`, builds an image tagged with the Git revision, and waits for `/healthz`. The scripts test startup with the proposed settings and an in-memory catalog before replacing the container. They save a verified SQLite snapshot, previous image ID, and effective credentials in a private directory under `data/deploy/`. If the new container fails readiness, the script attempts to restore the previous image and settings when SQLite's schema version matches. Keep the recovery files and corresponding Docker image until you have verified the release.

Caddy owns the public HTTPS endpoints and obtains and renews both certificates. The installer adds `/etc/caddy/conf.d/tvoyamoika-www.caddy` and uses the shared `conf.d` scaffold on a fresh host. For a custom Caddyfile, add `import /etc/caddy/conf.d/*.caddy` at site scope before installation. The installer validates the effective routes before touching the app, then reloads Caddy and checks `/healthz` over trusted HTTPS using both the local listener and public DNS. Express uses host networking in production and binds and trusts proxy headers on `127.0.0.1`. Admin cookies are secure in this configuration.

Set the production `PORT` in `.env` before the first deployment. The scripts refuse port changes to an installed stack because Caddy depends on that upstream. If Caddy is managed separately, run `./install.sh --skip-caddy` and point the host TLS proxy at the configured loopback port. Use the production Compose command below for service inspection and catalog backups.

```bash
prod=(docker compose -p tvoyamoika-www --env-file .env -f compose.yaml -f compose.production.yaml)
"${prod[@]}" ps
"${prod[@]}" logs web
```

If a deployment is interrupted, rerun the installer or updater to recover the pending deployment before retrying the release. If a failed candidate changed the SQLite schema, the updater stops it and prints the recovery image and snapshot paths. Run `./update.sh --restore` to restore that snapshot and restart the previous image without rebuilding. This discards catalog changes committed after the snapshot. The command validates the snapshot and keeps the previous database and any WAL or SHM files in a separate directory inside the content volume for investigation.

The map release upgrades the catalog to version 4. Restoring an image from before that release requires a compatible catalog snapshot because the older admin would discard saved coordinates when editing a location.

Catalog version 5 stores the footer company details. Restoring a version 4 image requires restoring its catalog snapshot.

After verifying a release, retain the current image and the newest complete recovery directory. A pending deployment also needs the paths recorded in `data/deploy/pending`. Inspect `data/deploy/recovery.*/image` before removing retired images with `docker image rm <unused-image-tag>`. Remove only the corresponding retired `image`, `content.sqlite`, and `settings` files and their now empty directory.

## Publish a release image

GitHub Actions runs on `ubuntu-latest`. It validates the workflows, runs the Node, Playwright, Docker and Caddy checks, and audits production dependencies. Audit failures appear as warnings and allow CI to pass.

After CI passes on the commit on `master`, create a signed version tag. GitHub Actions checks for successful push or manual CI on the tagged commit before publishing the Linux amd64 image to `ghcr.io/s0x90/tvoyamoika-www`.

```sh
git tag -s v1.2.3 -m "Release v1.2.3" &&
  git tag -v v1.2.3 &&
  git push origin v1.2.3
```

To rebuild an existing tag, run `gh workflow run release-image.yml -f tag=v1.2.3`. If CI has expired, run `gh workflow run test.yml --ref v1.2.3` first and wait for it to pass. For a tag created before CI supported manual runs, create a new signed patch tag from a tested `master` commit.

Registry retention protects the five newest tagged versions and removes older tagged versions and untagged manifests in batches of up to 50 per run. After the first publish, check that the repository has admin access under **Manage Actions access** in the GHCR package settings. A run with zero eligible versions checks package visibility. The first successful deletion confirms write access.

To deploy a published image, run `install.sh` from the existing production checkout on the Linux amd64 deployment host. The installer requires a fully trusted OpenPGP signature or an SSH signature from Git's configured allowed-signers file. An installer with automatic keyring selection uses the trusted OpenPGP keyring provisioned by bootstrap when `GNUPGHOME` is unset. Set `GNUPGHOME` explicitly to select a different keyring. If the GHCR package is private, sign in with `docker login ghcr.io -u <github-user>` using a classic personal access token with `read:packages` and access to the package.

```sh
./install.sh --release v1.2.3
```

The installer holds the production lock while verifying the tag, pulling the matching image, switching the checkout to the release commit in detached HEAD state and deploying by local image ID. It applies the same readiness and recovery checks as a source deployment. Repeat the command with the same tag to retry an interrupted registry deployment. For separately managed Caddy, add `--skip-caddy`. Use `git switch master` before returning to the `./update.sh` workflow.

If the production checkout is still on an older signed release such as `v0.2.0`, its installer supports `--release`. To use the bootstrap keyring, run this command from the production checkout under the account that ran bootstrap.

```sh
GNUPGHOME="$HOME/.config/tvoyamoika/release-gnupg" ./install.sh --release v1.2.3
```

Alternatively, switch the existing production checkout to a trusted revision whose installer supports automatic keyring selection, then run `./install.sh --release v1.2.3`. Keep the existing `.env` and `data/` in place. Both paths require the target tag to pass signature verification before installation.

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

In `/admin`, open «Реквизиты» to edit the company name, ИНН, КПП, ОГРН or ОГРНИП, and legal address. Saved details appear in the homepage footer. Only the company name is needed to show the block. Clear all fields and save to remove it.

Use «Адреса» to add a location with its locality and street address or landmark. Hours are optional. Paste a pair such as `54.123456, 55.123456` into «Координаты» in latitude, longitude order. Enable «Показывать на сайте» to publish the entry. Published entries with coordinates link to their exact pin and appear on the embedded Yandex map when the full set fits in the widget URL. Published entries with an empty coordinate field link to an address search. Drafts stay in the admin.

After deploying the version that supports location coordinates, sign in at `/admin` and run the [location import script](scripts/import-wash-locations.js) in that tab's developer console. Let the import finish, then refresh the admin. Review each draft and publish the entries you want to show.

If the import stops, resolve the reported error and rerun the same script. It checks for previously imported rows, matching coordinates, and matching localities and addresses. If the script flags a missing or different pin, review the indicated row in «Адреса» and enter the suggested coordinates if they are correct.

Use «Программы» to review the initial wash-program descriptions, add programs and enter verified tariffs. Lower values in «Порядок» appear first. Enter prices together with their unit when applicable, for example a price per minute. The list starts with general descriptions and empty tariffs. The location directory starts empty.

Make a consistent live backup of the content. The command verifies the new snapshot before replacing the previous backup. On a production host, run the `prod` array assignment above first. For the dev stack, set `prod=(docker compose -p tvoyamoika-dev --env-file .env.dev -f compose.yaml -f compose.dev.yaml)`.

```bash
(
  set -eu
  mkdir -p data
  staged=$(mktemp data/.content-backup.XXXXXX)
  trap 'rm -f "$staged"' EXIT
  "${prod[@]}" exec -T web node --disable-warning=ExperimentalWarning server/backup.js > "$staged"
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

## Homepage hero video

The homepage shows a responsive WebP still of the Audi from the opening video frame. The heading and «Найти мойку» are available in HTML. When the hero is in view and the poster has painted or its request has failed, the player prepares the silent 1080p clip, including on touch and 3G connections. It uses UHD when the device has a fine pointer with hover, the video is at least 3,200 physical pixels wide, and the browser reports 4G with a downlink estimate of at least 10 Mbps. Reduced motion, Save-Data, and a reported 2G connection keep the still in place.

The poster stays visible with a progress bar while the selected clip downloads in the background. When published addresses fit, «Показать адреса моек» lets visitors tap or click the poster or activate it with the keyboard to reveal the list and map immediately. This action keeps the download running even if the hero leaves view or the page is hidden. Passive downloads are canceled in those cases and can restart on return. The player reuses completed downloads from browser cache when available.

The silent video plays once per page load. Playback pauses while the hero is out of view and resumes when it returns. Tap or click the video, or activate «Остановить видео» by keyboard, to hold the current frame and reveal the location panels where they fit. Natural completion holds the final frame and reveals the same panels. Escape restores the still during playback. The still remains available on autoplay denial or download failure.

When replacing the edit, update both content-hashed H.264 encodes (`hero-wide.<hash>.mp4` and `hero-uhd.<hash>.mp4`) and regenerate the 640, 1024, and 1536 px WebP posters (`hero-<width>.<hash>.webp`) from its first frame. For each MP4, use the first 12 lowercase hexadecimal digits of the file's SHA-256 digest as `<hash>`. On secure origins, the browser checks the video bytes against this prefix. Update the video URLs, poster sources, and image fallback together in [the homepage template](server/views/home.ejs). Keep high-resolution masters outside the deployed assets. Local comparison exports in `public/media` use the `hero-master-4k-*fps.*.mp4` naming pattern excluded by `.gitignore` and `.dockerignore`.

The implementation plan and reference review are in [plans/self-service-car-wash.md](plans/self-service-car-wash.md).
