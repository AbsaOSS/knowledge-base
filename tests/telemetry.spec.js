import { test, expect } from '@playwright/test';
import { gotoBoundFragment, waitForFragmentReady } from './support/fragment.js';

const records = (page) => page.evaluate(() => window.__kbTelemetryTest.events);
const readiness = (page) => page.evaluate(() => window.__kbTelemetryTest.readiness);
const fragmentFrames = (page) => page.frames().filter((frame) => frame.name() === 'wf:knowledge-base');

test('a direct nested landing records one initial page open without a card click', async ({ page }) => {
  await gotoBoundFragment(page, '/knowledge-base/user-guide/docs/customising/?filter=private#example');
  await expect.poll(() => readiness(page)).toEqual(['ready']);
  const scenarios = () => records(page).then(events => events
    .filter(({ payload }) => payload?.scenarioName === 'kb-page-open').map(({ payload }) => payload));
  await expect.poll(scenarios).toHaveLength(1);
  expect((await scenarios())[0]).toMatchObject({
    status: 'success', route: '/knowledge-base/:app/*',
    metadata: { app: 'user-guide', page: 'docs/customising', navigationType: 'initial' },
    stepCount: 0,
  });
  expect((await records(page)).filter(({ payload }) => payload?.eventName === 'kb-app-card-clicked')).toEqual([]);
  const [frame] = fragmentFrames(page);
  await frame.evaluate(() => document.dispatchEvent(new Event('astro:page-load')));
  expect(await scenarios()).toHaveLength(1);
});

test('nested documents carry distinct canonical identities and in-app navigation types', async ({ page }) => {
  await gotoBoundFragment(page, '/knowledge-base/user-guide/');
  await expect.poll(() => readiness(page)).toEqual(['ready']);
  const scenarios = () => records(page).then(events => events
    .filter(({ payload }) => payload?.scenarioName === 'kb-page-open').map(({ payload }) => payload));
  await page.locator('a[href="/knowledge-base/user-guide/docs/"]').first().click();
  await expect.poll(scenarios).toHaveLength(2);
  const [frame] = fragmentFrames(page);
  await frame.evaluate(() => document.body.append(Object.assign(document.createElement('a'), {
    id: 'kb-test-nested', href: '/knowledge-base/user-guide/docs/customising/?filter=private#example', textContent: 'Next',
  })));
  await page.locator('#kb-test-nested').click();
  await expect.poll(scenarios).toHaveLength(3);
  const [initial, docs, customising] = await scenarios();
  expect(initial.metadata).toEqual({ app: 'user-guide', page: '/', navigationType: 'initial' });
  expect(docs).toMatchObject({
    route: '/knowledge-base/:app/*',
    metadata: { app: 'user-guide', page: 'docs', fromApp: 'user-guide', navigationType: 'in-app' },
  });
  expect(customising).toMatchObject({
    route: '/knowledge-base/:app/*',
    metadata: { app: 'user-guide', page: 'docs/customising', fromApp: 'user-guide', navigationType: 'in-app' },
  });
});

test('reports shell readiness once per activation and records no page views of its own', async ({ page }) => {
  await gotoBoundFragment(page);
  await expect.poll(() => readiness(page)).toEqual(['ready']);
  const [frame] = fragmentFrames(page);
  await frame.evaluate(() => document.dispatchEvent(new Event('astro:page-load')));

  await page.locator('a.kb-card[href="/knowledge-base/user-guide/"]').click();
  await expect.poll(async () => (await readiness(page)).length).toBe(2);
  await page.locator('a.kb-masthead-link').filter({ hasText: 'Library' }).click();
  await expect.poll(async () => (await readiness(page)).length).toBe(3);
  await page.locator('a.kb-card[href="/knowledge-base/user-guide/"]').click();
  await expect.poll(async () => (await readiness(page)).length).toBe(4);
  expect(fragmentFrames(page)).toEqual([frame]);
  await page.locator('#host-nav-home').click();
  await expect.poll(() => fragmentFrames(page).length).toBe(0);
  await page.locator('#host-nav-kb').click();
  await waitForFragmentReady(page);
  // The adapter hears exactly one outcome per page activation, never a duplicate.
  await expect.poll(() => readiness(page)).toEqual(Array(5).fill('ready'));
  const initial = (await records(page)).filter(({ payload }) => payload?.scenarioName === 'kb-page-open' &&
    payload.metadata?.navigationType === 'initial');
  expect(initial.map(({ payload }) => payload.metadata)).toEqual([
    { page: '/', navigationType: 'initial' }, { page: '/', navigationType: 'initial' },
  ]);
  expect((await records(page)).filter((record) => record.payload?.eventName !== 'kb-app-card-clicked' &&
    record.payload?.scenarioName !== 'kb-page-open')).toEqual([]);
});

test.describe('Opening a page', () => {
  const pageOpens = async (page) => (await records(page))
    .filter((record) => record.payload?.scenarioName === 'kb-page-open')
    .map((record) => record.payload)
    .filter(({ metadata }) => metadata?.navigationType !== 'initial');
  const outcomes = async (page) => (await pageOpens(page))
    .map(({ status, reason, metadata }) => [status, reason ?? null, metadata?.app ?? null]);
  const fetchOf = (slug) => (url) => url.pathname.endsWith(`/knowledge-base/${slug}/`);
  const holdFetch = async (page, slug) => {
    const held = [];
    await page.route(fetchOf(slug), (route) => {
      if (route.request().resourceType() !== 'fetch') return route.continue();
      held.push(route);
    });
    return held;
  };

  test.beforeEach(async ({ page }) => {
    await gotoBoundFragment(page);
    await expect.poll(() => readiness(page)).toEqual(['ready']);
  });

  test('records each page opened with its app, route template and steps', async ({ page }) => {
    await page.locator('a.kb-card[href="/knowledge-base/user-guide/"]').click();
    await expect.poll(async () => (await pageOpens(page)).length).toBe(1);
    await page.locator('a.kb-masthead-link').filter({ hasText: 'Library' }).click();
    await expect.poll(async () => (await pageOpens(page)).length).toBe(2);

    const [doc, library] = await pageOpens(page);
    expect(doc).toMatchObject({
      status: 'success', route: '/knowledge-base/:app/',
      metadata: { app: 'user-guide', page: '/', navigationType: 'app-entry' },
    });
    expect(doc.metadata?.fromApp).toBeUndefined();
    expect(doc.steps.map((step) => step.name)).toEqual(expect.arrayContaining(['fetch', 'render']));
    expect(library).toMatchObject({
      status: 'success', route: '/knowledge-base/',
      metadata: { page: '/', fromApp: 'user-guide', navigationType: 'library' },
    });
    expect(library.metadata?.app).toBeUndefined();
  });

  test('cross-app entry and history revisits describe destinations without hash/no-op events', async ({ page }) => {
    await page.locator('a.kb-card[href="/knowledge-base/user-guide/"]').click();
    await expect.poll(async () => (await pageOpens(page)).length).toBe(1);
    const [frame] = fragmentFrames(page);
    await frame.evaluate(() => {
      window.__kbTestNoopLoaded = false;
      document.addEventListener('astro:page-load', () => { window.__kbTestNoopLoaded = true; }, { once: true });
      document.body.append(Object.assign(document.createElement('a'), {
        id: 'kb-test-noop', href: '/knowledge-base/user-guide/', textContent: 'Same page',
      }));
    });
    await page.locator('#kb-test-noop').click();
    // Astro reloads a same-page link without a hash, replacing the injected links.
    await expect.poll(() => frame.evaluate(() => window.__kbTestNoopLoaded)).toBe(true);
    expect(await pageOpens(page)).toHaveLength(1);
    await frame.evaluate(() => document.body.append(Object.assign(document.createElement('a'), {
      id: 'kb-test-hash', href: '/knowledge-base/user-guide/#example', textContent: 'Hash only',
    })));
    await page.locator('#kb-test-hash').click();
    expect(await pageOpens(page)).toHaveLength(1);
    await frame.evaluate(() => document.body.append(Object.assign(document.createElement('a'), {
      id: 'kb-test-cross-app', href: '/knowledge-base/guide-mirror/docs/', textContent: 'Other app',
    })));
    await page.locator('#kb-test-cross-app').click();
    await expect.poll(async () => (await pageOpens(page)).length).toBe(2);
    expect((await pageOpens(page))[1]).toMatchObject({
      route: '/knowledge-base/:app/*',
      metadata: { app: 'guide-mirror', page: 'docs', fromApp: 'user-guide', navigationType: 'app-entry' },
    });
    await page.goBack();
    await expect.poll(async () => (await pageOpens(page)).length).toBe(3);
    expect((await pageOpens(page))[2]).toMatchObject({
      route: '/knowledge-base/:app/',
      metadata: { app: 'user-guide', page: '/', fromApp: 'guide-mirror', navigationType: 'app-entry' },
    });
    await page.goForward();
    await expect.poll(async () => (await pageOpens(page)).length).toBe(4);
    expect((await pageOpens(page))[3]).toMatchObject({
      route: '/knowledge-base/:app/*',
      metadata: { app: 'guide-mirror', page: 'docs', fromApp: 'user-guide', navigationType: 'app-entry' },
    });
  });

  test('missing destination identity fails explicitly without inventing a page', async ({ page }) => {
    await page.route(fetchOf('user-guide'), async (route) => {
      if (route.request().resourceType() !== 'fetch') return route.continue();
      const response = await route.fetch();
      await route.fulfill({ response, body: (await response.text())
        .replace(/<meta\b[^>]*name="kb-telemetry-page"[^>]*>/g, '') });
    });
    const warnings = [];
    page.on('console', message => {
      if (message.type() === 'warning') warnings.push(message.text());
    });
    await page.locator('a.kb-card[href="/knowledge-base/user-guide/"]').click();
    await expect.poll(() => outcomes(page)).toEqual([['failure', 'invalid-page-identity', null]]);
    expect(warnings).toContain('[KB telemetry] Missing or invalid page identity');
    await expect.poll(async () => (await readiness(page)).length).toBe(2);
  });

  test('an answer Astro cannot use records a browser fallback', async ({ page }) => {
    const received = [];
    await page.exposeFunction('__kbTelemetryRecord', (record) => received.push(record));
    await page.route(fetchOf('user-guide'), (route) => route.request().resourceType() === 'fetch'
      ? route.fulfill({ status: 200, contentType: 'text/plain', body: 'not a page' })
      : route.continue());
    await page.locator('a.kb-card[href="/knowledge-base/user-guide/"]').click();
    await expect.poll(() => received
      .filter(({ payload }) => payload.scenarioName === 'kb-page-open')
      .filter(({ payload }) => payload.metadata?.navigationType !== 'initial')
      .map(({ payload }) => [payload.status, payload.reason]))
      .toEqual([['incomplete', 'browser-fallback']]);
  });

  test('a second click before the page arrives abandons the first', async ({ page }) => {
    const held = await holdFetch(page, 'user-guide');
    await page.locator('a.kb-card[href="/knowledge-base/user-guide/"]').click();
    await expect.poll(() => held.length).toBe(1);
    await page.locator('a.kb-card[href="/knowledge-base/guide-mirror/"]').click();
    await expect.poll(() => outcomes(page)).toEqual([
      ['abandoned', 'superseded', null],
      ['success', null, 'guide-mirror'],
    ]);
  });

  test('a loader that throws records a failure, and the next page still opens', async ({ page }) => {
    const [frame] = fragmentFrames(page);
    // Capturing, so it runs before the knowledge base's listener, which then wraps this loader.
    await frame.evaluate(() => document.addEventListener('astro:before-preparation', (event) => {
      event.loader = () => Promise.reject(new Error('loader-bug'));
    }, { capture: true, once: true }));
    await page.locator('a.kb-card[href="/knowledge-base/user-guide/"]').click();
    await expect.poll(() => outcomes(page)).toEqual([['failure', 'loader-error', null]]);
    await page.locator('a.kb-card[href="/knowledge-base/guide-mirror/"]').click();
    await expect.poll(() => outcomes(page)).toEqual([
      ['failure', 'loader-error', null],
      ['success', null, 'guide-mirror'],
    ]);
  });

  test('a link out of the knowledge base records no page open', async ({ page }) => {
    const held = [];
    await page.route((url) => url.pathname === '/elsewhere/', (route) => {
      if (route.request().resourceType() !== 'fetch') return route.continue();
      held.push(route);
    });
    const [frame] = fragmentFrames(page);
    await frame.evaluate(() => document.body.append(
      Object.assign(document.createElement('a'), { id: 'kb-test-out', href: '/elsewhere/', textContent: 'Out' })));
    await page.locator('#kb-test-out').click();
    await expect.poll(() => held.length).toBe(1);
    await page.locator('a.kb-card[href="/knowledge-base/guide-mirror/"]').click();
    await expect.poll(() => outcomes(page)).toEqual([['success', null, 'guide-mirror']]);
  });
});

test.describe('Library card clicks', () => {
  const cardClicks = async (page) => (await records(page))
    .filter((record) => record.payload?.eventName === 'kb-app-card-clicked');

  test('middle clicks record one card event; right clicks record none', async ({ page }) => {
    await gotoBoundFragment(page);
    await expect.poll(() => readiness(page)).toEqual(['ready']);
    const card = page.locator('a.kb-card[href="/knowledge-base/user-guide/"]');
    await card.dispatchEvent('auxclick', { button: 2, bubbles: true });
    await card.click({ button: 'middle' });
    await expect.poll(async () => (await cardClicks(page)).length).toBe(1);
    expect((await cardClicks(page))[0].payload.metadata).toEqual({ app: 'user-guide' });
  });

  test('each click records the app it opens, once, also after the Library was swapped back in', async ({ page }) => {
    await gotoBoundFragment(page);
    await expect.poll(() => readiness(page)).toEqual(['ready']);
    await page.locator('a.kb-card[href="/knowledge-base/user-guide/"]').click();
    await expect.poll(async () => (await cardClicks(page)).length).toBe(1);
    await page.locator('a.kb-masthead-link').filter({ hasText: 'Library' }).click();
    await page.locator('a.kb-card[href="/knowledge-base/guide-mirror/"]').click();
    await expect.poll(async () => (await cardClicks(page)).length).toBe(2);
    await expect(page.locator('.kb-masthead--compact')).toBeVisible();

    const [first, second] = await cardClicks(page);
    expect(first).toMatchObject({
      eventType: 'com.kb-test.bi',
      payload: { application: 'knowledge-base', metadata: { app: 'user-guide' } },
    });
    expect(second.payload.metadata).toEqual({ app: 'guide-mirror' });
  });

  test('a deep link and masthead links record no card click', async ({ page }) => {
    await gotoBoundFragment(page, '/knowledge-base/user-guide/');
    await expect.poll(() => readiness(page)).toEqual(['ready']);
    await page.locator('a.kb-masthead-link').filter({ hasText: 'Library' }).click();
    await expect.poll(() => readiness(page)).toEqual(['ready', 'ready']);
    expect(await cardClicks(page)).toEqual([]);
  });
});

for (const mode of ['missing', 'disabled', 'custom-disabled', 'custom-omitted', 'invalid']) {
  test(`${mode} browser configuration preserves navigation and shell readiness`, async ({ page }) => {
    await gotoBoundFragment(page);
    await expect.poll(() => readiness(page)).toEqual(['ready']);
    await expect.poll(async () => (await records(page))
      .some(({ payload }) => payload?.scenarioName === 'kb-page-open')).toBe(true);
    await page.route((url) => /\/(?:__wf\/)?knowledge-base(?:\/|$)/.test(url.pathname), async (route) => {
      if (route.request().resourceType() !== 'fetch') return route.continue();
      // The gateway selects wf-* output using the browser's Sec-Fetch headers.
      const response = await route.fetch({
        headers: {
          ...await route.request().allHeaders(),
          'sec-fetch-dest': 'empty',
          'sec-fetch-mode': 'cors',
          'sec-fetch-site': 'same-origin',
        },
      });
      if (!response.headers()['content-type']?.includes('text/html')) {
        return route.fulfill({ response });
      }
      const html = await response.text();
      const body = html.replace(/<meta name="kb-telemetry" content="[^"]*"\s*\/?>/, (meta) => {
        if (mode === 'missing') return '';
        if (mode === 'invalid') return '<meta name="kb-telemetry" content="{invalid">';
        if (mode === 'custom-disabled') return meta.replace('&quot;customEnabled&quot;:true', '&quot;customEnabled&quot;:false');
        if (mode === 'custom-omitted') return meta.replace('&quot;customEnabled&quot;:true,', '');
        return meta.replace('&quot;enabled&quot;:true', '&quot;enabled&quot;:false');
      });
      expect(body).not.toBe(html);
      await route.fulfill({ response, body });
    });
    await page.locator('#host-nav-home').click();
    await expect.poll(() => fragmentFrames(page).length).toBe(0);
    await page.evaluate(() => { window.__kbTelemetryTest.readiness.length = 0; });
    const beforeRemount = (await records(page)).length;
    await page.locator('#host-nav-kb').click();
    await waitForFragmentReady(page);
    await expect.poll(() => readiness(page)).toEqual(['ready']);
    expect((await records(page)).length).toBe(beforeRemount);
    await page.locator('a.kb-card[href="/knowledge-base/user-guide/"]').click();
    await expect(page.locator('.kb-masthead--compact')).toBeVisible();
    await expect.poll(() => readiness(page)).toEqual(['ready', 'ready']);
    expect((await records(page)).length).toBe(beforeRemount);
  });
}
