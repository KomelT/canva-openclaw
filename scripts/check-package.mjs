import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
const pkg=JSON.parse(await readFile('package.json','utf8')), manifest=JSON.parse(await readFile('openclaw.plugin.json','utf8'));
assert.equal(pkg.version,manifest.version,'package/manifest version mismatch');
const files=JSON.parse(execFileSync('npm',['pack','--dry-run','--json'],{encoding:'utf8'}))[0].files.map(x=>x.path);
for(const bad of ['test/','build.mjs','scripts/','assets/composer-icon.png']) assert.equal(files.some(f=>f===bad||f.startsWith(bad)),false,`unexpected package file ${bad}`);
for(const required of ['index.js','openclaw.plugin.json','README.md','PROVENANCE.md','assets/icon.png','dist/'+manifest.controlUi.entry.split('/').slice(1).join('/')]) assert.ok(files.includes(required),`missing ${required}`);
