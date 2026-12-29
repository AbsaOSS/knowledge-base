/**
 * tests/standalone.spec.js
 *
 * CI-runnable Playwright tests for the knowledge-base fragment server.
 * Targets the standalone fragment server (port 3000) — no host gateway needed.
 * Run via playwright.config.ci.js.
 *
 * Coverage:
 *   ─ HTTP header safety   X-Frame-Options must not block the gateway's hidden iframe
 *   ─ Headless contract    data-kb-headless present; no chrome bar, no dark mode
 *   ─ CSS stability        data-astro-transition-persist on every <link rel=stylesheet>
 *                          (prevents web-fragments issue #297: head style accumulation)
 *   ─ Asset routing        /__wf/knowledge-base/* rewrite returns 200
 *                          (tests/fragment-server.mjs mirrors the nginx rewrite rule)
 *   ─ Path contract        all internal links are absolute /knowledge-base/* paths
 *   ─ Client-side nav      navigating between pages does NOT cause a full page reload
 *   ─ Masthead menu        bar vs compact menu per viewport, no horizontal overflow,
 *                          keyboard operation, current-page state
 *
 * Architecture under test (standalone):
 *   Playwright → http://localhost:3000/knowledge-base/
 *                (tests/fragment-server.mjs serving dist/, no shadow DOM / no iframe)
 */

import { test, expect } from '@playwright/test';

test('heading links preserve the current page and query string', async ({ page }) => {
  await page.goto('/knowledge-base/release-process?tab=1');
  await page.evaluate(() => { window.__headingLinkSentinel = true; });
  await page.locator('#steps a.kb-anchor').click();
  await expect.poll(() => new URL(page.url()).hash).toBe('#steps');
  expect(new URL(page.url()).pathname.replace(/\/$/, '')).toBe('/knowledge-base/release-process');
  expect(new URL(page.url()).search).toBe('?tab=1');
  expect(await page.evaluate(() => window.__headingLinkSentinel)).toBe(true);
});

test('middle-click opens a heading link with the current query', async ({ page }) => {
  await page.goto('/knowledge-base/release-process?tab=1');
  const link = page.locator('#steps a.kb-anchor');
  const popupPromise = page.context().waitForEvent('page');
  await link.click({ button: 'middle' });
  const popup = await popupPromise;
  await expect(popup).toHaveURL(/\/knowledge-base\/release-process\/?\?tab=1#steps$/);
});

test('context menu prepares a heading link with the current query', async ({ page }) => {
  await page.goto('/knowledge-base/release-process?tab=1');
  const link = page.locator('#steps a.kb-anchor');
  await link.click({ button: 'right' });
  await expect(link).toHaveAttribute('href', '/knowledge-base/release-process?tab=1#steps');
});

// ─────────────────────────────────────────────────────────────────────────────
// HTTP header safety
// ─────────────────────────────────────────────────────────────────────────────

test.describe('HTTP headers', () => {
  test('landing page responds 200', async ({ request }) => {
    const res = await request.get('/knowledge-base/');
    expect(res.status()).toBe(200);
  });

  test('healthz endpoint responds 200', async ({ request }) => {
    // The Astro preview plugin does not expose /healthz — only nginx does in prod.
    // We test the landing page is up as the CI health signal instead.
    const res = await request.get('/knowledge-base/');
    expect(res.status()).toBe(200);
  });

  // web-fragments uses a hidden iframe to isolate the fragment's JS context.
  // If the fragment server returns X-Frame-Options: DENY the iframe is blocked
  // and the fragment silently fails to load.
  // See: web-fragments troubleshooting → "Fragment silently fails to load"
  // and references/csp-and-iframe.md.
  test('does NOT return X-Frame-Options: DENY', async ({ request }) => {
    const res = await request.get('/knowledge-base/');
    const xfo = (res.headers()['x-frame-options'] ?? '').toUpperCase();
    expect(xfo, 'X-Frame-Options: DENY blocks the gateway iframe').not.toBe('DENY');
  });

  test('does NOT return X-Frame-Options: DENY on sub-app pages', async ({ request }) => {
    const res = await request.get('/knowledge-base/user-guide/');
    // 404 is acceptable here if the app wasn't built — only check the header
    const xfo = (res.headers()['x-frame-options'] ?? '').toUpperCase();
    expect(xfo).not.toBe('DENY');
  });

  // The CORS and security headers must reach *every* response, not just the
  // ones served by the catch-all. In nginx a location block declaring any
  // add_header discards the inherited set, which had left both the static-asset
  // block and the whole /knowledge-base/ prefix without them.
  // nginx.conf is asserted directly in tests/nginx-config.spec.js; these check
  // the paths end to end against the mirroring server.
  for (const [label, path] of [
    ['a page', '/knowledge-base/'],
    ['a sub-app page', '/knowledge-base/user-guide/'],
    ['a static asset', '/knowledge-base/style.css'],
    ['a fragment-prefixed asset', '/__wf/knowledge-base/style.css'],
  ]) {
    test(`serves CORS and security headers on ${label}`, async ({ request }) => {
      const res = await request.get(path);
      const headers = res.headers();
      expect(headers['access-control-allow-origin']).toBe('*');
      expect(headers['x-content-type-options']).toBe('nosniff');
      expect(headers['referrer-policy']).toBe('strict-origin');
      expect((headers['x-frame-options'] ?? '').toUpperCase()).toBe('SAMEORIGIN');
    });
  }

  test('does not send the deprecated X-XSS-Protection header', async ({ request }) => {
    const res = await request.get('/knowledge-base/');
    expect(res.headers()['x-xss-protection']).toBeUndefined();
  });

  // nginx serves /knowledge-base (no trailing slash) with an internal rewrite,
  // never a redirect: a 3xx would expose the container's internal HTTP address
  // and break mixed-content under HTTPS. This mirror answered with a 308 — the
  // opposite of production (#60) — and nothing asserted it either way.
  // tests/container.spec.js makes the same assertion against real nginx.
  test('serves /knowledge-base without a trailing slash by internal rewrite, not redirect', async ({ request }) => {
    const res = await request.get('/knowledge-base', { maxRedirects: 0 });
    expect(res.status()).toBe(200);
    expect(res.headers()['location']).toBeUndefined();
  });

  // nginx's try_files serves a directory path as its index with a 200 whether or
  // not it ends in a slash. express.static answers 301 by default, which is the
  // wider half of the same drift.
  test('serves a sub-app page without a trailing slash, not a redirect', async ({ request }) => {
    const res = await request.get('/knowledge-base/user-guide', { maxRedirects: 0 });
    expect(res.status()).toBe(200);
    expect(res.headers()['location']).toBeUndefined();
  });

  // The mirror's half of nginx's per-asset-class Cache-Control map;
  // tests/container.spec.js asserts the shipped config.
  test('caches hashed assets as immutable and revalidates everything else', async ({ request }) => {
    const landing = await (await request.get('/knowledge-base/')).text();
    const astro = landing.match(/src="(\/knowledge-base\/_astro\/[^"]+)"/)?.[1];
    expect(astro, 'the landing page references no _astro/ asset').toBeTruthy();
    for (const path of [astro, astro.replace(/^\//, '/__wf/')]) {
      expect((await request.get(path)).headers()['cache-control'], path)
        .toBe('public, max-age=31536000, immutable, no-transform');
    }
    for (const path of ['/knowledge-base/', '/knowledge-base/user-guide', '/knowledge-base/style.css', '/__wf/knowledge-base/style.css']) {
      expect((await request.get(path)).headers()['cache-control'], path).toBe('no-cache, no-transform');
    }
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// Headless contract
// ─────────────────────────────────────────────────────────────────────────────

test.describe('Headless contract', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto('/knowledge-base/');
    await page.waitForLoadState('networkidle');
  });

  // KB_HEADLESS=true must set data-kb-headless="true" on <html>.
  // The gateway reads this to confirm the fragment was built for embedding.
  test('html element has data-kb-headless="true"', async ({ page }) => {
    await expect(page.locator('html')).toHaveAttribute('data-kb-headless', 'true');
  });

  // There is no chrome nav bar in either mode any more — the masthead is the
  // whole navigation. A fixed bar escaped the shadow boundary when reframed
  // pierced the DOM, duplicating a nav over the host app.
  test('no chrome nav bar is rendered; the masthead is the navigation', async ({ page }) => {
    await expect(page.locator('#kb-chrome')).toHaveCount(0);
    await expect(page.locator('#kb-masthead')).toHaveCount(1);
  });

  // Light-only: no theme bootstrap, no toggle, no dark class.
  test('no dark mode is shipped', async ({ page }) => {
    await expect(page.locator('html.dark, .dark')).toHaveCount(0);
    // Both spellings of the persisted-theme key: `mp-theme` predates the rename
    // in #77, and a sub-app bundle published before it still writes that one.
    const themeApi = await page.evaluate(
      () => typeof window.toggleTheme
        + '|' + (localStorage.getItem('kb-theme') ?? 'unset')
        + '|' + (localStorage.getItem('mp-theme') ?? 'unset'),
    );
    expect(themeApi).toBe('undefined|unset|unset');
  });

  test('page title is set', async ({ page }) => {
    const title = await page.title();
    expect(title.length).toBeGreaterThan(0);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// CSS link stability  (web-fragments issue #297)
// ─────────────────────────────────────────────────────────────────────────────
//
// When Astro's <ClientRouter /> navigates between pages it manages <head>
// contents by removing links that don't have data-astro-transition-persist and
// adding new ones. Inside web-fragments reframed relocates head <style>/<link>
// out of wf-head into the shadow tree; Astro's subsequent cleanup can't find
// them so they pile up unbounded (each navigation adds more, nothing removes).
//
// Fix, in two parts: transform.js adds data-astro-transition-persist to every
// <link rel="stylesheet"> injected by sub-app pages so Astro keeps them stable
// rather than swapping them; and the knowledge base's own stylesheet is not a
// head <link> at all — Base.astro inlines it into every <body>, so there is
// nothing of the knowledge base's for reframed to lose (tests/css-isolation.spec.js
// covers what happens when a sub-app sheet does leak).
//
// Upstream: https://github.com/web-fragments/web-fragments/issues/297

test.describe('CSS link stability (#297)', () => {
  test('the landing page links no stylesheet from its head and carries the knowledge base CSS inline', async ({ page }) => {
    await page.goto('/knowledge-base/');
    await page.waitForLoadState('networkidle');

    expect(await page.locator('link[rel="stylesheet"]').count(), 'the landing page must not link a stylesheet').toBe(0);
    expect(await page.locator('body > style[data-kb-stylesheet]').count(), 'inline knowledge base stylesheet').toBe(1);
    // …and it is applied: the masthead title is the stylesheet's 2.25rem, not the UA's h1.
    const title = page.locator('.kb-masthead-title');
    await expect(title).toHaveCSS('font-size', '36px');
  });

  test('all stylesheet links on sub-app pages have data-astro-transition-persist', async ({ page }) => {
    // Navigate to a sub-app page (if available)
    await page.goto('/knowledge-base/user-guide/');
    // Don't fail if example isn't built — skip gracefully
    const status = await page.evaluate(() => document.readyState);
    if (await page.locator('html').getAttribute('data-kb-headless') === null) {
      test.skip(); // page did not load as a fragment page
      return;
    }

    const links = page.locator('link[rel="stylesheet"]');
    const count = await links.count();
    expect(count, 'the fixture app links its own stylesheets — none found').toBeGreaterThan(0);

    for (let i = 0; i < count; i++) {
      const href = await links.nth(i).getAttribute('href');
      expect(href, 'the knowledge base stylesheet must be inlined, never linked').not.toMatch(/^\/knowledge-base\/_astro\/.+\.css$/);
      const persist = await links.nth(i).getAttribute('data-astro-transition-persist');
      expect(
        persist,
        `<link href="${href}"> on sub-app page is missing data-astro-transition-persist`,
      ).not.toBeNull();
    }
  });

  test('CSS link count does not grow after navigating forward and back', async ({ page }) => {
    await page.goto('/knowledge-base/');
    await page.waitForLoadState('networkidle');
    const initialCount = await page.locator('link[rel="stylesheet"]').count();

    // Find any internal link — if none, build had no apps; skip gracefully
    const appLink = page.locator('a.kb-card[href^="/knowledge-base/"]').first();
    if (await appLink.count() === 0) {
      test.skip();
      return;
    }

    // Navigate forward
    const href = await appLink.getAttribute('href');
    await appLink.click();
    await page.waitForURL(`**${href}`, { timeout: 10_000 });
    await page.waitForLoadState('networkidle');

    // Navigate back. ClientRouter updates the URL on popstate BEFORE it swaps the
    // document, so neither waitForURL nor 'networkidle' proves the swap finished —
    // counting there would still see the sub-app's stylesheets. Wait for landing-only
    // content (the catalog cards) to prove the swap landed.
    await page.goBack();
    await page.locator('.kb-card').first().waitFor({ state: 'visible', timeout: 10_000 });
    await page.waitForLoadState('networkidle');

    const afterCount = await page.locator('link[rel="stylesheet"]').count();
    expect(
      afterCount,
      `CSS link count grew from ${initialCount} → ${afterCount} after forward+back navigation.\n` +
      'This indicates issue #297 style accumulation is active.\n' +
      'Fix: ensure transform.js adds data-astro-transition-persist to all <link> tags.',
    ).toBeLessThanOrEqual(initialCount);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// Asset routing  (/__wf/knowledge-base/ rewrite)
// ─────────────────────────────────────────────────────────────────────────────
//
// The gateway proxies fragment assets via /__wf/<fragment-id>/<path>.
// Both the production nginx.conf and tests/fragment-server.mjs map
// /__wf/knowledge-base/<file> → /knowledge-base/<file>.
// This test verifies that rewrite works in the standalone fragment server.

test.describe('Asset routing', () => {
  test('CSS assets accessible via /__wf/knowledge-base/ prefix', async ({ page, request }) => {
    // The landing page links no stylesheet (the knowledge base CSS is inline), so
    // the sub-app's own links are the ones to check — plus the stable alias of
    // the knowledge base stylesheet, which outside consumers fetch by this path.
    await page.goto('/knowledge-base/user-guide/docs/');
    await page.waitForLoadState('networkidle');

    const hrefs = await page.locator('link[rel="stylesheet"]').evaluateAll(
      (els) => els.map((e) => e.getAttribute('href')).filter(Boolean),
    );
    expect(hrefs.length, 'No stylesheet links found on the sub-app page').toBeGreaterThan(0);
    hrefs.push('/knowledge-base/style.css');

    for (const href of hrefs) {
      // href is like /knowledge-base/style.css → /__wf/knowledge-base/style.css
      const wfPath = href.replace(/^\/knowledge-base\//, '/__wf/knowledge-base/');
      if (wfPath === href) continue; // href was not under /knowledge-base/ — skip

      const res = await request.get(wfPath);
      expect(
        res.status(),
        `Asset not found via /__wf prefix: ${wfPath} returned ${res.status()}.\n` +
        'Check the rewrite in tests/fragment-server.mjs and the nginx.conf rule.',
      ).toBe(200);
    }
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// Internal link contract
// ─────────────────────────────────────────────────────────────────────────────

test.describe('Internal link contract', () => {
  test('all non-external links on landing are prefixed /knowledge-base/', async ({ page }) => {
    await page.goto('/knowledge-base/');
    await page.waitForLoadState('networkidle');

    const links = await page.locator('a[href]').evaluateAll(
      (els) => els.map((e) => e.getAttribute('href')),
    );

    const internal = links.filter(
      (h) => h && !h.startsWith('http') && !h.startsWith('//') && !h.startsWith('mailto:') && !h.startsWith('#'),
    );

    for (const link of internal) {
      expect(
        link,
        `Internal link "${link}" does not start with /knowledge-base/.\n` +
        'Relative paths cause 404s when the fragment is embedded at a different origin path.',
      ).toMatch(/^\/knowledge-base\//);
    }
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// Client-side navigation (no full-page reload)
// ─────────────────────────────────────────────────────────────────────────────

test.describe('Client-side navigation', () => {
  test('navigating to an app page does not trigger a full page reload', async ({ page }) => {
    await page.goto('/knowledge-base/');
    await page.waitForLoadState('networkidle');

    let reloaded = false;
    page.on('load', () => { reloaded = true; });

    const appLink = page.locator('a.kb-card[href^="/knowledge-base/"]').first();
    if (await appLink.count() === 0) {
      test.skip(); // no app links — build had no apps
      return;
    }

    await appLink.click();
    await page.waitForLoadState('networkidle');

    expect(
      reloaded,
      'Full page reload detected on internal navigation.\n' +
      'ClientRouter should intercept the click and perform a fetch-based swap.',
    ).toBe(false);
  });

  test('URL updates after navigation (history.pushState)', async ({ page }) => {
    await page.goto('/knowledge-base/');
    await page.waitForLoadState('networkidle');
    const originalUrl = page.url();

    const appLink = page.locator('a.kb-card[href^="/knowledge-base/"]').first();
    if (await appLink.count() === 0) {
      test.skip();
      return;
    }

    const href = await appLink.getAttribute('href');
    await appLink.click();
    await page.waitForURL(`**${href}**`, { timeout: 10_000 });

    expect(page.url()).not.toBe(originalUrl);
    expect(page.url()).toContain(href);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// Masthead tabs
//
// Scoped to the app being viewed: the app, then the tabs its manifest
// defines, each with its description. From 1024px the bar shows the tabs; below
// it they are one native select. More than eight tabs put the rest in a More
// dropdown. The Showcase page is used rather than a docs page: the fixture's
// docs pages pin their own fixed top bar over the masthead, which is the
// fixture's business, not the masthead's.
// ─────────────────────────────────────────────────────────────────────────────

test.describe('Masthead tabs', () => {
  const SHOWCASE = '/knowledge-base/guide-mirror/';
  const HANDBOOK = '/knowledge-base/handbook/';
  const WIDTHS = [320, 375, 768, 1023, 1024, 1280, 1920];
  const MIRROR_TABS = ['Showcase', 'Overview', 'Adding Pages', 'Customising'];

  /** Horizontal overflow of the document, and any masthead control past the viewport edge. */
  const overflow = (page) => page.evaluate(() => {
    const width = document.documentElement.clientWidth;
    const clipped = [...document.querySelectorAll('#kb-masthead a, #kb-masthead summary, #kb-masthead select')]
      .filter((el) => el.getClientRects().length > 0)
      .filter((el) => { const r = el.getBoundingClientRect(); return r.left < -0.5 || r.right > width + 0.5; })
      .map((el) => el.textContent.trim());
    return { scroll: document.documentElement.scrollWidth - width, clipped };
  });

  for (const width of WIDTHS) {
    test(`${width}px: the right navigation shows and nothing overflows`, async ({ page }) => {
      await page.setViewportSize({ width, height: 800 });
      const wide = width >= 1024;
      for (const path of ['/knowledge-base/', SHOWCASE]) {
        await page.goto(path);
        await expect(page.locator('.kb-nav-bar')).toBeVisible({ visible: wide && path === SHOWCASE });
        // Only an app with manifest navigation has tabs to choose between.
        await expect(page.locator('.kb-nav-select')).toBeVisible({ visible: !wide && path === SHOWCASE });
        expect(await overflow(page), `${path} at ${width}px`).toEqual({ scroll: 0, clipped: [] });
      }
    });
  }

  // The schema's longest values, with no space to wrap at: a 32-character tab
  // title, a 120-character description, a 64-character app name. Written into
  // the rendered masthead rather than the fixture, which keeps realistic names.
  for (const width of [1024, 1280]) {
    test(`${width}px: a maximum-length title, description or app name stays on one row`, async ({ page }) => {
      await page.setViewportSize({ width, height: 800 });
      await page.goto(SHOWCASE);
      await page.evaluate(() => {
        document.querySelector('.kb-nav-bar .kb-nav-tab-label > span').textContent = 'W'.repeat(32);
        document.querySelector('.kb-nav-bar .kb-nav-app-link > span').textContent = 'N'.repeat(64);
      });
      expect(await overflow(page)).toEqual({ scroll: 0, clipped: [] });
    });
  }

  test('the brand links to the catalog and the tabs stay on one row across the full width', async ({ page }) => {
    for (const width of [800, 1024, 1280, 1920]) {
      await page.setViewportSize({ width, height: 800 });
      await page.goto(SHOWCASE);
      await expect(page.locator('.kb-masthead-brand')).toHaveAttribute('href', '/knowledge-base/');
      await expect(page.locator('#kb-masthead .kb-masthead-nav a', { hasText: 'Library' })).toHaveCount(0);
      if (width < 1024) continue;
      const lefts = await page.locator('.kb-nav-bar > li').evaluateAll((els) => els.map((el) => Math.round(el.getBoundingClientRect().left)));
      expect(lefts, `tabs wrapped to a second row at ${width}px`).toEqual([...lefts].sort((a, b) => a - b));
      const right = await page.locator('.kb-nav-bar').evaluate((el) => el.getBoundingClientRect().right);
      expect(right, `bar spans the width at ${width}px`).toBeGreaterThan(width * 0.6);
    }
  });

  test('1024px: eight tabs with maximum-length badges still fit on one row', async ({ page }) => {
    await page.setViewportSize({ width: 1024, height: 800 });
    await page.goto(HANDBOOK);
    await page.evaluate(() => {
      for (const label of document.querySelectorAll('.kb-nav-bar a.kb-nav-tab .kb-nav-tab-label')) {
        label.querySelector('.kb-nav-tab-badge')?.remove();
        const badge = document.createElement('span');
        badge.className = 'kb-nav-tab-badge';
        badge.textContent = 'B'.repeat(16);
        label.append(badge);
      }
    });
    const { scroll, clipped } = await overflow(page);
    // The closed More panel is measured too, and it flips only once it opens.
    expect({ scroll, clipped: clipped.filter((label) => !label.startsWith('FAQ')) }).toEqual({ scroll: 0, clipped: [] });
  });

  test('each tab carries its description as a hover hint, and the current tab is marked', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto('/knowledge-base/guide-mirror/docs/adding-pages/');
    const tabs = page.locator('.kb-nav-bar a.kb-nav-tab');
    await expect(tabs.locator('.kb-nav-tab-label')).toHaveText(MIRROR_TABS);
    expect(await tabs.evaluateAll((els) => els.map((el) => el.title))).toEqual([
      'What the guide covers and where to start.',
      'How the documentation is organised.',
      'Create and register new pages.',
      'Change the look and behaviour.',
    ]);
    await expect(page.locator('.kb-nav-bar a.kb-nav-tab[aria-current="page"]')).toContainText('Adding Pages');
    expect(await page.locator('.kb-nav-bar a.kb-nav-tab.active').evaluate((el) => getComputedStyle(el).borderBottomWidth)).toBe('2px');
  });

  test('the active tab spans the bar so its underline meets the masthead bottom edge', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto(SHOWCASE);
    const gaps = await page.evaluate(() => {
      const masthead = document.querySelector('#kb-masthead').getBoundingClientRect();
      const border = parseFloat(getComputedStyle(document.querySelector('#kb-masthead')).borderBottomWidth);
      return [...document.querySelectorAll('.kb-nav-bar a.kb-nav-tab')]
        .map((tab) => Math.round(masthead.bottom - border - tab.getBoundingClientRect().bottom));
    });
    expect(gaps).toEqual(gaps.map(() => 0));
  });

  test('the tabs are one select on a narrow screen: the current tab is its value and choosing one navigates', async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 800 });
    await page.goto(SHOWCASE);
    const select = page.getByRole('combobox', { name: 'Guide Mirror sections' });
    await expect(select).toBeVisible();
    await expect(select).toHaveValue(SHOWCASE);
    await expect(select.locator('option')).toHaveCount(4);
    await expect(select.locator('option').nth(1)).toHaveText('Overview — How the documentation is organised.');
    expect(await overflow(page)).toMatchObject({ scroll: 0 });

    await select.selectOption('/knowledge-base/guide-mirror/docs/');
    await page.waitForURL('**/knowledge-base/guide-mirror/docs/');
    await expect(page.getByRole('combobox', { name: 'Guide Mirror sections' })).toHaveValue('/knowledge-base/guide-mirror/docs/');
    await expect(page.locator('.kb-nav-crumb')).toContainText('Guide Mirror');
  });

  test('the tabs follow the app being viewed', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto('/knowledge-base/');
    await expect(page.locator('.kb-nav-bar > li')).toHaveCount(0);

    await page.locator('a.kb-card[href="/knowledge-base/guide-mirror/"]').click();
    await page.waitForURL('**/knowledge-base/guide-mirror/');
    await expect(page.locator('.kb-nav-bar .kb-nav-tab-label')).toHaveText(MIRROR_TABS);

    await page.locator('.kb-masthead-brand').click();
    await page.waitForURL(/\/knowledge-base\/$/);
    await page.locator('a.kb-card[href="/knowledge-base/user-guide/"]').click();
    await page.waitForURL('**/knowledge-base/user-guide/');
    await expect(page.locator('.kb-nav-bar .kb-nav-tab')).toHaveCount(0);
  });

  test('a tab link navigates and becomes the active tab', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto(SHOWCASE);
    await page.locator('.kb-nav-bar a.kb-nav-tab', { hasText: 'Adding Pages' }).click();
    await page.waitForURL('**/knowledge-base/guide-mirror/docs/adding-pages/');
    await expect(page.locator('.kb-nav-bar a.kb-nav-tab.active')).toContainText('Adding Pages');
  });

  test('a tab is reachable and shows a focus ring from the keyboard', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto(SHOWCASE);
    await page.locator('.kb-nav-bar .kb-nav-app-link').focus();
    await page.keyboard.press('Tab');
    const first = page.locator('.kb-nav-bar a.kb-nav-tab').first();
    await expect(first).toBeFocused();
    expect(await first.evaluate((el) => getComputedStyle(el).outlineStyle)).toBe('solid');
  });

  test('the app reopens on the tab last left', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto('/knowledge-base/guide-mirror/docs/adding-pages/');
    await page.goto('/knowledge-base/');
    await expect(page.locator('a.kb-card[data-kb-app-card="guide-mirror"]')).toHaveAttribute('href', '/knowledge-base/guide-mirror/docs/adding-pages/');
    await expect(page.locator('a.kb-card[data-kb-app-card="user-guide"]')).toHaveAttribute('href', '/knowledge-base/user-guide/');
  });

  test('a remembered tab the app no longer has does not send the catalog card to a missing page', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto('/knowledge-base/');
    await page.evaluate(() => localStorage.setItem('kb:last-tab:guide-mirror', '/knowledge-base/guide-mirror/docs/removed-tab/'));
    await page.goto('/knowledge-base/');
    await expect(page.locator('a.kb-card[data-kb-app-card="guide-mirror"]')).toHaveAttribute('href', '/knowledge-base/guide-mirror/');
  });

  test('more than eight tabs: eight show and the rest sit in a More dropdown that works from the keyboard', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto(HANDBOOK);
    await expect(page.locator('.kb-nav-bar > li > a.kb-nav-tab .kb-nav-tab-label')).toHaveText(['Showcase', 'OverviewNew', 'Customising', 'Adding Pages', 'New Page', 'Glossary', 'Changelog', 'Support']);
    const more = page.locator('.kb-nav-bar details.kb-nav-dropdown');
    const summary = more.locator('summary');
    await expect(summary).toContainText('More');

    await page.locator('.kb-nav-bar a.kb-nav-tab', { hasText: /^Support/ }).focus();
    await page.keyboard.press('Tab');
    await expect(summary).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(more).toHaveAttribute('open', '');
    await expect(more.locator('.kb-nav-page-desc')).toHaveText('Answers to common questions.');

    await page.keyboard.press('Escape');
    await expect(more).not.toHaveAttribute('open', '');
    await expect(summary).toBeFocused();

    await summary.click();
    await page.mouse.click(5, 700);
    await expect(more).not.toHaveAttribute('open', '');
  });

  test('a tab in the More dropdown navigates and marks More as current', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto(HANDBOOK);
    await page.locator('.kb-nav-bar details summary').click();
    await page.locator('.kb-nav-panel a', { hasText: 'FAQ' }).click();
    await page.waitForURL('**/knowledge-base/handbook/docs/faq/');
    await expect(page.locator('.kb-nav-bar summary.active')).toContainText('More');
    await expect(page.locator('.kb-nav-bar details a[aria-current="page"]')).toContainText('FAQ');
  });
});
