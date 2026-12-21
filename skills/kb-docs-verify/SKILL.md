---
name: kb-docs-verify
description: Verify a repository's documentation against the current AbsaOSS knowledge base contract and offer fixes. Reads the live contract (RULES.md, kb-docs.schema.json, ARTIFACT.md, HEADLESS_RULES.md), runs the contract checker on the built output, checks the publish workflow wiring, then reviews kb-docs.json for missing optional parts (icon, tags, entryPoint, pages, navigation tabs) and either asks whether each gap is intentional or proposes values taken from the repo. Use when someone says verify, validate, lint, check or re-check the docs against the knowledge base contract, asks whether kb-docs.json is complete or up to date, wants to improve the manifest, reports that the contract or manifest changed (new fields such as navigation), sees KB-… findings or publish-docs warnings, or wants a pre-release check of kb-docs.tar.gz. Complements kb-docs-add, which onboards a repo from scratch.
license: Apache-2.0
metadata:
  author: AbsaOSS
  source: https://github.com/AbsaOSS/knowledge-base/tree/master/skills/kb-docs-verify
---

# Verify docs against the knowledge base contract

The contract in `contract/` of `AbsaOSS/knowledge-base` is normative and **changes**
(new rules, new manifest fields such as `navigation`). Never verify from memory or from
this skill's tables alone: read the contract as it is now, run the checker, then fix.

You do not judge HTML compliance yourself. The checker does; you fix what it reports and
review what it cannot see (wiring, manifest completeness, runtime URL tricks).

## 0. Scope

Find the repo type first (`kb-docs.json` present, or a workflow calling `publish-docs` →
**packaged**; a workflow calling `publish-single-page-docs` with `md:` inputs →
**single-page**). No sign of either: this is onboarding, use `kb-docs-add`.

Single-page repos have no manifest or built HTML of their own. Do steps 1, 2 and 5 on the
workflow inputs, skip 3–4, and stop.

## 1. Load the current contract

Use the major version the workflow pins (`@v1` → tag `v1`; no workflow → default branch).

```bash
git clone --depth 1 --branch v1 https://github.com/AbsaOSS/knowledge-base.git "$TMP/kb"
npm ci --omit=dev --prefix "$TMP/kb/actions"
```

`$TMP` is a scratch directory **outside** the repo. If the tag lacks
`actions/lib/check-cli.js`, clone without `--branch` and tell the user the rules are
newer than their pin. Then read, from the clone:

- `contract/RULES.md` — every rule ID, severity, reason.
- `contract/kb-docs.schema.json` — the field list. **Diff it against
  `references/manifest-review.md`**: a field the schema has and the reference lacks is
  new; review it anyway from the schema's `description`, and say it was not in the
  skill's notes.
- `contract/ARTIFACT.md` and `contract/HEADLESS_RULES.md` for field semantics.

If the clone is impossible (offline), say so, fall back to the skill's references, and
mark the report "contract not re-read".

## 2. Check the wiring

Cheap, and the checker cannot see it. Workflow (`.github/workflows/*`) must:

- pin `AbsaOSS/knowledge-base/actions/<action>@v1` — a major tag, never `@master`/SHA;
- trigger on `release: published`, and have `permissions: contents: write`;
- (packaged) build the **headless** variant, and `dist` is that build's output dir;
- (single-page) every `md:` exists and every `slug` is service-prefixed;
- not mention `dist.tar.gz`, `marketplace.json`, `bundle.json`, `data-mp-headless`.

## 3. Check the output

Build with the step the workflow runs, or fall back to
`gh release download --pattern kb-docs.tar.gz` and say you audited the last release,
not the working tree. Then:

```bash
node "$TMP/kb/actions/lib/check-cli.js" --manifest kb-docs.json --dist <output-dir> --json
```

`--dist` is the workflow's `dist` input; for an extracted artifact it is the extraction
root (several apps) or the one app directory (one app). Add `--strict` for a
zero-warning gate. Findings are `{ id, severity, where, message }`. Trust the checker over
the user's description of the symptom.

## 4. Fix at the source

Read `references/rules-and-fixes.md`: one row per rule ID. Errors first, then warnings.
Fix in what produced the output (config, team-owned templates, CSS, scripts, markdown) —
never in built output, never by patching a third-party theme (report it instead). No
new generators, helper scripts, wrapper actions or Makefile targets.

Also read the site's own scripts for what the checker cannot see (runtime URLs from
`location`, own client routing, service workers, `localStorage`). **Report; change only
when the fix is one file, local and behaviour-neutral.**

Show proposed fixes grouped by rule + cause and apply them after the user agrees. A
fix that changes behaviour is always the team's call.

## 5. Review the manifest for gaps

Read `references/manifest-review.md` and walk it field by field against the real
`kb-docs.json`. For every missing or weak part, sort it into one of two kinds:

- **Inferable** — the repo shows a likely value (README summary, generator nav, repo
  topics, existing pages). Propose a concrete value with its source.
- **Intent** — only the team knows (no tabs on purpose? omit `pages` so the site is
  crawled? tag choice?). Ask: "Missing X — intentional?"

Ask with **one batched question**, not one per field: a table of `field · gap ·
proposed value · source`, each row answerable *keep omitted* / *accept* / *change to …*.
Record nothing the user did not accept. Apply accepted values to `kb-docs.json` only
(and the build step if the manifest is generated), then re-validate with step 3.

## 6. Re-check and report

Re-run the checker until no errors remain. Report:

- counts before/after (`N error(s), M warning(s)`) and whether run on a fresh build or
  the last release;
- the contract version read (tag or commit);
- one row per rule+cause: **fixed** / **left** (reason) / **reported** (judgment items);
- manifest table: each gap → **added** / **kept omitted (intentional)** / **open**;
- files changed, full paths;
- the manual step: publish a release so the fixed output reaches the knowledge base.
  The registry entry does not change.

If the repo has no PR check, offer `AbsaOSS/knowledge-base/actions/check-docs@v1`
(packaged only); write it only when asked.
