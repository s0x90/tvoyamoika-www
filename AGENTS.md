# Твоя Мойка repository guidance

## Architecture

- Express serves the Russian-language public site from EJS templates. Navigation, wash programs, locations, and FAQ work without JavaScript. Vue and Vuetify Material Design 3 are confined to `/admin`.
- `shared/brand.js` owns the palette and identity shared with the public site and admin. `shared/catalog.js` owns the editable catalog fields and ordering limit.
- SQLite stores locations and wash programs in the persistent Compose `content` volume. The public catalog reads published rows only. Starter programs describe common wash modes. Publish real addresses, hours, and tariffs only when supplied by the operator.
- The admin uses an in-process session and sign-in limits. Trust forwarded client addresses only from explicitly configured proxy IPs or CIDRs. Keep revision checks on edits, and preserve the per-draft idempotency key across interrupted create requests. Apply schema changes through versioned migrations in `server/content.js`.

## Hero media

- The opening is a responsive static picture. Mount future decorative motion inside `[data-hero-media]` within `[data-hero-stage]`. Keep the heading and location link in HTML. Match frame zero to the poster and retain a complete still layout for reduced motion and failed initialization.

## Local verification

- Use the pnpm version pinned in `package.json` and install with `pnpm install --frozen-lockfile`. Run `pnpm build` to compile the admin, `pnpm test:coverage` for the Node regression suite, and `pnpm test:e2e` for the Chromium suite. The tests use temporary SQLite databases and loopback HTTP servers.
- Use `docker compose up --build --wait` for the local stack. `/healthz` checks the catalog database and the administrator's compiled assets. The default Compose port is `8086` on loopback. See the README for host development, admin setup, and verified backup commands.
