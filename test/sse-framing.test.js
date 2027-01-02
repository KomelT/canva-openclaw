import test from 'node:test';
import assert from 'node:assert/strict';
import { probeCanvaMcp } from '../src/mcp.js';

async function probe(text) {
  const bytes = new TextEncoder().encode(text);
  let offset = 0;
  const stream = new ReadableStream({
    pull(controller) {
      if (offset === bytes.length) controller.close();
      else controller.enqueue(bytes.slice(offset, ++offset));
    },
  });
  const replies = [
    Response.json({jsonrpc:'2.0', id:1, result:{protocolVersion:'2025-03-26', capabilities:{}}}),
    new Response(null, {status:202}),
    new Response(stream, {headers:{'content-type':'text/event-stream'}}),
  ];
  return probeCanvaMcp({headers:{Authorization:'synthetic'}}, {fetchImpl:async () => replies.shift()});
}

for (const [name, eol] of Object.entries({CR:'\r', LF:'\n', CRLF:'\r\n'})) {
  test(name + ' byte chunks preserve multiline SSE and filter unrelated ids', async () => {
    const event = [': heartbeat', 'data: {"id":9}', '', 'data: {"jsonrpc":"2.0",',
      'data: "id":2,', 'data: "result":{"tools":[{"name":"č"}]}}', '', ''].join(eol);
    assert.deepEqual(await probe(event), {ok:true});
  });
}
test('mixed endings cannot splice a JSON token across data lines', async () => {
  const event = 'data: {"jsonrpc":"2.0",\r\ndata: "id":2,"result":{"to\ndata: ols":[]}}\r\r';
  assert.deepEqual(await probe(event), {ok:false, reason:'unavailable'});
});
