import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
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
    friendlyNames: ['Seedance 2.6', 'seedance-2-6', 'seedance2-6-t2v', 'seedance'],
    allowedResolutions: [720, 1080, 2160],
    rejectedResolutions: [480],
    maxImages: 30,
  },
  {
    selector: 'seedance2-6-uncensored',
    canonicalId: 'seedance-2-6-uncensored',
    friendlyNames: ['Seedance 2.6 Uncensored', 'seedance-2-6-uncensored', 'seedance2-6-uncensored-t2v', 'seedance-uncensored'],
    allowedResolutions: [720, 1080, 2160],
    rejectedResolutions: [480],
    maxImages: 30,
  },
  {
    selector: 'seedance2-6-flash',
    canonicalId: 'seedance-2-6-flash',
    friendlyNames: ['Seedance 2.6 Flash', 'seedance-2-6-flash', 'seedance2-6-flash-t2v', 'seedance-flash'],
    allowedResolutions: [480, 720, 1080],
    rejectedResolutions: [2160],
    maxImages: 10,
  },
  {
    selector: 'seedance2-6-flash-uncensored',
    canonicalId: 'seedance-2-6-flash-uncensored',
    friendlyNames: ['Seedance 2.6 Flash Uncensored', 'seedance-2-6-flash-uncensored', 'seedance2-6-flash-uncensored-t2v', 'seedance-flash-uncensored'],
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

test('Seedance 2.6 help output lists all 4 selectors and routes bare Seedance Uncensored to 2.6 while keeping explicit 2.5 Uncensored', () => {
  const help = runCli(['--help']);
  assert.equal(help.exitCode, 0);
  for (const variant of VARIANTS) {
    assert.match(help.stdout, new RegExp(variant.selector));
  }
  const bare = runCli(['--video', '-m', 'Seedance Uncensored', 'A quiet bookshop.']);
  assert.equal(bare.exitCode, 0, bare.stderr);
  assert.equal(bare.state.lastVideoProject.modelId, 'seedance-2-6-uncensored');
  const explicit25 = runCli(['--video', '-m', 'Seedance 2.5 Uncensored', 'A quiet bookshop.']);
  assert.equal(explicit25.exitCode, 0, explicit25.stderr);
  assert.equal(explicit25.state.lastVideoProject.modelId, 'seedance-2-5-uncensored');
});

function makeVideoProbeFixture({ width, height, duration = 8, rotation = null }) {
  const dir = mkdtempSync(join(tmpdir(), 'sogni-agent-source-video-'));
  tempHomes.push(dir);
  const videoPath = join(dir, 'source.mp4');
  const fakeFfprobe = join(dir, 'fake-ffprobe.mjs');
  writeFileSync(videoPath, Buffer.from('fake mp4 bytes'));
  const stream = {
    codec_type: 'video',
    codec_name: 'h264',
    width,
    height,
    sample_aspect_ratio: '1:1',
    avg_frame_rate: '24/1',
    r_frame_rate: '24/1',
    duration: String(duration),
    ...(rotation !== null ? { side_data_list: [{ rotation }] } : {}),
  };
  writeFileSync(
    fakeFfprobe,
    `#!/usr/bin/env node\nconsole.log(JSON.stringify({ streams: [${JSON.stringify(stream)}], format: { format_name: 'mov,mp4,m4a,3gp,3g2,mj2', duration: ${JSON.stringify(String(duration))} } }));\n`
  );
  chmodSync(fakeFfprobe, 0o755);
  return { videoPath, fakeFfprobe };
}

test('Seedance 2.6 edit/extend and HappyWan edit size the canvas from @Video1 display dimensions', () => {
  const portrait = makeVideoProbeFixture({ width: 1080, height: 1920, duration: 8 });
  const edit1080 = runCli(
    [
      '--video',
      '-m', 'seedance2-6-uncensored',
      '--seedance-task-type', 'edit',
      '--ref-video', portrait.videoPath,
      '--duration', '8',
      '--target-resolution', '1080',
      '--estimate-video-cost',
      '--json',
      'Edit @Video1 to replace the background with a sunlit courtyard.',
    ],
    { FFPROBE_PATH: portrait.fakeFfprobe }
  );
  assert.equal(edit1080.exitCode, 0, edit1080.stderr);
  const editPayload = JSON.parse(edit1080.stdout.trim());
  assert.equal(editPayload.width, 1080);
  assert.equal(editPayload.height, 1920);

  const rotatedPhone = makeVideoProbeFixture({ width: 1920, height: 1080, duration: 6, rotation: -90 });
  const extend720 = runCli(
    [
      '--video',
      '-m', 'seedance2-6',
      '--seedance-task-type', 'extend',
      '--ref-video', rotatedPhone.videoPath,
      '--duration', '6',
      '--estimate-video-cost',
      '--json',
      'Extend @Video1 smoothly past its final frame.',
    ],
    { FFPROBE_PATH: rotatedPhone.fakeFfprobe }
  );
  assert.equal(extend720.exitCode, 0, extend720.stderr);
  const extendPayload = JSON.parse(extend720.stdout.trim());
  assert.equal(extendPayload.width, 720);
  assert.equal(extendPayload.height, 1280);

  const flash480 = runCli(
    [
      '--video',
      '-m', 'seedance2-6-flash-uncensored',
      '--seedance-task-type', 'edit',
      '--ref-video', portrait.videoPath,
      '--duration', '8',
      '--target-resolution', '480',
      '--estimate-video-cost',
      '--json',
      'Edit @Video1 with warmer twilight lighting.',
    ],
    { FFPROBE_PATH: portrait.fakeFfprobe }
  );
  assert.equal(flash480.exitCode, 0, flash480.stderr);
  const flashPayload = JSON.parse(flash480.stdout.trim());
  assert.equal(flashPayload.width, 480);
  assert.equal(flashPayload.height, 854);

  const happywanEdit = runCli(
    [
      '--video',
      '-m', 'happywan',
      '--reference-task-type', 'edit',
      '--ref-video', portrait.videoPath,
      '--estimate-video-cost',
      '--json',
      'Edit Video 1 to add gentle snow.',
    ],
    { FFPROBE_PATH: portrait.fakeFfprobe }
  );
  assert.equal(happywanEdit.exitCode, 0, happywanEdit.stderr);
  const happywanPayload = JSON.parse(happywanEdit.stdout.trim());
  assert.equal(happywanPayload.width, 1080);
  assert.equal(happywanPayload.height, 1920);
});
