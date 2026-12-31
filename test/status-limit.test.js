import test from 'node:test';
import assert from 'node:assert/strict';
import { inspectCanvaConnection } from '../src/mcp.js';

const cap = 256 * 1024;
const list = JSON.stringify({ jsonrpc: '2.0', id: 2, result: { tools: [] } });
async function status(reply, calls = [], init = Response.json({
  jsonrpc: '2.0', id: 1, result: { protocolVersion: '2025-03-26', capabilities: {} },
})) {
  const responses = [init, new Response(null, { status: 202 }), reply];
  const result = await inspectCanvaConnection({
    context: { requesterSenderId: 'fixture' }, now: 0,
    store: { lookup: async () => ({ accessToken: 'fixture', expiresAt: 90000 }) },
    fetchImpl: async (_, options) => {
      calls.push(JSON.parse(options.body).method);
      return responses.shift();
    },
  });
  return result.state;
}

test('oversized tool list cancels the stream without retry or sign-out', async () => {
  const calls = [];
  let cancelled = false;
  const stream = new ReadableStream({
    start(controller) { controller.enqueue(new TextEncoder().encode(list.padEnd(cap + 1))); },
    cancel() { cancelled = true; },
  });
  assert.equal(await status(new Response(stream), calls), 'mcp_unverified');
  assert.equal(cancelled, true);
  assert.deepEqual(calls, ['initialize', 'notifications/initialized', 'tools/list']);
});

test('exact cap passes; fallback counts UTF-8 bytes', async () => {
  assert.equal(await status(new Response(list.padEnd(cap))), 'connected');
  const tools = [{ name: 'č'.repeat(cap / 2) }];
  const body = { jsonrpc: '2.0', id: 2, result: { tools } };
  assert.equal(await status({ ok: true, json: async () => body }), 'mcp_unverified');
  assert.equal(await status({ ok: true, text: async () => JSON.stringify(body) }), 'mcp_unverified');
});

test('auth, invalid lists and oversized initialization stay distinct from oversized lists', async () => {
  assert.equal(await status(new Response(null, { status: 401 })), 'expired');
  assert.equal(await status(new Response('invalid')), 'mcp_unavailable');
  assert.equal(await status(null, [], new Response(' '.repeat(cap + 1))), 'mcp_unavailable');
});
