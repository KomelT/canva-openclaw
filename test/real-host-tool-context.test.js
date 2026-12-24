import test from 'node:test';
import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { registerCanvaChatConnectTool } from '../src/chat-connect.js';

const dist = process.env.OPENCLAW_TEST_DIST;
const files = dist ? await readdir(dist) : [];

async function hostModule(prefix, marker) {
  for (const name of files.filter(name => name.startsWith(prefix) && name.endsWith('.mjs'))) {
    const path = join(dist, name);
    const source = await readFile(path, 'utf8');
    if (source.includes(marker)) return { path, source };
  }
  return null;
}

test('pinned OpenClaw builds requester context and forwards host invocation authority to plugin factories', { skip: !dist }, async () => {
  const projection = await hostModule('openclaw-tools.plugin-context-', 'function resolveOpenClawPluginToolInputs(');
  // 2026.12.14 inlines this projection in the resolver rather than exporting it.
  const { source } = projection ?? await hostModule('openclaw-plugin-tools-', 'requesterProfile:') ?? {};
  assert.ok(source, 'OpenClaw plugin context projection not found');
  assert.match(source, /requesterProfile:\s*readWebchatMcpRequester\([^)]*\)\?\.initiatingProfile/);
  const resolver = await hostModule('tools-', 'function createPluginToolFactoryContext(');
  assert.ok(resolver, 'OpenClaw plugin factory context resolver not found');
  assert.match(resolver.source, /context:\s*\w+\.context,\s*assertInvocationCurrent:\s*\w+\.assertInvocationCurrent/);
  assert.match(resolver.source, /assertInvocationCurrent:\s*\w+\.contextVersion\s*===\s*2\s*\|\|\s*\w+\.assertInvocationCurrent\s*\?\s*assertInvocationCurrent/);

  if (!projection) return;
  const callerModule = await hostModule('gateway-caller-context-', 'export{captureGatewayForkRequester,');
  assert.ok(callerModule, 'OpenClaw gateway caller context module not found');
  const caller = await import(pathToFileURL(callerModule.path).href);
  const { t: project } = await import(pathToFileURL(projection.path).href);
  const sessionKey = 'canva-context-test';
  const runtimeConfig = { gateway: { publicOrigin: 'https://claw.example.test' } };
  const projectContext = () => project({
    options: { runSessionKey: sessionKey }, runtimeConfig, getRuntimeConfig: () => runtimeConfig,
  }).context;
  const authenticated = await caller.withGatewayToolCallerIdentity({
    agentId: 'main', sessionKey, webchatMcpRequester: { initiatingProfile: { id: 'host-profile-42' } },
  }, projectContext);
  const anonymous = projectContext();
  assert.deepEqual(authenticated.requesterProfile, { id: 'host-profile-42' });
  assert.equal(anonymous.requesterProfile, undefined);

  let factory;
  registerCanvaChatConnectTool({
    pluginConfig: { clientId: 'test-client', clientSecret: 'test-secret' },
    runtime: { config: { current: () => runtimeConfig } },
    registerTool(fn) { factory = fn; },
  });
  // The host resolver supplies this guard separately from user identity.
  const withGuard = context => ({ ...context, assertInvocationCurrent() {} });
  const result = await factory(withGuard(authenticated)).execute('fixture-call', {});
  assert.match(result.content[0].text, /https:\/\/claw\.example\.test\/plugin\?plugin=canva&id=canva/);
  await assert.rejects(() => factory(withGuard(anonymous)).execute('fixture-call', {}), /authenticated person/);
});
