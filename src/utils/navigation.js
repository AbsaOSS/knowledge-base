// src/utils/navigation.js
//
// The masthead's navigation model: every app in the effective registry and,
// for an app whose kb-docs.json lists `navigation`, its tabs — ordered by
// `order`. Only `navigation` feeds the masthead: a route listed in `pages` (or
// merely crawled) is not a tab until the publisher names it there. Each tab
// carries the description the navigation guidelines make mandatory.
//
// The masthead shows one app's tabs at a time — the app being viewed — so the
// bar stays the same length however many apps the knowledge base holds.
//
// The model is computed once per registry, not per page: getStaticPaths emits
// one entry per HTML file, and handing every one of them a copy of the whole
// registry is what made the route table grow with apps × pages × apps.
// Astro renders the masthead per page from this shared value instead.

import { posix } from 'node:path';
import { isIframe } from './registry.js';
import { encodePath } from './transform.js';

/**
 * The route directory of a manifest page, relative to its app: '' for a file at
 * the app root, 'docs/guide' for docs/guide/index.html. The catchall route and
 * the menu both use it, so a menu link cannot point somewhere no page was built.
 *
 * @param {string} path - page path relative to the app directory
 */
export function pageRelDir(path) {
  // Separators first: the platform dirname only splits on '\' on Windows, so
  // the same path would route differently depending on the build host.
  return posix.dirname(path.replace(/\\/g, '/')).replace(/^\.$/, '');
}

/**
 * Absolute URL of a route path ('slug' or 'slug/docs/guide'). Always ends in
 * '/'. Each segment is percent-encoded: a manifest path may hold URL
 * delimiters, and `topics#faq/index.html` must link to /…/topics%23faq/, not
 * to /…/topics with a fragment. Attribute escaping does not do this.
 *
 * @param {string} base      - URL base, e.g. '/knowledge-base'
 * @param {string} routePath - the route's path below the base, as getStaticPaths emits it
 */
export function routePathHref(base, routePath) {
  return `${base}/${encodePath(routePath.split('/').filter(Boolean).join('/'))}/`;
}

/** Absolute URL of an app-relative route directory. Always ends in '/'. */
export function routeHref(base, slug, relDir = '') {
  return routePathHref(base, relDir ? `${slug}/${relDir}` : slug);
}

/**
 * An entry point the manifest's `pages` leaves out is built at the app root,
 * not at its own directory, so a tab pointing at it lands on the root.
 */
function tabRelDir(app, path) {
  const entryPoint = app.entryPoint ?? 'index.html';
  const listed = Array.isArray(app.pages) && app.pages.some((page) => page.path === path);
  const isOmittedEntryPoint = Array.isArray(app.pages) && app.pages.length > 0 && !listed && path === entryPoint;
  return isOmittedEntryPoint ? '' : pageRelDir(path);
}

/** @typedef {{ title: string, description: string, href: string, icon: string | null, badge: string | null }} NavTab */
/** @typedef {{ slug: string, name: string, icon: string, href: string, tabs: NavTab[] }} NavApp */

/**
 * Builds the navigation model from a resolved registry (see loadRegistry).
 *
 * @param {any[]} apps  - effective registry entries
 * @param {string} base - URL base, e.g. '/knowledge-base'
 * @returns {NavApp[]} one entry per app, in registry order; `tabs` is empty for an app
 *          with no `navigation` manifest (crawled, single-page or iframe). The app
 *          root is always reachable through `href`, so an entry point the
 *          manifest leaves out is not added to `tabs`.
 */
export function buildNavigation(apps, base) {
  return apps.map((app) => {
    const href = routeHref(base, app.slug);
    const entry = { slug: app.slug, name: app.name ?? app.slug, icon: app.icon || 'book-open', href, tabs: [] };
    if (isIframe(app) || !Array.isArray(app.navigation) || app.navigation.length === 0) return entry;

    entry.tabs = [...app.navigation]
      .sort((x, y) => x.order - y.order)
      .map((tab) => ({
        title:       tab.title,
        description: tab.description,
        href:        routeHref(base, app.slug, tabRelDir(app, tab.path)),
        icon:        tab.icon ?? null,
        badge:       tab.badge ?? null,
      }));
    return entry;
  });
}

const cache = new WeakMap();

/**
 * buildNavigation, memoised on the registry array loadRegistry caches.
 *
 * @param {any[]} apps
 * @param {string} base
 * @returns {NavApp[]}
 */
export function navigationFor(apps, base) {
  let byBase = cache.get(apps);
  if (!byBase) cache.set(apps, (byBase = new Map()));
  if (!byBase.has(base)) byBase.set(base, buildNavigation(apps, base));
  return byBase.get(base);
}
