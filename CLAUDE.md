# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What This Is

Build-time aggregator that downloads pre-built static doc sites from GitHub Release artifacts, wraps them in a persistent branded masthead, and produces a single static deployment. Served by nginx in Docker. Can also run as a web-fragment inside an Angular SSR gateway.

## Commands

```bash
# Install
npm install                          # Node >= 24 required

# Build (needs GITHUB_TOKEN or gh CLI auth)
npm run build                        # fetch artifacts from GitHub + build
npm run build:local                  # build from local repos (no GitHub fetch)
npm run build:headless               # headless mode for web-fragment embedding
npm run build:local:headless         # local + headless

# Dev server
npm run dev                          # Astro dev (needs artifacts in apps/ already)
npm run dev:fetch                    # fetch artifacts then start dev

# Preview
npm run preview                      # serve the built dist/ (astro preview, :4321)

# Test (Playwright E2E — self-contained; auto-starts its own servers)
npm test                             # embedded web-fragment harness
npx playwright test --config=playwright.config.ci.js   # standalone fragment server
npm run test:container               # real nginx + MCP images (needs Docker)
npm run test:ui                      # Playwright UI
npm run test:headed                  # visible browser
npm run test:debug                   # debug mode

# Docker
docker build -t knowledge-base .
docker run -p 8080:8080 knowledge-base
docker build -f mcp-server/Dockerfile -t knowledge-base-mcp .   # MCP image, same dist/

# MCP server (Python, mcp-server/; needs uv) — run from mcp-server/
uv sync --all-extras                                   # runtime + indexer + dev tools
uv run kb-mcp index --dist ../dist --out index.sqlite  # index a build's dist/
KB_MCP_INDEX=index.sqlite uv run kb-mcp serve          # http://127.0.0.1:8081/mcp
uv run ruff format --check . && uv run ruff check . && uv run mypy && uv run lint-imports && uv run pytest
```

## Build Pipeline

```
apps.json (registry)
  → [1] Fetch Release artifacts OR build local repos → apps/{slug}/
  → [1b] Hoist inline <script> bodies → apps/{slug}/_kb-inline/*.js
         (keeps script-src 'self' viable for already-published bundles)
  → [2] Copy non-HTML assets → public/{slug}/ (Astro serves as static)
  → [3] astro build: [...path].astro enumerates all HTML via getStaticPaths
         → transformSubAppHtml() rewrites URLs + splits the document,
           which Base.astro then re-hosts (masthead + head/body)
  → [3b] Page manifest → dist/_kb/pages.json (every published page + its app)
  → dist/
```

Orchestrator: `scripts/build-vite.js`. Flags: `--local`, `--headless`.

## Build Config

**astro.config.mjs** is the only build config — base `/knowledge-base`, used by `astro build`/`astro dev`. There is no non-Astro build path. It sets `vite.build.assetsInlineLimit: 0`: Astro would otherwise inline a small component `<script>` into the page, and the deployment serves `script-src 'self'`. It also sets `build.inlineStylesheets: 'always'`: no page links a stylesheet of its own from `<head>` (see *CSS isolation* below).

`src/utils/config.js` holds what both the config and the pages need: `PATH_PREFIX`/`BASE_PATH` and `isHeadlessBuild()`. Import them; do not re-spell either one inline.

## Architecture

### Core Data Flow

`apps.json` (a source per entry) → `scripts/build-vite.js` stages each artifact (downloading via `scripts/fetch-apps.js` for a `repo`) → reads its `kb-docs.json` → copies one directory per declared app into `apps/{slug}/` → Astro's `src/pages/[...path].astro` catchall uses `getStaticPaths()` from `src/utils/apps.js` to enumerate every HTML file → `src/utils/transform.js` rewrites URLs and splits the document → `Base.astro` re-hosts the parts → static output in `dist/`.

### Key Source Files

- `src/pages/[...path].astro` — Catchall route, renders every sub-app page through `Base.astro`
- `src/pages/index.astro` — Landing catalog page
- `src/utils/apps.js` — `getAppPages()` enumerates sub-app HTML (manifest-driven or filesystem crawl)
- `src/utils/transform.js` — `transformSubAppHtml()`: URL rewriting, document splitting (head/body/title/body-class), headless transforms
- `src/layouts/Base.astro` — The one document shell: head (opening with the cascade layer order), `<ClientRouter />`, and a body that opens with the knowledge base CSS inlined (`?inline` import; carries the self-hosted Inter faces) followed by the shadow-DOM compat styles
- `src/utils/css-layers.js` — The cascade-layer contract: `LAYER_ORDER` and `layerSubAppCss()`, which wraps a sub-app stylesheet in the `kb-app` layer. Used by the layout, the build and `transform.js`
- `src/components/Masthead.astro` — Persistent Knowledge base header + the navigation (all pages, both modes), scoped to the app being viewed: a "Knowledge base" brand link to the catalog, the current app, then that app's tabs, defined only by the manifest's `navigation` (a `pages` route or crawled file is never a tab): each has a mandatory `description`, optional `icon`/`badge`; eight show (description is the tab's hover hint), the rest sit in a "More" `<details>` dropdown; the active tab is the longest route holding the current page. The catalog is the only way between apps, so the bar does not grow with the registry. From 1024px a bar of tabs; below it Library, current app and one native `<select>` of the tabs (the Navigation guidelines: no hamburger). `src/scripts/masthead-nav.js` makes the select navigate (by clicking the matching tab link), remembers the last tab per app in `localStorage` and points the catalog cards at it, and adds Escape/outside-click/edge-flip to the More dropdown — and, embedded, learns the real window from `event.view`, because reframed reports its iframe's document as the masthead's `ownerDocument` and root node. Its `<script>` sits inside the masthead: Astro renders a component script in place, and the masthead's next sibling must be the sub-app content
- `src/utils/navigation.js` — The masthead's model, built once per resolved registry (`navigationFor`), never passed through `getStaticPaths` props. `pageRelDir()`/`routeHref()` are shared with `apps.js`, so a menu link cannot point where no route was built
- `src/components/AppCard.astro`, `src/components/AppIcon.astro` — Catalog card and its icon
- `src/templates/shadow-compat.js` — Shadow-DOM design-token styles, injected into the body by the layout
- `src/scripts/embedded-transitions.js` — Loaded by the layout; inert standalone. Inside a web fragment it runs Astro's view transition on the host document (the iframe's is never painted) and replaces Astro's swap with one that targets reframed's `wf-html`/`wf-head`/`wf-body`, because the default swap nests a new `wf-html` per navigation and leaks every stylesheet. Its head diff never moves a reused node: on a pierced page a `<link>` already moved once by reframed's portal falls out of the applied stylesheets when moved again. It also imports the fetched head and body into the host document before swapping them in: reframed routes a script into its iframe only through host-realm DOM methods, and the router's page is parsed in the iframe, so Astro's `script.replaceWith()` re-run would otherwise execute every swapped-in sub-app script in the host window
- `src/utils/config.js` — `PATH_PREFIX`/`BASE_PATH`, `isHeadlessBuild()` and `REGISTRY_FILE` — the build-wide constants
- `src/utils/registry.js` — Registry validation, manifest reading/validation, expansion map. Shared by the build and by Astro so both resolve the same registry
- `scripts/build-vite.js` — Build orchestrator (4 steps: prepare, hoist, copy assets, astro build)
- `scripts/page-manifest.js` — Build step 3b: writes `dist/_kb/pages.json` (shape: `scripts/page-manifest.schema.json`), the pages Astro published with their app's name, description, tags, kind and source version. It and the HTML under `dist/` are the whole interface for consumers that do not run Node (the MCP indexer); they never read the registry. `.dockerignore` keeps `dist/_kb` out of the nginx image
- `mcp-server/` — the MCP server: a self-contained Python project (uv, `src/kb_mcp`, pytest) on the official MCP SDK. It shares no code with the site; it reads `dist/_kb/pages.json` and the HTML under `dist/`. `kb-mcp index` builds a SQLite FTS5 index, `kb-mcp serve` serves it over stateless Streamable HTTP. Layering (ports and adapters, the indexer never imported at run time) is enforced by import-linter. Shipped as a second image (`mcp-server/Dockerfile`, build context the repo root, index built in) that runs beside the site image in one task; nginx proxies `/knowledge-base/mcp` to it on `127.0.0.1:8081` (`contract/DEPLOYMENT.md`). See `docs/mcp.md`, `docs/mcp-development.md` and `docs/adr/0001-mcp-server.md`
- `scripts/fetch-apps.js` — GitHub Release artifact downloader. Only *obtains* an artifact; installing it is one shared path in `build-vite.js`
- `scripts/artifacts.js` — Safe tarball extraction + tree copy, shared by both fetch paths. Validates archive members (no traversal, no absolute paths, no symlinks) before anything is written, and replaces the old `cp -r`/`tar` shell-outs so the build runs on Windows
- `scripts/check-artifact.js` — Runs the publish action's contract checker (`actions/lib/check.js`) on every installed artifact, before hoisting; logs findings grouped by rule, and fails a strict build on an error. `check.js` resolves its parsers from `actions/node_modules` or the root; the two may pin different versions, and `tests/artifact-checks.spec.js` runs the checker self-test against whichever the build resolves
- `scripts/hoist-inline-scripts.js` — Moves inline `<script>` bodies in sub-app HTML into files before the Astro build, so the deployment can serve `script-src 'self'`. Needed because bundles published before the action stopped emitting an inline mermaid bootstrap still contain one. A sub-app's dark-mode bootstrap is deleted here rather than hoisted — light only, and hoisting would put it beyond the reach of `transform.js`
- `actions/check-docs/` — Reusable GitHub Action for docs repo pull requests: runs `checkWorkspace()` from `actions/lib/check.js` on the built headless output, one annotation per rule, every finding in the job summary; errors fail it (warnings too with `strict: true`). Never packs or uploads
- `actions/publish-single-page-docs/` — Reusable GitHub Action that turns a repo's markdown into a single-page bundle
- `skills/kb-docs-add/` — Agent skill (Claude Code, GitHub Copilot, `npx skills add`) that walks an agent through onboarding a docs repo (classify, write only the contract-required files, verify, troubleshoot) and through auditing one already onboarded (`references/audit.md`: run `actions/lib/check-cli.js` from a scratch clone, fix findings by rule ID at the source, report what the checker cannot see). Guidance only — no scripts; `examples/` are the contract's own code blocks and `tests/skill.spec.js` fails if they drift. Eval fixtures live in `tests/fixtures/kb-docs-add/`

### Onboarding Types

A registry entry names a **source** (`repo` + optional `version`, `prebuilt`, or `localPath`) and nothing else — no slug, name, description, icon or tags. Those come from the artifact's `kb-docs.json`, and the build rejects an entry that carries them. The one exception is an `iframe` entry, which has no artifact to read them from.

The registry file is `apps.json` by default; `KB_REGISTRY` points the build at another one, which is how a deployment repo owns its own list.

- **default (packaged)** — a repo publishes a headless static site as `kb-docs.tar.gz` carrying a `kb-docs.json` manifest. Every HTML file becomes a route unless the manifest lists `pages`.
- **`type: "iframe"`** — no artifact; a single route renders a full-viewport `<iframe>` for an external URL. Explicit stopgap (issue #10).
- **markdown bundles** — an artifact published by `actions/publish-single-page-docs` from plain markdown, holding one doc per app. Structurally identical to a packaged site: same asset name, same manifest, same install path. Rendering differs only where the artifact does — an app whose directory holds exactly one HTML file and declares no `pages` is rendered in a centred `main.kb-single-page` reading column with no sidebar. See issue #35 and `contract/SINGLE_PAGE.md`.

### Two Modes

Both modes render the same document: the masthead (`Masthead.astro`) — branding plus navigation to the Library and, inside an app, that app's `navigation` tabs — on every page, and nothing else chrome-like. There is no fixed top bar; the masthead is the navigation.

**Non-headless** (standalone): Plain knowledge base pages. Navigation is Astro's `<ClientRouter />` (view transitions).

**Headless** (web-fragment): Marks `data-kb-headless="true"` on `<html>`, for embedding in a web-fragments gateway. That attribute is the only difference in the output — the shadow-DOM compat styles are emitted in both modes.

Resolution order: a per-app `"headless"` in `apps.json` wins; otherwise `isHeadlessBuild()`.

### CSS Isolation

Inside a web fragment the `<head>` is reframed's, and reframed has lost, relocated and duplicated head `<link>`/`<style>` nodes across ClientRouter swaps (web-fragments #297). The symptom was a catalog rendered under a docs theme after Library → app → Library, and a masthead wearing two themes on the next app. Two defences, both in `src/utils/css-layers.js`'s terms:

- **The knowledge base stylesheet is inlined into every `<body>`**, never linked from `<head>`: it is present exactly when its page is. `scripts/build-vite.js` publishes the same bytes as `dist/style.css` for anything outside the repo that still fetches that URL.
- **Every sub-app stylesheet is wrapped in the `kb-app` cascade layer** — CSS files by `copyAssets()` in the build, inline `<style>` blocks by `transform.js` — and the knowledge base's own regions (`.kb-shell`: the masthead and the catalog) sit behind a fence in the `kb-reset` layer (`all: revert` plus the Preflight defaults they rely on). Layer order is `theme, base, kb-app, kb-reset, components, utilities`: a leaked docs-theme rule cannot beat a knowledge base rule or a Tailwind utility, cannot fill a gap the knowledge base left unstyled, and Tailwind's Preflight stays below the app's own CSS so headings keep their theme sizes. The order statement is emitted by the layout's head, at the top of every rewritten sub-app stylesheet and in `knowledge-base.css`, so it holds whichever the browser parses first.

Known limit: a `!important` declaration in a sub-app stylesheet outranks the fence (importance inverts layer order).

### Light Only

The knowledge base has no dark mode: no theme toggle, no persisted theme, no `dark` class, no dark palette. A sub-app's own theme bootstrap is removed twice over — `hoist-inline-scripts.js` deletes it while it is still inline, and `transformSubAppHtml()` strips any that reaches Astro, along with a `dark` body class — so an embedding host's theme cannot bleed into the fragment. `transformSubAppHtml()` also strips every inline `on*` handler: inert under the CSP anyway, and under `astro dev` a sub-app theme toggle's `onclick` would re-add `dark`.

### URL Rewriting

`transform.js` parses the document with **parse5** and rewrites every URL-bearing attribute to an absolute `/{prefix}/{slug}/…` path: `href`/`src`/`action`/`formaction`/`poster`, `object[data]`, `srcset`/`imagesrcset`, `url()` in inline `style=` and `<style>` blocks, and URL-bearing `<meta>` content. `<base>` tags are removed. Because it walks a parsed tree, markup quoted inside prose or comments is left alone.

Fragment-only links are rewritten to their published page route; on click, middle-click or context menu `embedded-transitions.js` preserves the current path and query string. In a web fragment it also scrolls the target in the shadow tree, where native anchor scrolling is unreliable.

`url()` and `@import` inside a sub-app's **copied CSS files** are a separate rewrite, in `copyAssets()` (`scripts/build-vite.js`, via `rewriteCssUrls()`): root-relative ones target the same absolute path, relative ones are resolved against the stylesheet's own URL and made absolute too. That is not cosmetic — a pierced fragment's linked sheets are copied by reframed into constructed stylesheets, which resolve URLs against the host document, so a relative `url()` 404s there. `embedded-transitions.js` drops those copies at the first swap (reframed never does on the `moveBefore()` path, so the first app's CSS would otherwise follow the visitor everywhere).

## Contract for Doc Apps

Apps registered in `apps.json` must comply with:
- `contract/ARTIFACT.md` — Normative: the `kb-docs.tar.gz` layout, the `kb-docs.json` manifest, archive and size rules
- `contract/kb-docs.schema.json` — JSON Schema for `kb-docs.json`
- `contract/DEPLOYMENT.md` — What a private deployment repo owns, and the reusable workflow it calls
- `contract/HEADLESS_RULES.md` — Structural requirements (headless HTML, relative paths, `data-kb-headless` attribute)
- `contract/RULES.md` — Every checked rule by ID (`KB-<area>-<nnn>`), severity and fix. `actions/lib/rules.js` is the machine side; `actions/lib/check.selftest.js` fails if the two differ. The checker is `actions/lib/check.js` (run by `publish-docs`, or standalone via `actions/lib/check-cli.js`). New rules start as `warning`; promoting one to `error` is a major-version change of the actions
- `contract/STYLE_GUIDE.md` — Design tokens and typography (light only — the knowledge base has no dark mode)
- `contract/SINGLE_PAGE.md` — The copy-paste onboarding workflow for single-page docs

## Testing

Self-contained Playwright E2E — `npm test` auto-starts everything (no external gateway):

1. **:3000 fragment** — `scripts/setup-test-apps.mjs` writes a hermetic `apps.json` that
   registers the vendored `tests/fixtures/docs-example.kb-docs.tar.gz` (three apps)
   (slugs `user-guide` crawled, `guide-mirror` + `handbook` with `pages` manifests — one
   section and two — for cross-app nav and the app-scoped masthead), an iframe entry pinned
   `"headless": false`, and the generated single-page bundle fixture — with the real
   mermaid bundle, copied from the root `mermaid` devDependency and gitignored. `build:headless` builds it;
   `tests/fragment-server.mjs` serves `dist/` mirroring the production **nginx** rewrites
   (`/__wf/knowledge-base/*` → `/knowledge-base/*`). NB: `astro preview` is NOT used — its
   Vite `configurePreviewServer` rewrite hook does not run for static output, so the
   knowledge base CSS 404s; the nginx-mirror server is the faithful fragment endpoint.
2. **:4201 host** — `tests/host/server.mjs`, a minimal Express "wrapping web-fragment
   application" (`FragmentGateway` + `getNodeMiddleware`) that proxies/embeds the :3000
   fragment on a single origin via `<web-fragment fragment-id="knowledge-base">`.
3. **:4202 pierced host** — the same server with `KB_PIERCING=true`: server-side piercing
   on, as a production Angular SSR gateway runs. The first page then arrives as SSR markup
   that reframed adopts and portals — a different starting tree for the ClientRouter, and
   the only place the sub-app CSS ever got lost on navigation (a reused head `<link>` moved a
   second time drops out of the applied stylesheets; see `embedded-transitions.js`).

Every embedded test runs twice, as Playwright projects `chromium` (:4201) and
`chromium-pierced` (:4202). Suites (`tests/`), all four commands listed in `AGENTS.md`:
- `build-integrity.spec.js` — `dist/` output: both apps enumerated, absolute URL rewriting,
  headless markup and the per-app `"headless"` override, the knowledge base stylesheet
  inlined into every body (no page links one from its head) plus its stable `dist/style.css`
  alias, the layer order opening every head and every sub-app stylesheet wrapped in `kb-app`,
  no inline script anywhere, and single-page bundle expansion
  (`tests/fixtures/single-page-bundle/` → two apps).
- `transform.spec.js` — unit tests for `transformSubAppHtml()` and `layerSubAppCss()`: the
  malformed and hostile documents no fixture app happens to ship.
- `navigation.spec.js` — unit tests for `buildNavigation()`: registry order, `order`/`section`
  grouping, an entry point the manifest omits, iframe entries. `build-integrity.spec.js`
  asserts the rendered menu (only the current app's entries, manifest titles, `aria-current`, every link built);
  `standalone.spec.js` the responsive switch at 320–1920px with no overflow and keyboard use;
  `web-fragment.spec.js` the dropdown and sheet inside the fragment, across a swap.
- `css-isolation.spec.js` — Library → app → Library → app in both embeddings leaves the
  catalog and masthead computed styles identical to first load; a leak injected on purpose
  (the fixture stylesheets plus a hostile layered one appended to the fragment head) applies
  outside the `.kb-shell` fence and changes nothing inside it; a docs page keeps its heading
  sizes (Preflight below the app CSS).
- `web-fragment.spec.js` — shadow-DOM isolation (reframed `wf-html`/`wf-body`; host chrome must
  not leak in), routing + smooth no-reload SPA transitions, cross-app navigation, asset
  loading (no host-origin 404s), and the documented history limitation (fragment routing is
  internal to the reframed `wf:<id>` iframe and is not mirrored to top-window history).
  Mermaid: the fixture flowchart renders to SVG on a hard load, after router navigation into
  the doc and after leaving and coming back, and the bundle runs in the fragment's iframe,
  never on the host window.
- `host-router.spec.js` — the ClientRouter next to the HOST's router. The shell loads
  `tests/host/host-router.js`, an Angular Router stand-in (owns the address bar with its own
  history state and trailing-slash stripping, re-routes on `popstate`, reuses the outlet when
  the route config is unchanged). Covers both embeddings — **unbound** (`src` set: private
  history, host URL untouched, no back/forward) and **bound** (no `src`: fragment pages in the
  address bar, deep links, browser back/forward, outlet reused via a `/knowledge-base/**`
  route; a narrow route tears the fragment down) — and what "smooth" means: no host reload,
  the reframed iframe survives, one `astro:after-swap` and one host-document view transition
  per hop, one `wf-html`, no duplicated stylesheet across a → b → c → a.
- `artifact-checks.spec.js` — the build-side checker: the checker self-test passes with the parsers the build resolves (behaviour, not a version match with `actions/`), findings are grouped by rule, a strict build refuses an error finding.
- `artifact-safety.spec.js` — tarball extraction guards (traversal, absolute paths, symlinks).
- `nginx-config.spec.js` — static assertions on `nginx.conf`/`nginx.headers.conf`/
  `nginx.security-headers.conf`, including that the CSP the Express mirror serves is
  byte-identical to nginx's, and the MCP location (exact match, loopback upstream with its own
  Host, security headers without CORS, rate and body limits, its preflight not short-circuited).
  The site's static locations include `nginx.headers.conf` (CORS + the security file); the MCP
  location includes only the security file, because the MCP server answers CORS itself.
- `build-image-workflow.spec.js` — runs `build-image.yml`'s build-and-push script under bash with a
  stub `docker`: a failed build fails the step, and both images are built before either is pushed,
  so a failed MCP build or a refused MCP push leaves the site's tags where they were.
- `private-registry.spec.js` — both lockfiles name no registry (no `resolved` URL, an
  integrity hash on every package; the committed `.npmrc` sets
  `omit-lockfile-registry-resolved`), the `npm-registry`/`npm-token`/`node-mirror` inputs
  exist on both actions and `build-image.yml`, and `actions/lib/npm-registry.sh` appends to
  the project `.npmrc` without ever putting the token on disk. The MCP image's `python-index`
  reaches `docker build` as a BuildKit secret and installs hash-pinned requirements.
- `skill.spec.js` — `skills/kb-docs-add/`: frontmatter satisfies the Agent Skills spec
  (name ↔ directory, portable fields only), no scripts shipped, every referenced file exists,
  `examples/` are byte-identical to the contract's code blocks, and the docs carry the install
  command.
- `standalone.spec.js` — the `:3000` fragment server directly (`playwright.config.ci.js`).
- `container.spec.js` — the real images (`playwright.config.docker.js`, needs Docker): the MCP
  container owns the network namespace and the port, nginx joins it once the MCP container is
  healthy — a task's shape. MCP through nginx: initialize, search links on the public origin,
  the browser page, CORS from the server alone, Origin refusal, 413, 429 — and the same calls
  through the reference web-fragments host (`tests/host/server.mjs` on :8098), which proxies
  `/knowledge-base/mcp` itself, ahead of the gateway: the gateway's Node middleware cannot forward
  a request body.
- `support/fragment.js` — shadow-DOM traversal + reframed-body wait/query helpers.

Two build-pipeline pieces support this: `apps.json` entries may carry a `prebuilt` path
(tarball or unpacked directory) consumed by `scripts/build-vite.js` (`stageEntry`) for hermetic
offline builds; and the build writes the knowledge base stylesheet — taken from the landing
page's inline `<style data-kb-stylesheet>` block — to a stable `dist/style.css` alias. Pages
themselves carry the CSS inline, so nothing depends on that filename.

An entry may also carry `"optional": true`: the build then skips it with a warning when its
`prebuilt`/`localPath` artifact is missing, instead of failing. That is how the sibling
`knowledge-base-example-single-page` repo (a mock docs repo whose `kb-docs.tar.gz` comes from
the real action — `npm run build:local && npm run preview` to view it) can stay registered
in the committed `apps.json` without breaking CI, which only has this repo.

## Environment Variables

- `GITHUB_TOKEN` — GitHub API auth for fetching Release artifacts
- `KB_REGISTRY` — registry file to build from. Relative to the project root, or absolute (a deployment repo's registry is checked out beside this one). Default `apps.json`. Read through `REGISTRY_FILE` in `src/utils/config.js`, never inline.
- `KB_STRICT` — `true` rejects `prebuilt`/`localPath`/`optional` entries, an empty registry, any entry that yields no apps, and any artifact with an `error` finding from the contract checker (`scripts/check-artifact.js`; every build logs the findings, grouped by rule, strict or not). Production builds only; this repo's own registry is a fixture and fails it by design.
- `KB_TELEMETRY` — `true` includes telemetry. Unset, empty or `false` compiles it out: the `kb-telemetry` alias resolves to the dependency-free `src/scripts/telemetry-off.js` instead of `telemetry-boot.js`, so no UI Watchtower code, shell adapter or telemetry metadata is emitted. Any other non-empty value fails the build. Read it through `isTelemetryBuild()` in `src/utils/telemetry-config.js`; KB scripts import `telemetry` from `kb-telemetry`, never from the boot module. A script that only measures (`src/scripts/*-telemetry.js`) is imported from `telemetry-boot.js`, not from `Base.astro`, so a build without telemetry carries none of it. This is a distribution switch; inside a telemetry build the sidecar's `enabled` controls forwarding and optional `customEnabled` (default false) controls scenarios, BI and logging (`src/scripts/telemetry.js`), independently of shell readiness and RUM. Scenario, step, business-event and logger names are declared in `src/telemetry.schema.ts` (the UI Watchtower registries) before they are used. A `.js` file that calls the engine starts with `// @ts-check` (as `src/scripts/app-card-telemetry.js` does), or `astro check` cannot reject an undeclared name.
- `KB_HEADLESS` — `true` produces web-fragment output; **anything else, including unset, means standalone**. `scripts/build-vite.js` always exports an explicit value, so the default only applies when `astro build`/`astro dev` runs directly. Read it through `isHeadlessBuild()`, never inline. A per-app `"headless"` in `apps.json` overrides it in either direction.
- `AWS_REGION`, `ECR_REPOSITORY`, `ECS_CLUSTER`, `ECS_SERVICE` — deployment config
- `KB_EXAMPLE_ARTIFACT` — overrides the packaged artifact `scripts/setup-test-apps.mjs` registers
- `KB_CONTAINER_PORT`, `KB_SKIP_BUILD`, `KB_IMAGE`, `KB_MCP_IMAGE` — container-suite harness (`tests/container/serve.mjs`); CI sets `KB_SKIP_BUILD` because its image job already built both images
- `KB_MCP_*` — the MCP server's settings (`mcp-server/src/kb_mcp/config.py`); the deployable ones are listed in `contract/DEPLOYMENT.md`

The URL prefix is **not** an environment variable: it is the `PATH_PREFIX` constant in `src/utils/config.js`. `nginx.conf`, `tests/fragment-server.mjs` and the gateway's route patterns hard-code the same string, so changing it means changing all of them together.
