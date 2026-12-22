import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const tempHomes = [];
process.on('exit', () => {
  for (const dir of tempHomes) rmSync(dir, { recursive: true, force: true });
});

function runCli(args, envOverrides = {}) {
  const tempHome = mkdtempSync(join(tmpdir(), 'sogni-agent-seedance26-'));
  tempHomes.push(tempHome);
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
    ...envOverrides,
  };
  const result = spawnSync(
    process.execPath,
    ['--loader', loaderPath, cliPath, ...args],
    { env, encoding: 'utf8' },
  );
  if (result.error) throw result.error;
  let state = null;
  try {
    state = JSON.parse(readFileSync(statePath, 'utf8'));
  } catch {
    state = null;
  }
  return {
    exitCode: result.status,
    state,
    stdout: result.stdout,
    stderr: result.stderr,
  };
}

const VARIANTS = [
  {
    selector: 'seedance2-6',
    canonicalId: 'seedance-2-6',
    friendlyNames: ['Seedance 2.6', 'seedance-2-6', 'seedance2-6-t2v'],
    allowedResolutions: [720, 1080, 2160],
    rejectedResolutions: [480],
    maxImages: 30,
  },
  {
    selector: 'seedance2-6-uncensored',
    canonicalId: 'seedance-2-6-uncensored',
    friendlyNames: ['Seedance 2.6 Uncensored', 'seedance-2-6-uncensored', 'seedance2-6-uncensored-t2v'],
    allowedResolutions: [720, 1080, 2160],
    rejectedResolutions: [480],
    maxImages: 30,
  },
  {
    selector: 'seedance2-6-flash',
    canonicalId: 'seedance-2-6-flash',
    friendlyNames: ['Seedance 2.6 Flash', 'seedance-2-6-flash', 'seedance2-6-flash-t2v'],
    allowedResolutions: [480, 720, 1080],
    rejectedResolutions: [2160],
    maxImages: 10,
  },
  {
    selector: 'seedance2-6-flash-uncensored',
    canonicalId: 'seedance-2-6-flash-uncensored',
    friendlyNames: ['Seedance 2.6 Flash Uncensored', 'seedance-2-6-flash-uncensored', 'seedance2-6-flash-uncensored-t2v'],
    allowedResolutions: [480, 720, 1080],
    rejectedResolutions: [2160],
    maxImages: 10,
  },
];

test('Seedance 2.6 variants resolve to canonical IDs, default to 720p, and preserve 30s / MOV / last-frame options', () => {
  for (const variant of VARIANTS) {
    const res = runCli([
      '--video',
      '-m', variant.selector,
      '--duration', '30',
      '--output-format', 'mov',
      '--return-last-frame',
      'A sleek silver train glides through a snowy mountain pass.',
    ]);
    assert.equal(res.exitCode, 0, `${variant.selector} failed: ${res.stderr}`);
    assert.equal(res.state.lastVideoProject.modelId, variant.canonicalId);
    assert.equal(res.state.lastVideoProject.width, 1280);
    assert.equal(res.state.lastVideoProject.height, 720);
    assert.equal(res.state.lastVideoProject.fps, 24);
    assert.equal(res.state.lastVideoProject.outputFormat, 'mov');
    assert.equal(res.state.lastVideoProject.returnLastFrame, true);

    for (const alias of variant.friendlyNames) {
      const aliasRes = runCli(['--video', '-m', alias, 'A quiet lighthouse at dawn.']);
      assert.equal(aliasRes.exitCode, 0, `${alias} failed: ${aliasRes.stderr}`);
      assert.equal(aliasRes.state.lastVideoProject.modelId, variant.canonicalId, alias);
    }
  }
});

test('Seedance 2.6 and 2.6 Flash enforce exact resolution tiers (no 480p on 2.6; no 4K on Flash)', () => {
  for (const variant of VARIANTS) {
    for (const target of variant.allowedResolutions) {
      const ok = runCli([
        '--video',
        '-m', variant.selector,
        '--target-resolution', String(target),
        '--duration', '8',
        'A glass marble rolls across warm timber.',
      ]);
      assert.equal(ok.exitCode, 0, `${variant.selector} at ${target}p should pass: ${ok.stderr}`);
      assert.equal(ok.state.lastVideoProject.modelId, variant.canonicalId);
    }
    for (const target of variant.rejectedResolutions) {
      const bad = runCli([
        '--video',
        '-m', variant.selector,
        '--target-resolution', String(target),
        '--duration', '8',
        'A glass marble rolls across warm timber.',
      ]);
      assert.notEqual(bad.exitCode, 0, `${variant.selector} at ${target}p must be rejected`);
      assert.equal(bad.state?.lastVideoProject ?? null, null, `${variant.selector} must reject ${target}p before submission`);
    }
  }
});

test('Seedance 2.6 and 2.6 Flash enforce per-model reference image caps before submission', () => {
  for (const variant of VARIANTS) {
    const overArgs = ['--video', '-m', variant.selector];
    for (let i = 1; i <= variant.maxImages + 1; i++) {
      overArgs.push('-c', `https://example.com/ref-${i}.png`);
    }
    overArgs.push('A montage of every character walking through rain.');
    const bad = runCli(overArgs);
    assert.notEqual(bad.exitCode, 0, `${variant.selector} must reject ${variant.maxImages + 1} images`);
    assert.equal(bad.state?.lastVideoProject ?? null, null);
  }
});

test('Seedance 2.6 help output lists all 4 selectors and preserves Seedance Uncensored 2.5 routing', () => {
  const help = runCli(['--help']);
  assert.equal(help.exitCode, 0);
  for (const variant of VARIANTS) {
    assert.match(help.stdout, new RegExp(variant.selector));
  }
  const existing = runCli(['--video', '-m', 'Seedance Uncensored', 'A quiet bookshop.']);
  assert.equal(existing.exitCode, 0, existing.stderr);
  assert.equal(existing.state.lastVideoProject.modelId, 'seedance-2-5-uncensored');
});
