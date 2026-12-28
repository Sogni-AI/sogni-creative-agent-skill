import assert from 'node:assert/strict';
import { test } from 'node:test';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import {
  KANDINSKY_IMAGESR2_MODEL_ID,
  MINIMAX_H3_CONTROL_MODEL_ID,
  MINIMAX_H3_CONTROL_TYPES,
  MOSS_STEPPE_2X_MODEL_ID,
  SEED_AUDIO_MODEL_ID,
  SEED_AUDIO_UNCENSORED_MODEL_ID,
  SEED_TTS_MODEL_ID,
  countSeedTtsCharacters,
  kandinskyTileCount,
  resolveKandinskyVariantFromScale,
  validateKandinskyImageSr2Source,
  validateMiniMaxH3ControlCliOptions,
  validateMossSteppe2xSize
} from '../seed-media-helpers.mjs';

const REPO_ROOT = resolve(process.cwd());
const CLI_PATH = join(REPO_ROOT, 'sogni-agent.mjs');
const LOADER_PATH = join(REPO_ROOT, 'test', 'loader.mjs');

function createPngFixture(dir, name, width, height) {
  const path = join(dir, name);
  const bytes = Buffer.alloc(24);
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
  bytes.writeUInt32BE(13, 8);
  bytes.write('IHDR', 12, 'ascii');
  bytes.writeUInt32BE(width, 16);
  bytes.writeUInt32BE(height, 20);
  writeFileSync(path, bytes);
  return path;
}

function runCli(args, { extraEnv = {} } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'sogni-skill-parity-'));
  const statePath = join(dir, 'state.json');
  const result = spawnSync(
    process.execPath,
    ['--loader', LOADER_PATH, CLI_PATH, '--no-update-check', ...args],
    {
      cwd: dir,
      encoding: 'utf8',
      env: {
        ...process.env,
        HOME: dir,
        SOGNI_API_KEY: 'test-api-key',
        SOGNI_AGENT_TEST_STATE_PATH: statePath,
        SOGNI_AGENT_TEST_NO_DOWNLOAD: '1',
        OPENCLAW_PLUGIN_CONFIG: '',
        ...extraEnv
      }
    }
  );
  let state = null;
  try {
    state = JSON.parse(readFileSync(statePath, 'utf8'));
  } catch {
    state = null;
  }
  rmSync(dir, { recursive: true, force: true });
  return { ...result, state };
}

test('Kandinsky ImageSR 2.0 helper math and opt-in CLI --upscale flow', () => {
  assert.equal(kandinskyTileCount('x1', 2048, 2048), 9);
  assert.equal(kandinskyTileCount('x2', 2048, 2048), 25);
  assert.equal(kandinskyTileCount('x4', 2048, 2048), 121);
  assert.equal(resolveKandinskyVariantFromScale(1), 'x1');
  assert.equal(resolveKandinskyVariantFromScale(2), 'x2');
  assert.equal(resolveKandinskyVariantFromScale(4), 'x4');
  assert.throws(() => resolveKandinskyVariantFromScale(3), /1, 2, or 4/);
  assert.throws(() => validateKandinskyImageSr2Source('x2', 4096, 4096), /25 tiles/);

  const dir = mkdtempSync(join(tmpdir(), 'sogni-kandinsky-fixture-'));
  try {
    const img = createPngFixture(dir, 'src.png', 512, 512);
    const quote = runCli(['--upscale', img, '-m', 'kandinsky-imagesr2', '--upscale-scale', '4', '--quote', '--json']);
    assert.equal(quote.status, 0, quote.stderr);
    assert.equal(quote.state?.lastEstimateImageCost?.model, KANDINSKY_IMAGESR2_MODEL_ID);
    assert.equal(quote.state?.lastEstimateImageCost?.templateVariant, 'x4');
    assert.equal(quote.state?.lastEstimateImageCost?.width, 512);
    assert.equal(quote.state?.lastEstimateImageCost?.height, 512);

    const submit = runCli(['--upscale', img, '-m', 'kandinsky-imagesr2', '--upscale-scale', '2', '--json']);
    assert.equal(submit.status, 0, submit.stderr);
    assert.equal(submit.state?.lastImageProject?.modelId, KANDINSKY_IMAGESR2_MODEL_ID);
    assert.equal(submit.state?.lastImageProject?.templateVariant, 'x2');
    assert.equal(submit.state?.lastImageProject?.width, 512);
    assert.equal(submit.state?.lastImageProject?.height, 512);

    const badScale = runCli(['--upscale', img, '-m', 'kandinsky-imagesr2', '--upscale-scale', '3', '--json']);
    assert.notEqual(badScale.status, 0);
    assert.match(badScale.stderr + badScale.stdout, /1, 2, or 4/);

    const badRtxScale = runCli(['--upscale', img, '--upscale-scale', '1', '--json']);
    assert.notEqual(badRtxScale.status, 0);
    assert.match(badRtxScale.stderr + badRtxScale.stdout, /rtx_vsr_pro/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('MOSS Upscale 2x (Steppe) validates square 1024/2048 and rejects rope scales / image refs', () => {
  assert.doesNotThrow(() => validateMossSteppe2xSize(1024, 1024));
  assert.doesNotThrow(() => validateMossSteppe2xSize(2048, 2048));
  assert.throws(() => validateMossSteppe2xSize(1536, 1536), /1024x1024 or 2048x2048/);

  const quote = runCli(['-m', 'moss-steppe-2x', '-w', '2048', '-h', '2048', '--quote', '--json', 'Architectural study']);
  assert.equal(quote.status, 0, quote.stderr);
  assert.equal(quote.state?.lastEstimateImageCost?.model, MOSS_STEPPE_2X_MODEL_ID);
  assert.equal(quote.state?.lastEstimateImageCost?.width, 2048);
  assert.equal(quote.state?.lastEstimateImageCost?.height, 2048);

  const badSize = runCli(['-m', 'moss-steppe-2x', '-w', '1536', '-h', '1536', '--json', 'Architectural study']);
  assert.notEqual(badSize.status, 0);
  assert.match(badSize.stderr + badSize.stdout, /1024x1024 or 2048x2048/);

  const badRope = runCli(['-m', 'moss-steppe-2x', '--moss-rope-scale-x', '2', '--json', 'Architectural study']);
  assert.notEqual(badRope.status, 0);
  assert.match(badRope.stderr + badRope.stdout, /MOSS-Image/);
});

test('Seed TTS 3.0 counts Han characters 2x and quotes/submits cleanly without altering Qwen3-TTS default', () => {
  assert.equal(countSeedTtsCharacters('A漢字'), 5);

  const quote = runCli([
    '--speech',
    '-m', 'seed-tts-3-0',
    '--speech-voice', 'multi_male_michael_v3_uranus_bigtts',
    '--language', 'en',
    '--voice-description', 'Warm narrator',
    '--speech-speed', '1.1',
    '--speech-captions',
    '--speech-sample-rate', '48000',
    '--quote',
    '--json',
    'A漢字'
  ]);
  assert.equal(quote.status, 0, quote.stderr);
  const lastGet = quote.state?.socketGets?.at(-1);
  assert.equal(lastGet?.path, `/api/v1/job-audio/estimate/spark/${SEED_TTS_MODEL_ID}/30/1/1`);
  assert.equal(lastGet?.query?.characters, 5);

  const submit = runCli([
    '--speech',
    '-m', 'seed-tts-3-0',
    '--speech-voice', 'multi_male_michael_v3_uranus_bigtts',
    '--language', 'en',
    '--voice-description', 'Warm narrator',
    '--speech-speed', '1.1',
    '--speech-captions',
    '--speech-sample-rate', '48000',
    '--json',
    'A漢字'
  ]);
  assert.equal(submit.status, 0, submit.stderr);
  assert.equal(submit.state?.lastAudioProject?.modelId, SEED_TTS_MODEL_ID);
  assert.equal(submit.state?.lastAudioProject?.speaker, 'multi_male_michael_v3_uranus_bigtts');
  assert.equal(submit.state?.lastAudioProject?.instruct, 'Warm narrator');
  assert.deepEqual(submit.state?.lastAudioProject?.speechDelivery, { speed: 1.1 });
  assert.deepEqual(submit.state?.lastAudioProject?.speechOptions, { sampleRate: 48000 });
  assert.equal(submit.state?.lastAudioProject?.speechCaptions, true);

  // Explicit --speech-mode seed-tts selects Seed TTS 3.0; incompatible modes still fail.
  const modeQuote = runCli(['--speech', '--speech-mode', 'seed-tts', '--quote', '--json', 'Hello']);
  assert.equal(modeQuote.status, 0, modeQuote.stderr);
  assert.equal(modeQuote.state?.socketGets?.at(-1)?.path, `/api/v1/job-audio/estimate/spark/${SEED_TTS_MODEL_ID}/30/1/1`);
  const badMode = runCli(['--speech', '-m', 'seed-tts-3-0', '--speech-mode', 'clone', '--quote', '--json', 'Hello']);
  assert.notEqual(badMode.status, 0);
  assert.match(badMode.stdout + badMode.stderr, /Seed TTS 3\.0 uses catalog speakers/);

  // Default --speech without -m stays on Qwen3-TTS.
  const qwenQuote = runCli(['--speech', '--quote', '--json', 'Hello world']);
  assert.equal(qwenQuote.status, 0, qwenQuote.stderr);
  const qwenGet = qwenQuote.state?.socketGets?.at(-1);
  assert.match(qwenGet?.path || '', /qwen3_tts_/);
});

test('Seed Audio 1.5 supports generate, translate, separate and /api/v1/job-audio/quote', () => {
  const quote = runCli([
    '--seed-audio', 'translate',
    '-m', 'seed-audio-1-5-uncensored',
    '--ref-video', 'https://example.com/scene.mp4',
    '--seed-audio-target-language', 'es-MX',
    '--seed-audio-include', 'video_url,subtitles.srt',
    '--quote',
    '--json'
  ]);
  assert.equal(quote.status, 0, quote.stderr);
  const post = quote.state?.socketPosts?.at(-1);
  assert.equal(post?.path, '/api/v1/job-audio/quote');
  assert.equal(post?.body?.model, SEED_AUDIO_UNCENSORED_MODEL_ID);
  assert.equal(post?.body?.seedAudioOperation, 'translate');
  assert.deepEqual(post?.body?.referenceVideoUrls, ['https://example.com/scene.mp4']);

  const submit = runCli([
    '--seed-audio', 'translate',
    '-m', 'seed-audio-1-5-uncensored',
    '--ref-video', 'https://example.com/scene.mp4',
    '--seed-audio-target-language', 'es-MX',
    '--seed-audio-include', 'video_url,subtitles.srt',
    '--seed-audio-quote-id', 'quote-123',
    '--json'
  ]);
  assert.equal(submit.status, 0, submit.stderr);
  assert.equal(submit.state?.lastAudioProject?.modelId, SEED_AUDIO_UNCENSORED_MODEL_ID);
  assert.equal(submit.state?.lastAudioProject?.seedAudioOperation, 'translate');
  assert.deepEqual(submit.state?.lastAudioProject?.seedAudioDubbing, { targetLanguage: 'es-MX' });
  assert.deepEqual(submit.state?.lastAudioProject?.seedAudioInclude, ['video_url', 'subtitles.srt']);
  assert.equal(submit.state?.lastAudioProject?.seedAudioQuoteId, 'quote-123');

  const badTranslate = runCli(['--seed-audio', 'translate', '--ref-video', 'https://example.com/scene.mp4', '--json']);
  assert.notEqual(badTranslate.status, 0);
  assert.match(badTranslate.stderr + badTranslate.stdout, /--seed-audio-target-language/);
  assert.equal(SEED_AUDIO_MODEL_ID, 'seed-audio-1-5');

  // Extended Seed TTS options (ogg, private voice, similarityBoost, sessionId, bitrate, silence, markdown, no-normalize)
  const ttsExt = runCli([
    '--speech', '-m', 'seed-tts-3-0',
    '--output-format', 'ogg',
    '--speech-sample-rate', '48000',
    '--speech-bitrate', '160000',
    '--speech-silence-ms', '500',
    '--no-speech-normalize',
    '--speech-markdown',
    '--speech-private-voice', '11111111-2222-3333-4444-555555555555',
    '--speech-similarity-boost',
    '--speech-session-id', 'episode-1',
    '--json',
    '[whispering] Quiet on set.'
  ]);
  assert.equal(ttsExt.status, 0, ttsExt.stderr);
  assert.equal(ttsExt.state?.lastAudioProject?.outputFormat, 'ogg');
  assert.deepEqual(ttsExt.state?.lastAudioProject?.speechOptions, {
    sampleRate: 48000,
    bitRate: 160000,
    trailingSilenceMs: 500,
    normalizeText: false,
    parseMarkdown: true,
    privateVoiceId: '11111111-2222-3333-4444-555555555555',
    similarityBoost: true,
    sessionId: 'episode-1'
  });

  // Extended Seed Audio dubbing flags + separation max-seconds up to 2160 + pcm/ogg output format
  const sepQuote = runCli([
    '--seed-audio', 'separate',
    '--ref-audio', 'https://example.com/mix.wav',
    '--seed-audio-max-seconds', '900',
    '--output-format', 'pcm',
    '--quote', '--json',
    'Track 1: dialogue. Track 2: piano.'
  ]);
  assert.equal(sepQuote.status, 0, sepQuote.stderr);
  assert.equal(sepQuote.state?.socketPosts?.at(-1)?.body?.maxBilledSeconds, 900);

  const dubExt = runCli([
    '--seed-audio', 'translate',
    '--ref-video', 'https://example.com/scene.mp4',
    '--seed-audio-target-language', 'es-MX',
    '--seed-audio-dialogue-enhancement', 'high',
    '--seed-audio-glossary', 'Sogni=Sogni',
    '--seed-audio-quote-id', 'q-dub',
    '--output-format', 'ogg',
    '--json'
  ]);
  assert.equal(dubExt.status, 0, dubExt.stderr);
  assert.equal(dubExt.state?.lastAudioProject?.outputFormat, 'ogg');
  assert.deepEqual(dubExt.state?.lastAudioProject?.seedAudioDubbing, {
    targetLanguage: 'es-MX',
    dialogueEnhancement: 'high',
    glossaries: [{ source: 'Sogni', target: 'Sogni' }]
  });
});

test('MiniMax H3 Video Control supports all 5 advertised guides (incl. pose) and rejects invalid combos', () => {
  for (const guide of ['depth', 'hed', 'mlsd', 'pose', 'canny']) {
    assert.ok(MINIMAX_H3_CONTROL_TYPES.includes(guide));
    assert.equal(
      validateMiniMaxH3ControlCliOptions({ videoControlNetName: guide, refVideo: 'src.mp4' }),
      guide
    );
  }
  assert.equal(
    validateMiniMaxH3ControlCliOptions({
      videoControlNetName: 'inpaint',
      refVideo: 'src.mp4',
      refMask: 'mask.png',
      preserveUnmasked: true
    }),
    'inpaint'
  );
  assert.throws(
    () => validateMiniMaxH3ControlCliOptions({ videoControlNetName: 'inpaint', refVideo: 'src.mp4' }),
    /requires --mask/
  );
  assert.throws(
    () => validateMiniMaxH3ControlCliOptions({
      videoControlNetName: 'depth',
      refVideo: 'src.mp4',
      refMaskVideo: 'mask.mp4',
      preserveUnmasked: true
    }),
    /still --mask/
  );

  const dir = mkdtempSync(join(tmpdir(), 'sogni-h3-control-fixture-'));
  try {
    const fakeVid = join(dir, 'source.mp4');
    writeFileSync(fakeVid, Buffer.from('00000018667479706d703432', 'hex'));
    const quote = runCli([
      '--video',
      '-m', 'minimax-h3-control',
      '--ref-video', fakeVid,
      '--control-type', 'pose',
      '--control-guidance-start', '0.1',
      '--control-guidance-end', '0.9',
      '--duration', '6',
      '--quote',
      '--json',
      'Neon cybernetic dancer moving on a wet stage'
    ]);
    assert.equal(quote.status, 0, quote.stderr);
    assert.equal(quote.state?.lastEstimateVideoCost?.modelId, MINIMAX_H3_CONTROL_MODEL_ID);

    const submitPose = runCli([
      '--video',
      '-m', 'minimax-h3-control',
      '--ref-video', fakeVid,
      '--control-type', 'pose',
      '--control-guidance-start', '0.1',
      '--control-guidance-end', '0.9',
      '--duration', '6',
      '--json',
      'Neon cybernetic dancer moving on a wet stage'
    ]);
    assert.equal(submitPose.status, 0, submitPose.stderr);
    assert.equal(submitPose.state?.lastVideoProject?.modelId, MINIMAX_H3_CONTROL_MODEL_ID);
    assert.deepEqual(submitPose.state?.lastVideoProject?.controlNet, {
      name: 'pose',
      guidanceStart: 0.1,
      guidanceEnd: 0.9
    });
    assert.equal(submitPose.state?.lastVideoProject?.detailerStrength, undefined);

    const maskImg = createPngFixture(dir, 'mask.png', 512, 512);
    const submitInpaint = runCli([
      '--video',
      '-m', 'minimax-h3-control',
      '--ref-video', fakeVid,
      '--control-type', 'inpaint',
      '--mask', maskImg,
      '--preserve-unmasked',
      '--duration', '6',
      '--json',
      'Replace sign with neon emblem'
    ]);
    assert.equal(submitInpaint.status, 0, submitInpaint.stderr);
    assert.equal(submitInpaint.state?.lastVideoProject?.controlNet?.name, 'inpaint');
    assert.equal(submitInpaint.state?.lastVideoProject?.controlNet?.preserveUnmasked, true);
    assert.ok(submitInpaint.state?.lastVideoProject?.referenceMask);

    // Non-control H3 model must still reject --control-type.
    const rejected = runCli([
      '--video',
      '-m', 'minimax-h3-t2v',
      '--control-type', 'pose',
      '--json',
      'Neon dancer'
    ]);
    assert.notEqual(rejected.status, 0);
    assert.match(rejected.stderr + rejected.stdout, /does not support ControlNet/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('reference docs and Hermes mirrors contain no upstream API provider wording', () => {
  for (const rel of [
    'references/models.md',
    '.agents/skills/sogni-creative-agent-skill/references/models.md',
    'references/video-prompting.md',
    '.agents/skills/sogni-creative-agent-skill/references/video-prompting.md',
    'SKILL.md'
  ]) {
    const text = readFileSync(join(REPO_ROOT, rel), 'utf8').toLowerCase();
    assert.ok(!text.includes('byteplus'), `${rel} must not mention BytePlus`);
    assert.ok(!text.includes('modelark'), `${rel} must not mention ModelArk`);
    assert.ok(!text.includes('volcengine'), `${rel} must not mention Volcengine`);
    assert.ok(!text.includes('runware'), `${rel} must not mention Runware`);
  }
});
