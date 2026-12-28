# Manifest review

Goal: find what `kb-docs.json` could carry but does not, and either confirm it is
intentional or propose a value. The schema (`contract/kb-docs.schema.json`) is the
authority; this file says where to look for values. Compare the schema's field list
against the table below first — any field it has that this file lacks is new, review it
from its `description`.

Do not invent. Every proposal cites its source. Never add a value the user did not accept.

## Gather evidence once

- `README.md` first paragraph, `docs/` tree, built output tree (`find <dist> -name '*.html'`).
- Generator nav: `mkdocs.yml` `nav`, `sidebars.js`, Starlight `sidebar`, Jekyll `_data/*`.
- `gh repo view --json description,repositoryTopics,primaryLanguage` (skip if offline).
- Titles and `<meta name="description">` / first paragraph of each candidate page.

## Required — validate, not "gaps"

| Field | Check |
|---|---|
| `kbVersion` | `"1"`. |
| `apps[].slug` | `^[a-z0-9]+(-[a-z0-9]+)*$`, 2–32, **service-prefixed**, globally unique. Bare words (`docs`, `guide`) → propose `<service>-<word>`. |
| `apps[].name` | 2–64, human-readable, not the slug or repo path. |
| `apps[].description` | 10–280, one sentence saying what the docs are *for*; not a title, not "Documentation for X". Propose from README. |

## Optional — discover gaps

| Field | Gap signal | Ask / propose |
|---|---|---|
| `entryPoint` | Absent and `index.html` exists: fine, default. Landing page is elsewhere (e.g. `en/index.html`): needed. | Propose only when the build root has no `index.html`. |
| `icon` | Absent → card shows `book-open`. | Propose by content: API/reference → `terminal`/`cube`; data → `database`; security → `shield`; ML/compute → `chip`; metrics/reporting → `chart-bar`; ops/config → `cog`; platform/multi-component → `layers`; guides → `book-open`; extensions → `puzzle`. Value must be from the schema `enum`. Ask: "default icon intentional?" |
| `tags` | Absent or empty. > 5 or > 32 chars each is a schema error. | Propose ≤ 5 from repo topics, then primary language, then area words in the nav. Lowercase, short, no duplicates of `name`. |
| `pages` | Absent while the generator knows its nav, or `pages` lists a subset of built HTML. | Absent = the KB crawls and derives titles. Ask "crawl intentional?". Propose from generator nav: `title`, `path` (must exist in output), `order` ≥ 0 unique, `section` ≤ 64 to group dropdowns. Prefer generating at build time over hand-maintaining. |
| `navigation` | Absent → masthead shows **no app tabs**. | See below. |

## `navigation` (masthead tabs)

Only entries listed appear: a `pages` route or crawled file is **never** a tab on its
own. This is the field teams most often miss after a contract update.

Check an existing list against these rules:

- each tab has `title` (1–32, **plain noun** naming an area — "Guides", never "Get
  started"/"Learn"), `description` (1–120, **mandatory**, one line), `path` (exists in
  output), `order` (int ≥ 0, unique); `icon` (schema enum) and `badge` (≤ 16) optional;
- the **first** tab is the context tab: what the app is and how to start;
- at most **five** tabs; a sixth+ goes under "More" — suggest merging or a sidebar;
- no tab for filters, a single document, one-off actions, or sub-sections of an area;
- every tab `path` is also reachable (usually also in `pages`, if `pages` exists);
- badge text is true (a count must match what it counts) — or drop it.

If absent, ask: **"No masthead tabs — intentional?"** If not intentional, propose 3–5
tabs from the top-level nav groups: first = overview/getting started, then the main
areas by order. Table row per tab: `title · description · path · order · source`.
Descriptions come from each landing page's intro; write one line, ≤ 120, no trailing
period needed.

## Unknown or misspelled keys

The schema forbids extra properties. A key near a real field (`tag`, `nav`, `entrypoint`,
`page`) is a typo: say which field it probably meant. The checker's `KB-MAN-001` is the
final word.

## Ask in one batch

```
| # | Field            | Gap                          | Proposal                        | Source          |
| 1 | icon             | absent (book-open)           | terminal                        | CLI reference   |
| 2 | tags             | absent                       | ["cli","python"]                | repo topics     |
| 3 | navigation       | absent (no tabs)             | Overview, Guides, Reference     | mkdocs.yml nav  |
```

Answers per row: **keep omitted** (intentional) / **accept** / **change to …**. Apply
accepted rows only, then re-run the checker on the resulting manifest.
