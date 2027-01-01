import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { createServer } from 'node:http';
import { gzipSync } from 'node:zlib';
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fetchUsesEnvProxy } from '../ssrf-guard.mjs';
import { proxiedPath, startLocalProxy } from './local-proxy.mjs';
import {
  CROSS_SURFACE_PARITY_FIXTURES,
  CROSS_SURFACE_PARITY_SURFACES,
  SEEDANCE_STORYBOARD_REFERENCE_PROMPT,
} from '../generated/creative-agent-runtime.mjs';

const MIN_NODE_VERSION = [22, 11, 0];

function isVersionAtLeast(current, required) {
  for (let i = 0; i < required.length; i++) {
    const currentValue = current[i] ?? 0;
    const requiredValue = required[i] ?? 0;
    if (currentValue > requiredValue) return true;
    if (currentValue < requiredValue) return false;
  }
  return true;
}

const currentNodeVersion = process.versions.node.split('.').map((part) => Number(part));
if (!isVersionAtLeast(currentNodeVersion, MIN_NODE_VERSION)) {
  throw new Error(`Node >= ${MIN_NODE_VERSION.join('.')} is required. Current: ${process.versions.node}`);
}
const PACKAGE_VERSION = JSON.parse(readFileSync(join(process.cwd(), 'package.json'), 'utf8')).version;
const SCREENSHOT_FIXTURE = join(process.cwd(), 'docs', 'screenshot.jpg');

function createPngDimensionFixture(width, height) {
  const dir = mkdtempSync(join(tmpdir(), 'sogni-upscale-dimensions-'));
  const path = join(dir, `${width}x${height}.png`);
  const bytes = Buffer.alloc(24);
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
  bytes.writeUInt32BE(13, 8);
  bytes.write('IHDR', 12, 'ascii');
  bytes.writeUInt32BE(width, 16);
  bytes.writeUInt32BE(height, 20);
  writeFileSync(path, bytes);
  return path;
}

// Every CLI run gets its own temporary HOME. Remove them when this file's test process exits: they were never
// deleted, and a few hundred runs a day left 17,334 folders (4.6 GiB) in the system temp folder by 2026-11-04.
const tempHomes = [];
const activeTestResultMediaOrigins = new Set();
process.on('exit', () => {
  for (const dir of tempHomes) rmSync(dir, { recursive: true, force: true });
});
function makeTempHome(prefix) {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempHomes.push(dir);
  return dir;
}

function prepareCliRun(envOverrides = {}) {
  const tempHome = makeTempHome('sogni-agent-test-');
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
    NODE_NO_WARNINGS: '1'
  };
  if (activeTestResultMediaOrigins.size > 0 && envOverrides.SOGNI_AGENT_TEST_RESULT_MEDIA_ORIGIN === undefined) {
    env.SOGNI_AGENT_TEST_RESULT_MEDIA_ORIGIN = [...activeTestResultMediaOrigins].join(',');
  }

  Object.assign(env, envOverrides);
  return { env, statePath, loaderPath, cliPath };
}

function readTestState(statePath) {
  try {
    return JSON.parse(readFileSync(statePath, 'utf8'));
  } catch (err) {
    return null;
  }
}

function runCli(args, envOverrides = {}) {
  const { env, statePath, loaderPath, cliPath } = prepareCliRun(envOverrides);

  const result = spawnSync(
    process.execPath,
    ['--loader', loaderPath, cliPath, ...args],
    { env, encoding: 'utf8' }
  );

  if (result.error) {
    throw result.error;
  }

  return {
    exitCode: result.status,
    state: readTestState(statePath),
    stdout: result.stdout,
    stderr: result.stderr
  };
}

function runCliAsync(args, envOverrides = {}, { onSpawn = null } = {}) {
  const { env, statePath, loaderPath, cliPath } = prepareCliRun(envOverrides);

  return new Promise((resolve, reject) => {
    const child = spawn(
      process.execPath,
      ['--loader', loaderPath, cliPath, ...args],
      { env, stdio: ['ignore', 'pipe', 'pipe'] }
    );
    if (onSpawn) onSpawn(child);
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', chunk => { stdout += chunk; });
    child.stderr.on('data', chunk => { stderr += chunk; });
    child.on('error', reject);
    child.on('close', (code) => {
      resolve({ exitCode: code, state: readTestState(statePath), stdout, stderr });
    });
  });
}

async function withTestApiServer(fn, { durableEvents = [] } = {}) {
  const requests = [];
  const server = createServer((req, res) => {
    let body = '';
    req.setEncoding('utf8');
    req.on('data', chunk => { body += chunk; });
    req.on('end', () => {
      let parsedBody = null;
      if (body) {
        try {
          parsedBody = JSON.parse(body);
        } catch {
          parsedBody = body;
        }
      }
      requests.push({
        method: req.method,
        url: req.url,
        headers: req.headers,
        body: parsedBody
      });

      res.setHeader('Content-Type', 'application/json');
      const requestUrl = new URL(req.url, `http://${req.headers.host || '127.0.0.1'}`);
      if (requestUrl.pathname.startsWith('/v1/personas')) {
        const character = { id: 'persona-a', name: 'Alice', identityReferenceId: 'photo', revision: 3,
          description: 'A curious explorer', voiceDescription: 'warm alto', voiceTranscript: 'A test passage.',
          references: [
            { id: 'photo', role: 'identity', contentType: 'image/jpeg' },
            { id: 'voice', role: 'voice', contentType: 'audio/webm' },
          ] };
        if (requestUrl.pathname.endsWith('/content')) {
          res.setHeader('Content-Type', 'application/octet-stream');
          res.end(Buffer.from('original-reference-bytes'));
        } else {
          const data = requestUrl.pathname === '/v1/personas' ? { items: [character], nextCursor: 'next-page' } : character;
          res.end(JSON.stringify({ status: 'success', data }));
        }
        return;
      }
      if (requestUrl.pathname.startsWith('/v1/loras/personal')) {
        const row = { id: 'personal-test', name: 'My style', status: 'ready', modelId: 'minimax-h3-fl2va-fp8_t2v', modelIds: ['minimax-h3-fl2va-fp8_t2v', 'krea2_turbo_fp8_scaled', ...['a2v', 'ia2v', 'flfa2v'].flatMap(mode => ['', '_2stage'].map(stage => `minimax-h3-fastvideo-int8_${mode}_turbo${stage}`))], requirements: [] };
        const data = requestUrl.pathname.endsWith('/catalog')
          ? { loras: [{ loraId: row.id, name: row.name, modelIds: row.modelIds, ui: { category: 'personal', min: 0, max: 0.8, default: 0.8, nsfw: true } }] }
          : req.method === 'DELETE' ? {}
          : req.method === 'POST' ? { ...row, status: 'queued' }
          : requestUrl.pathname === '/v1/loras/personal' ? { loras: [row], models: row.modelIds, limits: { entries: 20, fileBytes: null } }
          : row;
        res.end(JSON.stringify({ status: 'success', data }));
        return;
      }
      if (requestUrl.pathname === '/v1/account/me' && req.method === 'GET') {
        res.end(JSON.stringify({ status: 'success', data: { username: 'test-user' } }));
        return;
      }
      if (requestUrl.pathname === '/v1/chat/runs' && req.method === 'POST') {
        res.end(JSON.stringify({ status: 'success', data: { run: { runId: 'run_test' } } }));
        return;
      }
      if (requestUrl.pathname === '/v1/chat/runs/run_test/events/stream' && req.method === 'GET') {
        res.setHeader('Content-Type', 'text/event-stream');
        for (const [index, event] of durableEvents.entries()) {
          res.write(`id: ${index + 1}\nevent: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
        }
        res.end();
        return;
      }
      // No CLI path may use these form-POST routes any more (see
      // assertNoFormPostReferenceUploads); they stay answerable so a regression
      // fails that assertion instead of an unrelated 404.
      if (
        (requestUrl.pathname === '/v2/media/uploadUrl' || requestUrl.pathname === '/v2/image/uploadUrl')
        && req.method === 'GET'
      ) {
        const type = requestUrl.searchParams.get('type') || 'reference';
        const jobId = requestUrl.searchParams.get('jobId') || 'job';
        const contentType = requestUrl.searchParams.get('contentType') || 'application/octet-stream';
        res.end(JSON.stringify({
          status: 'success',
          data: {
            url: `http://${req.headers.host}/test-v2-upload/${encodeURIComponent(type)}/${encodeURIComponent(jobId)}?signature=test`,
            fields: {
              key: `test/${type}/${jobId}`,
              'Content-Type': contentType,
              policy: 'test-policy',
            },
          },
        }));
        return;
      }
      if (requestUrl.pathname.startsWith('/test-v2-upload/') && req.method === 'POST') {
        res.end(JSON.stringify({ status: 'success' }));
        return;
      }
      if (
        (requestUrl.pathname === '/v2/media/downloadUrl' || requestUrl.pathname === '/v2/image/downloadUrl')
        && req.method === 'GET'
      ) {
        const type = requestUrl.searchParams.get('type') || 'reference';
        const jobId = requestUrl.searchParams.get('jobId') || 'job';
        res.end(JSON.stringify({
          status: 'success',
          data: {
            downloadUrl: `https://cdn.sogni.ai/test-v2-upload/${encodeURIComponent(type)}/${encodeURIComponent(jobId)}`,
          },
        }));
        return;
      }
      if (
        (requestUrl.pathname === '/v1/media/uploadUrl' || requestUrl.pathname === '/v1/image/uploadUrl')
        && req.method === 'GET'
      ) {
        const type = requestUrl.searchParams.get('type') || 'reference';
        const jobId = requestUrl.searchParams.get('jobId') || 'job';
        res.end(JSON.stringify({
          status: 'success',
          data: {
            uploadUrl: `http://${req.headers.host}/test-upload/${encodeURIComponent(type)}/${encodeURIComponent(jobId)}?signature=test`,
          },
        }));
        return;
      }
      if (requestUrl.pathname.startsWith('/test-upload/') && req.method === 'PUT') {
        res.end(JSON.stringify({ status: 'success' }));
        return;
      }
      if (
        (requestUrl.pathname === '/v1/media/downloadUrl' || requestUrl.pathname === '/v1/image/downloadUrl')
        && req.method === 'GET'
      ) {
        const type = requestUrl.searchParams.get('type') || 'reference';
        const jobId = requestUrl.searchParams.get('jobId') || 'job';
        res.end(JSON.stringify({
          status: 'success',
          data: {
            downloadUrl: `https://cdn.sogni.ai/test-upload/${encodeURIComponent(type)}/${encodeURIComponent(jobId)}`,
          },
        }));
        return;
      }
      if (req.url === '/v1/chat/completions' && req.method === 'POST') {
        const content = parsedBody?.sogni_tool_execution === false
          ? [
            'Project Title: Neon Bakery Launch',
            'Total Duration: 12 seconds',
            '',
            'SCENE 01 - Hook',
            'TIME: 0s-2s',
            'PURPOSE: Establish the bakery reveal.',
            'VISUAL: A baker opens a glowing oven on a rainy neon street.',
            'ACTION: Steam rolls toward camera.',
            'CAMERA: Slow dolly in.',
            'LIGHTING/STYLE: Neon rain glow and warm oven light.',
            'TRANSITION: Steam wipe into the reveal.',
            'DIALOGUE/VO: [no dialogue]',
            'AUDIO/SFX: Oven thrum, rain.',
            'MUSIC: Soft rising synth pulse.',
            'VISIBLE TEXT: none',
            '',
            'SCENE 02 - Reveal',
            'TIME: 2s-5s',
            'PURPOSE: Show the product magic.',
            'VISUAL: Pastries turn into tiny floating signs for the product.',
            'ACTION: Signs orbit the baker.',
            'CAMERA: Smooth arc.',
            'LIGHTING/STYLE: Bright pastry glow against wet street reflections.',
            'TRANSITION: Orbiting sign becomes CTA underline.',
            'DIALOGUE/VO: [no dialogue]',
            'AUDIO/SFX: Sparkle whooshes.',
            'MUSIC: Synth pulse peaks.',
            'VISIBLE TEXT: none',
            '',
            'SCENE 03 - CTA',
            'TIME: 5s-12s',
            'PURPOSE: Resolve with a readable end card.',
            'VISUAL: Clean logo end card.',
            'ACTION: Light settles.',
            'CAMERA: Locked hero frame.',
            'LIGHTING/STYLE: Crisp high-key brand card.',
            'TRANSITION: Hold to end.',
            'DIALOGUE/VO: [no dialogue]',
            'AUDIO/SFX: Final chime.',
            'MUSIC: Soft resolve.',
            'VISIBLE TEXT: Start baking.'
          ].join('\n')
          : 'Test API chat response';
        res.end(JSON.stringify({
          id: 'chatcmpl-test',
          object: 'chat.completion',
          choices: [{
            index: 0,
            message: { role: 'assistant', content },
            finish_reason: 'stop'
          }],
          creative_workflows: []
        }));
        return;
      }
      if (req.url === '/v1/models' && req.method === 'GET') {
        res.end(JSON.stringify({
          object: 'list',
          data: [
            { id: 'qwen4-35b-a3b-gguf-iq4xs', object: 'model', owned_by: 'sogni' },
            { id: 'qwen3.6-35b-a3b-gguf-q4km', object: 'model', owned_by: 'sogni' }
          ]
        }));
        return;
      }
      if (req.url === '/v1/models/qwen4-35b-a3b-gguf-iq4xs' && req.method === 'GET') {
        res.end(JSON.stringify({
          id: 'qwen4-35b-a3b-gguf-iq4xs',
          object: 'model',
          owned_by: 'sogni'
        }));
        return;
      }
      if (req.url === '/v1/replay/records?limit=7' && req.method === 'GET') {
        res.end(JSON.stringify({
          records: [{
            runId: 'run_test',
            schemaVersion: 1,
            userRequest: 'generate a poster',
            finalResponse: 'done',
            modelId: 'qwen4-35b-a3b-gguf-iq4xs',
            rounds: 2
          }]
        }));
        return;
      }
      if (req.url === '/v1/replay/records/run_test' && req.method === 'GET') {
        res.end(JSON.stringify({
          record: {
            schemaVersion: 1,
            run_id: 'run_test',
            user_request: 'generate a poster',
            rounds: []
          },
          createTime: '2026-05-13T00:00:00.000Z'
        }));
        return;
      }
      if (req.url === '/v1/replay/records' && req.method === 'POST') {
        res.statusCode = 201;
        res.end(JSON.stringify({
          runId: parsedBody?.run_id || 'run_ingested',
          schemaVersion: parsedBody?.schemaVersion || 1,
          redacted: true,
          createTime: '2026-05-13T00:00:00.000Z',
          updateTime: '2026-05-13T00:00:00.000Z'
        }));
        return;
      }
      if (req.url === '/v1/creative-agent/workflows' && req.method === 'POST') {
        res.statusCode = 201;
        res.end(JSON.stringify({
          status: 'success',
          data: {
            workflow: { workflowId: 'wf_test', status: 'queued', artifacts: [] }
          }
        }));
        return;
      }
      if (req.url === '/v1/creative-agent/workflows/wf_test/events/stream' && req.method === 'GET') {
        res.statusCode = 200;
        res.setHeader('Content-Type', 'text/event-stream');
        res.end('id: evt_1\nevent: workflow.status\ndata: {"status":"completed"}\n\n');
        return;
      }
      if (req.url === '/v1/creative-agent/workflows/wf_test/resume' && req.method === 'POST') {
        res.statusCode = 202;
        res.end(JSON.stringify({
          status: 'success',
          data: {
            resumed: true,
            workflow: { workflowId: 'wf_test', status: 'running', artifacts: [] }
          }
        }));
        return;
      }
      res.statusCode = 404;
      res.end(JSON.stringify({ status: 'error', message: 'Not found' }));
    });
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  const baseUrl = `http://127.0.0.1:${address.port}`;
  try {
    return await fn(baseUrl, requests);
  } finally {
    await new Promise((resolve, reject) => {
      server.close(error => error ? reject(error) : resolve());
    });
  }
}

// Reference media must never use the /v2 presigned form POST: Sogni's generation
// storage (Cloudflare R2) has no form POST, so those bytes would stay on the old
// store. The test server still answers /v2 so a regression shows up here.
function assertNoFormPostReferenceUploads(requests) {
  assert.deepEqual(requests.filter(item => item.url.startsWith('/v2/')).map(item => item.url), []);
  assert.deepEqual(
    requests
      .filter(item => item.url.startsWith('/test-v2-upload/') || (item.url.startsWith('/test-upload/') && item.method !== 'PUT'))
      .map(item => `${item.method} ${item.url}`),
    [],
  );
}

// One reference went up the way the SDK uploads it: a /v1 upload URL requested
// with the file's content type, a PUT of the bytes carrying exactly that
// Content-Type and no Sogni credentials, then a /v1 download URL.
function assertReferenceUploadedWithPresignedPut(requests, { endpoint, type, contentType }) {
  const uploadUrlRequests = requests.filter(item => item.url.startsWith(`/v1/${endpoint}/uploadUrl`)
    && new URL(item.url, 'http://test').searchParams.get('type') === type);
  assert.equal(uploadUrlRequests.length, 1, `one /v1/${endpoint}/uploadUrl request for ${type}`);
  assert.equal(new URL(uploadUrlRequests[0].url, 'http://test').searchParams.get('contentType'), contentType);
  const puts = requests.filter(item => item.url.startsWith(`/test-upload/${type}/`));
  assert.equal(puts.length, 1, `one presigned upload for ${type}`);
  assert.equal(puts[0].method, 'PUT');
  assert.equal(puts[0].headers['content-type'], contentType);
  assert.equal(puts[0].headers.authorization, undefined);
  assert.equal(puts[0].headers['api-key'], undefined);
  assert.equal(Object.keys(puts[0].headers).some(name => name.startsWith('x-sogni-')), false);
  const downloadUrlRequests = requests.filter(item => item.url.startsWith(`/v1/${endpoint}/downloadUrl`)
    && new URL(item.url, 'http://test').searchParams.get('type') === type);
  assert.equal(downloadUrlRequests.length, 1, `one /v1/${endpoint}/downloadUrl request for ${type}`);
  assertNoFormPostReferenceUploads(requests);
}

function expectCliError(args, messageIncludes) {
  const { exitCode, stderr } = runCli(args);
  assert.equal(exitCode, 1);
  if (messageIncludes) {
    assert.ok(
      stderr.includes(messageIncludes),
      `Expected stderr to include "${messageIncludes}", got: ${stderr}`
    );
  }
}

test('default image generation uses 512x512 and prompt', () => {
  const { exitCode, state } = runCli(['a cat wearing a hat']);
  assert.equal(exitCode, 0);
  assert.ok(state?.lastImageProject, 'createImageProject was called');
  assert.equal(state.lastImageProject.width, 512);
  assert.equal(state.lastImageProject.height, 512);
  assert.equal(state.lastImageProject.positivePrompt, 'a cat wearing a hat');
  assert.equal(state.lastImageProject.tokenType, 'spark');
  assert.equal(state.lastImageProject.sizePreset, 'custom');
});

test('Ming requests keep the artist prompt and only request alpha explicitly', () => {
  for (const [flags, expected] of [[[], undefined], [['--transparent'], 'png'], [['--transparent', '--format', 'webp'], 'webp']]) {
    const { exitCode, state, stderr } = runCli(['-m', 'ming-image-design', ...flags, 'A sticker']);
    assert.equal(exitCode, 0, stderr);
    const project = state.lastImageProject;
    assert.equal(project.modelId, 'ming_image_02_design_int8_convrot');
    assert.equal(project.positivePrompt, 'A sticker');
    assert.deepEqual([project.width, project.height, project.steps, project.guidance], [1024, 1024, 12, 1]);
    assert.equal(project.transparentBackground, expected ? true : undefined);
    assert.equal(project.outputFormat, expected);
  }
  const copy = 'Print the label "{size|fit}" on each shipping box';
  const batch = runCli(['-m', 'ming-image-design', '--count', '2', copy]);
  assert.equal(batch.exitCode, 0, batch.stderr);
  assert.equal(batch.state.lastImageProject.positivePrompt, copy);
  assert.equal(batch.state.lastImageProject.numberOfMedia, 2);
  expectCliError(['-m', 'ming-image-design', '--transparent', '--format', 'jpeg', 'A sticker'], 'needs PNG or WebP');
  expectCliError(['-m', 'z-turbo', '--transparent', 'A sticker'], 'only available for Ming');
  expectCliError(['-m', 'ming-image-design', '--width', '2048', '--height', '512', 'A label'], '512–1536');
  expectCliError(['-m', 'ming-image-design', '--width', '2048', '--height', '2048', 'A sticker'], '1,048,576');
});

test('MOSS composition scales reach image projects and preserve zero', () => {
  const { exitCode, state, stderr } = runCli([
    '-m', 'moss_image_sft_int8_convrot', '--moss-rope-scale-x', '0.5',
    '--moss-rope-scale-y', '0', 'A wide portrait'
  ]);
  assert.equal(exitCode, 0, stderr);
  assert.equal(state.lastImageProject.mossRopeScaleX, 0.5);
  assert.equal(state.lastImageProject.mossRopeScaleY, 0);
});

test('reuses one pooled app ID across separate CLI sessions', () => {
  const sharedHome = mkdtempSync(join(tmpdir(), 'sogni-agent-shared-home-'));
  const sharedEnv = { HOME: sharedHome, USERPROFILE: sharedHome };

  const first = runCli(['first image'], sharedEnv);
  const second = runCli(['second image'], sharedEnv);

  assert.equal(first.exitCode, 0);
  assert.equal(second.exitCode, 0);
  const firstAppId = first.state?.clientConfigs?.[0]?.appId;
  const secondAppId = second.state?.clientConfigs?.[0]?.appId;
  assert.ok(firstAppId, 'first session passed an app ID to the SDK');
  assert.match(firstAppId, /^sogni-agent-[0-9a-f-]{36}$/);
  assert.equal(secondAppId, firstAppId, 'sequential sessions reuse the released slot-0 identity');
  assert.equal(
    readFileSync(join(sharedHome, '.config', 'sogni', 'app-ids', 'slot-0'), 'utf8').trim(),
    firstAppId,
  );
  // The exited session must not leave a lease behind, or the next process
  // would burn a fresh slot (and eventually a fresh daily app ID).
  assert.throws(
    () => readFileSync(join(sharedHome, '.config', 'sogni', 'app-ids', 'slot-0.lease'), 'utf8'),
    { code: 'ENOENT' },
  );
});

test('SOGNI_APP_ID supplies a stable deployment identity without a home file', () => {
  const { exitCode, state } = runCli(
    ['a cat'],
    { SOGNI_APP_ID: 'fixed-container-install-id' },
  );
  assert.equal(exitCode, 0);
  assert.equal(state?.clientConfigs?.[0]?.appId, 'fixed-container-install-id');
});

test('app-id limit error explains persistence without exposing reset timing', () => {
  const { exitCode, stdout } = runCli(
    ['--json', 'a cat'],
    { SOGNI_AGENT_TEST_CONNECT_APP_ID_LIMIT: '1' },
  );
  assert.equal(exitCode, 1);
  const payload = JSON.parse(stdout.trim());
  assert.equal(payload.errorCode, '4061');
  assert.match(payload.hint, /persists and reuses one installation app ID/i);
  assert.match(payload.hint, /wait before retrying/i);
  assert.doesNotMatch(payload.hint, /UTC|midnight|reset/i);
});

test('unknown CLI flag returns a validation error', () => {
  const { exitCode, stderr } = runCli(['--not-a-real-flag', 'a cat wearing a hat']);
  assert.equal(exitCode, 1);
  assert.ok(stderr.includes('Unknown option: --not-a-real-flag'));
});

test('invalid width returns a validation error', () => {
  const { exitCode, stderr } = runCli(['--width', 'foo', 'a cat wearing a hat']);
  assert.equal(exitCode, 1);
  assert.ok(stderr.includes('--width must be an integer.'));
});

test('invalid seed returns a validation error', () => {
  const { exitCode, stderr } = runCli(['--seed', 'foo', 'a cat wearing a hat']);
  assert.equal(exitCode, 1);
  assert.ok(stderr.includes('--seed must be an integer.'));
});

test('rejected API key (REST 401) exits cleanly with a dashboard hint', () => {
  const { exitCode, stdout, stderr } = runCli(
    ['a cat wearing a hat'],
    { SOGNI_AGENT_TEST_CONNECT_REST_401: '1' }
  );
  assert.equal(exitCode, 1);
  const combined = `${stdout}\n${stderr}`;
  assert.ok(/invalid .*api key/i.test(combined), `Expected an invalid-API-key message, got: ${combined}`);
  assert.ok(combined.includes('dashboard.sogni.ai'), `Expected a dashboard.sogni.ai hint, got: ${combined}`);
  // No raw Node crash / stack trace should leak to the user.
  assert.ok(!combined.includes("Unhandled 'error' event"), `Raw crash leaked: ${combined}`);
  assert.ok(!combined.includes('node:events'), `Raw stack leaked: ${combined}`);
});

test('detached auth-failure cascade during connect is caught, not crashed', () => {
  const { exitCode, stdout, stderr } = runCli(
    ['a cat wearing a hat'],
    { SOGNI_AGENT_TEST_CONNECT_WS_CRASH: '1' }
  );
  assert.equal(exitCode, 1);
  const combined = `${stdout}\n${stderr}`;
  assert.ok(/invalid .*api key/i.test(combined), `Expected an invalid-API-key message, got: ${combined}`);
  assert.ok(combined.includes('dashboard.sogni.ai'), `Expected a dashboard.sogni.ai hint, got: ${combined}`);
  assert.ok(!combined.includes("Unhandled 'error' event"), `Raw crash leaked: ${combined}`);
  assert.ok(!combined.includes('WebSocket was closed'), `Internal SDK error leaked: ${combined}`);
});

test('rejected API key in --json mode emits structured error with hint', () => {
  const { exitCode, stdout } = runCli(
    ['--json', 'a cat wearing a hat'],
    { SOGNI_AGENT_TEST_CONNECT_REST_401: '1' }
  );
  assert.equal(exitCode, 1);
  const lastJsonLine = stdout.trim().split('\n').filter(Boolean).pop();
  const payload = JSON.parse(lastJsonLine);
  assert.equal(payload.success, false);
  assert.ok(/invalid .*api key/i.test(payload.error), `Expected invalid-key error, got: ${payload.error}`);
  assert.ok(payload.hint && payload.hint.includes('dashboard.sogni.ai'), `Expected dashboard hint, got: ${payload.hint}`);
});

// --- Credentials file parsing (idiotproofing) ---

// Write a credentials file and return env overrides that make the CLI read it
// (env SOGNI_API_KEY cleared so the file is the only source).
function withCredentialsFile(contents) {
  const dir = mkdtempSync(join(tmpdir(), 'sogni-creds-'));
  const credPath = join(dir, 'credentials');
  writeFileSync(credPath, contents);
  return { SOGNI_API_KEY: '', SOGNI_CREDENTIALS_PATH: credPath };
}

test('credentials file: quoted value is accepted (quotes stripped)', () => {
  const { exitCode, state } = runCli(['a cat'], withCredentialsFile('SOGNI_API_KEY="quoted-key-123"\n'));
  assert.equal(exitCode, 0);
  assert.equal(state?.clientConfigs?.[0]?.apiKey, 'quoted-key-123');
});

test('credentials file: UTF-8 BOM is tolerated', () => {
  const { exitCode, state } = runCli(['a cat'], withCredentialsFile('﻿SOGNI_API_KEY=bom-key-123\n'));
  assert.equal(exitCode, 0);
  assert.equal(state?.clientConfigs?.[0]?.apiKey, 'bom-key-123');
});

test('credentials file: value containing "=" is preserved (split on first = only)', () => {
  const { exitCode, state } = runCli(['a cat'], withCredentialsFile('SOGNI_API_KEY=ab=cd==ef\n'));
  assert.equal(exitCode, 0);
  assert.equal(state?.clientConfigs?.[0]?.apiKey, 'ab=cd==ef');
});

test('credentials file: export prefix, comments, and blank lines are handled', () => {
  const contents = '# my sogni key\n\nexport SOGNI_API_KEY=export-key-123\n';
  const { exitCode, state } = runCli(['a cat'], withCredentialsFile(contents));
  assert.equal(exitCode, 0);
  assert.equal(state?.clientConfigs?.[0]?.apiKey, 'export-key-123');
});

test('credentials file present but with no usable key gives a distinct hint', () => {
  const { exitCode, stderr } = runCli(['a cat'], withCredentialsFile('# no key here\nFOO=bar\n'));
  assert.equal(exitCode, 1);
  assert.ok(/no usable/i.test(stderr), `Expected a 'no usable key' hint, got: ${stderr}`);
  assert.ok(stderr.includes('dashboard.sogni.ai'), `Expected dashboard hint, got: ${stderr}`);
});

// --- Input validation (idiotproofing) ---

test('whitespace-only prompt is rejected like an empty prompt', () => {
  const { exitCode, stderr } = runCli(['   ']);
  assert.equal(exitCode, 1);
  assert.ok(stderr.includes('No prompt provided'), `Expected 'No prompt provided', got: ${stderr}`);
});

test('absurdly large --width is rejected before any network call', () => {
  const { exitCode, stderr } = runCli(['--width', '100000', 'a cat']);
  assert.equal(exitCode, 1);
  assert.ok(/must be <= 8192/.test(stderr), `Expected a max-dimension error, got: ${stderr}`);
});

test('missing required value for --width returns a validation error', () => {
  expectCliError(['--width'], '--width requires a value.');
});

test('out-of-range seed returns a validation error', () => {
  expectCliError(['--seed', '4294967296', 'a cat'], '--seed must be between 0 and 4294967295.');
});

test('invalid token type returns a validation error', () => {
  expectCliError(['--token-type', 'gold', 'a cat'], '--token-type must be "spark", "sogni", or "auto".');
});

test('GPT Image 2 forces Spark token type even when SOGNI is requested', () => {
  const { exitCode, state } = runCli([
    '--token-type', 'sogni',
    '-m', 'gpt-image-2',
    'a cat wearing a hat'
  ]);
  assert.equal(exitCode, 0);
  assert.ok(state?.lastImageProject, 'createImageProject was called');
  assert.equal(state.lastImageProject.modelId, 'gpt-image-2');
  assert.equal(state.lastImageProject.tokenType, 'spark');
});

test('auto token fallback does not treat freeform insufficient text as balance authority', () => {
  const { exitCode, state, stderr } = runCli([
    '--json',
    '--video',
    '--token-type', 'auto',
    'a prompt with insufficient detail'
  ], {
    SOGNI_AGENT_TEST_VIDEO_PROJECT_ERROR: 'The prompt has insufficient detail for this render.'
  });

  assert.equal(exitCode, 1);
  assert.equal(state.clientConfigs.length, 1);
  assert.doesNotMatch(stderr, /retrying with SOGNI tokens/);
});

test('generic project wrappers expose the underlying server failure', () => {
  const { exitCode, stdout } = runCli([
    '--json',
    '--video',
    'a cinematic skyline at dusk'
  ], {
    SOGNI_AGENT_TEST_VIDEO_PROJECT_WRAPPED_ERROR: 'Target worker 474 cannot run minimax-h3-ref2va-fp8_r2v.'
  });

  assert.equal(exitCode, 1);
  const payload = JSON.parse(stdout.trim());
  assert.equal(payload.error, 'Target worker 474 cannot run minimax-h3-ref2va-fp8_r2v.');
  assert.equal(payload.technicalError, undefined);
});

test('insufficient token balance offers Spark packs purchase link in json output', () => {
  const { exitCode, state, stdout, stderr } = runCli([
    '--json',
    '--video',
    '--token-type', 'auto',
    'a cinematic skyline at dusk'
  ], {
    SOGNI_AGENT_TEST_BALANCE_JSON: JSON.stringify({
      spark: 0,
      sogni: 0,
      lastUpdated: new Date().toISOString()
    })
  });

  assert.equal(exitCode, 1);
  assert.equal(state.clientConfigs.length, 2);
  assert.equal(state.clientConfigs[1].appId, state.clientConfigs[0].appId);
  assert.match(stderr, /retrying with SOGNI tokens/);

  const payload = JSON.parse(stdout.trim());
  assert.equal(payload.errorCode, 'INSUFFICIENT_BALANCE');
  assert.equal(payload.errorType, 'COST_LIMIT_EXCEEDED');
  assert.equal(payload.errorCategory, 'insufficient_credits');
  assert.equal(payload.purchaseAction, true);
  assert.equal(payload.purchaseLabel, 'Buy Spark Packs');
  assert.equal(payload.purchaseUrl, 'https://docs.sogni.ai/pricing/#spark-packs');
  assert.match(payload.hint, /https:\/\/docs\.sogni\.ai\/pricing\/#spark-packs/);
  assert.doesNotMatch(payload.hint, /free daily/i);
});

test('SDK-returned insufficient funds preserves code and surfaces Spark Packs CTA in json output', () => {
  // Simulates the realistic vendor path: the SDK returns an error-shaped
  // project result (e.g. `{ error: "Debit Error: Insufficient funds",
  // code: "INSUFFICIENT_BALANCE" }`) instead of throwing. Prior to the
  // `buildProjectResultError` helper, the throw sites stripped `code`
  // and the classifier never reached the `insufficient_credits` branch,
  // so the new `purchaseAction`/`purchaseLabel`/`purchaseUrl` payload
  // fields silently no-opped on this very common path.
  const { exitCode, stdout } = runCli([
    '--json',
    '--video',
    'a cinematic skyline at dusk'
  ], {
    SOGNI_AGENT_TEST_VIDEO_PROJECT_RESULT_JSON: JSON.stringify({
      error: 'Debit Error: Insufficient funds',
      code: 'INSUFFICIENT_BALANCE'
    })
  });

  assert.equal(exitCode, 1);

  const payload = JSON.parse(stdout.trim());
  assert.equal(payload.errorCode, 'INSUFFICIENT_BALANCE');
  assert.equal(payload.errorCategory, 'insufficient_credits');
  assert.equal(payload.purchaseAction, true);
  assert.equal(payload.purchaseLabel, 'Buy Spark Packs');
  assert.equal(payload.purchaseUrl, 'https://docs.sogni.ai/pricing/#spark-packs');
  assert.match(payload.hint, /https:\/\/docs\.sogni\.ai\/pricing\/#spark-packs/);
  assert.doesNotMatch(payload.hint, /free daily/i);
});

test('subscription grace billing error (4080) surfaces subscription_billing guidance, not Buy Spark Packs', () => {
  // Renewal-retry grace: Unlimited access is paused. This is NOT a "buy credits"
  // situation — no purchase CTA, no generic Buy Spark Packs copy, and the agent
  // must not auto-retry the covered job (retryable false).
  const { exitCode, stdout } = runCli([
    '--json',
    '--video',
    'a cinematic skyline at dusk'
  ], {
    SOGNI_AGENT_TEST_VIDEO_PROJECT_RESULT_JSON: JSON.stringify({
      error: 'Unlimited plan renewal payment is being retried — unlimited access resumes once renewal succeeds. You can keep rendering with Spark or SOGNI in the meantime.',
      code: '4080'
    })
  });

  assert.equal(exitCode, 1);
  const payload = JSON.parse(stdout.trim());
  assert.equal(payload.errorCode, '4080');
  assert.equal(payload.errorCategory, 'subscription_billing');
  assert.equal(payload.retryable, false);
  assert.notEqual(payload.purchaseAction, true);
  assert.match(payload.hint, /Spark or SOGNI/i);
  assert.doesNotMatch(payload.hint, /Buy Spark Packs/i);
});

test('subscription not-covered billing error (4078) offers Premium Spark, not generic credits', () => {
  const { exitCode, stdout } = runCli([
    '--json',
    'a goat'
  ], {
    SOGNI_AGENT_TEST_IMAGE_PROJECT_RESULT_JSON: JSON.stringify({
      error: 'Unlimited billing is not available for this generation. Use Premium Spark or reconnect and try again.',
      code: '4078'
    })
  });

  assert.equal(exitCode, 1);
  const payload = JSON.parse(stdout.trim());
  assert.equal(payload.errorCode, '4078');
  assert.equal(payload.errorCategory, 'subscription_billing');
  assert.equal(payload.purchaseAction, true);
  assert.equal(payload.purchaseLabel, 'Get Premium Spark');
  assert.match(payload.hint, /Premium Spark/i);
});

test('SDK-returned insufficient funds prints Spark Packs hint in human output', () => {
  const { exitCode, stderr } = runCli([
    '--video',
    'a cinematic skyline at dusk'
  ], {
    SOGNI_AGENT_TEST_VIDEO_PROJECT_RESULT_JSON: JSON.stringify({
      error: 'Debit Error: Insufficient funds',
      code: 'INSUFFICIENT_BALANCE'
    })
  });

  assert.equal(exitCode, 1);
  assert.match(stderr, /Error: Debit Error: Insufficient funds/);
  assert.match(stderr, /Hint: Buy Spark Packs to continue: https:\/\/docs\.sogni\.ai\/pricing\/#spark-packs/);
  assert.doesNotMatch(stderr, /free daily/i);
});

test('SDK-returned insufficient funds from context image edit surfaces Spark Packs CTA', () => {
  const { exitCode, stdout } = runCli([
    '--json',
    '-c', SCREENSHOT_FIXTURE,
    'turn this into anime style; keep everything the same'
  ], {
    SOGNI_AGENT_TEST_IMAGE_EDIT_PROJECT_RESULT_JSON: JSON.stringify({
      error: 'Debit Error: Insufficient funds',
      code: 'INSUFFICIENT_BALANCE'
    })
  });

  assert.equal(exitCode, 1);

  const payload = JSON.parse(stdout.trim());
  assert.equal(payload.errorCode, 'INSUFFICIENT_BALANCE');
  assert.equal(payload.errorCategory, 'insufficient_credits');
  assert.equal(payload.purchaseAction, true);
  assert.equal(payload.purchaseLabel, 'Buy Spark Packs');
  assert.equal(payload.purchaseUrl, 'https://docs.sogni.ai/pricing/#spark-packs');
  assert.match(payload.hint, /https:\/\/docs\.sogni\.ai\/pricing\/#spark-packs/);
});

test('Krea identity edit accepts two context images with worker-owned defaults', () => {
  const { exitCode, state } = runCli([
    '-c', SCREENSHOT_FIXTURE,
    '-c', SCREENSHOT_FIXTURE,
    '-m', 'krea2_identity_edit_v1_2',
    'editorial portrait, same identity, new wardrobe'
  ]);

  assert.equal(exitCode, 0);
  assert.ok(state?.lastEditProject, 'createImageEditProject was called');
  assert.equal(state.lastEditProject.modelId, 'krea2_identity_edit_v1_2');
  assert.equal(state.lastEditProject.contextImages.length, 2);
  assert.equal(state.lastEditProject.steps, undefined);
  assert.equal(state.lastEditProject.guidance, undefined);
  assert.equal(state.lastEditProject.sampler, undefined);
  assert.equal(state.lastEditProject.scheduler, undefined);
});

test('SAM 3 sends original dimensions, point polarity and a safe lossless mask request', () => {
  const { exitCode, state, stderr } = runCli(['--segment', SCREENSHOT_FIXTURE, '--segment-point', '0.4,0.6', '--segment-exclude', '0,1']);
  assert.equal(exitCode, 0, stderr);
  const config = state.lastImageProject;
  assert.equal(config.modelId, 'sam3_image_segment_bf16');
  assert.deepEqual(config.sam3Prompt.points, [{ x: 0.4, y: 0.6, label: 'positive' }, { x: 0, y: 1, label: 'negative' }]);
  assert.equal(config.numberOfMedia, 1);
  assert.equal(config.steps, 1);
  assert.equal(config.outputFormat, 'png');
  assert.equal(config.disableNSFWFilter, false);
  assert.ok(config.startingImage.data.length > 0);
  assert.ok(config.width > 512);
});

test('SAM 3 whole-object text and box prompts preserve the original image', () => {
  const { exitCode, state, stderr } = runCli(['--segment', SCREENSHOT_FIXTURE, '--segment-text', 'lantern', '--segment-box', '0.2,0.6,0.3,0.8']);
  assert.equal(exitCode, 0, stderr);
  assert.deepEqual(state.lastImageProject.sam3Prompt, { text: 'lantern', boxes: [{ x0: 0.2, y0: 0.6, x1: 0.3, y1: 0.8 }], threshold: 0.5, multimask: false });
  assert.ok(state.lastImageProject.startingImage.data.length > 0);
});

test('SAM 3 rejects ambiguous modes and malformed coordinates before creating a project', () => {
  for (const extra of [['--segment-point', 'NaN,0'], ['--segment-point', ',1'], ['--segment-point', '2,0'], ['--segment-exclude', '0,0'], ['--segment-text', 'door', '--video'], ['--segment-text', 'door', '--width', '512'], ['--segment-text', 'door', '--segment-point', '0.5,0.5'], ['--segment-text', 'x'.repeat(241)], ['--segment-box', '0,0,0,1'], ['--segment-box', '0,0,NaN,1']]) {
    const { exitCode, state } = runCli(['--segment', SCREENSHOT_FIXTURE, ...extra]);
    assert.equal(exitCode, 1);
    assert.ok(!state?.lastImageProject);
  }
});

test('SAM 3 refuses to share a run with a FlashVSR video upscale', () => {
  const { exitCode, state, stdout, stderr } = runCli(['--segment', SCREENSHOT_FIXTURE, '--segment-text', 'door', '--upscale-video', SCREENSHOT_FIXTURE]);
  assert.equal(exitCode, 1);
  assert.match(`${stdout}${stderr}`, /--segment requires one original image/);
  assert.ok(!state?.lastImageProject && !state?.lastVideoProject);
});

test('RTX VSR upscale is promptless and sends the source as startingImage', () => {
  const { exitCode, state, stderr } = runCli([
    '--upscale', SCREENSHOT_FIXTURE,
    '--target-longest-edge', '4096'
  ]);

  assert.equal(exitCode, 0, stderr);
  assert.ok(state?.lastImageProject, 'createImageProject was called');
  assert.equal(state.lastImageProject.modelId, 'rtx_vsr_pro');
  assert.equal(state.lastImageProject.positivePrompt, '');
  assert.equal(state.lastImageProject.width, 4096);
  assert.equal(state.lastImageProject.height, 2120);
  assert.equal(state.lastImageProject.numberOfMedia, 1);
  assert.equal(state.lastImageProject.steps, 1);
  assert.equal(state.lastImageProject.guidance, undefined);
  assert.equal(state.lastImageProject.numberOfPreviews, 0);
  assert.equal(state.lastImageProject.outputFormat, 'png');
  assert.equal(state.lastImageProject.startingImageStrength, 1);
  assert.ok(state.lastImageProject.startingImage?.data?.length > 0);
  assert.equal(state.lastImageProject.seed, undefined);
});

test('RTX VSR upscale supports a 16K target and uses JPG above 8K', () => {
  const source = createPngDimensionFixture(1313, 1920);
  const { exitCode, state, stderr } = runCli([
    '--upscale', source,
    '--target-longest-edge', '15360'
  ]);

  assert.equal(exitCode, 0, stderr);
  assert.ok(state?.lastImageProject, 'createImageProject was called');
  assert.equal(state.lastImageProject.width, 10504);
  assert.equal(state.lastImageProject.height, 15360);
  assert.equal(state.lastImageProject.outputFormat, 'jpg');
});

test('RTX VSR upscale rejects a target that would downscale the source', () => {
  const { exitCode, stderr } = runCli([
    '--upscale', SCREENSHOT_FIXTURE,
    '--target-longest-edge', '2048'
  ]);

  assert.equal(exitCode, 1);
  assert.match(stderr, /output must be larger than the source image/i);
});

test('RTX VSR upscale rejects a target that would stretch an edge to the 512px minimum', () => {
  const source = createPngDimensionFixture(200, 400);
  const { exitCode, stderr, state } = runCli([
    '--upscale', source,
    '--upscale-scale', '2'
  ]);

  assert.equal(exitCode, 1);
  assert.match(stderr, /preserve aspect ratio/i);
  assert.match(stderr, /--target-longest-edge 1024/);
  assert.equal(state?.lastImageProject, null);
});

function createVideoUpscaleFixture(stream, { frames } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'sogni-video-upscale-'));
  const video = join(dir, 'clip.mp4');
  const fakeFfprobe = join(dir, 'fake-ffprobe.mjs');
  writeFileSync(video, Buffer.from('source video bytes'));
  writeFileSync(fakeFfprobe, `#!/usr/bin/env node
const args = process.argv.slice(2);
if (!args.includes('-count_frames')) process.exit(1);
console.log(JSON.stringify({ streams: [${JSON.stringify(stream)}], frames: ${JSON.stringify(frames ?? [])} }));
`);
  chmodSync(fakeFfprobe, 0o755);
  return { video, fakeFfprobe };
}

const VIDEO_UPSCALE_720P_STREAM = {
  width: 1280,
  height: 720,
  nb_read_frames: '158',
  avg_frame_rate: '24/1',
  r_frame_rate: '24/1',
  sample_aspect_ratio: '1:1'
};

test('SAM 3 video tracks a middle-frame object at native source timing', () => {
  const { video, fakeFfprobe } = createVideoUpscaleFixture({ ...VIDEO_UPSCALE_720P_STREAM, width: 1920, height: 1080, nb_read_frames: '255' });
  const { exitCode, state, stderr } = runCli(['--segment-video', video, '--segment-text', 'unicorn horn', '--segment-frame', '126', '--segment-object', '1'], { FFPROBE_PATH: fakeFfprobe });
  assert.equal(exitCode, 0, stderr);
  const config = state.lastVideoProject;
  assert.equal(config.modelId, 'sam3_video_segment_fp16');
  assert.deepEqual([config.width, config.height, config.frames, config.fps], [1920, 1080, 255, 24]);
  assert.deepEqual(config.sam3VideoPrompt, { text: 'unicorn horn', frameIndex: 126, objectIndex: 1, output: 'mask', edges: 'hard' });
  assert.equal(config.autoResizeVideoAssets, false);
  assert.equal(config.outputFormat, 'mp4');
  assert.equal(config.numberOfMedia, 1);
});

test('SAM 3 video preserves fractional fps and refuses out-of-range frames and generation controls', () => {
  const { video, fakeFfprobe } = createVideoUpscaleFixture({ ...VIDEO_UPSCALE_720P_STREAM, nb_read_frames: '300', avg_frame_rate: '30000/1001', r_frame_rate: '30000/1001' });
  const good = runCli(['--segment-video', video, '--segment-point', '0.4,0.6'], { FFPROBE_PATH: fakeFfprobe });
  assert.equal(good.exitCode, 0, good.stderr);
  assert.equal(good.state.lastVideoProject.fps, 30000 / 1001);
  for (const extra of [['--segment-frame', '300'], ['--segment-frame', '1.5'], ['--video'], ['--frames', '240'], ['--width', '512']]) {
    const bad = runCli(['--segment-video', video, '--segment-text', 'horn', ...extra], { FFPROBE_PATH: fakeFfprobe });
    assert.equal(bad.exitCode, 1);
    assert.ok(!bad.state?.lastVideoProject);
  }
});

test('FlashVSR --upscale-video is promptless and sends the exact source timing', () => {
  const { video, fakeFfprobe } = createVideoUpscaleFixture(VIDEO_UPSCALE_720P_STREAM);
  const { exitCode, state, stderr } = runCli(['--upscale-video', video], { FFPROBE_PATH: fakeFfprobe });

  assert.equal(exitCode, 0, stderr);
  const project = state?.lastVideoProject;
  assert.ok(project, 'createVideoProject was called');
  assert.equal(project.modelId, 'flashvsr_v1.1_tiny_long_bf16');
  assert.equal(project.positivePrompt, '');
  assert.equal(project.numberOfMedia, 1);
  assert.equal(project.upscaleResolution, 1440);
  assert.equal(project.frames, 158);
  assert.equal(project.fps, 24);
  assert.equal(project.width, undefined);
  assert.equal(project.height, undefined);
  assert.equal(project.autoResizeVideoAssets, false);
  assert.equal(project.seed, undefined);
  assert.equal(project.steps, undefined);
  assert.ok(project.referenceVideo?.data?.length > 0, 'the source video bytes are uploaded');
  assert.match(stderr, /output 2560x1440 \(1440p\)/);
});

test('RelayVSR is opt-in and resolves X2 for a target within twice the source', () => {
  const { video, fakeFfprobe } = createVideoUpscaleFixture({ ...VIDEO_UPSCALE_720P_STREAM, width: 1920, height: 1080 });
  const { exitCode, state, stderr } = runCli(
    ['--upscale-video', video, '--upscale-model', 'relayvsr', '--upscale-resolution', '2160'],
    { FFPROBE_PATH: fakeFfprobe }
  );

  assert.equal(exitCode, 0, stderr);
  const project = state?.lastVideoProject;
  assert.equal(project.modelId, 'relayvsr_x2_lightx2v_int8_convrot');
  assert.equal(project.upscaleResolution, 2160);
  assert.equal(project.positivePrompt, '');
  assert.equal(project.seed, undefined);
  assert.equal(project.detailPreference, undefined);
  assert.equal(project.processingSpeed, undefined);
  assert.match(stderr, /output 3840x2160 \(2160p\)/);
});

test('RelayVSR resolves X4 past twice the source and accepts the flags in either order', () => {
  const { video, fakeFfprobe } = createVideoUpscaleFixture({ ...VIDEO_UPSCALE_720P_STREAM, width: 960, height: 540 });
  const { exitCode, state, stderr } = runCli(
    ['--upscale-video', video, '--upscale-resolution', '2160', '--upscale-model', 'relayvsr'],
    { FFPROBE_PATH: fakeFfprobe }
  );

  assert.equal(exitCode, 0, stderr);
  assert.equal(state?.lastVideoProject?.modelId, 'relayvsr_x4_int8_convrot');
  assert.match(stderr, /output 3840x2160 \(2160p\)/);
});

test('RelayVSR takes its largest X4 source to 2160p', () => {
  const { video, fakeFfprobe } = createVideoUpscaleFixture({ ...VIDEO_UPSCALE_720P_STREAM, width: 1344, height: 768 });
  const { exitCode, state, stderr } = runCli(
    ['--upscale-video', video, '--upscale-model', 'relayvsr', '--upscale-resolution', '2160'],
    { FFPROBE_PATH: fakeFfprobe }
  );

  assert.equal(exitCode, 0, stderr);
  assert.equal(state?.lastVideoProject?.modelId, 'relayvsr_x4_int8_convrot');
  assert.match(stderr, /output 3780x2160 \(2160p\)/);
});

test('RelayVSR refuses a source inside the X4 limit whose output would pass 3840', () => {
  const { video, fakeFfprobe } = createVideoUpscaleFixture({ ...VIDEO_UPSCALE_720P_STREAM, width: 600, height: 1344 });
  const { exitCode, state, stderr } = runCli(
    ['--upscale-video', video, '--upscale-model', 'relayvsr', '--upscale-resolution', '2160'],
    { FFPROBE_PATH: fakeFfprobe }
  );

  assert.equal(exitCode, 1);
  assert.match(stderr, /At 2160p this 600×1344 video would be 2160×4838, past the 3840px long-edge upscale output limit/);
  assert.equal(state?.lastVideoProject, null);
});

test('RelayVSR defaults to 1440p and takes sources FlashVSR refuses', () => {
  const { video, fakeFfprobe } = createVideoUpscaleFixture({ ...VIDEO_UPSCALE_720P_STREAM, width: 1920, height: 1080 });
  const { exitCode, state, stderr } = runCli(['--upscale-video', video, '--upscale-model', 'relayvsr'], { FFPROBE_PATH: fakeFfprobe });

  assert.equal(exitCode, 0, stderr);
  assert.equal(state?.lastVideoProject?.modelId, 'relayvsr_x2_lightx2v_int8_convrot');
  assert.equal(state?.lastVideoProject?.upscaleResolution, 1440);
});

test('RelayVSR X2 takes a 1920x1088 two-stage render to 2160p and 1440p, in either orientation', () => {
  for (const [width, height, resolution, output] of [
    [1920, 1088, '2160', '3812x2160 (2160p)'],
    [1920, 1088, '1440', '2542x1440 (1440p)'],
    [1088, 1920, '2160', '2160x3812 (2160p)'],
  ]) {
    const { video, fakeFfprobe } = createVideoUpscaleFixture({ ...VIDEO_UPSCALE_720P_STREAM, width, height });
    const { exitCode, state, stderr } = runCli(
      ['--upscale-video', video, '--upscale-model', 'relayvsr', '--upscale-resolution', resolution],
      { FFPROBE_PATH: fakeFfprobe }
    );
    assert.equal(exitCode, 0, stderr);
    assert.equal(state?.lastVideoProject?.modelId, 'relayvsr_x2_lightx2v_int8_convrot');
    assert.ok(stderr.includes(`output ${output}`), stderr);
  }
});

test('RelayVSR refuses a source past 1920x1088 before upload', () => {
  for (const [width, height] of [[1920, 1090], [1090, 1920], [1922, 1080]]) {
    const { video, fakeFfprobe } = createVideoUpscaleFixture({ ...VIDEO_UPSCALE_720P_STREAM, width, height });
    const { exitCode, state, stderr } = runCli(
      ['--upscale-video', video, '--upscale-model', 'relayvsr', '--upscale-resolution', '2160'],
      { FFPROBE_PATH: fakeFfprobe }
    );
    assert.equal(exitCode, 1);
    assert.ok(stderr.includes(`This video is ${width}×${height}; RelayVSR accepts sources up to 1920×1088 pixels, or 1088×1920 in portrait.`), stderr);
    assert.equal(state?.lastVideoProject, null);
  }
});

test('RelayVSR explains a target its tiers cannot reach before upload', () => {
  const { video, fakeFfprobe } = createVideoUpscaleFixture({ ...VIDEO_UPSCALE_720P_STREAM, width: 1600, height: 900 });
  const { exitCode, state, stderr } = runCli(
    ['--upscale-video', video, '--upscale-model', 'relayvsr', '--upscale-resolution', '2160'],
    { FFPROBE_PATH: fakeFfprobe }
  );

  assert.equal(exitCode, 1);
  assert.match(stderr, /2160p is more than twice the size of this 1600×900 video/);
  assert.equal(state?.lastVideoProject, null);
});

test('2160 stays refused without RelayVSR, with the FlashVSR message', () => {
  const { video, fakeFfprobe } = createVideoUpscaleFixture(VIDEO_UPSCALE_720P_STREAM);
  const { exitCode, stderr } = runCli(['--upscale-video', video, '--upscale-resolution', '2160'], { FFPROBE_PATH: fakeFfprobe });
  assert.equal(exitCode, 1);
  assert.match(stderr, /--upscale-resolution must be 1080 or 1440\./);

  const flash = runCli(['--upscale-video', video, '--upscale-model', 'flashvsr', '--upscale-resolution', '2160'], { FFPROBE_PATH: fakeFfprobe });
  assert.equal(flash.exitCode, 1);
  assert.match(flash.stderr, /--upscale-resolution must be 1080 or 1440\./);
});

test('--upscale-model refuses unknown upscalers, an explicit model, and a missing source', () => {
  const { video, fakeFfprobe } = createVideoUpscaleFixture(VIDEO_UPSCALE_720P_STREAM);
  const unknown = runCli(['--upscale-video', video, '--upscale-model', 'seedvr'], { FFPROBE_PATH: fakeFfprobe });
  assert.equal(unknown.exitCode, 1);
  assert.match(unknown.stderr, /--upscale-model must be flashvsr or relayvsr\./);

  const explicit = runCli(['--upscale-video', video, '--upscale-model', 'relayvsr', '-m', 'relayvsr_x4_int8_convrot'], { FFPROBE_PATH: fakeFfprobe });
  assert.equal(explicit.exitCode, 1);
  assert.match(explicit.stderr, /omit -m\/--model/);

  const noSource = runCli(['--upscale-model', 'relayvsr', 'a prompt']);
  assert.equal(noSource.exitCode, 1);
  assert.match(noSource.stderr, /--upscale-model requires --upscale-video/);
});

test('FlashVSR falls back to 1080p below 720p and keeps a fractional frame rate', () => {
  const { video, fakeFfprobe } = createVideoUpscaleFixture({
    ...VIDEO_UPSCALE_720P_STREAM,
    width: 960,
    height: 540,
    nb_read_frames: '240',
    avg_frame_rate: '24000/1001',
    r_frame_rate: '24000/1001'
  });
  const { exitCode, state, stderr } = runCli(['--upscale-video', video], { FFPROBE_PATH: fakeFfprobe });

  assert.equal(exitCode, 0, stderr);
  assert.equal(state.lastVideoProject.upscaleResolution, 1080);
  assert.equal(state.lastVideoProject.frames, 240);
  assert.equal(state.lastVideoProject.fps, 24000 / 1001);
});

test('FlashVSR honors --upscale-resolution 1080 on a 720p source', () => {
  const { video, fakeFfprobe } = createVideoUpscaleFixture(VIDEO_UPSCALE_720P_STREAM);
  const { exitCode, state, stderr } = runCli(
    ['--upscale-video', video, '--upscale-resolution', '1080p'],
    { FFPROBE_PATH: fakeFfprobe }
  );

  assert.equal(exitCode, 0, stderr);
  assert.equal(state.lastVideoProject.upscaleResolution, 1080);
  assert.match(stderr, /output 1920x1080 \(1080p\)/);
});

test('FlashVSR explains why 1440p needs a larger source', () => {
  const { video, fakeFfprobe } = createVideoUpscaleFixture({ ...VIDEO_UPSCALE_720P_STREAM, width: 960, height: 540 });
  const { exitCode, state, stderr } = runCli(
    ['--upscale-video', video, '--upscale-resolution', '1440'],
    { FFPROBE_PATH: fakeFfprobe }
  );

  assert.equal(exitCode, 1);
  assert.match(stderr, /1440p needs a source at least 720px on its short edge; this video is 960×540/);
  assert.match(stderr, /--upscale-resolution 1080/);
  assert.equal(state?.lastVideoProject ?? null, null);
});

test('FlashVSR refuses sources outside the public limits before upload', () => {
  const tooLarge = createVideoUpscaleFixture({ ...VIDEO_UPSCALE_720P_STREAM, width: 1920, height: 1080 });
  const large = runCli(['--upscale-video', tooLarge.video], { FFPROBE_PATH: tooLarge.fakeFfprobe });
  assert.equal(large.exitCode, 1);
  assert.match(large.stderr, /up to 768px on the short edge/);
  assert.equal(large.state?.lastVideoProject ?? null, null);

  const tooWide = createVideoUpscaleFixture({ ...VIDEO_UPSCALE_720P_STREAM, width: 1792, height: 768 });
  const wide = runCli(['--upscale-video', tooWide.video], { FFPROBE_PATH: tooWide.fakeFfprobe });
  assert.equal(wide.exitCode, 1);
  assert.match(wide.stderr, /up to about 1344×768 pixels, or 768×1344 in portrait/);
  assert.equal(wide.state?.lastVideoProject ?? null, null);

});

test('RelayVSR leaves a source the server conforms for it to settle', () => {
  const even = Array.from({ length: 124 }, (_, index) => ({ best_effort_timestamp_time: (index / 24).toFixed(6) }));
  const uneven = even.map(({ best_effort_timestamp_time: time }, index) => ({
    best_effort_timestamp_time: (Number(time) + (index % 2) * 0.01).toFixed(6)
  }));
  const cases = [
    ['an even clip with a wrong average header', { avg_frame_rate: '496/21', r_frame_rate: '24/1' }, even],
    ['a variable-rate clip', {}, uneven],
    ['a variable-rate clip averaging past 60', { avg_frame_rate: '90/1', r_frame_rate: '120/1' }, uneven],
    ['a rotated clip', { side_data_list: [{ rotation: -90 }] }, undefined],
    ['a non-square clip', { sample_aspect_ratio: '4:3', width: 960 }, undefined],
  ];
  for (const [name, stream, frames] of cases) {
    const { video, fakeFfprobe } = createVideoUpscaleFixture({ ...VIDEO_UPSCALE_720P_STREAM, ...stream }, { frames });
    const { exitCode, state, stderr } = runCli(['--upscale-video', video, '--upscale-model', 'relayvsr'], { FFPROBE_PATH: fakeFfprobe });
    assert.equal(exitCode, 0, `${name}: ${stderr}`);
    assert.equal(state.lastVideoProject.frames, undefined, name);
    assert.equal(state.lastVideoProject.fps, undefined, name);
  }
});

test('RelayVSR sizes a rotated or non-square source as it plays', () => {
  const rotated = createVideoUpscaleFixture({ ...VIDEO_UPSCALE_720P_STREAM, side_data_list: [{ rotation: 90 }] });
  assert.match(runCli(['--upscale-video', rotated.video, '--upscale-model', 'relayvsr'], { FFPROBE_PATH: rotated.fakeFfprobe }).stderr, /Source 720x1280, .*output 1440x2560 \(1440p\)/);
  const wide = createVideoUpscaleFixture({ ...VIDEO_UPSCALE_720P_STREAM, width: 960, sample_aspect_ratio: '4:3' });
  assert.match(runCli(['--upscale-video', wide.video, '--upscale-model', 'relayvsr'], { FFPROBE_PATH: wide.fakeFfprobe }).stderr, /Source 1280x720, /);
});

test('RelayVSR still refuses HDR and an even clip outside 1-60 fps', () => {
  const hdr = createVideoUpscaleFixture({ ...VIDEO_UPSCALE_720P_STREAM, color_transfer: 'smpte2084', side_data_list: [{ rotation: 90 }] });
  const hdrResult = runCli(['--json', '--upscale-video', hdr.video, '--upscale-model', 'relayvsr'], { FFPROBE_PATH: hdr.fakeFfprobe });
  assert.equal(hdrResult.exitCode, 1);
  assert.match(JSON.parse(hdrResult.stdout).error, /Convert HDR video to SDR/);
  const fast = createVideoUpscaleFixture(
    { ...VIDEO_UPSCALE_720P_STREAM, avg_frame_rate: '120/1', r_frame_rate: '120/1' },
    { frames: Array.from({ length: 158 }, (_, index) => ({ best_effort_timestamp_time: (index / 120).toFixed(6) })) }
  );
  const fastResult = runCli(['--json', '--upscale-video', fast.video, '--upscale-model', 'relayvsr'], { FFPROBE_PATH: fast.fakeFfprobe });
  assert.equal(fastResult.exitCode, 1);
  assert.match(JSON.parse(fastResult.stdout).error, /This video runs at 120 fps/);
});

// FlashVSR and SAM 3 video keep 3.66.1's local refusals: only RelayVSR sources are conformed
// by the server (sogni-api 749384bb), so these clips never upload on those paths.
test('FlashVSR and --segment-video refuse rotated, non-square and off-range fps clips as before', () => {
  const cases = [
    ['a rotated clip', { side_data_list: [{ rotation: 90 }] }, 'Export the video with square pixels and its rotation applied before upscaling.'],
    ['a non-square clip', { width: 960, sample_aspect_ratio: '4:3' }, 'Export the video with square pixels and its rotation applied before upscaling.'],
    ['an off-range fps clip', { avg_frame_rate: '120/1', r_frame_rate: '120/1' }, 'This video runs at 120 fps; video upscaling accepts 1-60 fps.'],
  ];
  const paths = [
    ['FlashVSR', (video) => ['--json', '--upscale-video', video]],
    ['--segment-video', (video) => ['--json', '--segment-video', video, '--segment-text', 'horn']],
  ];
  for (const [label, args] of paths) {
    for (const [name, stream, message] of cases) {
      const { video, fakeFfprobe } = createVideoUpscaleFixture({ ...VIDEO_UPSCALE_720P_STREAM, ...stream });
      const { exitCode, stdout, state } = runCli(args(video), { FFPROBE_PATH: fakeFfprobe });
      assert.equal(exitCode, 1, `${label}, ${name}`);
      const payload = JSON.parse(stdout.trim());
      assert.equal(payload.error, message, `${label}, ${name}`);
      assert.equal(payload.errorCode, 'INVALID_UPSCALE_SOURCE', `${label}, ${name}`);
      assert.equal(state?.lastVideoProject ?? null, null, `${label}, ${name}`);
    }
  }
});

test('FlashVSR submits exact clip timing without a fixed local length limit', () => {
  for (const [frames, fps] of [[400, 24], [200, 10]]) {
    const { video, fakeFfprobe } = createVideoUpscaleFixture({
      ...VIDEO_UPSCALE_720P_STREAM,
      nb_read_frames: String(frames),
      avg_frame_rate: `${fps}/1`,
      r_frame_rate: `${fps}/1`,
    });
    const result = runCli(['--upscale-video', video], { FFPROBE_PATH: fakeFfprobe });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.state.lastVideoProject.frames, frames);
    assert.equal(result.state.lastVideoProject.fps, fps);
  }
});

test('FlashVSR relays the server clip length refusal', () => {
  const { video, fakeFfprobe } = createVideoUpscaleFixture({
    ...VIDEO_UPSCALE_720P_STREAM,
    nb_read_frames: '400',
  });
  const message = 'Source video exceeds the server clip length limit.';
  const result = runCli(['--json', '--upscale-video', video], {
    FFPROBE_PATH: fakeFfprobe,
    SOGNI_AGENT_TEST_VIDEO_PROJECT_ERROR: message,
  });
  assert.equal(result.exitCode, 1);
  assert.equal(JSON.parse(result.stdout).error, message);
});

test('FlashVSR sets no clip-length limit and sends long sources to the server', () => {
  for (const frames of [900, 1800]) {
    const long = createVideoUpscaleFixture({
      ...VIDEO_UPSCALE_720P_STREAM,
      nb_read_frames: String(frames),
      avg_frame_rate: '30/1',
      r_frame_rate: '30/1'
    });
    const { exitCode, state, stderr } = runCli(['--upscale-video', long.video], { FFPROBE_PATH: long.fakeFfprobe });
    assert.equal(exitCode, 0, stderr);
    assert.equal(state.lastVideoProject.frames, frames);
    assert.equal(state.lastVideoProject.fps, 30);
  }
});

test('--upscale-video reports an ffprobe it cannot launch instead of blaming the source', () => {
  const { video } = createVideoUpscaleFixture(VIDEO_UPSCALE_720P_STREAM);
  const missingFfprobe = join(mkdtempSync(join(tmpdir(), 'sogni-missing-ffprobe-')), 'missing', 'ffprobe');
  const { exitCode, stdout, state } = runCli(['--json', '--upscale-video', video], { FFPROBE_PATH: missingFfprobe });

  assert.equal(exitCode, 1);
  const payload = JSON.parse(stdout.trim());
  assert.equal(payload.errorCode, 'MISSING_FFPROBE');
  assert.equal(
    payload.error,
    `ffprobe is required for --upscale-video, but "${missingFfprobe}" could not be started (ENOENT).`
  );
  assert.equal(payload.errorDetails.reason, 'ENOENT');
  assert.match(payload.hint, /command -v ffprobe/);
  assert.equal(state?.lastVideoProject ?? null, null);
});

test('--upscale-video reports an ffprobe crash as an unreadable source, not a missing ffprobe', () => {
  const dir = mkdtempSync(join(tmpdir(), 'sogni-video-upscale-crash-'));
  const video = join(dir, 'clip.mp4');
  const fakeFfprobe = join(dir, 'fake-ffprobe.mjs');
  writeFileSync(video, Buffer.from('source video bytes'));
  writeFileSync(fakeFfprobe, `#!/usr/bin/env node
process.kill(process.pid, 'SIGSEGV');
`);
  chmodSync(fakeFfprobe, 0o755);
  const { exitCode, stdout } = runCli(['--json', '--upscale-video', video], { FFPROBE_PATH: fakeFfprobe });

  assert.equal(exitCode, 1);
  const payload = JSON.parse(stdout.trim());
  assert.equal(payload.errorCode, 'INVALID_UPSCALE_SOURCE');
  assert.equal(payload.hint, 'ffprobe reported: ffprobe was stopped by SIGSEGV.');
});

test('--upscale-video expands a quoted ~ in FFPROBE_PATH', () => {
  const { video, fakeFfprobe } = createVideoUpscaleFixture(VIDEO_UPSCALE_720P_STREAM);
  const home = dirname(fakeFfprobe);
  const { exitCode, state, stderr } = runCli(['--upscale-video', video], {
    HOME: home,
    USERPROFILE: home,
    FFPROBE_PATH: '~/fake-ffprobe.mjs'
  });

  assert.equal(exitCode, 0, stderr);
  assert.equal(state.lastVideoProject.frames, 158);
});

test('--upscale-video shows the ffprobe error when the source cannot be read', () => {
  const dir = mkdtempSync(join(tmpdir(), 'sogni-video-upscale-unreadable-'));
  const video = join(dir, 'clip.mp4');
  const fakeFfprobe = join(dir, 'fake-ffprobe.mjs');
  writeFileSync(video, Buffer.from('not a video'));
  writeFileSync(fakeFfprobe, `#!/usr/bin/env node
console.error('[mov,mp4,m4a,3gp,3g2,mj2 @ 0x1] moov atom not found');
console.error(process.argv.at(-1) + ': Invalid data found when processing input');
process.exit(1);
`);
  chmodSync(fakeFfprobe, 0o755);
  const { exitCode, stdout, state } = runCli(['--json', '--upscale-video', video], { FFPROBE_PATH: fakeFfprobe });

  assert.equal(exitCode, 1);
  const payload = JSON.parse(stdout.trim());
  assert.equal(payload.errorCode, 'INVALID_UPSCALE_SOURCE');
  assert.equal(payload.hint, `ffprobe reported: ${video}: Invalid data found when processing input`);
  assert.match(payload.errorDetails.ffprobeError, /moov atom not found/);
  assert.equal(state?.lastVideoProject ?? null, null);
});

test('--upscale-video relays the server refusal of a source that is too long', () => {
  const { video, fakeFfprobe } = createVideoUpscaleFixture(VIDEO_UPSCALE_720P_STREAM);
  const refusal = 'This video is too long to upscale. Video upscaling accepts up to 900 frames (30 seconds at 30 fps).';
  for (const env of [
    { SOGNI_AGENT_TEST_VIDEO_PROJECT_ERROR: `job requested failed due to an error: ${refusal}` },
    { SOGNI_AGENT_TEST_VIDEO_PROJECT_WRAPPED_ERROR: `job requested failed due to an error: ${refusal}` }
  ]) {
    const { exitCode, stderr } = runCli(['--upscale-video', video], { FFPROBE_PATH: fakeFfprobe, ...env });
    assert.equal(exitCode, 1);
    assert.ok(stderr.includes(`Error: ${refusal}`), stderr);
    assert.match(stderr, /Trim the video, or split it into shorter clips/);
  }
});

test('--upscale-video rejects prompts, counts, timing overrides, and mixed modes', () => {
  const { video, fakeFfprobe } = createVideoUpscaleFixture(VIDEO_UPSCALE_720P_STREAM);
  const cases = [
    [['--upscale-video', video, 'make it cinematic'], /promptless/],
    [['--upscale-video', video, '-n', '2'], /exactly one output/],
    [['--upscale-video', video, '--video'], /cannot be combined/],
    [['--upscale-video', video, '--upscale', SCREENSHOT_FIXTURE], /cannot be combined/],
    [['--upscale-video', video, '--fps', '30'], /keeps the source frames/],
    [['--upscale-video', video, '--upscale-resolution', '2160'], /must be 1080 or 1440/],
    [['--upscale-resolution', '1080', 'a prompt'], /requires --upscale-video/],
  ];
  for (const [args, pattern] of cases) {
    const { exitCode, stderr, state } = runCli(args, { FFPROBE_PATH: fakeFfprobe });
    assert.equal(exitCode, 1, `expected failure for ${args.join(' ')}`);
    assert.match(stderr, pattern, args.join(' '));
    assert.equal(state?.lastVideoProject ?? null, null);
  }
});

test('--upscale-video explains the FlashVSR availability refusal', () => {
  const { video, fakeFfprobe } = createVideoUpscaleFixture(VIDEO_UPSCALE_720P_STREAM);
  const { exitCode, stderr } = runCli(['--upscale-video', video], {
    FFPROBE_PATH: fakeFfprobe,
    SOGNI_AGENT_TEST_VIDEO_PROJECT_ERROR: 'FlashVSR video upscaling is not available yet. Please try again later.'
  });

  assert.equal(exitCode, 1);
  assert.match(stderr, /FlashVSR video upscaling is not available yet/);
  assert.match(stderr, /nothing was charged/);
});

test('--upscale-video explains the RelayVSR availability refusal', () => {
  const { video, fakeFfprobe } = createVideoUpscaleFixture(VIDEO_UPSCALE_720P_STREAM);
  const { exitCode, stderr } = runCli(['--upscale-video', video, '--upscale-model', 'relayvsr'], {
    FFPROBE_PATH: fakeFfprobe,
    SOGNI_AGENT_TEST_VIDEO_PROJECT_ERROR: 'RelayVSR video upscaling is not available right now. Please try again later.'
  });

  assert.equal(exitCode, 1);
  assert.match(stderr, /RelayVSR video upscaling is not available right now/);
  assert.match(stderr, /nothing was charged/);
});

test('a context edit without -m uses Krea 2 Identity Edit, never Qwen Image Edit', () => {
  const { exitCode, state } = runCli(['-c', SCREENSHOT_FIXTURE, 'make the background a beach']);

  assert.equal(exitCode, 0);
  assert.equal(state?.lastEditProject?.modelId, 'krea2_identity_edit_v1_2');
});

test('a context edit without -m uses FLUX 3 Image Klein for more references than Krea takes', () => {
  const { exitCode, state } = runCli([
    '-c', SCREENSHOT_FIXTURE, '-c', SCREENSHOT_FIXTURE, '-c', SCREENSHOT_FIXTURE,
    'the three products side by side on one shelf',
  ]);

  assert.equal(exitCode, 0);
  assert.equal(state?.lastEditProject?.modelId, 'flux3_image_klein_sd_int8_convrot');
  assert.equal(state.lastEditProject.contextImages.length, 3);
});

test('a context edit keeps an explicitly named edit model, Qwen Image Edit included', () => {
  for (const model of [
    'qwen_image_edit_2511_fp8',
    'gpt-image-2.5-sunburst',
    'dark_beast_krea2_identity_edit_v1_2',
    'krea2_identity_edit_v2',
    'krea2_general_edit_v2',
    'dark_beast_krea2_identity_edit_v2',
    'dark_beast_krea2_general_edit_v2',
  ]) {
    const { exitCode, state } = runCli(['-c', SCREENSHOT_FIXTURE, '-m', model, 'make it night']);
    assert.equal(exitCode, 0, model);
    // GPT Image edits are submitted as image projects with context images.
    assert.equal((state?.lastEditProject ?? state?.lastImageProject)?.modelId, model);
  }
  for (const v2Model of [
    'krea2_identity_edit_v2',
    'krea2_general_edit_v2',
    'dark_beast_krea2_identity_edit_v2',
    'dark_beast_krea2_general_edit_v2',
  ]) {
    const twoRefs = runCli(['-c', SCREENSHOT_FIXTURE, '-c', SCREENSHOT_FIXTURE, '-m', v2Model, 'combine scene and subject']);
    assert.equal(twoRefs.exitCode, 0, `${v2Model} accepts 2 context images`);
    assert.equal(twoRefs.state?.lastEditProject?.modelId, v2Model);
    assert.equal(twoRefs.state?.lastEditProject?.contextImages?.length, 2);

    const threeRefs = runCli(['-c', SCREENSHOT_FIXTURE, '-c', SCREENSHOT_FIXTURE, '-c', SCREENSHOT_FIXTURE, '-m', v2Model, 'too many refs']);
    assert.equal(threeRefs.exitCode, 1, `${v2Model} rejects 3 context images`);
    assert.match(threeRefs.stderr, /supports max 2 context images/);
  }
  const configured = runCli(['-c', SCREENSHOT_FIXTURE, 'make it night'], {
    OPENCLAW_PLUGIN_CONFIG: JSON.stringify({ defaultEditModel: 'flux3_image_klein_sd_int8_convrot' }),
  });
  assert.equal(configured.exitCode, 0);
  assert.equal(configured.state?.lastEditProject?.modelId, 'flux3_image_klein_sd_int8_convrot');
});

test('Krea 2 Edit V2 hyphenated aliases normalize to canonical V2 model IDs and enforce the 2-context-image limit', () => {
  const aliasCases = [
    ['krea-identity-edit-v2', 'krea2_identity_edit_v2'],
    ['krea-general-edit-v2', 'krea2_general_edit_v2'],
    ['dark-beast-krea2-identity-edit-v2', 'dark_beast_krea2_identity_edit_v2'],
    ['dark-beast-krea-identity-edit-v2', 'dark_beast_krea2_identity_edit_v2'],
    ['dark-beast-krea2-general-edit-v2', 'dark_beast_krea2_general_edit_v2'],
    ['dark-beast-krea-general-edit-v2', 'dark_beast_krea2_general_edit_v2'],
  ];

  for (const [alias, canonical] of aliasCases) {
    const oneRef = runCli(['-c', SCREENSHOT_FIXTURE, '-m', alias, 'make it dusk']);
    assert.equal(oneRef.exitCode, 0, `${alias} accepts 1 context image`);
    assert.equal(oneRef.state?.lastEditProject?.modelId, canonical);

    const twoRefs = runCli(['-c', SCREENSHOT_FIXTURE, '-c', SCREENSHOT_FIXTURE, '-m', alias, 'combine scene and subject']);
    assert.equal(twoRefs.exitCode, 0, `${alias} accepts 2 context images`);
    assert.equal(twoRefs.state?.lastEditProject?.modelId, canonical);
    assert.equal(twoRefs.state?.lastEditProject?.contextImages?.length, 2);

    const threeRefs = runCli(['-c', SCREENSHOT_FIXTURE, '-c', SCREENSHOT_FIXTURE, '-c', SCREENSHOT_FIXTURE, '-m', alias, 'too many refs']);
    assert.equal(threeRefs.exitCode, 1, `${alias} rejects 3 context images`);
    assert.match(threeRefs.stderr, /supports max 2 context images/);
  }

  const configuredAlias = runCli(['-c', SCREENSHOT_FIXTURE, 'remove desk clutter'], {
    OPENCLAW_PLUGIN_CONFIG: JSON.stringify({ defaultEditModel: 'krea-general-edit-v2' }),
  });
  assert.equal(configuredAlias.exitCode, 0);
  assert.equal(configuredAlias.state?.lastEditProject?.modelId, 'krea2_general_edit_v2');
});

test('Krea identity edit preserves explicitly supplied execution controls', () => {
  const { exitCode, state } = runCli([
    '-c', SCREENSHOT_FIXTURE,
    '-m', 'krea2_identity_edit_v1_2',
    '--steps', '12',
    '--guidance', '1',
    '--sampler', 'dpmpp_2m',
    '--scheduler', 'beta',
    'put a retro red coat on the subject',
  ], {
    SOGNI_AGENT_TEST_MODEL_TIERS_JSON: JSON.stringify({
      krea2_identity_edit_v1_2: {
        steps: { min: 8, max: 12, default: 10 },
        guidance: { min: 1, max: 1, default: 1 },
        comfySampler: { default: 'euler' },
        comfyScheduler: { default: 'simple' },
      },
    }),
  });

  assert.equal(exitCode, 0);
  assert.ok(state?.lastEditProject, 'createImageEditProject was called');
  assert.equal(state.lastEditProject.steps, 12);
  assert.equal(state.lastEditProject.guidance, 1);
  assert.equal(state.lastEditProject.sampler, 'dpmpp_2m');
  assert.equal(state.lastEditProject.scheduler, 'beta');
});

test('multi-angle edits preserve their configured sampler and scheduler defaults', () => {
  const { exitCode, state } = runCli([
    '--multi-angle',
    '-c', SCREENSHOT_FIXTURE,
    '--azimuth', 'front-right',
    'studio portrait',
  ]);

  assert.equal(exitCode, 0);
  assert.ok(state?.lastEditProject, 'createImageEditProject was called');
  assert.equal(state.lastEditProject.sampler, 'euler');
  assert.equal(state.lastEditProject.scheduler, 'simple');
});

test('Dark Beast Krea 2 text generation uses live catalog defaults', () => {
  const { exitCode, state } = runCli([
    '-m', 'dark_beast_krea2_fp8',
    'editorial portrait in a chain-link courtyard'
  ], {
    SOGNI_AGENT_TEST_MODEL_TIERS_JSON: JSON.stringify({
      status: 'success',
      data: {
        model: {
          id: 'dark_beast_krea2_fp8',
          tierId: 'current_dark_beast_tier',
          parameters: {
          steps: { min: 8, max: 20, default: 16 },
          guidance: { min: 1, max: 1, default: 1 },
          comfySampler: { default: 'euler' },
          comfyScheduler: { default: 'simple' }
          }
        }
      }
    })
  });

  assert.equal(exitCode, 0);
  assert.ok(state?.lastImageProject, 'createImageProject was called');
  assert.equal(state.lastImageProject.steps, 16);
  assert.equal(state.lastImageProject.guidance, 1);
});

test('Krea 2 preserves ordered LoRA stacks with bipolar strengths', () => {
  const { exitCode, state } = runCli([
    '-m', 'krea2_turbo_fp8_scaled',
    '--lora', 'krea2-detail-enhancer',
    '--lora-strength', '3',
    '--lora', 'krea2-amateur',
    '--lora-strength', '-2',
    'a candid editorial portrait',
  ]);
  assert.equal(exitCode, 0);
  assert.deepEqual(state.lastImageProject.loras, ['krea2-detail-enhancer', 'krea2-amateur']);
  assert.deepEqual(state.lastImageProject.loraStrengths, [3, -2]);
});

test('Dark Beast Krea 2 rejects settings outside the live catalog contract', () => {
  const { exitCode, stderr } = runCli([
    '-m', 'dark_beast_krea2_fp8',
    '--steps', '28',
    '--guidance', '2.5',
    'editorial portrait in a chain-link courtyard'
  ], {
    SOGNI_AGENT_TEST_MODEL_TIERS_JSON: JSON.stringify({
      dark_beast_krea2_fp8: {
        steps: { min: 8, max: 20, default: 16 },
        guidance: { min: 1, max: 1, default: 1 }
      }
    })
  });

  assert.equal(exitCode, 1);
  assert.match(stderr, /--steps 28 is outside the live catalog range/);
});

test('Dark Beast Krea 2 rejects OpenClaw defaults outside the live catalog contract', () => {
  const { exitCode, stderr } = runCli([
    '-m', 'dark_beast_krea2_fp8',
    'configured defaults must remain valid'
  ], {
    OPENCLAW_PLUGIN_CONFIG: JSON.stringify({
      modelDefaults: {
        dark_beast_krea2_fp8: { steps: 20, guidance: 7.5 }
      }
    }),
    SOGNI_AGENT_TEST_MODEL_TIERS_JSON: JSON.stringify({
      dark_beast_krea2_fp8: {
        steps: { min: 8, max: 20, default: 16 },
        guidance: { min: 1, max: 1, default: 1 }
      }
    })
  });

  assert.equal(exitCode, 1);
  assert.match(stderr, /Configured guidance 7.5 is outside the live catalog range/);
});

test('model catalog cache avoids a second API request within its TTL', () => {
  const cacheDir = mkdtempSync(join(tmpdir(), 'sogni-model-cache-test-'));
  const cachePath = join(cacheDir, 'catalog.json');
  const fixture = JSON.stringify({
    models: [{ id: 'dark_beast_krea2_fp8', tier: 'dark_beast_tier' }],
    tiers: {
      dark_beast_tier: {
        steps: { min: 8, max: 20, default: 16 },
        guidance: { min: 1, max: 1, default: 1 }
      }
    }
  });
  const first = runCli([
    '-m', 'dark_beast_krea2_fp8',
    'first render'
  ], {
    SOGNI_MODEL_CATALOG_CACHE_PATH: cachePath,
    SOGNI_AGENT_TEST_MODEL_TIERS_JSON: fixture
  });
  assert.equal(first.exitCode, 0);

  const second = runCli([
    '-m', 'dark_beast_krea2_fp8',
    'second render'
  ], {
    SOGNI_MODEL_CATALOG_CACHE_PATH: cachePath,
    SOGNI_AGENT_TEST_MODEL_TIERS_JSON: '{not valid JSON'
  });
  assert.equal(second.exitCode, 0);
  assert.equal(second.state.lastImageProject.steps, 16);
  assert.equal(second.state.lastImageProject.guidance, 1);
});

test('expired model catalog cache revalidates with ETag and accepts a 304', async () => {
  const cacheDir = mkdtempSync(join(tmpdir(), 'sogni-model-cache-etag-'));
  const cachePath = join(cacheDir, 'catalog.json');
  const requestHeaders = [];
  const server = createServer((req, res) => {
    requestHeaders.push(req.headers);
    if (req.headers['if-none-match'] === '"catalog-v1"') {
      res.statusCode = 304;
      res.end();
      return;
    }
    res.setHeader('content-type', 'application/json');
    res.setHeader('etag', '"catalog-v1"');
    res.end(JSON.stringify({
      status: 'success',
      data: {
        model: {
          id: 'dark_beast_krea2_fp8',
          parameters: {
            steps: { min: 8, max: 20, default: 16 },
            guidance: { min: 1, max: 1, default: 1 }
          }
        }
      }
    }));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const env = {
    SOGNI_MODEL_CATALOG_URL: `http://127.0.0.1:${address.port}/v1/model-catalog`,
    SOGNI_MODEL_CATALOG_CACHE_PATH: cachePath
  };

  try {
    const first = await runCliAsync([
      '-m', 'dark_beast_krea2_fp8',
      'first conditional request'
    ], env);
    assert.equal(first.exitCode, 0);

    const cached = JSON.parse(readFileSync(cachePath, 'utf8'));
    cached.fetchedAt = Date.now() - (6 * 60 * 1000);
    writeFileSync(cachePath, JSON.stringify(cached));

    const second = await runCliAsync([
      '-m', 'dark_beast_krea2_fp8',
      'conditional revalidation'
    ], env);
    assert.equal(second.exitCode, 0);
    assert.equal(second.state.lastImageProject.steps, 16);
    assert.equal(requestHeaders.length, 2);
    assert.equal(requestHeaders[1]['if-none-match'], '"catalog-v1"');
  } finally {
    await new Promise((resolve, reject) => {
      server.close(error => error ? reject(error) : resolve());
    });
  }
});

test('expired model catalog cache is not used when refresh fails', () => {
  const cacheDir = mkdtempSync(join(tmpdir(), 'sogni-model-cache-expired-'));
  const cachePath = join(cacheDir, 'catalog.json');
  writeFileSync(cachePath, JSON.stringify({
    fetchedAt: Date.now() - (6 * 60 * 1000),
    models: [{ id: 'dark_beast_krea2_fp8', tier: 'dark_beast_tier' }],
    tiers: {
      dark_beast_tier: {
        steps: { min: 8, max: 20, default: 16 },
        guidance: { min: 1, max: 1, default: 1 }
      }
    }
  }));

  const { exitCode, stderr } = runCli([
    '-m', 'dark_beast_krea2_fp8',
    'expired cache must refresh'
  ], {
    SOGNI_MODEL_CATALOG_CACHE_PATH: cachePath,
    SOGNI_AGENT_TEST_MODEL_TIERS_JSON: '{not valid JSON'
  });

  assert.equal(exitCode, 1);
  assert.match(stderr, /Could not load the live Sogni model catalog/);
});

test('an unwritable model catalog cache target does not block generation', () => {
  const cacheTargetDirectory = mkdtempSync(join(tmpdir(), 'sogni-model-cache-directory-'));
  const { exitCode, state, stderr } = runCli([
    '-m', 'dark_beast_krea2_fp8',
    'cache writes are optional'
  ], {
    SOGNI_MODEL_CATALOG_CACHE_PATH: cacheTargetDirectory,
    SOGNI_AGENT_TEST_MODEL_TIERS_JSON: JSON.stringify({
      dark_beast_krea2_fp8: {
        steps: { min: 8, max: 20, default: 16 },
        guidance: { min: 1, max: 1, default: 1 }
      }
    })
  });

  assert.equal(exitCode, 0);
  assert.equal(state.lastImageProject.steps, 16);
  assert.match(stderr, /Warning: could not persist model catalog cache/);
});

test('Krea identity edit rejects a third context image', () => {
  expectCliError([
    '-c', SCREENSHOT_FIXTURE,
    '-c', SCREENSHOT_FIXTURE,
    '-c', SCREENSHOT_FIXTURE,
    '-m', 'dark_beast_krea2_identity_edit_v1_2',
    'same identity, cinematic styling'
  ], 'supports max 2 context images');
});

const FLUX3_KLEIN_TIER_FIXTURE = JSON.stringify({
  flux3_image_klein_sd_int8_convrot: {
    width: { min: 256, max: 4096, step: 16, default: 1024 },
    height: { min: 256, max: 4096, step: 16, default: 1024 },
    steps: { min: 4, max: 16, default: 16 },
    guidance: { min: 1, max: 1, decimals: 1, default: 1 },
    comfySampler: { allowed: ['euler', 'er_sde'], default: 'euler' },
    comfyScheduler: { allowed: ['simple'], default: 'simple' }
  }
});

function flux3KleinCatalogEnv() {
  const cacheDir = mkdtempSync(join(tmpdir(), 'sogni-flux3-klein-catalog-'));
  return {
    SOGNI_MODEL_CATALOG_CACHE_PATH: join(cacheDir, 'catalog.json'),
    SOGNI_AGENT_TEST_MODEL_TIERS_JSON: FLUX3_KLEIN_TIER_FIXTURE
  };
}

test('FLUX 3 Image Klein edits from ten context images on its tier defaults', () => {
  const contextArgs = Array.from({ length: 10 }, () => ['-c', SCREENSHOT_FIXTURE]).flat();
  const { exitCode, state, stderr } = runCli([
    ...contextArgs,
    '-m', 'flux3_image_klein_sd_int8_convrot',
    'the mug from the first image on the oak counter from the second image'
  ], flux3KleinCatalogEnv());

  assert.equal(exitCode, 0, stderr);
  assert.ok(state?.lastEditProject, 'createImageEditProject was called');
  assert.equal(state.lastEditProject.modelId, 'flux3_image_klein_sd_int8_convrot');
  assert.equal(state.lastEditProject.contextImages.length, 10);
  assert.equal(state.lastEditProject.steps, 16);
  assert.equal(state.lastEditProject.guidance, 1);
  assert.equal(state.lastEditProject.sampler, 'euler');
  assert.equal(state.lastEditProject.scheduler, 'simple');
});

test('FLUX 3 Image Klein generates from a prompt alone on its tier defaults', () => {
  const { exitCode, state, stderr } = runCli([
    '-m', 'flux3_image_klein_sd_int8_convrot',
    'a lighthouse on a basalt cliff at blue hour, wide shot'
  ], flux3KleinCatalogEnv());

  assert.equal(exitCode, 0, stderr);
  assert.ok(state?.lastImageProject, 'createImageProject was called');
  assert.ok(!state.lastEditProject, 'no edit project without context images');
  assert.equal(state.lastImageProject.modelId, 'flux3_image_klein_sd_int8_convrot');
  assert.equal(state.lastImageProject.steps, 16);
  assert.equal(state.lastImageProject.guidance, 1);
  // About 2 MP (Black Forest Labs recommends 2K), not the CLI's generic 512x512
  // starting size or the API's 1024x1024 default.
  assert.equal(state.lastImageProject.width, 1440);
  assert.equal(state.lastImageProject.height, 1440);
});

test('FLUX 3 Image Klein passes a 4K size through unchanged', () => {
  const { exitCode, state, stderr } = runCli([
    '-m', 'flux3_image_klein_sd_int8_convrot',
    '--width', '3840',
    '--height', '2160',
    'a lighthouse on a basalt cliff at blue hour, wide shot'
  ], flux3KleinCatalogEnv());

  assert.equal(exitCode, 0, stderr);
  assert.equal(state.lastImageProject.modelId, 'flux3_image_klein_sd_int8_convrot');
  assert.equal(state.lastImageProject.width, 3840);
  assert.equal(state.lastImageProject.height, 2160);
});

test('FLUX 3 Image Klein edits one photo at its own shape when no size is given', () => {
  // docs/screenshot.jpg is 2314x1200 (under 4 MiB): kept, on the 16 px grid.
  const { exitCode, state, stderr } = runCli([
    '-c', SCREENSHOT_FIXTURE,
    '-m', 'flux3_image_klein_sd_int8_convrot',
    'add a small potted plant beside the laptop'
  ], flux3KleinCatalogEnv());

  assert.equal(exitCode, 0, stderr);
  assert.equal(state.lastEditProject.width, 2320);
  assert.equal(state.lastEditProject.height, 1200);
});

test('FLUX 3 Image Klein sizes several references from the first at up to 2 MP', () => {
  const { exitCode, state, stderr } = runCli([
    '-c', SCREENSHOT_FIXTURE,
    '-c', SCREENSHOT_FIXTURE,
    '-m', 'flux3_image_klein_sd_int8_convrot',
    'the laptop from the first image on the desk from the second image'
  ], flux3KleinCatalogEnv());

  assert.equal(exitCode, 0, stderr);
  // 2314x1200 fitted to 2 MiB pixels on the 16 px grid.
  assert.equal(state.lastEditProject.width, 2016);
  assert.equal(state.lastEditProject.height, 1040);
});

test('FLUX 3 Image Klein caps a one-photo edit asked above 4 MP at the photo size', () => {
  // The socket refuses a one-photo Klein edit above 4 MiB pixels; the CLI renders
  // at the largest allowed size instead and says so.
  const { exitCode, state, stderr } = runCli([
    '-c', SCREENSHOT_FIXTURE,
    '-m', 'flux3_image_klein_sd_int8_convrot',
    '--width', '3840',
    '--height', '2160',
    'add a small potted plant beside the laptop'
  ], flux3KleinCatalogEnv());

  assert.equal(exitCode, 0, stderr);
  assert.equal(state.lastEditProject.width, 2320);
  assert.equal(state.lastEditProject.height, 1200);
  assert.match(stderr, /edits one photo at up to 4 megapixels; rendering at 2320x1200 instead of 3840x2160/);
});

test('FLUX 3 Image Klein rejects an eleventh context image', () => {
  expectCliError([
    ...Array.from({ length: 11 }, () => ['-c', SCREENSHOT_FIXTURE]).flat(),
    '-m', 'flux3_image_klein_sd_int8_convrot',
    'compose every reference into one scene'
  ], 'supports max 10 context images');
});

test('a context image on a prompt-only model suggests the models that take references', () => {
  const { exitCode, stderr } = runCli([
    '-c', SCREENSHOT_FIXTURE,
    '-m', 'z_image_turbo_bf16',
    'make the background a beach'
  ]);

  assert.equal(exitCode, 1);
  assert.match(stderr, /does not support context images/);
  assert.match(stderr, /krea2_identity_edit_v1_2 \(people, up to 2\)/);
  assert.match(stderr, /flux3_image_klein_sd_int8_convrot \(type and design, up to 10\)/);
  assert.doesNotMatch(stderr, /qwen_image_edit/);
});

test('SDK-returned insufficient funds from image generation surfaces Spark Packs CTA', () => {
  const { exitCode, stdout } = runCli([
    '--json',
    'a cat wearing a hat'
  ], {
    SOGNI_AGENT_TEST_IMAGE_PROJECT_RESULT_JSON: JSON.stringify({
      error: 'Debit Error: Insufficient funds',
      code: 'INSUFFICIENT_BALANCE'
    })
  });

  assert.equal(exitCode, 1);

  const payload = JSON.parse(stdout.trim());
  assert.equal(payload.errorCode, 'INSUFFICIENT_BALANCE');
  assert.equal(payload.errorCategory, 'insufficient_credits');
  assert.equal(payload.purchaseAction, true);
  assert.equal(payload.purchaseLabel, 'Buy Spark Packs');
  assert.equal(payload.purchaseUrl, 'https://docs.sogni.ai/pricing/#spark-packs');
  assert.match(payload.hint, /https:\/\/docs\.sogni\.ai\/pricing\/#spark-packs/);
});

test('invalid seed strategy returns a validation error', () => {
  expectCliError(['--seed-strategy', 'foo', 'a cat'], '--seed-strategy must be "random" or "prompt-hash".');
});

test('invalid image output format returns a validation error', () => {
  expectCliError(['--output-format', 'tiff', 'a cat'], 'Image output format must be "png", "jpg", or "webp".');
});

test('invalid video output format returns a validation error', () => {
  expectCliError(['--video', '--output-format', 'jpg', 'a cat'], 'Video output format must be "mp4" (Seedance 2.5, Seedance 2.6 and HappyWan also support "mov").');
});

test('help advertises a 30 minute default video timeout', () => {
  const { exitCode, stdout } = runCli(['--help']);
  assert.equal(exitCode, 0);
  assert.match(stdout, /video: 1800/);
});

const VIDEO_ARGS = ['--video', '--workflow', 't2v', '-m', 'wan_v2.2-14b-fp8_t2v_lightx2v', '--duration', '1', '--steps', '4'];
const H3_PLAN_LIMIT = {
  reason: 'model_concurrency_limit',
  message: 'Waiting for one of your MiniMax H3 videos to finish',
  paymentModel: 'subscription',
  subscriptionTier: 'unlimited',
  modelFamily: 'minimax_h3'
};

test('a video timeout leaves the Sogni project running and says how to fetch it', () => {
  const { exitCode, state, stderr } = runCli([...VIDEO_ARGS, '--timeout', '1', 'timeout keeps the project'], {
    SOGNI_AGENT_TEST_SUPPRESS_JOB_EVENTS: '1'
  });

  assert.equal(exitCode, 1);
  assert.equal(state?.canceledProjectIds ?? null, null, 'nothing is cancelled');
  assert.match(stderr, /Submitted Sogni project proj-1\./);
  assert.match(stderr, /proj-1 is still running and was not cancelled/);
  assert.match(stderr, /sogni-agent --result proj-1/);
});

test('a 4015 during connect identifies the app ID conflict before any submission', () => {
  const { exitCode, stderr, state } = runCli([...VIDEO_ARGS, 'startup takeover'], {
    SOGNI_AGENT_TEST_TAKEOVER: 'startup'
  });
  assert.equal(exitCode, 1);
  assert.match(stderr, /Another connection took over this Sogni app ID \(4015\)/);
  assert.match(stderr, /SOGNI_APP_ID/);
  assert.equal(state?.lastVideoProject ?? null, null);
});

test('a 4015 after submission returns the recovery command without cancelling the project', () => {
  const { exitCode, stdout, state } = runCli([...VIDEO_ARGS, '--timeout', '2', '--cancel-on-timeout', '--json', 'queued takeover'], {
    SOGNI_AGENT_TEST_SUPPRESS_JOB_EVENTS: '1',
    SOGNI_AGENT_TEST_TAKEOVER: 'queued'
  });
  assert.equal(exitCode, 1);
  const result = JSON.parse(stdout.trim());
  assert.equal(result.errorCode, '4015');
  assert.equal(result.retryable, false);
  assert.deepEqual(result.errorDetails.projectIds, ['proj-1']);
  assert.deepEqual(result.errorDetails.waitCommands, ['sogni-agent --result proj-1 --wait']);
  assert.equal(state?.canceledProjectIds ?? null, null);
});

test('a 4015 after the final job still allows the completed video to download', async () => {
  const body = patternBytes(1024);
  const output = join(mkdtempSync(join(tmpdir(), 'sogni-completed-takeover-')), 'clip.mp4');
  await withMediaResult(body, async url => {
    const result = await runCliAsync([...VIDEO_ARGS, '-o', output, '--json', 'completed takeover'], {
      SOGNI_AGENT_TEST_RESULT_URL: url,
      SOGNI_AGENT_TEST_TAKEOVER: 'after-completion'
    });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(readFileSync(output), body);
  });
});

test('--cancel-on-timeout still cancels the Sogni project before exiting', () => {
  const { exitCode, state, stderr } = runCli([...VIDEO_ARGS, '--timeout', '1', '--cancel-on-timeout', 'timeout cancellation'], {
    SOGNI_AGENT_TEST_SUPPRESS_JOB_EVENTS: '1'
  });

  assert.equal(exitCode, 1);
  assert.deepEqual(state?.canceledProjectIds, ['proj-1']);
  assert.match(stderr, /Timeout after 1s; canceled Sogni project proj-1\./);
});

test('--detach submits, reports the project and exits without waiting or cancelling', () => {
  const { exitCode, state, stdout } = runCli([...VIDEO_ARGS, '--detach', '--json', 'detached render'], {
    SOGNI_AGENT_TEST_SUPPRESS_JOB_EVENTS: '1'
  });

  assert.equal(exitCode, 0);
  const output = JSON.parse(stdout.trim().split('\n').pop());
  assert.equal(output.success, true);
  assert.equal(output.detached, true);
  assert.deepEqual(output.projectIds, ['proj-1']);
  assert.equal(output.projects[0].resultCommand, 'sogni-agent --result proj-1');
  assert.equal(output.projects[0].statusCommand, 'sogni-agent --status proj-1');
  assert.equal(output.projects[0].waitCommand, 'sogni-agent --result proj-1 --wait');
  assert.match(output.note, /do not re-run statusCommand in a loop/);
  assert.equal(state?.canceledProjectIds ?? null, null);
});

test('--detach reports a project only once the server has answered for it', () => {
  // projects.create() resolves while the request may still be buffered in this process;
  // exiting then dropped every detached project (2026-10-01) yet reported it as submitted.
  const { exitCode, stdout, stderr } = runCli([...VIDEO_ARGS, '--detach', '--json', 'never reached the server'], {
    SOGNI_AGENT_TEST_SUPPRESS_JOB_EVENTS: '1',
    SOGNI_AGENT_TEST_NO_SERVER_ANSWER: '1',
    SOGNI_AGENT_DETACH_ACK_TIMEOUT_MS: '200'
  });
  assert.notEqual(exitCode, 0);
  const output = JSON.parse((stdout.trim() || stderr.trim()).split('\n').pop());
  assert.equal(output.success, false);
  assert.match(output.error, /did not confirm project proj-1/);
  assert.equal(output.detached, undefined);
});

test('--detach surfaces a refusal instead of reporting the project as running', () => {
  const { exitCode, stdout, stderr } = runCli([...VIDEO_ARGS, '--detach', '--json', 'refused at admission'], {
    SOGNI_AGENT_TEST_SUPPRESS_JOB_EVENTS: '1',
    SOGNI_AGENT_TEST_SERVER_REFUSES: 'Debit Error: Insufficient funds'
  });
  assert.notEqual(exitCode, 0);
  const output = JSON.parse((stdout.trim() || stderr.trim()).split('\n').pop());
  assert.equal(output.success, false);
  assert.match(output.error, /Insufficient funds/);
});

test('--detach refuses flows that submit a second project later', () => {
  expectCliError(['--video', '--looping', '--detach', 'a loop'], '--detach cannot be combined with --looping');
});

test('a plan-limit queue is explained and does not count toward --timeout', async () => {
  const startedAt = Date.now();
  const { exitCode, stderr } = await runCliAsync([...VIDEO_ARGS, '--timeout', '1', 'held by the plan'], {
    SOGNI_AGENT_TEST_SUPPRESS_JOB_EVENTS: '1',
    SOGNI_AGENT_TEST_QUEUE_EVENTS_JSON: JSON.stringify([
      { afterMs: 0, waitingReason: H3_PLAN_LIMIT },
      { afterMs: 1500, waitingReason: null }
    ])
  });
  const elapsedMs = Date.now() - startedAt;

  assert.equal(exitCode, 1);
  assert.match(stderr, /you've reached your Unlimited plan limit for simultaneous MiniMax H3 videos/);
  assert.match(stderr, /not a shortage of workers/);
  assert.match(stderr, /still running and was not cancelled/);
  // 1.5 s held by the plan, then the 1 s timeout counted from its release.
  assert.ok(elapsedMs >= 2300, `waited ${elapsedMs} ms; the plan hold must not count toward the timeout`);
});

test('seedance draft final lookup preserves explicit resolution and keeps legacy omission unchanged', () => {
  const legacyJob = { id: 'job-final', status: 'completed', url: 'https://example.com/final.mp4', seedanceDraftJobId: 'job-draft' };
  for (const command of ['--status', '--result']) {
    for (const seedanceDraftFinalResolution of [undefined, '1080p', '4k', '720p']) {
      const { exitCode, stdout, stderr } = runCli([command, 'proj-9', '--json'], {
        SOGNI_AGENT_TEST_GET_RESULT_JSON: JSON.stringify({
          id: 'proj-9', status: 'completed', finished: true,
          jobs: [{ ...legacyJob, ...(seedanceDraftFinalResolution === undefined ? {} : { seedanceDraftFinalResolution }) }],
        }),
      });
      assert.equal(exitCode, 0, stderr);
      const output = JSON.parse(stdout.trim().split('\n').pop());
      assert.deepEqual(output.jobs[0], {
        ...legacyJob,
        ...(['1080p', '4k'].includes(seedanceDraftFinalResolution) ? { seedanceDraftFinalResolution } : {}),
      });
    }
  }
});

test('--status reports a queued project and why it is waiting', () => {
  const { exitCode, state, stdout } = runCli(['--status', 'proj-9', '--json'], {
    SOGNI_AGENT_TEST_GET_RESULT_JSON: JSON.stringify({
      id: 'proj-9', status: 'queued', finished: false, waitingReason: H3_PLAN_LIMIT,
      jobs: [{ id: 'IMG-1', status: 'queued' }]
    })
  });

  assert.equal(exitCode, 0);
  const output = JSON.parse(stdout.trim().split('\n').pop());
  assert.equal(output.success, true);
  assert.equal(output.projectId, 'proj-9');
  assert.equal(output.finished, false);
  assert.equal(output.waitingReason.reason, 'model_concurrency_limit');
  assert.match(output.message, /Unlimited plan limit for simultaneous MiniMax H3 videos/);
  assert.deepEqual(state?.projectLookups, [{ method: 'getResult', projectId: 'proj-9', options: null }]);
});

// A project that failed while this client was not listening (2026-10-30: a Seedance copyright refusal printed as a bare
// "failed"): the explanation stored with its status comes through, in JSON and in text.
const FAILED_RESULT = JSON.stringify({
  id: 'proj-7', status: 'failed', finished: true, modelId: 'seedance-2-5-uncensored',
  failure: {
    code: 'OutputAudioSensitiveContentDetected.PolicyViolation', category: 'content_policy',
    message: "Seedance blocked this video because it did not pass the provider's content policy. No video was returned. Its generated soundtrack may match copyrighted audio."
  },
  jobs: []
});

test('--status and --result say why a failed project failed', () => {
  const json = runCli(['--status', 'proj-7', '--json'], { SOGNI_AGENT_TEST_GET_RESULT_JSON: FAILED_RESULT });
  assert.equal(json.exitCode, 0);
  const output = JSON.parse(json.stdout.trim().split('\n').pop());
  assert.equal(output.status, 'failed');
  assert.equal(output.failure.code, 'OutputAudioSensitiveContentDetected.PolicyViolation');
  assert.match(output.failure.message, /copyrighted audio/);

  const status = runCli(['--status', 'proj-7'], { SOGNI_AGENT_TEST_GET_RESULT_JSON: FAILED_RESULT });
  assert.match(status.stdout, /Why it failed: Seedance blocked this video .*copyrighted audio/);
  const result = runCli(['--result', 'proj-7'], { SOGNI_AGENT_TEST_GET_RESULT_JSON: FAILED_RESULT });
  assert.match(result.stdout, /Project proj-7: failed\nWhy it failed: Seedance blocked this video/);
});

const FINISHED_RESULT = JSON.stringify({
  id: 'proj-9', status: 'completed', finished: true,
  jobs: [{ id: 'IMG-1', status: 'completed', kind: 'video', url: 'https://cdn.test/IMG-1.mp4' }]
});

/** An app-ID pool with an earlier run's slot (free, or leased by a live pid). */
function poolWithEarlierSlot({ leasedByPid } = {}) {
  const poolDir = mkdtempSync(join(tmpdir(), 'sogni-agent-pool-'));
  writeFileSync(join(poolDir, 'slot-1'), 'sogni-agent-earlier\n');
  if (leasedByPid) writeFileSync(join(poolDir, 'slot-1.lease'), `${JSON.stringify({ pid: leasedByPid })}\n`);
  return poolDir;
}

test('--result --wait follows a project over the socket and reads its result once it ends', async () => {
  const { exitCode, state, stdout } = await runCliAsync(['--result', 'proj-9', '--wait', '--json'], {
    SOGNI_APP_ID: 'main-app',
    SOGNI_AGENT_TEST_TRACKED_JSON: JSON.stringify({ 'main-app': [{ id: 'proj-9', status: 'processing', completeAfterMs: 300 }] }),
    SOGNI_AGENT_TEST_GET_RESULT_JSON: FINISHED_RESULT
  });

  assert.equal(exitCode, 0);
  assert.deepEqual(JSON.parse(stdout.trim().split('\n').pop()).urls, ['https://cdn.test/IMG-1.mp4']);
  // No status reads while it rendered: one sync, its own completion event, then one result read.
  assert.deepEqual(state.sequence.filter((event) => !event.startsWith('disconnect:')),
    ['sync:main-app', 'completed:proj-9', 'getResult:proj-9']);
});

test('a 4015 while collecting a previous render returns its requested project ID', async () => {
  const result = await runCliAsync(['--result', 'proj-9', '--wait', '--json'], {
    SOGNI_APP_ID: 'main-app',
    SOGNI_AGENT_TEST_TRACKED_JSON: JSON.stringify({ 'main-app': [{ id: 'proj-9', completeAfterMs: 300 }] }),
    SOGNI_AGENT_TEST_SDK_EVENTS_JSON: JSON.stringify([{ channel: 'socket', name: 'disconnected', event: { code: 4015 } }])
  });
  assert.equal(result.exitCode, 1, result.stderr);
  const error = JSON.parse(result.stdout);
  assert.equal(error.errorCode, '4015');
  assert.deepEqual(error.errorDetails.waitCommands, ['sogni-agent --result proj-9 --wait']);
});

test('--wait takes a project back from the free app-ID slot that submitted it', async () => {
  const { exitCode, state } = await runCliAsync(['--status', 'proj-9', '--wait', '--json'], {
    SOGNI_APP_ID: 'main-app',
    SOGNI_APP_ID_POOL_DIR: poolWithEarlierSlot(),
    SOGNI_AGENT_TEST_ELSEWHERE_SEQUENCE_JSON: JSON.stringify([[{ id: 'proj-9', appId: 'sogni-agent-earlier' }]]),
    SOGNI_AGENT_TEST_TRACKED_JSON: JSON.stringify({ 'sogni-agent-earlier': [{ id: 'proj-9', completeAfterMs: 200 }] }),
    SOGNI_AGENT_TEST_GET_RESULT_JSON: FINISHED_RESULT
  });

  assert.equal(exitCode, 0);
  assert.deepEqual(state.clientConfigs.map((config) => config.appId), ['main-app', 'sogni-agent-earlier']);
  assert.deepEqual(state.sequence.filter((event) => event !== 'disconnect:main-app'),
    ['sync:main-app', 'elsewhere', 'sync:sogni-agent-earlier', 'completed:proj-9', 'disconnect:sogni-agent-earlier', 'getResult:proj-9']);
});

test('--wait never signs in as a slot a live process holds; it watches the in-flight list instead', async () => {
  const { exitCode, state, stderr } = await runCliAsync(['--result', 'proj-9', '--wait', '--json'], {
    SOGNI_APP_ID: 'main-app',
    SOGNI_APP_ID_POOL_DIR: poolWithEarlierSlot({ leasedByPid: process.pid }),
    SOGNI_AGENT_TEST_IN_FLIGHT_CHECK_MS: '50',
    SOGNI_AGENT_TEST_ELSEWHERE_SEQUENCE_JSON: JSON.stringify([[{ id: 'proj-9', appId: 'sogni-agent-earlier' }], [{ id: 'proj-9', appId: 'sogni-agent-earlier' }], []]),
    SOGNI_AGENT_TEST_GET_RESULT_JSON: FINISHED_RESULT
  });

  assert.equal(exitCode, 0);
  assert.match(stderr, new RegExp(`being followed by another sogni-agent process \\(pid ${process.pid}\\)`));
  assert.deepEqual(state.clientConfigs.map((config) => config.appId), ['main-app']);
  assert.deepEqual(state.sequence.filter((event) => !event.startsWith('disconnect:')),
    ['sync:main-app', 'elsewhere', 'elsewhere', 'elsewhere', 'getResult:proj-9']);
});

test('--wait reads a project that already finished once, without waiting', () => {
  const { exitCode, state } = runCli(['--result', 'proj-9', '--wait', '--json'], {
    SOGNI_APP_ID: 'main-app',
    SOGNI_AGENT_TEST_ELSEWHERE_SEQUENCE_JSON: JSON.stringify([[]]),
    SOGNI_AGENT_TEST_GET_RESULT_JSON: FINISHED_RESULT
  });

  assert.equal(exitCode, 0);
  assert.deepEqual(state.sequence.filter((event) => !event.startsWith('disconnect:')),
    ['sync:main-app', 'elsewhere', 'getResult:proj-9']);
});

test('--wait stops at --timeout without cancelling and names the command that waits again', async () => {
  const { exitCode, stdout } = await runCliAsync(['--result', 'proj-9', '--wait', '--timeout', '1', '--json'], {
    SOGNI_APP_ID: 'main-app',
    SOGNI_AGENT_TEST_TRACKED_JSON: JSON.stringify({ 'main-app': [{ id: 'proj-9', completeAfterMs: 60000 }] })
  });

  assert.equal(exitCode, 1);
  const output = JSON.parse(stdout.trim().split('\n').pop());
  assert.equal(output.errorCode, 'PROJECT_TIMEOUT_STILL_RUNNING');
  assert.match(output.error, /sogni-agent --result proj-9 --wait/);
});

test('--wait needs --status or --result', () => {
  expectCliError(['--wait', 'a prompt'], '--wait follows one project');
});

test('a 429 is RATE_LIMITED and says how long to wait, never to retry', () => {
  const { exitCode, stdout } = runCli(['--status', 'proj-9', '--json'], {
    SOGNI_AGENT_TEST_GET_RESULT_ERROR_JSON: JSON.stringify({ status: 429, retryAfter: 120, message: 'Too Many Requests' })
  });

  assert.equal(exitCode, 1);
  const output = JSON.parse(stdout.trim().split('\n').pop());
  assert.equal(output.errorType, 'RATE_LIMITED');
  assert.equal(output.retryable, true);
  assert.equal(output.metadata.retryAfterSeconds, 120);
  assert.match(output.error, /Wait 120 seconds before any further Sogni request; do not retry sooner and do not poll/);
});

test('--result returns a finished project\'s media URLs', () => {
  const { exitCode, stdout } = runCli(['--result', 'proj-9', '--json'], {
    SOGNI_AGENT_TEST_GET_RESULT_JSON: JSON.stringify({
      id: 'proj-9', status: 'completed', finished: true, modelId: 'minimax-h3-ref2va-fp8_r2v',
      jobs: [
        { id: 'IMG-1', status: 'completed', kind: 'video', url: 'https://cdn.test/IMG-1.mp4' },
        { id: 'IMG-2', status: 'completed', urlUnavailable: 'sensitiveContent' }
      ]
    })
  });

  assert.equal(exitCode, 0);
  const output = JSON.parse(stdout.trim().split('\n').pop());
  assert.equal(output.finished, true);
  assert.deepEqual(output.urls, ['https://cdn.test/IMG-1.mp4']);
  assert.equal(output.jobs[1].urlUnavailable, 'sensitiveContent');
});

test('--result on an unfinished project says it is still running', () => {
  const { exitCode, stdout } = runCli(['--result', 'proj-9'], {
    SOGNI_AGENT_TEST_GET_RESULT_JSON: JSON.stringify({ id: 'proj-9', status: 'processing', finished: false, jobs: [] })
  });

  assert.equal(exitCode, 0);
  assert.match(stdout, /Project proj-9 is not finished yet \(processing\); it is still running on Sogni\./);
});

test('--recent lists recent completed projects from the account history', () => {
  const { exitCode, state, stdout } = runCli(['--recent', '6', '--json'], {
    SOGNI_AGENT_TEST_LIST_RECENT_JSON: JSON.stringify([
      { id: 'proj-a', modelName: 'MiniMax H3', finishedAt: 1790000000000, jobs: [{ id: 'IMG-A', status: 'completed', sensitiveContentWithheld: false }] }
    ])
  });

  assert.equal(exitCode, 0);
  const output = JSON.parse(stdout.trim().split('\n').pop());
  assert.equal(output.sinceHours, 6);
  assert.equal(output.projects[0].id, 'proj-a');
  const lookup = state?.projectLookups?.[0];
  assert.equal(lookup.method, 'listRecent');
  assert.equal(lookup.options.limit, 100);
  assert.ok(Math.abs(Date.now() - 6 * 3600 * 1000 - lookup.options.since) < 60 * 1000);
});

test('project lookups explain an SDK that is too old', () => {
  const { exitCode, stderr, stdout } = runCli(['--result', 'proj-9', '--json'], {
    SOGNI_AGENT_TEST_SDK_WITHOUT_RESULTS: '1'
  });

  assert.notEqual(exitCode, 0);
  assert.match(stdout + stderr, /needs @sogni-ai\/sogni-client 5\.57\.0 or later/);
});

test('a video submission notes the account\'s other in-flight video projects', () => {
  const { stderr } = runCli([...VIDEO_ARGS, 'in-flight note'], {
    SOGNI_AGENT_TEST_ELSEWHERE_JSON: JSON.stringify([
      { id: 'other-1', status: 'queued', model: { id: 'minimax-h3-ref2va-fp8_r2v', type: 'video' } },
      { id: 'other-2', status: 'processing', model: { id: 'minimax-h3-ref2va-fp8_r2v', type: 'video' } },
      { id: 'other-3', status: 'processing', model: { id: 'flux1-schnell-fp8', type: 'image' } }
    ])
  });

  assert.match(stderr, /Note: 2 other video projects are already queued or rendering on this account/);
  assert.match(stderr, /do not resubmit it/);
});

const MUSIC3_SKELETON = '[Intro]\n[Verse]\n[Chorus]\n[Verse]\n[Chorus]\n[Bridge]\n[Outro]';

test('default music generation uses MiniMax Music 3 defaults and an instrumental section skeleton', () => {
  const { exitCode, state, stdout } = runCli([
    '--music',
    '--json',
    'uplifting cinematic synthwave theme'
  ]);

  assert.equal(exitCode, 0);
  assert.ok(state?.lastAudioProject, 'createAudioProject was called');
  assert.equal(state.lastAudioProject.modelId, 'minimax_music3');
  assert.equal(state.lastAudioProject.positivePrompt, 'uplifting cinematic synthwave theme');
  assert.equal(state.lastAudioProject.duration, 60);
  assert.equal(state.lastAudioProject.steps, 30);
  assert.equal(state.lastAudioProject.guidance, 1.7);
  assert.equal(state.lastAudioProject.shift, undefined);
  assert.equal(state.lastAudioProject.bpm, undefined);
  assert.equal(state.lastAudioProject.keyscale, undefined);
  assert.equal(state.lastAudioProject.lyrics, MUSIC3_SKELETON);
  assert.equal(state.lastAudioProject.sampler, 'euler');
  assert.equal(state.lastAudioProject.scheduler, 'simple');
  assert.equal(state.lastAudioProject.outputFormat, 'mp3');
  assert.equal(state.lastAudioProject.tokenType, 'spark');

  const output = JSON.parse(stdout.trim());
  assert.equal(output.type, 'music');
  assert.equal(output.model, 'minimax_music3');
  assert.deepEqual(output.urls, ['https://example.com/audioUrl-1.mp3']);
});

test('default Music 3 writes --bpm, --keyscale, --timesig and --language into the prompt', () => {
  const { exitCode, state, stderr } = runCli([
    '--music',
    '--bpm', '92',
    '--keyscale', 'A minor',
    '--timesig', '3/4',
    '--language', 'es',
    '--lyrics', '[Verse]\nLa luna\n[Chorus]\nCanta',
    '--json',
    'warm acoustic ballad'
  ]);

  assert.equal(exitCode, 0, stderr);
  const config = state.lastAudioProject;
  assert.equal(config.modelId, 'minimax_music3');
  assert.equal(config.positivePrompt, 'warm acoustic ballad Tempo: 92 BPM. Key: A minor. Time signature: 3/4. Sung in Spanish.');
  assert.equal(config.bpm, undefined);
  assert.equal(config.keyscale, undefined);
  assert.equal(config.timesignature, undefined);
  assert.equal(config.language, undefined);
  assert.equal(config.lyrics, '[Verse]\nLa luna\n[Chorus]\nCanta');
  assert.match(stderr, /Note: MiniMax Music 3 reads tempo, key, time signature and language from the prompt/);
  assert.match(stderr, /Pass -m turbo/);
});

test('default Music 3 still rejects an invalid --timesig', () => {
  expectCliError(['--music', '--timesig', '5', 'a waltz'], '--timesig must be one of 2, 3, 4, or 6.');
});

test('an ACE-Step-only setting without --music-model runs on ACE-Step Turbo and says so', () => {
  for (const [args, named] of [
    [['--music-shift', '4'], '--music-shift'],
    [['--composer-mode'], '--composer-mode'],
    [['--no-composer-mode'], '--no-composer-mode'],
    [['--creativity', '1.2'], '--creativity'],
    [['--duration', '420'], '--duration 420'],
    [['--steps', '8'], '--steps 8'],
    [['--sampler', 'euler_ancestral'], '--sampler euler_ancestral']
  ]) {
    const { exitCode, state, stderr } = runCli(['--music', ...args, '--bpm', '128', '--json', 'driving synthwave']);
    assert.equal(exitCode, 0, `${args.join(' ')}: ${stderr}`);
    const config = state.lastAudioProject;
    assert.equal(config.modelId, 'ace_step_1.5_xl_turbo', args.join(' '));
    assert.equal(config.positivePrompt, 'driving synthwave');
    assert.equal(config.bpm, 128);
    assert.equal(config.lyrics, undefined);
    assert.ok(stderr.includes(`Note: ${named}`), stderr);
    assert.match(stderr, /uses ACE-Step 1\.5 XL Turbo \(-m turbo\)\. Leave it out to use the default, MiniMax Music 3\./);
  }
});

test('explicit ACE-Step music sends no section skeleton', () => {
  const { exitCode, state } = runCli(['--music', '-m', 'turbo', '--json', 'lo-fi beat']);
  assert.equal(exitCode, 0);
  assert.equal(state.lastAudioProject.modelId, 'ace_step_1.5_xl_turbo');
  assert.equal(state.lastAudioProject.duration, 30);
  assert.equal(state.lastAudioProject.steps, 8);
  assert.equal(state.lastAudioProject.shift, 3);
  assert.equal(state.lastAudioProject.lyrics, undefined);
});

test('an OpenClaw defaultMusicModel still picks the music model', () => {
  const { exitCode, state } = runCli(['--music', '--json', 'lo-fi beat'], {
    OPENCLAW_PLUGIN_CONFIG: JSON.stringify({ defaultMusicModel: 'ace_step_1.5_xl_turbo' })
  });
  assert.equal(exitCode, 0);
  assert.equal(state.lastAudioProject.modelId, 'ace_step_1.5_xl_turbo');
  assert.equal(state.lastAudioProject.lyrics, undefined);
});

test('advanced music options are forwarded to audio project generation', () => {
  const { exitCode, state } = runCli([
    '--music',
    '--music-model', 'sft',
    '--lyrics', 'Rise with the morning light',
    '--language', 'es',
    '--duration', '90',
    '--bpm', '128',
    '--keyscale', 'F# minor',
    '--timesig', '6/8',
    '--composer-mode',
    '--prompt-strength', '4',
    '--creativity', '1.2',
    '--audio-format', 'flac',
    '--sampler', 'er_sde',
    '--scheduler', 'linear_quadratic',
    '--steps', '60',
    '--guidance', '6',
    '--music-shift', '4',
    '-n', '2',
    '-s', '42',
    'bright indie pop chorus'
  ]);

  assert.equal(exitCode, 0);
  assert.ok(state?.lastAudioProject, 'createAudioProject was called');
  assert.equal(state.lastAudioProject.modelId, 'ace_step_1.5_xl_sft');
  assert.equal(state.lastAudioProject.numberOfMedia, 2);
  assert.equal(state.lastAudioProject.seed, 42);
  assert.equal(state.lastAudioProject.duration, 90);
  assert.equal(state.lastAudioProject.bpm, 128);
  assert.equal(state.lastAudioProject.keyscale, 'F# minor');
  assert.equal(state.lastAudioProject.timesignature, '6');
  assert.equal(state.lastAudioProject.lyrics, 'Rise with the morning light');
  assert.equal(state.lastAudioProject.language, 'es');
  assert.equal(state.lastAudioProject.composerMode, true);
  assert.equal(state.lastAudioProject.promptStrength, 4);
  assert.equal(state.lastAudioProject.creativity, 1.2);
  assert.equal(state.lastAudioProject.outputFormat, 'flac');
  assert.equal(state.lastAudioProject.sampler, 'er_sde');
  assert.equal(state.lastAudioProject.scheduler, 'linear_quadratic');
  assert.equal(state.lastAudioProject.steps, 60);
  assert.equal(state.lastAudioProject.guidance, 6);
  assert.equal(state.lastAudioProject.shift, 4);
});

test('invalid music output format returns a validation error', () => {
  expectCliError(['--music', '--output-format', 'jpg', 'a song'], 'Music output format must be "mp3", "flac", or "wav".');
});

test('music keeps --audio reserved for video reference input', () => {
  expectCliError(['--music', '--audio', 'song.mp3', 'a song'], 'Video-only options');
});

test('video-only options without --video return a validation error', () => {
  expectCliError(['--workflow', 'i2v', 'a cat'], 'Video-only options');
});

test('t2v rejects reference assets', () => {
  expectCliError(['--video', '--workflow', 't2v', '--ref', 'screenshot.jpg', 'a cat'], 't2v does not accept reference image/audio/video.');
});

test('i2v requires ref and/or ref-end', () => {
  expectCliError(['--video', '--workflow', 'i2v', 'a cat'], 'i2v requires --ref and/or --ref-end.');
});

test('s2v requires both ref and ref-audio', () => {
  expectCliError(['--video', '--workflow', 's2v', '--ref', 'screenshot.jpg', 'a cat'], 's2v requires both --ref and --ref-audio.');
});

test('ia2v requires both ref and ref-audio', () => {
  expectCliError(['--video', '--workflow', 'ia2v', '--ref', 'screenshot.jpg', 'a cat'], 'ia2v requires both --ref and --ref-audio.');
});

test('a2v requires ref-audio only', () => {
  expectCliError(['--video', '--workflow', 'a2v', 'a cat'], 'a2v requires --ref-audio.');
});

test('audio-only video input infers a2v and LTX audio-to-video default model', () => {
  const { exitCode, state } = runCli([
    '--video',
    '--ref-audio', SCREENSHOT_FIXTURE,
    'abstract music visualizer'
  ]);
  assert.equal(exitCode, 0);
  assert.ok(state?.lastVideoProject, 'createVideoProject was called');
  assert.equal(state.lastVideoProject.modelId, 'ltx25-22b-int8_a2v_distilled');
  assert.equal(state.lastVideoProject.referenceAudio != null, true);
  assert.equal(state.lastVideoProject.referenceImage == null, true);
});

test('image plus audio infers LTX image-audio-to-video instead of WAN s2v by default', () => {
  const { exitCode, state } = runCli([
    '--video',
    '--ref', SCREENSHOT_FIXTURE,
    '--ref-audio', SCREENSHOT_FIXTURE,
    'music video with synchronized motion'
  ]);
  assert.equal(exitCode, 0);
  assert.ok(state?.lastVideoProject, 'createVideoProject was called');
  assert.equal(state.lastVideoProject.modelId, 'ltx25-22b-int8_ia2v_distilled');
  assert.equal(state.lastVideoProject.referenceImage != null, true);
  assert.equal(state.lastVideoProject.referenceAudio != null, true);
});

test('lip-sync image plus audio prompt infers WAN s2v', () => {
  const { exitCode, state } = runCli([
    '--video',
    '--ref', SCREENSHOT_FIXTURE,
    '--ref-audio', SCREENSHOT_FIXTURE,
    'lip sync talking head'
  ]);
  assert.equal(exitCode, 0);
  assert.ok(state?.lastVideoProject, 'createVideoProject was called');
  assert.equal(state.lastVideoProject.modelId, 'wan_v2.2-14b-fp8_s2v_lightx2v');
  assert.equal(state.lastVideoProject.referenceImage != null, true);
  assert.equal(state.lastVideoProject.referenceAudio != null, true);
});

test('text-to-video defaults to LTX 2.5 for native audio capable generation', () => {
  const { exitCode, state } = runCli([
    '--video',
    'a narrator says "welcome to the story" while ocean waves crash'
  ]);
  assert.equal(exitCode, 0);
  assert.ok(state?.lastVideoProject, 'createVideoProject was called');
  assert.equal(state.lastVideoProject.modelId, 'ltx25-22b-int8_t2v_distilled');
  assert.equal(state.lastVideoProject.fps, 24);
});

test('MiniMax H3 alias pins FL2VA t2v and snaps duration to the native frame grid', () => {
  const { exitCode, state } = runCli([
    '--video',
    '-m', 'minimax-h3',
    '--duration', '5',
    'A locked cinematic shot with rain ambience and one spoken line.'
  ]);
  assert.equal(exitCode, 0);
  assert.equal(state.lastVideoProject.modelId, 'minimax-h3-fl2va-fp8_t2v');
  assert.equal(state.lastVideoProject.frames, 124);
  assert.equal(state.lastVideoProject.fps, 24);
  assert.equal(state.lastVideoProject.width, 1344);
  assert.equal(state.lastVideoProject.height, 768);
  assert.equal(state.lastVideoProject.steps, undefined);
  assert.equal(state.lastVideoProject.guidance, undefined);
  assert.equal(state.lastVideoProject.sampler, undefined);
  assert.equal(state.lastVideoProject.scheduler, undefined);
});

test('MiniMax H3 reports the frame-grid duration it actually delivers', () => {
  // 3s is below the grid, so H3 renders its 124-frame floor: 5.17s, not the
  // round "5s" the clamp range used to advertise.
  const belowFloor = runCli([
    '--video',
    '-m', 'minimax-h3',
    '--duration', '3',
    'A locked cinematic shot with rain ambience.'
  ]);
  assert.equal(belowFloor.exitCode, 0);
  assert.equal(belowFloor.state.lastVideoProject.frames, 124);
  assert.match(belowFloor.stderr, /Adjusted video duration from 3s to 5\.17s \(124 frames\)/);
  assert.match(belowFloor.stderr, /delivers 5\.17-15\.08s/);
  assert.doesNotMatch(belowFloor.stderr, /supported range/);

  // A request inside the range still snaps: 6s lands on 141 frames = 5.88s.
  const insideRange = runCli([
    '--video',
    '-m', 'minimax-h3',
    '--duration', '6',
    'A locked cinematic shot with rain ambience.'
  ]);
  assert.equal(insideRange.exitCode, 0);
  assert.equal(insideRange.state.lastVideoProject.frames, 141);
  assert.match(insideRange.stderr, /Adjusted video duration from 6s to 5\.88s \(141 frames\)/);

  // Above the ceiling clamps to the 362-frame maximum, 15.08s.
  const aboveCeiling = runCli([
    '--video',
    '-m', 'minimax-h3',
    '--duration', '20',
    'A locked cinematic shot with rain ambience.'
  ]);
  assert.equal(aboveCeiling.exitCode, 0);
  assert.equal(aboveCeiling.state.lastVideoProject.frames, 362);
  assert.match(aboveCeiling.stderr, /Adjusted video duration from 20s to 15\.08s \(362 frames\)/);
});

test('non-H3 video models keep the plain duration clamp message', () => {
  const { exitCode, stderr } = runCli([
    '--video',
    '-m', 'seedance2',
    '--duration', '30',
    'A locked cinematic shot.'
  ]);
  assert.equal(exitCode, 0);
  assert.match(stderr, /Adjusted video duration from 30s to 15s \(supported range for seedance-2-0: 4-15s\)\./);
});

test('Seedance 2.5 retains its provider-supported 30 second duration', () => {
  const { exitCode, state, stderr } = runCli([
    '--video',
    '-m', 'seedance2-5',
    '--duration', '30',
    'A continuous locked cinematic take.'
  ]);
  assert.equal(exitCode, 0);
  assert.equal(state.lastVideoProject.duration, 30);
  assert.doesNotMatch(stderr, /Adjusted video duration/);
});

test('Seedance 2.5 Flash keeps its model and rejects unsupported output before submission', () => {
  const args = ['--video', '-m', 'seedance2-5-flash', '--duration', '30'];
  for (const size of ['480', '720']) {
    const { exitCode, state } = runCli([...args, '--target-resolution', size, 'An amber marble rolls.']);
    assert.equal(exitCode, 0);
    assert.equal(state.lastVideoProject.modelId, 'seedance-2-5-flash');
    assert.equal(state.lastVideoProject.duration, 30);
  }
  expectCliError([...args, '--target-resolution', '1080', 'An amber marble rolls.'], 'Seedance 2.5 Flash supports 480p and 720p.');
});
test('Seedance 2.5 Flash Uncensored keeps its model and rejects unsupported output before submission', () => {
  const args = ['--video', '-m', 'seedance2-5-flash-uncensored', '--duration', '30'];
  for (const size of ['480', '720']) {
    const { exitCode, state } = runCli([...args, '--target-resolution', size, 'An amber marble rolls.']);
    assert.equal(exitCode, 0);
    assert.equal(state.lastVideoProject.modelId, 'seedance-2-5-flash-uncensored');
    assert.equal(state.lastVideoProject.duration, 30);
  }
  expectCliError([...args, '--target-resolution', '1080', 'An amber marble rolls.'], 'Seedance 2.5 Flash supports 480p and 720p.');
});

test('MiniMax H3 Turbo backend tiers retain H3 workflow, frame, and fps rules', () => {
  const cases = [
    {
      model: 'minimax-h3-fl2va-fp8_t2v_turbo',
      args: []
    },
    {
      model: 'minimax-h3-fl2va-fp8_i2v_turbo',
      args: ['--ref', SCREENSHOT_FIXTURE]
    },
    {
      model: 'minimax-h3-fl2va-fp8_flf2v_turbo',
      args: ['--ref', SCREENSHOT_FIXTURE, '--ref-end', SCREENSHOT_FIXTURE]
    },
    {
      model: 'minimax-h3-ref2va-fp8_r2v_turbo',
      args: ['-c', SCREENSHOT_FIXTURE]
    }
  ];

  for (const { model, args } of cases) {
    const { exitCode, state } = runCli([
      '--video',
      '-m', model,
      '--duration', '5',
      ...args,
      'A single continuous cinematic shot with synchronized ambient audio.'
    ]);
    assert.equal(exitCode, 0, model);
    assert.equal(state.lastVideoProject.modelId, model);
    assert.equal(state.lastVideoProject.frames, 124);
    assert.equal(state.lastVideoProject.fps, 24);
    const usesFrameReference = model.includes('_i2v_') || model.includes('_flf2v_');
    assert.equal(state.lastVideoProject.width, model.includes('ref2va') ? 960 : 1344);
    assert.equal(state.lastVideoProject.height, model.includes('ref2va') ? 544 : usesFrameReference ? 704 : 768);
    assert.equal(state.lastVideoProject.steps, undefined);
    assert.equal(state.lastVideoProject.guidance, undefined);
    assert.equal(state.lastVideoProject.sampler, undefined);
    assert.equal(state.lastVideoProject.scheduler, undefined);
  }
});

test('MiniMax H3 R2V Turbo sizes stay inside the live catalog pixel cap', () => {
  // sogni-socket refuses R2V Turbo above 522,240 pixels (its 960x544 canvas):
  // "Video resolution must not exceed 522240 pixels (got 1280x704)". The live
  // catalog publishes that cap, so it must win over the bundled H3 budget.
  const catalog = JSON.stringify({
    status: 'success',
    data: {
      model: {
        id: 'minimax-h3-ref2va-fp8_r2v_turbo',
        tierId: 'minimax-h3-ref2va-fp8_r2v_turbo',
        parameters: {
          steps: { min: 4, max: 4, default: 4 },
          guidance: { min: 1, max: 1, default: 1 },
          width: { min: 480, max: 1344, step: 32, default: 960 },
          height: { min: 480, max: 1344, step: 32, default: 544 },
          maxPixels: 522240,
          defaultSize: '960x544',
        },
      },
    },
  });

  const prompt = 'Use <Picture 1> for the subject. A slow push-in with soft room tone.';
  const cases = [
    // Two sizes production refused, landing on the 960x544 canvas itself.
    { args: ['--width', '1280', '--height', '704'], expected: [960, 544] },
    { args: ['--width', '768', '--height', '1344'], expected: [544, 960] },
    // Extreme ratios: the 480 minimum side must not push the frame back over the cap.
    { args: ['--width', '1344', '--height', '480'], expected: [1088, 480] },
    { args: ['--width', '448', '--height', '1344'], expected: [480, 1088] },
    // A prompt-derived 9:16 keeps the full 544x960 canvas.
    { args: [], promptSuffix: ' Vertical 9:16.', expected: [544, 960] },
  ];

  for (const { args, promptSuffix = '', expected } of cases) {
    const label = args.join(' ') || promptSuffix.trim();
    const { exitCode, state, stderr } = runCli([
      '--video',
      '-m', 'minimax-h3-r2v-turbo',
      ...args,
      '--duration', '5',
      '-c', SCREENSHOT_FIXTURE,
      `${prompt}${promptSuffix}`
    ], { SOGNI_AGENT_TEST_MODEL_TIERS_JSON: catalog });
    assert.equal(exitCode, 0, `${label}: ${stderr}`);
    const { width: sentWidth, height: sentHeight } = state.lastVideoProject;
    assert.deepEqual([sentWidth, sentHeight], expected, `${label} was sent as ${sentWidth}x${sentHeight}`);
    assert.ok(sentWidth * sentHeight <= 522240, `${label} stays within the cap`);
  }
});

test('MiniMax H3 FastH3 backend ids retain H3 geometry and fixed four-step settings', () => {
  const cases = [
    { model: 'minimax-h3-fastvideo-int8_t2v_turbo', args: [] },
    { model: 'minimax-h3-fastvideo-int8_i2v_turbo', args: ['--ref', SCREENSHOT_FIXTURE] },
    {
      model: 'minimax-h3-fastvideo-int8_flf2v_turbo',
      args: ['--ref', SCREENSHOT_FIXTURE, '--ref-end', SCREENSHOT_FIXTURE]
    }
  ];

  for (const { model, args } of cases) {
    const { exitCode, state } = runCli([
      '--video', '-m', model, '--duration', '5', ...args,
      'A single continuous cinematic shot with synchronized ambient audio.'
    ]);
    assert.equal(exitCode, 0, model);
    assert.equal(state.lastVideoProject.modelId, model);
    assert.equal(state.lastVideoProject.frames, 124);
    assert.equal(state.lastVideoProject.fps, 24);
    assert.equal(state.lastVideoProject.steps, undefined);
    assert.equal(state.lastVideoProject.guidance, undefined);
    assert.equal(state.lastVideoProject.sampler, undefined);
    assert.equal(state.lastVideoProject.scheduler, undefined);
  }
});

test('MiniMax H3 Balanced backend tiers retain H3 workflow, frame, fps, and fixed sampling rules', () => {
  const cases = [
    {
      model: 'minimax-h3-fl2va-fp8_t2v_balanced',
      args: []
    },
    {
      model: 'minimax-h3-fl2va-fp8_i2v_balanced',
      args: ['--ref', SCREENSHOT_FIXTURE]
    },
    {
      model: 'minimax-h3-fl2va-fp8_flf2v_balanced',
      args: ['--ref', SCREENSHOT_FIXTURE, '--ref-end', SCREENSHOT_FIXTURE]
    },
    {
      model: 'minimax-h3-ref2va-fp8_r2v_balanced',
      args: ['-c', SCREENSHOT_FIXTURE]
    }
  ];

  for (const { model, args } of cases) {
    const { exitCode, state } = runCli([
      '--video',
      '-m', model,
      '--duration', '5',
      ...args,
      'A single continuous cinematic shot with synchronized ambient audio.'
    ]);
    assert.equal(exitCode, 0, model);
    assert.equal(state.lastVideoProject.modelId, model);
    assert.equal(state.lastVideoProject.frames, 124);
    assert.equal(state.lastVideoProject.fps, 24);
    assert.equal(state.lastVideoProject.width, 1344);
    assert.equal(state.lastVideoProject.height, model.includes('_i2v_') || model.includes('_flf2v_') ? 704 : 768);
    assert.equal(state.lastVideoProject.steps, undefined);
    assert.equal(state.lastVideoProject.guidance, undefined);
    assert.equal(state.lastVideoProject.sampler, undefined);
    assert.equal(state.lastVideoProject.scheduler, undefined);
  }
});

test('MiniMax H3 Turbo accepts its workflow-specific sampler overrides', () => {
  const cases = [
    {
      model: 'minimax-h3-turbo',
      expected: 'minimax-h3-fl2va-fp8_t2v_turbo',
      sampler: 'euler',
      args: []
    },
    {
      model: 'minimax-h3-t2v-turbo',
      expected: 'minimax-h3-fl2va-fp8_t2v_turbo',
      sampler: 'er_sde',
      args: []
    },
    {
      model: 'minimax-h3-i2v-turbo',
      expected: 'minimax-h3-fl2va-fp8_i2v_turbo',
      sampler: 'sa_solver',
      args: ['--ref', SCREENSHOT_FIXTURE]
    },
    {
      model: 'minimax-h3-flf2v-turbo',
      expected: 'minimax-h3-fl2va-fp8_flf2v_turbo',
      sampler: 'euler',
      args: ['--ref', SCREENSHOT_FIXTURE, '--ref-end', SCREENSHOT_FIXTURE]
    },
    {
      model: 'minimax-h3-fl2va-fp8_t2v_turbo',
      expected: 'minimax-h3-fl2va-fp8_t2v_turbo',
      sampler: 'er_sde',
      args: []
    },
    {
      model: 'minimax-h3-fl2va-fp8_i2v_turbo',
      expected: 'minimax-h3-fl2va-fp8_i2v_turbo',
      sampler: 'sa_solver',
      args: ['--ref', SCREENSHOT_FIXTURE]
    },
    {
      model: 'minimax-h3-fl2va-fp8_flf2v_turbo',
      expected: 'minimax-h3-fl2va-fp8_flf2v_turbo',
      sampler: 'euler',
      args: ['--ref', SCREENSHOT_FIXTURE, '--ref-end', SCREENSHOT_FIXTURE]
    },
    {
      model: 'minimax-h3-r2v-turbo',
      expected: 'minimax-h3-ref2va-fp8_r2v_turbo',
      sampler: 'euler',
      args: ['-c', SCREENSHOT_FIXTURE]
    }
  ];

  for (const { model, expected, sampler, args } of cases) {
    const { exitCode, state } = runCli([
      '--video', '-m', model, '--sampler', sampler, ...args,
      'A detailed continuous shot with synchronized native audio.'
    ]);
    assert.equal(exitCode, 0, `${model} with ${sampler}`);
    assert.equal(state.lastVideoProject.modelId, expected);
    assert.equal(state.lastVideoProject.sampler, sampler);
    assert.equal(state.lastVideoProject.scheduler, undefined);
  }
});

test('MiniMax H3 Turbo rejects unsupported samplers while other video sampler behavior stays unchanged', () => {
  expectCliError(
    ['--video', '-m', 'minimax-h3-turbo', '--sampler', 'res_multistep', 'A record store conversation.'],
    'must be one of: euler, er_sde, sa_solver'
  );
  expectCliError(
    ['--video', '-m', 'minimax-h3', '--sampler', 'euler', 'A record store conversation.'],
    '--sampler is supported for video only with MiniMax H3 Turbo'
  );
  expectCliError(
    ['--video', '-m', 'minimax-h3-r2v', '--sampler', 'euler', '-c', SCREENSHOT_FIXTURE, 'Use <Picture 1>.'],
    '--sampler is supported for video only with MiniMax H3 Turbo'
  );
  expectCliError(
    ['--video', '-m', 'minimax-h3-r2v-turbo', '--sampler', 'er_sde', '-c', SCREENSHOT_FIXTURE, 'Use <Picture 1>.'],
    'MiniMax H3 Ref2VA Turbo --sampler must be euler'
  );
  expectCliError(
    ['--video', '-m', 'ltx23-22b-fp8_t2v_distilled', '--sampler', 'euler', 'A record store conversation.'],
    '--sampler is supported for video only with MiniMax H3 Turbo'
  );
  expectCliError(
    ['--video', '-m', 'minimax-h3-turbo', '--scheduler', 'simple', 'A record store conversation.'],
    '--scheduler is an image-only option'
  );
  const fastH3Euler = runCli([
    '--video', '-m', 'minimax-h3-fasth3-t2v-turbo', '--sampler', 'euler',
    'A record store conversation.'
  ]);
  assert.equal(fastH3Euler.exitCode, 0);
  assert.equal(fastH3Euler.state.lastVideoProject.sampler, 'euler');
  expectCliError(
    ['--video', '-m', 'minimax-h3-fasth3-t2v-turbo', '--sampler', 'er_sde', 'A record store conversation.'],
    'MiniMax H3 FastH3 Turbo --sampler must be euler'
  );
});

test('MiniMax H3 Turbo friendly selectors resolve all four supported modes', () => {
  const cases = [
    {
      model: 'minimax-h3-t2v-turbo',
      expected: 'minimax-h3-fl2va-fp8_t2v_turbo',
      args: []
    },
    {
      model: 'minimax-h3-i2v-turbo',
      expected: 'minimax-h3-fl2va-fp8_i2v_turbo',
      args: ['--ref', SCREENSHOT_FIXTURE]
    },
    {
      model: 'minimax-h3-flf2v-turbo',
      expected: 'minimax-h3-fl2va-fp8_flf2v_turbo',
      args: ['--ref', SCREENSHOT_FIXTURE, '--ref-end', SCREENSHOT_FIXTURE]
    },
    {
      model: 'minimax-h3-r2v-turbo',
      expected: 'minimax-h3-ref2va-fp8_r2v_turbo',
      args: ['-c', SCREENSHOT_FIXTURE]
    }
  ];

  for (const { model, expected, args } of cases) {
    const { exitCode, state } = runCli([
      '--video', '-m', model, '--duration', '5', ...args,
      'A detailed continuous shot with synchronized native audio.'
    ]);
    assert.equal(exitCode, 0, model);
    assert.equal(state.lastVideoProject.modelId, expected);
    assert.equal(state.lastVideoProject.frames, 124);
    assert.equal(state.lastVideoProject.fps, 24);
  }
});

test('MiniMax H3 FastH3 friendly selectors resolve exactly three supported modes', () => {
  const cases = [
    {
      model: 'minimax-h3-fasth3-t2v-turbo',
      expected: 'minimax-h3-fastvideo-int8_t2v_turbo',
      args: []
    },
    {
      model: 'minimax-h3-fasth3-i2v-turbo',
      expected: 'minimax-h3-fastvideo-int8_i2v_turbo',
      args: ['--ref', SCREENSHOT_FIXTURE]
    },
    {
      model: 'minimax-h3-fasth3-flf2v-turbo',
      expected: 'minimax-h3-fastvideo-int8_flf2v_turbo',
      args: ['--ref', SCREENSHOT_FIXTURE, '--ref-end', SCREENSHOT_FIXTURE]
    }
  ];

  for (const { model, expected, args } of cases) {
    const { exitCode, state } = runCli([
      '--video', '-m', model, '--duration', '5', ...args,
      'A detailed continuous shot with synchronized native audio.'
    ]);
    assert.equal(exitCode, 0, model);
    assert.equal(state.lastVideoProject.modelId, expected);
    assert.equal(state.lastVideoProject.frames, 124);
    assert.equal(state.lastVideoProject.fps, 24);
  }

  const r2v = runCli(
    ['--video', '-m', 'minimax-h3-fasth3-turbo', '--workflow', 'r2v', '-c', SCREENSHOT_FIXTURE, 'Use <Picture 1>.']
  );
  assert.equal(r2v.exitCode, 0, r2v.stderr);
  assert.equal(r2v.state.lastVideoProject.modelId, 'minimax-h3-fastvideo-omni-int8_r2v_turbo');
});

test('bare MiniMax H3 FastH3 selector infers text and frame workflows', () => {
  const t2v = runCli(['--video', '-m', 'minimax-h3-fasth3-turbo', 'A record store conversation.']);
  assert.equal(t2v.exitCode, 0);
  assert.equal(t2v.state.lastVideoProject.modelId, 'minimax-h3-fastvideo-int8_t2v_turbo');

  const i2v = runCli([
    '--video', '-m', 'minimax-h3-fasth3-turbo', '--ref', SCREENSHOT_FIXTURE,
    'The clerk lifts a record sleeve and speaks.'
  ]);
  assert.equal(i2v.exitCode, 0);
  assert.equal(i2v.state.lastVideoProject.modelId, 'minimax-h3-fastvideo-int8_i2v_turbo');

  const flf2v = runCli([
    '--video', '-m', 'minimax-h3-fasth3-turbo', '--ref', SCREENSHOT_FIXTURE,
    '--ref-end', SCREENSHOT_FIXTURE, 'Move continuously between the anchors.'
  ]);
  assert.equal(flf2v.exitCode, 0);
  assert.equal(flf2v.state.lastVideoProject.modelId, 'minimax-h3-fastvideo-int8_flf2v_turbo');
});

test('MiniMax H3 Balanced friendly selectors resolve all four supported modes', () => {
  const cases = [
    {
      model: 'minimax-h3-t2v-balanced',
      expected: 'minimax-h3-fl2va-fp8_t2v_balanced',
      args: []
    },
    {
      model: 'minimax-h3-i2v-balanced',
      expected: 'minimax-h3-fl2va-fp8_i2v_balanced',
      args: ['--ref', SCREENSHOT_FIXTURE]
    },
    {
      model: 'minimax-h3-flf2v-balanced',
      expected: 'minimax-h3-fl2va-fp8_flf2v_balanced',
      args: ['--ref', SCREENSHOT_FIXTURE, '--ref-end', SCREENSHOT_FIXTURE]
    },
    {
      model: 'minimax-h3-r2v-balanced',
      expected: 'minimax-h3-ref2va-fp8_r2v_balanced',
      args: ['-c', SCREENSHOT_FIXTURE]
    }
  ];

  for (const { model, expected, args } of cases) {
    const { exitCode, state } = runCli([
      '--video', '-m', model, '--duration', '5', ...args,
      'A detailed continuous shot with synchronized native audio.'
    ]);
    assert.equal(exitCode, 0, model);
    assert.equal(state.lastVideoProject.modelId, expected);
    assert.equal(state.lastVideoProject.frames, 124);
    assert.equal(state.lastVideoProject.fps, 24);
  }
});

test('bare MiniMax H3 Turbo selector infers frame modes and accepts explicit r2v', () => {
  const t2v = runCli(['--video', '-m', 'minimax-h3-turbo', 'A record store conversation.']);
  assert.equal(t2v.exitCode, 0);
  assert.equal(t2v.state.lastVideoProject.modelId, 'minimax-h3-fl2va-fp8_t2v_turbo');

  const i2v = runCli([
    '--video', '-m', 'minimax-h3-turbo', '--ref', SCREENSHOT_FIXTURE,
    'The clerk lifts a record sleeve and speaks.'
  ]);
  assert.equal(i2v.exitCode, 0);
  assert.equal(i2v.state.lastVideoProject.modelId, 'minimax-h3-fl2va-fp8_i2v_turbo');

  const flf2v = runCli([
    '--video', '-m', 'minimax-h3-turbo', '--ref', SCREENSHOT_FIXTURE,
    '--ref-end', SCREENSHOT_FIXTURE, 'Move continuously between the anchors.'
  ]);
  assert.equal(flf2v.exitCode, 0);
  assert.equal(flf2v.state.lastVideoProject.modelId, 'minimax-h3-fl2va-fp8_flf2v_turbo');

  const r2v = runCli(
    ['--video', '-m', 'minimax-h3-turbo', '--workflow', 'r2v', '-c', SCREENSHOT_FIXTURE, 'Use <Picture 1>.'],
  );
  assert.equal(r2v.exitCode, 0);
  assert.equal(r2v.state.lastVideoProject.modelId, 'minimax-h3-ref2va-fp8_r2v_turbo');
  assert.equal(r2v.state.lastVideoProject.width, 960);
  assert.equal(r2v.state.lastVideoProject.height, 544);
});

test('bare MiniMax H3 Balanced selector infers frame modes and accepts explicit r2v', () => {
  const t2v = runCli(['--video', '-m', 'minimax-h3-balanced', 'A record store conversation.']);
  assert.equal(t2v.exitCode, 0);
  assert.equal(t2v.state.lastVideoProject.modelId, 'minimax-h3-fl2va-fp8_t2v_balanced');

  const i2v = runCli([
    '--video', '-m', 'minimax-h3-balanced', '--ref', SCREENSHOT_FIXTURE,
    'The clerk lifts a record sleeve and speaks.'
  ]);
  assert.equal(i2v.exitCode, 0);
  assert.equal(i2v.state.lastVideoProject.modelId, 'minimax-h3-fl2va-fp8_i2v_balanced');

  const flf2v = runCli([
    '--video', '-m', 'minimax-h3-balanced', '--ref', SCREENSHOT_FIXTURE,
    '--ref-end', SCREENSHOT_FIXTURE, 'Move continuously between the anchors.'
  ]);
  assert.equal(flf2v.exitCode, 0);
  assert.equal(flf2v.state.lastVideoProject.modelId, 'minimax-h3-fl2va-fp8_flf2v_balanced');

  const r2v = runCli(
    ['--video', '-m', 'minimax-h3-balanced', '--workflow', 'r2v', '-c', SCREENSHOT_FIXTURE, 'Use <Picture 1>.'],
  );
  assert.equal(r2v.exitCode, 0);
  assert.equal(r2v.state.lastVideoProject.modelId, 'minimax-h3-ref2va-fp8_r2v_balanced');
  assert.equal(r2v.state.lastVideoProject.width, 1344);
  assert.equal(r2v.state.lastVideoProject.height, 768);
});

test('MiniMax H3 Singularity V3 and original Prism (V2) resolve to their own reference-to-video ids with --no-filter', () => {
  const cases = [
    {
      label: 'Singularity V3',
      inputs: ['minimax-h3-r2v-singularity-v3', 'minimax-h3-singularity-v3-int8_r2v', 'MINIMAX-H3-R2V-SINGULARITY-V3', 'MINIMAX-H3-SINGULARITY-V3-INT8_R2V'],
      selector: 'minimax-h3-r2v-singularity-v3',
      modelId: 'minimax-h3-singularity-v3-int8_r2v'
    },
    {
      label: 'Prism (V2)',
      inputs: ['minimax-h3-r2v-prism', 'minimax-h3-prism-int8_r2v', 'MINIMAX-H3-R2V-PRISM', 'MINIMAX-H3-PRISM-INT8_R2V'],
      selector: 'minimax-h3-r2v-prism',
      modelId: 'minimax-h3-prism-int8_r2v'
    }
  ];
  for (const { inputs, selector, modelId } of cases) {
    for (const model of inputs) {
      const { exitCode, state, stderr } = runCli([
        '--video', '-m', model, '--no-filter', '--duration', '5', '-c', SCREENSHOT_FIXTURE,
        'Use <Picture 1> for identity.'
      ], {
        SOGNI_AGENT_FRAMEWORK: 'codex',
        SOGNI_AGENT_SURFACE: 'cli'
      });
      assert.equal(exitCode, 0, `${model}: ${stderr}`);
      const project = state.lastVideoProject;
      assert.equal(project.modelId, modelId, model);
      assert.equal(project.width, 1344, model);
      assert.equal(project.height, 768, model);
      assert.equal(project.frames, 124, model);
      assert.equal(project.fps, 24, model);
      // The worker fixes the 8-step recipe, as for Balanced: the CLI sends no steps or sampler.
      assert.equal(project.steps, undefined, model);
      assert.equal(project.sampler, undefined, model);
      assert.equal(project.disableNSFWFilter, true, model);
      assert.equal(project.attribution?.agentFramework, 'codex', model);
      assert.equal(project.attribution?.agentSurface, 'cli', model);
    }
    const longest = runCli([
      '--video', '-m', selector, '--no-filter', '--duration', '15', '--ref', SCREENSHOT_FIXTURE,
      'Use <Picture 1> for identity.'
    ]);
    assert.equal(longest.exitCode, 0, longest.stderr);
    assert.equal(longest.state.lastVideoProject.modelId, modelId);
    assert.equal(longest.state.lastVideoProject.frames, 362);

    const quote = runCli([
      '--quote', '--json', '--video', '-m', selector, '--no-filter', '--duration', '5',
      '-c', SCREENSHOT_FIXTURE, 'Use <Picture 1> for identity.'
    ], {
      SOGNI_AGENT_TEST_SUBSCRIPTION_JSON: JSON.stringify({ active: true, status: 'active', tier: 'unlimited' })
    });
    assert.equal(quote.exitCode, 0, quote.stderr);
    const quotePayload = JSON.parse(quote.stdout.trim().split('\n').pop());
    assert.equal(quotePayload.model, modelId);
    assert.equal(quotePayload.partnerModel, false);
    assert.equal(quotePayload.planCovered, true);
  }
});

test('MiniMax H3 Singularity V3 and Prism (V2) require --no-filter, from -m and from a configured default', () => {
  const cases = [
    {
      displayName: 'MiniMax H3 Singularity V3',
      selector: 'minimax-h3-r2v-singularity-v3',
      workerId: 'minimax-h3-singularity-v3-int8_r2v'
    },
    {
      displayName: 'MiniMax H3 Prism',
      selector: 'minimax-h3-r2v-prism',
      workerId: 'minimax-h3-prism-int8_r2v'
    }
  ];
  for (const { displayName, selector, workerId } of cases) {
    for (const model of [selector, workerId]) {
      const { exitCode, state, stderr } = runCli(['--video', '-m', model, '-c', SCREENSHOT_FIXTURE, 'Use <Picture 1>.']);
      assert.equal(exitCode, 1, model);
      assert.match(stderr, new RegExp(`${displayName} is an opt-in mature-theme model and requires --no-filter`), model);
      assert.equal(state?.lastVideoProject ?? null, null, model);
    }
    for (const configuredModel of [workerId, selector]) {
      const configured = runCli(['--video', 'A quiet room.'], {
        OPENCLAW_PLUGIN_CONFIG: JSON.stringify({ videoModels: { t2v: configuredModel } })
      });
      assert.equal(configured.exitCode, 1, configuredModel);
      assert.match(configured.stderr, new RegExp(`${displayName} requires explicit --no-filter acknowledgement`), configuredModel);
      assert.match(
        configured.stderr,
        new RegExp(`Retry with --video -m ${selector} --ref <image> --no-filter`),
        configuredModel
      );
      assert.equal(configured.state?.lastVideoProject ?? null, null, configuredModel);
    }
  }
});

test('MiniMax H3 Singularity V3 and Prism (V2) are reference-to-video only: one-stage, no sampler, keyframes allowed', () => {
  for (const { displayName, selector, twoStageSelector, modelId } of [
    {
      displayName: 'MiniMax H3 Singularity V3',
      selector: 'minimax-h3-r2v-singularity-v3',
      twoStageSelector: 'minimax-h3-r2v-singularity-v3-2stage',
      modelId: 'minimax-h3-singularity-v3-int8_r2v'
    },
    {
      displayName: 'MiniMax H3 Prism',
      selector: 'minimax-h3-r2v-prism',
      twoStageSelector: 'minimax-h3-r2v-prism-2stage',
      modelId: 'minimax-h3-prism-int8_r2v'
    }
  ]) {
    const twoK = runCli([
      '--video', '-m', selector, '--no-filter', '--target-resolution', '2K',
      '-c', SCREENSHOT_FIXTURE, 'Use <Picture 1>.'
    ]);
    assert.equal(twoK.exitCode, 1, selector);
    assert.match(twoK.stderr, /--target-resolution 2K is the MiniMax H3 Two-Stage delivered size/);
    assert.match(twoK.stderr, new RegExp(`Use -m ${twoStageSelector} --no-filter for 2K ${displayName}`));
    assert.equal(twoK.state?.lastVideoProject ?? null, null);

    const sampler = runCli([
      '--video', '-m', selector, '--no-filter', '--sampler', 'euler',
      '-c', SCREENSHOT_FIXTURE, 'Use <Picture 1>.'
    ]);
    assert.equal(sampler.exitCode, 1, selector);
    assert.match(sampler.stderr, /--sampler is supported for video only with MiniMax H3 Turbo/);

    const otherWorkflow = runCli([
      '--video', '-m', selector, '--no-filter', '--workflow', 'i2v', '--ref', SCREENSHOT_FIXTURE, 'x'
    ]);
    assert.equal(otherWorkflow.exitCode, 1, selector);
    assert.match(otherWorkflow.stderr, new RegExp(`Workflow "i2v" does not match model "${modelId}"`));

    const noReference = runCli(['--video', '-m', selector, '--no-filter', 'x']);
    assert.equal(noReference.exitCode, 1, selector);
    assert.match(noReference.stderr, /needs at least one visual reference/);

    const keyframed = runCli([
      '--video', '-m', selector, '--no-filter', '--duration', '8', '--ref', SCREENSHOT_FIXTURE,
      '--keyframe', `${SCREENSHOT_FIXTURE}@2.5`, 'Use <Picture 1>; the keyframe is <Picture 2>.'
    ]);
    assert.equal(keyframed.exitCode, 0, keyframed.stderr);
    assert.equal(keyframed.state.lastVideoProject.modelId, modelId);
    assert.equal(keyframed.state.lastVideoProject.keyframes.length, 1);
  }
});

test('no family selector or default resolves to MiniMax H3 Singularity V3 or Prism', () => {
  for (const [args, expected] of [
    [['-m', 'minimax-h3', '--workflow', 'r2v', '-c', SCREENSHOT_FIXTURE], 'minimax-h3-fastvideo-omni-int8_r2v_turbo'],
    [['-m', 'minimax-h3-balanced', '--workflow', 'r2v', '-c', SCREENSHOT_FIXTURE], 'minimax-h3-ref2va-fp8_r2v_balanced'],
    [['-m', 'minimax-h3-r2v-balanced', '-c', SCREENSHOT_FIXTURE], 'minimax-h3-ref2va-fp8_r2v_balanced'],
    [['-m', 'minimax-h3-r2v-balanced', '--no-filter', '-c', SCREENSHOT_FIXTURE], 'minimax-h3-ref2va-fp8_r2v_balanced'],
    [['-m', 'minimax-h3-r2v', '-c', SCREENSHOT_FIXTURE], 'minimax-h3-ref2va-fp8_r2v'],
    [['-m', 'minimax-h3-r2v-balanced-2stage', '--no-filter', '-c', SCREENSHOT_FIXTURE], 'minimax-h3-ref2va-fp8_r2v_balanced_2stage'],
    [['-m', 'minimax-h3-fasth3-turbo-2stage', '--workflow', 'r2v', '--no-filter', '-c', SCREENSHOT_FIXTURE], 'minimax-h3-fastvideo-omni-int8_r2v_turbo_2stage'],
  ]) {
    const { exitCode, state, stderr } = runCli(['--video', ...args, 'Use <Picture 1>.']);
    assert.equal(exitCode, 0, stderr);
    assert.equal(state.lastVideoProject.modelId, expected, args.join(' '));
  }
});

test('MiniMax H3 Singularity V3 and Prism (V2) Two-Stage send their requests on their 2stage ids with --no-filter', () => {
  for (const { oneStageSelector, twoStageSelector, oneStageId, twoStageId, inputs } of [
    {
      oneStageSelector: 'minimax-h3-r2v-singularity-v3',
      twoStageSelector: 'minimax-h3-r2v-singularity-v3-2stage',
      oneStageId: 'minimax-h3-singularity-v3-int8_r2v',
      twoStageId: 'minimax-h3-singularity-v3-int8_r2v_2stage',
      inputs: ['minimax-h3-r2v-singularity-v3-2stage', 'minimax-h3-singularity-v3-int8_r2v_2stage', 'MINIMAX-H3-R2V-SINGULARITY-V3-2STAGE']
    },
    {
      oneStageSelector: 'minimax-h3-r2v-prism',
      twoStageSelector: 'minimax-h3-r2v-prism-2stage',
      oneStageId: 'minimax-h3-prism-int8_r2v',
      twoStageId: 'minimax-h3-prism-int8_r2v_2stage',
      inputs: ['minimax-h3-r2v-prism-2stage', 'minimax-h3-prism-int8_r2v_2stage', 'MINIMAX-H3-R2V-PRISM-2STAGE']
    }
  ]) {
    for (const model of inputs) {
      const { exitCode, state, stderr } = runCli([
        '--video', '-m', model, '--no-filter', '--duration', '5', '--ref', SCREENSHOT_FIXTURE, '-c', SCREENSHOT_FIXTURE,
        '<Picture 1> controls identity. <Picture 2> controls wardrobe.'
      ]);
      assert.equal(exitCode, 0, `${model}: ${stderr}`);
      const project = state.lastVideoProject;
      assert.equal(project.modelId, twoStageId, model);
      assert.ok(project.referenceImage, model);
      assert.equal(project.contextImages.length, 1, model);
      // Omitted --target-resolution is 2K: the 768p canvas, delivered at twice it.
      assert.deepEqual([project.width, project.height], [1344, 768], model);
      assert.equal(project.frames, 124, model);
      assert.equal(project.fps, 24, model);
      // The 8-step recipe is fixed in the worker: no steps, guidance or sampler sent.
      assert.equal(project.steps, undefined, model);
      assert.equal(project.guidance, undefined, model);
      assert.equal(project.sampler, undefined, model);
      assert.equal(project.disableNSFWFilter, true, model);
      assert.equal('outputScale' in project, false, model);
      assert.match(stderr, /Generating video \(r2v\)/, model);
      assert.match(stderr, /MiniMax H3 Ref2VA Two-Stage: delivered at 2688x1536 \(twice the 1344x768 canvas\)/, model);
    }

    // The same request as one-stage: only the id differs (the prompt-hash
    // seed and per-run attribution vary with it).
    const oneStage = runCli(['--video', '-m', oneStageSelector, '--no-filter', '-c', SCREENSHOT_FIXTURE, 'Use <Picture 1>.']);
    const twoStage = runCli(['--video', '-m', twoStageSelector, '--no-filter', '-c', SCREENSHOT_FIXTURE, 'Use <Picture 1>.']);
    assert.equal(oneStage.exitCode, 0, oneStage.stderr);
    assert.equal(twoStage.exitCode, 0, twoStage.stderr);
    const { modelId: actualOneStageId, attribution: _a, seed: _c, ...oneStageRest } = oneStage.state.lastVideoProject;
    const { modelId: actualTwoStageId, attribution: _b, seed: _d, ...twoStageRest } = twoStage.state.lastVideoProject;
    assert.equal(actualOneStageId, oneStageId);
    assert.equal(actualTwoStageId, twoStageId);
    assert.deepEqual(twoStageRest, oneStageRest);
    assert.doesNotMatch(oneStage.stderr, /Two-Stage/);
  }
});

test('MiniMax H3 Singularity V3 and Prism (V2) Two-Stage require --no-filter, from -m and from a configured default', () => {
  for (const { displayName, selector, workerId } of [
    {
      displayName: 'MiniMax H3 Singularity V3',
      selector: 'minimax-h3-r2v-singularity-v3-2stage',
      workerId: 'minimax-h3-singularity-v3-int8_r2v_2stage'
    },
    {
      displayName: 'MiniMax H3 Prism',
      selector: 'minimax-h3-r2v-prism-2stage',
      workerId: 'minimax-h3-prism-int8_r2v_2stage'
    }
  ]) {
    for (const model of [selector, workerId]) {
      const { exitCode, state, stderr } = runCli(['--video', '-m', model, '-c', SCREENSHOT_FIXTURE, 'Use <Picture 1>.']);
      assert.equal(exitCode, 1, model);
      assert.match(stderr, new RegExp(`${displayName} is an opt-in mature-theme model and requires --no-filter`), model);
      assert.equal(state?.lastVideoProject ?? null, null, model);
    }
    // A configured default is not resolved by the CLI's selector table, so both
    // spellings must trip the guard.
    for (const configuredModel of [workerId, selector]) {
      const configured = runCli(['--video', 'A quiet room.'], {
        OPENCLAW_PLUGIN_CONFIG: JSON.stringify({ videoModels: { t2v: configuredModel } })
      });
      assert.equal(configured.exitCode, 1, configuredModel);
      assert.match(configured.stderr, new RegExp(`${displayName} requires explicit --no-filter acknowledgement`), configuredModel);
      assert.match(
        configured.stderr,
        new RegExp(`Retry with --video -m ${selector} --ref <image> --no-filter`),
        configuredModel
      );
      assert.equal(configured.state?.lastVideoProject ?? null, null, configuredModel);
    }
  }
});

test('--target-resolution picks the Singularity V3 and Prism (V2) Two-Stage delivered classes, and estimates quote their 2stage ids', () => {
  for (const { selector, workerId } of [
    { selector: 'minimax-h3-r2v-singularity-v3-2stage', workerId: 'minimax-h3-singularity-v3-int8_r2v_2stage' },
    { selector: 'minimax-h3-r2v-prism-2stage', workerId: 'minimax-h3-prism-int8_r2v_2stage' }
  ]) {
    for (const [value, canvas, delivered] of [
      ['720', [672, 384], [1344, 768]],
      ['1080', [960, 544], [1920, 1088]],
      ['2K', [1344, 768], [2688, 1536]],
      ['1440', [1344, 768], [2688, 1536]]
    ]) {
      const render = runCli([
        '--json', '--video', '-m', selector, '--no-filter', '--target-resolution', value,
        '-c', SCREENSHOT_FIXTURE, 'Use <Picture 1>.'
      ]);
      assert.equal(render.exitCode, 0, `${selector} ${value}: ${render.stderr}`);
      const project = render.state.lastVideoProject;
      assert.equal(project.modelId, workerId, `${selector} ${value}`);
      assert.deepEqual([project.width, project.height], canvas, `${selector} ${value}`);
      const output = JSON.parse(render.stdout.trim().split('\n').pop());
      assert.equal(output.workflow, 'r2v', `${selector} ${value}`);
      assert.deepEqual([output.width, output.height], canvas, `${selector} ${value}`);
      assert.deepEqual([output.deliveredWidth, output.deliveredHeight], delivered, `${selector} ${value}`);
    }

    for (const value of ['768', '480']) {
      const { exitCode, state, stderr } = runCli([
        '--video', '-m', selector, '--no-filter', '--target-resolution', value,
        '-c', SCREENSHOT_FIXTURE, 'Use <Picture 1>.'
      ]);
      assert.equal(exitCode, 1, `${selector} ${value}`);
      assert.match(stderr, /targetResolution must be 720, 1080, or 1440/, `${selector} ${value}`);
      assert.equal(state?.lastVideoProject ?? null, null, `${selector} ${value}`);
    }

    // The estimate prices the 2stage id on the canvas it renders, with the live
    // card's steps; the CLI quotes it and never carries a price of its own.
    const estimate = runCli([
      '--json', '--video', '-m', selector, '--no-filter', '--target-resolution', '1080',
      '--duration', '8', '--estimate-video-cost', '--ref', SCREENSHOT_FIXTURE, '-c', SCREENSHOT_FIXTURE, 'Use <Picture 1>.'
    ], {
      SOGNI_AGENT_TEST_MODEL_TIERS_JSON: JSON.stringify({
        data: {
          model: {
            id: workerId,
            parameters: {
              steps: { min: 8, max: 8, default: 8 },
              width: { min: 384, max: 1344, step: 32, default: 1344 },
              height: { min: 384, max: 1344, step: 32, default: 768 },
              defaultSize: '1344x768'
            }
          }
        }
      })
    });
    assert.equal(estimate.exitCode, 0, estimate.stderr);
    const params = estimate.state.lastEstimateVideoCost;
    assert.equal(params.modelId, workerId);
    assert.deepEqual([params.width, params.height], [960, 544]);
    assert.equal(params.steps, 8);
    assert.equal(params.referenceImageCount, 2);
    const report = JSON.parse(estimate.stdout.trim().split('\n').pop());
    assert.equal(report.model, workerId);
    assert.deepEqual([report.deliveredWidth, report.deliveredHeight], [1920, 1088]);

    const quote = runCli([
      '--quote', '--json', '--video', '-m', selector, '--no-filter', '--target-resolution', '1080',
      '--duration', '8', '--ref', SCREENSHOT_FIXTURE, '-c', SCREENSHOT_FIXTURE, 'Use <Picture 1>.'
    ], {
      SOGNI_AGENT_TEST_SUBSCRIPTION_JSON: JSON.stringify({ active: true, status: 'active', tier: 'unlimited' })
    });
    assert.equal(quote.exitCode, 0, quote.stderr);
    const quotePayload = JSON.parse(quote.stdout.trim().split('\n').pop());
    assert.equal(quotePayload.model, workerId);
    assert.equal(quotePayload.partnerModel, false);
    assert.equal(quotePayload.planCovered, true);
  }
});

test('MiniMax H3 Singularity V3 and Prism (V2) Two-Stage keep every R2V rule: r2v only, no sampler, keyframes allowed', () => {
  for (const { selector, workerId } of [
    { selector: 'minimax-h3-r2v-singularity-v3-2stage', workerId: 'minimax-h3-singularity-v3-int8_r2v_2stage' },
    { selector: 'minimax-h3-r2v-prism-2stage', workerId: 'minimax-h3-prism-int8_r2v_2stage' }
  ]) {
    expectCliError(
      ['--video', '-m', selector, '--no-filter', '--sampler', 'euler', '-c', SCREENSHOT_FIXTURE, 'Use <Picture 1>.'],
      '--sampler is supported for video only with MiniMax H3 Turbo.'
    );
    expectCliError(
      ['--video', '-m', selector, '--no-filter', '--workflow', 'i2v', '--ref', SCREENSHOT_FIXTURE, 'x'],
      `Workflow "i2v" does not match model "${workerId}"`
    );
    expectCliError(
      ['--video', '-m', selector, '--no-filter', '--ref-audio', 'voice.m4a', 'Use <Audio 1> for the voice.'],
      'needs at least one visual reference'
    );

    const keyframed = runCli([
      '--video', '-m', selector, '--no-filter', '--target-resolution', '1080', '--duration', '8',
      '--ref', SCREENSHOT_FIXTURE, '--keyframe', `${SCREENSHOT_FIXTURE}@2.5`,
      'Use <Picture 1>; the keyframe is <Picture 2>.'
    ]);
    assert.equal(keyframed.exitCode, 0, keyframed.stderr);
    const project = keyframed.state.lastVideoProject;
    assert.equal(project.modelId, workerId);
    assert.deepEqual([project.width, project.height], [960, 544]);
    assert.equal(project.keyframes.length, 1);
    assert.match(keyframed.stderr, /delivered at 1920x1088 \(twice the 960x544 canvas\)/);
  }
});

test('MiniMax H3 Turbo backend tiers reject off-grid explicit frame counts', () => {
  expectCliError(
    [
      '--video',
      '-m', 'minimax-h3-fl2va-fp8_t2v_turbo',
      '--frames', '125',
      'A short clip.'
    ],
    'MiniMax H3 frames must be 124 + n×17'
  );
});

test('MiniMax H3 Balanced backend tiers reject off-grid frames and sampling overrides', () => {
  expectCliError(
    [
      '--video',
      '-m', 'minimax-h3-fl2va-fp8_t2v_balanced',
      '--frames', '125',
      'A short clip.'
    ],
    'MiniMax H3 frames must be 124 + n×17'
  );
  expectCliError(
    ['--video', '-m', 'minimax-h3-balanced', '--sampler', 'euler', 'A record store conversation.'],
    '--sampler is supported for video only with MiniMax H3 Turbo'
  );
  expectCliError(
    ['--video', '-m', 'minimax-h3-balanced', '--steps', '8', 'A record store conversation.'],
    'MiniMax H3 uses fixed sampling settings; omit --steps and --guidance'
  );
});

test('--quote prices a 15 second MiniMax H3 clip at its 362-frame maximum', () => {
  const { exitCode, stdout, state, stderr } = runCli([
    '--quote', '--json', '--video', '-m', 'minimax-h3-fastvideo-int8_t2v_turbo', '--duration', '15',
    'A timed dialogue scene.'
  ]);
  assert.equal(exitCode, 0, stderr);
  const quote = JSON.parse(stdout.trim());
  assert.equal(quote.media, 'video');
  assert.equal(quote.settings.frames, 362);
  assert.equal(quote.settings.duration, 362 / 24);
  assert.equal(state.lastEstimateVideoCost.frames, 362);
  assert.equal(state.lastEstimateVideoCost.fps, 24);
  assert.equal(state.lastVideoProject, null);
});

test('MiniMax H3 bare alias selects the first/last-frame workflow when both references exist', () => {
  const { exitCode, state } = runCli([
    '--video',
    '-m', 'minimax-h3',
    '--ref', SCREENSHOT_FIXTURE,
    '--ref-end', SCREENSHOT_FIXTURE,
    'The opening frame moves continuously into the final composition.'
  ]);
  assert.equal(exitCode, 0);
  assert.equal(state.lastVideoProject.modelId, 'minimax-h3-fl2va-fp8_flf2v');
  assert.ok(state.lastVideoProject.referenceImage);
  assert.ok(state.lastVideoProject.referenceImageEnd);
  assert.equal(state.lastVideoProject.loras, undefined);
});

test('MiniMax H3 rejects off-grid explicit frame counts', () => {
  expectCliError(
    ['--video', '-m', 'minimax-h3', '--frames', '125', 'A short clip.'],
    'MiniMax H3 frames must be 124 + n×17'
  );
});

test('MiniMax H3 i2v alias uses one first-frame image', () => {
  const { exitCode, state } = runCli([
    '--video',
    '-m', 'minimax-h3-i2v',
    '--ref', SCREENSHOT_FIXTURE,
    '--duration', '8',
    'Use the first frame for identity while she turns toward the window. Audio: rain and distant traffic. No music.'
  ]);
  assert.equal(exitCode, 0);
  assert.equal(state.lastVideoProject.modelId, 'minimax-h3-fl2va-fp8_i2v');
  assert.ok(state.lastVideoProject.referenceImage);
  assert.equal(state.lastVideoProject.referenceImageEnd, undefined);
  assert.equal(state.lastVideoProject.frames, 192);
});

test('MiniMax H3 i2v selectors support last-frame-only L2VA without inventing a model id', () => {
  for (const [model, expected] of [
    ['minimax-h3-i2v', 'minimax-h3-fl2va-fp8_i2v'],
    ['minimax-h3-i2v-turbo', 'minimax-h3-fl2va-fp8_i2v_turbo'],
  ]) {
    const { exitCode, state } = runCli([
      '--video',
      '-m', model,
      '--ref-end', SCREENSHOT_FIXTURE,
      'The continuous action converges precisely on the supplied final frame.'
    ]);
    assert.equal(exitCode, 0, model);
    assert.equal(state.lastVideoProject.modelId, expected);
    assert.equal(state.lastVideoProject.referenceImage, undefined);
    assert.ok(state.lastVideoProject.referenceImageEnd);
  }
});

test('bare MiniMax H3 aliases route end-only input to the I2V worker for L2VA', () => {
  for (const [model, expected] of [
    ['minimax-h3', 'minimax-h3-fl2va-fp8_i2v'],
    ['minimax-h3-turbo', 'minimax-h3-fl2va-fp8_i2v_turbo'],
  ]) {
    const { exitCode, state } = runCli([
      '--video',
      '-m', model,
      '--ref-end', SCREENSHOT_FIXTURE,
      'Resolve the scene into the supplied final frame.'
    ]);
    assert.equal(exitCode, 0, model);
    assert.equal(state.lastVideoProject.modelId, expected);
    assert.equal(state.lastVideoProject.referenceImage, undefined);
    assert.ok(state.lastVideoProject.referenceImageEnd);
  }
});

test('MiniMax H3 pre-resizes the 1472x1024 regression reference within its grid and pixel budget', async () => {
  const { default: sharp } = await import('sharp');
  const tmp = mkdtempSync(join(tmpdir(), 'sogni-agent-h3-resize-'));
  const refPath = join(tmp, 'ref-1472x1024.png');
  await sharp({
    create: { width: 1472, height: 1024, channels: 3, background: { r: 16, g: 32, b: 48 } }
  }).png().toFile(refPath);

  const assertValidProject = ({ exitCode, state, stderr }, label) => {
    assert.equal(exitCode, 0, label);
    const project = state?.lastVideoProject;
    assert.ok(project, `${label}: createVideoProject was called`);
    assert.equal(project.width % 32, 0, `${label}: width grid`);
    assert.equal(project.height % 32, 0, `${label}: height grid`);
    assert.ok(project.width <= 1344 && project.height <= 1344, `${label}: per-axis limit`);
    assert.ok(project.width * project.height <= 1_032_192, `${label}: pixel budget`);
    assert.equal(project.width, 1216, `${label}: fitted width`);
    assert.equal(project.height, 832, `${label}: fitted height`);
    assert.match(stderr, /Pre-resized reference image from 1472x1024/);
  };

  const local = runCli([
    '--video',
    '-m', 'minimax-h3-i2v',
    '--ref', refPath,
    '--width', '1344',
    '--height', '768',
    '--duration', '8',
    'A detailed dialogue-ready scene with synchronized sound.'
  ]);
  assertValidProject(local, 'local reference');

  const remote = runCli([
    '--video',
    '-m', 'minimax-h3-i2v',
    '--ref', 'https://example.com/sogni-agent-test-reference.png',
    '--width', '1344',
    '--height', '768',
    '--duration', '8',
    'A detailed dialogue-ready scene with synchronized sound.'
  ], {
    SOGNI_AGENT_TEST_MEDIA_FIXTURE_PATH: refPath
  });
  assertValidProject(remote, 'HTTPS reference');
  assert.equal(remote.state.lastVideoProject.width, local.state.lastVideoProject.width);
  assert.equal(remote.state.lastVideoProject.height, local.state.lastVideoProject.height);
});

test('MiniMax H3 r2v uploads ordered image, video, and audio reference arrays', () => {
  const tempDir = mkdtempSync(join(tmpdir(), 'sogni-agent-h3-r2v-'));
  const video1 = join(tempDir, 'motion-1.mp4');
  const video2 = join(tempDir, 'motion-2.mp4');
  const audio1 = join(tempDir, 'voice-1.m4a');
  const audio2 = join(tempDir, 'voice-2.m4a');
  const fakeFfprobe = join(tempDir, 'fake-ffprobe.mjs');
  writeFileSync(video1, Buffer.from('reference video one'));
  writeFileSync(video2, Buffer.from('reference video two'));
  writeFileSync(audio1, Buffer.from('reference audio one'));
  writeFileSync(audio2, Buffer.from('reference audio two'));
  writeFileSync(fakeFfprobe, `#!/usr/bin/env node
console.log(JSON.stringify({ streams: [{ avg_frame_rate: '24/1', r_frame_rate: '24/1' }], format: { format_name: 'mov,mp4,m4a,3gp,3g2,mj2', duration: '8' } }));
`);
  chmodSync(fakeFfprobe, 0o755);

  const { exitCode, state } = runCli(
    [
      '--video',
      '-m', 'minimax-h3-r2v',
      '--ref', SCREENSHOT_FIXTURE,
      '-c', SCREENSHOT_FIXTURE,
      '--ref-video', video1,
      '--ref-video', video2,
      '--ref-audio', audio1,
      '--ref-audio', audio2,
      '--no-generate-audio',
      '--duration', '10',
      '<Picture 1> controls identity. <Picture 2> controls wardrobe. <Video 1> controls motion. <Video 2> controls camera timing. <Audio 1> controls voice. <Audio 2> controls rhythm.'
    ],
    { FFPROBE_PATH: fakeFfprobe },
  );
  assert.equal(exitCode, 0);
  assert.equal(state.lastVideoProject.modelId, 'minimax-h3-ref2va-fp8_r2v');
  assert.ok(state.lastVideoProject.referenceImage);
  assert.equal(state.lastVideoProject.contextImages.length, 1);
  assert.ok(state.lastVideoProject.referenceVideo);
  assert.equal(state.lastVideoProject.referenceVideos.length, 1);
  assert.deepEqual(state.lastVideoProject.referenceVideoDurations, [8, 8]);
  assert.ok(state.lastVideoProject.referenceAudio);
  assert.equal(state.lastVideoProject.referenceAudios.length, 1);
  assert.equal(state.lastVideoProject.generateAudio, false);
  assert.equal(state.lastVideoProject.frames, 243);
  assert.equal(state.lastVideoProject.autoResizeVideoAssets, false);
});

test('MiniMax H3 r2v pretrims local reference-audio windows before upload', () => {
  const tempDir = mkdtempSync(join(tmpdir(), 'sogni-agent-h3-audio-window-'));
  const audio = join(tempDir, 'voice.m4a');
  const fakeFfmpeg = join(tempDir, 'fake-ffmpeg.mjs');
  const fakeFfprobe = join(tempDir, 'fake-ffprobe.mjs');
  writeFileSync(audio, Buffer.from('full prepared reference audio'));
  writeFileSync(fakeFfprobe, `#!/usr/bin/env node
console.log(JSON.stringify({ format: { format_name: 'mov,mp4,m4a,3gp,3g2,mj2', duration: '30' } }));
`);
  chmodSync(fakeFfprobe, 0o755);
  writeFileSync(fakeFfmpeg, `#!/usr/bin/env node
import { writeFileSync } from 'node:fs';
const args = process.argv.slice(2);
if (args.includes('-version')) {
  console.log('ffmpeg version test');
  process.exit(0);
}
const startIndex = args.indexOf('-ss');
const durationIndex = args.indexOf('-t');
writeFileSync(args.at(-1), Buffer.from(JSON.stringify({
  start: startIndex >= 0 ? args[startIndex + 1] : null,
  duration: durationIndex >= 0 ? args[durationIndex + 1] : null,
})));
`);
  chmodSync(fakeFfmpeg, 0o755);

  const { exitCode, state } = runCli(
    [
      '--video',
      '-m', 'minimax-h3-r2v',
      '--ref', SCREENSHOT_FIXTURE,
      '--ref-audio', audio,
      '--audio-start', '15.28',
      '--audio-duration', '4.96',
      '--frames', '124',
      '<Picture 1> controls identity. <Audio 1> controls the exact vocal performance.',
    ],
    { FFMPEG_PATH: fakeFfmpeg, FFPROBE_PATH: fakeFfprobe },
  );

  assert.equal(exitCode, 0);
  assert.equal(state.lastVideoProject.modelId, 'minimax-h3-ref2va-fp8_r2v');
  assert.equal(state.lastVideoProject.audioStart, undefined);
  assert.equal(state.lastVideoProject.audioDuration, undefined);
  assert.deepEqual(
    JSON.parse(Buffer.from(state.lastVideoProject.referenceAudio.data).toString('utf8')),
    { start: '15.28', duration: '4.96' },
  );
});

test('non-H3 video workflows keep worker-side audio window fields', () => {
  const tempDir = mkdtempSync(join(tmpdir(), 'sogni-agent-non-h3-audio-window-'));
  const audio = join(tempDir, 'voice.m4a');
  writeFileSync(audio, Buffer.from('reference audio'));

  const { exitCode, state } = runCli([
    '--video',
    '-m', 'ltx25-ia2v',
    '--ref', SCREENSHOT_FIXTURE,
    '--ref-audio', audio,
    '--audio-start', '2',
    '--audio-duration', '3',
    'A synchronized image-and-audio performance.',
  ]);

  assert.equal(exitCode, 0);
  assert.equal(state.lastVideoProject.modelId, 'ltx25-22b-int8_ia2v_distilled');
  assert.equal(state.lastVideoProject.audioStart, 2);
  assert.equal(state.lastVideoProject.audioDuration, 3);
});

test('MiniMax H3 r2v accepts video-only visual input, rejects audio-only input, and is never inferred', () => {
  const tempDir = mkdtempSync(join(tmpdir(), 'sogni-agent-h3-video-only-r2v-'));
  const video = join(tempDir, 'motion.mp4');
  const fakeFfprobe = join(tempDir, 'fake-ffprobe.mjs');
  writeFileSync(video, Buffer.from('reference video'));
  writeFileSync(fakeFfprobe, `#!/usr/bin/env node
console.log(JSON.stringify({ streams: [{ avg_frame_rate: '24/1', r_frame_rate: '24/1' }], format: { format_name: 'mov,mp4,m4a,3gp,3g2,mj2', duration: '8' } }));
`);
  chmodSync(fakeFfprobe, 0o755);

  const videoOnly = runCli(
    [
      '--video', '-m', 'minimax-h3-r2v', '--ref-video', video,
      'Use <Video 1> as the complete motion and composition reference.'
    ],
    { FFPROBE_PATH: fakeFfprobe },
  );
  assert.equal(videoOnly.exitCode, 0);
  assert.equal(videoOnly.state.lastVideoProject.modelId, 'minimax-h3-ref2va-fp8_r2v');
  assert.equal(videoOnly.state.lastVideoProject.referenceImage, undefined);
  assert.ok(videoOnly.state.lastVideoProject.referenceVideo);
  assert.deepEqual(videoOnly.state.lastVideoProject.referenceVideoDurations, [8]);

  expectCliError(
    ['--video', '-m', 'minimax-h3-r2v', '--ref-audio', 'voice.m4a', 'Use <Audio 1> for the voice.'],
    'needs at least one visual reference'
  );
  expectCliError(
    ['--video', '-m', 'minimax-h3', '-c', SCREENSHOT_FIXTURE, 'A reference-led scene.'],
    't2v does not accept reference image/audio/video'
  );
});

test('MiniMax H3 r2v rejects a local reference video that is not 24fps', () => {
  const tempDir = mkdtempSync(join(tmpdir(), 'sogni-agent-h3-reference-fps-'));
  const video = join(tempDir, 'motion.mp4');
  const fakeFfprobe = join(tempDir, 'fake-ffprobe.mjs');
  writeFileSync(video, Buffer.from('reference video'));
  writeFileSync(fakeFfprobe, `#!/usr/bin/env node
console.log(JSON.stringify({ streams: [{ avg_frame_rate: '30/1', r_frame_rate: '30/1' }], format: { format_name: 'mov,mp4,m4a,3gp,3g2,mj2' } }));
`);
  chmodSync(fakeFfprobe, 0o755);

  const result = runCli(
    [
      '--video', '-m', 'minimax-h3-r2v', '--ref-video', video,
      'Use <Video 1> as the complete motion and composition reference.',
    ],
    { FFPROBE_PATH: fakeFfprobe },
  );
  assert.equal(result.exitCode, 1);
  assert.match(result.stderr, /must be exactly 24fps.*30\.000fps/is);
  assert.equal(result.state?.lastVideoProject, undefined);
});

test('MiniMax H3 r2v rejects a local reference video whose frame rate cannot be verified', () => {
  const tempDir = mkdtempSync(join(tmpdir(), 'sogni-agent-h3-reference-unreadable-fps-'));
  const video = join(tempDir, 'motion.mp4');
  const fakeFfprobe = join(tempDir, 'fake-ffprobe.mjs');
  writeFileSync(video, Buffer.from('unreadable reference video'));
  writeFileSync(fakeFfprobe, '#!/usr/bin/env node\n');
  chmodSync(fakeFfprobe, 0o755);

  const result = runCli(
    [
      '--video', '-m', 'minimax-h3-r2v', '--ref-video', video,
      'Use <Video 1> as the complete motion and composition reference.',
    ],
    { FFPROBE_PATH: fakeFfprobe },
  );
  assert.equal(result.exitCode, 1);
  assert.match(result.stderr, /could not verify.*frame rate.*install ffprobe/is);
  assert.equal(result.state?.lastVideoProject, undefined);
});

test('MiniMax H3 r2v enforces per-kind and total reference caps', () => {
  expectCliError(
    [
      '--video', '-m', 'minimax-h3-r2v',
      ...Array.from({ length: 10 }, () => ['-c', SCREENSHOT_FIXTURE]).flat(),
      'Assign every picture one role.'
    ],
    'at most 9 reference images'
  );
  expectCliError(
    [
      '--video', '-m', 'minimax-h3-r2v',
      ...Array.from({ length: 9 }, () => ['-c', SCREENSHOT_FIXTURE]).flat(),
      '--ref-video', 'one.mp4', '--ref-video', 'two.mp4', '--ref-video', 'three.mp4',
      '--ref-audio', 'one.m4a',
      'Assign every reference one role.'
    ],
    'at most 12 reference files in total'
  );
});

test('MiniMax H3 rejects sampling overrides and two endpoints on the single-endpoint i2v selector', () => {
  expectCliError(
    ['--video', '-m', 'minimax-h3', '--steps', '20', 'A short clip.'],
    'omit --steps and --guidance'
  );
  expectCliError(
    [
      '--video', '-m', 'minimax-h3-i2v', '--ref', SCREENSHOT_FIXTURE,
      '--ref-end', SCREENSHOT_FIXTURE, 'Move between frames.'
    ],
    'use -m minimax-h3-flf2v'
  );
});

test('target resolution scales video short side while preserving aspect', () => {
  const { exitCode, state } = runCli([
    '--video',
    '--target-resolution', '768',
    'wide cinematic landscape'
  ]);
  assert.equal(exitCode, 0);
  assert.ok(state?.lastVideoProject, 'createVideoProject was called');
  assert.equal(state.lastVideoProject.modelId, 'ltx25-22b-int8_t2v_distilled');
  assert.equal(state.lastVideoProject.width, 1344);
  assert.equal(state.lastVideoProject.height, 768);
});

test('video preflight infers natural-language duration and bare resolution tier', () => {
  const { exitCode, state } = runCli([
    '--video',
    'make a 12 second 720p video of ocean waves'
  ]);
  assert.equal(exitCode, 0);
  assert.ok(state?.lastVideoProject, 'createVideoProject was called');
  assert.equal(state.lastVideoProject.duration, 12);
  assert.equal(state.lastVideoProject.width, 1216);
  assert.equal(state.lastVideoProject.height, 704);
});

test('video preflight infers orientation-qualified resolution pixels', () => {
  const { exitCode, state } = runCli([
    '--video',
    'make a 12 second 720p portrait video of ocean waves'
  ]);
  assert.equal(exitCode, 0);
  assert.ok(state?.lastVideoProject, 'createVideoProject was called');
  assert.equal(state.lastVideoProject.duration, 12);
  assert.equal(state.lastVideoProject.width, 704);
  assert.equal(state.lastVideoProject.height, 1280);
});

test('video preflight applies explicit aspect ratios after model defaults', () => {
  const { exitCode, state } = runCli([
    '--video',
    'make a 9:16 portrait video of ocean waves'
  ]);
  assert.equal(exitCode, 0);
  assert.ok(state?.lastVideoProject, 'createVideoProject was called');
  assert.equal(state.lastVideoProject.width, 1088);
  assert.equal(state.lastVideoProject.height, 1920);
});

test('literal video prompt bypasses prompt guardrail rewriting', () => {
  const { exitCode, state } = runCli([
    '--video',
    "Use this prompt exactly: HOST: 'Hello there'"
  ]);
  assert.equal(exitCode, 0);
  assert.ok(state?.lastVideoProject, 'createVideoProject was called');
  assert.equal(state.lastVideoProject.positivePrompt, "HOST: 'Hello there'");
});

test('seedance alias selects Seedance T2V without step overrides', () => {
  const { exitCode, state } = runCli([
    '--video',
    '-m', 'seedance2',
    'cinematic product reveal with ambient audio'
  ]);
  assert.equal(exitCode, 0);
  assert.ok(state?.lastVideoProject, 'createVideoProject was called');
  assert.equal(state.lastVideoProject.modelId, 'seedance-2-0');
  assert.equal(state.lastVideoProject.fps, 24);
  assert.equal(Object.hasOwn(state.lastVideoProject, 'steps'), false);
});

test('seedance forces Spark token type even when SOGNI is requested', () => {
  const { exitCode, state } = runCli([
    '--video',
    '--token-type', 'sogni',
    '-m', 'seedance2',
    'cinematic product reveal with ambient audio'
  ]);
  assert.equal(exitCode, 0);
  assert.ok(state?.lastVideoProject, 'createVideoProject was called');
  assert.equal(state.lastVideoProject.modelId, 'seedance-2-0');
  assert.equal(state.lastVideoProject.tokenType, 'spark');
});

test('seedance v2v alias does not require or send ControlNet', () => {
  const { exitCode, state } = runCli([
    '--video',
    '--workflow', 'v2v',
    '-m', 'seedance2',
    '--ref-video', 'https://example.com/source.mp4',
    'make the clip more cinematic'
  ]);
  assert.equal(exitCode, 0);
  assert.ok(state?.lastVideoProject, 'createVideoProject was called');
  assert.equal(state.lastVideoProject.modelId, 'seedance-2-0');
  assert.deepEqual(state.lastVideoProject.referenceVideoUrls, ['https://example.com/source.mp4']);
  assert.equal(state.lastVideoProject.controlNet, undefined);
});

test('seedance 2.5 v2v defaults to the explicit edit task and keeps typed video input', () => {
  const { exitCode, state } = runCli([
    '--video',
    '--workflow', 'v2v',
    '-m', 'seedance2-5-v2v',
    '--ref-video', 'https://example.com/source.mp4',
    '--duration', '5',
    'Replace the blue jacket with a red jacket.'
  ]);
  assert.equal(exitCode, 0);
  assert.equal(state.lastVideoProject.modelId, 'seedance-2-5');
  assert.equal(state.lastVideoProject.seedanceTaskType, 'edit');
  assert.deepEqual(state.lastVideoProject.referenceVideoUrls, ['https://example.com/source.mp4']);
  assert.equal(state.lastVideoProject.referenceVideo, undefined);
});

test('seedance --no-generate-audio turns native audio off; without the flag nothing is sent', () => {
  const args = ['--video', '--workflow', 'v2v', '-m', 'seedance2-5-v2v', '--ref-video', 'https://example.com/source.mp4', '--duration', '5'];
  const off = runCli([...args, '--no-generate-audio', 'Replace the blue jacket with a red jacket.']);
  assert.equal(off.exitCode, 0);
  assert.equal(off.state.lastVideoProject.generateAudio, false);
  const on = runCli([...args, '--generate-audio', 'Replace the blue jacket with a red jacket.']);
  assert.equal(on.exitCode, 0);
  assert.equal(on.state.lastVideoProject.generateAudio, true);
  const unset = runCli([...args, 'Replace the blue jacket with a red jacket.']);
  assert.equal(unset.exitCode, 0);
  assert.equal('generateAudio' in unset.state.lastVideoProject, false);
});

test('seedance 2.5 accepts an explicit extension task contract', () => {
  const { exitCode, state } = runCli([
    '--video',
    '--workflow', 'v2v',
    '-m', 'seedance2-5-v2v',
    '--seedance-task-type', 'extend',
    '--ref-video', 'https://example.com/source.mp4',
    '--duration', '8',
    'Continue @Video1 after its final frame.'
  ]);
  assert.equal(exitCode, 0);
  assert.equal(state.lastVideoProject.seedanceTaskType, 'extend');
  assert.equal(state.lastVideoProject.duration, 8);
});

test('seedance 2.6 edit submits portrait canvas dimensions matching local @Video1', async () => {
  const tempDir = mkdtempSync(join(tmpdir(), 'sogni-agent-seedance26-edit-portrait-'));
  const videoPath = join(tempDir, 'portrait.mp4');
  const fakeFfprobe = join(tempDir, 'fake-ffprobe.mjs');
  writeFileSync(videoPath, Buffer.from('fake mp4 bytes'));
  writeFileSync(
    fakeFfprobe,
    `#!/usr/bin/env node\nconsole.log(JSON.stringify({ streams: [{ codec_type: 'video', codec_name: 'h264', width: 1080, height: 1920, sample_aspect_ratio: '1:1', avg_frame_rate: '24/1', r_frame_rate: '24/1', duration: '8' }], format: { format_name: 'mov,mp4,m4a,3gp,3g2,mj2', duration: '8' } }));\n`
  );
  chmodSync(fakeFfprobe, 0o755);

  await withTestApiServer(async (apiBaseUrl) => {
    const { exitCode, state, stderr } = await runCliAsync(
      [
        '--video',
        '-m', 'seedance2-6-uncensored',
        '--seedance-task-type', 'edit',
        '--ref-video', videoPath,
        '--duration', '8',
        '--target-resolution', '1080',
        '--api-base-url', apiBaseUrl,
        'Edit @Video1 to replace the jacket with a red trench coat.'
      ],
      {
        FFPROBE_PATH: fakeFfprobe,
        SOGNI_ALLOW_UNSAFE_API_BASE_URL: '1',
      }
    );
    assert.equal(exitCode, 0, stderr);
    assert.equal(state.lastVideoProject.modelId, 'seedance-2-6-uncensored');
    assert.equal(state.lastVideoProject.seedanceTaskType, 'edit');
    assert.equal(state.lastVideoProject.width, 1080);
    assert.equal(state.lastVideoProject.height, 1920);
  });
});

test('seedance 2.5 first-frame generation keeps its frame anchor without an omni task type', () => {
  const { exitCode, state } = runCli([
    '--video',
    '-m', 'seedance2-5',
    '--ref', SCREENSHOT_FIXTURE,
    'The presenter turns to camera and speaks.'
  ]);
  assert.equal(exitCode, 0);
  assert.equal(state.lastVideoProject.seedanceTaskType, undefined);
  assert.ok(state.lastVideoProject.referenceImage);
});

test('seedance 2.5 --seedance-draft renders a 480p draft and reports its job id and expiry', () => {
  const { exitCode, state, stdout, stderr } = runCli([
    '--video', '-m', 'seedance2-5', '--seedance-draft', '--json',
    'A lighthouse keeper climbs a spiral stair as a storm rolls in.'
  ], {
    SOGNI_AGENT_TEST_JOB_LABELS_JSON: JSON.stringify({
      id: 'job-draft-1',
      seedanceDraft: true,
      seedanceDraftExpiresAt: '2026-11-04T12:00:00.000Z'
    })
  });
  assert.equal(exitCode, 0, stderr);
  assert.equal(state.lastVideoProject.seedanceDraft, true);
  assert.equal(state.lastVideoProject.seedanceDraftJobId, undefined);
  assert.equal(Math.min(state.lastVideoProject.width, state.lastVideoProject.height), 480);
  const output = JSON.parse(stdout.trim().split('\n').pop());
  assert.deepEqual(
    {
      jobId: output.results[0].jobId,
      seedanceDraft: output.results[0].seedanceDraft,
      seedanceDraftExpiresAt: output.results[0].seedanceDraftExpiresAt
    },
    { jobId: 'job-draft-1', seedanceDraft: true, seedanceDraftExpiresAt: '2026-11-04T12:00:00.000Z' }
  );
});

test('seedance 2.5 drafts refuse a size other than 480p', () => {
  const { exitCode, stderr } = runCli([
    '--video', '-m', 'seedance2-5', '--seedance-draft', '--target-resolution', '720', 'A storm rolls in.'
  ]);
  assert.notEqual(exitCode, 0);
  assert.match(stderr, /drafts render at 480p only, not 720p/);
});

// Seedance 2.5's live catalog card: an 8 px step, which rounded the 853x480 draft
// canvas down to 848x480 before the wrapper fitted a 16:9 frame inside it (848x477).
const SEEDANCE_25_LIVE_TIERS_JSON = JSON.stringify(Object.fromEntries(
  ['seedance-2-5', 'seedance-2-5-uncensored'].map((id) => [id, {
    width: { min: 480, max: 4398, default: 1280, step: 8 },
    height: { min: 432, max: 3840, default: 720, step: 8 }
  }])
));

async function seedanceFrameRun(frames, extraArgs = [], { draft = true } = {}) {
  const require = createRequire(import.meta.url);
  const sharp = require('sharp');
  const dir = mkdtempSync(join(tmpdir(), 'sogni-agent-seedance-frames-'));
  const paths = [];
  for (const [index, [width, height]] of frames.entries()) {
    const path = join(dir, `frame-${index}.png`);
    await sharp({ create: { width, height, channels: 3, background: { r: 200, g: 60 * index, b: 40 } } }).png().toFile(path);
    paths.push(path);
  }
  const run = await runCliAsync([
    '--video', '-m', 'seedance2-5', ...(draft ? ['--seedance-draft'] : []), '--duration', '4',
    '--ref', paths[0], ...(paths[1] ? ['--ref-end', paths[1]] : []), ...extraArgs,
    'The two nurses hold their poses as the camera slowly pushes in.'
  ], { SOGNI_AGENT_TEST_MODEL_TIERS_JSON: SEEDANCE_25_LIVE_TIERS_JSON });
  const project = run.state?.lastVideoProject;
  const size = async (serialized) => {
    if (serialized?.type !== 'Buffer') return null;
    const { width, height } = await sharp(Buffer.from(serialized.data)).metadata();
    return `${width}x${height}`;
  };
  return { ...run, project, first: await size(project?.referenceImage), last: await size(project?.referenceImageEnd) };
}

// The canvas the pinned wrapper and SDK request builder send for a recorded CLI
// project. The SDK throws for a video side below 480, as it did for 848x477.
async function seedanceCanvasThroughPinnedSdk(project) {
  const require = createRequire(import.meta.url);
  const { SogniClientWrapper } = require('@sogni-ai/sogni-intelligence-client');
  const createJobRequestMessage = require(
    '../node_modules/@sogni-ai/sogni-client/dist/Projects/createJobRequestMessage.js'
  ).default;
  const toBuffer = (value) => (value?.type === 'Buffer' ? Buffer.from(value.data) : value);
  const prepared = await new SogniClientWrapper({ apiKey: 'test-api-key', autoConnect: false }).prepareProjectConfig({
    ...project,
    type: 'video',
    referenceImage: toBuffer(project.referenceImage),
    referenceImageEnd: toBuffer(project.referenceImageEnd)
  });
  const message = createJobRequestMessage('00000000-0000-4000-8000-000000000001', prepared, {
    type: 'video',
    width: { min: 480, max: 4398, step: 8, default: 1280 },
    height: { min: 432, max: 3840, step: 8, default: 720 },
    sampler: { allowed: [], default: null },
    scheduler: { allowed: [], default: null }
  });
  return `${message.keyFrames[0].width}x${message.keyFrames[0].height}`;
}

test('seedance 2.5 drafts with 16:9 first/last frames render at 854x480 and send the frames at full size', async () => {
  const run = await seedanceFrameRun([[2048, 1152], [2048, 1152]]);
  assert.equal(run.exitCode, 0, run.stderr);
  assert.equal(`${run.project.width}x${run.project.height}`, '854x480');
  assert.equal(run.project.seedanceDraft, true);
  assert.equal(run.project.autoResizeVideoAssets, false);
  assert.equal(run.first, '2048x1152');
  assert.equal(run.last, '2048x1152');
  // Before, the wrapper made it 848x477 and the SDK refused it.
  assert.equal(await seedanceCanvasThroughPinnedSdk(run.project), '854x480');
});

test('seedance 2.5 draft frames take the 480p preset for their shape and are sent no larger than 4K', async () => {
  for (const [frames, canvas, first, last] of [
    [[[1152, 2048], [1152, 2048]], '480x854', '1152x2048', '1152x2048'],
    [[[1800, 1000], [1800, 1000]], '854x480', '1800x1000', '1800x1000'],
    [[[1024, 1024]], '640x640', '1024x1024', null],
    [[[4096, 2304], [2048, 2048]], '854x480', '3840x2160', '3840x2160']
  ]) {
    const run = await seedanceFrameRun(frames);
    assert.equal(run.exitCode, 0, run.stderr);
    assert.deepEqual(
      [`${run.project.width}x${run.project.height}`, run.first, run.last],
      [canvas, first, last],
      JSON.stringify(frames)
    );
  }
  // A size asked for in pixels, or an explicit --auto-resize-assets choice, keeps the wrapper's frame fit.
  for (const extra of [['-w', '854', '-h', '480'], ['--auto-resize-assets'], ['--no-auto-resize-assets']]) {
    const kept = await seedanceFrameRun([[2048, 1152], [2048, 1152]], extra);
    assert.equal(kept.exitCode, 0, kept.stderr);
    assert.equal(kept.project.autoResizeVideoAssets, extra[0] === '-w' ? undefined : extra[0] === '--auto-resize-assets', extra.join(' '));
    assert.equal(`${kept.project.width}x${kept.project.height}`, '848x480', extra.join(' '));
  }
});

// Ordinary (non-draft) Seedance 2.5 first/last-frame takes at a --target-resolution.
async function assertSeedanceFrameTake(frames, targetResolution, expected) {
  const run = await seedanceFrameRun(frames, ['--target-resolution', String(targetResolution)], { draft: false });
  assert.equal(run.exitCode, 0, run.stderr);
  assert.equal(run.project.seedanceDraft, undefined);
  assert.deepEqual(
    [`${run.project.width}x${run.project.height}`, run.project.autoResizeVideoAssets, run.first, run.last],
    [expected, false, `${frames[0][0]}x${frames[0][1]}`, `${frames[1][0]}x${frames[1][1]}`]
  );
  assert.equal(await seedanceCanvasThroughPinnedSdk(run.project), expected);
}

test('seedance 2.5 16:9 first/last frames at 480p render at 854x480 instead of the refused 848x477', async () => {
  await assertSeedanceFrameTake([[2048, 1152], [2048, 1152]], 480, '854x480');
});

test('seedance 2.5 portrait first/last frames at 720p render at 720x1280 instead of the refused 405x720', async () => {
  await assertSeedanceFrameTake([[1152, 2048], [1152, 2048]], 720, '720x1280');
});

test('seedance 2.5 portrait first/last frames at 1080p render at 1080x1920 instead of 608x1080, a 480p job', async () => {
  await assertSeedanceFrameTake([[1152, 2048], [1152, 2048]], 1080, '1080x1920');
});

test('seedance draft mode is refused on models other than Seedance 2.5', () => {
  const { exitCode, stderr } = runCli(['--video', '-m', 'ltx25', '--seedance-draft', 'A storm rolls in.']);
  assert.notEqual(exitCode, 0);
  assert.match(stderr, /supported only by Seedance 2\.5/);
});

test('seedance 2.5 --seedance-finalize sends only the draft job id and none of its inherited inputs', () => {
  const { exitCode, state, stdout, stderr } = runCli([
    '--video', '-m', 'seedance2-5', '--seedance-finalize', 'job-draft-1', '--json'
  ], {
    SOGNI_AGENT_TEST_JOB_LABELS_JSON: JSON.stringify({ id: 'job-final-1', seedanceDraftJobId: 'job-draft-1' })
  });
  assert.equal(exitCode, 0, stderr);
  const project = state.lastVideoProject;
  assert.equal(project.seedanceDraftJobId, 'job-draft-1');
  assert.equal(project.seedanceDraft, undefined);
  assert.equal(project.positivePrompt, '');
  assert.equal(project.numberOfMedia, 1);
  for (const key of ['duration', 'frames', 'seed', 'generateAudio', 'seedanceTaskType', 'ratio', 'referenceImageEnd', 'contextImages']) {
    assert.equal(project[key], undefined, key);
  }
  assert.ok(!project.referenceImage);
  const output = JSON.parse(stdout.trim().split('\n').pop());
  assert.equal(output.results[0].jobId, 'job-final-1');
  assert.equal(output.results[0].seedanceDraftJobId, 'job-draft-1');
  assert.equal(output.width, null);
  assert.equal(output.duration, null);
});

test('seedance 2.5 --seedance-finalize refuses the inputs it inherits from its draft', () => {
  const { exitCode, stderr, state } = runCli([
    '--video', '-m', 'seedance2-5', '--seedance-finalize', 'job-draft-1', '--duration', '8', '--seed', '7', 'A new prompt.'
  ]);
  assert.notEqual(exitCode, 0);
  assert.match(stderr, /remove a prompt, --duration, --seed\/--last-seed/);
  assert.equal(state?.lastVideoProject, undefined);
});

test('seedance 2.5 explicit final resolution reaches the quote and render while omission stays absent', () => {
  for (const target of ['1080', '2160']) {
    const args = ['--video', '-m', 'seedance2-5', '--seedance-finalize', 'job-draft-1', '--target-resolution', target, '--json'];
    const render = runCli(args);
    assert.equal(render.exitCode, 0, render.stderr);
    assert.equal(render.state.lastVideoProject.seedanceDraftFinalResolution, target === '2160' ? '4k' : '1080p');
    assert.equal(JSON.parse(render.stdout.trim().split('\n').pop()).seedanceDraftFinalResolution, target === '2160' ? '4k' : '1080p');
    for (const key of ['duration', 'frames', 'seed', 'generateAudio', 'seedanceTaskType']) assert.equal(render.state.lastVideoProject[key], undefined, key);
    const quote = runCli([...args, '--estimate-video-cost']);
    assert.equal(quote.exitCode, 0, quote.stderr);
    assert.equal(quote.state.lastEstimateVideoCost.seedanceDraftFinalResolution, target === '2160' ? '4k' : '1080p');
  }
  const old = runCli(['--video', '-m', 'seedance2-5', '--seedance-finalize', 'job-draft-1']);
  assert.equal(old.state.lastVideoProject.seedanceDraftFinalResolution, undefined);
  const invalid = runCli(['--video', '-m', 'seedance2-5', '--seedance-finalize', 'job-draft-1', '--target-resolution', '720']);
  assert.notEqual(invalid.exitCode, 0);
  assert.match(invalid.stderr, /finalization --target-resolution must be 1080 or 2160/);
});

test('seedance draft mode quotes a draft and a finalize with their own estimate fields', () => {
  const draft = runCli(['--video', '-m', 'seedance2-5', '--seedance-draft', '--estimate-video-cost', 'A storm rolls in.']);
  assert.equal(draft.exitCode, 0, draft.stderr);
  assert.equal(draft.state.lastEstimateVideoCost.seedanceDraft, true);
  const final = runCli(['--video', '-m', 'seedance2-5', '--seedance-finalize', 'job-draft-1', '--estimate-video-cost']);
  assert.equal(final.exitCode, 0, final.stderr);
  assert.equal(final.state.lastEstimateVideoCost.seedanceDraftJobId, 'job-draft-1');
  assert.equal(final.state.lastEstimateVideoCost.seedanceDraft, undefined);
  const quoted = runCli(['--video', '-m', 'seedance2-5', '--seedance-finalize', 'job-draft-1', '--estimate-video-cost', '--json']);
  const output = JSON.parse(quoted.stdout.trim().split('\n').pop());
  assert.deepEqual(
    [output.width, output.height, output.duration, output.seedanceDraftJobId],
    [null, null, null, 'job-draft-1']
  );
});

async function seedanceLocalSourceRun(model, duration) {
  const tempDir = mkdtempSync(join(tmpdir(), 'sogni-agent-seedance-source-length-'));
  const video = join(tempDir, 'source.mp4');
  const fakeFfprobe = join(tempDir, 'fake-ffprobe.mjs');
  const fakeFfmpeg = join(tempDir, 'fake-ffmpeg.mjs');
  const ffmpegLog = join(tempDir, 'ffmpeg-args.jsonl');
  writeFileSync(video, Buffer.from('thirty second source video'));
  writeFileSync(fakeFfprobe, `#!/usr/bin/env node
console.log(JSON.stringify({ streams: [{ avg_frame_rate: '24/1', r_frame_rate: '24/1' }], format: { format_name: 'mov,mp4,m4a,3gp,3g2,mj2', duration: '30' } }));
`);
  writeFileSync(fakeFfmpeg, `#!/usr/bin/env node
import { appendFileSync, writeFileSync } from 'node:fs';
const args = process.argv.slice(2);
appendFileSync(${JSON.stringify(ffmpegLog)}, JSON.stringify(args) + '\\n');
if (args.includes('-version')) { console.log('ffmpeg version 7.0'); process.exit(0); }
writeFileSync(args[args.length - 1], 'trimmed source video');
`);
  chmodSync(fakeFfprobe, 0o755);
  chmodSync(fakeFfmpeg, 0o755);
  let result;
  await withTestApiServer(async (apiBaseUrl) => {
    result = await runCliAsync(
      ['--api-base-url', apiBaseUrl, '--video', '-m', model, '--ref-video', video, '--duration', String(duration), 'Replace the lead with the mascot.'],
      { SOGNI_API_KEY: 'test-api-key', SOGNI_ALLOW_UNSAFE_API_BASE_URL: '1', FFPROBE_PATH: fakeFfprobe, FFMPEG_PATH: fakeFfmpeg },
    );
  });
  let ffmpegCalls = [];
  try {
    ffmpegCalls = readFileSync(ffmpegLog, 'utf8').trim().split('\n').filter(Boolean).map(line => JSON.parse(line));
  } catch {}
  return { ...result, trims: ffmpegCalls.filter(args => args.includes('-t')) };
}

test('seedance 2.5 keeps a 30-second local edit source untrimmed', async () => {
  for (const model of ['seedance2-5-v2v', 'seedance2-5-uncensored-v2v']) {
    const result = await seedanceLocalSourceRun(model, 30);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.doesNotMatch(result.stderr, /Prepared Seedance V2V reference video clip/, model);
    assert.equal(result.trims.length, 0, model);
  }
});

test('seedance 2.0 still trims a 30-second local edit source to 15 seconds', async () => {
  const result = await seedanceLocalSourceRun('seedance2-v2v', 15);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.match(result.stderr, /Prepared Seedance V2V reference video clip/);
  assert.equal(result.trims.length, 1);
  const args = result.trims[0];
  assert.equal(args[args.indexOf('-t') + 1], '15');
});

test('seedance 2.5 edit requires a source video', () => {
  expectCliError(
    ['--video', '-m', 'seedance2-5', '--seedance-task-type', 'edit', 'edit the clip'],
    'Seedance 2.5 edit requires --ref-video'
  );
});

test('seedance 2.5 edit requires the explicit source duration', () => {
  expectCliError(
    [
      '--video', '-m', 'seedance2-5-v2v',
      '--ref-video', 'https://example.com/source.mp4',
      'Edit @Video1.'
    ],
    "Seedance 2.5 edit requires --duration set to @Video1's source duration"
  );
});

test('seedance 2.5 task modes reject frame anchors and explicit aspect dimensions', () => {
  expectCliError(
    [
      '--video', '-m', 'seedance2-5',
      '--seedance-task-type', 'reference',
      '--ref', SCREENSHOT_FIXTURE,
      'Use the image as a loose reference.'
    ],
    'Seedance 2.5 reference/edit/extend uses loose media only'
  );
  expectCliError(
    [
      '--video', '-m', 'seedance2-5-v2v',
      '--seedance-task-type', 'extend',
      '--ref-video', 'https://example.com/source.mp4',
      '--width', '1280', '--height', '720',
      'Extend @Video1.'
    ],
    "inherits @Video1's aspect ratio"
  );
});

test('seedance 2.5 rejects unsupported target resolution tiers', () => {
  expectCliError(
    [
      '--video', '-m', 'seedance2-5-v2v',
      '--seedance-task-type', 'extend',
      '--ref-video', 'https://example.com/source.mp4',
      '--target-resolution', '1440',
      'Extend @Video1.'
    ],
    'Seedance 2.5 --target-resolution must be 480, 720, 1080 or 2160'
  );
});

test('seedance 2.5 rejects provider-auto task classification', () => {
  expectCliError(
    [
      '--video', '-m', 'seedance2-5',
      '--seedance-task-type', 'auto',
      '--ref-video', 'https://example.com/source.mp4',
      'Transform the source clip.'
    ],
    '--seedance-task-type must be one of: reference, edit, extend'
  );
});

test('--seedance-task-type outside Seedance 2.5 and 2.6 names both supported versions', () => {
  expectCliError(
    [
      '--video', '-m', 'seedance2',
      '--seedance-task-type', 'edit',
      '--ref-video', 'https://example.com/source.mp4',
      'Transform the source clip.'
    ],
    '--seedance-task-type is supported only by Seedance 2.5 and 2.6.'
  );
});

test('seedance 2.5 routes HTTPS and local --ref inputs to first-frame generation', () => {
  const remote = runCli([
    '--video',
    '-m', 'seedance2-5',
    '--ref', 'https://example.com/sogni-agent-test-reference.png',
    'The camera tracks forward from the supplied opening frame.'
  ], { SOGNI_AGENT_TEST_MEDIA_FIXTURE_PATH: SCREENSHOT_FIXTURE });
  const local = runCli([
    '--video',
    '-m', 'seedance2-5',
    '--ref', SCREENSHOT_FIXTURE,
    'The camera tracks forward from the supplied opening frame.'
  ]);

  assert.equal(remote.exitCode, 0, remote.stderr);
  assert.match(remote.stderr, /Generating video \(t2v\) with seedance-2-5/);
  assert.match(remote.stderr, /Reference image: https:\/\/example\.com\/sogni-agent-test-reference\.png/);
  assert.ok(remote.state.lastVideoProject.referenceImage);
  assert.equal(remote.state.lastVideoProject.referenceImageUrls, undefined);
  assert.equal(local.exitCode, 0);
  assert.ok(local.state.lastVideoProject.referenceImage);
  assert.equal(local.state.lastVideoProject.referenceImageUrls, undefined);
});

const SEEDANCE_GUIDE_FRAME_CASES = [
  ['i2v', ['--ref', SCREENSHOT_FIXTURE], { first: true, last: false }],
  ['l2v', ['--ref-end', SCREENSHOT_FIXTURE], { first: false, last: true }],
  ['flf', ['--ref', SCREENSHOT_FIXTURE, '--ref-end', SCREENSHOT_FIXTURE], { first: true, last: true }],
];

test('seedance 2.5 renders the prompt guide i2v, l2v and flf modes as the same frame-anchor job as no --workflow', () => {
  for (const [workflow, frames, expected] of SEEDANCE_GUIDE_FRAME_CASES) {
    const base = ['--video', '-m', 'seedance2-5', ...frames, '--duration', '5', '--seed', '7', 'A slow push-in on the harbor.'];
    const named = runCli(['--workflow', workflow, ...base]);
    const inferred = runCli(base);
    assert.equal(named.exitCode, 0, `${workflow}: ${named.stderr}`);
    assert.equal(inferred.exitCode, 0, `${workflow}: ${inferred.stderr}`);
    assert.match(named.stderr, /Generating video \(t2v\) with seedance-2-5/, workflow);
    assert.equal(Boolean(named.state.lastVideoProject.referenceImage), expected.first, workflow);
    assert.equal(Boolean(named.state.lastVideoProject.referenceImageEnd), expected.last, workflow);
    // Attribution carries a per-run operation id; everything else is the same job.
    const { attribution: _namedRun, ...namedProject } = named.state.lastVideoProject;
    const { attribution: _inferredRun, ...inferredProject } = inferred.state.lastVideoProject;
    assert.deepEqual(namedProject, inferredProject, workflow);
  }
});

test('seedance 2.0 takes the prompt guide i2v, l2v and flf modes as frame anchors', () => {
  for (const [workflow, frames, expected] of SEEDANCE_GUIDE_FRAME_CASES) {
    const { exitCode, state, stderr } = runCli([
      '--video', '--workflow', workflow, '-m', 'seedance2', ...frames, '--duration', '5', 'A slow push-in on the harbor.'
    ]);
    assert.equal(exitCode, 0, `${workflow}: ${stderr}`);
    assert.match(stderr, /Generating video \(t2v\)/, workflow);
    assert.equal(Boolean(state.lastVideoProject.referenceImage), expected.first, workflow);
    assert.equal(Boolean(state.lastVideoProject.referenceImageEnd), expected.last, workflow);
  }
});

test('seedance prompt guide frame modes refuse missing or extra frame anchors before dispatch', () => {
  expectCliError(
    ['--video', '--workflow', 'i2v', '-m', 'seedance2-5', '--duration', '5', 'A slow push-in on the harbor.'],
    'Seedance --workflow i2v is first-frame image-to-video: pass the first frame with --ref and no --ref-end.'
  );
  expectCliError(
    ['--video', '--workflow', 'l2v', '-m', 'seedance2', '--ref', SCREENSHOT_FIXTURE, '--ref-end', SCREENSHOT_FIXTURE, 'A slow push-in.'],
    'Seedance --workflow l2v is last-frame image-to-video: pass the last frame with --ref-end and no --ref.'
  );
  expectCliError(
    ['--video', '--workflow', 'flf', '-m', 'seedance2-5', '--ref', SCREENSHOT_FIXTURE, 'A slow push-in.'],
    'Seedance --workflow flf is first-and-last-frame video: pass the first frame with --ref and the last frame with --ref-end.'
  );
});

test('the Seedance frame mode names stay unknown workflows on other video models', () => {
  expectCliError(
    ['--video', '--workflow', 'flf', '-m', 'ltx25', '--ref', SCREENSHOT_FIXTURE, '--ref-end', SCREENSHOT_FIXTURE, 'A slow push-in.'],
    'Unknown workflow "flf"'
  );
});

test('--quote prices a Seedance 2.5 --workflow i2v first frame instead of refusing the workflow', () => {
  const { exitCode, stdout, state, stderr } = runCli([
    '--quote', '--json', '--video', '-m', 'seedance2-5', '--workflow', 'i2v', '--ref', SCREENSHOT_FIXTURE,
    '--duration', '5', 'A slow push-in on the harbor.'
  ], { SOGNI_AGENT_TEST_ESTIMATE_JSON: JSON.stringify({ spark: '20.67', sogni: '1.2', usd: '0.1' }) });
  assert.equal(exitCode, 0, stderr);
  const quote = JSON.parse(stdout.trim());
  assert.equal(quote.media, 'video');
  assert.equal(quote.settings.duration, 5);
  assert.equal(state.lastEstimateVideoCost.modelId, 'seedance-2-5');
  assert.equal(state.lastVideoProject, null);
});

test('seedance 2.5 rejects native first-frame plus loose audio before dispatch', () => {
  expectCliError([
    '--video',
    '--workflow', 't2v',
    '-m', 'seedance2-5',
    '--ref', SCREENSHOT_FIXTURE,
    '--ref-audio', 'https://example.com/dialogue.mp3',
    'The presenter speaks the supplied dialogue to camera.'
  ], 'Seedance 2.5 reference/edit/extend uses loose media only');
});

test('seedance 2.5 local IA2V input is uploaded as a loose image reference', async () => {
  const tempDir = mkdtempSync(join(tmpdir(), 'sogni-agent-seedance25-ia2v-'));
  const imagePath = join(tempDir, 'presenter.png');
  writeFileSync(imagePath, readFileSync(SCREENSHOT_FIXTURE));

  await withTestApiServer(async (apiBaseUrl, requests) => {
    const { exitCode, state } = await runCliAsync([
      '--api-base-url', apiBaseUrl,
      '--video',
      '--workflow', 'ia2v',
      '-m', 'seedance2-5-ia2v',
      '--ref', imagePath,
      '--ref-audio', 'https://example.com/dialogue.mp3',
      'Use @Image1 for the presenter and @Audio1 for dialogue pacing.'
    ], {
      SOGNI_API_KEY: 'test-api-key',
      SOGNI_ALLOW_UNSAFE_API_BASE_URL: '1'
    });

    assert.equal(exitCode, 0);
    assert.equal(state.lastVideoProject.referenceImage, undefined);
    assert.equal(state.lastVideoProject.referenceImageUrls.length, 1);
    assert.match(
      state.lastVideoProject.referenceImageUrls[0],
      /^https:\/\/cdn\.sogni\.ai\/test-upload\/contextImage1\//
    );
    assert.equal(requests.filter(item => item.url.startsWith('/v1/image/uploadUrl')).length, 1);
    assertNoFormPostReferenceUploads(requests);
  });
});

test('seedance 2.5 accepts an audio-only loose-reference task', () => {
  const { exitCode, state, stderr } = runCli([
    '--video',
    '-m', 'seedance2-5',
    '--ref-audio', 'https://example.com/dialogue.mp3',
    'Create a cinematic performance paced to @Audio1.'
  ]);
  assert.equal(exitCode, 0, stderr);
  assert.equal(state.lastVideoProject.seedanceTaskType, 'reference');
  assert.deepEqual(state.lastVideoProject.referenceAudioUrls, [
    'https://example.com/dialogue.mp3'
  ]);
  assert.equal(state.lastVideoProject.autoResizeVideoAssets, undefined);
});

test('seedance 2.5 accepts its full 30/10/10/50 loose-reference budget', () => {
  const args = [
    '--video',
    '-m', 'seedance2-5',
    '--seedance-task-type', 'reference',
  ];
  for (let index = 1; index <= 30; index++) {
    args.push('-c', `https://example.com/image-${index}.png`);
  }
  for (let index = 1; index <= 10; index++) {
    args.push('--ref-video', `https://example.com/video-${index}.mp4`);
    args.push('--ref-audio', `https://example.com/audio-${index}.mp3`);
  }
  args.push('Use every numbered reference for one cohesive scene.');

  const { exitCode, state, stderr } = runCli(args);
  assert.equal(exitCode, 0, stderr);
  assert.equal(state.lastVideoProject.referenceImageUrls.length, 30);
  assert.equal(state.lastVideoProject.referenceVideoUrls.length, 10);
  assert.equal(state.lastVideoProject.referenceAudioUrls.length, 10);
});

test('seedance t2v forwards HTTPS multimodal references as URL arrays', () => {
  const { exitCode, state } = runCli([
    '--video',
    '--workflow', 't2v',
    '-m', 'seedance2',
    '--fps', '30',
    '--context', 'https://example.com/product.png',
    '--ref-video', 'https://example.com/motion.mp4',
    '--ref-audio', 'https://example.com/music.mp3',
    'Use @Image1 for product identity, @Video1 for motion, and @Audio1 for rhythm.'
  ]);
  assert.equal(exitCode, 0);
  assert.ok(state?.lastVideoProject, 'createVideoProject was called');
  assert.equal(state.lastVideoProject.modelId, 'seedance-2-0');
  assert.equal(state.lastVideoProject.fps, 24);
  assert.deepEqual(state.lastVideoProject.referenceImageUrls, ['https://example.com/product.png']);
  assert.deepEqual(state.lastVideoProject.referenceVideoUrls, ['https://example.com/motion.mp4']);
  assert.deepEqual(state.lastVideoProject.referenceAudioUrls, ['https://example.com/music.mp3']);
  assert.equal(state.lastVideoProject.referenceImage, undefined);
  assert.equal(state.lastVideoProject.referenceVideo, undefined);
  assert.equal(state.lastVideoProject.referenceAudio, undefined);
});

test('seedance rejects unsafe HTTPS reference URLs before forwarding', () => {
  expectCliError(
    ['--video', '--workflow', 't2v', '-m', 'seedance2', '--context', 'https://127.0.0.1/product.png', 'Use @Image1 as reference.'],
    'Image reference URL is not safe to forward'
  );
});

test('storyboard upload mention routes to Seedance storyboard fallback', () => {
  const { exitCode, state } = runCli([
    '--video',
    '--ref', SCREENSHOT_FIXTURE,
    'I am uploading a storyboard. Turn it into a 9 second video.'
  ]);
  assert.equal(exitCode, 0);
  assert.ok(state?.lastVideoProject, 'createVideoProject was called');
  assert.equal(state.lastVideoProject.modelId, 'seedance-2-0');
  assert.equal(state.lastVideoProject.positivePrompt, `${SEEDANCE_STORYBOARD_REFERENCE_PROMPT} Additional user direction to honor while following the storyboard: I am uploading a storyboard. Turn it into a 9 second video.`);
  assert.equal(state.lastVideoProject.duration, 9);
  assert.equal(state.lastVideoProject.fps, 24);
  assert.equal(state.lastVideoProject.referenceImage != null, true);
  assert.equal(Object.hasOwn(state.lastVideoProject, 'steps'), false);
});

test('--last-image participates in video workflow inference', () => {
  const tempHome = makeTempHome('sogni-agent-last-image-test-');
  const lastRenderPath = join(tempHome, 'last-render.json');
  writeFileSync(lastRenderPath, JSON.stringify({ localPath: SCREENSHOT_FIXTURE }));

  const { exitCode, state } = runCli([
    '--video',
    '--last-image',
    'gentle camera pan'
  ], {
    SOGNI_LAST_RENDER_PATH: lastRenderPath
  });

  assert.equal(exitCode, 0);
  assert.ok(state?.lastVideoProject, 'createVideoProject was called');
  assert.equal(state.lastVideoProject.modelId, 'ltx25-22b-int8_i2v_distilled');
  assert.equal(state.lastVideoProject.referenceImage != null, true);
});

test('two-image first/last-frame animation defaults to the LTX-2.5 FLF workflow', () => {
  const { exitCode, state } = runCli([
    '--video',
    '--ref', SCREENSHOT_FIXTURE,
    '--ref-end', SCREENSHOT_FIXTURE,
    'the opening frame flows smoothly into the final frame'
  ]);

  assert.equal(exitCode, 0);
  assert.ok(state?.lastVideoProject, 'createVideoProject was called');
  assert.equal(state.lastVideoProject.modelId, 'ltx25-22b-int8_i2v_distilled');
  assert.ok(state.lastVideoProject.referenceImage);
  assert.ok(state.lastVideoProject.referenceImageEnd);
  assert.equal(state.lastVideoProject.loras, undefined);
  assert.doesNotMatch(state.lastVideoProject.positivePrompt, /\bzhuanchang\b/);
});

test('explicit -m wan keeps WAN for first/last-frame pairs', () => {
  const { exitCode, state } = runCli([
    '--video',
    '-m', 'wan_v2.2-14b-fp8_i2v_lightx2v',
    '--ref', SCREENSHOT_FIXTURE,
    '--ref-end', SCREENSHOT_FIXTURE,
    'the opening frame flows smoothly into the final frame'
  ]);

  assert.equal(exitCode, 0);
  assert.equal(state.lastVideoProject.modelId, 'wan_v2.2-14b-fp8_i2v_lightx2v');
  assert.ok(state.lastVideoProject.referenceImageEnd);
  assert.equal(state.lastVideoProject.loras, undefined);
});

test('seedance rejects audio-only references before wrapper validation', () => {
  expectCliError(
    ['--video', '--workflow', 't2v', '-m', 'seedance2', '--ref-audio', 'https://cdn.example.com/music.mp3', 'music-led clip'],
    'Seedance 2.0 audio references require --ref, --ref-video, or -c/--context image refs.'
  );
});

test('seedance multi-ref forwards repeated --ref-audio / --ref-video HTTPS URLs as URL arrays', () => {
  const { exitCode, state, stderr } = runCli([
    '--video',
    '--workflow', 't2v',
    '-m', 'seedance2',
    '--context', 'https://example.com/cover.png',
    '--ref-audio', 'https://example.com/voice.mp3',
    '--ref-audio', 'https://example.com/bed.mp3',
    '--ref-audio', 'https://example.com/sfx.mp3',
    '--ref-video', 'https://example.com/motion.mp4',
    '--ref-video', 'https://example.com/transition.mp4',
    'Use @Image1 for product identity, @Audio1 for voice, @Audio2/@Audio3 for ambience, @Video1/@Video2 for motion cues.'
  ]);
  assert.equal(exitCode, 0, stderr);
  assert.ok(state?.lastVideoProject, 'createVideoProject was called');
  assert.deepEqual(state.lastVideoProject.referenceImageUrls, ['https://example.com/cover.png']);
  assert.deepEqual(state.lastVideoProject.referenceAudioUrls, [
    'https://example.com/voice.mp3',
    'https://example.com/bed.mp3',
    'https://example.com/sfx.mp3',
  ]);
  assert.deepEqual(state.lastVideoProject.referenceVideoUrls, [
    'https://example.com/motion.mp4',
    'https://example.com/transition.mp4',
  ]);
});

test('seedance enforces 3-audio cap with canonical error message', () => {
  expectCliError(
    [
      '--video', '--workflow', 't2v', '-m', 'seedance2',
      '-c', 'https://example.com/cover.png',
      '--ref-audio', 'https://example.com/a1.mp3',
      '--ref-audio', 'https://example.com/a2.mp3',
      '--ref-audio', 'https://example.com/a3.mp3',
      '--ref-audio', 'https://example.com/a4.mp3',
      'Use @Audio1..@Audio4 for layered audio reference.',
    ],
    'Seedance can use up to 3 audio references per video; this request included 4.'
  );
});

test('seedance enforces 3-video cap with canonical error message', () => {
  expectCliError(
    [
      '--video', '--workflow', 't2v', '-m', 'seedance2',
      '-c', 'https://example.com/cover.png',
      '--ref-video', 'https://example.com/v1.mp4',
      '--ref-video', 'https://example.com/v2.mp4',
      '--ref-video', 'https://example.com/v3.mp4',
      '--ref-video', 'https://example.com/v4.mp4',
      'Use @Video1..@Video4 for layered motion reference.',
    ],
    'Seedance can use up to 3 video references per video; this request included 4.'
  );
});

test('seedance enforces 12-asset combined-total cap', () => {
  // 9 images (max) + 3 videos (max) + 1 audio = 13 → assets cap fires
  expectCliError(
    [
      '--video', '--workflow', 't2v', '-m', 'seedance2',
      '-c', 'https://example.com/i1.png',
      '-c', 'https://example.com/i2.png',
      '-c', 'https://example.com/i3.png',
      '-c', 'https://example.com/i4.png',
      '-c', 'https://example.com/i5.png',
      '-c', 'https://example.com/i6.png',
      '-c', 'https://example.com/i7.png',
      '-c', 'https://example.com/i8.png',
      '-c', 'https://example.com/i9.png',
      '--ref-video', 'https://example.com/v1.mp4',
      '--ref-video', 'https://example.com/v2.mp4',
      '--ref-video', 'https://example.com/v3.mp4',
      '--ref-audio', 'https://example.com/a1.mp3',
      'Use @Image1..@Image9 plus @Video1..@Video3 and @Audio1 to layer the scene.',
    ],
    'Seedance can use up to 12 total references per video; this request included 13.'
  );
});

test('seedance rejects mixing --ref dedicated frame with -c/--context loose refs', () => {
  expectCliError(
    [
      '--video', '--workflow', 't2v', '-m', 'seedance2',
      '--ref', 'https://example.com/first.png',
      '-c', 'https://example.com/loose.png',
      'Mixing dedicated frame mode and loose-refs mode.',
    ],
    'Seedance reference modes are mutually exclusive'
  );
});

test('seedance rejects mixing --ref-end dedicated last-frame with -c/--context loose refs', () => {
  expectCliError(
    [
      '--video', '--workflow', 't2v', '-m', 'seedance2',
      '--ref-end', 'https://example.com/last.png',
      '-c', 'https://example.com/loose.png',
      'Mixing dedicated last-frame and loose refs.',
    ],
    'Seedance reference modes are mutually exclusive'
  );
});

test('seedance rejects local-file extras for --ref-audio in CLI direct-gen', () => {
  expectCliError(
    [
      '--video', '--workflow', 't2v', '-m', 'seedance2',
      '-c', 'https://example.com/cover.png',
      '--ref-audio', 'https://example.com/primary.mp3',
      '--ref-audio', '/tmp/local-extra.m4a',
      'Layered audio test.',
    ],
    'Additional --ref-audio "/tmp/local-extra.m4a" must be an HTTPS URL.'
  );
});

test('seedance multi-ref accepts seedance2-fast model identically', () => {
  const { exitCode, state, stderr } = runCli([
    '--video',
    '--workflow', 't2v',
    '-m', 'seedance2-fast',
    '--context', 'https://example.com/cover.png',
    '--ref-audio', 'https://example.com/voice.mp3',
    '--ref-audio', 'https://example.com/bed.mp3',
    'seedance fast with multi-ref audio.'
  ]);
  assert.equal(exitCode, 0, stderr);
  assert.ok(state?.lastVideoProject, 'createVideoProject was called');
  assert.equal(state.lastVideoProject.referenceAudioUrls.length, 2);
});

test('seedance direct video uploads local MP3 reference audio with a v1 presigned PUT', async () => {
  const tempDir = mkdtempSync(join(tmpdir(), 'sogni-agent-seedance-audio-'));
  const audioPath = join(tempDir, 'voice.mp3');
  writeFileSync(audioPath, Buffer.from([0x49, 0x44, 0x33, 0x04, 0x00, 0x00]));

  await withTestApiServer(async (apiBaseUrl, requests) => {
    const { exitCode, state, stderr } = await runCliAsync([
      '--api-base-url', apiBaseUrl,
      '--video',
      '--workflow', 't2v',
      '-m', 'seedance2-fast',
      '--context', 'https://example.com/cover.png',
      '--ref-audio', audioPath,
      '--duration', '4',
      'Use @Image1 for subject identity and @Audio1 for speech rhythm.'
    ], {
      SOGNI_API_KEY: 'test-api-key',
      SOGNI_ALLOW_UNSAFE_API_BASE_URL: '1'
    });

    assert.equal(exitCode, 0, stderr);
    assert.ok(state?.lastVideoProject, 'createVideoProject was called');
    assert.deepEqual(state.lastVideoProject.referenceImageUrls, ['https://example.com/cover.png']);
    assert.equal(state.lastVideoProject.referenceAudio, undefined);
    assert.equal(state.lastVideoProject.referenceAudioUrls.length, 1);
    assert.match(state.lastVideoProject.referenceAudioUrls[0], /^https:\/\/cdn\.sogni\.ai\/test-upload\/referenceAudio\//);
    assertReferenceUploadedWithPresignedPut(requests, { endpoint: 'media', type: 'referenceAudio', contentType: 'audio/mpeg' });
  });
});

test('seedance direct video uploads a local loose-reference -c image with a v1 presigned PUT', async () => {
  const tempDir = mkdtempSync(join(tmpdir(), 'sogni-agent-seedance-image-'));
  const imagePath = join(tempDir, 'lumina.png');
  // Minimal valid PNG (signature + IHDR) so buffer mime-sniffing detects image/png.
  writeFileSync(imagePath, Buffer.from([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
    0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
    0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
    0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4, 0x89,
  ]));

  await withTestApiServer(async (apiBaseUrl, requests) => {
    const { exitCode, state } = await runCliAsync([
      '--api-base-url', apiBaseUrl,
      '--video',
      '--workflow', 't2v',
      '-m', 'seedance2-fast',
      '-c', imagePath,
      '--duration', '4',
      'Use @Image1 for the product bottle design while generating a fresh scene.'
    ], {
      SOGNI_API_KEY: 'test-api-key',
      SOGNI_ALLOW_UNSAFE_API_BASE_URL: '1'
    });

    assert.equal(exitCode, 0);
    assert.ok(state?.lastVideoProject, 'createVideoProject was called');
    assert.equal(state.lastVideoProject.referenceImageUrls.length, 1);
    assert.match(state.lastVideoProject.referenceImageUrls[0], /^https:\/\/cdn\.sogni\.ai\/test-upload\/contextImage1\//);
    assertReferenceUploadedWithPresignedPut(requests, { endpoint: 'image', type: 'contextImage1', contentType: 'image/png' });
  });
});

test('seedance direct video uploads a local WebP loose-reference image (sniffed by magic bytes)', async () => {
  const tempDir = mkdtempSync(join(tmpdir(), 'sogni-agent-seedance-webp-'));
  // Deliberately mislabel the extension (.png) to prove byte-sniffing wins over
  // the file extension — the bytes are a valid WebP (RIFF....WEBP) header.
  const imagePath = join(tempDir, 'product.png');
  writeFileSync(imagePath, Buffer.from([
    0x52, 0x49, 0x46, 0x46, 0x1a, 0x00, 0x00, 0x00, // "RIFF" + size
    0x57, 0x45, 0x42, 0x50, 0x56, 0x50, 0x38, 0x20, // "WEBP" + "VP8 "
    0x0e, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
  ]));

  await withTestApiServer(async (apiBaseUrl, requests) => {
    const { exitCode, state } = await runCliAsync([
      '--api-base-url', apiBaseUrl,
      '--video',
      '--workflow', 't2v',
      '-m', 'seedance2-fast',
      '-c', imagePath,
      '--duration', '4',
      'Use @Image1 for the product design.'
    ], {
      SOGNI_API_KEY: 'test-api-key',
      SOGNI_ALLOW_UNSAFE_API_BASE_URL: '1'
    });

    assert.equal(exitCode, 0);
    assert.equal(state.lastVideoProject.referenceImageUrls.length, 1);
    assert.match(state.lastVideoProject.referenceImageUrls[0], /^https:\/\/cdn\.sogni\.ai\/test-upload\/contextImage1\//);
    // contentType is the sniffed WebP, not the misleading .png extension, and
    // the PUT carries the same Content-Type the upload URL was signed for.
    assertReferenceUploadedWithPresignedPut(requests, { endpoint: 'image', type: 'contextImage1', contentType: 'image/webp' });
  });
});

test('seedance v2v uploads a local source video with a v1 presigned PUT', async () => {
  const tempDir = mkdtempSync(join(tmpdir(), 'sogni-agent-seedance-video-'));
  const videoPath = join(tempDir, 'source.mp4');
  writeFileSync(videoPath, Buffer.from('fake mp4 bytes'));

  await withTestApiServer(async (apiBaseUrl, requests) => {
    const { exitCode, state } = await runCliAsync([
      '--api-base-url', apiBaseUrl,
      '--video',
      '--workflow', 'v2v',
      '-m', 'seedance2-fast',
      '--ref-video', videoPath,
      '--duration', '4',
      'Make the source clip more cinematic.'
    ], {
      SOGNI_API_KEY: 'test-api-key',
      SOGNI_ALLOW_UNSAFE_API_BASE_URL: '1'
    });

    assert.equal(exitCode, 0);
    assert.ok(state?.lastVideoProject, 'createVideoProject was called');
    assert.equal(state.lastVideoProject.referenceVideo, undefined);
    assert.equal(state.lastVideoProject.referenceVideoUrls.length, 1);
    assert.match(state.lastVideoProject.referenceVideoUrls[0], /^https:\/\/cdn\.sogni\.ai\/test-upload\/referenceVideo\//);
    assertReferenceUploadedWithPresignedPut(requests, { endpoint: 'media', type: 'referenceVideo', contentType: 'video/mp4' });
  });
});

test('non-seedance, non-H3-r2v video rejects multiple --ref-audio entries', () => {
  expectCliError(
    [
      '--video',
      '--workflow', 'ia2v',
      '-m', 'ltx23-22b-fp8_ia2v_distilled',
      '--ref', 'https://example.com/first.png',
      '--ref-audio', 'https://example.com/a1.m4a',
      '--ref-audio', 'https://example.com/a2.m4a',
      'LTX should reject multi-audio.',
    ],
    'Multiple --ref-audio entries are supported only for Seedance loose references and MiniMax H3 r2v.'
  );
});

test('wan3 exposes smart duration, exact prompt handling, and document context', () => {
  const { exitCode, state, stderr } = runCli([
    '--video', '-m', 'wan3',
    '--smart-duration',
    '--no-expand-prompt',
    '--wan3-ratio', '9:16',
    '--reference-file-url', 'https://example.com/brief.pdf',
    'Create the launch clip from the supplied brief.'
  ]);
  assert.equal(exitCode, 0, stderr);
  assert.equal(state.lastVideoProject.smartDuration, true);
  assert.equal(Object.hasOwn(state.lastVideoProject, 'duration'), false);
  assert.equal(state.lastVideoProject.promptExtend, false);
  assert.equal(Object.hasOwn(state.lastVideoProject, 'watermark'), false);
  assert.equal(state.lastVideoProject.ratio, '9:16');
  assert.equal(state.lastVideoProject.referenceFileUrl, 'https://example.com/brief.pdf');
});

test('wan3 keeps provider defaults explicit for direct generation', () => {
  const { exitCode, state, stderr } = runCli([
    '--video', '-m', 'wan3',
    'A presenter walks through a detailed workshop.'
  ]);
  assert.equal(exitCode, 0, stderr);
  assert.equal(state.lastVideoProject.ratio, 'adaptive');
  assert.equal(Object.hasOwn(state.lastVideoProject, 'wan3TaskType'), false);
  assert.equal(state.lastVideoProject.generateAudio, true);
  assert.equal(state.lastVideoProject.promptExtend, true);
  assert.equal(Object.hasOwn(state.lastVideoProject, 'watermark'), false);
});

test('wan3 enhanced aliases select the exact MuleRouter model and verified controls', () => {
  const { exitCode, state, stderr } = runCli([
    '--video', '-m', 'wan3-enhanced',
    '--smart-duration',
    '--no-expand-prompt',
    'A presenter walks through a detailed workshop.'
  ]);
  assert.equal(exitCode, 0, stderr);
  assert.equal(state.lastVideoProject.modelId, 'wan3.0-spicy-video');
  assert.equal(state.lastVideoProject.ratio, 'adaptive');
  assert.equal(Object.hasOwn(state.lastVideoProject, 'duration'), false);
  assert.equal(state.lastVideoProject.fps, 30);
  assert.equal(state.lastVideoProject.generateAudio, true);
  assert.equal(state.lastVideoProject.promptExtend, false);
  assert.equal(Object.hasOwn(state.lastVideoProject, 'watermark'), false);
  assert.equal(state.lastVideoProject.smartDuration, true);
});

test('wan3 enhanced rejects only controls absent from its provider contract', () => {
  expectCliError(
    ['--video', '-m', 'wan3-spicy', '--reference-file-url', 'https://example.com/a.pdf', 'Animate this scene.'],
    'does not support document/web context'
  );
});

test('wan3 enhanced rejects frame anchors mixed with loose references', () => {
  expectCliError([
    '--video', '-m', 'wan3.0-enhanced', '--workflow', 'i2v',
    '--ref', SCREENSHOT_FIXTURE,
    '--ref-end', SCREENSHOT_FIXTURE,
    '-c', 'https://example.com/wardrobe.png',
    'Keep the frame anchors and use Image 1 for wardrobe detail.'
  ], 'cannot be combined with loose image');
});

test('wan3 validates document/web exclusivity and rejects the removed task flag', () => {
  expectCliError([
    '--video', '-m', 'wan3',
    '--reference-file-url', 'https://example.com/brief.pdf',
    '--reference-link-url', 'https://example.com/page',
    'Use both.'
  ], 'either --reference-file-url or --reference-link-url');

  expectCliError([
    '--video', '-m', 'wan3', '--workflow', 'r2v',
    '--wan3-task-type', 'extend', '--wan3-ratio', '16:9',
    '--ref-video', 'https://example.com/source.mp4',
    'Continue Video 1.'
  ], '--wan3-task-type has been removed');

});

test('wan3 alias selects the unified Premium video model at fixed 30fps', () => {
  const { exitCode, state, stderr } = runCli([
    '--video',
    '--token-type', 'sogni',
    '-m', 'wan3',
    '--duration', '30',
    'A presenter walks through a detailed studio while speaking to camera.'
  ]);
  assert.equal(exitCode, 0, stderr);
  assert.equal(state.lastVideoProject.modelId, 'wan3.0-video');
  assert.equal(state.lastVideoProject.tokenType, 'spark');
  assert.equal(state.lastVideoProject.fps, 30);
  assert.equal(state.lastVideoProject.duration, 30);
  // 720p by default; --target-resolution 1080 is the opt-in 1080p size.
  assert.equal(state.lastVideoProject.width, 1280);
  assert.equal(state.lastVideoProject.height, 720);
  assert.equal(Object.hasOwn(state.lastVideoProject, 'steps'), false);
  assert.equal(Object.hasOwn(state.lastVideoProject, 'guidance'), false);
});

test('wan3 rejects an explicit non-30fps request instead of silently changing it', () => {
  expectCliError([
    '--video', '-m', 'wan3', '--fps', '24',
    'A presenter walks through a detailed studio while speaking to camera.'
  ], 'fixed at 30 fps');
});

test('wan3 promptless first/last-frame generation keeps dedicated anchors', () => {
  const { exitCode, state, stderr } = runCli([
    '--video',
    '-m', 'wan3.0-video',
    '--ref', SCREENSHOT_FIXTURE,
    '--ref-end', SCREENSHOT_FIXTURE,
  ]);
  assert.equal(exitCode, 0, stderr);
  assert.equal(state.lastVideoProject.modelId, 'wan3.0-video');
  assert.ok(state.lastVideoProject.referenceImage);
  assert.ok(state.lastVideoProject.referenceImageEnd);
  assert.equal(state.lastVideoProject.referenceImageUrls, undefined);
});

test('wan3 validates frame/loose exclusivity and official reference caps', () => {
  expectCliError([
    '--video', '-m', 'wan3', '--workflow', 'i2v',
    '--ref', SCREENSHOT_FIXTURE,
    '-c', SCREENSHOT_FIXTURE,
    'Animate the first frame.'
  ], 'first/last-frame anchors cannot be combined with loose');

  expectCliError([
    '--video', '-m', 'wan3', '--workflow', 'r2v',
    ...Array.from({ length: 11 }).flatMap((_, i) => ['-c', `https://example.com/${i}.png`]),
    'Use every image as a loose reference.'
  ], 'at most 10 reference images');
});

test('wan3 routes video inputs as loose references and rejects invented v2v', async () => {
  const tempDir = mkdtempSync(join(tmpdir(), 'sogni-agent-wan3-video-reference-'));
  const videoFixture = join(tempDir, 'reference.mp4');
  const fakeFfprobe = join(tempDir, 'fake-ffprobe.mjs');
  writeFileSync(videoFixture, Buffer.from('test video reference'));
  writeFileSync(fakeFfprobe, `#!/usr/bin/env node
console.log(JSON.stringify({ format: { format_name: 'mov,mp4,m4a,3gp,3g2,mj2', duration: '5' } }));
`);
  chmodSync(fakeFfprobe, 0o755);

  const referenceUrl = 'https://example.com/sogni-agent-test-reference.mp4';
  await withTestApiServer(async (apiBaseUrl, requests) => {
    const looseReference = await runCliAsync([
      '--api-base-url', apiBaseUrl,
      '--video', '-m', 'wan3',
      '--ref-video', referenceUrl,
      'Use Video 1 as loose motion guidance for a new shot.'
    ], {
      FFPROBE_PATH: fakeFfprobe,
      SOGNI_AGENT_TEST_VIDEO_FIXTURE_PATH: videoFixture,
      SOGNI_ALLOW_UNSAFE_API_BASE_URL: '1',
    });
    assert.equal(looseReference.exitCode, 0, looseReference.stderr);
    assert.equal(looseReference.state.lastVideoProject.referenceVideoUrls.length, 1);
    assert.match(
      looseReference.state.lastVideoProject.referenceVideoUrls[0],
      /^https:\/\/cdn\.sogni\.ai\/test-upload\/referenceVideo\//,
    );
    assertReferenceUploadedWithPresignedPut(requests, { endpoint: 'media', type: 'referenceVideo', contentType: 'video/mp4' });
    assert.equal(Object.hasOwn(looseReference.state.lastVideoProject, 'wan3TaskType'), false);
  });

  expectCliError([
    '--video', '-m', 'wan3', '--workflow', 'v2v',
    '--ref-video', 'https://example.com/source.mp4',
    'Edit the source video.'
  ], 'Video inputs are loose r2v references');
});

function writeFakeFfprobe(dir, seconds = 5) {
  const fakeFfprobe = join(dir, 'fake-ffprobe.mjs');
  writeFileSync(fakeFfprobe, `#!/usr/bin/env node
console.log(JSON.stringify({ format: { format_name: 'mov,mp4,m4a,3gp,3g2,mj2', duration: '${seconds}' } }));
`);
  chmodSync(fakeFfprobe, 0o755);
  return fakeFfprobe;
}

test('vendor reference image, audio and video all upload with v1 presigned PUTs, never a v2 form POST', async () => {
  const tempDir = mkdtempSync(join(tmpdir(), 'sogni-agent-vendor-reference-put-'));
  const imagePath = join(tempDir, 'identity.png');
  const audioPath = join(tempDir, 'voice.mp3');
  const videoPath = join(tempDir, 'motion.mp4');
  writeFileSync(imagePath, readFileSync(createPngDimensionFixture(64, 64)));
  writeFileSync(audioPath, Buffer.from([0x49, 0x44, 0x33, 0x04, 0x00, 0x00]));
  writeFileSync(videoPath, Buffer.from('test video reference'));
  const fakeFfprobe = writeFakeFfprobe(tempDir);

  await withTestApiServer(async (apiBaseUrl, requests) => {
    const { exitCode, state, stderr } = await runCliAsync([
      '--api-base-url', apiBaseUrl,
      '--video', '-m', 'wan3',
      '-c', imagePath,
      '--ref-audio', audioPath,
      '--ref-video', videoPath,
      'Use Image 1 for identity, Audio 1 for the voice, and Video 1 for the motion.'
    ], {
      FFPROBE_PATH: fakeFfprobe,
      SOGNI_ALLOW_UNSAFE_API_BASE_URL: '1',
    });

    assert.equal(exitCode, 0, stderr);
    const project = state.lastVideoProject;
    assert.match(project.referenceImageUrls[0], /^https:\/\/cdn\.sogni\.ai\/test-upload\/contextImage1\//);
    assert.match(project.referenceAudioUrls[0], /^https:\/\/cdn\.sogni\.ai\/test-upload\/referenceAudio\//);
    assert.match(project.referenceVideoUrls[0], /^https:\/\/cdn\.sogni\.ai\/test-upload\/referenceVideo\//);
    assertReferenceUploadedWithPresignedPut(requests, { endpoint: 'image', type: 'contextImage1', contentType: 'image/png' });
    assertReferenceUploadedWithPresignedPut(requests, { endpoint: 'media', type: 'referenceAudio', contentType: 'audio/mpeg' });
    assertReferenceUploadedWithPresignedPut(requests, { endpoint: 'media', type: 'referenceVideo', contentType: 'video/mp4' });
    assert.equal(requests.filter(item => item.url.startsWith('/test-upload/')).length, 3);
  });
});

test('vendor reference uploads enforce the API upload limit before asking for an upload URL', async () => {
  const tempDir = mkdtempSync(join(tmpdir(), 'sogni-agent-vendor-reference-limit-'));
  const videoPath = join(tempDir, 'source.mp4');
  writeFileSync(videoPath, Buffer.from('fake mp4 bytes'));

  await withTestApiServer(async (apiBaseUrl, requests) => {
    const { exitCode, stdout, stderr } = await runCliAsync([
      '--api-base-url', apiBaseUrl,
      '--json',
      '--video',
      '--workflow', 'v2v',
      '-m', 'seedance2-fast',
      '--ref-video', videoPath,
      '--duration', '4',
      'Make the source clip more cinematic.'
    ], {
      SOGNI_ALLOW_UNSAFE_API_BASE_URL: '1',
      SOGNI_API_MEDIA_REFERENCE_MAX_BYTES: '4',
    });

    assert.equal(exitCode, 1, stderr);
    const payload = JSON.parse(stdout.trim());
    assert.equal(payload.errorCode, 'MEDIA_REFERENCE_TOO_LARGE');
    assert.match(payload.error, /above the 4 byte API upload limit/);
    assert.deepEqual(requests.filter(item => /\/(uploadUrl|downloadUrl)/.test(item.url)).map(item => item.url), []);
    assert.deepEqual(requests.filter(item => item.url.startsWith('/test-upload/')).map(item => item.url), []);
  });
});

test('vendor reference uploads refuse a content type the API does not accept before uploading', async () => {
  const tempDir = mkdtempSync(join(tmpdir(), 'sogni-agent-vendor-reference-type-'));
  const videoPath = join(tempDir, 'motion.ogg');
  writeFileSync(videoPath, Buffer.from('test video reference'));
  const fakeFfprobe = writeFakeFfprobe(tempDir);

  await withTestApiServer(async (apiBaseUrl, requests) => {
    const { exitCode, stdout, stderr } = await runCliAsync([
      '--api-base-url', apiBaseUrl,
      '--json',
      '--video', '-m', 'wan3',
      '--ref-video', videoPath,
      'Use Video 1 as loose motion guidance for a new shot.'
    ], {
      FFPROBE_PATH: fakeFfprobe,
      SOGNI_ALLOW_UNSAFE_API_BASE_URL: '1',
    });

    assert.equal(exitCode, 1, stderr);
    const payload = JSON.parse(stdout.trim());
    assert.equal(payload.errorCode, 'UNSUPPORTED_MEDIA_TYPE');
    assert.match(payload.error, /video\/mp4, video\/quicktime, video\/webm/);
    assert.deepEqual(requests.filter(item => /\/(uploadUrl|downloadUrl)/.test(item.url)).map(item => item.url), []);
    assert.deepEqual(requests.filter(item => item.url.startsWith('/test-upload/')).map(item => item.url), []);
  });
});

test('wan3 r2v forwards loose images with the unified model id', () => {
  const { exitCode, state, stderr } = runCli([
    '--video', '-m', 'wan3', '--workflow', 'r2v',
    '-c', 'https://example.com/identity.png',
    '-c', 'https://example.com/wardrobe.png',
    'Use Image 1 for identity and Image 2 for wardrobe.'
  ]);
  assert.equal(exitCode, 0, stderr);
  assert.equal(state.lastVideoProject.modelId, 'wan3.0-video');
  assert.deepEqual(state.lastVideoProject.referenceImageUrls, [
    'https://example.com/identity.png',
    'https://example.com/wardrobe.png',
  ]);
  assert.equal(state.lastVideoProject.referenceImage, undefined);
  assert.equal(state.lastVideoProject.autoResizeVideoAssets, undefined);
});

test('wan3 validates its resolution, sampling, and int31 seed contract', () => {
  expectCliError(
    ['--video', '-m', 'wan3', '--target-resolution', '2160', 'Too large.'],
    'must be 480, 720, or 1080'
  );
  expectCliError(
    ['--video', '-m', 'wan3', '--steps', '20', 'No sampling override.'],
    'vendor-managed sampling settings'
  );
  expectCliError(
    ['--video', '-m', 'wan3', '--seed', '2147483648', 'Seed out of range.'],
    'must be an integer from 0 through 2147483647'
  );
});

// Wan 3 tests that must see the pinned client's real size envelope: the stub's
// legacy fallback hid the 1536 clamp that cut every 1080p request to 720p.
function runWan3Cli(args, envOverrides = {}) {
  return runCli(args, { SOGNI_AGENT_TEST_REAL_VIDEO_DIMENSION_RULES: '1', ...envOverrides });
}

function canvasOf(state) {
  return [state.lastVideoProject.width, state.lastVideoProject.height];
}

test('wan3 sends Alibaba exact sizes for each requested resolution and ratio', () => {
  const cases = [
    [['--target-resolution', '1080'], [1920, 1080]],
    [['--target-resolution', '1080', '--wan3-ratio', '9:16'], [1080, 1920]],
    [['--target-resolution', '1080', '--wan3-ratio', '4:3'], [1440, 1080]],
    [['--target-resolution', '1080', '--wan3-ratio', '1:1'], [1080, 1080]],
    [['--target-resolution', '720', '--wan3-ratio', '3:4'], [720, 960]],
    [['--target-resolution', '480'], [854, 480]],
    [['--target-resolution', '480', '--wan3-ratio', '9:16'], [480, 854]],
    // The default stays 720p, the size CLI renders were already priced at.
    [[], [1280, 720]],
    [['--wan3-ratio', '9:16'], [720, 1280]],
  ];
  for (const model of ['wan3', 'wan3-enhanced']) {
    for (const [flags, expected] of cases) {
      const { exitCode, state, stderr } = runWan3Cli([
        '--video', '-m', model, ...flags, 'A presenter walks through a detailed workshop.'
      ]);
      assert.equal(exitCode, 0, stderr);
      assert.deepEqual(canvasOf(state), expected, `${model} ${flags.join(' ') || '(defaults)'}`);
      assert.doesNotMatch(stderr, /Auto-adjusted video dimensions/);
    }
  }
});

test('wan3 keeps an explicit 1080p size instead of clamping it to 1536', () => {
  const { exitCode, state, stderr } = runWan3Cli([
    '--video', '-m', 'wan3', '-w', '1080', '-h', '1920', 'A vertical presenter clip.'
  ]);
  assert.equal(exitCode, 0, stderr);
  assert.deepEqual(canvasOf(state), [1080, 1920]);
  assert.doesNotMatch(stderr, /Auto-adjusted video dimensions/);
});

test('wan3 estimates price the exact canvas the render will send', () => {
  const { exitCode, state, stderr } = runWan3Cli([
    '--video', '-m', 'wan3', '--target-resolution', '1080', '--wan3-ratio', '9:16',
    '--estimate-video-cost', '--json', 'A vertical presenter clip.'
  ]);
  assert.equal(exitCode, 0, stderr);
  assert.equal(state.lastEstimateVideoCost.width, 1080);
  assert.equal(state.lastEstimateVideoCost.height, 1920);
  assert.equal(state.lastVideoProject, null, 'An estimate must not submit a render');
});

test('PixVerse quotes 10s at 720p with 24 fps and no sampling controls', () => {
  const result = runWan3Cli(['--video', '--estimate-video-cost', '-m', 'pixverse-v7', '--duration', '10', '-w', '1280', '-h', '720']);
  assert.equal(result.exitCode, 0, result.stderr);
  const params = result.state.lastEstimateVideoCost;
  assert.deepEqual([params.modelId, params.width, params.height, params.fps, params.duration], ['pixverse-v7', 1280, 720, 24, 10]);
  assert.equal(Object.hasOwn(params, 'steps'), false);
  assert.equal(result.state.lastVideoProject, null);
});

test('PixVerse aliases preserve the model, exact canvases, Premium Spark, seed and audio', () => {
  for (const [model, flags, dimensions] of [
    ['pixverse', [], [1280, 720]],
    ['pixverse7', ['--target-resolution', '480p', '--video-ratio', '21:9'], [992, 432]],
    ['pixversev7', ['--video-ratio', '2:3'], [800, 1200]],
    ['pixverse-7', ['--target-resolution', '1080', '--video-ratio', '21:9'], [2240, 960]],
    ['pixverse-video', ['--target-resolution', '2K', '--video-ratio', '9:16'], [1440, 2560]],
  ]) {
    const result = runWan3Cli(['--video', '-m', model, '--token-type', 'sogni', '--seed', '0', ...flags, 'A dancer spins.']);
    assert.equal(result.exitCode, 0, result.stderr);
    const request = result.state.lastVideoProject;
    assert.equal(request.modelId, 'pixverse-v7');
    assert.deepEqual(canvasOf(result.state), dimensions);
    assert.deepEqual([request.duration, request.fps, request.seed, request.tokenType, request.generateAudio], [5, 24, 0, 'spark', true]);
    for (const field of ['negativePrompt', 'promptExtend', 'steps', 'guidance', 'sampler', 'scheduler', 'referenceTaskType']) {
      assert.equal(Object.hasOwn(request, field), false, field);
    }
  }
});

test('PixVerse separates a single opening image from Fusion images', () => {
  const opening = runWan3Cli(['--video', '-m', 'pixverse', '--ref', SCREENSHOT_FIXTURE, '--duration', '3', '--no-generate-audio', 'Tilt up.']);
  assert.equal(opening.exitCode, 0, opening.stderr);
  assert.ok(opening.state.lastVideoProject.referenceImage);
  assert.equal(opening.state.lastVideoProject.generateAudio, false);
  const urls = ['https://example.com/a.png', 'https://example.com/b.png'];
  const fusion = runWan3Cli(['--video', '-m', 'pixverse', '-c', urls[0], '-c', urls[1], '--duration', '60', '@Image1 wears the jacket from @Image2 throughout.']);
  assert.equal(fusion.exitCode, 0, fusion.stderr);
  assert.deepEqual(fusion.state.lastVideoProject.referenceImageUrls, urls);
  assert.equal(fusion.state.lastVideoProject.duration, 60);
});

function pixverseReferences() {
  const dir = makeTempHome('pixverse-');
  const probe = join(dir, 'probe');
  const setDuration = (duration, container = duration, streams = [{ duration }]) => writeFileSync(probe,
    `#!/usr/bin/env node
const selector = process.argv[process.argv.indexOf('-select_streams') + 1];
const expected = process.argv.at(-1).endsWith('.mp3') ? 'a:0' : 'v:0';
const streams = selector === expected && process.argv.some(arg => arg.includes('stream=duration'))
  ? ${JSON.stringify(streams)} : [];
console.log(JSON.stringify({format:{duration:${container}}, streams}));
`, { mode: 0o755 });
  const video = join(dir, 'clip.mp4'), audio = join(dir, 'track.mp3');
  writeFileSync(video, Buffer.from([0, 0, 0, 24, 102, 116, 121, 112, 105, 115, 111, 109]));
  writeFileSync(audio, Buffer.from([73, 68, 51, 3, 0, 0, 0, 0, 0, 0]));
  return { video, audio, probe, setDuration };
}

test('PixVerse renders without a prompt only for audio-only Fusion', async () => {
  const { audio, video, probe, setDuration } = pixverseReferences();
  setDuration(5);
  const args = ['--video', '-m', 'pixverse', '--ref-audio', audio];
  await withTestApiServer(async apiBaseUrl => {
    const render = await runCliAsync([...args, '--api-base-url', apiBaseUrl],
      { FFPROBE_PATH: probe, SOGNI_ALLOW_UNSAFE_API_BASE_URL: '1' });
    assert.equal(render.exitCode, 0, render.stderr);
    const project = render.state.lastVideoProject;
    assert.equal(project.positivePrompt, '');
    assert.match(project.referenceAudioUrls[0], /test-upload\/referenceAudio\//);
    const { validateProjectConfig } = createRequire(import.meta.url)('@sogni-ai/sogni-intelligence-client');
    validateProjectConfig({ ...project, type: 'video' });
  });
  for (const extra of [['-c', SCREENSHOT_FIXTURE], ['--ref-video', video]]) {
    const mixed = runWan3Cli([...args, ...extra, '   '], { FFPROBE_PATH: probe, SOGNI_API_BASE_URL: 'http://127.0.0.1:9' });
    assert.notEqual(mixed.exitCode, 0);
    assert.match(mixed.stderr, /prompt/i);
    assert.ok(!mixed.state?.lastEstimateVideoCost && !mixed.state?.lastVideoProject);
  }
});

test('PixVerse bills the selected stream and tolerates padded containers', () => {
  const { video, audio, probe, setDuration } = pixverseReferences();
  const args = ['--video', '-m', 'pixverse', '--estimate-video-cost', '--duration', '5'];
  const env = { FFPROBE_PATH: probe, SOGNI_AGENT_TEST_VIDEO_FIXTURE_PATH: video };
  for (const [source, seconds, billed] of [
    [video, 5, 5], ['https://example.com/sogni-agent-test-reference.mp4', 30, 30],
    [video, 2.999, 3], [video, 30.001, 30]
  ]) {
    setDuration(seconds, seconds + 0.023);
    const result = runWan3Cli([...args, '--ref-video', source], env);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.state.lastEstimateVideoCost.referenceVideoDurationSeconds, billed);
  }
  setDuration(30, 30.023);
  const result = runWan3Cli([...args, '--ref-audio', audio], env);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.state.lastEstimateVideoCost.referenceVideoDurationSeconds, undefined);
});

test('PixVerse falls back to container duration only if the requested stream exists', () => {
  const { video, probe, setDuration } = pixverseReferences();
  const args = ['--video', '-m', 'pixverse', '--estimate-video-cost', '--ref-video', video];
  setDuration('N/A', 5.023);
  const fallback = runWan3Cli(args, { FFPROBE_PATH: probe });
  assert.equal(fallback.exitCode, 0, fallback.stderr);
  assert.equal(fallback.state.lastEstimateVideoCost.referenceVideoDurationSeconds, 6);
  setDuration(null, 5, []);
  const missing = runWan3Cli(args, { FFPROBE_PATH: probe });
  assert.notEqual(missing.exitCode, 0);
  assert.match(missing.stderr, /duration/i);
  assert.ok(!missing.state?.lastEstimateVideoCost);
});

test('PixVerse Fusion probes inputs before billing, rounds video seconds once and allows audio alone', async () => {
  const { video, audio, probe, setDuration } = pixverseReferences();
  setDuration(3.2);
  const args = ['--video', '-m', 'pixverse', '--estimate-video-cost', '--duration', '10', '--ref-audio', audio];
  const combined = [...args, '--ref-video', video, '--ref-video', video];
  const quote = runWan3Cli(combined, { FFPROBE_PATH: probe });
  assert.equal(quote.exitCode, 0, quote.stderr);
  assert.equal(quote.state.lastEstimateVideoCost.referenceVideoDurationSeconds, 7);
  assert.equal(quote.state.lastEstimateVideoCost.referenceVideoCount, 2);
  const audioOnly = runWan3Cli(args, { FFPROBE_PATH: probe });
  assert.equal(audioOnly.exitCode, 0, audioOnly.stderr);
  assert.equal(audioOnly.state.lastEstimateVideoCost.referenceVideoDurationSeconds, undefined);
  await withTestApiServer(async apiBaseUrl => {
    const render = await runCliAsync([
      '--video', '-m', 'pixverse-v7', '--api-base-url', apiBaseUrl, '-c', 'https://example.com/place.png',
      '--ref-video', video, '--ref-audio', audio, 'Use @Image1 as the setting. Match @Video1 to @Audio1 precisely.'
    ], { FFPROBE_PATH: probe, SOGNI_ALLOW_UNSAFE_API_BASE_URL: '1' });
    assert.equal(render.exitCode, 0, render.stderr);
    const project = render.state.lastVideoProject;
    assert.deepEqual(project.referenceImageUrls, ['https://example.com/place.png']);
    assert.match(project.referenceVideoUrls[0], /^https:\/\/cdn\.sogni\.ai\/test-upload\/referenceVideo\//);
    assert.match(project.referenceAudioUrls[0], /^https:\/\/cdn\.sogni\.ai\/test-upload\/referenceAudio\//);
    assert.ok(!project.referenceImage && !project.referenceTaskType);
  });
  for (const seconds of ['2.99', '15.1', '31']) {
    setDuration(seconds);
    const invalid = runWan3Cli(combined, { FFPROBE_PATH: probe });
    assert.notEqual(invalid.exitCode, 0);
    assert.match(invalid.stderr, /3-30 seconds/);
    assert.ok(!invalid.state?.lastEstimateVideoCost);
  }
});

test('PixVerse preflight uses the same payable Spark price as --quote', () => {
  const args = ['--video', '-m', 'pixverse', '--duration', '5', '--json', 'Pan left.'];
  const env = {
    SOGNI_AGENT_TEST_BALANCE_JSON: JSON.stringify({ spark: 85, premiumSpark: 85 }),
    SOGNI_AGENT_TEST_ESTIMATE_JSON: JSON.stringify({ spark: '90' }),
    SOGNI_AGENT_TEST_SUBSCRIPTION_JSON: JSON.stringify({ active: true, frontierDiscountBps: 1000 })
  };
  const quote = runWan3Cli(['--quote', ...args], env);
  assert.equal(quote.exitCode, 0, quote.stderr);
  assert.equal(JSON.parse(quote.stdout).memberPrice.spark, 81);
  const render = runWan3Cli(args, env);
  assert.equal(render.exitCode, 0, render.stdout);
  assert.equal(render.state.lastVideoProject.tokenType, 'spark');
  const short = runWan3Cli(args, { ...env, SOGNI_AGENT_TEST_BALANCE_JSON: '{"spark":100,"premiumSpark":80}' });
  assert.notEqual(short.exitCode, 0);
  assert.equal(JSON.parse(short.stdout).errorDetails.required, 81);
  assert.ok(!short.state?.lastVideoProject);
  const inactive = runWan3Cli(args, { ...env, SOGNI_AGENT_TEST_SUBSCRIPTION_JSON: '{"active":false}' });
  assert.notEqual(inactive.exitCode, 0);
  assert.equal(JSON.parse(inactive.stdout).errorDetails.required, 90);
});

test('PixVerse leaves membership eligibility to Socket if the subscription lookup fails', () => {
  const result = runWan3Cli(['--video', '-m', 'pixverse', 'Pan left.'], {
    SOGNI_AGENT_TEST_BALANCE_JSON: '{"spark":85,"premiumSpark":85}',
    SOGNI_AGENT_TEST_ESTIMATE_JSON: '{"spark":90}',
    SOGNI_AGENT_TEST_SUBSCRIPTION_ERROR: 'offline'
  });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.state.lastEstimateVideoCost.modelId, 'pixverse-v7');
  assert.equal(result.state.lastVideoProject.modelId, 'pixverse-v7');
});

test('PixVerse stops before upload or paid submission when the estimate fails', async () => {
  await withTestApiServer(async (apiBaseUrl, requests) => {
    const result = await runCliAsync([
      '--video', '-m', 'pixverse', '--api-base-url', apiBaseUrl, '-c', SCREENSHOT_FIXTURE, '--json', 'Pan left.'
    ], { SOGNI_ALLOW_UNSAFE_API_BASE_URL: '1', SOGNI_AGENT_TEST_VIDEO_COST_ERROR: 'estimate unavailable' });
    assert.notEqual(result.exitCode, 0);
    assert.equal(JSON.parse(result.stdout).errorCode, 'QUOTE_UNAVAILABLE');
    assert.match(result.stdout, /PixVerse.*estimate unavailable/i);
    assert.ok(!result.state?.lastVideoProject);
    assert.deepEqual(requests, []);
  });
});

test('PixVerse requires a valid estimate even when the balance is unavailable', () => {
  for (const spark of ['0x5a', null, 0, -1, 'not a price', '90oops']) {
    const result = runWan3Cli(['--video', '-m', 'pixverse', 'Pan left.'], {
      SOGNI_AGENT_TEST_BALANCE_JSON: '{}', SOGNI_AGENT_TEST_ESTIMATE_JSON: JSON.stringify({ spark })
    });
    assert.notEqual(result.exitCode, 0);
    assert.match(result.stderr, /PixVerse.*(quote|estimate)/i);
    assert.ok(!result.state?.lastVideoProject);
  }
});

test('HappyWan keeps its best-effort video estimate on render', () => {
  const result = runWan3Cli(['--video', '-m', 'happywan', 'Pan left.'], {
    SOGNI_AGENT_TEST_VIDEO_COST_ERROR: 'estimate unavailable'
  });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.match(result.stderr, /Warning: Could not estimate video cost \(estimate unavailable\)/);
  assert.equal(result.state.lastVideoProject.modelId, 'happywan');
});

for (const [frames, seconds] of [[120, 5], [121, 5], [132, 6], [48, 3], [1500, 60]]) {
  test(`PixVerse reports ${frames} frames as ${seconds}s in estimates, quotes and renders`, async () => {
    const args = ['--video', '-m', 'pixverse', '--frames', String(frames), '--json', 'Pan left.'];
    for (const flags of [['--estimate-video-cost'], ['--quote'], []]) {
      const result = runWan3Cli([...flags, ...args]);
      assert.equal(result.exitCode, 0, result.stderr || result.stdout);
      const output = JSON.parse(result.stdout);
      assert.equal((output.settings ?? output).duration, seconds);
      const estimate = result.state.lastEstimateVideoCost;
      if (frames === 120 || frames === 121) assert.equal(estimate.frames, frames);
      if (!flags.length) {
        const { SogniClientWrapper } = createRequire(import.meta.url)('@sogni-ai/sogni-intelligence-client');
        const wrapper = new SogniClientWrapper({ apiKey: 'test-api-key', autoConnect: false });
        wrapper.ensureConnected = async () => {};
        wrapper.client = { projects: { estimateVideoCost: async params => params } };
        const sdk = await wrapper.estimateVideoCost(estimate);
        assert.equal(sdk.frames, result.state.lastVideoProject.frames);
        assert.equal(sdk.duration, seconds);
      }
    }
  });
}

test('PixVerse preserves explicit canvases and supported ratio overrides', () => {
  for (const [width, height, ratio, flags] of [
    [1000, 1000, '1:1', []], [1280, 720, '1:1', ['--video-ratio', '1:1']],
    [901, 1400, '2:3', []], [2940, 1260, '21:9', []]
  ]) {
    const result = runWan3Cli(['--video', '-m', 'pixverse', '-w', String(width), '-h', String(height), ...flags, 'Pan left.']);
    assert.equal(result.exitCode, 0, result.stderr);
    const estimate = result.state.lastEstimateVideoCost;
    assert.deepEqual([estimate.width, estimate.height], [width, height]);
    assert.deepEqual(canvasOf(result.state), [width, height]);
    assert.equal(result.state.lastVideoProject.ratio, ratio);
  }
});

test('PixVerse uses the server canvas to infer a ratio after clamping', () => {
  const result = runWan3Cli(['--video', '-m', 'pixverse', '-w', '600', '-h', '200', 'Pan left.']);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.state.lastVideoProject.ratio, '4:3');
  assert.deepEqual(canvasOf(result.state), [600, 432]);
});

test('PixVerse moderation identifies the selected model without suggesting a filter override', () => {
  const result = runWan3Cli(['--video', '-m', 'pixverse', '--json', 'A dancer spins.'], {
    SOGNI_AGENT_TEST_VIDEO_PROJECT_ERROR: 'The content policy blocked this request.'
  });
  assert.notEqual(result.exitCode, 0);
  assert.match(result.stdout, /pixverse_content_policy/);
  assert.doesNotMatch(result.stdout, /Seedance|HappyWan|--no-filter/);
});

test('PixVerse refuses unsupported or out-of-range options before quoting or submitting', () => {
  for (const flags of [
    ['-m', 'pixverse-v7-uncensored'], ['--ref-end', 'end.png'], ['--ref', 'frame.png', '-c', 'other.png'], ['--workflow', 'v2v'],
    ['--ref', 'one.png', '--ref', 'two.png'], ['--ref', 'one.png', '--ref-audio', 'track.mp3'],
    ['--video-ratio', 'adaptive', '-w', '1000', '-h', '1000'],
    ['--output-format', 'mov'], ['--return-last-frame'], ['--reference-task-type', 'edit'],
    ['--seedance-task-type', 'extend'], ['--negative-prompt', 'blur'], ['--expand-prompt'], ['--lora', 'x'],
    ['--duration', '61'], ['--duration', '2'], ['--duration', '5.5'], ['--fps', '16'], ['--frames', '-1'],
    ['--steps', '20'], ['--guidance', '4'], ['--sampler', 'euler'], ['--scheduler', 'simple'],
    ['--video-ratio', 'adaptive'], ['--target-resolution', '2160'], ['--seed', '2147483648'],
    Array(31).fill(['-c', 'ref.png']).flat(), Array(6).fill(['--ref-video', 'clip.mp4']).flat(),
    Array(6).fill(['--ref-audio', 'track.mp3']).flat(), ['x'.repeat(20001)],
  ]) {
    const result = runWan3Cli(['--video', '-m', 'pixverse', '--estimate-video-cost', ...flags, 'A dancer spins.']);
    assert.notEqual(result.exitCode, 0, flags[0].slice(0, 32));
    assert.ok(!result.state?.lastEstimateVideoCost && !result.state?.lastVideoProject);
    assert.match(result.stderr, /PixVerse|requires|supported|must be|only|invalid/i);
  }
});

test('happywan and happywan-prime resolve aliases, Spark-only billing, 24fps, 2-45s, mov, and returnLastFrame', () => {
  const std = runWan3Cli([
    '--video', '--token-type', 'sogni',
    '-m', 'happy-wan',
    '--duration', '45',
    '--output-format', 'mov',
    '--return-last-frame',
    '--no-generate-audio',
    'A traveler walks down a sunlit alley.'
  ]);
  assert.equal(std.exitCode, 0, std.stderr);
  assert.equal(std.state.lastVideoProject.modelId, 'happywan');
  assert.equal(std.state.lastVideoProject.tokenType, 'spark');
  assert.equal(std.state.lastVideoProject.fps, 24);
  assert.equal(std.state.lastVideoProject.duration, 45);
  assert.equal(std.state.lastVideoProject.width, 1920);
  assert.equal(std.state.lastVideoProject.height, 1080);
  assert.equal(std.state.lastVideoProject.outputFormat, 'mov');
  assert.equal(std.state.lastVideoProject.returnLastFrame, true);
  assert.equal(std.state.lastVideoProject.generateAudio, false);
  assert.equal(Object.hasOwn(std.state.lastVideoProject, 'negativePrompt'), false);
  assert.equal(Object.hasOwn(std.state.lastVideoProject, 'steps'), false);
  assert.equal(Object.hasOwn(std.state.lastVideoProject, 'guidance'), false);

  const prime = runWan3Cli([
    '--video', '-m', 'happywan-fast',
    '--duration', '12',
    'A courier sprints through a rain-soaked neon street.'
  ]);
  assert.equal(prime.exitCode, 0, prime.stderr);
  assert.equal(prime.state.lastVideoProject.modelId, 'happywan-prime');
  assert.equal(prime.state.lastVideoProject.fps, 24);
  assert.equal(prime.state.lastVideoProject.duration, 12);
  assert.equal(prime.state.lastVideoProject.generateAudio, true);
});

test('happywan sends exact Alibaba constant-area dimensions for every resolution tier and ratio including 21:9', () => {
  const cases = [
    [[], [1920, 1080]],
    [['--target-resolution', '1080', '--video-ratio', '21:9'], [2206, 946]],
    [['--target-resolution', '1080', '--video-ratio', '4:3'], [1664, 1248]],
    [['--target-resolution', '1080', '--video-ratio', '1:1'], [1440, 1440]],
    [['--target-resolution', '720', '--video-ratio', '21:9'], [1470, 630]],
    [['--target-resolution', '720', '--video-ratio', '3:4'], [834, 1112]],
    [['--target-resolution', '480', '--video-ratio', '21:9'], [992, 432]],
    [['--target-resolution', '480', '--video-ratio', '1:1'], [640, 640]],
    [['--target-resolution', '480', '--video-ratio', '9:16'], [480, 854]],
  ];
  for (const model of ['happywan', 'happywan-prime']) {
    for (const [flags, expected] of cases) {
      const { exitCode, state, stderr } = runWan3Cli([
        '--video', '-m', model, ...flags, 'A wide cinematic cityscape at sunrise.'
      ]);
      assert.equal(exitCode, 0, stderr);
      assert.deepEqual(canvasOf(state), expected, `${model} ${flags.join(' ') || '(defaults)'}`);
      assert.doesNotMatch(stderr, /Auto-adjusted video dimensions/);
    }
  }
});

test('happywan forwards loose references and referenceTaskType while enforcing validation limits', () => {
  const refRun = runWan3Cli([
    '--video', '-m', 'happywan', '--workflow', 'r2v',
    '-c', 'https://example.com/identity.png',
    '-c', 'https://example.com/wardrobe.png',
    'Image 1 is the actor and Image 2 is the wardrobe.'
  ]);
  assert.equal(refRun.exitCode, 0, refRun.stderr);
  assert.equal(refRun.state.lastVideoProject.modelId, 'happywan');
  assert.equal(refRun.state.lastVideoProject.referenceTaskType, 'reference');
  assert.deepEqual(refRun.state.lastVideoProject.referenceImageUrls, [
    'https://example.com/identity.png',
    'https://example.com/wardrobe.png',
  ]);

  expectCliError(
    ['--video', '-m', 'happywan', '--fps', '30', 'Wrong fps.'],
    'fixed at 24 fps'
  );
  expectCliError(
    ['--video', '-m', 'happywan', '--duration', '46', 'Too long.'],
    'whole number from 2 through 45 seconds'
  );
  expectCliError(
    ['--video', '-m', 'happywan', '--target-resolution', '2160', 'Too large.'],
    'must be 480, 720, or 1080'
  );
  expectCliError(
    ['--video', '-m', 'happywan', '--smart-duration', 'Smart duration not supported.'],
    'Wan 3 controls are supported only'
  );
  expectCliError(
    ['--video', '-m', 'happywan', '--reference-task-type', 'edit', 'Missing source video.'],
    'requires at least one --ref-video'
  );
  expectCliError(
    [
      '--video', '-m', 'happywan',
      '--reference-task-type', 'extend',
      '--ref-video', 'https://example.com/source.mp4',
      '-c', 'https://example.com/style.png',
      'Extend Video 1 with Image 1.'
    ],
    'HappyWan extend accepts reference videos only'
  );
  expectCliError(
    [
      '--video', '-m', 'happywan',
      '--reference-task-type', 'extend',
      '--ref-video', 'https://example.com/source.mp4',
      '--ref-audio', 'https://example.com/track.mp3',
      'Extend Video 1 with Audio 1.'
    ],
    'HappyWan extend accepts reference videos only'
  );
  const tempDir = mkdtempSync(join(tmpdir(), 'sogni-agent-happywan-extend-'));
  try {
    const sampleVideo = join(tempDir, 'source.mp4');
    const sampleAudio = join(tempDir, 'track.mp3');
    const fakeFfprobe = join(tempDir, 'fake-ffprobe.mjs');
    writeFileSync(sampleVideo, Buffer.from([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d]));
    writeFileSync(sampleAudio, Buffer.from([0x49, 0x44, 0x33, 0x03, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00]));
    writeFileSync(
      fakeFfprobe,
      "#!/usr/bin/env node\nconsole.log(JSON.stringify({ streams: [{ avg_frame_rate: '24/1', r_frame_rate: '24/1' }], format: { format_name: 'mp4', duration: '5' } }));\n"
    );
    chmodSync(fakeFfprobe, 0o755);

    const editWithMediaRun = runWan3Cli([
      '--video', '-m', 'happywan',
      '--reference-task-type', 'edit',
      '--ref-video', sampleVideo,
      '-c', 'https://example.com/style.png',
      '--ref-audio', sampleAudio,
      '--estimate-video-cost', '--json',
      'Edit Video 1 using Image 1 and Audio 1.'
    ], { FFPROBE_PATH: fakeFfprobe });
    assert.equal(editWithMediaRun.exitCode, 0, `${editWithMediaRun.stderr}\n${editWithMediaRun.stdout}`);
    assert.equal(editWithMediaRun.state.lastEstimateVideoCost.referenceTaskType, 'edit');
    const extendVideoOnlyRun = runWan3Cli([
      '--video', '-m', 'happywan',
      '--reference-task-type', 'extend',
      '--ref-video', sampleVideo,
      '--estimate-video-cost', '--json',
      'Extend Video 1 smoothly.'
    ], { FFPROBE_PATH: fakeFfprobe });
    assert.equal(extendVideoOnlyRun.exitCode, 0, `${extendVideoOnlyRun.stderr}\n${extendVideoOnlyRun.stdout}`);
    assert.equal(extendVideoOnlyRun.state.lastEstimateVideoCost.referenceTaskType, 'extend');
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
  }
  expectCliError(
    ['--video', '-m', 'happywan', '--workflow', 'i2v', '--ref', SCREENSHOT_FIXTURE, '-c', SCREENSHOT_FIXTURE, 'No mixing.'],
    'first/last-frame anchors cannot be combined with loose'
  );
  expectCliError([
    '--video', '-m', 'happywan', '--workflow', 'r2v',
    ...Array.from({ length: 51 }).flatMap((_, i) => ['-c', `https://example.com/${i}.png`]),
    'Too many images.'
  ], 'at most 50 reference images');
  expectCliError(
    ['--video', '-m', 'happywan', '--steps', '20', 'No steps.'],
    'vendor-managed sampling settings'
  );
  expectCliError(
    ['--video', '-m', 'happywan', '--seed', '2147483648', 'Seed out of range.'],
    'must be an integer from 0 through 2147483647'
  );
});

test('happywan derives project ratio from explicit -w/-h and prompt aspect ratio, forwards referenceTaskType in estimates, and allows last-frame-only I2V', () => {
  // Explicit -w/-h derives nearest ratio instead of unconditionally sending adaptive
  const explicitVertical = runWan3Cli([
    '--video', '-m', 'happywan', '-w', '1080', '-h', '1920',
    'A vertical neon street scene.'
  ]);
  assert.equal(explicitVertical.exitCode, 0, explicitVertical.stderr);
  assert.equal(explicitVertical.state.lastVideoProject.width, 1080);
  assert.equal(explicitVertical.state.lastVideoProject.height, 1920);
  assert.equal(explicitVertical.state.lastVideoProject.ratio, '9:16');

  // Prompt-specified 21:9 derives ratio '21:9' and exact 2206x946 canvas
  const promptWide = runWan3Cli([
    '--video', '-m', 'happywan-prime',
    'A 21:9 widescreen video of a desert highway at sunset'
  ]);
  assert.equal(promptWide.exitCode, 0, promptWide.stderr);
  assert.deepEqual(canvasOf(promptWide.state), [2206, 946]);
  assert.equal(promptWide.state.lastVideoProject.ratio, '21:9');

  // Explicit --video-ratio adaptive stays adaptive even with prompt ratio hints
  const explicitAdaptive = runWan3Cli([
    '--video', '-m', 'happywan', '--video-ratio', 'adaptive',
    'A 21:9 widescreen video of a desert highway at sunset'
  ]);
  assert.equal(explicitAdaptive.exitCode, 0, explicitAdaptive.stderr);
  assert.equal(explicitAdaptive.state.lastVideoProject.ratio, 'adaptive');

  // Last-frame-only I2V (--ref-end without --ref) is accepted cleanly
  const lastFrameOnly = runWan3Cli([
    '--video', '-m', 'happywan', '--ref-end', SCREENSHOT_FIXTURE,
    'Build cleanly toward the supplied closing frame.'
  ]);
  assert.equal(lastFrameOnly.exitCode, 0, lastFrameOnly.stderr);
  assert.equal(lastFrameOnly.state.lastVideoProject.modelId, 'happywan');
  assert.equal(lastFrameOnly.state.lastVideoProject.referenceImage, undefined);
  assert.ok(lastFrameOnly.state.lastVideoProject.referenceImageEnd);

  // --estimate-video-cost forwards referenceTaskType for HappyWan edit billing
  const editEstimate = runWan3Cli([
    '--video', '-m', 'happywan', '--workflow', 'r2v',
    '--reference-task-type', 'reference',
    '-c', 'https://example.com/subject.png',
    '--estimate-video-cost', '--json',
    'Use Image 1 as the subject.'
  ]);
  assert.equal(editEstimate.exitCode, 0, `${editEstimate.stderr}\n${editEstimate.stdout}`);
  assert.equal(editEstimate.state.lastEstimateVideoCost.referenceTaskType, 'reference');
});

test('happywan-uncensored and happywan-prime-uncensored resolve all aliases, enforce parity, omit wire seed, and resolve prompt guides', () => {
  const stdAliases = [
    'happywan-uncensored',
    'happy-wan-uncensored',
    'happywan-1.0-uncensored',
    'happywan-spicy',
    'happywan-video-uncensored',
    'happywan-standard-uncensored',
  ];
  for (const alias of stdAliases) {
    const res = runWan3Cli([
      '--video', '--token-type', 'sogni',
      '-m', alias,
      '--duration', '45',
      '--video-ratio', '21:9',
      '--output-format', 'mov',
      '--return-last-frame',
      '--seed', '12345',
      'A nocturnal alley lit by warm neon.'
    ]);
    assert.equal(res.exitCode, 0, `${alias}: ${res.stderr}`);
    assert.equal(res.state.lastVideoProject.modelId, 'happywan-uncensored', alias);
    assert.equal(res.state.lastVideoProject.tokenType, 'spark', alias);
    assert.equal(res.state.lastVideoProject.fps, 24, alias);
    assert.equal(res.state.lastVideoProject.duration, 45, alias);
    assert.deepEqual(canvasOf(res.state), [2206, 946], alias);
    assert.equal(res.state.lastVideoProject.outputFormat, 'mov', alias);
    assert.equal(res.state.lastVideoProject.returnLastFrame, true, alias);
    assert.equal(res.state.lastVideoProject.generateAudio, true, alias);
    assert.equal(Object.hasOwn(res.state.lastVideoProject, 'seed'), false, `${alias} must omit seed on wire`);
    assert.equal(Object.hasOwn(res.state.lastVideoProject, 'negativePrompt'), false, alias);
  }

  const primeAliases = [
    'happywan-prime-uncensored',
    'happy-wan-prime-uncensored',
    'happywan-fast-uncensored',
    'happywan-turbo-uncensored',
    'happywan-1.0-prime-uncensored',
    'happywan-prime-spicy',
  ];
  for (const alias of primeAliases) {
    const res = runWan3Cli([
      '--video', '-m', alias,
      '--workflow', 'r2v',
      '--reference-task-type', 'reference',
      '-c', 'https://example.com/subject.png',
      '--duration', '12',
      'Image 1 stands in a dimly lit hall.'
    ]);
    assert.equal(res.exitCode, 0, `${alias}: ${res.stderr}`);
    assert.equal(res.state.lastVideoProject.modelId, 'happywan-prime-uncensored', alias);
    assert.equal(res.state.lastVideoProject.referenceTaskType, 'reference', alias);
    assert.equal(res.state.lastVideoProject.fps, 24, alias);
    assert.equal(res.state.lastVideoProject.duration, 12, alias);
    assert.equal(Object.hasOwn(res.state.lastVideoProject, 'seed'), false, `${alias} must omit seed on wire`);
  }

  // Standard happywan and happywan-prime also omit seed on the wire (DashScope ignores seed)
  // and do not print the misleading "Using prompt-hash seed" log line.
  for (const existingModel of ['happywan', 'happywan-prime']) {
    const existingWithSeed = runWan3Cli([
      '--video', '-m', existingModel,
      '--seed', '12345',
      'A sunlit courtyard with fountains.'
    ]);
    assert.equal(existingWithSeed.exitCode, 0, existingWithSeed.stderr);
    assert.equal(Object.hasOwn(existingWithSeed.state.lastVideoProject, 'seed'), false, `${existingModel} omits explicit seed on wire`);
    assert.doesNotMatch(existingWithSeed.stderr, /Using prompt-hash seed/, `${existingModel} does not log prompt-hash seed`);

    const existingDefault = runWan3Cli([
      '--video', '-m', existingModel,
      'A sunlit courtyard with fountains.'
    ]);
    assert.equal(existingDefault.exitCode, 0, existingDefault.stderr);
    assert.equal(Object.hasOwn(existingDefault.state.lastVideoProject, 'seed'), false, `${existingModel} omits default seed on wire`);
    assert.doesNotMatch(existingDefault.stderr, /Using prompt-hash seed/, `${existingModel} does not log prompt-hash seed`);
  }

  // prompt-guide works for both uncensored model IDs
  for (const model of ['happywan-uncensored', 'happywan-prime-uncensored']) {
    const guideRun = runCli(['prompt-guide', model, '--mode', 't2v']);
    assert.equal(guideRun.exitCode, 0, `${model} prompt-guide failed: ${guideRun.stderr}`);
    assert.match(guideRun.stdout, /HappyWan/i);
  }

  // Refusal guidance recommends Wan 3 Uncensored before looser-guardrail HappyWan Uncensored and never exposes vendor names
  const modelsDoc = readFileSync(join(process.cwd(), 'references', 'models.md'), 'utf8');
  const hwIdx = modelsDoc.indexOf('HappyWan Uncensored');
  const refusalSection = modelsDoc.slice(hwIdx, modelsDoc.indexOf('## MiniMax H3 models', hwIdx));
  const wan3Rec = refusalSection.indexOf('prefer **Wan 3 Uncensored**');
  const hwVariant = refusalSection.indexOf('**HappyWan Uncensored**');
  assert.ok(wan3Rec > -1 && hwVariant > wan3Rec, 'models.md must recommend Wan 3 Uncensored before looser-guardrail HappyWan Uncensored');
  assert.match(refusalSection, /Image to Video \(I2V\)/);
  assert.match(refusalSection, /reference images, and reference videos/);
  for (const docRel of ['references/models.md', 'references/video-prompting.md', 'SKILL.md', 'README.md', 'llm.txt', 'skills/video_generation.md']) {
    const text = readFileSync(join(process.cwd(), docRel), 'utf8');
    assert.doesNotMatch(text, /miorouter|mtree|strawberry1\.0/i, `${docRel} must not expose vendor names`);
  }
});

test('wan3 image-to-video shapes the canvas to the first frame at the requested resolution', async () => {
  const { default: sharp } = await import('sharp');
  const tmp = mkdtempSync(join(tmpdir(), 'sogni-agent-wan3-frame-'));
  const portrait = join(tmp, 'portrait-832x1216.png');
  const landscape = join(tmp, 'landscape-1280x720.png');
  await sharp({ create: { width: 832, height: 1216, channels: 3, background: { r: 0, g: 0, b: 0 } } }).png().toFile(portrait);
  await sharp({ create: { width: 1280, height: 720, channels: 3, background: { r: 0, g: 0, b: 0 } } }).png().toFile(landscape);

  // Short side is the tier; the long side follows the frame (1216/832 x 1080 = 1578).
  const hd = runWan3Cli(['--video', '-m', 'wan3', '--ref', portrait, '--target-resolution', '1080', 'Animate the first frame.']);
  assert.equal(hd.exitCode, 0, hd.stderr);
  assert.deepEqual(canvasOf(hd.state), [1080, 1578]);

  const standard = runWan3Cli(['--video', '-m', 'wan3', '--ref', portrait, 'Animate the first frame.']);
  assert.equal(standard.exitCode, 0, standard.stderr);
  assert.deepEqual(canvasOf(standard.state), [720, 1052]);

  const wide = runWan3Cli(['--video', '-m', 'wan3', '--ref', landscape, '--target-resolution', '1080', 'Animate the first frame.']);
  assert.equal(wide.exitCode, 0, wide.stderr);
  assert.deepEqual(canvasOf(wide.state), [1920, 1080]);

  // Enhanced may anchor only the last frame; that image shapes the canvas instead.
  const lastOnly = runWan3Cli(['--video', '-m', 'wan3-enhanced', '--ref-end', portrait, '--target-resolution', '1080', 'End on this frame.']);
  assert.equal(lastOnly.exitCode, 0, lastOnly.stderr);
  assert.deepEqual(canvasOf(lastOnly.state), [1080, 1578]);

  // A fixed ratio cannot override the first frame's shape; say so rather than shrink the tier.
  const mismatch = runWan3Cli(['--video', '-m', 'wan3', '--ref', portrait, '--target-resolution', '1080', '--wan3-ratio', '16:9', 'Animate the first frame.']);
  assert.equal(mismatch.exitCode, 0, mismatch.stderr);
  assert.deepEqual(canvasOf(mismatch.state), [1080, 1578]);
  assert.match(mismatch.stderr, /follows the first frame/);

  // A downloaded first frame is measured after download and sized the same way.
  const remote = runWan3Cli(
    ['--video', '-m', 'wan3', '--ref', 'https://example.com/sogni-agent-test-reference.png', '--target-resolution', '1080', 'Animate the first frame.'],
    { SOGNI_AGENT_TEST_MEDIA_FIXTURE_PATH: portrait }
  );
  assert.equal(remote.exitCode, 0, remote.stderr);
  assert.deepEqual(canvasOf(remote.state), [1080, 1578]);
});

test('looping is only supported with i2v workflow', () => {
  expectCliError(['--video', '--workflow', 't2v', '--looping', 'a cat'], '--looping is only supported with i2v workflow.');
});

test('photobooth requires ref image', () => {
  expectCliError(['--photobooth', 'portrait'], '--photobooth requires --ref <face-image>.');
});

test('photobooth cannot be combined with video', () => {
  expectCliError(['--photobooth', '--video', '--ref', 'screenshot.jpg', 'portrait'], '--photobooth cannot be combined with --video.');
});

test('video rejects a lora the catalog does not publish for the model', () => {
  const { exitCode, stderr } = runCli(
    ['--video', '--ref', SCREENSHOT_FIXTURE, '-m', 'minimax-h3-i2v', '--lora', 'foo', 'a cat'],
    { SOGNI_AGENT_TEST_LORA_CATALOG_JSON: JSON.stringify({ data: { loras: [] } }) }
  );

  assert.notEqual(exitCode, 0);
  assert.match(stderr, /Video LoRA "foo" is not published for model/);
});

test('image rejects more than eight ordered LoRAs', () => {
  const args = ['-m', 'krea2_turbo_fp8_scaled'];
  for (let index = 0; index < 9; index += 1) {
    args.push('--lora', `krea2-test-${index}`);
  }
  args.push('a portrait');
  expectCliError(args, 'Image generation supports at most 8 LoRAs per render.');
});

test('DR34ML4Y video LoRA requires compatible LTX I2V and the sensitive-content filter off', () => {
  expectCliError(
    ['--video', '--lora', 'dr34ml4y-v3', 'a mature scene'],
    'requires a supported LTX-2.3 I2V model'
  );
  expectCliError(
    [
      '--video',
      '--ref', SCREENSHOT_FIXTURE,
      '-m', '10eros',
      '--lora', 'dr34ml4y-v3',
      'a mature scene'
    ],
    'LTX-2.3 10Eros is an opt-in mature-theme model and requires --no-filter'
  );
});

test('DR34ML4Y supports regular LTX-2.3 I2V with the filter off', () => {
  const { exitCode, state } = runCli([
    '--video',
    '--ref', SCREENSHOT_FIXTURE,
    '-m', 'ltx23-22b-fp8_i2v',
    '--lora', 'dr34ml4y-v3',
    '--no-filter',
    'Test motion prompt, c0wg1rl'
  ]);

  assert.equal(exitCode, 0);
  assert.equal(state.lastVideoProject.modelId, 'ltx23-22b-fp8_i2v');
  assert.deepEqual(state.lastVideoProject.loras, ['dr34ml4y-v3']);
  assert.deepEqual(state.lastVideoProject.loraStrengths, [1]);
});

// The catalog is the CLI's source of truth for every publicly listed video
// LoRA, so these drive it through the same fixture hook `--list-loras` uses.
const H3_LORA_CATALOG_FIXTURE = JSON.stringify({
  data: {
    loras: [
      {
        loraId: 'h3-realism-people',
        name: 'Realism People',
        modelIds: ['minimax-h3-fl2va-fp8_i2v'],
        ui: { min: 0, max: 2, default: 0.8, nsfw: false, sexual: false }
      },
      {
        loraId: 'h3-mystic-xxx-v4',
        name: 'Mystic X v4',
        modelIds: ['minimax-h3-fl2va-fp8_i2v'],
        ui: { min: 0, max: 1, default: 1, nsfw: true, sexual: true }
      }
    ],
    constraints: { maxPerRequest: 8 }
  }
});

const H3_LORA_ENV = { SOGNI_AGENT_TEST_LORA_CATALOG_JSON: H3_LORA_CATALOG_FIXTURE };

test('MiniMax H3 video LoRAs render at their catalog default strength', () => {
  const { exitCode, state } = runCli([
    '--video',
    '--ref', SCREENSHOT_FIXTURE,
    '-m', 'minimax-h3-i2v',
    '--lora', 'h3-realism-people',
    'r34l1sm, a slow push-in'
  ], H3_LORA_ENV);

  assert.equal(exitCode, 0);
  assert.equal(state.lastVideoProject.modelId, 'minimax-h3-fl2va-fp8_i2v');
  assert.deepEqual(state.lastVideoProject.loras, ['h3-realism-people']);
  // 0.8 from the catalog, not the worker's 1.0 fallback, which for this
  // adapter is already the top of its usable band.
  assert.deepEqual(state.lastVideoProject.loraStrengths, [0.8]);
});

test('an unpublished video LoRA id is rejected with the ids that do exist', () => {
  const { exitCode, stderr } = runCli([
    '--video',
    '--ref', SCREENSHOT_FIXTURE,
    '-m', 'minimax-h3-i2v',
    '--lora', 'h3-realism-ppl',
    'a slow push-in'
  ], H3_LORA_ENV);

  assert.notEqual(exitCode, 0);
  assert.match(stderr, /is not published for model/);
  assert.match(stderr, /h3-realism-people/);
});

test('a mature video LoRA requires the sensitive-content filter off', () => {
  const { exitCode, stderr } = runCli([
    '--video',
    '--ref', SCREENSHOT_FIXTURE,
    '-m', 'minimax-h3-i2v',
    '--lora', 'h3-mystic-xxx-v4',
    'a scene'
  ], H3_LORA_ENV);

  assert.notEqual(exitCode, 0);
  assert.match(stderr, /opt-in mature-theme LoRA and requires --no-filter/);
});

test('DR34ML4Y cannot be stacked with a catalogued video LoRA', () => {
  const { exitCode, stderr } = runCli([
    '--video',
    '--ref', SCREENSHOT_FIXTURE,
    '-m', 'ltx23-22b-fp8_i2v',
    '--lora', 'dr34ml4y-v3',
    '--lora', 'h3-realism-people',
    '--no-filter',
    'a scene'
  ], H3_LORA_ENV);

  assert.notEqual(exitCode, 0);
  assert.match(stderr, /different model families/);
});

test('the installed LTX DR34ML4Y artifact is rejected on WAN models', () => {
  expectCliError(
    [
      '--video',
      '--ref', SCREENSHOT_FIXTURE,
      '-m', 'wan_v2.2-14b-fp8_i2v',
      '--lora', 'dr34ml4y-v3',
      '--no-filter',
      'Test motion prompt'
    ],
    'The separately trained WAN DR34ML4Y artifact is not installed on Sogni'
  );
});

test('10Eros requires the sensitive-content filter off without a LoRA too', () => {
  expectCliError(
    ['--video', '--ref', SCREENSHOT_FIXTURE, '-m', '10eros', 'a mature scene'],
    'LTX-2.3 10Eros is an opt-in mature-theme model and requires --no-filter'
  );
});

test('10Eros alias forwards DR34ML4Y and its default strength for adult I2V', () => {
  const { exitCode, state } = runCli([
    '--video',
    '--ref', SCREENSHOT_FIXTURE,
    '-m', '10eros',
    '--lora', 'dr34ml4y-v3',
    '--no-filter',
    'Test motion prompt, d0gg1e'
  ], {
    SOGNI_AGENT_TEST_MODEL_TIERS_JSON: JSON.stringify({
      status: 'success',
      data: {
        model: {
          id: 'ltx23-22b-10eros-v1.4-fp8mixed_i2v',
          parameters: {
            steps: { min: 9, max: 9, default: 9 },
            guidance: { min: 1, max: 1, default: 1 }
          }
        }
      }
    })
  });

  assert.equal(exitCode, 0);
  assert.equal(state.lastVideoProject.modelId, 'ltx23-22b-10eros-v1.4-fp8mixed_i2v');
  assert.equal(state.lastVideoProject.disableNSFWFilter, true);
  assert.deepEqual(state.lastVideoProject.loras, ['dr34ml4y-v3']);
  assert.deepEqual(state.lastVideoProject.loraStrengths, [1]);
  assert.equal(state.lastVideoProject.steps, 9);
  assert.equal(state.lastVideoProject.guidance, 1);
});

test('10Eros forwards DR34ML4Y without requiring an action token', () => {
  const { exitCode, state } = runCli([
    '--video',
    '--ref', SCREENSHOT_FIXTURE,
    '-m', '10eros',
    '--lora', 'dr34ml4y-v3',
    '--no-filter',
    'A continuous mature-theme motion prompt'
  ]);

  assert.equal(exitCode, 0);
  assert.deepEqual(state.lastVideoProject.loras, ['dr34ml4y-v3']);
  assert.deepEqual(state.lastVideoProject.loraStrengths, [1]);
});

test('10Eros keyframes do not attach the incompatible transition LoRA', () => {
  const { exitCode, state } = runCli([
    '--video',
    '--ref', SCREENSHOT_FIXTURE,
    '--ref-end', SCREENSHOT_FIXTURE,
    '-m', '10eros',
    '--no-filter',
    'One uninterrupted test motion'
  ]);

  assert.equal(exitCode, 0);
  assert.equal(state.lastVideoProject.modelId, 'ltx23-22b-10eros-v1.4-fp8mixed_i2v');
  assert.ok(state.lastVideoProject.referenceImage);
  assert.ok(state.lastVideoProject.referenceImageEnd);
  assert.equal(state.lastVideoProject.loras, undefined);
  assert.doesNotMatch(state.lastVideoProject.positivePrompt, /\bzhuanchang\b/);
});

test('10Eros supports last-frame-only generation', () => {
  const { exitCode, state } = runCli([
    '--video',
    '--ref-end', SCREENSHOT_FIXTURE,
    '-m', '10eros',
    '--no-filter',
    'The continuous shot resolves precisely into the supplied final frame'
  ]);

  assert.equal(exitCode, 0);
  assert.equal(state.lastVideoProject.modelId, 'ltx23-22b-10eros-v1.4-fp8mixed_i2v');
  assert.equal(state.lastVideoProject.referenceImage, undefined);
  assert.ok(state.lastVideoProject.referenceImageEnd);
});

test('non-Turbo video rejects sampler/scheduler options', () => {
  expectCliError(['--video', '--sampler', 'euler', 'a cat'], '--sampler is supported for video only with MiniMax H3 Turbo.');
  expectCliError(['--video', '--scheduler', 'simple', 'a cat'], '--scheduler is an image-only option.');
});

test('non-video rejects auto-resize-assets', () => {
  expectCliError(['--auto-resize-assets', 'a cat'], '--auto-resize-assets is only valid with --video.');
});

test('estimate-video-cost requires --video', () => {
  expectCliError(['--estimate-video-cost', 'a cat'], '--estimate-video-cost requires --video.');
});

test('unknown workflow returns a validation error', () => {
  expectCliError(['--video', '--workflow', 'foo', 'a cat'], 'Unknown workflow "foo".');
});

test('--version returns current package version', () => {
  const { exitCode, stdout } = runCli(['--version']);
  assert.equal(exitCode, 0);
  assert.equal(stdout.trim(), PACKAGE_VERSION);
});

test('--version with --json returns structured version information', () => {
  const { exitCode, stdout } = runCli(['--json', '--version']);
  assert.equal(exitCode, 0);
  const payload = JSON.parse(stdout.trim());
  assert.equal(payload.success, true);
  assert.equal(payload.type, 'version');
  assert.equal(payload.name, 'sogni-creative-agent-skill');
  assert.equal(payload.version, PACKAGE_VERSION);
  assert.ok(payload.timestamp);
});

test('account Personas list and import use authenticated originals and preserve local commands', async () => {
  const personasDir = join(makeTempHome('sogni-account-import-'), 'personas');
  await withTestApiServer(async (apiBaseUrl, requests) => {
    const env = { SOGNI_ALLOW_UNSAFE_API_BASE_URL: '1', SOGNI_PERSONAS_DIR: personasDir };
    const list = await runCliAsync(['--api-base-url', apiBaseUrl, '--persona-list-account', '--persona-account-after', 'older cursor', '--json'], env);
    assert.equal(list.exitCode, 0, list.stderr);
    assert.equal(JSON.parse(list.stdout.trim()).items[0].name, 'Alice');
    assert.ok(requests[0].url.includes('after=older%20cursor'));
    assert.equal(requests[0].headers.authorization, 'Bearer test-api-key');
    const imported = await runCliAsync(['--api-base-url', apiBaseUrl, '--persona-import-account', 'persona-a', '--json'], env);
    assert.equal(imported.exitCode, 0, imported.stderr);
    const persona = JSON.parse(imported.stdout.trim()).persona;
    assert.equal(persona.accountPersonaId, 'persona-a');
    assert.equal(persona.voiceTranscript, 'A test passage.');
    assert.equal(readFileSync(persona.photoPath, 'utf8'), 'original-reference-bytes');
    assert.equal(readFileSync(persona.voiceClipPath, 'utf8'), 'original-reference-bytes');
    assert.equal(requests.filter((request) => request.url.endsWith('/content')).length, 2);
    const local = runCli(['--persona-resolve', 'Alice', '--json'], env);
    assert.equal(JSON.parse(local.stdout.trim()).persona.accountPersonaId, 'persona-a');
    const second = await runCliAsync(['--api-base-url', apiBaseUrl, '--persona-import-account', 'persona-a', '--json'], env);
    assert.equal(second.exitCode, 1);
    assert.ok(second.stdout.includes('already exists'));
  });
});

test('state and account utility commands do not emit generation seed logs', () => {
  const runs = [
    runCli(['--json', '--memory-set', 'preferred_style', 'watercolor']),
    runCli(['--json', '--personality-set', 'Be concise.']),
    runCli(['--json', '--persona-list']),
    runCli(['--json', '--balance'])
  ];

  for (const run of runs) {
    assert.equal(run.exitCode, 0);
    assert.doesNotMatch(run.stderr, /Using .* seed|No previous render/);
    assert.equal(JSON.parse(run.stdout.trim()).success, true);
  }
});

test('--last-seed is ignored for non-generation utility commands', () => {
  const { exitCode, stdout, stderr } = runCli(['--last-seed', '--json', '--memory-list']);
  assert.equal(exitCode, 0);
  assert.equal(JSON.parse(stdout.trim()).success, true);
  assert.doesNotMatch(stderr, /Using seed from last render|No previous render|Using .* seed/);
});

test('--persona-resolve matches exact persona id but not relationship text', () => {
  const sharedDir = mkdtempSync(join(tmpdir(), 'sogni-agent-persona-resolve-'));
  const personasDir = join(sharedDir, 'personas');
  mkdirSync(personasDir, { recursive: true });
  writeFileSync(
    join(personasDir, 'index.json'),
    JSON.stringify([
      {
        id: 'persona-partner-1',
        name: 'Aleyna',
        slug: 'aleyna',
        relationship: 'partner',
        description: '',
        tags: [],
        voice: null,
        photoPath: null,
        voiceClipPath: null,
        createdAt: 0,
        updatedAt: 0,
      },
    ], null, 2)
  );

  const byId = runCli(['--json', '--persona-resolve', 'persona-partner-1'], {
    SOGNI_PERSONAS_DIR: personasDir,
  });
  assert.equal(byId.exitCode, 0);
  assert.equal(JSON.parse(byId.stdout.trim()).persona.name, 'Aleyna');

  const byRelationship = runCli(['--json', '--persona-resolve', 'my wife'], {
    SOGNI_PERSONAS_DIR: personasDir,
  });
  assert.equal(byRelationship.exitCode, 0);
  assert.equal(JSON.parse(byRelationship.stdout.trim()).found, false);
});

test('direct generation preserves structured failures from every SDK event path', () => {
  const failure = { code: 'MODEL_UNAVAILABLE', message: 'The selected model is offline.', hint: 'Choose an available model.' };
  for (const [event, payload] of [
    ['JOB_FAILED', { projectId: 'proj-1', error: failure }],
    ['PROJECT_FAILED', { projectId: 'proj-1', ...failure }],
    ['PROJECT_EVENT', { projectId: 'proj-1', type: 'error', error: failure }],
    ['JOB_EVENT', { projectId: 'proj-1', type: 'error', error: failure }],
  ]) {
    const result = runCli(['--json', '--token-type', 'spark', 'A watercolor landscape'], {
      SOGNI_AGENT_TEST_FAILURE_EVENT_JSON: JSON.stringify({ event, payload }),
    });
    assert.notEqual(result.exitCode, 0, event);
    const output = JSON.parse(result.stdout.trim());
    assert.equal(output.success, false, event);
    assert.equal(output.errorCode, failure.code, event);
    assert.equal(output.error, failure.message, event);
    assert.equal(output.hint, failure.hint, event);
  }
});

test('direct generation preserves nested SDK create errors instead of stringifying objects', () => {
  const result = runCli(['--json', '--token-type', 'spark', 'A watercolor landscape'], {
    SOGNI_AGENT_TEST_IMAGE_PROJECT_RESULT_JSON: JSON.stringify({
      error: { code: 'MODEL_UNAVAILABLE', message: 'The selected model is offline.', hint: 'Choose an available model.' },
    }),
  });
  assert.notEqual(result.exitCode, 0);
  const output = JSON.parse(result.stdout.trim());
  assert.equal(output.errorCode, 'MODEL_UNAVAILABLE');
  assert.equal(output.error, 'The selected model is offline.');
  assert.equal(output.hint, 'Choose an available model.');
});

test('direct generation preserves a specific error over a generic project message', () => {
  const result = runCli(['--json', '--token-type', 'spark', 'A watercolor landscape'], {
    SOGNI_AGENT_TEST_IMAGE_PROJECT_RESULT_JSON: JSON.stringify({
      error: 'The selected model is offline.',
      message: 'Project failed',
      code: 'MODEL_UNAVAILABLE',
    }),
  });
  assert.notEqual(result.exitCode, 0);
  const output = JSON.parse(result.stdout.trim());
  assert.equal(output.errorCode, 'MODEL_UNAVAILABLE');
  assert.equal(output.error, 'The selected model is offline.');
});

test('--api-chat injects saved personas, memories, and personality into the system prompt', async () => {
  // Pre-populate the persona / memory / personality stores in a shared
  // temp dir so the CLI process picks them up via the SOGNI_* env vars
  // (which the skill prefers over the default HOME-relative paths).
  const sharedDir = mkdtempSync(join(tmpdir(), 'sogni-agent-dynamic-prompt-'));
  const personasDir = join(sharedDir, 'personas');
  const memoriesPath = join(sharedDir, 'memories.json');
  const personalityPath = join(sharedDir, 'personality.txt');

  // Seed personas index.
  (await import('node:fs')).mkdirSync(personasDir, { recursive: true });
  writeFileSync(
    join(personasDir, 'index.json'),
    JSON.stringify([
      {
        id: 'p1',
        name: 'Aleyna',
        slug: 'aleyna',
        relationship: 'partner',
        description: 'long brown hair',
        tags: ['wife'],
        voice: null,
        photoPath: null,
        voiceClipPath: null,
        createdAt: 0,
        updatedAt: 0,
      },
    ], null, 2)
  );
  writeFileSync(
    memoriesPath,
    JSON.stringify([
      { id: 'm1', key: 'preferred_style', value: 'watercolor', category: 'preference', source: 'user', createdAt: 0, updatedAt: 0 },
    ], null, 2)
  );
  writeFileSync(personalityPath, 'Be concise and witty.');

  await withTestApiServer(async (apiBaseUrl, requests) => {
    const { exitCode } = await runCliAsync([
      '--api-chat',
      '--api-base-url', apiBaseUrl,
      '--json',
      'Hello!'
    ], {
      SOGNI_API_KEY: 'test-api-key',
      SOGNI_ALLOW_UNSAFE_API_BASE_URL: '1',
      SOGNI_PERSONAS_DIR: personasDir,
      SOGNI_MEMORIES_PATH: memoriesPath,
      SOGNI_PERSONALITY_PATH: personalityPath,
    });

    assert.equal(exitCode, 0);
    const request = requests.find(item => item.url === '/v1/chat/completions');
    assert.ok(request, 'expected a chat completions request');
    const systemContent = request.body.messages[0].content;
    assert.equal(request.body.messages[0].role, 'system');
    // Default hosted-chat prompt is Sogni-aware and v2-aware, not a generic
    // text-only assistant prompt.
    assert.match(systemContent, /V2 TURN ARCHITECTURE/);
    assert.match(systemContent, /GPT Image 2 in Sogni/);
    assert.match(systemContent, /generic text-only limitations/);
    assert.doesNotMatch(systemContent, /You are a concise creative production assistant/);
    // Persona name surfaced into the prompt.
    assert.match(systemContent, /Aleyna/);
    assert.match(systemContent, /partner/);
    assert.doesNotMatch(systemContent, /my wife/);
    // Memory key/value pair surfaced.
    assert.match(systemContent, /preferred_style: watercolor/);
    // Personality instruction surfaced.
    assert.match(systemContent, /Be concise and witty\./);
  });
});

test('hosted chat and durable runs keep the selected DeepSeek ID on the wire', async () => {
  for (const model of ['deepseek-v4.1-flash-1214-exl3-2.9bpw-1m', 'deepseek-v4-flash-vision-exp-dspark-1m']) {
    for (const durable of [false, true]) {
      await withTestApiServer(async (apiBaseUrl, requests) => {
        const { exitCode } = await runCliAsync([
          durable ? '--durable-chat' : '--api-chat', '--llm-model', model,
          '--api-base-url', apiBaseUrl, '--json', 'Write a shot list.'
        ], {
          SOGNI_API_KEY: 'test-api-key',
          SOGNI_ALLOW_UNSAFE_API_BASE_URL: '1',
          SOGNI_SKILL_USE_SDK_TRANSPORT: durable ? '1' : '0',
          SOGNI_AGENT_TEST_HOSTED_API_BASE: apiBaseUrl,
        });
        assert.equal(exitCode, 0);
        const url = durable ? '/v1/chat/runs' : '/v1/chat/completions';
        assert.deepEqual(requests.filter(r => r.url === url).map(r => r.body.model), [model]);
      }, { durableEvents: [{ type: 'run_completed', payload: { status: 'completed' } }] });
    }
  }
});

test('--api-chat propagates --no-filter as safeContentFilter=false in the chat body', async () => {
  await withTestApiServer(async (apiBaseUrl, requests) => {
    const { exitCode } = await runCliAsync([
      '--api-chat',
      '--api-base-url', apiBaseUrl,
      '--no-filter',
      '--json',
      'Test prompt'
    ], {
      SOGNI_API_KEY: 'test-api-key',
      SOGNI_ALLOW_UNSAFE_API_BASE_URL: '1'
    });

    assert.equal(exitCode, 0);
    const request = requests.find(item => item.url === '/v1/chat/completions');
    assert.ok(request);
    assert.equal(request.body.safeContentFilter, false);
  });
});

test('--api-chat omits safeContentFilter when --no-filter is absent', async () => {
  await withTestApiServer(async (apiBaseUrl, requests) => {
    const { exitCode } = await runCliAsync([
      '--api-chat',
      '--api-base-url', apiBaseUrl,
      '--json',
      'Test prompt'
    ], {
      SOGNI_API_KEY: 'test-api-key',
      SOGNI_ALLOW_UNSAFE_API_BASE_URL: '1'
    });

    assert.equal(exitCode, 0);
    const request = requests.find(item => item.url === '/v1/chat/completions');
    assert.ok(request);
    assert.equal(request.body.model, 'qwen4-35b-a3b-gguf-iq4xs');
    assert.equal(Object.hasOwn(request.body, 'safeContentFilter'), false);
  });
});

test('--durable-chat without SDK transport enabled fails with a clear error', async () => {
  await withTestApiServer(async (apiBaseUrl) => {
    const { exitCode, stdout } = await runCliAsync([
      '--durable-chat',
      '--api-base-url', apiBaseUrl,
      '--json',
      'Hello'
    ], {
      SOGNI_API_KEY: 'test-api-key',
      SOGNI_ALLOW_UNSAFE_API_BASE_URL: '1',
      // Ensure SDK transport is off
      SOGNI_SKILL_USE_SDK_TRANSPORT: ''
    });

    assert.notEqual(exitCode, 0);
    const payload = JSON.parse(stdout.trim());
    assert.equal(payload.success, false);
    assert.match(payload.errorCode || '', /DURABLE_CHAT/);
  });
});

test('--durable-chat reconciles streamed and completed assistant messages across rounds', async () => {
  const durableEvents = [
    { type: 'assistant_message_delta', payload: { content: 'First ' } },
    { type: 'assistant_message_delta', payload: { content: 'draft.' } },
    { type: 'assistant_message_completed', payload: { content: 'First draft.' } },
    { type: 'assistant_message_completed', payload: { content: '\nCompletion only.' } },
    { type: 'assistant_message_delta', payload: { content: '\nPartial' } },
    { type: 'assistant_message_completed', payload: { content: '\nPartial with final suffix.' } },
    { type: 'assistant_message_delta', payload: { content: '\nLast delta.' } },
    { type: 'run_completed', payload: { status: 'completed' } },
  ];
  const expected = 'First draft.\nCompletion only.\nPartial with final suffix.\nLast delta.';
  for (const json of [true, false]) {
    await withTestApiServer(async (apiBaseUrl, requests) => {
      const result = await runCliAsync([
        '--durable-chat', '--api-base-url', apiBaseUrl,
        ...(json ? ['--json'] : []), 'Write a draft.',
      ], {
        SOGNI_ALLOW_UNSAFE_API_BASE_URL: '1',
        SOGNI_SKILL_USE_SDK_TRANSPORT: '1',
        SOGNI_AGENT_TEST_HOSTED_API_BASE: apiBaseUrl,
      });
      assert.equal(result.exitCode, 0, `${result.stdout}${result.stderr}`);
      assert.equal(requests.filter(request => request.url === '/v1/chat/runs').length, 1);
      if (json) {
        const payload = JSON.parse(result.stdout.trim());
        assert.equal(payload.content, expected);
        assert.equal(payload.status, 'completed');
      } else {
        assert.ok(result.stdout.includes(expected), result.stdout);
        assert.equal(result.stdout.split('First draft.').length - 1, 1);
        assert.equal(result.stdout.split('Completion only.').length - 1, 1);
      }
    }, { durableEvents });
  }
});

test('--durable-chat uses the authoritative completion snapshot in JSON output', async () => {
  await withTestApiServer(async (apiBaseUrl) => {
    const result = await runCliAsync([
      '--durable-chat', '--api-base-url', apiBaseUrl, '--json', 'Write a draft.',
    ], {
      SOGNI_ALLOW_UNSAFE_API_BASE_URL: '1',
      SOGNI_SKILL_USE_SDK_TRANSPORT: '1',
      SOGNI_AGENT_TEST_HOSTED_API_BASE: apiBaseUrl,
    });
    assert.equal(result.exitCode, 0, `${result.stdout}${result.stderr}`);
    assert.equal(JSON.parse(result.stdout.trim()).content, 'Final draft.');
  }, { durableEvents: [
    { type: 'assistant_message_delta', payload: { content: 'Earlier draft.' } },
    { type: 'assistant_message_completed', payload: { content: 'Final draft.' } },
    { type: 'run_completed', payload: { status: 'completed' } },
  ] });
});

test('--durable-chat rejects unsupported tool restrictions before making requests', async () => {
  for (const flags of [['--no-api-tool-execution'], ['--api-tools', 'none'], ['--api-tools', 'creative-tools']]) {
    await withTestApiServer(async (apiBaseUrl, requests) => {
      const result = await runCliAsync([
        '--durable-chat', '--api-base-url', apiBaseUrl, '--json', ...flags, 'Make an image.',
      ], {
        SOGNI_ALLOW_UNSAFE_API_BASE_URL: '1',
        SOGNI_SKILL_USE_SDK_TRANSPORT: '1',
        SOGNI_AGENT_TEST_HOSTED_API_BASE: apiBaseUrl,
      });
      assert.notEqual(result.exitCode, 0);
      const payload = JSON.parse(result.stdout.trim());
      assert.equal(payload.errorCode, 'DURABLE_CHAT_UNSUPPORTED_TOOL_OPTIONS');
      assert.match(payload.error, /Use --api-chat/);
      assert.equal(requests.length, 0);
    });
  }
});

test('--billing-mode forwards to --api-chat (HTTP and SDK) and --durable-chat, and stays omitted by default', async () => {
  for (const mode of [null, 'tokens', 'subscription']) {
    // Direct HTTP fetch --api-chat
    await withTestApiServer(async (apiBaseUrl, requests) => {
      const result = await runCliAsync([
        '--api-chat', '--api-base-url', apiBaseUrl, '--json',
        ...(mode ? ['--billing-mode', mode] : []),
        'Draft a shot list.',
      ], {
        SOGNI_API_KEY: 'test-api-key',
        SOGNI_ALLOW_UNSAFE_API_BASE_URL: '1',
        SOGNI_SKILL_USE_SDK_TRANSPORT: '0',
      });
      assert.equal(result.exitCode, 0, `${result.stdout}${result.stderr}`);
      const req = requests.find(r => r.url === '/v1/chat/completions');
      assert.ok(req);
      if (mode) {
        assert.equal(req.body.billing_mode, mode);
      } else {
        assert.equal(Object.hasOwn(req.body, 'billing_mode'), false);
        assert.equal(Object.hasOwn(req.body, 'billingMode'), false);
      }
    });

    // SDK transport --api-chat (sogni-client serializes billingMode)
    await withTestApiServer(async (apiBaseUrl, requests) => {
      const result = await runCliAsync([
        '--api-chat', '--api-base-url', apiBaseUrl, '--json',
        ...(mode ? ['--billing-mode', mode] : []),
        'Draft a shot list.',
      ], {
        SOGNI_API_KEY: 'test-api-key',
        SOGNI_ALLOW_UNSAFE_API_BASE_URL: '1',
        SOGNI_SKILL_USE_SDK_TRANSPORT: '1',
        SOGNI_AGENT_TEST_HOSTED_API_BASE: apiBaseUrl,
      });
      assert.equal(result.exitCode, 0, `${result.stdout}${result.stderr}`);
      const req = requests.find(r => r.url === '/v1/chat/completions');
      assert.ok(req);
      if (mode) {
        assert.equal(req.body.billingMode, mode);
      } else {
        assert.equal(Object.hasOwn(req.body, 'billingMode'), false);
        assert.equal(Object.hasOwn(req.body, 'billing_mode'), false);
      }
    });

    // Durable chat --durable-chat (sogni-client serializes billingMode as billing_mode)
    await withTestApiServer(async (apiBaseUrl, requests) => {
      const result = await runCliAsync([
        '--durable-chat', '--api-base-url', apiBaseUrl, '--json',
        ...(mode ? ['--billing-mode', mode] : []),
        'Draft a shot list.',
      ], {
        SOGNI_API_KEY: 'test-api-key',
        SOGNI_ALLOW_UNSAFE_API_BASE_URL: '1',
        SOGNI_SKILL_USE_SDK_TRANSPORT: '1',
        SOGNI_AGENT_TEST_HOSTED_API_BASE: apiBaseUrl,
      });
      assert.equal(result.exitCode, 0, `${result.stdout}${result.stderr}`);
      const req = requests.find(r => r.url === '/v1/chat/runs');
      assert.ok(req);
      if (mode) {
        assert.equal(req.body.billing_mode, mode);
      } else {
        assert.equal(Object.hasOwn(req.body, 'billing_mode'), false);
        assert.equal(Object.hasOwn(req.body, 'billingMode'), false);
      }
    }, { durableEvents: [{ type: 'run_completed', payload: { status: 'completed' } }] });
  }
});

test('--durable-chat sends uploaded HTTPS image URLs instead of inline data URIs for local refs', async () => {
  await withTestApiServer(async (apiBaseUrl, requests) => {
    const result = await runCliAsync([
      '--durable-chat', '--api-base-url', apiBaseUrl, '--json',
      '-c', SCREENSHOT_FIXTURE,
      '--ref', SCREENSHOT_FIXTURE,
      'Compare these two references.',
    ], {
      SOGNI_API_KEY: 'test-api-key',
      SOGNI_ALLOW_UNSAFE_API_BASE_URL: '1',
      SOGNI_SKILL_USE_SDK_TRANSPORT: '1',
      SOGNI_AGENT_TEST_HOSTED_API_BASE: apiBaseUrl,
    });
    assert.equal(result.exitCode, 0, `${result.stdout}${result.stderr}`);
    const runReq = requests.find(r => r.url === '/v1/chat/runs');
    assert.ok(runReq, 'expected POST /v1/chat/runs');
    const userMsg = runReq.body.messages.find(m => m.role === 'user');
    assert.ok(Array.isArray(userMsg.content));
    const imageParts = userMsg.content.filter(p => p.type === 'image_url');
    assert.equal(imageParts.length, 2);
    for (const part of imageParts) {
      assert.match(part.image_url.url, /^https:\/\/cdn\.sogni\.ai\/test-upload\//);
      assert.doesNotMatch(part.image_url.url, /^data:/);
    }
    assert.equal(runReq.body.media_references.length, 2);
    assert.equal(imageParts[0].image_url.url, runReq.body.media_references[0].url);
    assert.equal(imageParts[1].image_url.url, runReq.body.media_references[1].url);
  }, { durableEvents: [{ type: 'run_completed', payload: { status: 'completed' } }] });
});

test('--durable-chat fails cleanly on run_failed, run_partial_failure, run_cancelled, and incomplete streams', async () => {
  const cases = [
    {
      name: 'run_failed with top-level errorCode and message',
      durableEvents: [
        { type: 'assistant_message_delta', payload: { content: 'Partial reply.' } },
        {
          type: 'run_failed',
          payload: {
            message: 'Vendor LLM round interrupted before checkpoint.',
            errorCode: 'vendor_llm_interrupted_ambiguous',
          },
        },
      ],
      expectedCode: 'vendor_llm_interrupted_ambiguous',
      expectedMessage: /Vendor LLM round interrupted before checkpoint/,
    },
    {
      name: 'run_partial_failure',
      durableEvents: [
        { type: 'assistant_message_delta', payload: { content: 'One step failed.' } },
        { type: 'run_partial_failure', payload: { status: 'partial_failure', message: 'One media step failed.' } },
      ],
      expectedCode: 'DURABLE_CHAT_PARTIAL_FAILURE',
      expectedMessage: /One media step failed/,
    },
    {
      name: 'run_cancelled',
      durableEvents: [
        { type: 'run_cancelled', payload: { status: 'cancelled', reason: 'Cancelled by operator.' } },
      ],
      expectedCode: 'DURABLE_CHAT_RUN_CANCELLED',
      expectedMessage: /Cancelled by operator/,
    },
    {
      name: 'event stream ended without terminal status',
      durableEvents: [
        { type: 'assistant_message_delta', payload: { content: 'Halfway through...' } },
      ],
      expectedCode: 'DURABLE_CHAT_STREAM_INCOMPLETE',
      expectedMessage: /before reaching a terminal status/,
    },
  ];

  for (const tc of cases) {
    await withTestApiServer(async (apiBaseUrl) => {
      const result = await runCliAsync([
        '--durable-chat', '--api-base-url', apiBaseUrl, '--json', 'Test durable failure.',
      ], {
        SOGNI_API_KEY: 'test-api-key',
        SOGNI_ALLOW_UNSAFE_API_BASE_URL: '1',
        SOGNI_SKILL_USE_SDK_TRANSPORT: '1',
        SOGNI_AGENT_TEST_HOSTED_API_BASE: apiBaseUrl,
      });
      assert.notEqual(result.exitCode, 0, tc.name);
      const payload = JSON.parse(result.stdout.trim());
      assert.equal(payload.success, false, tc.name);
      assert.equal(payload.errorCode, tc.expectedCode, tc.name);
      assert.match(payload.error, tc.expectedMessage, tc.name);
    }, { durableEvents: tc.durableEvents });
  }
});

test('--api-chat sends sogni_contracts=false on pure pass-through (--api-tools none --no-api-tool-execution)', async () => {
  for (const sdkTransport of ['0', '1']) {
    await withTestApiServer(async (apiBaseUrl, requests) => {
      const result = await runCliAsync([
        '--api-chat', '--api-base-url', apiBaseUrl, '--json',
        '--api-tools', 'none', '--no-api-tool-execution',
        'Just reply in plain text.',
      ], {
        SOGNI_API_KEY: 'test-api-key',
        SOGNI_ALLOW_UNSAFE_API_BASE_URL: '1',
        SOGNI_SKILL_USE_SDK_TRANSPORT: sdkTransport,
        SOGNI_AGENT_TEST_HOSTED_API_BASE: apiBaseUrl,
      });
      assert.equal(result.exitCode, 0, `${result.stdout}${result.stderr}`);
      const req = requests.find(r => r.url === '/v1/chat/completions');
      assert.ok(req);
      assert.equal(req.body.sogni_tools, false);
      assert.equal(req.body.sogni_tool_execution, false);
      assert.equal(req.body.sogni_contracts, false);
    });
  }
});

test('--api-chat --no-filter omits default system prompt without --system, but preserves explicit --system', async () => {
  await withTestApiServer(async (apiBaseUrl, requests) => {
    const result = await runCliAsync([
      '--api-chat', '--api-base-url', apiBaseUrl, '--json', '--no-filter',
      'Create a dramatic fine-art portrait.',
    ], {
      SOGNI_API_KEY: 'test-api-key',
      SOGNI_ALLOW_UNSAFE_API_BASE_URL: '1',
    });
    assert.equal(result.exitCode, 0, `${result.stdout}${result.stderr}`);
    const req = requests.find(r => r.url === '/v1/chat/completions');
    assert.ok(req);
    assert.equal(req.body.safeContentFilter, false);
    assert.equal(req.body.messages.some(m => m.role === 'system'), false);
    assert.equal(req.body.messages[0].role, 'user');
  });

  await withTestApiServer(async (apiBaseUrl, requests) => {
    const result = await runCliAsync([
      '--api-chat', '--api-base-url', apiBaseUrl, '--json', '--no-filter',
      '--system', 'Custom studio art director.',
      'Create a dramatic fine-art portrait.',
    ], {
      SOGNI_API_KEY: 'test-api-key',
      SOGNI_ALLOW_UNSAFE_API_BASE_URL: '1',
    });
    assert.equal(result.exitCode, 0, `${result.stdout}${result.stderr}`);
    const req = requests.find(r => r.url === '/v1/chat/completions');
    assert.ok(req);
    assert.equal(req.body.messages[0].role, 'system');
    assert.match(req.body.messages[0].content, /Custom studio art director\./);
  });
});

test('--api-chat resizes oversized local images to <=1024px and converts webp vision inputs', async () => {
  const { default: sharp } = await import('sharp');
  const tempDir = mkdtempSync(join(tmpdir(), 'sogni-agent-vision-resize-'));
  const webpPath = join(tempDir, 'wide-reference.webp');
  await sharp({
    create: { width: 1600, height: 800, channels: 3, background: { r: 40, g: 120, b: 200 } },
  }).webp().toFile(webpPath);

  await withTestApiServer(async (apiBaseUrl, requests) => {
    const result = await runCliAsync([
      '--api-chat', '--api-base-url', apiBaseUrl, '--json',
      '-c', SCREENSHOT_FIXTURE,
      '-c', webpPath,
      'Compare these two images.',
    ], {
      SOGNI_API_KEY: 'test-api-key',
      SOGNI_ALLOW_UNSAFE_API_BASE_URL: '1',
    });
    assert.equal(result.exitCode, 0, `${result.stdout}${result.stderr}`);
    const req = requests.find(r => r.url === '/v1/chat/completions');
    assert.ok(req);
    const userMsg = req.body.messages.find(m => m.role === 'user');
    const imageParts = userMsg.content.filter(p => p.type === 'image_url');
    assert.equal(imageParts.length, 2);
    for (const part of imageParts) {
      const match = /^data:(image\/(?:jpeg|png));base64,(.+)$/.exec(part.image_url.url);
      assert.ok(match, `expected JPEG/PNG data URI, got ${part.image_url.url.slice(0, 40)}`);
      const decoded = Buffer.from(match[2], 'base64');
      const meta = await sharp(decoded).metadata();
      assert.ok(Math.max(meta.width, meta.height) <= 1024, `expected <=1024px, got ${meta.width}x${meta.height}`);
    }
  });
});

test('--api-chat reports an error sent in the body of a 200 response', async () => {
  const server = createServer((_request, response) => {
    response.setHeader('Content-Type', 'application/json');
    response.write('   ');
    response.end(JSON.stringify({ error: { message: 'The model stopped responding.', type: 'server_error', param: null, code: 'server_error' } }));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    const result = await runCliAsync([
      '--api-chat', '--api-base-url', `http://127.0.0.1:${server.address().port}`,
      '--json', 'Describe a storyboard concept.',
    ], {
      SOGNI_API_KEY: 'test-api-key',
      SOGNI_ALLOW_UNSAFE_API_BASE_URL: '1',
    });
    assert.notEqual(result.exitCode, 0);
    const payload = JSON.parse(result.stdout.trim());
    assert.equal(payload.success, false);
    assert.match(payload.error, /The model stopped responding/);
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
});

test('--api-chat asks the API to keep a long call connected', async () => {
  await withTestApiServer(async (apiBaseUrl, requests) => {
    const { exitCode } = await runCliAsync([
      '--api-chat', '--api-base-url', apiBaseUrl,
      '--json', 'Describe a storyboard concept.',
    ], {
      SOGNI_API_KEY: 'test-api-key',
      SOGNI_ALLOW_UNSAFE_API_BASE_URL: '1',
    });
    assert.equal(exitCode, 0);
    assert.equal(requests[0].url, '/v1/chat/completions');
    assert.equal(requests[0].headers['x-sogni-nonstream-keepalive'], 'true');
  });
});

test('--api-chat waits for the final body once a kept-alive response has started', async () => {
  const server = createServer((_request, response) => {
    response.setHeader('Content-Type', 'application/json');
    response.write(' ');
    setTimeout(() => response.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: 'Finished after the keep-alive.' } }] })), 1500);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    const result = await runCliAsync([
      '--api-chat', '--api-base-url', `http://127.0.0.1:${server.address().port}`,
      '--json', 'Describe a storyboard concept.',
    ], {
      SOGNI_API_KEY: 'test-api-key',
      SOGNI_ALLOW_UNSAFE_API_BASE_URL: '1',
      SOGNI_HTTP_TIMEOUT_MS: '1000',
    });
    assert.equal(result.exitCode, 0);
    assert.match(result.stdout, /Finished after the keep-alive/);
  } finally {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  }
});

test('--api-chat --json delivers a reply larger than a pipe buffer in full', async () => {
  const content = 'x'.repeat(300 * 1024);
  const server = createServer((_request, response) => {
    response.setHeader('Content-Type', 'application/json');
    response.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content } }] }));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    const result = await runCliAsync([
      '--api-chat', '--api-base-url', `http://127.0.0.1:${server.address().port}`,
      '--json', 'Write something long.',
    ], {
      SOGNI_API_KEY: 'test-api-key',
      SOGNI_ALLOW_UNSAFE_API_BASE_URL: '1',
    });
    assert.equal(result.exitCode, 0);
    assert.equal(JSON.parse(result.stdout.trim()).content.length, content.length);
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
});

test('a direct render --json result larger than a pipe buffer arrives in full', async () => {
  // Over a macOS pipe's 64 KB, under Linux's 128 KB limit on one argument.
  const prompt = 'p'.repeat(100 * 1024);
  const { exitCode, stdout } = await runCliAsync(['--json', prompt]);
  assert.equal(exitCode, 0);
  assert.equal(JSON.parse(stdout.trim()).prompt.length, prompt.length);
});

test('--api-chat reports a connection lost after the 200 as a retryable network failure', async () => {
  const server = createServer((_request, response) => {
    response.setHeader('Content-Type', 'application/json');
    response.write(' ');
    setTimeout(() => response.destroy(), 100);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    const result = await runCliAsync([
      '--api-chat', '--api-base-url', `http://127.0.0.1:${server.address().port}`,
      '--json', 'Describe a storyboard concept.',
    ], {
      SOGNI_API_KEY: 'test-api-key',
      SOGNI_ALLOW_UNSAFE_API_BASE_URL: '1',
    });
    assert.equal(result.exitCode, 1);
    const payload = JSON.parse(result.stdout.trim());
    assert.equal(payload.success, false);
    assert.equal(payload.errorCode, 'NETWORK_CONNECTION_LOST');
    assert.equal(payload.retryable, true);
    assert.match(payload.error, /connection to Sogni was lost/i);
    assert.ok(payload.hint);
  } finally {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  }
});

for (const [name, body] of [
  ['only the keep-alive spaces', '   '],
  ['truncated JSON', '  {"choices":[{"message":'],
  ['a proxy error page', '<html><body>502 Bad Gateway</body></html>'],
  ['an empty reply', ''],
]) {
  test(`--api-chat fails on a 200 whose body is ${name}`, async () => {
    const server = createServer((_request, response) => {
      response.setHeader('Content-Type', 'application/json');
      response.end(body);
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    try {
      const result = await runCliAsync([
        '--api-chat', '--api-base-url', `http://127.0.0.1:${server.address().port}`,
        '--json', 'Describe a storyboard concept.',
      ], {
        SOGNI_API_KEY: 'test-api-key',
        SOGNI_ALLOW_UNSAFE_API_BASE_URL: '1',
      });
      assert.equal(result.exitCode, 1);
      const payload = JSON.parse(result.stdout.trim());
      assert.equal(payload.success, false);
      assert.match(payload.error, /without a complete reply/);
    } finally {
      await new Promise(resolve => server.close(resolve));
    }
  });
}

test('--api-chat fails on a 200 carrying an error beside its choices', async () => {
  const server = createServer((_request, response) => {
    response.setHeader('Content-Type', 'application/json');
    response.end(JSON.stringify({ error: { message: 'The worker failed.' }, choices: [] }));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    const result = await runCliAsync([
      '--api-chat', '--api-base-url', `http://127.0.0.1:${server.address().port}`,
      '--json', 'Describe a storyboard concept.',
    ], {
      SOGNI_API_KEY: 'test-api-key',
      SOGNI_ALLOW_UNSAFE_API_BASE_URL: '1',
    });
    assert.equal(result.exitCode, 1);
    assert.match(JSON.parse(result.stdout.trim()).error, /The worker failed/);
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
});

test('--api-workflow storyboard-video reports an error sent in the body of a 200 response', async () => {
  const server = createServer((_request, response) => {
    response.setHeader('Content-Type', 'application/json');
    response.end(JSON.stringify({ error: { message: 'The model stopped responding.' } }));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    const result = await runCliAsync([
      '--api-workflow', 'storyboard-video',
      '--api-base-url', `http://127.0.0.1:${server.address().port}`,
      '--json', 'Create a 12 second 9:16 bakery launch video.',
    ], {
      SOGNI_API_KEY: 'test-api-key',
      SOGNI_ALLOW_UNSAFE_API_BASE_URL: '1',
    });
    assert.equal(result.exitCode, 1);
    assert.match(JSON.parse(result.stdout.trim()).error, /The model stopped responding/);
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
});

test('--api-chat honors an explicit HTTP response timeout', async () => {
  const server = createServer((_request, response) => {
    setTimeout(() => response.end(JSON.stringify({ choices: [] })), 200);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    const result = await runCliAsync([
      '--api-chat', '--api-base-url', `http://127.0.0.1:${server.address().port}`,
      '--json', 'Describe a storyboard concept.',
    ], {
      SOGNI_API_KEY: 'test-api-key',
      SOGNI_ALLOW_UNSAFE_API_BASE_URL: '1',
      SOGNI_HTTP_TIMEOUT_MS: '50',
    });
    assert.notEqual(result.exitCode, 0);
    assert.equal(JSON.parse(result.stdout.trim()).errorCode, 'NETWORK_TIMEOUT');
  } finally {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  }
});

test('--api-chat posts to /v1/chat/completions with creative-agent tools', async () => {
  await withTestApiServer(async (apiBaseUrl, requests) => {
    const { exitCode, stdout } = await runCliAsync([
      '--api-chat',
      '--api-base-url', apiBaseUrl,
      '--json',
      'Create a 4-shot product video concept for a red sneaker'
    ], {
      SOGNI_API_KEY: 'test-api-key',
      SOGNI_ALLOW_UNSAFE_API_BASE_URL: '1'
    });

    assert.equal(exitCode, 0);
    const payload = JSON.parse(stdout.trim());
    assert.equal(payload.success, true);
    assert.equal(payload.type, 'api-chat');
    assert.equal(payload.content, 'Test API chat response');

    assert.equal(requests.length, 1);
    const request = requests[0];
    assert.equal(request.url, '/v1/chat/completions');
    assert.equal(request.method, 'POST');
    assert.equal(request.headers.authorization, 'Bearer test-api-key');
    assert.equal(request.headers['x-app-source'], 'sogni-creative-agent-skill');
    assert.equal(request.headers['x-sogni-interaction-kind'], 'external_agent');
    assert.equal(request.headers['x-sogni-workload-kind'], 'agent_mediated');
    assert.equal(request.headers['x-sogni-agent-framework'], 'unknown');
    assert.equal(request.headers['x-sogni-agent-surface'], 'cli');
    assert.equal(request.headers['x-sogni-operation-scope'], 'top_level');
    assert.match(request.headers['x-sogni-operation-id'], /^op_[0-9a-f-]{36}$/);
    assert.equal(
      request.headers['x-sogni-root-operation-id'],
      request.headers['x-sogni-operation-id'],
    );
    assert.equal(request.body.sogni_tools, 'creative-agent');
    assert.equal(request.body.sogni_tool_execution, true);
    assert.equal(request.body.max_tokens, 4096);
    assert.equal(request.body.token_type, 'spark');
    assert.equal(request.body.app_source, 'sogni-creative-agent-skill');
    assert.equal(Object.hasOwn(request.body, 'appSource'), false);
    assert.equal(request.body.messages[1].content, 'Create a 4-shot product video concept for a red sneaker');
  });
});

test('--api-chat forwards Sogni Intelligence chat controls', async () => {
  await withTestApiServer(async (apiBaseUrl, requests) => {
    const { exitCode, stdout } = await runCliAsync([
      '--api-chat',
      '--api-base-url', apiBaseUrl,
      '--json',
      '--task-profile', 'reasoning',
      '--max-tokens', '123',
      '--no-thinking',
      'Plan a product video'
    ], {
      SOGNI_API_KEY: 'test-api-key',
      SOGNI_ALLOW_UNSAFE_API_BASE_URL: '1'
    });

    assert.equal(exitCode, 0);
    const payload = JSON.parse(stdout.trim());
    assert.equal(payload.success, true);

    assert.equal(requests.length, 1);
    const request = requests[0];
    assert.equal(request.body.task_profile, 'reasoning');
    assert.equal(request.body.max_tokens, 123);
    assert.deepEqual(request.body.chat_template_kwargs, { enable_thinking: false });
  });
});

test('--list-api-models fetches hosted LLM models', async () => {
  await withTestApiServer(async (apiBaseUrl, requests) => {
    const { exitCode, stdout } = await runCliAsync([
      '--list-api-models',
      '--api-base-url', apiBaseUrl,
      '--json'
    ], {
      SOGNI_API_KEY: 'test-api-key',
      SOGNI_ALLOW_UNSAFE_API_BASE_URL: '1'
    });

    assert.equal(exitCode, 0);
    const payload = JSON.parse(stdout.trim());
    assert.equal(payload.success, true);
    assert.equal(payload.type, 'api-models');
    assert.equal(payload.models[0].id, 'qwen4-35b-a3b-gguf-iq4xs');
    assert.equal(requests.length, 1);
    assert.equal(requests[0].url, '/v1/models');
  });
});

test('--get-api-model fetches one hosted LLM model descriptor', async () => {
  await withTestApiServer(async (apiBaseUrl, requests) => {
    const { exitCode, stdout } = await runCliAsync([
      '--get-api-model', 'qwen4-35b-a3b-gguf-iq4xs',
      '--api-base-url', apiBaseUrl,
      '--json'
    ], {
      SOGNI_API_KEY: 'test-api-key',
      SOGNI_ALLOW_UNSAFE_API_BASE_URL: '1'
    });

    assert.equal(exitCode, 0);
    const payload = JSON.parse(stdout.trim());
    assert.equal(payload.success, true);
    assert.equal(payload.action, 'get');
    assert.equal(payload.model.id, 'qwen4-35b-a3b-gguf-iq4xs');
    assert.equal(requests.length, 1);
    assert.equal(requests[0].url, '/v1/models/qwen4-35b-a3b-gguf-iq4xs');
  });
});

function testModelCatalog(models) {
  return JSON.stringify({
    status: 'success',
    data: {
      catalogVersion: 'test-catalog-v1',
      models: models.map(model => ({
        id: model.id,
        name: model.name,
        mediaType: model.media,
        availableNetworks: model.networks || ['fast'],
        workerCounts: model.workerCounts || { fast: model.workerCount },
        tierId: model.tierId || null,
        tags: model.tags || []
      }))
    }
  });
}

const TEST_LIVE_MODELS = [
  {
    id: 'dark_beast_krea2_fp8',
    name: 'Dark Beast KREA 2 黑兽',
    workerCount: 42,
    media: 'image',
    tags: ['new', 'spicy', 'standard', 'uncensored']
  },
  {
    id: 'ltx23-22b-fp8_t2v_distilled',
    name: 'LTX-2.3 22B',
    workerCount: 24,
    media: 'video',
    networks: ['fast', 'relaxed'],
    workerCounts: { fast: 24, relaxed: 1 },
    tags: ['fast', 'standard']
  },
  {
    id: 'ace_step_1.5_xl_turbo',
    name: 'ACE-Step 1.5 XL Turbo',
    workerCount: 12,
    media: 'audio',
    tags: ['standard']
  }
];

test('--search-models queries the public REST model catalog without a socket client', () => {
  const models = [
    {
      id: 'dark_beast_z_image_turbo_v9_bf16',
      name: 'Dark Beast Z-Image Turbo v9',
      workerCount: 51,
      media: 'image'
    },
    {
      id: 'dark_beast_krea2_identity_edit_v1_2',
      name: 'Dark Beast KREA 2 Identity Edit',
      workerCount: 38,
      media: 'image'
    },
    {
      id: 'ltx23-22b-fp8_t2v_distilled',
      name: 'LTX-2.3 22B',
      workerCount: 20,
      media: 'video'
    }
  ];
  const { exitCode, stdout, state } = runCli(
    ['--json', '--search-models', 'darkbeast'],
    {
      SOGNI_API_KEY: '',
      SOGNI_AGENT_TEST_MODEL_CATALOG_JSON: testModelCatalog(models)
    }
  );

  assert.equal(exitCode, 0);
  const payload = JSON.parse(stdout.trim());
  assert.equal(payload.success, true);
  assert.equal(payload.type, 'live-models');
  assert.equal(payload.network, 'fast');
  assert.equal(payload.query, 'darkbeast');
  assert.equal(payload.count, 2);
  assert.deepEqual(
    payload.models.map((model) => model.id),
    ['dark_beast_z_image_turbo_v9_bf16', 'dark_beast_krea2_identity_edit_v1_2']
  );
  assert.equal(state?.clientConfigs, undefined);
});

test('model discovery includes Pixal3D GLB outputs in search, all, and 3D filters', () => {
  const models = [
    { id: 'pixal3d_int8_i23d', name: 'Pixal3D Image to 3D', workerCount: 3, media: 'model' },
    { id: 'z_image_turbo_bf16', name: 'Z-Image Turbo', workerCount: 5, media: 'image' },
  ];
  for (const args of [
    ['--search-models', 'pixal3d'],
    ['--list-models', '--model-media', 'model'],
    ['--list-models'],
  ]) {
    const { exitCode, stdout, stderr, state } = runCli(['--json', ...args], {
      SOGNI_API_KEY: '',
      SOGNI_AGENT_TEST_MODEL_CATALOG_JSON: testModelCatalog(models),
    });
    assert.equal(exitCode, 0, stderr);
    const payload = JSON.parse(stdout.trim());
    assert.ok(payload.models.some(model => model.id === 'pixal3d_int8_i23d' && model.media === 'model'));
    assert.equal(payload.count, args.length === 1 ? 2 : 1);
    assert.equal(state?.clientConfigs, undefined, 'discovery must not initialize a generation client');
  }
});

test('--search-models matches the spicy catalog tag', () => {
  const models = [
    {
      id: 'dark_beast_krea2_fp8',
      name: 'Dark Beast KREA 2',
      workerCount: 42,
      media: 'image'
    },
    {
      id: 'dark_beast_z_image_turbo_v9_bf16',
      name: 'Dark Beast Z-Image Turbo v9',
      workerCount: 31,
      media: 'image'
    }
  ];
  const { exitCode, stdout } = runCli(
    ['--json', '--search-models', 'spicy'],
    {
      SOGNI_AGENT_TEST_MODEL_CATALOG_JSON: testModelCatalog(models.map(model => ({
        ...model,
        tags: model.id === 'dark_beast_krea2_fp8'
          ? ['new', 'spicy', 'standard', 'uncensored']
          : ['community', 'premium', 'uncensored']
      })))
    }
  );

  assert.equal(exitCode, 0);
  const payload = JSON.parse(stdout.trim());
  assert.equal(payload.catalogTagsAvailable, true);
  assert.equal(payload.count, 1);
  assert.deepEqual(payload.models[0].tags, ['new', 'spicy', 'standard', 'uncensored']);
  assert.equal(payload.models[0].id, 'dark_beast_krea2_fp8');
});

test('--model-tag filters available models with repeatable AND semantics', () => {
  const models = [
    {
      id: 'dark_beast_krea2_fp8',
      name: 'Dark Beast KREA 2',
      workerCount: 42,
      media: 'image'
    },
    {
      id: 'dark_beast_z_image_turbo_v9_bf16',
      name: 'Dark Beast Z-Image Turbo v9',
      workerCount: 31,
      media: 'image'
    },
    {
      id: 'ltx23-22b-fp8_t2v_distilled',
      name: 'LTX-2.3 22B',
      workerCount: 20,
      media: 'video'
    }
  ];
  const { exitCode, stdout } = runCli(
    ['--json', '--list-models', '--model-tag', 'uncensored', '--model-tag', 'spicy'],
    {
      SOGNI_AGENT_TEST_MODEL_CATALOG_JSON: testModelCatalog(models.map(model => ({
        ...model,
        tags: model.id === 'dark_beast_krea2_fp8'
          ? ['new', 'spicy', 'standard', 'uncensored']
          : model.id === 'dark_beast_z_image_turbo_v9_bf16'
            ? ['community', 'premium', 'uncensored']
            : ['fast', 'standard']
      })))
    }
  );

  assert.equal(exitCode, 0);
  const payload = JSON.parse(stdout.trim());
  assert.deepEqual(payload.tagFilters, ['uncensored', 'spicy']);
  assert.equal(payload.count, 1);
  assert.equal(payload.models[0].id, 'dark_beast_krea2_fp8');
});

test('tag search fails clearly when catalog metadata is unavailable', () => {
  const { exitCode, stdout } = runCli(['--json', '--search-models', 'uncensored'], {
    SOGNI_AGENT_TEST_MODEL_CATALOG_JSON: JSON.stringify({
      data: { models: TEST_LIVE_MODELS.map(({ tags: _tags, ...model }) => model) }
    })
  });

  assert.equal(exitCode, 1);
  const payload = JSON.parse(stdout.trim());
  assert.equal(payload.errorCode, 'MODEL_CATALOG_INVALID');
  assert.match(payload.error, /does not include catalog tags/i);
  assert.match(payload.hint, /api\.sogni\.ai/);
});

test('--list-models supports media and network filters', () => {
  const { exitCode, stdout, state } = runCli([
    '--json',
    '--list-models',
    '--model-media', 'video',
    '--model-network', 'relaxed'
  ], {
    SOGNI_AGENT_TEST_MODEL_CATALOG_JSON: testModelCatalog(TEST_LIVE_MODELS)
  });

  assert.equal(exitCode, 0);
  const payload = JSON.parse(stdout.trim());
  assert.equal(payload.success, true);
  assert.equal(payload.network, 'relaxed');
  assert.equal(payload.media, 'video');
  assert.equal(payload.count, 1);
  assert.ok(payload.models.every((model) => model.media === 'video'));
  assert.equal(state?.clientConfigs, undefined);
});

test('--search-models matches Unicode model names', () => {
  const { exitCode, stdout } = runCli(['--json', '--search-models', '黑兽'], {
    SOGNI_AGENT_TEST_MODEL_CATALOG_JSON: testModelCatalog(TEST_LIVE_MODELS)
  });

  assert.equal(exitCode, 0);
  const payload = JSON.parse(stdout.trim());
  assert.equal(payload.count, 1);
  assert.equal(payload.models[0].id, 'dark_beast_krea2_fp8');
});

test('model discovery cache revalidates the REST catalog with ETag', async () => {
  const cacheDir = mkdtempSync(join(tmpdir(), 'sogni-model-list-cache-etag-'));
  const cachePath = join(cacheDir, 'catalog.json');
  const requestHeaders = [];
  const server = createServer((req, res) => {
    requestHeaders.push(req.headers);
    if (req.headers['if-none-match'] === '"catalog-list-v1"') {
      res.statusCode = 304;
      res.end();
      return;
    }
    res.setHeader('content-type', 'application/json');
    res.setHeader('etag', '"catalog-list-v1"');
    res.end(testModelCatalog(TEST_LIVE_MODELS));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const env = {
    SOGNI_MODEL_CATALOG_URL: `http://127.0.0.1:${address.port}/v1/model-catalog`,
    SOGNI_MODEL_CATALOG_CACHE_PATH: cachePath
  };

  try {
    const first = await runCliAsync(['--json', '--list-models'], env);
    assert.equal(first.exitCode, 0);

    const listCachePath = `${cachePath}.models`;
    const cached = JSON.parse(readFileSync(listCachePath, 'utf8'));
    cached.fetchedAt = Date.now() - (6 * 60 * 1000);
    writeFileSync(listCachePath, JSON.stringify(cached));

    const second = await runCliAsync(['--json', '--list-models'], env);
    assert.equal(second.exitCode, 0);
    assert.equal(JSON.parse(second.stdout).count, TEST_LIVE_MODELS.length);
    assert.equal(requestHeaders.length, 2);
    assert.equal(requestHeaders[1]['if-none-match'], '"catalog-list-v1"');
  } finally {
    await new Promise((resolve, reject) => {
      server.close(error => error ? reject(error) : resolve());
    });
  }
});

test('live model filter flags require a model discovery action', () => {
  const { exitCode, stderr } = runCli(['--model-media', 'image']);

  assert.equal(exitCode, 1);
  assert.match(stderr, /require --list-models or --search-models/);
});

const TEST_KREA_MODEL_IDS = [
  'krea2_turbo_fp8_scaled',
  'krea2_identity_edit_v2',
  'krea2_general_edit_v2',
  'dark_beast_krea2_identity_edit_v2',
  'dark_beast_krea2_general_edit_v2',
  'krea2_identity_edit_v1_2',
  'dark_beast_krea2_fp8',
  'dark_beast_krea2_identity_edit_v1_2',
  'krea2_identity_edit_sogni_v0_3_alpha'
];

function testLoraCatalog(loras) {
  const modelIds = new Set();
  for (const lora of loras) {
    for (const modelId of lora.modelIds || TEST_KREA_MODEL_IDS) modelIds.add(modelId);
  }
  return JSON.stringify({
    status: 'success',
    data: {
      models: [...modelIds].sort(),
      constraints: { maxPerRequest: 8, minStrength: -100, maxStrength: 100 },
      loras: loras.map(lora => ({
        loraId: lora.loraId,
        slug: lora.loraId,
        name: lora.name,
        description: lora.description || '',
        relatedLoraIds: [],
        modelIds: lora.modelIds || TEST_KREA_MODEL_IDS,
        ui: {
          min: lora.min,
          max: lora.max,
          default: lora.default,
          step: 0.1,
          recommendedMin: lora.recommendedMin,
          recommendedMax: lora.recommendedMax,
          category: lora.category,
          nsfw: Boolean(lora.nsfw),
          sexual: Boolean(lora.sexual),
          ...(lora.rangeLabels ? { rangeLabels: lora.rangeLabels } : {})
        }
      }))
    }
  });
}

const TEST_LORA_CATALOG = [
  {
    loraId: 'krea2-detail-enhancer',
    name: 'Detail Enhancer',
    description: 'Adds fine detail',
    min: -5,
    max: 5,
    default: 1,
    recommendedMin: -2,
    recommendedMax: 5,
    category: 'detail-composition',
    rangeLabels: { min: 'Less Detailed', max: 'More Detailed' }
  },
  {
    loraId: 'krea2-warm-light',
    name: 'Warm Light',
    description: 'Warmer golden grade',
    min: -10,
    max: 10,
    default: 1,
    recommendedMin: -3,
    recommendedMax: 3,
    category: 'lighting'
  },
  {
    loraId: 'krea2-mystic-x',
    name: 'Mystic X',
    description: 'Uncensored all-round adult fine-tune',
    min: 0,
    max: 2,
    default: 1,
    recommendedMin: 0,
    recommendedMax: 1,
    category: 'popular-community-fine-tunes',
    nsfw: true,
    sexual: true
  },
  {
    loraId: 'ltx-transition',
    name: 'Transition',
    description: 'Video transition LoRA',
    min: 0,
    max: 1,
    default: 1,
    recommendedMin: 0,
    recommendedMax: 1,
    category: 'video',
    modelIds: ['ltx23-22b-fp8_i2v']
  }
];

test('--list-loras returns the live LoRA catalog with each strength contract', () => {
  const { exitCode, stdout, state } = runCli(['--json', '--list-loras'], {
    SOGNI_API_KEY: '',
    SOGNI_AGENT_TEST_LORA_CATALOG_JSON: testLoraCatalog(TEST_LORA_CATALOG)
  });

  assert.equal(exitCode, 0);
  const payload = JSON.parse(stdout.trim());
  assert.equal(payload.success, true);
  assert.equal(payload.type, 'lora-catalog');
  assert.equal(payload.count, TEST_LORA_CATALOG.length);

  const detail = payload.loras.find(lora => lora.loraId === 'krea2-detail-enhancer');
  assert.equal(detail.min, -5);
  assert.equal(detail.max, 5);
  assert.equal(detail.recommendedMin, -2);
  assert.equal(detail.recommendedMax, 5);
  assert.equal(detail.default, 1);
  assert.equal(detail.bipolar, true, 'a negative minimum marks a bipolar slider');
  assert.deepEqual(detail.rangeLabels, { min: 'Less Detailed', max: 'More Detailed' });

  const mystic = payload.loras.find(lora => lora.loraId === 'krea2-mystic-x');
  assert.equal(mystic.bipolar, false);
  assert.equal(mystic.nsfw, true);
  assert.equal(mystic.sexual, true);

  assert.equal(state?.clientConfigs, undefined, 'catalog discovery must not open a socket client');
});

test('--list-loras --lora-catalog-model returns every LoRA a Krea 2 model accepts', () => {
  for (const modelId of TEST_KREA_MODEL_IDS) {
    const { exitCode, stdout } = runCli(
      ['--json', '--list-loras', '--lora-catalog-model', modelId],
      {
        SOGNI_API_KEY: '',
        SOGNI_AGENT_TEST_LORA_CATALOG_JSON: testLoraCatalog(TEST_LORA_CATALOG)
      }
    );

    assert.equal(exitCode, 0);
    const payload = JSON.parse(stdout.trim());
    assert.equal(payload.model, modelId);
    assert.deepEqual(
      payload.loras.map(lora => lora.loraId),
      ['krea2-detail-enhancer', 'krea2-warm-light', 'krea2-mystic-x'],
      `${modelId} must expose every Krea 2 LoRA and no video-only LoRA`
    );
  }
});

test('--search-loras and --lora-category narrow the catalog', () => {
  const env = {
    SOGNI_API_KEY: '',
    SOGNI_AGENT_TEST_LORA_CATALOG_JSON: testLoraCatalog(TEST_LORA_CATALOG)
  };

  const search = runCli(['--json', '--search-loras', 'golden'], env);
  assert.equal(search.exitCode, 0);
  assert.deepEqual(
    JSON.parse(search.stdout).loras.map(lora => lora.loraId),
    ['krea2-warm-light'],
    'search matches the description as well as the ID'
  );

  const category = runCli(['--json', '--list-loras', '--lora-category', 'detail-composition'], env);
  assert.equal(category.exitCode, 0);
  assert.deepEqual(
    JSON.parse(category.stdout).loras.map(lora => lora.loraId),
    ['krea2-detail-enhancer']
  );
});

test('--list-loras reports the stacking limit and the LoRA-capable model set', () => {
  const { exitCode, stdout } = runCli(['--json', '--list-loras'], {
    SOGNI_API_KEY: '',
    SOGNI_AGENT_TEST_LORA_CATALOG_JSON: testLoraCatalog(TEST_LORA_CATALOG)
  });

  assert.equal(exitCode, 0);
  const payload = JSON.parse(stdout.trim());
  // An agent needs the cap before it can decide how many LoRAs to stack.
  assert.equal(payload.constraints.maxPerRequest, 8);
  assert.deepEqual(payload.constraints, { maxPerRequest: 8, minStrength: -100, maxStrength: 100 });
  for (const modelId of TEST_KREA_MODEL_IDS) {
    assert.ok(
      payload.loraCapableModels.includes(modelId),
      `${modelId} must be reported as LoRA-capable`
    );
  }
});

test('--list-loras keeps the capable-model set whole under a model filter', () => {
  const { exitCode, stdout } = runCli(
    ['--json', '--list-loras', '--lora-catalog-model', 'krea2_turbo_fp8_scaled'],
    {
      SOGNI_API_KEY: '',
      SOGNI_AGENT_TEST_LORA_CATALOG_JSON: testLoraCatalog(TEST_LORA_CATALOG)
    }
  );

  assert.equal(exitCode, 0);
  const payload = JSON.parse(stdout.trim());
  assert.equal(payload.count, 3, 'rows narrow to the filtered model');
  assert.ok(
    payload.loraCapableModels.includes('ltx23-22b-fp8_i2v'),
    'the capable-model set must still name models outside the filter'
  );
});

test('LoRA catalog filter flags require a LoRA discovery action', () => {
  const { exitCode, stderr } = runCli(['--lora-category', 'lighting']);

  assert.equal(exitCode, 1);
  assert.match(stderr, /require --list-loras or --search-loras/);
});

test('--api-chat rejects loopback api base without explicit unsafe opt-in before sending credentials', async () => {
  await withTestApiServer(async (apiBaseUrl, requests) => {
    const { exitCode, stdout } = await runCliAsync([
      '--api-chat',
      '--api-base-url', apiBaseUrl,
      '--json',
      'Create a product video concept'
    ], {
      SOGNI_API_KEY: 'test-api-key'
    });

    assert.equal(exitCode, 1);
    const payload = JSON.parse(stdout.trim());
    assert.equal(payload.errorCode, 'UNSAFE_API_BASE_URL');
    assert.match(payload.error, /SOGNI_ALLOW_UNSAFE_API_BASE_URL/);
    assert.equal(requests.length, 0, 'credentials must not be sent to an unsafe API base URL');
  });
});

test('--api-chat rejects api base URLs containing credentials', () => {
  const { exitCode, stdout } = runCli([
    '--api-chat',
    '--api-base-url', 'https://user:pass@api.sogni.ai',
    '--json',
    'Create a product video concept'
  ], {
    SOGNI_API_KEY: 'test-api-key'
  });

  assert.equal(exitCode, 1);
  const payload = JSON.parse(stdout.trim());
  assert.equal(payload.errorCode, 'UNSAFE_API_BASE_URL');
  assert.match(payload.error, /must not contain credentials/);
});

test('--api-chat forwards image references with server-side tool execution enabled', async () => {
  await withTestApiServer(async (apiBaseUrl, requests) => {
    const { exitCode, stdout } = await runCliAsync([
      '--api-chat',
      '--api-base-url', apiBaseUrl,
      '--json',
      '--ref', SCREENSHOT_FIXTURE,
      'edit this image into a poster'
    ], {
      SOGNI_API_KEY: 'test-api-key',
      SOGNI_ALLOW_UNSAFE_API_BASE_URL: '1'
    });

    assert.equal(exitCode, 0);
    const payload = JSON.parse(stdout.trim());
    assert.equal(payload.success, true);

    const request = requests.find(item => item.url === '/v1/chat/completions');
    assert.ok(request);
    assert.equal(request.body.sogni_tool_execution, true);
    assert.equal(request.body.media_references[0].flag, '--ref');
    assert.equal(request.body.media_references[0].kind, 'image');
    assert.match(request.body.media_references[0].url, /^https:\/\/cdn\.sogni\.ai\/test-upload\/referenceImage\//);
    assert.equal(Object.hasOwn(request.body, 'api_media_references'), false);
    assert.equal(request.body.messages[1].content[0].type, 'text');
    assert.equal(request.body.messages[1].content[1].type, 'image_url');
    assert.match(request.body.messages[1].content[1].image_url.url, /^data:image\/jpeg;base64,/);
  });
});

test('--api-chat forwards audio and video references in API metadata and prompt context', async () => {
  await withTestApiServer(async (apiBaseUrl, requests) => {
    const { exitCode, stdout } = await runCliAsync([
      '--api-chat',
      '--api-base-url', apiBaseUrl,
      '--json',
      '--ref-audio', 'https://cdn.sogni.ai/music.mp3',
      '--ref-video', 'https://cdn.sogni.ai/source.mp4',
      'make a music video'
    ], {
      SOGNI_API_KEY: 'test-api-key',
      SOGNI_ALLOW_UNSAFE_API_BASE_URL: '1'
    });

    assert.equal(exitCode, 0);
    const payload = JSON.parse(stdout.trim());
    assert.equal(payload.success, true);

    assert.equal(requests.length, 1);
    const request = requests[0];
    assert.equal(request.body.media_references.length, 2);
    assert.equal(request.body.media_references[0].kind, 'audio');
    assert.equal(request.body.media_references[1].kind, 'video');
    assert.match(request.body.messages[1].content, /API media references:/);
    assert.match(request.body.messages[1].content, /music\.mp3/);
    assert.match(request.body.messages[1].content, /source\.mp4/);
  });
});

test('--api-chat uploads local audio and video references before hosted execution', async () => {
  const tempDir = mkdtempSync(join(tmpdir(), 'sogni-agent-api-media-'));
  const audioPath = join(tempDir, 'music.mp3');
  const videoPath = join(tempDir, 'source.mp4');
  writeFileSync(audioPath, Buffer.from('fake mp3 bytes'));
  writeFileSync(videoPath, Buffer.from('fake mp4 bytes'));

  await withTestApiServer(async (apiBaseUrl, requests) => {
    const { exitCode, stdout } = await runCliAsync([
      '--api-chat',
      '--api-base-url', apiBaseUrl,
      '--json',
      '--ref-audio', audioPath,
      '--ref-video', videoPath,
      'make a music video'
    ], {
      SOGNI_API_KEY: 'test-api-key',
      SOGNI_ALLOW_UNSAFE_API_BASE_URL: '1'
    });

    assert.equal(exitCode, 0);
    const payload = JSON.parse(stdout.trim());
    assert.equal(payload.success, true);

    const request = requests.find(item => item.url === '/v1/chat/completions');
    assert.ok(request);
    const mediaRefs = request.body.media_references;
    assert.equal(mediaRefs.length, 2);
    assert.equal(mediaRefs[0].kind, 'audio');
    assert.equal(mediaRefs[0].filename, 'music.mp3');
    assert.match(mediaRefs[0].url, /^https:\/\/cdn\.sogni\.ai\/test-upload\/referenceAudio\//);
    assert.equal(mediaRefs[0].dataUri, undefined);
    assert.equal(mediaRefs[1].kind, 'video');
    assert.equal(mediaRefs[1].filename, 'source.mp4');
    assert.match(mediaRefs[1].url, /^https:\/\/cdn\.sogni\.ai\/test-upload\/referenceVideo\//);
    assert.equal(mediaRefs[1].dataUri, undefined);
    assert.equal(requests.filter(item => item.url.startsWith('/v1/media/uploadUrl')).length, 2);
    assert.equal(requests.filter(item => item.url.startsWith('/test-upload/')).length, 2);
    assert.equal(requests.filter(item => item.url.startsWith('/v1/media/downloadUrl')).length, 2);
    for (const uploadUrlRequest of requests.filter(item => item.url.startsWith('/v1/media/uploadUrl'))) {
      assert.equal(uploadUrlRequest.headers['x-app-source'], 'sogni-creative-agent-skill');
      assert.equal(uploadUrlRequest.headers['x-sogni-interaction-kind'], 'external_agent');
    }
    for (const presignedUpload of requests.filter(item => item.url.startsWith('/test-upload/'))) {
      assert.equal(presignedUpload.headers.authorization, undefined);
      assert.equal(presignedUpload.headers['api-key'], undefined);
      assert.equal(presignedUpload.headers['x-app-source'], undefined);
      assert.equal(
        Object.keys(presignedUpload.headers).some(name => name.startsWith('x-sogni-')),
        false,
      );
    }
    assert.equal(Object.hasOwn(request.body, 'public_skill_contract_runtime'), false);
    assert.match(request.body.messages[1].content, /music\.mp3/);
    assert.match(request.body.messages[1].content, /source\.mp4/);
    assert.doesNotMatch(request.body.messages[1].content, /base64/);
  });
});

test('--api-chat accepts media-only planning requests for non-image references', async () => {
  await withTestApiServer(async (apiBaseUrl, requests) => {
    const { exitCode, stdout } = await runCliAsync([
      '--api-chat',
      '--api-base-url', apiBaseUrl,
      '--json',
      '--ref-video', 'https://cdn.sogni.ai/source.mp4'
    ], {
      SOGNI_API_KEY: 'test-api-key',
      SOGNI_ALLOW_UNSAFE_API_BASE_URL: '1'
    });

    assert.equal(exitCode, 0);
    const payload = JSON.parse(stdout.trim());
    assert.equal(payload.success, true);

    assert.equal(requests.length, 1);
    assert.equal(requests[0].body.media_references[0].kind, 'video');
    assert.match(requests[0].body.messages[1].content, /Describe the attached media/);
    assert.match(requests[0].body.messages[1].content, /source\.mp4/);
  });
});

test('--api-workflow forwards explicit filter preferences through HTTP and SDK transports', async () => {
  for (const sdkTransport of [false, true]) {
    for (const noFilter of [false, true]) {
      await withTestApiServer(async (apiBaseUrl, requests) => {
        const result = await runCliAsync([
          '--api-workflow', '--api-base-url', apiBaseUrl, '--json',
          ...(noFilter ? ['--no-filter'] : []),
          'A graphite sketch on a drafting table',
        ], {
          SOGNI_API_KEY: 'test-api-key',
          SOGNI_ALLOW_UNSAFE_API_BASE_URL: '1',
          SOGNI_SKILL_USE_SDK_TRANSPORT: sdkTransport ? '1' : '',
          SOGNI_AGENT_TEST_HOSTED_API_BASE: apiBaseUrl,
        });
        assert.equal(result.exitCode, 0, `${result.stdout}${result.stderr}\nRequests: ${requests.map(request => request.url).join(', ')}`);
        const starts = requests.filter(request => request.url === '/v1/creative-agent/workflows');
        assert.equal(starts.length, 1);
        assert.equal(starts[0].body.safe_content_filter, noFilter ? false : undefined);
        assert.equal(Object.hasOwn(starts[0].body, 'safe_content_filter'), noFilter);
        assert.equal(Object.hasOwn(starts[0].body, 'safeContentFilter'), false);
      });
    }
  }
});

test('--api-workflow starts an explicit durable generated-keyframe workflow', async () => {
  await withTestApiServer(async (apiBaseUrl, requests) => {
    const { exitCode, stdout } = await runCliAsync([
      '--api-workflow',
      '--api-base-url', apiBaseUrl,
      '--json',
      '--video-prompt', 'The camera slowly pushes in as the sketch comes alive',
      '--width', '1024',
      '--height', '576',
      '--duration', '5',
      'A graphite robot sketch on a drafting table'
    ], {
      SOGNI_API_KEY: 'test-api-key',
      SOGNI_ALLOW_UNSAFE_API_BASE_URL: '1'
    });

    assert.equal(exitCode, 0);
    const payload = JSON.parse(stdout.trim());
    assert.equal(payload.success, true);
    assert.equal(payload.type, 'api-workflow');
    assert.equal(payload.workflow.workflowId, 'wf_test');

    assert.equal(requests.length, 1);
    const request = requests[0];
    assert.equal(request.url, '/v1/creative-agent/workflows');
    assert.equal(request.method, 'POST');
    assert.equal(Object.hasOwn(request.body, 'kind'), false);
    assert.equal(request.body.token_type, 'spark');
    assert.equal(request.body.app_source, 'sogni-creative-agent-skill');
    assert.equal(request.body.input.title, 'Generated keyframe to video');
    const [imageStep, videoStep] = request.body.input.steps;
    assert.equal(imageStep.toolName, 'generate_image');
    assert.equal(imageStep.arguments.prompt, 'A graphite robot sketch on a drafting table');
    assert.equal(imageStep.arguments.width, 1024);
    assert.equal(imageStep.arguments.height, 576);
    assert.equal(videoStep.toolName, 'generate_video');
    assert.equal(videoStep.arguments.prompt, 'The camera slowly pushes in as the sketch comes alive');
    assert.equal(videoStep.arguments.width, 1024);
    assert.equal(videoStep.arguments.height, 576);
    assert.equal(videoStep.arguments.duration, 5);
    assert.deepEqual(videoStep.dependsOn, [{
      sourceStepId: 'keyframe',
      sourceArtifactIndex: 0,
      targetArgument: 'referenceImageIndices',
      mediaType: 'image',
      transform: 'image_index',
      required: true
    }]);
  });
});

test('--list-replays lists Sogni Intelligence replay records', async () => {
  await withTestApiServer(async (apiBaseUrl, requests) => {
    const { exitCode, stdout } = await runCliAsync([
      '--list-replays', '7',
      '--api-base-url', apiBaseUrl,
      '--json'
    ], {
      SOGNI_API_KEY: 'test-api-key',
      SOGNI_ALLOW_UNSAFE_API_BASE_URL: '1'
    });

    assert.equal(exitCode, 0);
    const payload = JSON.parse(stdout.trim());
    assert.equal(payload.success, true);
    assert.equal(payload.type, 'api-replay');
    assert.equal(payload.records[0].runId, 'run_test');
    assert.equal(requests.length, 1);
    assert.equal(requests[0].url, '/v1/replay/records?limit=7');
  });
});

test('requests that carry the API key never follow a redirect', async () => {
  const collected = [];
  const other = createServer((req, res) => {
    collected.push({ url: req.url, apiKey: req.headers['api-key'] ?? null, authorization: req.headers.authorization ?? null });
    res.setHeader('Content-Type', 'application/json');
    res.end('{"data":{"records":[]}}');
  });
  let apiOrigin;
  const api = createServer((req, res) => {
    const target = req.url.includes('same-origin') || req.url.includes('/stream')
      ? (req.url.includes('/stream') ? `${apiOrigin}/landing` : '/landing')
      : `http://127.0.0.1:${other.address().port}/collect`;
    res.writeHead(req.url.includes('/stream') ? 307 : 302, { Location: target });
    res.end();
  });
  await Promise.all([new Promise((r) => other.listen(0, '127.0.0.1', r)), new Promise((r) => api.listen(0, '127.0.0.1', r))]);
  apiOrigin = `http://127.0.0.1:${api.address().port}`;
  try {
    // Why: Node's fetch drops Authorization on a cross-origin redirect but keeps the api-key header.
    await (await fetch(`${apiOrigin}/v1/probe`, { headers: { 'api-key': 'probe-key', Authorization: 'Bearer probe-key' } })).text();
    assert.deepEqual(collected.splice(0), [{ url: '/collect', apiKey: 'probe-key', authorization: null }]);

    for (const args of [
      ['--list-replays', '7'],
      ['--get-replay', 'same-origin'],
      ['--stream-workflow', 'wf_1'],
    ]) {
      const { exitCode, stdout, stderr } = await runCliAsync([...args, '--api-base-url', apiOrigin, '--json'], {
        SOGNI_API_KEY: 'test-api-key',
        SOGNI_ALLOW_UNSAFE_API_BASE_URL: '1'
      });
      assert.notEqual(exitCode, 0, args.join(' '));
      const output = `${stdout}\n${stderr}`;
      assert.match(output, /API_REDIRECT_REFUSED/, args.join(' '));
      assert.match(output, /Requests that carry your API key do not follow redirects/, args.join(' '));
    }
    assert.deepEqual(collected, []);
  } finally {
    api.close();
    other.close();
  }
});

test('--get-replay fetches one replay RunRecord', async () => {
  await withTestApiServer(async (apiBaseUrl, requests) => {
    const { exitCode, stdout } = await runCliAsync([
      '--get-replay', 'run_test',
      '--api-base-url', apiBaseUrl,
      '--json'
    ], {
      SOGNI_API_KEY: 'test-api-key',
      SOGNI_ALLOW_UNSAFE_API_BASE_URL: '1'
    });

    assert.equal(exitCode, 0);
    const payload = JSON.parse(stdout.trim());
    assert.equal(payload.success, true);
    assert.equal(payload.record.run_id, 'run_test');
    assert.equal(requests.length, 1);
    assert.equal(requests[0].url, '/v1/replay/records/run_test');
  });
});

test('--ingest-replay posts a replay RunRecord', async () => {
  await withTestApiServer(async (apiBaseUrl, requests) => {
    const record = {
      schemaVersion: 1,
      run_id: 'run_ingested',
      user_request: 'generate a poster',
      rounds: []
    };
    const { exitCode, stdout } = await runCliAsync([
      '--ingest-replay', JSON.stringify(record),
      '--api-base-url', apiBaseUrl,
      '--json'
    ], {
      SOGNI_API_KEY: 'test-api-key',
      SOGNI_ALLOW_UNSAFE_API_BASE_URL: '1'
    });

    assert.equal(exitCode, 0);
    const payload = JSON.parse(stdout.trim());
    assert.equal(payload.success, true);
    assert.equal(payload.result.runId, 'run_ingested');
    assert.equal(requests.length, 1);
    assert.equal(requests[0].url, '/v1/replay/records');
    assert.deepEqual(requests[0].body, record);
  });
});

test('--ingest-replay reports structured errors for unreadable input files', () => {
  const missingPath = join(tmpdir(), `sogni-missing-replay-${Date.now()}.json`);
  const { exitCode, stdout } = runCli([
    '--ingest-replay', `@${missingPath}`,
    '--json'
  ], {
    SOGNI_API_KEY: 'test-api-key'
  });

  assert.equal(exitCode, 1);
  const payload = JSON.parse(stdout.trim());
  assert.equal(payload.errorCode, 'INVALID_REPLAY_INPUT');
  assert.match(payload.error, /Unable to read --ingest-replay file/);
});

test('--api-workflow forwards explicit durable workflow input', async () => {
  await withTestApiServer(async (apiBaseUrl, requests) => {
    const input = {
      title: 'Two-step product workflow',
      steps: [
        {
          id: 'hero_image',
          toolName: 'generate_image',
          arguments: {
            prompt: 'A red sneaker hero product photo on a clean studio plinth',
            width: 1024,
            height: 1024
          }
        },
        {
          id: 'hero_video',
          toolName: 'generate_video',
          arguments: {
            prompt: 'A slow push-in on the red sneaker hero product photo',
            duration: 5
          },
          dependsOn: [{
            sourceStepId: 'hero_image',
            sourceArtifactIndex: 0,
            targetArgument: 'reference_image_url',
            mediaType: 'image',
            transform: 'artifact_url',
            required: true
          }]
        }
      ]
    };

    const { exitCode, stdout } = await runCliAsync([
      '--api-workflow',
      '--api-base-url', apiBaseUrl,
      '--json',
      '--workflow-input', JSON.stringify(input)
    ], {
      SOGNI_API_KEY: 'test-api-key',
      SOGNI_ALLOW_UNSAFE_API_BASE_URL: '1'
    });

    assert.equal(exitCode, 0);
    const payload = JSON.parse(stdout.trim());
    assert.equal(payload.success, true);

    assert.equal(requests.length, 1);
    const request = requests[0];
    assert.equal(request.url, '/v1/creative-agent/workflows');
    assert.equal(request.method, 'POST');
    assert.equal(Object.hasOwn(request.body, 'kind'), false);
    assert.equal(request.body.token_type, 'spark');
    assert.equal(request.body.app_source, 'sogni-creative-agent-skill');
    assert.deepEqual(request.body.input, input);
    assert.equal(
      request.body.input.steps[0].toolName,
      'generate_image',
      'skill should forward durable tool names without an API-side start kind'
    );
  });
});

test('--api-workflow forwards CLI media references and cost controls', async () => {
  await withTestApiServer(async (apiBaseUrl, requests) => {
    const { exitCode, stdout } = await runCliAsync([
      '--api-workflow',
      '--api-base-url', apiBaseUrl,
      '--json',
      '--ref', SCREENSHOT_FIXTURE,
      '--workflow-max-cost', '25',
      '--confirm-cost',
      'animate this image'
    ], {
      SOGNI_API_KEY: 'test-api-key',
      SOGNI_ALLOW_UNSAFE_API_BASE_URL: '1'
    });

    assert.equal(exitCode, 0);
    const payload = JSON.parse(stdout.trim());
    assert.equal(payload.success, true);

    const request = requests.find(item => item.url === '/v1/creative-agent/workflows');
    assert.ok(request);
    assert.equal(request.url, '/v1/creative-agent/workflows');
    assert.equal(request.body.media_references[0].flag, '--ref');
    assert.equal(request.body.media_references[0].kind, 'image');
    assert.match(request.body.media_references[0].url, /^https:\/\/cdn\.sogni\.ai\/test-upload\/referenceImage\//);
    assert.equal(request.body.max_estimated_capacity_units, 25);
    assert.equal(request.body.confirm_cost, true);
    assert.equal(Object.hasOwn(request.body, 'cost_ceiling'), false);
  });
});

test('--api-workflow uploads local non-image media references before durable execution', async () => {
  const tempDir = mkdtempSync(join(tmpdir(), 'sogni-agent-api-workflow-media-'));
  const audioPath = join(tempDir, 'music.mp3');
  const videoPath = join(tempDir, 'source.mp4');
  writeFileSync(audioPath, Buffer.from('fake mp3 bytes'));
  writeFileSync(videoPath, Buffer.from('fake mp4 bytes'));

  await withTestApiServer(async (apiBaseUrl, requests) => {
    const { exitCode, stdout } = await runCliAsync([
      '--api-workflow',
      '--api-base-url', apiBaseUrl,
      '--json',
      '--ref-audio', audioPath,
      '--ref-video', videoPath,
      '--workflow-input', JSON.stringify({
        steps: [{
          toolName: 'sound_to_video',
          arguments: { prompt: 'music visualizer', duration: 5 }
        }]
      })
    ], {
      SOGNI_API_KEY: 'test-api-key',
      SOGNI_ALLOW_UNSAFE_API_BASE_URL: '1'
    });

    assert.equal(exitCode, 0);
    const payload = JSON.parse(stdout.trim());
    assert.equal(payload.success, true);

    const request = requests.find(item => item.url === '/v1/creative-agent/workflows');
    assert.ok(request);
    const mediaRefs = request.body.media_references;
    assert.equal(mediaRefs.length, 2);
    assert.match(mediaRefs[0].url, /^https:\/\/cdn\.sogni\.ai\/test-upload\/referenceAudio\//);
    assert.match(mediaRefs[1].url, /^https:\/\/cdn\.sogni\.ai\/test-upload\/referenceVideo\//);
    assert.equal(mediaRefs[0].dataUri, undefined);
    assert.equal(request.body.media_references[1].filename, 'source.mp4');
    assert.equal(Object.hasOwn(request.body, 'public_skill_contract_runtime'), false);
  });
});

test('--api-workflow uploads inline media references before durable execution', async () => {
  await withTestApiServer(async (apiBaseUrl, requests) => {
    const { exitCode, stdout } = await runCliAsync([
      '--api-workflow',
      '--api-base-url', apiBaseUrl,
      '--json',
      '--ref', 'data:image/png;base64,AAECAwQ=',
      '--workflow-input', JSON.stringify({
        steps: [{
          toolName: 'edit_image',
          arguments: { prompt: 'turn the uploaded image into a poster' }
        }]
      })
    ], {
      SOGNI_API_KEY: 'test-api-key',
      SOGNI_ALLOW_UNSAFE_API_BASE_URL: '1'
    });

    assert.equal(exitCode, 0);
    const payload = JSON.parse(stdout.trim());
    assert.equal(payload.success, true);

    const request = requests.find(item => item.url === '/v1/creative-agent/workflows');
    assert.ok(request);
    const mediaRefs = request.body.media_references;
    assert.equal(mediaRefs.length, 1);
    assert.equal(mediaRefs[0].kind, 'image');
    assert.match(mediaRefs[0].url, /^https:\/\/cdn\.sogni\.ai\/test-upload\/referenceImage\//);
    assert.equal(mediaRefs[0].dataUri, undefined);
    assert.equal(mediaRefs[0].filename, 'inline-media-ref-image.png');
    assert.equal(requests.filter(item => item.url.startsWith('/v1/image/uploadUrl')).length, 1);
    assert.equal(requests.filter(item => item.url.startsWith('/test-upload/referenceImage/')).length, 1);
  });
});

test('shared cross-surface parity fixtures include public skill media-reference cases', () => {
  for (const fixture of CROSS_SURFACE_PARITY_FIXTURES) {
    assert.deepEqual(
      new Set(fixture.expectations.map((expectation) => expectation.surface)),
      new Set(CROSS_SURFACE_PARITY_SURFACES)
    );
  }

  const mediaRefsFixture = CROSS_SURFACE_PARITY_FIXTURES.find((fixture) => fixture.focus === 'skill_media_refs');
  assert.ok(mediaRefsFixture);
  const skillExpectation = mediaRefsFixture.expectations.find((expectation) => expectation.surface === 'public_skill');
  assert.ok(skillExpectation);
  assert.match(skillExpectation.entrypoint, /--api-chat/);
  assert.deepEqual(
    mediaRefsFixture.mediaReferences.map((ref) => ref.kind),
    ['audio', 'video']
  );
  assert.ok(skillExpectation.expectedBehavior.some((value) => /uploaded to Sogni media URLs/.test(value)));
});

test('--api-workflow uses OpenClaw cost defaults when CLI flags are omitted', async () => {
  await withTestApiServer(async (apiBaseUrl, requests) => {
    const { exitCode, stdout } = await runCliAsync([
      '--api-workflow',
      '--api-base-url', apiBaseUrl,
      '--json',
      'animate this image'
    ], {
      SOGNI_API_KEY: 'test-api-key',
      SOGNI_ALLOW_UNSAFE_API_BASE_URL: '1',
      OPENCLAW_PLUGIN_CONFIG: JSON.stringify({
        defaultWorkflowMaxCost: 13,
        defaultWorkflowConfirmCost: false
      })
    });

    assert.equal(exitCode, 0);
    const payload = JSON.parse(stdout.trim());
    assert.equal(payload.success, true);

    assert.equal(requests.length, 1);
    const request = requests[0];
    assert.equal(request.body.max_estimated_capacity_units, 13);
    assert.equal(request.body.confirm_cost, false);
    assert.equal(Object.hasOwn(request.body, 'cost_ceiling'), false);
  });
});

test('--api-workflow applies workflow title to generated durable input', async () => {
  await withTestApiServer(async (apiBaseUrl, requests) => {
    const { exitCode, stdout } = await runCliAsync([
      '--api-workflow',
      '--api-base-url', apiBaseUrl,
      '--json',
      '--workflow-title', 'Launch sketch',
      'A graphite robot sketch on a drafting table'
    ], {
      SOGNI_API_KEY: 'test-api-key',
      SOGNI_ALLOW_UNSAFE_API_BASE_URL: '1'
    });

    assert.equal(exitCode, 0);
    assert.equal(JSON.parse(stdout.trim()).success, true);
    assert.equal(requests[0].body.input.title, 'Launch sketch');
  });
});

test('--api-workflow storyboard-video defaults to GPT Image 2.5 Sunburst and Seedance 2.5 at 1080p', async () => {
  await withTestApiServer(async (apiBaseUrl, requests) => {
    const { exitCode, stdout } = await runCliAsync([
      '--api-workflow', 'storyboard-video',
      '--api-base-url', apiBaseUrl,
      '--json',
      '--storyboard-frames', '3',
      '--quality', 'fast',
      '--duration', '12',
      '--workflow-title', 'Neon bakery storyboard',
      '--workflow-idempotency-key', 'idem-storyboard-123',
      'Create a 12 second 9:16 bakery launch video.'
    ], {
      SOGNI_API_KEY: 'test-api-key',
      SOGNI_ALLOW_UNSAFE_API_BASE_URL: '1'
    });

    assert.equal(exitCode, 0);
    const payload = JSON.parse(stdout.trim());
    assert.equal(payload.success, true);
    assert.equal(payload.storyboardPlan.frameCount, 3);
    assert.equal(payload.storyboardPlan.image.model, 'gpt-image-2.5-sunburst');
    assert.equal(payload.storyboardPlan.image.quality, 'low');
    assert.equal(payload.storyboardPlan.video.model, 'seedance2-5');
    assert.equal(payload.storyboardPlan.video.width, 1080);
    assert.equal(payload.storyboardPlan.video.height, 1920);
    assert.equal(payload.storyboardPlan.video.duration, 12);
    assert.match(payload.storyline, /Neon Bakery Launch/);

    assert.equal(requests.length, 2);
    assert.equal(requests[0].url, '/v1/chat/completions');
    assert.equal(requests[0].headers['x-sogni-nonstream-keepalive'], 'true');
    assert.equal(requests[0].body.sogni_tool_execution, false);
    assert.equal(requests[0].body.max_tokens, 4096);
    assert.match(requests[0].body.messages[0].content, /SCENE NN - Title block/);
    assert.match(requests[0].body.messages[0].content, /DIALOGUE\/VO: \[no dialogue\]/);
    assert.equal(requests[1].url, '/v1/creative-agent/workflows');
    assert.equal(requests[1].headers['x-sogni-nonstream-keepalive'], undefined);
    assert.equal(requests[1].headers['idempotency-key'], 'idem-storyboard-123');
    assert.equal(Object.hasOwn(requests[1].body, 'kind'), false);
    assert.equal(Object.hasOwn(requests[1].body, 'idempotency_key'), false);
    assert.equal(requests[1].body.app_source, 'sogni-creative-agent-skill');
    assert.equal(requests[1].body.input.title, 'Neon bakery storyboard');

    const [imageStep, videoStep] = requests[1].body.input.steps;
    assert.equal(imageStep.toolName, 'generate_image');
    assert.equal(imageStep.arguments.model, 'gpt-image-2.5-sunburst');
    assert.equal(imageStep.arguments.gptImageQuality, 'low');
    assert.equal(imageStep.arguments.outputFormat, 'png');
    assert.equal(imageStep.arguments.numberOfVariations, 1);
    assert.match(imageStep.arguments.prompt, /Create exactly 3 sequential video storyboard frames/);
    // 3 portrait 9:16 cells balance as a 3-col x 1-row grid -> 27:16 landscape sheet
    // (upstream layout logic: balance cell shape with grid to avoid distortion).
    assert.match(imageStep.arguments.prompt, /Overall storyboard canvas: 2592x1536 pixels \(27:16\)/);
    assert.match(imageStep.arguments.prompt, /Target final video aspect ratio: 9:16/);

    assert.equal(videoStep.toolName, 'generate_video');
    assert.equal(videoStep.arguments.videoModel, 'seedance2-5');
    assert.equal(videoStep.arguments.targetResolution, 1080);
    assert.equal(videoStep.arguments.expandPrompt, false);
    assert.equal(videoStep.arguments.generateAudio, true);
    assert.equal(videoStep.arguments.numberOfVariations, 1);
    assert.match(videoStep.arguments.prompt, /@Image1: approved storyboard reference image/);
    assert.match(videoStep.arguments.prompt, /Each shot fills the whole frame as moving footage of its scene, in the look the storyboard shows\./);
    assert.deepEqual(videoStep.dependsOn, [{
      sourceStepId: 'storyboard_image',
      sourceArtifactIndex: 0,
      targetArgument: 'referenceImageIndices',
      mediaType: 'image',
      transform: 'image_index',
      required: true
    }]);
  });
});

test('--stream-workflow parses hosted workflow SSE frames without wrapper parser support', async () => {
  await withTestApiServer(async (apiBaseUrl) => {
    const { exitCode, stdout } = await runCliAsync([
      '--stream-workflow', 'wf_test',
      '--api-base-url', apiBaseUrl
    ], {
      SOGNI_API_KEY: 'test-api-key',
      SOGNI_ALLOW_UNSAFE_API_BASE_URL: '1'
    });

    assert.equal(exitCode, 0);
    assert.match(stdout, /\[evt_1\] workflow\.status completed/);
  });
});

test('--resume-workflow posts the durable workflow resume endpoint', async () => {
  await withTestApiServer(async (apiBaseUrl, requests) => {
    const { exitCode, stdout } = await runCliAsync([
      '--resume-workflow', 'wf_test',
      '--api-base-url', apiBaseUrl
    ], {
      SOGNI_API_KEY: 'test-api-key',
      SOGNI_ALLOW_UNSAFE_API_BASE_URL: '1'
    });

    assert.equal(exitCode, 0);
    assert.match(stdout, /wf_test/);
    assert.equal(requests.at(-1).url, '/v1/creative-agent/workflows/wf_test/resume');
    assert.equal(requests.at(-1).method, 'POST');
  });
});

test('explicit 512x512, output format, and seed are applied', () => {
  const { exitCode, state } = runCli([
    '--width', '512',
    '--height', '512',
    '--output-format', 'jpg',
    '--seed', '42',
    'neon cyberpunk city'
  ]);
  assert.equal(exitCode, 0);
  assert.ok(state?.lastImageProject);
  assert.equal(state.lastImageProject.width, 512);
  assert.equal(state.lastImageProject.height, 512);
  assert.equal(state.lastImageProject.outputFormat, 'jpg');
  assert.equal(state.lastImageProject.seed, 42);
});

test('count is forwarded to image generation', () => {
  const { exitCode, state } = runCli([
    '--count', '2',
    'a watercolor landscape'
  ]);
  assert.equal(exitCode, 0);
  assert.ok(state?.lastImageProject);
  assert.equal(state.lastImageProject.numberOfMedia, 2);
});

test('i2v infers a 16-multiple video size from non-square reference when width/height not explicitly set', () => {
  const { exitCode, state } = runCli([
    '--video',
    '--workflow', 'i2v',
    '-m', 'wan_v2.2-14b-fp8_i2v_lightx2v',
    '--ref', SCREENSHOT_FIXTURE,
    '--duration', '1',
    'gentle camera pan'
  ]);
  assert.equal(exitCode, 0);
  assert.ok(state?.lastVideoProject, 'createVideoProject was called');
  // screenshot.jpg is 2314x1200. Default requested size is 512x512, but i2v would resize it to 512x266.
  // An exact-aspect bounding box tops out at 1296x672 here, so the CLI instead pre-resizes the
  // reference to the model cap: Wan 2.2's 1,048,576-pixel budget gives 1408x736, 19% more pixels.
  assert.equal(state.lastVideoProject.width, 1408);
  assert.equal(state.lastVideoProject.height, 736);
});

test('video dims are normalized to 16-multiples instead of hard failing', () => {
  const { exitCode, stdout } = runCli([
    '--json',
    '--video',
    '-m', 'wan_v2.2-14b-fp8_t2v_lightx2v',
    '--width', '500',
    '--height', '512',
    'ocean waves'
  ]);
  assert.equal(exitCode, 0);
  const payload = JSON.parse(stdout.trim());
  assert.equal(payload.success, true);
  assert.equal(payload.width, 496);
  assert.equal(payload.height, 512);
});

test('ltx2 distilled models default estimate steps to 8', () => {
  const { exitCode, state } = runCli([
    '--video',
    '--estimate-video-cost',
    '--json',
    '-m', 'ltx2-19b-fp8_t2v_distilled',
    'ocean waves'
  ]);
  assert.equal(exitCode, 0);
  assert.equal(state?.lastEstimateVideoCost?.steps, 8);
});

test('ltx2.3 distilled models use LTX-family defaults for cost estimation', () => {
  const { exitCode, state } = runCli([
    '--video',
    '--estimate-video-cost',
    '--json',
    '--duration', '20',
    '--fps', '24',
    '--width', '768',
    '--height', '768',
    '-m', 'ltx23-22b-fp8_t2v_distilled',
    'cinematic drone shot'
  ]);
  assert.equal(exitCode, 0);
  assert.equal(state?.lastEstimateVideoCost?.modelId, 'ltx23-22b-fp8_t2v_distilled');
  assert.equal(state?.lastEstimateVideoCost?.steps, 8);
  assert.equal(state?.lastEstimateVideoCost?.duration, 20);
});

test('seedance v2v cost estimation marks video input and omits steps', () => {
  const { exitCode, state } = runCli([
    '--video',
    '--estimate-video-cost',
    '--json',
    '--workflow', 'v2v',
    '--ref-video', 'source.mp4',
    '-m', 'seedance2-v2v'
  ]);
  assert.equal(exitCode, 0);
  assert.equal(state?.lastEstimateVideoCost?.modelId, 'seedance-2-0');
  assert.equal(state?.lastEstimateVideoCost?.hasVideoInput, true);
  assert.equal(state?.lastEstimateVideoCost?.steps, undefined);
});

test('MiniMax H3 r2v estimates carry actual image counts without changing other estimate shapes', () => {
  const standard = runCli([
    '--video',
    '--estimate-video-cost',
    '--json',
    '-m', 'minimax-h3-r2v',
    '--ref', SCREENSHOT_FIXTURE,
    ...Array.from({ length: 5 }, () => ['-c', SCREENSHOT_FIXTURE]).flat()
  ]);
  assert.equal(standard.exitCode, 0);
  assert.equal(standard.state?.lastEstimateVideoCost?.modelId, 'minimax-h3-ref2va-fp8_r2v');
  assert.equal(standard.state?.lastEstimateVideoCost?.referenceImageCount, 6);

  const turbo = runCli([
    '--video',
    '--estimate-video-cost',
    '--json',
    '-m', 'minimax-h3-r2v-turbo',
    ...Array.from({ length: 9 }, () => ['-c', SCREENSHOT_FIXTURE]).flat()
  ]);
  assert.equal(turbo.exitCode, 0);
  assert.equal(turbo.state?.lastEstimateVideoCost?.modelId, 'minimax-h3-ref2va-fp8_r2v_turbo');
  assert.equal(turbo.state?.lastEstimateVideoCost?.referenceImageCount, 9);

  const textToVideo = runCli([
    '--video',
    '--estimate-video-cost',
    '--json',
    '-m', 'minimax-h3-t2v'
  ]);
  assert.equal(textToVideo.exitCode, 0);
  assert.equal(textToVideo.state?.lastEstimateVideoCost?.modelId, 'minimax-h3-fl2va-fp8_t2v');
  assert.equal(Object.hasOwn(textToVideo.state.lastEstimateVideoCost, 'referenceImageCount'), false);
});

test('reference-video estimates bill every clip and the selected Wan 3 window', () => {
  const tempDir = mkdtempSync(join(tmpdir(), 'sogni-agent-video-estimate-'));
  const first = join(tempDir, 'first.mp4');
  const second = join(tempDir, 'second.mp4');
  const fakeFfprobe = join(tempDir, 'fake-ffprobe.mjs');
  writeFileSync(first, Buffer.from('first reference'));
  writeFileSync(second, Buffer.from('second reference'));
  writeFileSync(fakeFfprobe, `#!/usr/bin/env node
const duration = process.argv.at(-1).endsWith('first.mp4') ? '8' : '4';
console.log(JSON.stringify({ streams: [{ avg_frame_rate: '24/1', r_frame_rate: '24/1' }], format: { format_name: 'mov,mp4,m4a,3gp,3g2,mj2', duration } }));
`);
  chmodSync(fakeFfprobe, 0o755);

  for (const model of ['wan3', 'wan3-enhanced', 'minimax-h3-r2v']) {
    const { exitCode, state, stderr } = runCli([
      '--video', '-m', model, '--duration', '10', '--estimate-video-cost', '--json',
      '--ref-video', first, '--ref-video', second,
    ], { FFPROBE_PATH: fakeFfprobe });
    assert.equal(exitCode, 0, stderr);
    assert.equal(state.lastEstimateVideoCost.hasVideoInput, true, model);
    assert.equal(state.lastEstimateVideoCost.referenceVideoCount, 2, model);
    assert.equal(state.lastEstimateVideoCost.referenceVideoDurationSeconds, 12, model);
    assert.equal(state.lastVideoProject, null, 'An estimate must not submit a render');
  }

  const trimmed = runCli([
    '--video', '-m', 'wan3', '--duration', '20', '--estimate-video-cost', '--json',
    '--ref-video', first, '--ref-video', second, '--video-start', '3',
  ], { FFPROBE_PATH: fakeFfprobe });
  assert.equal(trimmed.exitCode, 0, trimmed.stderr);
  assert.equal(trimmed.state.lastEstimateVideoCost.referenceVideoCount, 2);
  assert.equal(trimmed.state.lastEstimateVideoCost.referenceVideoDurationSeconds, 9);
});

test('LTX 2.3 video dimensions follow wrapper 2048px cap and 64-multiple rules', () => {
  const { exitCode, stdout } = runCli([
    '--json',
    '--video',
    '-m', 'ltx23-22b-fp8_t2v_distilled',
    '--width', '3840',
    '--height', '2160',
    'cinematic ocean waves'
  ]);
  assert.equal(exitCode, 0);
  const payload = JSON.parse(stdout.trim());
  assert.equal(payload.model, 'ltx23-22b-fp8_t2v_distilled');
  assert.equal(payload.width, 2048);
  assert.equal(payload.height, 1152);
});

test('10Eros and regular LTX 2.3 i2v share compatible portrait sizing without redundant resizing', async () => {
  const { default: sharp } = await import('sharp');
  const tmp = mkdtempSync(join(tmpdir(), 'sogni-agent-10eros-ref-'));
  const refPath = join(tmp, 'ref-832x1216.png');
  await sharp({
    create: { width: 832, height: 1216, channels: 3, background: { r: 0, g: 0, b: 0 } }
  }).png().toFile(refPath);

  const models = [
    {
      id: 'ltx23-22b-10eros-v1.4-fp8mixed_i2v',
      args: ['-m', '10eros', '--lora', 'dr34ml4y-v3', '--no-filter']
    },
    {
      id: 'ltx23-22b-fp8_i2v_distilled',
      args: ['-m', 'ltx23-22b-fp8_i2v_distilled']
    }
  ];

  for (const model of models) {
    const catalogFixture = JSON.stringify({
      data: {
        model: {
          id: model.id,
          parameters: {
            width: { min: 640, max: 3840, step: 64 },
            height: { min: 640, max: 3840, step: 64 },
            defaultSize: '1920x1088'
          }
        }
      }
    });
    const { exitCode, state, stderr } = runCli([
      '--video',
      '--ref', refPath,
      ...model.args,
      '--billing-mode', 'subscription',
      '--duration', '5',
      'gentle camera motion'
    ], { SOGNI_AGENT_TEST_MODEL_TIERS_JSON: catalogFixture });
    assert.equal(exitCode, 0, model.id);
    assert.equal(state?.lastVideoProject?.width, 832, model.id);
    assert.equal(state?.lastVideoProject?.height, 1216, model.id);
    assert.equal(state?.lastVideoProject?.autoResizeVideoAssets, false, model.id);
    assert.doesNotMatch(
      stderr,
      /Auto-adjusted video dimensions|Auto-adjusted i2v video size/,
      model.id
    );
  }
});

test('WAN non-animate duration is clamped to wrapper max', () => {
  const { exitCode, state } = runCli([
    '--video',
    '-m', 'wan_v2.2-14b-fp8_t2v_lightx2v',
    '--duration', '20',
    'ocean waves'
  ]);
  assert.equal(exitCode, 0);
  assert.equal(state.lastVideoProject.duration, 10);
});

test('quoted dialogue auto-extends implicit video duration', () => {
  const dialogue = 'one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen twenty';
  const { exitCode, state } = runCli([
    '--video',
    `a host says "${dialogue}" to camera`
  ]);
  assert.equal(exitCode, 0);
  assert.ok(state?.lastVideoProject, 'createVideoProject was called');
  assert.equal(state.lastVideoProject.duration, 9);
});

test('reference audio identity uses LTX native voice identity instead of ref-audio', () => {
  const { exitCode, state } = runCli([
    '--video',
    '--reference-audio-identity', SCREENSHOT_FIXTURE,
    'a narrator says "this is my voice"'
  ]);
  assert.equal(exitCode, 0);
  assert.ok(state?.lastVideoProject, 'createVideoProject was called');
  assert.equal(state.lastVideoProject.modelId, 'ltx23-22b-fp8_t2v_distilled');
  assert.equal(state.lastVideoProject.referenceAudioIdentity != null, true);
  assert.equal(state.lastVideoProject.referenceAudio == null, true);
  assert.ok(state.lastVideoProject.positivePrompt.includes('[SPEECH]'));
});

test('reference audio identity preserves browser voice clip MIME types', () => {
  const tempDir = mkdtempSync(join(tmpdir(), 'sogni-agent-audio-id-'));
  const voicePath = join(tempDir, 'voice.webm');
  writeFileSync(voicePath, Buffer.from('test voice clip'));

  const { exitCode, state } = runCli([
    '--video',
    '--reference-audio-identity', voicePath,
    'a narrator says "this is my voice"'
  ]);

  assert.equal(exitCode, 0);
  assert.equal(state.lastVideoProject.referenceAudioIdentity?.__blob, true);
  assert.equal(state.lastVideoProject.referenceAudioIdentity?.type, 'audio/webm');
  assert.equal(state.lastVideoProject.referenceAudio == null, true);
});

test('LTX 2.3 i2v forwards first frame and audio identity together', () => {
  const { exitCode, state } = runCli([
    '--video',
    '--ref', SCREENSHOT_FIXTURE,
    '--reference-audio-identity', SCREENSHOT_FIXTURE,
    '--first-frame-strength', '0.82',
    'a presenter looks at the camera and says "this is my voice identity"'
  ]);
  assert.equal(exitCode, 0);
  assert.ok(state?.lastVideoProject, 'createVideoProject was called');
  assert.equal(state.lastVideoProject.modelId, 'ltx23-22b-fp8_i2v_distilled');
  assert.equal(state.lastVideoProject.referenceImage != null, true);
  assert.equal(state.lastVideoProject.referenceAudioIdentity != null, true);
  assert.equal(state.lastVideoProject.referenceAudio == null, true);
  assert.equal(state.lastVideoProject.firstFrameStrength, 0.82);
  assert.ok(state.lastVideoProject.positivePrompt.includes('[SPEECH]'));
});

test('LTX 2.3 10Eros alias pins its required workflow settings', () => {
  const { exitCode, state } = runCli([
    '--video',
    '--workflow', 'i2v',
    '--ref', SCREENSHOT_FIXTURE,
    '-m', 'ltx23-eros',
    '--no-filter',
    'slow camera push toward the subject'
  ]);
  assert.equal(exitCode, 0);
  assert.equal(state.lastVideoProject.modelId, 'ltx23-22b-10eros-v1.4-fp8mixed_i2v');
  assert.equal(state.lastVideoProject.steps, 9);
  assert.equal(state.lastVideoProject.guidance, 1);
  assert.equal(state.lastVideoProject.sampler, 'euler_ancestral');
  assert.equal(state.lastVideoProject.scheduler, 'manual_sigmas');
  assert.equal(state.lastVideoProject.disableNSFWFilter, true);
});

test('LTX 2.3 10Eros requires explicit content-filter disablement', () => {
  expectCliError(
    [
      '--video',
      '--workflow', 'i2v',
      '--ref', SCREENSHOT_FIXTURE,
      '-m', 'ltx23-eros',
      'slow camera push toward the subject'
    ],
    'LTX-2.3 10Eros is an opt-in mature-theme model and requires --no-filter.'
  );
});

test('LTX 2.3 10Eros rejects incompatible fixed settings', () => {
  expectCliError(
    [
      '--video',
      '--workflow', 'i2v',
      '--ref', SCREENSHOT_FIXTURE,
      '-m', 'ltx23-eros',
      '--no-filter',
      '--steps', '8',
      'slow camera push toward the subject'
    ],
    'LTX-2.3 10Eros requires --steps 9.'
  );
});

test('api key auth is accepted', () => {
  const { exitCode, state } = runCli(
    ['a cat wearing a hat'],
    {
      SOGNI_API_KEY: 'test-api-key'
    }
  );
  assert.equal(exitCode, 0);
  assert.ok(state?.lastImageProject, 'createImageProject was called');
});

test('socket model availability events are disabled after connect', () => {
  const { exitCode, state } = runCli(['a cat wearing a hat']);
  assert.equal(exitCode, 0);
  assert.equal(state?.clientConfigs?.[0]?.appSource, 'sogni-creative-agent-skill');
  assert.deepEqual(state?.socketEventSubscriptionUpdates, [
    {
      modelAvailability: false
    }
  ]);
});

test('host markers reach both the socket client and one top-level project operation', () => {
  const { exitCode, state } = runCli(
    ['a cat wearing a hat'],
    {
      SOGNI_AGENT_FRAMEWORK: 'codex',
      SOGNI_AGENT_SURFACE: 'personal_skill',
      SOGNI_AGENT_FRAMEWORK_VERSION: '0.77.0',
    },
  );
  assert.equal(exitCode, 0);

  const clientAttribution = state?.clientConfigs?.[0]?.attribution;
  assert.deepEqual(clientAttribution?.connection, {
    interactionKind: 'external_agent',
    agentFramework: 'codex',
    agentFrameworkVersion: '0.77.0',
    agentSurface: 'personal_skill',
    agentSurfaceVersion: PACKAGE_VERSION,
  });
  assert.deepEqual(clientAttribution?.workload, {
    workloadKind: 'agent_mediated',
    agentFramework: 'codex',
    agentFrameworkVersion: '0.77.0',
    agentSurface: 'personal_skill',
    agentSurfaceVersion: PACKAGE_VERSION,
  });

  const operation = state?.lastImageProject?.attribution;
  assert.equal(operation?.workloadKind, 'agent_mediated');
  assert.equal(operation?.agentFramework, 'codex');
  assert.equal(operation?.agentSurface, 'personal_skill');
  assert.equal(operation?.operationScope, 'top_level');
  assert.match(operation?.operationId ?? '', /^op_[0-9a-f-]{36}$/);
  assert.equal(operation?.rootOperationId, operation?.operationId);
  assert.equal(operation?.parentOperationId, undefined);
});

test('missing API key is rejected', () => {
  const { exitCode, stdout } = runCli(
    ['--json', 'a cat wearing a hat'],
    {
      SOGNI_API_KEY: '',
    }
  );
  assert.equal(exitCode, 1);
  const payload = JSON.parse(stdout.trim());
  assert.equal(payload.errorCode, 'MISSING_CREDENTIALS');
  assert.equal(payload.errorType, 'PERMISSION_REQUIRED');
  assert.equal(payload.errorCategory, 'permission_required');
  assert.equal(payload.retryable, false);
  assert.equal(
    payload.hint,
    'Set SOGNI_API_KEY, or configure SOGNI_CREDENTIALS_PATH with SOGNI_API_KEY. You can get an API key at https://dashboard.sogni.ai/api-key.'
  );
});

test('json error: seedance real-person policy cancellation is safety rejected and friendly', () => {
  // The socket's sentence is reported as written: with the uncensored
  // counterpart then MiniMax H3 where released, MiniMax H3 alone where held.
  for (const socketMessage of [
    'Seedance rejected the input image because it may contain a real person.',
    'Seedance rejected the input image because it may contain a real person. Try Seedance 2.0 Mini Uncensored or MiniMax H3 instead.',
    'Seedance rejected the input image because it may contain a real person. Try MiniMax H3 instead.'
  ]) {
    const { exitCode, stdout } = runCli([
      '--json',
      '--video',
      '--workflow', 't2v',
      '-m', 'seedance2-fast',
      'gentle product reveal'
    ], {
      SOGNI_AGENT_TEST_VIDEO_PROJECT_ERROR: socketMessage
    });
    assert.equal(exitCode, 1);
    const payload = JSON.parse(stdout.trim());
    assert.equal(payload.success, false);
    assert.equal(payload.errorType, 'SAFETY_REJECTED');
    assert.equal(payload.errorCategory, 'content_refused');
    assert.equal(payload.retryable, false);
    assert.equal(payload.metadata.error, 'seedance_input_image_privacy_policy');
    assert.equal(payload.error, socketMessage);
    assert.equal(payload.metadata.recovery, undefined);
  }
});

test('json error: raw seedance real-person vendor failure names only MiniMax H3', () => {
  const vendorError = 'Seedance rejected the request: Vendor job failed: Vendor task cgt-test ended with status=failed: {"status":"failed","error":{"code":"InputImageSensitiveContentDetected.PrivacyInformation","message":"The input image may contain real person.","request_id":"req","type":"BadRequest"}}';
  const { exitCode, stdout } = runCli([
    '--json',
    '--video',
    '--workflow', 't2v',
    '-m', 'seedance2-fast',
    'gentle product reveal'
  ], {
    SOGNI_AGENT_TEST_VIDEO_PROJECT_ERROR: vendorError
  });
  assert.equal(exitCode, 1);
  const payload = JSON.parse(stdout.trim());
  assert.equal(payload.errorType, 'SAFETY_REJECTED');
  assert.equal(payload.retryable, false);
  assert.equal(payload.metadata.error, 'seedance_input_image_privacy_policy');
  assert.equal(
    payload.error,
    'Seedance rejected the input image because it may contain a real person. Try MiniMax H3 instead.'
  );
  assert.doesNotMatch(payload.error, /ltx|styliz|cartoon|anime|cgt-test/i);
  assert.equal(payload.metadata.recovery, undefined);
});

test('json error: seedance generated content policy cancellation hides vendor internals', () => {
  const vendorError = 'Seedance rejected the request: Vendor job failed: Vendor task cgt-test ended with status=failed: {"status":"failed","error":{"code":"SensitiveContentDetected","message":"The generated video failed a content policy check.","request_id":"req","type":"BadRequest"}}';
  const { exitCode, stdout } = runCli([
    '--json',
    '--video',
    '--workflow', 't2v',
    '-m', 'seedance2-fast',
    'gentle product reveal'
  ], {
    SOGNI_AGENT_TEST_VIDEO_PROJECT_ERROR: vendorError
  });
  assert.equal(exitCode, 1);
  const payload = JSON.parse(stdout.trim());
  assert.equal(payload.success, false);
  assert.equal(payload.errorType, 'SAFETY_REJECTED');
  assert.equal(payload.errorCategory, 'content_refused');
  assert.equal(payload.retryable, false);
  assert.equal(payload.metadata.error, 'seedance_content_policy');
  assert.equal(payload.metadata.vendorErrorCode, 'SensitiveContentDetected');
  assert.doesNotMatch(payload.error, /Vendor task|status=failed|cgt-test/);
  assert.match(payload.technicalError, /cgt-test/);
});

test('json error: seedance invalid audio format is parameter invalid and friendly', () => {
  const vendorError = 'Seedance rejected the request: Vendor job failed: Vendor task cgt-audio ended with status=failed: {"status":"failed","error":{"code":"InvalidParameter","message":"audio format from file https://example.com/audio.m4a not valid for model dreamina-seedance-2-0-fast in r2v, content[3].","request_id":"req","type":"BadRequest"}}';
  const { exitCode, stdout } = runCli([
    '--json',
    '--video',
    '--workflow', 't2v',
    '-m', 'seedance2-fast',
    'gentle product reveal'
  ], {
    SOGNI_AGENT_TEST_VIDEO_PROJECT_ERROR: vendorError
  });
  assert.equal(exitCode, 1);
  const payload = JSON.parse(stdout.trim());
  assert.equal(payload.success, false);
  assert.equal(payload.errorType, 'PARAMETER_INVALID');
  assert.equal(payload.errorCategory, 'schema_validation');
  assert.equal(payload.retryable, false);
  assert.match(payload.error, /audio reference format/);
  assert.doesNotMatch(payload.error, /content\[3\]|cgt-audio/);
  assert.match(payload.technicalError, /content\[3\]/);
});

test('json error: i2v rejects mismatched explicit size and suggests a compatible 16-multiple aspect', () => {
  const { exitCode, stdout } = runCli([
    '--json',
    '--strict-size',
    '--video',
    '--workflow', 'i2v',
    '-m', 'wan_v2.2-14b-fp8_i2v_lightx2v',
    '--ref', SCREENSHOT_FIXTURE,
    '--width', '512',
    '--height', '512',
    'gentle camera pan'
  ]);
  assert.equal(exitCode, 1);
  const payload = JSON.parse(stdout.trim());
  assert.equal(payload.success, false);
  assert.equal(payload.errorCode, 'INVALID_VIDEO_SIZE');
  assert.equal(payload.errorType, 'PARAMETER_INVALID');
  assert.equal(payload.errorCategory, 'schema_validation');
  assert.equal(payload.retryable, false);
  assert.ok(String(payload.hint || '').includes('--width 1296 --height 672'));
});

test('json error: i2v validates --ref-end sizing with strict-size', () => {
  const { exitCode, stdout } = runCli([
    '--json',
    '--strict-size',
    '--video',
    '--workflow', 'i2v',
    '--ref-end', SCREENSHOT_FIXTURE,
    '--width', '512',
    '--height', '512',
    'gentle camera pan'
  ]);
  assert.equal(exitCode, 1);
  const payload = JSON.parse(stdout.trim());
  assert.equal(payload.success, false);
  assert.equal(payload.errorCode, 'INVALID_VIDEO_SIZE');
  assert.equal(payload.errorDetails.referenceType, 'refImageEnd');
});

test('i2v auto-adjust handles near-matching aspects that still round to a non-16 dimension', async () => {
  const { default: sharp } = await import('sharp');
  const tmp = mkdtempSync(join(tmpdir(), 'sogni-agent-ref-'));
  const refPath = join(tmp, 'ref-587x880.png');
  await sharp({
    create: { width: 587, height: 880, channels: 3, background: { r: 0, g: 0, b: 0 } }
  }).png().toFile(refPath);

  const { exitCode, state } = runCli([
    '--video',
    '--workflow', 'i2v',
    '-m', 'wan_v2.2-14b-fp8_i2v_lightx2v',
    '--ref', refPath,
    '--duration', '1',
    'gentle camera pan'
  ]);
  assert.equal(exitCode, 0);
  assert.ok(state?.lastVideoProject);
  // The exact-aspect bounding box (832x720) would resize this reference down to 480x720.
  // Pre-resizing to 592x880 keeps 51% more pixels for 0.85% of aspect drift, so it wins.
  assert.equal(state.lastVideoProject.width, 592);
  assert.equal(state.lastVideoProject.height, 880);
});

test('i2v keeps the model pixel budget when the reference aspect has no large divisor-valid box', async () => {
  const { default: sharp } = await import('sharp');
  const tmp = mkdtempSync(join(tmpdir(), 'sogni-agent-ref-'));
  const refPath = join(tmp, 'ref-1600x896.png');
  // 1600x896 is 25:14. On a /16 model the largest box where BOTH the box and the resized
  // reference stay divisor-valid is 1200x672 — only 77% of the 1360x768 Wan 2.2 can reach
  // inside its 1,048,576-pixel budget.
  await sharp({
    create: { width: 1600, height: 896, channels: 3, background: { r: 0, g: 0, b: 0 } }
  }).png().toFile(refPath);

  const { exitCode, state } = runCli([
    '--video',
    '--workflow', 'i2v',
    '-m', 'wan_v2.2-14b-fp8_i2v_lightx2v',
    '--ref', refPath,
    '--width', '1360',
    '--height', '768',
    '--duration', '1',
    'gentle motion'
  ]);
  assert.equal(exitCode, 0);
  assert.equal(state.lastVideoProject.width, 1360);
  assert.equal(state.lastVideoProject.height, 768);
});

test('i2v reports pre-resized effective dims in --json rather than the fit-inside prediction', async () => {
  const { default: sharp } = await import('sharp');
  const tmp = mkdtempSync(join(tmpdir(), 'sogni-agent-ref-'));
  const refPath = join(tmp, 'ref-1600x896.png');
  await sharp({
    create: { width: 1600, height: 896, channels: 3, background: { r: 0, g: 0, b: 0 } }
  }).png().toFile(refPath);

  const { exitCode, stdout } = runCli([
    '--json',
    '--video',
    '--workflow', 'i2v',
    '-m', 'wan_v2.2-14b-fp8_i2v_lightx2v',
    '--ref', refPath,
    '--width', '1360',
    '--height', '768',
    '--duration', '1',
    'gentle motion'
  ]);
  assert.equal(exitCode, 0);
  const payload = JSON.parse(stdout.trim());
  assert.equal(payload.success, true);
  assert.equal(payload.adjustedVideoDims.reason, 'i2v-ref-pre-resize');
  assert.deepEqual(payload.adjustedVideoDims.resizedTo, { width: 1360, height: 768 });
  // The old behaviour would have silently shrunk the video to this instead.
  assert.deepEqual(payload.adjustedVideoDims.insteadOf, { width: 1200, height: 672 });
  assert.equal(payload.effectiveWidth, 1360);
  assert.equal(payload.effectiveHeight, 768);
});

test('i2v keeps the exact-aspect box when pre-resizing would distort the aspect too far', async () => {
  const { default: sharp } = await import('sharp');
  const tmp = mkdtempSync(join(tmpdir(), 'sogni-agent-ref-'));
  const refPath = join(tmp, 'ref-1000x500.png');
  // A clean 2:1 source already has large divisor-valid boxes, so no pre-resize trade is needed.
  await sharp({
    create: { width: 1000, height: 500, channels: 3, background: { r: 0, g: 0, b: 0 } }
  }).png().toFile(refPath);

  const { exitCode, stdout } = runCli([
    '--json',
    '--video',
    '--workflow', 'i2v',
    '-m', 'wan_v2.2-14b-fp8_i2v_lightx2v',
    '--ref', refPath,
    '--duration', '1',
    'gentle motion'
  ]);
  assert.equal(exitCode, 0);
  const payload = JSON.parse(stdout.trim());
  assert.equal(payload.success, true);
  // Aspect must be preserved within the configured drift ceiling either way.
  const aspect = payload.effectiveWidth / payload.effectiveHeight;
  assert.ok(Math.abs(aspect - 2) / 2 <= 0.02, `expected ~2:1 output, got ${payload.effectiveWidth}x${payload.effectiveHeight}`);
});

test('--balance with --json returns balance information', () => {
  const { exitCode, stdout } = runCli(['--json', '--balance']);
  assert.equal(exitCode, 0);
  const payload = JSON.parse(stdout.trim());
  assert.equal(payload.success, true);
  assert.equal(payload.type, 'balance');
  assert.equal(payload.spark, 100);
  assert.equal(payload.premiumSpark, 7.25);
  assert.equal(payload.sogni, 100);
  assert.ok(payload.tokenType);
  assert.ok(payload.timestamp);
});

test('--balances (alias) with --json returns balance information', () => {
  const { exitCode, stdout } = runCli(['--json', '--balances']);
  assert.equal(exitCode, 0);
  const payload = JSON.parse(stdout.trim());
  assert.equal(payload.success, true);
  assert.equal(payload.type, 'balance');
  assert.equal(payload.spark, 100);
  assert.equal(payload.premiumSpark, 7.25);
  assert.equal(payload.sogni, 100);
});

test('--balance without --json displays human-readable output', () => {
  const { exitCode, stdout } = runCli(['--balance']);
  assert.equal(exitCode, 0);
  assert.ok(stdout.includes('SPARK:'));
  assert.ok(stdout.includes('PREMIUM SPARK: 7.25'));
  assert.ok(stdout.includes('SOGNI:'));
  assert.ok(stdout.includes('100'));
});

for (const premiumSpark of [6.96, 0]) {
  test(`--balance preserves installed wrapper Premium Spark ${premiumSpark} in JSON and text`, async () => {
    const { SogniClientWrapper } = createRequire(import.meta.url)('@sogni-ai/sogni-intelligence-client');
    const wrapper = new SogniClientWrapper({ apiKey: 'test-api-key', autoConnect: false });
    wrapper.connectionState = { isConnected: true };
    wrapper.client = {
      account: {
        refreshBalance: async () => ({
          spark: { net: '1756.40', premiumCredit: String(premiumSpark) },
          sogni: { net: '0.22' }
        })
      }
    };
    const env = {
      SOGNI_AGENT_TEST_BALANCE_JSON: JSON.stringify(await wrapper.getBalance())
    };
    const json = runCli(['--json', '--balance'], env);
    assert.equal(json.exitCode, 0, json.stderr);
    const payload = JSON.parse(json.stdout.trim());
    assert.equal(payload.spark, 1756.4);
    assert.equal(payload.premiumSpark, premiumSpark);
    assert.equal(payload.sogni, 0.22);
    assert.equal(json.state.lastImageProject, null);
    assert.equal(json.state.lastVideoProject, null);
    assert.equal(json.state.lastAudioProject, null);

    const text = runCli(['--balance'], env);
    assert.equal(text.exitCode, 0, text.stderr);
    assert.match(text.stdout, /^SPARK: 1756\.40$/m);
    assert.ok(text.stdout.includes(`PREMIUM SPARK: ${premiumSpark.toFixed(2)}`));
    assert.match(text.stdout, /^SOGNI: 0\.22$/m);
  });
}

test('--balance reports unknown Premium Spark when the wrapper does not expose it', () => {
  const env = {
    SOGNI_AGENT_TEST_BALANCE_JSON: JSON.stringify({ spark: 1756.4, sogni: 0.22 })
  };
  const json = runCli(['--json', '--balance'], env);
  assert.equal(json.exitCode, 0, json.stderr);
  assert.equal(JSON.parse(json.stdout.trim()).premiumSpark, null);

  const text = runCli(['--balance'], env);
  assert.equal(text.exitCode, 0, text.stderr);
  assert.match(text.stdout, /^PREMIUM SPARK: unknown$/m);
});

test('--balance does not require a prompt', () => {
  const { exitCode, stdout } = runCli(['--json', '--balance']);
  assert.equal(exitCode, 0);
  const payload = JSON.parse(stdout.trim());
  assert.equal(payload.success, true);
  assert.equal(payload.type, 'balance');
});

// --- Sogni Unlimited plan awareness -------------------------------------------

test('--balance --json includes account username and subscription state', () => {
  const { exitCode, stdout } = runCli(['--json', '--balance'], {
    SOGNI_AGENT_TEST_SUBSCRIPTION_JSON: JSON.stringify({ active: true, status: 'active', tier: 'unlimited' }),
    SOGNI_AGENT_TEST_ACCOUNT_INFO_JSON: JSON.stringify({ username: 'krunkosaurus', network: 'fast', isUnlimited: true })
  });
  assert.equal(exitCode, 0);
  const payload = JSON.parse(stdout.trim());
  assert.equal(payload.username, 'krunkosaurus');
  assert.deepEqual(payload.subscription, { active: true, status: 'active', tier: 'unlimited' });
});

test('--balance human output shows account and plan lines', () => {
  const { exitCode, stdout } = runCli(['--balance'], {
    SOGNI_AGENT_TEST_SUBSCRIPTION_JSON: JSON.stringify({ active: true, status: 'active', tier: 'unlimited' })
  });
  assert.equal(exitCode, 0);
  assert.ok(stdout.includes('Account: stub-user'), `expected account line, got: ${stdout}`);
  assert.ok(stdout.includes('Plan: Sogni Unlimited (active)'), `expected plan line, got: ${stdout}`);
  assert.ok(stdout.includes('SPARK:'));
});

test('--balance human output shows Plan: none without a subscription', () => {
  const { exitCode, stdout } = runCli(['--balance']);
  assert.equal(exitCode, 0);
  assert.ok(stdout.includes('Plan: none'), `expected plan none line, got: ${stdout}`);
});

test('active Unlimited plan skips the zero-balance video pre-flight block', () => {
  const { exitCode, state } = runCli(['--video', 'a cinematic skyline at dusk'], {
    SOGNI_AGENT_TEST_BALANCE_JSON: JSON.stringify({ spark: 0, sogni: 0, lastUpdated: new Date().toISOString() }),
    SOGNI_AGENT_TEST_SUBSCRIPTION_JSON: JSON.stringify({ active: true, status: 'active', tier: 'unlimited' })
  });
  assert.equal(exitCode, 0);
  assert.ok(state?.lastVideoProject, 'createVideoProject was called');
});

test('inactive subscription still blocks zero-balance video renders', () => {
  const { exitCode, stdout } = runCli(['--json', '--video', 'a cinematic skyline at dusk'], {
    SOGNI_AGENT_TEST_BALANCE_JSON: JSON.stringify({ spark: 0, sogni: 0, lastUpdated: new Date().toISOString() }),
    SOGNI_AGENT_TEST_SUBSCRIPTION_JSON: JSON.stringify({ active: false, status: 'grace_period', tier: 'unlimited' })
  });
  assert.equal(exitCode, 1);
  const payload = JSON.parse(stdout.trim());
  assert.equal(payload.errorCode, 'INSUFFICIENT_BALANCE');
});

test('--billing-mode tokens opts out of the Unlimited pre-flight skip', () => {
  const { exitCode, stdout } = runCli(['--json', '--billing-mode', 'tokens', '--video', 'a cinematic skyline at dusk'], {
    SOGNI_AGENT_TEST_BALANCE_JSON: JSON.stringify({ spark: 0, sogni: 0, lastUpdated: new Date().toISOString() }),
    SOGNI_AGENT_TEST_SUBSCRIPTION_JSON: JSON.stringify({ active: true, status: 'active', tier: 'unlimited' })
  });
  assert.equal(exitCode, 1);
  const payload = JSON.parse(stdout.trim());
  assert.equal(payload.errorCode, 'INSUFFICIENT_BALANCE');
});

test('subscription lookup failure falls back to the balance check', () => {
  const { exitCode, stdout } = runCli(['--json', '--video', 'a cinematic skyline at dusk'], {
    SOGNI_AGENT_TEST_BALANCE_JSON: JSON.stringify({ spark: 0, sogni: 0, lastUpdated: new Date().toISOString() }),
    SOGNI_AGENT_TEST_SUBSCRIPTION_ERROR: 'subscription endpoint unavailable'
  });
  assert.equal(exitCode, 1);
  const payload = JSON.parse(stdout.trim());
  assert.equal(payload.errorCode, 'INSUFFICIENT_BALANCE');
});

test('--billing-mode passes through to the image project config', () => {
  const { exitCode, state } = runCli(['--billing-mode', 'auto', 'a duck on a skateboard']);
  assert.equal(exitCode, 0);
  assert.equal(state?.lastImageProject?.billingMode, 'auto');
});

test('billingMode is omitted from the project config by default', () => {
  const { exitCode, state } = runCli(['a duck on a skateboard']);
  assert.equal(exitCode, 0);
  assert.ok(state?.lastImageProject);
  assert.equal('billingMode' in state.lastImageProject, false);
});

test('--billing-mode rejects unknown values', () => {
  expectCliError(
    ['--billing-mode', 'gold', 'a duck on a skateboard'],
    '--billing-mode must be "auto", "subscription", or "tokens".'
  );
});

// Render network: the job's own `network` field is what the socket routes on,
// so a setting that only reaches the connection leaves the job on Fast.
function assertRenderNetwork(state, projectKey, expected) {
  assert.equal(state?.[projectKey]?.network, expected, `${projectKey} network`);
  assert.ok(state.clientConfigs.length > 0, 'a client was created');
  for (const config of state.clientConfigs) {
    assert.equal(config.network, expected, 'connection network');
  }
}

for (const [label, args, projectKey] of [
  ['image', ['a duck on a skateboard'], 'lastImageProject'],
  ['image edit', ['-c', SCREENSHOT_FIXTURE, 'make the sky pink'], 'lastEditProject'],
  ['video', ['--video', 'a cinematic skyline at dusk'], 'lastVideoProject'],
  ['music', ['--music', '--duration', '30', 'calm ambient pads'], 'lastAudioProject'],
]) {
  test(`--network relaxed sends a ${label} project and its connection to Relaxed`, () => {
    const { exitCode, state } = runCli(['--network', 'relaxed', ...args]);
    assert.equal(exitCode, 0);
    assertRenderNetwork(state, projectKey, 'relaxed');
  });
}

test('without a network setting a render stays on Fast', () => {
  const { exitCode, state } = runCli(['--video', 'a cinematic skyline at dusk']);
  assert.equal(exitCode, 0);
  assertRenderNetwork(state, 'lastVideoProject', 'fast');
});

for (const [label, args, key] of [
  ['image', ['a duck on a skateboard'], 'lastImageProject'],
  ['video', ['--video', 'a skyline at dusk'], 'lastVideoProject'],
  ['music', ['--music', '--duration', '30', 'ambient pads'], 'lastAudioProject'],
]) {
  test(`--priority explicitly opts a ${label} into subscription Fast`, () => {
    const { exitCode, state, stderr } = runCli(['--priority', ...args]);
    assert.equal(exitCode, 0, stderr);
    assert.equal(state?.[key]?.priorityMode, true);
    assert.equal(state?.[key]?.billingMode, 'subscription');
    assert.equal(state?.[key]?.network, 'fast');
  });
}

test('ordinary renders omit Priority and preserve billing defaults', () => {
  const { exitCode, state } = runCli(['a duck on a skateboard']);
  assert.equal(exitCode, 0);
  assert.equal(Object.hasOwn(state.lastImageProject, 'priorityMode'), false);
  assert.equal(Object.hasOwn(state.lastImageProject, 'billingMode'), false);
});

for (const flags of [
  ['--network', 'relaxed'], ['--billing-mode', 'tokens'], ['--token-type', 'sogni'],
  ['-m', 'gpt-image-2.6-flare'],
]) {
  test(`--priority rejects incompatible settings ${flags.join(' ')}`, () => {
    expectCliError(['--priority', ...flags, 'a duck'], '--priority requires');
  });
}

test('--priority cannot silently enter hosted chat', () => {
  expectCliError(['--priority', '--api-chat', 'a duck'], '--priority cannot be combined');
});

test('--priority cost estimates use the same opt-in as the render', () => {
  const { exitCode, state, stderr } = runCli(['--priority', '--video', '--estimate-video-cost', 'a skyline at dusk']);
  assert.equal(exitCode, 0, stderr);
  assert.equal(state.lastEstimateVideoCost.priorityMode, true);
  assert.equal(state.lastEstimateVideoCost.billingMode, 'subscription');
});



test('defaultNetwork from OPENCLAW_PLUGIN_CONFIG sends the project to Relaxed', () => {
  const { exitCode, state } = runCli(['--video', 'a cinematic skyline at dusk'], {
    OPENCLAW_PLUGIN_CONFIG: JSON.stringify({ defaultNetwork: 'relaxed' })
  });
  assert.equal(exitCode, 0);
  assertRenderNetwork(state, 'lastVideoProject', 'relaxed');
});

test('defaultNetwork from the OpenClaw config file sends the project to Relaxed', () => {
  const tempDir = mkdtempSync(join(tmpdir(), 'sogni-agent-network-'));
  const configPath = join(tempDir, 'openclaw.json');
  writeFileSync(configPath, JSON.stringify({
    plugins: { entries: { 'sogni-creative-agent-skill': { config: { defaultNetwork: 'relaxed' } } } }
  }));
  const { exitCode, state } = runCli(['--video', 'a cinematic skyline at dusk'], {
    OPENCLAW_CONFIG_PATH: configPath
  });
  assert.equal(exitCode, 0);
  assertRenderNetwork(state, 'lastVideoProject', 'relaxed');
});

test('--network fast overrides a configured Relaxed default', () => {
  const { exitCode, state } = runCli(['--network', 'fast', '--video', 'a cinematic skyline at dusk'], {
    OPENCLAW_PLUGIN_CONFIG: JSON.stringify({ defaultNetwork: 'relaxed' })
  });
  assert.equal(exitCode, 0);
  assertRenderNetwork(state, 'lastVideoProject', 'fast');
});

test('an unknown defaultNetwork warns and stays on Fast', () => {
  const { exitCode, state, stderr } = runCli(['--video', 'a cinematic skyline at dusk'], {
    OPENCLAW_PLUGIN_CONFIG: JSON.stringify({ defaultNetwork: 'mixed' })
  });
  assert.equal(exitCode, 0);
  assert.match(stderr, /defaultNetwork/);
  assertRenderNetwork(state, 'lastVideoProject', 'fast');
});

test('--network rejects unknown values', () => {
  expectCliError(['--network', 'gold', 'a duck on a skateboard'], '--network must be fast or relaxed.');
});

for (const [label, args] of [
  ['hosted chat', ['--api-chat', 'hello']],
  ['hosted workflows', ['--api-workflow', 'list']],
  ['model discovery', ['--list-models']],
]) {
  test(`--network is refused for ${label}, which it cannot route`, () => {
    const { exitCode, stderr, state } = runCli(['--network', 'relaxed', ...args]);
    assert.equal(exitCode, 1);
    assert.match(stderr, /--network/);
    assert.equal(state?.lastImageProject ?? null, null);
    assert.equal(state?.lastVideoProject ?? null, null);
  });
}

for (const [label, args, projectKey] of [
  ['GPT Image', ['-m', 'gpt-image-2.6-sunburst', 'a duck on a skateboard'], 'lastImageProject'],
  ['Seedance', ['--video', '-m', 'seedance-2-5', 'a cinematic skyline at dusk'], 'lastVideoProject'],
  ['Seedream', ['-m', 'seedream-5-0-pro-uncensored', 'a duck on a skateboard'], 'lastImageProject'],
  ['Seedream 5.5', ['-m', 'seedream-5-5-uncensored', 'a duck on a skateboard'], 'lastImageProject'],
  ['Wan 3', ['--video', '-m', 'wan3.0-video', 'a cinematic skyline at dusk'], 'lastVideoProject'],
]) {
  test(`a configured Relaxed default leaves ${label} on Fast, the only network it runs on`, () => {
    const { exitCode, state } = runCli(args, {
      OPENCLAW_PLUGIN_CONFIG: JSON.stringify({ defaultNetwork: 'relaxed' })
    });
    assert.equal(exitCode, 0);
    assert.equal(state?.[projectKey]?.network, 'fast');
  });
}

test('an explicit --network relaxed is sent as asked for a Fast-only vendor model', () => {
  const { exitCode, state } = runCli(['--network', 'relaxed', '-m', 'gpt-image-2.6-sunburst', 'a duck on a skateboard']);
  assert.equal(exitCode, 0);
  assert.equal(state?.lastImageProject?.network, 'relaxed');
});

function runWithProjectFailure(args, failure, envOverrides = {}) {
  const { exitCode, stdout } = runCli(['--json', ...args], {
    SOGNI_AGENT_TEST_FAILURE_EVENT_JSON: JSON.stringify({ event: 'PROJECT_FAILED', payload: failure }),
    ...envOverrides
  });
  assert.equal(exitCode, 1);
  return JSON.parse(stdout.trim().split('\n').pop());
}

for (const code of [4087, 4089]) {
  test(`a Fast fair-use refusal from the socket (${code}) tells the caller how to render on Relaxed`, () => {
    const message = "You've used up your plan's fair-use capacity on the Fast (Nvidia) network, so Fast rendering is paused.";
    const payload = runWithProjectFailure(
      ['--video', 'a cinematic skyline at dusk'],
      { projectId: 'proj-1', code, message }
    );
    assert.equal(payload.error, message);
    assert.equal(payload.retryable, false);
    assert.match(payload.hint, /--network relaxed/);
    assert.match(payload.hint, /--list-models --model-network relaxed/);
    assert.match(payload.hint, /--billing-mode tokens/);
  });

  test(`a Fast fair-use refusal (${code}) shows the same guidance without --json`, () => {
    const { exitCode, stderr } = runCli(['--video', 'a cinematic skyline at dusk'], {
      SOGNI_AGENT_TEST_FAILURE_EVENT_JSON: JSON.stringify({
        event: 'PROJECT_FAILED',
        payload: { projectId: 'proj-1', code, message: 'Fast rendering is paused.' }
      })
    });
    assert.equal(exitCode, 1);
    assert.match(stderr, /Hint: .*--network relaxed/);
  });
}

for (const [reason, message] of [
  ['no Relaxed workers', 'The selected model is not currently available on the Relaxed Supernet. Please select another model or switch networks and try again.'],
  ['Fast-only', 'The selected model is only available on the Fast Supernet. Please switch to Fast and try again.'],
]) {
  test(`a Relaxed refusal for a ${reason} model is final and names the flags to move on`, () => {
    const payload = runWithProjectFailure(
      ['--network', 'relaxed', '--video', 'a cinematic skyline at dusk'],
      { projectId: 'proj-1', code: 4004, message }
    );
    assert.equal(payload.error, message);
    assert.equal(payload.retryable, false);
    assert.equal(payload.errorCategory, 'model_unavailable');
    assert.match(payload.hint, /--list-models --model-network relaxed/);
    assert.match(payload.hint, /--network fast/);
  });
}

test('a 4081 at the terminal keeps the server message without the generic upgrade hint', () => {
  const message = 'Rendering with a LoRA requires a subscription, Premium Spark, or SOGNI';
  const { exitCode, stderr } = runCli(['a duck on a skateboard'], {
    SOGNI_AGENT_TEST_FAILURE_EVENT_JSON: JSON.stringify({
      event: 'PROJECT_FAILED',
      payload: { projectId: 'proj-1', code: 4081, message }
    })
  });
  assert.equal(exitCode, 1);
  assert.ok(stderr.includes(message));
  assert.doesNotMatch(stderr, /Upgrade to Unlimited Pro/);
});

test('a Relaxed refusal shows the same guidance without --json', () => {
  const { exitCode, stderr } = runCli(['--network', 'relaxed', '--video', 'a cinematic skyline at dusk'], {
    SOGNI_AGENT_TEST_FAILURE_EVENT_JSON: JSON.stringify({
      event: 'PROJECT_FAILED',
      payload: {
        projectId: 'proj-1',
        code: 4004,
        message: 'The selected model is not currently available on the Relaxed Supernet. Please select another model or switch networks and try again.'
      }
    })
  });
  assert.equal(exitCode, 1);
  assert.match(stderr, /Hint: .*--network fast/);
});

test('a 4004 that is not about Relaxed gets no Relaxed guidance', () => {
  const payload = runWithProjectFailure(
    ['--network', 'relaxed', '--video', 'a cinematic skyline at dusk'],
    { projectId: 'proj-1', code: 4004, message: 'Models list is updating, please try again in a few seconds' }
  );
  assert.equal(payload.errorCategory === 'model_unavailable', false);
  assert.doesNotMatch(payload.hint ?? '', /--network fast/);
});

test('a model missing from Fast (4004) does not suggest going to Fast', () => {
  const payload = runWithProjectFailure(
    ['--video', 'a cinematic skyline at dusk'],
    {
      projectId: 'proj-1',
      code: 4004,
      message: 'The selected model is not currently available on the Fast Supernet. Please select another model or switch networks and try again.'
    }
  );
  assert.doesNotMatch(payload.hint ?? '', /--network fast/);
});

test('--estimate-video-cost quotes the chosen network', () => {
  const { exitCode, state } = runCli([
    '--network', 'relaxed', '--video', '--estimate-video-cost', '--steps', '4', 'a cinematic skyline at dusk'
  ]);
  assert.equal(exitCode, 0);
  assert.equal(state?.lastEstimateVideoCost?.network, 'relaxed');
});

test('--estimate-video-cost --json says which network it quoted', () => {
  const { exitCode, stdout } = runCli([
    '--json', '--network', 'relaxed', '--video', '--estimate-video-cost', '--steps', '4', 'a cinematic skyline at dusk'
  ]);
  assert.equal(exitCode, 0);
  assert.equal(JSON.parse(stdout.trim()).network, 'relaxed');
});

test('--list-models follows a configured Relaxed default', () => {
  const { exitCode, stdout } = runCli(['--json', '--list-models'], {
    SOGNI_AGENT_TEST_MODEL_CATALOG_JSON: testModelCatalog(TEST_LIVE_MODELS),
    OPENCLAW_PLUGIN_CONFIG: JSON.stringify({ defaultNetwork: 'relaxed' })
  });
  assert.equal(exitCode, 0);
  assert.equal(JSON.parse(stdout.trim()).network, 'relaxed');
});

test('--doctor checks the connection on the configured network', () => {
  const { state } = runCli(['--doctor', '--json'], {
    OPENCLAW_PLUGIN_CONFIG: JSON.stringify({ defaultNetwork: 'relaxed' })
  });
  assert.ok(state?.clientConfigs?.length > 0, 'doctor created a client');
  assert.equal(state.clientConfigs[0].network, 'relaxed');
});

test('a Relaxed image waits past the 30-second Fast default before giving up', async () => {
  const { env, loaderPath, cliPath } = prepareCliRun({ SOGNI_AGENT_TEST_SUPPRESS_JOB_EVENTS: '1' });
  const child = spawn(process.execPath, ['--loader', loaderPath, cliPath, '--network', 'relaxed', 'a duck'], { env });
  let exited = false;
  child.on('exit', () => { exited = true; });
  await new Promise((resolve) => setTimeout(resolve, 33000));
  const stillWaiting = !exited;
  child.kill('SIGKILL');
  assert.equal(stillWaiting, true);
});

for (const code of ['4087', '4089']) {
  test(`Fast fair-use refusal (${code}) tells the caller how to render on Relaxed`, () => {
    const { exitCode, stdout } = runCli(['--json', '--video', 'a cinematic skyline at dusk'], {
      SOGNI_AGENT_TEST_VIDEO_PROJECT_RESULT_JSON: JSON.stringify({
        error: "You've used up your plan's fair-use capacity on the Fast (Nvidia) network, so Fast rendering is paused.",
        code
      })
    });
    assert.equal(exitCode, 1);
    const payload = JSON.parse(stdout.trim());
    assert.equal(payload.errorCode, code);
    assert.equal(payload.errorCategory, 'subscription_billing');
    assert.equal(payload.retryable, false);
    assert.match(payload.hint, /--network relaxed/);
    assert.notEqual(payload.purchaseAction, true);
  });
}

test('--doctor --json reports identity and the subscription plan check', () => {
  const { exitCode, stdout } = runCli(['--doctor', '--json'], {
    SOGNI_AGENT_TEST_SUBSCRIPTION_JSON: JSON.stringify({ active: true, status: 'active', tier: 'unlimited_pro' })
  });
  assert.equal(exitCode, 0);
  const payload = JSON.parse(stdout.trim().split('\n').filter(Boolean).pop());
  const byId = Object.fromEntries(payload.checks.map((check) => [check.id, check]));
  assert.equal(byId.plan.status, 'pass');
  assert.ok(byId.plan.detail.includes('Sogni Unlimited Pro'), `expected tier label, got: ${byId.plan.detail}`);
  assert.ok(byId.auth.detail.includes('user stub-user'), `expected identity in auth check, got: ${byId.auth.detail}`);
});

test('--doctor warns when there is no subscription and no token balance', () => {
  const { exitCode, stdout } = runCli(['--doctor', '--json'], {
    SOGNI_AGENT_TEST_BALANCE_JSON: JSON.stringify({ spark: 0, sogni: 0, lastUpdated: new Date().toISOString() })
  });
  assert.equal(exitCode, 0);
  const payload = JSON.parse(stdout.trim().split('\n').filter(Boolean).pop());
  const byId = Object.fromEntries(payload.checks.map((check) => [check.id, check]));
  assert.equal(byId.plan.status, 'warn');
  assert.ok(byId.plan.detail.includes('renders will fail'), `expected warn detail, got: ${byId.plan.detail}`);
});

test('json error: i2v explicit size that rounds to non-16 suggests a compatible bbox', async () => {
  const { default: sharp } = await import('sharp');
  const tmp = mkdtempSync(join(tmpdir(), 'sogni-agent-ref-'));
  const refPath = join(tmp, 'ref-587x880.png');
  await sharp({
    create: { width: 587, height: 880, channels: 3, background: { r: 0, g: 0, b: 0 } }
  }).png().toFile(refPath);

  const { exitCode, stdout } = runCli([
    '--json',
    '--strict-size',
    '--video',
    '--workflow', 'i2v',
    '-m', 'wan_v2.2-14b-fp8_i2v_lightx2v',
    '--ref', refPath,
    '--width', '832',
    '--height', '1248',
    '--duration', '1',
    'gentle camera pan'
  ]);
  assert.equal(exitCode, 1);
  const payload = JSON.parse(stdout.trim());
  assert.equal(payload.success, false);
  assert.equal(payload.errorCode, 'INVALID_VIDEO_SIZE');
  assert.match(payload.error, /would resize to 832x1247/);
  assert.ok(String(payload.hint || '').includes('--width 832 --height 1200'));
});

// Wan 2.2 renders at most 1,048,576 pixels per frame (1024x1024). The CLI
// refuses a larger explicit size; since sogni-socket 1492bc7d (2026-09-26) the
// network would instead scale it down to about 1 MP.
test('json error: WAN 2.2 refuses an explicit size over 1,048,576 pixels instead of shrinking it', () => {
  const { exitCode, stdout, state } = runCli([
    '--json',
    '--video',
    '-m', 'wan_v2.2-14b-fp8_t2v_lightx2v',
    '--width', '1536',
    '--height', '864',
    'ocean waves'
  ]);
  assert.equal(exitCode, 1);
  assert.equal(state?.lastVideoProject, undefined);
  const payload = JSON.parse(stdout.trim());
  assert.equal(payload.success, false);
  assert.equal(payload.errorCode, 'INVALID_VIDEO_SIZE');
  assert.equal(
    payload.error,
    'Wan 2.2 cannot render this video size. 1536×864 is 1,327,104 pixels; Wan 2.2 renders at most 1,048,576 pixels per frame (1024×1024). Choose 1024×1024, 1280×720, 720×1280, or any other size of at most 1,048,576 pixels, with each side between 480 and 1536.'
  );
  assert.ok(String(payload.hint || '').includes('--width 1360 --height 768'));
});

test('json error: WAN 2.2 refuses --target-resolution above 1024', () => {
  const { exitCode, stdout } = runCli([
    '--json',
    '--video',
    '-m', 'wan_v2.2-14b-fp8_t2v_lightx2v',
    '--target-resolution', '1080',
    'ocean waves'
  ]);
  assert.equal(exitCode, 1);
  const payload = JSON.parse(stdout.trim());
  assert.equal(payload.success, false);
  assert.match(payload.error, /^Wan 2\.2 cannot render 1080p\./);
});

test('WAN 2.2 keeps explicit 1280x720 and fits a size it chooses inside 1,048,576 pixels', () => {
  const exact = runCli(['--video', '-m', 'wan_v2.2-14b-fp8_t2v_lightx2v', '-w', '1280', '-h', '720', 'ocean waves']);
  assert.equal(exact.exitCode, 0);
  assert.equal(exact.state.lastVideoProject.width, 1280);
  assert.equal(exact.state.lastVideoProject.height, 720);

  // Pro quality asks for a 1920 short side; Wan 2.2 gets the largest size its budget allows.
  const pro = runCli(['--video', '-m', 'wan_v2.2-14b-fp8_t2v_lightx2v', '--quality', 'pro', 'ocean waves']);
  assert.equal(pro.exitCode, 0);
  const { width, height } = pro.state.lastVideoProject;
  assert.ok(width * height <= 1_048_576, `${width}x${height}`);
  assert.equal(width % 16, 0);
  assert.equal(height % 16, 0);
});

// --- v2v workflow tests ---

test('v2v requires --ref-video', () => {
  expectCliError(
    ['--video', '--workflow', 'v2v', '--controlnet-name', 'canny', 'a cat'],
    'v2v requires --ref-video.'
  );
});

test('v2v requires --controlnet-name', () => {
  expectCliError(
    ['--video', '--workflow', 'v2v', '--ref-video', 'video.mp4', 'a cat'],
    'v2v requires --controlnet-name'
  );
});

test('v2v rejects reference audio', () => {
  expectCliError(
    ['--video', '--workflow', 'v2v', '--ref-video', 'video.mp4', '--controlnet-name', 'canny', '--ref-audio', 'audio.m4a', 'a cat'],
    'v2v does not accept reference audio.'
  );
});

test('v2v is recognized as a valid workflow', () => {
  // Should fail due to missing --ref-video, NOT unknown workflow
  const { exitCode, stderr } = runCli(['--video', '--workflow', 'v2v', '--controlnet-name', 'canny', 'a cat']);
  assert.equal(exitCode, 1);
  assert.ok(!stderr.includes('Unknown workflow'), `Should not report unknown workflow, got: ${stderr}`);
  assert.ok(stderr.includes('v2v requires --ref-video'), `Expected v2v validation error, got: ${stderr}`);
});

test('invalid --controlnet-name returns a validation error', () => {
  expectCliError(
    ['--video', '--workflow', 'v2v', '--ref-video', 'video.mp4', '--controlnet-name', 'invalid', 'a cat'],
    'Unknown --controlnet-name "invalid"'
  );
});

test('valid --controlnet-name values are accepted (canny)', () => {
  // This should fail due to missing ref-video file, NOT controlnet validation
  const { stderr } = runCli(['--video', '--workflow', 'v2v', '--ref-video', 'nonexistent.mp4', '--controlnet-name', 'canny', 'a cat']);
  assert.ok(!stderr.includes('Unknown --controlnet-name'), `Should accept canny, got: ${stderr}`);
});

test('v2v ControlNet applies chat-derived defaults', () => {
  const { exitCode, state } = runCli([
    '--video',
    '--workflow', 'v2v',
    '--ref-video', SCREENSHOT_FIXTURE,
    '--controlnet-name', 'canny',
    'stylized edges'
  ]);
  assert.equal(exitCode, 0);
  assert.equal(state.lastVideoProject.modelId, 'ltx25-22b-int8_v2v_distilled');
  assert.equal(state.lastVideoProject.controlNet.name, 'canny');
  assert.equal(state.lastVideoProject.controlNet.strength, 0.85);
  assert.equal(state.lastVideoProject.detailerStrength, 0.6);
});

test('LTX 2.5 pose requires and forwards a subject reference image', () => {
  expectCliError(
    [
      '--video', '--workflow', 'v2v', '-m', 'ltx25-v2v',
      '--ref-video', SCREENSHOT_FIXTURE, '--controlnet-name', 'pose', 'robot dance'
    ],
    'LTX 2.5 pose control requires both --ref-video and --ref'
  );

  const { exitCode, state } = runCli([
    '--video', '--workflow', 'v2v', '-m', 'ltx25-v2v',
    '--ref-video', SCREENSHOT_FIXTURE, '--ref', SCREENSHOT_FIXTURE,
    '--controlnet-name', 'pose', 'robot dance'
  ]);
  assert.equal(exitCode, 0);
  assert.equal(state.lastVideoProject.modelId, 'ltx25-22b-int8_v2v_distilled');
  assert.ok(state.lastVideoProject.referenceImage);
});

test('detailer ControlNet defaults to full preservation strength', () => {
  const { exitCode, state } = runCli([
    '--video',
    '--workflow', 'v2v',
    '--ref-video', SCREENSHOT_FIXTURE,
    '--controlnet-name', 'detailer',
    'enhance details'
  ]);
  assert.equal(exitCode, 0);
  assert.equal(state.lastVideoProject.controlNet.name, 'detailer');
  assert.equal(state.lastVideoProject.controlNet.strength, 1.0);
  assert.equal(state.lastVideoProject.detailerStrength, undefined);
});

test('LTX i2v with first and end frames auto-attaches transition LoRA', () => {
  const { exitCode, state } = runCli([
    '--video',
    '--workflow', 'i2v',
    '-m', 'ltx23',
    '--ref', SCREENSHOT_FIXTURE,
    '--ref-end', SCREENSHOT_FIXTURE,
    'morph the opening frame into the final frame'
  ]);
  assert.equal(exitCode, 0);
  assert.equal(state.lastVideoProject.modelId, 'ltx23-22b-fp8_i2v_distilled');
  assert.deepEqual(state.lastVideoProject.loras, ['transition']);
  assert.deepEqual(state.lastVideoProject.loraStrengths, [1]);
  assert.match(state.lastVideoProject.positivePrompt, /\bzhuanchang\b/);
});

test('LTX 2.5 i2v accepts first and end frames without the 2.3 transition LoRA', () => {
  const { exitCode, state } = runCli([
    '--video',
    '--workflow', 'i2v',
    '-m', 'ltx25-i2v',
    '--ref', SCREENSHOT_FIXTURE,
    '--ref-end', SCREENSHOT_FIXTURE,
    'move continuously between the opening and final frames'
  ]);
  assert.equal(exitCode, 0);
  assert.equal(state.lastVideoProject.modelId, 'ltx25-22b-int8_i2v_distilled');
  assert.equal(state.lastVideoProject.loras, undefined);
  assert.doesNotMatch(state.lastVideoProject.positivePrompt, /\bzhuanchang\b/);
});

test('LTX 2.5 rejects the LTX 2.3-only voice identity input', () => {
  expectCliError(
    [
      '--video',
      '-m', 'ltx25',
      '--reference-audio-identity', SCREENSHOT_FIXTURE,
      'a presenter speaks to camera'
    ],
    'requires an LTX-2.3 video model'
  );
});

test('LTX v2v outpaint forwards IC-LoRA control and positional canvas options', () => {
  const { exitCode, state } = runCli([
    '--video',
    '--workflow', 'v2v',
    '-m', 'ltx25-v2v',
    '--ref-video', SCREENSHOT_FIXTURE,
    '--control-type', 'outpaint',
    '--outpaint-position', 'right',
    '--outpaint-aspect-ratio', '16:9',
    'extend the street scene into the new area'
  ]);
  assert.equal(exitCode, 0);
  assert.equal(state.lastVideoProject.modelId, 'ltx25-22b-int8_v2v_distilled');
  assert.deepEqual(state.lastVideoProject.controlNet, { name: 'outpaint', strength: 1.0 });
  assert.equal(state.lastVideoProject.outpaintPosition, 'right');
  assert.equal(state.lastVideoProject.detailerStrength, undefined);
  assert.equal(state.lastVideoProject.width % 64, 0);
  assert.equal(state.lastVideoProject.height % 64, 0);
});

test('LTX v2v inpaint forwards mask image without detailer sidecar', () => {
  const { exitCode, state } = runCli([
    '--video',
    '--workflow', 'v2v',
    '-m', 'ltx23',
    '--ref-video', SCREENSHOT_FIXTURE,
    '--control-type', 'inpaint',
    '--mask', SCREENSHOT_FIXTURE,
    'make the masked region clean'
  ]);
  assert.equal(exitCode, 0);
  assert.equal(state.lastVideoProject.modelId, 'ltx23-22b-fp8_v2v_distilled');
  assert.deepEqual(state.lastVideoProject.controlNet, { name: 'inpaint', strength: 1.0 });
  assert.ok(state.lastVideoProject.referenceMask, 'referenceMask was forwarded');
  assert.equal(state.lastVideoProject.detailerStrength, undefined);
});

test('LTX v2v inpaint requires a direct CLI mask image', () => {
  expectCliError(
    [
      '--video',
      '--workflow', 'v2v',
      '-m', 'ltx23',
      '--ref-video', SCREENSHOT_FIXTURE,
      '--control-type', 'inpaint',
      'make the masked region clean'
    ],
    'LTX v2v inpaint requires --mask'
  );
});

test('audio and video start offsets are passed to video projects', () => {
  const audioRun = runCli([
    '--video',
    '--ref-audio', SCREENSHOT_FIXTURE,
    '--audio-start', '3.5',
    '--audio-duration', '8',
    'abstract visualizer'
  ]);
  assert.equal(audioRun.exitCode, 0);
  assert.equal(audioRun.state.lastVideoProject.audioStart, 3.5);
  assert.equal(audioRun.state.lastVideoProject.audioDuration, 8);

  const videoRun = runCli([
    '--video',
    '--workflow', 'v2v',
    '--ref-video', SCREENSHOT_FIXTURE,
    '--ref', SCREENSHOT_FIXTURE,
    '--video-start', '12.25',
    '--controlnet-name', 'pose',
    'robot dance'
  ]);
  assert.equal(videoRun.exitCode, 0);
  assert.equal(videoRun.state.lastVideoProject.videoStart, 12.25);
  assert.ok(videoRun.state.lastVideoProject.referenceImage);
});

test('--sam2-coordinates is only supported with animate-replace', () => {
  expectCliError(
    ['--video', '--workflow', 't2v', '--sam2-coordinates', '100,200', 'a cat'],
    '--sam2-coordinates is only supported with animate-replace'
  );
});

test('--trim-end-frame flag is recognized', () => {
  // Should not fail with unknown option
  const { stderr } = runCli(['--video', '--trim-end-frame', 'a cat']);
  assert.ok(!stderr.includes('Unknown option: --trim-end-frame'), `Should recognize --trim-end-frame, got: ${stderr}`);
});

test('--first-frame-strength and --last-frame-strength flags are recognized', () => {
  const { stderr } = runCli(['--video', '--first-frame-strength', '0.6', '--last-frame-strength', '0.8', 'a cat']);
  assert.ok(!stderr.includes('Unknown option'), `Should recognize frame strength flags, got: ${stderr}`);
});

test('--controlnet-strength flag is recognized', () => {
  const { stderr } = runCli(['--video', '--workflow', 'v2v', '--ref-video', 'vid.mp4', '--controlnet-name', 'canny', '--controlnet-strength', '0.7', 'a cat']);
  assert.ok(!stderr.includes('Unknown option: --controlnet-strength'), `Should recognize --controlnet-strength, got: ${stderr}`);
});

// --- Utility flag tests ---

test('--extract-last-frame requires both video and output args', () => {
  expectCliError(['--extract-last-frame'], '--extract-last-frame requires a value.');
});

test('--extract-last-frame with non-existent video file returns an error', () => {
  const { exitCode, stderr } = runCli(['--extract-last-frame', '/tmp/nonexistent_video_12345.mp4', '/tmp/frame.png']);
  assert.equal(exitCode, 1);
  assert.ok(stderr.includes('not found') || stderr.includes('FILE_NOT_FOUND'), `Expected file-not-found error, got: ${stderr}`);
});

test('timed edits measure both streams, quote the source and retain the final sound', t => {
  if (['ffmpeg', 'ffprobe'].some(tool => spawnSync(tool, ['-version']).status !== 0)) {
    t.skip('requires ffmpeg and ffprobe');
    return;
  }
  const dir = mkdtempSync(join(tmpdir(), 'sogni-timed-edits-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const clip = join(dir, 'short.mp4');
  const mixed = join(dir, 'long-audio.mp4');
  const bed = join(dir, 'bed.wav');
  const full = join(dir, 'source.mp4');
  const output = join(dir, 'joined.mp4');
  function ffmpeg(...args) {
    const run = spawnSync('ffmpeg', ['-v', 'error', ...args]);
    assert.equal(run.status, 0, run.stderr.toString());
    return run.stdout;
  }
  function cli(...args) {
    const result = runCli([...args, '--json']);
    assert.equal(result.exitCode, 0, result.stderr);
    return JSON.parse(result.stdout);
  }
  ffmpeg('-f', 'lavfi', '-i', 'color=s=96x64:r=24:d=15', '-c:v', 'libx264', full);
  ffmpeg('-i', full, '-frames:v', '357', '-c:v', 'libx264', clip);
  ffmpeg('-i', clip, '-f', 'lavfi', '-i', 'sine=duration=15:sample_rate=48000', '-c:v', 'copy', '-c:a', 'aac', mixed);
  ffmpeg('-f', 'lavfi', '-i', 'sine=duration=30:sample_rate=48000', '-af', 'volume=0:enable=lt(t\\,29.9)', bed);
  for (const model of ['happywan', 'happywan-uncensored']) {
    const quote = cli('--video', '-m', model, '--workflow', 'v2v', '--ref-video', full, '--estimate-video-cost');
    assert.equal(quote.duration, 15);
  }
  const verification = cli('--verify-video', mixed);
  assert.equal(verification.duration, 15);
  assert.equal(verification.audioDuration, 15);
  assert.equal(verification.videoDuration, 14.875);
  assert.equal(cli('--verify-video', clip).audioDuration, null);
  const joinArgs = ['--concat-videos', output, clip, clip, '--concat-audio', bed];
  cli(...joinArgs);
  assert.equal(cli('--verify-video', output).videoDuration, 29.75);
  cli(...joinArgs, '--concat-durations', '15,15');
  const joined = cli('--verify-video', output);
  assert.equal(joined.videoDuration, 30);
  assert.equal(joined.audioDuration, 30);
  const tail = ffmpeg('-ss', '29.94', '-i', output, '-map', '0:a', '-f', 's16le', '-');
  assert.ok(new Int16Array(tail.buffer, tail.byteOffset, tail.length / 2).some(x => Math.abs(x) > 500));
  for (const invalid of ['15', '15,17', '15,0']) {
    assert.notEqual(runCli([...joinArgs, '--concat-durations', invalid]).exitCode, 0);
  }
});

test('--concat-videos requires at least 2 clips', () => {
  expectCliError(['--concat-videos', '/tmp/out.mp4', '/tmp/a.mp4'], '--concat-videos requires at least 2 clip');
});

test('--concat-videos with missing output arg returns an error', () => {
  expectCliError(['--concat-videos'], '--concat-videos (output path) requires a value.');
});

test('--concat-audio flags are recognized with concat-videos', () => {
  const { stderr } = runCli([
    '--concat-videos', '/tmp/out.mp4', '/tmp/missing-a.mp4', '/tmp/missing-b.mp4',
    '--concat-audio', '/tmp/music.mp3',
    '--concat-audio-start', '2.5'
  ]);
  assert.ok(!stderr.includes('Unknown option'), `Should recognize concat audio flags, got: ${stderr}`);
});

test('--concat-fps is recognized with concat-videos', () => {
  const { stderr } = runCli([
    '--concat-videos', '/tmp/out.mp4', '/tmp/missing-a.mp4', '/tmp/missing-b.mp4',
    '--concat-fps', '30'
  ]);
  assert.ok(!stderr.includes('Unknown option'), `Should recognize --concat-fps, got: ${stderr}`);
});

test('--extract-first-frame requires both video and output args', () => {
  expectCliError(['--extract-first-frame'], '--extract-first-frame requires a value.');
});

test('--extract-first-frame with non-existent video file returns an error', () => {
  const { exitCode, stderr } = runCli(['--extract-first-frame', '/tmp/nonexistent_video_98765.mp4', '/tmp/frame.png']);
  assert.equal(exitCode, 1);
  assert.ok(stderr.includes('not found') || stderr.includes('FILE_NOT_FOUND'), `Expected file-not-found error, got: ${stderr}`);
});

test('--extract-frame-at requires video, timestamp, and output arguments', () => {
  expectCliError(['--extract-frame-at', '/tmp/video.mp4'], '--extract-frame-at (seconds) requires a value.');
});

test('--extract-frame-at rejects a negative timestamp', () => {
  expectCliError(
    ['--extract-frame-at', '/tmp/video.mp4', '-1', '/tmp/frame.png'],
    '--extract-frame-at (seconds) must be >= 0.'
  );
});

test('--extract-frame-at with non-existent video file returns an error', () => {
  const { exitCode, stderr } = runCli([
    '--extract-frame-at', '/tmp/nonexistent_video_at_98765.mp4', '1.5', '/tmp/frame.png'
  ]);
  assert.equal(exitCode, 1);
  assert.ok(stderr.includes('not found') || stderr.includes('FILE_NOT_FOUND'), `Expected file-not-found error, got: ${stderr}`);
});

test('--trim-video validates its complete argument contract', () => {
  expectCliError(
    ['--trim-video', '/tmp/video.mp4', '1'],
    '--trim-video (duration seconds) requires a value.'
  );
  expectCliError(
    ['--trim-video', '/tmp/video.mp4', '-1', '3', '/tmp/out.mp4'],
    '--trim-video (start seconds) must be >= 0.'
  );
  expectCliError(
    ['--trim-video', '/tmp/video.mp4', '1', '0', '/tmp/out.mp4'],
    '--trim-video duration must be greater than zero.'
  );
});

// The fake ffmpeg logs each command to ffmpeg-commands.jsonl in tempDir: media
// tools run without the CLI's environment, so the path is in the script.
function writeFakeTrimTools(tempDir) {
  const fakeFfmpeg = join(tempDir, 'fake-ffmpeg.mjs');
  const fakeFfprobe = join(tempDir, 'fake-ffprobe.mjs');
  writeFileSync(fakeFfmpeg, `#!/usr/bin/env node
import { appendFileSync, writeFileSync } from 'node:fs';
const args = process.argv.slice(2);
if (args.includes('-version')) {
  console.log('ffmpeg version test');
  process.exit(0);
}
appendFileSync(${JSON.stringify(join(tempDir, 'ffmpeg-commands.jsonl'))}, JSON.stringify(args) + '\\n');
if (args.at(-1) !== '-') writeFileSync(args.at(-1), Buffer.from('trimmed video'));
`);
  writeFileSync(fakeFfprobe, `#!/usr/bin/env node
console.log(JSON.stringify({
  streams: [
    { codec_type: 'video', codec_name: 'h264', width: 1280, height: 720, avg_frame_rate: '24/1' },
    { codec_type: 'audio', codec_name: 'aac' }
  ],
  format: { format_name: 'mov,mp4,m4a,3gp,3g2,mj2', duration: '3' }
}));
`);
  chmodSync(fakeFfmpeg, 0o755);
  chmodSync(fakeFfprobe, 0o755);
  return { fakeFfmpeg, fakeFfprobe };
}

test('--trim-video re-encodes a frame-accurate clip and verifies the result', () => {
  const tempDir = mkdtempSync(join(tmpdir(), 'sogni-agent-trim-video-'));
  const input = join(tempDir, 'input.mp4');
  const output = join(tempDir, 'output.mp4');
  const commandLog = join(tempDir, 'ffmpeg-commands.jsonl');
  writeFileSync(input, Buffer.from('source video'));
  const { fakeFfmpeg, fakeFfprobe } = writeFakeTrimTools(tempDir);

  const { exitCode, stdout, stderr } = runCli(
    ['--json', '--trim-video', input, '1.25', '3', output],
    { FFMPEG_PATH: fakeFfmpeg, FFPROBE_PATH: fakeFfprobe },
  );

  assert.equal(exitCode, 0, stderr);
  assert.equal(JSON.parse(stdout.trim()).decodable, true);
  const commands = readFileSync(commandLog, 'utf8').trim().split('\n').map(JSON.parse);
  const trim = commands.find((args) => args.includes('-t'));
  assert.ok(trim, 'expected an ffmpeg trim command');
  assert.equal(trim[trim.indexOf('-ss') + 1], '1.25');
  assert.equal(trim[trim.indexOf('-t') + 1], '3');
  assert.equal(trim[trim.indexOf('-c:v') + 1], 'libx264');
  assert.equal(trim.at(-1), output);
  assert.ok(commands.some((args) => args.at(-1) === '-'), 'expected a full-decode verification command');
});

test('--trim-video expands a quoted ~ in FFMPEG_PATH and FFPROBE_PATH', () => {
  const tempDir = mkdtempSync(join(tmpdir(), 'sogni-agent-trim-video-home-'));
  const input = join(tempDir, 'input.mp4');
  const output = join(tempDir, 'output.mp4');
  writeFileSync(input, Buffer.from('source video'));
  writeFakeTrimTools(tempDir);

  const { exitCode, stdout, stderr } = runCli(['--json', '--trim-video', input, '1.25', '3', output], {
    HOME: tempDir,
    USERPROFILE: tempDir,
    FFMPEG_PATH: '~/fake-ffmpeg.mjs',
    FFPROBE_PATH: '~/fake-ffprobe.mjs'
  });

  assert.equal(exitCode, 0, stderr);
  const payload = JSON.parse(stdout.trim());
  assert.equal(payload.decodable, true);
  assert.equal(payload.width, 1280);
});

test('--concat-videos omits clip audio filters when an external soundtrack replaces them', () => {
  const tempDir = mkdtempSync(join(tmpdir(), 'sogni-agent-concat-soundtrack-'));
  const clips = [join(tempDir, 'a.mp4'), join(tempDir, 'b.mp4')];
  const soundtrack = join(tempDir, 'song.mp3');
  const output = join(tempDir, 'output.mp4');
  const commandLog = join(tempDir, 'ffmpeg-commands.jsonl');
  const fakeFfmpeg = join(tempDir, 'fake-ffmpeg.mjs');
  const fakeFfprobe = join(tempDir, 'fake-ffprobe.mjs');
  for (const file of [...clips, soundtrack]) writeFileSync(file, Buffer.from('media'));
  writeFileSync(fakeFfmpeg, `#!/usr/bin/env node
import { appendFileSync, writeFileSync } from 'node:fs';
const args = process.argv.slice(2);
if (args.includes('-version')) {
  console.log('ffmpeg version test');
  process.exit(0);
}
appendFileSync(${JSON.stringify(commandLog)}, JSON.stringify(args) + '\\n');
if (args.at(-1) !== '-') writeFileSync(args.at(-1), Buffer.from('concatenated video'));
`);
  writeFileSync(fakeFfprobe, `#!/usr/bin/env node
console.log(JSON.stringify({
  streams: [
    { codec_type: 'video', codec_name: 'h264', width: 1280, height: 720, avg_frame_rate: '24/1' },
    { codec_type: 'audio', codec_name: 'aac' }
  ],
  format: { format_name: 'mov,mp4,m4a,3gp,3g2,mj2', duration: '2' }
}));
`);
  chmodSync(fakeFfmpeg, 0o755);
  chmodSync(fakeFfprobe, 0o755);

  const { exitCode, stderr } = runCli(
    ['--concat-videos', output, ...clips, '--concat-audio', soundtrack],
    { FFMPEG_PATH: fakeFfmpeg, FFPROBE_PATH: fakeFfprobe },
  );

  assert.equal(exitCode, 0, stderr);
  const commands = readFileSync(commandLog, 'utf8').trim().split('\n').map(JSON.parse);
  const concat = commands.find((args) => args.includes('-filter_complex'));
  assert.ok(concat, 'expected an ffmpeg concat command');
  const filter = concat[concat.indexOf('-filter_complex') + 1];
  assert.match(filter, /concat=n=2:v=1:a=0\[cv\]/);
  assert.doesNotMatch(filter, /\[[01]:a\]|anullsrc/);
  assert.match(filter, /\[2:a\].*\[xa\]/);
  assert.deepEqual(concat.slice(concat.indexOf('-map'), concat.indexOf('-map') + 4), ['-map', '[cv]', '-map', '[xa]']);
});

test('--concat-videos fails closed when soundtrack replacement cannot determine clip duration', () => {
  const tempDir = mkdtempSync(join(tmpdir(), 'sogni-agent-concat-no-duration-'));
  const clips = [join(tempDir, 'a.mp4'), join(tempDir, 'b.mp4')];
  const soundtrack = join(tempDir, 'song.mp3');
  const output = join(tempDir, 'output.mp4');
  const fakeFfmpeg = join(tempDir, 'fake-ffmpeg.mjs');
  const fakeFfprobe = join(tempDir, 'fake-ffprobe.mjs');
  for (const file of [...clips, soundtrack]) writeFileSync(file, Buffer.from('media'));
  writeFileSync(fakeFfmpeg, `#!/usr/bin/env node
if (process.argv.includes('-version')) console.log('ffmpeg version test');
`);
  writeFileSync(fakeFfprobe, `#!/usr/bin/env node
console.log(JSON.stringify({
  streams: [{ codec_type: 'video', codec_name: 'h264', width: 1280, height: 720, avg_frame_rate: '24/1' }],
  format: { format_name: 'mov,mp4,m4a,3gp,3g2,mj2' }
}));
`);
  chmodSync(fakeFfmpeg, 0o755);
  chmodSync(fakeFfprobe, 0o755);

  const { exitCode, stderr } = runCli(
    ['--concat-videos', output, ...clips, '--concat-audio', soundtrack],
    { FFMPEG_PATH: fakeFfmpeg, FFPROBE_PATH: fakeFfprobe },
  );
  assert.equal(exitCode, 1);
  assert.match(stderr, /without readable clip durations/i);
});

test('--verify-video with non-existent video file returns an error', () => {
  const { exitCode, stderr } = runCli(['--verify-video', '/tmp/nonexistent_verify_video_98765.mp4']);
  assert.equal(exitCode, 1);
  assert.ok(stderr.includes('not found') || stderr.includes('FILE_NOT_FOUND'), `Expected file-not-found error, got: ${stderr}`);
});

test('--remix-audio requires both input and output args', () => {
  expectCliError(['--remix-audio'], '--remix-audio (input video) requires a value.');
});

test('--remix-audio with non-existent input returns an error', () => {
  const { exitCode, stderr } = runCli(['--remix-audio', '/tmp/nonexistent_video_55555.mp4', '/tmp/out.mp4']);
  assert.equal(exitCode, 1);
  assert.ok(stderr.includes('not found') || stderr.includes('FILE_NOT_FOUND'), `Expected file-not-found error, got: ${stderr}`);
});

test('--remix-audio audio flags are recognized', () => {
  const { stderr } = runCli([
    '--remix-audio', '/tmp/missing-in.mp4', '/tmp/out.mp4',
    '--bed-audio', '/tmp/bed.mp3',
    '--audio-loop',
    '--audio-fade-in', '1.5',
    '--audio-fade-out', '2',
    '--mix-audio', '/tmp/mix.mp3',
    '--mix-at', '18.01',
    '--mix-gain', '-3'
  ]);
  assert.ok(!stderr.includes('Unknown option'), `Should recognize remix-audio flags, got: ${stderr}`);
});

test('--list-media with valid type is recognized', () => {
  const { exitCode, stderr } = runCli(['--json', '--list-media', 'images']);
  assert.equal(exitCode, 0);
  assert.ok(!stderr.includes('Unknown option'), `Should recognize --list-media, got: ${stderr}`);
});

test('--list-media defaults to images when no type given', () => {
  const { exitCode, stdout } = runCli(['--json', '--list-media']);
  assert.equal(exitCode, 0);
  const payload = JSON.parse(stdout.trim());
  assert.equal(payload.success, true);
  assert.equal(payload.type, 'list-media');
  assert.equal(payload.mediaType, 'images');
});

test('--list-media with audio type is recognized', () => {
  const { exitCode, stdout } = runCli(['--json', '--list-media', 'audio']);
  assert.equal(exitCode, 0);
  const payload = JSON.parse(stdout.trim());
  assert.equal(payload.success, true);
  assert.equal(payload.mediaType, 'audio');
});

test('--list-media with all type is recognized', () => {
  const { exitCode, stdout } = runCli(['--json', '--list-media', 'all']);
  assert.equal(exitCode, 0);
  const payload = JSON.parse(stdout.trim());
  assert.equal(payload.success, true);
  assert.equal(payload.mediaType, 'all');
});

test('--list-media with invalid type falls back to images', () => {
  const { exitCode, stdout } = runCli(['--json', '--list-media', 'video']);
  // 'video' is not a valid type, so --list-media treats it as default (images)
  // and 'video' becomes the prompt
  assert.equal(exitCode, 0);
  const payload = JSON.parse(stdout.trim());
  assert.equal(payload.success, true);
  assert.equal(payload.mediaType, 'images');
});

test('new utility flags appear in --help output', () => {
  const { exitCode, stdout } = runCli(['--help']);
  assert.equal(exitCode, 0);
  assert.ok(stdout.includes('--extract-last-frame'), 'Help should include --extract-last-frame');
  assert.ok(stdout.includes('--concat-videos'), 'Help should include --concat-videos');
  assert.ok(stdout.includes('--extract-first-frame'), 'Help should include --extract-first-frame');
  assert.ok(stdout.includes('--extract-frame-at'), 'Help should include --extract-frame-at');
  assert.ok(stdout.includes('--trim-video'), 'Help should include --trim-video');
  assert.ok(stdout.includes('--verify-video'), 'Help should include --verify-video');
  assert.ok(stdout.includes('--remix-audio'), 'Help should include --remix-audio');
  assert.ok(stdout.includes('--list-media'), 'Help should include --list-media');
  assert.ok(stdout.includes('--list-models'), 'Help should include --list-models');
  assert.ok(stdout.includes('--search-models'), 'Help should include --search-models');
  assert.ok(stdout.includes('--model-media'), 'Help should include --model-media');
  assert.ok(stdout.includes('--model-network'), 'Help should include --model-network');
  assert.ok(stdout.includes('--model-tag'), 'Help should include --model-tag');
  assert.ok(stdout.includes('--api-chat'), 'Help should include --api-chat');
  assert.ok(stdout.includes('--api-workflow'), 'Help should include --api-workflow');
  assert.ok(stdout.includes('--generate-audio'), 'Help should include --generate-audio');
  assert.ok(stdout.includes('minimax-h3-r2v'), 'Help should include the MiniMax H3 r2v selector');
  assert.ok(stdout.includes('minimax-h3-t2v-balanced'), 'Help should include the MiniMax H3 Balanced selectors');
  assert.ok(stdout.includes('minimax-h3-r2v-balanced'), 'Help should include the MiniMax H3 Ref2VA Balanced selector');
  assert.ok(
    /minimax-h3-r2v-singularity-v3\s+Singularity V3 Ref2VA, the default reference-to-video model whenever the[\s\S]{0,320}requires --no-filter/.test(stdout),
    'Help should list MiniMax H3 Singularity V3 with its --no-filter requirement'
  );
  assert.ok(
    /minimax-h3-r2v-singularity-v3-2stage\s+Singularity V3 Two-Stage[\s\S]{0,260}requires --no-filter/.test(stdout),
    'Help should list MiniMax H3 Singularity V3 Two-Stage with its --no-filter requirement'
  );
  assert.ok(
    /minimax-h3-r2v-prism\s+Original Prism \(V2\) Ref2VA[\s\S]{0,360}requires --no-filter/.test(stdout),
    'Help should list Original MiniMax H3 Prism (V2) with its --no-filter requirement'
  );
  assert.ok(
    /minimax-h3-r2v-prism-2stage\s+Original Prism \(V2\) Two-Stage[\s\S]{0,260}requires --no-filter/.test(stdout),
    'Help should list Original MiniMax H3 Prism (V2) Two-Stage with its --no-filter requirement'
  );
  assert.ok(stdout.includes('minimax-h3-r2v-2stage'), 'Help should include the MiniMax H3 Ref2VA Two-Stage selector');
  assert.ok(stdout.includes('minimax-h3-r2v-balanced-2stage'), 'Help should include the MiniMax H3 Balanced Ref2VA Two-Stage selector');
  assert.ok(stdout.includes('minimax-h3-fasth3-r2v-turbo'), 'Help should include the MiniMax H3 FastH3 Reference selector');
  assert.ok(stdout.includes('minimax-h3-fasth3-r2v-turbo-2stage'), 'Help should include the MiniMax H3 FastH3 Reference Two-Stage selector');
  assert.ok(stdout.includes('minimax-h3-t2v-turbo'), 'Help should include the MiniMax H3 Turbo selectors');
  assert.ok(stdout.includes('minimax-h3-r2v-turbo'), 'Help should include the MiniMax H3 Ref2VA Turbo selector');
  assert.ok(stdout.includes('minimax-h3-fasth3-t2v-turbo'), 'Help should include the MiniMax H3 FastH3 selectors');
  assert.ok(stdout.includes('FastH3 Turbo sampler'), 'Help should explain the FastH3 Euler-only sampler rule');
  assert.ok(stdout.includes('9 images / 3 videos / 3 audios / 12 files total'), 'Help should include MiniMax H3 r2v limits');
  assert.ok(stdout.includes('--expand-prompt'), 'Help should include --expand-prompt');
  assert.ok(
    stdout.includes('sogni-agent --video \'A narrator says "welcome to the story" as ocean waves crash\''),
    'Help should show a shell-safe quoted dialogue example'
  );
  assert.ok(
    stdout.includes('sogni-agent --video --reference-audio-identity voice.webm \'NARRATOR: "This is my voice."\''),
    'Help should show a shell-safe quoted voice identity example'
  );
});

// --- Phase-2 audit fixes: count cap, --last envelope, -- separator hint,
// --- inline-# credentials warning, media inbound fallback -------------------

test('-n above the safety cap is rejected with a SOGNI_MAX_COUNT hint', () => {
  const { exitCode, stdout, stderr } = runCli(['--json', '-n', '17', 'a cat']);
  assert.equal(exitCode, 1);
  const payload = JSON.parse(stdout.trim().split('\n').filter(Boolean).pop());
  assert.equal(payload.success, false);
  assert.equal(payload.errorCode, 'COUNT_LIMIT_EXCEEDED');
  assert.ok(/SOGNI_MAX_COUNT/.test(`${payload.hint}${stderr}`), 'hint should mention SOGNI_MAX_COUNT');
});

test('-n within the default cap is accepted', () => {
  const { exitCode, state } = runCli(['-n', '16', 'a cat']);
  assert.equal(exitCode, 0);
  assert.equal(state.lastImageProject.numberOfMedia, 16);
});

test('SOGNI_MAX_COUNT raises the -n cap deliberately', () => {
  const { exitCode, state } = runCli(['-n', '17', 'a cat'], { SOGNI_MAX_COUNT: '32' });
  assert.equal(exitCode, 0);
  assert.equal(state.lastImageProject.numberOfMedia, 17);
});

test('openclaw config defaultCount is clamped to the safety cap', () => {
  const dir = mkdtempSync(join(tmpdir(), 'sogni-openclaw-config-'));
  const configPath = join(dir, 'openclaw.json');
  writeFileSync(configPath, JSON.stringify({
    plugins: {
      entries: {
        'sogni-creative-agent-skill': {
          enabled: true,
          config: { defaultCount: 50 }
        }
      }
    }
  }));
  const { exitCode, state } = runCli(['a cat'], { OPENCLAW_CONFIG_PATH: configPath });
  assert.equal(exitCode, 0);
  assert.equal(state.lastImageProject.numberOfMedia, 16, 'config count above cap should clamp to 16');
});

test('--last --json with no previous render returns a structured failure', () => {
  const { exitCode, stdout } = runCli(['--last', '--json']);
  assert.equal(exitCode, 1);
  const payload = JSON.parse(stdout.trim().split('\n').filter(Boolean).pop());
  assert.equal(payload.success, false);
  assert.equal(payload.errorCode, 'NO_LAST_RENDER');
});

test('--last --json wraps the record in a success envelope (order-independent)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'sogni-last-render-'));
  const lastRenderPath = join(dir, 'last-render.json');
  writeFileSync(lastRenderPath, JSON.stringify({ type: 'image', urls: ['https://example.com/x.png'] }));
  // --last appears BEFORE --json on purpose: envelope must still apply.
  const { exitCode, stdout } = runCli(['--last', '--json'], { SOGNI_LAST_RENDER_PATH: lastRenderPath });
  assert.equal(exitCode, 0);
  const payload = JSON.parse(stdout.trim().split('\n').filter(Boolean).pop());
  assert.equal(payload.success, true);
  assert.equal(payload.type, 'image');
  assert.deepEqual(payload.urls, ['https://example.com/x.png']);
});

test('--last without --json still prints the raw record', () => {
  const dir = mkdtempSync(join(tmpdir(), 'sogni-last-render-'));
  const lastRenderPath = join(dir, 'last-render.json');
  writeFileSync(lastRenderPath, JSON.stringify({ type: 'image', urls: [] }, null, 2));
  const { exitCode, stdout } = runCli(['--last'], { SOGNI_LAST_RENDER_PATH: lastRenderPath });
  assert.equal(exitCode, 0);
  assert.ok(stdout.includes('"type": "image"'), `raw record expected, got: ${stdout}`);
});

test('unknown option hint explains the -- separator for leading-dash prompts', () => {
  const { exitCode, stderr } = runCli(['-isometric robot']);
  assert.equal(exitCode, 1);
  assert.ok(stderr.includes('"--" separator'), `hint should mention the -- separator, got: ${stderr}`);
});

test('a leading-dash prompt works after a standalone -- separator', () => {
  const { exitCode, state } = runCli(['--', '-5 degrees outside, frozen lake']);
  assert.equal(exitCode, 0);
  assert.equal(state.lastImageProject.positivePrompt, '-5 degrees outside, frozen lake');
});

test('credentials file: inline " #" in the value triggers a warning but is preserved', () => {
  const { exitCode, state, stderr } = runCli(['a cat'], withCredentialsFile('SOGNI_API_KEY=abc123 # my key\n'));
  assert.equal(exitCode, 0);
  assert.equal(state?.clientConfigs?.[0]?.apiKey, 'abc123 # my key');
  assert.ok(/inline comments are not stripped/i.test(stderr), `expected inline-comment warning, got: ${stderr}`);
});

test('--list-media falls back to the legacy ~/.clawdbot inbound dir when only it exists', () => {
  const home = mkdtempSync(join(tmpdir(), 'sogni-home-legacy-'));
  const legacyDir = join(home, '.clawdbot', 'media', 'inbound');
  mkdirSync(legacyDir, { recursive: true });
  writeFileSync(join(legacyDir, 'legacy-photo.png'), 'x');
  const { exitCode, stdout } = runCli(['--json', '--list-media'], { HOME: home, USERPROFILE: home });
  assert.equal(exitCode, 0);
  assert.ok(stdout.includes('legacy-photo.png'), `legacy inbound file should be listed, got: ${stdout}`);
});

test('--list-media prefers ~/.openclaw inbound dir when present', () => {
  const home = mkdtempSync(join(tmpdir(), 'sogni-home-openclaw-'));
  const openclawDir = join(home, '.openclaw', 'media', 'inbound');
  const legacyDir = join(home, '.clawdbot', 'media', 'inbound');
  mkdirSync(openclawDir, { recursive: true });
  mkdirSync(legacyDir, { recursive: true });
  writeFileSync(join(openclawDir, 'current-photo.png'), 'x');
  writeFileSync(join(legacyDir, 'legacy-photo.png'), 'x');
  const { exitCode, stdout } = runCli(['--json', '--list-media'], { HOME: home, USERPROFILE: home });
  assert.equal(exitCode, 0);
  assert.ok(stdout.includes('current-photo.png'), `openclaw inbound file should be listed, got: ${stdout}`);
  assert.ok(!stdout.includes('legacy-photo.png'), 'legacy dir should be ignored when the openclaw dir exists');
});

// --- doctor / upgrade UX -----------------------------------------------------

test('--doctor --json reports healthy on a working install', () => {
  const { exitCode, stdout } = runCli(['--doctor', '--json']);
  assert.equal(exitCode, 0);
  const payload = JSON.parse(stdout.trim().split('\n').filter(Boolean).pop());
  assert.equal(payload.success, true);
  assert.equal(payload.type, 'doctor');
  const byId = Object.fromEntries(payload.checks.map((check) => [check.id, check]));
  assert.equal(byId.node.status, 'pass');
  assert.equal(byId.credentials.status, 'pass');
  assert.equal(byId.auth.status, 'pass');
  assert.equal(byId['config-dir'].status, 'pass');
});

test('doctor subcommand form works without dashes', () => {
  const { exitCode, stdout } = runCli(['doctor']);
  assert.equal(exitCode, 0);
  assert.ok(stdout.includes('Result: healthy'), `expected healthy result, got: ${stdout}`);
});

test('--doctor fails with a rejected API key and points at the dashboard', () => {
  const { exitCode, stdout } = runCli(['--doctor', '--json'], { SOGNI_AGENT_TEST_CONNECT_REST_401: '1' });
  assert.equal(exitCode, 1);
  const payload = JSON.parse(stdout.trim().split('\n').filter(Boolean).pop());
  assert.equal(payload.success, false);
  const auth = payload.checks.find((check) => check.id === 'auth');
  assert.equal(auth.status, 'fail');
  assert.ok(auth.detail.includes('dashboard.sogni.ai'));
});

test('--doctor without credentials marks credentials failed and skips auth', () => {
  const { exitCode, stdout } = runCli(['--doctor', '--json'], {
    SOGNI_API_KEY: '',
    SOGNI_CREDENTIALS_PATH: '/nonexistent/credentials'
  });
  assert.equal(exitCode, 1);
  const payload = JSON.parse(stdout.trim().split('\n').filter(Boolean).pop());
  assert.equal(payload.success, false);
  const byId = Object.fromEntries(payload.checks.map((check) => [check.id, check]));
  assert.equal(byId.credentials.status, 'fail');
  assert.equal(byId.auth.status, 'skip');
});

test('--whats-new prints the current version changelog entry', () => {
  const { exitCode, stdout } = runCli(['--whats-new']);
  assert.equal(exitCode, 0);
  assert.ok(stdout.includes(PACKAGE_VERSION), `expected ${PACKAGE_VERSION} entry, got: ${stdout.slice(0, 200)}`);
});

test('--snooze-update with no pending update is a friendly no-op', () => {
  const { exitCode, stderr } = runCli(['--snooze-update']);
  assert.equal(exitCode, 0);
  assert.ok(stderr.includes('No pending update to snooze.'), `got: ${stderr}`);
});

test('worker images support WebP with prompt metadata disabled', () => {
  const { exitCode, state, stderr } = runCli(['-m', 'z-turbo', '--output-format', 'webp', '--no-prompt-metadata', '--json', 'A ceramic mug']);
  assert.equal(exitCode, 0, stderr);
  assert.equal(state.lastImageProject.outputFormat, 'webp');
  assert.equal(state.lastImageProject.embedPromptMetadata, false);
});

test('JSON image results retain non-blocking NSFW labels', () => {
  const { exitCode, stdout, stderr } = runCli(['--json', 'A gallery painting'], {
    SOGNI_AGENT_TEST_JOB_LABELS_JSON: JSON.stringify({ nsfwDetected: true, nsfwSources: ['prompt'] })
  });
  assert.equal(exitCode, 0, stderr);
  const output = JSON.parse(stdout.trim());
  assert.equal(output.success, true);
  assert.equal(output.results[0].nsfwDetected, true);
  assert.deepEqual(output.results[0].nsfwSources, ['prompt']);
  assert.equal(output.results[0].url, output.urls[0]);
});

// The server withholds a filtered result; the URL a withheld job still carries
// answers 404, which the CLI used to report as "Result download failed".
test('a result withheld by the Sensitive Content Filter is reported as such, not as a failed download', () => {
  const output = join(mkdtempSync(join(tmpdir(), 'sogni-withheld-')), 'a.png');
  const { exitCode, stdout, stderr } = runCli(['--json', '-o', output, 'A glowing amber figure'], {
    SOGNI_AGENT_TEST_JOB_LABELS_JSON: JSON.stringify({ isNSFW: true, isWithheld: true })
  });
  assert.equal(exitCode, 1, stderr);
  const payload = JSON.parse(stdout.trim());
  assert.equal(payload.success, false);
  assert.equal(payload.error, 'The Sensitive Content Filter withheld this result, so there is nothing to download.');
  assert.equal(payload.errorType, 'SAFETY_REJECTED');
  assert.equal(payload.errorCode, 'SAFETY_REJECTED');
  assert.equal(payload.hint, 'Reword the prompt, or add --no-filter to turn the filter off.');
  assert.ok(!stderr.includes('download failed'), stderr);
});

test('a partly withheld batch delivers the rest and names the withheld results', () => {
  const labels = JSON.stringify([{ isNSFW: true, isWithheld: true }, {}]);
  const json = runCli(['--json', '-n', '2', 'A glowing amber figure'], { SOGNI_AGENT_TEST_JOB_LABELS_JSON: labels });
  assert.equal(json.exitCode, 0, json.stderr);
  const output = JSON.parse(json.stdout.trim());
  assert.deepEqual(output.urls, ['https://example.com/resultUrl-2.png']);
  assert.equal(output.results[0].url, null);
  assert.equal(output.results[0].urlUnavailable, 'sensitiveContent');
  assert.equal(output.results[1].urlUnavailable, undefined);

  const text = runCli(['-n', '2', 'A glowing amber figure'], { SOGNI_AGENT_TEST_JOB_LABELS_JSON: labels });
  assert.equal(text.exitCode, 0, text.stderr);
  assert.deepEqual(text.stdout.trim().split('\n'), [
    'https://example.com/resultUrl-2.png',
    '1 of 2 results withheld by the Sensitive Content Filter'
  ]);
});

test('multi-angle reports an angle the Sensitive Content Filter withheld', () => {
  const { exitCode, stderr } = runCli(['--multi-angle', '-c', SCREENSHOT_FIXTURE, '--azimuth', 'front-right', 'studio portrait'], {
    SOGNI_AGENT_TEST_JOB_LABELS_JSON: JSON.stringify({ isNSFW: true, isWithheld: true })
  });
  assert.equal(exitCode, 1);
  assert.ok(stderr.includes('The Sensitive Content Filter withheld this result, so there is nothing to download.'), stderr);
});

test('GPT Image CLI never accepts provider-chosen auto quality', () => {
  expectCliError(['-m', 'gpt-image-2.5-flare', '--image-quality', 'auto', 'a mug'],
    '--image-quality must be low, medium, high, xhigh, or max.');
});

for (const model of ['gpt-image-2.5-sunburst', 'gpt-image-2.5-flare']) {
  for (const quality of ['low', 'medium', 'high', 'xhigh', 'max']) {
    test(`GPT Image 2.5 CLI preserves ${model} ${quality} options and ordered edit inputs`, () => {
      const mask = createPngDimensionFixture(1024, 1024);
      const { exitCode, state, stderr } = runCli(['-m', model, '--image-quality', quality,
        '--image-background', 'transparent', '--output-format', 'webp', '--image-output-compression', '0',
        '--context', SCREENSHOT_FIXTURE, '--context', mask, '--image-mask', mask,
        'Change the first image using the second reference']);
      assert.equal(exitCode, 0, stderr);
      assert.equal(state.lastImageProject.modelId, model);
      assert.equal(state.lastImageProject.gptImageQuality, quality);
      assert.equal(state.lastImageProject.gptImageBackground, 'transparent');
      assert.equal(state.lastImageProject.gptImageOutputCompression, 0);
      assert.equal(state.lastImageProject.outputFormat, 'webp');
      assert.equal(state.lastImageProject.contextImages.length, 2);
      assert.deepEqual(state.lastImageProject.gptImageMask.data, [...readFileSync(mask)]);
      assert.deepEqual(state.lastImageProject.contextImages[0].data, [...readFileSync(SCREENSHOT_FIXTURE)]);
    });
  }
}

test('GPT Image CLI rejects invalid quality, transparency, compression, and source-less masks before submit', () => {
  for (const args of [
    ['-m', 'gpt-image-2', '--image-quality', 'max'],
    ['-m', 'gpt-image-2.5-flare', '--image-quality', 'typo'],
    ['-m', 'gpt-image-2.5-flare', '--image-background', 'transparent', '--output-format', 'jpg'],
    ['-m', 'gpt-image-2.5-flare', '--image-output-compression', '50', '--output-format', 'png'],
    ['-m', 'gpt-image-2.5-flare', '--image-mask', SCREENSHOT_FIXTURE],
  ]) {
    const { exitCode, state } = runCli([...args, 'a ceramic mug']);
    assert.equal(exitCode, 1, JSON.stringify(args));
    assert.ok(!state?.lastImageProject);
  }
});

test('MiniMax H3 FastH3 Two-Stage family selector infers text and frame workflows on the 2stage ids', () => {
  const t2v = runCli([
    '--video', '-m', 'minimax-h3-fasth3-turbo-2stage', '--duration', '8',
    'A record store conversation with vinyl crackle.'
  ]);
  assert.equal(t2v.exitCode, 0, t2v.stderr);
  const project = t2v.state.lastVideoProject;
  assert.equal(project.modelId, 'minimax-h3-fastvideo-int8_t2v_turbo_2stage');
  assert.equal(project.width, 1344);
  assert.equal(project.height, 768);
  assert.equal(project.frames, 192);
  assert.equal(project.fps, 24);
  assert.equal(project.steps, undefined);
  assert.equal('outputScale' in project, false);
  assert.match(t2v.stderr, /MiniMax H3 FastH3 Two-Stage: delivered at 2688x1536 \(twice the 1344x768 canvas\)/);

  const i2v = runCli([
    '--video', '-m', 'minimax-h3-fasth3-turbo-2stage', '--ref', SCREENSHOT_FIXTURE,
    'The clerk lifts a record sleeve and speaks.'
  ]);
  assert.equal(i2v.exitCode, 0, i2v.stderr);
  assert.equal(i2v.state.lastVideoProject.modelId, 'minimax-h3-fastvideo-int8_i2v_turbo_2stage');

  const l2v = runCli([
    '--video', '-m', 'minimax-h3-fasth3-turbo-2stage', '--ref-end', SCREENSHOT_FIXTURE,
    'The clerk walks to the counter.'
  ]);
  assert.equal(l2v.exitCode, 0, l2v.stderr);
  assert.equal(l2v.state.lastVideoProject.modelId, 'minimax-h3-fastvideo-int8_i2v_turbo_2stage');

  const flf2v = runCli([
    '--video', '-m', 'minimax-h3-fasth3-turbo-2stage', '--ref', SCREENSHOT_FIXTURE,
    '--ref-end', SCREENSHOT_FIXTURE, 'Move continuously between the anchors.'
  ]);
  assert.equal(flf2v.exitCode, 0, flf2v.stderr);
  assert.equal(flf2v.state.lastVideoProject.modelId, 'minimax-h3-fastvideo-int8_flf2v_turbo_2stage');

  const r2v = runCli(
    ['--video', '-m', 'minimax-h3-fasth3-turbo-2stage', '--workflow', 'r2v', '-c', SCREENSHOT_FIXTURE, 'Use <Picture 1>.']
  );
  assert.equal(r2v.exitCode, 0, r2v.stderr);
  assert.equal(r2v.state.lastVideoProject.modelId, 'minimax-h3-fastvideo-omni-int8_r2v_turbo_2stage');
});

// A 9:16 still misses the /32 grid, so the CLI pre-resizes it. Two-stage delivers
// twice its canvas: a frame cut to the canvas would be enlarged back and look soft.
test('MiniMax H3 Two-Stage frames keep the delivered size, not the half-size canvas', async () => {
  const require = createRequire(import.meta.url);
  const sharp = require('sharp');
  const { SogniClientWrapper } = require('@sogni-ai/sogni-intelligence-client');
  const dir = mkdtempSync(join(tmpdir(), 'sogni-agent-two-stage-frames-'));
  const still = async (name, width, height) => {
    const path = join(dir, name);
    await sharp({ create: { width, height, channels: 3, background: { r: 200, g: 60, b: 40 } } }).png().toFile(path);
    return path;
  };
  const first = await still('first.png', 1440, 2560);
  const last = await still('last.png', 1440, 2560);
  const small = await still('small.png', 720, 1280);
  const audio = speechReferenceFixture(6);
  const toBuffer = (value) => (value?.type === 'Buffer' ? Buffer.from(value.data) : value);
  const size = async (buffer) => {
    if (!buffer) return null;
    const { width, height } = await sharp(buffer).metadata();
    return `${width}x${height}`;
  };
  const cases = [
    { model: 'minimax-h3-fasth3-i2v-turbo-2stage', res: '720', args: ['--ref', first], canvas: '384x672', first: '768x1344' },
    { model: 'minimax-h3-fasth3-i2v-turbo-2stage', res: '1080', args: ['--ref', first], canvas: '544x960', first: '1088x1920' },
    { model: 'minimax-h3-fasth3-i2v-turbo-2stage', res: '1440', args: ['--ref', first], canvas: '768x1344', first: '1536x2688' },
    { model: 'minimax-h3-fasth3-i2v-turbo-2stage', res: '1080', args: ['--ref', small], canvas: '544x960', first: '1088x1920' },
    { model: 'minimax-h3-fasth3-i2v-turbo-2stage', res: '1080', args: ['--ref-end', last], canvas: '544x960', last: '1088x1920' },
    { model: 'minimax-h3-fasth3-flf2v-turbo-2stage', res: '1080', args: ['--ref', first, '--ref-end', last], canvas: '544x960', first: '1088x1920', last: '1088x1920' },
    { model: 'minimax-h3-fasth3-ia2v-turbo-2stage', res: '1080', args: ['--ref', first, '--ref-audio', audio], canvas: '544x960', first: '1088x1920' },
    { model: 'minimax-h3-fasth3-flfa2v-turbo-2stage', res: '1080', args: ['--ref', first, '--ref-end', last, '--ref-audio', audio], canvas: '544x960', first: '1088x1920', last: '1088x1920' },
    { model: 'minimax-h3-fasth3-i2v-turbo', res: '768', args: ['--ref', first], canvas: '768x1344', first: '768x1344' }
  ];
  await Promise.all(cases.map(async ({ model, res, args, canvas, first: firstSize = null, last: lastSize = null }) => {
    const label = `${model} ${res} ${args.join(' ')}`;
    const run = await runCliAsync(['--video', '-m', model, '--target-resolution', res, '--frames', '124', ...args, 'The clerk speaks.']);
    assert.equal(run.exitCode, 0, `${label}\n${run.stderr}`);
    const project = run.state.lastVideoProject;
    const sent = { referenceImage: toBuffer(project.referenceImage), referenceImageEnd: toBuffer(project.referenceImageEnd) };
    assert.equal(`${project.width}x${project.height}`, canvas, label);
    assert.equal(await size(sent.referenceImage), firstSize, label);
    if (sent.referenceImage) assert.equal(await size(sent.referenceImageEnd), lastSize, label);

    const uploaded = await new SogniClientWrapper({ apiKey: 'test-api-key', autoConnect: false })
      .prepareProjectConfig({ ...project, ...sent, type: 'video' });
    assert.equal(`${uploaded.width}x${uploaded.height}`, canvas, label);
    assert.equal(await size(uploaded.referenceImage), firstSize, label);
    assert.equal(await size(uploaded.referenceImageEnd), lastSize, label);
  }));
});

test('360 video frames are sized for the video model, not the picture model', async () => {
  const require = createRequire(import.meta.url);
  const sharp = require('sharp');
  // No box on the /32 grid fits this shape, so the frames are pre-resized.
  const angle = await sharp({ create: { width: 1400, height: 1840, channels: 3, background: { r: 200, g: 60, b: 40 } } }).png().toBuffer();
  const longEdge = {};
  await withMediaResult(angle, async url => {
    await Promise.all(['minimax-h3-fastvideo-int8_i2v_turbo', 'minimax-h3-fastvideo-int8_i2v_turbo_2stage'].map(async model => {
      const dir = mkdtempSync(join(tmpdir(), 'sogni-agent-360-frames-'));
      const run = await runCliAsync(['--angles-360', '--angles-360-video', join(dir, 'orbit.mp4'), '--video-model', model,
        '-c', SCREENSHOT_FIXTURE, '-o', join(dir, 'angle.png'), 'studio portrait'], {
        SOGNI_AGENT_TEST_RESULT_URL: url,
        SOGNI_AGENT_TEST_VIDEO_PROJECT_ERROR: 'stop after the first clip request'
      });
      assert.match(run.stderr, /stop after the first clip request/);
      const { referenceImage, referenceImageEnd } = run.state.lastVideoProject;
      const sizes = await Promise.all([referenceImage, referenceImageEnd].map(async frame => {
        const { width, height } = await sharp(Buffer.from(frame.data)).metadata();
        return `${width}x${height}`;
      }));
      assert.equal(sizes[0], sizes[1], model);
      longEdge[model] = Number(sizes[0].split('x')[1]);
    }));
  });
  assert.equal(longEdge['minimax-h3-fastvideo-int8_i2v_turbo_2stage'], 2 * longEdge['minimax-h3-fastvideo-int8_i2v_turbo'], JSON.stringify(longEdge));
});

test('MiniMax H3 FastH3 Two-Stage selectors and socket ids keep the FastH3 request shape', () => {
  const cases = [
    { model: 'minimax-h3-fasth3-t2v-turbo-2stage', expected: 'minimax-h3-fastvideo-int8_t2v_turbo_2stage', args: [] },
    { model: 'minimax-h3-fasth3-i2v-turbo-2stage', expected: 'minimax-h3-fastvideo-int8_i2v_turbo_2stage', args: ['--ref', SCREENSHOT_FIXTURE] },
    {
      model: 'minimax-h3-fasth3-flf2v-turbo-2stage',
      expected: 'minimax-h3-fastvideo-int8_flf2v_turbo_2stage',
      args: ['--ref', SCREENSHOT_FIXTURE, '--ref-end', SCREENSHOT_FIXTURE]
    },
    { model: 'minimax-h3-fastvideo-int8_t2v_turbo_2stage', expected: 'minimax-h3-fastvideo-int8_t2v_turbo_2stage', args: [] },
    { model: 'minimax-h3-fastvideo-int8_i2v_turbo_2stage', expected: 'minimax-h3-fastvideo-int8_i2v_turbo_2stage', args: ['--ref', SCREENSHOT_FIXTURE] },
    {
      model: 'minimax-h3-fastvideo-int8_flf2v_turbo_2stage',
      expected: 'minimax-h3-fastvideo-int8_flf2v_turbo_2stage',
      args: ['--ref', SCREENSHOT_FIXTURE, '--ref-end', SCREENSHOT_FIXTURE]
    }
  ];

  for (const { model, expected, args } of cases) {
    const { exitCode, state, stderr } = runCli([
      '--video', '-m', model, '--duration', '5', ...args,
      'A detailed continuous shot with synchronized native audio.'
    ]);
    assert.equal(exitCode, 0, `${model}: ${stderr}`);
    const project = state.lastVideoProject;
    assert.equal(project.modelId, expected, model);
    assert.equal(project.frames, 124, model);
    assert.equal(project.fps, 24, model);
    assert.equal(project.steps, undefined, model);
    assert.equal(project.guidance, undefined, model);
    assert.equal('outputScale' in project, false, model);
    assert.ok(
      stderr.includes(`delivered at ${project.width * 2}x${project.height * 2} (twice the ${project.width}x${project.height} canvas)`),
      `${model}: ${stderr}`
    );
  }

  const euler = runCli(['--video', '-m', 'minimax-h3-fasth3-t2v-turbo-2stage', '--sampler', 'euler', 'A record store conversation.']);
  assert.equal(euler.exitCode, 0, euler.stderr);
  assert.equal(euler.state.lastVideoProject.sampler, 'euler');
  expectCliError(
    ['--video', '-m', 'minimax-h3-fasth3-turbo-2stage', '--sampler', 'er_sde', 'A record store conversation.'],
    'MiniMax H3 FastH3 Turbo --sampler must be euler'
  );

  // Plain FastH3 stays single-stage and says nothing about delivery.
  const plain = runCli(['--video', '-m', 'minimax-h3-fasth3-turbo', 'A quiet harbour at dawn with gull calls.']);
  assert.equal(plain.exitCode, 0, plain.stderr);
  assert.equal(plain.state.lastVideoProject.modelId, 'minimax-h3-fastvideo-int8_t2v_turbo');
  assert.equal('outputScale' in plain.state.lastVideoProject, false);
  assert.doesNotMatch(plain.stderr, /Two-Stage/);
});

test('MiniMax H3 --target-resolution 720 sends the canonical two-stage id with the 384 px canvas', () => {
  // The `_2stage_720p` ids were retired on 2026-09-14: every canvas class uses
  // the same `_2stage` id.
  const p720 = runCli([
    '--video', '-m', 'minimax-h3-fasth3-turbo-2stage', '--target-resolution', '720',
    'A quiet harbour at dawn with gull calls.'
  ]);
  assert.equal(p720.exitCode, 0, p720.stderr);
  assert.equal(p720.state.lastVideoProject.modelId, 'minimax-h3-fastvideo-int8_t2v_turbo_2stage');
  assert.equal(Math.min(p720.state.lastVideoProject.width, p720.state.lastVideoProject.height), 384);
});

test('MiniMax H3 FastH3 Two-Stage quotes its own model id and reports the delivered size', () => {
  const { exitCode, state, stdout, stderr } = runCli([
    '--video', '-m', 'minimax-h3-fasth3-turbo-2stage', '--duration', '8', '--estimate-video-cost', '--json',
    'A record store conversation with vinyl crackle.'
  ]);
  assert.equal(exitCode, 0, stderr);
  assert.equal(state.lastEstimateVideoCost.modelId, 'minimax-h3-fastvideo-int8_t2v_turbo_2stage');
  assert.equal(state.lastEstimateVideoCost.width, 1344);
  assert.equal(state.lastEstimateVideoCost.height, 768);
  assert.equal('outputScale' in state.lastEstimateVideoCost, false);
  const report = JSON.parse(stdout.trim().split('\n').pop());
  assert.equal(report.type, 'video-cost');
  assert.equal(report.model, 'minimax-h3-fastvideo-int8_t2v_turbo_2stage');
  assert.equal(report.deliveredWidth, 2688);
  assert.equal(report.deliveredHeight, 1536);
  assert.equal('outputScale' in report, false);

  const plain = runCli([
    '--video', '-m', 'minimax-h3-fasth3-turbo', '--duration', '8', '--estimate-video-cost', '--json',
    'A record store conversation with vinyl crackle.'
  ]);
  assert.equal(plain.exitCode, 0, plain.stderr);
  const plainReport = JSON.parse(plain.stdout.trim().split('\n').pop());
  assert.equal('deliveredWidth' in plainReport, false);
  assert.equal('outputScale' in plain.state.lastEstimateVideoCost, false);

  const render = runCli([
    '--json', '--video', '-m', 'minimax-h3-fasth3-turbo-2stage', 'A quiet harbour at dawn with gull calls.'
  ]);
  assert.equal(render.exitCode, 0, render.stderr);
  const output = JSON.parse(render.stdout.trim().split('\n').pop());
  assert.equal(output.model, 'minimax-h3-fastvideo-int8_t2v_turbo_2stage');
  assert.equal(output.width, 1344);
  assert.equal(output.deliveredWidth, 2688);
  assert.equal(output.deliveredHeight, 1536);
  assert.equal('outputScale' in output, false);
});

test('--target-resolution picks the FastH3 Two-Stage delivered class and its half-size canvas', () => {
  for (const [value, canvas, delivered] of [
    ['720', [672, 384], [1344, 768]],
    ['720p', [672, 384], [1344, 768]],
    ['1080', [960, 544], [1920, 1088]],
    ['1080p', [960, 544], [1920, 1088]],
    ['1440', [1344, 768], [2688, 1536]],
    ['1536', [1344, 768], [2688, 1536]],
    ['2K', [1344, 768], [2688, 1536]],
    ['2k', [1344, 768], [2688, 1536]]
  ]) {
    const render = runCli([
      '--json', '--video', '-m', 'minimax-h3-fasth3-turbo-2stage', '--target-resolution', value,
      'A record store conversation with vinyl crackle.'
    ]);
    assert.equal(render.exitCode, 0, `${value}: ${render.stderr}`);
    const project = render.state.lastVideoProject;
    assert.equal(project.modelId, 'minimax-h3-fastvideo-int8_t2v_turbo_2stage', value);
    assert.deepEqual([project.width, project.height], canvas, value);
    assert.equal('outputScale' in project, false, value);
    const output = JSON.parse(render.stdout.trim().split('\n').pop());
    assert.deepEqual([output.width, output.height], canvas, value);
    assert.deepEqual([output.deliveredWidth, output.deliveredHeight], delivered, value);
    assert.match(
      render.stderr,
      new RegExp(`delivered at ${delivered[0]}x${delivered[1]} \\(twice the ${canvas[0]}x${canvas[1]} canvas\\)`),
      value
    );
  }

  const estimate = runCli([
    '--json', '--video', '-m', 'minimax-h3-fasth3-t2v-turbo-2stage', '--target-resolution', '1080',
    '--duration', '8', '--estimate-video-cost', 'A record store conversation with vinyl crackle.'
  ]);
  assert.equal(estimate.exitCode, 0, estimate.stderr);
  assert.equal(estimate.state.lastEstimateVideoCost.modelId, 'minimax-h3-fastvideo-int8_t2v_turbo_2stage');
  assert.equal(estimate.state.lastEstimateVideoCost.width, 960);
  assert.equal(estimate.state.lastEstimateVideoCost.height, 544);
  const report = JSON.parse(estimate.stdout.trim().split('\n').pop());
  assert.equal(report.deliveredWidth, 1920);
  assert.equal(report.deliveredHeight, 1088);

  // An explicit canvas is used as given and still delivered at twice it.
  const explicit = runCli([
    '--json', '--video', '-m', 'minimax-h3-fasth3-turbo-2stage', '-w', '544', '-h', '960',
    'A record store conversation with vinyl crackle.'
  ]);
  assert.equal(explicit.exitCode, 0, explicit.stderr);
  assert.deepEqual([explicit.state.lastVideoProject.width, explicit.state.lastVideoProject.height], [544, 960]);
  const explicitOutput = JSON.parse(explicit.stdout.trim().split('\n').pop());
  assert.deepEqual([explicitOutput.deliveredWidth, explicitOutput.deliveredHeight], [1088, 1920]);
});

test('FastH3 Two-Stage keeps a frame reference on the requested delivered class', () => {
  // docs/screenshot.jpg is 2314x1200: the canvas follows its aspect at the class short edge.
  const i2v = runCli([
    '--video', '-m', 'minimax-h3-fasth3-turbo-2stage', '--target-resolution', '1080', '--ref', SCREENSHOT_FIXTURE,
    'The clerk lifts a record sleeve and speaks.'
  ]);
  assert.equal(i2v.exitCode, 0, i2v.stderr);
  assert.equal(i2v.state.lastVideoProject.modelId, 'minimax-h3-fastvideo-int8_i2v_turbo_2stage');
  assert.deepEqual([i2v.state.lastVideoProject.width, i2v.state.lastVideoProject.height], [1056, 544]);
  assert.match(i2v.stderr, /delivered at 2112x1088 \(twice the 1056x544 canvas\)/);

  const l2v = runCli([
    '--video', '-m', 'minimax-h3-fasth3-turbo-2stage', '--target-resolution', '720', '--ref-end', SCREENSHOT_FIXTURE,
    'The clerk walks to the counter.'
  ]);
  assert.equal(l2v.exitCode, 0, l2v.stderr);
  assert.deepEqual([l2v.state.lastVideoProject.width, l2v.state.lastVideoProject.height], [736, 384]);
  assert.match(l2v.stderr, /delivered at 1472x768 \(twice the 736x384 canvas\)/);
});

test('FastH3 Two-Stage refuses a delivered class it cannot render, and 2K on other models', () => {
  for (const value of ['768', '480', '2160']) {
    const { exitCode, state, stderr } = runCli([
      '--video', '-m', 'minimax-h3-fasth3-turbo-2stage', '--target-resolution', value, 'A prompt.'
    ]);
    assert.equal(exitCode, 1, value);
    assert.match(stderr, /targetResolution must be 720, 1080, or 1440/, value);
    assert.match(stderr, /--target-resolution is the delivered size: 720, 1080, or 2K \(1440\)/, value);
    assert.equal(state?.lastVideoProject ?? null, null, value);
    assert.equal(state?.lastEstimateVideoCost ?? null, null, value);
  }
  for (const model of ['minimax-h3-fasth3-turbo', 'ltx25']) {
    const { exitCode, state, stderr } = runCli(['--video', '-m', model, '--target-resolution', '2K', 'A prompt.']);
    assert.equal(exitCode, 1, model);
    assert.match(stderr, /--target-resolution 2K is the MiniMax H3 Two-Stage delivered size/, model);
    assert.equal(state?.lastVideoProject ?? null, null, model);
  }
  // Ordinary 768p FastH3 stays on its base id.
  const base = runCli(['--video', '-m', 'minimax-h3-fasth3-turbo', '--target-resolution', '768', 'A prompt.']);
  assert.equal(base.exitCode, 0, base.stderr);
  assert.equal(base.state.lastVideoProject.modelId, 'minimax-h3-fastvideo-int8_t2v_turbo');
  assert.deepEqual([base.state.lastVideoProject.width, base.state.lastVideoProject.height], [1344, 768]);
});

const MINIMAX_H3_TWO_STAGE_HOLD = 'MiniMax H3 Latent Upscaler (Community) will be available soon.';

test('FastH3 Two-Stage relays the socket hold notice word for word', () => {
  const created = runCli(
    ['--video', '-m', 'minimax-h3-fasth3-turbo-2stage', 'A record store conversation with vinyl crackle.'],
    { SOGNI_AGENT_TEST_VIDEO_PROJECT_ERROR: MINIMAX_H3_TWO_STAGE_HOLD }
  );
  assert.equal(created.exitCode, 1);
  assert.match(created.stderr, /^Error: MiniMax H3 Latent Upscaler \(Community\) will be available soon\.$/m);
  assert.doesNotMatch(created.stderr, /Hint:/);

  const admission = runCli(
    ['--json', '--video', '-m', 'minimax-h3-fasth3-turbo-2stage', '--target-resolution', '1080', 'A record store conversation.'],
    {
      SOGNI_AGENT_TEST_FAILURE_EVENT_JSON: JSON.stringify({
        event: 'PROJECT_FAILED',
        payload: { projectId: 'proj-1', code: 4053, message: MINIMAX_H3_TWO_STAGE_HOLD }
      })
    }
  );
  assert.equal(admission.exitCode, 1);
  const admissionOutput = JSON.parse(admission.stdout.trim().split('\n').pop());
  assert.equal(admissionOutput.success, false);
  assert.equal(admissionOutput.error, MINIMAX_H3_TWO_STAGE_HOLD);
  assert.equal(admissionOutput.errorCode, 4053);
  assert.equal(admissionOutput.retryable, false);

  const quote = runCli(
    ['--json', '--video', '-m', 'minimax-h3-fasth3-turbo-2stage', '--estimate-video-cost', 'A record store conversation.'],
    { SOGNI_AGENT_TEST_VIDEO_COST_ERROR: MINIMAX_H3_TWO_STAGE_HOLD }
  );
  assert.equal(quote.exitCode, 1);
  assert.equal(JSON.parse(quote.stdout.trim().split('\n').pop()).error, MINIMAX_H3_TWO_STAGE_HOLD);
});

test('retired --2k and --output-scale fail hard and point at the FastH3 Two-Stage model', () => {
  for (const args of [
    ['--video', '-m', 'minimax-h3-fasth3-turbo', '--2k', 'A prompt.'],
    ['--video', '-m', 'minimax-h3-fasth3-turbo', '--output-scale', '2', 'A prompt.'],
    ['--video', '-m', 'minimax-h3', '--output-scale', '1', 'A prompt.'],
    ['--video', '-m', 'ltx25', '--2k', 'A prompt for another model.'],
    ['--2k', 'A still image prompt.']
  ]) {
    const { exitCode, state, stderr } = runCli(args);
    assert.equal(exitCode, 1, JSON.stringify(args));
    assert.match(stderr, /--(?:2k|output-scale) is no longer supported/, JSON.stringify(args));
    assert.match(stderr, /-m minimax-h3-fasth3-turbo-2stage/, JSON.stringify(args));
    assert.match(stderr, /--target-resolution 1080 or 720/, JSON.stringify(args));
    assert.equal(state?.lastVideoProject ?? null, null, JSON.stringify(args));
    assert.equal(state?.lastImageProject ?? null, null, JSON.stringify(args));
    assert.equal(state?.lastEstimateVideoCost ?? null, null, JSON.stringify(args));
  }
});

test('MiniMax H3 Ref2VA Two-Stage selectors send the R2V request on the 2stage ids', () => {
  const cases = [
    { model: 'minimax-h3-r2v-2stage', expected: 'minimax-h3-ref2va-fp8_r2v_2stage' },
    { model: 'minimax-h3-r2v-balanced-2stage', expected: 'minimax-h3-ref2va-fp8_r2v_balanced_2stage' },
    { model: 'minimax-h3-ref2va-fp8_r2v_2stage', expected: 'minimax-h3-ref2va-fp8_r2v_2stage' },
    { model: 'minimax-h3-ref2va-fp8_r2v_balanced_2stage', expected: 'minimax-h3-ref2va-fp8_r2v_balanced_2stage' }
  ];
  for (const { model, expected } of cases) {
    const { exitCode, state, stderr } = runCli([
      '--video', '-m', model, '--duration', '5', '--ref', SCREENSHOT_FIXTURE, '-c', SCREENSHOT_FIXTURE,
      '<Picture 1> controls identity. <Picture 2> controls wardrobe.'
    ]);
    assert.equal(exitCode, 0, `${model}: ${stderr}`);
    const project = state.lastVideoProject;
    assert.equal(project.modelId, expected, model);
    assert.ok(project.referenceImage, model);
    assert.equal(project.contextImages.length, 1, model);
    assert.equal(project.width, 1344, model);
    assert.equal(project.height, 768, model);
    assert.equal(project.frames, 124, model);
    assert.equal(project.fps, 24, model);
    assert.equal(project.steps, undefined, model);
    assert.equal(project.guidance, undefined, model);
    assert.equal('outputScale' in project, false, model);
    assert.match(stderr, /Generating video \(r2v\)/, model);
    assert.match(stderr, /MiniMax H3 Ref2VA Two-Stage: delivered at 2688x1536 \(twice the 1344x768 canvas\)/, model);
  }

  // The same request as the one-stage tier: only the id differs (the prompt-hash
  // seed and per-run attribution vary with it).
  const oneStage = runCli(['--video', '-m', 'minimax-h3-r2v', '-c', SCREENSHOT_FIXTURE, 'Use <Picture 1>.']);
  const twoStage = runCli(['--video', '-m', 'minimax-h3-r2v-2stage', '-c', SCREENSHOT_FIXTURE, 'Use <Picture 1>.']);
  assert.equal(oneStage.exitCode, 0, oneStage.stderr);
  assert.equal(twoStage.exitCode, 0, twoStage.stderr);
  const { modelId: oneStageId, attribution: _a, seed: _c, ...oneStageRest } = oneStage.state.lastVideoProject;
  const { modelId: twoStageId, attribution: _b, seed: _d, ...twoStageRest } = twoStage.state.lastVideoProject;
  assert.equal(oneStageId, 'minimax-h3-ref2va-fp8_r2v');
  assert.equal(twoStageId, 'minimax-h3-ref2va-fp8_r2v_2stage');
  assert.deepEqual(twoStageRest, oneStageRest);
  assert.doesNotMatch(oneStage.stderr, /Two-Stage/);

  // Never Turbo: no sampler override; never a frame workflow.
  expectCliError(
    ['--video', '-m', 'minimax-h3-r2v-balanced-2stage', '--sampler', 'euler', '-c', SCREENSHOT_FIXTURE, 'Use <Picture 1>.'],
    '--sampler is supported for video only with MiniMax H3 Turbo.'
  );
  expectCliError(
    ['--video', '-m', 'minimax-h3-r2v-2stage', '--workflow', 'i2v', '--ref', SCREENSHOT_FIXTURE, 'The clerk speaks.'],
    'Workflow "i2v" does not match model'
  );
  expectCliError(
    ['--video', '-m', 'minimax-h3-r2v-2stage', '--ref-audio', 'voice.m4a', 'Use <Audio 1> for the voice.'],
    'needs at least one visual reference'
  );
  // The FastH3 family also routes reference workflows to Omni Two-Stage.
  const fastH3 = runCli([
    '--video', '-m', 'minimax-h3-fasth3-turbo-2stage', '--workflow', 'r2v', '-c', SCREENSHOT_FIXTURE, 'Use <Picture 1>.'
  ]);
  assert.equal(fastH3.exitCode, 0, fastH3.stderr);
  assert.equal(fastH3.state.lastVideoProject.modelId, 'minimax-h3-fastvideo-omni-int8_r2v_turbo_2stage');
});

test('MiniMax H3 family defaults R2V to Omni while explicit tiers stay pinned', () => {
  for (const [model, expected] of [
    ['minimax-h3', 'minimax-h3-fastvideo-omni-int8_r2v_turbo'],
    ['minimax-h3-r2v', 'minimax-h3-ref2va-fp8_r2v'],
    ['minimax-h3-balanced', 'minimax-h3-ref2va-fp8_r2v_balanced'],
    ['minimax-h3-turbo', 'minimax-h3-ref2va-fp8_r2v_turbo'],
  ]) {
    const { exitCode, state, stderr } = runCli([
      '--video', '-m', model, '--workflow', 'r2v', '-c', SCREENSHOT_FIXTURE,
      'Use <Picture 1> for identity.'
    ]);
    assert.equal(exitCode, 0, stderr);
    assert.equal(state.lastVideoProject.modelId, expected, model);
  }
});

test('MiniMax H3 FastH3 Reference selectors send the R2V request on the FastH3 Omni ids', () => {
  const cases = [
    { model: 'minimax-h3-fasth3-r2v-turbo', expected: 'minimax-h3-fastvideo-omni-int8_r2v_turbo', twoStage: false },
    { model: 'minimax-h3-fastvideo-omni-int8_r2v_turbo', expected: 'minimax-h3-fastvideo-omni-int8_r2v_turbo', twoStage: false },
    {
      model: 'minimax-h3-fasth3-r2v-turbo-2stage',
      expected: 'minimax-h3-fastvideo-omni-int8_r2v_turbo_2stage',
      twoStage: true
    },
    {
      model: 'minimax-h3-fastvideo-omni-int8_r2v_turbo_2stage',
      expected: 'minimax-h3-fastvideo-omni-int8_r2v_turbo_2stage',
      twoStage: true
    }
  ];
  for (const { model, expected, twoStage } of cases) {
    const { exitCode, state, stderr } = runCli([
      '--video', '-m', model, '--duration', '5', '--ref', SCREENSHOT_FIXTURE, '-c', SCREENSHOT_FIXTURE,
      '<Picture 1> controls identity. <Picture 2> controls wardrobe.'
    ]);
    assert.equal(exitCode, 0, `${model}: ${stderr}`);
    const project = state.lastVideoProject;
    assert.equal(project.modelId, expected, model);
    assert.ok(project.referenceImage, model);
    assert.equal(project.contextImages.length, 1, model);
    assert.deepEqual([project.width, project.height], [1344, 768], model);
    assert.equal(project.frames, 124, model);
    assert.equal(project.fps, 24, model);
    // The CLI sends no sampling settings: the tier's own recipe applies.
    assert.equal(project.steps, undefined, model);
    assert.equal(project.guidance, undefined, model);
    assert.equal(project.sampler, undefined, model);
    assert.match(stderr, /Generating video \(r2v\)/, model);
    if (twoStage) {
      assert.match(
        stderr,
        /MiniMax H3 FastH3 Reference Two-Stage: delivered at 2688x1536 \(twice the 1344x768 canvas\)/,
        model
      );
    } else {
      assert.doesNotMatch(stderr, /Two-Stage/, model);
    }
  }

  // Two-Stage reads --target-resolution like the Ref2VA Two-Stage selectors.
  const hd = runCli([
    '--video', '-m', 'minimax-h3-fasth3-r2v-turbo-2stage', '--target-resolution', '1080',
    '-c', SCREENSHOT_FIXTURE, 'Use <Picture 1>.'
  ]);
  assert.equal(hd.exitCode, 0, hd.stderr);
  assert.deepEqual([hd.state.lastVideoProject.width, hd.state.lastVideoProject.height], [960, 544]);
  assert.match(hd.stderr, /delivered at 1920x1088 \(twice the 960x544 canvas\)/);

  // Not a Turbo id despite the suffix: no sampler override, never a frame workflow.
  expectCliError(
    ['--video', '-m', 'minimax-h3-fasth3-r2v-turbo', '--sampler', 'euler', '-c', SCREENSHOT_FIXTURE, 'Use <Picture 1>.'],
    '--sampler is supported for video only with MiniMax H3 Turbo.'
  );
  expectCliError(
    ['--video', '-m', 'minimax-h3-fasth3-r2v-turbo', '--workflow', 'i2v', '--ref', SCREENSHOT_FIXTURE, 'The clerk speaks.'],
    'Workflow "i2v" does not match model'
  );
  expectCliError(
    ['--video', '-m', 'minimax-h3-fasth3-r2v-turbo', '--ref-audio', 'voice.m4a', 'Use <Audio 1> for the voice.'],
    'needs at least one visual reference'
  );
});

test('MiniMax H3 Ref2VA Two-Stage accepts reference videos and audio like its one-stage tier', () => {
  const tempDir = mkdtempSync(join(tmpdir(), 'sogni-agent-h3-r2v-2stage-'));
  const video = join(tempDir, 'motion.mp4');
  const audio = join(tempDir, 'voice.m4a');
  const fakeFfprobe = join(tempDir, 'fake-ffprobe.mjs');
  writeFileSync(video, Buffer.from('reference video'));
  writeFileSync(audio, Buffer.from('reference audio'));
  writeFileSync(fakeFfprobe, `#!/usr/bin/env node
console.log(JSON.stringify({ streams: [{ avg_frame_rate: '24/1', r_frame_rate: '24/1' }], format: { format_name: 'mov,mp4,m4a,3gp,3g2,mj2', duration: '8' } }));
`);
  chmodSync(fakeFfprobe, 0o755);

  const { exitCode, state, stderr } = runCli(
    [
      '--video', '-m', 'minimax-h3-r2v-balanced-2stage', '--target-resolution', '1080',
      '--ref-video', video, '--ref-audio', audio, '--duration', '10',
      '<Video 1> controls motion. <Audio 1> controls voice.'
    ],
    { FFPROBE_PATH: fakeFfprobe },
  );
  assert.equal(exitCode, 0, stderr);
  const project = state.lastVideoProject;
  assert.equal(project.modelId, 'minimax-h3-ref2va-fp8_r2v_balanced_2stage');
  assert.equal(project.referenceImage, undefined);
  assert.ok(project.referenceVideo);
  assert.deepEqual(project.referenceVideoDurations, [8]);
  assert.ok(project.referenceAudio);
  assert.equal(project.frames, 243);
  assert.deepEqual([project.width, project.height], [960, 544]);
  assert.match(stderr, /delivered at 1920x1088 \(twice the 960x544 canvas\)/);
});

test('--target-resolution picks the Ref2VA Two-Stage delivered class, and estimates quote the 2stage id', () => {
  for (const [value, canvas, delivered] of [
    ['720', [672, 384], [1344, 768]],
    ['1080p', [960, 544], [1920, 1088]],
    ['2K', [1344, 768], [2688, 1536]],
    ['1440', [1344, 768], [2688, 1536]]
  ]) {
    const render = runCli([
      '--json', '--video', '-m', 'minimax-h3-r2v-2stage', '--target-resolution', value,
      '-c', SCREENSHOT_FIXTURE, 'Use <Picture 1>.'
    ]);
    assert.equal(render.exitCode, 0, `${value}: ${render.stderr}`);
    const project = render.state.lastVideoProject;
    assert.equal(project.modelId, 'minimax-h3-ref2va-fp8_r2v_2stage', value);
    assert.deepEqual([project.width, project.height], canvas, value);
    const output = JSON.parse(render.stdout.trim().split('\n').pop());
    assert.equal(output.workflow, 'r2v', value);
    assert.deepEqual([output.width, output.height], canvas, value);
    assert.deepEqual([output.deliveredWidth, output.deliveredHeight], delivered, value);
  }

  const estimate = runCli([
    '--json', '--video', '-m', 'minimax-h3-r2v-2stage', '--target-resolution', '1080', '--duration', '8',
    '--estimate-video-cost', '--ref', SCREENSHOT_FIXTURE, '-c', SCREENSHOT_FIXTURE, 'Use <Picture 1>.'
  ]);
  assert.equal(estimate.exitCode, 0, estimate.stderr);
  const params = estimate.state.lastEstimateVideoCost;
  assert.equal(params.modelId, 'minimax-h3-ref2va-fp8_r2v_2stage');
  assert.deepEqual([params.width, params.height], [960, 544]);
  assert.equal(params.steps, 20);
  assert.equal(params.referenceImageCount, 2);
  const report = JSON.parse(estimate.stdout.trim().split('\n').pop());
  assert.equal(report.model, 'minimax-h3-ref2va-fp8_r2v_2stage');
  assert.deepEqual([report.deliveredWidth, report.deliveredHeight], [1920, 1088]);

  // Balanced quotes its own 8 steps from the live catalog card for its id.
  const balanced = runCli([
    '--json', '--video', '-m', 'minimax-h3-r2v-balanced-2stage', '--estimate-video-cost',
    '-c', SCREENSHOT_FIXTURE, 'Use <Picture 1>.'
  ], {
    SOGNI_AGENT_TEST_MODEL_TIERS_JSON: JSON.stringify({
      data: {
        model: {
          id: 'minimax-h3-ref2va-fp8_r2v_balanced_2stage',
          parameters: {
            steps: { min: 8, max: 8, default: 8 },
            width: { min: 384, max: 1344, step: 32, default: 1344 },
            height: { min: 384, max: 1344, step: 32, default: 768 },
            defaultSize: '1344x768'
          }
        }
      }
    })
  });
  assert.equal(balanced.exitCode, 0, balanced.stderr);
  const balancedParams = balanced.state.lastEstimateVideoCost;
  assert.equal(balancedParams.modelId, 'minimax-h3-ref2va-fp8_r2v_balanced_2stage');
  assert.deepEqual([balancedParams.width, balancedParams.height], [1344, 768]);
  assert.equal(balancedParams.steps, 8);
  const balancedReport = JSON.parse(balanced.stdout.trim().split('\n').pop());
  assert.deepEqual([balancedReport.deliveredWidth, balancedReport.deliveredHeight], [2688, 1536]);

  // FastH3 Reference Two-Stage quotes its live card's steps although its id
  // ends in _turbo, on the canvas of the requested delivered class.
  const fastH3Reference = runCli([
    '--json', '--video', '-m', 'minimax-h3-fasth3-r2v-turbo-2stage', '--target-resolution', '720',
    '--estimate-video-cost', '-c', SCREENSHOT_FIXTURE, 'Use <Picture 1>.'
  ], {
    SOGNI_AGENT_TEST_MODEL_TIERS_JSON: JSON.stringify({
      data: {
        model: {
          id: 'minimax-h3-fastvideo-omni-int8_r2v_turbo_2stage',
          parameters: {
            steps: { min: 8, max: 8, default: 8 },
            width: { min: 384, max: 1344, step: 32, default: 1344 },
            height: { min: 384, max: 1344, step: 32, default: 768 },
            defaultSize: '1344x768'
          }
        }
      }
    })
  });
  assert.equal(fastH3Reference.exitCode, 0, fastH3Reference.stderr);
  const fastH3ReferenceParams = fastH3Reference.state.lastEstimateVideoCost;
  assert.equal(fastH3ReferenceParams.modelId, 'minimax-h3-fastvideo-omni-int8_r2v_turbo_2stage');
  assert.deepEqual([fastH3ReferenceParams.width, fastH3ReferenceParams.height], [672, 384]);
  assert.equal(fastH3ReferenceParams.steps, 8);
  const fastH3ReferenceReport = JSON.parse(fastH3Reference.stdout.trim().split('\n').pop());
  assert.deepEqual([fastH3ReferenceReport.deliveredWidth, fastH3ReferenceReport.deliveredHeight], [1344, 768]);
});

test('Ref2VA Two-Stage refuses a delivered class it cannot render, and one-stage R2V points 2K at it', () => {
  for (const value of ['768', '480']) {
    const { exitCode, state, stderr } = runCli([
      '--video', '-m', 'minimax-h3-r2v-balanced-2stage', '--target-resolution', value,
      '-c', SCREENSHOT_FIXTURE, 'Use <Picture 1>.'
    ]);
    assert.equal(exitCode, 1, value);
    assert.match(stderr, /targetResolution must be 720, 1080, or 1440/, value);
    assert.match(stderr, /--target-resolution is the delivered size: 720, 1080, or 2K \(1440\)/, value);
    assert.equal(state?.lastVideoProject ?? null, null, value);
  }
  for (const model of ['minimax-h3-r2v', 'minimax-h3-r2v-balanced']) {
    const { exitCode, state, stderr } = runCli([
      '--video', '-m', model, '--target-resolution', '2K', '-c', SCREENSHOT_FIXTURE, 'Use <Picture 1>.'
    ]);
    assert.equal(exitCode, 1, model);
    assert.match(stderr, /--target-resolution 2K is the MiniMax H3 Two-Stage delivered size/, model);
    assert.match(
      stderr,
      /-m minimax-h3-fasth3-r2v-turbo-2stage for 2K MiniMax H3 reference-to-video/,
      model
    );
    assert.equal(state?.lastVideoProject ?? null, null, model);
  }
});

function h3AudioFixture() {
  const path = join(mkdtempSync(join(tmpdir(), 'sogni-h3-audio-guide-')), 'song.m4a');
  writeFileSync(path, Buffer.from('driving audio track'));
  return path;
}

test('MiniMax H3 FastH3 audio guide selectors send the uploaded audio on the audio ids', () => {
  const audio = h3AudioFixture();
  const firstFrame = ['--ref', SCREENSHOT_FIXTURE];
  const bothFrames = ['--ref', SCREENSHOT_FIXTURE, '--ref-end', SCREENSHOT_FIXTURE];
  const cases = [
    ['minimax-h3-fasth3-ia2v-turbo', 'minimax-h3-fastvideo-int8_ia2v_turbo', firstFrame],
    ['minimax-h3-fasth3-flfa2v-turbo', 'minimax-h3-fastvideo-int8_flfa2v_turbo', bothFrames],
    ['minimax-h3-fasth3-a2v-turbo', 'minimax-h3-fastvideo-int8_a2v_turbo', []],
    ['minimax-h3-fasth3-ia2v-turbo-2stage', 'minimax-h3-fastvideo-int8_ia2v_turbo_2stage', firstFrame],
    ['minimax-h3-fasth3-flfa2v-turbo-2stage', 'minimax-h3-fastvideo-int8_flfa2v_turbo_2stage', bothFrames],
    ['minimax-h3-fasth3-a2v-turbo-2stage', 'minimax-h3-fastvideo-int8_a2v_turbo_2stage', []],
    ['minimax-h3-fastvideo-int8_ia2v_turbo', 'minimax-h3-fastvideo-int8_ia2v_turbo', firstFrame],
    ['minimax-h3-fastvideo-int8_flfa2v_turbo_2stage', 'minimax-h3-fastvideo-int8_flfa2v_turbo_2stage', bothFrames]
  ];
  for (const [model, expected, frames] of cases) {
    const { exitCode, state, stderr } = runCli([
      '--video', '-m', model, ...frames, '--ref-audio', audio, '--audio-start', '2.5', '--duration', '8',
      'A singer performs the uploaded song on a small stage.'
    ]);
    assert.equal(exitCode, 0, `${model}: ${stderr}`);
    const project = state.lastVideoProject;
    assert.equal(project.modelId, expected, model);
    assert.equal(project.frames, 192, model);
    assert.equal(project.fps, 24, model);
    assert.equal(project.audioStart, 2.5, model);
    assert.equal('audioDuration' in project, false, model);
    assert.equal('generateAudio' in project, false, model);
    assert.equal(project.steps, undefined, model);
    assert.equal(project.guidance, undefined, model);
    assert.equal(project.loras, undefined, model);
    assert.ok(project.referenceAudio, model);
    assert.equal(Boolean(project.referenceImage), frames.length > 0, model);
    assert.equal(Boolean(project.referenceImageEnd), frames.length > 2, model);
    // Intelligence Client 4.1.0 sizes the audio-guide ids like every other H3
    // id, so the CLI no longer fits the frames itself or forces manual sizing.
    assert.notEqual(project.autoResizeVideoAssets, false, model);
    assert.equal(project.width % 32, 0, model);
    assert.equal(project.height % 32, 0, model);
    assert.ok(project.width * project.height <= 1_032_192, model);
    assert.equal(/Two-Stage: delivered at/.test(stderr), expected.endsWith('_2stage'), model);
  }
});

test('FastH3 family selectors pick the audio guide from --ref-audio and the frames supplied', () => {
  const audio = h3AudioFixture();
  for (const [family, suffix] of [['minimax-h3-fasth3-turbo', ''], ['minimax-h3-fasth3-turbo-2stage', '_2stage']]) {
    for (const [frames, mode] of [
      [[], 'a2v'],
      [['--ref', SCREENSHOT_FIXTURE], 'ia2v'],
      [['--ref', SCREENSHOT_FIXTURE, '--ref-end', SCREENSHOT_FIXTURE], 'flfa2v']
    ]) {
      const { exitCode, state, stderr } = runCli([
        '--video', '-m', family, ...frames, '--ref-audio', audio, 'A dancer moves to the uploaded beat.'
      ]);
      assert.equal(exitCode, 0, `${family} ${mode}: ${stderr}`);
      assert.equal(state.lastVideoProject.modelId, `minimax-h3-fastvideo-int8_${mode}_turbo${suffix}`);
      assert.equal(state.lastVideoProject.frames, 124);
    }
  }
  const explicit = runCli([
    '--video', '-m', 'minimax-h3-fasth3-turbo', '--workflow', 'a2v', '--ref-audio', audio, 'A visualizer.'
  ]);
  assert.equal(explicit.exitCode, 0, explicit.stderr);
  assert.equal(explicit.state.lastVideoProject.modelId, 'minimax-h3-fastvideo-int8_a2v_turbo');
});

test('FastH3 audio guide Two-Stage keeps the requested delivered class on its canvas', () => {
  const audio = h3AudioFixture();
  const i2v = runCli([
    '--video', '-m', 'minimax-h3-fasth3-ia2v-turbo-2stage', '--target-resolution', '720',
    '--ref', SCREENSHOT_FIXTURE, '--ref-audio', audio, 'A singer on a rooftop.'
  ]);
  assert.equal(i2v.exitCode, 0, i2v.stderr);
  assert.deepEqual([i2v.state.lastVideoProject.width, i2v.state.lastVideoProject.height], [736, 384]);
  assert.match(i2v.stderr, /delivered at 1472x768 \(twice the 736x384 canvas\)/);

  const a2v = runCli([
    '--json', '--video', '-m', 'minimax-h3-fasth3-a2v-turbo-2stage', '--target-resolution', '1080',
    '--ref-audio', audio, 'An abstract visualizer.'
  ]);
  assert.equal(a2v.exitCode, 0, a2v.stderr);
  assert.deepEqual([a2v.state.lastVideoProject.width, a2v.state.lastVideoProject.height], [960, 544]);
  const output = JSON.parse(a2v.stdout.trim().split('\n').pop());
  assert.deepEqual([output.deliveredWidth, output.deliveredHeight], [1920, 1088]);
});

// The Intelligence Client wrapper frames keyframes onto the canvas, so the CLI
// hands the SDK the image bytes it was given.
function isFixtureImage(serialized) {
  return serialized?.type === 'Buffer' && Buffer.from(serialized.data).equals(readFileSync(SCREENSHOT_FIXTURE));
}

test('--keyframe pins MiniMax H3 keyframes in time order at round(seconds x 24)', () => {
  const { exitCode, state, stderr, stdout } = runCli([
    '--json', '--video', '-m', 'minimax-h3-fasth3-flf2v-turbo',
    '--ref', SCREENSHOT_FIXTURE, '--ref-end', SCREENSHOT_FIXTURE,
    '--keyframe', `${SCREENSHOT_FIXTURE}@6`, '--keyframe', `${SCREENSHOT_FIXTURE}@2.5s`,
    '--duration', '8', 'A cyclist crosses the bridge.'
  ]);
  assert.equal(exitCode, 0, stderr);
  const project = state.lastVideoProject;
  assert.equal(project.modelId, 'minimax-h3-fastvideo-int8_flf2v_turbo');
  assert.equal(project.frames, 192);
  assert.deepEqual(project.keyframes.map(({ frameIndex }) => frameIndex), [60, 144]);
  assert.ok(project.keyframes.every(({ image }) => isFixtureImage(image)));
  assert.ok(project.referenceImage && project.referenceImageEnd, 'keyframes never replace the first/last frame');
  assert.match(stderr, /Keyframe at 00:02\.500 \(frame 60\)/);
  assert.match(stderr, /Keyframe at 00:06\.000 \(frame 144\)/);
  const output = JSON.parse(stdout.trim().split('\n').pop());
  assert.deepEqual(output.keyframes.map(({ seconds, frameIndex, clock }) => [seconds, frameIndex, clock]), [
    [2.5, 60, '00:02.500'],
    [6, 144, '00:06.000']
  ]);
});

test('--keyframe works on two-stage, Sound to Video and Reference to Video models', () => {
  const audio = h3AudioFixture();
  const cases = [
    ['minimax-h3-fasth3-i2v-turbo-2stage', ['--ref', SCREENSHOT_FIXTURE]],
    ['minimax-h3-fasth3-ia2v-turbo', ['--ref', SCREENSHOT_FIXTURE, '--ref-audio', audio]],
    ['minimax-h3-fasth3-a2v-turbo-2stage', ['--ref-audio', audio]],
    ['minimax-h3-r2v', ['-c', SCREENSHOT_FIXTURE]],
    ['minimax-h3-r2v-balanced-2stage', ['-c', SCREENSHOT_FIXTURE]]
  ];
  for (const [model, inputs] of cases) {
    const { exitCode, state, stderr } = runCli([
      '--video', '-m', model, ...inputs, '--keyframe', `${SCREENSHOT_FIXTURE}@4`, '--duration', '8',
      'A singer performs on a small stage.'
    ]);
    assert.equal(exitCode, 0, `${model}: ${stderr}`);
    const project = state.lastVideoProject;
    assert.deepEqual(project.keyframes.map(({ frameIndex }) => frameIndex), [96], model);
    assert.ok(isFixtureImage(project.keyframes[0].image), model);
    if (model.includes('r2v')) {
      // The -c reference only: a keyframe is never a reference image.
      assert.equal(project.contextImages.length, 1, `${model}: keyframes are not reference images`);
    }
  }
});

test('--keyframe quotes pass keyframeCount to the video estimate', () => {
  const withKeyframes = runCli([
    '--json', '--video', '-m', 'minimax-h3-fasth3-i2v-turbo', '--ref', SCREENSHOT_FIXTURE,
    '--keyframe', `${SCREENSHOT_FIXTURE}@2`, '--keyframe', `${SCREENSHOT_FIXTURE}@4`, '--keyframe', `${SCREENSHOT_FIXTURE}@6`,
    '--duration', '8', '--estimate-video-cost', 'A cyclist crosses the bridge.'
  ]);
  assert.equal(withKeyframes.exitCode, 0, withKeyframes.stderr);
  assert.equal(withKeyframes.state.lastEstimateVideoCost.keyframeCount, 3);
  assert.equal(JSON.parse(withKeyframes.stdout.trim()).keyframeCount, 3);

  const without = runCli([
    '--json', '--video', '-m', 'minimax-h3-fasth3-i2v-turbo', '--ref', SCREENSHOT_FIXTURE,
    '--duration', '8', '--estimate-video-cost', 'A cyclist crosses the bridge.'
  ]);
  assert.equal(without.exitCode, 0, without.stderr);
  assert.equal('keyframeCount' in without.state.lastEstimateVideoCost, false);
  assert.equal('keyframeCount' in JSON.parse(without.stdout.trim()), false);
});

test('--forecast-cache reaches the quote and the render, and is absent unless asked for', () => {
  const args = ['--json', '--video', '-m', 'minimax-h3-t2v', '--duration', '8'];
  const quoted = runCli([...args, '--forecast-cache', 'standard', '--estimate-video-cost', 'A cyclist crosses the bridge.']);
  assert.equal(quoted.exitCode, 0, quoted.stderr);
  assert.equal(quoted.state.lastEstimateVideoCost.forecastCache, 'standard');
  assert.equal(JSON.parse(quoted.stdout.trim()).forecastCache, 'standard');

  const rendered = runCli([...args, '--forecast-cache', 'conservative', 'A cyclist crosses the bridge.']);
  assert.equal(rendered.exitCode, 0, rendered.stderr);
  assert.equal(rendered.state.lastVideoProject.forecastCache, 'conservative');

  const plain = runCli([...args, 'A cyclist crosses the bridge.']);
  assert.equal(plain.exitCode, 0, plain.stderr);
  assert.equal('forecastCache' in plain.state.lastVideoProject, false);
});

test('--forecast-cache is refused where it cannot apply', () => {
  for (const [args, pattern] of [
    [['--video', '-m', 'minimax-h3-fasth3-t2v-turbo', '--forecast-cache', 'standard'], /MiniMax H3 Standard and MiniMax H3 Control videos only/],
    [['--forecast-cache', 'standard'], /MiniMax H3 Standard and MiniMax H3 Control videos only/],
    [['--video', '-m', 'minimax-h3-t2v', '--forecast-cache', 'heavy'], /must be off, conservative or standard/]
  ]) {
    const result = runCli(['--json', ...args, 'A cyclist crosses the bridge.']);
    assert.notEqual(result.exitCode, 0, args.join(' '));
    assert.match(result.stdout + result.stderr, pattern);
  }
});

test('quotes count active LoRAs, and a LoRA at strength 0 is free', () => {
  const quote = (extra) => runCli(['--json', '--quote', '-m', 'krea2_turbo_fp8_scaled', ...extra, 'A red kite.']);
  for (const [extra, expected] of [
    [['--loras', 'krea2-a,krea2-b'], 2],
    [['--loras', 'krea2-a,krea2-b', '--lora-strengths', '1,0'], 1],
    [[], undefined]
  ]) {
    const result = quote(extra);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.state.lastEstimateImageCost.loraCount, expected, extra.join(' '));
  }
  const morph = runCli(['--json', '--video', '-m', 'ltx23-22b-fp8_i2v_distilled', '--ref', SCREENSHOT_FIXTURE,
    '--ref-end', SCREENSHOT_FIXTURE, '--duration', '5', '--estimate-video-cost', 'She turns to the window.']);
  assert.equal(morph.exitCode, 0, morph.stderr);
  assert.equal(morph.state.lastEstimateVideoCost.loraCount, 1);

  // A LoRA the request names replaces the automatic one, in the render and in the quote.
  const named = ['--json', '--video', '-m', 'ltx23-22b-fp8_i2v_dev', '--no-filter', '--lora', 'dr34ml4y-v3',
    '--ref', SCREENSHOT_FIXTURE, '--ref-end', SCREENSHOT_FIXTURE, '--duration', '5'];
  const namedQuote = runCli([...named, '--estimate-video-cost', 'She turns to the window.']);
  assert.equal(namedQuote.exitCode, 0, namedQuote.stderr);
  const namedRender = runCli([...named, 'She turns to the window.']);
  assert.equal(namedRender.exitCode, 0, namedRender.stderr);
  assert.equal(namedQuote.state.lastEstimateVideoCost.loraCount, namedRender.state.lastVideoProject.loras.length);
});

test('--keyframe changes the prompt-hash seed only when keyframes are present', () => {
  const args = ['--video', '-m', 'minimax-h3-fasth3-i2v-turbo', '--ref', SCREENSHOT_FIXTURE, '--duration', '8', 'A cyclist.'];
  const plain = runCli(args);
  const again = runCli(args);
  const pinned = runCli([...args.slice(0, -1), '--keyframe', `${SCREENSHOT_FIXTURE}@3`, 'A cyclist.']);
  assert.equal(plain.exitCode, 0, plain.stderr);
  assert.equal(pinned.exitCode, 0, pinned.stderr);
  assert.equal(plain.state.lastVideoProject.seed, again.state.lastVideoProject.seed);
  assert.notEqual(plain.state.lastVideoProject.seed, pinned.state.lastVideoProject.seed);
});

test('--keyframe fails loudly with a fix for every invalid request, before anything is submitted', () => {
  const i2v = ['--video', '-m', 'minimax-h3-fasth3-i2v-turbo', '--ref', SCREENSHOT_FIXTURE, '--duration', '8'];
  const keyframe = (seconds) => ['--keyframe', `${SCREENSHOT_FIXTURE}@${seconds}`];
  const notAnImage = join(mkdtempSync(join(tmpdir(), 'sogni-keyframe-')), 'notes.png');
  writeFileSync(notAnImage, 'not an image');
  const cases = [
    [[...i2v, '--keyframe', `${notAnImage}@3`], /Keyframe image .*notes\.png is not a readable image/],
    [['--video', '-m', 'minimax-h3-fasth3-t2v-turbo', '--duration', '8', ...keyframe(3)],
      /is MiniMax H3 text-to-video, which cannot pin keyframes/],
    [['--video', '-m', 'ltx25-i2v', '--ref', SCREENSHOT_FIXTURE, ...keyframe(3)],
      /--keyframe is MiniMax H3 only; ltx25-22b-int8_i2v_distilled does not take keyframes/],
    [[...i2v, ...keyframe(9.2)],
      /Keyframe 1 \([^)]*screenshot\.jpg\) at 9\.2 s is past the 8\.0 s clip \(--duration 8 renders 192 frames\); keep keyframes between 0\.1 s and 7\.9 s, or set --duration to at least 10 s\./],
    [[...i2v, ...keyframe(7.97)],
      /at 7\.97 s lands on the last frame of the 8\.0 s clip, which is never a keyframe \(the first and last frames come from --ref and --ref-end\)/],
    [[...i2v, ...keyframe(0)], /at 0 s lands on the first frame, which is never a keyframe/],
    [['--video', '-m', 'minimax-h3-r2v', '-c', SCREENSHOT_FIXTURE, '--duration', '8', ...keyframe(0.02)],
      /lands on the first frame, which is never a keyframe \(reference-to-video cannot pin its first or last frame\)/],
    [[...i2v, ...keyframe(3), ...keyframe(3.01)],
      /Keyframe 1 \([^)]*\) and keyframe 2 \([^)]*\) both land on frame 72 \(3\.0 s\); give each keyframe its own time/],
    [[...i2v, ...[1, 2, 3, 4, 5, 6, 7, 7.5, 7.8].flatMap(keyframe)], /MiniMax H3 pins at most 8 keyframes \(got 9\)/],
    [[...i2v, '--keyframe', SCREENSHOT_FIXTURE], /--keyframe takes <image>@<seconds>/],
    [[...i2v, '--keyframe', `${SCREENSHOT_FIXTURE}@soon`], /--keyframe takes <image>@<seconds>/],
    [[...i2v, '--keyframe', '/nonexistent/turn.png@3'], /Keyframe image not found: \/nonexistent\/turn\.png/],
    [[...keyframe(3)], /--keyframe requires --video with a MiniMax H3 model/],
    [['--video', '-m', 'minimax-h3-fasth3-i2v-turbo', '--ref', SCREENSHOT_FIXTURE, '--looping', ...keyframe(3)],
      /--keyframe cannot be combined with --looping/]
  ];
  for (const [args, expected] of cases) {
    const { exitCode, state, stderr } = runCli([...args, 'A cyclist crosses the bridge.']);
    assert.equal(exitCode, 1, `${args.join(' ')}: expected a refusal`);
    assert.match(stderr, expected, args.join(' '));
    assert.equal(state?.lastVideoProject ?? null, null, args.join(' '));
  }
});

test('socket refusal 4100 (no worker can pin keyframes yet) is a retryable availability error', () => {
  const { exitCode, stdout } = runCli([
    '--json', '--video', '-m', 'minimax-h3-fasth3-i2v-turbo', '--ref', SCREENSHOT_FIXTURE,
    '--keyframe', `${SCREENSHOT_FIXTURE}@3`, '--duration', '8', 'A cyclist crosses the bridge.'
  ], {
    SOGNI_AGENT_TEST_VIDEO_PROJECT_RESULT_JSON: JSON.stringify({ error: 'Job failed', code: 4100 })
  });
  assert.equal(exitCode, 1);
  const payload = JSON.parse(stdout.trim());
  assert.equal(payload.errorType, 'MODEL_UNAVAILABLE');
  assert.equal(payload.errorCategory, 'model_unavailable');
  assert.equal(payload.retryable, true);
  assert.match(payload.error, /No worker that can pin MiniMax H3 keyframes is online for this model right now/);
});

test('--api-chat uploads --keyframe images after the frames and names them by upload index', async () => {
  await withTestApiServer(async (apiBaseUrl, requests) => {
    const { exitCode, stdout, stderr } = await runCliAsync([
      '--api-chat', '--api-base-url', apiBaseUrl, '--json',
      '-c', SCREENSHOT_FIXTURE,
      '--ref', SCREENSHOT_FIXTURE,
      '--keyframe', `${SCREENSHOT_FIXTURE}@6`,
      '--keyframe', `${SCREENSHOT_FIXTURE}@3.5`,
      'animate the photo and land on each keyframe'
    ], {
      SOGNI_API_KEY: 'test-api-key',
      SOGNI_ALLOW_UNSAFE_API_BASE_URL: '1'
    });
    assert.equal(exitCode, 0, stderr);
    assert.equal(JSON.parse(stdout.trim()).success, true);

    const request = requests.find(item => item.url === '/v1/chat/completions');
    const refs = request.body.media_references;
    assert.deepEqual(refs.map(ref => ref.flag), ['-c/--context', '--ref', '--keyframe', '--keyframe']);
    assert.match(refs[2].url, /\/test-upload\/keyframeImage1\//);
    assert.match(refs[3].url, /\/test-upload\/keyframeImage2\//);
    const content = request.body.messages[1].content;
    assert.equal(content.filter(part => part.type === 'image_url').length, 4);
    const text = content[0].text;
    assert.match(text, /with the keyframes argument \[\{"imageIndex":-3,"atSeconds":3\.5\},\{"imageIndex":-4,"atSeconds":6\}\]/);
    assert.match(text, /at its time \(00:03\.500, 00:06\.000\)/);
  });
});

test('hosted keyframes are checked for what holds on every clip; --api-workflow points at step arguments', () => {
  const firstFrame = runCli(['--api-chat', '--keyframe', `${SCREENSHOT_FIXTURE}@0`, 'animate']);
  assert.equal(firstFrame.exitCode, 1);
  assert.match(firstFrame.stderr, /at 0 s lands on the first frame, which is never a keyframe/);
  const pastLongest = runCli(['--api-chat', '--keyframe', `${SCREENSHOT_FIXTURE}@15.1`, 'animate']);
  assert.equal(pastLongest.exitCode, 1);
  assert.match(pastLongest.stderr, /at or past the end of the longest MiniMax H3 clip \(15\.08 s\); keep keyframes between 0\.1 s and 15\.0 s/);

  const workflow = runCli(['--api-workflow', '--keyframe', `${SCREENSHOT_FIXTURE}@3`, 'animate']);
  assert.equal(workflow.exitCode, 1);
  assert.match(workflow.stderr, /--keyframe does not apply to --api-workflow[\s\S]*step arguments of --workflow-input/);
});

test('FastH3 audio guide Two-Stage relays the socket hold notice word for word', () => {
  const audio = h3AudioFixture();
  const created = runCli(
    ['--video', '-m', 'minimax-h3-fasth3-a2v-turbo-2stage', '--ref-audio', audio, 'An abstract visualizer.'],
    { SOGNI_AGENT_TEST_VIDEO_PROJECT_ERROR: MINIMAX_H3_TWO_STAGE_HOLD }
  );
  assert.equal(created.exitCode, 1);
  assert.match(created.stderr, /^Error: MiniMax H3 Latent Upscaler \(Community\) will be available soon\.$/m);
  assert.doesNotMatch(created.stderr, /Hint:/);
});

test('FastH3 audio guide refuses missing and extra uploads and unsupported controls before submitting', () => {
  const audio = h3AudioFixture();
  for (const [args, message] of [
    [['-m', 'minimax-h3-fasth3-ia2v-turbo', '--ref-audio', audio], 'MiniMax H3 FastH3 ia2v requires --ref and --ref-audio.'],
    [['-m', 'minimax-h3-fasth3-ia2v-turbo', '--ref', SCREENSHOT_FIXTURE], 'MiniMax H3 FastH3 ia2v requires --ref and --ref-audio.'],
    [['-m', 'minimax-h3-fasth3-flfa2v-turbo', '--ref', SCREENSHOT_FIXTURE, '--ref-audio', audio], 'requires --ref, --ref-end and --ref-audio'],
    [['-m', 'minimax-h3-fasth3-turbo', '--ref-end', SCREENSHOT_FIXTURE, '--ref-audio', audio], 'requires --ref, --ref-end and --ref-audio'],
    [['-m', 'minimax-h3-fasth3-a2v-turbo'], 'MiniMax H3 FastH3 a2v requires --ref-audio.'],
    [
      ['-m', 'minimax-h3-fasth3-ia2v-turbo', '--ref', SCREENSHOT_FIXTURE, '--ref-end', SCREENSHOT_FIXTURE, '--ref-audio', audio],
      'takes only --ref and --ref-audio; remove --ref-end. For a first and a last frame, use -m minimax-h3-fasth3-flfa2v-turbo.'
    ],
    [['-m', 'minimax-h3-fasth3-a2v-turbo', '--ref', SCREENSHOT_FIXTURE, '--ref-audio', audio], 'takes only --ref-audio; remove --ref.'],
    [['-m', 'minimax-h3-fasth3-a2v-turbo', '-c', SCREENSHOT_FIXTURE, '--ref-audio', audio], 'remove -c/--context'],
    [['-m', 'minimax-h3-fasth3-a2v-turbo', '--ref-audio', audio, '--ref-audio', audio], 'remove a second --ref-audio'],
    [['-m', 'minimax-h3-fasth3-a2v-turbo', '--ref-audio', audio, '--no-generate-audio'], 'always keeps the uploaded audio. Omit --no-generate-audio.'],
    [['-m', 'minimax-h3-fasth3-a2v-turbo', '--ref-audio', audio, '--audio-duration', '4'], 'has no --audio-duration'],
    [['-m', 'minimax-h3-fasth3-a2v-turbo', '--ref-audio', audio, '--sampler', 'er_sde'], 'MiniMax H3 FastH3 Turbo --sampler must be euler'],
    [['-m', 'minimax-h3-fasth3-a2v-turbo', '--ref-audio', audio, '--frames', '130'], 'MiniMax H3 frames must be 124 + n×17'],
    [['-m', 'minimax-h3-fasth3-a2v-turbo', '--ref-audio', audio, '--workflow', 'ia2v'], 'does not match model'],
    [['-m', 'minimax-h3-fasth3-a2v-turbo', '--ref-audio', audio, '--steps', '8'], 'omit --steps and --guidance']
  ]) {
    const { exitCode, state, stderr } = runCli(['--video', ...args, 'A singer.']);
    assert.equal(exitCode, 1, JSON.stringify(args));
    assert.ok(stderr.includes(message), `${JSON.stringify(args)}: ${stderr}`);
    assert.equal(state?.lastVideoProject ?? null, null, JSON.stringify(args));
    assert.equal(state?.lastEstimateVideoCost ?? null, null, JSON.stringify(args));
  }
});

test('MiniMax H3 modes without an audio input refuse --ref-audio and name the audio-guide selector', () => {
  const audio = h3AudioFixture();
  for (const [args, selector] of [
    [['-m', 'minimax-h3-fasth3-i2v-turbo', '--ref', SCREENSHOT_FIXTURE], 'minimax-h3-fasth3-ia2v-turbo'],
    [['-m', 'minimax-h3-fasth3-flf2v-turbo-2stage', '--ref', SCREENSHOT_FIXTURE, '--ref-end', SCREENSHOT_FIXTURE], 'minimax-h3-fasth3-flfa2v-turbo-2stage'],
    [['-m', 'minimax-h3-fastvideo-int8_t2v_turbo'], 'minimax-h3-fasth3-a2v-turbo'],
    [['-m', 'minimax-h3'], 'minimax-h3-fasth3-a2v-turbo'],
    [['-m', 'minimax-h3-turbo', '--ref', SCREENSHOT_FIXTURE], 'minimax-h3-fasth3-ia2v-turbo'],
    [['-m', 'minimax-h3-fasth3-turbo', '--workflow', 'i2v', '--ref', SCREENSHOT_FIXTURE], 'minimax-h3-fasth3-ia2v-turbo']
  ]) {
    const { exitCode, state, stderr } = runCli(['--video', ...args, '--ref-audio', audio, 'A singer.']);
    assert.equal(exitCode, 1, JSON.stringify(args));
    assert.match(stderr, /has no audio input, so --ref-audio would be ignored/, JSON.stringify(args));
    assert.ok(stderr.includes(`use -m ${selector}.`), `${JSON.stringify(args)}: ${stderr}`);
    assert.equal(state?.lastVideoProject ?? null, null, JSON.stringify(args));
  }
  const balanced = runCli([
    '--video', '-m', 'minimax-h3-balanced', '--workflow', 'ia2v', '--ref', SCREENSHOT_FIXTURE, '--ref-audio', audio, 'A singer.'
  ]);
  assert.equal(balanced.exitCode, 1);
  assert.match(balanced.stderr, /MiniMax H3 ia2v is the FastH3 audio guide; use -m minimax-h3-fasth3-ia2v-turbo\./);
});

test('FastH3 audio guide requests pass the pinned SDK request validation', () => {
  const require = createRequire(import.meta.url);
  const serialize = require('../node_modules/@sogni-ai/sogni-client/dist/Projects/createJobRequestMessage.js').default;
  const videoOptions = {
    type: 'video',
    width: { min: 32, max: 1344, step: 32, default: 1344 },
    height: { min: 32, max: 1344, step: 32, default: 768 },
    sampler: { allowed: [], default: null },
    scheduler: { allowed: [], default: null }
  };
  const toBuffers = (value) => (value && value.type === 'Buffer' ? Buffer.from(value.data) : value);
  const audio = h3AudioFixture();
  for (const [model, frames, uploads] of [
    ['minimax-h3-fasth3-ia2v-turbo', ['--ref', SCREENSHOT_FIXTURE], ['hasReferenceImage', 'hasReferenceAudio']],
    ['minimax-h3-fasth3-flfa2v-turbo-2stage', ['--ref', SCREENSHOT_FIXTURE, '--ref-end', SCREENSHOT_FIXTURE], ['hasReferenceImage', 'hasReferenceImageEnd', 'hasReferenceAudio']],
    ['minimax-h3-fasth3-a2v-turbo', [], ['hasReferenceAudio']]
  ]) {
    const { exitCode, state, stderr } = runCli([
      '--video', '-m', model, ...frames, '--ref-audio', audio, '--audio-start', '1', 'A singer.'
    ]);
    assert.equal(exitCode, 0, stderr);
    const { autoResizeVideoAssets, waitForCompletion, ...params } = state.lastVideoProject;
    const project = Object.fromEntries(Object.entries({ ...params, type: 'video' }).map(([key, value]) => [key, toBuffers(value)]));
    const keyFrame = serialize('00000000-0000-4000-8000-000000000001', project, videoOptions).keyFrames[0];
    assert.equal(keyFrame.modelID, project.modelId, model);
    for (const flag of uploads) assert.equal(keyFrame[flag], true, `${model} ${flag}`);
    assert.equal(keyFrame.audioStart, 1, model);
  }
});


test('Seedance 2.5 transports 1080p MOV and last-frame export', () => {
  const { exitCode, state, stderr } = runCli(['--video', '-m', 'seedance2-5', '--target-resolution', '1080', '--output-format', 'mov', '--return-last-frame', 'A quiet bookshop.']);
  assert.equal(exitCode, 0, stderr);
  assert.equal(state.lastVideoProject.outputFormat, 'mov');
  assert.equal(state.lastVideoProject.returnLastFrame, true);
  assert.equal(Math.min(state.lastVideoProject.width, state.lastVideoProject.height), 1080);
});

test('Seedance 2.5 explicit 4K reaches text, frame, audio, edit and extend workflows', () => {
  const modes = [
    [], ['--ref', SCREENSHOT_FIXTURE], ['--ref-end', SCREENSHOT_FIXTURE],
    ['--ref', SCREENSHOT_FIXTURE, '--ref-end', SCREENSHOT_FIXTURE],
    ['-c', 'https://example.com/reference.png'],
    ['--ref-audio', 'https://example.com/voice.mp3'],
    ['--seedance-task-type', 'edit', '--ref-video', 'https://example.com/source.mp4', '--duration', '8'],
    ['--seedance-task-type', 'extend', '--ref-video', 'https://example.com/source.mp4', '--duration', '8'],
  ];
  for (const model of ['seedance2-5', 'seedance2-5-uncensored']) {
    for (const extra of modes) {
      const render = runCli(['--video', '-m', model, '--target-resolution', '2160', ...extra, 'A quiet bookshop.'], { SOGNI_AGENT_TEST_REAL_VIDEO_DIMENSION_RULES: '1' });
      assert.equal(render.exitCode, 0, `${model} ${extra}: ${render.stderr}`);
      assert.equal(render.state.lastVideoProject.modelId, model === 'seedance2-5' ? 'seedance-2-5' : 'seedance-2-5-uncensored');
      assert.equal(Math.min(render.state.lastVideoProject.width, render.state.lastVideoProject.height), 2160);
    }
  }
});

test('Seedance 2.5 Uncensored keeps its own model id with every Seedance 2.5 option', () => {
  const { exitCode, state, stderr } = runCli([
    '--video', '-m', 'seedance2-5-uncensored',
    '--target-resolution', '1080', '--duration', '30',
    '--output-format', 'mov', '--return-last-frame',
    '--token-type', 'sogni',
    'A slow dolly through a rain-soaked neon street at night.'
  ]);
  assert.equal(exitCode, 0, stderr);
  assert.equal(state.lastVideoProject.modelId, 'seedance-2-5-uncensored');
  assert.equal(state.lastVideoProject.duration, 30);
  assert.equal(state.lastVideoProject.outputFormat, 'mov');
  assert.equal(state.lastVideoProject.returnLastFrame, true);
  assert.equal(state.lastVideoProject.tokenType, 'spark');
  assert.equal(Math.min(state.lastVideoProject.width, state.lastVideoProject.height), 1080);
  assert.doesNotMatch(stderr, /Adjusted video duration/);
});

test('Seedance 2.5 Uncensored friendly names never resolve to seedance-2-5', () => {
  for (const model of ['Seedance 2.5 Uncensored', 'Seedance Uncensored', 'Seedance 2.5 Spicy', 'seedance-spicy']) {
    const { exitCode, state, stderr } = runCli(['--video', '-m', model, '--duration', '20', 'A quiet bookshop.']);
    assert.equal(exitCode, 0, `${model}: ${stderr}`);
    assert.equal(state.lastVideoProject.modelId, 'seedance-2-5-uncensored', model);
    assert.equal(state.lastVideoProject.duration, 20, model);
  }
  const plain = runCli(['--video', '-m', 'seedance2-5', 'A quiet bookshop.']);
  assert.equal(plain.state.lastVideoProject.modelId, 'seedance-2-5');
});

test('Seedance 2.5 Uncensored accepts the typed extend task', () => {
  const { exitCode, state, stderr } = runCli([
    '--video', '--workflow', 'v2v', '-m', 'seedance2-5-uncensored-v2v',
    '--seedance-task-type', 'extend',
    '--ref-video', 'https://example.com/source.mp4',
    '--duration', '8',
    'Continue @Video1 after its final frame.'
  ]);
  assert.equal(exitCode, 0, stderr);
  assert.equal(state.lastVideoProject.modelId, 'seedance-2-5-uncensored');
  assert.equal(state.lastVideoProject.seedanceTaskType, 'extend');
});

test('json error: Seedance 2.5 Uncensored consent refusal (4103) is not retryable', () => {
  const socketMessage =
    'Seedance 2.5 Uncensored requires a one-time likeness and consent agreement. Review and accept it in the Sogni app, then try again.';
  const { exitCode, stdout } = runCli([
    '--json', '--video', '-m', 'seedance2-5-uncensored', 'A quiet bookshop.'
  ], {
    SOGNI_AGENT_TEST_VIDEO_PROJECT_ERROR: `All 1 video generation jobs failed: ${socketMessage}`
  });
  assert.equal(exitCode, 1);
  const payload = JSON.parse(stdout.trim());
  assert.equal(payload.success, false);
  assert.equal(payload.errorType, 'PERMISSION_REQUIRED');
  assert.equal(payload.errorCategory, 'permission_required');
  assert.equal(payload.retryable, false);
  assert.equal(payload.error, socketMessage);
  assert.equal(payload.metadata.error, 'model_consent_required');
  assert.equal(payload.metadata.errorCode, 4103);
  assert.equal(payload.metadata.nextAction, 'wait_for_user');
  assert.equal(payload.metadata.consentUrl, 'https://app.sogni.ai/account/model-consents/seedance-2-5-uncensored?account=stub-user');
  assert.equal(payload.metadata.accountUsername, 'stub-user');
  assert.match(payload.hint, /same Sogni account as your agent or API key/);
  assert.match(payload.hint, /retry your original request/);
});

test('json error: a model held on the network (4104) keeps the socket message and is not retryable', () => {
  const socketMessage =
    'This model is not yet available, try Wan 3 Spicy or MiniMax H3 video in the meantime.';
  for (const failure of [
    // The SDK ErrorData the socket's jobError becomes.
    { projectId: 'proj-1', code: 4104, message: socketMessage },
    // The intelligence-client SogniModelNotYetAvailableError, as PROJECT_FAILED data.
    {
      projectId: 'proj-1',
      code: 'MODEL_NOT_YET_AVAILABLE',
      message: socketMessage,
      details: { errorCode: 4104, modelId: 'seedance-2-5-uncensored' }
    }
  ]) {
    const { exitCode, stdout } = runCli([
      '--json', '--video', '-m', 'seedance2-5-uncensored', 'A quiet bookshop.'
    ], {
      SOGNI_AGENT_TEST_FAILURE_EVENT_JSON: JSON.stringify({ event: 'PROJECT_FAILED', payload: failure })
    });
    assert.equal(exitCode, 1);
    const payload = JSON.parse(stdout.trim().split('\n').pop());
    assert.equal(payload.success, false);
    assert.equal(payload.error, socketMessage);
    assert.equal(payload.errorType, 'MODEL_UNAVAILABLE');
    assert.equal(payload.errorCategory, 'model_unavailable');
    assert.equal(payload.retryable, false);
    assert.equal(payload.metadata.error, 'model_not_yet_available');
    assert.equal(payload.metadata.errorCode, 4104);
    assert.equal(payload.metadata.nextAction, 'wait_for_user');
    assert.equal('consentRequired' in payload.metadata, false);
  }

  const human = runCli(['--video', '-m', 'seedance2-5-uncensored', 'A quiet bookshop.'], {
    SOGNI_AGENT_TEST_FAILURE_EVENT_JSON: JSON.stringify({
      event: 'PROJECT_FAILED',
      payload: { projectId: 'proj-1', code: 4104, message: socketMessage }
    })
  });
  assert.equal(human.exitCode, 1);
  assert.match(human.stderr, /^Error: This model is not yet available, try Wan 3 Spicy or MiniMax H3 video in the meantime\.$/m);

  // The price estimate endpoint refuses with the plain-text message only.
  const quote = runCli(
    ['--json', '--video', '-m', 'seedance2-5-uncensored', '--estimate-video-cost', 'A quiet bookshop.'],
    { SOGNI_AGENT_TEST_VIDEO_COST_ERROR: socketMessage }
  );
  assert.equal(quote.exitCode, 1);
  const quotePayload = JSON.parse(quote.stdout.trim().split('\n').pop());
  assert.equal(quotePayload.error, socketMessage);
  assert.equal(quotePayload.errorType, 'MODEL_UNAVAILABLE');
  assert.equal(quotePayload.retryable, false);
  assert.equal(quotePayload.metadata.error, 'model_not_yet_available');
});

test('human consent refusals give a direct agreement link and account and return guidance', () => {
  for (const [model, modelId, label] of [
    ['seedance2-5-uncensored', 'seedance-2-5-uncensored', 'Seedance 2.5 Uncensored'],
    ['seedance2-mini-uncensored', 'seedance-2-0-mini-uncensored', 'Seedance 2.0 Mini Uncensored']
  ]) {
    const result = runCli(['--video', '-m', model, 'A quiet bookshop.'], {
      SOGNI_AGENT_TEST_FAILURE_EVENT_JSON: JSON.stringify({
        event: 'PROJECT_FAILED',
        payload: {
          code: 4103,
          message: `${label} requires a one-time likeness and consent agreement.`,
          consentRequired: { key: 'seedance-2-5-uncensored', version: 2, modelId }
        }
      })
    });
    assert.equal(result.exitCode, 1);
    assert.ok(result.stderr.includes(`https://app.sogni.ai/account/model-consents/${modelId}`));
    assert.match(result.stderr, /same Sogni account as your agent or API key/);
    assert.match(result.stderr, /retry your original request/);
  }
});

test('Seedream 5.0 Pro Uncensored names resolve to its id, bill Spark only and default to 1536x1536', () => {
  for (const model of ['seedream-5-0-pro-uncensored', 'Seedream 5.0 Pro Uncensored', 'Seedream 5 Pro Uncensored', 'seedream-uncensored', 'Seedream 5 Pro Spicy']) {
    const { exitCode, state, stderr } = runCli(['-m', model, '--token-type', 'sogni', 'a neon city at night']);
    assert.equal(exitCode, 0, stderr);
    assert.equal(state.lastImageProject.modelId, 'seedream-5-0-pro-uncensored', model);
    assert.equal(state.lastImageProject.tokenType, 'spark');
    assert.equal(state.lastImageProject.width, 1536);
    assert.equal(state.lastImageProject.height, 1536);
  }
  // An exact size inside the vendor's pixel and aspect limits is kept.
  const wide = runCli(['-m', 'seedream-5-0-pro-uncensored', '-w', '3024', '-h', '1296', 'a desert road']);
  assert.equal(wide.exitCode, 0, wide.stderr);
  assert.equal(wide.state.lastImageProject.width, 3024);
  assert.equal(wide.state.lastImageProject.height, 1296);
});

test('Seedream 5.0 Pro Uncensored refuses sizes the vendor rejects before submitting', () => {
  for (const size of [['512', '512'], ['4096', '4096']]) {
    const { exitCode, state, stderr } = runCli(['-m', 'seedream-5-0-pro-uncensored', '-w', size[0], '-h', size[1], 'a cat']);
    assert.equal(exitCode, 1, size.join('x'));
    assert.match(stderr, /Seedream 5\.0 Pro Uncensored cannot render/);
    assert.ok(!state?.lastImageProject);
  }
});

test('Seedream 5.0 Pro Uncensored edits take up to ten context images', () => {
  const { exitCode, state, stderr } = runCli([
    '-m', 'seedream-uncensored', '--context', SCREENSHOT_FIXTURE, 'Restyle the first image as a film still'
  ]);
  assert.equal(exitCode, 0, stderr);
  assert.equal(state.lastEditProject.modelId, 'seedream-5-0-pro-uncensored');
  assert.equal(state.lastEditProject.contextImages.length, 1);
  assert.equal(state.lastEditProject.tokenType, 'spark');
  const eleven = Array.from({ length: 11 }, () => ['--context', SCREENSHOT_FIXTURE]).flat();
  expectCliError(['-m', 'seedream-5-0-pro-uncensored', ...eleven, 'Combine these'],
    'supports max 10 context images, got 11');
});

test('Seedream 5.0 Pro Uncensored consent refusal (4103) links its agreement page and is not retried', () => {
  const failure = {
    event: 'PROJECT_FAILED',
    payload: {
      code: 4103,
      message: 'Seedream 5 Pro Uncensored requires a one-time likeness and consent agreement. Review and accept it in the Sogni app, then try again.',
      consentRequired: { key: 'seedance-2-5-uncensored', version: 2, modelId: 'seedream-5-0-pro-uncensored' }
    }
  };
  const { exitCode, stdout } = runCli(['--json', '-m', 'seedream-5-0-pro-uncensored', 'a quiet bookshop'], {
    SOGNI_AGENT_TEST_FAILURE_EVENT_JSON: JSON.stringify(failure)
  });
  assert.equal(exitCode, 1);
  const payload = JSON.parse(stdout.trim().split('\n').pop());
  assert.equal(payload.errorType, 'PERMISSION_REQUIRED');
  assert.equal(payload.retryable, false);
  assert.equal(payload.error,
    'Seedream 5.0 Pro Uncensored requires a one-time likeness and consent agreement. Review and accept it in the Sogni app, then try again.');
  assert.equal(payload.metadata.error, 'model_consent_required');
  assert.equal(payload.metadata.consentUrl, 'https://app.sogni.ai/account/model-consents/seedream-5-0-pro-uncensored?account=stub-user');
});

test('Seedream 5.5 Uncensored is chosen only by its own names; Seedream Uncensored stays on 5.0 Pro', () => {
  for (const model of ['seedream-5-5-uncensored', 'Seedream 5.5 Uncensored', 'Seedream 5.5', 'seedream_5.5_spicy', 'Seedream 5.5 Spicy']) {
    const { exitCode, state, stderr } = runCli(['-m', model, '--token-type', 'sogni', 'a neon city at night']);
    assert.equal(exitCode, 0, stderr);
    assert.equal(state.lastImageProject.modelId, 'seedream-5-5-uncensored', model);
    assert.equal(state.lastImageProject.tokenType, 'spark');
    assert.equal(state.lastImageProject.width, 1536);
    assert.equal(state.lastImageProject.height, 1536);
  }
  for (const model of ['Seedream Uncensored', 'Seedream 5 Pro Uncensored']) {
    const { exitCode, state, stderr } = runCli(['-m', model, 'a neon city at night']);
    assert.equal(exitCode, 0, stderr);
    assert.equal(state.lastImageProject.modelId, 'seedream-5-0-pro-uncensored', model);
  }
});

test('Seedream 5.5 Uncensored takes its larger native sizes; 5.0 Pro still refuses them', () => {
  const wide = runCli(['-m', 'seedream-5-5-uncensored', '-w', '2816', '-h', '1584', 'a desert road']);
  assert.equal(wide.exitCode, 0, wide.stderr);
  assert.equal(wide.state.lastImageProject.width, 2816);
  assert.equal(wide.state.lastImageProject.height, 1584);
  const pro = runCli(['-m', 'seedream-5-0-pro-uncensored', '-w', '2816', '-h', '1584', 'a desert road']);
  assert.equal(pro.exitCode, 1);
  assert.match(pro.stderr, /Seedream 5\.0 Pro Uncensored cannot render 2816x1584/);
  assert.ok(!pro.state?.lastImageProject);
  for (const size of [['512', '512'], ['3841', '2160'], ['4096', '4096']]) {
    const { exitCode, state, stderr } = runCli(['-m', 'seedream-5-5-uncensored', '-w', size[0], '-h', size[1], 'a cat']);
    assert.equal(exitCode, 1, size.join('x'));
    assert.match(stderr, /Seedream 5\.5 Uncensored cannot render/);
    assert.match(stderr, /921,600-8,294,400 total pixels/);
    assert.ok(!state?.lastImageProject);
  }
});

test('Standard Seedream names reach the CLI generation and reference edit paths', () => {
  for (const [name, id, width, height] of [
    ['Seedream', 'seedream-5-5', 3840, 2160],
    ['Seedream 5.0 Pro', 'seedream-5-0-pro', 2048, 2048],
  ]) {
    for (const edit of [false, true]) {
      const args = ['-m', name, '-w', String(width), '-h', String(height)];
      if (edit) args.push('--context', SCREENSHOT_FIXTURE);
      const { exitCode, state, stderr } = runCli([...args, 'A quiet bookshop']);
      assert.equal(exitCode, 0, stderr);
      const project = edit ? state.lastEditProject : state.lastImageProject;
      assert.deepEqual([project.modelId, project.width, project.height, project.tokenType], [id, width, height, 'spark']);
    }
  }
});

test('Seedream 5.5 Uncensored edits take up to ten context images', () => {
  const { exitCode, state, stderr } = runCli([
    '-m', 'Seedream 5.5', '--context', SCREENSHOT_FIXTURE, 'Restyle the first image as a film still'
  ]);
  assert.equal(exitCode, 0, stderr);
  assert.equal(state.lastEditProject.modelId, 'seedream-5-5-uncensored');
  assert.equal(state.lastEditProject.contextImages.length, 1);
  assert.equal(state.lastEditProject.tokenType, 'spark');
  const eleven = Array.from({ length: 11 }, () => ['--context', SCREENSHOT_FIXTURE]).flat();
  expectCliError(['-m', 'seedream-5-5-uncensored', ...eleven, 'Combine these'],
    'supports max 10 context images, got 11');
});

test('Seedream 5.5 Uncensored consent refusal (4103) links its agreement page and is not retried', () => {
  const failure = {
    event: 'PROJECT_FAILED',
    payload: {
      code: 4103,
      message: 'Seedream 5.5 Uncensored requires a one-time likeness and consent agreement. Review and accept it in the Sogni app, then try again.',
      consentRequired: { key: 'seedance-2-5-uncensored', version: 2, modelId: 'seedream-5-5-uncensored' }
    }
  };
  const { exitCode, stdout } = runCli(['--json', '-m', 'seedream-5-5-uncensored', 'a quiet bookshop'], {
    SOGNI_AGENT_TEST_FAILURE_EVENT_JSON: JSON.stringify(failure)
  });
  assert.equal(exitCode, 1);
  const payload = JSON.parse(stdout.trim().split('\n').pop());
  assert.equal(payload.errorType, 'PERMISSION_REQUIRED');
  assert.equal(payload.retryable, false);
  assert.equal(payload.error,
    'Seedream 5.5 Uncensored requires a one-time likeness and consent agreement. Review and accept it in the Sogni app, then try again.');
  assert.equal(payload.metadata.consentUrl, 'https://app.sogni.ai/account/model-consents/seedream-5-5-uncensored?account=stub-user');
  assert.match(payload.metadata.consentInstructions, /covers Seedream 5\.5 Uncensored, Seedream 5\.0 Pro Uncensored and both Uncensored Seedance models/);
});

test('--help lists Seedream 5.5 Uncensored after Seedream 5.0 Pro Uncensored', () => {
  const { exitCode, stdout } = runCli(['--help']);
  assert.equal(exitCode, 0);
  const pro = stdout.indexOf('  seedream-5-0-pro-uncensored      Seedream 5.0 Pro Uncensored');
  const v55 = stdout.indexOf('  seedream-5-5-uncensored          Seedream 5.5 Uncensored');
  assert.ok(pro >= 0 && v55 > pro);
  assert.match(stdout, /921,600-8,294,400 pixels up to 16:1/);
  assert.match(stdout, /seedream-5-5 +Seedream 5.5 Standard.*4K/);
});

test('Seedance 2.0 Mini Uncensored keeps its own model id with the Seedance 2.0 Mini limits', () => {
  const { exitCode, state, stderr } = runCli([
    '--video', '-m', 'seedance2-mini-uncensored',
    '--target-resolution', '720', '--duration', '15',
    '--token-type', 'sogni',
    'A slow dolly through a rain-soaked neon street at night.'
  ]);
  assert.equal(exitCode, 0, stderr);
  assert.equal(state.lastVideoProject.modelId, 'seedance-2-0-mini-uncensored');
  assert.equal(state.lastVideoProject.duration, 15);
  assert.equal(state.lastVideoProject.tokenType, 'spark');
  assert.equal(Math.min(state.lastVideoProject.width, state.lastVideoProject.height), 720);
  // Seedance 2.5 options stay Seedance 2.5-only.
  expectCliError(['--video', '-m', 'seedance2-mini-uncensored', '--return-last-frame', 'A quiet bookshop.'], '--return-last-frame requires Seedance 2.5');
});

test('Seedance 2.0 Mini Uncensored names in any word order never resolve to Mini or Seedance 2.5 Uncensored', () => {
  for (const model of [
    'Seedance 2.0 Mini Uncensored',
    'Seedance Mini Uncensored',
    'Seedance 2.0 Mini Spicy',
    'Seedance Mini Spicy',
    'Uncensored Seedance Mini',
    'Spicy Seedance Mini',
    'Uncensored Seedance 2.0 Mini',
    'Seedance Uncensored Mini',
    'seedance-2-0-mini-uncensored',
    'seedance2-mini-uncensored-t2v'
  ]) {
    const { exitCode, state, stderr } = runCli(['--video', '-m', model, '--duration', '8', 'A quiet bookshop.']);
    assert.equal(exitCode, 0, `${model}: ${stderr}`);
    assert.equal(state.lastVideoProject.modelId, 'seedance-2-0-mini-uncensored', model);
  }
  for (const [model, modelId] of [
    ['seedance2-mini', 'seedance-2-0-mini'],
    ['Seedance Uncensored', 'seedance-2-5-uncensored'],
    ['Seedance Spicy', 'seedance-2-5-uncensored']
  ]) {
    const { state } = runCli(['--video', '-m', model, '--duration', '8', 'A quiet bookshop.']);
    assert.equal(state.lastVideoProject?.modelId, modelId, model);
  }
});

test('json error: Seedance 2.0 Mini Uncensored consent refusal (4103) names the model and is not retryable', () => {
  const socketMessage =
    'Seedance 2.0 Mini Uncensored requires a one-time likeness and consent agreement. Review and accept it in the Sogni app, then try again.';
  const consentRequired = { key: 'seedance-2-5-uncensored', version: 2, modelId: 'seedance-2-0-mini-uncensored' };
  for (const env of [
    { SOGNI_AGENT_TEST_VIDEO_PROJECT_ERROR: `All 1 video generation jobs failed: ${socketMessage}` },
    {
      SOGNI_AGENT_TEST_FAILURE_EVENT_JSON: JSON.stringify({
        event: 'PROJECT_FAILED',
        payload: { projectId: 'proj-1', code: 4103, message: socketMessage, consentRequired }
      })
    }
  ]) {
    const { exitCode, stdout } = runCli(['--json', '--video', '-m', 'seedance2-mini-uncensored', 'A quiet bookshop.'], env);
    assert.equal(exitCode, 1);
    const payload = JSON.parse(stdout.trim().split('\n').pop());
    assert.equal(payload.success, false);
    assert.equal(payload.errorType, 'PERMISSION_REQUIRED');
    assert.equal(payload.retryable, false);
    assert.equal(payload.error, socketMessage);
    assert.equal(payload.metadata.errorCode, 4103);
    assert.equal(payload.metadata.consentUrl, 'https://app.sogni.ai/account/model-consents/seedance-2-0-mini-uncensored?account=stub-user');
    assert.ok(payload.hint.includes(payload.metadata.consentUrl));
    if (env.SOGNI_AGENT_TEST_FAILURE_EVENT_JSON) assert.deepEqual(payload.metadata.consentRequired, consentRequired);
  }
});

test('json error: a Seedance content refusal keeps the socket message and its counterpart suggestion', () => {
  const blocked = "Seedance blocked this video because it did not pass the provider's content policy. No video was returned.";
  for (const socketMessage of [
    `${blocked} Try Seedance 2.0 Mini Uncensored, Wan 3 Uncensored or MiniMax H3 instead.`,
    `${blocked} Try Wan 3 Uncensored or MiniMax H3 instead.`
  ]) {
    const { exitCode, stdout } = runCli(['--json', '--video', '-m', 'seedance2-mini', 'A quiet bookshop.'], {
      SOGNI_AGENT_TEST_FAILURE_EVENT_JSON: JSON.stringify({
        event: 'PROJECT_FAILED',
        payload: { projectId: 'proj-1', code: 5061, message: socketMessage, vendorFailureCategory: 'content_policy' }
      })
    });
    assert.equal(exitCode, 1);
    const payload = JSON.parse(stdout.trim().split('\n').pop());
    assert.equal(payload.errorType, 'SAFETY_REJECTED');
    assert.equal(payload.retryable, false);
    assert.equal(payload.error, socketMessage);
    assert.equal(payload.metadata.error, 'seedance_content_policy');
  }
});

test('Seedance export flags reject other video models', () => {
  expectCliError(['--video', '-m', 'seedance2', '--return-last-frame', 'A quiet bookshop.'], '--return-last-frame requires Seedance 2.5, Seedance 2.6 or HappyWan video.');
  expectCliError(['--video', '-m', 'seedance2', '--output-format', 'mov', 'A quiet bookshop.'], 'Video output format must be');
});

// Media utility contracts run through the public CLI, including argument parsing,
// SDK dispatch, completion events, binary downloads, and saved result metadata.
function speechReferenceFixture(seconds = 4) {
  const path = join(mkdtempSync(join(tmpdir(), 'sogni-speech-')), 'reference.wav');
  const rate = 24000;
  const dataSize = seconds * rate * 2;
  const bytes = Buffer.alloc(44 + dataSize);
  bytes.write('RIFF'); bytes.writeUInt32LE(36 + dataSize, 4); bytes.write('WAVEfmt ', 8);
  bytes.writeUInt32LE(16, 16); bytes.writeUInt16LE(1, 20); bytes.writeUInt16LE(1, 22);
  bytes.writeUInt32LE(rate, 24); bytes.writeUInt32LE(rate * 2, 28);
  bytes.writeUInt16LE(2, 32); bytes.writeUInt16LE(16, 34); bytes.write('data', 36); bytes.writeUInt32LE(dataSize, 40);
  writeFileSync(path, bytes);
  return path;
}

async function withMediaResult(bytes, fn, status = 200) {
  const server = createServer((_req, res) => { res.writeHead(status); res.end(bytes); });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const origin = `http://127.0.0.1:${server.address().port}`;
  activeTestResultMediaOrigins.add(origin);
  try { await fn(`${origin}/result`); }
  finally {
    activeTestResultMediaOrigins.delete(origin);
    await new Promise(resolve => server.close(resolve));
  }
}

// Result downloads give up on a silent body after 300 ms and wait 20 ms between attempts here
// (30 s and 2 / 5 / 10 s in real runs).
const FAST_DOWNLOAD_RETRIES = { SOGNI_AGENT_TEST_DOWNLOAD_STALL_MS: '300', SOGNI_AGENT_TEST_DOWNLOAD_BACKOFF_MS: '20' };

/** A media server whose `answer(requestNumber, req, res)` scripts each reply; it records Range and If-Range. */
async function withScriptedMediaServer(answer, fn) {
  const requests = [];
  const server = createServer((req, res) => {
    requests.push({ range: req.headers.range ?? null, ifRange: req.headers['if-range'] ?? null });
    answer(requests.length, req, res);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const origin = `http://127.0.0.1:${server.address().port}`;
  activeTestResultMediaOrigins.add(origin);
  try { await fn(`${origin}/result.mp4`, requests); }
  finally {
    activeTestResultMediaOrigins.delete(origin);
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  }
}

function patternBytes(size) {
  const bytes = Buffer.alloc(size);
  for (let i = 0; i < size; i++) bytes[i] = (i * 31 + 7) & 0xff;
  return bytes;
}

test('Pixal3D preserves original bytes and forwards all mesh controls without image defaults', () => {
  const source = createPngDimensionFixture(3100, 2070);
  const result = runCli(['--image-to-3d', source, '--mesh-faces', '12000', '--shape-resolution', '1536',
    '--texture-size', '1024', '--normal-map-size', '512', '--ao-map-size', '256', '--json']);
  assert.equal(result.exitCode, 0, result.stderr);
  const config = result.state.lastImageProject;
  assert.equal(config.modelId, 'pixal3d_int8_i23d');
  assert.deepEqual(Buffer.from(config.startingImage.data), readFileSync(source));
  assert.equal(config.positivePrompt, '');
  assert.equal(config.meshTargetFaces, 12000); assert.equal(config.shapeResolution, 1536);
  assert.equal(config.textureSize, 1024); assert.equal(config.normalMapSize, 512);
  assert.equal(config.ambientOcclusionSize, 256);
  for (const key of ['width', 'height', 'steps', 'guidance', 'sampler', 'scheduler', 'outputFormat', 'contextImages', 'seed']) assert.equal(config[key], undefined, key);
  const output = JSON.parse(result.stdout);
  assert.equal(output.type, 'model'); assert.equal(output.outputFormat, 'glb'); assert.equal(output.width, null);
});

test('Pixal3D multi-view sends each orbit view in its own field and any subset of them', () => {
  const front = createPngDimensionFixture(1024, 1024);
  const left = createPngDimensionFixture(1024, 1000);
  const back = createPngDimensionFixture(1000, 1024);
  const right = createPngDimensionFixture(1010, 1010);
  const all = runCli(['--image-to-3d', front, '--left-view', left, '--back-view', back, '--right-view', right,
    '--mesh-faces', '30000', '--json']);
  assert.equal(all.exitCode, 0, all.stderr);
  const config = all.state.lastImageProject;
  assert.equal(config.modelId, 'pixal3d_multiview_int8_i23d');
  assert.deepEqual(Buffer.from(config.startingImage.data), readFileSync(front));
  assert.deepEqual(Buffer.from(config.leftViewImage.data), readFileSync(left));
  assert.deepEqual(Buffer.from(config.backViewImage.data), readFileSync(back));
  assert.deepEqual(Buffer.from(config.rightViewImage.data), readFileSync(right));
  assert.equal(config.meshTargetFaces, 30000); assert.equal(config.positivePrompt, '');
  assert.equal(config.contextImages, undefined);
  const output = JSON.parse(all.stdout);
  assert.equal(output.model, 'pixal3d_multiview_int8_i23d');
  assert.deepEqual(output.orbitViews, { leftViewImage: left, backViewImage: back, rightViewImage: right });

  const backOnly = runCli(['--pixal3d', front, '--back-view', back, '-m', 'pixal3d_multiview_int8_i23d', '--json']);
  assert.equal(backOnly.exitCode, 0, backOnly.stderr);
  assert.equal(backOnly.state.lastImageProject.modelId, 'pixal3d_multiview_int8_i23d');
  assert.ok(backOnly.state.lastImageProject.backViewImage);
  assert.equal(backOnly.state.lastImageProject.leftViewImage, undefined);
  assert.equal(backOnly.state.lastImageProject.rightViewImage, undefined);

  const single = runCli(['--image-to-3d', front, '--json']);
  assert.equal(single.exitCode, 0, single.stderr);
  assert.equal(single.state.lastImageProject.modelId, 'pixal3d_int8_i23d');
  for (const key of ['leftViewImage', 'backViewImage', 'rightViewImage']) assert.equal(single.state.lastImageProject[key], undefined, key);
  assert.equal(JSON.parse(single.stdout).orbitViews, undefined);
});

test('Pixal3D orbit views are refused without the front view, on other modes, and on the single-view model', () => {
  for (const [args, message] of [
    [['--left-view', 'left.png'], '--left-view, --back-view and --right-view add views to --image-to-3d'],
    [['--video', '--back-view', 'back.png', 'a turntable'], '--left-view, --back-view and --right-view add views to --image-to-3d'],
    [['--remove-background', 'object.png', '--right-view', 'right.png'], '--left-view, --back-view and --right-view add views to --image-to-3d'],
    [['-m', 'pixal3d_multiview_int8_i23d', '--left-view', 'left.png'], 'Pixal3D multi-view requires --image-to-3d'],
    [['--image-to-3d', 'object.png', '-m', 'pixal3d_multiview_int8_i23d'], 'needs --left-view, --back-view and/or --right-view'],
    [['--image-to-3d', 'object.png', '--left-view', 'left.png', '-m', 'pixal3d_int8_i23d'], 'reconstructs from one image']
  ]) {
    const result = runCli([...args, '--json']);
    assert.equal(result.exitCode, 1, JSON.stringify(args));
    const payload = JSON.parse(result.stdout);
    assert.equal(payload.errorCode, 'INVALID_ARGUMENT', result.stdout);
    assert.ok(payload.error.includes(message), `${JSON.stringify(args)}: ${payload.error}`);
    assert.equal(result.state?.lastImageProject, undefined);
  }
});

test('BiRefNet offers a transparent cutout or a soft matte with source dimensions', () => {
  const source = createPngDimensionFixture(1170, 1630);
  for (const matte of [false, true]) {
    const result = runCli(['--remove-background', source, ...(matte ? ['--matte'] : []), '--json']);
    assert.equal(result.exitCode, 0, result.stderr);
    const config = result.state.lastImageProject;
    assert.equal(config.modelId, 'birefnet_image_background_removal_fp16');
    assert.equal(config.applyMask, !matte); assert.equal(config.outputFormat, 'png');
    assert.equal(config.sam3Prompt, undefined); assert.equal(config.positivePrompt, '');
    assert.deepEqual(Buffer.from(config.startingImage.data), readFileSync(source));
    const output = JSON.parse(result.stdout);
    assert.equal(output.width, 1170); assert.equal(output.height, 1630); assert.equal(output.applyMask, !matte);
  }
});

test('image utility controls reject conflicts and invalid inputs before connecting', () => {
  for (const args of [
    ['--image-to-3d', 'object.png', 'invent a castle'],
    ['--image-to-3d', 'object.png', '--shape-resolution', '1200'],
    ['--image-to-3d', 'object.png', '--mesh-faces', '4999'],
    ['--remove-background', 'object.png', '--matte', '--output-format', 'jpg'],
    ['--remove-background', 'object.png', '--image-to-3d', 'object.png'],
    ['--remove-background', 'object.png', '-n', '2'],
    ['--image-to-3d', 'object.png', '--video'],
    ['--image-to-3d', 'object.png', '-c', 'context.png'],
    ['--image-to-3d', 'object.png', '-o', 'wrong.png'],
    ['--image-to-3d', 'object.png', '--steps', '20'],
    ['--matte', 'anything'], ['--mesh-faces', '6000', 'anything'],
    ['-m', 'pixal3d_int8_i23d', 'anything']
  ]) {
    const result = runCli([...args, '--json']);
    assert.equal(result.exitCode, 1, JSON.stringify(args));
    assert.equal(JSON.parse(result.stdout).errorCode, 'INVALID_ARGUMENT', result.stdout);
    assert.equal(result.state?.lastImageProject, undefined);
    assert.equal(result.state?.clientConfigs, undefined);
  }
});

test('Qwen speech voice and design preserve literal scripts and use speech-only fields', () => {
  const script = 'Say {hello|goodbye}. Keep this 1080p video exactly 5 seconds long!';
  for (const mode of ['voice', 'design']) {
    const result = runCli(['--speech', '--speech-mode', mode, '--voice-description', 'Warm, calm delivery',
      '--language', 'english', '--speech-creativity', '0.7', '--output-format', 'flac', '--seed', '123', script, '--json']);
    assert.equal(result.exitCode, 0, result.stderr);
    const config = result.state.lastAudioProject;
    assert.equal(config.positivePrompt, script);
    assert.equal(config.modelId, mode === 'voice' ? 'qwen3_tts_1.7b_custom_voice_bf16' : 'qwen3_tts_1.7b_voice_design_bf16');
    assert.equal(config.instruct, 'Warm, calm delivery'); assert.equal(config.language, 'english');
    assert.equal(config.creativity, 0.7); assert.equal(config.seed, 123);
    assert.equal(config.speaker, mode === 'voice' ? 'serena' : undefined);
    for (const key of ['duration', 'steps', 'sampler', 'scheduler', 'width', 'guidance', 'shift', 'lyrics']) assert.equal(config[key], undefined, key);
    const output = JSON.parse(result.stdout);
    assert.equal(output.type, 'speech'); assert.equal(output.speechMode, mode);
    assert.equal(output.outputFormat, 'flac'); assert.equal(output.width, null); assert.equal(output.duration, undefined);
  }
});

test('Qwen speech clone forwards the original recording and known transcript', () => {
  const path = speechReferenceFixture();
  const result = runCli(['--speech', '--speech-mode', 'clone', '--voice-reference', path,
    '--voice-transcript', 'Known reference words.', 'New words.', '--json']);
  assert.equal(result.exitCode, 0, result.stderr);
  const config = result.state.lastAudioProject;
  assert.equal(config.modelId, 'qwen3_tts_1.7b_voice_clone_bf16');
  assert.deepEqual(Buffer.from(config.referenceAudio.data), readFileSync(path));
  assert.equal(config.referenceText, 'Known reference words.');
  assert.equal(config.speaker, undefined); assert.equal(config.instruct, undefined);
  assert.equal(config.outputFormat, 'wav');
});

test('Qwen speech forwards --no-filter in every mode and keeps the filter on by default', () => {
  const reference = speechReferenceFixture();
  for (const mode of ['voice', 'clone', 'design']) {
    for (const noFilter of [false, true]) {
      const result = runCli(['--speech', '--speech-mode', mode,
        ...(mode === 'clone' ? ['--voice-reference', reference, '--voice-transcript', 'Known words.'] : []),
        ...(mode === 'design' ? ['--voice-description', 'Warm, deep narrator'] : []),
        ...(noFilter ? ['--no-filter'] : []), 'Speak exactly these words.', '--json']);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.state.lastAudioProject.disableNSFWFilter, noFilter, `${mode}: noFilter=${noFilter}`);
      assert.equal(result.state.lastAudioProject.positivePrompt, 'Speak exactly these words.');
    }
  }
});

test('Qwen speech rejects missing and incompatible inputs', () => {
  for (const args of [
    ['--speech', '--speech-mode', 'clone'],
    ['--speech', '--speech-mode', 'design'],
    ['--speech', '--speech-mode', 'bogus'],
    ['--speech', '--speech-mode', 'clone', '--voice-reference', 'r.wav', '--speech-voice', 'ryan'],
    ['--speech', '--voice-reference', 'r.wav'],
    ['--speech', '--voice-transcript', 'words'],
    ['--speech', '--speech-voice', 'nobody'],
    ['--speech', '--language', 'en'],
    ['--speech', '--duration', '30'],
    ['--speech', '--music'],
    ['--speech', '--steps', '20'],
    ['--speech', '--speech-creativity', '3'],
    ['--speech-mode', 'voice'],
    ['--speech', '-m', 'minimax_music3'],
    ['--speech', '-o', 'speech.mp4']
  ]) {
    const result = runCli([...args, 'Read this.', '--json']);
    assert.equal(result.exitCode, 1, JSON.stringify(args));
    assert.equal(JSON.parse(result.stdout).errorCode, 'INVALID_ARGUMENT', result.stdout);
    assert.equal(result.state?.lastAudioProject, undefined);
  }
});

test('Qwen clone rejects a recording shorter than three seconds', () => {
  const result = runCli(['--speech', '--speech-mode', 'clone', '--voice-reference', speechReferenceFixture(1), 'New words.', '--json']);
  assert.equal(result.exitCode, 1);
  assert.match(JSON.parse(result.stdout).error, /3–30 second/);
  assert.equal(result.state.lastAudioProject, null);
});

test('Music 3 uses current shared defaults and preserves lyrics', () => {
  const result = runCli(['--music', '-m', 'music3', '--lyrics', '[Intro]\n[Verse]\n[Outro]', 'instrumental jazz in C major at 100 BPM', '--json']);
  assert.equal(result.exitCode, 0, result.stderr);
  const config = result.state.lastAudioProject;
  assert.equal(config.modelId, 'minimax_music3'); assert.equal(config.duration, 60);
  assert.equal(config.steps, 30); assert.equal(config.guidance, 1.7);
  assert.equal(config.sampler, 'euler'); assert.equal(config.scheduler, 'simple');
  assert.equal(config.shift, undefined); assert.equal(config.lyrics, '[Intro]\n[Verse]\n[Outro]');
});

test('Music 3 rejects unsupported controls and duration above 300 seconds', () => {
  for (const args of [['--duration', '301'], ['--music-shift', '3'], ['--bpm', '100'], ['--timesig', '4'], ['--language', 'en'], ['--composer-mode'], ['--guidance', '6']]) {
    const result = runCli(['--music', '-m', 'minimax_music3', ...args, 'music', '--json']);
    assert.equal(result.exitCode, 1, result.stderr);
    assert.equal(JSON.parse(result.stdout).errorCode, 'INVALID_ARGUMENT');
    assert.equal(result.state?.lastAudioProject, undefined);
  }
  const result = runCli(['--music', '-m', 'music3', '--duration', '300', 'music', '--json']);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.state.lastAudioProject.lyrics, MUSIC3_SKELETON);
});

test('Pixal3D saves binary GLB and rejects invalid artifacts and HTTP errors', async () => {
  const source = createPngDimensionFixture(512, 512);
  const output = join(mkdtempSync(join(tmpdir(), 'sogni-glb-')), 'object.glb');
  const json = Buffer.from('{"asset":{"version":"2.0"}} ');
  const glb = Buffer.alloc(20 + json.length);
  glb.write('glTF'); glb.writeUInt32LE(2, 4); glb.writeUInt32LE(glb.length, 8);
  glb.writeUInt32LE(json.length, 12); glb.writeUInt32LE(0x4e4f534a, 16); json.copy(glb, 20);
  await withMediaResult(glb, async url => {
    const result = await runCliAsync(['--image-to-3d', source, '-o', output, '--json'], { SOGNI_AGENT_TEST_RESULT_URL: url });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(readFileSync(output), glb);
    assert.deepEqual(JSON.parse(result.stdout).localPaths, [output]);
  });
  await withMediaResult(Buffer.from('<html>error</html>'), async url => {
    const result = await runCliAsync(['--image-to-3d', source, '-o', output, '--json'], { SOGNI_AGENT_TEST_RESULT_URL: url });
    assert.equal(result.exitCode, 1); assert.match(JSON.parse(result.stdout).error, /invalid GLB/);
    assert.deepEqual(readFileSync(output), glb);
  });
  await withMediaResult(Buffer.from('Unavailable'), async url => {
    const result = await runCliAsync(['--image-to-3d', source, '-o', output, '--json'], { SOGNI_AGENT_TEST_RESULT_URL: url, ...FAST_DOWNLOAD_RETRIES });
    assert.equal(result.exitCode, 1); assert.match(JSON.parse(result.stdout).error, /HTTP 503/);
  }, 503);
});

test('Qwen speech batch downloads every result to a distinct local file', async () => {
  const bytes = readFileSync(speechReferenceFixture());
  const output = join(mkdtempSync(join(tmpdir(), 'sogni-speech-batch-')), 'speech.wav');
  await withMediaResult(bytes, async url => {
    const result = await runCliAsync(['--speech', '-n', '2', '-o', output, 'Read this.', '--json'], { SOGNI_AGENT_TEST_RESULT_URL: url });
    assert.equal(result.exitCode, 0, result.stderr);
    const paths = JSON.parse(result.stdout).localPaths;
    assert.deepEqual(paths, [output, output.replace('.wav', '-2.wav')]);
    for (const path of paths) assert.deepEqual(readFileSync(path), bytes);
  });
});

// These probes must terminate even if a download regression leaves a child or
// HTTP response open. A deadline kill is a failed probe, never an expected exit.
async function boundedDownloadCli(args, env) {
  let timer;
  let timedOut = false;
  let signal = null;
  try {
    const result = await runCliAsync(args, env, { onSpawn(child) {
      timer = setTimeout(() => { timedOut = true; child.kill('SIGKILL'); }, 15_000);
      child.once('exit', (_code, endedBy) => { signal = endedBy; });
    } });
    assert.equal(timedOut, false, 'download probe exceeded its own deadline');
    assert.equal(signal, null, 'download probe was killed');
    return result;
  } finally { clearTimeout(timer); }
}

for (const mode of ['declared', 'chunked', 'compressed']) {
  test(`opt-in result download budget refuses an oversized ${mode} response and preserves existing files`, { timeout: 30_000 }, async () => {
    const dir = mkdtempSync(join(tmpdir(), 'sogni-result-budget-'));
    const output = join(dir, 'clip.mp4');
    writeFileSync(output, 'existing');
    const body = Buffer.alloc(4096, 120);
    const encoded = gzipSync(body);
    assert.ok(encoded.length < 128);
    try {
      await withScriptedMediaServer((_number, _req, res) => {
        if (mode === 'declared') { res.writeHead(200, { 'content-length': body.length }); res.end(body); }
        if (mode === 'chunked') { res.writeHead(200, { 'transfer-encoding': 'chunked' }); res.end(body); }
        if (mode === 'compressed') { res.writeHead(200, { 'content-encoding': 'gzip', 'content-length': encoded.length }); res.end(encoded); }
      }, async (url, requests) => {
        const result = await boundedDownloadCli([...VIDEO_ARGS, '-o', output, '--json', 'a slow pan'], {
          SOGNI_AGENT_TEST_RESULT_URL: `${url}?signature=fixture-secret`, SOGNI_RESULT_DOWNLOAD_MAX_BYTES: '128', ...FAST_DOWNLOAD_RETRIES,
        });
        assert.equal(result.exitCode, 1, result.stderr);
        const payload = JSON.parse(result.stdout);
        assert.equal(payload.errorCode, 'RESULT_DOWNLOAD_LIMIT');
        assert.equal(payload.retryable, false);
        assert.match(payload.hint, /Do not render it again/);
        assert.ok(payload.errorDetails.resultCommands.some(command => command.includes('--result')));
        assert.ok(!result.stdout.includes('fixture-secret'));
        assert.equal(requests.length, 1, 'a byte-limit refusal must not retry');
        assert.equal(readFileSync(output, 'utf8'), 'existing');
        assert.deepEqual(readdirSync(dir), ['clip.mp4']);
      });
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
}

test('opt-in result download budget accepts the exact decoded byte limit', { timeout: 30_000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'sogni-result-budget-exact-'));
  const output = join(dir, 'clip.mp4');
  const body = patternBytes(1024);
  try {
    await withMediaResult(body, async (url) => {
      const result = await boundedDownloadCli([...VIDEO_ARGS, '-o', output, '--json', 'pan'], {
        SOGNI_AGENT_TEST_RESULT_URL: url, SOGNI_RESULT_DOWNLOAD_MAX_BYTES: String(body.length),
      });
      assert.equal(result.exitCode, 0, result.stderr);
      assert.deepEqual(readFileSync(output), body);
    });
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('opt-in result download budget is shared by every result in a batch', { timeout: 30_000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'sogni-result-budget-batch-'));
  const output = join(dir, 'speech.wav');
  const body = patternBytes(1024);
  try {
    await withMediaResult(body, async (url) => {
      const result = await boundedDownloadCli(['--speech', '-n', '2', '-o', output, 'Read this.', '--json'], {
        SOGNI_AGENT_TEST_RESULT_URL: url, SOGNI_RESULT_DOWNLOAD_MAX_BYTES: '1536',
      });
      assert.equal(result.exitCode, 1, result.stderr);
      assert.equal(JSON.parse(result.stdout).errorCode, 'RESULT_DOWNLOAD_LIMIT');
      assert.deepEqual(readFileSync(output), body);
      assert.deepEqual(readdirSync(dir), ['speech.wav']);
    });
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('opt-in result download budget also counts bytes discarded by a full retry', { timeout: 30_000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'sogni-result-budget-retry-'));
  const output = join(dir, 'clip.mp4');
  try {
    await withScriptedMediaServer((number, _req, res) => {
      res.writeHead(200, { 'transfer-encoding': 'chunked', 'accept-ranges': 'none' });
      res.write(Buffer.alloc(1024));
      if (number > 1) res.end();
    }, async (url, requests) => {
      const result = await boundedDownloadCli([...VIDEO_ARGS, '-o', output, '--json', 'pan'], {
        SOGNI_AGENT_TEST_RESULT_URL: url, SOGNI_RESULT_DOWNLOAD_MAX_BYTES: '1536', ...FAST_DOWNLOAD_RETRIES,
      });
      assert.equal(result.exitCode, 1, result.stderr);
      assert.equal(JSON.parse(result.stdout).errorCode, 'RESULT_DOWNLOAD_LIMIT');
      assert.equal(requests.length, 2);
      assert.deepEqual(readdirSync(dir), []);
    });
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

for (const value of ['-1', '1.5', 'unlimited', '9007199254740992']) {
  test(`opt-in result download budget rejects invalid configuration ${value} before rendering`, () => {
    const result = runCli(['--json', 'fox'], { SOGNI_RESULT_DOWNLOAD_MAX_BYTES: value });
    assert.equal(result.exitCode, 1, result.stderr);
    assert.equal(JSON.parse(result.stdout).errorCode, 'INVALID_ARGUMENT');
    assert.equal(result.state?.lastImageProject, undefined);
  });
}

async function budgetProtocolCli(args, envOverrides, answer) {
  const { env, statePath, loaderPath, cliPath } = prepareCliRun(envOverrides);
  const child = spawn(process.execPath, ['--loader', loaderPath, cliPath, '--result-download-budget-stdio', ...args], {
    env, stdio: ['pipe', 'pipe', 'pipe'],
  });
  let timedOut = false;
  let failure;
  const timer = setTimeout(() => { timedOut = true; child.kill('SIGKILL'); }, 15_000);
  let stdout = '';
  let stderr = '';
  let pending = '';
  child.stdout.setEncoding('utf8');
  child.stderr.setEncoding('utf8');
  child.stdout.on('data', chunk => { stdout += chunk; });
  child.stdin.on('error', error => { failure = error; child.kill('SIGKILL'); });
  child.stderr.on('data', chunk => {
    stderr += chunk;
    pending += chunk;
    for (;;) {
      const end = pending.indexOf('\n');
      if (end < 0) break;
      const line = pending.slice(0, end);
      pending = pending.slice(end + 1);
      if (!line.startsWith('SOGNI_DOWNLOAD_BUDGET_V1 ')) continue;
      try {
        const request = JSON.parse(line.slice('SOGNI_DOWNLOAD_BUDGET_V1 '.length));
        const reply = answer(request);
        if (reply === null) child.stdin.end();
        else child.stdin.write(JSON.stringify(reply) + '\n');
      } catch (error) { failure = error; child.kill('SIGKILL'); }
    }
  });
  try {
    const result = await new Promise((resolve, reject) => {
      child.once('error', reject);
      child.once('close', (exitCode, signal) => resolve({ exitCode, signal, stdout, stderr, state: readTestState(statePath) }));
    });
    if (failure) throw failure;
    assert.equal(timedOut, false, 'storage protocol probe exceeded its own deadline');
    assert.equal(result.signal, null, 'storage protocol probe was killed');
    return result;
  } finally { clearTimeout(timer); }
}

for (const mode of ['allow', 'deny', 'wrong-id', 'closed']) {
  test(`host result download budget ${mode}: writes only after a matching storage grant`, { timeout: 30_000 }, async () => {
    const dir = mkdtempSync(join(tmpdir(), 'sogni-result-grants-'));
    const output = join(dir, 'clip.mp4');
    const body = patternBytes(128 * 1024);
    let granted = 0;
    let requests = 0;
    try {
      await withMediaResult(body, async (url) => {
        const result = await budgetProtocolCli([...VIDEO_ARGS, '-o', output, '--json', 'pan'], {
          SOGNI_AGENT_TEST_RESULT_URL: url, SOGNI_RESULT_DOWNLOAD_MAX_BYTES: String(body.length),
        }, ({ id, bytes }) => {
          assert.equal(id, ++requests);
          assert.ok(Number.isSafeInteger(bytes) && bytes > 0);
          const part = readdirSync(dir).find(name => name.endsWith('.part'));
          assert.ok(part, 'the current attempt owns a partial file');
          assert.ok(statSync(join(dir, part)).size <= granted, 'ungranted bytes reached disk');
          if (mode === 'closed') return null;
          if (mode === 'wrong-id') return { id: id + 1, allowed: true };
          if (mode === 'allow') granted += bytes;
          return { id, allowed: mode === 'allow' };
        });
        assert.ok(requests > 0, 'the CLI must request storage');
        if (mode === 'allow') {
          assert.equal(result.exitCode, 0, result.stderr);
          assert.equal(granted, body.length);
          assert.deepEqual(readFileSync(output), body);
        } else {
          assert.equal(result.exitCode, 1, result.stderr);
          const payload = JSON.parse(result.stdout);
          assert.equal(payload.errorCode, mode === 'deny' ? 'RESULT_DOWNLOAD_STORAGE_FULL' : 'RESULT_DOWNLOAD_BUDGET_UNAVAILABLE');
          assert.equal(payload.retryable, false);
          assert.ok(payload.errorDetails.resultCommands.some(command => command.includes('--result')));
          assert.deepEqual(readdirSync(dir), []);
        }
      });
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
}

// 2026-11-20: media.sogni.ai trickled two finished videos, "Video 1/1 completed" then waited
// 5+ minutes with no timeout, and `--result -o` fetches of them ended "Error: terminated".
test('a result download that stalls mid-body times out and resumes with a Range request', async () => {
  const body = patternBytes(96 * 1024);
  const cut = 40 * 1024;
  const dir = mkdtempSync(join(tmpdir(), 'sogni-download-resume-'));
  const output = join(dir, 'clip.mp4');
  await withScriptedMediaServer((requestNumber, req, res) => {
    if (requestNumber === 1) {
      res.writeHead(200, { 'content-length': body.length, 'accept-ranges': 'bytes', etag: '"v1"' });
      res.write(body.subarray(0, cut)); // and then nothing more
      return;
    }
    const start = Number(/^bytes=(\d+)-$/.exec(req.headers.range)[1]);
    res.writeHead(206, { 'content-length': body.length - start, 'content-range': `bytes ${start}-${body.length - 1}/${body.length}` });
    res.end(body.subarray(start));
  }, async (url, requests) => {
    const result = await runCliAsync([...VIDEO_ARGS, '-o', output, '--json', 'a slow pan'], { SOGNI_AGENT_TEST_RESULT_URL: url, ...FAST_DOWNLOAD_RETRIES });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(readFileSync(output), body);
    assert.deepEqual(JSON.parse(result.stdout).localPaths, [output]);
    assert.deepEqual(requests, [{ range: null, ifRange: null }, { range: `bytes=${cut}-`, ifRange: '"v1"' }]);
    assert.match(result.stderr, /Result download from 127\.0\.0\.1:\d+ stalled with no data for 300 ms at 40,960 of 98,304 bytes; retrying in 20 ms \(attempt 2 of 4, resuming where it stopped\)\./);
    assert.deepEqual(readdirSync(dir), ['clip.mp4']);
  });
});

test('a result download that never recovers stops after 3 retries and names the --result command', async () => {
  const body = patternBytes(64 * 1024);
  const step = 10 * 1024;
  const dir = mkdtempSync(join(tmpdir(), 'sogni-download-fail-'));
  const output = join(dir, 'clip.mp4');
  // Every attempt sends 10 KB more, then goes silent.
  await withScriptedMediaServer((requestNumber, req, res) => {
    const start = req.headers.range ? Number(/^bytes=(\d+)-$/.exec(req.headers.range)[1]) : 0;
    res.writeHead(start ? 206 : 200, {
      'content-length': body.length - start,
      'accept-ranges': 'bytes',
      etag: '"v9"',
      ...(start ? { 'content-range': `bytes ${start}-${body.length - 1}/${body.length}` } : {})
    });
    res.write(body.subarray(start, start + step));
  }, async (url, requests) => {
    const result = await runCliAsync(['--result', 'proj-9', '-o', output, '--json'], {
      SOGNI_AGENT_TEST_GET_RESULT_JSON: JSON.stringify({
        id: 'proj-9', status: 'completed', finished: true, modelId: 'minimax-h3-ref2va-fp8_r2v',
        jobs: [{ id: 'IMG-1', status: 'completed', kind: 'video', url }]
      }),
      ...FAST_DOWNLOAD_RETRIES
    });
    assert.equal(result.exitCode, 1, result.stderr);
    const payload = JSON.parse(result.stdout.trim().split('\n').pop());
    assert.equal(payload.success, false);
    assert.equal(payload.errorCode, 'RESULT_DOWNLOAD_FAILED');
    assert.equal(payload.errorType, 'PROVIDER_TIMEOUT');
    assert.equal(payload.retryable, true);
    assert.equal(payload.error, `Could not download the result from ${new URL(url).host}: 4 attempts failed, the last one stalled with no data for 300 ms, ` +
      `with 40,960 of 65,536 bytes received. The render finished and stays on Sogni; fetch it later with: sogni-agent --result proj-9 -o ${output}`);
    assert.equal(payload.hint, 'Do not render it again. Fetching the result later with --result costs nothing.');
    assert.deepEqual(payload.errorDetails.resultCommands, [`sogni-agent --result proj-9 -o ${output}`]);
    assert.equal(payload.errorDetails.bytesReceived, 40960);
    assert.deepEqual(requests.map(request => request.range), [null, 'bytes=10240-', 'bytes=20480-', 'bytes=30720-']);
    assert.equal(result.stderr.match(/; retrying in 20 ms/g).length, 3);
    assert.deepEqual(readdirSync(dir), []);
  });
});

test('a result download from a server without range support restarts cleanly', async () => {
  const body = patternBytes(80 * 1024);
  const dir = mkdtempSync(join(tmpdir(), 'sogni-download-restart-'));
  const output = join(dir, 'image.png');
  // No Accept-Ranges, and a Range request still gets the whole file with 200.
  await withScriptedMediaServer((requestNumber, _req, res) => {
    res.writeHead(200, { 'content-length': body.length, etag: '"v2"' });
    if (requestNumber === 1) res.write(body.subarray(0, 30 * 1024));
    else res.end(body);
  }, async (url, requests) => {
    const result = await runCliAsync(['--json', '-o', output, 'A glowing amber figure'], { SOGNI_AGENT_TEST_RESULT_URL: url, ...FAST_DOWNLOAD_RETRIES });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(readFileSync(output), body);
    assert.deepEqual(requests.map(request => request.range), [null, 'bytes=30720-']);
    assert.deepEqual(readdirSync(dir), ['image.png']);
  });

  // A server that rules ranges out is not sent one.
  await withScriptedMediaServer((requestNumber, _req, res) => {
    res.writeHead(200, { 'content-length': body.length, 'accept-ranges': 'none' });
    if (requestNumber === 1) res.write(body.subarray(0, 30 * 1024));
    else res.end(body);
  }, async (url, requests) => {
    const result = await runCliAsync(['--json', '-o', output, 'A glowing amber figure'], { SOGNI_AGENT_TEST_RESULT_URL: url, ...FAST_DOWNLOAD_RETRIES });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(readFileSync(output), body);
    assert.deepEqual(requests.map(request => request.range), [null, null]);
    assert.match(result.stderr, /stalled with no data for 300 ms at 30,720 of 81,920 bytes; retrying in 20 ms \(attempt 2 of 4\)\./);
  });
});

test('a result download with no ETag or Last-Modified restarts from zero instead of splicing a Range', async () => {
  const body = patternBytes(72 * 1024);
  const dir = mkdtempSync(join(tmpdir(), 'sogni-download-novalidator-'));
  const output = join(dir, 'clip.mp4');
  // Ranges are advertised, but nothing proves a resumed body is the same object.
  await withScriptedMediaServer((requestNumber, _req, res) => {
    res.writeHead(200, { 'content-length': body.length, 'accept-ranges': 'bytes' });
    if (requestNumber === 1) res.write(body.subarray(0, 24 * 1024));
    else res.end(body);
  }, async (url, requests) => {
    const result = await runCliAsync([...VIDEO_ARGS, '-o', output, '--json', 'a slow pan'], { SOGNI_AGENT_TEST_RESULT_URL: url, ...FAST_DOWNLOAD_RETRIES });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(readFileSync(output), body);
    assert.deepEqual(requests, [{ range: null, ifRange: null }, { range: null, ifRange: null }]);
    assert.match(result.stderr, /retrying in 20 ms \(attempt 2 of 4\)\./);
    assert.doesNotMatch(result.stderr, /resuming where it stopped/);
    assert.deepEqual(readdirSync(dir), ['clip.mp4']);
  });
});

test('a result download refused with 404 reports the host and status, never the presigned URL', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'sogni-download-404-'));
  const output = join(dir, 'clip.mp4');
  await withScriptedMediaServer((_requestNumber, _req, res) => {
    res.writeHead(404, { 'content-type': 'text/plain' });
    res.end('not found');
  }, async (url, requests) => {
    const signed = `${url}?verify=SIGNED-SECRET-123`;
    const result = await runCliAsync(['--result', 'proj-4', '-o', output, '--json'], {
      SOGNI_AGENT_TEST_GET_RESULT_JSON: JSON.stringify({
        id: 'proj-4', status: 'completed', finished: true, modelId: 'minimax-h3-ref2va-fp8_r2v',
        jobs: [{ id: 'VID-1', status: 'completed', kind: 'video', url: signed }]
      }),
      ...FAST_DOWNLOAD_RETRIES
    });
    assert.equal(result.exitCode, 1, result.stderr);
    const payload = JSON.parse(result.stdout.trim().split('\n').pop());
    assert.equal(payload.success, false);
    assert.equal(payload.errorDetails.host, new URL(url).host);
    assert.equal(payload.errorDetails.status, 404);
    assert.equal('url' in payload.errorDetails, false);
    assert.equal(result.stdout.includes('SIGNED-SECRET-123'), false);
    assert.equal(requests.length, 1, 'a 404 is not retried');
    assert.deepEqual(readdirSync(dir), []);
  });
});

test('SIGTERM during a result download removes the in-flight .part file', async () => {
  const body = patternBytes(64 * 1024);
  const dir = mkdtempSync(join(tmpdir(), 'sogni-download-signal-'));
  const output = join(dir, 'clip.mp4');
  let child = null;
  await withScriptedMediaServer((_requestNumber, _req, res) => {
    res.writeHead(200, { 'content-length': body.length, 'accept-ranges': 'bytes', etag: '"v3"' });
    res.write(body.subarray(0, 16 * 1024)); // then hold the connection open
  }, async (url, requests) => {
    const run = runCliAsync([...VIDEO_ARGS, '-o', output, '--json', 'a slow pan'], {
      SOGNI_AGENT_TEST_RESULT_URL: url, SOGNI_AGENT_TEST_DOWNLOAD_STALL_MS: '20000', SOGNI_AGENT_TEST_DOWNLOAD_BACKOFF_MS: '20'
    }, { onSpawn: (spawned) => { child = spawned; } });
    for (let waited = 0; !readdirSync(dir).some(name => name.endsWith('.part')) && waited < 15000; waited += 50) {
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    assert.ok(readdirSync(dir).some(name => name.endsWith('.part')), 'the download had started writing its .part file');
    await new Promise(resolve => setTimeout(resolve, 200));
    child.kill('SIGTERM');
    const result = await run;
    assert.equal(result.exitCode, 143, result.stderr);
    assert.equal(requests.length, 1);
    assert.deepEqual(readdirSync(dir), [], 'no .part file and no partial output left behind');
  });
});


test('personal LoRA management uses authenticated REST and preserves the import consent', async () => {
  await withTestApiServer(async (apiBaseUrl, requests) => {
    const env = { SOGNI_API_KEY: 'test-api-key', SOGNI_ALLOW_UNSAFE_API_BASE_URL: '1' };
    for (const flags of [
      ['--list-personal-loras'],
      ['--get-personal-lora', 'personal-test'],
      ['--import-lora', 'https://huggingface.co/author/model/resolve/main/style.safetensors', '--personal-lora-name', 'My style', '--personal-lora-model', 'krea2_turbo_fp8_scaled', '--confirm-lora-rights'],
      ['--remove-personal-lora', 'personal-test'],
    ]) {
      const result = await runCliAsync([...flags, '--api-base-url', apiBaseUrl], env);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(JSON.parse(result.stdout).success, true);
    }
    const calls = requests.filter(r => r.url.startsWith('/v1/loras/personal'));
    assert.deepEqual(calls.map(r => r.method), ['GET', 'GET', 'POST', 'DELETE']);
    assert.ok(calls.every(r => r.headers.authorization === 'Bearer test-api-key' || r.headers['api-key'] === 'test-api-key'));
    assert.deepEqual(calls[2].body, { url: 'https://huggingface.co/author/model/resolve/main/style.safetensors', name: 'My style', modelId: 'krea2_turbo_fp8_scaled', rightsConfirmed: true });
  });
});

test('a 429 from the hosted API surfaces its Retry-After as RATE_LIMITED', async () => {
  const server = createServer((req, res) => {
    res.statusCode = 429;
    res.setHeader('Retry-After', '300');
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ error: 'Too Many Requests' }));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    const result = await runCliAsync(['--get-personal-lora', 'personal-test', '--api-base-url', `http://127.0.0.1:${server.address().port}`, '--json'], {
      SOGNI_API_KEY: 'test-api-key', SOGNI_ALLOW_UNSAFE_API_BASE_URL: '1'
    });
    assert.equal(result.exitCode, 1);
    const output = JSON.parse(result.stdout.trim().split('\n').pop());
    assert.equal(output.errorType, 'RATE_LIMITED');
    assert.equal(output.metadata.retryAfterSeconds, 300);
    assert.match(output.error, /Wait 300 seconds/);
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
});

test('personal LoRA import requires explicit rights confirmation before sending a request', () => {
  const result = runCli(['--import-lora', 'https://huggingface.co/author/model/resolve/main/style.safetensors', '--personal-lora-name', 'My style', '--personal-lora-model', 'krea2_turbo_fp8_scaled']);
  assert.notEqual(result.exitCode, 0);
  assert.match(result.stderr, /confirm-lora-rights/);
});

test('personal video LoRAs use authenticated catalog compatibility and default strengths', async () => {
  await withTestApiServer(async (apiBaseUrl, requests) => {
    const env = { ...H3_LORA_ENV, SOGNI_API_KEY: 'test-api-key', SOGNI_ALLOW_UNSAFE_API_BASE_URL: '1' };
    const result = await runCliAsync(['--video', '-m', 'minimax-h3-t2v', '--lora', 'personal-test', '--no-filter', '--api-base-url', apiBaseUrl, 'a slow push-in'], env);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(result.state.lastVideoProject.loras, ['personal-test']);
    assert.deepEqual(result.state.lastVideoProject.loraStrengths, [0.8]);
    assert.ok(requests.some(r => r.url === '/v1/loras/personal/catalog'));
    const incompatible = await runCliAsync(['--video', '--ref', SCREENSHOT_FIXTURE, '-m', 'minimax-h3-i2v', '--lora', 'personal-test', '--no-filter', '--api-base-url', apiBaseUrl, 'a slow push-in'], env);
    assert.notEqual(incompatible.exitCode, 0);
    assert.match(incompatible.stderr, /not published for model/);
  });
});

test('personal catalog discovery is opt-in and merges model-filtered public results', async () => {
  await withTestApiServer(async (apiBaseUrl, requests) => {
    const env = { ...H3_LORA_ENV, SOGNI_API_KEY: 'test-api-key', SOGNI_ALLOW_UNSAFE_API_BASE_URL: '1' };
    const publicOnly = await runCliAsync(['--list-loras', '--api-base-url', apiBaseUrl], env);
    assert.equal(publicOnly.exitCode, 0, publicOnly.stderr);
    assert.equal(requests.filter(r => r.url.includes('/loras/personal')).length, 0);
    const combined = await runCliAsync(['--list-loras', '--include-personal-loras', '--api-base-url', apiBaseUrl], env);
    assert.equal(combined.exitCode, 0, combined.stderr);
    assert.match(combined.stdout, /personal-test/);
    assert.match(combined.stdout, /h3-realism-people/);
  });
});


test('personal image LoRAs use library defaults and require the requested model', async () => {
  await withTestApiServer(async (apiBaseUrl) => {
    const env = { ...H3_LORA_ENV, SOGNI_API_KEY: 'test-api-key', SOGNI_ALLOW_UNSAFE_API_BASE_URL: '1' };
    const result = await runCliAsync(['-m', 'krea2_turbo_fp8_scaled', '--lora', 'personal-test', '--no-filter', '--api-base-url', apiBaseUrl, 'a glass cube'], env);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(result.state.lastImageProject.loras, ['personal-test']);
    assert.deepEqual(result.state.lastImageProject.loraStrengths, [0.8]);
    const incompatible = await runCliAsync(['-m', 'z_image_turbo_bf16', '--lora', 'personal-test', '--no-filter', '--api-base-url', apiBaseUrl, 'a glass cube'], env);
    assert.notEqual(incompatible.exitCode, 0);
    assert.match(incompatible.stderr, /not ready or compatible/);
  });
});

test('personal MiniMax LoRAs reach every audio workflow with their requested strength', async () => {
  await withTestApiServer(async (apiBaseUrl) => {
    const env = { ...H3_LORA_ENV, SOGNI_API_KEY: 'test-api-key', SOGNI_ALLOW_UNSAFE_API_BASE_URL: '1' };
    const audio = h3AudioFixture();
    for (const stage of ['', '-2stage']) {
      for (const [mode, frames] of [
        ['a2v', []],
        ['ia2v', ['--ref', SCREENSHOT_FIXTURE]],
        ['flfa2v', ['--ref', SCREENSHOT_FIXTURE, '--ref-end', SCREENSHOT_FIXTURE]],
      ]) {
        const result = await runCliAsync([
          '--video', '-m', `minimax-h3-fasth3-${mode}-turbo${stage}`, ...frames,
          '--ref-audio', audio, '--lora', 'personal-test', '--lora-strength', '0.6',
          '--no-filter', '--api-base-url', apiBaseUrl, 'A dancer follows the beat.',
        ], env);
        assert.equal(result.exitCode, 0, result.stderr);
        assert.deepEqual(result.state.lastVideoProject.loras, ['personal-test']);
        assert.deepEqual(result.state.lastVideoProject.loraStrengths, [0.6]);
      }
    }
  });
});

test('a prompt-stated aspect keeps its orientation when --target-resolution sets the size', () => {
  const prompt = 'A 9:16 portrait shot. A dancer spins.';
  for (const { args, width, height } of [
    { args: ['-m', 'minimax-h3-fasth3-t2v-turbo-2stage', '--target-resolution', '1080'], width: 544, height: 960 },
    { args: ['-m', 'minimax-h3-fasth3-t2v-turbo-2stage', '--target-resolution', '720'], width: 384, height: 672 },
    { args: ['-m', 'minimax-h3-r2v-2stage', '-c', SCREENSHOT_FIXTURE, '--target-resolution', '1080'], width: 544, height: 960 },
    { args: ['-m', 'minimax-h3-fasth3-t2v-turbo', '--target-resolution', '544'], width: 544, height: 960 },
    { args: ['-m', 'ltx25-t2v', '--target-resolution', '720'], width: 704, height: 1280 },
  ]) {
    const run = runCli(['--video', ...args, args.includes('-c') ? `${prompt} Use <Picture 1>.` : prompt]);
    assert.equal(run.exitCode, 0, run.stderr);
    const project = run.state.lastVideoProject;
    assert.deepEqual([project.width, project.height], [width, height], args.join(' '));
  }
});

for (const model of ['gpt-image-2.6-sunburst', 'gpt-image-2.6-flare']) {
  test(`GPT Image 2.6 CLI preserves ${model} GIF options`, () => {
    const { exitCode, state, stderr } = runCli(['-m', model, '--output-format', 'gif', '--width', '320', '--height', '320', '--image-quality', 'medium', '--image-complexity', 'low', '--image-frame-count', '8', '--image-frame-duration-ms', '250', 'A lantern sways and returns to its starting pose.']);
    assert.equal(exitCode, 0, stderr);
    assert.equal(state.lastImageProject.modelId, model);
    assert.equal(state.lastImageProject.outputFormat, 'gif');
    assert.equal(state.lastImageProject.width, 320);
    assert.equal(state.lastImageProject.gptImageFrameCount, 8);
    assert.equal(state.lastImageProject.gptImageFrameDurationMs, 250);
    assert.equal(state.lastImageProject.gptImageComplexity, 'low');
  });
  test(`GPT Image 2.6 CLI forwards ordered references for ${model} GIF edits`, () => {
    const { exitCode, state, stderr } = runCli(['-m', model, '--output-format', 'gif', '-c', SCREENSHOT_FIXTURE, '-c', SCREENSHOT_FIXTURE, '--width', '320', '--height', '320', '--image-frame-count', '8', '--image-frame-duration-ms', '250', 'Animate the reference character in a seamless loop.']);
    assert.equal(exitCode, 0, stderr);
    assert.equal(state.lastImageProject.modelId, model);
    assert.equal(state.lastImageProject.outputFormat, 'gif');
    assert.equal(state.lastImageProject.contextImages.length, 2);
    assert.equal(state.lastImageProject.gptImageFrameCount, 8);
    assert.equal(state.lastImageProject.gptImageFrameDurationMs, 250);
  });
  for (const extra of [['--image-mask', SCREENSHOT_FIXTURE], ['--image-markup-url', 'https://example.test/markup.png']]) {
    test(`GPT Image 2.6 CLI refuses ${extra[0]} for ${model} GIF edits`, () => {
      const { exitCode, state, stderr } = runCli(['-m', model, '--output-format', 'gif', '-c', SCREENSHOT_FIXTURE, ...extra, 'Animate the reference character.']);
      assert.equal(exitCode, 1);
      assert.match(stderr, /GIF output cannot combine with masks or markup/);
      assert.equal(state?.lastImageProject ?? null, null);
    });
  }
}
test('GPT Image 2.6 CLI chooses a valid default GIF frame size', () => {
  const { exitCode, state, stderr } = runCli(['-m', 'gpt-image-2.6-flare', '--output-format', 'gif', 'A lantern sways in a loop.']);
  assert.equal(exitCode, 0, stderr);
  assert.equal(state.lastImageProject.width, 896);
  assert.equal(state.lastImageProject.height, 896);
});

// --- --quote, --receipt, --progress-events -------------------------------------------

const FLAGLESS_RENDER_OUTPUTS = JSON.parse(readFileSync(join(process.cwd(), 'test', 'fixtures', 'flagless-render-outputs.json'), 'utf8'));
const QUOTED_ESTIMATE = JSON.stringify({
  token: '1.6', spark: '1.6', sogni: '0.08', usd: '0.008',
  estimatedRenderSeconds: 6.6, estimatedTotalSeconds: 16.6, dailyFairUsePct: 0.1
});
const UNLIMITED_SUBSCRIPTION = JSON.stringify({ active: true, status: 'active', tier: 'unlimited', frontierDiscountBps: 500 });
const PLAN_PAID_RECORD = JSON.stringify({
  'proj-1': {
    id: 'proj-1', status: 'completed', finished: true, paymentModel: 'subscription', tokenType: 'spark',
    costActual: { costInRenderSec: '10', costInUSD: '0.1', costInToken: '20.67', costInSpark: '20.67', costInSogni: '1.2' }
  }
});

function sogniEventLines(stderr) {
  return stderr.split('\n').filter((line) => line.startsWith('SOGNI_EVENT ')).map((line) => JSON.parse(line.slice('SOGNI_EVENT '.length)));
}

test('without the new flags an image and a video run print exactly what they printed before', () => {
  for (const [name, expected] of Object.entries(FLAGLESS_RENDER_OUTPUTS)) {
    const { exitCode, stdout, stderr } = runCli(expected.args);
    assert.equal(exitCode, expected.exitCode, name);
    assert.equal(stdout, expected.stdout, name);
    assert.equal(stderr, expected.stderr, name);
  }
});

test('--quote prices the image the run would submit and submits nothing', () => {
  const { exitCode, stdout, state } = runCli(['--quote', '--json', '-m', 'z_image_turbo_bf16', '--width', '1024', '--height', '1024', 'a red bicycle'], {
    SOGNI_AGENT_TEST_ESTIMATE_JSON: QUOTED_ESTIMATE,
    SOGNI_AGENT_TEST_SUBSCRIPTION_JSON: UNLIMITED_SUBSCRIPTION,
    SOGNI_AGENT_TEST_BALANCE_JSON: JSON.stringify({ spark: 840.2, sogni: 12, premiumSpark: 3 })
  });
  assert.equal(exitCode, 0);
  assert.deepEqual(JSON.parse(stdout.trim()), {
    success: true,
    type: 'quote',
    media: 'image',
    model: 'z_image_turbo_bf16',
    network: 'fast',
    tokenType: 'spark',
    settings: { width: 1024, height: 1024, count: 1, steps: 8 },
    price: { spark: 1.6, sogni: 0.08, usd: 0.008 },
    partnerModel: false,
    planCovered: true,
    plan: { active: true, tier: 'unlimited', partnerDiscountBps: 500 },
    time: { renderSeconds: 6.6, queueSeconds: 10, totalSeconds: 16.6 },
    dailyFairUsePct: 0.1,
    balance: { spark: 840.2, sogni: 12, premiumSpark: 3 }
  });
  assert.equal(state.lastImageProject, null, 'A quote must not submit a render');
  assert.equal(state.lastEstimateImageCost.model, 'z_image_turbo_bf16');
  assert.equal(state.lastEstimateImageCost.imageCount, 1);
  assert.equal(state.lastEstimateImageCost.width, 1024);
  assert.equal(state.lastEstimateImageCost.network, 'fast');
});

test('--quote prices a video at the frames, steps and billing the render would send', () => {
  const { exitCode, stdout, state, stderr } = runCli([
    '--quote', '--json', '--video', '-m', 'minimax-h3-fastvideo-int8_t2v_turbo', '--duration', '5',
    '--billing-mode', 'subscription', 'waves rolling onto a beach'
  ]);
  assert.equal(exitCode, 0, stderr);
  const quote = JSON.parse(stdout.trim());
  assert.equal(quote.media, 'video');
  assert.deepEqual(quote.settings, { width: 1344, height: 768, fps: 24, frames: 124, duration: 124 / 24, steps: 4, count: 1 });
  assert.equal(quote.planCovered, false);
  assert.deepEqual(quote.plan, { active: false });
  assert.equal('time' in quote, false);
  assert.equal(state.lastEstimateVideoCost.billingMode, 'subscription');
  assert.equal(state.lastEstimateVideoCost.frames, 124);
  assert.equal(state.lastVideoProject, null);
});

test('--quote of a partner model shows the member price and uploads no reference', () => {
  const { exitCode, stdout, state, stderr } = runCli([
    '--quote', '--json', '--video', '-m', 'seedance2-5', '--duration', '5', '-c', SCREENSHOT_FIXTURE,
    'The <Picture 1> lantern drifts over a lake.'
  ], {
    SOGNI_AGENT_TEST_ESTIMATE_JSON: JSON.stringify({ spark: '20.67', sogni: '1.2', usd: '0.1' }),
    SOGNI_AGENT_TEST_SUBSCRIPTION_JSON: UNLIMITED_SUBSCRIPTION,
    // An upload would reach this address and fail; a quote never makes one.
    SOGNI_API_BASE_URL: 'http://127.0.0.1:9'
  });
  assert.equal(exitCode, 0, stderr);
  const quote = JSON.parse(stdout.trim());
  assert.equal(quote.partnerModel, true);
  assert.equal(quote.planCovered, false);
  assert.deepEqual(quote.memberPrice, { spark: 19.6365, sogni: 1.14, usd: 0.095, discountBps: 500 });
  assert.equal(state.lastVideoProject, null);
});

test('--quote prices music and speech with the values the render sends', () => {
  const music = runCli(['--quote', '--json', '--music', '--duration', '30', 'a calm piano piece']);
  assert.equal(music.exitCode, 0, music.stderr);
  const musicQuote = JSON.parse(music.stdout.trim());
  assert.equal(musicQuote.media, 'audio');
  assert.equal(music.state.lastEstimateAudioCost.duration, 30);
  assert.equal(musicQuote.settings.duration, 30);
  assert.equal(music.state.lastAudioProject, null);

  const speech = runCli(['--quote', '--json', '--speech', 'Hello there, welcome to the show.']);
  assert.equal(speech.exitCode, 0, speech.stderr);
  const speechQuote = JSON.parse(speech.stdout.trim());
  assert.deepEqual(speechQuote.settings, { characters: 'Hello there, welcome to the show.'.length, count: 1 });
  const [get] = speech.state.socketGets;
  assert.match(get.path, /^\/api\/v1\/job-audio\/estimate\/spark\/[^/]+\/30\/8\/1$/);
  assert.equal(get.query.characters, 'Hello there, welcome to the show.'.length);

  const relaxed = runCli(['--quote', '--json', '--music', '--network', 'relaxed', '--duration', '30', 'a calm piano piece']);
  assert.equal(relaxed.exitCode, 1);
  assert.equal(JSON.parse(relaxed.stdout.trim()).errorCode, 'QUOTE_UNAVAILABLE');
});

test('--quote prices an image upscale from its source and target size', () => {
  const source = createPngDimensionFixture(1024, 768);
  const { exitCode, stdout, state, stderr } = runCli(['--quote', '--json', '--upscale', source]);
  assert.equal(exitCode, 0, stderr);
  const quote = JSON.parse(stdout.trim());
  assert.equal(quote.model, 'rtx_vsr_pro');
  assert.equal(state.lastEstimateImageCost.startingImageStrength, 1);
  assert.equal(state.lastEstimateImageCost.width, quote.settings.width);
  assert.equal(state.lastImageProject, null);
});

test('--quote refuses what Sogni cannot quote with QUOTE_UNAVAILABLE and other misuse as invalid', () => {
  const looping = runCli(['--quote', '--json', '--video', '--looping', '--ref', SCREENSHOT_FIXTURE, '-o', 'loop.mp4', 'a slow push in']);
  assert.equal(looping.exitCode, 1);
  assert.equal(JSON.parse(looping.stdout.trim()).errorCode, 'QUOTE_UNAVAILABLE');

  const balance = runCli(['--quote', '--json', '--balance']);
  assert.equal(balance.exitCode, 1);
  assert.equal(JSON.parse(balance.stdout.trim()).errorCode, 'INVALID_ARGUMENT');

  const refused = runCli(['--quote', '--json', '-m', 'z_image_turbo_bf16', 'a red bicycle'], {
    SOGNI_AGENT_TEST_ESTIMATE_ERROR_JSON: JSON.stringify({ message: 'Model not found', status: 400 })
  });
  assert.equal(refused.exitCode, 1);
  const refusal = JSON.parse(refused.stdout.trim());
  assert.equal(refusal.errorCode, 'QUOTE_UNAVAILABLE');
  assert.match(refusal.error, /Model not found/);

  const offline = runCli(['--quote', '--json', '-m', 'z_image_turbo_bf16', 'a red bicycle'], {
    SOGNI_AGENT_TEST_ESTIMATE_ERROR_JSON: JSON.stringify({ message: 'fetch failed' })
  });
  assert.equal(offline.exitCode, 1);
  assert.notEqual(JSON.parse(offline.stdout.trim()).errorCode, 'QUOTE_UNAVAILABLE');
});

test('--receipt adds the charge Sogni recorded to a finished render', () => {
  const { exitCode, stdout, state } = runCli(['--json', '--receipt', 'a red bicycle'], {
    SOGNI_AGENT_TEST_PROJECT_RECORDS_JSON: PLAN_PAID_RECORD
  });
  assert.equal(exitCode, 0);
  const output = JSON.parse(stdout.trim());
  assert.deepEqual(output.charge, {
    paidBy: 'plan', amount: { spark: 0, sogni: 0, usd: 0 }, value: { spark: 20.67, sogni: 1.2, usd: 0.1 }
  });
  assert.equal('chargeUnavailable' in output, false);
  assert.deepEqual(state.projectLookups.map((entry) => entry.method), ['getStatus']);

  const unread = runCli(['--json', '--receipt', 'a red bicycle'], {
    SOGNI_AGENT_TEST_GET_STATUS_ERROR_JSON: JSON.stringify({ message: 'Too many requests', status: 429 })
  });
  const unreadOutput = JSON.parse(unread.stdout.trim());
  assert.equal(unread.exitCode, 0);
  assert.equal(unreadOutput.charge, null);
  assert.match(unreadOutput.chargeUnavailable, /could not be read/);

  const text = runCli(['--receipt', 'a red bicycle'], { SOGNI_AGENT_TEST_PROJECT_RECORDS_JSON: PLAN_PAID_RECORD });
  assert.match(text.stdout, /^Charge: covered by your plan; value 20\.67 Spark/m);
});

test('--receipt reports the charge of a project collected with --result', () => {
  const { exitCode, stdout } = runCli(['--json', '--receipt', '--result', 'proj-1'], {
    SOGNI_AGENT_TEST_GET_RESULT_JSON: JSON.stringify({ id: 'proj-1', status: 'completed', finished: true, jobs: [{ id: 'j1', status: 'completed', url: 'https://cdn.test/r.png' }] }),
    SOGNI_AGENT_TEST_PROJECT_RECORDS_JSON: JSON.stringify({
      'proj-1': { finished: true, paymentModel: 'paid_spark', costActual: { costInSpark: '1.6', costInSogni: '0.08', costInUSD: '0.008' } }
    })
  });
  assert.equal(exitCode, 0);
  assert.deepEqual(JSON.parse(stdout.trim()).charge, {
    paidBy: 'spark', amount: { spark: 1.6, sogni: 0, usd: 0.008 }, value: { spark: 1.6, sogni: 0.08, usd: 0.008 }
  });
});

test('--progress-events writes one line per lifecycle event of this run\'s projects', async () => {
  const events = [
    { afterMs: 0, channel: 'project', event: { type: 'queued', queuePosition: 3, estimatedStartSeconds: 45 } },
    { afterMs: 5, channel: 'project', event: { projectId: 'someone-else', type: 'queued', queuePosition: 1 } },
    { afterMs: 10, channel: 'job', event: { type: 'initiating', jobId: 'j1' } },
    { afterMs: 20, channel: 'job', event: { type: 'started', jobId: 'j1' } },
    { afterMs: 30, channel: 'job', projectProgress: 40, event: { type: 'progress', jobId: 'j1', step: 12, stepCount: 30, etaSeconds: 95 } },
    { afterMs: 40, channel: 'job', event: { type: 'jobETA', jobId: 'j1', etaSeconds: 94 } },
    { afterMs: 50, channel: 'socket', name: 'jobRetry', event: { jobID: 'proj-1', imgID: 'j1', attempt: 2, maxAttempts: 3 } }
  ];
  const { exitCode, stderr } = await runCliAsync(['--json', '-q', '--progress-events', 'a red bicycle'], {
    SOGNI_AGENT_TEST_SDK_EVENTS_JSON: JSON.stringify(events)
  });
  assert.equal(exitCode, 0);
  assert.deepEqual(sogniEventLines(stderr), [
    { event: 'queued', projectId: 'proj-1', queuePosition: 3, startsInSeconds: 45 },
    { event: 'model-loading', projectId: 'proj-1' },
    { event: 'started', projectId: 'proj-1' },
    { event: 'progress', projectId: 'proj-1', percent: 40, step: 12, stepCount: 30, etaSeconds: 95 },
    { event: 'eta', projectId: 'proj-1', etaSeconds: 94 },
    { event: 'retry', projectId: 'proj-1', attempt: 2, maxAttempts: 3 }
  ]);
});

test('--progress-events follows a project collected with --result --wait', async () => {
  const { exitCode, stderr } = await runCliAsync(['--result', 'proj-9', '--wait', '--json', '--progress-events'], {
    SOGNI_APP_ID: 'main-app',
    SOGNI_AGENT_TEST_TRACKED_JSON: JSON.stringify({ 'main-app': [{ id: 'proj-9', status: 'queued', completeAfterMs: 300 }] }),
    SOGNI_AGENT_TEST_GET_RESULT_JSON: FINISHED_RESULT,
    SOGNI_AGENT_TEST_SDK_EVENTS_JSON: JSON.stringify([
      { afterMs: 10, channel: 'project', event: { projectId: 'proj-9', type: 'queued', queuePosition: 2 } },
      { afterMs: 20, channel: 'job', event: { projectId: 'proj-9', type: 'started', jobId: 'j1' } },
      { afterMs: 30, channel: 'job', event: { projectId: 'proj-8', type: 'started', jobId: 'j2' } }
    ])
  });
  assert.equal(exitCode, 0);
  assert.deepEqual(sogniEventLines(stderr), [
    { event: 'queued', projectId: 'proj-9', queuePosition: 2 },
    { event: 'started', projectId: 'proj-9' }
  ]);
});

test('--quote prices background removal, object selection and 3D as the render submits them', () => {
  const source = createPngDimensionFixture(1170, 1630);
  const background = runCli(['--quote', '--json', '--remove-background', source]);
  assert.equal(background.exitCode, 0, background.stderr);
  assert.equal(JSON.parse(background.stdout.trim()).media, 'image');
  assert.equal(background.state.lastEstimateImageCost.model, 'birefnet_image_background_removal_fp16');
  assert.equal(background.state.lastEstimateImageCost.startingImageStrength, 0.5);
  assert.equal(background.state.lastEstimateImageCost.previewCount, 0);
  assert.equal(background.state.lastImageProject, null);

  const selection = runCli(['--quote', '--json', '--segment', SCREENSHOT_FIXTURE, '--segment-point', '0.4,0.6']);
  assert.equal(selection.exitCode, 0, selection.stderr);
  assert.equal(selection.state.lastEstimateImageCost.imageCount, 1);
  assert.equal(selection.state.lastEstimateImageCost.stepCount, 1);
  assert.equal(selection.state.lastImageProject, null);

  const model = runCli(['--quote', '--json', '--image-to-3d', source]);
  assert.equal(model.exitCode, 0, model.stderr);
  assert.equal(JSON.parse(model.stdout.trim()).media, 'model');

  const fineShape = runCli(['--quote', '--json', '--image-to-3d', source, '--shape-resolution', '1536']);
  assert.equal(fineShape.exitCode, 1);
  assert.equal(JSON.parse(fineShape.stdout.trim()).errorCode, 'QUOTE_UNAVAILABLE');
});

// --- Media tool inputs, protocols and environment; media URL download limits ---

const MP4_FORMAT_NAME = 'mov,mp4,m4a,3gp,3g2,mj2';

// A fake ffmpeg and ffprobe that append { tool, args, env } to tools.jsonl in dir.
// ffprobe reports `formatName` for every file it is asked about; with
// `unreadable`, ffprobe and ffmpeg (but not ffmpeg -version) fail like they do on a corrupt file.
function writeLoggingMediaTools(dir, { formatName = MP4_FORMAT_NAME, unreadable = false } = {}) {
  const log = join(dir, 'tools.jsonl');
  const fakeFfmpeg = join(dir, 'fake-ffmpeg.mjs');
  const fakeFfprobe = join(dir, 'fake-ffprobe.mjs');
  const logLine = (tool) => `import { appendFileSync, writeFileSync } from 'node:fs';
const args = process.argv.slice(2);
appendFileSync(${JSON.stringify(log)}, JSON.stringify({ tool: '${tool}', args, env: process.env }) + '\\n');`;
  writeFileSync(fakeFfmpeg, `#!/usr/bin/env node
${logLine('ffmpeg')}
if (args.includes('-version')) {
  console.log('ffmpeg version test');
  process.exit(0);
}
if (${unreadable}) {
  console.error(args.at(args.indexOf('-i') + 1) + ': Invalid data found when processing input');
  process.exit(1);
}
if (args.at(-1) !== '-') writeFileSync(args.at(-1), Buffer.from('converted media'));
`);
  writeFileSync(fakeFfprobe, `#!/usr/bin/env node
${logLine('ffprobe')}
if (${unreadable}) {
  console.error(args.at(-1) + ': Invalid data found when processing input');
  process.exit(1);
}
console.log(JSON.stringify({
  streams: [
    { codec_type: 'video', codec_name: 'h264', width: 1280, height: 720, avg_frame_rate: '24/1' },
    { codec_type: 'audio', codec_name: 'aac' }
  ],
  format: { format_name: ${JSON.stringify(formatName)}, duration: '3' }
}));
`);
  chmodSync(fakeFfmpeg, 0o755);
  chmodSync(fakeFfprobe, 0o755);
  const runs = () => {
    try {
      return readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).map((line) => JSON.parse(line));
    } catch {
      return [];
    }
  };
  return { fakeFfmpeg, fakeFfprobe, runs };
}

test('ffmpeg and ffprobe run without the Sogni API key or the rest of the CLI environment', () => {
  const dir = mkdtempSync(join(tmpdir(), 'sogni-agent-media-tool-env-'));
  const input = join(dir, 'input.mp4');
  writeFileSync(input, Buffer.from('source video'));
  const tools = writeLoggingMediaTools(dir);

  const { exitCode, stderr } = runCli(['--json', '--trim-video', input, '1', '2', join(dir, 'output.mp4')], {
    FFMPEG_PATH: tools.fakeFfmpeg,
    FFPROBE_PATH: tools.fakeFfprobe,
    SOGNI_API_KEY: 'sk-test-must-not-reach-ffmpeg',
    SOGNI_AGENT_TEST_UNRELATED_SETTING: 'private',
    LC_ALL: 'C',
  });

  assert.equal(exitCode, 0, stderr);
  const runs = tools.runs();
  assert.ok(runs.some((run) => run.tool === 'ffmpeg' && !run.args.includes('-version')), 'expected an ffmpeg trim');
  assert.ok(runs.some((run) => run.tool === 'ffprobe'), 'expected an ffprobe check');
  for (const run of runs) {
    for (const name of ['SOGNI_API_KEY', 'SOGNI_AGENT_TEST_STATE_PATH', 'SOGNI_AGENT_TEST_UNRELATED_SETTING', 'FFMPEG_PATH', 'FFPROBE_PATH', 'NODE_OPTIONS']) {
      assert.equal(run.env[name], undefined, `${run.tool} received ${name}`);
    }
    assert.equal(run.env.PATH, process.env.PATH, `${run.tool} keeps PATH`);
    assert.equal(run.env.LC_ALL, 'C', `${run.tool} keeps the locale`);
    if (process.env.TMPDIR) assert.equal(run.env.TMPDIR, process.env.TMPDIR, `${run.tool} keeps TMPDIR`);
  }
});

test('every ffmpeg and ffprobe input opens under the local-files-only protocol whitelist', () => {
  const dir = mkdtempSync(join(tmpdir(), 'sogni-agent-media-protocols-'));
  const clips = [join(dir, 'a.mp4'), join(dir, 'b.mp4')];
  const soundtrack = join(dir, 'song.mp3');
  for (const file of [...clips, soundtrack]) writeFileSync(file, Buffer.from('media'));
  const tools = writeLoggingMediaTools(dir);

  const { exitCode, stderr } = runCli(
    ['--concat-videos', join(dir, 'output.mp4'), ...clips, '--concat-audio', soundtrack],
    { FFMPEG_PATH: tools.fakeFfmpeg, FFPROBE_PATH: tools.fakeFfprobe },
  );

  assert.equal(exitCode, 0, stderr);
  const runs = tools.runs().filter((run) => !run.args.includes('-version'));
  const concat = runs.find((run) => run.tool === 'ffmpeg');
  assert.ok(concat, 'expected an ffmpeg concat command');
  const inputs = concat.args.flatMap((arg, index) => (arg === '-i' ? [index] : []));
  assert.equal(inputs.length, 3);
  for (const index of inputs) {
    assert.deepEqual(concat.args.slice(index - 2, index), ['-protocol_whitelist', 'file,pipe'], concat.args[index + 1]);
  }
  const probed = runs.filter((run) => run.tool === 'ffprobe');
  assert.deepEqual([...new Set(probed.map((run) => run.args.at(-1)))].sort(), [...clips, soundtrack].sort());
  for (const run of probed) {
    assert.deepEqual(run.args.slice(-3, -1), ['-protocol_whitelist', 'file,pipe']);
    assert.ok(run.args.join(' ').includes('-show_entries format=format_name'), run.args.join(' '));
  }
});

test('ffmpeg never reads an input ffprobe identifies as a playlist, list, or stream description', () => {
  for (const formatName of ['hls', 'dash', 'concat', 'imf', 'sdp']) {
    const dir = mkdtempSync(join(tmpdir(), `sogni-agent-media-${formatName}-`));
    const video = join(dir, 'clip.mp4');
    const frame = join(dir, 'frame.png');
    writeFileSync(video, Buffer.from('#EXTM3U\nfile:///home/user/private.mp4\n'));
    const tools = writeLoggingMediaTools(dir, { formatName });

    const { exitCode, stdout } = runCli(['--json', '--extract-first-frame', video, frame], {
      FFMPEG_PATH: tools.fakeFfmpeg,
      FFPROBE_PATH: tools.fakeFfprobe,
    });

    assert.equal(exitCode, 1, formatName);
    const payload = JSON.parse(stdout.trim());
    assert.equal(payload.errorCode, 'UNSAFE_MEDIA_INPUT', formatName);
    assert.match(payload.error, new RegExp(`its format, ${formatName}, refers to other files`));
    assert.equal(payload.errorDetails.format, formatName);
    assert.deepEqual(tools.runs().filter((run) => run.tool === 'ffmpeg' && !run.args.includes('-version')), [], `${formatName}: ffmpeg must not run`);
  }
});

test('an image2 input is refused only when its path is a numbered-sequence pattern', () => {
  const dir = mkdtempSync(join(tmpdir(), 'sogni-agent-media-image2-'));
  const tools = writeLoggingMediaTools(dir, { formatName: 'image2' });
  const env = { FFMPEG_PATH: tools.fakeFfmpeg, FFPROBE_PATH: tools.fakeFfprobe };

  const sequence = join(dir, 'still%03d.jpg');
  writeFileSync(sequence, Buffer.from('jpeg'));
  const refused = runCli(['--json', '--extract-first-frame', sequence, join(dir, 'refused.png')], env);
  assert.equal(refused.exitCode, 1);
  assert.equal(JSON.parse(refused.stdout.trim()).errorCode, 'UNSAFE_MEDIA_INPUT');

  const single = join(dir, 'still 50%.jpg');
  writeFileSync(single, Buffer.from('jpeg'));
  const allowed = runCli(['--json', '--extract-first-frame', single, join(dir, 'allowed.png')], env);
  assert.equal(allowed.exitCode, 0, allowed.stderr);
});

test('a Seedance reference audio that ffprobe reads as an HLS playlist is refused before any conversion', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'sogni-agent-seedance-playlist-audio-'));
  const audio = join(dir, 'voice.audio');
  writeFileSync(audio, Buffer.from('#EXTM3U\n#EXTINF:5,\nfile:///home/user/.config/sogni/private.m4a\n'));
  const tools = writeLoggingMediaTools(dir, { formatName: 'hls' });

  await withTestApiServer(async (apiBaseUrl, requests) => {
    const { exitCode, stdout, state } = await runCliAsync([
      '--json', '--api-base-url', apiBaseUrl,
      '--video', '--workflow', 't2v', '-m', 'seedance2-fast',
      '--context', 'https://example.com/cover.png',
      '--ref-audio', audio,
      '--duration', '4',
      'Use @Image1 for subject identity and @Audio1 for speech rhythm.'
    ], { SOGNI_ALLOW_UNSAFE_API_BASE_URL: '1', FFMPEG_PATH: tools.fakeFfmpeg, FFPROBE_PATH: tools.fakeFfprobe });
    assert.equal(exitCode, 1, stdout);
    assert.equal(JSON.parse(stdout.trim()).errorCode, 'UNSAFE_MEDIA_INPUT');
    assert.deepEqual(requests.filter((request) => request.url.includes('referenceAudio')), [], 'no audio upload');
    assert.equal(state?.lastVideoProject ?? null, null);
  });
  assert.deepEqual(tools.runs().filter((run) => run.tool === 'ffmpeg' && !run.args.includes('-version')), []);
});

// Real ffmpeg: the same disguises ffmpeg 8.1 and Debian's ffmpeg follow when unchecked.
function realFfmpegClip(dir) {
  const clip = join(dir, 'private.ts');
  const made = spawnSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi',
    '-i', 'testsrc=size=64x64:rate=4:duration=1', '-f', 'mpegts', clip], { encoding: 'utf8' });
  const probe = spawnSync('ffprobe', ['-version'], { encoding: 'utf8' });
  return made.status === 0 && probe.status === 0 ? clip : null;
}

test('with real ffmpeg, a playlist or concat list disguised as video yields no frame of the file it names', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'sogni-agent-real-playlist-'));
  const privateClip = realFfmpegClip(dir);
  if (!privateClip) {
    t.skip('ffmpeg with lavfi and ffprobe are not installed');
    return;
  }
  const playlist = join(dir, 'clip.m3u8');
  writeFileSync(playlist, `#EXTM3U\n#EXT-X-TARGETDURATION:10\n#EXTINF:1,\nfile://${privateClip}\n#EXT-X-ENDLIST\n`);
  const concatList = join(dir, 'clip.mp4');
  writeFileSync(concatList, 'ffconcat version 1.0\nfile private.ts\n');

  for (const [input, format] of [[playlist, 'hls'], [concatList, 'concat']]) {
    const frame = join(dir, `${format}-frame.png`);
    const { exitCode, stdout } = runCli(['--json', '--extract-first-frame', input, frame]);
    assert.equal(exitCode, 1, stdout);
    const payload = JSON.parse(stdout.trim());
    assert.equal(payload.errorCode, 'UNSAFE_MEDIA_INPUT', stdout);
    assert.equal(payload.errorDetails.format, format);
    assert.equal(readdirSync(dir).includes(`${format}-frame.png`), false, `${format}: no frame may be written`);
  }

  const frame = join(dir, 'real-frame.png');
  const real = runCli(['--json', '--extract-first-frame', privateClip, frame]);
  assert.equal(real.exitCode, 0, real.stderr);
  assert.ok(readFileSync(frame).length > 0);

  const corrupt = join(dir, 'corrupt.mp4');
  writeFileSync(corrupt, Buffer.from('not a video at all'));
  const failed = runCli(['--json', '--extract-first-frame', corrupt, join(dir, 'corrupt-frame.png')]);
  assert.equal(failed.exitCode, 1);
  assert.equal(JSON.parse(failed.stdout.trim()).errorCode, 'FFMPEG_EXTRACT_FAILED', 'a corrupt file keeps the step error');
});

test('an input ffprobe cannot read reaches ffmpeg and fails with the step\'s own error', () => {
  const dir = mkdtempSync(join(tmpdir(), 'sogni-agent-media-unreadable-'));
  const input = join(dir, 'damaged.mp4');
  writeFileSync(input, Buffer.from('damaged video bytes'));
  const tools = writeLoggingMediaTools(dir, { unreadable: true });
  const env = { FFMPEG_PATH: tools.fakeFfmpeg, FFPROBE_PATH: tools.fakeFfprobe };

  const frame = runCli(['--json', '--extract-first-frame', input, join(dir, 'frame.png')], env);
  assert.equal(frame.exitCode, 1);
  assert.equal(JSON.parse(frame.stdout.trim()).errorCode, 'FFMPEG_EXTRACT_FAILED');

  const trim = runCli(['--json', '--trim-video', input, '1', '2', join(dir, 'trimmed.mp4')], env);
  assert.equal(trim.exitCode, 1);
  assert.equal(JSON.parse(trim.stdout.trim()).errorCode, 'FFMPEG_TRIM_VIDEO_FAILED');
  assert.equal(tools.runs().filter((run) => run.tool === 'ffmpeg' && !run.args.includes('-version')).length, 2, 'ffmpeg ran both steps');
});

test('without ffprobe, ffmpeg steps run as before with the local-only whitelist, and a playlist is still refused by its first bytes', () => {
  const dir = mkdtempSync(join(tmpdir(), 'sogni-agent-media-no-ffprobe-'));
  const tools = writeLoggingMediaTools(dir);
  const env = { FFMPEG_PATH: tools.fakeFfmpeg, FFPROBE_PATH: join(dir, 'missing-ffprobe') };
  const clips = [join(dir, 'a.mp4'), join(dir, 'b.mp4')];
  for (const clip of clips) writeFileSync(clip, Buffer.from('media'));

  const concat = runCli(['--concat-videos', join(dir, 'output.mp4'), ...clips], env);
  assert.equal(concat.exitCode, 0, concat.stderr);
  const command = tools.runs().find((run) => run.tool === 'ffmpeg' && run.args.includes('-filter_complex'));
  assert.ok(command, 'expected an ffmpeg concat command');
  const filter = command.args[command.args.indexOf('-filter_complex') + 1];
  assert.match(filter, /fps=24,scale=1280:720/, 'the 3.73.0 defaults for clips ffprobe could not read');
  for (const [index, arg] of command.args.entries()) {
    if (arg === '-i') assert.deepEqual(command.args.slice(index - 2, index), ['-protocol_whitelist', 'file,pipe']);
  }

  for (const [name, bytes, format] of [
    ['clip.mp4', '#EXTM3U\n#EXT-X-TARGETDURATION:10\n#EXTINF:1,\nfile:///home/user/private.ts\n', 'hls'],
    ['clip.mov', 'ffconcat version 1.0\nfile private.ts\n', 'concat'],
  ]) {
    const playlist = join(dir, name);
    writeFileSync(playlist, bytes);
    const refused = runCli(['--json', '--extract-first-frame', playlist, join(dir, `${format}.png`)], env);
    assert.equal(refused.exitCode, 1, format);
    const payload = JSON.parse(refused.stdout.trim());
    assert.equal(payload.errorCode, 'UNSAFE_MEDIA_INPUT', format);
    assert.equal(payload.errorDetails.format, format);
  }
  assert.equal(tools.runs().filter((run) => run.tool === 'ffmpeg' && run.args.includes('-frames:v')).length, 0, 'no frame extraction ran');
});

test('a media URL larger than SOGNI_MEDIA_DOWNLOAD_MAX_BYTES is refused while it downloads', () => {
  const { exitCode, stdout, state } = runCli([
    '--json', '--video', '-m', 'seedance2-5',
    '--ref', 'https://example.com/sogni-agent-test-reference.png',
    'The camera tracks forward from the supplied opening frame.'
  ], { SOGNI_AGENT_TEST_MEDIA_FIXTURE_PATH: SCREENSHOT_FIXTURE, SOGNI_MEDIA_DOWNLOAD_MAX_BYTES: '64' });

  assert.equal(exitCode, 1);
  const payload = JSON.parse(stdout.trim());
  assert.equal(payload.errorCode, 'MEDIA_DOWNLOAD_TOO_LARGE', stdout);
  assert.equal(payload.errorDetails.maxBytes, 64);
  assert.match(payload.hint, /SOGNI_MEDIA_DOWNLOAD_MAX_BYTES/);
  assert.equal(state?.lastVideoProject ?? null, null);
});

test('a media URL whose body stops arriving fails at the stall limit instead of waiting forever', () => {
  const started = Date.now();
  const { exitCode, stdout, state } = runCli([
    '--json', '--video', '-m', 'seedance2-5',
    '--ref', 'https://example.com/sogni-agent-test-reference.png',
    'The camera tracks forward from the supplied opening frame.'
  ], {
    SOGNI_AGENT_TEST_MEDIA_FIXTURE_PATH: SCREENSHOT_FIXTURE,
    SOGNI_AGENT_TEST_MEDIA_FIXTURE_STALL: '1',
    SOGNI_AGENT_TEST_DOWNLOAD_STALL_MS: '200',
  });

  assert.equal(exitCode, 1);
  const payload = JSON.parse(stdout.trim());
  assert.equal(payload.errorCode, 'NETWORK_TIMEOUT', stdout);
  assert.match(payload.error, /example\.com stalled with no data for 200 ms/);
  assert.ok(Date.now() - started < 20_000);
  assert.equal(state?.lastVideoProject ?? null, null);
});

test('with a proxy from the environment for Node fetch, a media URL downloads through that proxy', { timeout: 30_000 }, async (t) => {
  const proxyEnv = { NODE_USE_ENV_PROXY: '1', HTTP_PROXY: 'http://127.0.0.1:1', NO_PROXY: '', no_proxy: '' };
  if (!fetchUsesEnvProxy('http://93.184.216.34/frame.png', { env: { ...process.env, ...proxyEnv }, execArgv: [] })) {
    t.skip(`Node ${process.versions.node} fetch() reads no proxy from the environment`);
    return;
  }
  const proxy = await startLocalProxy((req, res) => {
    if (proxiedPath(req) !== '/frame.png') {
      res.writeHead(502);
      res.end();
      return;
    }
    res.writeHead(200, { 'content-type': 'image/png' });
    res.end(readFileSync(SCREENSHOT_FIXTURE));
  });
  let kill;
  try {
    // Bound both the request and the CLI process, including a stalled connection teardown.
    const { exitCode, state, stderr } = await runCliAsync([
      '--video', '-m', 'seedance2-5',
      '--ref', 'http://93.184.216.34/frame.png',
      'The camera tracks forward from the supplied opening frame.'
    ], { ...proxyEnv, HTTP_PROXY: proxy.url, SOGNI_HTTP_TIMEOUT_MS: '5000' }, {
      onSpawn: (child) => { kill = setTimeout(() => child.kill('SIGKILL'), 15_000); },
    });
    assert.equal(exitCode, 0, stderr);
    assert.deepEqual(Buffer.from(state.lastVideoProject.referenceImage.data ?? state.lastVideoProject.referenceImage), readFileSync(SCREENSHOT_FIXTURE));
    assert.ok(
      proxy.requests.includes('GET http://93.184.216.34/frame.png') || proxy.requests.includes('CONNECT 93.184.216.34:80'),
      `the proxy received ${JSON.stringify(proxy.requests)}`
    );
  } finally {
    clearTimeout(kill);
    await proxy.close();
  }
});

test('retired HappyHorse selectors fail before project creation', () => {
  for (const model of ['happyhorse', 'happyhorse-1.1-t2v', 'happyhorse-1.1-i2v', 'happyhorse-1.1-r2v']) {
    const result = runCli(['--video', '-m', model, 'A jellyfish drifts through the water'], {
      OPENCLAW_PLUGIN_CONFIG: JSON.stringify({ defaultNetwork: 'relaxed' })
    });
    assert.notEqual(result.exitCode, 0);
    assert.match(result.stderr + result.stdout, /retired/i);
    assert.ok(!result.state?.lastVideoProject);
  }
});

test('persona names without a letter or number are refused without creating files', () => {
  const root = makeTempHome('sogni-persona-name-check-');
  const personasDir = join(root, 'personas');
  const photo = join(root, 'ref.jpg');
  writeFileSync(photo, Buffer.from('reference-photo'));

  for (const invalidName of ['', '   ', '...', '---', '!!!']) {
    const jsonRun = runCli(['--json', '--no-update-check', '--persona-add', invalidName, '--ref', photo], {
      SOGNI_PERSONAS_DIR: personasDir,
    });
    assert.equal(jsonRun.exitCode, 1, `expected rejection for ${JSON.stringify(invalidName)}`);
    const payload = JSON.parse(jsonRun.stdout.trim());
    assert.equal(payload.success, false);
    assert.equal(payload.errorCode, 'INVALID_ARGUMENT');
    assert.match(payload.error, /letter or number/i);
    assert.equal(statSync(root).isDirectory(), true);
    assert.deepEqual(readdirSync(root), ['ref.jpg']);
  }

  const textRun = runCli(['--no-update-check', '--persona-add', '...', '--ref', photo], {
    SOGNI_PERSONAS_DIR: personasDir,
  });
  assert.equal(textRun.exitCode, 1);
  assert.match(textRun.stderr, /Error:.*letter or number/i);
  assert.deepEqual(readdirSync(root), ['ref.jpg']);
});

test('non-ASCII and punctuation-variant persona names keep distinct directories and independent photos', () => {
  const root = makeTempHome('sogni-persona-distinct-dirs-');
  const personasDir = join(root, 'personas');
  const entries = [
    ['太郎', 'photo-taro'],
    ['محمد', 'photo-mohammed'],
    ['Mo!', 'photo-mo-1'],
    ['Mo?', 'photo-mo-2'],
  ];
  const saved = new Map();
  for (const [index, [name, content]] of entries.entries()) {
    const src = join(root, `src-${index}.jpg`);
    writeFileSync(src, Buffer.from(content));
    const result = runCli(['--json', '--no-update-check', '--persona-add', name, '--ref', src], {
      SOGNI_PERSONAS_DIR: personasDir,
    });
    assert.equal(result.exitCode, 0, result.stderr);
    const { persona } = JSON.parse(result.stdout.trim());
    assert.ok(persona.slug && persona.slug.length > 0, `non-empty slug for ${name}`);
    assert.equal(dirname(persona.photoPath), join(personasDir, persona.slug));
    assert.notEqual(dirname(persona.photoPath), personasDir);
    saved.set(name, { persona, content });
  }

  const slugs = new Set([...saved.values()].map(({ persona }) => persona.slug));
  assert.equal(slugs.size, entries.length);
  assert.match(saved.get('太郎').persona.slug, /^persona-[0-9a-f]{8,16}$/);
  assert.match(saved.get('محمد').persona.slug, /^persona-[0-9a-f]{8,16}$/);
  assert.equal(saved.get('Mo!').persona.slug, 'mo');
  assert.match(saved.get('Mo?').persona.slug, /^mo-[0-9a-f]{8,16}$/);

  for (const { persona, content } of saved.values()) {
    assert.equal(readFileSync(persona.photoPath, 'utf8'), content);
  }

  const removeMoQuestion = runCli(['--json', '--no-update-check', '--persona-remove', 'Mo?'], {
    SOGNI_PERSONAS_DIR: personasDir,
  });
  assert.equal(removeMoQuestion.exitCode, 0, removeMoQuestion.stderr);
  assert.equal(JSON.parse(removeMoQuestion.stdout.trim()).removed, true);
  assert.throws(() => statSync(saved.get('Mo?').persona.photoPath));
  assert.equal(readFileSync(saved.get('Mo!').persona.photoPath, 'utf8'), 'photo-mo-1');

  const removeTaro = runCli(['--json', '--no-update-check', '--persona-remove', '太郎'], {
    SOGNI_PERSONAS_DIR: personasDir,
  });
  assert.equal(removeTaro.exitCode, 0, removeTaro.stderr);
  assert.equal(JSON.parse(removeTaro.stdout.trim()).removed, true);
  assert.throws(() => statSync(saved.get('太郎').persona.photoPath));
  assert.equal(readFileSync(saved.get('محمد').persona.photoPath, 'utf8'), 'photo-mohammed');
  assert.equal(readFileSync(saved.get('Mo!').persona.photoPath, 'utf8'), 'photo-mo-1');
});

test('removing legacy empty, nested, or shared-slug persona entries preserves root, nested, and shared files', () => {
  const root = makeTempHome('sogni-persona-legacy-remove-');
  const personasDir = join(root, 'personas');
  const sharedDir = join(personasDir, 'shared');
  const nestedDir = join(personasDir, 'a', 'b');
  mkdirSync(sharedDir, { recursive: true });
  mkdirSync(nestedDir, { recursive: true });
  const rootPhoto = join(personasDir, 'photo.jpg');
  const sharedPhoto = join(sharedDir, 'photo.jpg');
  const nestedPhoto = join(nestedDir, 'photo.jpg');
  writeFileSync(rootPhoto, 'root-photo-bytes');
  writeFileSync(sharedPhoto, 'shared-photo-bytes');
  writeFileSync(nestedPhoto, 'nested-photo-bytes');
  writeFileSync(
    join(personasDir, 'index.json'),
    JSON.stringify([
      { id: 'legacy-1', name: '...', slug: '', relationship: 'friend', photoPath: rootPhoto, createdAt: 0, updatedAt: 0 },
      { id: 'legacy-2', name: 'Alex!', slug: 'shared', relationship: 'friend', photoPath: sharedPhoto, createdAt: 0, updatedAt: 0 },
      { id: 'legacy-3', name: 'Alex?', slug: 'shared', relationship: 'friend', photoPath: sharedPhoto, createdAt: 0, updatedAt: 0 },
      { id: 'legacy-4', name: 'Nested', slug: 'a/b', relationship: 'friend', photoPath: nestedPhoto, createdAt: 0, updatedAt: 0 },
    ], null, 2)
  );

  const removeEmpty = runCli(['--json', '--no-update-check', '--persona-remove', '...'], {
    SOGNI_PERSONAS_DIR: personasDir,
  });
  assert.equal(removeEmpty.exitCode, 0, removeEmpty.stderr);
  assert.equal(JSON.parse(removeEmpty.stdout.trim()).removed, true);
  assert.equal(readFileSync(rootPhoto, 'utf8'), 'root-photo-bytes');
  assert.equal(JSON.parse(readFileSync(join(personasDir, 'index.json'), 'utf8')).length, 3);

  const removeNested = runCli(['--json', '--no-update-check', '--persona-remove', 'Nested'], {
    SOGNI_PERSONAS_DIR: personasDir,
  });
  assert.equal(removeNested.exitCode, 0, removeNested.stderr);
  assert.equal(JSON.parse(removeNested.stdout.trim()).removed, true);
  assert.equal(readFileSync(nestedPhoto, 'utf8'), 'nested-photo-bytes');
  assert.equal(JSON.parse(readFileSync(join(personasDir, 'index.json'), 'utf8')).length, 2);

  const removeFirstShared = runCli(['--json', '--no-update-check', '--persona-remove', 'Alex!'], {
    SOGNI_PERSONAS_DIR: personasDir,
  });
  assert.equal(removeFirstShared.exitCode, 0, removeFirstShared.stderr);
  assert.equal(JSON.parse(removeFirstShared.stdout.trim()).removed, true);
  assert.equal(readFileSync(sharedPhoto, 'utf8'), 'shared-photo-bytes');
  assert.equal(JSON.parse(readFileSync(join(personasDir, 'index.json'), 'utf8')).length, 1);

  const removeLastShared = runCli(['--json', '--no-update-check', '--persona-remove', 'Alex?'], {
    SOGNI_PERSONAS_DIR: personasDir,
  });
  assert.equal(removeLastShared.exitCode, 0, removeLastShared.stderr);
  assert.equal(JSON.parse(removeLastShared.stdout.trim()).removed, true);
  assert.throws(() => statSync(sharedDir));
  assert.equal(readFileSync(rootPhoto, 'utf8'), 'root-photo-bytes');
  assert.equal(readFileSync(nestedPhoto, 'utf8'), 'nested-photo-bytes');
  assert.deepEqual(JSON.parse(readFileSync(join(personasDir, 'index.json'), 'utf8')), []);
});

test('a result download refuses a 302 redirect to a loopback address immediately without retrying', { timeout: 30_000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'sogni-download-redirect-check-'));
  const output = join(dir, 'clip.mp4');
  let loopbackHits = 0;
  const loopbackServer = createServer((_req, res) => {
    loopbackHits += 1;
    res.writeHead(200, { 'content-type': 'text/plain' });
    res.end('local-service-response');
  });
  await new Promise(resolve => loopbackServer.listen(0, '127.0.0.1', resolve));
  const loopbackUrl = `http://127.0.0.1:${loopbackServer.address().port}/local`;
  try {
    await withScriptedMediaServer((_requestNumber, _req, res) => {
      res.writeHead(302, { location: loopbackUrl });
      res.end();
    }, async (url, requests) => {
      const started = Date.now();
      const result = await boundedDownloadCli(['--result', 'proj-redirect', '-o', output, '--json'], {
        SOGNI_AGENT_TEST_GET_RESULT_JSON: JSON.stringify({
          id: 'proj-redirect', status: 'completed', finished: true, modelId: 'minimax-h3-ref2va-fp8_r2v',
          jobs: [{ id: 'VID-1', status: 'completed', kind: 'video', url }]
        }),
      });
      assert.equal(result.exitCode, 1, result.stderr);
      assert.equal(requests.length, 1, 'a refused redirect must not retry');
      assert.equal(loopbackHits, 0, 'the loopback target must receive no request');
      assert.doesNotMatch(result.stderr, /retrying in/);
      assert.ok(Date.now() - started < 5_000, 'must fail without retry backoff waits');
      const payload = JSON.parse(result.stdout.trim().split('\n').pop());
      assert.equal(payload.success, false);
      assert.match(payload.error, /blocked IP 127\.0\.0\.1/);
      assert.deepEqual(readdirSync(dir), []);
    });
  } finally {
    loopbackServer.closeAllConnections();
    await new Promise(resolve => loopbackServer.close(resolve));
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a result download retries transient DNS lookup failures instead of failing immediately', { timeout: 30_000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'sogni-download-dns-retry-'));
  const output = join(dir, 'clip.mp4');
  const body = patternBytes(4096);
  try {
    await withScriptedMediaServer((requestNumber, _req, res) => {
      if (requestNumber === 1) {
        res.writeHead(302, { location: 'https://transient-dns.invalid/clip.mp4' });
        res.end();
        return;
      }
      res.writeHead(200, { 'content-length': body.length });
      res.end(body);
    }, async (url, requests) => {
      const recovered = await boundedDownloadCli(['--result', 'proj-dns-1', '-o', output, '--json'], {
        SOGNI_AGENT_TEST_GET_RESULT_JSON: JSON.stringify({
          id: 'proj-dns-1', status: 'completed', finished: true, modelId: 'minimax-h3-ref2va-fp8_r2v',
          jobs: [{ id: 'VID-1', status: 'completed', kind: 'video', url }]
        }),
        ...FAST_DOWNLOAD_RETRIES,
      });
      assert.equal(recovered.exitCode, 0, recovered.stderr);
      assert.equal(requests.length, 2);
      assert.deepEqual(readFileSync(output), body);
      assert.match(recovered.stderr, /DNS lookup failed for transient-dns\.invalid.*; retrying in 20 ms \(attempt 2 of 4\)\./);
    });

    const unrecoveredOut = join(dir, 'unrecovered.mp4');
    const failed = await boundedDownloadCli(['--result', 'proj-dns-2', '-o', unrecoveredOut, '--json'], {
      SOGNI_AGENT_TEST_GET_RESULT_JSON: JSON.stringify({
        id: 'proj-dns-2', status: 'completed', finished: true, modelId: 'minimax-h3-ref2va-fp8_r2v',
        jobs: [{ id: 'VID-2', status: 'completed', kind: 'video', url: 'https://unresolvable-dns.invalid/clip.mp4' }]
      }),
      ...FAST_DOWNLOAD_RETRIES,
    });
    assert.equal(failed.exitCode, 1, failed.stderr);
    const payload = JSON.parse(failed.stdout.trim().split('\n').pop());
    assert.equal(payload.errorCode, 'RESULT_DOWNLOAD_FAILED');
    assert.equal(payload.retryable, true);
    assert.equal((failed.stderr.match(/; retrying in 20 ms/g) || []).length, 3);
    assert.deepEqual(payload.errorDetails.resultCommands, [`sogni-agent --result proj-dns-2 -o ${unrecoveredOut}`]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('decomposition command quotes a list and refuses unadvertised modes and count-only overflow', () => {
  const directory = makeTempHome('sogni-layers-');
  const input = ['--decompose-image', SCREENSHOT_FIXTURE, '--no-update-check', '--json'];
  const offered = runCli([...input, '--layer-options']);
  assert.equal(offered.exitCode, 0, offered.stderr);
  const available = JSON.parse(offered.stdout);
  assert.deepEqual(available.modes, ['general', 'boxes']);
  assert.deepEqual(available.countOnly, [3, 4, 5, 6]);
  assert.deepEqual(available.counts, [3, 4, 5, 6, 7, 8]);
  assert.doesNotMatch(offered.stdout, /--plan-layers|rigging/);
  const hidden = runCli([...input, '--layer-mode', 'rigging']);
  assert.notEqual(hidden.exitCode, 0);
  assert.match(hidden.stderr + hidden.stdout, /Available modes: general, boxes/);
  const overflow = runCli([...input, '--layers', '7', '--quote']);
  assert.notEqual(overflow.exitCode, 0);
  assert.match(overflow.stderr + overflow.stdout, /Count-only/);
  const file = join(directory, 'parts.json');
  const layers = Array.from({ length: 8 }, (_, i) => ({ description: `Part ${i + 1}` }));
  writeFileSync(file, JSON.stringify(layers));
  const quote = runCli([...input, '-m', 'ming-image-design-layer', '--layer-list', file, '--bucket', '512', '--quote']);
  assert.equal(quote.exitCode, 0, quote.stderr);
  assert.equal(quote.state.lastEstimateImageCost.mingLayers.bucket, 512);
  assert.deepEqual(quote.state.lastEstimateImageCost.mingLayers.layers, layers);
  const denied = runCli([...input, '--output-format', 'jpg']);
  assert.notEqual(denied.exitCode, 0);
  assert.match(denied.stderr + denied.stdout, /transparent PNG/);
});

test('--looping disconnects the second client on return-clip failure and createVideoProject error', async () => {
  const tempDir = mkdtempSync(join(tmpdir(), 'sogni-looping-cleanup-'));
  const output = join(tempDir, 'loop.mp4');
  const { fakeFfmpeg, fakeFfprobe } = writeFakeTrimTools(tempDir);
  const clipBytes = patternBytes(512);
  await withMediaResult(clipBytes, async (url) => {
    const failedJob = await runCliAsync(
      ['--video', '--workflow', 'i2v', '--ref', SCREENSHOT_FIXTURE, '--looping', '-o', output, '--timeout', '30', '--json', 'a gentle wave'],
      {
        FFMPEG_PATH: fakeFfmpeg,
        FFPROBE_PATH: fakeFfprobe,
        SOGNI_AGENT_TEST_RESULT_URL: url,
        SOGNI_AGENT_TEST_SECOND_CLIENT_FAILURE_EVENT_JSON: JSON.stringify({
          event: 'JOB_FAILED',
          payload: { error: { code: 500, message: 'return clip failed' } }
        })
      }
    );
    assert.notEqual(failedJob.exitCode, 0);
    assert.equal(failedJob.state.clientConfigs.length, 2, 'expected a second client for the return clip');
    const disconnectsAfterJobFail = (failedJob.state.sequence || []).filter((entry) => entry.startsWith('disconnect:'));
    assert.equal(disconnectsAfterJobFail.length, 2, `expected both clients to disconnect after JOB_FAILED, got ${JSON.stringify(failedJob.state.sequence)}`);

    const failedCreate = await runCliAsync(
      ['--video', '--workflow', 'i2v', '--ref', SCREENSHOT_FIXTURE, '--looping', '-o', output, '--timeout', '30', '--json', 'a gentle wave'],
      {
        FFMPEG_PATH: fakeFfmpeg,
        FFPROBE_PATH: fakeFfprobe,
        SOGNI_AGENT_TEST_RESULT_URL: url,
        SOGNI_AGENT_TEST_SECOND_CLIENT_VIDEO_PROJECT_ERROR: 'return clip rejected'
      }
    );
    assert.notEqual(failedCreate.exitCode, 0);
    assert.equal(failedCreate.state.clientConfigs.length, 2, 'expected a second client before createVideoProject error');
    const disconnectsAfterCreateFail = (failedCreate.state.sequence || []).filter((entry) => entry.startsWith('disconnect:'));
    assert.equal(disconnectsAfterCreateFail.length, 2, `expected both clients to disconnect after createVideoProject throw, got ${JSON.stringify(failedCreate.state.sequence)}`);

    const happyLoop = await runCliAsync(
      ['--video', '--workflow', 'i2v', '--ref', SCREENSHOT_FIXTURE, '--looping', '-o', output, '--timeout', '30', '--json', 'a gentle wave'],
      {
        FFMPEG_PATH: fakeFfmpeg,
        FFPROBE_PATH: fakeFfprobe,
        SOGNI_AGENT_TEST_RESULT_URL: url
      }
    );
    assert.equal(happyLoop.exitCode, 0, happyLoop.stderr);
    assert.equal(happyLoop.state.clientConfigs.length, 2, 'expected two clients on happy looping path');
    const disconnectsAfterSuccess = (happyLoop.state.sequence || []).filter((entry) => entry.startsWith('disconnect:'));
    assert.equal(disconnectsAfterSuccess.length, 2, `expected each client to disconnect once on success, got ${JSON.stringify(happyLoop.state.sequence)}`);
  });
});

test('json error: HappyWan InvalidParameter and vendor failures never blame Seedance and state nothing was charged', () => {
  const promptError = 'Vendor job failed: Vendor task hw-123 ended with status=FAILED: {"code":"InvalidParameter","message":"Could not process with this prompt","request_id":"req-hw-1"}';
  for (const model of ['happywan', 'happywan-prime', 'happywan-uncensored', 'happywan-prime-uncensored']) {
    const res = runWan3Cli([
      '--json', '--video', '-m', model, '--duration', '45',
      'A sprawling multi-scene epic sequence.'
    ], {
      SOGNI_AGENT_TEST_VIDEO_PROJECT_ERROR: promptError
    });
    assert.equal(res.exitCode, 1);
    const payload = JSON.parse(res.stdout.trim());
    assert.equal(payload.success, false);
    assert.equal(payload.errorType, 'PARAMETER_INVALID', model);
    assert.equal(payload.errorCategory, 'schema_validation', model);
    assert.equal(payload.retryable, false, model);
    assert.match(payload.error, /HappyWan/, model);
    assert.match(payload.error, /Could not process with this prompt/, model);
    assert.match(payload.error, /DashScope|shorten|simplify/i, model);
    assert.match(payload.error, /Nothing was charged for this attempt\./, model);
    assert.doesNotMatch(payload.error, /Seedance/i, model);
    assert.doesNotMatch(payload.error, /quick retry usually clears it up/i, model);
  }

  // Generic HappyWan vendor failure preserves real detail, never blames Seedance, and adds nothing-charged note
  const genericFailure = 'Vendor job failed: Vendor task hw-999 ended with status=FAILED: upstream worker crashed';
  const genericRes = runWan3Cli([
    '--json', '--video', '-m', 'happywan',
    'A calm alpine lake at dawn.'
  ], {
    SOGNI_AGENT_TEST_VIDEO_PROJECT_ERROR: genericFailure
  });
  assert.equal(genericRes.exitCode, 1);
  const genericPayload = JSON.parse(genericRes.stdout.trim());
  assert.equal(genericPayload.errorType, 'GPU_WORKER_FAILED');
  assert.equal(genericPayload.errorCategory, 'transient_failure');
  assert.equal(genericPayload.retryable, true);
  assert.match(genericPayload.error, /HappyWan/);
  assert.match(genericPayload.error, /upstream worker crashed/);
  assert.match(genericPayload.error, /Nothing was charged for this attempt\./);
  assert.doesNotMatch(genericPayload.error, /Seedance/i);

  // Does not duplicate "Nothing was charged" when already present
  const alreadyNotedRes = runWan3Cli([
    '--json', '--video', '-m', 'happywan',
    'A calm alpine lake at dawn.'
  ], {
    SOGNI_AGENT_TEST_VIDEO_PROJECT_ERROR: 'Vendor job failed: upstream timeout. Nothing was charged.'
  });
  const alreadyNotedPayload = JSON.parse(alreadyNotedRes.stdout.trim());
  assert.equal((alreadyNotedPayload.error.match(/nothing was charged/gi) || []).length, 1);

  // Wan 3 InvalidParameter names Wan 3, never Seedance, and is non-retryable
  const wan3Res = runWan3Cli([
    '--json', '--video', '-m', 'wan3.0-video',
    'A glowing lantern floating downriver.'
  ], {
    SOGNI_AGENT_TEST_VIDEO_PROJECT_ERROR: 'Vendor job failed: Vendor task w3-42 ended with status=FAILED: {"code":"InvalidParameter","message":"Unsupported audio track"}'
  });
  assert.equal(wan3Res.exitCode, 1);
  const wan3Payload = JSON.parse(wan3Res.stdout.trim());
  assert.equal(wan3Payload.errorType, 'PARAMETER_INVALID');
  assert.equal(wan3Payload.errorCategory, 'schema_validation');
  assert.equal(wan3Payload.retryable, false);
  assert.match(wan3Payload.error, /Wan 3/);
  assert.match(wan3Payload.error, /Unsupported audio track/);
  assert.match(wan3Payload.error, /Nothing was charged for this attempt\./);
  assert.doesNotMatch(wan3Payload.error, /Seedance/i);

  // Shared vendorModelPremiumPayloadFromError still triggers for HappyWan
  const premiumRes = runWan3Cli([
    '--json', '--video', '-m', 'happywan',
    'A sunrise over mountains.'
  ], {
    SOGNI_AGENT_TEST_VIDEO_PROJECT_ERROR: 'Third-party vendor model happywan requires Premium Spark Points; Free Spark cannot be used.'
  });
  assert.equal(premiumRes.exitCode, 1);
  const premiumPayload = JSON.parse(premiumRes.stdout.trim());
  assert.equal(premiumPayload.errorType, 'COST_LIMIT_EXCEEDED');
  assert.equal(premiumPayload.errorCategory, 'insufficient_credits');
  assert.equal(premiumPayload.retryable, false);
  assert.equal(premiumPayload.metadata.error, 'vendor_model_premium_required');
  assert.equal(premiumPayload.purchaseAction, true);
});

test('json error: HappyWan/Wan 3 content-policy refusals, Seedance-recommending NSFW refusals, and normalized sogni-socket messages', () => {
  // 1. HappyWan DataInspectionFailed inside Vendor job failed wrapper -> SAFETY_REJECTED (NOT GPU_WORKER_FAILED)
  const hwPolicyRes = runWan3Cli([
    '--json', '--video', '-m', 'happywan',
    'A dramatic rooftop standoff.'
  ], {
    SOGNI_AGENT_TEST_VIDEO_PROJECT_ERROR: 'Vendor job failed: Vendor task hw-456 ended with status=FAILED: {"code":"DataInspectionFailed","message":"Input data may contain inappropriate content."}'
  });
  assert.equal(hwPolicyRes.exitCode, 1);
  const hwPolicyPayload = JSON.parse(hwPolicyRes.stdout.trim());
  assert.equal(hwPolicyPayload.success, false);
  assert.equal(hwPolicyPayload.errorType, 'SAFETY_REJECTED');
  assert.equal(hwPolicyPayload.errorCategory, 'content_refused');
  assert.equal(hwPolicyPayload.retryable, false);
  assert.equal(hwPolicyPayload.metadata.error, 'happywan_content_policy');
  assert.match(hwPolicyPayload.error, /HappyWan/);
  assert.match(hwPolicyPayload.error, /inappropriate content/i);
  assert.match(hwPolicyPayload.error, /Nothing was charged for this attempt\./);
  assert.doesNotMatch(hwPolicyPayload.error, /Seedance/i);

  // Wan 3 DataInspectionFailed inside Vendor job failed wrapper -> SAFETY_REJECTED
  const wan3PolicyRes = runWan3Cli([
    '--json', '--video', '-m', 'wan3.0-video',
    'A dramatic rooftop standoff.'
  ], {
    SOGNI_AGENT_TEST_VIDEO_PROJECT_ERROR: 'Vendor job failed: Vendor task w3-456 ended with status=FAILED: {"code":"DataInspectionFailed","message":"Input data may contain inappropriate content."}'
  });
  assert.equal(wan3PolicyRes.exitCode, 1);
  const wan3PolicyPayload = JSON.parse(wan3PolicyRes.stdout.trim());
  assert.equal(wan3PolicyPayload.errorType, 'SAFETY_REJECTED');
  assert.equal(wan3PolicyPayload.errorCategory, 'content_refused');
  assert.equal(wan3PolicyPayload.retryable, false);
  assert.equal(wan3PolicyPayload.metadata.error, 'wan3_content_policy');
  assert.match(wan3PolicyPayload.error, /Wan 3/);
  assert.doesNotMatch(wan3PolicyPayload.error, /Seedance/i);

  // 2. HappyWan forced-NSFW refusal that mentions Seedance 2.5 Uncensored must NEVER be hijacked by Seedance matchers
  const nsfwRefusal = "This 3rd party API model doesn't allow NSFW oriented prompts. Please try HappyWan Uncensored, Wan 3 Uncensored, Seedance 2.5 Uncensored, Seedance 2.0 Mini Uncensored or MiniMax H3 instead.";
  const nsfwRes = runWan3Cli([
    '--json', '--video', '-m', 'happywan',
    'An adult scene.'
  ], {
    SOGNI_AGENT_TEST_VIDEO_PROJECT_ERROR: nsfwRefusal
  });
  assert.equal(nsfwRes.exitCode, 1);
  const nsfwPayload = JSON.parse(nsfwRes.stdout.trim());
  assert.equal(nsfwPayload.success, false);
  assert.equal(nsfwPayload.errorType, 'SAFETY_REJECTED');
  assert.equal(nsfwPayload.errorCategory, 'content_refused');
  assert.equal(nsfwPayload.retryable, false);
  assert.equal(nsfwPayload.metadata.error, 'happywan_content_policy');
  assert.match(nsfwPayload.error, /doesn't allow NSFW oriented prompts/);
  assert.match(nsfwPayload.error, /HappyWan Uncensored/);
  assert.match(nsfwPayload.error, /Nothing was charged for this attempt\./);
  assert.doesNotMatch(nsfwPayload.error, /Seedance's content check/i);

  // 3. Normalized sogni-socket message: matches PARAMETER_INVALID, no double guidance, no double "Nothing was charged"
  const normalizedSocketMsg = "HappyWan's provider could not process this prompt and did not return a more specific reason. Nothing was charged for this attempt. This often happens on very long or complex 45-second prompts — try shortening the duration or simplifying the prompt, then try again.";
  const normalizedRes = runWan3Cli([
    '--json', '--video', '-m', 'happywan', '--duration', '45',
    'A sprawling multi-scene epic sequence.'
  ], {
    SOGNI_AGENT_TEST_VIDEO_PROJECT_ERROR: normalizedSocketMsg
  });
  assert.equal(normalizedRes.exitCode, 1);
  const normalizedPayload = JSON.parse(normalizedRes.stdout.trim());
  assert.equal(normalizedPayload.success, false);
  assert.equal(normalizedPayload.errorType, 'PARAMETER_INVALID');
  assert.equal(normalizedPayload.errorCategory, 'schema_validation');
  assert.equal(normalizedPayload.retryable, false);
  assert.equal(normalizedPayload.metadata.error, 'happywan_invalid_parameter');
  assert.equal(normalizedPayload.error, normalizedSocketMsg);
  assert.equal((normalizedPayload.error.match(/try shortening the duration or simplifying the prompt/gi) || []).length, 1);
  assert.equal((normalizedPayload.error.match(/nothing was charged/gi) || []).length, 1);
  assert.doesNotMatch(normalizedPayload.error, /HappyWan rejected the request:/);

  // 4. PROJECT_FAILED event preserves vendorFailureCategory and vendorErrorCode
  const projectFailedPolicyRes = runWan3Cli([
    '--json', '--video', '-m', 'happywan',
    'A dramatic scene.'
  ], {
    SOGNI_AGENT_TEST_FAILURE_EVENT_JSON: JSON.stringify({
      event: 'PROJECT_FAILED',
      payload: {
        error: {
          message: 'Vendor job failed: Vendor task hw-777 ended with status=FAILED: upstream policy block',
          vendorFailureCategory: 'content_policy',
          vendorErrorCode: 'DataInspectionFailed'
        }
      }
    })
  });
  assert.equal(projectFailedPolicyRes.exitCode, 1);
  const projectFailedPolicyPayload = JSON.parse(projectFailedPolicyRes.stdout.trim());
  assert.equal(projectFailedPolicyPayload.errorType, 'SAFETY_REJECTED');
  assert.equal(projectFailedPolicyPayload.errorCategory, 'content_refused');
  assert.equal(projectFailedPolicyPayload.retryable, false);
  assert.equal(projectFailedPolicyPayload.metadata.error, 'happywan_content_policy');
  assert.equal(projectFailedPolicyPayload.metadata.vendorErrorCode, 'DataInspectionFailed');

  const projectFailedValidationRes = runWan3Cli([
    '--json', '--video', '-m', 'happywan',
    'A complex prompt.'
  ], {
    SOGNI_AGENT_TEST_FAILURE_EVENT_JSON: JSON.stringify({
      event: 'PROJECT_FAILED',
      payload: {
        error: {
          message: 'Vendor job failed: rejected prompt input',
          vendorFailureCategory: 'input_validation',
          vendorErrorCode: 'InvalidParameter'
        }
      }
    })
  });
  assert.equal(projectFailedValidationRes.exitCode, 1);
  const projectFailedValidationPayload = JSON.parse(projectFailedValidationRes.stdout.trim());
  assert.equal(projectFailedValidationPayload.errorType, 'PARAMETER_INVALID');
  assert.equal(projectFailedValidationPayload.errorCategory, 'schema_validation');
  assert.equal(projectFailedValidationPayload.retryable, false);
  assert.equal(projectFailedValidationPayload.metadata.error, 'happywan_invalid_parameter');
  assert.equal(projectFailedValidationPayload.metadata.vendorErrorCode, 'InvalidParameter');
});

test('video wait timeout scales up from estimatedRenderSeconds / estimatedTotalSeconds unless explicit -t is passed', () => {
  const delayedCompletion = JSON.stringify([{ afterMs: 1, channel: 'project', name: 'project', event: { type: 'queued' } }]);
  // 2648s render estimate -> ceil(2648 * 1.5) = 3972s = 3,972,000ms
  const scaled = runWan3Cli([
    '--video', '-m', 'happywan', '--duration', '45',
    'A long continuous dolly shot.'
  ], {
    SOGNI_AGENT_TEST_RECORD_TIMEOUTS: '1',
    SOGNI_AGENT_TEST_SDK_EVENTS_JSON: delayedCompletion,
    SOGNI_AGENT_TEST_ESTIMATE_JSON: JSON.stringify({ spark: '10', estimatedRenderSeconds: 2648 })
  });
  assert.equal(scaled.exitCode, 0, scaled.stderr);
  assert.ok(scaled.state.recordedTimeouts?.includes(3972000), `Expected 3972000ms timeout, got: ${JSON.stringify(scaled.state.recordedTimeouts)}`);
  assert.match(scaled.stderr, /Extended video wait timeout to 3972s/);

  // Larger estimatedTotalSeconds caps at 90 min (5,400,000ms)
  const capped = runWan3Cli([
    '--video', '-m', 'happywan', '--duration', '45',
    'A very long queued render.'
  ], {
    SOGNI_AGENT_TEST_RECORD_TIMEOUTS: '1',
    SOGNI_AGENT_TEST_SDK_EVENTS_JSON: delayedCompletion,
    SOGNI_AGENT_TEST_ESTIMATE_JSON: JSON.stringify({ spark: '10', estimatedRenderSeconds: 2648, estimatedTotalSeconds: 4500 })
  });
  assert.equal(capped.exitCode, 0, capped.stderr);
  assert.ok(capped.state.recordedTimeouts?.includes(5400000), `Expected 5400000ms cap, got: ${JSON.stringify(capped.state.recordedTimeouts)}`);

  // Short render estimate keeps the 30 min (1,800,000ms) floor
  const shortEst = runWan3Cli([
    '--video', '-m', 'happywan', '--duration', '5',
    'A quick clip.'
  ], {
    SOGNI_AGENT_TEST_RECORD_TIMEOUTS: '1',
    SOGNI_AGENT_TEST_SDK_EVENTS_JSON: delayedCompletion,
    SOGNI_AGENT_TEST_ESTIMATE_JSON: JSON.stringify({ spark: '10', estimatedRenderSeconds: 120 })
  });
  assert.equal(shortEst.exitCode, 0, shortEst.stderr);
  assert.ok(shortEst.state.recordedTimeouts?.includes(1800000), `Expected 1800000ms floor, got: ${JSON.stringify(shortEst.state.recordedTimeouts)}`);
  assert.doesNotMatch(shortEst.stderr, /Extended video wait timeout/);

  // Explicit -t overrides scaling
  const explicit = runWan3Cli([
    '--video', '-m', 'happywan', '--duration', '45', '-t', '600',
    'An explicit timeout run.'
  ], {
    SOGNI_AGENT_TEST_RECORD_TIMEOUTS: '1',
    SOGNI_AGENT_TEST_SDK_EVENTS_JSON: delayedCompletion,
    SOGNI_AGENT_TEST_ESTIMATE_JSON: JSON.stringify({ spark: '10', estimatedRenderSeconds: 2648 })
  });
  assert.equal(explicit.exitCode, 0, explicit.stderr);
  assert.ok(explicit.state.recordedTimeouts?.includes(600000), `Expected explicit 600000ms timeout, got: ${JSON.stringify(explicit.state.recordedTimeouts)}`);
  assert.doesNotMatch(explicit.stderr, /Extended video wait timeout/);
});

test('Ming Image 0.2 Design accepts --image-background transparent, defaults to 180s timeout, and Design-Layer requires --decompose-image', () => {
  const delayedCompletion = JSON.stringify([{ afterMs: 1, channel: 'project', name: 'project', event: { type: 'queued' } }]);
  // --image-background transparent aliases to --transparent on Ming Image 0.2 Design
  const aliasPng = runCli(['-m', 'ming-image-design', '--image-background', 'transparent', 'A sticker'], {
    SOGNI_AGENT_TEST_RECORD_TIMEOUTS: '1',
    SOGNI_AGENT_TEST_SDK_EVENTS_JSON: delayedCompletion
  });
  assert.equal(aliasPng.exitCode, 0, aliasPng.stderr);
  assert.equal(aliasPng.state.lastImageProject.modelId, 'ming_image_02_design_int8_convrot');
  assert.equal(aliasPng.state.lastImageProject.transparentBackground, true);
  assert.equal(aliasPng.state.lastImageProject.outputFormat, 'png');
  assert.ok(aliasPng.state.recordedTimeouts?.includes(180000), `Expected 180000ms Ming timeout, got: ${JSON.stringify(aliasPng.state.recordedTimeouts)}`);

  // Respects explicit --format webp and explicit -t override
  const aliasWebp = runCli(['-m', 'ming_image_02_design_int8_convrot', '--image-background', 'transparent', '--format', 'webp', '-t', '45', 'A badge'], {
    SOGNI_AGENT_TEST_RECORD_TIMEOUTS: '1',
    SOGNI_AGENT_TEST_SDK_EVENTS_JSON: delayedCompletion
  });
  assert.equal(aliasWebp.exitCode, 0, aliasWebp.stderr);
  assert.equal(aliasWebp.state.lastImageProject.transparentBackground, true);
  assert.equal(aliasWebp.state.lastImageProject.outputFormat, 'webp');
  assert.ok(aliasWebp.state.recordedTimeouts?.includes(45000), `Expected explicit 45000ms timeout, got: ${JSON.stringify(aliasWebp.state.recordedTimeouts)}`);

  // Non-transparent --image-background gives Ming-specific message
  expectCliError(
    ['-m', 'ming-image-design', '--image-background', 'opaque', 'A poster'],
    'Ming Image 0.2 Design only supports --transparent (or --image-background transparent).'
  );

  // Mixing GPT-Image-only flags on Ming still rejects cleanly
  expectCliError(
    ['-m', 'ming-image-design', '--image-background', 'transparent', '--image-quality', 'high', 'A sticker'],
    'require a GPT Image model'
  );

  // Calling Design-Layer without --decompose-image fails fast with clear guidance
  for (const model of ['ming_image_02_design_layer_int8_convrot', 'ming-image-design-layer']) {
    expectCliError(
      ['-m', model, 'Decompose into layers'],
      'sogni-agent --decompose-image <image>'
    );
    expectCliError(
      ['-m', model, '-c', SCREENSHOT_FIXTURE, 'Decompose into layers'],
      'sogni-agent --decompose-image <image>'
    );
  }
});

test('-c unsupported-model error hint includes seedream-5-5 / seedream-5-5-uncensored', () => {
  const { exitCode, stderr } = runCli(['-m', 'z_image_turbo_bf16', '-c', SCREENSHOT_FIXTURE, 'edit this image']);
  assert.equal(exitCode, 1);
  assert.match(stderr, /does not support context images/);
  assert.match(stderr, /seedream-5-5 \/ seedream-5-5-uncensored/);
});

test('--api-chat preserves structured REST 4078 and 4063 partner-LLM billing errors with Premium Spark guidance', async () => {
  let mode = '4078';
  const server = createServer((req, res) => {
    req.resume();
    req.on('end', () => {
      res.statusCode = 402;
      res.setHeader('Content-Type', 'application/json');
      if (mode === '4078') {
        res.end(JSON.stringify({
          error: {
            message: 'Unlimited billing is not available for Claude Opus 5.6. Use Premium Spark Points.',
            type: 'insufficient_quota',
            code: 'insufficient_quota',
            details: { code: '4078', type: 'subscription_billing_unavailable' }
          }
        }));
      } else {
        res.end(JSON.stringify({
          error: {
            message: 'Gemini 4 Neon requires Premium Spark Points',
            type: 'insufficient_quota',
            code: 'insufficient_quota',
            details: { code: '4063', type: 'premium_payment_required' }
          }
        }));
      }
    });
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const apiBaseUrl = `http://127.0.0.1:${port}`;
  try {
    const res4078 = await runCliAsync([
      '--api-chat', '--api-base-url', apiBaseUrl,
      '--llm-model', 'claude-opus-5.6', '--billing-mode', 'subscription', '--json',
      'hello'
    ], { SOGNI_ALLOW_UNSAFE_API_BASE_URL: '1' });
    assert.equal(res4078.exitCode, 1);
    const p4078 = JSON.parse(res4078.stdout.trim());
    assert.equal(p4078.errorCode, '4078');
    assert.equal(p4078.errorCategory, 'subscription_billing');
    assert.equal(p4078.purchaseAction, true);
    assert.equal(p4078.purchaseLabel, 'Get Premium Spark');
    assert.match(p4078.hint, /Claude Opus 5\.6/);

    mode = '4063';
    const res4063 = await runCliAsync([
      '--api-chat', '--api-base-url', apiBaseUrl,
      '--llm-model', 'gemini-4-neon', '--token-type', 'sogni', '--json',
      'hello'
    ], { SOGNI_ALLOW_UNSAFE_API_BASE_URL: '1' });
    assert.equal(res4063.exitCode, 1);
    const p4063 = JSON.parse(res4063.stdout.trim());
    assert.equal(p4063.errorCode, '4063');
    assert.equal(p4063.errorType, 'COST_LIMIT_EXCEEDED');
    assert.equal(p4063.errorCategory, 'insufficient_credits');
    assert.equal(p4063.retryable, false);
    assert.equal(p4063.purchaseAction, true);
    assert.equal(p4063.purchaseLabel, 'Get Premium Spark');
    assert.match(p4063.hint, /Premium Spark Points/i);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
