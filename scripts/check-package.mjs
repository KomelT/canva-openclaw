import assert from 'node:assert/strict';
import { readFile,readdir,stat } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import {createHash} from 'node:crypto';
const pkg=JSON.parse(await readFile('package.json','utf8')), manifest=JSON.parse(await readFile('openclaw.plugin.json','utf8'));
assert.equal(pkg.version,manifest.version,'package/manifest version mismatch');
const ui=manifest.controlUi; assert.ok(ui&&typeof ui.entry==='string','missing UI entry'); assert.ok(Array.isArray(ui.styles)&&ui.styles.length,'missing UI CSS declaration');
const generated=[ui.entry,...ui.styles]; for(const f of generated){assert.ok(f.startsWith('dist/'),'UI files must be under dist'); await stat(f);}
assert.equal(new Set(generated).size,generated.length,'duplicate UI files');
const distFiles=[]; async function walk(d){for(const x of await readdir(d,{withFileTypes:true})){const p=`${d}/${x.name}`;if(x.isDirectory())await walk(p);else distFiles.push(p)}} await walk('dist');
assert.deepEqual(distFiles.sort(),generated.slice().sort(),'dist inventory contains missing or stale generated files');
const js=await readFile(ui.entry), css=await readFile(ui.styles[0]);
const opts=JSON.stringify({bundle:true,format:'esm',minify:true,sourcemap:false});
const hash=createHash('sha256').update(js).update(css).update(opts).digest('hex').slice(0,40);
assert.ok(ui.entry.includes(hash), 'generated asset hash does not match bundle/CSS/build options');
const source=await readFile('src/control-ui-entry.js','utf8'); for(const m of source.matchAll(/from\s+['"]([^'"]+)['"]/g)){const spec=m[1];if(spec.startsWith('.')&&!spec.endsWith('.css'))assert.ok(spec,'source import');}
const bundle=js.toString(); assert.match(bundle,/canWrite/);assert.match(bundle,/Disconnect locally/);assert.doesNotMatch(bundle,/Sign out/);assert.doesNotMatch(bundle,/(?:from|import\s*\()["']openclaw\//,'browser bundle must not require a bare OpenClaw import');
const files=JSON.parse(execFileSync('npm',['pack','--dry-run','--json'],{encoding:'utf8'}))[0].files.map(x=>x.path);
for(const bad of ['test/','build.mjs','scripts/','assets/composer-icon.png'])assert.equal(files.some(f=>f===bad||f.startsWith(bad)),false,`unexpected package file ${bad}`);
for(const required of ['index.js','openclaw.plugin.json','README.md','PROVENANCE.md','assets/icon.png',...generated])assert.ok(files.includes(required),`missing ${required}`);
for(const name of ['core','tool-plugin','gateway-request-authority','secret-ref-runtime'])assert.ok((await readFile('index.js','utf8')).includes(`openclaw/plugin-sdk/${name}`),`runtime import ${name} missing from source`);
console.log('package inventory, UI parity, and runtime imports validated');

const build=await readFile('build.mjs','utf8'),buildInner=await readFile('scripts/build-inner.mjs','utf8');
assert.ok(buildInner.includes("await mkdir(dist,{recursive:true})"),'build must create the dist parent');
assert.ok(buildInner.includes("(await readFile(join(target,'index.js')).then(x=>x.equals(js)))"),'existing content-addressed output must be byte-verified');
assert.ok(buildInner.indexOf('await rename(temp,manifestPath)') < buildInner.indexOf('for(const name of await readdir(uiRoot))'),'stale assets may only be cleaned after manifest publication');
const packedSet=new Set(files);
for(const file of files.filter(x=>x.endsWith('.js')&&(x==='index.js'||x.startsWith('src/')))){
 const code=await readFile(file,'utf8');
 for(const match of code.matchAll(/(?:from\s*|import\s*\()(['"])(\.\.?\/[^'"]+)\1/g)){
  const resolved=new URL(match[2],`file://${process.cwd()}/${file}`).pathname.slice(process.cwd().length+1);
  assert.ok(packedSet.has(resolved),`runtime local import ${file} -> ${match[2]} is absent from package`);
 }
}

assert.ok(build.includes("'/usr/bin/flock'")&&build.includes("'--nonblock','--no-fork'"),'build wrapper must use nonblocking kernel flock with no fork');
assert.ok(build.includes('CANVA_BUILD_INNER_TOKEN'),'inner execution requires narrow wrapper marker');
assert.ok(build.includes('75'),'flock contention has a defined nonzero exit code');
