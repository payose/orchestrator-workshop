// Runs every example as a reader would with `npx tsx examples/NN-*.ts`
// (calling the local tsx binary directly, so npm's own warnings stay out of stderr).
// Stage 5 gets its answer on stdin, so "Approve? (y/N)" is answered for real.

import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { test } from 'node:test';
import { promisify } from 'node:util';

const run = promisify(execFile);
const root = new URL('..', import.meta.url).pathname;
const LIVE_VARS = ['CLOUDFLARE_ACCOUNT_ID', 'CLOUDFLARE_API_TOKEN', 'D1_DATABASE_ID'];

function example(file: string, args: string[] = [], input = '') {
  const env = { ...process.env };
  for (const name of LIVE_VARS) delete env[name];
  const child = run(`${root}node_modules/.bin/tsx`, [`examples/${file}`, ...args], { cwd: root, env });
  child.child.stdin?.end(input);
  return child;
}

test('01: the model answers a prompt', async () => {
  const { stdout, stderr } = await example('01-model.ts', ['What is a rollback?']);
  assert.match(stdout, /^\[local\] model: scripted/);
  assert.match(stdout, /> What is a rollback\?\n< \(scripted reply\) You asked: "What is a rollback\?"/);
  assert.equal(stderr, '');
});

test('02: one agent investigates with every tool', async () => {
  const { stdout } = await example('02-agent.ts');
  assert.match(stdout, /\[agent\] tools: getErrorRate, getFailureWindow, queryQuoteEvents, listDeployments/);
  assert.match(stdout, /\[agent\] step 3: queryQuoteEvents\(\{"httpStatus":500\}\) -> ok/);
  assert.match(stdout, /\[agent\] answered in 5 steps\n {2}Total requests: 7\n/);
  assert.match(stdout, /First failure: 2026-11-04T10:00:00\.000Z/);
  assert.match(stdout, /22222222-2222-4222-8222-222222222222 v2 2026-11-04T09:30:00\.000Z/);
});

test('03: specialists run concurrently, findings are merged and correlated by time', async () => {
  const { stdout } = await example('03-orchestrate.ts');
  assert.match(stdout, /\[telemetry\] started.*\n\[deployment\] started/);
  assert.match(stdout, /\[merge\] succeeded: 2 of 2 specialists finished/);
  assert.match(stdout, / {2}\[deployment\] 11111111-1111-4111-8111-111111111111 v1 2026-11-04T08:00:00\.000Z/);
  assert.match(stdout, / {2}v2 +2026-11-04T09:30:00\.000Z {2}<- deployed inside the window/);
  assert.match(stdout, /Suspected deployment: v2 .*\n {2}This is a correlation in time, not proof that v2 caused the failures\./);
  assert.doesNotMatch(stdout, /VERIFIED/);
});

test('03: a failed specialist is kept visible and the run is partial', async () => {
  const { stdout } = await example('03-orchestrate.ts', ['--scenario', 'specialist-failure']);
  assert.match(stdout, /\[merge\] partial: 1 of 2 specialists finished/);
  assert.match(stdout, /\[deployment\] failed: Inference failed/);
  assert.match(stdout, /No suspect: no specialist reported the deployment history\./);
});

test('04: every claim is checked against the evidence', async () => {
  const { stdout } = await example('04-verify.ts');
  assert.match(stdout, /VERIFIED {5}version 22222222 is v2, deployed 2026-11-04T09:30:00\.000Z/);
  assert.match(stdout, /VERIFIED {5}first failure = 2026-11-04T10:00:00\.000Z/);
  assert.match(stdout, /\[verify\] investigation succeeded, confidence 100% \(10 known, 0 uncertain\)/);
});

test('04: a hallucination is contradicted', async () => {
  const { stdout } = await example('04-verify.ts', ['--scenario', 'hallucination']);
  assert.match(stdout, /CONTRADICTED request bbbbbbbb is standard - Evidence says priority/);
  assert.match(stdout, /investigation partial, confidence 90% \(9 known, 1 uncertain\)/);
});

test('05: "y" approves and only then runs the simulated rollback', async () => {
  const { stdout } = await example('05-approve.ts', [], 'y\n');
  assert.match(stdout, /\[proposal\] rollback \(simulated\)\n {2}target: {3}v1 \(11111111-/);
  assert.match(stdout, /Suspected from timing, not proven to be the cause\./);
  assert.match(stdout, /Approve\? \(y\/N\) y\n\[human\] approved\n\[remediation\] Simulated rollback to v1 .*No Cloudflare deployment was changed\./);
});

for (const [label, input] of [['"n"', 'n\n'], ['Enter', '\n'], ['"maybe"', 'maybe\n'], ['no input at all', '']]) {
  test(`05: ${label} rejects and nothing is executed`, async () => {
    const { stdout } = await example('05-approve.ts', [], input);
    assert.match(stdout, /Approve\? \(y\/N\)/);
    assert.match(stdout, /\[human\] rejected\. Nothing was executed\./);
    assert.doesNotMatch(stdout, /approved|Simulated rollback/);
  });
}

test('05: without a suspect there is no proposal and no prompt', async () => {
  const { stdout } = await example('05-approve.ts', ['--scenario', 'specialist-failure'], 'y\n');
  assert.match(stdout, /\[proposal\] none: No suspect: no specialist reported the deployment history\./);
  assert.doesNotMatch(stdout, /Approve\?|Simulated rollback/);
});

test('--live without configuration fails fast with a one-line error', async () => {
  await assert.rejects(example('02-agent.ts', ['--live']), (error: { code: number; stdout: string; stderr: string }) => {
    assert.equal(error.code, 1);
    assert.equal(error.stderr, '\nError: Live mode needs CLOUDFLARE_ACCOUNT_ID, CLOUDFLARE_API_TOKEN. See README.md, "Live mode".\n');
    assert.doesNotMatch(error.stdout, /scripted/);
    return true;
  });
});
