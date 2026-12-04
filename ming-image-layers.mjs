import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import sharp from 'sharp';

export const MING_LAYER_MODEL_ID = 'ming_image_02_design_layer_int8_convrot';

export async function readLayerOptions(values, expand = value => value) {
  async function readList(path) {
    const list = JSON.parse(await readFile(expand(path), 'utf8'));
    if (!Array.isArray(list) || !list.length) throw new Error(`${path} must contain a nonempty JSON list`);
    return list;
  }
  const mode = values['layer-mode'] ?? (values.boxes ? 'boxes' : 'general');
  const bucket = Number(values.bucket ?? 1024);
  if (![512, 1024].includes(bucket)) throw new Error('Invalid layer bucket');
  let layers = values['layer-list'] ? await readList(values['layer-list']) : undefined;
  if (values.boxes) {
    if (mode !== 'boxes') throw new Error('--boxes requires boxes mode');
    const boxes = await readList(values.boxes);
    if (layers) {
      if (boxes.length !== layers.length && boxes.length !== layers.length - 1) throw new Error('Supply one box per foreground layer');
      layers = layers.map((part, i) => boxes[i] == null ? part : { ...part, box: boxes[i] });
    } else layers = boxes;
  }
  if (mode === 'boxes' && !layers) throw new Error('Boxes mode requires an ordered layer list');
  const layerCount = values.layers !== undefined ? Number(values.layers) : layers?.length;
  if (layerCount !== undefined && (!Number.isSafeInteger(layerCount) || layerCount < 1 || (layers && layers.length !== layerCount))) {
    throw new Error('--layers must be a positive integer matching the part list');
  }
  return { mode, bucket, ...(layerCount !== undefined && { layerCount }), ...(layers && { layers }) };
}

async function newDirectory(path) {
  if (!path) return mkdtemp(resolve('ming-layers-'));
  await mkdir(path);
  return resolve(path);
}

export async function runLayerDecomposition({ sdk, source, mingLayers, directory, quoteOnly, showOptions, planOnly, settings, log }) {
  const options = await sdk.projects.getModelOptions(MING_LAYER_MODEL_ID);
  const modes = options.mingLayerModes ?? [];
  const counts = options.mingLayerCounts?.[mingLayers.bucket] ?? [];
  const maxCountOnly = 6;
  if (showOptions) {
    const countOnly = counts.filter(count => count <= maxCountOnly);
    const planModes = options.mingLayerPlan === true ? modes.filter(mode => mode !== 'boxes') : [];
    const message = [`Modes: ${modes.join(', ') || 'none'}`, `Count only: ${countOnly.join(', ') || 'none'}`, `Ordered list: ${counts.join(', ') || 'none'}`];
    if (planModes.length) message.push(`Plan layers: --plan-layers with --layer-mode ${planModes.join(' or ')}`);
    return { success: true, modes, countOnly, counts, ...(planModes.length && { planModes }), message: message.join('\n') };
  }
  if (!modes.includes(mingLayers.mode)) throw new Error(`Layer mode unavailable. Available modes: ${modes.join(', ') || 'none'}.`);
  const count = mingLayers.layers?.length ?? mingLayers.layerCount ?? 6;
  if (!mingLayers.layers && count > maxCountOnly) throw new Error(`Count-only requests support up to ${maxCountOnly} layers. Supply --layer-list for more.`);
  if (!counts.includes(count)) throw new Error('This layer count is unavailable at the selected resolution.');
  if (planOnly || (mingLayers.mode === 'rigging' && !mingLayers.layers)) {
    if (mingLayers.layers || mingLayers.mode === 'boxes') throw new Error('Plan layers with a count and an original image.');
    if (options.mingLayerPlan !== true) throw new Error('Layer planning is unavailable.');
    const { format } = await sharp(source).metadata();
    if (!['png', 'jpeg', 'webp'].includes(format)) throw new Error('Use a PNG, JPEG or WebP original to plan parts');
    const plan = await sdk.projects.planLayers({ source_image_url: `data:image/${format};base64,${source.toString('base64')}`,
      mode: mingLayers.mode, ...(mingLayers.layerCount !== undefined && { layerCount: mingLayers.layerCount }) });
    const path = join(await newDirectory(directory), 'planned-layers.json');
    await writeFile(path, JSON.stringify(plan.layers, null, 2) + '\n');
    return { success: true, path, message: `Review ${path}, then pass it with --layer-list to quote or render.` };
  }
  const quote = await sdk.projects.estimateCost({ model: MING_LAYER_MODEL_ID, imageCount: 1, stepCount: 12,
    previewCount: 0, tokenType: settings.tokenType, network: settings.network, billingMode: settings.billingMode,
    outputFormat: 'png', mingLayers });
  const price = quote[settings.tokenType] ?? quote.token;
  if (price == null || price === '' || !Number.isFinite(Number(price)) || Number(price) < 0) throw new Error('Missing layer-set quote');
  const message = `Quoted cost: ${price} ${settings.tokenType}`;
  if (quoteOnly) return { success: true, quote, message };
  const dir = await newDirectory(directory);
  log(message);
  const project = await sdk.projects.create({ ...settings, modelId: MING_LAYER_MODEL_ID, type: 'image', numberOfMedia: 1,
    numberOfPreviews: 0, positivePrompt: '', startingImage: source, outputFormat: 'png', mingLayers });
  log(`Project ${project.id}`);
  await project.waitForCompletion();
  const [job] = project.jobs;
  const set = job?.layerSet;
  if (!set || set.layers.length !== (mingLayers.layers?.length ?? mingLayers.layerCount ?? 6)) throw new Error('Missing completed layer set');
  await writeFile(join(dir, 'composite.png'), Buffer.from(await (await job.getResultData()).arrayBuffer()));
  const layers = [];
  for (const part of set.layers) {
    const file = `layer-${String(part.index).padStart(2, '0')}.png`;
    try {
      const blob = await sdk.mediaEncryption.fetchDecrypted(await job.getLayerUrl(part.zIndex));
      await writeFile(join(dir, file), Buffer.from(await blob.arrayBuffer()));
    } catch (cause) { throw new Error(`Could not save ${file}: ${cause.message}`, { cause }); }
    layers.push({ ...part, file });
  }
  const manifest = { projectId: project.id, imgID: job.id, modelId: MING_LAYER_MODEL_ID, mingLayers,
    ...set, composite: 'composite.png', layers };
  await writeFile(join(dir, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
  return { success: true, directory: dir, manifest, message: `Saved the composite and ${layers.length} layers in ${dir}` };
}
