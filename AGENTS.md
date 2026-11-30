# Твоя Мойка repository guidance

## Architecture

- Express serves the Russian-language public site from EJS templates. Navigation, wash programs, locations, and FAQ work without JavaScript. Vue and Vuetify Material Design 3 are confined to `/admin`.
- `shared/brand.js` owns the palette and identity shared with the public site and admin. `shared/catalog.js` owns the editable catalog fields and ordering limit.
- SQLite stores locations and wash programs in the persistent Compose `content` volume. The public catalog reads published rows only. Starter programs describe common wash modes. Publish real addresses, hours, and tariffs only when supplied by the operator.
- The admin uses an in-process session and sign-in limits. Trust forwarded client addresses only from explicitly configured proxy IPs or CIDRs. Keep revision checks on edits, and preserve the per-draft idempotency key across interrupted create requests. Apply schema changes through versioned migrations in `server/content.js`.

## Hero media

- The opening is a responsive static picture. Mount future decorative motion inside `[data-hero-media]` within `[data-hero-stage]`. Keep the heading and location link in HTML. Match frame zero to the poster and retain a complete still layout for reduced motion and failed initialization.

## Repository tools

- The Codex marketplace in `.agents/plugins/marketplace.json` loads the `build-web-apps` plugin from `plugins/build-web-apps`. Both directories are excluded from the Docker build context.

## Local verification

- Use the pnpm version pinned in `package.json` and install with `pnpm install --frozen-lockfile`. Run `pnpm build` to compile the admin. Docker builds the admin with pnpm and copies only production dependencies into the runtime image.
- Run `pnpm test:coverage` for the Node regression suite. The gate in `test/run.js` enforces coverage thresholds for JavaScript under `server/`, `shared/`, and `admin/src/`, excluding the browser entry `admin/src/main.js`. Every file in scope must appear in the report.
- Install Chromium using the [README test instructions](README.md#run-the-tests) before running `pnpm test:e2e` for the first time. Each test starts its own loopback server and in-memory SQLite database. This suite exercises the compiled admin entry and the public site with JavaScript disabled. GitHub Actions runs both suites on pull requests and pushes to `master`.
- Use `docker compose up --build --wait` for the local stack. `/healthz` checks the catalog database and the administrator's compiled assets. The default Compose port is `8086` on loopback. See the README for host development, admin setup, and verified backup commands.
