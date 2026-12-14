// playwright.config.js
import { defineConfig, devices } from '@playwright/test';

/**
 * E2E config for the knowledge-base embedded as a web fragment.
 *
 * Two servers are started automatically (no external data-gateway needed):
 *   1. :3000  knowledge-base — built from the local prebuilt docs example
 *             (setup-test-apps → build:headless) and served by tests/fragment-server.mjs
 *             (mirrors the production nginx rewrites; astro preview does not).
 *   2. :4201  host gateway   — tests/host/server.mjs, a minimal "wrapping
 *             web-fragment application" that proxies/embeds the :3000 fragment.
 *
 * Tests drive the HOST origin (:4201); the fragment is reached through it on a
 * single origin, exactly as in production.
 */

/** How the :3000 fragment is built, here and in playwright.config.ci.js. */
export const FRAGMENT_BUILD_ENV = {
  KB_TELEMETRY: 'true',
  KB_TELEMETRY_CONFIG: 'tests/fixtures/telemetry/enabled.json',
  KB_SHELL_ADAPTER: 'tests/fixtures/shell/kb-shell.mjs',
};

export default defineConfig({
  testDir: './tests',
  // Each of these targets a different server and has its own config:
  //   standalone.spec.js → the fragment server on :3000 (playwright.config.ci.js)
  //   container.spec.js  → the real nginx image     (playwright.config.docker.js)
  // This embedded config drives the host gateway on :4201, so exclude both.
  testIgnore: ['**/standalone.spec.js', '**/container.spec.js'],
  fullyParallel: false, // fragments share DOM/history — keep navigation sequential
  retries: process.env.CI ? 1 : 0,
  workers: 1,
  reporter: [['list'], ['html', { open: 'never' }]],
  timeout: 30_000,

  use: {
    baseURL: 'http://localhost:4201',
    screenshot: 'only-on-failure',
    video: 'retain-on-failure',
    trace: 'retain-on-failure',
    navigationTimeout: 15_000,
    actionTimeout: 10_000,
  },

  webServer: [
    {
      // Generate the hermetic registry, build the fragment from the prebuilt
      // docs example, then serve it on :3000.
      command: 'node scripts/setup-test-apps.mjs && npm run build:headless && npm run serve:test',
      env: FRAGMENT_BUILD_ENV,
      port: 3000,
      // Never reuse: a server already on :3000 may have been built without FRAGMENT_BUILD_ENV.
      reuseExistingServer: false,
      timeout: 240_000,
      stdout: 'pipe',
      stderr: 'pipe',
    },
    {
      // The wrapping web-fragment host (gateway). Proxies :3000 onto its origin.
      command: 'node tests/host/server.mjs',
      port: 4201,
      reuseExistingServer: !process.env.CI,
      timeout: 30_000,
      stdout: 'pipe',
      stderr: 'pipe',
    },
    {
      // The same host with server-side piercing on — how a production Angular
      // SSR gateway embeds the fragment. The first page then arrives as SSR
      // markup that reframed adopts and portals, a different starting point
      // for the ClientRouter than client rendering; the docs pages losing
      // their CSS on the first navigation only ever happened here.
      command: 'node tests/host/server.mjs',
      env: { HOST_PORT: '4202', KB_PIERCING: 'true' },
      port: 4202,
      reuseExistingServer: !process.env.CI,
      timeout: 30_000,
      stdout: 'pipe',
      stderr: 'pipe',
    },
  ],

  // Every embedded test runs against both hosts.
  projects: [
    {
      name: 'chromium',
      use: { ...devices['Desktop Chrome'] },
    },
    {
      name: 'chromium-pierced',
      use: { ...devices['Desktop Chrome'], baseURL: 'http://localhost:4202' },
    },
  ],
});
