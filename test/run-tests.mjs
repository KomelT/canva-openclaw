import { mkdtemp, rm, writeFile, access } from 'node:fs/promises';
import { constants } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { validatePeerDist } from '../scripts/peer-version.mjs';
import { verifyPeerMarkers } from '../scripts/verify-peer-markers.mjs';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const temp = await mkdtemp(join(tmpdir(), 'canva-plugin-test-'));
async function validDist(candidate) { try { await access(join(candidate, 'index.js'), constants.R_OK); await access(join(candidate, 'plugin-sdk'), constants.R_OK); return true; } catch { return false; } }
async function findDist() { if (process.env.OPENCLAW_TEST_DIST) { if (!await validDist(process.env.OPENCLAW_TEST_DIST)) throw Error(`Explicit OPENCLAW_TEST_DIST is invalid: ${process.env.OPENCLAW_TEST_DIST}`); return process.env.OPENCLAW_TEST_DIST; } const candidates = []; try { candidates.push(join(dirname(createRequire(import.meta.url).resolve('openclaw/package.json')), 'dist')); } catch {} for (const home of [process.env.OPENCLAW_HOME, process.env.OPENCLAW_STATE_DIR]) if (home) candidates.push(join(home, 'current', 'dist')); for (const candidate of candidates) if (await validDist(candidate)) return candidate; return null; }
const packageRoot = await findDist();
if (packageRoot) await validatePeerDist(packageRoot);
if (process.env.OPENCLAW_REQUIRE_PEER === '1' && !packageRoot) { console.error('OPENCLAW_REQUIRE_PEER=1 but no valid OpenClaw dist was found'); process.exit(1); }
const loader = join(temp, 'loader.mjs');
const stubDir = join(temp, 'stubs');
await writeFile(join(temp, 'core.mjs'), 'export function definePluginEntry(x){return x;} export function buildJsonPluginConfigSchema(x){return x;}');
await writeFile(join(temp, 'tool.mjs'), 'export const toolPluginMetadataSymbol=Symbol("tool");');
await writeFile(join(temp, 'authority.mjs'), 'export function getGatewayRequestAuthorityV1(){return null;}');
await writeFile(join(temp, 'secret.mjs'), 'export async function resolveSecretRefValues(){return new Map();}');
await writeFile(join(temp, 'control.mjs'), 'export function defineControlUiPlugin(x){return x;}');
await writeFile(loader, `import { pathToFileURL } from 'node:url';\nconst root = ${JSON.stringify(packageRoot)}; const stub = ${JSON.stringify(temp)};\nexport async function resolve(specifier, context, nextResolve) { if (root && specifier === 'openclaw') return { url: pathToFileURL(root + '/index.js').href, shortCircuit: true }; if (root && specifier.startsWith('openclaw/plugin-sdk/')) return { url: pathToFileURL(root + '/plugin-sdk/' + specifier.slice(19) + '.js').href, shortCircuit: true }; if (!root && specifier === 'openclaw/plugin-sdk/core') return {url:pathToFileURL(stub+'/core.mjs').href,shortCircuit:true}; if (!root && specifier === 'openclaw/plugin-sdk/tool-plugin') return {url:pathToFileURL(stub+'/tool.mjs').href,shortCircuit:true}; if (!root && specifier === 'openclaw/plugin-sdk/gateway-request-authority') return {url:pathToFileURL(stub+'/authority.mjs').href,shortCircuit:true}; if (!root && specifier === 'openclaw/plugin-sdk/secret-ref-runtime') return {url:pathToFileURL(stub+'/secret.mjs').href,shortCircuit:true}; if (!root && specifier === 'openclaw/plugin-sdk/control-ui') return {url:pathToFileURL(stub+'/control.mjs').href,shortCircuit:true}; return nextResolve(specifier, context); }\n`);
const peerEntryMarker=join(temp,'peer-entry.passed'), realStoreMarker=join(temp,'real-store.passed');
const child = spawn(process.execPath, ['--experimental-loader', loader, '--test', join(root, 'test/plugin.test.js'), join(root, 'test/control-ui.test.js'), join(root, 'test/clawhub-summary.test.js'), join(root, 'test/real-keyed-store.test.js'), join(root, 'test/generated-tracking.test.js'), join(root, 'test/required-peer-markers.test.js')], { cwd: root, env: { ...process.env, OPENCLAW_TEST_DIST: packageRoot ?? '', CANVA_PEER_ENTRY_MARKER:peerEntryMarker, CANVA_REAL_STORE_MARKER:realStoreMarker, CANVA_ENTRY_INTEGRATION: packageRoot ? '1' : '0' }, stdio: 'inherit' });
let code = await new Promise((resolve) => { child.once('error', () => resolve(1)); child.once('exit', (value, signal) => resolve(signal ? 1 : value ?? 1)); });
if(code===0&&process.env.OPENCLAW_REQUIRE_PEER==='1')code=await verifyPeerMarkers([['entry',peerEntryMarker],['real-store',realStoreMarker]])
await rm(temp, { recursive: true, force: true });
process.exitCode = code;
