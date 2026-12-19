import test from'node:test';import assert from'node:assert/strict';import{parseSummary,validateSummary}from'../scripts/check-clawhub-summary.mjs';
const clean=`Plugin Inspector: PASS\nBreakages: 0\nWarnings: 0\nFindings: 0\nReports written: Warnings: 9\n`;
test('ClawHub parser accepts exact clean summary and ignores later headings',()=>{assert.deepEqual(validateSummary(clean),{Breakages:0,Warnings:0,Findings:0});assert.equal(parseSummary(clean.replace('Findings: 0','Findings: none')).Findings,0)});
test('ClawHub parser rejects nonzero and missing summary counts',()=>{assert.throws(()=>validateSummary(clean.replace('Warnings: 0','Warnings: 1')),/Warnings must be zero/);assert.throws(()=>validateSummary('Plugin Inspector: PASS\nReports written: Findings: 0\n'),/summary count missing/)});
