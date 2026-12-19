import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs/promises';import {deriveRedirectUri,createOAuthState,authorizationUrl,consumeCallback,exchangeCode,normalizeTokens,TOKEN_URL,CANVA_SCOPES,CALLBACK_PATH} from '../src/oauth.js';import {resolveCanvaConnection} from '../src/mcp.js';import {registerCanvaPlugin} from '../index.js';
const m=JSON.parse(await fs.readFile(new URL('../openclaw.plugin.json',import.meta.url)));
test('manifest object shape and masked required secrets',()=>{assert.deepEqual(m.configSchema.required,['clientId','clientSecret']);assert.deepEqual(m.configContracts.secretInputs.paths.map(x=>x.expected),['stringOrSecretRef','stringOrSecretRef']);for(const k of ['clientId','clientSecret'])assert.equal(m.uiHints[k].sensitive,true);assert.equal(typeof m.mcpServers,'object');assert.deepEqual(m.mcpServers.canva,{url:'https://api.canva.com/connect/v1/mcp',transport:'streamable-http'});assert.equal(m.mcpServers.canva.enabledWhen,undefined)});
test('OAuth routes have exact auth contracts',async()=>{const s=await fs.readFile(new URL('../index.js',import.meta.url),'utf8');assert.match(s,/registerHttpRoute\(\{path:'\/oauth\/mcp\/canva\/connect',auth:'gateway',match:'exact'/);assert.match(s,/registerHttpRoute\(\{path:CALLBACK_PATH,auth:'plugin',match:'exact'/);assert.match(s,/res\.statusCode=302/);assert.match(s,/res\.setHeader\('Location',location\)/);assert.match(s,/transactions\.consume\(q\.state\)/);assert.match(s,/tokens\.compareAndApply\(result\.requesterId/)});
test('production callback URL avoids the core MCP callback',()=>{assert.notEqual(CALLBACK_PATH,'/oauth/mcp/callback');assert.equal(deriveRedirectUri('https://claw.podjetni.si/'),'https://claw.podjetni.si/oauth/mcp/canva/callback');assert.throws(()=>deriveRedirectUri('http://localhost:3000'))});
test('PKCE, exact Canva scopes/resource, and atomic consume model',()=>{const t=createOAuthState({now:0,requesterId:'person-1'});const u=new URL(authorizationUrl({clientId:'id',redirectUri:'https://x/cb',transaction:t}));assert.equal(u.searchParams.get('code_challenge_method'),'S256');assert.equal(u.searchParams.get('resource'),'https://api.canva.com/connect/v1/mcp');assert.equal(u.searchParams.get('scope'),CANVA_SCOPES);assert.equal(consumeCallback({query:{state:t.state,code:'c'},transaction:t,now:1}).requesterId,'person-1');assert.throws(()=>consumeCallback({query:{state:t.state,code:'c'},transaction:t,now:1}))});
test('official store methods only and requesterSenderId isolation',async()=>{const calls=[];const rows=new Map([['person-a',{accessToken:'tok',expiresAt:Date.now()+3600000}]]);const store={lookup:async k=>(calls.push(['lookup',k]),rows.get(k)),observe:async k=>({value:rows.get(k),comparison:'v'}),compareAndApply:async()=>({status:'applied'}),register:async()=>{},registerIfAbsent:async()=>{},consume:async()=>{},delete:async()=>{}};assert.deepEqual(await resolveCanvaConnection({store,context:{requesterSenderId:'person-a'}}),{url:'https://api.canva.com/connect/v1/mcp',headers:{Authorization:'Bearer tok'}});assert.deepEqual(await resolveCanvaConnection({store,context:{requesterSenderId:'person-b'}}),null);assert.deepEqual(calls,[['lookup','person-a'],['lookup','person-b']])});
test('token refresh concurrency one fetch and stable token',async()=>{let fetches=0;const row={accessToken:'old',refreshToken:'r',expiresAt:0};const store={lookup:async()=>row,observe:async()=>({value:row,comparison:'v'}),compareAndApply:async(k,c,o)=>{Object.assign(row,o.value);return{status:'applied'}}};const refresh=async()=>{fetches++;await new Promise(r=>setTimeout(r,10));return{accessToken:'new',expiresAt:Date.now()+3600000}};const [a,b]=await Promise.all([resolveCanvaConnection({store,context:{requesterSenderId:'p'},refresh}),resolveCanvaConnection({store,context:{requesterSenderId:'p'},refresh})]);assert.equal(fetches,1);assert.equal(a.headers.Authorization,b.headers.Authorization);assert.equal(a.headers.Authorization,'Bearer new')});
test('CAS conflict reload does not overwrite',async()=>{const row={accessToken:'other',refreshToken:'r2',expiresAt:Date.now()+3600000};let applied,lookups=0;const store={lookup:async()=>{lookups++;return lookups===1?{accessToken:'old',refreshToken:'r',expiresAt:0}:row},observe:async()=>({value:{accessToken:'old',refreshToken:'r',expiresAt:0},comparison:'v'}),compareAndApply:async()=>{applied=true;return{status:'conflict'}}};const x=await resolveCanvaConnection({store,context:{requesterSenderId:'p'},refresh:async()=>({accessToken:'bad',expiresAt:Date.now()+3600000})});assert.equal(applied,true);assert.equal(x.headers.Authorization,'Bearer other')});
test('token normalization, resource, and Basic auth',async()=>{let got;const x=await exchangeCode({code:'c',verifier:'v',clientId:'id',clientSecret:'secret',redirectUri:'https://x/cb',fetchImpl:async(u,o)=>{got={u,o};return{ok:true,json:async()=>({access_token:'a',refresh_token:'r',expires_in:60})}}});assert.equal(got.u,TOKEN_URL);assert.match(got.o.headers.authorization,/^Basic /);assert.equal(new URLSearchParams(got.o.body).get('resource'),'https://api.canva.com/connect/v1/mcp');assert.equal(x.accessToken,'a');assert.equal(x.refreshToken,'r');assert.ok(x.expiresAt)});

test('actual entry registers host contracts through exact OpenClaw package resolution', { skip: process.env.CANVA_ENTRY_INTEGRATION !== '1' ? 'valid OpenClaw peer dist not available' : false }, async () => {
  const root = new URL('..', import.meta.url).pathname;
  const entry = (await import('../index.js?registration-harness')).default;
  const routes = [], resolvers = [], methods = [], stores = [];
  const api = {
    pluginConfig: { clientId: 'id', clientSecret: 'secret' },
    runtime: { state: { openKeyedStoreV2: options => (stores.push(options), { registerIfAbsent: async () => true, consume: async () => null, register: async () => {}, delete: async () => {} }) }, config: { current: () => ({ gateway: { publicOrigin: 'https://example.test' } }) } },
    registerHttpRoute: route => routes.push(route),
    registerMcpServerConnectionResolver: resolver => resolvers.push(resolver),
    registerGatewayMethod: (name, handler, options) => methods.push({ name, handler, options }),
  };
  entry.register(api);
  assert.deepEqual(routes.map(x => ({ path: x.path, auth: x.auth, match: x.match })), [{ path: '/oauth/mcp/canva/connect', auth: 'gateway', match: 'exact' }, { path: '/oauth/mcp/canva/callback', auth: 'plugin', match: 'exact' }]);
  assert.deepEqual(resolvers.map(x => x.serverName), ['canva']);
  assert.deepEqual(stores, [{ namespace: 'canva-tokens', retention: 'retained' }, { namespace: 'canva-oauth-transactions', maxEntries: 100, defaultTtlMs: 600000, overflowPolicy: 'reject-new' }]);
  assert.deepEqual(methods.map(x => [x.name, x.options.scope]), [['canva.connect', 'operator.write'], ['canva.status', 'operator.read'], ['canva.signout', 'operator.write']]);
  assert.equal(api.canva, undefined); assert.equal(api.tools, undefined);
  const unauthenticated = { statusCode: 0, body: '', headers: {}, setHeader(k,v) { this.headers[k] = v; }, end(x = '') { this.body = x; } };
  await routes[0].handler({ method: 'GET', url: '/oauth/mcp/canva/connect' }, unauthenticated);
  assert.equal(unauthenticated.statusCode, 401);
});

test('callback handler consumes a state only once under concurrent delivery', async () => {
  const entry = (await import('../index.js?callback-harness')).default;
  let consumed = false, exchanges = 0, registrations = 0;
  const tx = { state: 'same', verifier: 'v', requesterId: 'person', expiresAt: Date.now() + 10000 };
  const stores = [];
  const tokenStore = { observe: async () => ({ value: undefined, comparison: undefined }), compareAndApply: async () => ({ status: 'applied' }) };
  const api = { pluginConfig: { clientId: 'id', clientSecret: 'secret' }, runtime: { state: { openKeyedStoreV2: options => { const s = options.namespace.includes('transactions') ? { consume: async () => { await new Promise(r => setTimeout(r, 5)); if (consumed) return null; consumed = true; return tx; }, registerIfAbsent: async () => true } : { observe: tokenStore.observe, compareAndApply: async (...args) => { registrations++; return tokenStore.compareAndApply(...args); } }; stores.push(s); return s; } }, config: { current: () => ({ gateway: { publicOrigin: 'https://example.test' } }) } }, registerGatewayMethod: () => {}, registerMcpServerConnectionResolver: () => {}, registerHttpRoute: r => stores.route = r };
  entry.register(api); const fetchImpl = globalThis.fetch; globalThis.fetch = async () => { exchanges++; return { ok: true, json: async () => ({ access_token: 'a', expires_in: 3600 }) }; };
  try { const response = () => ({ statusCode: 0, body: '', end(x) { this.body = x; } }); const a = response(), b = response(); await Promise.all([stores.route.handler({ url: '/oauth/mcp/canva/callback?state=same&code=c' }, a), stores.route.handler({ url: '/oauth/mcp/canva/callback?state=same&code=c' }, b)]); assert.equal(exchanges, 1); assert.equal(registrations, 1); assert.equal([a.statusCode, b.statusCode].filter(x => x === 200).length, 1); } finally { globalThis.fetch = fetchImpl; }
});

test('connect route enforces GET and authenticated redirect contract', async () => {
  let registered, current = 0, revalidated = 0;
  const authority = { assertCurrent(){ current++; }, async revalidate(){ revalidated++; } };
  const routes = [];
  const api = { pluginConfig: { clientId: 'configured-id', clientSecret: 'secret' }, runtime: { state: { openKeyedStoreV2: options => options.namespace.includes('transactions') ? { registerIfAbsent: async (state, tx) => (registered = { state, tx }, true) } : { observe: async () => ({ value: undefined, comparison: undefined }), compareAndApply: async () => ({ status: 'applied' }) } }, config: { current: () => ({ gateway: { publicOrigin: 'https://example.test' } }) } }, registerGatewayMethod: () => {}, registerMcpServerConnectionResolver: () => {}, registerHttpRoute: r => routes.push(r) };
  registerCanvaPlugin(api, { authorityProvider: () => ({ authority, id: 'person-42' }) });
  const response = () => ({ statusCode: 0, headers: {}, body: 'unset', setHeader(k,v){ this.headers[k] = v }, end(x){ this.body = x ?? '' } });
  const post = response(); await routes[0].handler({ method: 'POST' }, post);
  assert.equal(post.statusCode, 405); assert.equal(post.headers.Allow, 'GET'); assert.equal(post.body, ''); assert.equal(registered, undefined); assert.equal(current, 0);
  const get = response(); await routes[0].handler({ method: 'GET' }, get);
  assert.equal(get.statusCode, 302); assert.equal(get.body, ''); assert.equal(current, 2); assert.equal(revalidated, 1);
  assert.equal(registered.tx.requesterId, 'person-42'); assert.equal(registered.state, registered.tx.state);
  const u = new URL(get.headers.Location); assert.equal(u.origin + u.pathname, 'https://www.canva.com/api/oauth/authorize');
  assert.equal(u.searchParams.get('client_id'), 'configured-id'); assert.equal(u.searchParams.get('redirect_uri'), 'https://example.test/oauth/mcp/canva/callback'); assert.equal(u.searchParams.get('state'), registered.state); assert.equal(u.searchParams.get('code_challenge_method'), 'S256'); assert.ok(u.searchParams.get('code_challenge')); assert.equal(u.searchParams.get('client_secret'), null);
});

test('signout retries a compare-and-apply conflict from a fresh observation', async () => {
  const observations = [{ value: { generation: 3 }, comparison: 'a' }, { value: { generation: 8 }, comparison: 'b' }];
  const writes = [];
  const methods = [];
  const authority = { assertCurrent() {}, async revalidate() {} };
  const api = {
    pluginConfig: { clientId: 'id', clientSecret: 'secret' },
    runtime: { state: { openKeyedStoreV2: options => options.namespace.includes('transactions') ? {} : { observe: async () => observations.shift(), compareAndApply: async (...args) => { writes.push(args); return writes.length === 1 ? { status: 'conflict' } : { status: 'applied' }; } } }, config: { current: () => ({}) } },
    registerGatewayMethod: (name, handler) => methods.push({ name, handler }), registerMcpServerConnectionResolver() {}, registerHttpRoute() {}, logger: { warn() {} },
  };
  registerCanvaPlugin(api, { authorityProvider: () => ({ authority, id: 'person' }) });
  let response;
  await methods.find(x => x.name === 'canva.signout').handler({ respond: (ok, value) => { response = { ok, value }; } });
  assert.deepEqual(response, { ok: true, value: { connected: false } });
  assert.equal(writes.length, 2);
  assert.equal(writes[0][1], 'a'); assert.equal(writes[0][2].value.generation, 4);
  assert.equal(writes[1][1], 'b'); assert.equal(writes[1][2].value.generation, 9);
});

test('refresh preserves generation so stale callbacks/sign-outs remain monotonic',async()=>{const row={accessToken:'old',refreshToken:'r',expiresAt:0,generation:12};let written;const store={lookup:async()=>row,observe:async()=>({value:{...row},comparison:'v'}),compareAndApply:async(k,c,o)=>(written=o.value,{status:'applied'})};await resolveCanvaConnection({store,context:{requesterSenderId:'p'},refresh:async()=>({accessToken:'fresh',expiresAt:Date.now()+3600000})});assert.equal(written.generation,12);assert.equal(row.generation,12);});

test('stale callback remains rejected after refreshed generation is superseded by local disconnect',async()=>{const routes=[];let exchanges=0;const api={pluginConfig:{clientId:'id',clientSecret:'secret'},runtime:{state:{openKeyedStoreV2:o=>o.namespace.includes('transactions')?{consume:async()=>({requesterId:'p',credentialGeneration:7,verifier:'v',expiresAt:Date.now()+10000})}:{observe:async()=>({value:{generation:8},comparison:'v'}),compareAndApply:async()=>{throw Error('must not write')}}},config:{current:()=>({gateway:{publicOrigin:'https://example.test'}})}},registerGatewayMethod(){},registerMcpServerConnectionResolver(){},registerHttpRoute:r=>routes.push(r)};registerCanvaPlugin(api,{authorityProvider:()=>({id:'p',authority:{assertCurrent(){},async revalidate(){}}})});const old=globalThis.fetch;globalThis.fetch=async()=>{exchanges++;throw Error('must not exchange')};try{const res={statusCode:0,end(){}};await routes[1].handler({url:'/oauth/mcp/canva/callback?state=s&code=c'},res);assert.equal(res.statusCode,400);assert.equal(exchanges,0)}finally{globalThis.fetch=old}});
