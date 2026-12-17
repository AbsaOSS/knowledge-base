import {
  UwtBroadcastLogApiProvider,
  UwtBroadcastTelemetrySink,
  uwtConnectBroadcastChannel,
  uwtConsoleReporter,
  uwtCreateTelemetry,
} from '@absaoss-cps/ui-watchtower';
import '../telemetry.schema.ts';

const KEY = Symbol.for('knowledge-base.telemetry');

// Development builds only. `?.`: tests import this module under Node, which has no `import.meta.env`.
const report = import.meta.env?.DEV ? uwtConsoleReporter : undefined;

function readConfig(win, doc) {
  const content = doc.querySelector('meta[name="kb-telemetry"]')?.getAttribute('content');
  if (!content) return undefined;
  try {
    return JSON.parse(content);
  } catch {
    win.console.warn('[KB telemetry] Invalid telemetry configuration; forwarding disabled');
    return undefined;
  }
}

/**
 * The same wiring whether custom telemetry is on or off.
 * Forwards to the shell's per-page channel only: never Watchtower's shared default.
 */
function createEngine(config, channelName) {
  const enabled = config?.enabled === true && typeof channelName === 'string' && channelName !== '';
  const customEnabled = enabled && config?.customEnabled === true;
  // The defaults only satisfy the factory while off: the build validates the
  // sidecar, so an enabled configuration always carries the whole identity.
  const { application = 'knowledge-base', environment = '', version = '', eventNamespace } = config ?? {};
  const identity = { application, environment, version, eventNamespace };
  const connection = uwtConnectBroadcastChannel({ channelName, enabled, report });
  const destination = new UwtBroadcastTelemetrySink({ identity, connection, enabled, report });
  const logApi = new UwtBroadcastLogApiProvider({ connection, enabled, report });
  const telemetry = uwtCreateTelemetry({
    identity,
    destination,
    logApi,
    enabled,
    scenarios: { enabled: customEnabled },
    bi: { enabled: customEnabled },
    logging: { enabled: customEnabled },
    report,
    // Reframed retains the realm across Astro swaps; unload owns its lifetime.
    document: null,
  });
  return {
    telemetry,
    dispose() {
      telemetry.dispose();
      destination.dispose();
      logApi.dispose();
      connection.close();
    },
  };
}

/**
 * A faulty deployment adapter must never break the page, so every call into it
 * is contained and the knowledge base falls back to running shell-less.
 */
function connect(win, connectShell) {
  const contain = (call) => {
    try {
      call();
    } catch {
      win.console.warn('[KB telemetry] Shell adapter failed');
    }
  };
  try {
    const shell = connectShell(win);
    if (!shell) return undefined;
    return {
      channelName: shell.channelName,
      ready: () => contain(() => shell.ready()),
      failed: () => contain(() => shell.failed()),
      dispose: () => contain(() => shell.dispose?.()),
    };
  } catch {
    win.console.warn('[KB telemetry] Shell adapter failed; running without a shell');
    return undefined;
  }
}

/**
 * @param {Window & typeof globalThis} win
 * @param {Document} doc
 * @param {(win: Window) => null | { channelName?: string, ready(): void, failed(): void, dispose?(): void }} connectShell
 *   Deployment-supplied: detects the host shell this page runs in and reports readiness to it.
 * @param {(win: Window & typeof globalThis, doc: Document, telemetry: ReturnType<typeof uwtCreateTelemetry>, startedAt: number) => () => void} [initializePageTelemetry]
 */
export function startTelemetry(win, doc, connectShell, initializePageTelemetry) {
  if (win[KEY]) return win[KEY];
  const startedAt = Date.now();
  const shell = connect(win, connectShell);
  const engine = createEngine(shell ? readConfig(win, doc) : undefined, shell?.channelName);
  const listeners = [];
  let disposed = false;
  let activationPending = true;
  // The navigation being prepared: an earlier page-load must not report its page ready before it is swapped in.
  let preparing;
  const listen = (target, name, handler) => {
    target.addEventListener(name, handler);
    listeners.push(() => target.removeEventListener(name, handler));
  };
  const controller = {
    /** Shared engine; owned by this controller, so callers must not dispose it. */
    telemetry: engine.telemetry,
    dispose() {
      if (disposed) return;
      disposed = true;
      // First, so a failure below cannot keep this realm from starting again.
      delete win[KEY];
      listeners.forEach((remove) => remove());
      shell?.dispose();
      try {
        engine.dispose();
      } catch {
        win.console.warn('[KB telemetry] Telemetry disposal failed');
      }
    },
  };
  win[KEY] = controller;
  if (!shell) return controller;
  if (initializePageTelemetry) listeners.push(initializePageTelemetry(win, doc, engine.telemetry, startedAt));

  const activate = () => {
    if (disposed || !activationPending || preparing) return;
    activationPending = false;
    if (!doc.querySelector('#kb-masthead')) {
      shell.failed();
      return;
    }
    shell.ready();
  };
  listen(doc, 'astro:before-preparation', (event) => {
    if (disposed) return;
    preparing = event.signal;
    if (event.from.pathname === event.to.pathname && event.from.search === event.to.search) return;
    activationPending = true;
  });
  listen(doc, 'astro:before-swap', (event) => {
    if (event.signal === preparing) preparing = undefined;
  });
  listen(doc, 'astro:page-load', activate);
  // Unlike pagehide, reframed keeps unload on the native iframe window, but
  // Chromium can refuse unload. A host whose web-fragments carries the fix for
  // web-fragments#302 sends web-fragment-unmount before it removes the fragment;
  // without that fix neither event may come, and nothing is disposed.
  listen(win, 'unload', () => controller.dispose());
  listen(win, 'web-fragment-unmount', () => controller.dispose());
  if (doc.readyState === 'complete') activate();
  return controller;
}
