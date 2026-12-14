// @ts-check
import { BASE_PATH } from '../utils/config.js';

/** @typedef {import('astro:transitions/client').TransitionBeforePreparationEvent} PreparationEvent */
/** @typedef {import('astro:transitions/client').TransitionBeforeSwapEvent} SwapEvent */
/** @typedef {{ app?: string, page: string }} PageIdentity */

const INITIAL = Symbol.for('knowledge-base.telemetry.initial-page');

/** @param {Document} doc @returns {PageIdentity | undefined} */
function pageIdentity(doc) {
  const content = doc.querySelector('meta[name="kb-telemetry-page"]')?.getAttribute('content');
  if (!content) return undefined;
  try {
    const value = JSON.parse(content);
    if (value && typeof value.page === 'string' &&
        (value.app === undefined || typeof value.app === 'string')) {
      return value.app ? { app: value.app, page: value.page } : { page: value.page };
    }
  } catch {
    // The caller reports a missing/invalid identity when settling the page.
  }
  return undefined;
}

/** @param {PageIdentity | undefined} page */
function routeTemplate(page) {
  if (!page?.app) return `${BASE_PATH}/`;
  return page.page === '/' ? `${BASE_PATH}/:app/` : `${BASE_PATH}/:app/*`;
}

/** @param {string} pathname */
function destinationRouteTemplate(pathname) {
  const segments = pathname.slice(BASE_PATH.length).split('/').filter(Boolean);
  if (segments.length === 0) return `${BASE_PATH}/`;
  return segments.length === 1 ? `${BASE_PATH}/:app/` : `${BASE_PATH}/:app/*`;
}

/**
 * @param {Window & typeof globalThis} win
 * @param {Document} doc
 * @param {import('@absaoss-cps/ui-watchtower').UwtTelemetry} telemetry
 * @param {number} startedAt
 */
export function startPageOpenTelemetry(win, doc, telemetry, startedAt) {
  /** @type {{ scenario: import('@absaoss-cps/ui-watchtower').UwtScenario, signal?: AbortSignal, swapped: boolean, initial: boolean, from?: PageIdentity } | undefined} */
  let opening;
  if (!Reflect.get(win, INITIAL)) {
    // Retained through HMR/disposal, but a genuine new fragment realm starts anew.
    Reflect.set(win, INITIAL, true);
    opening = {
      scenario: telemetry.scenarios.start({
        name: 'kb-page-open', route: routeTemplate(pageIdentity(doc)), startedAt,
        metadata: { navigationType: 'initial', ...pageIdentity(doc) },
      }),
      swapped: true, initial: true,
    };
  }

  /** @param {Document} destination */
  const describe = (destination) => {
    if (!opening) return false;
    const page = pageIdentity(destination);
    if (!page) return false;
    const navigationType = opening.initial ? 'initial' : !page.app ? 'library' :
      page.app === opening.from?.app ? 'in-app' : 'app-entry';
    opening.scenario.setData({ ...page, navigationType });
    return true;
  };

  const pageLoad = () => {
    if (!opening?.swapped) return;
    const { scenario } = opening;
    const valid = describe(doc);
    opening = undefined;
    if (!valid) {
      win.console.warn('[KB telemetry] Missing or invalid page identity');
      scenario.fail({ reason: 'invalid-page-identity' });
    } else {
      scenario.complete();
    }
  };

  /** @param {Event} event */
  const prepare = (event) => {
    const preparation = /** @type {PreparationEvent} */ (event);
    const path = preparation.to.pathname;
    if (path !== BASE_PATH && !path.startsWith(`${BASE_PATH}/`)) return;
    if (path === preparation.from.pathname && preparation.to.search === preparation.from.search) return;
    opening?.scenario.cancel({ reason: 'superseded' });
    const from = pageIdentity(doc);
    const scenario = telemetry.scenarios.start({
      name: 'kb-page-open',
      route: destinationRouteTemplate(path),
      ...(from?.app ? { metadata: { fromApp: from.app } } : {}),
    });
    scenario.step('fetch');
    opening = { scenario, from, signal: preparation.signal, swapped: false, initial: false };
    const end = (/** @type {() => void} */ settle) => {
      if (opening?.scenario !== scenario) return;
      opening = undefined;
      settle();
    };
    preparation.signal.addEventListener('abort', () => end(() => scenario.cancel({ reason: 'superseded' })), { once: true });
    const loader = preparation.loader;
    preparation.loader = async () => {
      try {
        await loader();
      } catch (error) {
        end(() => scenario.fail({ reason: 'loader-error' }));
        throw error;
      }
      if (opening?.scenario === scenario && preparation.newDocument) describe(preparation.newDocument);
      if (preparation.defaultPrevented && !preparation.signal.aborted) {
        end(() => scenario.incomplete({ reason: 'browser-fallback' }));
      }
    };
  };

  /** @param {Event} event */
  const swap = (event) => {
    const swapped = /** @type {SwapEvent} */ (event);
    if (!opening || opening.initial || opening.signal !== swapped.signal) return;
    describe(swapped.newDocument);
    opening.swapped = true;
    opening.scenario.step('render');
  };

  doc.addEventListener('astro:before-preparation', prepare);
  doc.addEventListener('astro:before-swap', swap);
  doc.addEventListener('astro:page-load', pageLoad);
  if (doc.readyState === 'complete') pageLoad();
  return () => {
    doc.removeEventListener('astro:before-preparation', prepare);
    doc.removeEventListener('astro:before-swap', swap);
    doc.removeEventListener('astro:page-load', pageLoad);
  };
}
