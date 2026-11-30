# Твоя Мойка website implementation plan

## Reference review

- From `moika-terminal-www`, use the project, design, reusable website, animation, legal, and local development guides to shape the delivery. Keep public navigation and core content in server-rendered HTML, isolate the hero media, and verify the static experience before introducing motion.
- From `lk/FE/src/main.ts` and `lk/FE/src/brand.ts`, carry over the «Твоя Мойка» brand, orange `#ff650b`, accessible action orange `#b43e00`, charcoal `#222b35`, and neutral surface palette. Use Vuetify's Material Design 3 blueprint for the admin.
- Adapt the main action to self-service drivers. «Найти мойку» leads to published locations. The known customer account is `https://lk.tvoyamoika.ru`.

## 1. Design

Build a Russian-language public page with a photographic, charcoal-and-orange opening, wash programs, a three-step guide, a location directory, and a concise FAQ. Use one responsive composition with native links and FAQ disclosures. Use the existing brand mark. The public program guide can explain typical programs independently of live tariffs. Keep unprovided addresses, hours, and tariffs out of public content until the operator enters them.

## 2. Implement the public site and admin

- Use Express and EJS for server-rendered public pages, Vue with Vuetify Material Design 3 for the admin, and one shared palette module.
- Add an authenticated admin at `/admin` for creating, editing, ordering, and publishing locations and wash programs. Use SQLite on a persistent volume. Keep drafts private. Display the tariff as entered by the operator.
- Give the public location directory a useful empty state and the admin clear form validation. Use route links derived from published addresses and carry through the customer-account link.
- Keep booking, card payments, analytics, embedded maps, and visitor contact collection outside this release.

## 3. Prepare the hero for future motion

Give the opening a stable media wrapper with a responsive still and a named stage for progressive enhancement. Preserve the headline and action as HTML. Document how the future player can align frame zero with the poster, add motion geometry only when ready, and retain the static treatment for reduced motion or loading failure. Ship the opening as a still with ordinary page scrolling.

## 4. Package and verify locally

- Build the admin assets in a Docker build stage. Run the website and SQLite volume with Docker Compose, a loopback port, and an HTTP readiness check.
- Document how to configure the administrator, open each page, and persist and back up content. Exclude local configuration and secrets from version control and the build context.
- Build the project and validate the running stack. Check public navigation, FAQ, mobile widths, admin sign-in and editing, draft visibility, publishing, and persistence. Confirm that the static hero and the main action work when JavaScript is disabled.

## Local verification

- The local Docker Compose service reported healthy and `/healthz` returned HTTP 200.
- Playwright checked the desktop opening at the concept's native 1487 × 1058 viewport and the public layout at nine widths from 320 to 1024 px. The navigation, location shortcut, and FAQ worked with JavaScript disabled.
- Compared the visual references with the rendered brand palette, hero copy and image crop, first-section preview, program rows and icons, three-step layout, directory and FAQ, and Material admin. The tablet header breakpoint and the photo fades were adjusted during review. The rendered hero uses the complete generated vehicle and keeps the reference's left-aligned copy. The compact admin omits sample addresses and shows the real publication status and ordering.
- On an isolated database, sign-in, draft creation, public publishing, map links, tariff edits, validation, edit conflicts, sign-out, and persistence across a restart passed. The running Compose site has the starter program descriptions and awaits verified locations and tariffs.
