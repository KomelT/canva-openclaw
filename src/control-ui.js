import { defineControlUiPlugin } from 'openclaw/plugin-sdk/control-ui';

const CANVA_AUTHORIZE_ORIGIN = 'https://www.canva.com';
const CANVA_AUTHORIZE_PATH = '/api/oauth/authorize';
const MAX_ERROR_LENGTH = 160;
const URL_SECRET_KEYS = new Set(['access_token', 'client_secret', 'password', 'refresh_token', 'secret', 'token']);

function element(tag, text, className) {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  if (className) node.className = className;
  return node;
}

function safeErrorMessage() {
  return 'Canva connection could not be updated. Try again.';
}

/** Return a URL only when it is the exact Canva authorization endpoint. */
export function validateAuthorizationUrl(value) {
  if (typeof value !== 'string' || value.length === 0 || value.length > 4096) return null;
  const authorityMatch = value.match(/^https:\/\/([^/?#]*)/i);
  if (!authorityMatch || authorityMatch[1] !== 'www.canva.com') return null;
  let url;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (
    url.protocol !== 'https:' ||
    url.hostname !== 'www.canva.com' ||
    url.port !== '' ||
    url.username !== '' ||
    url.password !== '' ||
    url.hash !== '' ||
    url.origin !== CANVA_AUTHORIZE_ORIGIN ||
    url.pathname !== CANVA_AUTHORIZE_PATH
  ) {
    return null;
  }
  for (const key of url.searchParams.keys()) {
    if (URL_SECRET_KEYS.has(key.toLowerCase())) return null;
  }
  return url;
}

/** Open a previously validated URL without replacing the current Control UI page. */
export function openValidatedAuthorizationUrl(url, browserWindow = globalThis.window) {
  if (!url || !browserWindow || typeof browserWindow.open !== 'function') return false;
  try {
    return browserWindow.open(url.href, '_blank', 'noopener,noreferrer') !== null;
  } catch {
    return false;
  }
}

function canRead(host) {
  return host.connection.connected && host.connection.canRead;
}
function canWrite(host) { return host.connection.connected && host.connection.canWrite === true; }

function mountCanvaPage(container, initialContext, timerApi = globalThis) {
  let context = initialContext;
  let host = initialContext.host;
  let disposed = false;
  let status = null;
  let statusError = false;
  let busy = null;
  let authorizationUrl;
  let actionNotice = '';
  let requestGeneration = 0;
  let actionGeneration = 0;
  let observedConnection = '';
  let requestedConnection = '';
  let unsubscribe;
  let subscribedHost;
  let abortSignal;
  let pollTimer;
  let pollCount = 0;
  const maxPolls = 12;

  const page = element('section', undefined, 'canva-control-ui');
  container.append(page);

  const live = () => !disposed && !context.signal.aborted && context.presented;
  const connectionKey = () => String(host.connection.connected) + ':' + String(host.connection.canRead) + ':' + String(host.connection.canWrite);

  const render = () => {
    if (disposed || context.signal.aborted || !context.presented) return;
    page.replaceChildren();

    const header = element('header', undefined, 'canva-control-ui__header');
    const heading = element('div', undefined, 'canva-control-ui__heading');
    heading.append(
      element('h1', 'Canva', 'plugin-page-title'),
      element('p', 'Connect your Canva account for this authenticated Control UI person.'),
    );
    header.append(heading);
    page.append(header);

    if (!host.connection.connected) {
      page.append(element('p', 'Connect the Control UI to manage Canva.', 'canva-control-ui__muted'));
      return;
    }
    if (!host.connection.canRead) {
      page.append(element('p', 'Canva connection status requires read access.', 'canva-control-ui__muted'));
      return;
    }

    if (status === null && !statusError) {
      const loading = element('p', 'Checking Canva connection…', 'canva-control-ui__status');
      loading.setAttribute('role', 'status');
      page.append(loading);
      return;
    }
    if (statusError) {
      const error = element('p', safeErrorMessage().slice(0, MAX_ERROR_LENGTH), 'canva-control-ui__error');
      error.setAttribute('role', 'alert');
      page.append(error);
    }

    const unverified = status?.state === 'mcp_unverified';
    if (unverified || status?.state === 'connected' || status?.connected || status?.state === 'mcp_unavailable') {
      const connected = element('p', unverified
        ? 'Canva sign-in saved. MCP access is unverified because the tool list exceeded the status check size limit.'
        : status?.state === 'mcp_unavailable'
        ? 'Canva is connected, but Canva MCP is currently unavailable.'
        : 'Connected to Canva. Disconnect locally removes this OpenClaw profile’s stored token; it does not revoke the token with Canva.', 'canva-control-ui__status');
      connected.setAttribute('role', 'status');
      page.append(connected);
      if (canWrite(host)) {
      const signOut = element('button', busy === 'signout' ? 'Disconnecting locally…' : 'Disconnect locally', 'btn');
      signOut.type = 'button';
      signOut.disabled = busy !== null;
      signOut.addEventListener('click', () => void signOutCanva());
      page.append(signOut);
      }
      if (unverified || status?.state === 'mcp_unavailable') {
        const retry = element('button', 'Retry MCP status', 'btn');
        retry.type = 'button';
        retry.disabled = busy !== null;
        retry.addEventListener('click', () => void requestStatus(true));
        page.append(retry);
      }
      return;
    }

    const state = status?.state ?? 'not_connected';
    const disconnected = element('p', state === 'expired'
      ? 'Your Canva sign-in has expired.'
      : state === 'mcp_unavailable'
        ? 'Canva is connected, but Canva MCP is currently unavailable.'
        : 'Not connected to Canva.', 'canva-control-ui__status');
    disconnected.setAttribute('role', 'status');
    page.append(disconnected);
    if (canWrite(host)) {
      if (state !== 'mcp_unavailable') {
        const signIn = element('button', busy === 'connect' ? 'Signing in…' : state === 'expired' ? 'Sign in again' : 'Sign in', 'btn primary');
        signIn.type = 'button';
        signIn.disabled = busy !== null;
        signIn.addEventListener('click', () => void signInToCanva());
        page.append(signIn);
      }
    } else page.append(element('p', 'Canva connection changes require write access.', 'canva-control-ui__muted'));

    if (state === 'mcp_unavailable' || authorizationUrl) {
      const refresh = element('button', state === 'mcp_unavailable' ? 'Retry MCP status' : 'Refresh connection status', 'btn');
      refresh.type = 'button';
      refresh.disabled = busy !== null;
      refresh.addEventListener('click', () => void requestStatus(true));
      page.append(refresh);
      const fallback = element('a', 'Open Canva sign-in in a new tab', 'canva-control-ui__fallback');
      fallback.href = authorizationUrl;
      fallback.target = '_blank';
      fallback.rel = 'noopener noreferrer';
      fallback.setAttribute('aria-label', 'Open the validated Canva sign-in link in a new tab');
      page.append(fallback);
      if (actionNotice) page.append(element('p', actionNotice, 'canva-control-ui__muted'));
    }
  };

  const stopPolling = () => { if (pollTimer !== undefined) timerApi.clearTimeout(pollTimer); pollTimer = undefined; };
  const schedulePolling = () => {
    stopPolling();
    if (!live() || !authorizationUrl || pollCount >= maxPolls) return;
    pollTimer = timerApi.setTimeout(() => { pollTimer = undefined; pollCount += 1; void requestStatus(true); }, 5000);
  };

  const requestStatus = async (force = false) => {
    if (!live() || !canRead(host)) return;
    const key = connectionKey();
    if (!force && requestedConnection === key && status !== null && !statusError) return;
    requestedConnection = key;
    const generation = ++requestGeneration;
    status = null;
    statusError = false;
    render();
    try {
      const result = await host.request('canva.status', {});
      if (!live() || generation !== requestGeneration || connectionKey() !== key) return;
      status = { state: ['connected', 'not_connected', 'expired', 'mcp_unavailable', 'mcp_unverified'].includes(result?.state)
        ? result.state : result?.connected === true ? 'connected' : 'not_connected' };
      statusError = false;
      if (status.state === 'connected' || status.state === 'mcp_unverified') {
        authorizationUrl = undefined;
        stopPolling();
      }
      else schedulePolling();
    } catch {
      if (!live() || generation !== requestGeneration || connectionKey() !== key) return;
      status = null;
      statusError = true;
      stopPolling();
    }
    render();
  };

  const signInToCanva = async () => {
    if (!live() || !canWrite(host) || busy !== null) return;
    requestGeneration += 1;
    stopPolling();
    const generation = ++actionGeneration;
    busy = 'connect';
    statusError = false;
    actionNotice = '';
    render();
    try {
      const result = await host.request('canva.connect', {});
      if (!live() || generation !== actionGeneration) return;
      const validated = validateAuthorizationUrl(result?.authorizationUrl);
      if (!validated) {
        authorizationUrl = undefined;
        stopPolling();
        statusError = true;
        actionNotice = '';
      } else {
        authorizationUrl = validated.href;
        pollCount = 0;
        schedulePolling();
        const opened = openValidatedAuthorizationUrl(validated);
        actionNotice = opened
          ? 'Canva sign-in opened in a new tab. Return here when complete.'
          : 'Your browser blocked the new tab. Use the validated Canva sign-in link below.';
      }
    } catch {
      if (!live() || generation !== actionGeneration) return;
      authorizationUrl = undefined;
      stopPolling();
      statusError = true;
      actionNotice = '';
    } finally {
      if (live() && generation === actionGeneration) {
        busy = null;
        render();
      }
    }
  };

  const signOutCanva = async () => {
    if (!live() || !canWrite(host) || busy !== null) return;
    requestGeneration += 1;
    stopPolling();
    const generation = ++actionGeneration;
    busy = 'signout';
    statusError = false;
    actionNotice = '';
    render();
    try {
      await host.request('canva.signout', {});
      if (!live() || generation !== actionGeneration) return;
      status = { connected: false };
      statusError = false;
      authorizationUrl = undefined;
      stopPolling();
    } catch {
      if (!live() || generation !== actionGeneration) return;
      statusError = true;
    } finally {
      if (live() && generation === actionGeneration) {
        busy = null;
        render();
      }
    }
  };

  const sync = () => {
    if (disposed || context.signal.aborted) return;
    const key = connectionKey();
    const changed = key !== observedConnection;
    observedConnection = key;
    if (!context.presented) {
      stopPolling();
      requestGeneration += 1;
      return;
    }
    render();
    if (!canRead(host)) {
      stopPolling();
      requestGeneration += 1;
      return;
    }
    if (changed || requestedConnection !== key || statusError) {
      void requestStatus(changed);
    }
  };

  const attachSubscription = () => {
    if (context.signal.aborted) return;
    if (typeof host.subscribe !== 'function' || subscribedHost === host) return;
    unsubscribe?.();
    subscribedHost = host;
    unsubscribe = host.subscribe(sync);
  };

  const onAbort = () => {
    stopPolling();
    requestGeneration += 1;
    actionGeneration += 1;
    unsubscribe?.();
    unsubscribe = undefined;
    subscribedHost = undefined;
  };

  const attachAbortSignal = () => {
    if (abortSignal === context.signal) return;
    if (abortSignal && typeof abortSignal.removeEventListener === 'function') {
      abortSignal.removeEventListener('abort', onAbort);
    }
    abortSignal = context.signal;
    if (abortSignal.aborted) {
      onAbort();
      return;
    }
    if (typeof abortSignal.addEventListener === 'function') {
      abortSignal.addEventListener('abort', onAbort, { once: true });
    }
  };

  attachAbortSignal();
  attachSubscription();
  sync();

  return {
    update(nextContext) {
      if (disposed) return;
      const previousHost = host;
      context = nextContext;
      host = nextContext.host;
      attachAbortSignal();
      if (host !== previousHost) {
        stopPolling();
        requestGeneration += 1;
        actionGeneration += 1;
        status = null;
        statusError = false;
        busy = null;
        authorizationUrl = undefined;
        actionNotice = '';
        observedConnection = '';
        requestedConnection = '';
      }
      attachSubscription();
      sync();
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      stopPolling();
      requestGeneration += 1;
      actionGeneration += 1;
      unsubscribe?.();
      unsubscribe = undefined;
      subscribedHost = undefined;
      if (abortSignal && typeof abortSignal.removeEventListener === 'function') {
        abortSignal.removeEventListener('abort', onAbort);
      }
      abortSignal = undefined;
      page.replaceChildren();
      page.remove();
    },
  };
}

export { mountCanvaPage };

export default defineControlUiPlugin({
  id: 'canva',
  activate(host) {
    const disposers = [];
    try {
      disposers.push(host.ui.registerPage({ id: 'canva', label: 'Canva', mount: mountCanvaPage }));
      disposers.push(host.ui.registerNavigation({
        id: 'canva',
        label: 'Canva',
        page: { id: 'canva' },
        icon: 'plug',
        order: 70,
      }));
    } catch (error) {
      for (const dispose of disposers.reverse()) dispose();
      throw error;
    }
    let disposed = false;
    return () => {
      if (disposed) return;
      disposed = true;
      for (const dispose of disposers.reverse()) dispose();
    };
  },
});
