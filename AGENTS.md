# Твоя Мойка repository guidance

## Architecture

- Express serves the Russian-language public site from EJS templates. Navigation, wash programs, locations, and FAQ work without JavaScript. Vue and Vuetify Material Design 3 are confined to `/admin`.
- The homepage header and footer share section labels and destinations. Decorative header SVGs stay out of accessible link names. Stack the header icons within the existing link height when space is tight. Keep the links and hero location action visible with fallback fonts, enlarged browser text, and classic scrollbar gutters.
- `shared/brand.js` owns the palette and identity shared with the public site and admin. `shared/catalog.js` owns the editable catalog fields and ordering limit.
- SQLite stores locations and wash programs in the persistent Compose `content` volume. The public catalog reads published rows only. Starter programs describe common wash modes. Publish real addresses, hours, and tariffs only when supplied by the operator.
- The version 3 content migration preserves operator entries with recognized standalone drying titles. A new «Сушка» entry starts as a draft when the catalog has no published programs.
- Location coordinates are optional latitude, longitude decimal pairs. Published coordinates drive the Yandex Maps iframe and exact per-location links. Keep address search links for rows without coordinates and all individual links when the aggregate widget URL exceeds its budget. The browser-console importer creates drafts with stable keys and leaves existing pins for operator review.
- Catalog version 4 protects saved pins from older writers. Location updates retain coordinates when the field is omitted and clear them on an explicit blank. Returning to a pre-map image requires a compatible catalog snapshot.
- Catalog version 5 stores a single company record in the existing content volume. The admin «Реквизиты» tab edits it, and the homepage footer renders saved, nonempty fields without JavaScript when the company name is set. New databases start with blank details. Clear all fields to remove the block. Returning to version 4 requires a compatible catalog snapshot.
- Keep company field formats in `shared/company.js` for both client and server validation. Preserve pasted text until it passes validation and keep Unicode checks compatible with the admin browser target. Retain unsaved company edits across admin tab switches and clear them on sign-out. Use revision checks and allow identical save retries. Conflicts preserve the draft until an explicit reset and keep the recovery action reachable by keyboard and at enlarged text sizes.
- The admin uses an in-process session and sign-in limits. Trust forwarded client addresses only from explicitly configured proxy IPs or CIDRs. Keep revision checks on edits, and preserve the per-draft idempotency key across interrupted create requests. Apply schema changes through versioned migrations in `server/content.js`.

## Hero media

- The homepage opens with a responsive WebP still of the Audi. Keep the hero media inside `[data-hero-media]` within `[data-hero-stage]`, reserve its layout, and render the heading and «Найти мойку» in HTML. Match all three poster widths to the first frame and keep the poster available when motion is disabled or fails.
- Keep the graphite plate and orange 24 mark aligned through the wash edit, with spray and foam passing over the plate. Preserve the silent 24 fps H.264 edit, matching crop, sRGB transfer metadata, and the short tail after the dissolve. Update both active video URLs and the responsive posters together in `server/views/home.ejs`. The hero uses 1080p on touch and slower connections, with UHD reserved for eligible desktops. The compact encode is retained outside the active selection.
- `public/hero-motion.js` starts the lazy download when the hero is visible and the poster has painted or its request has failed. Keep the poster and byte progress visible while the complete clip downloads. Respect reduced motion, Save-Data, reported 2G, and autoplay refusal. Cancel a passive download when the hero leaves view and retry on return. Pause presented playback offscreen, hold the stopped or final frame, and restore the poster on Escape during visible playback.
- `public/hero-clip.js` validates complete MP4 responses and checks the first 12 hexadecimal digits of SHA-256 against the video filename when SubtleCrypto is available. Keep cache reads bounded and writes independent of playback. Cache only complete verified clips, fall back to immutable HTTP caching, and retry a malformed HTTP response at most once with a fresh request.
- Reveal the address list and map together when the visitor opens them from the loading poster, stops playback, or reaches the final frame. Opening them before playback keeps the poster visible and the download running in the background. Keep «Найти мойку» available whenever the panels are hidden, and move focus from a disappearing control to the first address or the fallback link.

## Repository tools

- The Codex marketplace in `.agents/plugins/marketplace.json` loads the `build-web-apps` plugin from `plugins/build-web-apps`. Both directories are excluded from the Docker build context.

## GitHub Actions

- CI runs on `ubuntu-latest` for pull requests, pushes to `master`, and manual dispatch. It cancels only superseded PR runs so each master revision can finish CI. Workflow lint, application tests, and deployment regressions gate release images. The production dependency audit is advisory.
- The release workflow publishes a single `linux/amd64` image to GHCR after successful push or dispatch CI for the exact tagged commit. Publishing and retention share a queue. Retention protects the five newest tagged versions independently of untagged manifests. Keep the published image a single-platform manifest so untagged manifests can be pruned safely.
- Keep the version in `package.json` and the pin in `bootstrap.sh` aligned with each signed release tag. The bootstrap regression checks that both files select the same version.

## Deployment

- Production keeps the `tvoyamoika-www` Compose project and its existing `content` volume. On Linux, Express uses host networking and binds to `127.0.0.1`. Host Caddy terminates HTTPS for `tvoyamoika.ru` and `www.tvoyamoika.ru`. Preserve the shared `/etc/caddy/conf.d/*.caddy` scaffold and the lock used by sibling installers. Validate the managed HTTPS routes before replacing the app.
- Use `./install.sh` and `./update.sh` for production. The scripts pin a local Docker socket, reject changes to the installed upstream port, and test the candidate before replacing the running container. Keep recovery state private under ignored `data/deploy/`. Recovery preserves the prior image, effective admin credentials, and a verified SQLite snapshot. Automatic image rollback requires a matching schema version. `./update.sh --restore` replaces the catalog with the saved snapshot for an incompatible migration.
- Use `./install.sh --release vX.Y.Z` for a published image. Keep tag verification, image selection, and the checkout under the production lock. Verify the trusted tag and both OCI version and revision labels, load the tagged deployment helpers, and deploy by local image ID. Keep `release_install_contract` compatible between the starting checkout and tagged helpers. Retry a registry release with the same tag.
- Release installers reuse bootstrap’s `~/.config/tvoyamoika/release-gnupg` when `GNUPGHOME` is unset. Preserve explicit overrides, fully trusted signatures, and a single trust store per verification. Require both a successful curl exit and a fresh healthy body for each local or public HTTPS probe attempt.
- `./dev.sh up` and `./dev.sh watch` use the isolated `tvoyamoika-dev` project and `.env.dev`. The default dev port is `8087`. Standalone Compose uses `tvoyamoika-local` on port `8086` by default. See the README for existing standalone volume compatibility and explicit production commands.

## Local verification

- Use the pnpm version pinned in `package.json` and install with `pnpm install --frozen-lockfile`. Run `pnpm build` to compile the admin. Docker builds the admin with pnpm and copies only production dependencies into the runtime image.
- Run `pnpm test:coverage` for the Node regression suite. The gate in `test/run.js` enforces coverage thresholds for JavaScript under `server/`, `shared/`, and `admin/src/`, excluding the browser entry `admin/src/main.js`. Every file in scope must appear in the report.
- Install Chromium using the [README test instructions](README.md#run-the-tests) before running `pnpm test:e2e` for the first time. Each test starts its own loopback server and in-memory SQLite database. This suite exercises the compiled admin entry and the public site with JavaScript disabled.
- Use `./dev.sh up` to start or reload the isolated dev stack. `/healthz` checks the catalog database and the administrator's compiled assets. See the README for host development, admin setup, and verified backup commands.
