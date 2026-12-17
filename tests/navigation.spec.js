/**
 * tests/navigation.spec.js
 *
 * Unit tests for src/utils/navigation.js — the masthead's model of the apps and
 * their manifest navigation tabs. The fixture artifact exercises one manifest;
 * these are the shapes it does not: an unordered manifest, an entry point the
 * manifest leaves out, nested paths, icon and badge.
 */

import { test, expect } from '@playwright/test';
import { buildNavigation, navigationFor, pageRelDir, routeHref, routePathHref } from '../src/utils/navigation.js';

const BASE = '/knowledge-base';

test.describe('pageRelDir / routeHref', () => {
  test('a page routes to its directory, the app root for a file at the top', () => {
    expect(pageRelDir('index.html')).toBe('');
    expect(pageRelDir('docs/index.html')).toBe('docs');
    expect(pageRelDir('docs\\guide\\index.html')).toBe('docs/guide');
    expect(routeHref(BASE, 'app')).toBe('/knowledge-base/app/');
    expect(routeHref(BASE, 'app', 'docs/guide')).toBe('/knowledge-base/app/docs/guide/');
  });

  test('path segments are percent-encoded, so a URL delimiter in a manifest path stays in the path', () => {
    expect(routeHref(BASE, 'demo', pageRelDir('topics#faq/index.html'))).toBe('/knowledge-base/demo/topics%23faq/');
    expect(routeHref(BASE, 'demo', 'a?b/c d/50%')).toBe('/knowledge-base/demo/a%3Fb/c%20d/50%25/');
  });

  test('the current page is named by its route, the same way the menu names it', () => {
    // An omitted entry point is routed at the app root whatever directory its
    // file sits in, so its route path is just the slug: the app's own href.
    const [app] = buildNavigation([{
      slug: 'app', name: 'App', entryPoint: 'docs/start/index.html',
      navigation: [{ title: 'Start notes', description: 'Notes.', path: 'docs/start/notes.html', order: 0 }],
    }], BASE);
    expect(routePathHref(BASE, 'app')).toBe(app.href);
    expect(routePathHref(BASE, 'app/docs/start')).toBe(app.tabs[0].href);
    expect(routePathHref(BASE, 'demo/topics#faq')).toBe('/knowledge-base/demo/topics%23faq/');
  });
});

test.describe('buildNavigation', () => {
  test('apps keep registry order; an app without a manifest has no pages', () => {
    const nav = buildNavigation([
      { slug: 'zeta', name: 'Zeta', icon: 'cube' },
      { slug: 'alpha', name: 'Alpha' },
      { slug: 'ext', name: 'External', type: 'iframe', url: 'https://example.com' },
    ], BASE);
    expect(nav.map((a) => a.slug)).toEqual(['zeta', 'alpha', 'ext']);
    expect(nav.map((a) => a.href)).toEqual(['/knowledge-base/zeta/', '/knowledge-base/alpha/', '/knowledge-base/ext/']);
    expect(nav.every((a) => a.tabs.length === 0)).toBe(true);
    expect(nav[1].icon).toBe('book-open');
  });

  test('routes listed in pages are not menu entries unless the manifest also lists them in navigation', () => {
    const [app] = buildNavigation([{
      slug: 'app', name: 'App',
      pages: [{ title: 'Guide', path: 'guide/index.html', order: 0 }],
    }], BASE);
    expect(app.tabs).toEqual([]);
  });

  test('tabs sort by order and carry their description, icon and badge', () => {
    const [app] = buildNavigation([{
      slug: 'app', name: 'App',
      navigation: [
        { title: 'Skills', description: 'Browse the skill catalog.', path: 'skills/index.html', order: 2, icon: 'cube', badge: '18' },
        { title: 'Getting started', description: 'What the toolkit is.', path: 'index.html', order: 0 },
        { title: 'Guidelines', description: 'Guides for authors.', path: 'guidelines/index.html', order: 1 },
      ],
    }], BASE);
    expect(app.tabs).toEqual([
      { title: 'Getting started', description: 'What the toolkit is.', href: '/knowledge-base/app/', icon: null, badge: null },
      { title: 'Guidelines', description: 'Guides for authors.', href: '/knowledge-base/app/guidelines/', icon: null, badge: null },
      { title: 'Skills', description: 'Browse the skill catalog.', href: '/knowledge-base/app/skills/', icon: 'cube', badge: '18' },
    ]);
  });

  test('an entry point the manifest leaves out is reached through the app, not added', () => {
    const [app] = buildNavigation([{
      slug: 'app', name: 'App',
      navigation: [{ title: 'Guide', description: 'The guide.', path: 'guide/index.html', order: 0 }],
    }], BASE);
    expect(app.href).toBe('/knowledge-base/app/');
    expect(app.tabs.map((t) => t.href)).toEqual(['/knowledge-base/app/guide/']);
  });

  test('an iframe entry is a link even if it somehow carries pages', () => {
    const [app] = buildNavigation([{ slug: 'x', name: 'X', type: 'iframe', url: 'https://e.com', navigation: [{ title: 'P', description: 'P.', path: 'p/index.html', order: 0 }] }], BASE);
    expect(app.tabs).toEqual([]);
  });
});

test.describe('navigationFor', () => {
  test('memoises per registry array and base', () => {
    const apps = [{ slug: 'a', name: 'A' }];
    expect(navigationFor(apps, BASE)).toBe(navigationFor(apps, BASE));
    expect(navigationFor(apps, '/other')[0].href).toBe('/other/a/');
    expect(navigationFor([...apps], BASE)).not.toBe(navigationFor(apps, BASE));
  });
});
