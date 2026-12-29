import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// Verbatim TINY_PNG constant from test/desktop-extension.test.mjs
const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);

// House CLI harness — mirrors test/sogni-agent.test.mjs (spawn via the loader
// that stubs the Sogni SDK import, hermetic env, temp HOME). Plan-only mode
// never touches the network, but the env/stub conventions still apply.
function prepareCliRun(envOverrides = {}) {
  const tempHome = mkdtempSync(join(tmpdir(), 'sogni-reel-test-'));
  const statePath = join(tempHome, 'state.json');
  const loaderPath = join(process.cwd(), 'test', 'loader.mjs');
  const cliPath = join(process.cwd(), 'sogni-agent.mjs');
  const env = {
    ...process.env,
    HOME: tempHome,
    USERPROFILE: tempHome,
    OPENCLAW_CONFIG_PATH: join(tempHome, 'openclaw.json'),
    OPENCLAW_PLUGIN_CONFIG: '',
    SOGNI_API_KEY: 'test-api-key',
    SOGNI_AGENT_TEST_STATE_PATH: statePath,
    NODE_NO_WARNINGS: '1',
  };
  Object.assign(env, envOverrides);
  return { env, loaderPath, cliPath };
}

function runCli(args, envOverrides = {}) {
  const { env, loaderPath, cliPath } = prepareCliRun(envOverrides);
  const result = spawnSync(
    process.execPath,
    ['--loader', loaderPath, cliPath, ...args],
    { env, encoding: 'utf8' },
  );
  if (result.error) throw result.error;
  return { exitCode: result.status, stdout: result.stdout, stderr: result.stderr };
}

function reelDir(count = 2) {
  const dir = mkdtempSync(join(tmpdir(), 'sogni-reel-'));
  for (let i = 0; i < count; i++) writeFileSync(join(dir, `img-${i}.png`), TINY_PNG);
  return dir;
}

test('--source-reel --reel-plan-only prints a plan naming every image, without rendering', async () => {
  const dir = reelDir(3);
  const r = runCli(['--source-reel', dir, '--reel-plan-only', '--no-update-check']);
  assert.equal(r.exitCode, 0, `stderr: ${r.stderr}`);
  for (const f of ['img-0.png', 'img-1.png', 'img-2.png']) {
    assert.ok(r.stdout.includes(f), `plan must name ${f}\n${r.stdout}`);
  }
  assert.match(r.stdout, /transition/i);
  // Plan-only must not render: no "complete" / stitching messaging.
  assert.doesNotMatch(r.stdout, /SourceReel complete/);
  assert.match(r.stdout, /without --reel-plan-only to render/i);
});

test('plan-only respects --no-reel-loop (no final last->first transition)', async () => {
  const dir = reelDir(2);
  const looped = runCli(['--source-reel', dir, '--reel-plan-only', '--no-update-check']);
  const unlooped = runCli(['--source-reel', dir, '--reel-plan-only', '--no-reel-loop', '--no-update-check']);
  assert.equal(looped.exitCode, 0, `stderr: ${looped.stderr}`);
  assert.equal(unlooped.exitCode, 0, `stderr: ${unlooped.stderr}`);
  // Count planned transition entries via the "NN-to-NN" key format the plan prints.
  const keyCount = (s) => (s.match(/\d{2}-to-\d{2}/g) ?? []).length;
  assert.equal(keyCount(looped.stdout), 2, 'looped 2-image reel plans 2 transitions');
  assert.equal(keyCount(unlooped.stdout), 1, 'unlooped 2-image reel plans 1 transition');
  assert.ok(keyCount(looped.stdout) > keyCount(unlooped.stdout), 'loop plan has one more transition');
  assert.match(looped.stdout, /Loop last.*first: yes/i);
  assert.match(unlooped.stdout, /Loop last.*first: no/i);
});

test('--source-reel with a missing folder fails with a helpful error', async () => {
  const r = runCli(['--source-reel', '/nonexistent/reel-folder', '--reel-plan-only', '--no-update-check']);
  assert.notEqual(r.exitCode, 0);
  assert.match(r.stderr + r.stdout, /folder|directory|not found|no such/i);
});

// DEVIATION from the brief sketch: the recovered implementation PERMITS a
// single-image folder (buildSourceReelPlan only fatals on ZERO images; a
// 1-image reel simply plans zero transitions). Pinning the actual behavior.
test('--source-reel with a single image is allowed and plans zero transitions', async () => {
  const dir = reelDir(1);
  const r = runCli(['--source-reel', dir, '--reel-plan-only', '--no-update-check']);
  assert.equal(r.exitCode, 0, `single-image reel should be allowed; stderr: ${r.stderr}`);
  assert.ok(r.stdout.includes('img-0.png'), `plan must name the single image\n${r.stdout}`);
  assert.doesNotMatch(r.stdout, /\d{2}-to-\d{2}/, 'no transition keys for a single-image reel');
});

test('--source-reel with an empty folder fails with a helpful error', async () => {
  const dir = reelDir(0);
  const r = runCli(['--source-reel', dir, '--reel-plan-only', '--no-update-check']);
  assert.notEqual(r.exitCode, 0);
  assert.match(r.stderr + r.stdout, /no source images|supported/i);
});

test('--reel-plan-only --json emits a machine-readable plan', async () => {
  const dir = reelDir(2);
  const r = runCli(['--source-reel', dir, '--reel-plan-only', '--json', '--no-update-check']);
  assert.equal(r.exitCode, 0, `stderr: ${r.stderr}`);
  const line = r.stdout.trim().split(/\r?\n/).filter(Boolean).pop();
  const plan = JSON.parse(line);
  assert.equal(plan.success, true);
  assert.equal(plan.type, 'source-reel');
  assert.equal(plan.clips.length, 2);
  assert.equal(plan.transitions.length, 2);
});

test('default source reel plans use MiniMax H3 FastH3 Turbo instead of Wan 2.2 or LTX', async () => {
  const dir = reelDir(2);
  const r = runCli(['--source-reel', dir, '--reel-plan-only', '--json', '--no-update-check']);
  assert.equal(r.exitCode, 0, `stderr: ${r.stderr}`);
  const line = r.stdout.trim().split(/\r?\n/).filter(Boolean).pop();
  const plan = JSON.parse(line);
  assert.equal(plan.model, 'minimax-h3-fasth3-turbo');
  assert.equal(plan.fps, 24);
  assert.ok(Number.isInteger(plan.imageSeconds) && plan.imageSeconds >= 5, `expected integer H3 imageSeconds >= 5, got ${plan.imageSeconds}`);
  assert.ok(Number.isInteger(plan.transitionSeconds) && plan.transitionSeconds >= 5, `expected integer H3 transitionSeconds >= 5, got ${plan.transitionSeconds}`);
  assert.ok(
    plan.imagePrompt.startsWith('For the target video, at 0.00 seconds into the target video, <Picture 1> (from [Shot 1]) is fully referenced.\n'),
    `expected official I2V alignment line, got: ${plan.imagePrompt}`,
  );
  assert.ok(
    plan.transitions[0].prompt.startsWith('How the reference pictures align with the target video — Picture 1 (from Shot 1) aligns with the 0.00-second mark of the target video; Picture 2 (from Shot 1) aligns with the 5.17-second mark of the target video.\n'),
    `expected official FLF2V alignment line with no prepended prose, got: ${plan.transitions[0].prompt}`,
  );
  assert.match(plan.imagePrompt, /non_diegetic_music: N\/A$/);
});

test('Wan 2.2 reels refuse a --reel-target-resolution above 1024', async () => {
  // Wan 2.2 renders at most 1,048,576 pixels per frame (1024x1024), so its short
  // side can never exceed 1024; the reel refuses rather than rendering smaller.
  const dir = reelDir(2);
  const r = runCli(['--source-reel', dir, '--reel-plan-only', '-m', 'wan_v2.2-14b-fp8_i2v_lightx2v', '--reel-target-resolution', '1080', '--no-update-check']);
  assert.notEqual(r.exitCode, 0);
  assert.match(r.stderr + r.stdout, /Wan 2\.2 cannot render 1080p/);
  const ok = runCli(['--source-reel', dir, '--reel-plan-only', '-m', 'wan_v2.2-14b-fp8_i2v_lightx2v', '--reel-target-resolution', '1024', '--no-update-check']);
  assert.equal(ok.exitCode, 0, `stderr: ${ok.stderr}`);
});

test('--network reaches the child renders a reel starts', async () => {
  // Each clip is a child CLI process, so it only sees what the parent hands down.
  // The stub's clip URL can't download, so the reel fails after the first submit;
  // the submitted project is what this checks.
  const dir = mkdtempSync(join(tmpdir(), 'sogni-reel-network-'));
  const screenshot = readFileSync(join(process.cwd(), 'docs', 'screenshot.jpg'));
  writeFileSync(join(dir, 'a.jpg'), screenshot);
  writeFileSync(join(dir, 'b.jpg'), screenshot);
  const { env, loaderPath, cliPath } = prepareCliRun();
  env.NODE_OPTIONS = `--loader ${loaderPath}`;
  spawnSync(
    process.execPath,
    // This assertion inspects one child through the stub's single state file.
    // Parallel children would overwrite that fixture's journal independently.
    [cliPath, '--source-reel', dir, '--reel-concurrency', '1', '--no-update-check', '--network', 'relaxed', '-q', '--json', '-o', join(dir, 'out.mp4')],
    { env, encoding: 'utf8' },
  );
  const state = JSON.parse(readFileSync(env.SOGNI_AGENT_TEST_STATE_PATH, 'utf8'));
  assert.equal(state.lastVideoProject?.network, 'relaxed');
  assert.equal(state.lastVideoProject?.modelId, 'minimax-h3-fastvideo-int8_i2v_turbo');
  assert.equal(state.lastVideoProject?.fps, 24);
});
