import { CANVA_MCP_URL, refreshToken } from './oauth.js';
export function requesterIdentity(ctx){const id=ctx?.requesterSenderId;return typeof id==='string'&&id.trim()?id.trim():null;}
const locks=new Map();function withLock(id,fn){const prior=locks.get(id)??Promise.resolve();const next=prior.then(fn,fn);const tracked=next.finally(()=>{if(locks.get(id)===tracked)locks.delete(id)});locks.set(id,tracked);return tracked;}
export async function resolveCanvaConnection({store,context,clientId,clientSecret,now=Date.now(),refresh=refreshToken}){const id=requesterIdentity(context);if(!id)return null;return withLock(id,async()=>{let row=await store.lookup(id);if(!row?.accessToken)return null;if(Number(row.expiresAt??0)>now+60000)return{url:CANVA_MCP_URL,headers:{Authorization:'Bearer '+row.accessToken}};if(!row.refreshToken)return null;const observed=await store.observe(id);row=observed?.value??row;if(Number(row.expiresAt??0)>now+60000)return{url:CANVA_MCP_URL,headers:{Authorization:'Bearer '+row.accessToken}};let fresh;try{fresh=await refresh({refreshToken:row.refreshToken,clientId,clientSecret});}catch{return null;}const next={...fresh,refreshToken:fresh.refreshToken??row.refreshToken,generation:row.generation};const result=await store.compareAndApply(id,observed.comparison,{operation:'update',action:'set',value:next});if(result?.status==='conflict')row=await store.lookup(id);else row=next;return row?.accessToken&&Number(row.expiresAt??0)>now?{url:CANVA_MCP_URL,headers:{Authorization:'Bearer '+row.accessToken}}:null;});}

// A status check must verify the remote service, not infer availability from a token.
// This performs only MCP initialize and tools/list; it never executes a tool and never retries.
const MCP_PROTOCOL_VERSIONS = ['2025-03-26', '2024-11-05', '2024-10-07'];
const MCP_MAX_RESPONSE_BYTES = 256 * 1024;
class ResponseTooLarge extends Error {}
const MCP_MAX_SESSION_LENGTH = 512;

function responseHeader(response, name) {
  return response.headers?.get?.(name) ?? response.headers?.get?.(name.toLowerCase());
}

async function boundedResponseBody(response, contentType, signal, expectedId) {
  if (typeof response.text !== 'function' && typeof response.json === 'function') {
    const value = await response.json();
    if (Buffer.byteLength(JSON.stringify(value)) > MCP_MAX_RESPONSE_BYTES) throw new ResponseTooLarge();
    return value;
  }
  const reader = response.body?.getReader?.();
  if (!reader) {
    const text = await response.text();
    if (Buffer.byteLength(text) > MCP_MAX_RESPONSE_BYTES) throw new ResponseTooLarge();
    return JSON.parse(text);
  }
  const decoder = new TextDecoder();
  let bytes = 0;
  let buffer = '';
  const eventData = [];
  let afterCR = false;
  const isSse = contentType?.toLowerCase().includes('text/event-stream');
  function dispatch() {
    if (!eventData.length) return;
    const data = eventData.join('\n');
    eventData.length = 0;
    if (!data.trim()) return;
    const value = JSON.parse(data);
    if (value?.id === expectedId) return value;
  }
  try {
    while (!signal.aborted) {
      const next = await reader.read();
      if (next.done) break;
      const chunk = next.value instanceof Uint8Array ? next.value : new Uint8Array(next.value);
      bytes += chunk.byteLength;
      if (bytes > MCP_MAX_RESPONSE_BYTES) throw new ResponseTooLarge();
      const text = decoder.decode(chunk, { stream: true });
      if (!isSse) { buffer += text; continue; }
      // Dispatch CR immediately, even on a stream that stays open. Swallow only its paired LF.
      for (const char of text) {
        const pairedLF = afterCR && char === '\n';
        afterCR = char === '\r';
        if (pairedLF) continue;
        if (!afterCR && char !== '\n') { buffer += char; continue; }
        if (buffer === '') {
          const value = dispatch();
          if (value) return value;
        } else if (buffer === 'data' || buffer.startsWith('data:')) {
          eventData.push(buffer.slice(5).replace(/^ /, ''));
        }
        buffer = '';
      }
    }
    if (isSse) {
      const value = dispatch();
      if (value) return value;
    }
    if (isSse) throw Error('MCP response did not contain an event');
    return JSON.parse(buffer + decoder.decode());
  } finally {
    await reader.cancel().catch(() => {});
  }
}

export async function probeCanvaMcp(connection,{fetchImpl=globalThis.fetch,timeoutMs=5000}={}) {
  if (!connection?.headers?.Authorization || typeof fetchImpl !== 'function') return { ok:false, reason:'unavailable' };
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  let session;
  let negotiatedVersion;
  const call = async (method, params, id) => {
    const notification = id === undefined;
    const response = await fetchImpl(CANVA_MCP_URL, {
      method:'POST', redirect:'error',
      headers:{...connection.headers,'content-type':'application/json',accept:'application/json, text/event-stream',
        'MCP-Protocol-Version':negotiatedVersion ?? MCP_PROTOCOL_VERSIONS[0],...(session ? {'Mcp-Session-Id':session} : {})},
      body:JSON.stringify(notification ? {jsonrpc:'2.0',method,params} : {jsonrpc:'2.0',id,method,params}),
      signal:controller.signal,
    });
    if (response.status === 401) return { auth:true };
    if (!response.ok) return { unavailable:true };
    const header = responseHeader(response, 'mcp-session-id');
    if (header && header.length <= MCP_MAX_SESSION_LENGTH) session = header;
    if (notification) {
      await response.body?.cancel?.().catch?.(() => {});
      return {};
    }
    let body;
    try { body = await boundedResponseBody(response, responseHeader(response, 'content-type') ?? '', controller.signal, id); }
    catch (error) {
      if (method === 'tools/list' && error instanceof ResponseTooLarge) return { oversized:true };
      return { unavailable:true };
    }
    if (!body || body.jsonrpc !== '2.0' || body.id !== id || body.error || !body.result || typeof body.result !== 'object') return { unavailable:true };
    return body;
  };
  try {
    const initialized = await call('initialize',{protocolVersion:MCP_PROTOCOL_VERSIONS[0],capabilities:{},clientInfo:{name:'openclaw-canva-status',version:'0.2.0'}},1);
    if (initialized.auth) return {ok:false,reason:'expired'};
    if (initialized.unavailable || !MCP_PROTOCOL_VERSIONS.includes(initialized.result?.protocolVersion) ||
        !initialized.result?.capabilities || typeof initialized.result.capabilities !== 'object' ||
        Array.isArray(initialized.result.capabilities)) return {ok:false,reason:'unavailable'};
    negotiatedVersion = initialized.result.protocolVersion;
    const announced = await call('notifications/initialized',{});
    if (announced.auth || announced.unavailable) return {ok:false,reason:announced.auth?'expired':'unavailable'};
    const listed = await call('tools/list',{},2);
    if (listed.oversized) return {ok:false,reason:'tools_list_too_large'};
    if (listed.auth) return {ok:false,reason:'expired'};
    return Array.isArray(listed.result?.tools) ? {ok:true} : {ok:false,reason:'unavailable'};
  } catch {
    return {ok:false,reason:'unavailable'};
  } finally { clearTimeout(timer); controller.abort(); }
}

export async function inspectCanvaConnection({store,context,clientId,clientSecret,now=Date.now(),refresh=refreshToken,fetchImpl=globalThis.fetch}) {
  const id=requesterIdentity(context); if (!id) return {state:'not_connected'};
  const snapshot = await withLock(id,async()=>{
    let row=await store.lookup(id);
    if (!row?.accessToken) return {state:'not_connected'};
    if (Number(row.expiresAt??0)<=now+60000) {
      if (!row.refreshToken) return {state:'expired'};
      const observed=await store.observe(id); row=observed?.value??row;
      if (Number(row.expiresAt??0)<=now+60000) {
        let fresh;
        try { fresh=await refresh({refreshToken:row.refreshToken,clientId,clientSecret,fetchImpl}); }
        catch (error) { return {state:error?.code==='AUTH'?'expired':'mcp_unavailable'}; }
        const next={...fresh,refreshToken:fresh.refreshToken??row.refreshToken,generation:row.generation};
        const saved=await store.compareAndApply(id,observed.comparison,{operation:'update',action:'set',value:next});
        row=saved?.status==='conflict' ? await store.lookup(id) : next;
      }
    }
    if (!row?.accessToken) return {state:'expired'};
    return {accessToken:row.accessToken,generation:row.generation};
  });
  if (snapshot.state) return snapshot;
  // Network discovery must not queue behind or block the agent's token resolver.
  const probe=await probeCanvaMcp({url:CANVA_MCP_URL,headers:{Authorization:'Bearer '+snapshot.accessToken}},{fetchImpl});
  const current=await store.lookup(id);
  if (!current?.accessToken) return {state:'not_connected'};
  if (current.generation!==snapshot.generation || (probe.reason==='expired' && current.accessToken!==snapshot.accessToken)) return {state:'mcp_unavailable'};
  if (probe.reason==='tools_list_too_large') return {state:'mcp_unverified'};
  return {state:probe.ok?'connected':probe.reason==='expired'?'expired':'mcp_unavailable'};
}
