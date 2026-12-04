import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import { readLayerOptions, runLayerDecomposition } from '../ming-image-layers.mjs';

async function setup(t) {
  const root = await mkdtemp(join(tmpdir(), 'ming-layer-test-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const pngs = await Promise.all(Array.from({ length: 7 }, (_, i) => sharp({ create: { width: 4, height: 4,
    channels: 4, background: { r: i * 30, g: 20, b: 90, alpha: i / 7 } } }).png().toBuffer()));
  const calls = [];
  const job = { id: 'j', layerSet: { primaryRole: 'composite', width: 4, height: 4,
    layers: pngs.slice(1).map((_, i) => ({ index: i + 1, zIndex: 6 - i })) },
    getResultData: async () => new Blob([pngs[0]]), getLayerUrl: async z => String(z) };
  const sdk = { projects: { getModelOptions: async () => ({ mingLayerModes: ['general', 'boxes'],
    mingLayerCounts: { 512: [3, 4, 5, 6, 7, 8], 1024: [3, 4, 5, 6, 7, 8] } }),
    planLayers: async args => { calls.push(['plan', args]); return { layers: [{ description: 'Head' }] }; },
    estimateCost: async args => { calls.push(['quote', args]); return { spark: '1.23' }; },
    create: async args => { calls.push(['create', args]); return { id: 'p', jobs: [job], waitForCompletion: async () => {} }; } },
    mediaEncryption: { fetchDecrypted: async z => new Blob([pngs[7 - Number(z)]]) } };
  const args = { sdk, source: pngs[0], mingLayers: await readLayerOptions({}), directory: join(root, 'out'),
    settings: { network: 'fast', tokenType: 'spark' }, log() {} };
  return { args, calls, pngs, root };
}

test('default and draft quotes carry the exact requested settings without dispatch', async t => {
  const { args, calls } = await setup(t);
  for (const bucket of [1024, 512]) {
    args.mingLayers = await readLayerOptions(bucket === 512 ? { bucket: '512' } : {});
    const result = await runLayerDecomposition({ ...args, quoteOnly: true });
    assert.equal(result.quote.spark, '1.23'); // Synthetic amount returned verbatim by the hosted quote.
    assert.equal(calls.at(-1)[1].mingLayers.bucket, bucket);
  }
  assert.deepEqual(calls.map(c => c[0]), ['quote', 'quote']);
});

test('rigging saves only the editable plan', async t => {
  const { args, calls } = await setup(t);
  args.mingLayers = await readLayerOptions({ layers: '7' });
  await assert.rejects(runLayerDecomposition(args), /Count-only/);
  args.mingLayers = await readLayerOptions({ 'layer-mode': 'rigging' });
  await assert.rejects(runLayerDecomposition(args), /Available modes: general, boxes/);
  const caps = { mingLayerModes: ['rigging'], mingLayerCounts: { 1024: [6] } };
  args.sdk.projects.getModelOptions = async () => caps;
  await assert.rejects(runLayerDecomposition(args), /planning is unavailable/);
  caps.mingLayerPlan = true;
  const result = await runLayerDecomposition(args);
  assert.deepEqual(calls.map(c => c[0]), ['plan']);
  assert.deepEqual(JSON.parse(await readFile(result.path)), [{ description: 'Head' }]);
});

test('the CLI advertises and runs general planning only when the catalog enables it', async t => {
  const { args, calls } = await setup(t);
  const caps = { mingLayerModes: ['general', 'boxes'], mingLayerCounts: { 1024: [3, 4, 5, 6, 7, 8] } };
  args.sdk.projects.getModelOptions = async () => caps;
  await assert.rejects(runLayerDecomposition({ ...args, planOnly: true }), /planning is unavailable/);
  caps.mingLayerPlan = true;
  const offered = await runLayerDecomposition({ ...args, showOptions: true });
  assert.deepEqual(offered.planModes, ['general']);
  assert.match(offered.message, /Plan layers: --plan-layers/);
  assert.deepEqual(calls, []);
  await runLayerDecomposition({ ...args, planOnly: true });
  assert.deepEqual(calls.map(([action, options]) => [action, options.mode]), [['plan', 'general']]);
});

test('one job exports seven distinct original RGBA PNGs in manifest order', async t => {
  const { args, calls, pngs } = await setup(t);
  const { manifest } = await runLayerDecomposition(args);
  assert.deepEqual(calls.map(c => c[0]), ['quote', 'create']);
  assert.deepEqual(calls[0][1].mingLayers, calls[1][1].mingLayers);
  for (const [index, file] of [manifest.composite, ...manifest.layers.map(part => part.file)].entries()) {
    assert.deepEqual(await readFile(join(args.directory, file)), pngs[index]);
  }
});

test('member failure names the layer and never publishes a manifest', async t => {
  const { args } = await setup(t);
  args.sdk.mediaEncryption.fetchDecrypted = async () => { throw new Error('Expired'); };
  await assert.rejects(runLayerDecomposition(args), /layer-01.png/);
  await assert.rejects(readFile(join(args.directory, 'manifest.json')), { code: 'ENOENT' });
});

test('ordered boxes keep descriptions and reject mismatched counts', async t => {
  const { root } = await setup(t);
  const list = join(root, 'list.json'), boxes = join(root, 'boxes.json');
  await writeFile(list, JSON.stringify([{ description: 'Logo' }, { description: 'Background' }]));
  await writeFile(boxes, '[[10,20,300,800]]');
  const opts = { 'layer-list': list, boxes };
  assert.deepEqual((await readLayerOptions(opts)).layers, [{ description: 'Logo', box: [10,20,300,800] }, { description: 'Background' }]);
  await assert.rejects(readLayerOptions({ ...opts, layers: '3' }), /match/);
});
