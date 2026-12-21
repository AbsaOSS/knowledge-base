# knowledge-base

> A unified documentation portal — wraps independently-maintained doc apps into a
> single deployable with a persistent branded masthead, and can be embedded as a
> web fragment inside a host app.

---

## What it is

`knowledge-base` is a **build-time aggregator** for static documentation sites. At
build time it:

1. Obtains each registered app's built output (`dist/`) — from a **GitHub Release
   artifact** (`kb-docs.tar.gz`), a **local repo**, or a **prebuilt** tarball/dir.
2. Rewrites every page's URLs to absolute `/knowledge-base/{slug}/…` paths and
   re-hosts each document under a persistent **masthead** (branding + navigation to
   the Library and, inside an app, every page its `kb-docs.json` lists, collapsing
   to a Menu button below tablet width), the same in both modes.
3. Generates a **catalog landing page** listing all registered apps.
4. Produces a single `dist/` served by **nginx** in Docker, or embedded into a
   host app as a **web fragment**.

Each app keeps its own sidebar, routing, and internal navigation.

The output makes **no third-party requests at runtime**: the Inter typeface is
self-hosted and mermaid is vendored into each artifact, so the deployment works
unchanged behind restricted egress and sends no reader's IP to a CDN.

---

## Architecture

```
Browser ──► host origin ──► /knowledge-base/                 (landing catalog)
                            /knowledge-base/{slug}/…          (each doc app)
                            /__wf/knowledge-base/…            (fragment assets)
                                  │
                                  ▼
                    nginx (Docker)  ─or─  web-fragments gateway (embedded)
                                  │
                                  ▼
                              dist/  (static)
```

When **embedded**, a host app's [web-fragments](https://web-fragments.dev)
gateway proxies the `/knowledge-base/*` routes onto the host's single origin and
reframes the markup into a shadow root — no full page reload between pages.

### Optional UI Watchtower forwarding

Telemetry is excluded from builds by default. With `KB_TELEMETRY=true` the
build includes UI Watchtower (`@absaoss-cps/ui-watchtower`), connects to a host
shell's Watchtower receiver and reports readiness to the shell. It counts
Library card clicks (`kb-app-card-clicked`) and times each page opened inside
it (`kb-page-open`), including direct landings. Scenario metadata identifies the
canonical app-relative `page`, `app`, and `navigationType` (`initial`, `app-entry`,
`in-app`, or `library`). Initial timing is KB bootstrap-to-ready; subsequent
timing is navigation-to-ready. RUM page views and end-to-end initial access timing
remain the shell's.
The deployment supplies which shell that is and the telemetry identity; see
[deployment configuration](contract/DEPLOYMENT.md#optional-telemetry).
The sidecar's optional `customEnabled` flag defaults to `false`; set it to
`true` to enable KB scenarios, BI events and logging. The existing `enabled`
flag controls forwarding and takes precedence. Shell RUM is independent.

Knowledge Base scripts can use the same engine for additional instrumentation:

```js
import { telemetry } from 'kb-telemetry';

const scenario = telemetry.scenarios.start({ name: 'kb-example-operation' });
scenario.step('work');
scenario.complete();
telemetry.bi.track('kb-example-event', { count: 1 });
telemetry.logging.getLogger('kb-example').warn('Example warning');
```

Import it from `kb-telemetry`, never from a file directly: without
`KB_TELEMETRY=true` that name resolves to a dependency-free stub with the same
API, so the call works and nothing is recorded. The API is likewise inert
outside a host shell. Declare each name in `src/telemetry.schema.ts` first,
use low-cardinality names, keep page content out of telemetry, and never
dispose the shared engine.

---

## Quick start

Prerequisites: **Node.js ≥ 24**. For the GitHub-fetch build, `gh` CLI
authenticated (or `GITHUB_TOKEN` set).

```bash
npm install

# Hermetic build from the vendored docs-example fixture (no network/token):
npm run build:headless

# E2E tests (Playwright — auto-starts its own servers):
npm test
```

### Build modes

| Command | Source of apps |
|---|---|
| `npm run build` | Fetch GitHub Release artifacts (needs `GITHUB_TOKEN`/`gh`) |
| `npm run build:headless` | Same fetch, headless/web-fragment output |
| `npm run build:local` | Build each app from a local checkout (`localPath`) |
| `npm run build:local:headless` | Local + headless |

`--headless` (or `KB_HEADLESS=true`) produces fragment-ready output, marked with
`data-kb-headless="true"` on `<html>`. Anything else — including an unset
`KB_HEADLESS` — means standalone. An individual app can pin either mode with
`"headless": true|false` in its `apps.json` entry, which wins over the build flag.

Orchestrator: `scripts/build-vite.js` (flags: `--local`, `--headless`).

The URL prefix (`/knowledge-base`) is not configurable: it is the `PATH_PREFIX`
constant in `src/utils/config.js`, and `nginx.conf` and the fragment gateway's
route patterns hard-code the same string.

---

## The registry: `apps.json`

Each entry says **where an artifact comes from, and nothing else**. The slug,
name, description, icon, tags and page list all come from the artifact's own
`kb-docs.json` (see [`contract/ARTIFACT.md`](contract/ARTIFACT.md)), so one entry
may register several apps and onboarding a new doc never edits this repository
again. The build rejects an entry that carries display fields.

```jsonc
[
  // pick ONE source per entry:
  { "repo": "AbsaOSS/my-docs", "version": "latest" },      // GitHub Release artifact
  { "localPath": "../my-docs" },                            // pack from a local checkout
  { "prebuilt": "tests/fixtures/my-docs.kb-docs.tar.gz" }   // tarball or unpacked directory
]
```

`version` accepts `latest` (the default) or a pinned tag. `localPath` runs the
checkout's pack command — `npm run pack:kb` unless the entry sets `"pack"` — and
then reads the `kb-docs.tar.gz` it leaves behind; `"pack": false` skips that when
the artifact is already built. An entry may also set `"headless"` to pin one app
against the build flag.

`KB_REGISTRY` points the build at a different registry file, which is how a
deployment repository owns its own list without forking this one.

Add `"optional": true` to a `prebuilt`/`localPath` entry whose artifact lives
outside this repo — a sibling checkout, say. The build then **skips it with a
warning** when the artifact is absent instead of failing, so CI and fresh clones
stay green while a developer who has the sibling repo gets the app. Entries
without the flag still hard-fail on a missing artifact, so a lost fixture can
never quietly produce an empty deployment.

### iframe onboarding (temporary)

Teams that already host their docs elsewhere and can't yet produce a headless
package can be listed immediately with an **iframe** entry — no `repo`,
manifest, or artifact needed. It renders as a full-viewport `<iframe>`
below the knowledge base masthead and shows an **External** badge in the catalogue.

```jsonc
{
  "type": "iframe",
  "url": "https://my-team.example.com/docs",
  "slug": "my-team",
  "name": "My Team Docs",
  "description": "...",
  "icon": "book-open",
  "tags": ["my-team"],
  "temporary": true          // stopgap — migrate to a headless package when ready
}
```

The external site must permit embedding (its CSP `frame-ancestors` /
`X-Frame-Options` must not block the knowledge base origin). See issue #10.

### single-page onboarding (markdown, zero config)

Teams whose "docs" are just a markdown file or two don't need a docs site at all.
They add **one workflow file** to their repo:

```yaml
# .github/workflows/publish-docs.yml in the docs repo
on:
  release:
    types: [published]
  workflow_dispatch:

jobs:
  publish:
    runs-on: ubuntu-latest
    permissions:
      contents: write
    steps:
      - uses: actions/checkout@v4
      - uses: AbsaOSS/knowledge-base/actions/publish-single-page-docs@v1
        with:
          docs: |
            - md: docs/overview.md
              title: Service Overview
              description: What the service does and how to use it.
              slug: my-service
```

The action ([`actions/publish-single-page-docs/`](actions/publish-single-page-docs)) renders the markdown
to headless HTML — GFM tables, task lists, footnotes, highlighted code and
vendored-mermaid diagrams — packs every doc into one `kb-docs.tar.gz` with a
`kb-docs.json` manifest, and attaches it to the repo's latest release.

The registry entry is the same two lines every artifact gets:

```jsonc
{
  "repo": "AbsaOSS/my-service",
  "version": "latest"
}
```

The build reads `kb-docs.json` and expands that one entry into one app per doc —
each with its own catalogue card and URL — so adding or renaming a doc later
never touches this repository again. Pages render with the masthead and a centred
reading column, no sidebar. See [`contract/SINGLE_PAGE.md`](contract/SINGLE_PAGE.md)
and issue #35.

#### Seeing it for real

`knowledge-base-example-single-page` is a mock docs repo — three markdown files
and the workflow above, nothing else — whose `kb-docs.tar.gz` is produced by the
real action. Check it out next to this repo and:

```bash
npm run build:local && npm run preview
```

then open <http://localhost:4321/knowledge-base/>. The committed `apps.json`
already registers it as an `optional` entry, so nothing breaks when it is absent.

The repo ships an `apps.json` that registers the **vendored docs-example fixture**
three times (`user-guide`, `guide-mirror`, `handbook`), an iframe entry, a **single-page bundle
fixture** (`platform-overview`, `release-process`), and the optional example repo
above — so the build and tests are hermetic out of the box. Replace it with your
own apps for a real deployment.

---

## Testing

E2E tests use Playwright. Everything is hermetic — built from
`tests/fixtures/docs-example.kb-docs.tar.gz` (no network, token, or sibling repo).

| Command | Layer |
|---|---|
| `npm test` | **Embedded** harness (`playwright.config.js`). Starts the fragment server (`:3000`) and a minimal web-fragments **host gateway** (`tests/host/server.mjs`, `:4201`) that embeds the fragment. Covers shadow-DOM isolation, smooth no-reload SPA routing, cross-app navigation, asset 404s, and the fragment-history limitation. |
| `npx playwright test --config=playwright.config.ci.js` | **Standalone** layer. Hits the fragment server (`tests/fragment-server.mjs`, `:3000`) directly. Covers HTTP header safety (`X-Frame-Options`), the headless contract, CSS-link stability (web-fragments [#297](https://github.com/web-fragments/web-fragments/issues/297)), and asset routing. |
| `npm run test:container` | **Container** layer (needs Docker). Runs the real production image — nginx serving `dist/` — instead of the Express mirror the other two use. Covers the shipped `nginx.conf`: rewrites, response headers, the CSP in a browser, and that the image does not run as root. |

> `tests/fragment-server.mjs` serves `dist/` and mirrors the production
> `nginx.conf` rewrites (including `/__wf/knowledge-base/* → /knowledge-base/*`).
> `astro preview` is **not** used as the fragment endpoint: its Vite
> `configurePreviewServer` rewrite hook does not run for static output, so the
> `/__wf` asset route would 404.

All three layers run in CI (`.github/workflows/ci.yml`); the container layer runs
inside the image job, which has already built the image.

---

## Embedding as a web fragment

`knowledge-base` can run as a web fragment inside any host app that uses a
web-fragments gateway (Express/Node, Cloudflare, Angular SSR, …).
`tests/host/server.mjs` is a minimal, runnable reference host.

**Fragment server (this repo):** serve the built `dist/` mirroring the nginx
rewrites — e.g. `node tests/fragment-server.mjs` (port 3000), or nginx in Docker.

**Host gateway registration:**

```js
import { FragmentGateway } from 'web-fragments/gateway';
import { getNodeMiddleware } from 'web-fragments/gateway/node';

const gateway = new FragmentGateway();
gateway.registerFragment({
  fragmentId: 'knowledge-base',
  endpoint: 'http://localhost:3000',          // the fragment server
  piercing: false,                            // or true (SSR piercing) — both are tested
  routePatterns: [
    '/knowledge-base/:_*',                     // landing + sub-app pages + assets
    '/__wf/knowledge-base/:_*',                // fragment asset prefix
  ],
});
app.use(getNodeMiddleware(gateway));           // before host static/catch-all routes
```

**Host page:**

```html
<script type="importmap">{ "imports": { "web-fragments": "/_wf/elements.js" } }</script>
<web-fragment fragment-id="knowledge-base" src="/knowledge-base/"></web-fragment>
<script type="module">
  import { initializeWebFragments } from 'web-fragments';
  initializeWebFragments();
</script>
```

### Host router and fragment history

`src` on `<web-fragment>` decides how the fragment's history relates to the
host's — and so how the knowledge base's `<ClientRouter />` coexists with the
host's own router (an Angular Router, say). `tests/host-router.spec.js` pins
both modes down against an Angular Router stand-in (`tests/host/host-router.js`).

| | `src` set — **unbound** | no `src` — **bound** |
|---|---|---|
| Fragment history | private stack inside the reframed iframe | the host's `window.history` |
| Address bar | never moves; the host router hears nothing | moves to `/knowledge-base/…` per page; the host router gets a `popstate` |
| Deep links, back/forward | none — the browser's back button is the host's, and `history.back()` inside the fragment is a no-op | work |
| Host route needed | the one route the element sits on | a wildcard covering every fragment page: `/knowledge-base/**` |

**Unbound** is the safe default when the host router must own the URL: the
fragment cannot disturb it. Choose the first page with `src` (derive it from a
host route parameter if the host URL should deep-link); `src` is read once, when
the element connects, so to show a different page later re-create the element.

**Bound** gives fragment pages real URLs and browser history. The host route
config must cover the whole prefix, otherwise the first click inside the
fragment lands on the host's fallback route and destroys the fragment:

```ts
// app.routes.ts
{ path: 'knowledge-base', children: [{ path: '**', component: KnowledgeBasePage }] }

// knowledge-base.page.ts
@Component({
  template: '<web-fragment fragment-id="knowledge-base"></web-fragment>',
  schemas: [CUSTOM_ELEMENTS_SCHEMA],
})
export class KnowledgeBasePage {}

// main.ts — before bootstrapApplication()
import { initializeWebFragments } from 'web-fragments';
initializeWebFragments();
```

`initializeWebFragments()` must run before anything renders a `<web-fragment>`.
With piercing on, a `<web-fragment>` created earlier finds the server-rendered
`<web-fragment-host>` before that element is defined and fails with
`portalHost is not a function`; the fragment then falls back to client
rendering. (`tests/host/server.mjs` loads its router stand-in with `defer` for
exactly this reason.) `piercing: true` — how an Angular SSR gateway usually
embeds — is supported and is what the `chromium-pierced` test project runs.

Per fragment page this then happens: the ClientRouter pushes `/knowledge-base/…`,
Angular sees the `popstate` and navigates there, matches the same `**` route
config and reuses the component (the default `RouteReuseStrategy`), so the
fragment survives; Angular then rewrites the URL with its own history state and
strips the trailing slash, which the knowledge base serves anyway. Guards and
resolvers on that route run on every fragment page. Document requests for
`/knowledge-base/…` reach the host (the gateway lets them through for a
`piercing: false` fragment), so Angular SSR must render the shell for them —
the wildcard route does exactly that. An Angular host also needs
`"outputMode": "server"` and
`"externalDependencies": ["web-fragments/gateway", "web-fragments/gateway/node", "htmlrewriter"]`
in its build target.

### Smooth transitions inside the fragment

Astro's `<ClientRouter />` stays in charge of navigation in both modes; the
sub-app pages are fetched and swapped, never reloaded. Two things had to be
corrected for that to feel smooth inside reframed's hidden iframe, both in
`src/scripts/embedded-transitions.js` (loaded by the layout, inert standalone):

- The view transition runs on the **host** document. Astro would call
  `startViewTransition()` on the iframe's document, which is never painted, so
  the swap landed with no crossfade. If the host also uses view transitions
  (Angular's `withViewTransitions()`), the browser skips whichever starts first;
  the DOM update still happens.
- The swap addresses reframed's `wf-html`/`wf-head`/`wf-body` explicitly. Astro's
  default swap nested a fresh `wf-html` inside the previous one on every
  navigation and leaked a copy of every stylesheet each time.

---

## Contract for doc apps

Apps must comply with the knowledge base contract before they can be registered:

| Document | Description |
|---|---|
| [`contract/ARTIFACT.md`](contract/ARTIFACT.md) | Normative: artifact layout, manifest, archive and size rules |
| [`contract/kb-docs.schema.json`](contract/kb-docs.schema.json) | JSON Schema for `kb-docs.json` |
| [`contract/DEPLOYMENT.md`](contract/DEPLOYMENT.md) | Deployment repo layout, credentials, triggers, rollback |
| [`contract/HEADLESS_RULES.md`](contract/HEADLESS_RULES.md) | Headless HTML, relative paths, `data-kb-headless` |
| [`contract/RULES.md`](contract/RULES.md) | Every checked rule by ID (`KB-HTML-003` …), its severity and fix; how to run the checker |
| [`contract/STYLE_GUIDE.md`](contract/STYLE_GUIDE.md) | Design tokens (`--color-kb-*`) and typography — light only; the knowledge base has no dark mode |
| [`contract/SINGLE_PAGE.md`](contract/SINGLE_PAGE.md) | Zero-config markdown onboarding |

> The checklist and workflows below apply to **packaged** doc apps. Single-page
> docs skip all of it — the action produces a compliant artifact for you.

### With an AI agent

The fastest route through the contract is the `kb-docs-add` agent skill in
[`skills/kb-docs-add/`](skills/kb-docs-add). It classifies a repo (single-page,
packaged or iframe), writes only the files the contract requires — one workflow
for markdown, `kb-docs.json` + headless build + workflow for a site — and maps
every message the actions emit to its fix. Install it into Claude Code, GitHub
Copilot or any agent that reads `SKILL.md`:

```bash
npx skills add AbsaOSS/knowledge-base --skill kb-docs-add
```

then ask the agent to "add this repo's docs to the knowledge base", or invoke
`/kb-docs-add` where slash commands are supported. The skill guides; the
actions validate. Its examples are the contract's own code blocks and
`tests/skill.spec.js` fails if they drift.

### Checklist
- [ ] `kb-docs.json` in repo root, valid against `contract/kb-docs.schema.json`
- [ ] `npm run build -- --headless` produces a headless `dist/`
- [ ] `data-kb-headless="true"` on `<html>` in headless output
- [ ] No fixed site-level header in headless output
- [ ] All asset paths relative (no leading `/`)
- [ ] GitHub Release with a `kb-docs.tar.gz` asset

### Reusable validation workflow

Doc repos do not need a separate validation workflow: the publishing action
validates the manifest and the built HTML before it packs anything, so a repo
that publishes successfully is a repo that met the contract.

### Release workflow for doc repos

Build the site, then hand the output to the publishing action. It validates the
manifest, checks the HTML against the contract, packs `kb-docs.tar.gz` and
uploads it to the release — the repo does not assemble the archive itself.

```yaml
# .github/workflows/publish-docs.yml (in your doc repo)
on:
  release:
    types: [published]
permissions:
  contents: write
jobs:
  publish:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@11bd71901bbe5b1630ceea73d27597364c9af683 # v4.2.2
      - run: npm ci && npm run build -- --headless
      - uses: AbsaOSS/knowledge-base/actions/publish-docs@v1
        with:
          manifest: kb-docs.json
          dist: dist
```

The archive layout and the manifest are specified in
[`contract/ARTIFACT.md`](contract/ARTIFACT.md).

To catch problems before a release, run the same checks on every pull request with
[`actions/check-docs`](actions/check-docs): the same build step, then
`uses: AbsaOSS/knowledge-base/actions/check-docs@v1` with the same `manifest` and `dist`.
Findings are annotated by rule ID ([`contract/RULES.md`](contract/RULES.md)); errors fail
the check.

---

## Deployment

Deployment is **not** part of this repository. A private deployment repo owns the
production registry, the cloud account and the schedule; this repo is the build
tool it calls, through the reusable workflow in
[`.github/workflows/build-image.yml`](.github/workflows/build-image.yml):

```yaml
jobs:
  build:
    uses: AbsaOSS/knowledge-base/.github/workflows/build-image.yml@v1
    with:
      kb-ref: v1.0.0
      registry: apps.json
      image-name: ghcr.io/absaoss/knowledge-base
    secrets:
      docs-token: ${{ needs.token.outputs.token }}
```

Leave `image-name` empty for a dry run: it builds, uploads `dist/` and pushes
nothing. See [`contract/DEPLOYMENT.md`](contract/DEPLOYMENT.md) for the repo
layout, the GitHub App the token comes from, the triggers and rollback, and
[`examples/deployment-repo/`](examples/deployment-repo) for a skeleton to copy.

The committed `apps.json` here is the CI and preview registry, never a production
one — a strict build (`KB_STRICT=true`) rejects it outright.

Built as a Docker image (nginx serving static files).

```bash
docker build -t knowledge-base .
docker run -p 8080:8080 knowledge-base   # http://localhost:8080/knowledge-base/
```

### MCP server for AI agents

Agents can search and read the knowledge base over the Model Context Protocol at
`/knowledge-base/mcp`. The server is a Python service in [`mcp-server/`](mcp-server),
shipped as a second image from the same `dist/` and run beside the site image in
one task; nginx proxies the endpoint to it.

```bash
docker build -f mcp-server/Dockerfile -t knowledge-base-mcp .
docker run -d --name kb-mcp -p 8080:8080 knowledge-base-mcp
docker run --network container:kb-mcp knowledge-base
claude mcp add --transport http knowledge-base http://localhost:8080/knowledge-base/mcp
```

Using and operating it: [`docs/mcp.md`](docs/mcp.md). Deploying it:
[`contract/DEPLOYMENT.md`](contract/DEPLOYMENT.md#the-mcp-server). Developing it:
[`docs/mcp-development.md`](docs/mcp-development.md). Why it is built this way:
[`docs/adr/0001-mcp-server.md`](docs/adr/0001-mcp-server.md).

### Deploy configuration (example — AWS ECS)

| Variable | Description |
|---|---|
| `AWS_REGION` | AWS region for ECR + ECS |
| `ECR_REPOSITORY` | ECR repository name |
| `ECS_CLUSTER` / `ECS_SERVICE` | ECS cluster / service name |

Provide `AWS_ACCESS_KEY_ID` / `AWS_SECRET_ACCESS_KEY` (or an OIDC role) with ECR
push + ECS deploy permissions via repository secrets.

---

## Project structure

```
knowledge-base/
├── apps.json                  ← Registry of doc apps
├── astro.config.mjs           ← Astro SSG config (base /knowledge-base)
├── actions/publish-single-page-docs/      ← Reusable action: markdown → single-page bundle
├── actions/check-docs/        ← Reusable action: contract checks on a docs repo's pull request
├── src/
│   ├── pages/
│   │   ├── index.astro        ← Landing catalog
│   │   └── [...path].astro    ← Catch-all: renders every sub-app page
│   ├── layouts/Base.astro
│   ├── components/            ← AppCard, AppIcon, Masthead
│   ├── templates/shadow-compat.js ← Shadow-DOM design-token styles
│   ├── styles/knowledge-base.css ← Design tokens + Tailwind
│   └── utils/
│       ├── apps.js            ← loadRegistry() + getAppPages() page enumeration
│       ├── config.js          ← PATH_PREFIX / BASE_PATH + isHeadlessBuild()
│       ├── registry.js         ← registry rules + manifest parsing + expansion
│       └── transform.js       ← parse5 URL rewriting + sub-app document splitting
├── mcp-server/                ← MCP server for AI agents (Python, uv; own Dockerfile)
├── scripts/
│   ├── build-vite.js          ← Build orchestrator
│   ├── fetch-apps.js          ← GitHub Release download + extract
│   ├── artifacts.js           ← Safe tarball extraction + tree copy
│   ├── hoist-inline-scripts.js ← Inline <script> → file, so the CSP can be strict
│   ├── page-manifest.js       ← dist/_kb/pages.json, the MCP indexer's input
│   └── setup-test-apps.mjs    ← Generates the hermetic test apps.json
├── tests/
│   ├── web-fragment.spec.js   ← Embedded harness suite
│   ├── standalone.spec.js     ← Standalone fragment-server suite
│   ├── build-integrity.spec.js
│   ├── transform.spec.js      ← Unit tests for the sub-app HTML transform
│   ├── artifact-safety.spec.js ← Tarball extraction guards
│   ├── nginx-config.spec.js   ← nginx header-inheritance guard (static)
│   ├── container.spec.js      ← Integration suite vs. the real nginx image
│   ├── container/serve.mjs    ← Builds + runs both images for that suite
│   ├── host/server.mjs        ← Reference web-fragments host (gateway)
│   ├── fragment-server.mjs    ← nginx-mirroring static server
│   ├── support/fragment.js    ← Shadow-DOM test helpers
│   └── fixtures/              ← Vendored docs-example tarball + single-page bundle
├── contract/                  ← Artifact contract: schema, rules, style guide
├── .github/workflows/         ← ci.yml, pages.yml, pr-requirements.yml,
│                                 validate-doc-app.yml (reusable, for doc repos)
├── Dockerfile
├── nginx.conf                 ← server block (rewrites, caching, routing, MCP proxy)
├── nginx.headers.conf         ← shared CORS + security headers, included by
│                                every block in nginx.conf that sets a header
└── nginx.security-headers.conf ← the security half alone, for the MCP proxy
```

---

## Contributing & security

See [`CONTRIBUTING.md`](CONTRIBUTING.md) and [`SECURITY.md`](SECURITY.md).

## License

[Apache License 2.0](LICENSE).
