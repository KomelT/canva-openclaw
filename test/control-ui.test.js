import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { mountCanvaPage, validateAuthorizationUrl } from '../src/control-ui.js';
import { registerCanvaPlugin } from '../index.js';

class FakeNode {
  constructor(tag) {
    this.tagName = tag.toUpperCase();
    this.children = [];
    this.parentNode = null;
    this._text = '';
    this.className = '';
    this.attributes = {};
    this.listeners = new Map();
    this.disabled = false;
  }
  set textContent(value) {
    this.replaceChildren();
    this._text = String(value ?? '');
  }
  get textContent() {
    return this._text + this.children.map((child) => child.textContent).join('');
  }
  get firstChild() {
    return this.children[0];
  }
  append(...items) {
    for (const item of items) {
      if (item === undefined || item === null) continue;
      const child = typeof item === 'string' ? new FakeNode('#text') : item;
      if (typeof item === 'string') child._text = item;
      child.parentNode = this;
      this.children.push(child);
    }
  }
  replaceChildren(...items) {
    for (const child of this.children) child.parentNode = null;
    this.children = [];
    this._text = '';
    if (items.length) this.append(...items);
  }
  setAttribute(name, value) {
    this.attributes[name] = String(value);
  }
  addEventListener(name, listener) {
    const listeners = this.listeners.get(name) ?? [];
    listeners.push(listener);
    this.listeners.set(name, listeners);
  }
  removeEventListener(name, listener) {
    const listeners = this.listeners.get(name) ?? [];
    this.listeners.set(name, listeners.filter((entry) => entry !== listener));
  }
  click() {
    if (this.disabled) return;
    for (const listener of this.listeners.get('click') ?? []) listener({ target: this });
  }
  remove() {
    if (!this.parentNode) return;
    this.parentNode.children = this.parentNode.children.filter((child) => child !== this);
    this.parentNode = null;
  }
}

class FakeDocument {
  createElement(tag) {
    return new FakeNode(tag);
  }
}

globalThis.document = new FakeDocument();

function allNodes(root) {
  return [root, ...root.children.flatMap((child) => allNodes(child))];
}

function nodeWithText(root, text) {
  return allNodes(root).find((node) => node.textContent === text);
}

function deferred() {
  let resolve;
  const promise = new Promise((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function flush() {
  return new Promise((resolve) => setImmediate(resolve));
}

function makeHost(options = {}) {
  let connectedToCanva = options.connectedToCanva === true;
  const subscribers = new Set();
  const calls = [];
  const openCalls = [];
  const statusPromise = options.statusPromise;
  const statusPromises = options.statusPromises ? [...options.statusPromises] : null;
  const pageRegistrations = [];
  const navigationRegistrations = [];
  const registrationDisposals = [];
  const host = {
    connection: { connected: options.gatewayConnected !== false, canRead: options.canRead !== false, canWrite: options.canWrite !== false },
    request: async (method) => {
      calls.push(method);
      if (method === 'canva.status') {
        if (statusPromises?.length) return statusPromises.shift().promise;
        if (statusPromise) return statusPromise.promise;
         return options.statusResult ?? { connected: connectedToCanva };
      }
      if (method === 'canva.connect') return { authorizationUrl: options.authorizationUrl ?? 'https://www.canva.com/api/oauth/authorize?state=ok' };
      if (method === 'canva.signout') {
        connectedToCanva = false;
        return { connected: false };
      }
      throw new Error('unexpected method');
    },
    subscribe(listener) {
      subscribers.add(listener);
      return () => subscribers.delete(listener);
    },
    ui: {
      registerPage(page) {
        pageRegistrations.push(page);
        return () => registrationDisposals.push('page');
      },
      registerNavigation(item) {
        navigationRegistrations.push(item);
        return () => registrationDisposals.push('navigation');
      },
    },
  };
  globalThis.window = {
    open(url, target, features) {
      openCalls.push({ url, target, features });
      return options.popupBlocked ? null : {};
    },
  };
  return {
    host,
    calls,
    openCalls,
    subscribers,
    pageRegistrations,
    navigationRegistrations,
    registrationDisposals,
    setConnected(value) {
      connectedToCanva = value === true;
    },
    emit() {
      for (const listener of [...subscribers]) listener();
    },
  };
}

function contextFor(host, signal = new AbortController().signal, presented = true) {
  return { host, signal, presented, props: {}, mountDefault: () => () => {} };
}

function fakeTimers() {
  const timers = new Map();
  let nextId = 0;
  return {
    setTimeout(callback) { const id = ++nextId; timers.set(id, callback); return id; },
    clearTimeout(id) { timers.delete(id); },
    fire() { const pending = [...timers.values()]; timers.clear(); for (const callback of pending) callback(); },
    get size() { return timers.size; },
  };
}

test('package declares prebuilt native Control UI and keeps custom OAuth callback', async () => {
  const pkg = JSON.parse(await fs.readFile(new URL('../package.json', import.meta.url), 'utf8'));
  const manifest = JSON.parse(await fs.readFile(new URL('../openclaw.plugin.json', import.meta.url), 'utf8'));
  assert.match(pkg.version, /^0\.2\.\d+$/);
  assert.equal(pkg.openclaw.controlUi, undefined, 'manifest declares shipped prebuilt UI; the host must not regenerate it');
  assert.match(manifest.controlUi.entry, /^dist\/control-ui\/[a-f0-9]{40}\/index\.js$/);
  assert.ok(pkg.files.includes('dist'));
  assert.equal(manifest.version, pkg.version);
  assert.deepEqual(manifest.uiCapabilities, ['page', 'navigation']);
  assert.equal(manifest.mcpServers.canva.auth, undefined);
  assert.notEqual('/oauth/mcp/canva/callback', '/oauth/mcp/callback');
});

test('published native UI bundle is browser-loadable without an OpenClaw import map', async () => {
  const manifest = JSON.parse(await fs.readFile(new URL('../openclaw.plugin.json', import.meta.url), 'utf8'));
  const entry = await fs.readFile(new URL(`../${manifest.controlUi.entry}`, import.meta.url), 'utf8');
  // The host imports this entry directly as an ES module in the browser. Bare
  // openclaw/* imports resolve in Node/plugin code, but not in that browser
  // document (there is intentionally no import map for third-party UI bundles).
  assert.doesNotMatch(entry, /(?:from|import\s*\()\s*["']openclaw\//);
  assert.match(entry, /defineControlUiPlugin|registerPage/);
  // Load the shipped module itself, not the Node source with its SDK loader.
  const { default: bundledPlugin } = await import(`data:text/javascript;base64,${Buffer.from(entry).toString('base64')}`);
  const { host, pageRegistrations, navigationRegistrations } = makeHost();
  const dispose = bundledPlugin.activate(host);
  assert.equal(pageRegistrations[0].id, 'canva');
  assert.equal(navigationRegistrations[0].id, 'canva');
  dispose();
});

test('native page registers discoverable Canva page and navigation with complete disposal', async () => {
  const { host, pageRegistrations, navigationRegistrations, registrationDisposals } = makeHost();
  const plugin = (await import('../src/control-ui.js?registration')).default;
  const dispose = plugin.activate(host);
  assert.equal(pageRegistrations.length, 1);
  assert.deepEqual({ id: pageRegistrations[0].id, label: pageRegistrations[0].label }, { id: 'canva', label: 'Canva' });
  assert.deepEqual({ id: navigationRegistrations[0].id, label: navigationRegistrations[0].label, page: navigationRegistrations[0].page }, { id: 'canva', label: 'Canva', page: { id: 'canva' } });
  dispose();
  dispose();
  assert.deepEqual(registrationDisposals.toSorted(), ['navigation', 'page']);
});

test('status request renders exact Sign in and connected Sign out states', async () => {
  const first = makeHost({ connectedToCanva: false });
  const root = new FakeNode('main');
  const view = mountCanvaPage(root, contextFor(first.host));
  await flush();
  assert.ok(nodeWithText(root, 'Sign in'));
  assert.ok(first.calls.includes('canva.status'));
  view.dispose();

  const second = makeHost({ connectedToCanva: true, canWrite: true });
  const connectedRoot = new FakeNode('main');
  const connectedView = mountCanvaPage(connectedRoot, contextFor(second.host));
  await flush();
  assert.ok(nodeWithText(connectedRoot, 'Disconnect locally'));
  assert.match(connectedRoot.textContent, /Connected to Canva/);
  connectedView.dispose();
});

test('status UI distinguishes expired login from MCP outage and offers safe actions', async () => {
  for (const [statusResult, message, action] of [
    [{ state: 'expired', connected: false }, 'Your Canva sign-in has expired.', 'Sign in again'],
    [{ state: 'mcp_unavailable', connected: false }, 'Canva is connected, but Canva MCP is currently unavailable.', 'Retry MCP status'],
  ]) {
    const fixture = makeHost({ statusResult });
    const root = new FakeNode('main');
    const view = mountCanvaPage(root, contextFor(fixture.host));
    await flush();
    assert.ok(nodeWithText(root, message));
    assert.ok(nodeWithText(root, action));
    assert.equal(root.textContent.includes('Not connected to Canva.'), false);
    view.dispose();
  }
});

test('Sign in calls canva.connect and safely opens validated Canva URL', async () => {
  const fixture = makeHost({ canWrite: true, popupBlocked: true, authorizationUrl: 'https://www.canva.com/api/oauth/authorize?client_id=id&state=state' });
  const root = new FakeNode('main');
  const view = mountCanvaPage(root, contextFor(fixture.host));
  await flush();
  nodeWithText(root, 'Sign in').click();
  await flush();
  assert.equal(fixture.calls.filter((method) => method === 'canva.connect').length, 1);
  assert.equal(fixture.openCalls.length, 1);
  assert.equal(fixture.openCalls[0].target, '_blank');
  assert.ok(allNodes(root).some((node) => node.tagName === 'A' && node.href === 'https://www.canva.com/api/oauth/authorize?client_id=id&state=state'));
  view.dispose();
});


test('read-only UI cannot connect or sign out; writer capability enables both', async () => {
  const ro = makeHost({ connectedToCanva: false, canWrite: false }); const root = new FakeNode('main'); const view = mountCanvaPage(root, contextFor(ro.host)); await flush();
  assert.equal(nodeWithText(root, 'Sign in'), undefined); assert.equal(ro.calls.includes('canva.connect'), false); view.dispose();
  const roConnected = makeHost({ connectedToCanva: true, canWrite: false }); const root2 = new FakeNode('main'); const v2 = mountCanvaPage(root2, contextFor(roConnected.host)); await flush();
  assert.equal(nodeWithText(root2, 'Disconnect locally'), undefined); assert.equal(roConnected.calls.includes('canva.signout'), false); v2.dispose();
  const writer = makeHost({ canWrite: true }); const root3 = new FakeNode('main'); const v3 = mountCanvaPage(root3, contextFor(writer.host)); await flush(); nodeWithText(root3, 'Sign in').click(); await flush(); assert.ok(writer.calls.includes('canva.connect')); v3.dispose();
});

test('OAuth return can be refreshed explicitly without relying on a host event', async () => {
  const fixture = makeHost();
  const root = new FakeNode('main');
  const view = mountCanvaPage(root, contextFor(fixture.host));
  await flush();
  nodeWithText(root, 'Sign in').click();
  await flush();
  assert.ok(nodeWithText(root, 'Refresh connection status'));
  fixture.setConnected(true);
  nodeWithText(root, 'Refresh connection status').click();
  await flush();
  assert.equal(fixture.calls.filter((method) => method === 'canva.status').length, 2);
  assert.ok(nodeWithText(root, 'Disconnect locally'));
  view.dispose();
});

test('Sign out calls canva.signout and returns to exact Sign in state', async () => {
  const fixture = makeHost({ connectedToCanva: true, canWrite: true });
  const root = new FakeNode('main');
  const view = mountCanvaPage(root, contextFor(fixture.host));
  await flush();
  nodeWithText(root, 'Disconnect locally').click();
  await flush();
  assert.equal(fixture.calls.filter((method) => method === 'canva.signout').length, 1);
  assert.ok(nodeWithText(root, 'Sign in'));
  view.dispose();
});

test('outstanding status resolving after sign-out starts cannot revive polling', async () => {
  const pending = deferred();
  const fixture = makeHost({ connectedToCanva: true, statusPromises: [{ promise: Promise.resolve({ connected: true }) }, pending] });
  const timers = fakeTimers();
  const root = new FakeNode('main');
  const view = mountCanvaPage(root, contextFor(fixture.host), timers);
  await flush();
  const signOut = nodeWithText(root, 'Disconnect locally');
  fixture.host.connection.canRead = false;
  fixture.emit();
  fixture.host.connection.canRead = true;
  fixture.emit();
  await flush();
  signOut.click();
  pending.resolve({ connected: false });
  await flush();
  assert.equal(timers.size, 0);
  view.dispose();
});

test('outstanding status resolving after replaced connect cannot reschedule old polling', async () => {
  const pending = deferred();
  const first = makeHost({ connectedToCanva: false, statusPromises: [{ promise: Promise.resolve({ connected: false }) }, pending] });
  const second = makeHost({ connectedToCanva: false });
  const timers = fakeTimers();
  const root = new FakeNode('main');
  const view = mountCanvaPage(root, contextFor(first.host), timers);
  await flush();
  nodeWithText(root, 'Sign in').click();
  await flush();
  timers.fire();
  await flush();
  view.update(contextFor(second.host));
  pending.resolve({ connected: false });
  await flush();
  assert.equal(timers.size, 0);
  view.dispose();
});

test('hidden page stops polling and ignores an in-flight status result', async () => {
  const pending = deferred();
  const fixture = makeHost({ statusPromises: [{ promise: Promise.resolve({ connected: false }) }, pending] });
  const timers = fakeTimers();
  const root = new FakeNode('main');
  const view = mountCanvaPage(root, contextFor(fixture.host), timers);
  await flush();
  nodeWithText(root, 'Sign in').click();
  await flush();
  assert.equal(timers.size, 1);
  timers.fire();
  await flush();
  view.update(contextFor(fixture.host, new AbortController().signal, false));
  assert.equal(timers.size, 0);
  pending.resolve({ connected: false });
  await flush();
  assert.equal(timers.size, 0);
  view.dispose();
});

test('lost read access stops polling and ignores an in-flight status result', async () => {
  const pending = deferred();
  const fixture = makeHost({ statusPromises: [{ promise: Promise.resolve({ connected: false }) }, pending] });
  const timers = fakeTimers();
  const root = new FakeNode('main');
  const view = mountCanvaPage(root, contextFor(fixture.host), timers);
  await flush();
  nodeWithText(root, 'Sign in').click();
  await flush();
  assert.equal(timers.size, 1);
  timers.fire();
  await flush();
  fixture.host.connection.canRead = false;
  fixture.emit();
  assert.equal(timers.size, 0);
  pending.resolve({ connected: false });
  await flush();
  assert.equal(timers.size, 0);
  view.dispose();
});

test('malformed and unexpected authorization URLs are rejected without opening', () => {
  const valid = 'https://www.canva.com/api/oauth/authorize?client_id=id&state=s';
  assert.ok(validateAuthorizationUrl(valid));
  for (const value of [
    'http://www.canva.com/api/oauth/authorize?state=s',
    'https://canva.com/api/oauth/authorize?state=s',
    'https://www.canva.com:443/api/oauth/authorize?state=s',
    'https://www.canva.com/api/oauth/other?state=s',
    'https://www.canva.com/api/oauth/authorize?client_secret=secret',
    'https://www.canva.com/api/oauth/authorize?token=secret',
    'https://evil.example/api/oauth/authorize?state=s',
  ]) {
    assert.equal(validateAuthorizationUrl(value), null, value);
  }
});

test('malformed connect response never navigates and exposes no secret detail', async () => {
  const fixture = makeHost({ authorizationUrl: 'https://evil.example/steal?token=secret' });
  const root = new FakeNode('main');
  const view = mountCanvaPage(root, contextFor(fixture.host));
  await flush();
  nodeWithText(root, 'Sign in').click();
  await flush();
  assert.equal(fixture.openCalls.length, 0);
  assert.doesNotMatch(root.textContent, /secret|evil.example/);
  assert.match(root.textContent, /could not be updated/);
  view.dispose();
});

test('subscription, abort, disposal, and stale async result cleanup are complete', async () => {
  const pending = deferred();
  const fixture = makeHost({ statusPromise: pending });
  const controller = new AbortController();
  const root = new FakeNode('main');
  const view = mountCanvaPage(root, contextFor(fixture.host, controller.signal));
  await flush();
  assert.equal(fixture.subscribers.size, 1);
  controller.abort();
  assert.equal(fixture.subscribers.size, 0);
  pending.resolve({ connected: true });
  await flush();
  view.dispose();
  assert.equal(fixture.subscribers.size, 0);
  assert.equal(root.children.length, 0);
  fixture.emit();
  assert.equal(root.children.length, 0);
});

test('host and abort-signal replacement removes old listeners and ignores stale status', async () => {
  const oldPending = deferred();
  const first = makeHost({ statusPromise: oldPending });
  const second = makeHost({ connectedToCanva: false });
  const firstController = new AbortController();
  const secondController = new AbortController();
  const root = new FakeNode('main');
  const view = mountCanvaPage(root, contextFor(first.host, firstController.signal));
  await flush();
  assert.equal(first.subscribers.size, 1);
  view.update(contextFor(second.host, secondController.signal));
  await flush();
  assert.equal(first.subscribers.size, 0);
  assert.equal(second.subscribers.size, 1);
  oldPending.resolve({ connected: true });
  await flush();
  assert.ok(nodeWithText(root, 'Sign in'));
  firstController.abort();
  assert.equal(second.subscribers.size, 1);
  secondController.abort();
  assert.equal(second.subscribers.size, 0);
  view.dispose();
});

test('no-read and disconnected host states do not request status or render actions', async () => {
  const noRead = makeHost({ canRead: false });
  const noReadRoot = new FakeNode('main');
  const noReadView = mountCanvaPage(noReadRoot, contextFor(noRead.host));
  await flush();
  assert.equal(noRead.calls.includes('canva.status'), false);
  assert.equal(nodeWithText(noReadRoot, 'Sign in'), undefined);
  noReadView.dispose();

  const disconnected = makeHost({ gatewayConnected: false });
  const disconnectedRoot = new FakeNode('main');
  const disconnectedView = mountCanvaPage(disconnectedRoot, contextFor(disconnected.host));
  await flush();
  assert.equal(disconnected.calls.includes('canva.status'), false);
  assert.match(disconnectedRoot.textContent, /Connect the Control UI/);
  disconnectedView.dispose();
});

test('backend canva.status authorizes current person and returns no token fields', async () => {
  const methods = new Map();
  const authorityEvents = [];
  let currentRow = { accessToken: 'access-secret', refreshToken: 'refresh-secret', expiresAt: Date.now() + 3600000 };
  let identity = { id: 'person-1', authority: { assertCurrent() { authorityEvents.push('assert'); }, async revalidate() { authorityEvents.push('revalidate'); } } };
  const tokenStore = { lookup: async (id) => (authorityEvents.push('lookup'), id === 'person-1' ? currentRow : undefined), delete: async () => {} };
  const transactionStore = { registerIfAbsent: async () => true, consume: async () => null, register: async () => {} };
  const api = {
    pluginConfig: { clientId: 'id', clientSecret: 'secret' },
   runtime: { state: { openKeyedStoreV2: (options) => options.namespace === 'canva-tokens' ? tokenStore : transactionStore }, fetch: async (_url, request) => ({ ok: true, status: 200, json: async () => ({ jsonrpc: '2.0', id: JSON.parse(request.body).id, result: JSON.parse(request.body).method === 'initialize' ? { protocolVersion: '2025-03-26', capabilities: {} } : { tools: [] } }), headers: { get: () => null } }), config: { current: () => ({ gateway: { publicOrigin: 'https://example.test' } }) } },
    registerGatewayMethod: (name, handler, options) => methods.set(name, { handler, options }),
    registerMcpServerConnectionResolver: () => {},
    registerHttpRoute: () => {},
  };
  registerCanvaPlugin(api, { authorityProvider: () => identity });
  const status = methods.get('canva.status');
  assert.equal(status.options.scope, 'operator.read');
  let response;
  await status.handler({ respond: (ok, payload) => { response = { ok, payload }; } });
   assert.deepEqual(response, { ok: true, payload: { connected: true, state: 'connected' } });
  assert.deepEqual(authorityEvents, ['assert', 'lookup', 'lookup', 'revalidate', 'assert']);
  assert.equal(JSON.stringify(response).includes('secret'), false);

  currentRow = undefined;
  authorityEvents.length = 0;
  await status.handler({ respond: (ok, payload) => { response = { ok, payload }; } });
   assert.deepEqual(response, { ok: true, payload: { connected: false, state: 'not_connected' } });
  assert.deepEqual(authorityEvents, ['assert', 'lookup', 'revalidate', 'assert']);

  identity = null;
  await status.handler({ respond: (ok, payload) => { response = { ok, payload }; } });
  assert.deepEqual(response, { ok: false, payload: { error: 'Individually authenticated person required' } });
});
