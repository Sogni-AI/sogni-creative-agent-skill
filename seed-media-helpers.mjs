/**
 * Opt-in CLI helpers for Kandinsky ImageSR 2.0, MOSS Upscale 2x (Steppe),
 * Seed TTS 3.0, Seed Audio 1.5, and MiniMax H3 Video Control.
 */

export const KANDINSKY_IMAGESR2_MODEL_ID = 'kandinsky_imagesr2_int8_convrot';
export const KANDINSKY_IMAGESR2_VARIANTS = Object.freeze({ x1: 1, x2: 2, x4: 4 });
export const KANDINSKY_IMAGESR2_DEFAULT_VARIANT = 'x2';
export const KANDINSKY_IMAGESR2_MAX_TILES = Object.freeze({ x1: 9, x2: 25, x4: 121 });
export const KANDINSKY_IMAGESR2_MIN_SOURCE_EDGE = 64;

const KANDINSKY_ALIASES = new Set([
  KANDINSKY_IMAGESR2_MODEL_ID,
  'kandinsky-imagesr2',
  'kandinsky-imagesr-2',
  'kandinsky-imagesr-2.0',
  'kandinsky'
]);

export function isKandinskyImageSr2Model(value) {
  return typeof value === 'string' && KANDINSKY_ALIASES.has(value.trim().toLowerCase());
}

export function kandinskyTilesAlongAxis(length, scale) {
  return 1 + Math.max(0, Math.ceil((length - 1024 / scale) / (768 / scale)));
}

export function kandinskyTileCount(variant, width, height) {
  const scale = KANDINSKY_IMAGESR2_VARIANTS[variant];
  return kandinskyTilesAlongAxis(width, scale) * kandinskyTilesAlongAxis(height, scale);
}

export function resolveKandinskyVariantFromScale(scale) {
  const num = Number(scale);
  if (num === 1) return 'x1';
  if (num === 2) return 'x2';
  if (num === 4) return 'x4';
  throw new Error('Kandinsky ImageSR 2.0 supports --upscale-scale 1, 2, or 4 (x1, x2, x4).');
}

export function validateKandinskyImageSr2Source(variant, width, height) {
  const w = Number(width);
  const h = Number(height);
  if (
    !Number.isInteger(w)
    || !Number.isInteger(h)
    || w < KANDINSKY_IMAGESR2_MIN_SOURCE_EDGE
    || h < KANDINSKY_IMAGESR2_MIN_SOURCE_EDGE
  ) {
    throw new Error(
      `${KANDINSKY_IMAGESR2_MODEL_ID} needs the source image's width and height in whole pixels, `
      + `each at least ${KANDINSKY_IMAGESR2_MIN_SOURCE_EDGE} (got ${width}x${height}).`
    );
  }
  const tiles = kandinskyTileCount(variant, w, h);
  const maxTiles = KANDINSKY_IMAGESR2_MAX_TILES[variant];
  if (tiles > maxTiles) {
    throw new Error(
      `${KANDINSKY_IMAGESR2_MODEL_ID} ${variant} accepts sources up to ${maxTiles} tiles `
      + `(timed up to 2048x2048 at x1, x2 and x4); a ${w}x${h} source is ${tiles} tiles. `
      + 'Resize the source and try again.'
    );
  }
}

export const MOSS_STEPPE_2X_MODEL_ID = 'moss_image_sft_int8_convrot_steppe_2x';
export const MOSS_STEPPE_2X_SIZES = Object.freeze([1024, 2048]);

const MOSS_STEPPE_2X_ALIASES = new Set([
  MOSS_STEPPE_2X_MODEL_ID,
  'moss-steppe-2x',
  'moss-upscale-2x',
  'moss-image-steppe-2x'
]);

export function isMossSteppe2xModel(value) {
  return typeof value === 'string' && MOSS_STEPPE_2X_ALIASES.has(value.trim().toLowerCase());
}

export function validateMossSteppe2xSize(width, height) {
  const w = Number(width);
  const h = Number(height);
  if (w !== h || !MOSS_STEPPE_2X_SIZES.includes(w)) {
    throw new Error(`${MOSS_STEPPE_2X_MODEL_ID} delivers 1024x1024 or 2048x2048 (got ${width}x${height}).`);
  }
}

export const SEED_TTS_MODEL_ID = 'seed-tts-3-0';

const SEED_TTS_ALIASES = new Set([
  SEED_TTS_MODEL_ID,
  'seed-tts-3',
  'seed-tts-3.0',
  'seed-tts'
]);

export function isSeedTtsModel(value) {
  return typeof value === 'string' && SEED_TTS_ALIASES.has(value.trim().toLowerCase());
}

// Unicode Script=Han counts 2 billable units per character on Sogni Socket;
// every other code point counts 1.
const SEED_TTS_HAN_RE = /\p{Script=Han}/u;

export function countSeedTtsCharacters(script) {
  let units = 0;
  for (const ch of String(script || '')) {
    units += SEED_TTS_HAN_RE.test(ch) ? 2 : 1;
  }
  return units;
}

export function buildSeedTtsConfig(options) {
  const delivery = {};
  if (options.speechSpeed !== null && options.speechSpeed !== undefined) delivery.speed = options.speechSpeed;
  if (options.speechVolume !== null && options.speechVolume !== undefined) delivery.volume = options.speechVolume;
  if (options.speechPitch !== null && options.speechPitch !== undefined) delivery.pitch = options.speechPitch;
  const speechOptions = {};
  if (options.speechSampleRate !== null && options.speechSampleRate !== undefined) {
    speechOptions.sampleRate = options.speechSampleRate;
  }
  if (options.speechBitRate !== null && options.speechBitRate !== undefined) {
    speechOptions.bitRate = options.speechBitRate;
  }
  if (options.speechSilenceMs !== null && options.speechSilenceMs !== undefined) {
    speechOptions.trailingSilenceMs = options.speechSilenceMs;
  }
  if (options.speechNormalizeText === false) {
    speechOptions.normalizeText = false;
  }
  if (options.speechParseMarkdown === true) {
    speechOptions.parseMarkdown = true;
  }
  if (options.speechPrivateVoice) {
    speechOptions.privateVoiceId = options.speechPrivateVoice;
    if (options.speechActivateVoice === true) speechOptions.activateVoice = true;
    if (options.speechSimilarityBoost === true) speechOptions.similarityBoost = true;
  } else if (options.speechActivateVoice === true || options.speechSimilarityBoost === true) {
    throw new Error('--speech-activate-voice and --speech-similarity-boost require --speech-private-voice <uuid>.');
  }
  if (options.speechSessionId) {
    speechOptions.sessionId = options.speechSessionId;
  }
  if (options.speechDictionaryRevision !== null && options.speechDictionaryRevision !== undefined) {
    speechOptions.dictionaryRevision = options.speechDictionaryRevision;
  }
  if (options.speechSsml === true) {
    speechOptions.inputFormat = 'ssml';
  }
  return {
    modelId: SEED_TTS_MODEL_ID,
    positivePrompt: options.prompt,
    numberOfMedia: options.count,
    tokenType: options.tokenType || 'spark',
    waitForCompletion: false,
    outputFormat: options.outputFormat || 'wav',
    ...(options.speechVoice && !options.speechPrivateVoice ? { speaker: options.speechVoice } : {}),
    ...(options.musicLanguage && options.musicLanguage !== 'auto' ? { language: options.musicLanguage } : {}),
    ...(options.voiceDescription ? { instruct: options.voiceDescription } : {}),
    ...(Object.keys(delivery).length ? { speechDelivery: delivery } : {}),
    ...(Object.keys(speechOptions).length ? { speechOptions } : {}),
    ...(options.speechCaptions === true ? { speechCaptions: true } : {}),
    ...(options.seed !== null && options.seed !== undefined ? { seed: options.seed } : {})
  };
}

export const SEED_AUDIO_MODEL_ID = 'seed-audio-1-5';
export const SEED_AUDIO_UNCENSORED_MODEL_ID = 'seed-audio-1-5-uncensored';
export const SEED_AUDIO_OPERATIONS = Object.freeze(['generate', 'translate', 'separate']);

const SEED_AUDIO_ALIAS_MAP = Object.freeze({
  'seed-audio-1-5': SEED_AUDIO_MODEL_ID,
  'seed-audio-1.5': SEED_AUDIO_MODEL_ID,
  'seed-audio': SEED_AUDIO_MODEL_ID,
  'seed-audio-1-5-uncensored': SEED_AUDIO_UNCENSORED_MODEL_ID,
  'seed-audio-1.5-uncensored': SEED_AUDIO_UNCENSORED_MODEL_ID,
  'seed-audio-uncensored': SEED_AUDIO_UNCENSORED_MODEL_ID
});

export function resolveSeedAudioModel(value) {
  if (typeof value !== 'string') return null;
  return SEED_AUDIO_ALIAS_MAP[value.trim().toLowerCase()] ?? null;
}

export function isSeedAudioModel(value) {
  return resolveSeedAudioModel(value) !== null;
}

export function validateSeedAudioOptions(options) {
  const op = (options.seedAudioOperation || 'generate').toLowerCase();
  if (!SEED_AUDIO_OPERATIONS.includes(op)) {
    throw new Error(`--seed-audio operation must be one of: ${SEED_AUDIO_OPERATIONS.join(', ')}.`);
  }
  if (op === 'translate') {
    if (!options.seedAudioTargetLanguage) {
      throw new Error('Seed Audio translate requires --seed-audio-target-language <lang> (e.g. es-MX).');
    }
    if (!options.refVideo && !options.refVideos?.length) {
      throw new Error('Seed Audio translate requires a source video URL via --ref-video <url>.');
    }
    if (options.seedAudioSubtitleUrl && options.seedAudioGlossaries?.length) {
      throw new Error('Seed Audio translate cannot combine --seed-audio-subtitle-url with --seed-audio-glossary.');
    }
    if (options.seedAudioGlossaries && options.seedAudioGlossaries.length > 20) {
      throw new Error('Seed Audio translate supports up to 20 --seed-audio-glossary entries.');
    }
  }
  if (op === 'separate') {
    if (!options.refAudio && !options.refAudios?.length) {
      throw new Error('Seed Audio separate requires one source audio URL via --ref-audio <url>.');
    }
    if (options.refVideo || options.refVideos?.length) {
      throw new Error('Seed Audio separate accepts audio input (--ref-audio), not --ref-video.');
    }
  }
  if (op === 'generate' && !options.prompt && !options.refVideo && !options.refVideos?.length && !options.refAudio && !options.refAudios?.length) {
    throw new Error('Seed Audio generate requires a prompt or source media URL (--ref-video / --ref-audio).');
  }
  if (options.seedAudioMaxBilledSeconds !== null && options.seedAudioMaxBilledSeconds !== undefined) {
    const cap = op === 'separate' ? 2160 : 360;
    if (!Number.isInteger(options.seedAudioMaxBilledSeconds) || options.seedAudioMaxBilledSeconds < 1 || options.seedAudioMaxBilledSeconds > cap) {
      throw new Error(`--seed-audio-max-seconds must be an integer between 1 and ${cap} for ${op}.`);
    }
  }
  return op;
}

export function buildSeedAudioConfig(options) {
  const op = validateSeedAudioOptions(options);
  const modelId = resolveSeedAudioModel(options.model) || SEED_AUDIO_MODEL_ID;
  const referenceVideoUrls = [options.refVideo, ...(options.refVideos || [])].filter(Boolean);
  const referenceAudioUrls = [options.refAudio, ...(options.refAudios || [])].filter(Boolean);
  const referenceImageUrls = [options.refImage, ...(options.contextImages || [])].filter(Boolean);
  const dubbing = options.seedAudioTargetLanguage
    ? {
        targetLanguage: options.seedAudioTargetLanguage,
        ...(options.seedAudioDialogueEnhancement ? { dialogueEnhancement: options.seedAudioDialogueEnhancement } : {}),
        ...(options.seedAudioGlossaries?.length ? { glossaries: options.seedAudioGlossaries } : {}),
        ...(options.seedAudioSubtitleUrl ? { customSubtitleUrl: options.seedAudioSubtitleUrl } : {})
      }
    : undefined;
  return {
    modelId,
    positivePrompt: options.prompt || '',
    numberOfMedia: options.count || 1,
    tokenType: options.tokenType || 'spark',
    waitForCompletion: false,
    outputFormat: options.outputFormat || 'mp3',
    seedAudioOperation: op,
    ...(dubbing ? { seedAudioDubbing: dubbing } : {}),
    ...(options.seedAudioInclude?.length ? { seedAudioInclude: options.seedAudioInclude } : {}),
    ...(options.seedAudioQuoteId ? { seedAudioQuoteId: options.seedAudioQuoteId } : {}),
    ...(referenceVideoUrls.length ? { referenceVideoUrls } : {}),
    ...(referenceAudioUrls.length ? { referenceAudioUrls } : {}),
    ...(referenceImageUrls.length ? { referenceImageUrls } : {}),
    ...(options.seedAudioSampleRate !== null && options.seedAudioSampleRate !== undefined
      ? { seedAudioSampleRate: options.seedAudioSampleRate } : {}),
    ...(options.seedAudioSpeechRate !== null && options.seedAudioSpeechRate !== undefined
      ? { seedAudioSpeechRate: options.seedAudioSpeechRate } : {}),
    ...(options.seedAudioPitchRate !== null && options.seedAudioPitchRate !== undefined
      ? { seedAudioPitchRate: options.seedAudioPitchRate } : {}),
    ...(options.seedAudioLoudnessRate !== null && options.seedAudioLoudnessRate !== undefined
      ? { seedAudioLoudnessRate: options.seedAudioLoudnessRate } : {})
  };
}

export const MINIMAX_H3_CONTROL_MODEL_ID = 'minimax-h3-ref2va-fp8_v2v_controlnet';
export const MINIMAX_H3_CONTROL_TYPES = Object.freeze(['depth', 'hed', 'mlsd', 'pose', 'inpaint', 'canny']);
export const MINIMAX_H3_AUTOMATIC_CONTROL_TYPES = Object.freeze(['depth', 'hed', 'mlsd', 'pose', 'canny']);

const MINIMAX_H3_CONTROL_ALIASES = new Set([
  MINIMAX_H3_CONTROL_MODEL_ID,
  'minimax-h3-control',
  'minimax-h3-v2v-controlnet',
  'minimax-h3-v2v',
  'minimax-h3-controlnet'
]);

export function isMiniMaxH3ControlModel(value) {
  return typeof value === 'string' && value.trim().toLowerCase() === MINIMAX_H3_CONTROL_MODEL_ID;
}

export function resolveMiniMaxH3ControlAlias(normalized, workflow) {
  if (MINIMAX_H3_CONTROL_ALIASES.has(normalized)) return MINIMAX_H3_CONTROL_MODEL_ID;
  if (normalized === 'minimax-h3' && workflow === 'v2v') return MINIMAX_H3_CONTROL_MODEL_ID;
  return null;
}

export function validateMiniMaxH3ControlCliOptions(options) {
  const name = options.videoControlNetName || 'depth';
  if (!MINIMAX_H3_CONTROL_TYPES.includes(name)) {
    throw new Error(
      `MiniMax H3 Video Control supports --control-type ${MINIMAX_H3_CONTROL_TYPES.join('|')} (got "${name}").`
    );
  }
  if (!options.refVideo && !options.controlVideo) {
    throw new Error('MiniMax H3 Video Control requires --ref-video or a prepared --control-video.');
  }
  if (options.refMask && options.refMaskVideo) {
    throw new Error('Choose either --mask (still image) or --mask-video (moving mask), not both.');
  }
  const masked = Boolean(options.refMask || options.refMaskVideo);
  if (masked && !options.refVideo) {
    throw new Error('MiniMax H3 masked editing requires the source --ref-video.');
  }
  if (name === 'inpaint' && !masked) {
    throw new Error('MiniMax H3 inpaint requires --mask <image> or --mask-video <video>.');
  }
  if (options.preserveUnmasked === true && !options.refMask) {
    throw new Error(
      options.refMaskVideo
        ? '--preserve-unmasked requires a still --mask image, not --mask-video.'
        : '--preserve-unmasked requires a still --mask image.'
    );
  }
  for (const [flag, value] of [
    ['--control-guidance-start', options.controlGuidanceStart],
    ['--control-guidance-end', options.controlGuidanceEnd]
  ]) {
    if (value !== null && value !== undefined && (!Number.isFinite(value) || value < 0 || value > 1)) {
      throw new Error(`${flag} must be a number from 0 to 1.`);
    }
  }
  if ((options.controlGuidanceStart ?? 0) > (options.controlGuidanceEnd ?? 1)) {
    throw new Error('--control-guidance-start must not exceed --control-guidance-end.');
  }
  if (options.controlVideo && options.controlPreprocess === true) {
    throw new Error('--control-video is already a prepared map; omit --control-preprocess or pass --no-control-preprocess.');
  }
  if (options.controlPreprocess === true && !MINIMAX_H3_AUTOMATIC_CONTROL_TYPES.includes(name)) {
    throw new Error(`${name} has no map to extract; omit --control-preprocess or pass --no-control-preprocess.`);
  }
  return name;
}

export function buildMiniMaxH3ControlNetPayload(options) {
  const name = validateMiniMaxH3ControlCliOptions(options);
  return {
    name,
    ...(options.videoControlNetStrength !== null && options.videoControlNetStrength !== undefined
      ? { strength: options.videoControlNetStrength } : {}),
    ...(options.controlGuidanceStart !== null && options.controlGuidanceStart !== undefined
      ? { guidanceStart: options.controlGuidanceStart } : {}),
    ...(options.controlGuidanceEnd !== null && options.controlGuidanceEnd !== undefined
      ? { guidanceEnd: options.controlGuidanceEnd } : {}),
    ...(options.preserveUnmasked === true ? { preserveUnmasked: true } : {}),
    ...(options.controlPreprocess !== null && options.controlPreprocess !== undefined
      ? { preprocess: options.controlPreprocess } : {})
  };
}
