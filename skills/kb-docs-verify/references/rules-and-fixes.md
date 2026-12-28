# Rule → fix

Authoritative list: `contract/RULES.md` (read it from the clone). A rule ID in the
checker output that is **not** in this table is new: read its section in RULES.md, fix
it the same way (at the source, never in output), and tell the user it was not in the
skill's notes.

`error` fails the publish; `warning` does not (but the knowledge base repairs or
breaks the page when re-hosting). Fix errors first. A warning left must have a reason.

| Rule | Sev | Usual cause → fix |
|---|---|---|
| `KB-MAN-001` | error | Manifest missing, bad JSON or schema violation; each bullet names the field. Fix the field against `kb-docs.schema.json`. Unknown field → likely a typo. |
| `KB-ART-001` | error | `entryPoint` absent from output. `dist` points at the wrong directory, or with several apps `dist` lacks one subdir per slug. |
| `KB-ART-002` | error | A `pages` **or `navigation`** `path` is missing from output. Layout mismatch (`foo.html` vs `foo/index.html`), or the page was renamed. Fix the manifest path or the build. |
| `KB-ART-003` | error | App dir has no `.html`. Wrong `dist`, or build produced nothing. |
| `KB-ART-004` | warn | Artifact > 20 MB: uncompressed images, source maps, vendored toolchain. Exclude from build. |
| `KB-ART-005` | error | Artifact > 100 MB. Same causes; also GitHub's per-asset limit. |
| `KB-HTML-001` | error | `<html>` lacks `data-kb-headless="true"`. The headless variant is not the one built, or the template misses the attribute. |
| `KB-HTML-002` | error | A template emits `<base>`. Remove it. |
| `KB-HTML-003` | error | Root-relative URLs (`/guide/`). Unset `site_url`/`base`/`baseurl`; enable relative URLs in the generator. |
| `KB-HTML-004` | warn | Inline `<script>`. Move body to a file under the site's assets, `<script src>`. If it is the dark-mode bootstrap, apply `KB-THEME-001`. |
| `KB-HTML-005` | warn | `on*=` handler. Give the element an id/class; attach the listener from a script file. |
| `KB-HTML-006` | warn | `href="javascript:…"`. Use a `<button>` with a listener from a script file. |
| `KB-HTML-007` | warn | Site `<header>` directly in `<body>` survives headless. Hide it under the headless condition. |
| `KB-HTML-008` | warn | Link to PDF/ZIP/image inside the app. Link to a page that embeds/describes it, or to the file on another origin. You rarely know that URL: ask, or leave with a note. |
| `KB-CSS-001` | warn | `!important` in the team's own CSS: drop it, raise specificity. In a third-party theme: report, do not patch. |
| `KB-THEME-001` | warn | Dark-mode toggle/bootstrap/`dark` class in headless output. Remove under the headless condition. |
| `KB-CSP-001` | warn | Script/style/font from another origin (CDN). Vendor into the site's assets, reference relatively; theme switches exist (mkdocs-material `theme.font: false`). A web font may be omitted so the stack falls back; script cannot be omitted. Say which you chose. |
| `KB-JS-001` | warn | `fetch('x.json')` / `XMLHttpRequest.open` with a page-relative URL. Module: `new URL('x.json', import.meta.url)`. Classic script: read `document.currentScript.src` at top level (it is `null` in callbacks). |

When the fix would mean forking a theme the team does not own: do not. Record rule, file
and why it stays.

## Not seen by the checker (report; fix only if obvious and local)

- URLs built at runtime from `location.pathname` / `href` / `document.baseURI` — resolve
  against the script's own URL instead.
- Own client-side routing (`history.pushState`, SPA router, intercepted link clicks).
- `navigator.serviceWorker.register`; `localStorage` beyond UI state.
- Links to content the artifact does not contain (older versions, other sites).
