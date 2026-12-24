import test from 'node:test';
import assert from 'node:assert/strict';
import {
  CANVA_CHAT_CONNECT_TOOL,
  CANVA_CONTROL_UI_PATH,
  canvaControlUiConnectUrl,
  registerCanvaChatConnectTool,
} from '../src/chat-connect.js';

const config = { clientId: 'id', clientSecret: 'secret' };
const runtimeConfig = { gateway: { publicOrigin: 'https://claw.example.test/' } };

test('returns a first-party Control UI URL without OAuth state or identity', () => {
  const url = canvaControlUiConnectUrl({ config, runtimeConfig });
  assert.equal(url, `https://claw.example.test${CANVA_CONTROL_UI_PATH}`);
  assert.equal(new URL(url).search, '?plugin=canva&id=canva');
  assert.equal(new URL(url).hash, '');
  assert.equal(url.includes('oauth'), false);
  assert.equal(url.includes('client'), false);
  assert.equal(url.includes('state'), false);
});

test('uses the Gateway Control UI base path without changing origin or route', () => {
  const link = basePath => canvaControlUiConnectUrl({ config, runtimeConfig: {
    gateway: { ...runtimeConfig.gateway, controlUi: { basePath } },
  } });
  assert.equal(link(' console/team/ '), `https://claw.example.test/console/team${CANVA_CONTROL_UI_PATH}`);
  assert.equal(link('/'), `https://claw.example.test${CANVA_CONTROL_UI_PATH}`);
  for (const path of ['/console?override', '/console#fragment', '/console/..', '/%2e%2e', '/console)']) {
    assert.throws(() => link(path), /Invalid OpenClaw Control UI base path/);
  }
});

test('refuses missing credentials and untrusted origins', () => {
  assert.throws(() => canvaControlUiConnectUrl({ runtimeConfig, config: {} }), /not configured/);
  assert.throws(() => canvaControlUiConnectUrl({
    config,
    runtimeConfig: { gateway: { publicOrigin: 'http://claw.example.test' } },
  }), /HTTPS public origin/);
  assert.throws(() => canvaControlUiConnectUrl({ config, runtimeConfig: {} }), /Invalid URL/);
});

test('tool registration has fixed empty input and performs no network or OAuth setup', async () => {
  const registrations = [];
  const api = {
    pluginConfig: config,
    runtime: { config: { current: () => runtimeConfig } },
    registerTool: (factory, options) => registrations.push({ factory, options }),
  };
  registerCanvaChatConnectTool(api);
  assert.equal(registrations.length, 1);
  assert.deepEqual(registrations[0].options, { name: CANVA_CHAT_CONNECT_TOOL, workspaceAccess: false });
  const tool = registrations[0].factory({
    requesterProfile: { id: 'person-1' },
    assertInvocationCurrent() {},
  });
  assert.equal(tool.name, CANVA_CHAT_CONNECT_TOOL);
  assert.deepEqual(tool.parameters.properties, {});
  const output = await tool.execute('call-1', {});
  assert.match(output.content[0].text, /https:\/\/claw\.example\.test\/plugin\?plugin=canva&id=canva/);
  assert.doesNotMatch(JSON.stringify(output), /secret|token|state|authorization/i);
});

test('tool refuses anonymous chat and never accepts a supplied URL', async () => {
  const api = {
    pluginConfig: config,
    runtime: { config: { current: () => runtimeConfig } },
    registerTool(factory, options) { this.registration = { factory, options }; },
  };
  registerCanvaChatConnectTool(api);
  const tool = api.registration.factory({ requesterProfile: {} });
  await assert.rejects(() => tool.execute('call-1', { url: 'https://evil.example/' }), /authenticated person/);
});

test('requires host currentness guard and rejects unknown or aborted invocation input', async () => {
  const api = {
    pluginConfig: config,
    runtime: { config: { current: () => runtimeConfig } },
    registerTool(factory) { this.factory = factory; },
  };
  registerCanvaChatConnectTool(api);
  const tool = api.factory({ requesterProfile: { id: 'person-1' }, assertInvocationCurrent() {} });
  await assert.rejects(() => tool.execute('call-1', { unexpected: true }), /does not accept parameters/);
  await assert.rejects(() => tool.execute('call-1', {}, { aborted: true }), /cancelled/);
  await assert.rejects(() => api.factory({ requesterProfile: { id: 'person-1' } }).execute('call-1', {}), /authenticated person/);
});
