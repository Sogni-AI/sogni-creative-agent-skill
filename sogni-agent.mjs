#!/usr/bin/env node
/**
 * sogni-agent - Generate images, videos, and music using Sogni AI
 * Usage: sogni-agent [options] "prompt"
 */

// Must be first: a zero-dependency Node.js version guard that runs before
// `sharp` / the Sogni SDK load, so an unsupported Node prints a clear message
// instead of a cryptic native/ESM crash.
import './node-version-check.mjs';
import JSON5 from 'json5';
import { createHash, randomBytes } from 'crypto';
import { createRequire } from 'module';
import { readFileSync, writeFileSync, existsSync, mkdirSync, mkdtempSync, statSync, readdirSync, realpathSync, lstatSync, unlinkSync, rmdirSync, rmSync, renameSync, openSync, readSync, writeSync, closeSync } from 'fs';
import { join, dirname, basename, extname, sep, resolve } from 'path';
import { homedir, tmpdir } from 'os';
import { createInterface } from 'node:readline';
import sharp from 'sharp';
import { importAccountPersona } from './account-personas.mjs';
import { getEnv, hasEnv } from './env.mjs';
import { claimSogniAppIdSlot, getOrCreateSogniAppId } from './sogni-app-id.mjs';
import { PACKAGE_VERSION } from './version.mjs';
import {
  SOGNI_APP_SOURCE,
  attributionHeaders,
  clientAttribution,
  createInvocationLineage,
  resolveAgentAttribution,
  semanticWorkloadAttribution,
} from './attribution.mjs';
import { assertSafeUrl, fetchSafeUrl, readResponseBody } from './ssrf-guard.mjs';
import {
  MESH_FLAGS, PIXAL3D_MODEL_ID, PIXAL3D_MULTIVIEW_MODEL_ID, PIXAL3D_VIEW_FLAGS, SPEECH_VALUE_FLAGS, MUSIC3_MODEL_ID, MUSIC3_DEFAULTS, SPEECH_REFERENCE_SECONDS,
  prepareMediaUtilityOptions, imageUtilityConfig, speechConfig, utilityResultMetadata, validateGlb
} from './media-utilities.mjs';
import { SAM3_VIDEO_MODEL_ID, videoSegmentationConfig } from './sam-video-segmentation.mjs';
import {
  QUOTE_UNAVAILABLE, buildQuoteResult, chargeFromProjectRecords, quoteUnavailableError
} from './render-accounting.mjs';
import { attachProgressEvents, createProgressEventWriter } from './progress-events.mjs';
import { MING_LAYER_MODEL_ID, readLayerOptions, runLayerDecomposition } from './ming-image-layers.mjs';
import {
  KANDINSKY_IMAGESR2_MODEL_ID,
  MINIMAX_H3_CONTROL_MODEL_ID,
  MINIMAX_H3_CONTROL_TYPES,
  MOSS_STEPPE_2X_MODEL_ID,
  SEED_AUDIO_MODEL_ID,
  SEED_AUDIO_UNCENSORED_MODEL_ID,
  SEED_TTS_MODEL_ID,
  buildMiniMaxH3ControlNetPayload,
  buildSeedAudioConfig,
  countSeedTtsCharacters,
  isKandinskyImageSr2Model,
  isMiniMaxH3ControlModel,
  isMossSteppe2xModel,
  isSeedAudioModel,
  isSeedTtsModel,
  resolveKandinskyVariantFromScale,
  resolveMiniMaxH3ControlAlias,
  resolveSeedAudioModel,
  validateKandinskyImageSr2Source,
  validateMiniMaxH3ControlCliOptions,
  validateMossSteppe2xSize,
  validateSeedAudioOptions
} from './seed-media-helpers.mjs';
import { SAM3_MODEL_ID, segmentPoint, segmentBox, validateSegmentationPrompts, segmentationConfig } from './sam-segmentation.mjs';
import {
  INTERNAL_FLAG as UPDATE_CHECK_INTERNAL_FLAG,
  runForegroundCheck as runUpdateCheckForeground,
  maybeSpawnBackgroundCheck as maybeSpawnUpdateCheck,
  getQueuedNotice as getUpdateCheckNotice,
  runSelfUpdate as runSogniSelfUpdate,
  snoozeUpdate as snoozeSogniUpdate,
  runWhatsNew as runSogniWhatsNew,
  readState as readUpdateCheckState,
  compareSemver as compareSogniSemver,
} from './update-check.mjs';
import { browserLogin, canOpenBrowser, openBrowser, prepareCredentialsFile, saveApiKey } from './browser-login.mjs';
import { fileURLToPath } from 'url';
import {
  LTX23_WORKFLOW_MODELS,
  PUBLIC_SKILL_DEFAULT_TOOL_DEFINITIONS,
  PUBLIC_SKILL_DEFAULT_TOOL_NAMES,
  QUALITY_TIERS,
  VIDEO_WORKFLOW_DEFAULT_MODELS,
  buildStoryboardProject,
  buildStoryboardVideoHostedToolSequenceInput,
  classifyPublicSkillTurn,
  classifySkillError,
  compileForModel,
  compilePublicSkillToolSurface,
  composeAdapterPromptGuidance,
  createPublicSkillDefaultContractRuntime,
  detectReferenceAudioFormat,
  dimensionsForAspectRatio,
  dimensionsWithShortSide,
  dispatchPublicSkillToolCall,
  getModelDefaults as getSharedModelDefaults,
  getVideoPromptGuardrailPlan,
  inferVideoWorkflowFromAssets,
  inferVideoWorkflowFromModel,
  isHappyHorseModel,
  isHappyHorseModelSelection,
  isLtx2Model,
  isSeedanceModel,
  isSeedanceModelSelection,
  normalizeReferenceAudioMimeType,
  normalizeVideoWorkflow,
  planCliVideoBrain,
  resolveVideoControlNetStrength,
  resolveVideoModelAlias,
  resolveVideoSteps as resolveSharedVideoSteps,
  sanitizeMessagesForLlm,
  sanitizeBatchPrompt,
  selectDefaultVideoModel,
  shouldTrimSeedanceV2VSourceVideo,
  workflowRequiresImage
} from '@sogni-ai/sogni-intelligence-client/public-skill-runtime';
import {
  redactPayload,
  redactRunRecord
} from '@sogni-ai/sogni-intelligence-client/replay';
import {
  extractToolCallProgressUpdate
} from '@sogni-ai/sogni-intelligence-client/chatRun';
import {
  MODEL_PROMPT_GUIDES,
  getModelPromptGuide,
  renderModelPromptGuide
} from '@sogni-ai/sogni-intelligence-client/prompt-guides';
import {
  buildImageEditExecutionControls,
  normalizeGptImageModelAlias,
  normalizeGptImageQuality,
  getGptImageRequestOptions,
  gptImageGifDimensions,
  isMingImageModel,
  MING_IMAGE_MODEL_ID,
  isGptImageModel,
  isKreaIdentityEditModel,
  // Seedream 5.0 Pro Uncensored and Seedream 5.5 Uncensored: external-API image
  // models (text-to-image and 1-10 reference edits), Spark only, gated by the
  // Seedance Uncensored agreement.
  getSeedreamImageSizeRefusal,
  isSeedreamImageModel,
  normalizeSeedreamModelAlias,
  SEEDREAM_DEFAULT_HEIGHT,
  SEEDREAM_DEFAULT_WIDTH,
  SEEDANCE_R2V_REFERENCE_AUDIO_MAX_DURATION_SECONDS,
  getSeedanceReferenceAudioMaxDurationSeconds,
  getSeedanceV2VReferenceMaxDurationSeconds,
  calculateVideoDimensions as calculateSharedVideoDimensions,
  isMinimaxH3FilterOffModelId,
  isMinimaxH3PrismModelId,
  isMinimaxH3SingularityV3ModelId,
  isMinimaxH3TwoStageModelId,
  MINIMAX_H3_PRISM_MODEL_ID,
  MINIMAX_H3_PRISM_SELECTOR,
  MINIMAX_H3_PRISM_TWO_STAGE_MODEL_ID,
  MINIMAX_H3_PRISM_TWO_STAGE_SELECTOR,
  MINIMAX_H3_SINGULARITY_V3_MODEL_ID,
  MINIMAX_H3_SINGULARITY_V3_SELECTOR,
  MINIMAX_H3_SINGULARITY_V3_TWO_STAGE_MODEL_ID,
  MINIMAX_H3_SINGULARITY_V3_TWO_STAGE_SELECTOR,
  minimaxH3TwoStageCanvasShortEdge,
  minimaxH3TwoStageDeliveredSize,
  prepareSeedanceV2VSourceVideo as prepareSharedSeedanceV2VSourceVideo,
  getWan22VideoSizeRefusal,
  WAN22_MAX_VIDEO_PIXELS,
  // MiniMax H3 intermediate keyframes: the frame math and checks every
  // surface shares (Intelligence Client with SDK 5.58.0 keyframes support).
  checkMinimaxH3Keyframes,
  isMinimaxH3KeyframeModelId,
  minimaxH3KeyframeFrameIndex,
  MINIMAX_H3_MAX_KEYFRAMES,
  // Socket 4103: Seedance 2.5 Uncensored and Seedance 2.0 Mini Uncensored need
  // the account's one-time likeness and consent agreement (one agreement for
  // both), accepted in the Sogni app.
  modelConsentRequiredPayloadFromError,
  // Socket 4104: the network holds the model (not yet available there).
  modelNotYetAvailablePayloadFromError,
  // Third-party vendor models require Premium Spark Points (Free Spark cannot be used).
  vendorModelPremiumPayloadFromError
} from '@sogni-ai/sogni-intelligence-client/media';
import {
  HAPPYHORSE_REFERENCE_LIMITS,
  HappyHorseReferenceLimitError,
  SeedanceReferenceLimitError,
  getHappyHorseReferenceLimits,
  getSeedanceReferenceLimits,
  happyhorseTerminalGenerationFailurePayloadFromError,
  happyhorseTerminalPolicyPayloadFromError,
  seedanceTerminalGenerationFailurePayloadFromError,
  seedanceTerminalPolicyPayloadFromError,
  validateHappyHorseReferenceCounts,
  validateSeedanceReferenceCounts
} from '@sogni-ai/sogni-intelligence-client/tools';

const SPARK_PACKS_PURCHASE_URL = 'https://docs.sogni.ai/pricing/#spark-packs';
const SPARK_PACKS_PURCHASE_HINT = `Buy Spark Packs to continue: ${SPARK_PACKS_PURCHASE_URL}`;

const UNLIMITED_PLAN_URL = 'https://docs.sogni.ai/pricing/unlimited-plan-details';
const SOGNI_MODEL_CATALOG_MAX_BYTES = 5 * 1024 * 1024;
const SOGNI_MODEL_CATALOG_TIMEOUT_MS = 10000;
const KNOWN_MODEL_CATALOG_TAGS = new Set([
  'spicy',
  'uncensored',
  'community',
  'new',
  'popular',
  'fast',
  'free-tier',
  'standard',
  'premium'
]);

// Skill-local fallback guidance for Sogni Unlimited subscription billing errors,
// keyed on the canonical socket error code (a structured fact, not an English
// message). Mirrors the `insufficient_credits` enrichment below: it adds an
// actionable hint/category so an agent responds correctly instead of looping a
// covered job that cannot bill. Codes are the source of truth in
// sogni-socket/constants/errorCodes.js (4078-4081, 4087, 4089).
const SUBSCRIPTION_BILLING_ERROR_CODES = new Set(['4078', '4079', '4080', '4081', '4087', '4089']);
const PREMIUM_SPARK_REQUIRED_ERROR_CODE = '4063';
const PREMIUM_SPARK_REQUIRED_HINT =
  'This partner or vendor model requires Premium Spark Points (Free Spark, SOGNI tokens, and Sogni Unlimited cannot be used). ' + SPARK_PACKS_PURCHASE_HINT;
// The socket's refusal for a model with no place on Relaxed. Its wording is the
// only marker: the jobError carries just 4004, which also covers disabled models
// and a catalog that is still updating, where retrying is right.
const RELAXED_UNAVAILABLE_MESSAGE = /not currently available on the Relaxed Supernet|only available on the Fast Supernet/i;
const RELAXED_UNAVAILABLE_HINT =
  'This model does not run on Relaxed right now. Run --list-models --model-network relaxed to see what does, or rerun with --network fast.';
const APP_ID_LIMIT_ERROR_CODE = '4061';
const APP_ID_LIMIT_HINT =
  'This CLI persists and reuses one installation app ID. Keep ~/.config/sogni/app-id between sessions; for ephemeral/container homes, set one stable SOGNI_APP_ID or persist SOGNI_APP_ID_PATH. If the address is already blocked, preserve the stable ID and wait before retrying.';

function subscriptionBillingFallback(code) {
  if (code === undefined || code === null) return null;
  const key = String(code);
  if (!SUBSCRIPTION_BILLING_ERROR_CODES.has(key)) return null;
  switch (key) {
    case '4078':
      if (options.priorityMode) return {
        retryable: false,
        hint: 'The server could not admit this Priority Fast generation. Submit again without --priority for standard Fast, or choose --network relaxed.',
      };
      // Partner or vendor model the subscription never covers, or no verified entitlement.
      return {
        retryable: false,
        hint: 'This generation is not covered by Sogni Unlimited. Partner and vendor models (GPT-6.3 Astra, Claude Opus 5.6, Gemini 4 Neon, GPT Image 2, Seedance, and Seedream) always require Premium Spark; otherwise reconnect and try again. ' + SPARK_PACKS_PURCHASE_HINT,
        purchaseLabel: 'Get Premium Spark',
        purchaseUrl: SPARK_PACKS_PURCHASE_URL,
      };
    case '4079':
      // Per-plan queued-job ceiling reached.
      return {
        retryable: true,
        hint: 'Unlimited plan: maximum queued jobs reached. Wait for queued jobs to finish before submitting more.',
      };
    case '4080':
      // Renewal payment retry — Unlimited access paused. Do NOT auto-retry the
      // covered job; it will keep failing until billing recovers.
      return {
        retryable: false,
        hint: 'Unlimited renewal payment is being retried and access is paused. Render now with Spark or SOGNI (--token-type spark|sogni); Unlimited resumes automatically once the renewal succeeds. Do not auto-retry the covered job.',
      };
    case '4081':
      // Feature requires a higher subscription tier.
      return {
        retryable: false,
        hint: `This feature requires a higher subscription plan. Upgrade to Unlimited Pro: ${UNLIMITED_PLAN_URL}`,
        purchaseLabel: 'Upgrade to Unlimited Pro',
        purchaseUrl: UNLIMITED_PLAN_URL,
      };
    case '4087':
    case '4089':
      // The plan's Fast capacity is used up until it resets (daily or monthly).
      return {
        retryable: false,
        hint: 'Fast rendering on this plan is paused until it resets, so retrying on Fast will keep failing. Relaxed stays included: rerun with --network relaxed, or set defaultNetwork to relaxed in the plugin config until the reset. Not every model runs there (see --list-models --model-network relaxed) and the queue can take hours, so add --detach and collect the result with --result <id> --wait. To stay on Fast now, pay with Premium Spark using --billing-mode tokens.',
      };
    default:
      return null;
  }
}

// Apply subscription-billing fallback enrichment to an error payload. Returns
// true when the code matched (so callers skip the generic insufficient_credits
// branch — subscription denials get subscription-specific guidance, never a bare
// "Buy Spark Packs"). Extracts the code from the canonical shapes the SDK and
// socket surface it in.
function applySubscriptionBillingEnrichment(payload, code) {
  const fallback = subscriptionBillingFallback(code);
  if (!fallback) return false;
  payload.errorCode = String(code);
  payload.errorCategory = 'subscription_billing';
  payload.retryable = fallback.retryable;
  if (!payload.hint) payload.hint = fallback.hint;
  if (fallback.purchaseUrl) {
    payload.purchaseAction = true;
    payload.purchaseLabel = fallback.purchaseLabel;
    payload.purchaseUrl = fallback.purchaseUrl;
    payload.purchaseReason = fallback.hint;
  }
  return true;
}

function candidateErrorCodes(error) {
  if (!error || typeof error !== 'object') return [];
  const record = error;
  return [
    record.code,
    record.errorCode,
    record.error_code,
    record.payload?.errorCode,
    record.payload?.error_code,
    record.payload?.error?.details?.code,
    record.payload?.error?.code,
    record.details?.payload?.error?.details?.code,
    record.details?.payload?.error?.code,
    record.details?.payload?.errorCode,
    record.details?.payload?.error_code,
    record.errorDetails?.payload?.error?.details?.code,
    record.errorDetails?.payload?.errorCode,
  ]
    .filter((value) => value !== undefined && value !== null && String(value).trim() !== '')
    .map((value) => String(value).trim());
}

function subscriptionBillingCodeFromError(error) {
  return candidateErrorCodes(error).find((code) => SUBSCRIPTION_BILLING_ERROR_CODES.has(code));
}

function applyPremiumSparkRequiredEnrichment(payload, error) {
  if (!candidateErrorCodes(error).includes(PREMIUM_SPARK_REQUIRED_ERROR_CODE)) return false;
  payload.errorCode = PREMIUM_SPARK_REQUIRED_ERROR_CODE;
  payload.errorType = 'COST_LIMIT_EXCEEDED';
  payload.errorCategory = 'insufficient_credits';
  payload.retryable = false;
  if (!payload.hint) payload.hint = PREMIUM_SPARK_REQUIRED_HINT;
  payload.purchaseAction = true;
  payload.purchaseLabel = 'Get Premium Spark';
  payload.purchaseUrl = SPARK_PACKS_PURCHASE_URL;
  payload.purchaseReason = payload.hint;
  return true;
}

function isAppIdLimitError(error) {
  if (!error) return false;
  const code = error.code
    ?? error.errorCode
    ?? error.error_code
    ?? error.payload?.errorCode
    ?? error.payload?.error_code;
  if (String(code) === APP_ID_LIMIT_ERROR_CODE) return true;
  const message = `${error.message || ''} ${error.reason || ''} ${error.payload?.message || ''}`.toLowerCase();
  return message.includes('too many app-ids') || message.includes('too many app ids');
}

function enrichAppIdLimitError(error) {
  if (!isAppIdLimitError(error)) return;
  error.code = APP_ID_LIMIT_ERROR_CODE;
  if (!error.hint) error.hint = APP_ID_LIMIT_HINT;
}

const require = createRequire(import.meta.url);
const rootClientModule = process.env.SOGNI_AGENT_TEST_STATE_PATH
  ? await import('@sogni-ai/sogni-intelligence-client')
  : require('@sogni-ai/sogni-intelligence-client');
const {
  SogniClientWrapper,
  ClientEvent,
  // Re-exported from @sogni-ai/sogni-client. Used for public REST catalog reads
  // (`projects.availableLoras`) that need neither a socket nor credentials.
  SogniClient,
  getMaxContextImages: getWrapperMaxContextImages,
  parseCreativeWorkflowSseChunk,
  // Model-aware wrapper dimension rules (intelligence-client > 3.15.1). On
  // older pinned clients this is undefined and the CLI falls back to the
  // historical mirror constants below.
  getVideoDimensionRules: getWrapperVideoDimensionRules
} = rootClientModule;

// ---------------------------------------------------------------------------
// Path sanitization — defense-in-depth for any value that becomes a file path
// or process argument. execa runs argument arrays without shell expansion,
// so classic shell injection is not possible. These checks guard against:
//   • null-byte injection (can truncate paths at the C level)
//   • control-character injection
//   • FFMPEG_PATH pointing to a non-ffmpeg binary
// ---------------------------------------------------------------------------

/**
 * Reject null bytes and control characters in a path string.
 * Returns the path with a leading `~` expanded to the home directory, so
 * callers must use the return value; throws when invalid.
 */
function sanitizePath(p, label) {
  if (typeof p !== 'string') {
    const err = new Error(`${label || 'Path'} must be a string.`);
    err.code = 'INVALID_PATH';
    throw err;
  }
  if (p.includes('\0')) {
    const err = new Error(`${label || 'Path'} contains a null byte.`);
    err.code = 'INVALID_PATH';
    throw err;
  }
  // Reject ASCII control characters except tab (\x09), newline (\x0a), carriage return (\x0d)
  if (/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(p)) {
    const err = new Error(`${label || 'Path'} contains invalid control characters.`);
    err.code = 'INVALID_PATH';
    throw err;
  }
  // Expand a leading `~`/`~/` so quoted paths (where the shell didn't expand it,
  // e.g. --ref "~/face.jpg") and agent-passed literals resolve to the home dir.
  return expandHomePath(p);
}

// ---------------------------------------------------------------------------
// Local media tools (ffmpeg/ffprobe). Each one gets only the environment it
// needs, reads only local files and pipes, and reads only self-contained
// media: never a playlist or list that names other files or addresses.
// Defined here, above the top-level option checks that already probe media.
// ---------------------------------------------------------------------------

// Variables a media tool needs to start and to find its libraries and temp
// folder, plus LANG and LC_*. Nothing else in this process's environment,
// the Sogni API key included, reaches it.
const MEDIA_TOOL_ENV_NAMES = new Set([
  'PATH', 'HOME', 'TMPDIR', 'TMP', 'TEMP', 'LANG',
  // Windows: process start, executable extension lookup, the user profile.
  'SYSTEMROOT', 'WINDIR', 'PATHEXT', 'USERPROFILE',
  // An ffmpeg build installed outside the system library path loads its libraries through these.
  'LD_LIBRARY_PATH', 'DYLD_LIBRARY_PATH', 'DYLD_FALLBACK_LIBRARY_PATH',
]);

function mediaToolEnvironment() {
  return Object.fromEntries(Object.entries(process.env).filter(([name, value]) => {
    const upper = name.toUpperCase();
    return value !== undefined && (MEDIA_TOOL_ENV_NAMES.has(upper) || upper.startsWith('LC_'));
  }));
}

// Demuxers that read further files or network addresses named inside the
// input: playlists and manifests (hls, dash), edit lists (concat, which also
// reads ffconcat files, and imf), stream descriptions (sdp, rtp, rtsp, sap),
// filter graphs and scripts (lavfi, avisynth, vapoursynth). Given one disguised
// as media, ffmpeg converts what it names, such as another local file.
const INDIRECT_MEDIA_DEMUXERS = new Set([
  'applehttp', 'avisynth', 'concat', 'dash', 'hls', 'imf', 'lavfi',
  'rtp', 'rtsp', 'sap', 'sdp', 'vapoursynth', 'webm_dash_manifest',
]);
// A frame-number pattern (%d, %03d) in a path the image2 demuxer opens makes it
// read a numbered sequence of other files.
const IMAGE_SEQUENCE_PATTERN = /%\d*d/;
// Input option for every ffmpeg and ffprobe input: local files and pipes only,
// so no input makes either tool fetch a URL around the SSRF guard.
const MEDIA_INPUT_PROTOCOL_ARGS = Object.freeze(['-protocol_whitelist', 'file,pipe']);

/** ffmpeg arguments that open `filePath` as an input under MEDIA_INPUT_PROTOCOL_ARGS. */
function mediaInputArgs(filePath) {
  return [...MEDIA_INPUT_PROTOCOL_ARGS, '-i', filePath];
}

let execaPromise = null;
async function loadExeca() {
  if (!execaPromise) {
    execaPromise = import('execa');
  }
  return execaPromise;
}

/**
 * Throws UNSAFE_MEDIA_INPUT when ffprobe's `formatName` for `filePath` (such as
 * "mov,mp4,m4a,3gp,3g2,mj2") is a format that names other inputs. `label` is
 * how the user knows the file.
 */
function assertSelfContainedMediaFormat(formatName, filePath, label) {
  const names = String(formatName || '').split(',').map((name) => name.trim()).filter(Boolean);
  const indirect = names.find((name) => INDIRECT_MEDIA_DEMUXERS.has(name))
    || (names.includes('image2') && IMAGE_SEQUENCE_PATTERN.test(filePath) ? 'image2 sequence' : null);
  if (!indirect) return;
  const err = new Error(
    `${label} is not a self-contained media file: its format, ${indirect}, refers to other files or addresses. ` +
    'Use an image, audio, or video file.'
  );
  err.code = 'UNSAFE_MEDIA_INPUT';
  err.details = { source: label, format: formatName };
  throw err;
}

/**
 * Run ffprobe on one file with JSON output: `args` before the entries, one
 * -show_entries per `entries` item, plus format=format_name, which refuses the
 * file (UNSAFE_MEDIA_INPUT) when it names other inputs. Resolves
 * { ffprobePath, result, probe }: `probe` is the parsed JSON, or null when
 * ffprobe failed or printed none; `result` is runCommand's.
 */
async function probeMediaFile(filePath, { label = filePath, entries = [], args = [] } = {}) {
  const ffprobePath = sanitizePath(getEnv('FFPROBE_PATH') || 'ffprobe', 'FFPROBE_PATH');
  const result = await runCommand(ffprobePath, [
    '-v', 'error',
    ...args,
    ...entries.flatMap((entry) => ['-show_entries', entry]),
    '-show_entries', 'format=format_name',
    '-of', 'json',
    ...MEDIA_INPUT_PROTOCOL_ARGS,
    filePath,
  ], { captureOutput: true });
  let probe = null;
  try {
    probe = JSON.parse(result.stdout || 'null');
  } catch {
    probe = null;
  }
  if (!probe || typeof probe !== 'object' || Array.isArray(probe)) probe = null;
  assertSelfContainedMediaFormat(probe?.format?.format_name, filePath, label);
  return { ffprobePath, result, probe };
}

// The format of an input that names other inputs, from the first bytes ffmpeg's
// own hls, concat, dash and imf probes look for, or null.
function sniffIndirectMediaFormat(filePath) {
  let head;
  try {
    const fd = openSync(filePath, 'r');
    try {
      const bytes = Buffer.alloc(4096);
      head = bytes.subarray(0, readSync(fd, bytes, 0, bytes.length, 0)).toString('latin1');
    } finally {
      closeSync(fd);
    }
  } catch {
    // An unreadable file reaches ffmpeg, which reports it with the step's own error.
    return null;
  }
  if (head.startsWith('#EXTM3U')) return 'hls';
  if (head.startsWith('ffconcat version')) return 'concat';
  if (/<MPD[\s>]/i.test(head)) return 'dash';
  if (head.includes('<CompositionPlaylist')) return 'imf';
  return null;
}

/**
 * Check a file before ffmpeg reads it, refusing it (UNSAFE_MEDIA_INPUT) when
 * ffprobe identifies a format that names other inputs. When ffprobe is missing
 * or cannot identify the file, its first bytes decide: an HLS playlist, ffconcat
 * list, DASH manifest or IMF composition is refused. Any other file goes to
 * ffmpeg as before, and a corrupt one fails with the step's own error. `label`
 * replaces `filePath` (often a temporary copy) in messages.
 */
async function assertSelfContainedMediaInput(filePath, label = filePath) {
  const { probe } = await probeMediaFile(filePath, { label });
  if (probe?.format?.format_name) return;
  assertSelfContainedMediaFormat(sniffIndirectMediaFormat(filePath), filePath, label);
}

const DEFAULT_CREDENTIALS_PATH = join(homedir(), '.config', 'sogni', 'credentials');
const DEFAULT_LAST_RENDER_PATH = join(homedir(), '.config', 'sogni', 'last-render.json');
const DEFAULT_MODEL_CATALOG_CACHE_PATH = join(homedir(), '.config', 'sogni', 'model-catalog-cache.json');
const DEFAULT_OPENCLAW_CONFIG_PATH = join(homedir(), '.openclaw', 'openclaw.json');
// Current OpenClaw home, with a fallback to the legacy clawdbot-era directory
// for installs that predate the rename. Only used when neither
// SOGNI_MEDIA_INBOUND_DIR nor the OpenClaw plugin config overrides it.
const OPENCLAW_MEDIA_INBOUND_DIR = join(homedir(), '.openclaw', 'media', 'inbound');
const LEGACY_MEDIA_INBOUND_DIR = join(homedir(), '.clawdbot', 'media', 'inbound');
const DEFAULT_MEDIA_INBOUND_DIR =
  !existsSync(OPENCLAW_MEDIA_INBOUND_DIR) && existsSync(LEGACY_MEDIA_INBOUND_DIR)
    ? LEGACY_MEDIA_INBOUND_DIR
    : OPENCLAW_MEDIA_INBOUND_DIR;
const DEFAULT_MEMORIES_PATH = join(homedir(), '.config', 'sogni', 'memories.json');
const DEFAULT_PERSONALITY_PATH = join(homedir(), '.config', 'sogni', 'personality.txt');
const DEFAULT_PERSONAS_DIR = join(homedir(), '.config', 'sogni', 'personas');
const DEFAULT_PERSONAS_INDEX_PATH = join(homedir(), '.config', 'sogni', 'personas', 'index.json');
const DEFAULT_API_MEDIA_REFERENCE_MAX_BYTES = 100 * 1024 * 1024;
// The API's ceiling on one uploaded reference (MAX_UPLOAD_SIZE_BYTES in sogni-api).
const API_MEDIA_REFERENCE_UPLOAD_MAX_BYTES = 100 * 1024 * 1024;
// The most the CLI downloads from one user-supplied media URL. Uploads stop at the
// API's 100 MiB, but a source the CLI trims locally first (a Seedance
// video-to-video source with --video-start) may be longer. Override with
// SOGNI_MEDIA_DOWNLOAD_MAX_BYTES; local files have no limit.
const DEFAULT_MEDIA_DOWNLOAD_MAX_BYTES = 512 * 1024 * 1024;
// Content types the API accepts per reference kind (ALLOWED_IMAGE_CONTENT_TYPES,
// ALLOWED_AUDIO_CONTENT_TYPES and ALLOWED_VIDEO_CONTENT_TYPES in sogni-api).
const VENDOR_REFERENCE_UPLOAD_CONTENT_TYPES = Object.freeze({
  image: Object.freeze(['image/png', 'image/jpeg', 'image/jpg', 'image/webp', 'image/gif']),
  audio: Object.freeze(['audio/mp4', 'audio/mpeg', 'audio/flac', 'audio/wav', 'audio/x-wav', 'audio/wave']),
  video: Object.freeze(['video/mp4', 'video/quicktime', 'video/webm']),
});
const DEFAULT_API_BASE_URL = 'https://api.sogni.ai';
const DEFAULT_SAFE_API_HOSTS = Object.freeze(['api.sogni.ai']);
const LOOPBACK_API_HOSTS = Object.freeze(['localhost', '127.0.0.1', '::1']);
const DEFAULT_LLM_MODEL = 'qwen3.6-35b-a3b-gguf-iq4xs';
const VALID_API_TASK_PROFILES = new Set(['general', 'coding', 'reasoning']);
const OPENCLAW_CONFIG_PATH = getEnv('OPENCLAW_CONFIG_PATH') || DEFAULT_OPENCLAW_CONFIG_PATH;
const IS_OPENCLAW_INVOCATION = Boolean(getEnv('OPENCLAW_PLUGIN_CONFIG'));
const AGENT_ATTRIBUTION = resolveAgentAttribution({ surfaceVersion: PACKAGE_VERSION });
const INVOCATION_LINEAGE = createInvocationLineage();
const RAW_ARGS = process.argv.slice(2);
const CLI_WANTS_JSON = RAW_ARGS.includes('--json');
const JSON_ERROR_MODE = CLI_WANTS_JSON || IS_OPENCLAW_INVOCATION;

// --- Update-check entry points --------------------------------------------
// Internal mode: the detached background child that fetches the npm registry.
if (RAW_ARGS[0] === UPDATE_CHECK_INTERNAL_FLAG) {
  await runUpdateCheckForeground({ currentVersion: PACKAGE_VERSION });
  process.exit(0);
}
// User-facing subcommand: `sogni-agent self-update`
if (RAW_ARGS[0] === 'self-update') {
  process.exit(runSogniSelfUpdate({}));
}
// `--snooze-update`: pause reminders for the currently pending update
// (escalating backoff: 1 day → 2 days → 1 week; a newer release resets it).
if (RAW_ARGS[0] === '--snooze-update') {
  const result = snoozeSogniUpdate({ currentVersion: PACKAGE_VERSION });
  if (result.snoozed) {
    console.error(`Update reminders for v${result.version} snoozed until ${new Date(result.until).toISOString()}.`);
  } else {
    console.error('No pending update to snooze.');
  }
  process.exit(0);
}
// `--whats-new [since-version]`: print the bundled CHANGELOG entries for the
// installed version, or everything after <since-version>.
if (RAW_ARGS[0] === '--whats-new') {
  const sinceVersion = RAW_ARGS[1] && !RAW_ARGS[1].startsWith('-') ? RAW_ARGS[1] : null;
  process.exit(runSogniWhatsNew({
    changelogPath: join(dirname(fileURLToPath(import.meta.url)), 'CHANGELOG.md'),
    currentVersion: PACKAGE_VERSION,
    sinceVersion,
  }));
}
// Fire-and-forget background check (no-op when throttled or skipped)
try { maybeSpawnUpdateCheck({ cliPath: process.argv[1] }); } catch { /* never break the CLI */ }
// Trailing notice on exit, if a newer version is on file
process.on('exit', () => {
  try {
    const notice = getUpdateCheckNotice({ currentVersion: PACKAGE_VERSION });
    if (notice) process.stderr.write(notice + '\n');
  } catch { /* never break exit */ }
});
// --- Temp-dir lifecycle ------------------------------------------------------
// Every transient directory the CLI creates is registered here and removed on
// normal exit, fatal error, or signal. Ctrl-C during a long video job is the
// common case that used to orphan directories under os.tmpdir().
const TRACKED_TEMP_DIRS = new Set();
// In-flight result downloads (.part files beside the -o target). A signal exits
// through process.exit(), which skips the downloader's finally, so 'exit' removes them.
const TRACKED_TEMP_FILES = new Set();

function createTrackedTempDir(prefix) {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  TRACKED_TEMP_DIRS.add(dir);
  return dir;
}

function cleanupTrackedTempDirs() {
  for (const file of TRACKED_TEMP_FILES) {
    try { rmSync(file, { force: true }); } catch { /* best effort */ }
    TRACKED_TEMP_FILES.delete(file);
  }
  for (const dir of TRACKED_TEMP_DIRS) {
    try { rmSync(dir, { recursive: true, force: true }); } catch { /* best effort */ }
    TRACKED_TEMP_DIRS.delete(dir);
  }
}

process.on('exit', cleanupTrackedTempDirs);
// 128 + signal number is the conventional shell exit code for a signal death.
const SIGNAL_EXIT_CODES = { SIGINT: 130, SIGTERM: 143, SIGHUP: 129 };
for (const signal of Object.keys(SIGNAL_EXIT_CODES)) {
  process.on(signal, () => {
    // process.exit() fires the 'exit' handlers above (temp cleanup + update
    // notice); the OS tears down any open SDK socket with the process.
    process.exit(SIGNAL_EXIT_CODES[signal]);
  });
}

const SOCKET_EVENT_SUBSCRIPTIONS = Object.freeze({
  modelAvailability: false
});
// MiniMax Music 3 is the default music model. ACE-Step 1.5 XL stays available
// by name (-m turbo|sft) for exact BPM/key controls and tracks over 300 s.
const DEFAULT_MUSIC_MODEL = 'music3';
// Music 3 ends early on an instrumental with no lyric sheet, so a run without
// lyrics sends this section skeleton in their place.
const MUSIC3_INSTRUMENTAL_SECTIONS = '[Intro]\n[Verse]\n[Chorus]\n[Verse]\n[Chorus]\n[Bridge]\n[Outro]';
const MUSIC_MODEL_IDS = {
  music3: MUSIC3_MODEL_ID,
  turbo: 'ace_step_1.5_xl_turbo',
  speed: 'ace_step_1.5_xl_turbo',
  fast: 'ace_step_1.5_xl_turbo',
  sft: 'ace_step_1.5_xl_sft',
  lyrics: 'ace_step_1.5_xl_sft',
  lyric: 'ace_step_1.5_xl_sft'
};
const MUSIC_MODEL_DEFAULTS = {
  [MUSIC3_MODEL_ID]: MUSIC3_DEFAULTS,
  'ace_step_1.5_xl_turbo': {
    steps: { min: 4, max: 16, default: 8 },
    shift: { min: 1, max: 6, default: 3 },
    sampler: { allowed: ['euler', 'euler_ancestral'], default: 'euler' },
    scheduler: { allowed: ['simple'], default: 'simple' }
  },
  'ace_step_1.5_xl_sft': {
    steps: { min: 10, max: 100, default: 50 },
    guidance: { min: 1, max: 15, default: 5 },
    shift: { min: 1, max: 6, default: 3 },
    sampler: { allowed: ['euler', 'euler_ancestral', 'er_sde'], default: 'er_sde' },
    scheduler: { allowed: ['simple', 'linear_quadratic'], default: 'linear_quadratic' }
  },
  'ace_step_1.5_turbo': {
    steps: { min: 4, max: 16, default: 8 },
    shift: { min: 1, max: 6, default: 3 },
    sampler: { allowed: ['euler', 'euler_ancestral'], default: 'euler' },
    scheduler: { allowed: ['simple'], default: 'simple' }
  },
  'ace_step_1.5_sft': {
    steps: { min: 10, max: 100, default: 50 },
    guidance: { min: 1, max: 15, default: 5 },
    shift: { min: 1, max: 6, default: 3 },
    sampler: { allowed: ['euler', 'euler_ancestral', 'er_sde'], default: 'er_sde' },
    scheduler: { allowed: ['simple', 'linear_quadratic'], default: 'linear_quadratic' }
  }
};
const DEFAULT_MODEL_CATALOG_URL = 'https://api.sogni.ai/v1/model-catalog';
const MODEL_CATALOG_CACHE_TTL_MS = 5 * 60 * 1000;
let liveModelDefaults = null;

function getModelDefaults(modelId, config) {
  const sharedDefaults = getSharedModelDefaults(modelId, config);
  const catalogDefaults = liveModelDefaults?.[modelId];
  const configuredDefaults = config?.modelDefaults?.[modelId];
  const fixedDefaults = modelId === LTX23_10EROS_MODEL_ID
    ? LTX23_10EROS_FIXED_SETTINGS
    : null;
  if (!catalogDefaults && !configuredDefaults && !fixedDefaults) return sharedDefaults;
  // The live catalog supersedes bundled registry data. Explicit user config
  // remains the final override except where a workflow has immutable settings.
  return {
    ...(sharedDefaults || {}),
    ...(catalogDefaults || {}),
    ...(configuredDefaults || {}),
    ...(fixedDefaults || {})
  };
}

function defaultsFromModelTier(card) {
  const defaults = {};
  if (Number.isFinite(card?.steps?.default)) defaults.steps = card.steps.default;
  if (Number.isFinite(card?.guidance?.default)) defaults.guidance = card.guidance.default;
  if (card?.comfySampler?.default) defaults.sampler = card.comfySampler.default;
  if (card?.comfyScheduler?.default) defaults.scheduler = card.comfyScheduler.default;
  if (Number.isFinite(card?.width?.default)) defaults.defaultWidth = card.width.default;
  if (Number.isFinite(card?.height?.default)) defaults.defaultHeight = card.height.default;
  if (Number.isFinite(card?.width?.min)) defaults.minDimension = card.width.min;
  if (Number.isFinite(card?.width?.max)) defaults.maxDimension = card.width.max;
  if (Number.isFinite(card?.width?.step)) defaults.dimensionMultiple = card.width.step;
  // The socket refuses a job above its tier's pixel cap (MiniMax H3 R2V Turbo:
  // 522,240), which can sit below the bundled per-family budget.
  if (Number.isFinite(card?.maxPixels)) defaults.maxPixels = card.maxPixels;
  const defaultSize = String(card?.defaultSize || '').match(/^(\d+)x(\d+)$/i);
  if (defaultSize) {
    defaults.defaultWidth = Number(defaultSize[1]);
    defaults.defaultHeight = Number(defaultSize[2]);
  }
  return defaults;
}

function validateModelTierSelections(modelId, card) {
  const validateRange = (source, value, range) => {
    if (value === null || value === undefined || !range) return;
    if (
      (Number.isFinite(range.min) && value < range.min) ||
      (Number.isFinite(range.max) && value > range.max)
    ) {
      const error = new Error(
        `${source} ${value} is outside the live catalog range for "${modelId}" ` +
        `(${range.min}–${range.max}).`
      );
      error.code = 'INVALID_MODEL_PARAMETER';
      error.hint = `Use a value between ${range.min} and ${range.max}. Catalog: ${MODEL_CATALOG_URL}`;
      throw error;
    }
  };
  validateRange('--steps', options.steps, card.steps);
  validateRange('--guidance', options.guidance, card.guidance);
  const configuredDefaults = openclawConfig?.modelDefaults?.[modelId];
  validateRange('Configured steps', configuredDefaults?.steps, card.steps);
  validateRange('Configured guidance', configuredDefaults?.guidance, card.guidance);
}

function persistModelCatalogCache(catalog, cachePath = MODEL_CATALOG_CACHE_PATH) {
  const tempPath = `${cachePath}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`;
  try {
    mkdirSync(dirname(cachePath), { recursive: true });
    writeFileSync(tempPath, JSON.stringify(catalog), { mode: 0o600 });
    renameSync(tempPath, cachePath);
  } catch (error) {
    if (!options.quiet) {
      console.error(`Warning: could not persist model catalog cache (${error?.message || error}).`);
    }
  } finally {
    try {
      if (existsSync(tempPath)) unlinkSync(tempPath);
    } catch {
      // Cache cleanup is best-effort and must never block generation.
    }
  }
}

async function loadLiveModelDefaults(modelId) {
  // Existing CLI tests mock the SDK rather than the public catalog API.
  // A supplied JSON fixture opts a test into exercising this lookup.
  const testFixture = getEnv('SOGNI_AGENT_TEST_MODEL_TIERS_JSON');
  let cachedCatalog = null;
  try {
    if (existsSync(MODEL_CATALOG_CACHE_PATH)) {
      const cached = JSON.parse(readFileSync(MODEL_CATALOG_CACHE_PATH, 'utf8'));
      const cacheAge = Date.now() - cached?.fetchedAt;
      if (
        Number.isFinite(cached?.fetchedAt) &&
        cacheAge >= 0 &&
        cached?.modelId === modelId &&
        cached?.descriptor?.parameters &&
        typeof cached.descriptor.parameters === 'object'
      ) {
        cachedCatalog = cached;
        if (cacheAge < MODEL_CATALOG_CACHE_TTL_MS) {
          const card = cached.descriptor.parameters;
          validateModelTierSelections(modelId, card);
          liveModelDefaults = { [modelId]: defaultsFromModelTier(card) };
          return;
        }
      }
    }
  } catch {
    // A corrupt cache is treated as a miss and replaced by the live response.
  }

  if (
    !testFixture &&
    getEnv('SOGNI_AGENT_TEST_STATE_PATH') &&
    !getEnv('SOGNI_MODEL_CATALOG_URL')
  ) return;

  let catalog;
  try {
    if (testFixture) {
      const fixture = JSON.parse(testFixture);
      const descriptor = fixture?.data?.model || fixture?.model || (() => {
        const model = fixture?.models?.find?.((entry) => entry?.id === modelId);
        const tierId = model?.tier || modelId;
        const parameters = fixture?.tiers?.[tierId] || (!fixture?.tiers ? fixture?.[tierId] : null);
        return parameters ? { id: modelId, parameters } : null;
      })();
      catalog = { fetchedAt: Date.now(), modelId, etag: null, descriptor };
    } else {
      const url = `${MODEL_CATALOG_URL}/${encodeURIComponent(modelId)}`;
      const headers = { accept: 'application/json' };
      if (cachedCatalog?.etag) headers['if-none-match'] = cachedCatalog.etag;
      const response = await fetch(url, {
        headers,
        signal: AbortSignal.timeout(10_000)
      });
      if (response.status === 304 && cachedCatalog) {
        catalog = { ...cachedCatalog, fetchedAt: Date.now() };
      } else {
        if (response.status === 404) {
          const error = new Error(`Model "${modelId}" is not present in the live Sogni model catalog.`);
          error.code = 'MODEL_NOT_FOUND';
          error.hint = `Choose a model currently listed by ${MODEL_CATALOG_URL}`;
          throw error;
        }
        if (!response.ok) throw new Error(`${url} returned HTTP ${response.status}`);
        const payload = await response.json();
        catalog = {
          fetchedAt: Date.now(),
          modelId,
          etag: response.headers.get('etag'),
          descriptor: payload?.data?.model
        };
      }
    }
    persistModelCatalogCache(catalog);
  } catch (cause) {
    if (cause?.code === 'MODEL_NOT_FOUND') throw cause;
    const error = new Error(`Could not load the live Sogni model catalog (${cause?.message || cause}).`);
    error.code = 'MODEL_CATALOG_UNAVAILABLE';
    error.hint = `Check Sogni platform status and retry. Catalog: ${MODEL_CATALOG_URL}`;
    throw error;
  }

  const card = catalog?.descriptor?.parameters;
  if (!card || typeof card !== 'object') {
    const error = new Error(`Model "${modelId}" is not present in the live Sogni model catalog.`);
    error.code = 'MODEL_NOT_FOUND';
    error.hint = `Choose a model currently listed by ${MODEL_CATALOG_URL}`;
    throw error;
  }
  validateModelTierSelections(modelId, card);
  liveModelDefaults = { [modelId]: defaultsFromModelTier(card) };
}

const MUSIC_DURATION_LIMITS = { min: 10, max: 600, default: 30 };
const MUSIC_BPM_LIMITS = { min: 30, max: 300, default: 120 };
const MUSIC_PROMPT_STRENGTH_LIMITS = { min: 0, max: 10 };
const MUSIC_CREATIVITY_LIMITS = { min: 0, max: 2 };
const MUSIC_OUTPUT_FORMATS = new Set(['mp3', 'flac', 'wav']);
const MUSIC_TIME_SIGNATURES = new Set(['2', '3', '4', '6']);

function expandHomePath(rawPath) {
  if (typeof rawPath !== 'string') return rawPath;
  if (rawPath === '~') return homedir();
  if (rawPath.startsWith('~/') || rawPath.startsWith('~\\')) {
    return join(homedir(), rawPath.slice(2));
  }
  return rawPath;
}

function resolveConfiguredPath(rawPath, fallbackPath, label) {
  const candidate = expandHomePath(rawPath) || fallbackPath;
  return sanitizePath(candidate, label);
}

async function disableLiveModelAvailabilityEvents(wrapper) {
  const sdkClient = wrapper?.client;

  const stopWatching = watchForConnectionTakeover(wrapper);
  try {
    if (typeof sdkClient?.setSocketEventSubscriptions === 'function') {
      await sdkClient.setSocketEventSubscriptions(SOCKET_EVENT_SUBSCRIPTIONS);
    }
  } catch (err) {
    // Subscription optimization is best-effort and must not block generation.
  } finally {
    stopWatching();
  }
}

function isPathWithinBase(basePath, targetPath) {
  return targetPath === basePath || targetPath.startsWith(`${basePath}${sep}`);
}

function buildCliErrorPayload({ message, code, details, hint, prompt }) {
  const classified = classifyCliError({ message, code });
  const payload = {
    success: false,
    error: classified.message || message || 'Unknown error',
    errorType: classified.error_type,
    errorCategory: classified.category,
    retryable: classified.retryable,
    prompt: prompt ?? null
  };
  if (classified.metadata) payload.metadata = classified.metadata;
  if (classified.metadata?.consentInstructions && !hint) payload.hint = classified.metadata.consentInstructions;
  if (classified.hint && !hint) payload.hint = classified.hint;
  if (classified.technicalError && classified.technicalError !== payload.error) {
    payload.technicalError = classified.technicalError;
  }
  if (code) payload.errorCode = code;
  if (details) payload.errorDetails = details;
  if (hint) payload.hint = hint;
  const subscriptionCode = subscriptionBillingCodeFromError({ code, details });
  if (applySubscriptionBillingEnrichment(payload, subscriptionCode)) {
    // Subscription-billing code (4078-4081, 4087, 4089) — handled with subscription-specific
    // guidance; skip the generic "Buy Spark Packs" credits branch.
  } else if (applyPremiumSparkRequiredEnrichment(payload, { code, details })) {
    // Structured 4063 Premium Spark requirement from partner/vendor models.
  } else if (classified.category === 'insufficient_credits') {
    payload.purchaseAction = true;
    payload.purchaseLabel = 'Buy Spark Packs';
    payload.purchaseUrl = SPARK_PACKS_PURCHASE_URL;
    payload.purchaseReason = SPARK_PACKS_PURCHASE_HINT;
    if (!payload.hint) payload.hint = SPARK_PACKS_PURCHASE_HINT;
  }
  payload.timestamp = new Date().toISOString();
  payload.node = process.versions.node;
  payload.cwd = process.cwd();
  if (IS_OPENCLAW_INVOCATION) payload.openclaw = true;
  return payload;
}

function unwrapGenericProjectError(error) {
  let current = error;
  const seen = new Set();
  while (current && typeof current === 'object' && !seen.has(current)) {
    seen.add(current);
    const message = typeof current.message === 'string' ? current.message.trim() : '';
    if (message !== 'Project creation failed') break;
    const next = current.originalError || current.cause;
    if (!next) break;
    current = next;
  }
  return current;
}

function cliErrorMessage(error) {
  error = unwrapGenericProjectError(error);
  if (typeof error === 'string') return error;
  if (error instanceof Error) return error.message || String(error);
  if (error && typeof error === 'object') {
    const record = error;
    if (typeof record.message === 'string') return record.message;
    if (typeof record.error === 'string') return record.error;
  }
  return String(error ?? 'Unknown error');
}

function seedanceFriendlyGenerationMessage(payload) {
  const raw = [
    payload?.message,
    payload?.vendorError,
    payload?.vendorErrorCode
  ].filter(Boolean).join(' ');
  if (/\baudio\s+format\b[\s\S]{0,120}\b(?:not valid|invalid)\b/i.test(raw)) {
    return 'Seedance rejected the audio reference format for this model. Try a different audio file, trim/convert the clip, or use a non-Seedance audio-driven workflow such as LTX sound-to-video.';
  }
  return payload?.message || 'Seedance could not complete this video.';
}

function isSeedanceModelHint(modelHint) {
  return Boolean(modelHint) && (
    isSeedanceModel(modelHint)
    || isSeedanceModelSelection(modelHint)
    || isSeedance25ModelSelectionLocal(modelHint)
    || isSeedance26ModelSelectionLocal(modelHint)
    || isSeedanceMiniUncensoredModelSelectionLocal(modelHint)
  );
}

function ensureNothingChargedMessage(message) {
  const text = String(message || '').trim();
  if (!text) return 'Nothing was charged for this attempt.';
  if (/\bnothing was charged\b|\bno (?:credits|tokens|spark) (?:were|was) charged\b|\bnot charged\b/i.test(text)) {
    return text;
  }
  const suffix = /[.!?]$/.test(text) ? ' Nothing was charged for this attempt.' : '. Nothing was charged for this attempt.';
  return `${text}${suffix}`;
}

function extractVendorErrorDetail(text) {
  if (!text) return null;
  const str = String(text);
  for (let start = str.indexOf('{'); start >= 0; start = str.indexOf('{', start + 1)) {
    let depth = 0;
    let inString = false;
    for (let idx = start; idx < str.length; idx++) {
      const ch = str[idx];
      if (inString) {
        if (ch === '\\') idx++;
        else if (ch === '"') inString = false;
      } else if (ch === '"') {
        inString = true;
      } else if (ch === '{') {
        depth++;
      } else if (ch === '}' && --depth === 0) {
        try {
          const parsed = JSON.parse(str.slice(start, idx + 1));
          const candidate = typeof parsed?.message === 'string'
            ? parsed.message
            : typeof parsed?.error?.message === 'string'
              ? parsed.error.message
              : typeof parsed?.output?.message === 'string'
                ? parsed.output.message
                : null;
          if (candidate && candidate.trim()) {
            return candidate
              .replace(/\s*Request id:\s*\S+/gi, '')
              .replace(/\s+/g, ' ')
              .trim();
          }
        } catch { /* ignore non-JSON braces */ }
        start = idx;
        break;
      }
    }
  }
  return null;
}

function classifyHappywanOrWan3CliError(error, rawMessage, modelHint) {
  const isHappywan = isHappywanModelLocal(modelHint) || isHappywanModelSelectionLocal(modelHint);
  const modelLabel = isHappywan ? 'HappyWan' : 'Wan 3';
  const text = String(rawMessage || '');
  const vendorCode = error?.vendorErrorCode || error?.output?.code || null;

  const isContentPolicy = error?.vendorFailureCategory === 'content_policy'
    || /\b(?:DataInspectionFailed|DataInspectionError|FaceDetectionSuspect|content_policy_violation|content policy|Green net check (?:failed|rejected)|under its own content policy|doesn't allow NSFW|inappropriate content|real human faces|ip infringement)\b/i.test(text);

  if (isContentPolicy) {
    const providerDetail = extractVendorErrorDetail(text) || text.trim();
    const baseMessage = new RegExp(`\\b${modelLabel}\\b`, 'i').test(providerDetail)
      ? providerDetail
      : `${modelLabel} refused the request under its content policy: ${providerDetail}`;
    return {
      error_type: 'SAFETY_REJECTED',
      category: 'content_refused',
      message: ensureNothingChargedMessage(baseMessage),
      retryable: false,
      metadata: {
        error: isHappywan ? 'happywan_content_policy' : 'wan3_content_policy',
        ...(vendorCode ? { vendorErrorCode: vendorCode } : {}),
        ...(providerDetail ? { vendorError: providerDetail.slice(0, 500) } : {})
      },
      technicalError: rawMessage
    };
  }

  const hasInvalidParameter = vendorCode === 'InvalidParameter'
    || error?.vendorFailureCategory === 'input_validation'
    || /\bInvalidParameter\b/i.test(text)
    || /\bcould not process (?:with )?this prompt\b/i.test(text);
  const isPromptUnprocessable = /\bcould not process (?:with )?this prompt\b/i.test(text);

  if (hasInvalidParameter) {
    const providerDetail = extractVendorErrorDetail(text) || text.trim();
    let baseMessage = new RegExp(`^${modelLabel}\\b`, 'i').test(providerDetail)
      ? providerDetail
      : `${modelLabel} rejected the request: ${providerDetail}`;
    if (isPromptUnprocessable && !/try shortening the duration or simplifying the prompt/i.test(baseMessage)) {
      const guidance = isHappywan
        ? 'Alibaba DashScope can reject long or complex prompts (especially at 45s); try shortening the duration or simplifying the prompt.'
        : 'Alibaba DashScope can reject long or complex prompts; try shortening the duration or simplifying the prompt.';
      baseMessage = /[.!?]$/.test(baseMessage) ? `${baseMessage} ${guidance}` : `${baseMessage}. ${guidance}`;
    }
    return {
      error_type: 'PARAMETER_INVALID',
      category: 'schema_validation',
      message: ensureNothingChargedMessage(baseMessage),
      retryable: false,
      metadata: {
        error: isHappywan ? 'happywan_invalid_parameter' : 'wan3_invalid_parameter',
        vendorErrorCode: vendorCode || 'InvalidParameter',
        ...(providerDetail ? { vendorError: providerDetail.slice(0, 500) } : {})
      },
      technicalError: rawMessage
    };
  }

  const isVendorFailure = /\bAll\s+\d+\s+(?:video generation|sound-to-video|video-to-video)\s+jobs failed\b/i.test(text)
    || /\bVendor task\b[\s\S]{0,140}\bstatus=failed\b/i.test(text)
    || /\bVendor (?:job|dispatch) failed\b/i.test(text);
  if (!isVendorFailure) return null;

  const isTimeout = /\b(?:timed?\s*out|timeout|deadline\s+exceeded)\b/i.test(text);
  const trimmed = text.trim();
  const baseMessage = new RegExp(`\\b${modelLabel}\\b`, 'i').test(trimmed)
    ? trimmed
    : `${modelLabel} generation failed: ${trimmed}`;
  return {
    error_type: isTimeout ? 'PROVIDER_TIMEOUT' : 'GPU_WORKER_FAILED',
    category: isTimeout ? 'timeout' : 'transient_failure',
    message: ensureNothingChargedMessage(baseMessage),
    retryable: true,
    metadata: {
      error: isHappywan ? 'happywan_generation_failed' : 'wan3_generation_failed',
      ...(isTimeout ? { vendorErrorCode: 'PROVIDER_TIMEOUT' } : {}),
      ...(trimmed ? { vendorError: trimmed.slice(0, 500) } : {})
    },
    technicalError: rawMessage
  };
}

// Classify a HappyHorse terminal policy / generation-failure error into the
// canonical CLI error shape, or null when neither HappyHorse matcher applies.
// Factored out so it can run either AFTER the Seedance matchers (default order)
// or BEFORE them when the failing model is known to be HappyHorse (see
// classifyCliError).
function classifyHappyHorseCliError(error, rawMessage) {
  const happyhorsePolicyPayload = happyhorseTerminalPolicyPayloadFromError(error);
  if (happyhorsePolicyPayload) {
    return {
      error_type: 'SAFETY_REJECTED',
      category: 'content_refused',
      message: happyhorsePolicyPayload.message,
      retryable: false,
      metadata: happyhorsePolicyPayload,
      technicalError: rawMessage
    };
  }

  const happyhorseGenerationPayload = happyhorseTerminalGenerationFailurePayloadFromError(error);
  if (happyhorseGenerationPayload) {
    const vendorCode = happyhorseGenerationPayload.vendorErrorCode;
    const isInvalidParameter = vendorCode === 'InvalidParameter' ||
      happyhorseGenerationPayload.error === 'happyhorse_input_download_failed';
    return {
      error_type: isInvalidParameter ? 'PARAMETER_INVALID' : 'GPU_WORKER_FAILED',
      category: isInvalidParameter ? 'schema_validation' : 'transient_failure',
      message: happyhorseGenerationPayload.message || 'HappyHorse could not complete this video.',
      retryable: !isInvalidParameter,
      metadata: happyhorseGenerationPayload,
      technicalError: rawMessage
    };
  }

  return null;
}

function classifyCliError(error, context = {}) {
  error = unwrapGenericProjectError(error);
  const rawMessage = cliErrorMessage(error);

  if (error?.code === '4015') {
    return { error_type: 'SWITCH_CONNECTION', category: 'connection_error', message: rawMessage, retryable: false };
  }

  if (RELAXED_UNAVAILABLE_MESSAGE.test(rawMessage)) {
    return {
      error_type: 'MODEL_UNAVAILABLE',
      category: 'model_unavailable',
      message: rawMessage,
      retryable: false,
      hint: RELAXED_UNAVAILABLE_HINT
    };
  }

  // HTTP 429: Sogni limits requests per network, and the browser of whoever runs
  // this shares that budget. Say how long to wait, never "try again".
  const rateLimit = rateLimitFromError(error);
  if (rateLimit) {
    const wait = rateLimit.retryAfterSeconds;
    return {
      error_type: 'RATE_LIMITED',
      category: 'rate_limited',
      message: `Sogni is limiting requests from this network (HTTP 429). Wait ${wait ?? 'at least 60'} seconds before any further Sogni request; ` +
        'do not retry sooner and do not poll. To wait for a submitted project, run sogni-agent --result <projectId> --wait once.',
      retryable: true,
      metadata: { status: 429, retryAfterSeconds: wait },
      technicalError: rawMessage
    };
  }

  // The same class as the timeout this replaces on a long chat call: another try can work.
  if (error?.code === 'NETWORK_CONNECTION_LOST') {
    return { error_type: 'PROVIDER_TIMEOUT', category: 'timeout', message: rawMessage, retryable: true };
  }

  // The render finished; only its download failed, and `--result` (details.resultCommands) fetches it later.
  if (['RESULT_DOWNLOAD_LIMIT', 'RESULT_DOWNLOAD_STORAGE_FULL', 'RESULT_DOWNLOAD_BUDGET_UNAVAILABLE'].includes(error?.code)) {
    return { error_type: 'RESOURCE_LIMIT', category: 'resource_limit', message: rawMessage, retryable: false };
  }
  if (error?.code === 'RESULT_DOWNLOAD_FAILED') {
    return { error_type: 'PROVIDER_TIMEOUT', category: 'timeout', message: rawMessage, retryable: true };
  }

  // Socket 4103: Seedance 2.5 Uncensored, Seedance 2.0 Mini Uncensored, Seedream
  // 5.0 Pro Uncensored and Seedream 5.5 Uncensored refuse every job until the account accepts their
  // shared one-time likeness and consent agreement in the Sogni app. The message
  // names the refused model. It must win over the Seedance failure matchers
  // below, never be retried, and never be accepted by the CLI.
  const consentPayload = modelConsentRequiredPayloadFromError(error, context.accountUsername);
  if (consentPayload) {
    return {
      error_type: 'PERMISSION_REQUIRED',
      category: 'permission_required',
      message: consentPayload.message,
      retryable: false,
      metadata: consentPayload,
      technicalError: rawMessage
    };
  }

  // Socket 4104: the network holds this model (for example released to
  // staging only). Report the socket's message as is; it names models to try
  // instead, and retrying cannot succeed until the model is made available.
  const notYetAvailablePayload = modelNotYetAvailablePayloadFromError(error);
  if (notYetAvailablePayload) {
    return {
      error_type: 'MODEL_UNAVAILABLE',
      category: 'model_unavailable',
      message: notYetAvailablePayload.message,
      retryable: false,
      metadata: notYetAvailablePayload,
      technicalError: rawMessage
    };
  }

  // Shared third-party vendor model Premium Spark gate applies across every
  // vendor model (Seedance, Seedream, GPT Image, Wan 3, HappyWan, HappyHorse),
  // so run it before model-specific vendor matchers.
  const vendorPremiumPayload = vendorModelPremiumPayloadFromError(error);
  if (vendorPremiumPayload) {
    return {
      error_type: 'COST_LIMIT_EXCEEDED',
      category: 'insufficient_credits',
      message: vendorPremiumPayload.message,
      retryable: false,
      metadata: vendorPremiumPayload,
      technicalError: rawMessage
    };
  }

  // Canonical socket/API code 4063: partner LLMs (GPT-6.3 Astra, Claude Opus 5.6,
  // Gemini 4 Neon) and vendor media models require Premium Spark Points. Keyed on
  // structured code only, never English string matching.
  if (candidateErrorCodes(error).includes(PREMIUM_SPARK_REQUIRED_ERROR_CODE)) {
    return {
      error_type: 'COST_LIMIT_EXCEEDED',
      category: 'insufficient_credits',
      message: rawMessage,
      retryable: false,
      hint: PREMIUM_SPARK_REQUIRED_HINT
    };
  }

  // Client-side CLI rejections are the plain `{ message, code }` shape built by
  // buildCliErrorPayload (never an Error instance and never a vendor poll body).
  // They are argument-validation failures, so skip vendor terminal matchers —
  // the HappyHorse generation matcher keys off a bare "happyhorse" mention and
  // would otherwise re-wrap a validation message as a retryable vendor failure.
  const isClientSideCliPayload = error
    && typeof error === 'object'
    && !(error instanceof Error)
    && typeof error.message === 'string'
    && !('output' in error)
    && !('vendorError' in error)
    && !('vendorErrorCode' in error)
    && !('vendorFailureCategory' in error);

  const modelHint = context?.modelId;
  const preferHappyHorse = isHappyHorseModel(modelHint) || isHappyHorseModelSelectionLocal(modelHint);
  if (preferHappyHorse && !isClientSideCliPayload) {
    const happyhorseClassified = classifyHappyHorseCliError(error, rawMessage);
    if (happyhorseClassified) return happyhorseClassified;
  }

  if (!isClientSideCliPayload && resolvePixverseVideoModelId(modelHint)) {
    const classified = classifySkillError(error, modelHint);
    if (classified.error_type === 'SAFETY_REJECTED') {
      return { ...classified, metadata: { error: 'pixverse_content_policy' } };
    }
  }
  const isHappywanOrWan3 = isHappywanModelLocal(modelHint)
    || isHappywanModelSelectionLocal(modelHint)
    || isWan3ModelLocal(modelHint)
    || isWan3ModelSelectionLocal(modelHint);
  if (isHappywanOrWan3 && !isClientSideCliPayload) {
    const happywanOrWan3Classified = classifyHappywanOrWan3CliError(error, rawMessage, modelHint);
    if (happywanOrWan3Classified) return happywanOrWan3Classified;
  }

  // Only run Seedance terminal matchers when the model is Seedance, or when no
  // model hint is supplied and the error does not name another vendor model.
  // Never enable Seedance matchers when modelHint explicitly names a non-Seedance
  // model (e.g. a HappyWan/Wan 3 NSFW refusal recommending Seedance Uncensored).
  const allowSeedanceMatchers = isSeedanceModelHint(modelHint)
    || (!modelHint && !/\b(?:happywan|happy[\s-]*wan|happyhorse|happy[\s-]*horse|wan[\s-]*3(?:\.0)?)\b/i.test(rawMessage));
  if (allowSeedanceMatchers) {
    const seedancePolicyPayload = seedanceTerminalPolicyPayloadFromError(error);
    if (seedancePolicyPayload) {
      return {
        error_type: 'SAFETY_REJECTED',
        category: 'content_refused',
        message: seedancePolicyPayload.message,
        retryable: false,
        metadata: seedancePolicyPayload,
        technicalError: rawMessage
      };
    }

    const seedanceGenerationPayload = seedanceTerminalGenerationFailurePayloadFromError(error);
    if (seedanceGenerationPayload) {
      const vendorCode = seedanceGenerationPayload.vendorErrorCode;
      const isInvalidParameter = vendorCode === 'InvalidParameter' ||
        seedanceGenerationPayload.error === 'seedance_reference_audio_too_long';
      return {
        error_type: isInvalidParameter ? 'PARAMETER_INVALID' : 'GPU_WORKER_FAILED',
        category: isInvalidParameter ? 'schema_validation' : 'transient_failure',
        message: seedanceFriendlyGenerationMessage(seedanceGenerationPayload),
        retryable: !isInvalidParameter,
        metadata: seedanceGenerationPayload,
        technicalError: rawMessage
      };
    }
  }

  // Fallback HappyHorse matcher only when no model hint was supplied and the
  // error explicitly names HappyHorse.
  if (!preferHappyHorse && !modelHint && !isClientSideCliPayload && /\bhappy\s*horse\b/i.test(rawMessage)) {
    const happyhorseClassified = classifyHappyHorseCliError(error, rawMessage);
    if (happyhorseClassified) return happyhorseClassified;
  }

  // Socket 4100: no online worker serving this model can pin MiniMax H3
  // keyframes yet. That is capacity, not a defect in the request: retryable.
  if (isMiniMaxH3KeyframesUnavailableError(error)) {
    const socketMessage = /keyframe/i.test(rawMessage) ? rawMessage : null;
    return {
      error_type: 'MODEL_UNAVAILABLE',
      category: 'model_unavailable',
      message: socketMessage || MINIMAX_H3_KEYFRAMES_UNAVAILABLE_MESSAGE,
      retryable: true,
      ...(!socketMessage && rawMessage ? { technicalError: rawMessage } : {})
    };
  }

  return classifySkillError(error);
}

/** { retryAfterSeconds } when the error is an HTTP 429 (SDK ApiError or fetchApiJson), else null. */
function rateLimitFromError(error) {
  if (!error || typeof error !== 'object') return null;
  const statuses = [error.status, error.statusCode, error.details?.status, error.response?.status, error.payload?.status];
  if (error.code !== 'RATE_LIMITED' && !statuses.some((status) => Number(status) === 429)) return null;
  const retryAfter = [error.retryAfter, error.details?.retryAfter, error.payload?.retryAfter]
    .map(Number)
    .find((value) => Number.isFinite(value) && value >= 0);
  return { retryAfterSeconds: retryAfter === undefined ? null : Math.ceil(retryAfter) };
}

const MINIMAX_H3_KEYFRAMES_UNAVAILABLE_CODE = '4100';
const MINIMAX_H3_KEYFRAMES_UNAVAILABLE_MESSAGE = 'No worker that can pin MiniMax H3 keyframes is online for this model right now. '
  + 'Try again shortly, or render without --keyframe.';

function isMiniMaxH3KeyframesUnavailableError(error) {
  if (!error || typeof error !== 'object') return false;
  return [error.code, error.errorCode, error.error_code, error.originalCode, error.payload?.errorCode, error.payload?.error_code]
    .some((code) => code !== undefined && code !== null && String(code) === MINIMAX_H3_KEYFRAMES_UNAVAILABLE_CODE);
}

function addCanonicalErrorFields(payload, error, context = {}) {
  const classified = classifyCliError(error, context);
  payload.error = classified.message;
  payload.errorType = classified.error_type;
  payload.errorCategory = classified.category;
  payload.retryable = classified.retryable;
  if (classified.metadata) payload.metadata = classified.metadata;
  if (classified.metadata?.consentInstructions && !payload.hint) payload.hint = classified.metadata.consentInstructions;
  if (classified.hint && !payload.hint) payload.hint = classified.hint;
  if (classified.technicalError && classified.technicalError !== classified.message) {
    payload.technicalError = classified.technicalError;
  }
  const subscriptionCode = subscriptionBillingCodeFromError(error);
  if (applySubscriptionBillingEnrichment(payload, subscriptionCode)) {
    // Subscription-billing code (4078-4081, 4087, 4089) — handled with subscription-specific
    // guidance; skip the generic "Buy Spark Packs" credits branch.
  } else if (applyPremiumSparkRequiredEnrichment(payload, error)) {
    // Structured 4063 Premium Spark requirement from partner/vendor models.
  } else if (classified.category === 'insufficient_credits') {
    payload.purchaseAction = true;
    payload.purchaseLabel = 'Buy Spark Packs';
    payload.purchaseUrl = SPARK_PACKS_PURCHASE_URL;
    payload.purchaseReason = SPARK_PACKS_PURCHASE_HINT;
    if (!payload.hint) payload.hint = SPARK_PACKS_PURCHASE_HINT;
  }
  return payload;
}

// Human-facing twin of addCanonicalErrorFields: print the classified, friendly
// message (with the raw message as a detail line when it differs) so human
// users get the same quality of error JSON consumers already receive.
// Only these two: the other subscription hints stay in the JSON payload, because
// their generic wording can contradict the socket's more specific message.
function fastCapacityHint(error) {
  const code = String(subscriptionBillingCodeFromError(unwrapGenericProjectError(error)) ?? '');
  return code === '4087' || code === '4089' ? subscriptionBillingFallback(code).hint : null;
}

function printHumanError(error, context = {}) {
  let classified = null;
  try { classified = classifyCliError(error, context); } catch { /* fall back to raw */ }
  const message = classified?.message || error?.message || String(error);
  console.error(`Error: ${message}`);
  if (classified?.technicalError && classified.technicalError !== message) {
    console.error(`Details: ${classified.technicalError}`);
  }
  const hint = error?.hint
    || classified?.metadata?.consentInstructions
    || classified?.hint
    || fastCapacityHint(error)
    || (classified?.category === 'insufficient_credits' ? SPARK_PACKS_PURCHASE_HINT : null);
  if (hint) console.error(`Hint: ${hint}`);
}

function fatalCliError(message, opts = {}) {
  let prompt = opts.prompt;
  if (prompt === undefined) {
    try {
      // If parsing already populated options, include prompt for better downstream reporting.
      prompt = options?.prompt ?? null;
    } catch (e) {
      prompt = null;
    }
  }
  const payload = buildCliErrorPayload({
    message,
    code: opts.code,
    details: opts.details,
    hint: opts.hint,
    prompt
  });

  if (JSON_ERROR_MODE) {
    console.log(JSON.stringify(payload));
    if (!CLI_WANTS_JSON) {
      // OpenClaw expects JSON, but humans still benefit from stderr.
      console.error(`Error: ${payload.error}`);
      if (payload.hint) console.error(`Hint: ${payload.hint}`);
    }
  } else {
    console.error(`Error: ${payload.error}`);
    if (payload.hint) console.error(`Hint: ${payload.hint}`);
  }
  process.exit(1);
}

// Friendly guidance shown when the Sogni API key is missing or rejected.
const INVALID_API_KEY_HINT =
  'Your Sogni API key was rejected. Run `sogni-agent login --replace` to sign in through the browser, ' +
  'or verify it — or generate a new one — at https://dashboard.sogni.ai/api-key. ' +
  "If you don't have a Sogni account yet, you can create one when you sign in.";

// Detect an invalid/rejected API key across the several shapes the SDK can
// surface it in. The SDK reports the REST 401 directly (ApiError with
// status/errorCode), but it can also cascade: a 401 triggers
// ApiKeyAuthManager.clear(), which tears down the socket and re-throws as an
// unhandled "WebSocket was closed before the connection was established"
// error whose only auth fingerprint is the stack frame.
function isInvalidApiKeyError(error) {
  if (!error) return false;
  const status = error.status ?? error.statusCode ?? error?.payload?.status;
  const apiCode = error?.payload?.errorCode ?? error?.errorCode;
  if (status === 401 || apiCode === 101) return true;
  const message = (cliErrorMessage(error) || '').toLowerCase();
  if (message.includes('invalid api key')) return true;
  const stack = (typeof error?.stack === 'string' ? error.stack : '').toLowerCase();
  if (stack.includes('apikeyauthmanager') || stack.includes('handleauthupdated')) return true;
  return false;
}

// Last line of defense. The SDK can reject from a detached promise or emit an
// unhandled 'error' event during connect, which escapes main()'s try/catch and
// crashes the process with a raw stack trace. These handlers turn any such
// fatal into the same clean `Error:`/`Hint:` (or JSON) output as every other
// CLI error path, and exit 1.
let __fatalReported = false;
function reportFatalError(error) {
  if (__fatalReported) {
    try { process.exit(1); } catch (_) { /* already exiting */ }
    return;
  }
  __fatalReported = true;
  if (getEnv('SOGNI_DEBUG') || getEnv('DEBUG')) {
    console.error(error?.stack || String(error));
  }
  enrichAppIdLimitError(error);
  if (isInvalidApiKeyError(error)) {
    fatalCliError('Invalid Sogni API key.', {
      code: 'INVALID_API_KEY',
      hint: INVALID_API_KEY_HINT
    });
    return;
  }
  fatalCliError(cliErrorMessage(error), {
    code: error?.code,
    details: error?.details,
    hint: error?.hint
  });
}
process.on('uncaughtException', reportFatalError);
process.on('unhandledRejection', reportFatalError);

const connectionTakeovers = new WeakMap();

/** The CLI's SDK client, signed in with the API key under one app ID. */
function createSkillSogniClient(creds, appId) {
  const takeover = new AbortController();
  const client = new SogniClientWrapper({
    appSource: SOGNI_APP_SOURCE,
    appId,
    attribution: clientAttribution(AGENT_ATTRIBUTION),
    network: renderNetwork,
    autoConnect: false,
    onConnectionTakeover: () => takeover.abort(),
    apiKey: creds.SOGNI_API_KEY,
    authType: 'apiKey'
  });
  connectionTakeovers.set(client, takeover.signal);
  client.on(ClientEvent.PROJECT_CREATED, project => runProjectIds.add(project.id));
  return client;
}

// A 4015 ends this socket's event stream. Keep completed downloads and other
// REST-only work independent of it, and stop only commands relying on the socket.
function watchForConnectionTakeover(client, projectId = options.projectLookup?.projectId) {
  const signal = connectionTakeovers.get(client);
  const report = () => {
    const projects = sdkClientOf(client)?.projects?.trackedProjects || [];
    const ids = new Set(projectId ? [projectId] : []);
    for (const project of projects) {
      if (!project.finished && runProjectIds.has(project.id)) ids.add(project.id);
    }
    const projectIds = [...ids];
    const waitCommands = projectIds.map(waitCommandFor);
    const usesFixedId = getEnv('SOGNI_APP_ID') || getEnv('SOGNI_APP_ID_PATH');
    const appIdHint = 'For parallel runs, let the CLI allocate its app IDs or give each process its own SOGNI_APP_ID.';
    fatalCliError('Another connection took over this Sogni app ID (4015).', {
      code: '4015',
      details: { projectIds, waitCommands },
      hint: waitCommands.length
        ? `${usesFixedId ? 'Clear the shared SOGNI_APP_ID or SOGNI_APP_ID_PATH before recovery. ' : ''}Recover the existing render with: ${waitCommands.join('; ')}`
        : appIdHint
    });
  };
  if (signal.aborted) report();
  signal.addEventListener('abort', report, { once: true });
  return () => signal.removeEventListener('abort', report);
}

async function connectSogniClient(client) {
  const stopWatching = watchForConnectionTakeover(client);
  try {
    await client.connect();
  } catch (error) {
    enrichAppIdLimitError(error);
    if (isInvalidApiKeyError(error) && !error.hint) {
      error.hint = INVALID_API_KEY_HINT;
      if (!error.code) error.code = 'INVALID_API_KEY';
    }
    throw error;
  } finally {
    stopWatching();
  }
}

function applyVideoPromptGuardrails() {
  if (!options.video || !options.prompt) return;
  if (options._literalPrompt) return;

  const plan = getVideoPromptGuardrailPlan({
    prompt: options.prompt,
    duration: options.duration,
    frames: options.frames,
    fps: options.fps,
    durationExplicit: cliSet.duration,
    referenceAudioIdentity: options.referenceAudioIdentity,
    voiceName: options._voicePersonaResolvedName || options.voicePersonaName || 'SPEAKER'
  });
  options.prompt = plan.prompt;
  options.duration = plan.duration;
  if (!options.quiet) {
    for (const warning of plan.warnings) {
      console.error(warning.message);
    }
  }
}

function applyCreativeBrainPreflight() {
  if (!options.video || !options.prompt) return;
  if (options.apiExpandPrompt === false) {
    options._literalPrompt = true;
    return;
  }

  const plan = planCliVideoBrain({
    video: options.video,
    prompt: options.prompt,
    model: options.model,
    workflow: options.videoWorkflow,
    width: options.width,
    height: options.height,
    duration: options.duration,
    frames: options.frames,
    targetResolution: options.targetResolution,
    refImage: options.refImage,
    refImageEnd: options.refImageEnd,
    refAudio: options.refAudio,
    refVideo: options.refVideo,
    cliSet: {
      model: cliSet.model,
      workflow: cliSet.workflow,
      width: cliSet.width,
      height: cliSet.height,
      targetResolution: cliSet.targetResolution,
      duration: cliSet.duration,
      frames: cliSet.frames
    }
  });

  if (plan.literalPrompt) {
    options._literalPrompt = true;
  }
  if (plan.prompt && plan.prompt !== options.prompt) {
    options.prompt = plan.prompt;
  }
  if (plan.model && !cliSet.model) {
    options.model = plan.model;
  }
  if (plan.workflow && !cliSet.workflow) {
    options.videoWorkflow = plan.workflow;
  }
  if (Number.isFinite(plan.duration) && !cliSet.duration && !cliSet.frames) {
    options.duration = plan.duration;
    durationFromPrompt = true;
  }
  if (
    plan.dimensionSource === 'exact' &&
    Number.isFinite(plan.width) &&
    Number.isFinite(plan.height) &&
    !cliSet.width &&
    !cliSet.height
  ) {
    options.width = plan.width;
    options.height = plan.height;
    widthFromPrompt = true;
    heightFromPrompt = true;
    exactPixelsFromPrompt = true;
  }
  // The planner reports a stated aspect even when --target-resolution keeps it
  // from sizing the canvas itself (dimensionSource stays unset then). The aspect
  // still decides orientation at that size; only exact prompt pixels override it.
  if (plan.dimensionSource !== 'exact' && plan.aspectRatio && !cliSet.width && !cliSet.height) {
    aspectRatioFromPrompt = plan.aspectRatio;
  }
  if (
    Number.isFinite(plan.targetResolution) &&
    !cliSet.targetResolution &&
    !cliSet.width &&
    !cliSet.height &&
    !widthFromPrompt &&
    !heightFromPrompt
  ) {
    options.targetResolution = plan.targetResolution;
    targetResolutionFromPrompt = true;
  }
  if (plan.storyboard) {
    options._seedanceStoryboardPlan = plan.storyboard;
  }
}

function normalizeSeedStrategy(value) {
  if (!value) return null;
  const normalized = value.toLowerCase();
  if (normalized === 'random') return 'random';
  if (normalized === 'prompt-hash' || normalized === 'prompt_hash') return 'prompt-hash';
  return null;
}

function normalizeApiToolMode(value) {
  const normalized = String(value || 'creative-agent').toLowerCase();
  if (normalized === 'creative-agent') return 'creative-agent';
  if (normalized === 'creative-tools') return 'creative-tools';
  if (normalized === 'true') return true;
  if (normalized === 'none' || normalized === 'false') return false;
  return null;
}

function normalizeApiWorkflowTemplate(value) {
  const normalized = String(value || '').toLowerCase().replace(/-/g, '_');
  if (normalized === 'storyboard_video' || normalized === 'storyboard_to_video' || normalized === 'gpt_image_2_seedance' || normalized === 'gpt_image_seedance') {
    return 'storyboard_video';
  }
  return null;
}

function appendApiPath(baseUrl, path) {
  const base = String(baseUrl || DEFAULT_API_BASE_URL).replace(/\/+$/, '');
  const suffix = path.startsWith('/') ? path : `/${path}`;
  return `${base}${suffix}`;
}

function getApiBaseUrl() {
  return options.apiBaseUrl || getEnv('SOGNI_API_BASE_URL') || getEnv('SOGNI_REST_ENDPOINT') || DEFAULT_API_BASE_URL;
}

function getApiAllowedHosts() {
  const configured = String(getEnv('SOGNI_API_ALLOWED_HOSTS') || '')
    .split(',')
    .map((host) => host.trim().toLowerCase())
    .filter(Boolean);
  return Array.from(new Set([...DEFAULT_SAFE_API_HOSTS, ...configured]));
}

function allowUnsafeApiBaseUrl() {
  return getEnv('SOGNI_ALLOW_UNSAFE_API_BASE_URL') === '1';
}

function isLoopbackApiUrl(parsed) {
  return LOOPBACK_API_HOSTS.includes(parsed.hostname.replace(/^\[|\]$/g, '').toLowerCase());
}

async function buildSafeApiUrl(path) {
  const url = appendApiPath(getApiBaseUrl(), path);
  const unsafeAllowed = allowUnsafeApiBaseUrl();

  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    const err = new Error('Invalid Sogni API base URL.');
    err.code = 'INVALID_API_BASE_URL';
    throw err;
  }

  const hasEmbeddedCredentials = Boolean(parsed['user' + 'name'] || parsed['pass' + 'word']);
  if (hasEmbeddedCredentials) {
    const err = new Error('Sogni API base URL must not contain credentials.');
    err.code = 'UNSAFE_API_BASE_URL';
    throw err;
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    const err = new Error(`Sogni API URL protocol ${parsed.protocol} is not allowed.`);
    err.code = 'UNSAFE_API_BASE_URL';
    throw err;
  }

  if (unsafeAllowed) return url;

  if (isLoopbackApiUrl(parsed)) {
    const err = new Error('Loopback Sogni API base URLs require SOGNI_ALLOW_UNSAFE_API_BASE_URL=1 for isolated local testing.');
    err.code = 'UNSAFE_API_BASE_URL';
    throw err;
  }

  try {
    await assertSafeUrl(url, {
      allowedProtocols: ['https:'],
      allowedHosts: getApiAllowedHosts()
    });
  } catch (err) {
    const wrapped = new Error(
      `${err.message}. Set SOGNI_API_ALLOWED_HOSTS for a trusted custom API host, or SOGNI_ALLOW_UNSAFE_API_BASE_URL=1 for isolated local testing.`
    );
    wrapped.code = 'UNSAFE_API_BASE_URL';
    wrapped.cause = err;
    throw wrapped;
  }

  return url;
}

function generateRandomSeed() {
  return randomBytes(4).readUInt32BE(0);
}

// ---------------------------------------------------------------------------
// Dynamic prompt variations — {option1|option2|option3} syntax
// For count > 1, cycles through options sequentially per image.
// ---------------------------------------------------------------------------
const VARIATION_PATTERN = /\{([^}]+)\}/g;

function hasPromptVariations(prompt) {
  return /\{[^}]+\}/.test(prompt);
}

function expandPromptVariation(prompt, index) {
  return prompt.replace(VARIATION_PATTERN, (_match, group) => {
    const options = group.split('|').map(s => s.trim());
    return options[index % options.length];
  });
}

function computePromptHashSeed(opts) {
  const payload = {
    prompt: opts.prompt || '',
    model: opts.model || '',
    workflow: opts.video ? opts.videoWorkflow : opts.speech ? 'speech' : opts.imageTo3d ? 'model' : opts.music ? 'music' : 'image',
    ...(opts.speech ? {
      speechMode: opts.speechMode || '', speechVoice: opts.speechVoice || '',
      voiceDescription: opts.voiceDescription || '', voiceReference: opts.voiceReference || '',
      voiceTranscript: opts.voiceTranscript || '', speechCreativity: opts.speechCreativity ?? null
    } : {}),
    width: opts.width,
    height: opts.height,
    azimuth: opts.azimuth || '',
    elevation: opts.elevation || '',
    distance: opts.distance || '',
    angleDescription: opts.angleDescription || '',
    outputFormat: opts.outputFormat || '',
    sampler: opts.sampler || '',
    scheduler: opts.scheduler || '',
    musicLyrics: opts.musicLyrics || '',
    musicLanguage: opts.musicLanguage || '',
    musicBpm: opts.musicBpm ?? null,
    musicKeyscale: opts.musicKeyscale || '',
    musicTimesig: opts.musicTimesig || '',
    musicComposerMode: opts.musicComposerMode ?? null,
    musicPromptStrength: opts.musicPromptStrength ?? null,
    musicCreativity: opts.musicCreativity ?? null,
    musicShift: opts.musicShift ?? null,
    targetResolution: opts.targetResolution ?? null,
    loras: opts.loras || [],
    loraStrengths: opts.loraStrengths || [],
    refImage: opts.refImage || '',
    refImageEnd: opts.refImageEnd || '',
    // Only when present, so seeds of requests without keyframes never change.
    ...(opts.keyframes?.length ? { keyframes: opts.keyframes.map(({ image, seconds }) => [image, seconds]) } : {}),
    refAudio: opts.refAudio || '',
    audioStart: opts.audioStart ?? null,
    audioDuration: opts.audioDuration ?? null,
    referenceAudioIdentity: opts.referenceAudioIdentity || '',
    refVideo: opts.refVideo || '',
    videoStart: opts.videoStart ?? null,
    contextImages: opts.contextImages || [],
    autoResizeVideoAssets: opts.autoResizeVideoAssets,
    tokenType: opts.tokenType || '',
    steps: opts.steps ?? null,
    guidance: opts.guidance ?? null
  };
  const hash = createHash('sha256').update(JSON.stringify(payload)).digest();
  return hash.readUInt32BE(0);
}

function parseCsv(value) {
  if (!value) return [];
  return value.split(',').map((entry) => entry.trim()).filter(Boolean);
}

function parseNumberValue(raw, flagName) {
  const num = Number(raw);
  if (!Number.isFinite(num)) {
    fatalCliError(`${flagName} must be a number.`, {
      code: 'INVALID_ARGUMENT',
      details: { flag: flagName, value: raw }
    });
  }
  return num;
}

function parseNonNegativeNumberValue(raw, flagName) {
  const num = parseNumberValue(raw, flagName);
  if (num < 0) {
    fatalCliError(`${flagName} must be >= 0.`, {
      code: 'INVALID_ARGUMENT',
      details: { flag: flagName, value: raw, min: 0 }
    });
  }
  return num;
}

function parseNumberList(raw, flagName) {
  const entries = parseCsv(raw);
  return entries.map((entry) => parseNumberValue(entry, flagName));
}

function parseBoundedNumberValue(raw, flagName, limits) {
  const num = parseNumberValue(raw, flagName);
  if (num < limits.min || num > limits.max) {
    fatalCliError(`${flagName} must be between ${limits.min} and ${limits.max}.`, {
      code: 'INVALID_ARGUMENT',
      details: { flag: flagName, value: raw, min: limits.min, max: limits.max }
    });
  }
  return num;
}

function requireFlagValue(argv, index, flagName) {
  const value = argv[index + 1];
  if (value === undefined) {
    fatalCliError(`${flagName} requires a value.`, {
      code: 'INVALID_ARGUMENT',
      details: { flag: flagName }
    });
  }
  return value;
}

function parseIntegerValue(raw, flagName) {
  const num = Number(raw);
  if (!Number.isInteger(num)) {
    fatalCliError(`${flagName} must be an integer.`, {
      code: 'INVALID_ARGUMENT',
      details: { flag: flagName, value: raw }
    });
  }
  return num;
}

// --target-resolution: a short side in pixels ("1080p" means 1080). "2K" names
// the MiniMax H3 FastH3 Two-Stage 2K delivered class, 1440 in the Intelligence
// Client's size table, and is refused for every other model once it resolves.
function parseTargetResolutionValue(raw, flagName) {
  const normalized = String(raw ?? '').trim().toLowerCase();
  if (normalized === '2k') return { value: 1440, spelled2K: true };
  return { value: parsePositiveIntegerValue(normalized.replace(/p$/, ''), flagName), spelled2K: false };
}

function parsePositiveIntegerValue(raw, flagName, min = 1, max = Infinity) {
  const num = parseIntegerValue(raw, flagName);
  if (num < min) {
    fatalCliError(`${flagName} must be >= ${min}.`, {
      code: 'INVALID_ARGUMENT',
      details: { flag: flagName, value: raw, min }
    });
  }
  if (num > max) {
    fatalCliError(`${flagName} must be <= ${max}.`, {
      code: 'INVALID_ARGUMENT',
      details: { flag: flagName, value: raw, max }
    });
  }
  return num;
}

// Sanity ceiling for image dimensions — well above any model's real maximum,
// just large enough to catch obvious typos (e.g. a stray extra zero) before
// they waste a round-trip or blow up local memory.
const MAX_IMAGE_DIMENSION = 8192;
const RTX_VSR_MODEL_ID = 'rtx_vsr_pro';
const RTX_VSR_MIN_DIMENSION = 512;
const RTX_VSR_MAX_DIMENSION = 15360;
const RTX_VSR_DIMENSION_STEP = 8;
const RTX_VSR_JPG_THRESHOLD_EDGE = 7680;

function alignRtxVsrDimension(value) {
  return Math.floor(value / RTX_VSR_DIMENSION_STEP) * RTX_VSR_DIMENSION_STEP;
}

function resolveRtxVsrDimensions(sourceWidth, sourceHeight, { scale = 2, targetLongestEdge = null } = {}) {
  if (!Number.isFinite(sourceWidth) || sourceWidth <= 0 || !Number.isFinite(sourceHeight) || sourceHeight <= 0) {
    fatalCliError('Could not determine the source image dimensions for RTX VSR upscaling.', {
      code: 'INVALID_UPSCALE_SOURCE'
    });
  }

  const sourceLongestEdge = Math.max(sourceWidth, sourceHeight);
  if (sourceLongestEdge >= RTX_VSR_MAX_DIMENSION) {
    fatalCliError(`RTX VSR cannot enlarge an image whose longest edge is already ${RTX_VSR_MAX_DIMENSION}px or larger.`, {
      code: 'INVALID_UPSCALE_SIZE',
      details: { sourceWidth, sourceHeight, maxDimension: RTX_VSR_MAX_DIMENSION }
    });
  }

  const requestedLongestEdge = targetLongestEdge ?? sourceLongestEdge * scale;
  if (requestedLongestEdge <= sourceLongestEdge) {
    fatalCliError('RTX VSR output must be larger than the source image.', {
      code: 'INVALID_UPSCALE_SIZE',
      details: { sourceWidth, sourceHeight, requestedLongestEdge }
    });
  }
  const factor = Math.min(requestedLongestEdge / sourceLongestEdge, RTX_VSR_MAX_DIMENSION / sourceLongestEdge);
  const width = alignRtxVsrDimension(sourceWidth * factor);
  const height = alignRtxVsrDimension(sourceHeight * factor);
  if (width < RTX_VSR_MIN_DIMENSION || height < RTX_VSR_MIN_DIMENSION) {
    const sourceShortestEdge = Math.min(sourceWidth, sourceHeight);
    const minimumLongestEdge = Math.ceil(
      (sourceLongestEdge * RTX_VSR_MIN_DIMENSION / sourceShortestEdge) / RTX_VSR_DIMENSION_STEP
    ) * RTX_VSR_DIMENSION_STEP;
    const message = minimumLongestEdge <= RTX_VSR_MAX_DIMENSION
      ? `The requested RTX VSR output would be ${width}×${height}px. To preserve aspect ratio, choose --target-longest-edge ${minimumLongestEdge} or larger so every output edge is at least ${RTX_VSR_MIN_DIMENSION}px.`
      : `The ${sourceWidth}×${sourceHeight}px source aspect ratio cannot fit RTX VSR's supported ${RTX_VSR_MIN_DIMENSION}–${RTX_VSR_MAX_DIMENSION}px output bounds without stretching.`;
    fatalCliError(message, {
      code: 'INVALID_UPSCALE_SIZE',
      details: {
        sourceWidth,
        sourceHeight,
        requestedLongestEdge,
        minimumLongestEdge,
        minDimension: RTX_VSR_MIN_DIMENSION,
        maxDimension: RTX_VSR_MAX_DIMENSION
      }
    });
  }
  return {
    width,
    height
  };
}

// Promptless FlashVSR and RelayVSR video upscaling (--upscale-video). The server probes the
// uploaded source and stays authoritative; these public geometry, frame-rate
// and file-size limits let the CLI explain an unsupported clip before any
// upload. There is deliberately no frame-count or duration limit here: the
// server's admission check alone sets the maximum clip length and refuses a
// source that is too long (see annotateVideoUpscaleError).
const FLASHVSR_MODEL_ID = 'flashvsr_v1.1_tiny_long_bf16';
const RELAYVSR_X2_MODEL_ID = 'relayvsr_x2_lightx2v_int8_convrot';
const RELAYVSR_X4_MODEL_ID = 'relayvsr_x4_int8_convrot';
const VIDEO_UPSCALE_MODELS = ['flashvsr', 'relayvsr'];
const VIDEO_UPSCALE_RESOLUTIONS = [1080, 1440];
const RELAYVSR_RESOLUTIONS = [1080, 1440, 2160];
// Portrait mirrors these. X2's 1088 short edge admits 1920x1088 renders
// (two-stage 1080p MiniMax H3, LTX 2.5 1080p).
const RELAYVSR_X2_SOURCE = { scale: 2, maxShortEdge: 1088, maxLongEdge: 1920 };
const RELAYVSR_X4_SOURCE = { scale: 4, maxShortEdge: 768, maxLongEdge: 1344 };
const RELAYVSR_MAX_OUTPUT_LONG_EDGE = 3840;
const VIDEO_UPSCALE_DEFAULT_RESOLUTION = 1440;
const VIDEO_UPSCALE_MAX_SOURCE_SHORT_EDGE = 768;
// Source area counted in 64-pixel blocks: about 1344x768, or 768x1344 in portrait.
const VIDEO_UPSCALE_MAX_SOURCE_BLOCK_PIXELS = 1344 * 768;
const VIDEO_UPSCALE_MIN_FPS = 1;
const VIDEO_UPSCALE_MAX_FPS = 60;
const VIDEO_UPSCALE_MAX_BYTES = 100 * 1024 * 1024;
const VIDEO_UPSCALE_MAX_OUTPUT_LONG_EDGE = 2560;
const VIDEO_UPSCALE_MAX_OUTPUT_PIXELS = 2560 * 1440;
const FLASHVSR_UNAVAILABLE_MESSAGE = 'FlashVSR video upscaling is not available yet. Please try again later.';
const RELAYVSR_UNAVAILABLE_MESSAGE = 'RelayVSR video upscaling is not available right now. Please try again later.';

function parseVideoUpscaleResolutionValue(raw, flag, relayVsr = false) {
  const value = Number(String(raw ?? '').trim().toLowerCase().replace(/p$/, ''));
  const allowed = relayVsr ? RELAYVSR_RESOLUTIONS : VIDEO_UPSCALE_RESOLUTIONS;
  if (!allowed.includes(value)) {
    fatalCliError(`${flag} must be ${relayVsr ? '1080, 1440, or 2160' : '1080 or 1440'}.`, {
      code: 'INVALID_ARGUMENT',
      details: { flag, value: raw, allowed }
    });
  }
  return value;
}

function parseVideoUpscaleModelValue(raw, flag) {
  const value = String(raw ?? '').trim().toLowerCase();
  if (!VIDEO_UPSCALE_MODELS.includes(value)) {
    fatalCliError(`${flag} must be flashvsr or relayvsr.`, {
      code: 'INVALID_ARGUMENT',
      details: { flag, value: raw, allowed: VIDEO_UPSCALE_MODELS }
    });
  }
  return value;
}

function videoUpscaleOutputFor(sourceWidth, sourceHeight, resolution) {
  const ratio = resolution / Math.min(sourceWidth, sourceHeight);
  if (ratio > 2) {
    return {
      problem: `${resolution}p needs a source at least ${resolution / 2}px on its short edge; this video is ${sourceWidth}×${sourceHeight}.`
    };
  }
  if (ratio <= 1) {
    return { problem: `This ${sourceWidth}×${sourceHeight} video is already ${resolution}p or larger.` };
  }
  const width = Math.round((sourceWidth * ratio) / 2) * 2;
  const height = Math.round((sourceHeight * ratio) / 2) * 2;
  if (Math.max(width, height) > VIDEO_UPSCALE_MAX_OUTPUT_LONG_EDGE || width * height > VIDEO_UPSCALE_MAX_OUTPUT_PIXELS) {
    return {
      problem: `At ${resolution}p this ${sourceWidth}×${sourceHeight} video would be ${width}×${height}, larger than the 2560×1440 upscale output limit.`
    };
  }
  return { resolution, width, height };
}

// Output geometry matches the server's derivation: the short edge becomes the
// target and both edges round to even pixels. Without an explicit resolution,
// 1440p is used when the source allows it and 1080p otherwise.
function resolveVideoUpscaleOutput(sourceWidth, sourceHeight, requestedResolution = null) {
  if (Math.min(sourceWidth, sourceHeight) > VIDEO_UPSCALE_MAX_SOURCE_SHORT_EDGE) {
    fatalCliError(
      `This video is ${sourceWidth}×${sourceHeight}; video upscaling accepts sources up to ${VIDEO_UPSCALE_MAX_SOURCE_SHORT_EDGE}px on the short edge.`,
      { code: 'INVALID_UPSCALE_SOURCE', details: { sourceWidth, sourceHeight } }
    );
  }
  if (Math.ceil(sourceWidth / 64) * 64 * Math.ceil(sourceHeight / 64) * 64 > VIDEO_UPSCALE_MAX_SOURCE_BLOCK_PIXELS) {
    fatalCliError(
      `This video is ${sourceWidth}×${sourceHeight}; video upscaling accepts sources up to about 1344×768 pixels, or 768×1344 in portrait.`,
      { code: 'INVALID_UPSCALE_SOURCE', details: { sourceWidth, sourceHeight } }
    );
  }
  const candidates = requestedResolution ? [requestedResolution] : [VIDEO_UPSCALE_DEFAULT_RESOLUTION, 1080];
  let lastProblem = '';
  for (const resolution of candidates) {
    const output = videoUpscaleOutputFor(sourceWidth, sourceHeight, resolution);
    if (!output.problem) return output;
    lastProblem = output.problem;
  }
  fatalCliError(lastProblem, {
    code: 'INVALID_UPSCALE_SIZE',
    details: { sourceWidth, sourceHeight, requestedResolution },
    ...(requestedResolution === 1440 ? { hint: 'Use --upscale-resolution 1080 for this source.' } : {})
  });
}

function relayVsrOutputFor(sourceWidth, sourceHeight, resolution) {
  const shortEdge = Math.min(sourceWidth, sourceHeight);
  const longEdge = Math.max(sourceWidth, sourceHeight);
  const ratio = resolution / shortEdge;
  if (ratio <= 1) {
    return { problem: `This ${sourceWidth}×${sourceHeight} video is already ${resolution}p or larger.` };
  }
  if (ratio > RELAYVSR_X4_SOURCE.scale) {
    return {
      problem: `${resolution}p needs a source at least ${Math.ceil(resolution / RELAYVSR_X4_SOURCE.scale)}px on its short edge; this video is ${sourceWidth}×${sourceHeight}.`
    };
  }
  const useX2 = ratio <= RELAYVSR_X2_SOURCE.scale;
  if (!useX2 && (shortEdge > RELAYVSR_X4_SOURCE.maxShortEdge || longEdge > RELAYVSR_X4_SOURCE.maxLongEdge)) {
    return {
      problem: `${resolution}p is more than twice the size of this ${sourceWidth}×${sourceHeight} video; RelayVSR goes past twice the size only for sources up to ${RELAYVSR_X4_SOURCE.maxLongEdge}×${RELAYVSR_X4_SOURCE.maxShortEdge} pixels, or ${RELAYVSR_X4_SOURCE.maxShortEdge}×${RELAYVSR_X4_SOURCE.maxLongEdge} in portrait.`
    };
  }
  const width = Math.round((sourceWidth * ratio) / 2) * 2;
  const height = Math.round((sourceHeight * ratio) / 2) * 2;
  if (Math.max(width, height) > RELAYVSR_MAX_OUTPUT_LONG_EDGE) {
    return {
      problem: `At ${resolution}p this ${sourceWidth}×${sourceHeight} video would be ${width}×${height}, past the ${RELAYVSR_MAX_OUTPUT_LONG_EDGE}px long-edge upscale output limit.`
    };
  }
  return { modelId: useX2 ? RELAYVSR_X2_MODEL_ID : RELAYVSR_X4_MODEL_ID, resolution, width, height };
}

// X2 when the target is at most twice the source's short edge, otherwise X4.
// Without an explicit resolution, 1440p is used when the source allows it and 1080p otherwise.
function resolveRelayVsrOutput(sourceWidth, sourceHeight, requestedResolution = null) {
  if (
    Math.min(sourceWidth, sourceHeight) > RELAYVSR_X2_SOURCE.maxShortEdge
    || Math.max(sourceWidth, sourceHeight) > RELAYVSR_X2_SOURCE.maxLongEdge
  ) {
    fatalCliError(
      `This video is ${sourceWidth}×${sourceHeight}; RelayVSR accepts sources up to ${RELAYVSR_X2_SOURCE.maxLongEdge}×${RELAYVSR_X2_SOURCE.maxShortEdge} pixels, or ${RELAYVSR_X2_SOURCE.maxShortEdge}×${RELAYVSR_X2_SOURCE.maxLongEdge} in portrait.`,
      { code: 'INVALID_UPSCALE_SOURCE', details: { sourceWidth, sourceHeight } }
    );
  }
  const candidates = requestedResolution ? [requestedResolution] : [VIDEO_UPSCALE_DEFAULT_RESOLUTION, 1080];
  let lastProblem = '';
  for (const resolution of candidates) {
    const output = relayVsrOutputFor(sourceWidth, sourceHeight, resolution);
    if (!output.problem) return output;
    lastProblem = output.problem;
  }
  fatalCliError(lastProblem, {
    code: 'INVALID_UPSCALE_SIZE',
    details: { sourceWidth, sourceHeight, requestedResolution }
  });
}

// Read the exact source geometry, frame count, and frame rate with ffprobe so
// the request matches what the server verifies after upload.
async function probeVideoUpscaleSource(buffer, sourceLabel) {
  if (buffer.length > VIDEO_UPSCALE_MAX_BYTES) {
    fatalCliError('Video upscaling accepts source files up to 100 MB.', {
      code: 'INVALID_UPSCALE_SOURCE',
      details: { sizeBytes: buffer.length, maxBytes: VIDEO_UPSCALE_MAX_BYTES }
    });
  }
  const ffprobePath = sanitizePath(getEnv('FFPROBE_PATH') || 'ffprobe', 'FFPROBE_PATH');
  const tempDir = createTrackedTempDir('sogni-video-upscale-probe-');
  const inputPath = mediaTempInputPath(tempDir, sourceLabel, '.mp4');
  let result;
  try {
    writeFileSync(inputPath, buffer);
    ({ result } = await probeMediaFile(inputPath, {
      label: sourceLabel,
      args: ['-select_streams', 'v:0', '-count_frames'],
      entries: ['stream=width,height,nb_read_frames,avg_frame_rate,r_frame_rate,sample_aspect_ratio,color_transfer:stream_side_data=rotation'],
    }));
  } finally {
    try { if (existsSync(inputPath)) unlinkSync(inputPath); } catch {}
    try { rmdirSync(tempDir); } catch {}
  }
  // A signal means ffprobe started and then crashed on this file; that is
  // reported with the unreadable-source error below, not as a missing ffprobe.
  if (result?.error && result.status === null && !result.error.signal) {
    const err = new Error(`ffprobe is required for --upscale-video, but "${ffprobePath}" could not be started (${result.error.code}).`);
    err.code = 'MISSING_FFPROBE';
    err.hint = 'Install ffmpeg/ffprobe (e.g. `brew install ffmpeg` / `apt install ffmpeg`) or set FFPROBE_PATH to a working ffprobe binary. If ffprobe runs in your shell, set FFPROBE_PATH to the full path from `command -v ffprobe`.';
    err.details = { ffprobePath, reason: result.error.code };
    throw err;
  }
  let stream = null;
  try {
    stream = JSON.parse(result?.stdout || '{}')?.streams?.[0] ?? null;
  } catch {
    stream = null;
  }
  const width = Number(stream?.width);
  const height = Number(stream?.height);
  const frames = Number(stream?.nb_read_frames);
  const fps = parseFrameRate(stream?.avg_frame_rate);
  if (result?.status !== 0 || ![width, height, frames].every((value) => Number.isSafeInteger(value) && value > 0) || !fps) {
    // -count_frames decodes every frame, so a damaged file can print an error
    // per frame; keep the tail, where ffprobe names the file-level failure.
    // ffprobe names the temporary copy, so show the user's source instead.
    const ffprobeError = [
      String(result?.stderr || '').split(inputPath).join(sourceLabel).trim().slice(-500),
      result?.error?.signal ? `ffprobe was stopped by ${result.error.signal}.` : '',
    ].filter(Boolean).join('\n');
    fatalCliError('The source video dimensions, frame count, or frame rate could not be read. Use an MP4 or MOV file of 100 MB or less.', {
      code: 'INVALID_UPSCALE_SOURCE',
      details: { source: sourceLabel, ...(ffprobeError ? { ffprobeError } : {}) },
      ...(ffprobeError ? { hint: `ffprobe reported: ${ffprobeError.split('\n').at(-1).trim()}` } : {})
    });
  }
  if (fps < VIDEO_UPSCALE_MIN_FPS || fps > VIDEO_UPSCALE_MAX_FPS) {
    fatalCliError(`This video runs at ${Number(fps.toFixed(3))} fps; video upscaling accepts ${VIDEO_UPSCALE_MIN_FPS}-${VIDEO_UPSCALE_MAX_FPS} fps.`, {
      code: 'INVALID_UPSCALE_SOURCE',
      details: { fps }
    });
  }
  // The server owns the maximum clip length; submit the exact source count.
  const rotated = Array.isArray(stream?.side_data_list)
    && stream.side_data_list.some((item) => Number(item?.rotation || 0) % 360 !== 0);
  if (!['1:1', 'N/A', undefined].includes(stream?.sample_aspect_ratio) || rotated) {
    fatalCliError('Export the video with square pixels and its rotation applied before upscaling.', {
      code: 'INVALID_UPSCALE_SOURCE'
    });
  }
  if (['smpte2084', 'arib-std-b67'].includes(stream?.color_transfer ?? '')) {
    fatalCliError('Convert HDR video to SDR before upscaling.', { code: 'INVALID_UPSCALE_SOURCE' });
  }
  return { width, height, frames, fps, sizeBytes: buffer.length };
}

// RelayVSR only (--upscale-model relayvsr): read the source geometry, frame
// count, and frame rate with ffprobe so the request matches what the server
// verifies after upload. The server conforms a RelayVSR clip that is off its
// average cadence, rotated, or not square-pixel, so its timing is the server's
// to settle: `conform` marks those, and the size is the upright picture the
// server judges. FlashVSR and --segment-video keep probeVideoUpscaleSource.
async function probeConformedVideoUpscaleSource(buffer, sourceLabel) {
  if (buffer.length > VIDEO_UPSCALE_MAX_BYTES) {
    fatalCliError('Video upscaling accepts source files up to 100 MB.', {
      code: 'INVALID_UPSCALE_SOURCE',
      details: { sizeBytes: buffer.length, maxBytes: VIDEO_UPSCALE_MAX_BYTES }
    });
  }
  const ffprobePath = sanitizePath(getEnv('FFPROBE_PATH') || 'ffprobe', 'FFPROBE_PATH');
  const tempDir = createTrackedTempDir('sogni-video-upscale-probe-');
  const inputPath = mediaTempInputPath(tempDir, sourceLabel, '.mp4');
  let result;
  try {
    writeFileSync(inputPath, buffer);
    ({ result } = await probeMediaFile(inputPath, {
      label: sourceLabel,
      args: ['-select_streams', 'v:0', '-count_frames', '-show_frames'],
      entries: ['stream=width,height,nb_read_frames,avg_frame_rate,r_frame_rate,sample_aspect_ratio,color_transfer:stream_side_data=rotation:frame=best_effort_timestamp_time'],
    }));
  } finally {
    try { if (existsSync(inputPath)) unlinkSync(inputPath); } catch {}
    try { rmdirSync(tempDir); } catch {}
  }
  // A signal means ffprobe started and then crashed on this file; that is
  // reported with the unreadable-source error below, not as a missing ffprobe.
  if (result?.error && result.status === null && !result.error.signal) {
    const err = new Error(`ffprobe is required for --upscale-video, but "${ffprobePath}" could not be started (${result.error.code}).`);
    err.code = 'MISSING_FFPROBE';
    err.hint = 'Install ffmpeg/ffprobe (e.g. `brew install ffmpeg` / `apt install ffmpeg`) or set FFPROBE_PATH to a working ffprobe binary. If ffprobe runs in your shell, set FFPROBE_PATH to the full path from `command -v ffprobe`.';
    err.details = { ffprobePath, reason: result.error.code };
    throw err;
  }
  let probe = null;
  try {
    probe = JSON.parse(result?.stdout || '{}');
  } catch {
    probe = null;
  }
  const stream = probe?.streams?.[0] ?? null;
  const codedWidth = Number(stream?.width);
  const codedHeight = Number(stream?.height);
  const frames = Number(stream?.nb_read_frames);
  const average = parseFrameRate(stream?.avg_frame_rate);
  if (result?.status !== 0 || ![codedWidth, codedHeight, frames].every((value) => Number.isSafeInteger(value) && value > 0) || !average) {
    // -count_frames decodes every frame, so a damaged file can print an error
    // per frame; keep the tail, where ffprobe names the file-level failure.
    // ffprobe names the temporary copy, so show the user's source instead.
    const ffprobeError = [
      String(result?.stderr || '').split(inputPath).join(sourceLabel).trim().slice(-500),
      result?.error?.signal ? `ffprobe was stopped by ${result.error.signal}.` : '',
    ].filter(Boolean).join('\n');
    fatalCliError('The source video dimensions, frame count, or frame rate could not be read. Use an MP4 or MOV file of 100 MB or less.', {
      code: 'INVALID_UPSCALE_SOURCE',
      details: { source: sourceLabel, ...(ffprobeError ? { ffprobeError } : {}) },
      ...(ffprobeError ? { hint: `ffprobe reported: ${ffprobeError.split('\n').at(-1).trim()}` } : {})
    });
  }
  const times = (probe?.frames ?? [])
    .map((frame) => Number(frame?.best_effort_timestamp_time))
    .sort((a, b) => a - b);
  const onCadence = times.every((time, index) => Math.abs(time - times[0] - index / average) <= 0.001);
  if (onCadence && (average < VIDEO_UPSCALE_MIN_FPS || average > VIDEO_UPSCALE_MAX_FPS)) {
    fatalCliError(`This video runs at ${Number(average.toFixed(3))} fps; video upscaling accepts ${VIDEO_UPSCALE_MIN_FPS}-${VIDEO_UPSCALE_MAX_FPS} fps.`, {
      code: 'INVALID_UPSCALE_SOURCE',
      details: { fps: average }
    });
  }
  if (['smpte2084', 'arib-std-b67'].includes(stream?.color_transfer ?? '')) {
    fatalCliError('Convert HDR video to SDR before upscaling.', { code: 'INVALID_UPSCALE_SOURCE' });
  }
  const aspect = stream?.sample_aspect_ratio;
  const square = ['1:1', 'N/A', '0:1', undefined].includes(aspect);
  const [aspectWidth, aspectHeight] = square ? [1, 1] : aspect.split(':').map(Number);
  const uprightWidth = square ? codedWidth : Math.round(codedWidth * aspectWidth / aspectHeight / 2) * 2;
  const rotation = Number(stream?.side_data_list?.find((item) => 'rotation' in item)?.rotation ?? 0);
  const turned = rotation % 180 !== 0;
  const conform = !onCadence || rotation % 360 !== 0 || !square;
  // The server owns the maximum clip length; submit the exact source count.
  return {
    width: turned ? codedHeight : uprightWidth,
    height: turned ? uprightWidth : codedHeight,
    frames,
    fps: Math.min(Math.max(average, VIDEO_UPSCALE_MIN_FPS), VIDEO_UPSCALE_MAX_FPS),
    sizeBytes: buffer.length,
    ...(conform ? { conform } : {}),
  };
}

// The server's own refusal of a source longer than it accepts. Only the server
// knows the current maximum, so the CLI relays its sentence rather than
// restating a limit.
const VIDEO_UPSCALE_TOO_LONG_PATTERN = /This video is too long to upscale\b.*$/s;

function annotateVideoUpscaleError(error) {
  const message = String(error?.message || error?.originalError?.message || '');
  if (error && typeof error === 'object' && message.includes(FLASHVSR_UNAVAILABLE_MESSAGE)) {
    if (!error.code || error.code === 'PROJECT_ERROR') error.code = 'MODEL_UNAVAILABLE';
    error.hint = 'FlashVSR upscaling workers are not online yet, so nothing was charged. Try again later.';
  }
  if (error && typeof error === 'object' && message.includes(RELAYVSR_UNAVAILABLE_MESSAGE)) {
    if (!error.code || error.code === 'PROJECT_ERROR') error.code = 'MODEL_UNAVAILABLE';
    error.hint = 'No RelayVSR worker is online right now, so nothing was charged. Try again later.';
  }
  const tooLong = [error?.message, error?.originalError?.message]
    .map((text) => String(text || '').match(VIDEO_UPSCALE_TOO_LONG_PATTERN)?.[0].trim())
    .find(Boolean);
  if (error && typeof error === 'object' && tooLong) {
    error.message = tooLong;
    if (!error.code || error.code === 'PROJECT_ERROR') error.code = 'INVALID_UPSCALE_SOURCE';
    error.hint = 'Trim the video, or split it into shorter clips and upscale each one.';
  }
  return error;
}

// Safety cap for -n/--count: every output is a paid generation, so a typo like
// `-n 1000` (meant `-n 10`) must not launch a thousand-render batch. Raise
// deliberately with SOGNI_MAX_COUNT when a bigger batch is really wanted.
const DEFAULT_MAX_COUNT = 16;
const MAX_COUNT = (() => {
  const raw = Number.parseInt(getEnv('SOGNI_MAX_COUNT') || '', 10);
  return Number.isFinite(raw) && raw > 0 ? raw : DEFAULT_MAX_COUNT;
})();

function parseSeedValue(raw, flagName) {
  const num = parseIntegerValue(raw, flagName);
  if (num < -1 || num > 0xFFFFFFFF) {
    fatalCliError(`${flagName} must be between 0 and 4294967295.`, {
      code: 'INVALID_ARGUMENT',
      details: { flag: flagName, value: raw }
    });
  }
  return num;
}

function formatTokenValue(value) {
  if (!Number.isFinite(value)) return 'unknown';
  return value.toFixed(2);
}

function parseCostEstimate(estimate, tokenType) {
  if (!estimate) return null;
  const raw = tokenType === 'sogni'
    ? estimate.sogni ?? estimate.token
    : estimate.spark ?? estimate.token;
  const value = Number.parseFloat(raw);
  return Number.isFinite(value) ? value : null;
}

function buildBalanceError(message, details) {
  const err = new Error(message);
  err.code = 'INSUFFICIENT_BALANCE';
  err.details = details || null;
  err.hint = SPARK_PACKS_PURCHASE_HINT;
  return err;
}

function isStructuredInsufficientBalanceError(error) {
  return Boolean(error && typeof error === 'object' && error.code === 'INSUFFICIENT_BALANCE');
}

/**
 * Build an Error from an SDK project result that signals failure via
 * `{ error, message, code, details, hint }` fields instead of throwing.
 * Preserving `code` is critical — without it, downstream classification
 * (auto-fallback retry via `isStructuredInsufficientBalanceError`, and
 * the `insufficient_credits` payload enrichment in `buildCliErrorPayload`
 * / `addCanonicalErrorFields`) cannot tell that the failure is e.g.
 * `INSUFFICIENT_BALANCE`, so the "Buy Spark Packs" CTA silently no-ops.
 */
function buildProjectResultError(projectResult, fallback = 'Project failed') {
  const nested = projectResult?.error;
  const failure = nested && typeof nested === 'object' ? nested : projectResult;
  const message = [typeof nested === 'object' ? nested?.message : nested, failure?.error, failure?.message, projectResult?.message, projectResult]
    .find((value) => typeof value === 'string' && value.trim()) || fallback;
  const err = new Error(message);
  // SDK create responses and error events must keep the same typed failure.
  // In particular, an object-valued error must never become "[object Object]".
  // consentRequired is the agreement a 4103 refusal names, which --json reports.
  for (const key of ['code', 'originalCode', 'errorCode', 'error_code', 'details', 'hint', 'originalError', 'isNSFW', 'consentRequired', 'vendorErrorCode', 'vendorFailureCategory', 'vendorError', 'output']) {
    const value = failure?.[key] ?? projectResult?.[key];
    if (value !== undefined) err[key] = value;
  }
  if (classifyCliError(err).category === 'insufficient_credits' && !err.hint) {
    err.hint = SPARK_PACKS_PURCHASE_HINT;
  }
  return err;
}

function gcdInt(a, b) {
  let x = Math.abs(Math.trunc(a));
  let y = Math.abs(Math.trunc(b));
  while (y !== 0) {
    const t = y;
    y = x % y;
    x = t;
  }
  return x || 1;
}

function isHttpUrl(value) {
  return typeof value === 'string' && (value.startsWith('http://') || value.startsWith('https://'));
}

function isHttpsUrl(value) {
  if (typeof value !== 'string') return false;
  try {
    return new URL(value).protocol === 'https:';
  } catch {
    return false;
  }
}

function getPngDimensions(buffer) {
  if (!buffer || buffer.length < 24) return null;
  // PNG signature: 89 50 4E 47 0D 0A 1A 0A
  if (
    buffer[0] !== 0x89 || buffer[1] !== 0x50 || buffer[2] !== 0x4E || buffer[3] !== 0x47 ||
    buffer[4] !== 0x0D || buffer[5] !== 0x0A || buffer[6] !== 0x1A || buffer[7] !== 0x0A
  ) {
    return null;
  }
  try {
    const width = buffer.readUInt32BE(16);
    const height = buffer.readUInt32BE(20);
    if (!width || !height) return null;
    return { width, height, type: 'png' };
  } catch {
    return null;
  }
}

function getJpegDimensions(buffer) {
  if (!buffer || buffer.length < 4) return null;
  // JPEG SOI: FF D8
  if (buffer[0] !== 0xFF || buffer[1] !== 0xD8) return null;

  // Walk segments until we find a Start Of Frame marker that contains dimensions.
  // Common SOF markers: C0 (baseline), C1, C2 (progressive), C3, C5-C7, C9-CB, CD-CF
  let i = 2;
  while (i + 9 < buffer.length) {
    // Find marker prefix 0xFF
    if (buffer[i] !== 0xFF) {
      i++;
      continue;
    }
    // Skip fill bytes 0xFF
    while (i < buffer.length && buffer[i] === 0xFF) i++;
    if (i >= buffer.length) break;
    const marker = buffer[i];
    i++;

    // Markers without a length field
    if (marker === 0xD9 || marker === 0xDA) break; // EOI or SOS
    if (marker >= 0xD0 && marker <= 0xD7) continue; // RSTn

    if (i + 1 >= buffer.length) break;
    const segmentLength = buffer.readUInt16BE(i);
    if (segmentLength < 2) break;
    const segmentStart = i + 2;

    const isSof =
      (marker >= 0xC0 && marker <= 0xC3) ||
      (marker >= 0xC5 && marker <= 0xC7) ||
      (marker >= 0xC9 && marker <= 0xCB) ||
      (marker >= 0xCD && marker <= 0xCF);

    if (isSof) {
      if (segmentStart + 7 >= buffer.length) break;
      try {
        const height = buffer.readUInt16BE(segmentStart + 1);
        const width = buffer.readUInt16BE(segmentStart + 3);
        if (!width || !height) return null;
        return { width, height, type: 'jpg' };
      } catch {
        return null;
      }
    }

    i = segmentStart + (segmentLength - 2);
  }

  return null;
}

const FLUX3_IMAGE_KLEIN_MODEL_ID = 'flux3_image_klein_sd_int8_convrot';
const KREA2_IDENTITY_EDIT_MODEL_ID = 'krea2_identity_edit_v1_2';
const KREA2_IDENTITY_EDIT_MAX_CONTEXT_IMAGES = 2;
const KREA2_EDIT_V2_MODEL_IDS = new Set([
  'krea2_identity_edit_v2',
  'krea2_general_edit_v2',
  'dark_beast_krea2_identity_edit_v2',
  'dark_beast_krea2_general_edit_v2'
]);
const KREA2_EDIT_V2_MODEL_ALIASES = Object.freeze({
  'krea-identity-edit-v2': 'krea2_identity_edit_v2',
  'krea-general-edit-v2': 'krea2_general_edit_v2',
  'dark-beast-krea2-identity-edit-v2': 'dark_beast_krea2_identity_edit_v2',
  'dark-beast-krea-identity-edit-v2': 'dark_beast_krea2_identity_edit_v2',
  'dark-beast-krea2-general-edit-v2': 'dark_beast_krea2_general_edit_v2',
  'dark-beast-krea-general-edit-v2': 'dark_beast_krea2_general_edit_v2'
});
const KREA2_EDIT_V2_PROMPT_GUIDE_ALIASES = new Set([
  ...Object.keys(KREA2_EDIT_V2_MODEL_ALIASES),
  'krea2-identity-edit-v2',
  'krea-2-identity-edit-v2',
  'krea2-general-edit-v2',
  'krea-2-general-edit-v2',
  'krea2-general-edit',
  'krea-2-general-edit',
  'krea-general-edit',
  'dark-beast-krea-2-identity-edit-v2',
  'dark-beast-krea-2-general-edit-v2',
  'dark-beast-krea2-general-edit',
  'dark-beast-krea-2-general-edit'
]);

function normalizeKrea2EditV2ModelAlias(modelId) {
  if (typeof modelId !== 'string') return modelId;
  const trimmed = modelId.trim().toLowerCase();
  return KREA2_EDIT_V2_MODEL_ALIASES[trimmed] ?? modelId;
}

function isKrea2EditV2ModelId(modelId) {
  if (typeof modelId !== 'string') return false;
  const trimmed = modelId.trim().toLowerCase();
  return KREA2_EDIT_V2_MODEL_IDS.has(trimmed) || Object.hasOwn(KREA2_EDIT_V2_MODEL_ALIASES, trimmed);
}

function isKrea2EditV2PromptGuideSelector(modelId) {
  if (typeof modelId !== 'string') return false;
  const trimmed = modelId.trim().toLowerCase();
  if (isKrea2EditV2ModelId(trimmed)) return true;
  return KREA2_EDIT_V2_PROMPT_GUIDE_ALIASES.has(trimmed.replace(/[_\s]+/g, '-'));
}

/**
 * The model a context edit (-c) uses when neither -m nor the OpenClaw
 * defaultEditModel names one. Mark's routing (2026-11-01): Krea 2 Identity Edit
 * for edits of people, FLUX 3 Image Klein for type and graphic design, Dark
 * Beast Krea 2 Identity Edit for NSFW, GPT Image 2.5 Sunburst as the Premium
 * Spark best option, and never Qwen Image Edit. Agents choose among them with
 * -m from what the request means (SKILL.md). Without -m the CLI cannot know what
 * the request means, so it edits with Krea 2 Identity Edit, which takes one or
 * two references, and with FLUX 3 Image Klein (up to ten) when more are given.
 */
function defaultEditModelFor(contextImageCount) {
  return contextImageCount > KREA2_IDENTITY_EDIT_MAX_CONTEXT_IMAGES
    ? FLUX3_IMAGE_KLEIN_MODEL_ID
    : KREA2_IDENTITY_EDIT_MODEL_ID;
}

const FLUX3_IMAGE_KLEIN_SINGLE_REFERENCE_MAX_PIXELS = 4 * 1024 * 1024;
// About 2 megapixels: Black Forest Labs says Klein does best at 2K, and 2K is
// 2 MP (Mark, 2026-10-17). The size of a text-to-image with no size given, and
// the cap on an edit with several references.
const FLUX3_IMAGE_KLEIN_DEFAULT_MAX_PIXELS = 2 * 1024 * 1024;
const FLUX3_IMAGE_KLEIN_DEFAULT_SIZE = 1440;

/**
 * FLUX 3 Image Klein's edit size from its first reference, the way Black Forest
 * Labs' pipeline sizes references (the rule sogni-creative-agent's
 * getFlux3ImageKleinEditOutputSize applies for web, chat and the hosted API):
 * one photo keeps its shape at up to 4 MiB pixels and 4096 px a side, never
 * enlarged; with several references the first sets the shape at up to 2 MiB.
 * Sides land on the 16 px grid (256 minimum). Null beyond a 4:1 shape.
 */
function flux3KleinEditOutputSize(width, height, referenceCount) {
  if (!(width > 0) || !(height > 0)) return null;
  const grid = 16;
  const maxPixels = referenceCount > 1 ? FLUX3_IMAGE_KLEIN_DEFAULT_MAX_PIXELS : FLUX3_IMAGE_KLEIN_SINGLE_REFERENCE_MAX_PIXELS;
  let scale = Math.min(1, Math.sqrt(maxPixels / (width * height)), 4096 / Math.max(width, height));
  if (Math.min(width, height) * scale < 256) scale = 256 / Math.min(width, height);
  let w = Math.round((width * scale) / grid) * grid;
  let h = Math.round((height * scale) / grid) * grid;
  const aspect = width / height;
  const shapeError = (a, b) => Math.abs(Math.log(a / b / aspect));
  while (w * h > maxPixels) {
    const narrower = shapeError(w - grid, h);
    const shorter = shapeError(w, h - grid);
    if (narrower < shorter - 1e-12 || (Math.abs(narrower - shorter) <= 1e-12 && w >= h)) w -= grid;
    else h -= grid;
  }
  if (Math.min(w, h) < 256 || Math.max(w, h) > 4096 || Math.max(w, h) / Math.min(w, h) > 4) return null;
  return { width: w, height: h };
}

function getImageDimensionsFromBuffer(buffer) {
  return getPngDimensions(buffer) || getJpegDimensions(buffer);
}

async function getVideoImageDimensionsFromBuffer(buffer) {
  const parsed = getImageDimensionsFromBuffer(buffer);
  if (parsed) return parsed;
  try {
    const metadata = await sharp(buffer).metadata();
    if (metadata.width && metadata.height) {
      return { width: metadata.width, height: metadata.height, type: metadata.format || 'image' };
    }
  } catch {
    // The caller will preserve the wrapper's normal media-validation path.
  }
  return null;
}

const DEFAULT_VIDEO_DIMENSION_RULES = {
  minDimension: 480,
  maxDimension: 1536,
  dimensionMultiple: 16
};
const WRAPPER_MAX_VIDEO_DIMENSION = 2048;
const WRAPPER_MAX_WAN_VIDEO_DIMENSION = 1536;

// Historical mirror of SogniClientWrapper.normalizeVideoDimensions in
// @sogni-ai/sogni-intelligence-client, which used to clamp every model to
// MAX_VIDEO_DIMENSION = 1536 before resizing a reference image and overwriting
// the project dimensions with the resized reference's — silently downscaling
// LTX-2.5 1920x1088 requests to 1536x864. Newer clients export
// getVideoDimensionRules() with per-family envelopes (LTX-2.x up to 3840) and
// these constants only apply as a fallback when the pinned client predates it
// (see wrapperMaxVideoDimension / wrapperRefVideoDimensionCeiling).
const WRAPPER_MAX_REF_VIDEO_DIMENSION = 1536;
const VIDEO_DIMENSION_MULTIPLE = DEFAULT_VIDEO_DIMENSION_RULES.dimensionMultiple;

// i2v reference sizing: when an exact-aspect bounding box would cost more than this share of
// the pixel budget, pre-resize the reference to the model cap instead. The aspect ceiling keeps
// the swap invisible — a 25:14 source becoming 16:9 drifts 0.44%, far under the limit.
const VIDEO_REF_PRERESIZE_MIN_AREA_GAIN = 1.1;
const VIDEO_REF_PRERESIZE_MAX_ASPECT_DRIFT = 0.02;
const MINIMAX_H3_MAX_VIDEO_PIXELS = 1_032_192;
// sogni-socket caps R2V Turbo at its 960x544 canvas (live catalog maxPixels).
const MINIMAX_H3_R2V_TURBO_MAX_VIDEO_PIXELS = 522_240;

function isWanVideoModelId(modelId) {
  return getSharedModelDefaults(modelId)?.family === 'wan22';
}

function isWanAnimateVideoModelId(modelId) {
  if (!isWanVideoModelId(modelId)) return false;
  const workflow = inferVideoWorkflowFromModel(modelId);
  return workflow === 'animate-move' || workflow === 'animate-replace';
}

function isGptImage2ModelSelection(modelId) {
  return isGptImageModel(normalizeGptImageModelAlias(modelId));
}

function imageOptionsFromCli() {
  const rope = {};
  for (const name of ['mossRopeScaleX', 'mossRopeScaleY']) {
    const value = options[name];
    if (value === undefined) continue;
    if (getSharedModelDefaults(options.model)?.family !== 'moss-image' || options.model === MOSS_STEPPE_2X_MODEL_ID) {
      fatalCliError(`${name} is only supported by MOSS-Image.`);
    }
    if (!Number.isFinite(value) || value < 0 || value > 100) {
      fatalCliError(`${name} must be a finite number between 0 and 100.`);
    }
    if (value !== 1) rope[name] = value;
  }
  if (options.transparentBackground && isMingImageModel(options.model)) return { transparentBackground: true };
  if (Object.keys(rope).length) return rope;
  if (!isGptImage2ModelSelection(options.model)) return {};
  return {
    ...getGptImageRequestOptions({
      gptImageComplexity: options.imageComplexity,
      gptImageFrameCount: options.imageFrameCount,
      gptImageFrameDurationMs: options.imageFrameDurationMs,
      gptImageMarkupUrl: options.imageMarkupUrl,
      gptImageBackground: options.imageBackground ?? undefined,
      gptImageOutputCompression: options.imageOutputCompression ?? undefined,
      outputFormat: options.outputFormat ?? 'png'
    }, options.model),
    gptImageQuality: normalizeGptImageQuality(options.imageQuality ??
      (options.quality === 'pro' ? 'high' : options.quality === 'fast' ? 'low' : 'medium'), options.model)
  };
}

const SEEDANCE_TASK_TYPES = new Set(['reference', 'edit', 'extend']);

// The Seedance prompt guide names its frame-anchor modes i2v, l2v and flf.
// The CLI sends each as dedicated frame mode (the t2v workflow with
// --ref/--ref-end), so a named mode decides which anchors must be present.
const SEEDANCE_GUIDE_FRAME_MODES = Object.freeze({
  i2v: { first: true, last: false, title: 'first-frame image-to-video', flags: 'the first frame with --ref and no --ref-end' },
  l2v: { first: false, last: true, title: 'last-frame image-to-video', flags: 'the last frame with --ref-end and no --ref' },
  flf: { first: true, last: true, title: 'first-and-last-frame video', flags: 'the first frame with --ref and the last frame with --ref-end' }
});

// Seedance 2.5 draft mode: a draft's job id is what --seedance-finalize takes,
// and its expiry is the last moment it can be rendered at 1080p. Reported only
// for draft-mode requests, from the completed SDK job.
function seedanceDraftResultFields(job) {
  if (!options.seedanceDraft && options.seedanceFinalize === null) return {};
  return {
    jobId: job?.id ?? null,
    ...(options.seedanceDraft
      ? { seedanceDraft: job?.seedanceDraft === true, seedanceDraftExpiresAt: job?.seedanceDraftExpiresAt ?? null }
      : { seedanceDraftJobId: job?.seedanceDraftJobId ?? options.seedanceFinalize })
  };
}
const QWEN_IMAGE_EDIT_2511_MODEL_IDS = new Set([
  'qwen_image_edit_2511_fp8',
  'qwen_image_edit_2511_fp8_lightning',
]);
const LIGHTNING_IMAGE_MODEL_IDS = new Set([
  'qwen_image_edit_2511_fp8_lightning',
  'qwen_image_2512_fp8_lightning',
]);

function isQwenImageEdit2511ModelSelection(modelId) {
  return QWEN_IMAGE_EDIT_2511_MODEL_IDS.has(String(modelId || '').trim().toLowerCase());
}

function isLightningImageModelSelection(modelId) {
  return LIGHTNING_IMAGE_MODEL_IDS.has(String(modelId || '').trim().toLowerCase());
}

// Seedance 2.5 Uncensored is the same model as Seedance 2.5 on a separate
// uncensored account. Every Seedance 2.5 rule applies to it (4-30 s, MOV, last
// frame, --seedance-task-type), but it keeps its own model id and is never
// rewritten to seedance-2-5. These are its CLI names, in the same normalized
// spelling as the Wan 3.0 Enhanced names below.
const SEEDANCE_25_UNCENSORED_MODEL_ID = 'seedance-2-5-uncensored';
const SEEDANCE_25_UNCENSORED_MODEL_SELECTIONS = new Set([
  SEEDANCE_25_UNCENSORED_MODEL_ID,
  'seedance2-5-uncensored',
  'seedance2-5-uncensored-t2v',
  'seedance2-5-uncensored-ia2v',
  'seedance2-5-uncensored-v2v',
  'seedance-uncensored',
  'seedance-spicy',
  // The friendly name "Seedance 2.5 Spicy", normalized.
  'seedance-2-5-spicy',
]);
// Seedance 2.0 Mini Uncensored is the same model as Seedance 2.0 Mini on the
// uncensored account Seedance 2.5 Uncensored uses. Every Mini rule applies to it
// (the shared runtime treats it as Mini), but it keeps its own model id and is
// never rewritten to seedance-2-0-mini or to Seedance 2.5 Uncensored. These are
// its exact CLI names; isSeedanceMiniUncensoredModelSelectionLocal also accepts
// Seedance + Mini + Uncensored/Spicy in any word order.
const SEEDANCE_MINI_UNCENSORED_MODEL_ID = 'seedance-2-0-mini-uncensored';
const SEEDANCE_MINI_UNCENSORED_MODEL_SELECTIONS = new Set([
  SEEDANCE_MINI_UNCENSORED_MODEL_ID,
  'seedance2-mini-uncensored',
  'seedance2-mini-uncensored-t2v',
]);
const SEEDANCE_FLASH_MODEL_SELECTIONS = new Set([
  'seedance-2-5-flash', 'seedance2-5-flash', 'seedance2-5-flash-t2v',
  'seedance2-5-flash-ia2v', 'seedance2-5-flash-v2v',
]);
const SEEDANCE_FLASH_UNCENSORED_MODEL_SELECTIONS = new Set([
  'seedance-2-5-flash-uncensored', 'seedance2-5-flash-uncensored', 'seedance2-5-flash-uncensored-t2v',
  'seedance2-5-flash-uncensored-ia2v', 'seedance2-5-flash-uncensored-v2v',
]);
const SEEDANCE_25_MODEL_SELECTIONS = new Set([
  ...SEEDANCE_FLASH_MODEL_SELECTIONS,
  ...SEEDANCE_FLASH_UNCENSORED_MODEL_SELECTIONS,
  'seedance-2-5',
  'seedance2-5',
  'seedance2-5-t2v',
  'seedance2-5-ia2v',
  'seedance2-5-v2v',
  ...SEEDANCE_25_UNCENSORED_MODEL_SELECTIONS,
]);
const SEEDANCE_26_MODEL_ID = 'seedance-2-6';
const SEEDANCE_26_UNCENSORED_MODEL_ID = 'seedance-2-6-uncensored';
const SEEDANCE_26_FLASH_MODEL_ID = 'seedance-2-6-flash';
const SEEDANCE_26_FLASH_UNCENSORED_MODEL_ID = 'seedance-2-6-flash-uncensored';
const SEEDANCE_26_REGULAR_MODEL_SELECTIONS = new Set([
  SEEDANCE_26_MODEL_ID,
  'seedance2-6',
  'seedance2-6-t2v',
  'seedance2-6-ia2v',
  'seedance2-6-v2v',
]);
const SEEDANCE_26_UNCENSORED_MODEL_SELECTIONS = new Set([
  SEEDANCE_26_UNCENSORED_MODEL_ID,
  'seedance2-6-uncensored',
  'seedance2-6-uncensored-t2v',
  'seedance2-6-uncensored-ia2v',
  'seedance2-6-uncensored-v2v',
  'seedance-2-6-spicy',
]);
const SEEDANCE_26_FLASH_MODEL_SELECTIONS = new Set([
  SEEDANCE_26_FLASH_MODEL_ID,
  'seedance2-6-flash',
  'seedance2-6-flash-t2v',
  'seedance2-6-flash-ia2v',
  'seedance2-6-flash-v2v',
]);
const SEEDANCE_26_FLASH_UNCENSORED_MODEL_SELECTIONS = new Set([
  SEEDANCE_26_FLASH_UNCENSORED_MODEL_ID,
  'seedance2-6-flash-uncensored',
  'seedance2-6-flash-uncensored-t2v',
  'seedance2-6-flash-uncensored-ia2v',
  'seedance2-6-flash-uncensored-v2v',
  'seedance-2-6-flash-spicy',
]);
const SEEDANCE_26_ALL_MODEL_SELECTIONS = new Set([
  ...SEEDANCE_26_REGULAR_MODEL_SELECTIONS,
  ...SEEDANCE_26_UNCENSORED_MODEL_SELECTIONS,
  ...SEEDANCE_26_FLASH_MODEL_SELECTIONS,
  ...SEEDANCE_26_FLASH_UNCENSORED_MODEL_SELECTIONS,
]);

const WAN3_MODEL_ID = 'wan3.0-video';
const WAN3_REGULAR_MODEL_SELECTIONS = new Set([
  WAN3_MODEL_ID,
  'wan3',
  'wan3.0',
  'wan3-video',
  'wan-3',
  'wan-3.0',
]);
const WAN3_ENHANCED_MODEL_ID = 'wan3.0-spicy-video';
const WAN3_ENHANCED_MODEL_SELECTIONS = new Set([
  WAN3_ENHANCED_MODEL_ID,
  'wan3-enhanced',
  'wan3.0-enhanced',
  'wan3-spicy',
  'wan3.0-spicy',
]);
const WAN3_REFERENCE_LIMITS = Object.freeze({
  images: 10,
  videos: 5,
  audios: 5,
  files: 1,
  links: 1,
});
const WAN3_SUPPORTED_WORKFLOWS = new Set(['t2v', 'i2v', 'r2v', 'a2v', 'ia2v']);
const WAN3_SUPPORTED_RESOLUTIONS = new Set([480, 720, 1080]);
const WAN3_SUPPORTED_RATIOS = new Set(['adaptive', '16:9', '4:3', '1:1', '3:4', '9:16']);
const WAN3_MAX_SEED = 0x7fffffff;
// Wan 3 renders Alibaba's fixed sizes: the short side is the tier (480, 720 or
// 1080) and the ratio sets the long side. The network prices and dispatches the
// tier from the canvas, so the CLI sends these exact sizes. Same table as
// sogni-api WAN3_DIMENSION_BUCKETS and sogni-web's Wan 3 presets.
const WAN3_DIMENSION_BUCKETS = Object.freeze({
  '16:9': { 480: [854, 480], 720: [1280, 720], 1080: [1920, 1080] },
  '4:3': { 480: [640, 480], 720: [960, 720], 1080: [1440, 1080] },
  '1:1': { 480: [480, 480], 720: [720, 720], 1080: [1080, 1080] },
  '3:4': { 480: [480, 640], 720: [720, 960], 1080: [1080, 1440] },
  '9:16': { 480: [480, 854], 720: [720, 1280], 1080: [1080, 1920] },
});
// 720p is what CLI renders were priced and delivered at while the pinned client
// clamped Wan 3 to 1536x864, so the default keeps that price. 1080p is
// --target-resolution 1080 and costs twice as much per second.
const WAN3_DEFAULT_RESOLUTION = 720;
const WAN3_MAX_SIDE = 1920;

function wan3ResolutionTier(value) {
  const numeric = Number(value);
  if (numeric >= 1080) return 1080;
  if (numeric >= 720) return 720;
  return 480;
}

function nearestWan3Ratio(width, height) {
  const aspect = Number(width) / Number(height);
  if (!(aspect > 0) || !Number.isFinite(aspect)) return '16:9';
  return Object.keys(WAN3_DIMENSION_BUCKETS)
    .map((ratio) => {
      const [ratioW, ratioH] = ratio.split(':').map(Number);
      return { ratio, distance: Math.abs(Math.log(aspect / (ratioW / ratioH))) };
    })
    .sort((left, right) => left.distance - right.distance)[0].ratio;
}

function wan3BucketCanvas(ratio, tier) {
  const [width, height] = (WAN3_DIMENSION_BUCKETS[ratio] || WAN3_DIMENSION_BUCKETS['16:9'])[tier];
  return { width, height };
}

// A first frame is fitted inside the canvas and the canvas then takes the fitted
// frame's size, so a canvas in any other shape would shrink below the tier. Keep
// the frame's shape with its short side at the tier, capping the long side.
function wan3FrameCanvas(frameWidth, frameHeight, tier) {
  const landscape = frameWidth >= frameHeight;
  const aspect = Math.max(frameWidth, frameHeight) / Math.min(frameWidth, frameHeight);
  let shortSide = tier;
  let longSide = Math.round(tier * aspect);
  if (longSide > WAN3_MAX_SIDE) {
    longSide = WAN3_MAX_SIDE;
    shortSide = Math.round(WAN3_MAX_SIDE / aspect);
  }
  return landscape ? { width: longSide, height: shortSide } : { width: shortSide, height: longSide };
}

const HAPPYWAN_MODEL_ID = 'happywan';
const HAPPYWAN_PRIME_MODEL_ID = 'happywan-prime';
const HAPPYWAN_UNCENSORED_MODEL_ID = 'happywan-uncensored';
const HAPPYWAN_PRIME_UNCENSORED_MODEL_ID = 'happywan-prime-uncensored';
const HAPPYWAN_STANDARD_MODEL_SELECTIONS = new Set([
  HAPPYWAN_MODEL_ID,
  'happy-wan',
  'happywan-1.0',
  'happywan-video',
  'happywan-standard',
]);
const HAPPYWAN_PRIME_MODEL_SELECTIONS = new Set([
  HAPPYWAN_PRIME_MODEL_ID,
  'happy-wan-prime',
  'happywan-fast',
  'happywan-1.0-prime',
]);
const HAPPYWAN_UNCENSORED_MODEL_SELECTIONS = new Set([
  HAPPYWAN_UNCENSORED_MODEL_ID,
  'happy-wan-uncensored',
  'happywan-1.0-uncensored',
  'happywan-spicy',
  'happywan-video-uncensored',
  'happywan-standard-uncensored',
]);
const HAPPYWAN_PRIME_UNCENSORED_MODEL_SELECTIONS = new Set([
  HAPPYWAN_PRIME_UNCENSORED_MODEL_ID,
  'happy-wan-prime-uncensored',
  'happywan-fast-uncensored',
  'happywan-turbo-uncensored',
  'happywan-1.0-prime-uncensored',
  'happywan-prime-spicy',
]);
const HAPPYWAN_REFERENCE_LIMITS = Object.freeze({
  images: 50,
  videos: 10,
  audios: 10,
  total: 70,
});
const HAPPYWAN_SUPPORTED_WORKFLOWS = new Set(['t2v', 'i2v', 'r2v', 'a2v', 'ia2v', 'v2v']);
const HAPPYWAN_SUPPORTED_RESOLUTIONS = new Set([480, 720, 1080]);
const HAPPYWAN_SUPPORTED_RATIOS = new Set(['adaptive', '21:9', '16:9', '4:3', '1:1', '3:4', '9:16']);
const HAPPYWAN_REFERENCE_TASK_TYPES = new Set(['reference', 'edit', 'extend']);
const HAPPYWAN_MAX_SEED = 0x7fffffff;
const HAPPYWAN_MAX_PROMPT_CHARS = 25000;
const HAPPYWAN_DIMENSION_BUCKETS = Object.freeze({
  '16:9': { 480: [854, 480], 720: [1280, 720], 1080: [1920, 1080] },
  '4:3': { 480: [752, 560], 720: [1112, 834], 1080: [1664, 1248] },
  '1:1': { 480: [640, 640], 720: [960, 960], 1080: [1440, 1440] },
  '3:4': { 480: [560, 752], 720: [834, 1112], 1080: [1248, 1664] },
  '9:16': { 480: [480, 854], 720: [720, 1280], 1080: [1080, 1920] },
  '21:9': { 480: [992, 432], 720: [1470, 630], 1080: [2206, 946] },
});
const HAPPYWAN_DEFAULT_RESOLUTION = 1080;
const HAPPYWAN_MIN_SIDE = 432;
const HAPPYWAN_MAX_SIDE = 2206;

const PIXVERSE_MODEL_IDS = new Set(['pixverse-v7', 'pixverse', 'pixverse-7', 'pixverse7', 'pixversev7', 'pixverse-video']);

function resolvePixverseVideoModelId(modelId) {
  return PIXVERSE_MODEL_IDS.has(String(modelId || '').trim().toLowerCase().replace(/[\s_.]+/g, '-')) ? 'pixverse-v7' : null;
}

// The first three tiers share six exact canvases with HappyWan.
const PIXVERSE_DIMENSION_BUCKETS = {
  '21:9': { 480: [992, 432], 720: [1470, 630], 1080: [2240, 960], 1440: [2940, 1260] },
  '16:9': { 480: [854, 480], 720: [1280, 720], 1080: [1920, 1080], 1440: [2560, 1440] },
  '3:2': { 480: [768, 512], 720: [1200, 800], 1080: [1800, 1200], 1440: [2400, 1600] },
  '4:3': { 480: [752, 560], 720: [1112, 834], 1080: [1664, 1248], 1440: [2240, 1680] },
  '1:1': { 480: [640, 640], 720: [960, 960], 1080: [1440, 1440], 1440: [1920, 1920] },
  '3:4': { 480: [560, 752], 720: [834, 1112], 1080: [1248, 1664], 1440: [1680, 2240] },
  '2:3': { 480: [512, 768], 720: [800, 1200], 1080: [1200, 1800], 1440: [1600, 2400] },
  '9:16': { 480: [480, 854], 720: [720, 1280], 1080: [1080, 1920], 1440: [1440, 2560] }
};

function normalizeHappywanModelSelectionLocal(modelId) {
  return String(modelId || '').trim().toLowerCase().replace(/[\s_]+/g, '-').replace(/-+/g, '-');
}

function happywanResolutionTier(value) {
  const numeric = Number(value);
  if (numeric >= 1080) return 1080;
  if (numeric >= 720) return 720;
  return 480;
}

function nearestHappywanRatio(width, height) {
  return nearestVideoRatio(width, height, HAPPYWAN_DIMENSION_BUCKETS);
}

function nearestVideoRatio(width, height, buckets) {
  const aspect = Number(width) / Number(height);
  if (!(aspect > 0) || !Number.isFinite(aspect)) return '16:9';
  return Object.keys(buckets)
    .map((ratio) => {
      const [ratioW, ratioH] = ratio.split(':').map(Number);
      return { ratio, distance: Math.abs(Math.log(aspect / (ratioW / ratioH))) };
    })
    .sort((left, right) => left.distance - right.distance)[0].ratio;
}

function happywanBucketCanvas(ratio, tier) {
  const [width, height] = (HAPPYWAN_DIMENSION_BUCKETS[ratio] || HAPPYWAN_DIMENSION_BUCKETS['16:9'])[tier];
  return { width, height };
}

function happywanFrameCanvas(frameWidth, frameHeight, tier) {
  const ratio = nearestHappywanRatio(frameWidth, frameHeight);
  return happywanBucketCanvas(ratio, tier);
}

// Seedance 2.5 with a first/last frame (--ref/--ref-end). The wrapper fitted the
// frame inside the CLI's canvas and then took the fitted frame's size as the
// canvas, which drops below the requested size whenever the shapes differ: a
// 16:9 still at 480p went out as 848x477 and a portrait still at 720p as 405x720
// (both refused by the SDK, whose video sides must be at least 480), and a
// portrait still at 1080p as 608x1080, which Sogni bills and renders as 480p.
// The server reads only a ratio and a resolution band from the canvas. So such
// a take gets Seedance 2.5's own size for the frame's nearest ratio at the
// requested band, and sends its frames as given: a draft's final at 1080p or 4K
// is made from them too.
// The live presets: GET /api/v1/size-presets/network/fast/model/seedance-2-5
// (sogni-socket SIZE_PRESETS_VIDEO_SEEDANCE_2_5), as of 2026-11.
const SEEDANCE_25_SIZE_PRESETS = Object.freeze({
  '16:9': { '480p': [854, 480], '720p': [1280, 720], '1080p': [1920, 1080], '4k': [3840, 2160] },
  '9:16': { '480p': [480, 854], '720p': [720, 1280], '1080p': [1080, 1920], '4k': [2160, 3840] },
  '4:3': { '480p': [752, 560], '720p': [1112, 834], '1080p': [1664, 1248], '4k': [3326, 2494] },
  '3:4': { '480p': [560, 752], '720p': [834, 1112], '1080p': [1248, 1664], '4k': [2494, 3326] },
  '1:1': { '480p': [640, 640], '720p': [960, 960], '1080p': [1440, 1440], '4k': [2880, 2880] },
  '21:9': { '480p': [992, 432], '720p': [1470, 630], '1080p': [2206, 946], '4k': [4398, 1886] },
});
// The band a canvas renders and bills at, by area like sogni-socket's
// resolveSeedanceResolution: the midpoints between these nominal areas.
const SEEDANCE_BAND_AREAS = [['480p', 854 * 480], ['720p', 1280 * 720], ['1080p', 1920 * 1080], ['4k', 3840 * 2160]];
// A frame is never sent larger than a 4K render's (short side 2160).
const SEEDANCE_FRAME_MAX_SHORT_SIDE = 2160;

function seedanceResolutionBand(width, height) {
  const area = Number(width) * Number(height);
  let band = SEEDANCE_BAND_AREAS[0][0];
  for (let index = 1; index < SEEDANCE_BAND_AREAS.length; index++) {
    if (area >= (SEEDANCE_BAND_AREAS[index - 1][1] + SEEDANCE_BAND_AREAS[index][1]) / 2) band = SEEDANCE_BAND_AREAS[index][0];
  }
  return band;
}

// The preset for the ratio nearest the frame's (log-aspect distance, as the
// socket snaps a canvas to a ratio) at the given band.
function seedanceFrameCanvas(frameWidth, frameHeight, band) {
  const aspect = Math.log(frameWidth / frameHeight);
  const ratio = Object.keys(SEEDANCE_25_SIZE_PRESETS)
    .map((key) => {
      const [ratioWidth, ratioHeight] = key.split(':').map(Number);
      return { key, distance: Math.abs(aspect - Math.log(ratioWidth / ratioHeight)) };
    })
    .sort((left, right) => left.distance - right.distance)[0].key;
  const [width, height] = SEEDANCE_25_SIZE_PRESETS[ratio][band];
  return { width, height };
}

function resolveSeedanceCanvasBand() {
  let band = options.seedanceDraft ? '480p' : seedanceResolutionBand(options.width, options.height);
  if (isSeedance26ModelSelectionLocal(options.model)) {
    if (band === '480p' && !isSeedance26FlashModelSelectionLocal(options.model)) band = '720p';
    if (isSeedance26FlashModelSelectionLocal(options.model) && band === '4k') band = '1080p';
  }
  return band;
}

// The frames a Seedance 2.5 frame take sends: each at its own size (shrunk only
// past a 4K render's), and the last frame cover-cropped to the first frame's
// size as the wrapper does.
async function prepareSeedanceFrames(first, last) {
  const capped = async (buffer) => {
    const dims = buffer ? await getVideoImageDimensionsFromBuffer(buffer) : null;
    if (!dims?.width || !dims?.height || Math.min(dims.width, dims.height) <= SEEDANCE_FRAME_MAX_SHORT_SIDE) {
      return buffer;
    }
    return sharp(buffer)
      .resize(dims.width >= dims.height
        ? { height: SEEDANCE_FRAME_MAX_SHORT_SIDE }
        : { width: SEEDANCE_FRAME_MAX_SHORT_SIDE })
      .toBuffer();
  };
  const sentFirst = await capped(first);
  let sentLast = await capped(last);
  if (sentFirst && sentLast) {
    const [firstDims, lastDims] = await Promise.all([
      getVideoImageDimensionsFromBuffer(sentFirst),
      getVideoImageDimensionsFromBuffer(sentLast)
    ]);
    if (firstDims?.width && firstDims?.height && lastDims?.width && lastDims?.height &&
      (firstDims.width !== lastDims.width || firstDims.height !== lastDims.height)) {
      sentLast = await sharp(sentLast)
        .resize(firstDims.width, firstDims.height, { fit: 'cover', position: 'center' })
        .toBuffer();
    }
  }
  return { first: sentFirst, last: sentLast };
}

function isWan3ModelSelectionLocal(modelId) {
  const normalized = String(modelId || '').trim().toLowerCase().replace(/_/g, '-');
  return WAN3_REGULAR_MODEL_SELECTIONS.has(normalized) || WAN3_ENHANCED_MODEL_SELECTIONS.has(normalized);
}

function isWan3EnhancedModelSelectionLocal(modelId) {
  return WAN3_ENHANCED_MODEL_SELECTIONS.has(
    String(modelId || '').trim().toLowerCase().replace(/_/g, '-'),
  );
}

function isWan3ModelLocal(modelId) {
  const normalized = String(modelId || '').trim().toLowerCase();
  return normalized === WAN3_MODEL_ID || normalized === WAN3_ENHANCED_MODEL_ID;
}

function isWan3EnhancedModelLocal(modelId) {
  return String(modelId || '').trim().toLowerCase() === WAN3_ENHANCED_MODEL_ID;
}

function isHappywanModelSelectionLocal(modelId) {
  const normalized = normalizeHappywanModelSelectionLocal(modelId);
  return HAPPYWAN_STANDARD_MODEL_SELECTIONS.has(normalized)
    || HAPPYWAN_PRIME_MODEL_SELECTIONS.has(normalized)
    || HAPPYWAN_UNCENSORED_MODEL_SELECTIONS.has(normalized)
    || HAPPYWAN_PRIME_UNCENSORED_MODEL_SELECTIONS.has(normalized);
}

function isHappywanPrimeModelSelectionLocal(modelId) {
  const normalized = normalizeHappywanModelSelectionLocal(modelId);
  return HAPPYWAN_PRIME_MODEL_SELECTIONS.has(normalized)
    || HAPPYWAN_PRIME_UNCENSORED_MODEL_SELECTIONS.has(normalized);
}

function isHappywanUncensoredModelSelectionLocal(modelId) {
  const normalized = normalizeHappywanModelSelectionLocal(modelId);
  return HAPPYWAN_UNCENSORED_MODEL_SELECTIONS.has(normalized)
    || HAPPYWAN_PRIME_UNCENSORED_MODEL_SELECTIONS.has(normalized);
}

function isHappywanPrimeUncensoredModelSelectionLocal(modelId) {
  return HAPPYWAN_PRIME_UNCENSORED_MODEL_SELECTIONS.has(normalizeHappywanModelSelectionLocal(modelId));
}

function isHappywanModelLocal(modelId) {
  const normalized = String(modelId || '').trim().toLowerCase();
  return normalized === HAPPYWAN_MODEL_ID
    || normalized === HAPPYWAN_PRIME_MODEL_ID
    || normalized === HAPPYWAN_UNCENSORED_MODEL_ID
    || normalized === HAPPYWAN_PRIME_UNCENSORED_MODEL_ID;
}

function isHappywanPrimeModelLocal(modelId) {
  const normalized = String(modelId || '').trim().toLowerCase();
  return normalized === HAPPYWAN_PRIME_MODEL_ID
    || normalized === HAPPYWAN_PRIME_UNCENSORED_MODEL_ID;
}

function isHappywanUncensoredModelLocal(modelId) {
  const normalized = String(modelId || '').trim().toLowerCase();
  return normalized === HAPPYWAN_UNCENSORED_MODEL_ID
    || normalized === HAPPYWAN_PRIME_UNCENSORED_MODEL_ID;
}

// "Seedance 2.5 Uncensored" -> "seedance-2-5-uncensored", so the friendly names
// typed with spaces or dots match the selector set.
function normalizeSeedanceModelSelectionLocal(modelId) {
  return String(modelId || '').trim().toLowerCase().replace(/[\s_.]+/g, '-').replace(/-+/g, '-');
}

function isSeedance25UncensoredModelSelectionLocal(modelId) {
  return SEEDANCE_25_UNCENSORED_MODEL_SELECTIONS.has(normalizeSeedanceModelSelectionLocal(modelId));
}

// "Seedance 2.0 Mini Uncensored", "Seedance Mini Spicy", "Uncensored Seedance
// Mini", "Spicy Seedance 2.0 Mini": Seedance, Mini and Uncensored or Spicy in any
// order, with an optional 2 / 2.0 version and nothing else.
const SEEDANCE_MINI_UNCENSORED_NAME_WORDS = new Set(['seedance', 'seedance2', 'mini', 'uncensored', 'spicy', '2', '0']);

function isSeedanceMiniUncensoredModelSelectionLocal(modelId) {
  const normalized = normalizeSeedanceModelSelectionLocal(modelId);
  if (SEEDANCE_MINI_UNCENSORED_MODEL_SELECTIONS.has(normalized)) return true;
  const words = normalized.split('-').filter(Boolean);
  return words.every((word) => SEEDANCE_MINI_UNCENSORED_NAME_WORDS.has(word))
    && (words.includes('seedance') || words.includes('seedance2'))
    && words.includes('mini')
    && (words.includes('uncensored') || words.includes('spicy'));
}

function isSeedance25ModelSelectionLocal(modelId) {
  const normalized = String(modelId || '').trim().toLowerCase().replace(/_/g, '-');
  return SEEDANCE_25_MODEL_SELECTIONS.has(normalized) || isSeedance25UncensoredModelSelectionLocal(modelId);
}

function isSeedance26FlashModelSelectionLocal(modelId) {
  const normalized = normalizeSeedanceModelSelectionLocal(modelId);
  return SEEDANCE_26_FLASH_MODEL_SELECTIONS.has(normalized)
    || SEEDANCE_26_FLASH_UNCENSORED_MODEL_SELECTIONS.has(normalized);
}

function isSeedance26ModelSelectionLocal(modelId) {
  return SEEDANCE_26_ALL_MODEL_SELECTIONS.has(normalizeSeedanceModelSelectionLocal(modelId));
}

function isSeedance25Or26ModelSelectionLocal(modelId) {
  return isSeedance25ModelSelectionLocal(modelId) || isSeedance26ModelSelectionLocal(modelId);
}

function normalizeMusicModelId(value) {
  const raw = String(value || '').trim();
  if (!raw) return null;
  const normalized = raw.toLowerCase().replace(/-/g, '_').replace(/ace_step_1_5/g, 'ace_step_1.5');
  return MUSIC_MODEL_IDS[normalized] || (MUSIC_MODEL_DEFAULTS[normalized] ? normalized : null);
}

function getMusicModelDefaults(modelId) {
  return MUSIC_MODEL_DEFAULTS[normalizeMusicModelId(modelId)] || null;
}

/**
 * Settings on a run that did not name a music model which only ACE-Step can
 * honour. Such a run uses ACE-Step 1.5 XL Turbo, so commands written before
 * Music 3 became the default keep working.
 */
function aceOnlyMusicSettings(opts, set) {
  const music3 = MUSIC3_DEFAULTS;
  const turbo = MUSIC_MODEL_DEFAULTS[MUSIC_MODEL_IDS.turbo];
  const settings = [];
  if (set.musicShift) settings.push('--music-shift');
  if (set.musicComposerMode) settings.push(opts.musicComposerMode ? '--composer-mode' : '--no-composer-mode');
  if (set.musicCreativity) settings.push('--creativity');
  if (set.duration && Number.isFinite(opts.duration) && opts.duration > music3.duration.max) {
    settings.push(`--duration ${opts.duration} (Music 3 plays at most ${music3.duration.max} s)`);
  }
  if (set.steps && Number.isFinite(opts.steps) && opts.steps < music3.steps.min && opts.steps >= turbo.steps.min) {
    settings.push(`--steps ${opts.steps}`);
  }
  if (set.sampler && opts.sampler && !music3.sampler.allowed.includes(opts.sampler) && turbo.sampler.allowed.includes(opts.sampler)) {
    settings.push(`--sampler ${opts.sampler}`);
  }
  return settings;
}

const MUSIC3_TIME_SIGNATURE_LABELS = { 2: '2/4', 3: '3/4', 4: '4/4', 6: '6/8' };

function languageName(code) {
  const raw = String(code || '').trim();
  if (!/^[a-z]{2,3}(?:-[a-z0-9]{2,8})*$/i.test(raw)) return raw;
  try {
    return new Intl.DisplayNames(['en'], { type: 'language' }).of(raw) || raw;
  } catch {
    return raw;
  }
}

/**
 * Music 3 has no BPM, key, time-signature or language controls; it reads them
 * from the prompt. Returns the sentence added to the prompt ('' when none).
 */
function music3PromptDirections(opts) {
  const parts = [];
  if (opts.musicBpm !== null && opts.musicBpm !== undefined) parts.push(`Tempo: ${opts.musicBpm} BPM.`);
  if (opts.musicKeyscale) parts.push(`Key: ${opts.musicKeyscale}.`);
  if (opts.musicTimesig) parts.push(`Time signature: ${MUSIC3_TIME_SIGNATURE_LABELS[opts.musicTimesig] || opts.musicTimesig}.`);
  if (opts.musicLanguage) parts.push(`Sung in ${languageName(opts.musicLanguage)}.`);
  return parts.join(' ');
}

function normalizeMusicTimeSignature(value) {
  const raw = String(value || '').trim();
  if (!raw) return null;
  const match = raw.match(/^([2346])(?:\s*\/\s*(?:4|8))?$/);
  return match ? match[1] : raw;
}

function requiresSparkOnlyToken(modelId) {
  return isGptImage2ModelSelection(modelId)
    || isSeedreamImageModel(normalizeSeedreamModelAlias(modelId))
    || isSeedanceModel(modelId)
    || isHappyHorseModel(modelId)
    || isWan3ModelSelectionLocal(modelId)
    || Boolean(resolvePixverseVideoModelId(modelId))
    || isHappywanModelSelectionLocal(modelId);
}

// Vendor models run on neither worker pool and the socket refuses them on
// Relaxed, so a configured default leaves them on Fast. An explicit --network is
// sent as asked, and the refusal says why.
function projectNetwork(modelId) {
  if (renderNetwork === 'relaxed' && !options.network && requiresSparkOnlyToken(modelId)) return 'fast';
  return renderNetwork;
}

// Attach the user's explicit --billing-mode to a project config. Omitted by
// default so the server keeps deciding coverage (Unlimited members get 'auto'
// coverage server-side; token payers are unaffected). The render network always
// goes on the project: the socket routes on this field over the connection's
// network, and the client wrapper fills in 'fast' when it is missing.
function nextSemanticWorkloadAttribution(options = {}) {
  return semanticWorkloadAttribution(AGENT_ATTRIBUTION, INVOCATION_LINEAGE.next(options));
}

function withBillingMode(config, attributionOptions = {}) {
  return {
    ...config,
    ...(!options.video && !options.upscaleVideo && !options.segmentVideo && !options.music && !options.speech && !options.seedAudio && !options.imageTo3d && options.embedPromptMetadata !== undefined
      ? { embedPromptMetadata: options.embedPromptMetadata } : {}),
    ...(options.billingMode ? { billingMode: options.billingMode } : {}),
    ...(options.priorityMode ? { priorityMode: true, billingMode: 'subscription' } : {}),
    network: projectNetwork(config.modelId),
    attribution: nextSemanticWorkloadAttribution(attributionOptions),
  };
}

// Best-effort Sogni Unlimited entitlement lookup. Returns null (never throws)
// when the wrapper predates getSubscriptionStatus() or the request fails, so
// callers degrade to balance-only behavior.
async function fetchSubscriptionSnapshot(client, log) {
  if (typeof client?.getSubscriptionStatus !== 'function') return null;
  try {
    return await client.getSubscriptionStatus();
  } catch (err) {
    if (!options.quiet && typeof log === 'function') {
      log(`Warning: could not fetch subscription status (${err?.message || 'error'})`);
    }
    return null;
  }
}

const SUBSCRIPTION_TIER_LABELS = {
  unlimited: 'Sogni Unlimited',
  unlimited_pro: 'Sogni Unlimited Pro',
};

function describeSubscription(subscription) {
  if (!subscription || subscription.active !== true) return 'none';
  const tierKey = String(subscription.tier || '').toLowerCase();
  const label = SUBSCRIPTION_TIER_LABELS[tierKey] || subscription.tier || 'subscription';
  return `${label} (${subscription.status || 'active'})`;
}

function isHappyHorseModelSelectionLocal(modelId) {
  if (isHappyHorseModelSelection(modelId)) return true;
  const key = String(modelId || '').trim().toLowerCase();
  return key === 'happyhorse' || key === 'happyhorse-1.1';
}

function getMaxContextImages(modelId) {
  if (isGptImage2ModelSelection(modelId)) return 16;
  if (isKrea2EditV2ModelId(modelId)) return KREA2_IDENTITY_EDIT_MAX_CONTEXT_IMAGES;
  return getWrapperMaxContextImages(modelId);
}

function videoDurationLimitsLikeWrapper(modelId) {
  if (isMiniMaxH3Model(modelId)) return { ...MINIMAX_H3_DURATION_LIMITS };
  if (resolvePixverseVideoModelId(modelId)) return { min: 3, max: 60 };
  if (isHappywanModelSelectionLocal(modelId)) return { min: 2, max: 45 };
  if (isWan3ModelSelectionLocal(modelId)) return { min: 2, max: 30 };
  if (isSeedance25Or26ModelSelectionLocal(modelId)) return { min: 4, max: 30 };
  if (isSeedanceModel(modelId)) return { min: 4, max: 15 };
  if (isHappyHorseModel(modelId)) return { min: 3, max: 15 };
  if (isLtxFamilyModel(modelId) || isWanAnimateVideoModelId(modelId)) return { min: 1, max: 20 };
  return { min: 1, max: 10 };
}

// Default video dimensions (and dimension rules) for models the shared intel
// video-model registry does not carry, so `getModelDefaults` returns null and
// the CLI would otherwise fall back to the 512x512 square.
// Parallels `videoDurationLimitsLikeWrapper`.
//
// HappyHorse 1.1 spec default is 1080P (1920x1080, 16:9). The intelligence
// client registers dimensionDivisor=1 and maxDimension=1920 for HappyHorse, so
// we mirror those here via `maxDimension` and `dimensionMultiple` so that
// `videoDimensionRulesFromDefaults` applies the correct clamp for the model
// instead of the generic 480-1536 / multiple-of-16 rules (which would reduce
// 1920x1080 to 1536x864 and round 1080 to 1072). These are defaults only —
// explicit -w/-h/--target-resolution, config, and prompt-derived dimensions
// still win (see the video preflight defaults block).
function videoModelDimensionDefaultsLikeWrapper(modelId) {
  if (String(modelId || '').trim().toLowerCase() === MINIMAX_H3_R2V_TURBO_MODEL_ID) {
    return {
      defaultWidth: 960,
      defaultHeight: 544,
      minDimension: 32,
      maxDimension: 1344,
      dimensionMultiple: 32,
      maxPixels: MINIMAX_H3_R2V_TURBO_MAX_VIDEO_PIXELS
    };
  }
  if (isMiniMaxH3Model(modelId)) {
    return {
      defaultWidth: 1344,
      defaultHeight: 768,
      minDimension: 32,
      maxDimension: 1344,
      dimensionMultiple: 32,
      maxPixels: MINIMAX_H3_MAX_VIDEO_PIXELS
    };
  }
  if (isHappyHorseModel(modelId) || isHappyHorseModelSelectionLocal(modelId)) {
    return { defaultWidth: 1920, defaultHeight: 1080, maxDimension: 1920, dimensionMultiple: 1 };
  }
  if (isWan3ModelSelectionLocal(modelId)) {
    // Placeholder only: the Wan 3 preflight replaces it with the exact size for
    // the requested tier and ratio (WAN3_DIMENSION_BUCKETS).
    return {
      defaultWidth: 1280,
      defaultHeight: 720,
      minDimension: 480,
      maxDimension: WAN3_MAX_SIDE,
      dimensionMultiple: 1,
    };
  }
  if (isHappywanModelSelectionLocal(modelId)) {
    // Placeholder only: the HappyWan preflight replaces it with the exact size
    // for the requested tier and ratio (HAPPYWAN_DIMENSION_BUCKETS).
    return {
      defaultWidth: 1920,
      defaultHeight: 1080,
      minDimension: HAPPYWAN_MIN_SIDE,
      maxDimension: HAPPYWAN_MAX_SIDE,
      dimensionMultiple: 1,
    };
  }
  return null;
}

function wrapperMaxVideoDimension(modelId) {
  if (isHappywanModelSelectionLocal(modelId)) {
    return HAPPYWAN_MAX_SIDE;
  }
  // Prefer the wrapper's own model-aware envelope so the CLI ceiling can never
  // drift from what the pinned client will actually accept (LTX-2.x: 3840).
  if (typeof getWrapperVideoDimensionRules === 'function') {
    const rules = getWrapperVideoDimensionRules(modelId);
    if (Number.isFinite(rules?.maxDimension) && rules.maxDimension > 0) {
      return rules.maxDimension;
    }
  }
  return isWanVideoModelId(modelId) ? WRAPPER_MAX_WAN_VIDEO_DIMENSION : WRAPPER_MAX_VIDEO_DIMENSION;
}

// Ceiling for reference-bearing workflows: the wrapper resizes the reference
// and adopts its dimensions, so the CLI must pick sizes the wrapper will not
// re-clamp. Model-aware on newer clients; the blanket 1536 applies only to
// legacy pinned clients that still clamp every model.
function wrapperRefVideoDimensionCeiling(modelId) {
  if (typeof getWrapperVideoDimensionRules === 'function') {
    return wrapperMaxVideoDimension(modelId);
  }
  return WRAPPER_MAX_REF_VIDEO_DIMENSION;
}

function videoDimensionRulesFromDefaults(modelDefaults, modelId) {
  const wrapperMax = wrapperMaxVideoDimension(modelId);
  const wrapperRules = typeof getWrapperVideoDimensionRules === 'function'
    ? getWrapperVideoDimensionRules(isHappywanUncensoredModelLocal(modelId) ? HAPPYWAN_MODEL_ID : modelId)
    : null;
  // Fall back to skill-local dimension rules for models the intel registry does
  // not carry (e.g. HappyHorse), so their model-specific maxDimension and
  // dimensionMultiple are applied instead of the generic 1536 / 16 defaults.
  const localFallback = videoModelDimensionDefaultsLikeWrapper(modelId);
  const configuredMax = modelDefaults?.maxDimension || localFallback?.maxDimension || DEFAULT_VIDEO_DIMENSION_RULES.maxDimension;
  return {
    minDimension: modelDefaults?.minDimension || localFallback?.minDimension || wrapperRules?.minDimension || DEFAULT_VIDEO_DIMENSION_RULES.minDimension,
    maxDimension: Math.min(configuredMax, wrapperMax),
    dimensionMultiple: modelDefaults?.dimensionMultiple || localFallback?.dimensionMultiple || DEFAULT_VIDEO_DIMENSION_RULES.dimensionMultiple,
    maxPixels: modelDefaults?.maxPixels || localFallback?.maxPixels || wrapperRules?.maxPixels || null
  };
}

/**
 * Predicts the dimensions `resizeImageBufferForVideo` will produce for a reference image.
 *
 * Scales the reference up to the model's max dimension (preserving aspect via fit:inside),
 * then rounds each side to the nearest model divisor. Unlike an exact-aspect bounding box,
 * this always reaches the model cap — at the cost of a sub-pixel-percent aspect adjustment.
 *
 * `resizeImageBufferForVideo` delegates to this so the prediction can never drift from the
 * actual resize.
 */
function predictVideoRefPreResizeDims(refWidth, refHeight, rules = DEFAULT_VIDEO_DIMENSION_RULES) {
  const rw = Number(refWidth);
  const rh = Number(refHeight);
  if (!Number.isFinite(rw) || !Number.isFinite(rh) || rw <= 0 || rh <= 0) return null;

  const multiple = rules.dimensionMultiple || VIDEO_DIMENSION_MULTIPLE;
  const minDimension = rules.minDimension || DEFAULT_VIDEO_DIMENSION_RULES.minDimension;
  const maxDimension = rules.maxDimension || DEFAULT_VIDEO_DIMENSION_RULES.maxDimension;
  const roundToMultiple = (n) => Math.max(multiple, Math.round(n / multiple) * multiple);
  // Never round past the model's hard limits.
  const floorMultiple = Math.floor(maxDimension / multiple) * multiple;
  const ceilMultiple = Math.ceil(minDimension / multiple) * multiple;
  const clamp = (n) => Math.min(floorMultiple, Math.max(ceilMultiple, roundToMultiple(n)));

  const boxWidth = Math.max(minDimension, Math.min(maxDimension, roundToMultiple(rw)));
  const boxHeight = Math.max(minDimension, Math.min(maxDimension, roundToMultiple(rh)));
  const fitted = predictSharpInsideResizeDims(rw, rh, boxWidth, boxHeight);
  if (!fitted) return null;

  let width = clamp(fitted.width);
  let height = clamp(fitted.height);
  if (Number.isFinite(rules.maxPixels) && rules.maxPixels > 0 && width * height > rules.maxPixels) {
    const pixelScale = Math.sqrt(rules.maxPixels / (width * height));
    width = Math.max(ceilMultiple, Math.floor((width * pixelScale) / multiple) * multiple);
    height = Math.max(ceilMultiple, Math.floor((height * pixelScale) / multiple) * multiple);
  }

  return { width, height };
}

/**
 * Resizes an image buffer to model-compatible dimensions while maintaining aspect ratio.
 * Uses sharp's fit:inside to preserve aspect, then rounds to the model divisor.
 * `scale` is the frame size per canvas pixel (videoFrameScale).
 */
async function resizeImageBufferForVideo(buffer, originalWidth, originalHeight, rules = DEFAULT_VIDEO_DIMENSION_RULES, scale = 1) {
  const target = predictVideoRefPreResizeDims(originalWidth, originalHeight, rules);
  if (!target) return buffer;

  return await sharp(buffer)
    .resize(target.width * scale, target.height * scale, { fit: 'cover', withoutEnlargement: false })
    .toBuffer();
}

// Two-stage models render a canvas and deliver twice it, and the Intelligence
// Client fits their first and last frames to the delivered size. A frame
// pre-resized to the canvas would lose half its detail and be enlarged back.
function videoFrameScale(modelId) {
  return isMiniMaxH3TwoStageModel(modelId) ? 2 : 1;
}

function normalizeVideoDimensionsLikeWrapper(width, height, rules = DEFAULT_VIDEO_DIMENSION_RULES) {
  let targetWidth = Number(width);
  let targetHeight = Number(height);
  let adjusted = false;

  const effectiveMin = rules.minDimension || DEFAULT_VIDEO_DIMENSION_RULES.minDimension;
  const effectiveMax = rules.maxDimension || DEFAULT_VIDEO_DIMENSION_RULES.maxDimension;
  const effectiveMultiple = rules.dimensionMultiple || DEFAULT_VIDEO_DIMENSION_RULES.dimensionMultiple;
  const effectiveMaxPixels = Number.isFinite(rules.maxPixels) && rules.maxPixels > 0
    ? rules.maxPixels
    : null;

  if (!Number.isFinite(targetWidth) || !Number.isFinite(targetHeight)) {
    return { width: targetWidth, height: targetHeight, adjusted: false };
  }

  if (targetWidth > effectiveMax || targetHeight > effectiveMax) {
    const scaleFactor = Math.min(effectiveMax / targetWidth, effectiveMax / targetHeight);
    targetWidth = Math.floor(targetWidth * scaleFactor);
    targetHeight = Math.floor(targetHeight * scaleFactor);
    adjusted = true;
  }

  if (targetWidth < effectiveMin || targetHeight < effectiveMin) {
    const scaleFactor = Math.max(effectiveMin / targetWidth, effectiveMin / targetHeight);
    targetWidth = Math.floor(targetWidth * scaleFactor);
    targetHeight = Math.floor(targetHeight * scaleFactor);
    adjusted = true;
    if (targetWidth > effectiveMax || targetHeight > effectiveMax) {
      const downscaleFactor = Math.min(effectiveMax / targetWidth, effectiveMax / targetHeight);
      targetWidth = Math.floor(targetWidth * downscaleFactor);
      targetHeight = Math.floor(targetHeight * downscaleFactor);
    }
  }

  const cappedByPixels = Boolean(effectiveMaxPixels && targetWidth * targetHeight > effectiveMaxPixels);
  if (cappedByPixels) {
    const scaleFactor = Math.sqrt(effectiveMaxPixels / (targetWidth * targetHeight));
    targetWidth = Math.floor(targetWidth * scaleFactor);
    targetHeight = Math.floor(targetHeight * scaleFactor);
    adjusted = true;
  }

  const roundedWidth = Math.floor(targetWidth / effectiveMultiple) * effectiveMultiple;
  const roundedHeight = Math.floor(targetHeight / effectiveMultiple) * effectiveMultiple;
  if (roundedWidth !== targetWidth || roundedHeight !== targetHeight) {
    adjusted = true;
  }
  targetWidth = roundedWidth;
  targetHeight = roundedHeight;

  if (targetWidth < effectiveMin) {
    targetWidth = Math.ceil(effectiveMin / effectiveMultiple) * effectiveMultiple;
    adjusted = true;
  }
  if (targetHeight < effectiveMin) {
    targetHeight = Math.ceil(effectiveMin / effectiveMultiple) * effectiveMultiple;
    adjusted = true;
  }

  // Only a cap below the minimum side times the maximum side (MiniMax H3 R2V
  // Turbo: 522,240 < 480 x 1344) can be left exceeded by the steps above; every
  // other capped model keeps the sizes they produce.
  if (effectiveMaxPixels && effectiveMaxPixels < effectiveMin * effectiveMax &&
    (cappedByPixels || targetWidth * targetHeight > effectiveMaxPixels)) {
    const settled = settleVideoDimensionsAtPixelCap(targetWidth, targetHeight, Number(width) / Number(height), {
      maxPixels: effectiveMaxPixels,
      multiple: effectiveMultiple,
      minDimension: effectiveMin,
      maxDimension: effectiveMax,
    });
    if (settled.width !== targetWidth || settled.height !== targetHeight) adjusted = true;
    targetWidth = settled.width;
    targetHeight = settled.height;
  }

  return { width: targetWidth, height: targetHeight, adjusted };
}

// A size scaled down to a pixel cap and floored to the grid can land a step
// short of it (16:9 at MiniMax H3 R2V Turbo's 522,240 floors to 960x512, not
// 960x544), and raising a side to the minimum can push an extreme ratio back
// over it (32:9 there becomes 1184x480, which sogni-socket refuses). Shrink the
// long side until the frame fits, then grow one side a grid step at a time
// while the frame still fits and its shape moves closer to the request.
function settleVideoDimensionsAtPixelCap(width, height, requestedAspect, { maxPixels, multiple, minDimension, maxDimension }) {
  let w = width;
  let h = height;
  while (w * h > maxPixels) {
    if (w >= h && w - multiple >= minDimension) w -= multiple;
    else if (h - multiple >= minDimension) h -= multiple;
    else if (w - multiple >= minDimension) w -= multiple;
    else break;
  }
  const shapeError = (cw, ch) => Math.abs(Math.log(cw / ch / requestedAspect));
  for (;;) {
    const grown = [[w + multiple, h], [w, h + multiple]]
      .filter(([cw, ch]) => cw <= maxDimension && ch <= maxDimension && cw * ch <= maxPixels &&
        shapeError(cw, ch) <= shapeError(w, h))
      .sort((a, b) => shapeError(...a) - shapeError(...b));
    if (grown.length === 0) break;
    [w, h] = grown[0];
  }
  return { width: w, height: h };
}

function videoDimensionsAreIncompatible(dimensions, rules = DEFAULT_VIDEO_DIMENSION_RULES) {
  if (!dimensions || !Number.isFinite(dimensions.width) || !Number.isFinite(dimensions.height)) return false;
  const multiple = rules.dimensionMultiple || DEFAULT_VIDEO_DIMENSION_RULES.dimensionMultiple;
  const minDimension = rules.minDimension || DEFAULT_VIDEO_DIMENSION_RULES.minDimension;
  const maxDimension = rules.maxDimension || DEFAULT_VIDEO_DIMENSION_RULES.maxDimension;
  return dimensions.width % multiple !== 0 ||
    dimensions.height % multiple !== 0 ||
    dimensions.width < minDimension ||
    dimensions.height < minDimension ||
    dimensions.width > maxDimension ||
    dimensions.height > maxDimension ||
    (Number.isFinite(rules.maxPixels) && rules.maxPixels > 0 && dimensions.width * dimensions.height > rules.maxPixels);
}

function predictSharpInsideResizeDims(refWidth, refHeight, targetWidth, targetHeight) {
  const rw = Number(refWidth);
  const rh = Number(refHeight);
  const tw = Number(targetWidth);
  const th = Number(targetHeight);
  if (!Number.isFinite(rw) || !Number.isFinite(rh) || !Number.isFinite(tw) || !Number.isFinite(th) || rw <= 0 || rh <= 0 || tw <= 0 || th <= 0) {
    return null;
  }

  // Matches sharp(vips) behavior in SogniClientWrapper.resizeImageBuffer(..., fit: 'inside'):
  // Choose limiting dimension; keep it exact; compute the other dimension with Math.round().
  const scaleW = tw / rw;
  const scaleH = th / rh;
  const widthLimited = scaleW <= scaleH;
  if (widthLimited) {
    return { width: tw, height: Math.round(rh * tw / rw) };
  }
  return { width: Math.round(rw * th / rh), height: th };
}

function pickCompatibleI2vBoundingBox(refWidth, refHeight, desiredWidth, desiredHeight, { allowImperfect = false, rules = DEFAULT_VIDEO_DIMENSION_RULES } = {}) {
  const effectiveMin = rules.minDimension || DEFAULT_VIDEO_DIMENSION_RULES.minDimension;
  const effectiveMax = rules.maxDimension || DEFAULT_VIDEO_DIMENSION_RULES.maxDimension;
  const effectiveMultiple = rules.dimensionMultiple || DEFAULT_VIDEO_DIMENSION_RULES.dimensionMultiple;
  const desiredW = Number.isFinite(Number(desiredWidth)) ? Number(desiredWidth) : 512;
  const desiredH = Number.isFinite(Number(desiredHeight)) ? Number(desiredHeight) : 512;
  const desiredMax = Math.max(effectiveMin, Math.min(effectiveMax, Math.max(desiredW, desiredH)));
  let best = null;
  let bestImperfect = null;

  for (let w = effectiveMin; w <= effectiveMax; w += effectiveMultiple) {
    for (let h = effectiveMin; h <= effectiveMax; h += effectiveMultiple) {
      const normalized = normalizeVideoDimensionsLikeWrapper(w, h, rules);
      if (!Number.isFinite(normalized.width) || !Number.isFinite(normalized.height)) continue;
      const out = predictSharpInsideResizeDims(refWidth, refHeight, normalized.width, normalized.height);
      if (!out) continue;
      // Require both output dimensions >= model minimum for API compatibility.
      if (out.width < effectiveMin || out.height < effectiveMin) continue;

      const isPerfect = out.width % effectiveMultiple === 0 && out.height % effectiveMultiple === 0;

      const outMax = Math.max(out.width, out.height);
      const distance = Math.abs(normalized.width - desiredW) + Math.abs(normalized.height - desiredH);
      // Prefer a bounding box close to what the user asked for, then output close to requested max, then maximize output area.
      const score = -distance * 1e9 - Math.abs(outMax - desiredMax) * 1e8 + out.width * out.height * 1e3 - (normalized.width * normalized.height);

      if (isPerfect) {
        if (!best || score > best.score) {
          best = { width: normalized.width, height: normalized.height, output: out, score, perfect: true };
        }
      } else if (allowImperfect) {
        // Track imperfect candidates: prefer those closest to the model divisor.
        const widthRemainder = out.width % effectiveMultiple;
        const heightRemainder = out.height % effectiveMultiple;
        const divisorDistance = Math.min(widthRemainder, effectiveMultiple - widthRemainder) +
                            Math.min(heightRemainder, effectiveMultiple - heightRemainder);
        const imperfectScore = -divisorDistance * 1e10 + score;
        if (!bestImperfect || imperfectScore > bestImperfect.score) {
          const adjustedWidth = Math.round(out.width / effectiveMultiple) * effectiveMultiple;
          const adjustedHeight = Math.round(out.height / effectiveMultiple) * effectiveMultiple;
          bestImperfect = {
            width: normalized.width,
            height: normalized.height,
            output: out,
            adjustedOutput: { width: adjustedWidth, height: adjustedHeight },
            score: imperfectScore,
            perfect: false
          };
        }
      }
    }
  }

  return best || (allowImperfect ? bestImperfect : null);
}

const MULTI_ANGLE_AZIMUTHS = [
  { key: 'front', prompt: 'front view' },
  { key: 'front-right', prompt: 'front-right quarter view' },
  { key: 'right', prompt: 'right side view' },
  { key: 'back-right', prompt: 'back-right quarter view' },
  { key: 'back', prompt: 'back view' },
  { key: 'back-left', prompt: 'back-left quarter view' },
  { key: 'left', prompt: 'left side view' },
  { key: 'front-left', prompt: 'front-left quarter view' }
];

const MULTI_ANGLE_ELEVATIONS = [
  { key: 'low-angle', prompt: 'low-angle shot' },
  { key: 'eye-level', prompt: 'eye-level shot' },
  { key: 'elevated', prompt: 'elevated shot' },
  { key: 'high-angle', prompt: 'high-angle shot' }
];

const MULTI_ANGLE_DISTANCES = [
  { key: 'close-up', prompt: 'close-up' },
  { key: 'medium', prompt: 'medium shot' },
  { key: 'wide', prompt: 'wide shot' }
];

const MULTI_ANGLE_AZIMUTH_ALIASES = new Map([
  ['front-right quarter', 'front-right'],
  ['front right quarter', 'front-right'],
  ['back-right quarter', 'back-right'],
  ['back right quarter', 'back-right'],
  ['back-left quarter', 'back-left'],
  ['back left quarter', 'back-left'],
  ['front-left quarter', 'front-left'],
  ['front left quarter', 'front-left']
]);

const MULTI_ANGLE_ELEVATION_ALIASES = new Map([
  ['low angle', 'low-angle'],
  ['eye level', 'eye-level'],
  ['high angle', 'high-angle']
]);

const MULTI_ANGLE_DISTANCE_ALIASES = new Map([
  ['close up', 'close-up'],
  ['medium shot', 'medium'],
  ['wide shot', 'wide']
]);

const VIDEO_CONTROLNET_NAMES = ['canny', 'pose', 'depth', 'hed', 'mlsd', 'detailer', 'outpaint', 'inpaint'];
const VIDEO_CONTROLNET_NAME_SET = new Set(VIDEO_CONTROLNET_NAMES);
const OUTPAINT_POSITIONS = ['center', 'top', 'bottom', 'left', 'right'];
const OUTPAINT_POSITION_SET = new Set(OUTPAINT_POSITIONS);
const LTX_TRANSITION_LORA_ID = 'transition';
// MiniMax H3 models that take ForecastCache, as the SDK's isMinimaxH3ForecastCacheModel lists them.
const FORECAST_CACHE_MODES = new Set(['off', 'conservative', 'standard']);
const FORECAST_CACHE_MODEL_IDS = new Set([
  'minimax-h3-fl2va-fp8_t2v',
  'minimax-h3-fl2va-fp8_i2v',
  'minimax-h3-fl2va-fp8_flf2v',
  'minimax-h3-ref2va-fp8_r2v',
  'minimax-h3-ref2va-fp8_r2v_2stage',
  'minimax-h3-ref2va-fp8_v2v_controlnet'
]);
const LTX_TRANSITION_TRIGGER = 'zhuanchang';
const LTX_TRANSITION_DEFAULT_STRENGTH = 1.0;
const LTX23_10EROS_MODEL_ID = 'ltx23-22b-10eros-v1.4-fp8mixed_i2v';
const LTX25_DISTILLED_WORKFLOW_MODELS = Object.freeze({
  t2v: 'ltx25-22b-int8_t2v_distilled',
  i2v: 'ltx25-22b-int8_i2v_distilled',
  a2v: 'ltx25-22b-int8_a2v_distilled',
  ia2v: 'ltx25-22b-int8_ia2v_distilled',
  v2v: 'ltx25-22b-int8_v2v_distilled'
});
const MINIMAX_H3_MODEL_MODES = new Map([
  ['minimax-h3-fl2va-fp8_t2v', 't2v'],
  ['minimax-h3-fl2va-fp8_i2v', 'i2v'],
  ['minimax-h3-fl2va-fp8_flf2v', 'flf2v'],
  ['minimax-h3-ref2va-fp8_r2v', 'r2v'],
  ['minimax-h3-fl2va-fp8_t2v_turbo', 't2v'],
  ['minimax-h3-fl2va-fp8_i2v_turbo', 'i2v'],
  ['minimax-h3-fl2va-fp8_flf2v_turbo', 'flf2v'],
  ['minimax-h3-ref2va-fp8_r2v_turbo', 'r2v'],
  ['minimax-h3-fl2va-fp8_t2v_balanced', 't2v'],
  ['minimax-h3-fl2va-fp8_i2v_balanced', 'i2v'],
  ['minimax-h3-fl2va-fp8_flf2v_balanced', 'flf2v'],
  ['minimax-h3-ref2va-fp8_r2v_balanced', 'r2v'],
  [MINIMAX_H3_SINGULARITY_V3_MODEL_ID, 'r2v'],
  [MINIMAX_H3_SINGULARITY_V3_TWO_STAGE_MODEL_ID, 'r2v'],
  [MINIMAX_H3_PRISM_MODEL_ID, 'r2v'],
  [MINIMAX_H3_PRISM_TWO_STAGE_MODEL_ID, 'r2v'],
  ['minimax-h3-ref2va-fp8_r2v_2stage', 'r2v'],
  ['minimax-h3-ref2va-fp8_r2v_balanced_2stage', 'r2v'],
  [MINIMAX_H3_CONTROL_MODEL_ID, 'v2v'],
  ['minimax-h3-fastvideo-omni-int8_r2v_turbo', 'r2v'],
  ['minimax-h3-fastvideo-omni-int8_r2v_turbo_2stage', 'r2v'],
  ['minimax-h3-fastvideo-int8_t2v_turbo', 't2v'],
  ['minimax-h3-fastvideo-int8_i2v_turbo', 'i2v'],
  ['minimax-h3-fastvideo-int8_flf2v_turbo', 'flf2v'],
  ['minimax-h3-fastvideo-int8_t2v_turbo_2stage', 't2v'],
  ['minimax-h3-fastvideo-int8_i2v_turbo_2stage', 'i2v'],
  ['minimax-h3-fastvideo-int8_flf2v_turbo_2stage', 'flf2v'],
  ['minimax-h3-fastvideo-int8_ia2v_turbo', 'ia2v'],
  ['minimax-h3-fastvideo-int8_flfa2v_turbo', 'flfa2v'],
  ['minimax-h3-fastvideo-int8_a2v_turbo', 'a2v'],
  ['minimax-h3-fastvideo-int8_ia2v_turbo_2stage', 'ia2v'],
  ['minimax-h3-fastvideo-int8_flfa2v_turbo_2stage', 'flfa2v'],
  ['minimax-h3-fastvideo-int8_a2v_turbo_2stage', 'a2v']
]);
const MINIMAX_H3_MODEL_IDS = new Set(MINIMAX_H3_MODEL_MODES.keys());
// FastH3 audio guide: an uploaded audio file drives the
// video from frame 0 and is kept in the output. ia2v takes a first frame plus
// the audio, flfa2v a first and a last frame plus the audio, a2v the audio only.
// Each has a two-stage id with the same request, delivered at twice the canvas.
const MINIMAX_H3_AUDIO_GUIDE_MODEL_IDS = new Set([
  'minimax-h3-fastvideo-int8_ia2v_turbo',
  'minimax-h3-fastvideo-int8_flfa2v_turbo',
  'minimax-h3-fastvideo-int8_a2v_turbo',
  'minimax-h3-fastvideo-int8_ia2v_turbo_2stage',
  'minimax-h3-fastvideo-int8_flfa2v_turbo_2stage',
  'minimax-h3-fastvideo-int8_a2v_turbo_2stage'
]);
// The two-stage audio ids and their selectors. The pinned Intelligence Client's
// isMinimaxH3TwoStageModelId lists only the t2v/i2v/flf2v two-stage ids, so the
// CLI adds these until the pin carries them.
const MINIMAX_H3_AUDIO_GUIDE_TWO_STAGE_SELECTIONS = new Set([
  'minimax-h3-fastvideo-int8_ia2v_turbo_2stage',
  'minimax-h3-fastvideo-int8_flfa2v_turbo_2stage',
  'minimax-h3-fastvideo-int8_a2v_turbo_2stage',
  'minimax-h3-fasth3-ia2v-turbo-2stage',
  'minimax-h3-fasth3-flfa2v-turbo-2stage',
  'minimax-h3-fasth3-a2v-turbo-2stage'
]);
const MINIMAX_H3_AUDIO_GUIDE_SELECTORS = new Map([
  ['minimax-h3-fasth3-ia2v-turbo', 'minimax-h3-fastvideo-int8_ia2v_turbo'],
  ['minimax-h3-fasth3-flfa2v-turbo', 'minimax-h3-fastvideo-int8_flfa2v_turbo'],
  ['minimax-h3-fasth3-a2v-turbo', 'minimax-h3-fastvideo-int8_a2v_turbo'],
  ['minimax-h3-fasth3-ia2v-turbo-2stage', 'minimax-h3-fastvideo-int8_ia2v_turbo_2stage'],
  ['minimax-h3-fasth3-flfa2v-turbo-2stage', 'minimax-h3-fastvideo-int8_flfa2v_turbo_2stage'],
  ['minimax-h3-fasth3-a2v-turbo-2stage', 'minimax-h3-fastvideo-int8_a2v_turbo_2stage']
]);
const MINIMAX_H3_TURBO_MODEL_IDS = new Set([
  'minimax-h3-fl2va-fp8_t2v_turbo',
  'minimax-h3-fl2va-fp8_i2v_turbo',
  'minimax-h3-fl2va-fp8_flf2v_turbo',
  'minimax-h3-ref2va-fp8_r2v_turbo',
  'minimax-h3-fastvideo-int8_t2v_turbo',
  'minimax-h3-fastvideo-int8_i2v_turbo',
  'minimax-h3-fastvideo-int8_flf2v_turbo',
  'minimax-h3-fastvideo-int8_t2v_turbo_2stage',
  'minimax-h3-fastvideo-int8_i2v_turbo_2stage',
  'minimax-h3-fastvideo-int8_flf2v_turbo_2stage',
  ...MINIMAX_H3_AUDIO_GUIDE_MODEL_IDS
]);
// FastH3 Two-Stage renders the FastH3 request on its own model ids and delivers
// the clip at exactly twice the canvas, same frames and audio: 720p from 672x384,
// 1080p from 960x544, 2K from 1344x768. It is FastH3-class everywhere FastH3 is.
// The size table, the id spellings and the delivered size come from the
// Intelligence Client (isMinimaxH3TwoStageModelId, minimaxH3TwoStageCanvasShortEdge,
// minimaxH3TwoStageDeliveredSize).
const MINIMAX_H3_TWO_STAGE_MODEL_IDS = new Set([
  'minimax-h3-fastvideo-int8_t2v_turbo_2stage',
  'minimax-h3-fastvideo-int8_i2v_turbo_2stage',
  'minimax-h3-fastvideo-int8_flf2v_turbo_2stage'
]);
const MINIMAX_H3_FASTH3_TURBO_MODEL_IDS = new Set([
  'minimax-h3-fastvideo-int8_t2v_turbo',
  'minimax-h3-fastvideo-int8_i2v_turbo',
  'minimax-h3-fastvideo-int8_flf2v_turbo',
  ...MINIMAX_H3_TWO_STAGE_MODEL_IDS,
  ...MINIMAX_H3_AUDIO_GUIDE_MODEL_IDS
]);
const MINIMAX_H3_TURBO_SAMPLERS = Object.freeze(['euler', 'er_sde', 'sa_solver']);
const MINIMAX_H3_TURBO_SAMPLER_SET = new Set(MINIMAX_H3_TURBO_SAMPLERS);
const MINIMAX_H3_R2V_MODEL_ID = 'minimax-h3-ref2va-fp8_r2v';
const MINIMAX_H3_R2V_TURBO_MODEL_ID = 'minimax-h3-ref2va-fp8_r2v_turbo';
const MINIMAX_H3_R2V_BALANCED_MODEL_ID = 'minimax-h3-ref2va-fp8_r2v_balanced';
// MiniMax H3 Singularity V3 (default filter-off R2V) and original Prism (V2,
// explicitly selectable for tighter reference character retention or explicit
// Prism requests): opt-in reference-to-video models on Balanced R2V's graph,
// with their recipe fixed in the worker (8 Euler steps), so the CLI sends no
// steps or sampler, as for Balanced. 768p class (or Ref2VA Two-Stage canvas
// delivered at twice it for the -2stage variants), Balanced's references,
// keyframes, LoRAs, and Unlimited coverage. Both require --no-filter and are
// never what a bare family alias picks.
const MINIMAX_H3_R2V_SINGULARITY_V3_MODEL_ID = MINIMAX_H3_SINGULARITY_V3_MODEL_ID;
const MINIMAX_H3_R2V_SINGULARITY_V3_SELECTOR = MINIMAX_H3_SINGULARITY_V3_SELECTOR;
const MINIMAX_H3_R2V_SINGULARITY_V3_TWO_STAGE_MODEL_ID = MINIMAX_H3_SINGULARITY_V3_TWO_STAGE_MODEL_ID;
const MINIMAX_H3_R2V_SINGULARITY_V3_TWO_STAGE_SELECTOR = MINIMAX_H3_SINGULARITY_V3_TWO_STAGE_SELECTOR;
const MINIMAX_H3_R2V_SINGULARITY_V3_TWO_STAGE_SELECTIONS = new Set([
  MINIMAX_H3_R2V_SINGULARITY_V3_TWO_STAGE_MODEL_ID,
  MINIMAX_H3_R2V_SINGULARITY_V3_TWO_STAGE_SELECTOR
]);
const MINIMAX_H3_R2V_PRISM_MODEL_ID = MINIMAX_H3_PRISM_MODEL_ID;
const MINIMAX_H3_R2V_PRISM_SELECTOR = MINIMAX_H3_PRISM_SELECTOR;
const MINIMAX_H3_R2V_PRISM_TWO_STAGE_MODEL_ID = MINIMAX_H3_PRISM_TWO_STAGE_MODEL_ID;
const MINIMAX_H3_R2V_PRISM_TWO_STAGE_SELECTOR = MINIMAX_H3_PRISM_TWO_STAGE_SELECTOR;
const MINIMAX_H3_R2V_PRISM_TWO_STAGE_SELECTIONS = new Set([
  MINIMAX_H3_R2V_PRISM_TWO_STAGE_MODEL_ID,
  MINIMAX_H3_R2V_PRISM_TWO_STAGE_SELECTOR
]);
// Ref2VA Two-Stage: the Standard (20-step) or Balanced (8-step) R2V request on
// its own id, rendered on the FastH3 Two-Stage canvas (384, 544 or 768 px short
// edge) and delivered at exactly twice it. Never Turbo; references, durations
// and LoRAs are its one-stage tier's.
const MINIMAX_H3_R2V_TWO_STAGE_MODEL_ID = 'minimax-h3-ref2va-fp8_r2v_2stage';
const MINIMAX_H3_R2V_BALANCED_TWO_STAGE_MODEL_ID = 'minimax-h3-ref2va-fp8_r2v_balanced_2stage';
// FastH3 Reference: FastVideo's FastH3 Omni, the FastH3 tier's own Ref2VA
// checkpoint, and its two-stage id (same request, delivered at twice the canvas).
// Not a Turbo id despite the _turbo suffix: it runs its own 8-step recipe, which
// the CLI never sends, and takes no --sampler override.
const MINIMAX_H3_FASTH3_R2V_MODEL_ID = 'minimax-h3-fastvideo-omni-int8_r2v_turbo';
const MINIMAX_H3_FASTH3_R2V_TWO_STAGE_MODEL_ID = 'minimax-h3-fastvideo-omni-int8_r2v_turbo_2stage';
// The pinned Intelligence Client's isMinimaxH3TwoStageModelId does not list
// FastH3 Reference Two-Stage yet, so the CLI adds its id and selector until the
// pin carries them.
const MINIMAX_H3_FASTH3_R2V_TWO_STAGE_SELECTIONS = new Set([
  MINIMAX_H3_FASTH3_R2V_TWO_STAGE_MODEL_ID,
  'minimax-h3-fasth3-r2v-turbo-2stage'
]);
const MINIMAX_H3_REFERENCE_LIMITS = Object.freeze({
  images: 9,
  videos: 3,
  audios: 3,
  assets: 12
});
// H3 renders on a fixed 24fps frame grid: frames are 124 + n×17, from 124
// through 362. Every duration the user asks for is snapped to that grid, so the
// deliverable range is 5.17-15.08s — not the round 5-15s it rounds to.
const MINIMAX_H3_FRAME_GRID = Object.freeze({
  fps: 24,
  min: 124,
  max: 362,
  step: 17
});
const MINIMAX_H3_DURATION_LIMITS = Object.freeze({
  min: MINIMAX_H3_FRAME_GRID.min / MINIMAX_H3_FRAME_GRID.fps,
  max: MINIMAX_H3_FRAME_GRID.max / MINIMAX_H3_FRAME_GRID.fps
});

// Grid-snapped durations are rarely whole seconds; keep the printed form short
// without implying more precision than the frame count carries.
function formatDurationSeconds(seconds) {
  return String(Number(Number(seconds).toFixed(2)));
}

// Snap a duration in seconds onto the H3 frame grid.
function miniMaxH3FramesForDuration(durationSeconds) {
  const { fps, min, max, step } = MINIMAX_H3_FRAME_GRID;
  const desiredFrames = durationSeconds * fps;
  return Math.max(min, Math.min(max, min + Math.round((desiredFrames - min) / step) * step));
}

// MiniMax H3 intermediate keyframes: still images the worker pins at chosen
// frames strictly between the first and the last frame (repeatable
// --keyframe <image>@<seconds>). They are in addition to --ref/--ref-end, never
// a replacement. The image-to-video, first/last-frame, Sound to Video (FastH3
// audio guide) and Reference to Video ids take them (isMinimaxH3KeyframeModelId);
// text-to-video never does.
const MINIMAX_H3_KEYFRAME_MODELS_HINT = 'Keyframes work on the MiniMax H3 image-to-video and first/last-frame models '
  + '(minimax-h3-i2v, minimax-h3-flf2v and their -balanced, -turbo, -fasth3 and two-stage forms), '
  + 'the FastH3 Sound to Video models (minimax-h3-fasth3-ia2v-turbo, -flfa2v-turbo, -a2v-turbo and their -2stage forms) '
  + 'and Reference to Video (minimax-h3-r2v and its -balanced, -turbo and two-stage forms).';

// A pinned frame's time as an H3 cut-marker clock (MM:SS.mmm), rounded down to
// the millisecond so a cut written at it never lands after the keyframe.
function formatMiniMaxH3KeyframeClock(frameIndex) {
  const millis = Math.floor((frameIndex * 1000) / MINIMAX_H3_FRAME_GRID.fps);
  const minutes = String(Math.floor(millis / 60000)).padStart(2, '0');
  const seconds = String(Math.floor((millis % 60000) / 1000)).padStart(2, '0');
  return `${minutes}:${seconds}.${String(millis % 1000).padStart(3, '0')}`;
}

// `--keyframe <image>@<seconds>`: the last "@" separates the time, so a path or
// URL that itself contains "@" still parses. A trailing "s" is accepted.
function parseKeyframeFlagValue(raw, flag = '--keyframe') {
  const text = String(raw ?? '').trim();
  const at = text.lastIndexOf('@');
  const imagePart = at > 0 ? text.slice(0, at).trim() : '';
  const timeMatch = at > 0 ? /^(\d+(?:\.\d+)?|\.\d+)s?$/i.exec(text.slice(at + 1).trim()) : null;
  if (!imagePart || !timeMatch) {
    fatalCliError(
      `${flag} takes <image>@<seconds>: the image, then when the video lands on it (got "${text}").`,
      {
        code: 'INVALID_ARGUMENT',
        details: { flag, value: text },
        hint: `Example: ${flag} ./turn.png@3.5 pins turn.png 3.5 seconds into the clip. Repeat ${flag} for up to ${MINIMAX_H3_MAX_KEYFRAMES} keyframes.`
      }
    );
  }
  return { image: expandHomePath(imagePart), seconds: Number(timeMatch[1]) };
}

const LTX23_10EROS_FIXED_SETTINGS = Object.freeze({
  steps: 9,
  guidance: 1,
  sampler: 'euler_ancestral',
  scheduler: 'manual_sigmas',
  requiresDisabledSafetyFilter: true
});
const DR34ML4Y_LORA_ID = 'dr34ml4y-v3';
const DR34ML4Y_DEFAULT_STRENGTH = 1.0;
const DR34ML4Y_SUPPORTED_MODEL_IDS = new Set([
  'ltx23-22b-fp8_i2v',
  'ltx23-22b-fp8_i2v_dev',
  LTX23_10EROS_MODEL_ID
]);

function resolveSkillVideoModelAlias(
  modelId,
  workflow = null,
  hasStartFrame = false,
  hasEndFrame = false,
) {
  const normalized = String(modelId || '').trim().toLowerCase();
  // Mini Uncensored first: "Uncensored Seedance Mini" must never read as 2.5 Uncensored.
  if (isSeedanceMiniUncensoredModelSelectionLocal(normalized)) return SEEDANCE_MINI_UNCENSORED_MODEL_ID;
  const normalizedSeedance = normalizeSeedanceModelSelectionLocal(normalized);
  if (SEEDANCE_26_FLASH_UNCENSORED_MODEL_SELECTIONS.has(normalizedSeedance)) return SEEDANCE_26_FLASH_UNCENSORED_MODEL_ID;
  if (SEEDANCE_26_FLASH_MODEL_SELECTIONS.has(normalizedSeedance)) return SEEDANCE_26_FLASH_MODEL_ID;
  if (SEEDANCE_26_UNCENSORED_MODEL_SELECTIONS.has(normalizedSeedance)) return SEEDANCE_26_UNCENSORED_MODEL_ID;
  if (SEEDANCE_26_REGULAR_MODEL_SELECTIONS.has(normalizedSeedance)) return SEEDANCE_26_MODEL_ID;
  if (SEEDANCE_FLASH_MODEL_SELECTIONS.has(normalizedSeedance)) return 'seedance-2-5-flash';
  if (SEEDANCE_FLASH_UNCENSORED_MODEL_SELECTIONS.has(normalizedSeedance)) return 'seedance-2-5-flash-uncensored';
  if (isSeedance25UncensoredModelSelectionLocal(normalized)) return SEEDANCE_25_UNCENSORED_MODEL_ID;
  if (isWan3EnhancedModelSelectionLocal(normalized)) return WAN3_ENHANCED_MODEL_ID;
  if (isWan3ModelSelectionLocal(normalized)) return WAN3_MODEL_ID;
  if (isHappywanPrimeUncensoredModelSelectionLocal(normalized)) return HAPPYWAN_PRIME_UNCENSORED_MODEL_ID;
  if (isHappywanUncensoredModelSelectionLocal(normalized)) return HAPPYWAN_UNCENSORED_MODEL_ID;
  if (isHappywanPrimeModelSelectionLocal(normalized)) return HAPPYWAN_PRIME_MODEL_ID;
  if (isHappywanModelSelectionLocal(normalized)) return HAPPYWAN_MODEL_ID;
  if (normalized === 'ltx25' || normalized === 'ltx25-t2v') {
    const mode = ['i2v', 'a2v', 'ia2v', 'v2v'].includes(workflow) ? workflow : 't2v';
    return LTX25_DISTILLED_WORKFLOW_MODELS[mode];
  }
  if (normalized === 'ltx25-i2v') return LTX25_DISTILLED_WORKFLOW_MODELS.i2v;
  if (normalized === 'ltx25-a2v') return LTX25_DISTILLED_WORKFLOW_MODELS.a2v;
  if (normalized === 'ltx25-ia2v') return LTX25_DISTILLED_WORKFLOW_MODELS.ia2v;
  if (normalized === 'ltx25-v2v') return LTX25_DISTILLED_WORKFLOW_MODELS.v2v;
  const h3ControlResolved = resolveMiniMaxH3ControlAlias(normalized, workflow);
  if (h3ControlResolved) return h3ControlResolved;
  if (normalized === 'minimax-h3' && workflow) {
    if (workflow === 'r2v') return MINIMAX_H3_FASTH3_R2V_MODEL_ID;
    if (workflow === 'i2v') {
      return hasStartFrame && hasEndFrame
        ? 'minimax-h3-fl2va-fp8_flf2v'
        : 'minimax-h3-fl2va-fp8_i2v';
    }
    return 'minimax-h3-fl2va-fp8_t2v';
  }
  if (normalized === 'minimax-h3-t2v') {
    return 'minimax-h3-fl2va-fp8_t2v';
  }
  if (normalized === 'minimax-h3-i2v') return 'minimax-h3-fl2va-fp8_i2v';
  if (normalized === 'minimax-h3-flf2v') return 'minimax-h3-fl2va-fp8_flf2v';
  if (normalized === 'minimax-h3-r2v') return MINIMAX_H3_R2V_MODEL_ID;
  if (normalized === 'minimax-h3-r2v-turbo') return MINIMAX_H3_R2V_TURBO_MODEL_ID;
  if (normalized === 'minimax-h3-turbo' && workflow) {
    if (workflow === 'r2v') {
      return MINIMAX_H3_R2V_TURBO_MODEL_ID;
    }
    if (workflow === 'i2v') {
      return hasStartFrame && hasEndFrame
        ? 'minimax-h3-fl2va-fp8_flf2v_turbo'
        : 'minimax-h3-fl2va-fp8_i2v_turbo';
    }
    return 'minimax-h3-fl2va-fp8_t2v_turbo';
  }
  if (normalized === 'minimax-h3-t2v-turbo') {
    return 'minimax-h3-fl2va-fp8_t2v_turbo';
  }
  if (normalized === 'minimax-h3-i2v-turbo') {
    return 'minimax-h3-fl2va-fp8_i2v_turbo';
  }
  if (normalized === 'minimax-h3-flf2v-turbo') {
    return 'minimax-h3-fl2va-fp8_flf2v_turbo';
  }
  if (normalized === 'minimax-h3-fasth3-turbo' && workflow) {
    if (workflow === 'r2v') {
      return MINIMAX_H3_FASTH3_R2V_MODEL_ID;
    }
    if (workflow === 'i2v') {
      return hasStartFrame && hasEndFrame
        ? 'minimax-h3-fastvideo-int8_flf2v_turbo'
        : 'minimax-h3-fastvideo-int8_i2v_turbo';
    }
    if (workflow === 'ia2v') {
      return hasEndFrame
        ? 'minimax-h3-fastvideo-int8_flfa2v_turbo'
        : 'minimax-h3-fastvideo-int8_ia2v_turbo';
    }
    if (workflow === 'a2v') return 'minimax-h3-fastvideo-int8_a2v_turbo';
    return 'minimax-h3-fastvideo-int8_t2v_turbo';
  }
  if (MINIMAX_H3_AUDIO_GUIDE_SELECTORS.has(normalized)) {
    return MINIMAX_H3_AUDIO_GUIDE_SELECTORS.get(normalized);
  }
  if (normalized === 'minimax-h3-fasth3-t2v-turbo') {
    return 'minimax-h3-fastvideo-int8_t2v_turbo';
  }
  if (normalized === 'minimax-h3-fasth3-i2v-turbo') {
    return 'minimax-h3-fastvideo-int8_i2v_turbo';
  }
  if (normalized === 'minimax-h3-fasth3-flf2v-turbo') {
    return 'minimax-h3-fastvideo-int8_flf2v_turbo';
  }
  if (normalized === 'minimax-h3-fasth3-turbo-2stage' && workflow) {
    if (workflow === 'r2v') {
      return MINIMAX_H3_FASTH3_R2V_TWO_STAGE_MODEL_ID;
    }
    if (workflow === 'i2v') {
      return hasStartFrame && hasEndFrame
        ? 'minimax-h3-fastvideo-int8_flf2v_turbo_2stage'
        : 'minimax-h3-fastvideo-int8_i2v_turbo_2stage';
    }
    if (workflow === 'ia2v') {
      return hasEndFrame
        ? 'minimax-h3-fastvideo-int8_flfa2v_turbo_2stage'
        : 'minimax-h3-fastvideo-int8_ia2v_turbo_2stage';
    }
    if (workflow === 'a2v') return 'minimax-h3-fastvideo-int8_a2v_turbo_2stage';
    return 'minimax-h3-fastvideo-int8_t2v_turbo_2stage';
  }
  if (normalized === 'minimax-h3-fasth3-t2v-turbo-2stage') {
    return 'minimax-h3-fastvideo-int8_t2v_turbo_2stage';
  }
  if (normalized === 'minimax-h3-fasth3-i2v-turbo-2stage') {
    return 'minimax-h3-fastvideo-int8_i2v_turbo_2stage';
  }
  if (normalized === 'minimax-h3-fasth3-flf2v-turbo-2stage') {
    return 'minimax-h3-fastvideo-int8_flf2v_turbo_2stage';
  }
  if (normalized === 'minimax-h3-balanced' && workflow) {
    if (workflow === 'r2v') {
      return MINIMAX_H3_R2V_BALANCED_MODEL_ID;
    }
    if (workflow === 'i2v') {
      return hasStartFrame && hasEndFrame
        ? 'minimax-h3-fl2va-fp8_flf2v_balanced'
        : 'minimax-h3-fl2va-fp8_i2v_balanced';
    }
    return 'minimax-h3-fl2va-fp8_t2v_balanced';
  }
  if (normalized === 'minimax-h3-t2v-balanced') {
    return 'minimax-h3-fl2va-fp8_t2v_balanced';
  }
  if (normalized === 'minimax-h3-i2v-balanced') {
    return 'minimax-h3-fl2va-fp8_i2v_balanced';
  }
  if (normalized === 'minimax-h3-flf2v-balanced') {
    return 'minimax-h3-fl2va-fp8_flf2v_balanced';
  }
  if (normalized === 'minimax-h3-r2v-balanced') {
    return MINIMAX_H3_R2V_BALANCED_MODEL_ID;
  }
  if (normalized === MINIMAX_H3_R2V_SINGULARITY_V3_SELECTOR || normalized === MINIMAX_H3_R2V_SINGULARITY_V3_MODEL_ID) {
    return MINIMAX_H3_R2V_SINGULARITY_V3_MODEL_ID;
  }
  if (
    normalized === MINIMAX_H3_R2V_SINGULARITY_V3_TWO_STAGE_SELECTOR
    || normalized === MINIMAX_H3_R2V_SINGULARITY_V3_TWO_STAGE_MODEL_ID
  ) {
    return MINIMAX_H3_R2V_SINGULARITY_V3_TWO_STAGE_MODEL_ID;
  }
  if (normalized === MINIMAX_H3_R2V_PRISM_SELECTOR || normalized === MINIMAX_H3_R2V_PRISM_MODEL_ID) {
    return MINIMAX_H3_R2V_PRISM_MODEL_ID;
  }
  if (normalized === MINIMAX_H3_R2V_PRISM_TWO_STAGE_SELECTOR || normalized === MINIMAX_H3_R2V_PRISM_TWO_STAGE_MODEL_ID) {
    return MINIMAX_H3_R2V_PRISM_TWO_STAGE_MODEL_ID;
  }
  if (normalized === 'minimax-h3-r2v-2stage') return MINIMAX_H3_R2V_TWO_STAGE_MODEL_ID;
  if (normalized === 'minimax-h3-r2v-balanced-2stage') return MINIMAX_H3_R2V_BALANCED_TWO_STAGE_MODEL_ID;
  if (normalized === 'minimax-h3-fasth3-r2v-turbo') return MINIMAX_H3_FASTH3_R2V_MODEL_ID;
  if (normalized === 'minimax-h3-fasth3-r2v-turbo-2stage') return MINIMAX_H3_FASTH3_R2V_TWO_STAGE_MODEL_ID;
  return normalized === '10eros' || normalized === 'ltx23-eros'
    ? LTX23_10EROS_MODEL_ID
    : modelId;
}

function isMiniMaxH3Model(modelId) {
  return MINIMAX_H3_MODEL_IDS.has(String(modelId || '').trim().toLowerCase());
}

function isMiniMaxH3TurboModel(modelId) {
  return MINIMAX_H3_TURBO_MODEL_IDS.has(String(modelId || '').trim().toLowerCase());
}

function isMiniMaxH3TwoStageModel(modelId) {
  const normalized = String(modelId || '').trim().toLowerCase();
  return isMinimaxH3TwoStageModelId(modelId)
    || MINIMAX_H3_AUDIO_GUIDE_TWO_STAGE_SELECTIONS.has(normalized)
    || MINIMAX_H3_FASTH3_R2V_TWO_STAGE_SELECTIONS.has(normalized)
    || MINIMAX_H3_R2V_SINGULARITY_V3_TWO_STAGE_SELECTIONS.has(normalized)
    || MINIMAX_H3_R2V_PRISM_TWO_STAGE_SELECTIONS.has(normalized);
}

function isMiniMaxH3FastH3R2vModel(modelId) {
  const normalized = String(modelId || '').trim().toLowerCase();
  return normalized === MINIMAX_H3_FASTH3_R2V_MODEL_ID || normalized === MINIMAX_H3_FASTH3_R2V_TWO_STAGE_MODEL_ID;
}

function isMiniMaxH3AudioGuideModel(modelId) {
  return MINIMAX_H3_AUDIO_GUIDE_MODEL_IDS.has(String(modelId || '').trim().toLowerCase());
}

// The two-stage canvas depends only on the delivered class and the source
// aspect, never on the inputs, so each audio mode sizes like the frame mode
// with the same images (the pinned Intelligence Client sizes only those).
const MINIMAX_H3_TWO_STAGE_CANVAS_MODE = Object.freeze({ ia2v: 'i2v', flfa2v: 'flf2v', a2v: 't2v' });

/**
 * The FastH3 Two-Stage canvas for a source of this size: the Intelligence Client
 * turns the requested delivered class (720, 1080, or 1440/2K; undefined is 2K)
 * into a 384, 544 or 768 short edge in the source's aspect (or aspectRatio's).
 */
function miniMaxH3TwoStageCanvas(modelId, deliveredClass, sourceWidth, sourceHeight, aspectRatio) {
  const mode = miniMaxH3ModeFromModelId(modelId);
  // Ref2VA Two-Stage has its own size table entries with the same 384/544/768 canvases.
  const selector = mode === 'r2v'
    ? miniMaxH3R2vTwoStageSelector(modelId)
    : `minimax-h3-fasth3-${MINIMAX_H3_TWO_STAGE_CANVAS_MODE[mode] || mode}-turbo-2stage`;
  return calculateSharedVideoDimensions(sourceWidth, sourceHeight, deliveredClass, selector, aspectRatio || undefined);
}

/**
 * Dimension rules that keep a pre-resized reference on the two-stage canvas, so
 * the resize cannot grow the clip into a larger, pricier delivered class.
 */
function miniMaxH3TwoStageReferenceRules(rules, canvas) {
  return {
    ...rules,
    maxDimension: Math.min(rules.maxDimension, Math.max(canvas.width, canvas.height)),
    maxPixels: canvas.width * canvas.height
  };
}

function isMiniMaxH3R2vModel(modelId) {
  const normalized = String(modelId || '').trim().toLowerCase();
  return normalized === MINIMAX_H3_R2V_MODEL_ID
    || normalized === MINIMAX_H3_R2V_TURBO_MODEL_ID
    || normalized === MINIMAX_H3_R2V_BALANCED_MODEL_ID
    || normalized === MINIMAX_H3_R2V_SINGULARITY_V3_MODEL_ID
    || normalized === MINIMAX_H3_R2V_SINGULARITY_V3_TWO_STAGE_MODEL_ID
    || normalized === MINIMAX_H3_R2V_PRISM_MODEL_ID
    || normalized === MINIMAX_H3_R2V_PRISM_TWO_STAGE_MODEL_ID
    || normalized === MINIMAX_H3_R2V_TWO_STAGE_MODEL_ID
    || normalized === MINIMAX_H3_R2V_BALANCED_TWO_STAGE_MODEL_ID
    || isMiniMaxH3FastH3R2vModel(normalized);
}

// The Intelligence Client selector for a Ref2VA Two-Stage selector or id. FastH3
// Reference Two-Stage, Singularity V3 Two-Stage, and Prism Two-Stage render the
// same 384/544/768 px canvases, so they size on the Balanced table until the
// pinned client carries their own size-table entries.
function miniMaxH3R2vTwoStageSelector(modelId) {
  const normalized = String(modelId || '').trim().toLowerCase();
  return normalized === 'minimax-h3-r2v-balanced-2stage'
    || normalized === MINIMAX_H3_R2V_BALANCED_TWO_STAGE_MODEL_ID
    || MINIMAX_H3_FASTH3_R2V_TWO_STAGE_SELECTIONS.has(normalized)
    || MINIMAX_H3_R2V_SINGULARITY_V3_TWO_STAGE_SELECTIONS.has(normalized)
    || MINIMAX_H3_R2V_PRISM_TWO_STAGE_SELECTIONS.has(normalized)
    ? 'minimax-h3-r2v-balanced-2stage'
    : 'minimax-h3-r2v-2stage';
}

// MiniMax H3 Singularity V3 or Prism (V2) (one- or two-stage) by selector or
// worker id: the filter-off R2V models that require --no-filter.
function isMiniMaxH3SingularityV3SelectionLocal(modelId) {
  return isMinimaxH3SingularityV3ModelId(modelId);
}

function isMiniMaxH3PrismSelectionLocal(modelId) {
  return isMinimaxH3PrismModelId(modelId);
}

function isMiniMaxH3FilterOffSelectionLocal(modelId) {
  return isMinimaxH3FilterOffModelId(modelId);
}

function miniMaxH3FilterOffDisplayName(modelId) {
  return isMiniMaxH3SingularityV3SelectionLocal(modelId)
    ? 'MiniMax H3 Singularity V3'
    : 'MiniMax H3 Prism';
}

function miniMaxH3FilterOffRetrySelector(modelId) {
  const twoStage = isMiniMaxH3TwoStageModel(modelId);
  if (isMiniMaxH3SingularityV3SelectionLocal(modelId)) {
    return twoStage
      ? MINIMAX_H3_R2V_SINGULARITY_V3_TWO_STAGE_SELECTOR
      : MINIMAX_H3_R2V_SINGULARITY_V3_SELECTOR;
  }
  return twoStage
    ? MINIMAX_H3_R2V_PRISM_TWO_STAGE_SELECTOR
    : MINIMAX_H3_R2V_PRISM_SELECTOR;
}

function isMiniMaxH3R2vTurboSelectionLocal(modelId, workflow = null) {
  const normalized = String(modelId || '').trim().toLowerCase();
  return normalized === 'minimax-h3-r2v-turbo'
    || normalized === MINIMAX_H3_R2V_TURBO_MODEL_ID
    || (normalized === 'minimax-h3-turbo' && workflow === 'r2v');
}

function isMiniMaxH3FastH3TurboSelectionLocal(modelId) {
  const normalized = String(modelId || '').trim().toLowerCase();
  return normalized === 'minimax-h3-fasth3-turbo'
    || normalized === 'minimax-h3-fasth3-t2v-turbo'
    || normalized === 'minimax-h3-fasth3-i2v-turbo'
    || normalized === 'minimax-h3-fasth3-flf2v-turbo'
    || normalized === 'minimax-h3-fasth3-turbo-2stage'
    || normalized === 'minimax-h3-fasth3-t2v-turbo-2stage'
    || normalized === 'minimax-h3-fasth3-i2v-turbo-2stage'
    || normalized === 'minimax-h3-fasth3-flf2v-turbo-2stage'
    || MINIMAX_H3_AUDIO_GUIDE_SELECTORS.has(normalized)
    || MINIMAX_H3_FASTH3_TURBO_MODEL_IDS.has(normalized);
}

// An explicit FastH3 audio-guide selector or id, or a FastH3 family selector
// that --ref-audio turns into one. Used before the workflow is resolved.
function isMiniMaxH3AudioGuideSelectionLocal(modelId, hasReferenceAudio) {
  const normalized = String(modelId || '').trim().toLowerCase();
  return MINIMAX_H3_AUDIO_GUIDE_SELECTORS.has(normalized)
    || isMiniMaxH3AudioGuideModel(normalized)
    || (
      Boolean(hasReferenceAudio)
      && (normalized === 'minimax-h3-fasth3-turbo' || normalized === 'minimax-h3-fasth3-turbo-2stage')
    );
}

function isMiniMaxH3ModelSelectionLocal(modelId) {
  const normalized = String(modelId || '').trim().toLowerCase();
  return normalized === 'minimax-h3'
    || normalized === 'minimax-h3-t2v'
    || normalized === 'minimax-h3-i2v'
    || normalized === 'minimax-h3-flf2v'
    || normalized === 'minimax-h3-r2v'
    || normalized === 'minimax-h3-turbo'
    || normalized === 'minimax-h3-t2v-turbo'
    || normalized === 'minimax-h3-i2v-turbo'
    || normalized === 'minimax-h3-flf2v-turbo'
    || normalized === 'minimax-h3-r2v-turbo'
    || normalized === 'minimax-h3-fasth3-turbo'
    || normalized === 'minimax-h3-fasth3-t2v-turbo'
    || normalized === 'minimax-h3-fasth3-i2v-turbo'
    || normalized === 'minimax-h3-fasth3-flf2v-turbo'
    || normalized === 'minimax-h3-fasth3-turbo-2stage'
    || normalized === 'minimax-h3-fasth3-t2v-turbo-2stage'
    || normalized === 'minimax-h3-fasth3-i2v-turbo-2stage'
    || normalized === 'minimax-h3-fasth3-flf2v-turbo-2stage'
    || MINIMAX_H3_AUDIO_GUIDE_SELECTORS.has(normalized)
    || normalized === 'minimax-h3-balanced'
    || normalized === 'minimax-h3-t2v-balanced'
    || normalized === 'minimax-h3-i2v-balanced'
    || normalized === 'minimax-h3-flf2v-balanced'
    || normalized === 'minimax-h3-r2v-balanced'
    || normalized === MINIMAX_H3_R2V_SINGULARITY_V3_SELECTOR
    || normalized === MINIMAX_H3_R2V_SINGULARITY_V3_TWO_STAGE_SELECTOR
    || normalized === MINIMAX_H3_R2V_PRISM_SELECTOR
    || normalized === MINIMAX_H3_R2V_PRISM_TWO_STAGE_SELECTOR
    || normalized === 'minimax-h3-r2v-2stage'
    || normalized === 'minimax-h3-r2v-balanced-2stage'
    || normalized === 'minimax-h3-fasth3-r2v-turbo'
    || normalized === 'minimax-h3-fasth3-r2v-turbo-2stage'
    || resolveMiniMaxH3ControlAlias(normalized, 'v2v') !== null
    || isMiniMaxH3Model(normalized);
}

function isMiniMaxH3TurboModelSelectionLocal(modelId) {
  const normalized = String(modelId || '').trim().toLowerCase();
  return normalized === 'minimax-h3-turbo'
    || normalized === 'minimax-h3-t2v-turbo'
    || normalized === 'minimax-h3-i2v-turbo'
    || normalized === 'minimax-h3-flf2v-turbo'
    || normalized === 'minimax-h3-r2v-turbo'
    || normalized === 'minimax-h3-fasth3-turbo'
    || normalized === 'minimax-h3-fasth3-t2v-turbo'
    || normalized === 'minimax-h3-fasth3-i2v-turbo'
    || normalized === 'minimax-h3-fasth3-flf2v-turbo'
    || normalized === 'minimax-h3-fasth3-turbo-2stage'
    || normalized === 'minimax-h3-fasth3-t2v-turbo-2stage'
    || normalized === 'minimax-h3-fasth3-i2v-turbo-2stage'
    || normalized === 'minimax-h3-fasth3-flf2v-turbo-2stage'
    || MINIMAX_H3_AUDIO_GUIDE_SELECTORS.has(normalized)
    || isMiniMaxH3TurboModel(normalized);
}

function miniMaxH3ModeFromModelId(modelId) {
  const normalized = String(modelId || '').trim().toLowerCase();
  if (normalized === 'minimax-h3-t2v') return 't2v';
  if (normalized === 'minimax-h3-i2v') return 'i2v';
  if (normalized === 'minimax-h3-flf2v') return 'flf2v';
  if (normalized === 'minimax-h3-r2v') return 'r2v';
  if (normalized === 'minimax-h3-t2v-turbo') return 't2v';
  if (normalized === 'minimax-h3-i2v-turbo') return 'i2v';
  if (normalized === 'minimax-h3-flf2v-turbo') return 'flf2v';
  if (normalized === 'minimax-h3-r2v-turbo') return 'r2v';
  if (normalized === 'minimax-h3-fasth3-t2v-turbo') return 't2v';
  if (normalized === 'minimax-h3-fasth3-i2v-turbo') return 'i2v';
  if (normalized === 'minimax-h3-fasth3-flf2v-turbo') return 'flf2v';
  if (normalized === 'minimax-h3-fasth3-t2v-turbo-2stage') return 't2v';
  if (normalized === 'minimax-h3-fasth3-i2v-turbo-2stage') return 'i2v';
  if (normalized === 'minimax-h3-fasth3-flf2v-turbo-2stage') return 'flf2v';
  if (normalized === 'minimax-h3-t2v-balanced') return 't2v';
  if (normalized === 'minimax-h3-i2v-balanced') return 'i2v';
  if (normalized === 'minimax-h3-flf2v-balanced') return 'flf2v';
  if (normalized === 'minimax-h3-r2v-balanced') return 'r2v';
  if (normalized === MINIMAX_H3_R2V_SINGULARITY_V3_SELECTOR) return 'r2v';
  if (normalized === MINIMAX_H3_R2V_SINGULARITY_V3_TWO_STAGE_SELECTOR) return 'r2v';
  if (normalized === MINIMAX_H3_R2V_PRISM_SELECTOR) return 'r2v';
  if (normalized === MINIMAX_H3_R2V_PRISM_TWO_STAGE_SELECTOR) return 'r2v';
  if (normalized === 'minimax-h3-r2v-2stage') return 'r2v';
  if (normalized === 'minimax-h3-r2v-balanced-2stage') return 'r2v';
  if (normalized === 'minimax-h3-fasth3-r2v-turbo') return 'r2v';
  if (normalized === 'minimax-h3-fasth3-r2v-turbo-2stage') return 'r2v';
  if (MINIMAX_H3_AUDIO_GUIDE_SELECTORS.has(normalized)) {
    return MINIMAX_H3_MODEL_MODES.get(MINIMAX_H3_AUDIO_GUIDE_SELECTORS.get(normalized));
  }
  return MINIMAX_H3_MODEL_MODES.get(normalized) || null;
}

// The FastH3 audio-guide selector that takes the audio the user supplied to an
// H3 mode without an audio input, picked by the frame images supplied alongside
// it (the Socket names the same substitute for such a request).
function miniMaxH3AudioGuideSelectorFor(modelId, hasStartFrame, hasEndFrame) {
  const mode = hasEndFrame ? 'flfa2v' : hasStartFrame ? 'ia2v' : 'a2v';
  return `minimax-h3-fasth3-${mode}-turbo${isMiniMaxH3TwoStageModel(modelId) ? '-2stage' : ''}`;
}

function normalizeMultiAngleValue(value, aliases, allowedKeys, label) {
  if (!value) return null;
  const normalized = value.toLowerCase().replace(/_/g, '-').replace(/\s+/g, ' ').trim();
  const aliased = aliases.get(normalized) || normalized;
  if (!allowedKeys.includes(aliased)) {
    fatalCliError(`Invalid ${label} "${value}".`, {
      code: 'INVALID_ARGUMENT',
      details: { field: label, value, allowed: allowedKeys }
    });
  }
  return aliased;
}

function buildMultiAnglePrompt({ azimuth, elevation, distance, description }) {
  const azimuthPrompt = MULTI_ANGLE_AZIMUTHS.find((a) => a.key === azimuth)?.prompt;
  const elevationPrompt = MULTI_ANGLE_ELEVATIONS.find((e) => e.key === elevation)?.prompt;
  const distancePrompt = MULTI_ANGLE_DISTANCES.find((d) => d.key === distance)?.prompt;
  const parts = ['<sks>', azimuthPrompt, elevationPrompt, distancePrompt].filter(Boolean);
  if (description) parts.push(description);
  return parts.join(' ');
}

function normalizeVideoControlNetName(value) {
  if (!value) return null;
  const normalized = String(value).trim().toLowerCase().replace(/_/g, '-');
  return normalized || null;
}

function normalizeOutpaintPositionValue(value) {
  if (!value) return null;
  const normalized = String(value).trim().toLowerCase().replace(/_/g, '-');
  return OUTPAINT_POSITION_SET.has(normalized) ? normalized : null;
}

function parseOutpaintAspectRatio(value) {
  if (!value) return null;
  const match = String(value).trim().match(/^(\d+(?:\.\d+)?)\s*[:x/]\s*(\d+(?:\.\d+)?)$/i);
  if (!match) return null;
  const width = Number(match[1]);
  const height = Number(match[2]);
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) return null;
  return width / height;
}

function isLtxV2VModelId(modelId) {
  return isLtxFamilyModel(modelId) && inferVideoWorkflowFromModel(modelId) === 'v2v';
}

function isLtx23ModelId(modelId) {
  return getSharedModelDefaults(modelId)?.family === 'ltx23';
}

function isLtx25ModelId(modelId) {
  return getSharedModelDefaults(modelId)?.family === 'ltx25';
}

function isLtxFamilyModel(modelId) {
  return isLtx2Model(modelId);
}

function ltx25WorkflowFromModelSelection(modelId) {
  const normalized = String(modelId || '').trim().toLowerCase();
  const exact = normalized.match(/^ltx25-22b-int8_(t2v|i2v|a2v|ia2v|v2v)_(?:distilled|dev)$/);
  if (exact) return exact[1];
  const alias = normalized.match(/^ltx25-(t2v|i2v|a2v|ia2v|v2v)$/);
  return alias ? alias[1] : null;
}

function upgradeBuiltInLtx23Default(modelId, workflow) {
  const normalized = String(modelId || '').trim().toLowerCase();
  const match = normalized.match(/^ltx23-22b-fp8_(t2v|i2v|a2v|ia2v|v2v)_(distilled|dev)$/);
  if (!match) return modelId;
  const mode = ['t2v', 'i2v', 'a2v', 'ia2v', 'v2v'].includes(workflow) ? workflow : match[1];
  return `ltx25-22b-int8_${mode}_${match[2]}`;
}

function isLtxI2vTransitionModelId(modelId) {
  return (
    !!modelId &&
    modelId !== LTX23_10EROS_MODEL_ID &&
    isLtx23ModelId(modelId) &&
    /_i2v(_|$)/.test(modelId)
  );
}

function applyLtxTransitionLora(projectConfig, modelId, hasStartFrame, hasEndFrame) {
  if (!hasStartFrame || !hasEndFrame || !isLtxI2vTransitionModelId(modelId)) {
    return;
  }
  const loras = Array.isArray(projectConfig.loras) ? [...projectConfig.loras] : [];
  const loraStrengths = Array.isArray(projectConfig.loraStrengths) ? [...projectConfig.loraStrengths] : [];
  if (!loras.includes(LTX_TRANSITION_LORA_ID)) {
    loras.push(LTX_TRANSITION_LORA_ID);
    loraStrengths.push(LTX_TRANSITION_DEFAULT_STRENGTH);
  }
  projectConfig.loras = loras;
  projectConfig.loraStrengths = loraStrengths;
  const prompt = String(projectConfig.positivePrompt || '');
  if (!new RegExp(`\\b${LTX_TRANSITION_TRIGGER}\\b`, 'i').test(prompt)) {
    projectConfig.positivePrompt = prompt ? `${prompt}, ${LTX_TRANSITION_TRIGGER}` : LTX_TRANSITION_TRIGGER;
  }
}

function computeOutpaintCanvas(sourceWidth, sourceHeight, aspectRatioArg, position, rules = DEFAULT_VIDEO_DIMENSION_RULES) {
  const step = rules.dimensionMultiple || DEFAULT_VIDEO_DIMENSION_RULES.dimensionMultiple;
  const minD = rules.minDimension || DEFAULT_VIDEO_DIMENSION_RULES.minDimension;
  const maxD = rules.maxDimension || DEFAULT_VIDEO_DIMENSION_RULES.maxDimension;
  let srcW = Number.isFinite(sourceWidth) && sourceWidth > 0 ? sourceWidth : 1920;
  let srcH = Number.isFinite(sourceHeight) && sourceHeight > 0 ? sourceHeight : 1088;
  if (srcW > maxD || srcH > maxD) {
    const scale = Math.min(maxD / srcW, maxD / srcH);
    srcW *= scale;
    srcH *= scale;
  }

  let targetW = srcW;
  let targetH = srcH;
  const parsedAspect = parseOutpaintAspectRatio(aspectRatioArg);
  if (parsedAspect) {
    const srcAspect = srcW / srcH;
    if (parsedAspect > srcAspect) targetW = srcH * parsedAspect;
    else if (parsedAspect < srcAspect) targetH = srcW / parsedAspect;
  } else {
    const factor = 1.5;
    if (position === 'left' || position === 'right') targetW = srcW * factor;
    else if (position === 'top' || position === 'bottom') targetH = srcH * factor;
    else {
      targetW = srcW * factor;
      targetH = srcH * factor;
    }
  }

  const snapUp = (value) => Math.ceil(value / step) * step;
  let width = Math.min(maxD, Math.max(minD, snapUp(targetW)));
  let height = Math.min(maxD, Math.max(minD, snapUp(targetH)));
  width = Math.max(width, Math.min(maxD, snapUp(srcW)));
  height = Math.max(height, Math.min(maxD, snapUp(srcH)));
  return { width, height };
}

function computeSourceAspectCanvas(sourceWidth, sourceHeight, rules = DEFAULT_VIDEO_DIMENSION_RULES, targetResolution = null) {
  const step = rules.dimensionMultiple || DEFAULT_VIDEO_DIMENSION_RULES.dimensionMultiple;
  const minD = rules.minDimension || DEFAULT_VIDEO_DIMENSION_RULES.minDimension;
  const maxD = rules.maxDimension || DEFAULT_VIDEO_DIMENSION_RULES.maxDimension;
  let width = Number.isFinite(sourceWidth) && sourceWidth > 0 ? sourceWidth : 1920;
  let height = Number.isFinite(sourceHeight) && sourceHeight > 0 ? sourceHeight : 1088;
  if (Number.isFinite(targetResolution) && targetResolution > 0) {
    const roundedTarget = Math.max(minD, Math.round(targetResolution / step) * step);
    if (width <= height) {
      height = Math.round((height * roundedTarget) / width / step) * step;
      width = roundedTarget;
    } else {
      width = Math.round((width * roundedTarget) / height / step) * step;
      height = roundedTarget;
    }
  }
  if (width > maxD || height > maxD) {
    const scale = Math.min(maxD / width, maxD / height);
    width *= scale;
    height *= scale;
  }
  if (width < minD || height < minD) {
    const scale = Math.max(minD / width, minD / height);
    width *= scale;
    height *= scale;
  }
  return {
    width: Math.max(minD, Math.min(maxD, Math.round(width / step) * step)),
    height: Math.max(minD, Math.min(maxD, Math.round(height / step) * step))
  };
}

function loadOpenClawPluginConfig() {
  const openclawPluginConfig = getEnv('OPENCLAW_PLUGIN_CONFIG');
  if (openclawPluginConfig) {
    try {
      return JSON5.parse(openclawPluginConfig);
    } catch (e) {
      // Warn (don't crash): a malformed inline config silently dropping all the
      // user's defaults is a confusing trap.
      console.error(`Warning: OPENCLAW_PLUGIN_CONFIG is not valid JSON5 (${e?.message || e}); ignoring it and using defaults.`);
      return null;
    }
  }
  if (!existsSync(OPENCLAW_CONFIG_PATH)) return null;
  try {
    const raw = readFileSync(OPENCLAW_CONFIG_PATH, 'utf8');
    const parsed = JSON5.parse(raw);
    return parsed?.plugins?.entries?.['sogni-creative-agent-skill']?.config || null;
  } catch (e) {
    console.error(`Warning: could not parse ${OPENCLAW_CONFIG_PATH} (${e?.message || e}); ignoring it and using defaults.`);
    return null;
  }
}

// ---------------------------------------------------------------------------
// Prompt guides: `sogni-agent prompt-guide [model] [--mode <mode>] [--json]`
// prints the prompt rules Sogni's own writers use for a model and mode
// (@sogni-ai/sogni-intelligence-client/prompt-guides), so an agent can read
// them before writing the prompt itself. The model is resolved the way -m is,
// by model id only; nothing here reads prompt text. No API call, no credentials.
// ---------------------------------------------------------------------------
const PROMPT_GUIDE_USAGE = 'sogni-agent prompt-guide <model> [--mode <mode>] [--json]';

function promptGuideCatalog() {
  return Object.entries(MODEL_PROMPT_GUIDES).filter(([family]) => !isHappyHorseModelSelectionLocal(family)).map(([family, modes]) => ({
    family,
    modes: Object.keys(modes),
    models: [...new Set(Object.values(modes).flatMap((guide) => guide.models))],
  }));
}

function formatPromptGuideCatalog() {
  const lines = [
    `Usage: ${PROMPT_GUIDE_USAGE}`,
    "Prints the prompt rules Sogni's own writers use for a model, to read before you write its prompt. Free and offline.",
    '',
  ];
  for (const { family, modes, models } of promptGuideCatalog()) {
    lines.push(family, `  modes:  ${modes.join(', ')}`, `  models: ${models.join(', ')}`);
  }
  return lines.join('\n');
}

// The CLI resolves -m against the run's workflow and frames: with a workflow,
// `wan22` t2v/i2v renders on LTX 2.5, and bare tier selectors such as
// `minimax-h3-balanced` resolve only with one. A guide mode names both. With no
// mode, a run with no media attached is t2v.
const PROMPT_GUIDE_MODE_WORKFLOWS = Object.freeze({
  t2v: ['t2v', false, false],
  extend: ['t2v', false, false],
  i2v: ['i2v', true, false],
  'i2v-keyframes': ['i2v', true, false],
  l2v: ['i2v', false, true],
  flf: ['i2v', true, true],
  flf2v: ['i2v', true, true],
  r2v: ['r2v', false, false],
  v2v: ['v2v', false, false],
  a2v: ['a2v', false, false],
  'a2v-keyframes': ['a2v', false, false],
  ia2v: ['ia2v', true, false],
  flfa2v: ['ia2v', true, true],
  s2v: ['s2v', true, false],
  'animate-move': ['animate-move', true, false],
  'animate-replace': ['animate-replace', true, false],
});

// Every guide mode, in registry order, for listing what one -m value supports.
const PROMPT_GUIDE_MODES = [...new Set(Object.values(MODEL_PROMPT_GUIDES).flatMap((modes) => Object.keys(modes)))];

// The guide for a -m value and mode, resolved in the CLI's own order: its video
// selectors for that workflow, then its image selector normalization. The model
// id decides; nothing reads prompt text.
function resolvePromptGuide(model, mode) {
  if (isHappyHorseModelSelectionLocal(model)) return null;
  const [workflow, hasStartFrame, hasEndFrame] = mode
    ? (PROMPT_GUIDE_MODE_WORKFLOWS[mode] || [])
    : PROMPT_GUIDE_MODE_WORKFLOWS.t2v;
  const video = resolveVideoModelAlias(
    resolveSkillVideoModelAlias(model, workflow ?? null, Boolean(hasStartFrame), Boolean(hasEndFrame)),
    workflow
  );
  const image = normalizeSeedreamModelAlias(normalizeGptImageModelAlias(model));
  const seedTts = isSeedTtsModel(model) ? SEED_TTS_MODEL_ID : null;
  const seedAudio = resolveSeedAudioModel(model);
  const candidates = seedTts
    ? [seedTts]
    : seedAudio
      ? [seedAudio]
      : isSeedreamImageModel(image) ? [image] : [video, image];
  if (isHappywanUncensoredModelLocal(video)) {
    candidates.push(HAPPYWAN_MODEL_ID);
  }
  if (isKrea2EditV2PromptGuideSelector(image)) {
    candidates.push(KREA2_IDENTITY_EDIT_MODEL_ID);
  }
  for (const resolvedModel of new Set(candidates)) {
    const guide = getModelPromptGuide(resolvedModel, mode || undefined);
    if (guide) return { guide, resolvedModel };
  }
  return null;
}

function runPromptGuideAction(argv) {
  let model = null;
  let mode = null;
  let showCatalog = false;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--mode') {
      mode = requireFlagValue(argv, i, arg).trim().toLowerCase();
      i++;
    } else if (arg === '-m' || arg === '--model') {
      model = requireFlagValue(argv, i, arg).trim();
      i++;
    } else if (arg === '--json' || arg === '--no-update-check') {
      // --json is read from the raw argv (JSON_ERROR_MODE); the update check reads its own flag.
    } else if (arg === '--help') {
      showCatalog = true;
    } else if (arg.startsWith('-')) {
      fatalCliError(`Unknown prompt-guide option: ${arg}`, {
        code: 'INVALID_ARGUMENT',
        hint: `Usage: ${PROMPT_GUIDE_USAGE}`
      });
    } else if (model === null) {
      model = arg.trim();
    } else {
      fatalCliError(`prompt-guide takes one model; got "${model}" and "${arg}".`, {
        code: 'INVALID_ARGUMENT',
        hint: `Usage: ${PROMPT_GUIDE_USAGE}`
      });
    }
  }

  const failWithCatalog = (message, details) => {
    if (!JSON_ERROR_MODE) console.error(formatPromptGuideCatalog());
    fatalCliError(message, {
      code: 'INVALID_ARGUMENT',
      details: { ...details, families: promptGuideCatalog() },
      hint: `Usage: ${PROMPT_GUIDE_USAGE}. Run sogni-agent prompt-guide with no model to list every guide.`
    });
  };

  if (showCatalog || !model) {
    if (mode && !showCatalog) {
      failWithCatalog('prompt-guide --mode needs a model.', { mode });
    }
    if (JSON_ERROR_MODE) {
      console.log(JSON.stringify({ success: true, type: 'prompt-guide-list', usage: PROMPT_GUIDE_USAGE, families: promptGuideCatalog() }));
    } else {
      console.log(formatPromptGuideCatalog());
    }
    return;
  }

  // Modes differ per selector (krea2-identity-edit only edits; wan22 s2v stays
  // on WAN 2.2 while its t2v renders on LTX 2.5), so list this -m value's own.
  const modes = PROMPT_GUIDE_MODES.filter((entry) => resolvePromptGuide(model, entry)?.guide.mode === entry);
  const resolved = resolvePromptGuide(model, mode);
  if (!resolved) {
    if (mode && modes.length > 0) {
      fatalCliError(`No "${mode}" prompt guide for ${model}. Its modes: ${modes.join(', ')}.`, {
        code: 'INVALID_ARGUMENT',
        details: { model, mode, modes },
        hint: `Run sogni-agent prompt-guide ${model} --mode <${modes.join('|')}>.`
      });
    }
    failWithCatalog(`No prompt guide for model "${model}".`, { model, mode });
  }

  const { guide, resolvedModel } = resolved;
  if (JSON_ERROR_MODE) {
    console.log(JSON.stringify({
      success: true,
      type: 'prompt-guide',
      model,
      resolvedModel,
      family: guide.family,
      mode: guide.mode,
      modes,
      guide,
    }));
    return;
  }
  const otherModes = modes.filter((entry) => entry !== guide.mode);
  const footer = [
    `-m ${model} resolves to ${resolvedModel} in this mode.`,
    ...(otherModes.length > 0
      ? [`Other modes: ${otherModes.join(', ')}. Print one with: sogni-agent prompt-guide ${model} --mode <mode>`]
      : []),
  ];
  console.log(`${renderModelPromptGuide(guide, { audience: 'agent' })}\n\n${footer.join('\n')}`);
}

// prompt-guide runs here: after the model alias tables it resolves with, and
// before any config, credential or network work.
if (RAW_ARGS[0] === 'prompt-guide') {
  runPromptGuideAction(RAW_ARGS.slice(1));
  await flushStdout();
  process.exit(0);
}

const openclawConfig = loadOpenClawPluginConfig();
const CREDENTIALS_PATH = resolveConfiguredPath(
  getEnv('SOGNI_CREDENTIALS_PATH') || openclawConfig?.credentialsPath,
  DEFAULT_CREDENTIALS_PATH,
  'SOGNI API key credentials path'
);
const LAST_RENDER_PATH = resolveConfiguredPath(
  getEnv('SOGNI_LAST_RENDER_PATH') || openclawConfig?.lastRenderPath,
  DEFAULT_LAST_RENDER_PATH,
  'SOGNI last render path'
);
const MODEL_CATALOG_CACHE_PATH = resolveConfiguredPath(
  getEnv('SOGNI_MODEL_CATALOG_CACHE_PATH'),
  DEFAULT_MODEL_CATALOG_CACHE_PATH,
  'Sogni model catalog cache path'
);
const MODEL_CATALOG_LIST_CACHE_PATH = `${MODEL_CATALOG_CACHE_PATH}.models`;
const MODEL_CATALOG_URL = (getEnv('SOGNI_MODEL_CATALOG_URL') || DEFAULT_MODEL_CATALOG_URL).replace(/\/+$/, '');
const MEDIA_INBOUND_DIR = resolveConfiguredPath(
  getEnv('SOGNI_MEDIA_INBOUND_DIR') || openclawConfig?.mediaInboundDir,
  DEFAULT_MEDIA_INBOUND_DIR,
  'SOGNI media inbound path'
);

// Parse arguments
const args = process.argv.slice(2);
const options = {
  prompt: null,
  output: null,
  resultDownloadBudgetStdio: false,
  model: null, // Will be set based on type
  width: 512,
  height: 512,
  count: 1,
  json: false,
  quiet: false,
  timeout: 30000,
  // Stop waiting without cancelling: --detach returns right after submission;
  // a timeout leaves the project running unless --cancel-on-timeout is set.
  detach: false,
  cancelOnTimeout: false,
  // --status <id> | --result <id> | --recent [hours]
  projectLookup: null,
  // --wait with --status/--result: follow the project over the socket until it ends.
  projectWait: false,
  strictSize: false,
  quality: null, // Quality tier: fast|hq|pro — auto-selects model, steps, dimensions
  tokenType: null,
  billingMode: null, // auto|subscription|tokens — omitted by default so the server decides coverage
  network: null, // fast|relaxed; defaults to the configured network, then fast
  priorityMode: false, // explicit per-run Unlimited Fast queue opt-in
  steps: null,
  guidance: null,
  outputFormat: null,
  returnLastFrame: false,
  imageQuality: null,
  imageBackground: null,
  imageOutputCompression: null,
  imageMask: null,
  sampler: null,
  scheduler: null,
  loras: [],
  loraStrengths: [],
  multiAngle: false,
  angles360: false,
  azimuth: 'front',
  elevation: 'eye-level',
  distance: 'medium',
  angleStrength: null,
  angleDescription: '',
  seed: null,
  lastSeed: false,
  seedStrategy: null,
  speech: false,
  speechMode: null,
  speechVoice: null,
  voiceDescription: null,
  voiceReference: null,
  voiceTranscript: null,
  speechCreativity: null,
  imageTo3d: null,
  pixal3dViews: {},
  removeBackground: null,
  matte: false,
  meshSettings: {},
  music: false,
  musicLyrics: null,
  musicLanguage: null,
  musicBpm: null,
  musicKeyscale: null,
  musicTimesig: null,
  musicComposerMode: null,
  musicPromptStrength: null,
  musicCreativity: null,
  musicShift: null,
  video: false,
  videoWorkflow: null,
  seedanceFrameMode: null, // i2v|l2v|flf from --workflow on a Seedance model; sent as dedicated frame mode
  seedanceTaskType: null,
  referenceTaskType: null,
  seedanceDraft: false,
  seedanceFinalize: null,
  legacyWan3TaskType: null,
  wan3Ratio: 'adaptive',
  wan3SmartDuration: false,
  wan3ReferenceFileUrl: null,
  wan3ReferenceLinkUrl: null,
  fps: 16,
  duration: 5,
  frames: null,
  targetResolution: null, // Short-side target for video, preserving aspect ratio
  autoResizeVideoAssets: null,
  estimateVideoCost: false,
  quote: false,
  receipt: false,
  progressEvents: false,
  showBalance: false,
  showVersion: false,
  doctor: false,
  angles360Video: null,
  refImage: null, // Reference image for video (start frame)
  refImageEnd: null, // End frame for video interpolation
  forecastCache: null, // MiniMax H3 Standard and Control: off | conservative | standard
  keyframes: [], // MiniMax H3 intermediate keyframes from repeatable --keyframe <image>@<seconds>: [{ image, seconds, frameIndex }]
  refAudio: null, // Uploaded/generated audio for ia2v/a2v, or s2v lip-sync (primary)
  refAudios: [], // Additional Seedance loose audio refs; first --ref-audio fills refAudio, subsequent calls append here
  audioStart: null, // Optional start offset into reference audio
  audioDuration: null, // Optional duration slice for reference audio
  referenceAudioIdentity: null, // Voice identity reference for LTX native audio
  voicePersonaName: null,
  refVideo: null, // Reference video for animate workflows (primary)
  refVideos: [], // Additional Seedance loose video refs; first --ref-video fills refVideo, subsequent calls append here
  videoStart: null, // Optional start offset into reference video
  refMask: null, // Inpaint mask image for LTX v2v inpaint or MiniMax H3 Control
  refMaskVideo: null, // Moving mask video for MiniMax H3 Control
  controlVideo: null, // Prepared control guide video for MiniMax H3 Control
  preserveUnmasked: false, // Keep source outside still mask on MiniMax H3 Control
  controlGuidanceStart: null, // MiniMax H3 Control guidanceStart (0..1)
  controlGuidanceEnd: null, // MiniMax H3 Control guidanceEnd (0..1)
  controlPreprocess: null, // MiniMax H3 Control preprocess toggle
  outpaintPosition: null, // LTX v2v outpaint canvas anchor
  outpaintAspectRatio: null, // Optional target aspect ratio for outpaint canvas growth
  contextImages: [], // Context images for image editing
  upscaleImage: null, // Source image for promptless RTX VSR or Kandinsky ImageSR 2.0 upscaling
  speechSpeed: null,
  speechVolume: null,
  speechPitch: null,
  speechCaptions: false,
  speechSampleRate: null,
  speechBitRate: null,
  speechSilenceMs: null,
  speechNormalizeText: null,
  speechParseMarkdown: false,
  speechPrivateVoice: null,
  speechActivateVoice: false,
  speechSimilarityBoost: false,
  speechSessionId: null,
  speechDictionaryRevision: null,
  speechSsml: false,
  seedAudio: false,
  seedAudioOperation: null,
  seedAudioTargetLanguage: null,
  seedAudioDialogueEnhancement: null,
  seedAudioGlossaries: [],
  seedAudioSubtitleUrl: null,
  seedAudioMaxBilledSeconds: null,
  seedAudioInclude: [],
  seedAudioQuoteId: null,
  seedAudioSampleRate: null,
  seedAudioSpeechRate: null,
  seedAudioPitchRate: null,
  seedAudioLoudnessRate: null,
  segmentVideo: null,
  segmentFrame: 0,
  segmentObject: 0,
  segmentImage: null,
  decomposeImage: null,
  layerOptions: {},
  segmentPoints: [],
  segmentBoxes: [],
  segmentText: null,
  upscaleScale: 2,
  upscaleTargetLongestEdge: null,
  upscaleVideo: null, // Source video for promptless FlashVSR or RelayVSR upscaling
  upscaleModel: null, // Video upscaler selector; omitted means FlashVSR
  upscaleResolution: null, // Upscale output short edge (1080 | 1440, or 2160 on RelayVSR)
  looping: false, // Create looping video (i2v only): generate A→B then B→A and concatenate
  photobooth: false, // Photobooth mode (InstantID face transfer)
  cnStrength: null, // ControlNet strength override
  cnGuidanceEnd: null, // ControlNet guidance end override
  videoControlNetName: null, // ControlNet name for v2v: canny|pose|depth|detailer
  videoControlNetStrength: null, // ControlNet strength for v2v (0.0-1.0)
  sam2Coordinates: null, // SAM2 coordinates for animate-replace [{x,y}]
  trimEndFrame: false, // Trim last frame for seamless stitching
  firstFrameStrength: null, // Keyframe interpolation (0.0-1.0)
  lastFrameStrength: null, // Keyframe interpolation (0.0-1.0)
  extractLastFrame: null, // --extract-last-frame <video> <image>
  extractLastFrameOutput: null,
  concatVideos: null, // --concat-videos <out> <clip1> <clip2> [...]
  concatVideosClips: null,
  concatDurations: null,
  concatAudio: null, // Optional audio file to mux over concatenated clips
  concatAudioStart: null,
  concatFps: null, // --concat-fps <n>: override target fps for concat normalization
  extractFirstFrame: null, // --extract-first-frame <video> <image>
  extractFirstFrameOutput: null,
  extractFrameAt: null, // --extract-frame-at <video> <seconds> <image>
  extractFrameAtSeconds: null,
  extractFrameAtOutput: null,
  trimVideo: null, // --trim-video <video> <start> <duration> <output>
  trimVideoStart: null,
  trimVideoDuration: null,
  trimVideoOutput: null,
  verifyVideo: null, // --verify-video <video>: probe streams and decode the full file
  sourceReelDir: null, // --source-reel <image-folder>: animate folder images into a stitched video
  sourceReelImageSeconds: 3,
  sourceReelTransitionSeconds: 3,
  sourceReelLoop: true,
  sourceReelWorkdir: null,
  sourceReelOutput: null,
  sourceReelImagePrompt: null,
  sourceReelTransitionPrompt: null,
  sourceReelTransitionPrompts: null,
  sourceReelPlanOnly: false,
  sourceReelConcurrency: 2,
  sourceReelModel: null,
  sourceReelTargetResolution: 768,
  // Audio remix (--remix-audio <in_video> <out_video>): loop/fade/mix without re-encoding video
  remixAudio: null,
  remixAudioOutput: null,
  bedAudio: null, // --bed-audio <path|video>: audio bed (defaults to input video's own audio)
  audioLoop: false, // --audio-loop: loop the bed to cover the full video duration
  audioFadeIn: null, // --audio-fade-in <sec>
  audioFadeOut: null, // --audio-fade-out <sec>
  mixAudio: null, // --mix-audio <path|video>: one extra track to overlay
  mixAt: null, // --mix-at <sec>: offset for the mix track (default 0)
  mixGain: null, // --mix-gain <db>: gain applied to the mix track (default 0)
  listMedia: null, // --list-media [images|audio|all]
  // Memory, personality, persona commands
  memoryAction: null, // set|get|list|remove
  memoryKey: null,
  memoryValue: null,
  memoryCategory: null,
  personalityAction: null, // set|get|clear
  personalityText: null,
  personaAction: null, // add|list|remove|resolve
  personaName: null,
  personaRelationship: null,
  personaDescription: null,
  personaTags: null,
  personaVoice: null,
  personaVoiceClip: null,
  personaAccountAfter: null,
  personaPhoto: null, // alias for --ref when used with --persona-add
  apiChat: false,
  durableChat: false,
  apiBaseUrl: null,
  llmModel: DEFAULT_LLM_MODEL,
  apiTaskProfile: null,
  apiMaxTokens: null,
  apiThinking: null,
  apiTools: 'creative-agent',
  apiToolExecution: true,
  apiSystemPrompt: null,
  apiModelAction: null, // list|get
  apiModelId: null,
  liveModelAction: null, // list|search
  liveModelQuery: null,
  liveModelMedia: 'all', // image|video|audio|model|all
  liveModelNetwork: null, // fast|relaxed; defaults to configured network
  liveModelTags: [], // repeatable --model-tag filters (AND semantics)
  loraCatalogAction: null, // list|search
  loraCatalogQuery: null,
  loraCatalogModel: null, // restrict to LoRAs compatible with this model id
  loraCatalogCategory: null, // restrict to one catalog category
  includePersonalLoras: false,
  personalLoraAction: null,
  personalLoraValue: null,
  personalLoraName: null,
  personalLoraModel: null,
  personalLoraRightsConfirmed: false,
  apiReplayAction: null, // list|get|ingest
  apiReplayId: null,
  apiReplayInput: null,
  apiReplayLimit: 50,
  apiWorkflowAction: null, // start|list|get|events|stream|cancel|resume
  apiWorkflowTemplate: null, // storyboard_video
  apiWorkflowInput: null,
  apiWorkflowTitle: null,
  apiWorkflowIdempotencyKey: null,
  apiWorkflowId: null,
  apiWorkflowWatch: false,
  apiWorkflowMaxCost: null,
  apiWorkflowConfirmCost: null,
  apiVideoPrompt: null,
  apiNegativePrompt: null,
  apiGenerateAudio: null,
  apiExpandPrompt: null,
  storyboardFrames: null,
  skipRedact: false, // --skip-redact: bypass redactRunRecord (debug only)
  // Tier 4 contract-runtime debug surface (shared with sogni-chat + sogni-api):
  contractAction: null, // classify|compile|dispatch
  contractToolName: null,
  contractToolArgs: null,
  contractTurnSource: null, // hosted_chat|durable_chat|durable_workflow|public_skill
  // Tier 2 local storyboard planning surface:
  storyboardPlanAction: false,
  storyboardPlanFrames: null,
  storyboardPlanModel: null, // seedance|seedance2|gpt-image-2|ltx25|ltx23|wan
  storyboardPlanStage: null, // storyboard_image|scene_clip
  noFilter: false // Disable NSFW content filter
};
const cliSet = {
  output: false,
  model: false,
  width: false,
  height: false,
  count: false,
  timeout: false,
  strictSize: false,
  quality: false,
  tokenType: false,
  steps: false,
  guidance: false,
  outputFormat: false,
  sampler: false,
  scheduler: false,
  loras: false,
  loraStrengths: false,
  multiAngle: false,
  azimuth: false,
  elevation: false,
  distance: false,
  angleStrength: false,
  angleDescription: false,
  seed: false,
  seedStrategy: false,
  music: false,
  musicLyrics: false,
  musicLanguage: false,
  musicBpm: false,
  musicKeyscale: false,
  musicTimesig: false,
  musicComposerMode: false,
  musicPromptStrength: false,
  musicCreativity: false,
  musicShift: false,
  video: false,
  workflow: false,
  seedanceTaskType: false,
  referenceTaskType: false,
  seedanceDraft: false,
  seedanceFinalize: false,
  wan3Ratio: false,
  videoRatio: false,
  wan3SmartDuration: false,
  wan3ReferenceFileUrl: false,
  wan3ReferenceLinkUrl: false,
  fps: false,
  duration: false,
  frames: false,
  targetResolution: false,
  targetResolution2K: false,
  autoResizeVideoAssets: false,
  angles360Video: false,
  videoModel: false,
  refImage: false,
  refImageEnd: false,
  keyframes: false,
  refAudio: false,
  refAudios: false,
  audioStart: false,
  audioDuration: false,
  referenceAudioIdentity: false,
  voicePersonaName: false,
  refVideo: false,
  refVideos: false,
  videoStart: false,
  refMask: false,
  outpaintPosition: false,
  outpaintAspectRatio: false,
  context: false,
  upscaleImage: false,
  upscaleScale: false,
  upscaleTargetLongestEdge: false,
  upscaleVideo: false,
  upscaleModel: false,
  upscaleResolution: false,
  looping: false,
  photobooth: false,
  cnStrength: false,
  cnGuidanceEnd: false,
  videoControlNetName: false,
  videoControlNetStrength: false,
  sam2Coordinates: false,
  trimEndFrame: false,
  firstFrameStrength: false,
  lastFrameStrength: false,
  apiBaseUrl: false,
  llmModel: false,
  apiTaskProfile: false,
  apiMaxTokens: false,
  apiThinking: false,
  apiTools: false,
  apiSystemPrompt: false,
  apiWorkflowTemplate: false,
  apiWorkflowInput: false,
  apiWorkflowTitle: false,
  apiWorkflowIdempotencyKey: false,
  apiWorkflowMaxCost: false,
  apiWorkflowConfirmCost: false,
  apiVideoPrompt: false,
  apiNegativePrompt: false,
  apiGenerateAudio: false,
  apiExpandPrompt: false,
  storyboardFrames: false
};

// `sogni-agent login`: a command only as the first word, like `doctor`.
if (args[0] === 'login') {
  await runLogin(args.slice(1));
  await flushStdout();
  process.exit(0);
}

// Parse CLI args
for (let i = 0; i < args.length; i++) {
  const arg = args[i];
  if (arg === '-o' || arg === '--output') {
    const raw = requireFlagValue(args, i, arg);
    i++;
    options.output = expandHomePath(raw);
    cliSet.output = true;
  } else if (arg === '--result-download-budget-stdio') {
    options.resultDownloadBudgetStdio = true;
  } else if (arg === '-m' || arg === '--model') {
    const raw = requireFlagValue(args, i, arg);
    i++;
    options.model = raw;
    cliSet.model = true;
  } else if (arg === '-w' || arg === '--width') {
    const raw = requireFlagValue(args, i, arg);
    i++;
    options.width = parsePositiveIntegerValue(raw, arg, 1, MAX_IMAGE_DIMENSION);
    cliSet.width = true;
  } else if (arg === '-h' || arg === '--height') {
    const raw = requireFlagValue(args, i, arg);
    i++;
    options.height = parsePositiveIntegerValue(raw, arg, 1, MAX_IMAGE_DIMENSION);
    cliSet.height = true;
  } else if (arg === '-n' || arg === '--count') {
    const raw = requireFlagValue(args, i, arg);
    i++;
    const parsedCount = parsePositiveIntegerValue(raw, arg);
    if (parsedCount > MAX_COUNT) {
      fatalCliError(`${arg} ${parsedCount} exceeds the safety cap of ${MAX_COUNT} outputs per invocation.`, {
        code: 'COUNT_LIMIT_EXCEEDED',
        details: { flag: arg, value: parsedCount, max: MAX_COUNT },
        hint: `Each output is a paid generation. Set SOGNI_MAX_COUNT=${parsedCount} to raise the cap deliberately.`
      });
    }
    options.count = parsedCount;
    cliSet.count = true;
  } else if (arg === '-t' || arg === '--timeout') {
    const raw = requireFlagValue(args, i, arg);
    i++;
    options.timeout = parsePositiveIntegerValue(raw, arg) * 1000;
    cliSet.timeout = true;
  } else if (arg === '--quality' || arg === '-Q') {
    const raw = requireFlagValue(args, i, arg);
    i++;
    options.quality = raw.toLowerCase();
    cliSet.quality = true;
  } else if (arg === '--token-type' || arg === '--token') {
    const raw = requireFlagValue(args, i, arg);
    i++;
    options.tokenType = raw;
    cliSet.tokenType = true;
  } else if (arg === '--billing-mode') {
    const raw = requireFlagValue(args, i, arg);
    i++;
    options.billingMode = raw;
    cliSet.billingMode = true;
  } else if (arg === '--network') {
    const raw = requireFlagValue(args, i, arg);
    i++;
    if (!['fast', 'relaxed'].includes(raw)) {
      fatalCliError('--network must be fast or relaxed.', {
        code: 'INVALID_ARGUMENT',
        details: { flag: '--network', value: raw }
      });
    }
    options.network = raw;
  } else if (arg === '--priority') {
    options.priorityMode = true;
  } else if (arg === '--steps') {
    const raw = requireFlagValue(args, i, arg);
    i++;
    options.steps = parsePositiveIntegerValue(raw, arg);
    cliSet.steps = true;
  } else if (arg === '--guidance') {
    const raw = requireFlagValue(args, i, arg);
    i++;
    options.guidance = parseNumberValue(raw, arg);
    cliSet.guidance = true;
  } else if (arg === '--transparent') {
    options.transparentBackground = true;
  } else if (arg === '--moss-rope-scale-x' || arg === '--moss-rope-scale-y') {
    const raw = requireFlagValue(args, i, arg);
    i++;
    options[arg.endsWith('-x') ? 'mossRopeScaleX' : 'mossRopeScaleY'] = parseNumberValue(raw, arg);
  } else if (arg === '--return-last-frame') {
    options.returnLastFrame = true;
  } else if (arg === '--no-prompt-metadata') {
    options.embedPromptMetadata = false;
  } else if (arg === '--output-format' || arg === '--format') {
    const raw = requireFlagValue(args, i, arg);
    i++;
    options.outputFormat = raw;
    cliSet.outputFormat = true;
  } else if (arg === '--image-complexity') {
    options.imageComplexity = requireFlagValue(args, i++, arg);
  } else if (arg === '--image-frame-count') {
    options.imageFrameCount = parseNumberValue(requireFlagValue(args, i++, arg), arg);
  } else if (arg === '--image-frame-duration-ms') {
    options.imageFrameDurationMs = parseNumberValue(requireFlagValue(args, i++, arg), arg);
  } else if (arg === '--image-markup-url') {
    options.imageMarkupUrl = requireFlagValue(args, i++, arg);
  } else if (arg === '--image-quality') {
    options.imageQuality = requireFlagValue(args, i++, arg);
  } else if (arg === '--image-background') {
    options.imageBackground = requireFlagValue(args, i++, arg);
  } else if (arg === '--image-output-compression') {
    options.imageOutputCompression = parseNumberValue(requireFlagValue(args, i++, arg), arg);
  } else if (arg === '--image-mask') {
    options.imageMask = requireFlagValue(args, i++, arg);
  } else if (arg === '--sampler') {
    const raw = requireFlagValue(args, i, arg);
    i++;
    options.sampler = raw;
    cliSet.sampler = true;
  } else if (arg === '--scheduler') {
    const raw = requireFlagValue(args, i, arg);
    i++;
    options.scheduler = raw;
    cliSet.scheduler = true;
  } else if (arg === '--multi-angle' || arg === '--multiple-angles') {
    options.multiAngle = true;
    cliSet.multiAngle = true;
  } else if (arg === '--angles-360') {
    options.angles360 = true;
    options.multiAngle = true;
    cliSet.multiAngle = true;
  } else if (arg === '--angles-360-video') {
    options.angles360Video = true;
    cliSet.angles360Video = true;
    if (args[i + 1] && !args[i + 1].startsWith('-')) {
      options.angles360Video = args[++i];
    }
  } else if (arg === '--video-model' || arg === '--i2v-model') {
    const raw = requireFlagValue(args, i, arg);
    i++;
    options.videoModel = raw;
    cliSet.videoModel = true;
  } else if (arg === '--azimuth') {
    const raw = requireFlagValue(args, i, arg);
    i++;
    options.azimuth = raw;
    cliSet.azimuth = true;
  } else if (arg === '--elevation') {
    const raw = requireFlagValue(args, i, arg);
    i++;
    options.elevation = raw;
    cliSet.elevation = true;
  } else if (arg === '--distance') {
    const raw = requireFlagValue(args, i, arg);
    i++;
    options.distance = raw;
    cliSet.distance = true;
  } else if (arg === '--angle-strength' || arg === '--strength') {
    const raw = requireFlagValue(args, i, arg);
    i++;
    options.angleStrength = parseNumberValue(raw, arg);
    cliSet.angleStrength = true;
  } else if (arg === '--angle-description' || arg === '--angle-anchor' || arg === '--description' || arg === '--anchor') {
    const raw = requireFlagValue(args, i, arg);
    i++;
    options.angleDescription = raw;
    cliSet.angleDescription = true;
  } else if (arg === '--lora' || arg === '--lora-model') {
    const raw = requireFlagValue(args, i, arg);
    i++;
    options.loras.push(raw);
    cliSet.loras = true;
  } else if (arg === '--loras') {
    const raw = requireFlagValue(args, i, arg);
    i++;
    options.loras.push(...parseCsv(raw));
    cliSet.loras = true;
  } else if (arg === '--lora-strength') {
    const raw = requireFlagValue(args, i, arg);
    i++;
    options.loraStrengths.push(parseNumberValue(raw, arg));
    cliSet.loraStrengths = true;
  } else if (arg === '--lora-strengths') {
    const raw = requireFlagValue(args, i, arg);
    i++;
    options.loraStrengths.push(...parseNumberList(raw, arg));
    cliSet.loraStrengths = true;
  } else if (arg === '-s' || arg === '--seed') {
    const raw = requireFlagValue(args, i, arg);
    i++;
    options.seed = parseSeedValue(raw, arg);
    cliSet.seed = true;
  } else if (arg === '--seed-strategy') {
    const raw = requireFlagValue(args, i, arg);
    i++;
    options.seedStrategy = raw;
    cliSet.seedStrategy = true;
  } else if (arg === '--last-seed' || arg === '--reseed') {
    options.lastSeed = true;
  } else if (arg === '--music' || arg === '--generate-music') {
    options.music = true;
    cliSet.music = true;
  } else if (arg === '--music-model' || arg === '--audio-model') {
    const raw = requireFlagValue(args, i, arg);
    i++;
    options.model = raw;
    cliSet.model = true;
  } else if (arg === '--lyrics') {
    const raw = requireFlagValue(args, i, arg);
    i++;
    options.musicLyrics = raw;
    cliSet.musicLyrics = true;
  } else if (arg === '--language' || arg === '--lyrics-language') {
    const raw = requireFlagValue(args, i, arg);
    i++;
    options.musicLanguage = raw;
    cliSet.musicLanguage = true;
  } else if (arg === '--bpm') {
    const raw = requireFlagValue(args, i, arg);
    i++;
    options.musicBpm = parseBoundedNumberValue(raw, arg, MUSIC_BPM_LIMITS);
    cliSet.musicBpm = true;
  } else if (arg === '--keyscale' || arg === '--key-scale' || arg === '--key') {
    const raw = requireFlagValue(args, i, arg);
    i++;
    options.musicKeyscale = raw;
    cliSet.musicKeyscale = true;
  } else if (arg === '--timesig' || arg === '--time-signature') {
    const raw = requireFlagValue(args, i, arg);
    i++;
    options.musicTimesig = normalizeMusicTimeSignature(raw);
    cliSet.musicTimesig = true;
  } else if (arg === '--composer-mode') {
    options.musicComposerMode = true;
    cliSet.musicComposerMode = true;
  } else if (arg === '--no-composer-mode') {
    options.musicComposerMode = false;
    cliSet.musicComposerMode = true;
  } else if (arg === '--prompt-strength') {
    const raw = requireFlagValue(args, i, arg);
    i++;
    options.musicPromptStrength = parseBoundedNumberValue(raw, arg, MUSIC_PROMPT_STRENGTH_LIMITS);
    cliSet.musicPromptStrength = true;
  } else if (arg === '--creativity') {
    const raw = requireFlagValue(args, i, arg);
    i++;
    options.musicCreativity = parseBoundedNumberValue(raw, arg, MUSIC_CREATIVITY_LIMITS);
    cliSet.musicCreativity = true;
  } else if (arg === '--music-shift' || arg === '--audio-shift') {
    const raw = requireFlagValue(args, i, arg);
    i++;
    options.musicShift = parseNumberValue(raw, arg);
    cliSet.musicShift = true;
  } else if (arg === '--audio-format') {
    const raw = requireFlagValue(args, i, arg);
    i++;
    options.outputFormat = raw;
    cliSet.outputFormat = true;
  } else if (arg === '--length') {
    const raw = requireFlagValue(args, i, arg);
    i++;
    options.duration = parsePositiveIntegerValue(raw, arg);
    cliSet.duration = true;
  } else if (arg === '--video' || arg === '-v') {
    options.video = true;
    cliSet.video = true;
  } else if (arg === '--workflow') {
    const raw = requireFlagValue(args, i, arg);
    i++;
    options.videoWorkflow = raw;
    cliSet.workflow = true;
  } else if (arg === '--seedance-task-type') {
    const raw = requireFlagValue(args, i, arg);
    i++;
    options.seedanceTaskType = raw.trim().toLowerCase();
    cliSet.seedanceTaskType = true;
  } else if (arg === '--seedance-draft') {
    options.seedanceDraft = true;
    cliSet.seedanceDraft = true;
  } else if (arg === '--seedance-finalize') {
    const raw = requireFlagValue(args, i, arg);
    i++;
    options.seedanceFinalize = raw.trim();
    cliSet.seedanceFinalize = true;
  } else if (arg === '--reference-task-type') {
    const raw = requireFlagValue(args, i, arg);
    i++;
    options.referenceTaskType = raw.trim().toLowerCase();
    cliSet.referenceTaskType = true;
  } else if (arg === '--wan3-task-type') {
    const raw = requireFlagValue(args, i, arg);
    i++;
    options.legacyWan3TaskType = raw.trim().toLowerCase();
  } else if (arg === '--wan3-ratio') {
    const raw = requireFlagValue(args, i, arg);
    i++;
    options.wan3Ratio = raw.trim().toLowerCase();
    cliSet.wan3Ratio = true;
  } else if (arg === '--video-ratio') {
    const raw = requireFlagValue(args, i, arg);
    i++;
    options.wan3Ratio = raw.trim().toLowerCase();
    cliSet.videoRatio = true;
  } else if (arg === '--smart-duration') {
    options.wan3SmartDuration = true;
    cliSet.wan3SmartDuration = true;
  } else if (arg === '--no-smart-duration') {
    options.wan3SmartDuration = false;
    cliSet.wan3SmartDuration = true;
  } else if (arg === '--reference-file-url' || arg === '--ref-file-url') {
    options.wan3ReferenceFileUrl = requireFlagValue(args, i, arg).trim();
    i++;
    cliSet.wan3ReferenceFileUrl = true;
  } else if (arg === '--reference-link-url' || arg === '--ref-link-url') {
    options.wan3ReferenceLinkUrl = requireFlagValue(args, i, arg).trim();
    i++;
    cliSet.wan3ReferenceLinkUrl = true;
  } else if (arg === '--fps') {
    const raw = requireFlagValue(args, i, arg);
    i++;
    options.fps = parsePositiveIntegerValue(raw, arg);
    cliSet.fps = true;
  } else if (arg === '--duration') {
    const raw = requireFlagValue(args, i, arg);
    i++;
    options.duration = parsePositiveIntegerValue(raw, arg);
    cliSet.duration = true;
  } else if (arg === '--frames') {
    const raw = requireFlagValue(args, i, arg);
    i++;
    options.frames = parsePositiveIntegerValue(raw, arg);
    cliSet.frames = true;
  } else if (arg === '--target-resolution' || arg === '--short-side') {
    const raw = requireFlagValue(args, i, arg);
    i++;
    const parsed = parseTargetResolutionValue(raw, arg);
    options.targetResolution = parsed.value;
    cliSet.targetResolution = true;
    cliSet.targetResolution2K = parsed.spelled2K;
  } else if (arg === '--output-scale' || arg === '--2k') {
    // Retired: MiniMax H3 1080p/2K output is its own model id now, and Sogni
    // refuses any request carrying outputScale. Fail instead of guessing a model.
    fatalCliError(`${arg} is no longer supported. MiniMax H3 2K output is the FastH3 Two-Stage model: use -m minimax-h3-fasth3-turbo-2stage.`, {
      code: 'INVALID_ARGUMENT',
      details: { flag: arg },
      hint: 'Replace the flag with -m minimax-h3-fasth3-turbo-2stage (or minimax-h3-fasth3-t2v-turbo-2stage / -i2v- / -flf2v-), which delivers 2K by default (1344x768 -> 2688x1536); add --target-resolution 1080 or 720 for 1080p or 720p.'
    });
  } else if (arg === '--auto-resize-assets') {
    options.autoResizeVideoAssets = true;
    cliSet.autoResizeVideoAssets = true;
  } else if (arg === '--no-auto-resize-assets') {
    options.autoResizeVideoAssets = false;
    cliSet.autoResizeVideoAssets = true;
  } else if (arg === '--ref' || arg === '--reference') {
    const raw = expandHomePath(requireFlagValue(args, i, arg));
    i++;
    if (cliSet.refImage) cliSet.repeatedRef = true;
    options.refImage = raw;
    cliSet.refImage = true;
  } else if (arg === '--ref-end' || arg === '--end') {
    const raw = expandHomePath(requireFlagValue(args, i, arg));
    i++;
    options.refImageEnd = raw;
    cliSet.refImageEnd = true;
  } else if (arg === '--forecast-cache') {
    const raw = requireFlagValue(args, i, arg).trim().toLowerCase();
    i++;
    if (!FORECAST_CACHE_MODES.has(raw)) {
      fatalCliError('--forecast-cache must be off, conservative or standard.', {
        code: 'INVALID_ARGUMENT',
        details: { flag: '--forecast-cache', value: raw, allowed: [...FORECAST_CACHE_MODES] }
      });
    }
    options.forecastCache = raw;
  } else if (arg === '--keyframe') {
    const raw = requireFlagValue(args, i, arg);
    i++;
    options.keyframes.push(parseKeyframeFlagValue(raw, arg));
    cliSet.keyframes = true;
  } else if (arg === '--ref-audio' || arg === '--audio') {
    const raw = expandHomePath(requireFlagValue(args, i, arg));
    i++;
    if (!options.refAudio) {
      options.refAudio = raw;
      cliSet.refAudio = true;
    } else {
      options.refAudios.push(raw);
      cliSet.refAudios = true;
    }
  } else if (arg === '--audio-start') {
    const raw = requireFlagValue(args, i, arg);
    i++;
    options.audioStart = parseNonNegativeNumberValue(raw, arg);
    cliSet.audioStart = true;
  } else if (arg === '--audio-duration') {
    const raw = requireFlagValue(args, i, arg);
    i++;
    options.audioDuration = parseNonNegativeNumberValue(raw, arg);
    cliSet.audioDuration = true;
  } else if (arg === '--reference-audio-identity' || arg === '--voice-identity') {
    const raw = expandHomePath(requireFlagValue(args, i, arg));
    i++;
    options.referenceAudioIdentity = raw;
    cliSet.referenceAudioIdentity = true;
  } else if (arg === '--voice-persona') {
    const raw = requireFlagValue(args, i, arg);
    i++;
    options.voicePersonaName = raw;
    cliSet.voicePersonaName = true;
  } else if (arg === '--ref-video') {
    const raw = expandHomePath(requireFlagValue(args, i, arg));
    i++;
    if (!options.refVideo) {
      options.refVideo = raw;
      cliSet.refVideo = true;
    } else {
      options.refVideos.push(raw);
      cliSet.refVideos = true;
    }
  } else if (arg === '--video-start' || arg === '--video-start-offset') {
    const raw = requireFlagValue(args, i, arg);
    i++;
    options.videoStart = parseNonNegativeNumberValue(raw, arg);
    cliSet.videoStart = true;
  } else if (arg === '--looping' || arg === '--loop') {
    options.looping = true;
    cliSet.looping = true;
  } else if (arg === '-c' || arg === '--context') {
    const raw = expandHomePath(requireFlagValue(args, i, arg));
    i++;
    options.contextImages.push(raw);
    cliSet.context = true;
  } else if (arg === '--image-to-3d' || arg === '--pixal3d') {
    options.imageTo3d = expandHomePath(requireFlagValue(args, i++, arg));
  } else if (arg === '--left-view' || arg === '--back-view' || arg === '--right-view') {
    options.pixal3dViews[PIXAL3D_VIEW_FLAGS[arg]] = expandHomePath(requireFlagValue(args, i++, arg));
  } else if (arg === '--remove-background') {
    options.removeBackground = expandHomePath(requireFlagValue(args, i++, arg));
  } else if (arg === '--matte') {
    options.matte = true;
  } else if (Object.hasOwn(MESH_FLAGS, arg)) {
    const [key, min, max] = MESH_FLAGS[arg];
    options.meshSettings[key] = parsePositiveIntegerValue(requireFlagValue(args, i++, arg), arg, min, max);
  } else if (arg === '--speech') {
    options.speech = true;
  } else if (Object.hasOwn(SPEECH_VALUE_FLAGS, arg)) {
    const key = SPEECH_VALUE_FLAGS[arg];
    const value = requireFlagValue(args, i++, arg);
    options[key] = key === 'voiceReference' ? expandHomePath(value) : value;
  } else if (arg === '--speech-creativity') {
    options.speechCreativity = parseNumberValue(requireFlagValue(args, i++, arg), arg);
  } else if (arg === '--speech-speed') {
    options.speechSpeed = parseNumberValue(requireFlagValue(args, i++, arg), arg);
  } else if (arg === '--speech-volume') {
    options.speechVolume = parseNumberValue(requireFlagValue(args, i++, arg), arg);
  } else if (arg === '--speech-pitch') {
    options.speechPitch = parseNumberValue(requireFlagValue(args, i++, arg), arg);
  } else if (arg === '--speech-captions') {
    options.speechCaptions = true;
  } else if (arg === '--speech-sample-rate') {
    options.speechSampleRate = parsePositiveIntegerValue(requireFlagValue(args, i++, arg), arg, 8000, 96000);
  } else if (arg === '--speech-bitrate') {
    const parsedBitRate = parsePositiveIntegerValue(requireFlagValue(args, i++, arg), arg, 64000, 160000);
    if (parsedBitRate !== 64000 && parsedBitRate !== 160000) {
      fatalCliError('--speech-bitrate must be 64000 or 160000.', { code: 'INVALID_ARGUMENT' });
    }
    options.speechBitRate = parsedBitRate;
  } else if (arg === '--speech-silence-ms') {
    const parsedSilence = parseIntegerValue(requireFlagValue(args, i++, arg), arg);
    if (parsedSilence < 0 || parsedSilence > 30000) {
      fatalCliError('--speech-silence-ms must be an integer between 0 and 30000.', { code: 'INVALID_ARGUMENT' });
    }
    options.speechSilenceMs = parsedSilence;
  } else if (arg === '--no-speech-normalize') {
    options.speechNormalizeText = false;
  } else if (arg === '--speech-markdown') {
    options.speechParseMarkdown = true;
  } else if (arg === '--speech-private-voice') {
    options.speechPrivateVoice = requireFlagValue(args, i++, arg).trim();
  } else if (arg === '--speech-activate-voice') {
    options.speechActivateVoice = true;
  } else if (arg === '--speech-similarity-boost') {
    options.speechSimilarityBoost = true;
  } else if (arg === '--speech-session-id') {
    options.speechSessionId = requireFlagValue(args, i++, arg).trim();
  } else if (arg === '--speech-dictionary-revision') {
    options.speechDictionaryRevision = parsePositiveIntegerValue(requireFlagValue(args, i++, arg), arg, 1, 1000000);
  } else if (arg === '--speech-ssml') {
    options.speechSsml = true;
  } else if (arg === '--seed-audio' || arg === '--seed-audio-operation') {
    options.seedAudio = true;
    options.seedAudioOperation = requireFlagValue(args, i++, arg).trim().toLowerCase();
  } else if (arg === '--seed-audio-target-language') {
    options.seedAudio = true;
    options.seedAudioTargetLanguage = requireFlagValue(args, i++, arg).trim();
  } else if (arg === '--seed-audio-dialogue-enhancement') {
    options.seedAudio = true;
    const enhancement = requireFlagValue(args, i++, arg).trim().toLowerCase();
    if (!['off', 'low', 'medium', 'high'].includes(enhancement)) {
      fatalCliError('--seed-audio-dialogue-enhancement must be one of: off, low, medium, high.', { code: 'INVALID_ARGUMENT' });
    }
    options.seedAudioDialogueEnhancement = enhancement;
  } else if (arg === '--seed-audio-glossary') {
    options.seedAudio = true;
    const rawTerm = requireFlagValue(args, i++, arg).trim();
    const eqIndex = rawTerm.indexOf('=');
    const source = (eqIndex >= 0 ? rawTerm.slice(0, eqIndex) : rawTerm).trim();
    const target = eqIndex >= 0 ? rawTerm.slice(eqIndex + 1).trim() : '';
    if (source) options.seedAudioGlossaries.push(target ? { source, target } : { source });
  } else if (arg === '--seed-audio-subtitle-url') {
    options.seedAudio = true;
    options.seedAudioSubtitleUrl = requireFlagValue(args, i++, arg).trim();
  } else if (arg === '--seed-audio-max-seconds') {
    options.seedAudio = true;
    options.seedAudioMaxBilledSeconds = parsePositiveIntegerValue(requireFlagValue(args, i++, arg), arg, 1, 2160);
  } else if (arg === '--seed-audio-include') {
    options.seedAudio = true;
    options.seedAudioInclude.push(
      ...requireFlagValue(args, i++, arg).split(',').map((item) => item.trim()).filter(Boolean)
    );
  } else if (arg === '--seed-audio-quote-id') {
    options.seedAudio = true;
    options.seedAudioQuoteId = requireFlagValue(args, i++, arg).trim();
  } else if (arg === '--seed-audio-sample-rate') {
    options.seedAudio = true;
    options.seedAudioSampleRate = parsePositiveIntegerValue(requireFlagValue(args, i++, arg), arg, 8000, 96000);
  } else if (arg === '--seed-audio-speech-rate') {
    options.seedAudio = true;
    options.seedAudioSpeechRate = parseNumberValue(requireFlagValue(args, i++, arg), arg);
  } else if (arg === '--seed-audio-pitch-rate') {
    options.seedAudio = true;
    options.seedAudioPitchRate = parseNumberValue(requireFlagValue(args, i++, arg), arg);
  } else if (arg === '--seed-audio-loudness-rate') {
    options.seedAudio = true;
    options.seedAudioLoudnessRate = parseNumberValue(requireFlagValue(args, i++, arg), arg);
  } else if (arg === '--segment-video') {
    options.segmentVideo = expandHomePath(requireFlagValue(args, i++, arg));
  } else if (arg === '--segment-frame' || arg === '--segment-object') {
    const value = Number(requireFlagValue(args, i++, arg));
    if (!Number.isSafeInteger(value) || value < 0) fatalCliError(`${arg} requires a non-negative integer.`, { code: 'INVALID_ARGUMENT' });
    options[arg === '--segment-frame' ? 'segmentFrame' : 'segmentObject'] = value;
  } else if (arg === '--decompose-image') {
    if (options.decomposeImage) fatalCliError('--decompose-image takes one source.', { code: 'INVALID_ARGUMENT' });
    options.decomposeImage = expandHomePath(requireFlagValue(args, i++, arg));
  } else if (arg === '--layer-options' || arg === '--plan-layers') {
    options.layerOptions[arg.slice(2)] = true;
  } else if (arg === '--layers' || arg === '--layer-list' || arg === '--layer-mode' || arg === '--boxes' || arg === '--bucket') {
    options.layerOptions[arg.slice(2)] = requireFlagValue(args, i++, arg);
  } else if (arg === '--segment') {
    options.segmentImage = expandHomePath(requireFlagValue(args, i++, arg));
  } else if (arg === '--segment-point' || arg === '--segment-exclude') {
    try { options.segmentPoints.push(segmentPoint(requireFlagValue(args, i++, arg), arg === '--segment-point' ? 'positive' : 'negative')); }
    catch (error) { fatalCliError(error.message, { code: 'INVALID_ARGUMENT' }); }
  } else if (arg === '--segment-box') {
    try { options.segmentBoxes.push(segmentBox(requireFlagValue(args, i++, arg))); }
    catch (error) { fatalCliError(error.message, { code: 'INVALID_ARGUMENT' }); }
  } else if (arg === '--segment-text') {
    options.segmentText = requireFlagValue(args, i++, arg);
  } else if (arg === '--upscale') {
    const raw = expandHomePath(requireFlagValue(args, i, arg));
    i++;
    options.upscaleImage = raw;
    cliSet.upscaleImage = true;
  } else if (arg === '--upscale-scale') {
    const raw = requireFlagValue(args, i, arg);
    i++;
    options.upscaleScale = parsePositiveIntegerValue(raw, arg, 1, 4);
    cliSet.upscaleScale = true;
  } else if (arg === '--target-longest-edge') {
    const raw = requireFlagValue(args, i, arg);
    i++;
    options.upscaleTargetLongestEdge = parsePositiveIntegerValue(
      raw,
      arg,
      RTX_VSR_MIN_DIMENSION,
      RTX_VSR_MAX_DIMENSION
    );
    cliSet.upscaleTargetLongestEdge = true;
  } else if (arg === '--upscale-video') {
    const raw = expandHomePath(requireFlagValue(args, i, arg));
    i++;
    options.upscaleVideo = raw;
    cliSet.upscaleVideo = true;
  } else if (arg === '--upscale-resolution') {
    const raw = requireFlagValue(args, i, arg);
    i++;
    const upscaleModelFlag = args.lastIndexOf('--upscale-model');
    options.upscaleResolution = parseVideoUpscaleResolutionValue(
      raw,
      arg,
      upscaleModelFlag !== -1 && String(args[upscaleModelFlag + 1]).trim().toLowerCase() === 'relayvsr'
    );
    cliSet.upscaleResolution = true;
  } else if (arg === '--upscale-model') {
    const raw = requireFlagValue(args, i, arg);
    i++;
    options.upscaleModel = parseVideoUpscaleModelValue(raw, arg);
    cliSet.upscaleModel = true;
  } else if (arg === '--photobooth') {
    options.photobooth = true;
    cliSet.photobooth = true;
  } else if (arg === '--cn-strength') {
    const raw = requireFlagValue(args, i, arg);
    i++;
    options.cnStrength = parseNumberValue(raw, arg);
    cliSet.cnStrength = true;
  } else if (arg === '--cn-guidance-end') {
    const raw = requireFlagValue(args, i, arg);
    i++;
    options.cnGuidanceEnd = parseNumberValue(raw, arg);
    cliSet.cnGuidanceEnd = true;
  } else if (arg === '--controlnet-name' || arg === '--control-type') {
    const raw = requireFlagValue(args, i, arg);
    i++;
    options.videoControlNetName = normalizeVideoControlNetName(raw);
    cliSet.videoControlNetName = true;
  } else if (arg === '--controlnet-strength') {
    const raw = requireFlagValue(args, i, arg);
    i++;
    options.videoControlNetStrength = parseNumberValue(raw, arg);
    cliSet.videoControlNetStrength = true;
  } else if (arg === '--mask' || arg === '--ref-mask' || arg === '--reference-mask') {
    const raw = expandHomePath(requireFlagValue(args, i, arg));
    i++;
    options.refMask = raw;
    cliSet.refMask = true;
  } else if (arg === '--mask-video' || arg === '--reference-mask-video') {
    const raw = expandHomePath(requireFlagValue(args, i, arg));
    i++;
    options.refMaskVideo = raw;
  } else if (arg === '--control-video') {
    const raw = expandHomePath(requireFlagValue(args, i, arg));
    i++;
    options.controlVideo = raw;
  } else if (arg === '--preserve-unmasked') {
    options.preserveUnmasked = true;
  } else if (arg === '--control-guidance-start') {
    options.controlGuidanceStart = parseNumberValue(requireFlagValue(args, i++, arg), arg);
  } else if (arg === '--control-guidance-end') {
    options.controlGuidanceEnd = parseNumberValue(requireFlagValue(args, i++, arg), arg);
  } else if (arg === '--control-preprocess') {
    options.controlPreprocess = true;
  } else if (arg === '--no-control-preprocess') {
    options.controlPreprocess = false;
  } else if (arg === '--outpaint-position') {
    const raw = requireFlagValue(args, i, arg);
    i++;
    options.outpaintPosition = raw;
    cliSet.outpaintPosition = true;
  } else if (arg === '--outpaint-aspect-ratio' || arg === '--outpaint-ratio') {
    const raw = requireFlagValue(args, i, arg);
    i++;
    options.outpaintAspectRatio = raw;
    cliSet.outpaintAspectRatio = true;
  } else if (arg === '--sam2-coordinates') {
    const raw = requireFlagValue(args, i, arg);
    i++;
    // Parse "x,y" or "x1,y1;x2,y2" format
    options.sam2Coordinates = raw.split(';').map(pair => {
      const [x, y] = pair.split(',').map(Number);
      if (!Number.isFinite(x) || !Number.isFinite(y)) {
        fatalCliError(`Invalid --sam2-coordinates format "${raw}". Use x,y or x1,y1;x2,y2.`, {
          code: 'INVALID_ARGUMENT',
          details: { flag: '--sam2-coordinates', value: raw }
        });
      }
      return { x, y };
    });
    cliSet.sam2Coordinates = true;
  } else if (arg === '--trim-end-frame') {
    options.trimEndFrame = true;
    cliSet.trimEndFrame = true;
  } else if (arg === '--first-frame-strength') {
    const raw = requireFlagValue(args, i, arg);
    i++;
    options.firstFrameStrength = parseNumberValue(raw, arg);
    cliSet.firstFrameStrength = true;
  } else if (arg === '--last-frame-strength') {
    const raw = requireFlagValue(args, i, arg);
    i++;
    options.lastFrameStrength = parseNumberValue(raw, arg);
    cliSet.lastFrameStrength = true;
  } else if (arg === '--extract-last-frame') {
    const videoArg = requireFlagValue(args, i, arg);
    i++;
    const imageArg = requireFlagValue(args, i, arg + ' (output image)');
    i++;
    options.extractLastFrame = videoArg;
    options.extractLastFrameOutput = imageArg;
  } else if (arg === '--concat-videos') {
    // Consume remaining positional args: <output> <clip1> <clip2> [clip3...]
    const outArg = requireFlagValue(args, i, arg + ' (output path)');
    i++;
    const clips = [];
    while (i + 1 < args.length && !args[i + 1].startsWith('-')) {
      i++;
      clips.push(args[i]);
    }
    if (clips.length < 2) {
      fatalCliError('--concat-videos requires at least 2 clip paths after the output path.', {
        code: 'INVALID_ARGUMENT',
        details: { flag: '--concat-videos', clipsProvided: clips.length }
      });
    }
    options.concatVideos = outArg;
    options.concatVideosClips = clips;
  } else if (arg === '--concat-durations') {
    const raw = requireFlagValue(args, i, arg);
    i++;
    options.concatDurations = raw.split(',').map(value => parseNumberValue(value, arg));
  } else if (arg === '--concat-audio') {
    const raw = requireFlagValue(args, i, arg);
    i++;
    options.concatAudio = raw;
  } else if (arg === '--concat-audio-start') {
    const raw = requireFlagValue(args, i, arg);
    i++;
    options.concatAudioStart = parseNonNegativeNumberValue(raw, arg);
  } else if (arg === '--concat-fps') {
    const raw = requireFlagValue(args, i, arg);
    i++;
    options.concatFps = parseNumberValue(raw, arg);
  } else if (arg === '--extract-first-frame') {
    const videoArg = requireFlagValue(args, i, arg);
    i++;
    const imageArg = requireFlagValue(args, i, arg + ' (output image)');
    i++;
    options.extractFirstFrame = videoArg;
    options.extractFirstFrameOutput = imageArg;
  } else if (arg === '--extract-frame-at') {
    const videoArg = requireFlagValue(args, i, arg);
    i++;
    const secondsRaw = requireFlagValue(args, i, arg + ' (seconds)');
    i++;
    const imageArg = requireFlagValue(args, i, arg + ' (output image)');
    i++;
    options.extractFrameAt = videoArg;
    options.extractFrameAtSeconds = parseNonNegativeNumberValue(secondsRaw, arg + ' (seconds)');
    options.extractFrameAtOutput = imageArg;
  } else if (arg === '--trim-video') {
    const videoArg = requireFlagValue(args, i, arg);
    i++;
    const startRaw = requireFlagValue(args, i, arg + ' (start seconds)');
    i++;
    const durationRaw = requireFlagValue(args, i, arg + ' (duration seconds)');
    i++;
    const outputArg = requireFlagValue(args, i, arg + ' (output video)');
    i++;
    options.trimVideo = videoArg;
    options.trimVideoStart = parseNonNegativeNumberValue(startRaw, arg + ' (start seconds)');
    options.trimVideoDuration = parseNumberValue(durationRaw, arg + ' (duration seconds)');
    if (options.trimVideoDuration <= 0) {
      fatalCliError('--trim-video duration must be greater than zero.', {
        code: 'INVALID_ARGUMENT',
        details: { flag: '--trim-video', duration: options.trimVideoDuration }
      });
    }
    options.trimVideoOutput = outputArg;
  } else if (arg === '--verify-video') {
    const raw = requireFlagValue(args, i, arg);
    i++;
    options.verifyVideo = raw;
  } else if (arg === '--source-reel' || arg === '--image-reel') {
    const raw = expandHomePath(requireFlagValue(args, i, arg));
    i++;
    options.sourceReelDir = raw;
  } else if (arg === '--reel-image-seconds' || arg === '--reel-clip-seconds') {
    const raw = requireFlagValue(args, i, arg);
    i++;
    options.sourceReelImageSeconds = parsePositiveIntegerValue(raw, arg);
  } else if (arg === '--reel-transition-seconds') {
    const raw = requireFlagValue(args, i, arg);
    i++;
    options.sourceReelTransitionSeconds = parsePositiveIntegerValue(raw, arg);
  } else if (arg === '--reel-loop') {
    options.sourceReelLoop = true;
  } else if (arg === '--no-reel-loop') {
    options.sourceReelLoop = false;
  } else if (arg === '--reel-workdir') {
    const raw = expandHomePath(requireFlagValue(args, i, arg));
    i++;
    options.sourceReelWorkdir = raw;
  } else if (arg === '--reel-output') {
    const raw = expandHomePath(requireFlagValue(args, i, arg));
    i++;
    options.sourceReelOutput = raw;
  } else if (arg === '--reel-image-prompt') {
    const raw = requireFlagValue(args, i, arg);
    i++;
    options.sourceReelImagePrompt = raw;
  } else if (arg === '--reel-transition-prompt') {
    const raw = requireFlagValue(args, i, arg);
    i++;
    options.sourceReelTransitionPrompt = raw;
  } else if (arg === '--reel-transition-prompts') {
    const raw = requireFlagValue(args, i, arg);
    i++;
    options.sourceReelTransitionPrompts = raw;
  } else if (arg === '--reel-plan-only' || arg === '--reel-dry-run') {
    options.sourceReelPlanOnly = true;
  } else if (arg === '--reel-concurrency') {
    const raw = requireFlagValue(args, i, arg);
    i++;
    options.sourceReelConcurrency = parsePositiveIntegerValue(raw, arg, 1, 8);
  } else if (arg === '--reel-model') {
    const raw = requireFlagValue(args, i, arg);
    i++;
    options.sourceReelModel = raw;
  } else if (arg === '--reel-target-resolution') {
    const raw = requireFlagValue(args, i, arg);
    i++;
    options.sourceReelTargetResolution = parsePositiveIntegerValue(raw, arg, 480, 1536);
  } else if (arg === '--remix-audio') {
    const inArg = requireFlagValue(args, i, arg + ' (input video)');
    i++;
    const outArg = requireFlagValue(args, i, arg + ' (output video)');
    i++;
    options.remixAudio = inArg;
    options.remixAudioOutput = outArg;
  } else if (arg === '--bed-audio') {
    const raw = requireFlagValue(args, i, arg);
    i++;
    options.bedAudio = raw;
  } else if (arg === '--audio-loop') {
    options.audioLoop = true;
  } else if (arg === '--audio-fade-in') {
    const raw = requireFlagValue(args, i, arg);
    i++;
    options.audioFadeIn = parseNonNegativeNumberValue(raw, arg);
  } else if (arg === '--audio-fade-out') {
    const raw = requireFlagValue(args, i, arg);
    i++;
    options.audioFadeOut = parseNonNegativeNumberValue(raw, arg);
  } else if (arg === '--mix-audio') {
    const raw = requireFlagValue(args, i, arg);
    i++;
    options.mixAudio = raw;
  } else if (arg === '--mix-at') {
    const raw = requireFlagValue(args, i, arg);
    i++;
    options.mixAt = parseNonNegativeNumberValue(raw, arg);
  } else if (arg === '--mix-gain') {
    const raw = requireFlagValue(args, i, arg);
    i++;
    options.mixGain = parseNumberValue(raw, arg);
  } else if (arg === '--list-media') {
    // Optional type argument (images|audio|all), default: images
    const next = args[i + 1];
    if (next && !next.startsWith('-') && ['images', 'audio', 'all'].includes(next)) {
      i++;
      options.listMedia = next;
    } else {
      options.listMedia = 'images';
    }
  } else if (arg === '--list-models' || arg === '--live-models') {
    options.liveModelAction = 'list';
    const next = args[i + 1];
    if (next && !next.startsWith('-')) {
      i++;
      options.liveModelQuery = next;
    }
  } else if (arg === '--search-models' || arg === '--find-models') {
    const raw = requireFlagValue(args, i, arg);
    i++;
    options.liveModelAction = 'search';
    options.liveModelQuery = raw;
  } else if (arg === '--model-media') {
    const raw = requireFlagValue(args, i, arg);
    i++;
    if (!['image', 'video', 'audio', 'model', 'all'].includes(raw)) {
      fatalCliError('--model-media must be one of image, video, audio, model, or all.', {
        code: 'INVALID_ARGUMENT',
        details: { value: raw }
      });
    }
    options.liveModelMedia = raw;
  } else if (arg === '--model-network') {
    const raw = requireFlagValue(args, i, arg);
    i++;
    if (!['fast', 'relaxed'].includes(raw)) {
      fatalCliError('--model-network must be fast or relaxed.', {
        code: 'INVALID_ARGUMENT',
        details: { value: raw }
      });
    }
    options.liveModelNetwork = raw;
  } else if (arg === '--model-tag') {
    const raw = requireFlagValue(args, i, arg);
    i++;
    options.liveModelTags.push(raw);
  } else if (arg === '--list-personal-loras') {
    if (options.personalLoraAction) fatalCliError('Choose one personal LoRA action.', { code: 'INVALID_ARGUMENT' });
    options.personalLoraAction = 'list';
  } else if ((arg === '--get-personal-lora' || arg === '--import-lora' || arg === '--remove-personal-lora')) {
    if (options.personalLoraAction) fatalCliError('Choose one personal LoRA action.', { code: 'INVALID_ARGUMENT' });
    options.personalLoraAction = { '--get-personal-lora': 'get', '--import-lora': 'import', '--remove-personal-lora': 'remove' }[arg];
    options.personalLoraValue = requireFlagValue(args, i, arg);
    i++;
  } else if (arg === '--personal-lora-name' || arg === '--personal-lora-model') {
    options[arg === '--personal-lora-name' ? 'personalLoraName' : 'personalLoraModel'] = requireFlagValue(args, i, arg);
    i++;
  } else if (arg === '--confirm-lora-rights') {
    options.personalLoraRightsConfirmed = true;
  } else if (arg === '--include-personal-loras') {
    options.includePersonalLoras = true;
  } else if (arg === '--list-loras' || arg === '--loras-catalog') {
    options.loraCatalogAction = 'list';
    const next = args[i + 1];
    if (next && !next.startsWith('-')) {
      i++;
      options.loraCatalogQuery = next;
    }
  } else if (arg === '--search-loras' || arg === '--find-loras') {
    const raw = requireFlagValue(args, i, arg);
    i++;
    options.loraCatalogAction = 'search';
    options.loraCatalogQuery = raw;
  } else if (arg === '--lora-catalog-model') {
    const raw = requireFlagValue(args, i, arg);
    i++;
    options.loraCatalogModel = raw;
  } else if (arg === '--lora-category') {
    const raw = requireFlagValue(args, i, arg);
    i++;
    options.loraCatalogCategory = raw;
  // --- Hosted Sogni API paths ---
  } else if (arg === '--api-chat') {
    options.apiChat = true;
  } else if (arg === '--durable-chat') {
    options.apiChat = true;
    options.durableChat = true;
  } else if (arg === '--api-base-url' || arg === '--api-base') {
    const raw = requireFlagValue(args, i, arg);
    i++;
    options.apiBaseUrl = raw;
    cliSet.apiBaseUrl = true;
  } else if (arg === '--llm-model') {
    const raw = requireFlagValue(args, i, arg);
    i++;
    options.llmModel = raw;
    cliSet.llmModel = true;
  } else if (arg === '--task-profile') {
    const raw = requireFlagValue(args, i, arg);
    i++;
    options.apiTaskProfile = raw;
    cliSet.apiTaskProfile = true;
  } else if (arg === '--max-tokens' || arg === '--max-completion-tokens') {
    const raw = requireFlagValue(args, i, arg);
    i++;
    options.apiMaxTokens = parsePositiveIntegerValue(raw, arg);
    cliSet.apiMaxTokens = true;
  } else if (arg === '--thinking') {
    options.apiThinking = true;
    cliSet.apiThinking = true;
  } else if (arg === '--no-thinking') {
    options.apiThinking = false;
    cliSet.apiThinking = true;
  } else if (arg === '--api-tools') {
    const raw = requireFlagValue(args, i, arg);
    i++;
    options.apiTools = raw;
    cliSet.apiTools = true;
  } else if (arg === '--no-api-tool-execution') {
    options.apiToolExecution = false;
  } else if (arg === '--system') {
    const raw = requireFlagValue(args, i, arg);
    i++;
    options.apiSystemPrompt = raw;
    cliSet.apiSystemPrompt = true;
  } else if (arg === '--list-api-models' || arg === '--api-models') {
    options.apiModelAction = 'list';
  } else if (arg === '--get-api-model' || arg === '--api-model') {
    const raw = requireFlagValue(args, i, arg);
    i++;
    options.apiModelAction = 'get';
    options.apiModelId = raw;
  } else if (arg === '--list-replays' || arg === '--list-replay-records') {
    options.apiReplayAction = 'list';
    const next = args[i + 1];
    if (next && !next.startsWith('-')) {
      i++;
      options.apiReplayLimit = parsePositiveIntegerValue(next, arg);
    }
  } else if (arg === '--get-replay' || arg === '--get-replay-record') {
    const raw = requireFlagValue(args, i, arg);
    i++;
    options.apiReplayAction = 'get';
    options.apiReplayId = raw;
  } else if (arg === '--ingest-replay' || arg === '--ingest-replay-record') {
    const raw = requireFlagValue(args, i, arg);
    i++;
    options.apiReplayAction = 'ingest';
    options.apiReplayInput = raw;
  } else if (arg === '--skip-redact' || arg === '--no-redact') {
    // Escape hatch for trusted offline debugging only. By default every
    // RunRecord that leaves the CLI is run through redactRunRecord /
    // redactPayload so signed URLs, bearer tokens, and JWTs can't leak.
    options.skipRedact = true;
  } else if (arg === '--turn-classify') {
    options.contractAction = 'classify';
  } else if (arg === '--compile-tools') {
    options.contractAction = 'compile';
  } else if (arg === '--dispatch-tool') {
    const raw = requireFlagValue(args, i, arg);
    i++;
    options.contractAction = 'dispatch';
    options.contractToolName = raw;
  } else if (arg === '--tool-args') {
    const raw = requireFlagValue(args, i, arg);
    i++;
    options.contractToolArgs = raw;
  } else if (arg === '--turn-source') {
    const raw = requireFlagValue(args, i, arg);
    i++;
    options.contractTurnSource = raw;
  } else if (arg === '--storyboard-plan') {
    // Local-only: build a storyboard project + per-model compiled prompt
    // using the shared buildStoryboardProject / compileForModel adapters
    // (the same primitives that drive the hosted storyboard pipeline)
    // and print the result. Does not call the network.
    options.storyboardPlanAction = true;
  } else if (arg === '--storyboard-frames-local' || arg === '--storyboard-plan-frames') {
    const raw = requireFlagValue(args, i, arg);
    i++;
    options.storyboardPlanFrames = parsePositiveIntegerValue(raw, arg);
  } else if (arg === '--storyboard-plan-model') {
    const raw = requireFlagValue(args, i, arg);
    i++;
    options.storyboardPlanModel = raw;
  } else if (arg === '--storyboard-plan-stage') {
    const raw = requireFlagValue(args, i, arg);
    i++;
    options.storyboardPlanStage = raw;
  } else if (arg === '--api-workflow' || arg === '--creative-workflow') {
    options.apiWorkflowAction = 'start';
    const next = args[i + 1];
    if (next && !next.startsWith('-') && normalizeApiWorkflowTemplate(next)) {
      i++;
      options.apiWorkflowTemplate = next;
      cliSet.apiWorkflowTemplate = true;
    }
  } else if (arg === '--workflow-input') {
    const raw = requireFlagValue(args, i, arg);
    i++;
    options.apiWorkflowInput = raw;
    cliSet.apiWorkflowInput = true;
  } else if (arg === '--workflow-title') {
    const raw = requireFlagValue(args, i, arg);
    i++;
    options.apiWorkflowTitle = raw;
    cliSet.apiWorkflowTitle = true;
  } else if (arg === '--workflow-idempotency-key' || arg === '--idempotency-key') {
    const raw = requireFlagValue(args, i, arg);
    i++;
    options.apiWorkflowIdempotencyKey = raw;
    cliSet.apiWorkflowIdempotencyKey = true;
  } else if (arg === '--workflow-max-cost' || arg === '--max-workflow-cost') {
    const raw = requireFlagValue(args, i, arg);
    i++;
    options.apiWorkflowMaxCost = parseNonNegativeNumberValue(raw, arg);
    cliSet.apiWorkflowMaxCost = true;
  } else if (arg === '--confirm-cost') {
    options.apiWorkflowConfirmCost = true;
    cliSet.apiWorkflowConfirmCost = true;
  } else if (arg === '--no-confirm-cost') {
    options.apiWorkflowConfirmCost = false;
    cliSet.apiWorkflowConfirmCost = true;
  } else if (arg === '--storyboard-frames') {
    const raw = requireFlagValue(args, i, arg);
    i++;
    options.storyboardFrames = parsePositiveIntegerValue(raw, arg);
    cliSet.storyboardFrames = true;
  } else if (arg === '--video-prompt') {
    const raw = requireFlagValue(args, i, arg);
    i++;
    options.apiVideoPrompt = raw;
    cliSet.apiVideoPrompt = true;
  } else if (arg === '--negative-prompt') {
    const raw = requireFlagValue(args, i, arg);
    i++;
    options.apiNegativePrompt = raw;
    cliSet.apiNegativePrompt = true;
  } else if (arg === '--generate-audio') {
    options.apiGenerateAudio = true;
    cliSet.apiGenerateAudio = true;
  } else if (arg === '--no-generate-audio') {
    options.apiGenerateAudio = false;
    cliSet.apiGenerateAudio = true;
  } else if (arg === '--expand-prompt') {
    options.apiExpandPrompt = true;
    cliSet.apiExpandPrompt = true;
  } else if (arg === '--no-expand-prompt') {
    options.apiExpandPrompt = false;
    cliSet.apiExpandPrompt = true;
  } else if (arg === '--watch-workflow' || arg === '--watch') {
    options.apiWorkflowWatch = true;
  } else if (arg === '--list-workflows') {
    options.apiWorkflowAction = 'list';
  } else if (arg === '--get-workflow') {
    const raw = requireFlagValue(args, i, arg);
    i++;
    options.apiWorkflowAction = 'get';
    options.apiWorkflowId = raw;
  } else if (arg === '--workflow-events') {
    const raw = requireFlagValue(args, i, arg);
    i++;
    options.apiWorkflowAction = 'events';
    options.apiWorkflowId = raw;
  } else if (arg === '--stream-workflow') {
    const raw = requireFlagValue(args, i, arg);
    i++;
    options.apiWorkflowAction = 'stream';
    options.apiWorkflowId = raw;
  } else if (arg === '--cancel-workflow') {
    const raw = requireFlagValue(args, i, arg);
    i++;
    options.apiWorkflowAction = 'cancel';
    options.apiWorkflowId = raw;
  } else if (arg === '--resume-workflow') {
    const raw = requireFlagValue(args, i, arg);
    i++;
    options.apiWorkflowAction = 'resume';
    options.apiWorkflowId = raw;
  // --- Memory commands ---
  } else if (arg === '--memory-set') {
    options.memoryAction = 'set';
    options.memoryKey = requireFlagValue(args, i, arg); i++;
    options.memoryValue = requireFlagValue(args, i, arg + ' (value)'); i++;
  } else if (arg === '--memory-get') {
    options.memoryAction = 'get';
    options.memoryKey = requireFlagValue(args, i, arg); i++;
  } else if (arg === '--memory-list') {
    options.memoryAction = 'list';
  } else if (arg === '--memory-remove' || arg === '--memory-delete') {
    options.memoryAction = 'remove';
    options.memoryKey = requireFlagValue(args, i, arg); i++;
  } else if (arg === '--memory-category') {
    options.memoryCategory = requireFlagValue(args, i, arg); i++;
  // --- Personality commands ---
  } else if (arg === '--personality-set') {
    options.personalityAction = 'set';
    options.personalityText = requireFlagValue(args, i, arg); i++;
  } else if (arg === '--personality-get') {
    options.personalityAction = 'get';
  } else if (arg === '--personality-clear') {
    options.personalityAction = 'clear';
  // --- Persona commands ---
  } else if (arg === '--persona-add') {
    options.personaAction = 'add';
    options.personaName = requireFlagValue(args, i, arg); i++;
  } else if (arg === '--persona-account-after') {
    options.personaAccountAfter = requireFlagValue(args, i, arg); i++;
  } else if (arg === '--persona-list-account') {
    options.personaAction = 'list-account';
  } else if (arg === '--persona-import-account') {
    options.personaAction = 'import-account';
    options.personaName = requireFlagValue(args, i, arg); i++;
  } else if (arg === '--persona-list') {
    options.personaAction = 'list';
  } else if (arg === '--persona-remove' || arg === '--persona-delete') {
    options.personaAction = 'remove';
    options.personaName = requireFlagValue(args, i, arg); i++;
  } else if (arg === '--persona-resolve') {
    options.personaAction = 'resolve';
    options.personaName = requireFlagValue(args, i, arg); i++;
  } else if (arg === '--persona') {
    // Shorthand: resolve persona + generate with context
    options.personaAction = 'generate';
    options.personaName = requireFlagValue(args, i, arg); i++;
  } else if (arg === '--relationship') {
    options.personaRelationship = requireFlagValue(args, i, arg); i++;
  } else if (arg === '--description') {
    options.personaDescription = requireFlagValue(args, i, arg); i++;
  } else if (arg === '--tags') {
    options.personaTags = requireFlagValue(args, i, arg).split(',').map(s => s.trim()); i++;
  } else if (arg === '--voice') {
    options.personaVoice = requireFlagValue(args, i, arg); i++;
  } else if (arg === '--voice-clip') {
    options.personaVoiceClip = expandHomePath(requireFlagValue(args, i, arg)); i++;
  // --- Content filter ---
  } else if (arg === '--no-filter') {
    options.noFilter = true;
  } else if (arg === '--last-image') {
    // Use image from last render as reference/context
    if (existsSync(LAST_RENDER_PATH)) {
      const lastRender = JSON.parse(readFileSync(LAST_RENDER_PATH, 'utf8'));
      let lastImagePath = null;
      if (lastRender.localPath && existsSync(lastRender.localPath)) {
        lastImagePath = lastRender.localPath;
      } else if (lastRender.urls?.[0]) {
        lastImagePath = lastRender.urls[0];
      }
      if (lastImagePath) {
        // Will be resolved later: video uses refImage, image editing uses contextImages
        options._lastImagePath = lastImagePath;
      }
    }
  } else if (arg === '--detach' || arg === '--no-wait') {
    options.detach = true;
  } else if (arg === '--cancel-on-timeout') {
    options.cancelOnTimeout = true;
  } else if (arg === '--wait') {
    options.projectWait = true;
  } else if (arg === '--status' || arg === '--result') {
    const projectId = requireFlagValue(args, i, arg);
    i++;
    options.projectLookup = { action: arg.slice(2), projectId };
  } else if (arg === '--recent') {
    // Optional look-back in hours: `--recent` or `--recent 6`.
    const next = args[i + 1];
    let hours = 24;
    if (next !== undefined && /^\d+(\.\d+)?$/.test(next)) {
      hours = Number(next);
      i++;
      if (!(hours > 0) || hours > 168) {
        fatalCliError('--recent hours must be between 0 and 168 (7 days).', {
          code: 'INVALID_ARGUMENT',
          details: { flag: '--recent', value: next }
        });
      }
    }
    options.projectLookup = { action: 'recent', hours };
  } else if (arg === '--last') {
    // Show last render info. Use CLI_WANTS_JSON (precomputed from raw argv)
    // because --json may appear after --last in the argument list.
    if (existsSync(LAST_RENDER_PATH)) {
      const rawLastRender = readFileSync(LAST_RENDER_PATH, 'utf8');
      if (CLI_WANTS_JSON) {
        let lastRecord;
        try { lastRecord = JSON.parse(rawLastRender); } catch { lastRecord = { raw: rawLastRender }; }
        console.log(JSON.stringify({ success: true, ...lastRecord }));
      } else {
        console.log(rawLastRender);
      }
      process.exit(0);
    }
    if (CLI_WANTS_JSON) {
      console.log(JSON.stringify({
        success: false,
        error: 'No previous render found.',
        errorCode: 'NO_LAST_RENDER',
        hint: 'Generate something first; the last render is recorded automatically.'
      }));
    } else {
      console.error('No previous render found.');
    }
    process.exit(1);
  } else if (arg === '--json') {
    options.json = true;
  } else if (arg === '--strict-size') {
    options.strictSize = true;
    cliSet.strictSize = true;
  } else if (arg === '-q' || arg === '--quiet') {
    options.quiet = true;
  } else if (arg === '--estimate-video-cost') {
    options.estimateVideoCost = true;
  } else if (arg === '--quote') {
    options.quote = true;
  } else if (arg === '--receipt') {
    options.receipt = true;
  } else if (arg === '--progress-events') {
    options.progressEvents = true;
  } else if (arg === '--balance' || arg === '--balances') {
    options.showBalance = true;
  } else if (arg === '--version' || arg === '-V') {
    options.showVersion = true;
  } else if (arg === '--doctor' || (arg === 'doctor' && i === 0)) {
    options.doctor = true;
  } else if (arg === '--no-update-check') {
    // Update-check opt-out handled at module load; no-op here so the parser
    // doesn't reject it as an unknown option.
  } else if (arg === '--help') {
    console.log(`
sogni-agent - Generate images, videos, and music using Sogni AI

Usage: sogni-agent [options] "prompt"

Image Options:
  -o, --output <path>   Save to file (otherwise prints URL)
  -Q, --quality <tier>  Quality preset: fast|hq|pro (auto-selects model/steps/size)
  -m, --model <id>      Model (default: z_image_turbo_bf16, overrides --quality)
  -w, --width <px>      Width (default: 512)
  -h, --height <px>     Height (default: 512)
  -n, --count <num>     Number of outputs (default: 1)
  -s, --seed <num>      Use specific seed
  --last-seed           Reuse seed from previous render
  --seed-strategy <s>   Seed strategy: random|prompt-hash
  --multi-angle         Multiple angles LoRA mode (Qwen Image Edit)
  --angles-360          Generate 8 azimuths (front -> front-left)
  --angles-360-video [path]  Assemble a looping 360 mp4 using i2v between angles (requires ffmpeg)
  --video-model <id>    Override i2v model for 360 video (e.g. wan_v2.2-14b-fp8_i2v for higher quality)
  --azimuth <key>       front|front-right|right|back-right|back|back-left|left|front-left
  --elevation <key>     low-angle|eye-level|elevated|high-angle
  --distance <key>      close-up|medium|wide
  --angle-strength <n>  LoRA strength for multiple_angles (default: 0.9)
  --angle-description <text>  Optional subject description
  --output-format <f>   Images: png|jpg|webp|gif (GIF: GPT Image 2.6); video: mp4|mov (MOV: Seedance 2.5/2.6, HappyWan)
  --no-prompt-metadata  Omit prompt/settings metadata from worker image outputs
  --return-last-frame   Export the final video frame as an image (Seedance 2.5/2.6, HappyWan)
  --image-complexity <q> GPT Image 2.6: low|medium|high planning effort
  --image-frame-count <n> GIF: 2-16 frames (default 9), use --output-format gif
  --image-frame-duration-ms <n> GIF: 20-2000 ms per frame (default 200)
  --image-markup-url <url> Transparent annotation PNG for the first edit reference
  --image-quality <q>   GPT Image: low|medium|high; 2.5 and 2.6 also xhigh|max
  --image-background <b>  auto|opaque; 2.5/2.6 also transparent (PNG/WebP)
  --image-output-compression <n>  JPEG/WebP compression, integer 0–100
  --image-mask <path|url>  PNG alpha mask of first --context image, same size
  --sampler <name>      Sampler (images/music; H3 LightX2V Turbo: euler|er_sde|sa_solver; FastH3: euler)
  --scheduler <name>    Scheduler (model-dependent)
  --lora <id>           Image LoRA id (repeatable; order is significant)
  --loras <ids>         Comma-separated LoRA ids
  --lora-strength <n>   LoRA strength (repeatable)
  --lora-strengths <n>  Comma-separated LoRA strengths
  -c, --context <path>  Context image for editing (can use multiple); without -m edits with
                        krea2_identity_edit_v1_2, or flux3_image_klein_sd_int8_convrot for 3-10 images
  --last-image          Use last generated image as context
  --segment <path|url>  SAM 3 object selection; returns one original-size PNG mask
  --segment-point <x,y> Include point, normalized 0–1; repeat to refine
  --segment-exclude <x,y> Exclude point, normalized 0–1; repeat to refine
  --segment-box <x0,y0,x1,y1> Object bounds, normalized 0–1
  --segment-text <text> Object description; combine with boxes, never points
  --upscale <path|url>  Promptless NVIDIA RTX VSR upscale, up to 16K (one source image)
  --upscale-scale <n>   Enlarge longest edge by 2, 3, or 4 (default: 2)
  --target-longest-edge <px>  Explicit output longest edge, up to 15360 (overrides scale)
  --segment-video <path|url>  Track one selected object; return a lossless, frame-aligned mask MP4
  --segment-frame <index>     Zero-based frame the selection refers to (default: 0)
  --segment-object <index>    Candidate in confidence order (default: 0)
  --upscale-video <path|url>  Promptless FlashVSR upscale of one video to 1080p/1440p (keeps frames, fps, audio)
  --upscale-model <m>         Upscaler for --upscale-video: flashvsr (default) or relayvsr (reaches 2160p)
  --upscale-resolution <p>    Output short edge for --upscale-video: 1080 or 1440, or 2160 with relayvsr (default: 1440; 1080 below 720p)

Photobooth (Face Transfer):
  --photobooth            Face transfer mode (InstantID + SDXL Turbo)
  --ref <path|url>        Face image (required with --photobooth)
  --cn-strength <n>       ControlNet strength (default: 0.8)
  --cn-guidance-end <n>   ControlNet guidance end point (default: 0.3)

3D and Background Removal:
  --image-to-3d <image>  Pixal3D: original image to binary GLB (alias --pixal3d); with views, the FRONT view
  --left-view <image>    Pixal3D multi-view: the subject turned so ITS OWN left side faces the camera
                         (it faces screen-left)
  --back-view <image>    Pixal3D multi-view: the subject seen from behind
  --right-view <image>   Pixal3D multi-view: ITS OWN right side faces the camera (it faces screen-right).
                         Any subset of views selects pixal3d_multiview_int8_i23d; views are named by the
                         subject's sides, not the viewer's. Templates that label the subject's right side
                         "left" build a model turned 180 degrees.
  --shape-resolution <n> 1024 (default) or 1536; optional --mesh-faces 5000–700000
  --texture-size <n>     1024–4096; --normal-map-size 512–2048; --ao-map-size 256–1024
  --decompose-image <image>    Split one original file or URL into editable PNGs; -o selects a new directory
  --layers N                  Number of layers (default 6)
  --layer-list <file>         JSON parts with description, optional name and box, front to back
  --layer-options             Show the available layer modes, counts and actions
  --layer-mode <mode>         Select a mode from --layer-options
  --boxes <file>              JSON part list or xyxy boxes paired with --layer-list (0–999)
  --bucket <size>             1024 (default) or 512 (draft); --quote prices one layer set
  --remove-background <image>  BiRefNet transparent PNG; --matte returns soft mask

Speech Options:
  --speech              Read the exact prompt as speech; output WAV by default
  --speech-mode <mode>   voice (default), clone, or design
  --speech-voice <id>    serena (default), vivian, uncle_fu, ryan, aiden, ono_anna, sohee, eric, dylan
  --voice-description <text>  Optional delivery direction; required for design
  --voice-reference <audio>   Required 3–30 second recording for clone (needs ffprobe)
  --voice-transcript <text>   Optional transcript of clone reference
  --speech-creativity <n>     Speech temperature 0.1–2; --language auto or language name
  --speech-speed <n>          Seed TTS 3.0 speed multiplier (-m seed-tts-3-0)
  --speech-volume <n>         Seed TTS 3.0 volume multiplier (-m seed-tts-3-0)
  --speech-pitch <n>          Seed TTS 3.0 pitch shift (-m seed-tts-3-0)
  --speech-captions           Seed TTS 3.0 timed SRT/JSON captions (-m seed-tts-3-0)
  --speech-sample-rate <hz>   Seed TTS 3.0 sample rate (-m seed-tts-3-0)
  --speech-bitrate <bps>      Seed TTS 3.0 compressed bitrate: 64000 or 160000 (-m seed-tts-3-0)
  --speech-silence-ms <ms>    Seed TTS 3.0 trailing silence 0–30000 ms (-m seed-tts-3-0)
  --no-speech-normalize       Disable Seed TTS 3.0 automatic number/date normalization
  --speech-markdown           Enable Seed TTS 3.0 Markdown parsing
  --speech-private-voice <id> Seed TTS 3.0 private cloned voice UUID (omits preset voice)
  --speech-activate-voice     Activate a private voice on first use
  --speech-similarity-boost   Boost timbre similarity for a private cloned voice
  --speech-session-id <id>    Session ID for multi-turn / chapter continuity (-m seed-tts-3-0)
  --speech-dictionary-revision <n>  Apply saved pronunciation dictionary revision (-m seed-tts-3-0)
  --speech-ssml               Seed TTS 3.0 SSML input mode (-m seed-tts-3-0)

Seed Audio 1.5 Options:
  --seed-audio <op>           Seed Audio 1.5 operation: generate|translate|separate (-m seed-audio-1-5 | seed-audio-1-5-uncensored)
  --seed-audio-target-language <lang>  Target dubbing language for translate (e.g. es-MX)
  --seed-audio-dialogue-enhancement <off|low|medium|high>  Dubbing dialogue clarity (translate)
  --seed-audio-glossary <term[=translation]>  Repeatable dubbing glossary entry (up to 20)
  --seed-audio-subtitle-url <url>  Signed custom SRT URL for translate (mutually exclusive with glossary)
  --seed-audio-max-seconds <n>  Billing cap in seconds (1–360 generate, 1–2160 separate)
  --seed-audio-include <csv>  Optional artifact IDs (e.g. video_url,subtitles.srt)
  --seed-audio-quote-id <id>  Optional pinned quote ID from /api/v1/job-audio/quote

Music Options:
  --music               Generate music/audio instead of image
  --music-model <id>    Music model: music3 (default, MiniMax Music 3)|turbo|sft (ACE-Step), or full model ID
  --lyrics <text>       Song lyrics; Music 3 uses plain section tags ([Verse], [Chorus]) and gets an
                        [Intro]..[Outro] section skeleton when no lyrics are given
  --language <code>     Lyrics language code (ACE-Step; Music 3 gets it in the prompt)
  --duration <sec>      Music 3: 10–300s, default 60, a ceiling; ACE-Step: 10–600s, default 30
  --length <sec>        Alias for --duration
  --bpm <num>           Beats per minute (30-300; ACE-Step control, Music 3 gets it in the prompt)
  --keyscale <text>     Key/scale, e.g. "C major" (ACE-Step control, Music 3 gets it in the prompt)
  --timesig <n>         Time signature: 2|3|4|6 (also accepts 4/4; Music 3 gets it in the prompt)
  --composer-mode       Enable AI composer mode (ACE-Step only)
  --no-composer-mode    Disable AI composer mode (ACE-Step only)
  --prompt-strength <n> Prompt adherence (0-10)
  --creativity <n>      Composition variation/temperature (0-2, ACE-Step only)
  --music-shift <n>     Audio model shift parameter (1-6, ACE-Step only)
                        Without --music-model, an ACE-Step-only setting or a duration over 300s
                        runs on ACE-Step 1.5 XL Turbo and says so on stderr
  --audio-format <f>    Alias for --output-format: mp3|flac|wav

Video Options:
  --video, -v           Generate video instead of image
  --workflow <type>     Video workflow: t2v|i2v|r2v|s2v|ia2v|a2v|v2v|animate-move|animate-replace
                        Seedance also takes the prompt guide's frame modes: i2v (--ref), l2v (--ref-end), flf (both)
  --seedance-task-type <type> Seedance 2.5/2.6 loose-reference operation: reference|edit|extend
  PixVerse V7 (-m pixverse-v7, pixverse, pixverse-7, pixverse7, pixversev7, pixverse-video)
    SFW only. Premium Spark per output second plus combined reference video seconds rounded up.
    3-60 whole seconds (default 5), 24 fps, free native audio on by default, MP4 only.
    --target-resolution 480|720|1080|2K (default 720), --video-ratio 21:9|16:9|3:2|4:3|1:1|3:4|2:3|9:16
    Use --ref for one opening image alone. Fusion accepts -c images (30), --ref-video (5),
    --ref-audio (5, audio alone allowed), 40 total. Clips must be 3-30s, 30s combined per type.
    Follow @Image1 , @Video1 and @Audio1 with spaces. Up to 20,000 characters. Seed 0-2147483647.
    No end frame, edit, extend, last-frame export, task type, LoRAs, negative prompt, prompt extend or sampling controls.
  --reference-task-type <type> HappyWan loose-reference operation: reference|edit|extend (edit/extend require --ref-video)
  --seedance-draft      Seedance 2.5: render a 480p draft that --seedance-finalize can render at 1080p or 4K
  --seedance-finalize <draft-job-id> Seedance 2.5: render that draft at 1080p by default; --target-resolution 2160 selects 4K.
                        Its prompt, media, length, ratio, seed and audio are inherited; send none of them.
  --video-ratio <ratio> Ratio for Wan 3 (adaptive|16:9|4:3|1:1|3:4|9:16) or HappyWan (adds 21:9)
  --wan3-ratio <ratio>  Wan 3 ratio: adaptive|16:9|4:3|1:1|3:4|9:16
  --smart-duration, --no-smart-duration  Let Wan 3 choose 2-30s, or use --duration
  --reference-file-url <url> Wan 3 public HTTPS document context (one, up to 100 MB; supported paged formats up to 50 pages)
  --reference-link-url <url> Wan 3 public HTTPS webpage context (one; mutually exclusive with file)
  --fps <num>           Frames per second (model default unless set)
  --duration <sec>      Duration in seconds (default: 5); HappyWan: 2-45s; Seedance 2.5 edit requires @Video1's source duration
  --frames <num>        Override total frames (optional)
  --target-resolution <px> Short-side target that preserves aspect ratio (Seedance 2.5 Flash: 480 or 720; standard Seedance 2.5: 480, 720, 1080 or 2160 (4K); Wan 3: 480, 720 (default) or 1080; HappyWan: 480, 720 or 1080 (default)).
                         MiniMax H3 FastH3 and Ref2VA Two-Stage: the delivered size, 720, 1080, or 2K (1440; default),
                         rendered on a half-size canvas (672x384, 960x544, 1344x768)
  --auto-resize-assets  Auto-resize video reference assets (default)
  --no-auto-resize-assets  Disable auto-resize for video assets
  --estimate-video-cost Estimate video cost and exit
  --ref <path|url>      Reference image for video (start frame; Picture 1 on H3 r2v)
  --ref-end <path|url>  End frame for interpolation/morphing; with --ref it
                         defaults to the LTX-2.5 i2v first/last-frame workflow
                         (last frame on Seedance; L2VA endpoint on MiniMax H3 i2v)
  --keyframe <image>@<sec> MiniMax H3 only: pin an image (path or URL) at that time inside the clip,
                         in addition to --ref/--ref-end. Repeatable, up to 8, strictly between the
                         first and last frame. H3 i2v/flf2v, FastH3 Sound to Video and Ref2VA models.
                         Describe what each keyframe shows in the prompt at its time. Two keyframes
                         are included in the price; each extra one adds a little.
  --forecast-cache <mode> MiniMax H3 Standard and Control: off (default), conservative or standard.
                         Renders finish sooner. The base price drops 25% on Standard and 40% on
                         Control with standard, or 12% and 35% with conservative. Two-stage,
                         reference and extra keyframe charges stay the same.
  --ref-audio <path|url> Audio reference. Repeatable on Seedance and H3 r2v (up to 3 total);
                         first entry is the primary, extras must be HTTPS URLs in CLI
                         direct-gen for Seedance; H3 r2v uploads local/remote files.
                         On LTX/WAN: single primary only (for ia2v/a2v/s2v lip-sync).
                         MiniMax H3 FastH3 audio-to-video: one file that drives the clip and is its soundtrack.
  --audio-start <sec>   Start offset into --ref-audio for audio-driven clips (FastH3 audio-to-video:
                         where the audio window begins; the window is the video length)
  --audio-duration <sec> Duration slice from --ref-audio (not MiniMax H3 FastH3 audio-to-video)
  --reference-audio-identity <path>  Voice identity clip for LTX native audio
  --voice-persona <name>  Use saved persona voice clip as LTX voice identity
  --ref-video <path|url> Video reference. Repeatable on Seedance and H3 r2v (up to 3 on Seedance 2.0
                         and H3, 5 on 2.5 Flash, 10 on 2.5);
                         first entry is the primary, extras must be HTTPS URLs in CLI
                         direct-gen for Seedance. On LTX/WAN: single primary for animate/v2v.
  --generate-audio, --no-generate-audio  Keep/strip H3 audio; enable/disable Wan 3 and Seedance native audio

Seedance Reference Modes (mutually exclusive on seedance2 / seedance2-mini / seedance2-mini-uncensored /
seedance2-fast / seedance2-5 / seedance2-5-flash / seedance2-5-flash-uncensored / seedance2-5-uncensored /
seedance2-6 / seedance2-6-uncensored / seedance2-6-flash / seedance2-6-flash-uncensored):
  - DEDICATED FRAME MODE: --ref (first frame) and/or --ref-end (last frame).
    Best when you want canonical first/last frame anchoring; do not attach loose
    image, video, or audio references to the same request.
  - LOOSE REFERENCE MODE: -c/--context image refs plus optional --ref-audio /
    --ref-video extras. Anchor frame intent in the prompt with @Image1, @Image2,
    @Video1, @Audio1 etc. (e.g. "Use @Image1 as the opening shot reference").
    Up to 9 image / 3 video / 3 audio / 12 total references per video request
    on the 2.0 family; seedance2-5, seedance2-5-uncensored, seedance2-6 and
    seedance2-6-uncensored raise the caps to 30 image / 10 video / 10 audio / 50 total
    (2.5 Flash and 2.6 Flash allow 10 image / 5 video / 5 audio / 20 total).
  - Typed IA2V exception: with --workflow ia2v, --ref is a loose @Image
    reference beside --ref-audio, not a first_frame anchor. --ref-end is invalid.
  Combining native frame anchors with any loose reference is rejected client-side.
  All three modalities pull caps from the canonical
  @sogni-ai/sogni-protocol seedance-reference-limits catalog.
  --video-start <sec>   Start offset into --ref-video for segmented V2V/animate
  --controlnet-name <n> ControlNet type for v2v: canny|pose|depth|detailer|outpaint|inpaint
  --control-type <n>    Alias for --controlnet-name
  --controlnet-strength <n>  ControlNet strength for v2v (0.0-1.0, default: 0.8)
  --mask <path|url>     Inpaint mask image for LTX v2v inpaint (white = regenerate)
  --outpaint-position <p> LTX outpaint anchor: center|top|bottom|left|right
  --outpaint-aspect-ratio <r> LTX outpaint target ratio, e.g. 16:9 or 9:16
  --sam2-coordinates <coords>  SAM2 click coords for animate-replace (x,y or x1,y1;x2,y2)
  --trim-end-frame      Trim last frame for seamless video stitching
  --first-frame-strength <n>  Keyframe strength for start frame (0.0-1.0)
  --last-frame-strength <n>   Keyframe strength for end frame (0.0-1.0)
  --looping, --loop     Create seamless loop (i2v only): A→B→A
  --last-image          Use last generated image as reference

SourceReel (folder of images → loopable video):
  --source-reel <dir>   Build a video reel from images in a folder (alias: --image-reel)
  --reel-plan-only      Print the planned clips/transitions without rendering
  --reel-image-seconds <sec>      Seconds per animated image clip (default: 3)
  --reel-transition-seconds <sec> Seconds per bridge transition (default: 3)
  --reel-loop / --no-reel-loop    Include final last→first transition (default: loop)
  --reel-image-prompt <text>      Motion prompt for each source image
  --reel-transition-prompt <text> Default transition style between images
  --reel-transition-prompts <json|@file>  Per-transition prompt array/object
  --reel-workdir <dir>  Use/create one working folder (default: <source>/sogni-source-reel-*)
  --reel-output <path>  Final merged mp4 path (default: inside working folder)
  --reel-model <id>     Video model for clips/transitions (default: WAN i2v lightx2v)
  --reel-concurrency <n> Parallel render jobs, 1-8 (default: 2)
  --reel-target-resolution <px> Inferred short side when -w/-h omitted (default: 768)

Hosted API Modes:
  --api-chat            Use /v1/chat/completions with Sogni creative-agent tools
  --durable-chat        Like --api-chat but routes through durable /v1/chat/runs + SSE
  --api-tools <mode>    creative-agent|creative-tools|none (default: creative-agent)
  --no-api-tool-execution  Ask for tool calls/plans but do not execute Sogni tools
  --llm-model <id>      LLM model for --api-chat (default: ${DEFAULT_LLM_MODEL})
  --task-profile <p>    LLM task profile for --api-chat: general|coding|reasoning
  --max-tokens <num>    Max chat completion tokens for --api-chat and storyboard planning (default: 4096)
  --thinking, --no-thinking  Toggle chat_template_kwargs.enable_thinking
  --system <text>       System prompt for --api-chat
  --list-api-models     List Sogni Intelligence LLM models from /v1/models
  --get-api-model <id>  Fetch one Sogni Intelligence model descriptor
  --list-replays [n]    List recent /v1/replay/records (default: 50)
  --get-replay <id>     Fetch one replay RunRecord
  --ingest-replay <json|@path>  POST a RunRecord to /v1/replay/records (use @path to load JSON from a file)
  --api-workflow       Start /v1/creative-agent/workflows with durable input.steps
                         Optional preset: storyboard-video
  --workflow-input <json|@path> JSON durable workflow input (use @path to load JSON from a file)
  --workflow-title <text> Title for generated workflow input
  --workflow-idempotency-key <key> Reuse safely when retrying a workflow start request
  --workflow-max-cost <n> Reject the workflow if estimated capacity units exceed n
  --confirm-cost, --no-confirm-cost  Forward explicit workflow cost confirmation
  --storyboard-frames <n> Frame/beat count for the storyboard-video preset
  --video-prompt <text> Motion prompt for the generated-keyframe durable workflow
  --negative-prompt <text> Negative prompt for generated workflow steps
  --generate-audio, --no-generate-audio  Toggle audio generation for generated video steps
  --expand-prompt, --no-expand-prompt    Toggle local video prompt rewriting; --no-expand-prompt preserves literal wording
  --watch-workflow      Stream workflow events after starting
  --list-workflows      List recent durable creative workflows
  --get-workflow <id>   Fetch a workflow snapshot
  --workflow-events <id> Fetch workflow event history
  --stream-workflow <id> Stream workflow events over SSE
  --cancel-workflow <id> Cancel a running workflow
  --resume-workflow <id> Resume a failed, partial, waiting, or running durable workflow
  --api-base-url <url>  Sogni API base URL (default: ${DEFAULT_API_BASE_URL})

General:
  -t, --timeout <sec>   Stop waiting after this many seconds (default: 30, video: 1800, music: 600;
                        at least 1800 on Relaxed).
                        Counted from submission; time the account's own plan concurrency limit
                        holds the project is not counted. The project is NOT cancelled; fetch it
                        later with --result
  --cancel-on-timeout   Cancel the project when --timeout runs out (the pre-3.53 behavior)
  --result-download-budget-stdio  Host integration: require a storage grant over stdin before each result chunk
  --detach, --no-wait   Submit, print the project id, and exit without waiting. The project keeps
                        running; follow it with --result <projectId> --wait
  --status <projectId>  Show a project's state and, while queued, why it is waiting
  --result <projectId>  Fetch a finished project's media (saved to -o when given), including one
                        that finished after an earlier run stopped waiting
  --wait                With --status/--result: wait over the live connection until the project
                        ends, then report it (bounded by --timeout, default 1800 s). Use this
                        instead of re-running --status in a loop
  --recent [hours]      List this account's completed projects from the last N hours
                        (default 24, max 168); fetch one with --result
  --quote               Price this exact request and exit without rendering: Sogni's quote for the
                        settings the render would send, plan coverage, Sogni's time estimate when it
                        has one, and the balance (JSON with --json). Plan coverage is the CLI's
                        reading of the account; Sogni decides again when the render is submitted
  --receipt             Add what Sogni recorded as the charge ("charge") to a finished render's
                        result and to --result; "charge": null with "chargeUnavailable" when the
                        record does not say. One extra read per project after it finishes
  --progress-events     Also write one "SOGNI_EVENT <json>" line to stderr per queue, model-loading,
                        start, progress, time-left and retry event while a render waits or runs,
                        including --result --wait and -q runs
  --steps <num>         Override steps (model-dependent)
  --guidance <num>      Override guidance (model-dependent)
  --transparent         Ming Image 0.2 Design only. Render a transparent PNG or WebP.
  --moss-rope-scale-x <num>  MOSS horizontal composition scale (0–100; neutral 1)
  --moss-rope-scale-y <num>  MOSS vertical composition scale (0–100; neutral 1)
  --token-type <type>   Token type: spark|sogni|auto (default: spark, auto retries with alternate)
  --billing-mode <mode> Billing: auto|subscription|tokens (default: server decides; "subscription"
                        requires Sogni Unlimited coverage, "tokens" opts out of it)
  --network <n>         Render on this Supernet: fast|relaxed (default: configured defaultNetwork, else fast).
  --priority            Opt in to Priority Fast on paid Unlimited: earlier queue placement, 1.5x fair-use consumption. Worker models only.
                        Relaxed queues can take hours; pair long renders with --detach
  --balance, --balances Show account, plan, and SPARK/SOGNI balances and exit
  --list-models [query] List live Supernet media models; optionally filter by query
  --search-models <q>   Search live models by ID or name (separator-insensitive)
  --model-media <type>  Filter model discovery: image|video|audio|model|all (default: all; model = 3D)
  --model-network <n>   Model discovery network: fast|relaxed (default: configured network)
  --model-tag <tag>     Filter by catalog tag, e.g. spicy or uncensored (repeatable, AND)
  --list-loras [query]  List the live LoRA catalog with each LoRA's strength contract
  --search-loras <q>    Search LoRAs by ID, name, category, or description
  --lora-catalog-model <id>  Only LoRAs compatible with that model id
  --lora-category <c>   Filter by catalog category, e.g. character or lighting
  --include-personal-loras  Include your ready imports in --list-loras / --search-loras
  --list-personal-loras List all your imports, statuses, supported models and limits
  --get-personal-lora <id>  Read one import's current status and requirements
  --import-lora <url>   Import a public Hugging Face or Civitai LoRA
  --personal-lora-name <name>  Name for --import-lora
  --personal-lora-model <id>   Base model for --import-lora (see --list-personal-loras)
  --confirm-lora-rights Confirm permission to use the imported file on Sogni
  --remove-personal-lora <id> Remove an entry from your library
  --doctor              Health check: Node, credentials, ffmpeg, auth, plan, config, version
  --snooze-update       Snooze the pending update reminder (1 day → 2 days → 1 week)
  --whats-new [version] Show bundled CHANGELOG entries (everything after <version> if given)
  --version, -V         Show sogni-agent version and exit
  --no-update-check     Skip the once-daily npm update check for this run
  login [--replace]     Sign in through the browser and save an API key for this computer
  self-update           Upgrade sogni-agent in place (npm/pnpm/yarn/bun auto-detected)
  prompt-guide <model> [--mode <mode>] [--json]
                        Print the prompt rules Sogni's own writers use for a model and mode
                        (t2v|i2v|l2v|flf|r2v|v2v|a2v|ia2v|extend|generate|edit|decompose|...); read them
                        before writing that model's prompt. Free and offline. With no model it
                        lists every guide
  --extract-last-frame <video> <image>  Extract last frame from a video (safe ffmpeg wrapper)
  --extract-first-frame <video> <image> Extract first frame from a video (safe ffmpeg wrapper)
  --extract-frame-at <video> <sec> <image> Extract a timestamped frame (safe ffmpeg wrapper)
  --trim-video <video> <start> <duration> <output> Create a frame-accurate H.264/AAC clip
  --verify-video <video> Verify streams and fully decode a video (safe ffmpeg/ffprobe wrapper)
  --concat-videos <out> <clips...>      Concatenate video clips (safe ffmpeg wrapper, min 2 clips).
                        Normalizes fps/size and fills silent audio so mismatched clips stitch cleanly.
  --concat-fps <n>      Override target fps for --concat-videos (default: highest clip fps)
  --concat-audio <path> Optional audio track to mux over --concat-videos output
  --concat-durations <s1,s2,...> Fit small picture shortfalls to planned slots with --concat-audio
  --concat-audio-start <sec> Start offset into --concat-audio
  --remix-audio <in> <out>  Rebuild a video's audio without re-encoding video (safe ffmpeg wrapper).
                        Combine with the audio flags below.
  --bed-audio <path>    Audio bed for --remix-audio (path or video; defaults to input's own audio)
  --audio-loop          Loop the bed to cover the full video duration (--remix-audio)
  --audio-fade-in <sec> Fade the bed in over <sec> seconds (--remix-audio)
  --audio-fade-out <sec> Fade the bed out over <sec> seconds at the tail (--remix-audio)
  --mix-audio <path>    Overlay one extra audio track, mixed with the bed (--remix-audio)
  --mix-at <sec>        Start offset for --mix-audio (default: 0)
  --mix-gain <db>       Gain in dB applied to --mix-audio (default: 0)
  --list-media [type]   List recent inbound media files (images|audio|all, default: images)
  --no-filter           Disable NSFW content filter
  --last                Show last render info (JSON)
  --json                Output JSON with all details
  --strict-size         Do not auto-adjust video size to satisfy i2v reference resizing constraints
  -q, --quiet           Suppress progress output

Memory (persistent user preferences):
  --memory-set <key> <value>  Save a preference (e.g. --memory-set preferred_style "watercolor")
  --memory-get <key>          Get a specific memory
  --memory-list               List all saved memories
  --memory-remove <key>       Delete a memory
  --memory-category <cat>     Category for --memory-set: preference|fact|context (default: preference)

Personality (custom agent instructions):
  --personality-set <text>    Set personality (e.g. --personality-set "Be concise, use cinematic lighting")
  --personality-get           Show current personality
  --personality-clear         Reset to default personality

Personas (named people with reference photos):
  --persona-add <name>        Add a persona (combine with --ref, --relationship, --description, --voice-clip)
  --persona-list              List local personas
  --persona-list-account      List one page of Personas saved in your Sogni account
  --persona-account-after <cursor> Read the next account Persona page
  --persona-import-account <id> Copy an account Persona and its original references into the local library (never overwrites)
  --persona-remove <name>     Remove a persona and its files
  --persona-resolve <name>    Show persona details and file paths
  --persona <name>            Generate using a persona's reference photo (image context, video ref frame)
  --relationship <type>       Persona relationship: self|partner|child|friend|pet (default: friend)
  --description <text>        Persona appearance description
  --tags <names>              Comma-separated nicknames/aliases
  --voice <text>              Voice description (accent, tone, pitch)
  --voice-clip <path>         Voice clip audio file for LTX 2.3 voice cloning

Image Models:
  z_image_turbo_bf16              Fast, general purpose (default)
  gpt-image-2                     OpenAI GPT Image 2 text-to-image and edit (up to 16 context images)
  gpt-image-2.5-sunburst           GPT Image 2.5 Sunburst: edits, masks, 16 references, transparency
  gpt-image-2.5-flare              GPT Image 2.5 Flare: edits, masks, 16 references, transparency
  seedream-5-5                      Seedream 5.5 Standard (also "Seedream", "Seedream 5.5 Filtered"), up to 4K.
  seedream-5-0-pro                  Seedream 5.0 Pro. Both Standard models use Premium Spark and support edits
                                     with 1-10 references and the content filter on. No likeness agreement required.
  seedream-5-0-pro-uncensored      Seedream 5.0 Pro Uncensored (also "Seedream 5 Pro Uncensored", "Seedream Uncensored"):
                                     text-to-image and edits (1-10 context images), 921,600-4,194,304 pixels up to 16:1,
                                     default 1536x1536. Use it only when asked for. It shares the Seedance 2.5 Uncensored
                                     likeness agreement (error 4103 until accepted in the Sogni app). Premium Spark only.
  seedream-5-5-uncensored          Seedream 5.5 Uncensored (also "Seedream 5.5", "Seedream 5.5 Spicy"):
                                     text-to-image and edits (1-10 context images), 921,600-8,294,400 pixels up to 16:1,
                                     default 1536x1536. Use it only when asked for by name; "Seedream Uncensored" stays on
                                     5.0 Pro. Same likeness agreement (error 4103 until accepted). Premium Spark only.
  flux3_image_klein_sd_int8_convrot  FLUX 3 Image Klein: text-to-image, image-to-image, edits (up to 10 context images)
  krea2_turbo_fp8_scaled          Krea 2 Turbo text-to-image
  ming-image-design               Ming Image 0.2 Design (12 steps, text-to-image, optional transparency)
  moss_image_sft_int8_convrot     MOSS-Image SFT text-to-image (50 steps, no reference editing)
  moss_image_sft_dmd8_int8_convrot MOSS-Image 8-Step text-to-image (CFG 1, Personal LoRAs)
  moss-steppe-2x                  MOSS Upscale 2x (Steppe, moss_image_sft_int8_convrot_steppe_2x, 1024x1024 or 2048x2048)
  kandinsky-imagesr2              Kandinsky ImageSR 2.0 tiled upscaler (--upscale -m kandinsky-imagesr2 --upscale-scale 1|2|4)
  dark_beast_krea2_fp8            Dark Beast Krea 2 text-to-image
  krea2_identity_edit_v2          Krea 2 Identity Edit V2 (8 steps, refBoost 2, 1-2 context images, 512-2048px): person restaging, poses, outfits, lighting, character sheets
  krea2_general_edit_v2           Krea 2 General Edit V2 (8 steps, refBoost 4, 1-2 context images, 512-2048px): instruction edits, removals, recolors, relight, swaps, restyle, product shots
  dark_beast_krea2_identity_edit_v2  Dark Beast Krea 2 Identity Edit V2 (8 steps, refBoost 2, 1-2 context images): uncensored identity restaging, horror, character sheets
  dark_beast_krea2_general_edit_v2   Dark Beast Krea 2 General Edit V2 (8 steps, refBoost 4, 1-2 context images): uncensored instruction edits, clothing removal, dark restyling
  krea2_identity_edit_v1_2        Krea 2 Identity Edit LoRA v1.2 (10 steps, refBoost 4, 1-2 context images): strong directional relighting & tight framing
  dark_beast_krea2_identity_edit_v1_2  Dark Beast Krea 2 Identity Edit v1.2 (10 steps, refBoost 4, 1-2 context images): uncensored edits, object-in-hand & removals
  flux1-schnell-fp8               Very fast
  qwen_image_2512_fp8             High quality
  qwen_image_edit_2511_fp8        Older edit model (up to 3 images): only when named with -m
  qwen_image_edit_2511_fp8_lightning  Older fast edit model: only when named with -m
  rtx_vsr_pro                     Promptless deterministic RTX VSR upscale (--upscale)

Recommended LTX 2.5 Video Models:
  ltx25 / ltx25-t2v               Distilled text-to-video with native dialogue/audio
  ltx25-i2v                        Distilled image-to-video and first/last-frame workflow
  ltx25-a2v                        Distilled audio-to-video
  ltx25-ia2v                       Distilled image+audio-to-video
  ltx25-v2v                        Distilled video-to-video control, inpaint, and outpaint
  ltx25-22b-int8_<mode>_dev        Dev/HQ two-stage workflow for t2v/i2v/a2v/ia2v/v2v

LTX 2.3 rollback-only capabilities:
  ltx23-22b-fp8_t2v_distilled     Text-to-video with native dialogue/audio
  ltx23-22b-fp8_i2v_distilled     Image-to-video; transition LoRA only when both frames are supplied
  ltx23-eros                       Older uncensored I2V, only when asked by name (30GB+ worker; requires --no-filter)
  ltx23-22b-fp8_ia2v_distilled    Image+audio-to-video
  ltx23-22b-fp8_a2v_distilled     Audio-to-video
  ltx23-22b-fp8_v2v_distilled     Video-to-video rollback
  ltx23-22b-10eros-v1.4-fp8mixed_i2v  Older mature-theme I2V, only when asked by name; first and/or last frame; requires --no-filter

Video Upscale Model:
  flashvsr_v1.1_tiny_long_bf16    Promptless FlashVSR upscale to 1080p/1440p (--upscale-video)

Music Models:
  minimax_music3                  Default music generation (MiniMax Music 3, 10–300s)
  ace_step_1.5_xl_turbo           ACE-Step draft model with exact BPM/key controls, up to 600s
  ace_step_1.5_xl_sft             ACE-Step variant with stronger lyric handling
  ace_step_1.5_turbo              Legacy direct music generation
  ace_step_1.5_sft                Legacy lyric-focused music generation

Seedance Video Model Selectors:
  seedance2                         Seedance 2.0 text-to-video, 4-15s, native audio, HTTPS multimodal refs
  seedance2-mini                    Lower-cost 720p-capped text-to-video
  seedance2-mini-uncensored         Seedance 2.0 Mini Uncensored (also "Seedance Mini Uncensored", "Seedance Mini Spicy",
                                     seedance-2-0-mini-uncensored): every Seedance 2.0 Mini mode, limit, and option.
                                     Use it only when asked for. It shares the Seedance 2.5 Uncensored likeness and
                                     consent agreement; until the account accepts it jobs fail with error 4103 (not retryable)
  seedance2-fast                    Legacy fast 720p-capped text-to-video
  seedance2-ia2v                    Image+audio-to-video
  seedance2-v2v                     Video-to-video without ControlNet
  seedance2-5                       Seedance 2.5 text-to-video (alias seedance2-5-t2v): 4-30s single clips,
                                     480p/720p/1080p/4K, MP4/MOV and last-frame export, native audio, first/last frame via
                                     --ref/--ref-end, up to 30 image / 10 video / 10 audio refs (50 total)
  seedance2-5-ia2v                  Seedance 2.5 image+audio-to-video
  seedance2-5-v2v                   Seedance 2.5 video-to-video, editing, and extension, no ControlNet
  seedance2-5-flash                 Seedance 2.5 Flash with provider moderation: 4-30s clips at 480p/720p, native audio
  seedance2-5-flash-uncensored      Seedance 2.5 Flash Uncensored, with the shared likeness agreement. Uses Flash limits and a premium rate.
  seedance2-5-uncensored            Seedance 2.5 Uncensored (also "Seedance Uncensored", "Seedance Spicy",
                                     seedance-2-5-uncensored): every Seedance 2.5 mode, limit, and option above.
                                     Use it only when asked for. Each account first accepts a one-time
                                     likeness and consent agreement in the Sogni app; until then jobs fail
                                     with error 4103 (not retryable)
  seedance2-6                       Seedance 2.6 text-to-video (alias seedance2-6-t2v, seedance-2-6): 4-30s
                                     single clips at 24fps, 720p (default)/1080p/4K (no 480p), MP4/MOV and
                                     last-frame export, native audio, up to 30 image / 10 video / 10 audio refs (50 total)
  seedance2-6-ia2v                  Seedance 2.6 image+audio-to-video
  seedance2-6-v2v                   Seedance 2.6 video-to-video, editing, and extension, no ControlNet
  seedance2-6-uncensored            Seedance 2.6 Uncensored (seedance-2-6-uncensored): every Seedance 2.6 mode
                                     and limit above, using the shared likeness and consent agreement (error 4103 until accepted)
  seedance2-6-flash                 Seedance 2.6 Flash (seedance-2-6-flash): 4-30s clips at 24fps, 480p, 720p
                                     (default) or 1080p (no 4K), MP4/MOV and last-frame export, native audio,
                                     up to 10 image / 5 video / 5 audio refs (20 total)
  seedance2-6-flash-uncensored      Seedance 2.6 Flash Uncensored (seedance-2-6-flash-uncensored): Seedance 2.6 Flash
                                     limits with the shared likeness and consent agreement (error 4103 until accepted)

MiniMax H3 Video Model Selectors (fixed 24fps, native 32kHz stereo audio + dialogue,
frames 124+n*17 = 5.17-15.08s, sizes /32 up to 1,032,192px. FL2VA/Balanced/LightX2V Turbo and
image-only R2V need 32GB-class workers; video-conditioned R2V needs above 40GB.
FastH3 keeps the FastVideo engine with H3 LoRAs: base jobs need 23GB and LoRA jobs need 32GB.
Prompts use MiniMax's exact ordered-field contracts and [Shot N] notation; see
references/video-prompting.md "MiniMax H3 Prompting". No negative prompt field:
state negatives in the structured prompt.):
  minimax-h3                        Text-to-video; --ref selects I2VA, --ref-end L2VA, and both FL2VA
  minimax-h3-i2v                    I2VA from --ref, or L2VA from a closing frame supplied as --ref-end
  minimax-h3-flf2v                  First-frame -> last-frame transition (--ref plus --ref-end)
  minimax-h3-r2v                    Multi-reference video: --ref/-c images, repeatable --ref-video/--ref-audio
                                     (9 images / 3 videos / 3 audios / 12 files total; requires an image or video)
  minimax-h3-balanced               Fixed 8-step LightX2V/Larry v4 tier; infers T2VA/I2VA/L2VA/FL2VA
  minimax-h3-t2v-balanced           Balanced text-to-video
  minimax-h3-i2v-balanced           Balanced I2VA (--ref) or L2VA (--ref-end)
  minimax-h3-flf2v-balanced         Balanced first-frame -> last-frame (--ref plus --ref-end)
  minimax-h3-r2v-balanced           Balanced Ref2VA with loose image/video/audio references; with the filter
                                     off, default to minimax-h3-r2v-singularity-v3 (or minimax-h3-r2v-prism
                                     for original Prism V2)
  minimax-h3-r2v-singularity-v3     Singularity V3 Ref2VA, the default reference-to-video model whenever the
                                     filter is off (any theme), on Balanced's graph: 768p class, 8 fixed steps,
                                     Balanced's references, keyframes and LoRAs; requires --no-filter
  minimax-h3-r2v-singularity-v3-2stage
                                    Singularity V3 Two-Stage: the minimax-h3-r2v-singularity-v3 request,
                                     delivered at twice the canvas like minimax-h3-r2v-balanced-2stage;
                                     requires --no-filter
  minimax-h3-r2v-prism              Original Prism (V2) Ref2VA on Balanced's graph (explicitly selectable for
                                     tighter reference character retention or explicit Prism requests): 768p
                                     class, 8 fixed steps, Balanced's references, keyframes and LoRAs;
                                     requires --no-filter
  minimax-h3-r2v-prism-2stage       Original Prism (V2) Two-Stage: the minimax-h3-r2v-prism request, delivered
                                     at twice the canvas like minimax-h3-r2v-balanced-2stage; requires --no-filter
  minimax-h3-r2v-2stage             Ref2VA Two-Stage: the minimax-h3-r2v request (20 steps), delivered at twice the
                                     canvas, 2K by default (1344x768 -> 2688x1536); --target-resolution 1080 or 720
  minimax-h3-r2v-balanced-2stage    Balanced Ref2VA Two-Stage: the minimax-h3-r2v-balanced request (8 steps),
                                     delivered at twice the canvas like minimax-h3-r2v-2stage
  minimax-h3-fasth3-r2v-turbo       FastH3 Reference: FastH3's own reference-to-video model, with the references
                                     of minimax-h3-r2v; catalog and Personal LoRAs
  minimax-h3-fasth3-r2v-turbo-2stage
                                    FastH3 Reference Two-Stage, delivered at twice the canvas like minimax-h3-r2v-2stage
  minimax-h3-turbo                  4-step LightX2V Turbo; --ref selects I2VA, --ref-end L2VA, and both FL2VA
  minimax-h3-t2v-turbo              4-step LightX2V Turbo text-to-video
  minimax-h3-i2v-turbo              4-step LightX2V Turbo I2VA (--ref) or L2VA (--ref-end)
  minimax-h3-flf2v-turbo            4-step LightX2V Turbo first-frame -> last-frame (--ref plus --ref-end)
  minimax-h3-r2v-turbo              4-step Ref2VA Turbo with loose image/video/audio references
                                     (upstream default: 960x544, Euler/simple)
  minimax-h3-fasth3-turbo           FastVideo VSA FastH3 Turbo; infers T2VA/I2VA/L2VA/FL2VA (R2V: -fasth3-r2v-turbo)
  minimax-h3-fasth3-t2v-turbo       FastH3 text-to-video (up to 6x faster than Standard)
  minimax-h3-fasth3-i2v-turbo       FastH3 I2VA (--ref) or L2VA (--ref-end)
  minimax-h3-fasth3-flf2v-turbo     FastH3 first-frame -> last-frame (--ref plus --ref-end)
  minimax-h3-fasth3-turbo-2stage    FastH3 Two-Stage: delivered at twice the canvas, 2K by default (1344x768 -> 2688x1536);
                                     --target-resolution 1080 or 720 for 1080p or 720p; infers T2VA/I2VA/L2VA/FL2VA
  minimax-h3-fasth3-t2v-turbo-2stage
                                    FastH3 Two-Stage text-to-video
  minimax-h3-fasth3-i2v-turbo-2stage
                                    FastH3 Two-Stage I2VA (--ref) or L2VA (--ref-end)
  minimax-h3-fasth3-flf2v-turbo-2stage
                                    FastH3 Two-Stage first-frame -> last-frame (--ref plus --ref-end)
  minimax-h3-fasth3-ia2v-turbo      FastH3 audio-to-video: --ref first frame plus --ref-audio, which drives the
                                     motion from frame 0 and is the clip's soundtrack
  minimax-h3-fasth3-flfa2v-turbo    FastH3 first + last frame plus audio (--ref, --ref-end, --ref-audio)
  minimax-h3-fasth3-a2v-turbo       FastH3 audio only (--ref-audio). Audio modes: --audio-start picks the window,
                                     --duration/--frames set its length; LoRAs supported; no --audio-duration or
                                     --no-generate-audio. minimax-h3-fasth3-turbo with --ref-audio picks one of these.
  minimax-h3-fasth3-ia2v-turbo-2stage / -flfa2v-turbo-2stage / -a2v-turbo-2stage
                                    FastH3 Two-Stage audio-to-video; minimax-h3-fasth3-turbo-2stage with --ref-audio
                                     picks one of these
  H3 FL2VA Turbo sampler override   --sampler euler|er_sde|sa_solver
                                     (Socket default: er_sde; CLI omits unless set)
                                     (scheduler remains fixed to simple)
  H3 Ref2VA Turbo sampler           Euler only; CLI omits unless --sampler euler is passed
  H3 FastH3 Turbo sampler           Euler/simple only; CLI omits unless --sampler euler is passed

WAN 2.2 Video Models:
  wan_v2.2-14b-fp8_t2v_lightx2v   Text-to-video (fast)
  wan_v2.2-14b-fp8_i2v_lightx2v   Default single-image image-to-video (fast)
  wan_v2.2-14b-fp8_i2v            Higher quality
  wan_v2.2-14b-fp8_s2v_lightx2v   Face lip-sync with uploaded audio (fast)
  wan_v2.2-14b-fp8_s2v            Sound-to-video (quality)
  wan_v2.2-14b-fp8_animate-move_lightx2v     Animate-move (fast)
  wan_v2.2-14b-fp8_animate-replace_lightx2v  Animate-replace (fast)

LTX-2.5 standard models (Distilled fast path; replace _distilled with _dev for Dev/HQ):
  ltx25-22b-int8_t2v_distilled    Text-to-video with native audio
  ltx25-22b-int8_i2v_distilled    Image-to-video; also first/last-frame conditioning
  ltx25-22b-int8_a2v_distilled    Audio-to-video
  ltx25-22b-int8_ia2v_distilled   Image+audio-to-video
  ltx25-22b-int8_v2v_distilled    Video-to-video controls, inpaint, and outpaint

LTX-2 / LTX-2.3 rollback models:
  ltx2-19b-fp8_t2v_distilled      Text-to-video, fast 8-step
  ltx2-19b-fp8_t2v                Text-to-video, quality 20-step
  ltx2-19b-fp8_i2v_distilled      Image-to-video, fast 8-step
  ltx2-19b-fp8_i2v                Image-to-video, quality 20-step
  ltx2-19b-fp8_ia2v_distilled     Image+audio-to-video, fast 8-step
  ltx2-19b-fp8_a2v_distilled      Audio-to-video, fast 8-step
  ltx2-19b-fp8_v2v_distilled      Video-to-video with ControlNet (fast)
  ltx2-19b-fp8_v2v                Video-to-video with ControlNet (quality)

Examples:
  sogni-agent "a cat wearing a hat"
  sogni-agent prompt-guide seedance2-5 --mode i2v
  sogni-agent -o cat.jpg "a cat"
  sogni-agent --multi-angle -c subject.jpg --azimuth front-right --elevation eye-level --distance medium "studio portrait"
  sogni-agent --angles-360 -c subject.jpg "studio portrait"
  sogni-agent --video --ref cat.jpg -o cat.mp4 "cat walks around"
  sogni-agent --video 'A narrator says "welcome to the story" as ocean waves crash'
  sogni-agent --video --ref cat.jpg --ref-audio speech.m4a -m wan_v2.2-14b-fp8_s2v_lightx2v "lip sync"
  sogni-agent --video --ref cover.jpg --ref-audio song.mp3 "music video"
  sogni-agent --video --ref-audio song.mp3 "abstract music visualizer"
  sogni-agent --source-reel ./images --reel-plan-only
  sogni-agent --source-reel ./images --reel-image-seconds 3 --reel-transition-seconds 3 --reel-image-prompt "friendly camera-ready motion"
  sogni-agent --music --duration 30 "uplifting cinematic synthwave theme for a product launch"
  sogni-agent --music --lyrics $'[Verse]\\nRise with the morning light\\n[Chorus]\\nWe run' --output-format mp3 "bright indie pop chorus, 128 BPM, C major"
  sogni-agent --music -m turbo --bpm 128 --keyscale "C major" "bright indie pop chorus"
  sogni-agent --video --reference-audio-identity voice.webm 'NARRATOR: "This is my voice."'
  sogni-agent --api-chat "Create a 4-shot product video concept for a red sneaker"
  sogni-agent --api-workflow --video-prompt "slow push-in as it comes alive" "a graphite robot sketch"
  sogni-agent --api-workflow --workflow-input @workflow.json
  sogni-agent --api-workflow storyboard-video --storyboard-frames 6 "Create a 12s 9:16 bakery launch video with GPT Image 2.5 Sunburst and Seedance 2.5 at 1080p"
  sogni-agent --video -m ltx25 --duration 20 "A wide cinematic aerial shot opens over steep tropical cliffs at golden hour, warm sunlight grazing the rock faces while sea mist drifts above the water below. Palm trees bend gently along the ridge as waves roll against the shoreline, leaving bright bands of foam across the dark stone. The camera glides forward in one continuous pass, revealing more of the coastline as sunlight flickers across wet surfaces and distant birds wheel through the haze. The scene holds a calm, upscale travel-film mood with smooth stabilized motion and crisp environmental detail."
  sogni-agent --video --ref subject.jpg --ref-video motion.mp4 --workflow animate-move "transfer motion"
  sogni-agent --video --last-image "gentle camera pan"
  sogni-agent -c photo.jpg "make the background a beach"
  sogni-agent -c person.jpg -m krea2_identity_edit_v2 "editorial portrait, same identity, new wardrobe"
  sogni-agent -c room.jpg -m krea2_general_edit_v2 "remove the clutter on the desk and warm up the afternoon window light"
  sogni-agent -c poster.png -m flux3_image_klein_sd_int8_convrot "the headline now reads GRAND OPENING in the same lettering"
  sogni-agent -c subject.jpg -c style.jpg "apply the style to the subject"
  sogni-agent -m flux3_image_klein_sd_int8_convrot -c mug.png -c kitchen.jpg "the mug from the first image on the oak counter from the second image, morning window light"
  sogni-agent --photobooth --ref face.jpg "80s fashion portrait"
  sogni-agent --photobooth --ref face.jpg -n 4 "LinkedIn professional headshot"
  sogni-agent -Q pro "a beautiful mountain landscape at sunset"
  sogni-agent -n 3 "a {red|blue|green} sports car on a highway"
`);
    await flushStdout();
    process.exit(0);
  } else if (arg === '--') {
    if (!options.prompt && args[i + 1] !== undefined) {
      options.prompt = args[i + 1];
    }
    break;
  } else if (arg.startsWith('-')) {
    fatalCliError(`Unknown option: ${arg}`, {
      code: 'INVALID_ARGUMENT',
      hint: 'Use --help to see supported options. If your prompt itself begins with "-", pass it after a standalone "--" separator, e.g. sogni-agent -- "-5 degrees outside".'
    });
  } else if (!options.prompt) {
    options.prompt = arg;
  }
}

try { prepareMediaUtilityOptions(options, cliSet); }
catch (error) { fatalCliError(error.message, { code: 'INVALID_ARGUMENT' }); }

let timeoutFromConfig = false;
let widthFromConfig = false;
let heightFromConfig = false;
let fpsFromConfig = false;
let widthFromPrompt = false;
let heightFromPrompt = false;
let targetResolutionFromPrompt = false;
let exactPixelsFromPrompt = false;
let durationFromPrompt = false;
let aspectRatioFromPrompt = null;
let configuredDefaultVideoWorkflow = null;
if (openclawConfig) {
  const isNumber = (value) => Number.isFinite(value);
  if (!cliSet.width && isNumber(openclawConfig.defaultWidth)) {
    options.width = openclawConfig.defaultWidth;
    widthFromConfig = true;
  }
  if (!cliSet.height && isNumber(openclawConfig.defaultHeight)) {
    options.height = openclawConfig.defaultHeight;
    heightFromConfig = true;
  }
  if (!cliSet.count && isNumber(openclawConfig.defaultCount)) {
    options.count = Math.min(openclawConfig.defaultCount, MAX_COUNT);
  }
  if (!cliSet.tokenType && openclawConfig.defaultTokenType) {
    options.tokenType = openclawConfig.defaultTokenType;
  }
  if (!cliSet.apiBaseUrl && openclawConfig.apiBaseUrl) {
    options.apiBaseUrl = openclawConfig.apiBaseUrl;
  }
  if (!cliSet.llmModel && openclawConfig.defaultLlmModel) {
    options.llmModel = openclawConfig.defaultLlmModel;
  }
  if (!cliSet.apiTaskProfile && openclawConfig.defaultTaskProfile) {
    options.apiTaskProfile = openclawConfig.defaultTaskProfile;
  }
  if (!cliSet.apiMaxTokens && Number.isSafeInteger(openclawConfig.defaultApiMaxTokens)) {
    if (openclawConfig.defaultApiMaxTokens < 1) {
      fatalCliError('OpenClaw config defaultApiMaxTokens must be a positive integer.', {
        code: 'INVALID_CONFIG',
        details: { field: 'defaultApiMaxTokens', value: openclawConfig.defaultApiMaxTokens }
      });
    }
    options.apiMaxTokens = openclawConfig.defaultApiMaxTokens;
  }
  if (!cliSet.apiThinking && typeof openclawConfig.defaultApiThinking === 'boolean') {
    options.apiThinking = openclawConfig.defaultApiThinking;
  }
  if (!cliSet.apiTools && openclawConfig.defaultApiToolMode) {
    options.apiTools = openclawConfig.defaultApiToolMode;
  }
  if (!cliSet.apiWorkflowMaxCost && isNumber(openclawConfig.defaultWorkflowMaxCost)) {
    if (openclawConfig.defaultWorkflowMaxCost < 0) {
      fatalCliError('OpenClaw config defaultWorkflowMaxCost must be a non-negative number.', {
        code: 'INVALID_CONFIG',
        details: { field: 'defaultWorkflowMaxCost', value: openclawConfig.defaultWorkflowMaxCost }
      });
    }
    options.apiWorkflowMaxCost = openclawConfig.defaultWorkflowMaxCost;
  }
  if (!cliSet.apiWorkflowConfirmCost && typeof openclawConfig.defaultWorkflowConfirmCost === 'boolean') {
    options.apiWorkflowConfirmCost = openclawConfig.defaultWorkflowConfirmCost;
  }
  if (!cliSet.seedStrategy && openclawConfig.seedStrategy) {
    options.seedStrategy = openclawConfig.seedStrategy;
  }
  if (options.music) {
    if (!cliSet.duration && isNumber(openclawConfig.defaultMusicDurationSec)) {
      options.duration = openclawConfig.defaultMusicDurationSec;
    }
    if (!cliSet.timeout && isNumber(openclawConfig.defaultMusicTimeoutSec)) {
      options.timeout = openclawConfig.defaultMusicTimeoutSec * 1000;
      timeoutFromConfig = true;
    }
  } else if (options.video) {
    if (!cliSet.workflow && openclawConfig.defaultVideoWorkflow) {
      configuredDefaultVideoWorkflow = openclawConfig.defaultVideoWorkflow;
    }
    if (!cliSet.fps && isNumber(openclawConfig.defaultFps)) {
      options.fps = openclawConfig.defaultFps;
      fpsFromConfig = true;
    }
    if (!cliSet.frames && !cliSet.duration && isNumber(openclawConfig.defaultDurationSec)) {
      options.duration = openclawConfig.defaultDurationSec;
    }
    if (!cliSet.timeout && isNumber(openclawConfig.defaultVideoTimeoutSec)) {
      options.timeout = openclawConfig.defaultVideoTimeoutSec * 1000;
      timeoutFromConfig = true;
    }
  } else if (!cliSet.timeout && isNumber(openclawConfig.defaultImageTimeoutSec)) {
    options.timeout = openclawConfig.defaultImageTimeoutSec * 1000;
    timeoutFromConfig = true;
  }
}

if (options.tokenType) {
  const token = options.tokenType.toLowerCase();
  if (token !== 'spark' && token !== 'sogni' && token !== 'auto') {
    fatalCliError('--token-type must be "spark", "sogni", or "auto".', {
      code: 'INVALID_ARGUMENT',
      details: { flag: '--token-type', value: options.tokenType }
    });
  }
  options.tokenType = token;
}

if (options.billingMode) {
  const mode = String(options.billingMode).toLowerCase();
  if (mode !== 'auto' && mode !== 'subscription' && mode !== 'tokens') {
    fatalCliError('--billing-mode must be "auto", "subscription", or "tokens".', {
      code: 'INVALID_ARGUMENT',
      details: { flag: '--billing-mode', value: options.billingMode }
    });
  }
  options.billingMode = mode;
}

// --network wins, then the configured default, then Fast.
function resolveRenderNetwork() {
  if (options.network) return options.network;
  const configured = openclawConfig?.defaultNetwork;
  if (!configured) return 'fast';
  if (configured === 'fast' || configured === 'relaxed') return configured;
  console.error(`Warning: defaultNetwork must be "fast" or "relaxed" (got ${JSON.stringify(configured)}); using fast.`);
  return 'fast';
}
const renderNetwork = resolveRenderNetwork();

if (options.apiTaskProfile) {
  const profile = String(options.apiTaskProfile).trim().toLowerCase();
  if (!VALID_API_TASK_PROFILES.has(profile)) {
    fatalCliError('--task-profile must be "general", "coding", or "reasoning".', {
      code: 'INVALID_ARGUMENT',
      details: { flag: '--task-profile', value: options.apiTaskProfile }
    });
  }
  options.apiTaskProfile = profile;
}

const normalizedApiToolMode = normalizeApiToolMode(options.apiTools);
if (normalizedApiToolMode === null) {
  fatalCliError('--api-tools must be "creative-agent", "creative-tools", or "none".', {
    code: 'INVALID_ARGUMENT',
    details: { flag: '--api-tools', value: options.apiTools }
  });
}
options.apiTools = normalizedApiToolMode;

if (options.apiWorkflowTemplate) {
  const normalized = normalizeApiWorkflowTemplate(options.apiWorkflowTemplate);
  if (!normalized) {
    fatalCliError('--api-workflow preset must be "storyboard-video".', {
      code: 'INVALID_ARGUMENT',
      details: { flag: '--api-workflow', value: options.apiWorkflowTemplate }
    });
  }
  options.apiWorkflowTemplate = normalized;
}

if (options.quality) {
  if (!QUALITY_TIERS[options.quality]) {
    fatalCliError('--quality must be "fast", "hq", or "pro".', {
      code: 'INVALID_ARGUMENT',
      details: { flag: '--quality', value: options.quality }
    });
  }
  if (options.music) {
    fatalCliError('--quality is not used for --music. Use --music-model music3|turbo|sft for music model selection.', {
      code: 'INVALID_ARGUMENT'
    });
  }
  const tier = QUALITY_TIERS[options.quality];
  if (!options.video && !options.music) {
    // Only apply model if user didn't explicitly set one.
    if (!cliSet.model) {
      options.model = tier.model;
    }
    // Only apply steps if user didn't explicitly set them.
    if (!cliSet.steps && tier.steps) {
      options.steps = tier.steps;
    }
    // Auto-target short-side dimension if user didn't set width/height.
    if (tier.shortSide && !cliSet.width && !cliSet.height) {
      options.width = tier.shortSide;
      options.height = tier.shortSide;
    }
  }
}

if (options.seedStrategy) {
  const normalizedStrategy = normalizeSeedStrategy(options.seedStrategy);
  if (!normalizedStrategy) {
    fatalCliError('--seed-strategy must be "random" or "prompt-hash".', {
      code: 'INVALID_ARGUMENT',
      details: { flag: '--seed-strategy', value: options.seedStrategy }
    });
  }
  options.seedStrategy = normalizedStrategy;
}

if (cliSet.steps && !Number.isFinite(options.steps)) {
  fatalCliError('--steps must be a number.', {
    code: 'INVALID_ARGUMENT',
    details: { flag: '--steps', value: options.steps }
  });
}

if (cliSet.guidance && !Number.isFinite(options.guidance)) {
  fatalCliError('--guidance must be a number.', {
    code: 'INVALID_ARGUMENT',
    details: { flag: '--guidance', value: options.guidance }
  });
}

if (options.music && options.video) {
  fatalCliError('--music cannot be combined with --video.', { code: 'INVALID_ARGUMENT' });
}

if (options.music && (
  cliSet.width ||
  cliSet.height ||
  options.strictSize ||
  options.multiAngle ||
  options.angles360Video ||
  options.photobooth ||
  options.contextImages.length > 0 ||
  options.refImage ||
  options.refImageEnd
)) {
  fatalCliError('--music cannot be combined with image/video reference or sizing options.', {
    code: 'INVALID_ARGUMENT'
  });
}

if (options.multiAngle) {
  if (options.video) {
    fatalCliError('--multi-angle is only for image editing.', { code: 'INVALID_ARGUMENT' });
  }
  if (options.angles360Video && !options.angles360) {
    fatalCliError('--angles-360-video requires --angles-360.', { code: 'INVALID_ARGUMENT' });
  }
  if (options.angles360Video && options.count !== 1) {
    fatalCliError('--angles-360-video requires --count 1.', {
      code: 'INVALID_ARGUMENT',
      details: { count: options.count }
    });
  }
  if (options._lastImagePath && options.contextImages.length === 0) {
    options.contextImages.push(options._lastImagePath);
    delete options._lastImagePath;
  }
  if (options.contextImages.length === 0) {
    fatalCliError('--multi-angle requires a reference image (--context or --last-image).', {
      code: 'INVALID_ARGUMENT'
    });
  }
  const azimuthKeys = MULTI_ANGLE_AZIMUTHS.map((a) => a.key);
  const elevationKeys = MULTI_ANGLE_ELEVATIONS.map((e) => e.key);
  const distanceKeys = MULTI_ANGLE_DISTANCES.map((d) => d.key);

  if (!options.angles360) {
    options.azimuth = normalizeMultiAngleValue(options.azimuth, MULTI_ANGLE_AZIMUTH_ALIASES, azimuthKeys, 'azimuth');
  } else if (!options.quiet && cliSet.azimuth) {
    console.error('Warning: --azimuth ignored for --angles-360.');
  }
  options.elevation = normalizeMultiAngleValue(options.elevation, MULTI_ANGLE_ELEVATION_ALIASES, elevationKeys, 'elevation');
  options.distance = normalizeMultiAngleValue(options.distance, MULTI_ANGLE_DISTANCE_ALIASES, distanceKeys, 'distance');

  if (options.model && !isQwenImageEdit2511ModelSelection(options.model)) {
    fatalCliError('--multi-angle requires a Qwen Image Edit 2511 model.', {
      code: 'INVALID_ARGUMENT',
      details: { model: options.model }
    });
  }
  if (!options.model) {
    options.model = 'qwen_image_edit_2511_fp8_lightning';
  }
  if (!options.outputFormat) {
    options.outputFormat = 'jpg';
  }
  if (!options.sampler) {
    options.sampler = 'euler';
  }
  if (!options.scheduler) {
    options.scheduler = 'simple';
  }
  if (!options.angleDescription && options.prompt) {
    options.angleDescription = options.prompt;
  }
  if (options.loras.length === 0 && options.loraStrengths.length > 0) {
    if (options.loraStrengths.length > 1) {
      fatalCliError('--lora-strengths requires explicit --loras when using --multi-angle.', {
        code: 'INVALID_ARGUMENT'
      });
    }
    if (options.angleStrength === null || options.angleStrength === undefined) {
      options.angleStrength = options.loraStrengths[0];
    }
    options.loraStrengths = [];
  }
  if (!cliSet.guidance && (options.guidance === null || options.guidance === undefined)) {
    options.guidance = isLightningImageModelSelection(options.model) ? 1.0 : 4.0;
  }
  if (options.angleStrength === null || options.angleStrength === undefined) {
    options.angleStrength = 0.9;
  }

  const multiAngleStrength = options.angleStrength;
  let multiAngleIndex = options.loras.indexOf('multiple_angles');
  if (multiAngleIndex === -1) {
    options.loras.push('multiple_angles');
    multiAngleIndex = options.loras.length - 1;
    if (options.loraStrengths.length > 0) {
      options.loraStrengths.push(multiAngleStrength);
    }
  }

  if (options.loraStrengths.length === 0 && options.loras.length > 0) {
    options.loraStrengths = options.loras.map((id) => (id === 'multiple_angles' ? multiAngleStrength : 1.0));
  } else if (options.loraStrengths.length === options.loras.length) {
    if (options.loraStrengths[multiAngleIndex] === undefined || options.loraStrengths[multiAngleIndex] === null) {
      options.loraStrengths[multiAngleIndex] = multiAngleStrength;
    }
  }
}

if (!options.video && !options.music && options.model) {
  if (isSeedAudioModel(options.model)) {
    options.seedAudio = true;
    options.model = resolveSeedAudioModel(options.model);
  } else if (isMossSteppe2xModel(options.model)) {
    options.model = MOSS_STEPPE_2X_MODEL_ID;
  } else if (isKandinskyImageSr2Model(options.model)) {
    options.model = KANDINSKY_IMAGESR2_MODEL_ID;
  } else {
    options.model = normalizeKrea2EditV2ModelAlias(
      normalizeSeedreamModelAlias(normalizeGptImageModelAlias(options.model))
    );
  }
}
if (options.seedAudio) {
  options.model = resolveSeedAudioModel(options.model) || SEED_AUDIO_MODEL_ID;
  options.seedAudioOperation ||= 'generate';
  try {
    options.seedAudioOperation = validateSeedAudioOptions(options);
  } catch (error) {
    fatalCliError(error.message, { code: 'INVALID_ARGUMENT' });
  }
}
if (options.outputFormat) {
  const normalized = options.outputFormat.toLowerCase();
  options.outputFormat = normalized === 'jpeg' ? 'jpg' : normalized;
  if (options.imageTo3d) {
    // GLB is a model artifact, not an SDK image outputFormat.
  } else if (options.seedAudio) {
    if (!['mp3', 'wav', 'ogg', 'pcm'].includes(options.outputFormat)) {
      fatalCliError('Seed Audio output format must be "mp3", "wav", "ogg", or "pcm".', {
        code: 'INVALID_ARGUMENT',
        details: { outputFormat: options.outputFormat }
      });
    }
  } else if (options.speech && (isSeedTtsModel(options.model) || options.speechMode === 'seed-tts')) {
    if (!['mp3', 'wav', 'ogg'].includes(options.outputFormat)) {
      fatalCliError('Seed TTS 3.0 output format must be "mp3", "wav", or "ogg".', {
        code: 'INVALID_ARGUMENT',
        details: { outputFormat: options.outputFormat }
      });
    }
  } else if (options.music || options.speech) {
    if (!MUSIC_OUTPUT_FORMATS.has(options.outputFormat)) {
      fatalCliError(`${options.speech ? 'Speech' : 'Music'} output format must be "mp3", "flac", or "wav".`, {
        code: 'INVALID_ARGUMENT',
        details: { outputFormat: options.outputFormat }
      });
    }
  } else if (options.video || options.upscaleVideo || options.segmentVideo) {
    if (!['mp4', ...(options.video && (isSeedance25Or26ModelSelectionLocal(options.model) || isHappywanModelSelectionLocal(options.model)) ? ['mov'] : [])].includes(options.outputFormat)) {
      fatalCliError('Video output format must be "mp4" (Seedance 2.5, Seedance 2.6 and HappyWan also support "mov").', {
        code: 'INVALID_ARGUMENT',
        details: { outputFormat: options.outputFormat }
      });
    }
  } else if (!['png', 'jpg', 'webp', 'gif'].includes(options.outputFormat)) {
    fatalCliError('Image output format must be "png", "jpg", or "webp".', {
      code: 'INVALID_ARGUMENT',
      details: { outputFormat: options.outputFormat }
    });
  }
}

if (options.returnLastFrame && (!options.video || (!isSeedance25Or26ModelSelectionLocal(options.model) && !isHappywanModelSelectionLocal(options.model)))) {
  fatalCliError('--return-last-frame requires Seedance 2.5, Seedance 2.6 or HappyWan video.', { code: 'INVALID_ARGUMENT' });
}

if (!options.video && !options.music && options.imageBackground !== null && isMingImageModel(options.model)) {
  const hasGptOnlyImageFlag = options.imageQuality !== null
    || options.imageOutputCompression !== null
    || options.imageMask !== null
    || [options.imageComplexity, options.imageFrameCount, options.imageFrameDurationMs, options.imageMarkupUrl].some(value => value !== undefined)
    || options.outputFormat === 'gif';
  if (!hasGptOnlyImageFlag) {
    if (String(options.imageBackground).trim().toLowerCase() === 'transparent') {
      options.transparentBackground = true;
      options.imageBackground = null;
    } else {
      fatalCliError('Ming Image 0.2 Design only supports --transparent (or --image-background transparent).', {
        code: 'INVALID_ARGUMENT',
        details: { imageBackground: options.imageBackground }
      });
    }
  }
}

if (options.imageQuality !== null || options.imageBackground !== null || options.imageOutputCompression !== null || options.imageMask !== null || [options.imageComplexity, options.imageFrameCount, options.imageFrameDurationMs, options.imageMarkupUrl].some(value => value !== undefined) || options.outputFormat === 'gif') {
  try {
    if (options.video || options.music || !isGptImage2ModelSelection(options.model)) {
      throw new Error('Image quality, background, compression and mask options require a GPT Image model.');
    }
    // Provider-chosen (auto) quality is never used.
    if (options.imageQuality !== null && !['low', 'medium', 'high', 'xhigh', 'max'].includes(options.imageQuality)) {
      throw new Error('--image-quality must be low, medium, high, xhigh, or max.');
    }
    imageOptionsFromCli();
    if (options.imageMask && options.contextImages.length === 0) {
      throw new Error('--image-mask requires a first --context source image.');
    }
  } catch (error) {
    fatalCliError(error.message, { code: 'INVALID_ARGUMENT' });
  }
}

if (options.video) {
  options.model = resolveSkillVideoModelAlias(options.model);
  if (options.model === LTX23_10EROS_MODEL_ID && !options.noFilter) {
    fatalCliError(
      `LTX-2.3 10Eros is an opt-in mature-theme model and requires --no-filter.`,
      { code: 'INVALID_ARGUMENT' }
    );
  }
  if (isMiniMaxH3FilterOffSelectionLocal(options.model) && !options.noFilter) {
    fatalCliError(
      `${miniMaxH3FilterOffDisplayName(options.model)} is an opt-in mature-theme model and requires --no-filter.`,
      { code: 'INVALID_ARGUMENT' }
    );
  }
}

if (options.loraStrengths.length > 0 && options.loras.length === 0) {
  fatalCliError('--lora-strength requires at least one --lora.', { code: 'INVALID_ARGUMENT' });
}

if (options.loraStrengths.length > 0 && options.loras.length > 0 &&
    options.loraStrengths.length !== options.loras.length) {
  fatalCliError('--lora-strengths count must match --loras count.', {
    code: 'INVALID_ARGUMENT',
    details: { loras: options.loras.length, loraStrengths: options.loraStrengths.length }
  });
}

if (!options.video && options.loras.length > 8) {
  fatalCliError('Image generation supports at most 8 LoRAs per render.', {
    code: 'INVALID_ARGUMENT',
    details: { loras: options.loras.length, maximum: 8 }
  });
}

if (options.music && options.loras.length > 0) {
  fatalCliError('--lora options are not supported for music.', { code: 'INVALID_ARGUMENT' });
}

if (options.video && resolvePixverseVideoModelId(options.model) && options.loras.length) {
  fatalCliError('PixVerse V7 does not support LoRAs.', { code: 'INVALID_ARGUMENT' });
}
if (options.video && options.loras.length > 0) {
  if (options.loras.length > 8) {
    fatalCliError('Video generation supports at most 8 LoRAs per render.', {
      code: 'INVALID_ARGUMENT',
      details: { loras: options.loras.length, maximum: 8 }
    });
  }

  if (options.loras.includes(DR34ML4Y_LORA_ID)) {
    // dr34ml4y is worker-internal: it ships no public catalog row, so it cannot
    // be checked against the catalog and keeps the hardcoded gate it has always
    // had. Mixing it with a catalogued adapter is a model conflict either way.
    const foreignLoras = options.loras.filter(loraId => loraId !== DR34ML4Y_LORA_ID);
    if (foreignLoras.length > 0) {
      fatalCliError(
        `"${DR34ML4Y_LORA_ID}" cannot be stacked with "${foreignLoras[0]}"; ` +
        'they belong to different model families.',
        { code: 'INVALID_ARGUMENT' }
      );
    }
    if (!DR34ML4Y_SUPPORTED_MODEL_IDS.has(options.model)) {
      fatalCliError(
        `"${DR34ML4Y_LORA_ID}" requires a supported LTX-2.3 I2V model: ` +
        'ltx23-22b-fp8_i2v, ltx23-22b-fp8_i2v_dev, or 10eros. ' +
        'The separately trained WAN DR34ML4Y artifact is not installed on Sogni.',
        { code: 'INVALID_ARGUMENT' }
      );
    }
    if (!options.noFilter) {
      fatalCliError(
        `"${DR34ML4Y_LORA_ID}" is an opt-in mature-theme LoRA and requires --no-filter.`,
        { code: 'INVALID_ARGUMENT' }
      );
    }
    if (options.loraStrengths.length === 0) {
      options.loraStrengths = options.loras.map(() => DR34ML4Y_DEFAULT_STRENGTH);
    }
  } else {
    // Every publicly catalogued video LoRA — the MiniMax H3 adapters today — is
    // checked against the live catalog for the RESOLVED model id. Keying on the
    // catalog rather than a hardcoded list means an adapter published later
    // works without a CLI release, and a wrong id fails here instead of being
    // dropped server-side and rendering as if no LoRA had been asked for.
    let videoLoraCatalog;
    try {
      videoLoraCatalog = await fetchLoraCatalog(options.model, options.loras.some(id => id.startsWith('personal-')));
    } catch (cause) {
      fatalCliError(
        `Could not read the LoRA catalog for "${options.model}": ${cause?.message || cause}`,
        { code: cause?.code || 'LORA_CATALOG_UNAVAILABLE' }
      );
    }
    const videoLoraEntries = new Map(
      (videoLoraCatalog?.loras || [])
        .map(loraCatalogEntryFromPayload)
        .filter(entry => entry.loraId)
        .map(entry => [entry.loraId, entry])
    );
    const unknownVideoLoras = options.loras.filter(loraId => !videoLoraEntries.has(loraId));
    if (unknownVideoLoras.length > 0) {
      const availableIds = [...videoLoraEntries.keys()];
      const isUnresolvedH3Alias = /^minimax-h3(?:-turbo|-fasth3-turbo(?:-2stage)?)?$/.test(String(options.model || ''));
      fatalCliError(
        `Video LoRA "${unknownVideoLoras[0]}" is not published for model "${options.model}". ` +
        (availableIds.length > 0
          ? `Available for this model: ${availableIds.join(', ')}.`
          : isUnresolvedH3Alias
            ? 'Name an explicit H3 mode (for example -m minimax-h3-i2v); LoRA availability differs per mode.'
            : 'That model loads no LoRAs.') +
        ' Run --list-loras --include-personal-loras --lora-catalog-model <id> for the live catalog.',
        { code: 'INVALID_ARGUMENT' }
      );
    }
    const matureVideoLoras = options.loras.filter(loraId => {
      const entry = videoLoraEntries.get(loraId);
      return Boolean(entry?.nsfw || entry?.sexual);
    });
    if (matureVideoLoras.length > 0 && !options.noFilter) {
      fatalCliError(
        `"${matureVideoLoras[0]}" is an opt-in mature-theme LoRA and requires --no-filter.`,
        { code: 'INVALID_ARGUMENT' }
      );
    }
    if (options.loraStrengths.length === 0) {
      // The catalog default, not 1.0: the worker falls back to 1.0 for any LoRA
      // sent without a strength, which for h3-realism-people is already the top
      // of its usable band.
      options.loraStrengths = options.loras.map(loraId => {
        const entry = videoLoraEntries.get(loraId);
        return Number.isFinite(entry?.default) ? entry.default : 1;
      });
    }
  }
}

if (!options.video && options.loras.some(id => id.startsWith('personal-'))) {
  try {
    const catalog = await fetchLoraCatalog(options.model, true);
    const entries = new Map(catalog.loras.map(loraCatalogEntryFromPayload).map(entry => [entry.loraId, entry]));
    for (const id of options.loras.filter(id => id.startsWith('personal-'))) {
      if (!entries.has(id)) fatalCliError(`Personal LoRA "${id}" is not ready or compatible with model "${options.model}". Run --list-personal-loras and --list-loras --include-personal-loras.`, { code: 'INVALID_ARGUMENT' });
      if (entries.get(id).nsfw && !options.noFilter) fatalCliError(`Personal LoRA "${id}" requires --no-filter.`, { code: 'INVALID_ARGUMENT' });
    }
    if (options.loraStrengths.length === 0) options.loraStrengths = options.loras.map(id => entries.get(id)?.default ?? 1);
  } catch (cause) {
    fatalCliError(`Could not read your personal LoRA catalog: ${cause?.message || cause}`, { code: cause?.code || 'LORA_CATALOG_UNAVAILABLE' });
  }
}

if (options.video && options.scheduler) {
  fatalCliError('--scheduler is an image-only option.', { code: 'INVALID_ARGUMENT' });
}

if (options.video && options.sampler) {
  if (!isMiniMaxH3TurboModelSelectionLocal(options.model)) {
    fatalCliError('--sampler is supported for video only with MiniMax H3 Turbo.', {
      code: 'INVALID_ARGUMENT',
      details: { model: options.model }
    });
  }
  if (!MINIMAX_H3_TURBO_SAMPLER_SET.has(options.sampler)) {
    fatalCliError(`MiniMax H3 Turbo --sampler must be one of: ${MINIMAX_H3_TURBO_SAMPLERS.join(', ')}.`, {
      code: 'INVALID_ARGUMENT',
      details: { model: options.model, sampler: options.sampler, allowed: MINIMAX_H3_TURBO_SAMPLERS }
    });
  }
  if (isMiniMaxH3FastH3TurboSelectionLocal(options.model) && options.sampler !== 'euler') {
    fatalCliError('MiniMax H3 FastH3 Turbo --sampler must be euler.', {
      code: 'INVALID_ARGUMENT',
      details: { model: options.model, sampler: options.sampler, allowed: ['euler'] }
    });
  }
  if (isMiniMaxH3R2vTurboSelectionLocal(options.model, options.videoWorkflow) && options.sampler !== 'euler') {
    fatalCliError('MiniMax H3 Ref2VA Turbo --sampler must be euler.', {
      code: 'INVALID_ARGUMENT',
      details: { model: options.model, sampler: options.sampler, allowed: ['euler'] }
    });
  }
}

applyPersonaAndVoiceReferences();

if (!options.video && options.autoResizeVideoAssets !== null) {
  fatalCliError('--auto-resize-assets is only valid with --video.', { code: 'INVALID_ARGUMENT' });
}

if (options.estimateVideoCost && !options.video) {
  fatalCliError('--estimate-video-cost requires --video.', { code: 'INVALID_ARGUMENT' });
}

if (options.angles360Video && !options.angles360) {
  fatalCliError('--angles-360-video requires --angles-360.', { code: 'INVALID_ARGUMENT' });
}

// Normalize/validate video workflow before applying defaults
if (options.video) {
  const seedanceFrameMode = options.videoWorkflow && isSeedanceModelSelection(options.model)
    ? String(options.videoWorkflow).toLowerCase()
    : null;
  if (Object.hasOwn(SEEDANCE_GUIDE_FRAME_MODES, seedanceFrameMode)) {
    options.seedanceFrameMode = seedanceFrameMode;
    options.videoWorkflow = 't2v';
  } else if (options.videoWorkflow) {
    const normalized = normalizeVideoWorkflow(options.videoWorkflow);
    if (normalized) {
      options.videoWorkflow = normalized;
    } else if (
      options.videoWorkflow === 'r2v'
      && (
        isHappyHorseModelSelectionLocal(options.model)
        || isMiniMaxH3ModelSelectionLocal(options.model)
        || isWan3ModelSelectionLocal(options.model)
        || isHappywanModelSelectionLocal(options.model)
        || resolvePixverseVideoModelId(options.model)
      )
    ) {
      // These unified/reference models accept loose reference-to-video input
      // even when the pinned shared SkillVideoWorkflow enum predates r2v.
      options.videoWorkflow = 'r2v';
    } else {
      fatalCliError(`Unknown workflow "${options.videoWorkflow}". Use t2v|i2v|s2v|ia2v|a2v|v2v|animate-move|animate-replace (r2v on HappyHorse, MiniMax H3, Wan 3, or HappyWan).`, {
        code: 'INVALID_ARGUMENT',
        details: { workflow: options.videoWorkflow }
      });
    }
  }

  if (
    options._lastImagePath &&
    !options.refImage &&
    (!options.videoWorkflow || workflowRequiresImage(options.videoWorkflow) || isSeedanceModelSelection(options.model))
  ) {
    options.refImage = options._lastImagePath;
    delete options._lastImagePath;
  }

  const pixverse = resolvePixverseVideoModelId(options.model);
  if (!pixverse && String(options.model || '').trim().toLowerCase().startsWith('pixverse')) {
    fatalCliError('Unknown PixVerse model. Use pixverse-v7. There is no uncensored variant.', { code: 'INVALID_ARGUMENT' });
  }
  if (pixverse) {
    options.model = pixverse;
    options._literalPrompt = true;
    if (!options.videoWorkflow) {
      options.videoWorkflow = options.refImage ? 'i2v'
        : options.contextImages.length || options.refVideo ? 'r2v'
        : options.refAudio ? 'a2v' : 't2v';
    }
  } else {
    applyCreativeBrainPreflight();
  }

  if (!options.videoWorkflow && resolveMiniMaxH3ControlAlias(String(options.model || '').trim().toLowerCase(), null) !== null) {
    options.videoWorkflow = 'v2v';
  }
  if (!options.videoWorkflow && isSeedanceModelSelection(options.model)) {
    if (options.refVideo) {
      options.videoWorkflow = 'v2v';
    } else if (options.refAudio && options.refImage) {
      options.videoWorkflow = 'ia2v';
    } else {
      options.videoWorkflow = 't2v';
    }
  }

  // Wan 3 is one unified Alibaba model. The selected media shape chooses the
  // operation; unlike HappyHorse, no workflow suffix is appended to the model.
  // In audio/video workflows --ref is a loose reference image. In i2v it is a
  // dedicated first-frame anchor and may be paired with --ref-end.
  if (isWan3ModelSelectionLocal(options.model)) {
    const isEnhancedSelection = isWan3EnhancedModelSelectionLocal(options.model);
    if (!options.videoWorkflow) {
      const hasLooseImages = Array.isArray(options.contextImages) && options.contextImages.length > 0;
      const hasAudio = Boolean(options.refAudio || options.refAudios.length > 0);
      const hasVideo = Boolean(options.refVideo || options.refVideos.length > 0);
      if (hasVideo) {
        options.videoWorkflow = 'r2v';
      } else if (hasAudio && (options.refImage || hasLooseImages)) {
        options.videoWorkflow = 'ia2v';
      } else if (hasAudio) {
        options.videoWorkflow = 'a2v';
      } else if (hasLooseImages) {
        options.videoWorkflow = 'r2v';
      } else if (options.refImage || options.refImageEnd) {
        options.videoWorkflow = 'i2v';
      } else {
        options.videoWorkflow = 't2v';
      }
    }
    options.model = isEnhancedSelection ? WAN3_ENHANCED_MODEL_ID : WAN3_MODEL_ID;
  }

  // HappyWan, HappyWan Prime, HappyWan Uncensored, and HappyWan Prime Uncensored
  // are unified models covering T2V, I2V/FLF, R2V, A2V/IA2V, video edit, and
  // video extend. No workflow suffix is appended.
  if (isHappywanModelSelectionLocal(options.model)) {
    const isPrimeSelection = isHappywanPrimeModelSelectionLocal(options.model);
    const isUncensoredSelection = isHappywanUncensoredModelSelectionLocal(options.model);
    if (!options.videoWorkflow) {
      const hasLooseImages = Array.isArray(options.contextImages) && options.contextImages.length > 0;
      const hasAudio = Boolean(options.refAudio || options.refAudios.length > 0);
      const hasVideo = Boolean(options.refVideo || options.refVideos.length > 0);
      if (options.referenceTaskType === 'edit' || options.referenceTaskType === 'extend') {
        options.videoWorkflow = 'v2v';
      } else if (options.referenceTaskType === 'reference') {
        options.videoWorkflow = 'r2v';
      } else if (hasVideo) {
        options.videoWorkflow = 'r2v';
      } else if (hasAudio && (options.refImage || hasLooseImages)) {
        options.videoWorkflow = 'ia2v';
      } else if (hasAudio) {
        options.videoWorkflow = 'a2v';
      } else if (hasLooseImages) {
        options.videoWorkflow = 'r2v';
      } else if (options.refImage || options.refImageEnd) {
        options.videoWorkflow = 'i2v';
      } else {
        options.videoWorkflow = 't2v';
      }
    }
    options.model = isUncensoredSelection
      ? (isPrimeSelection ? HAPPYWAN_PRIME_UNCENSORED_MODEL_ID : HAPPYWAN_UNCENSORED_MODEL_ID)
      : (isPrimeSelection ? HAPPYWAN_PRIME_MODEL_ID : HAPPYWAN_MODEL_ID);
  }

  // Standard, Balanced, and LightX2V Turbo each have four concrete worker
  // selectors (Standard and Balanced r2v also have a two-stage id, picked only
  // by its own minimax-h3-r2v[-balanced]-2stage selector). FastH3 family selectors
  // route explicit --workflow r2v to FastH3 Omni. The FL2VA and
  // FastVideo checkpoints cover t2v, first-frame i2v, last-frame-only
  // l2v, and first/last-frame (represented by the CLI's i2v workflow); Ref2VA
  // is a separate r2v checkpoint and is never inferred from loose references.
  // Selecting the tier's minimax-h3-r2v* alias or explicitly passing
  // --workflow r2v with its bare tier selector is required.
  // FastH3 alone also has the audio guide: ia2v (first frame + audio, and with
  // --ref-end the flfa2v first/last frame + audio id, as i2v covers flf2v) and
  // a2v (audio only). Its family selectors pick them when --ref-audio is given.
  if (isMiniMaxH3ModelSelectionLocal(options.model)) {
    const selection = String(options.model).trim().toLowerCase();
    const pinnedMode = miniMaxH3ModeFromModelId(options.model);
    const pinnedWorkflow = pinnedMode === 'flf2v' ? 'i2v' : pinnedMode === 'flfa2v' ? 'ia2v' : pinnedMode;
    const hasReferenceAudio = Boolean(options.refAudio || options.refAudios.length > 0);
    const isFastH3FamilySelection = selection === 'minimax-h3-fasth3-turbo'
      || selection === 'minimax-h3-fasth3-turbo-2stage';
    if (pinnedWorkflow) {
      if (options.videoWorkflow && options.videoWorkflow !== pinnedWorkflow) {
        fatalCliError(`Workflow "${options.videoWorkflow}" does not match model "${options.model}".`, {
          code: 'INVALID_ARGUMENT',
          details: { workflow: options.videoWorkflow, model: options.model }
        });
      }
      options.videoWorkflow = pinnedWorkflow;
    } else if (!options.videoWorkflow) {
      const hasFrameImage = Boolean(options.refImage || options.refImageEnd);
      options.videoWorkflow = hasReferenceAudio && isFastH3FamilySelection
        ? (hasFrameImage ? 'ia2v' : 'a2v')
        : (hasFrameImage ? 'i2v' : 't2v');
    }
    const audioGuideSelector = miniMaxH3AudioGuideSelectorFor(
      options.model,
      Boolean(options.refImage),
      Boolean(options.refImageEnd)
    );
    const audioGuideHint = 'FastH3 audio-to-video: -m minimax-h3-fasth3-ia2v-turbo (--ref plus --ref-audio), '
      + '-m minimax-h3-fasth3-flfa2v-turbo (--ref, --ref-end and --ref-audio), or '
      + '-m minimax-h3-fasth3-a2v-turbo (--ref-audio only); add -2stage for Two-Stage. '
      + 'For audio as a loose reference rather than the soundtrack, use -m minimax-h3-fasth3-r2v-turbo.';
    if (
      (options.videoWorkflow === 'ia2v' || options.videoWorkflow === 'a2v')
      && !isMiniMaxH3FastH3TurboSelectionLocal(options.model)
    ) {
      fatalCliError(`MiniMax H3 ${options.videoWorkflow} is the FastH3 audio guide; use -m ${audioGuideSelector}.`, {
        code: 'INVALID_ARGUMENT',
        details: { workflow: options.videoWorkflow, model: options.model, suggestedModel: audioGuideSelector },
        hint: audioGuideHint
      });
    }
    if (hasReferenceAudio && !['r2v', 'ia2v', 'a2v'].includes(options.videoWorkflow)) {
      fatalCliError(
        `${options.model} has no audio input, so --ref-audio would be ignored. `
        + `To drive the video with this audio, use -m ${audioGuideSelector}.`,
        {
          code: 'INVALID_ARGUMENT',
          details: { workflow: options.videoWorkflow, model: options.model, suggestedModel: audioGuideSelector },
          hint: audioGuideHint
        }
      );
    }
    options.model = resolveSkillVideoModelAlias(
      options.model,
      options.videoWorkflow,
      Boolean(options.refImage),
      Boolean(options.refImageEnd)
    );
  }

  if (isHappyHorseModelSelectionLocal(options.model)) {
    fatalCliError('HappyHorse has been retired. Select an available video model.', {
      code: 'INVALID_ARGUMENT',
      details: { model: options.model }
    });
  }

  const workflowFromModel =
    ltx25WorkflowFromModelSelection(options.model) ||
    inferVideoWorkflowFromModel(resolveVideoModelAlias(options.model, options.videoWorkflow));
  if (options.videoWorkflow && workflowFromModel && options.videoWorkflow !== workflowFromModel) {
    fatalCliError(`Workflow "${options.videoWorkflow}" does not match model "${options.model}".`, {
      code: 'INVALID_ARGUMENT',
      details: { workflow: options.videoWorkflow, model: options.model }
    });
  }
  if (!options.videoWorkflow) {
    options.videoWorkflow = workflowFromModel || inferVideoWorkflowFromAssets(options) || configuredDefaultVideoWorkflow || 't2v';
  }
  if (options.model) {
    options.model = resolveVideoModelAlias(
      resolveSkillVideoModelAlias(
        options.model,
        options.videoWorkflow,
        Boolean(options.refImage),
        Boolean(options.refImageEnd),
      ),
      options.videoWorkflow
    );
  }
}

// Resolve --last-image after workflow is known
if (options._lastImagePath) {
  if (options.video) {
    if (workflowRequiresImage(options.videoWorkflow)) {
      if (!options.refImage) options.refImage = options._lastImagePath;
    } else if (!options.quiet) {
      console.error(`Warning: --last-image ignored for ${options.videoWorkflow || 'current'} workflow.`);
    }
  } else if (options.photobooth) {
    if (!options.refImage) options.refImage = options._lastImagePath;
  } else {
    options.contextImages.push(options._lastImagePath);
  }
  delete options._lastImagePath;
}

// Set defaults based on type and context
if (options.music) {
  const configuredMusicModel = options.model || openclawConfig?.defaultMusicModel || DEFAULT_MUSIC_MODEL;
  options.model = normalizeMusicModelId(configuredMusicModel);
  if (!options.model) {
    fatalCliError(`Unknown music model "${configuredMusicModel}". Use music3, turbo, sft, minimax_music3, ace_step_1.5_xl_turbo, or ace_step_1.5_xl_sft.`, {
      code: 'INVALID_ARGUMENT',
      details: { flag: cliSet.model ? '--model' : 'defaultMusicModel', value: configuredMusicModel }
    });
  }
  // A run that names Music 3 with -m keeps the hard error for ACE-only
  // controls below. A run that only inherits it as the default uses ACE-Step
  // Turbo when it asks for an ACE-only setting, and otherwise gets its
  // tempo, key, time signature and language written into the prompt.
  if (options.model === MUSIC3_MODEL_ID && !cliSet.model) {
    const aceOnly = aceOnlyMusicSettings(options, cliSet);
    if (aceOnly.length > 0) {
      options.model = MUSIC_MODEL_IDS.turbo;
      console.error(`Note: ${aceOnly.join(', ')} ${aceOnly.length === 1 ? 'is an ACE-Step setting' : 'are ACE-Step settings'}, so this run uses ACE-Step 1.5 XL Turbo (-m turbo). Leave ${aceOnly.length === 1 ? 'it' : 'them'} out to use the default, MiniMax Music 3.`);
    } else {
      if (options.musicTimesig && !MUSIC_TIME_SIGNATURES.has(options.musicTimesig)) {
        fatalCliError('--timesig must be one of 2, 3, 4, or 6.', {
          code: 'INVALID_ARGUMENT',
          details: { timesig: options.musicTimesig }
        });
      }
      const directions = music3PromptDirections(options);
      if (directions) {
        options.prompt = `${String(options.prompt || '').trim()} ${directions}`.trim();
        options.musicBpm = null;
        options.musicKeyscale = null;
        options.musicTimesig = null;
        options.musicLanguage = null;
        console.error(`Note: MiniMax Music 3 reads tempo, key, time signature and language from the prompt, so "${directions}" was added to it. Pass -m turbo for ACE-Step's exact controls.`);
      }
    }
  }
  const musicDefaults = getMusicModelDefaults(options.model);
  if (!cliSet.duration || !Number.isFinite(options.duration)) {
    options.duration = (musicDefaults.duration || MUSIC_DURATION_LIMITS).default;
  }
  if (!options.outputFormat) {
    options.outputFormat = 'mp3';
  }
  if (!cliSet.steps) {
    options.steps = musicDefaults.steps.default;
  }
  if (!cliSet.guidance && musicDefaults.guidance) {
    options.guidance = musicDefaults.guidance.default;
  }
  if (!cliSet.sampler) {
    options.sampler = musicDefaults.sampler.default;
  }
  if (!cliSet.scheduler) {
    options.scheduler = musicDefaults.scheduler.default;
  }
  if (!cliSet.musicShift) {
    options.musicShift = musicDefaults.shift?.default ?? null;
  }
  if (!cliSet.timeout && !timeoutFromConfig && options.timeout === 30000) {
    options.timeout = 600000;
  }
} else if (options.speech || options.seedAudio || options.imageTo3d || options.removeBackground) {
  if (!cliSet.timeout && !timeoutFromConfig) options.timeout = 600000;
} else if (options.video) {
  if (!options.model) {
    let defaultVideoModel = selectDefaultVideoModel(options.videoWorkflow, options, openclawConfig);
    const configuredWorkflowModel = openclawConfig?.videoModels?.[options.videoWorkflow];
    if (!configuredWorkflowModel) {
      defaultVideoModel = upgradeBuiltInLtx23Default(defaultVideoModel, options.videoWorkflow);
    }
    // Two-image first/last-frame animation defaults to the current LTX-2.5
    // i2v/FLF workflow. A configured videoModels.i2v or an LTX pick from
    // audio/quality routing still wins.
    if (
      options.videoWorkflow === 'i2v'
      && options.refImage && options.refImageEnd
      && !openclawConfig?.videoModels?.i2v
      && !isLtxFamilyModel(defaultVideoModel)
    ) {
      defaultVideoModel = LTX25_DISTILLED_WORKFLOW_MODELS.i2v;
    }
    options.model = defaultVideoModel || 'wan_v2.2-14b-fp8_i2v_lightx2v';
  }
  // Voice identity is a legacy LTX 2.3-only capability. Route an implicit
  // request (including an OpenClaw default) to the matching 2.3 workflow, but
  // preserve an explicit -m choice so the validation below can reject an
  // incompatible LTX 2.5 selection clearly.
  if (
    (options.referenceAudioIdentity || options.voicePersonaName)
    && !cliSet.model
    && (options.videoWorkflow === 't2v' || options.videoWorkflow === 'i2v')
  ) {
    options.model = LTX23_WORKFLOW_MODELS[options.videoWorkflow];
  }
  options.model = resolveVideoModelAlias(options.model, options.videoWorkflow);
  // A configured default (OpenClaw videoModels) reaches here without the -m
  // check above, so Singularity V3 and Prism's --no-filter requirement is
  // checked again.
  if (isMiniMaxH3FilterOffSelectionLocal(options.model) && !options.noFilter) {
    fatalCliError(`${miniMaxH3FilterOffDisplayName(options.model)} requires explicit --no-filter acknowledgement.`, {
      code: 'INVALID_ARGUMENT',
      details: { model: options.model, requiredFlag: '--no-filter' },
      hint: `Retry with --video -m ${miniMaxH3FilterOffRetrySelector(options.model)} --ref <image> --no-filter`
    });
  }
  try {
    await loadLiveModelDefaults(options.model);
  } catch (error) {
    fatalCliError(error?.message || 'Could not load the live Sogni model catalog.', {
      code: error?.code || 'MODEL_CATALOG_UNAVAILABLE',
      hint: error?.hint
    });
  }
  const videoModelDefaults = getModelDefaults(options.model, openclawConfig);
  if (videoModelDefaults?.requiresDisabledSafetyFilter) {
    if (!options.noFilter) {
      fatalCliError('LTX-2.3 10Eros requires explicit --no-filter acknowledgement.', {
        code: 'INVALID_ARGUMENT',
        details: { model: options.model, requiredFlag: '--no-filter' },
        hint: 'Retry with --video --workflow i2v --ref <image> -m ltx23-eros --no-filter'
      });
    }
    const fixedSettings = {
      steps: videoModelDefaults.steps,
      guidance: videoModelDefaults.guidance,
      sampler: videoModelDefaults.sampler,
      scheduler: videoModelDefaults.scheduler
    };
    for (const [setting, expected] of Object.entries(fixedSettings)) {
      if (expected === undefined) continue;
      if (cliSet[setting] && options[setting] !== expected) {
        fatalCliError(`LTX-2.3 10Eros requires --${setting} ${expected}.`, {
          code: 'INVALID_ARGUMENT',
          details: { model: options.model, setting, expected, received: options[setting] }
        });
      }
      options[setting] = expected;
    }
  }
  // Fall back to skill-local defaults for models the intel registry does not
  // carry (e.g. HappyHorse), so they get a sensible 16:9 default instead of the
  // 512x512 square. Registry defaults still take precedence when present.
  const videoModelDimensionFallback = videoModelDimensionDefaultsLikeWrapper(options.model);
  const defaultVideoWidth = Number.isFinite(videoModelDefaults?.defaultWidth)
    ? videoModelDefaults.defaultWidth
    : videoModelDimensionFallback?.defaultWidth;
  const defaultVideoHeight = Number.isFinite(videoModelDefaults?.defaultHeight)
    ? videoModelDefaults.defaultHeight
    : videoModelDimensionFallback?.defaultHeight;
  const isSeedanceVideo = isSeedanceModel(options.model);
  if (!cliSet.width && !widthFromConfig && !widthFromPrompt && Number.isFinite(defaultVideoWidth)) {
    options.width = defaultVideoWidth;
  }
  if (!cliSet.height && !heightFromConfig && !heightFromPrompt && Number.isFinite(defaultVideoHeight)) {
    options.height = defaultVideoHeight;
  }
  if (!cliSet.fps && !fpsFromConfig && Number.isFinite(videoModelDefaults?.fps)) {
    options.fps = videoModelDefaults.fps;
  }
  const videoQuality = options.quality ? QUALITY_TIERS[options.quality]?.video : null;
  if (videoQuality) {
    if (
      !isSeedanceVideo
      && options.model !== LTX23_10EROS_MODEL_ID
      && !cliSet.steps
      && Number.isFinite(videoQuality.steps)
    ) {
      options.steps = videoQuality.steps;
    }
  }
  // MiniMax H3 Two-Stage (FastH3 and Ref2VA): --target-resolution names the
  // delivered class (720, 1080, or 1440/2K; omitted is 2K) and the canvas is half
  // of it, from the Intelligence Client's size table. Anything else is refused,
  // never guessed.
  const isTwoStageVideo = isMiniMaxH3TwoStageModel(options.model);
  const isPixverseCanvas = options.model === 'pixverse-v7';
  if (cliSet.targetResolution2K && !isTwoStageVideo && !isPixverseCanvas) {
    fatalCliError(`--target-resolution 2K is the MiniMax H3 Two-Stage delivered size; ${options.model} takes a short side in pixels.`, {
      code: 'INVALID_ARGUMENT',
      details: { flag: '--target-resolution', value: '2K', model: options.model },
      hint: isMiniMaxH3FilterOffSelectionLocal(options.model)
        ? `Use -m ${isMiniMaxH3SingularityV3SelectionLocal(options.model)
          ? MINIMAX_H3_R2V_SINGULARITY_V3_TWO_STAGE_SELECTOR
          : MINIMAX_H3_R2V_PRISM_TWO_STAGE_SELECTOR} --no-filter for 2K ${miniMaxH3FilterOffDisplayName(options.model)}, or pass the short side in pixels.`
        : isMiniMaxH3R2vModel(options.model)
          ? 'Use -m minimax-h3-fasth3-r2v-turbo-2stage for 2K MiniMax H3 reference-to-video, or pass the short side in pixels.'
          : 'Use -m minimax-h3-fasth3-turbo-2stage for 2K MiniMax H3 video, or pass the short side in pixels.'
    });
  }
  // Seedance 2.5 drafts render at 480p only, so a draft with no size asked for
  // gets the 480p canvas. A finalize sends no size: its final is the 1080p size
  // for the draft's ratio.
  if (options.seedanceDraft && !cliSet.targetResolution && !targetResolutionFromPrompt && !cliSet.width && !cliSet.height) {
    options.targetResolution = 480;
    cliSet.targetResolution = true;
  }
  const hasExplicitVideoCanvas = cliSet.width || cliSet.height || widthFromConfig || heightFromConfig || widthFromPrompt || heightFromPrompt;
  if (isTwoStageVideo) {
    const requestedClass = (cliSet.targetResolution || targetResolutionFromPrompt) ? options.targetResolution : undefined;
    try {
      minimaxH3TwoStageCanvasShortEdge(requestedClass);
    } catch (error) {
      fatalCliError(`${error.message}.`, {
        code: 'INVALID_ARGUMENT',
        details: { flag: '--target-resolution', value: requestedClass, model: options.model },
        hint: 'MiniMax H3 Two-Stage --target-resolution is the delivered size: 720, 1080, or 2K (1440). Omit it for 2K.'
      });
    }
    options._miniMaxH3TwoStageClass = requestedClass;
    // An explicit -w/-h is the canvas as given; otherwise the class sets it, and
    // an i2v reference later re-derives it in the reference's aspect.
    options._miniMaxH3TwoStageAutoCanvas = !hasExplicitVideoCanvas;
    if (!hasExplicitVideoCanvas) {
      const canvas = miniMaxH3TwoStageCanvas(options.model, requestedClass, options.width, options.height, aspectRatioFromPrompt);
      options.width = canvas.width;
      options.height = canvas.height;
    }
  }
  // Wan 3 and HappyWan take Alibaba's exact sizes, never the generic
  // short-side or prompt-aspect scaling below.
  const isWan3Canvas = isWan3ModelLocal(options.model);
  const isHappywanCanvas = isHappywanModelLocal(options.model);
  if (isPixverseCanvas) {
    const tier = cliSet.targetResolution || targetResolutionFromPrompt ? options.targetResolution : undefined;
    const ratio = cliSet.videoRatio ? options.wan3Ratio : aspectRatioFromPrompt;
    if (hasExplicitVideoCanvas) {
      options._pixverseRatio = Object.keys(PIXVERSE_DIMENSION_BUCKETS).find(key =>
        (!ratio || ratio === key) && Object.entries(PIXVERSE_DIMENSION_BUCKETS[key]).some(([resolution, [w, h]]) =>
          (tier === undefined || Number(resolution) === tier) && w === options.width && h === options.height));
    } else {
      const frame = options.videoWorkflow === 'i2v' && options.refImage && !isHttpUrl(options.refImage) && existsSync(options.refImage)
        ? getImageDimensionsFromBuffer(readFileSync(options.refImage)) : null;
      const key = ratio || (frame ? nearestVideoRatio(frame.width, frame.height, PIXVERSE_DIMENSION_BUCKETS) : '16:9');
      const size = PIXVERSE_DIMENSION_BUCKETS[key]?.[tier ?? 720];
      if (size) {
        options._pixverseRatio = key;
        [options.width, options.height] = size;
      }
    }
    if (!options._pixverseRatio) {
      fatalCliError('PixVerse V7 requires an exact canvas at 480p, 720p, 1080p or 2K and a fixed ratio of 21:9, 16:9, 3:2, 4:3, 1:1, 3:4, 2:3 or 9:16.', { code: 'INVALID_ARGUMENT' });
    }
    if (!cliSet.fps) options.fps = 24;
  } else if (isWan3Canvas && !hasExplicitVideoCanvas) {
    applyWan3Canvas();
  } else if (isHappywanCanvas && !hasExplicitVideoCanvas) {
    applyHappywanCanvas();
  }
  const videoShortSide = (isTwoStageVideo || isWan3Canvas || isHappywanCanvas || isPixverseCanvas)
    ? null
    : ((cliSet.targetResolution || targetResolutionFromPrompt)
      ? options.targetResolution
      : (!isSeedanceVideo ? videoQuality?.shortSide : null));
  if (videoShortSide && !hasExplicitVideoCanvas) {
    const dims = dimensionsWithShortSide(options.width, options.height, videoShortSide);
    options.width = dims.width;
    options.height = dims.height;
  }
  if (aspectRatioFromPrompt && !cliSet.width && !cliSet.height && !isTwoStageVideo && !isWan3Canvas && !isHappywanCanvas && !isPixverseCanvas) {
    const dims = dimensionsForAspectRatio(options.width, options.height, aspectRatioFromPrompt);
    if (dims) {
      options.width = dims.width;
      options.height = dims.height;
      widthFromPrompt = true;
      heightFromPrompt = true;
    }
  }
  if (!cliSet.timeout && !timeoutFromConfig && options.timeout === 30000) {
    options.timeout = 1800000; // 30 min for queued and long-running video jobs
  }
} else if (options.upscaleVideo) {
  if (options.upscaleModel === 'relayvsr') {
    if (options.model) {
      fatalCliError('--upscale-model relayvsr picks its own model from the source; omit -m/--model.', {
        code: 'INVALID_ARGUMENT',
        details: { model: options.model }
      });
    }
    // Replaced by the X2 or X4 id once the source has been probed.
    options.model = RELAYVSR_X2_MODEL_ID;
  } else {
    if (options.model && options.model !== FLASHVSR_MODEL_ID) {
      fatalCliError(`--upscale-video requires model ${FLASHVSR_MODEL_ID}.`, {
        code: 'INVALID_ARGUMENT',
        details: { model: options.model, requiredModel: FLASHVSR_MODEL_ID }
      });
    }
    options.model = FLASHVSR_MODEL_ID;
  }
  if (!cliSet.timeout && !timeoutFromConfig && options.timeout === 30000) {
    options.timeout = 1800000; // 30 min for queued video work
  }
} else if (options.segmentVideo) {
  if (options.model && options.model !== SAM3_VIDEO_MODEL_ID) fatalCliError(`--segment-video requires model ${SAM3_VIDEO_MODEL_ID}.`, { code: 'INVALID_ARGUMENT' });
  options.model = SAM3_VIDEO_MODEL_ID;
  if (!cliSet.timeout && !timeoutFromConfig) options.timeout = 1800000;
} else if (options.decomposeImage) {
  if (cliSet.model && ![MING_LAYER_MODEL_ID, 'ming-image-design-layer'].includes(options.model)) {
    fatalCliError('--decompose-image requires Ming Image 0.2 Design-Layer.', { code: 'INVALID_ARGUMENT' });
  }
  options.model = MING_LAYER_MODEL_ID;
  if (!cliSet.timeout && !timeoutFromConfig && options.timeout === 30000) {
    options.timeout = 180000;
  }
} else if (options.segmentImage) {
  if (options.model && options.model !== SAM3_MODEL_ID) fatalCliError(`--segment requires model ${SAM3_MODEL_ID}.`, { code: 'INVALID_ARGUMENT' });
  options.model = SAM3_MODEL_ID;
  if (!cliSet.timeout && !timeoutFromConfig) options.timeout = 180000;
} else if (options.upscaleImage) {
  if (options.model && options.model !== RTX_VSR_MODEL_ID && options.model !== KANDINSKY_IMAGESR2_MODEL_ID) {
    fatalCliError(`--upscale requires model ${RTX_VSR_MODEL_ID} or ${KANDINSKY_IMAGESR2_MODEL_ID}.`, {
      code: 'INVALID_ARGUMENT',
      details: { model: options.model, requiredModels: [RTX_VSR_MODEL_ID, KANDINSKY_IMAGESR2_MODEL_ID] }
    });
  }
  options.model = options.model || RTX_VSR_MODEL_ID;
  if (options.model === RTX_VSR_MODEL_ID && options.upscaleScale < 2) {
    fatalCliError('--upscale-scale must be between 2 and 4 for rtx_vsr_pro.', {
      code: 'INVALID_ARGUMENT',
      details: { flag: '--upscale-scale', value: options.upscaleScale, min: 2, max: 4 }
    });
  }
  if (options.model === KANDINSKY_IMAGESR2_MODEL_ID) {
    if (cliSet.upscaleTargetLongestEdge) {
      fatalCliError('--target-longest-edge is only supported by rtx_vsr_pro; use --upscale-scale 1, 2, or 4 for Kandinsky ImageSR 2.0.', {
        code: 'INVALID_ARGUMENT'
      });
    }
    try {
      resolveKandinskyVariantFromScale(options.upscaleScale);
    } catch (error) {
      fatalCliError(error.message, { code: 'INVALID_ARGUMENT' });
    }
  }
  if (!cliSet.timeout && !timeoutFromConfig && options.timeout === 30000) {
    options.timeout = options.model === KANDINSKY_IMAGESR2_MODEL_ID ? 300000 : 120000;
  }
} else if (options.photobooth) {
  // Photobooth uses SDXL Turbo + InstantID ControlNet
  options.model = options.model || openclawConfig?.defaultPhotoboothModel || 'coreml-sogniXLturbo_alpha1_ad';
  if (!cliSet.width) options.width = 1024;
  if (!cliSet.height) options.height = 1024;
  if (!cliSet.timeout && !timeoutFromConfig && options.timeout === 30000) {
    options.timeout = 60000;
  }
} else if (options.contextImages.length > 0) {
  // Use the default edit model when context images are provided unless -m overrides it.
  options.model = options.model || openclawConfig?.defaultEditModel || defaultEditModelFor(options.contextImages.length);
  if (!cliSet.timeout && !timeoutFromConfig && options.timeout === 30000) {
    options.timeout = 60000; // 1 min for editing
  }
} else {
  options.model = options.model || openclawConfig?.defaultImageModel || 'z_image_turbo_bf16';
}

if (!options.video && !options.music && isKrea2EditV2ModelId(options.model)) {
  options.model = normalizeKrea2EditV2ModelAlias(options.model);
}

if (!options.decomposeImage && (options.model === MING_LAYER_MODEL_ID || options.model === 'ming-image-design-layer')) {
  fatalCliError(
    `Ming Image 0.2 Design-Layer (${MING_LAYER_MODEL_ID}) decomposes an existing image into RGBA layers; run: sogni-agent --decompose-image <image>`,
    { code: 'INVALID_ARGUMENT', details: { model: options.model } }
  );
}

if (options.model === MOSS_STEPPE_2X_MODEL_ID) {
  if (options.contextImages.length || options.refImage) {
    fatalCliError('MOSS-Image SFT generates from text and does not accept guide or reference images.', {
      code: 'INVALID_ARGUMENT'
    });
  }
  if (!cliSet.width && !widthFromConfig && !widthFromPrompt) options.width = 1024;
  if (!cliSet.height && !heightFromConfig && !heightFromPrompt) options.height = 1024;
  try {
    validateMossSteppe2xSize(options.width, options.height);
  } catch (error) {
    fatalCliError(error.message, { code: 'INVALID_ARGUMENT' });
  }
}

if (options.transparentBackground && !isMingImageModel(options.model)) {
  fatalCliError('Transparent background is only available for Ming Image 0.2 Design');
}
if (isMingImageModel(options.model)) {
  options.model = MING_IMAGE_MODEL_ID;
  if (options.contextImages.length || options.refImage || options.loras.length || options.loraStrengths.length) {
    fatalCliError('Ming Image 0.2 Design accepts text only and does not support LoRAs.');
  }
  if (options.transparentBackground && options.outputFormat === 'jpg') {
    fatalCliError('Transparent background needs PNG or WebP output');
  }
  if (options.transparentBackground) options.outputFormat ??= 'png';
  if (!cliSet.width && !widthFromConfig && !widthFromPrompt) options.width = 1024;
  if (!cliSet.height && !heightFromConfig && !heightFromPrompt) options.height = 1024;
  if ([options.width, options.height].some(side => side < 512 || side > 1536 || side % 16)
    || options.width * options.height > 1_048_576) {
    fatalCliError('Ming dimensions must be 512–1536 per side, in multiples of 16, and at most 1,048,576 pixels.');
  }
  const defaults = getSharedModelDefaults(options.model);
  for (const field of ['steps', 'guidance', 'sampler', 'scheduler']) {
    if (cliSet[field] && options[field] !== defaults[field]) {
      fatalCliError(`Ming Image 0.2 Design requires ${field} ${defaults[field]}.`);
    }
    options[field] = defaults[field];
  }
  if (!cliSet.timeout && !timeoutFromConfig && options.timeout === 30000) {
    options.timeout = 180000;
  }
}

if (!options.video && !options.music && isGptImage2ModelSelection(options.model)) {
  options.model = normalizeGptImageModelAlias(options.model);
  if (options.outputFormat === 'gif') {
    if (options.imageMask || options.imageMarkupUrl) fatalCliError('GIF output cannot combine with masks or markup.', { code: 'INVALID_ARGUMENT' });
    try {
      Object.assign(options, gptImageGifDimensions(
        cliSet.width || widthFromConfig || widthFromPrompt ? options.width : undefined,
        cliSet.height || heightFromConfig || heightFromPrompt ? options.height : undefined,
        options.imageFrameCount
      ));
    } catch (error) { fatalCliError(error.message, { code: 'INVALID_ARGUMENT' }); }
  } else {
  if (!cliSet.width && !widthFromConfig && !widthFromPrompt) options.width = 1024;
  if (!cliSet.height && !heightFromConfig && !heightFromPrompt) options.height = 1024;
  const { width, height } = options;
  if (width % 16 || height % 16 || Math.max(width, height) > 3840 || Math.max(width, height) / Math.min(width, height) > 3 || width * height < 655360 || width * height > 8294400) {
    fatalCliError('GPT Image dimensions must be multiples of 16, at most 3840 per edge, within 3:1 and 655360–8294400 pixels.', { code: 'INVALID_ARGUMENT' });
  }
  }
  if (!cliSet.timeout && !timeoutFromConfig) options.timeout = 600000;
}

// Seedream 5.0 Pro Uncensored renders 921,600-4,194,304 pixels up to 16:1 and
// Seedream 5.5 Uncensored 921,600-8,294,400; both default to 1536x1536. Refuse
// a size the model's vendor would reject before paying.
if (!options.video && !options.music && isSeedreamImageModel(normalizeSeedreamModelAlias(options.model))) {
  options.model = normalizeSeedreamModelAlias(options.model);
  if (!cliSet.width && !widthFromConfig && !widthFromPrompt) options.width = SEEDREAM_DEFAULT_WIDTH;
  if (!cliSet.height && !heightFromConfig && !heightFromPrompt) options.height = SEEDREAM_DEFAULT_HEIGHT;
  const sizeRefusal = getSeedreamImageSizeRefusal(options.width, options.height, options.model);
  if (sizeRefusal) fatalCliError(sizeRefusal, { code: 'INVALID_ARGUMENT' });
  if (!cliSet.timeout && !timeoutFromConfig) options.timeout = 600000;
}

if (options.music) {
  const musicDefaults = getMusicModelDefaults(options.model);
  const durationLimits = musicDefaults.duration || MUSIC_DURATION_LIMITS;
  if (options.model === MUSIC3_MODEL_ID && cliSet.model && (cliSet.musicShift || cliSet.musicBpm || cliSet.musicKeyscale || cliSet.musicTimesig || cliSet.musicLanguage || cliSet.musicComposerMode)) {
    fatalCliError('Music 3 does not use shift, BPM, key, time signature, language, or composer controls. Describe musical direction in the prompt and lyrics, or pass -m turbo for ACE-Step.', { code: 'INVALID_ARGUMENT' });
  }
  if (options.model === MUSIC3_MODEL_ID && !options.musicLyrics) {
    options.musicLyrics = MUSIC3_INSTRUMENTAL_SECTIONS;
  }
  if (options.duration < durationLimits.min || options.duration > durationLimits.max) {
    fatalCliError(`Music duration must be between ${durationLimits.min} and ${durationLimits.max} seconds.`, {
      code: 'INVALID_ARGUMENT',
      details: { duration: options.duration }
    });
  }
  if (options.musicBpm !== null && options.musicBpm !== undefined) {
    if (options.musicBpm < MUSIC_BPM_LIMITS.min || options.musicBpm > MUSIC_BPM_LIMITS.max) {
      fatalCliError(`Music BPM must be between ${MUSIC_BPM_LIMITS.min} and ${MUSIC_BPM_LIMITS.max}.`, {
        code: 'INVALID_ARGUMENT',
        details: { bpm: options.musicBpm }
      });
    }
  }
  if (options.musicTimesig && !MUSIC_TIME_SIGNATURES.has(options.musicTimesig)) {
    fatalCliError('--timesig must be one of 2, 3, 4, or 6.', {
      code: 'INVALID_ARGUMENT',
      details: { timesig: options.musicTimesig }
    });
  }
  if (options.steps !== null && options.steps !== undefined) {
    const { min, max } = musicDefaults.steps;
    if (!Number.isFinite(options.steps) || options.steps < min || options.steps > max) {
      fatalCliError(`--steps for ${options.model} must be between ${min} and ${max}.`, {
        code: 'INVALID_ARGUMENT',
        details: { model: options.model, steps: options.steps, min, max }
      });
    }
  }
  if (options.guidance !== null && options.guidance !== undefined && musicDefaults.guidance) {
    const { min, max } = musicDefaults.guidance;
    if (!Number.isFinite(options.guidance) || options.guidance < min || options.guidance > max) {
      fatalCliError(`--guidance for ${options.model} must be between ${min} and ${max}.`, {
        code: 'INVALID_ARGUMENT',
        details: { model: options.model, guidance: options.guidance, min, max }
      });
    }
  }
  if (options.musicShift !== null && options.musicShift !== undefined) {
    const { min, max } = musicDefaults.shift;
    if (!Number.isFinite(options.musicShift) || options.musicShift < min || options.musicShift > max) {
      fatalCliError(`--music-shift for ${options.model} must be between ${min} and ${max}.`, {
        code: 'INVALID_ARGUMENT',
        details: { model: options.model, shift: options.musicShift, min, max }
      });
    }
  }
  if (options.sampler && !musicDefaults.sampler.allowed.includes(options.sampler)) {
    fatalCliError(`--sampler for ${options.model} must be one of ${musicDefaults.sampler.allowed.join('|')}.`, {
      code: 'INVALID_ARGUMENT',
      details: { model: options.model, sampler: options.sampler, allowed: musicDefaults.sampler.allowed }
    });
  }
  if (options.scheduler && !musicDefaults.scheduler.allowed.includes(options.scheduler)) {
    fatalCliError(`--scheduler for ${options.model} must be one of ${musicDefaults.scheduler.allowed.join('|')}.`, {
      code: 'INVALID_ARGUMENT',
      details: { model: options.model, scheduler: options.scheduler, allowed: musicDefaults.scheduler.allowed }
    });
  }
}

const apiWorkflowUtilityAction = options.apiWorkflowAction && options.apiWorkflowAction !== 'start';
const apiWorkflowStartAction = options.apiWorkflowAction === 'start';
const apiWorkflowStartHasExternalInput = options.apiWorkflowAction === 'start' && options.apiWorkflowInput;
const apiWorkflowTemplate = options.apiWorkflowTemplate || 'generated_keyframe_video';
const apiModelUtilityAction = Boolean(options.apiModelAction);
const liveModelUtilityAction = Boolean(options.liveModelAction);
const loraCatalogUtilityAction = Boolean(options.loraCatalogAction || options.personalLoraAction);
const apiReplayUtilityAction = Boolean(options.apiReplayAction);
const personaUtilityAction = Boolean(options.personaAction && options.personaAction !== 'generate');
const contractUtilityAction = Boolean(options.contractAction);
const storyboardPlanUtilityAction = Boolean(options.storyboardPlanAction);
const commandUsesGenerationSeed = !options.apiChat &&
  // A Seedance 2.5 finalize renders its draft with the draft's own seed.
  !options.seedanceFinalize &&
  // HappyWan models omit seed on the wire (provider ignores seed).
  !isHappywanModelLocal(options.model) && !isHappywanModelSelectionLocal(options.model) &&
  !apiWorkflowUtilityAction &&
  !apiModelUtilityAction &&
  !liveModelUtilityAction &&
  !loraCatalogUtilityAction &&
  !apiReplayUtilityAction &&
  !contractUtilityAction &&
  !storyboardPlanUtilityAction &&
  !options.estimateVideoCost &&
  !options.showBalance &&
  !options.showVersion &&
  !options.doctor &&
  !options.extractLastFrame &&
  !options.extractFirstFrame &&
  !options.extractFrameAt &&
  !options.verifyVideo &&
  !options.concatVideos &&
  !options.trimVideo &&
  !options.sourceReelDir &&
  !options.remixAudio &&
  !options.upscaleImage &&
  !options.upscaleVideo &&
  !options.segmentImage && !options.segmentVideo && !options.imageTo3d && !options.removeBackground &&
  !options.listMedia &&
  !options.memoryAction &&
  !options.personalityAction &&
  !personaUtilityAction;
if (apiWorkflowStartAction && apiWorkflowTemplate === 'generated_keyframe_video' && !options.prompt && !apiWorkflowStartHasExternalInput) {
  fatalCliError('--api-workflow requires a prompt or --workflow-input JSON.', { code: 'INVALID_ARGUMENT' });
}
if (apiWorkflowStartAction && apiWorkflowTemplate === 'storyboard_video' && !options.prompt && !apiWorkflowStartHasExternalInput) {
  fatalCliError('--api-workflow storyboard-video preset requires a prompt or --workflow-input JSON.', { code: 'INVALID_ARGUMENT' });
}
if (options.network || options.priorityMode) {
  const flag = options.priorityMode ? '--priority' : '--network';
  const unrouted = [
    ['--api-chat, which runs on hosted Fast', options.apiChat],
    ['hosted workflows, which run on hosted Fast', options.apiWorkflowAction],
    ['--list-models or --search-models (use --model-network)', liveModelUtilityAction]
  ].find(([, applies]) => applies);
  if (unrouted) {
    fatalCliError(`${flag} cannot be combined with ${unrouted[0]}.`, {
      code: 'INVALID_ARGUMENT',
      details: { flag, conflictsWith: unrouted[0] }
    });
  }
}
if (options.priorityMode && (projectNetwork(options.model) !== 'fast'
  || requiresSparkOnlyToken(options.model) || options.billingMode === 'tokens' || options.tokenType === 'sogni')) {
  fatalCliError('--priority requires a Sogni worker model on Fast paid with Unlimited. Use --network fast, Spark and subscription billing, or omit --priority.', {
    code: 'INVALID_ARGUMENT', details: { flag: '--priority' }
  });
}
// Relaxed queues run far longer than Fast, so its renders get at least the wait a
// queued video gets, unless the caller or the config chose one. Timing out leaves
// the project running; --result <id> --wait collects it.
if (!cliSet.timeout && !timeoutFromConfig && projectNetwork(options.model) === 'relaxed') {
  options.timeout = Math.max(options.timeout, 1800000);
}
if (!liveModelUtilityAction && (options.liveModelMedia !== 'all' || options.liveModelNetwork || options.liveModelTags.length > 0)) {
  fatalCliError('--model-media, --model-network, and --model-tag require --list-models or --search-models.', {
    code: 'INVALID_ARGUMENT'
  });
}
if (!options.loraCatalogAction && (options.loraCatalogModel || options.loraCatalogCategory || options.includePersonalLoras)) {
  fatalCliError('--lora-catalog-model and --lora-category require --list-loras or --search-loras.', {
    code: 'INVALID_ARGUMENT'
  });
}
if (options.personalLoraAction && (options.prompt || options.video || options.music || options.speech || options.imageTo3d || options.removeBackground || options.apiChat || options.apiWorkflowAction || options.loraCatalogAction || options.loras.length)) {
  fatalCliError('Run personal LoRA management separately from generation or catalog discovery.', { code: 'INVALID_ARGUMENT' });
}
if (options.personalLoraAction === 'import' && (!options.personalLoraName || !options.personalLoraModel || !options.personalLoraRightsConfirmed)) {
  fatalCliError('--import-lora requires --personal-lora-name, --personal-lora-model and --confirm-lora-rights.', { code: 'INVALID_ARGUMENT' });
}
if (options.personalLoraAction !== 'import' && (options.personalLoraName || options.personalLoraModel || options.personalLoraRightsConfirmed)) {
  fatalCliError('Personal LoRA import options require --import-lora.', { code: 'INVALID_ARGUMENT' });
}
// Normalize a whitespace-only prompt to empty so the guard below treats it as
// "no prompt" rather than silently sending blank text to the server.
if (typeof options.prompt === 'string' && options.prompt.trim() === '') {
  options.prompt = '';
}
if (Object.keys(options.layerOptions).length && !options.decomposeImage) {
  fatalCliError('Layer options require --decompose-image.', { code: 'INVALID_ARGUMENT' });
}
if (options.decomposeImage && (options.prompt || options.video || options.music || options.speech || options.segmentImage ||
    options.segmentVideo || options.imageTo3d || options.removeBackground || options.upscaleImage || options.upscaleVideo ||
    options.apiChat || options.apiWorkflowAction || options.refImage || options.contextImages.length || options.loras.length ||
    options.refImageEnd || options.refAudio || options.refVideo || options.refAudios.length || options.refVideos.length ||
    cliSet.angleStrength || options.loraStrengths.length || options.negativePrompt || options.count !== 1 || (cliSet.steps && options.steps !== 12) ||
    (cliSet.guidance && options.guidance !== 2) || (cliSet.outputFormat && options.outputFormat !== 'png'))) {
  fatalCliError('Decomposition takes one source image and produces one transparent PNG layer set.', { code: 'INVALID_ARGUMENT' });
}
const wan3ReferenceMediaCache = new Map();
const wan3ReferencePreparationPlan = new Map();
let wan3ReferenceVideoDurationSeconds = 0;
const wan3HasMediaInput = isWan3ModelLocal(options.model) && Boolean(
  options.refImage
  || options.refImageEnd
  || options.refAudio
  || options.refVideo
  || options.contextImages.length > 0
  || options.refAudios.length > 0
  || options.refVideos.length > 0
  || options.wan3ReferenceFileUrl
  || options.wan3ReferenceLinkUrl
);
if (!options.prompt && !options.seedAudio && !options.decomposeImage && !options.projectLookup && !options.seedanceFinalize && !wan3HasMediaInput && !options.segmentImage && !options.segmentVideo && !options.imageTo3d && !options.removeBackground && !options.upscaleImage && !options.upscaleVideo && !options.apiChat && !apiWorkflowUtilityAction && !apiWorkflowStartAction && !apiModelUtilityAction && !liveModelUtilityAction && !loraCatalogUtilityAction && !apiReplayUtilityAction && !contractUtilityAction && !storyboardPlanUtilityAction && !options.estimateVideoCost && !options.multiAngle && !options.showBalance && !options.showVersion && !options.doctor && !options.extractLastFrame && !options.extractFirstFrame && !options.extractFrameAt && !options.trimVideo && !options.verifyVideo && !options.concatVideos && !options.sourceReelDir && !options.remixAudio && !options.listMedia && !options.memoryAction && !options.personalityAction && !personaUtilityAction) {
  fatalCliError('No prompt provided. Use --help for usage.', { code: 'INVALID_ARGUMENT' });
}

// --wait follows one project that already exists; it never submits anything.
if (options.projectWait && !(options.projectLookup && options.projectLookup.action !== 'recent')) {
  fatalCliError('--wait follows one project: use it with --status <projectId> or --result <projectId>.', {
    code: 'INVALID_ARGUMENT',
    details: { flag: '--wait' }
  });
}

// --detach returns after the first submission, so it only fits a run that
// submits one project up front; these flows submit more after the first ends.
if (options.detach) {
  const multiStage = [
    ['--looping', options.looping],
    ['--multi-angle', options.multiAngle],
    ['--source-reel', options.sourceReelDir],
    ['--api-chat', options.apiChat],
    ['hosted workflows', options.apiWorkflowAction]
  ].find(([, enabled]) => enabled);
  if (multiStage) {
    fatalCliError(`--detach cannot be combined with ${multiStage[0]}, which submits more than one project in sequence.`, {
      code: 'INVALID_ARGUMENT',
      details: { flag: '--detach', conflictsWith: multiStage[0] }
    });
  }
}

// --quote prices the one project a render submits up front, then exits.
if (options.quote) {
  if (options.estimateVideoCost) {
    fatalCliError('--quote and --estimate-video-cost both price the request; use --quote.', {
      code: 'INVALID_ARGUMENT',
      details: { flag: '--quote', conflictsWith: '--estimate-video-cost' }
    });
  }
  const startsNoRender = [
    ['--status, --result and --recent', options.projectLookup],
    ['--balance', options.showBalance],
    ['--version', options.showVersion],
    ['--doctor', options.doctor],
    ['model and LoRA listings', apiModelUtilityAction || liveModelUtilityAction || loraCatalogUtilityAction],
    ['workflow and replay commands', apiWorkflowUtilityAction || apiReplayUtilityAction],
    ['contract and storyboard-plan commands', contractUtilityAction || storyboardPlanUtilityAction],
    ['local video tools', options.extractLastFrame || options.extractFirstFrame || options.extractFrameAt
      || options.trimVideo || options.verifyVideo || options.concatVideos || options.remixAudio],
    ['--list-media', options.listMedia],
    ['memory, personality and persona commands', options.memoryAction || options.personalityAction || personaUtilityAction]
  ].find(([, applies]) => applies);
  if (startsNoRender) {
    fatalCliError(`--quote prices a render; ${startsNoRender[0]} start none.`, {
      code: 'INVALID_ARGUMENT',
      details: { flag: '--quote', conflictsWith: startsNoRender[0] }
    });
  }
  const unquotable = [
    ['--looping renders its return clip only after the first clip finishes', options.looping
      && options.video && options.videoWorkflow === 'i2v' && options.refImage && options.output,
    'Quote the clip without --looping; the return clip is a second render with the same settings.'],
    ['--multi-angle submits one project per angle', options.multiAngle],
    ['--source-reel submits one render per transition', options.sourceReelDir],
    ['--api-chat lets the hosted agent choose the renders', options.apiChat],
    ['a hosted workflow chooses its renders on the server', options.apiWorkflowAction],
    ['--smart-duration lets Wan 3 choose the length after the quote', options.wan3SmartDuration,
      'Pass --duration (and --no-smart-duration) to quote a fixed length.']
  ].find(([, applies]) => applies);
  if (unquotable) {
    fatalCliError(`Sogni has no quote for this request: ${unquotable[0]}.`, {
      code: QUOTE_UNAVAILABLE,
      ...(unquotable[2] ? { hint: unquotable[2] } : {}),
      details: { flag: '--quote' }
    });
  }
}

if (contractUtilityAction && options.contractAction === 'dispatch' && !options.contractToolName) {
  fatalCliError('--dispatch-tool requires a tool name.', { code: 'INVALID_ARGUMENT' });
}
if (storyboardPlanUtilityAction && !options.prompt) {
  fatalCliError('--storyboard-plan requires a prompt describing the scene.', { code: 'INVALID_ARGUMENT' });
}

if (options.apiChat && !options.prompt && getApiModeMediaReferences().length === 0) {
  fatalCliError('--api-chat requires a prompt or media reference for planning.', { code: 'INVALID_ARGUMENT' });
}

if (options.segmentVideo) {
  if (options.prompt || options.video || options.music || options.segmentImage || options.upscaleImage || options.upscaleVideo || options.photobooth || options.contextImages.length || options.refImage || options.refImageEnd
    || options.apiChat || options.apiWorkflowAction || options.multiAngle || options.count !== 1 || cliSet.width || cliSet.height || cliSet.frames || cliSet.fps) {
    fatalCliError('--segment-video accepts one complete source video with selection points, boxes or text; its dimensions and timing come from the source.', { code: 'INVALID_ARGUMENT' });
  }
  try { validateSegmentationPrompts(options.segmentPoints, options.segmentText, options.segmentBoxes); }
  catch (error) { fatalCliError(error.message, { code: 'INVALID_ARGUMENT' }); }
} else if (options.segmentImage) {
  if (options.prompt || options.video || options.music || options.upscaleImage || options.upscaleVideo || options.photobooth || options.contextImages.length || options.refImage || options.refImageEnd
    || options.apiChat || options.apiWorkflowAction || options.multiAngle || options.noFilter || options.count !== 1 || cliSet.width || cliSet.height) {
    fatalCliError('--segment requires one original image with selection points or --segment-text; omit generation prompts, resize, other generation modes and --no-filter.', { code: 'INVALID_ARGUMENT' });
  }
  try { validateSegmentationPrompts(options.segmentPoints, options.segmentText, options.segmentBoxes); }
  catch (error) { fatalCliError(error.message, { code: 'INVALID_ARGUMENT' }); }
} else if (options.segmentPoints.length || options.segmentBoxes.length || options.segmentText !== null) {
  fatalCliError('Selection prompts require --segment <path|url> or --segment-video <path|url>.', { code: 'INVALID_ARGUMENT' });
}

if (options.upscaleImage) {
  if (options.prompt) {
    fatalCliError('--upscale is promptless and does not accept a prompt.', { code: 'INVALID_ARGUMENT' });
  }
  if (options.video || options.music || options.photobooth || options.contextImages.length > 0 || options.refImage || options.refImageEnd) {
    fatalCliError('--upscale cannot be combined with video, music, photobooth, --ref, --ref-end, or -c/--context.', {
      code: 'INVALID_ARGUMENT'
    });
  }
  if (options.count !== 1) {
    fatalCliError('--upscale produces exactly one output; omit -n/--count or set it to 1.', {
      code: 'INVALID_ARGUMENT',
      details: { count: options.count }
    });
  }
  if (cliSet.width || cliSet.height) {
    fatalCliError('--upscale derives dimensions from the source; use --upscale-scale or --target-longest-edge.', {
      code: 'INVALID_ARGUMENT'
    });
  }
}

if (!options.upscaleImage && (cliSet.upscaleScale || cliSet.upscaleTargetLongestEdge)) {
  fatalCliError('--upscale-scale and --target-longest-edge require --upscale <path|url>.', {
    code: 'INVALID_ARGUMENT'
  });
}

if (options.upscaleVideo) {
  if (options.prompt) {
    fatalCliError('--upscale-video is promptless and does not accept a prompt.', { code: 'INVALID_ARGUMENT' });
  }
  if (
    options.upscaleImage || options.video || options.music || options.photobooth || options.multiAngle
    || options.contextImages.length > 0 || options.refImage || options.refImageEnd || options.refAudio
    || options.refAudios.length > 0 || options.refVideo || options.refVideos.length > 0 || options.refMask
  ) {
    fatalCliError('--upscale-video cannot be combined with --upscale, --video, --music, photobooth, --multi-angle, --ref, --ref-end, --ref-audio, --ref-video, --mask, or -c/--context.', {
      code: 'INVALID_ARGUMENT'
    });
  }
  if (options.count !== 1) {
    fatalCliError('--upscale-video produces exactly one output; omit -n/--count or set it to 1.', {
      code: 'INVALID_ARGUMENT',
      details: { count: options.count }
    });
  }
  if (cliSet.width || cliSet.height || cliSet.fps || cliSet.duration || cliSet.frames) {
    fatalCliError('--upscale-video keeps the source frames, frame rate, and aspect ratio; choose the output with --upscale-resolution 1080 or 1440.', {
      code: 'INVALID_ARGUMENT'
    });
  }
}

if (!options.upscaleVideo && cliSet.upscaleResolution) {
  fatalCliError('--upscale-resolution requires --upscale-video <path|url>.', {
    code: 'INVALID_ARGUMENT'
  });
}

if (!options.upscaleVideo && cliSet.upscaleModel) {
  fatalCliError('--upscale-model requires --upscale-video <path|url>.', {
    code: 'INVALID_ARGUMENT'
  });
}

if (options.legacyWan3TaskType !== null) {
  fatalCliError(
    '--wan3-task-type has been removed because Wan 3 has no provider edit/extend task mode. Use --workflow r2v with --ref-video for loose conditioning, or select a video-to-video model for editing.',
    {
      code: 'INVALID_ARGUMENT',
      details: { wan3TaskType: options.legacyWan3TaskType }
    }
  );
}

if (!options.video && !options.seedAudio && !options.apiChat && !options.apiWorkflowAction && (options.refAudio || options.refVideo || options.refMask || options.refMaskVideo || options.controlVideo || options.referenceAudioIdentity || options.voicePersonaName || options.videoWorkflow || options.seedanceTaskType || options.referenceTaskType || options.seedanceDraft || options.seedanceFinalize || options.wan3SmartDuration || options.wan3ReferenceFileUrl || options.wan3ReferenceLinkUrl || cliSet.wan3Ratio || cliSet.videoRatio || options.frames || options.targetResolution || options.audioStart !== null || options.audioDuration !== null || options.videoStart !== null || options.outpaintPosition || options.outpaintAspectRatio)) {
  fatalCliError('Video-only options (--workflow/--seedance-task-type/--reference-task-type/--seedance-draft/--seedance-finalize/--video-ratio/--wan3-ratio/--smart-duration/--reference-file-url/--reference-link-url/--frames/--target-resolution/--ref-audio/--ref-video/--mask/--outpaint-position/--reference-audio-identity/--voice-persona) require --video.', {
    code: 'INVALID_ARGUMENT'
  });
}

if (options.photobooth) {
  if (!options.refImage) {
    fatalCliError('--photobooth requires --ref <face-image>.', { code: 'INVALID_ARGUMENT' });
  }
  if (options.video) {
    fatalCliError('--photobooth cannot be combined with --video.', { code: 'INVALID_ARGUMENT' });
  }
  if (options.contextImages.length > 0) {
    fatalCliError('--photobooth cannot be combined with -c/--context.', { code: 'INVALID_ARGUMENT' });
  }
}

if (options.video) {
  const isSeedanceVideo = isSeedanceModel(options.model);
  const isSeedance25Video = isSeedance25ModelSelectionLocal(options.model);
  const isSeedance26Video = isSeedance26ModelSelectionLocal(options.model);
  const isSeedance26Flash = isSeedance26FlashModelSelectionLocal(options.model);
  const isSeedance25Or26Video = isSeedance25Video || isSeedance26Video;
  const seedanceGenerationLabel = isSeedance26Video ? 'Seedance 2.6' : 'Seedance 2.5';
  const selection = normalizeSeedanceModelSelectionLocal(options.model);
  const isFlash = SEEDANCE_FLASH_MODEL_SELECTIONS.has(selection) || SEEDANCE_FLASH_UNCENSORED_MODEL_SELECTIONS.has(selection);
  if (isFlash && (cliSet.targetResolution || targetResolutionFromPrompt) && ![480, 720].includes(options.targetResolution)) {
    fatalCliError('Seedance 2.5 Flash supports 480p and 720p.', { code: 'INVALID_ARGUMENT' });
  }
  if (isSeedance26Flash && (cliSet.targetResolution || targetResolutionFromPrompt) && ![480, 720, 1080].includes(options.targetResolution)) {
    fatalCliError('Seedance 2.6 Flash supports 480p, 720p, and 1080p.', { code: 'INVALID_ARGUMENT' });
  }
  if (isSeedance26Video && !isSeedance26Flash && (cliSet.targetResolution || targetResolutionFromPrompt) && ![720, 1080, 2160].includes(options.targetResolution)) {
    fatalCliError('Seedance 2.6 supports 720p, 1080p, and 2160p (4K).', { code: 'INVALID_ARGUMENT' });
  }
  const isHappyHorseVideo = isHappyHorseModel(options.model);
  const isWan3Video = isWan3ModelLocal(options.model);
  const isWan3EnhancedVideo = isWan3EnhancedModelLocal(options.model);
  const isHappywanVideo = isHappywanModelLocal(options.model);
  const isPixverseVideo = options.model === 'pixverse-v7';
  const isMiniMaxH3Video = isMiniMaxH3Model(options.model);
  const isMiniMaxH3R2v = isMiniMaxH3R2vModel(options.model);
  if (options.seedanceTaskType && !SEEDANCE_TASK_TYPES.has(options.seedanceTaskType)) {
    fatalCliError('--seedance-task-type must be one of: reference, edit, extend.', {
      code: 'INVALID_ARGUMENT',
      details: { seedanceTaskType: options.seedanceTaskType }
    });
  }
  if (options.seedanceTaskType && !isSeedance25Or26Video) {
    fatalCliError('--seedance-task-type is supported only by Seedance 2.5 and 2.6.', {
      code: 'INVALID_ARGUMENT',
      details: { model: options.model, seedanceTaskType: options.seedanceTaskType }
    });
  }
  // Seedance 2.5 draft mode: --seedance-draft renders a 480p draft, and
  // --seedance-finalize renders that draft at 1080p. The final reuses every
  // generation-defining input of its draft, and Sogni refuses any of them sent
  // again, so they are refused here in the CLI's own flag names.
  if ((options.seedanceDraft || options.seedanceFinalize !== null) && (!isSeedance25Video || isFlash)) {
    fatalCliError('Seedance draft mode (--seedance-draft, --seedance-finalize) is supported only by Seedance 2.5.', {
      code: 'INVALID_ARGUMENT',
      details: { model: options.model },
      hint: 'Pass -m with the Seedance 2.5 model that made (or will make) the draft, such as -m seedance2-5.'
    });
  }
  if (options.seedanceDraft && options.seedanceFinalize !== null) {
    fatalCliError('--seedance-draft and --seedance-finalize cannot be combined: render a draft, or finalize one.', {
      code: 'INVALID_ARGUMENT'
    });
  }
  if (options.seedanceDraft && (cliSet.targetResolution || targetResolutionFromPrompt) && Number(options.targetResolution) !== 480) {
    fatalCliError(`Seedance 2.5 drafts render at 480p only, not ${options.targetResolution}p. Use --target-resolution 480 or leave it out.`, {
      code: 'INVALID_ARGUMENT',
      details: { targetResolution: options.targetResolution }
    });
  }
  if (options.seedanceFinalize !== null) {
    if (!options.seedanceFinalize) {
      fatalCliError('--seedance-finalize needs the job id of a Seedance 2.5 draft.', { code: 'INVALID_ARGUMENT' });
    }
    const inherited = [
      [options.prompt, 'a prompt'],
      [options.refImage, '--ref'],
      [options.refImageEnd, '--ref-end'],
      [options.contextImages.length > 0, '-c/--context'],
      [options.refAudio || options.refAudios.length > 0, '--ref-audio'],
      [options.refVideo || options.refVideos.length > 0, '--ref-video'],
      [options.referenceAudioIdentity || options.voicePersonaName, '--reference-audio-identity/--voice-persona'],
      [options.keyframes.length > 0, '--keyframe'],
      [cliSet.duration, '--duration'],
      [cliSet.frames, '--frames'],
      [cliSet.seed || options.lastSeed, '--seed/--last-seed'],
      [options.apiGenerateAudio !== null, '--generate-audio/--no-generate-audio'],
      [cliSet.seedanceTaskType || cliSet.workflow, '--seedance-task-type/--workflow'],
      [cliSet.width || cliSet.height, '-w/-h'],
      [cliSet.count && options.count !== 1, '-n']
    ].filter(([present]) => present).map(([, flag]) => flag);
    if (inherited.length > 0) {
      fatalCliError(
        `A Seedance 2.5 finalize uses the draft's own prompt, media, length, ratio, seed and audio; remove ${inherited.join(', ')}.`,
        {
          code: 'INVALID_ARGUMENT',
          details: { seedanceFinalize: options.seedanceFinalize, inherited },
          hint: `sogni-agent --video -m ${options.model} --seedance-finalize ${options.seedanceFinalize} -o final.mp4`
        }
      );
    }
    if (cliSet.targetResolution && ![1080, 2160].includes(options.targetResolution)) {
      fatalCliError('Seedance 2.5 finalization --target-resolution must be 1080 or 2160 (4K).', { code: 'INVALID_ARGUMENT' });
    }
    options.count = 1;
  }
  if ((cliSet.wan3Ratio || options.wan3SmartDuration || options.wan3ReferenceFileUrl || options.wan3ReferenceLinkUrl) && !isWan3Video) {
    fatalCliError('Wan 3 controls are supported only by Wan 3 or Wan 3.0 Enhanced.', {
      code: 'INVALID_ARGUMENT',
      details: { model: options.model }
    });
  }
  if (cliSet.videoRatio && !isWan3Video && !isHappywanVideo && !isPixverseVideo) {
    fatalCliError('--video-ratio is supported only by Wan 3 and HappyWan models.', {
      code: 'INVALID_ARGUMENT',
      details: { model: options.model, ratio: options.wan3Ratio }
    });
  }
  if (options.referenceTaskType && !HAPPYWAN_REFERENCE_TASK_TYPES.has(options.referenceTaskType)) {
    fatalCliError('--reference-task-type must be one of: reference, edit, extend.', {
      code: 'INVALID_ARGUMENT',
      details: { referenceTaskType: options.referenceTaskType }
    });
  }
  if (options.referenceTaskType && !isHappywanVideo) {
    fatalCliError('--reference-task-type is supported only by HappyWan models.', {
      code: 'INVALID_ARGUMENT',
      details: { model: options.model, referenceTaskType: options.referenceTaskType }
    });
  }
  if (isHappywanVideo && !HAPPYWAN_SUPPORTED_RATIOS.has(options.wan3Ratio)) {
    fatalCliError('--video-ratio for HappyWan must be one of: adaptive, 21:9, 16:9, 4:3, 1:1, 3:4, 9:16.', {
      code: 'INVALID_ARGUMENT',
      details: { ratio: options.wan3Ratio }
    });
  }
  if (isWan3EnhancedVideo && (options.wan3ReferenceFileUrl || options.wan3ReferenceLinkUrl)) {
    fatalCliError('Wan 3.0 Enhanced does not support document/web context.', {
      code: 'INVALID_ARGUMENT',
      details: { model: options.model }
    });
  }
  if (isWan3Video && !WAN3_SUPPORTED_RATIOS.has(options.wan3Ratio)) {
    fatalCliError('--wan3-ratio must be one of: adaptive, 16:9, 4:3, 1:1, 3:4, 9:16.', {
      code: 'INVALID_ARGUMENT',
      details: { ratio: options.wan3Ratio }
    });
  }
  if (isWan3Video && options.wan3SmartDuration && (cliSet.duration || cliSet.frames)) {
    fatalCliError('--smart-duration cannot be combined with --duration or --frames.', {
      code: 'INVALID_ARGUMENT'
    });
  }
  if (isSeedance25Or26Video && !options.seedanceTaskType) {
    if (options.videoWorkflow === 'v2v') {
      options.seedanceTaskType = 'edit';
    } else if (
      options.videoWorkflow === 'ia2v' ||
      options.contextImages.length > 0 ||
      options.refAudio ||
      options.refAudios.length > 0 ||
      options.refVideo ||
      options.refVideos.length > 0
    ) {
      options.seedanceTaskType = 'reference';
    }
  }
  const seedance25TypedIa2vImage =
    options.videoWorkflow === 'ia2v' && options.refImage && !options.refImageEnd;
  if (
    options.seedanceTaskType &&
    (options.refImageEnd || (options.refImage && !seedance25TypedIa2vImage))
  ) {
    fatalCliError(
      `${seedanceGenerationLabel} reference/edit/extend uses loose media only. Use -c/--context for images; omit --ref/--ref-end frame anchors.`,
      {
        code: 'INVALID_ARGUMENT',
        details: { seedanceTaskType: options.seedanceTaskType }
      }
    );
  }
  if (
    (options.seedanceTaskType === 'edit' || options.seedanceTaskType === 'extend') &&
    !options.refVideo && options.refVideos.length === 0
  ) {
    fatalCliError(`${seedanceGenerationLabel} ${options.seedanceTaskType} requires --ref-video.`, {
      code: 'INVALID_ARGUMENT',
      details: { seedanceTaskType: options.seedanceTaskType }
    });
  }
  if (
    options.seedanceTaskType === 'reference' &&
    options.contextImages.length === 0 &&
    !options.refAudio && options.refAudios.length === 0 &&
    !options.refVideo && options.refVideos.length === 0
  ) {
    fatalCliError(`${seedanceGenerationLabel} ${options.seedanceTaskType} requires at least one loose reference.`, {
      code: 'INVALID_ARGUMENT',
      details: { seedanceTaskType: options.seedanceTaskType }
    });
  }
  if (options.seedanceTaskType === 'edit' && !cliSet.duration) {
    fatalCliError(
      `${seedanceGenerationLabel} edit requires --duration set to @Video1's source duration.`,
      {
        code: 'INVALID_ARGUMENT',
        details: { seedanceTaskType: options.seedanceTaskType }
      }
    );
  }
  if (
    (options.seedanceTaskType === 'edit' || options.seedanceTaskType === 'extend') &&
    (cliSet.width || cliSet.height)
  ) {
    const allowedResText = isSeedance26Flash
      ? '720 or 1080'
      : isSeedance26Video
        ? '720, 1080 or 2160'
        : '480, 720, 1080 or 2160';
    fatalCliError(
      `${seedanceGenerationLabel} ${options.seedanceTaskType} inherits @Video1's aspect ratio; use --target-resolution ${allowedResText} instead of --width/--height.`,
      {
        code: 'INVALID_ARGUMENT',
        details: { seedanceTaskType: options.seedanceTaskType }
      }
    );
  }
  if (
    isSeedance25Video &&
    cliSet.targetResolution &&
    ![480, 720, 1080, 2160].includes(options.targetResolution)
  ) {
    fatalCliError('Seedance 2.5 --target-resolution must be 480, 720, 1080 or 2160 (4K).', {
      code: 'INVALID_ARGUMENT',
      details: { targetResolution: options.targetResolution }
    });
  }
  // Wan 2.2 renders at most 1,048,576 pixels per frame (1024x1024), so its
  // short side can never exceed 1024: 1080p, 1440p and 4K cannot fit. Refuse the
  // named resolution instead of rendering it smaller without saying so.
  if (
    isWanVideoModelId(options.model) &&
    (cliSet.targetResolution || targetResolutionFromPrompt) &&
    Number(options.targetResolution) > 1024
  ) {
    fatalCliError(
      `Wan 2.2 cannot render ${options.targetResolution}p. It renders at most 1,048,576 pixels per frame (1024×1024), ` +
      'so its short side is at most 1024 pixels.',
      {
        code: 'INVALID_ARGUMENT',
        details: { model: options.model, targetResolution: options.targetResolution, maxPixels: WAN22_MAX_VIDEO_PIXELS },
        hint: `Use --target-resolution 720 (or 768), -w 1024 -h 1024, or -m ltx25 for ${options.targetResolution}p.`
      }
    );
  }
  if (isWan3Video && cliSet.targetResolution && !WAN3_SUPPORTED_RESOLUTIONS.has(options.targetResolution)) {
    fatalCliError('Wan 3 --target-resolution must be 480, 720, or 1080.', {
      code: 'INVALID_ARGUMENT',
      details: { targetResolution: options.targetResolution }
    });
  }
  if (isHappywanVideo && cliSet.targetResolution && !HAPPYWAN_SUPPORTED_RESOLUTIONS.has(options.targetResolution)) {
    fatalCliError('HappyWan --target-resolution must be 480, 720, or 1080.', {
      code: 'INVALID_ARGUMENT',
      details: { targetResolution: options.targetResolution }
    });
  }
  const seedanceWorkflows = isSeedance25Or26Video
    ? ['t2v', 'ia2v', 'a2v', 'v2v']
    : ['t2v', 'ia2v', 'v2v'];
  if (isSeedanceVideo && !seedanceWorkflows.includes(options.videoWorkflow)) {
    fatalCliError(isSeedance25Or26Video
      ? `${seedanceGenerationLabel} supports only t2v, ia2v, a2v, or v2v workflows.`
      : 'Seedance 2.0 models support only t2v, ia2v, or v2v workflows.', {
      code: 'INVALID_ARGUMENT',
      details: { workflow: options.videoWorkflow, model: options.model }
    });
  }
  if (isHappyHorseVideo && !['t2v', 'i2v', 'r2v'].includes(options.videoWorkflow)) {
    fatalCliError('HappyHorse models support only t2v, i2v, or r2v workflows.', {
      code: 'INVALID_ARGUMENT',
      details: { workflow: options.videoWorkflow, model: options.model }
    });
  }
  if (isWan3Video && !WAN3_SUPPORTED_WORKFLOWS.has(options.videoWorkflow)) {
    fatalCliError('Wan 3 supports t2v, i2v/flf, r2v, a2v, and ia2v workflows. Video inputs are loose r2v references, not source-video edit or extend tasks.', {
      code: 'INVALID_ARGUMENT',
      details: { workflow: options.videoWorkflow, model: options.model }
    });
  }
  if (isHappywanVideo && !HAPPYWAN_SUPPORTED_WORKFLOWS.has(options.videoWorkflow)) {
    fatalCliError('HappyWan supports t2v, i2v/flf, r2v, a2v, ia2v, and v2v (edit/extend) workflows.', {
      code: 'INVALID_ARGUMENT',
      details: { workflow: options.videoWorkflow, model: options.model }
    });
  }
  const isMiniMaxH3AudioGuideVideo = isMiniMaxH3AudioGuideModel(options.model);
  if (isMiniMaxH3AudioGuideVideo) {
    const audioGuideWorkflow = miniMaxH3ModeFromModelId(options.model) === 'a2v' ? 'a2v' : 'ia2v';
    if (options.videoWorkflow !== audioGuideWorkflow) {
      fatalCliError(`Workflow "${options.videoWorkflow}" does not match model "${options.model}".`, {
        code: 'INVALID_ARGUMENT',
        details: { workflow: options.videoWorkflow, model: options.model }
      });
    }
    // The graph always delivers the uploaded audio, trimmed to the video length.
    if (options.apiGenerateAudio === false) {
      fatalCliError('MiniMax H3 FastH3 audio-to-video always keeps the uploaded audio. Omit --no-generate-audio.', {
        code: 'INVALID_ARGUMENT',
        details: { model: options.model }
      });
    }
    if (options.audioDuration !== null) {
      fatalCliError(
        'MiniMax H3 FastH3 audio-to-video has no --audio-duration: the uploaded audio is trimmed to the video length. '
        + 'Set --duration or --frames, and --audio-start to choose where the audio window begins.',
        { code: 'INVALID_ARGUMENT', details: { model: options.model, audioDuration: options.audioDuration } }
      );
    }
  } else if (isMiniMaxH3ControlModel(options.model)) {
    if (options.videoWorkflow !== 'v2v') {
      fatalCliError('MiniMax H3 Video Control requires --workflow v2v.', {
        code: 'INVALID_ARGUMENT',
        details: { workflow: options.videoWorkflow, model: options.model }
      });
    }
    if (options.referenceAudioIdentity) {
      fatalCliError('MiniMax H3 Video Control does not support LTX voice-identity references.', {
        code: 'INVALID_ARGUMENT',
        details: { model: options.model }
      });
    }
    try {
      options.videoControlNetName = validateMiniMaxH3ControlCliOptions(options);
    } catch (error) {
      fatalCliError(error.message, { code: 'INVALID_ARGUMENT', details: { model: options.model } });
    }
  } else if (isMiniMaxH3Video && !['t2v', 'i2v', 'r2v'].includes(options.videoWorkflow)) {
    fatalCliError('MiniMax H3 models support only t2v, i2v/flf2v, or r2v workflows; FastH3 also has ia2v/flfa2v/a2v audio-to-video, and minimax-h3-control supports v2v.', {
      code: 'INVALID_ARGUMENT',
      details: { workflow: options.videoWorkflow, model: options.model }
    });
  }
  if (isHappyHorseVideo && options.videoControlNetName) {
    fatalCliError('HappyHorse video models do not support ControlNet.', {
      code: 'INVALID_ARGUMENT',
      details: { model: options.model, controlNetName: options.videoControlNetName }
    });
  }
  if (isWan3Video && (options.videoControlNetName || options.refMask || options.referenceAudioIdentity)) {
    fatalCliError('Wan 3 does not support ControlNet, masks, or LTX voice-identity references.', {
      code: 'INVALID_ARGUMENT',
      details: { model: options.model }
    });
  }
  if (isHappywanVideo && (options.videoControlNetName || options.refMask || options.refMaskVideo || options.controlVideo || options.referenceAudioIdentity)) {
    fatalCliError('HappyWan does not support ControlNet, masks, or LTX voice-identity references.', {
      code: 'INVALID_ARGUMENT',
      details: { model: options.model }
    });
  }
  if (isMiniMaxH3Video && !isMiniMaxH3ControlModel(options.model) && (options.videoControlNetName || options.refMask || options.refMaskVideo || options.controlVideo || options.referenceAudioIdentity)) {
    fatalCliError('This MiniMax H3 model does not support ControlNet, masks, or LTX voice-identity references. Use -m minimax-h3-control --workflow v2v for H3 Video Control.', {
      code: 'INVALID_ARGUMENT',
      details: { model: options.model }
    });
  }
  if (isMiniMaxH3Video && (cliSet.steps || cliSet.guidance)) {
    fatalCliError('MiniMax H3 uses fixed sampling settings; omit --steps and --guidance.', {
      code: 'INVALID_ARGUMENT',
      details: { model: options.model, steps: options.steps, guidance: options.guidance }
    });
  }
  if (isWan3Video && (cliSet.steps || cliSet.guidance)) {
    fatalCliError('Wan 3 uses vendor-managed sampling settings; omit --steps and --guidance.', {
      code: 'INVALID_ARGUMENT',
      details: { model: options.model, steps: options.steps, guidance: options.guidance }
    });
  }
  if (isHappywanVideo && (cliSet.steps || cliSet.guidance)) {
    fatalCliError('HappyWan uses vendor-managed sampling settings; omit --steps and --guidance.', {
      code: 'INVALID_ARGUMENT',
      details: { model: options.model, steps: options.steps, guidance: options.guidance }
    });
  }
  if (isWan3Video && typeof options.prompt === 'string' && options.prompt.length > 20000) {
    fatalCliError('Wan 3 prompts must be 20,000 characters or fewer.', {
      code: 'INVALID_ARGUMENT',
      details: { promptLength: options.prompt.length, maximum: 20000 }
    });
  }
  if (isHappywanVideo && typeof options.prompt === 'string' && options.prompt.length > HAPPYWAN_MAX_PROMPT_CHARS) {
    fatalCliError(`HappyWan prompts must be ${HAPPYWAN_MAX_PROMPT_CHARS.toLocaleString()} characters or fewer.`, {
      code: 'INVALID_ARGUMENT',
      details: { promptLength: options.prompt.length, maximum: HAPPYWAN_MAX_PROMPT_CHARS }
    });
  }
  const minimumWan3Seed = 0;
  if (cliSet.seed && options.seed === -1) {
    fatalCliError('--seed must be between 0 and 4294967295.', {
      code: 'INVALID_ARGUMENT',
      details: { seed: options.seed }
    });
  }
  if (isWan3Video && cliSet.seed && (!Number.isInteger(options.seed) || options.seed < minimumWan3Seed || options.seed > WAN3_MAX_SEED)) {
    fatalCliError(`Wan 3 --seed must be an integer from ${minimumWan3Seed} through ${WAN3_MAX_SEED}.`, {
      code: 'INVALID_ARGUMENT',
      details: { seed: options.seed }
    });
  }
  if (isHappywanVideo && cliSet.seed && (!Number.isInteger(options.seed) || options.seed < 0 || options.seed > HAPPYWAN_MAX_SEED)) {
    fatalCliError(`HappyWan --seed must be an integer from 0 through ${HAPPYWAN_MAX_SEED}.`, {
      code: 'INVALID_ARGUMENT',
      details: { seed: options.seed }
    });
  }
  if (isHappyHorseVideo && options.apiGenerateAudio !== null) {
    fatalCliError('HappyHorse native audio is always on; omit --generate-audio/--no-generate-audio.', {
      code: 'INVALID_ARGUMENT',
      details: { model: options.model }
    });
  }

  if (isWan3Video) {
    const looseImages = (options.refImage && options.videoWorkflow !== 'i2v' ? 1 : 0)
      + options.contextImages.length;
    const looseVideos = (options.refVideo ? 1 : 0) + options.refVideos.length;
    const looseAudios = (options.refAudio ? 1 : 0) + options.refAudios.length;
    const looseTotal = looseImages + looseVideos + looseAudios;
    const hasFrameInputs = options.videoWorkflow === 'i2v' && Boolean(options.refImage || options.refImageEnd);
    const hasReferenceFile = Boolean(options.wan3ReferenceFileUrl);
    const hasReferenceLink = Boolean(options.wan3ReferenceLinkUrl);

    if (hasReferenceFile && hasReferenceLink) {
      fatalCliError('Wan 3 accepts either --reference-file-url or --reference-link-url, not both.', {
        code: 'INVALID_ARGUMENT'
      });
    }
    if (
      (hasReferenceFile && !isHttpsUrl(options.wan3ReferenceFileUrl)) ||
      (hasReferenceLink && !isHttpsUrl(options.wan3ReferenceLinkUrl))
    ) {
      fatalCliError('Wan 3 document and webpage context must use public HTTPS URLs.', {
        code: 'INVALID_URL'
      });
    }
    if ((hasReferenceFile || hasReferenceLink) && hasFrameInputs) {
      fatalCliError('Wan 3 document/webpage context cannot be combined with first/last-frame anchors.', {
        code: 'INVALID_ARGUMENT'
      });
    }
    if (!isWan3EnhancedVideo && options.refImageEnd && !options.refImage) {
      fatalCliError('Wan 3 last-frame generation requires --ref as the first-frame image.', { code: 'INVALID_ARGUMENT' });
    }
    if (options.videoWorkflow === 't2v' && (hasFrameInputs || looseTotal > 0 || options.refImageEnd)) {
      fatalCliError('Wan 3 t2v does not accept reference media; choose i2v, r2v, a2v, or ia2v.', { code: 'INVALID_ARGUMENT' });
    }
    if (options.videoWorkflow === 'i2v') {
      if (!options.refImage && !(isWan3EnhancedVideo && options.refImageEnd)) {
        fatalCliError('Wan 3 i2v requires --ref as its first-frame image, or Enhanced may use --ref-end alone.', { code: 'INVALID_ARGUMENT' });
      }
      if (options.contextImages.length > 0 || looseVideos > 0 || looseAudios > 0) {
        fatalCliError('Wan 3 first/last-frame anchors cannot be combined with loose image, video, or audio references.', { code: 'INVALID_ARGUMENT' });
      }
    }
    if (options.videoWorkflow === 'r2v') {
      if (options.refImageEnd) {
        fatalCliError('Wan 3 r2v uses loose references and does not accept --ref-end.', { code: 'INVALID_ARGUMENT' });
      }
      if (looseTotal === 0 && !hasReferenceFile && !hasReferenceLink) {
        fatalCliError('Wan 3 r2v requires image/video/audio media, a reference document, or a webpage.', { code: 'INVALID_ARGUMENT' });
      }
    }
    if (options.videoWorkflow === 'ia2v') {
      if (options.refImageEnd) {
        fatalCliError('Wan 3 ia2v maps --ref to a loose image and does not accept --ref-end.', { code: 'INVALID_ARGUMENT' });
      }
      if (looseAudios === 0 || looseImages + looseVideos === 0) {
        fatalCliError('Wan 3 ia2v requires audio plus at least one image or video reference.', { code: 'INVALID_ARGUMENT' });
      }
    }
    if (options.videoWorkflow === 'a2v') {
      if (looseAudios === 0) {
        fatalCliError('Wan 3 a2v requires --ref-audio.', { code: 'INVALID_ARGUMENT' });
      }
      if (looseImages > 0 || looseVideos > 0 || options.refImageEnd) {
        fatalCliError('Wan 3 a2v accepts audio references only; use ia2v or r2v for multimodal input.', { code: 'INVALID_ARGUMENT' });
      }
    }
    enforceWan3ReferenceCaps({ images: looseImages, videos: looseVideos, audios: looseAudios });
  } else if (isPixverseVideo) {
    const refuse = message => fatalCliError('PixVerse V7 ' + message, { code: 'INVALID_ARGUMENT' });
    const mode = options.videoWorkflow;
    const images = options.contextImages.length + Number(Boolean(options.refImage));
    const videos = options.refVideos.length + Number(Boolean(options.refVideo));
    const audios = options.refAudios.length + Number(Boolean(options.refAudio));
    const total = images + videos + audios;
    if (!['t2v', 'i2v', 'r2v', 'a2v'].includes(mode)) refuse('supports t2v, i2v and Fusion (r2v or a2v) only. Video editing and extension are unavailable.');
    if (options.refImageEnd || options.looping) refuse('does not support end frames or first+last frame video.');
    if (cliSet.repeatedRef) refuse('accepts one --ref opening image. Use repeated -c for Fusion images.');
    if (mode === 'i2v' && (!options.refImage || total !== 1)) refuse('i2v requires one --ref opening image and cannot combine it with other references. Use -c for loose images.');
    if (mode === 't2v' && total) refuse('t2v cannot use references. Use r2v for Fusion.');
    if (mode === 'a2v' && (!audios || videos || images)) refuse('a2v requires audio alone. Use r2v for mixed Fusion inputs.');
    if (mode === 'r2v' && !total) refuse('Fusion requires an image, video or audio reference.');
    if (images > 30 || videos > 5 || audios > 5) refuse('Fusion accepts at most 30 images, 5 videos and 5 audio clips (40 total).');
    if (options.videoControlNetName || options.refMask || options.refMaskVideo || options.controlVideo || options.referenceAudioIdentity) {
      refuse('does not support ControlNet, masks or voice identity.');
    }
    if (options.videoStart !== null || options.audioStart !== null || options.audioDuration !== null) {
      refuse('uses complete Fusion clips. Trim the input before attaching it.');
    }
    if (cliSet.steps || cliSet.guidance || cliSet.sampler || cliSet.scheduler) refuse('does not accept --steps, --guidance, --sampler or --scheduler.');
    if (options.apiNegativePrompt || options.apiExpandPrompt) refuse('does not support --negative-prompt or --expand-prompt.');
    if (Array.from(options.prompt || '').length > 20000) refuse('accepts at most 20,000 prompt characters.');
    if (options.fps !== 24) refuse('is fixed at 24 fps.');
    if (options.frames) {
      const seconds = (options.frames - 1) / 24;
      if (cliSet.duration && options.duration !== seconds) refuse('requires --frames to match --duration at 24 fps plus one frame.');
      options.duration = seconds;
    }
    if (!Number.isInteger(options.duration) || options.duration < 3 || options.duration > 60) refuse('requires 3-60 whole seconds at 24 fps (73-1441 frames in steps of 24).');
  } else if (isHappywanVideo) {
    const looseImages = (options.refImage && options.videoWorkflow !== 'i2v' ? 1 : 0)
      + options.contextImages.length;
    const looseVideos = (options.refVideo ? 1 : 0) + options.refVideos.length;
    const looseAudios = (options.refAudio ? 1 : 0) + options.refAudios.length;
    const looseTotal = looseImages + looseVideos + looseAudios;
    const hasFrameInputs = options.videoWorkflow === 'i2v' && Boolean(options.refImage || options.refImageEnd);

    if (!options.referenceTaskType) {
      if (options.videoWorkflow === 'v2v') {
        options.referenceTaskType = 'edit';
      } else if (['r2v', 'a2v', 'ia2v'].includes(options.videoWorkflow) && looseTotal > 0) {
        options.referenceTaskType = 'reference';
      }
    }

    if (options.videoWorkflow === 't2v') {
      if (hasFrameInputs || looseTotal > 0 || options.refImageEnd) {
        fatalCliError('HappyWan t2v does not accept reference media; choose i2v, r2v, a2v, ia2v, or v2v.', { code: 'INVALID_ARGUMENT' });
      }
      if (options.referenceTaskType) {
        fatalCliError('HappyWan --reference-task-type cannot be used with t2v.', { code: 'INVALID_ARGUMENT' });
      }
    }
    if (options.videoWorkflow === 'i2v') {
      if (!options.refImage && !options.refImageEnd) {
        fatalCliError('HappyWan i2v requires --ref (first frame), --ref-end (last frame), or both.', { code: 'INVALID_ARGUMENT' });
      }
      if (options.contextImages.length > 0 || looseVideos > 0 || looseAudios > 0 || options.referenceTaskType) {
        fatalCliError('HappyWan first/last-frame anchors cannot be combined with loose references or --reference-task-type.', { code: 'INVALID_ARGUMENT' });
      }
    }
    if (options.videoWorkflow === 'v2v' || options.referenceTaskType === 'edit' || options.referenceTaskType === 'extend') {
      if (options.refImageEnd) {
        fatalCliError('HappyWan edit/extend uses loose references and does not accept --ref-end.', { code: 'INVALID_ARGUMENT' });
      }
      if (looseVideos === 0) {
        fatalCliError(`HappyWan ${options.referenceTaskType || 'edit'} requires at least one --ref-video source clip.`, { code: 'INVALID_ARGUMENT' });
      }
      if (options.referenceTaskType === 'extend' && (looseImages > 0 || looseAudios > 0)) {
        fatalCliError('HappyWan extend accepts reference videos only; remove reference images and audio, or use --reference-task-type reference.', { code: 'INVALID_ARGUMENT' });
      }
    }
    if (options.videoWorkflow === 'r2v') {
      if (options.refImageEnd) {
        fatalCliError('HappyWan r2v uses loose references and does not accept --ref-end.', { code: 'INVALID_ARGUMENT' });
      }
      if (looseTotal === 0) {
        fatalCliError('HappyWan r2v requires at least one image, video, or audio reference.', { code: 'INVALID_ARGUMENT' });
      }
    }
    if (options.videoWorkflow === 'ia2v') {
      if (options.refImageEnd) {
        fatalCliError('HappyWan ia2v maps --ref to a loose image and does not accept --ref-end.', { code: 'INVALID_ARGUMENT' });
      }
      if (looseAudios === 0 || looseImages + looseVideos === 0) {
        fatalCliError('HappyWan ia2v requires audio plus at least one image or video reference.', { code: 'INVALID_ARGUMENT' });
      }
    }
    if (options.videoWorkflow === 'a2v') {
      if (looseAudios === 0) {
        fatalCliError('HappyWan a2v requires --ref-audio.', { code: 'INVALID_ARGUMENT' });
      }
      if (looseImages > 0 || looseVideos > 0 || options.refImageEnd) {
        fatalCliError('HappyWan a2v accepts audio references only; use ia2v or r2v for multimodal input.', { code: 'INVALID_ARGUMENT' });
      }
    }
    enforceHappywanReferenceCaps({ images: looseImages, videos: looseVideos, audios: looseAudios });
  } else if (options.videoWorkflow === 't2v') {
    if (!isSeedanceVideo && (
      options.refImage || options.refImageEnd || options.refAudio || options.refVideo
      || options.contextImages.length > 0 || options.refAudios.length > 0 || options.refVideos.length > 0
    )) {
      fatalCliError('t2v does not accept reference image/audio/video.', {
        code: 'INVALID_ARGUMENT'
      });
    }
  } else if (options.videoWorkflow === 'i2v') {
    if (isHappyHorseVideo) {
      if (!options.refImage) {
        fatalCliError('HappyHorse i2v requires --ref (a single first-frame image).', { code: 'INVALID_ARGUMENT' });
      }
      if (options.refImageEnd) {
        fatalCliError('HappyHorse i2v accepts only a single first-frame image (--ref); it has no end-frame input.', { code: 'INVALID_ARGUMENT' });
      }
      if (options.refAudio || options.refVideo) {
        fatalCliError('HappyHorse i2v does not accept reference audio/video.', { code: 'INVALID_ARGUMENT' });
      }
    } else if (isMiniMaxH3Video) {
      const h3Mode = miniMaxH3ModeFromModelId(options.model);
      if (h3Mode === 'flf2v') {
        if (!options.refImage || !options.refImageEnd) {
          fatalCliError('MiniMax H3 flf2v requires both --ref and --ref-end.', { code: 'INVALID_ARGUMENT' });
        }
      } else {
        if (!options.refImage && !options.refImageEnd) {
          fatalCliError('MiniMax H3 i2v requires exactly one endpoint: --ref for I2VA or --ref-end for L2VA.', { code: 'INVALID_ARGUMENT' });
        }
        if (options.refImage && options.refImageEnd) {
          fatalCliError('MiniMax H3 i2v accepts one endpoint; use -m minimax-h3-flf2v for --ref plus --ref-end.', { code: 'INVALID_ARGUMENT' });
        }
      }
      if (options.contextImages.length > 0 || options.refAudio || options.refVideo || options.refAudios.length > 0 || options.refVideos.length > 0) {
        fatalCliError('MiniMax H3 i2v/flf2v accepts only --ref and optional --ref-end image anchors; use minimax-h3-fasth3-r2v-turbo for loose image/video/audio references.', { code: 'INVALID_ARGUMENT' });
      }
    } else {
      if (!options.refImage && !options.refImageEnd) {
        fatalCliError('i2v requires --ref and/or --ref-end.', { code: 'INVALID_ARGUMENT' });
      }
      if (options.refAudio || options.refVideo) {
        fatalCliError('i2v does not accept reference audio/video.', { code: 'INVALID_ARGUMENT' });
      }
    }
  } else if (options.videoWorkflow === 'r2v') {
    if (isMiniMaxH3R2v) {
      const imageCount = (options.refImage ? 1 : 0) + options.contextImages.length;
      const videoCount = (options.refVideo ? 1 : 0) + options.refVideos.length;
      if (imageCount === 0 && videoCount === 0) {
        fatalCliError('MiniMax H3 r2v needs at least one visual reference via --ref, -c/--context, or --ref-video; audio-only input is invalid.', { code: 'INVALID_ARGUMENT' });
      }
      if (options.refImageEnd) {
        fatalCliError('MiniMax H3 r2v has no end-frame anchor; use -c/--context for another loose image or minimax-h3-flf2v for first/last frames.', { code: 'INVALID_ARGUMENT' });
      }
      const localVideoReferences = [options.refVideo, ...options.refVideos]
        .filter((reference) => reference && !isHttpUrl(reference) && existsSync(reference));
      for (const reference of localVideoReferences) {
        let frameRate;
        try {
          frameRate = await probeLocalVideoFrameRate(reference);
        } catch (error) {
          fatalCliError(error.message, { code: error.code, details: error.details });
        }
        if (!frameRate) {
          fatalCliError(
            `MiniMax H3 r2v could not verify the reference-video frame rate for "${reference}". ` +
            'Install ffprobe or provide a readable 24fps file before generation.',
            { code: 'INVALID_ARGUMENT', details: { reference, fps: null } },
          );
        }
        if (Math.abs(frameRate - 24) > 0.001) {
          fatalCliError(
            `MiniMax H3 r2v reference video must be exactly 24fps; "${reference}" is ${frameRate.toFixed(3)}fps. ` +
            'Normalize it to 24fps without changing duration before generation, or choreography and soundtrack timing will drift.',
            { code: 'INVALID_ARGUMENT', details: { reference, fps: frameRate } },
          );
        }
      }
    } else {
      // HappyHorse reference-to-video: 1-9 loose image references via -c/--context.
      if (!Array.isArray(options.contextImages) || options.contextImages.length === 0) {
        fatalCliError('HappyHorse r2v requires 1-9 reference images via -c/--context.', { code: 'INVALID_ARGUMENT' });
      }
      if (options.refImage || options.refImageEnd) {
        fatalCliError('HappyHorse r2v takes reference images via -c/--context, not --ref/--ref-end.', { code: 'INVALID_ARGUMENT' });
      }
      if (options.refAudio || options.refVideo || options.refAudios.length > 0 || options.refVideos.length > 0) {
        fatalCliError('HappyHorse r2v does not accept reference audio/video.', { code: 'INVALID_ARGUMENT' });
      }
    }
  } else if (options.videoWorkflow === 's2v') {
    if (!options.refImage || !options.refAudio) {
      fatalCliError('s2v requires both --ref and --ref-audio.', { code: 'INVALID_ARGUMENT' });
    }
    if (options.refVideo) {
      fatalCliError('s2v does not accept reference video.', { code: 'INVALID_ARGUMENT' });
    }
  } else if (isMiniMaxH3AudioGuideVideo) {
    // Each FastH3 audio mode renders from exactly its own uploads.
    const h3AudioMode = miniMaxH3ModeFromModelId(options.model);
    const required = h3AudioMode === 'flfa2v'
      ? { flags: '--ref, --ref-end and --ref-audio', ok: options.refImage && options.refImageEnd && options.refAudio }
      : h3AudioMode === 'ia2v'
        ? { flags: '--ref and --ref-audio', ok: options.refImage && options.refAudio }
        : { flags: '--ref-audio', ok: options.refAudio };
    if (!required.ok) {
      fatalCliError(`MiniMax H3 FastH3 ${h3AudioMode} requires ${required.flags}.`, {
        code: 'INVALID_ARGUMENT',
        details: { model: options.model }
      });
    }
    const extras = [
      h3AudioMode === 'a2v' && options.refImage ? '--ref' : null,
      h3AudioMode !== 'flfa2v' && options.refImageEnd ? '--ref-end' : null,
      options.contextImages.length > 0 ? '-c/--context' : null,
      options.refVideo || options.refVideos.length > 0 ? '--ref-video' : null,
      options.refAudios.length > 0 ? 'a second --ref-audio' : null
    ].filter(Boolean);
    if (extras.length > 0) {
      const substitute = h3AudioMode !== 'flfa2v' && options.refImageEnd && options.refImage
        ? ` For a first and a last frame, use -m ${miniMaxH3AudioGuideSelectorFor(options.model, true, true)}.`
        : '';
      fatalCliError(
        `MiniMax H3 FastH3 ${h3AudioMode} takes only ${required.flags}; remove ${extras.join(', ')}.${substitute}`,
        { code: 'INVALID_ARGUMENT', details: { model: options.model, unsupported: extras } }
      );
    }
  } else if (options.videoWorkflow === 'ia2v') {
    if (isSeedanceVideo) {
      if (!options.refAudio || (!options.refImage && !options.refVideo)) {
        fatalCliError('Seedance ia2v requires --ref-audio plus --ref or --ref-video.', { code: 'INVALID_ARGUMENT' });
      }
      if (options.refImageEnd) {
        fatalCliError('Seedance ia2v treats --ref as a loose @Image reference and does not accept --ref-end. Use dedicated frame mode without audio for a native last-frame anchor.', { code: 'INVALID_ARGUMENT' });
      }
    } else if (!options.refImage || !options.refAudio) {
      fatalCliError('ia2v requires both --ref and --ref-audio.', { code: 'INVALID_ARGUMENT' });
    }
    if (!isSeedanceVideo && (options.refImageEnd || options.refVideo)) {
      fatalCliError('ia2v does not accept --ref-end or --ref-video.', { code: 'INVALID_ARGUMENT' });
    }
  } else if (options.videoWorkflow === 'a2v') {
    if (!options.refAudio) {
      fatalCliError('a2v requires --ref-audio.', { code: 'INVALID_ARGUMENT' });
    }
    if (options.refImage || options.refImageEnd || options.refVideo) {
      fatalCliError('a2v does not accept reference image/video.', { code: 'INVALID_ARGUMENT' });
    }
  } else if (options.videoWorkflow === 'v2v') {
    if (!options.refVideo && !(isMiniMaxH3ControlModel(options.model) && options.controlVideo)) {
      fatalCliError('v2v requires --ref-video.', { code: 'INVALID_ARGUMENT' });
    }
    if (!options.videoControlNetName && !isSeedanceModel(options.model) && !isMiniMaxH3ControlModel(options.model)) {
      fatalCliError(`v2v requires --controlnet-name/--control-type (${VIDEO_CONTROLNET_NAMES.join('|')}).`, { code: 'INVALID_ARGUMENT' });
    }
    if (
      options.videoControlNetName === 'pose'
      && isLtx25ModelId(options.model)
      && !options.refImage
    ) {
      fatalCliError('LTX 2.5 pose control requires both --ref-video and --ref (a still image that defines the subject appearance).', {
        code: 'INVALID_ARGUMENT',
        details: { model: options.model, controlType: 'pose', requiredFlag: '--ref' }
      });
    }
    if (!isSeedanceVideo && options.refAudio) {
      fatalCliError('v2v does not accept reference audio.', { code: 'INVALID_ARGUMENT' });
    }
  } else if (options.videoWorkflow === 'animate-move' || options.videoWorkflow === 'animate-replace') {
    if (!options.refImage || !options.refVideo) {
      fatalCliError('animate workflows require both --ref and --ref-video.', { code: 'INVALID_ARGUMENT' });
    }
    if (options.refAudio) {
      fatalCliError('animate workflows do not accept reference audio.', { code: 'INVALID_ARGUMENT' });
    }
  }

  if ((options.audioStart !== null || options.audioDuration !== null) && !options.refAudio) {
    fatalCliError('--audio-start/--audio-duration require --ref-audio.', { code: 'INVALID_ARGUMENT' });
  }
  if (options.videoStart !== null && !options.refVideo) {
    fatalCliError('--video-start requires --ref-video.', { code: 'INVALID_ARGUMENT' });
  }
  if (isSeedanceVideo && !isSeedance25Or26Video && options.refAudio && !options.refImage && !options.refImageEnd && !options.refVideo
      && (!Array.isArray(options.contextImages) || options.contextImages.length === 0)) {
    fatalCliError('Seedance 2.0 audio references require --ref, --ref-video, or -c/--context image refs.', { code: 'INVALID_ARGUMENT' });
  }

  const seedanceFrameAnchors = isSeedanceVideo ? SEEDANCE_GUIDE_FRAME_MODES[options.seedanceFrameMode] : undefined;
  if (
    seedanceFrameAnchors
    && (Boolean(options.refImage) !== seedanceFrameAnchors.first || Boolean(options.refImageEnd) !== seedanceFrameAnchors.last)
  ) {
    fatalCliError(
      `Seedance --workflow ${options.seedanceFrameMode} is ${seedanceFrameAnchors.title}: pass ${seedanceFrameAnchors.flags}.`,
      {
        code: 'INVALID_ARGUMENT',
        details: {
          workflow: options.seedanceFrameMode,
          model: options.model,
          ref: Boolean(options.refImage),
          refEnd: Boolean(options.refImageEnd),
        },
        hint: 'Use --workflow i2v for --ref alone, l2v for --ref-end alone, or flf for both; or omit --workflow and Seedance anchors whichever frames you pass.'
      }
    );
  }

  // Seedance provider roles form two mutually exclusive request shapes:
  //   - DEDICATED FRAME MODE: --ref (first frame) and/or --ref-end (last frame)
  //     outside the typed ia2v workflow. The platform pins them as
  //     parameter-mode firstFrame/lastFrame.
  //   - LOOSE REFERENCE MODE: -c/--context (repeatable image refs), --ref-audio extras,
  //     --ref-video extras. Seedance 2.0 permits 9 images / 3 videos / 3 audios /
  //     12 total; Seedance 2.5 permits 30 / 10 / 10 / 50 and audio-only input.
  //     Anchor frame intent in the prompt with @Image1 / @Video1 / @Audio1 etc.
  // In typed ia2v, --ref is intentionally a loose reference_image beside the
  // audio, not a first_frame role. Every other frame-plus-loose combination is
  // rejected by sogni-socket, so catch it before uploading or charging.
  const seedanceFrameInputs = options.videoWorkflow === 'ia2v'
    ? [options.refImageEnd].filter(Boolean)
    : [options.refImage, options.refImageEnd].filter(Boolean);
  const seedanceLooseInputs = [
    ...(Array.isArray(options.contextImages) ? options.contextImages : []),
    options.refAudio,
    ...(Array.isArray(options.refAudios) ? options.refAudios : []),
    options.refVideo,
    ...(Array.isArray(options.refVideos) ? options.refVideos : []),
  ].filter(Boolean);
  if (isSeedanceVideo && seedanceFrameInputs.length > 0 && seedanceLooseInputs.length > 0) {
    fatalCliError(
      'Seedance reference modes are mutually exclusive: native --ref/--ref-end frame anchors cannot be combined with loose image, video, or audio references. '
      + 'Pick one: use --ref/--ref-end alone for first-class frame anchoring, or use -c/--context with optional --ref-video/--ref-audio and @ImageN/@VideoN/@AudioN prompt language. '
      + 'For image-plus-audio generation, select --workflow ia2v; there --ref is mapped to a loose @Image reference instead of first_frame. '
      + 'To open on a picture while using references, pass it with -c and state it in the prompt as the first frame ("@ImageN is the first frame of this video").',
      { code: 'INVALID_ARGUMENT', details: {
          dedicatedFrames: seedanceFrameInputs,
          looseReferences: seedanceLooseInputs,
        } },
    );
  }
  // Non-Seedance video models do not understand multi-ref audio/video extras —
  // they only support a single primary --ref-audio / --ref-video each.
  if (!isSeedanceVideo && !isMiniMaxH3R2v && !isWan3Video && !isHappywanVideo && !isPixverseVideo) {
    if (Array.isArray(options.refAudios) && options.refAudios.length > 0) {
      fatalCliError('Multiple --ref-audio entries are supported only for Seedance loose references and MiniMax H3 r2v.', {
        code: 'INVALID_ARGUMENT',
        details: { model: options.model, extras: options.refAudios },
      });
    }
    if (Array.isArray(options.refVideos) && options.refVideos.length > 0) {
      fatalCliError('Multiple --ref-video entries are supported only for Seedance loose references and MiniMax H3 r2v.', {
        code: 'INVALID_ARGUMENT',
        details: { model: options.model, extras: options.refVideos },
      });
    }
  }

  if (options.referenceAudioIdentity && !['t2v', 'i2v'].includes(options.videoWorkflow)) {
    fatalCliError('--reference-audio-identity/--voice-persona is only supported for LTX native-audio t2v/i2v workflows.', {
      code: 'INVALID_ARGUMENT'
    });
  }
  if (options.referenceAudioIdentity && !isLtx23ModelId(options.model)) {
    fatalCliError('--reference-audio-identity/--voice-persona requires an LTX-2.3 video model.', {
      code: 'INVALID_ARGUMENT',
      details: { model: options.model, unsupportedOnLtx25: isLtx25ModelId(options.model) },
      hint: `Use -m ${LTX23_WORKFLOW_MODELS[options.videoWorkflow] || LTX23_WORKFLOW_MODELS.t2v}`
    });
  }

  // Validate controlnet-name values
  if (options.videoControlNetName) {
    if (!VIDEO_CONTROLNET_NAME_SET.has(options.videoControlNetName)) {
      fatalCliError(`Unknown --controlnet-name "${options.videoControlNetName}". Use: ${VIDEO_CONTROLNET_NAMES.join('|')}`, {
        code: 'INVALID_ARGUMENT',
        details: { flag: '--controlnet-name', value: options.videoControlNetName, allowed: VIDEO_CONTROLNET_NAMES }
      });
    }
    if ((options.videoControlNetName === 'hed' || options.videoControlNetName === 'mlsd') && !isMiniMaxH3ControlModel(options.model)) {
      fatalCliError(`${options.videoControlNetName} control requires MiniMax H3 Video Control (-m minimax-h3-control --workflow v2v).`, {
        code: 'INVALID_ARGUMENT',
        details: { controlNetName: options.videoControlNetName, model: options.model }
      });
    }
    if (options.videoControlNetName === 'outpaint' && !isLtxV2VModelId(options.model)) {
      fatalCliError(`${options.videoControlNetName} control requires an LTX v2v model.`, {
        code: 'INVALID_ARGUMENT',
        details: { controlNetName: options.videoControlNetName, model: options.model },
        hint: 'Use --workflow v2v -m ltx25-v2v --control-type ' + options.videoControlNetName
      });
    }
    if (options.videoControlNetName === 'inpaint' && !isLtxV2VModelId(options.model) && !isMiniMaxH3ControlModel(options.model)) {
      fatalCliError('inpaint control requires an LTX v2v model or MiniMax H3 Video Control (-m minimax-h3-control).', {
        code: 'INVALID_ARGUMENT',
        details: { controlNetName: options.videoControlNetName, model: options.model },
        hint: 'Use --workflow v2v -m ltx25-v2v --control-type inpaint or -m minimax-h3-control --control-type inpaint'
      });
    }
    if (options.videoControlNetName === 'inpaint' && !options.refMask && !(isMiniMaxH3ControlModel(options.model) && options.refMaskVideo)) {
      fatalCliError(
        isLtxV2VModelId(options.model)
          ? 'LTX v2v inpaint requires --mask <image> (white pixels = region to regenerate).'
          : 'MiniMax H3 inpaint requires --mask <image> or --mask-video <video>.',
        { code: 'INVALID_ARGUMENT' }
      );
    }
    if (options.videoControlNetName === 'outpaint' && !options.outpaintPosition) {
      options.outpaintPosition = 'center';
    }
  }

  if (options.refMask && options.videoControlNetName !== 'inpaint' && !isMiniMaxH3ControlModel(options.model)) {
    fatalCliError('--mask is only supported with --control-type inpaint (or MiniMax H3 Video Control).', {
      code: 'INVALID_ARGUMENT'
    });
  }

  if (options.outpaintPosition) {
    const normalizedOutpaintPosition = normalizeOutpaintPositionValue(options.outpaintPosition);
    if (!normalizedOutpaintPosition) {
      fatalCliError(`Invalid --outpaint-position "${options.outpaintPosition}". Use: ${OUTPAINT_POSITIONS.join('|')}`, {
        code: 'INVALID_ARGUMENT',
        details: { flag: '--outpaint-position', value: options.outpaintPosition, allowed: OUTPAINT_POSITIONS }
      });
    }
    if (options.videoControlNetName !== 'outpaint') {
      fatalCliError('--outpaint-position is only supported with --control-type outpaint.', {
        code: 'INVALID_ARGUMENT'
      });
    }
    options.outpaintPosition = normalizedOutpaintPosition;
  }

  if (options.outpaintAspectRatio) {
    if (!parseOutpaintAspectRatio(options.outpaintAspectRatio)) {
      fatalCliError(`Invalid --outpaint-aspect-ratio "${options.outpaintAspectRatio}". Use a ratio like 16:9 or 9:16.`, {
        code: 'INVALID_ARGUMENT',
        details: { flag: '--outpaint-aspect-ratio', value: options.outpaintAspectRatio }
      });
    }
    if (options.videoControlNetName !== 'outpaint') {
      fatalCliError('--outpaint-aspect-ratio is only supported with --control-type outpaint.', {
        code: 'INVALID_ARGUMENT'
      });
    }
  }

  // Validate SAM2 coordinates (only for animate-replace)
  if (options.sam2Coordinates && options.videoWorkflow !== 'animate-replace') {
    fatalCliError('--sam2-coordinates is only supported with animate-replace workflow.', { code: 'INVALID_ARGUMENT' });
  }

  // Validate looping flag
  if (options.looping) {
    if (!options.video) {
      fatalCliError('--looping requires --video.', { code: 'INVALID_ARGUMENT' });
    }
    if (options.videoWorkflow !== 'i2v') {
      fatalCliError('--looping is only supported with i2v workflow.', { code: 'INVALID_ARGUMENT' });
    }
    if (!options.refImage) {
      fatalCliError('--looping requires --ref (reference image).', { code: 'INVALID_ARGUMENT' });
    }
    if (options.refImageEnd) {
      fatalCliError('--looping cannot be used with --ref-end (end frame is auto-generated).', { code: 'INVALID_ARGUMENT' });
    }
  }
}

applyVideoPromptGuardrails();

if (options.video && isWan3ModelLocal(options.model) && options.fps !== 30) {
  if (cliSet.fps) {
    fatalCliError('Wan 3 output is fixed at 30 fps; omit --fps or pass --fps 30.', {
      code: 'INVALID_ARGUMENT',
      details: { fps: options.fps }
    });
  }
  const originalFps = options.fps;
  options.fps = 30;
  if (!options.quiet) {
    console.error(`Adjusted Wan 3 fps from ${originalFps} to 30 (Wan 3 uses fixed 30fps video generation).`);
  }
} else if (options.video && isHappywanModelLocal(options.model) && options.fps !== 24) {
  if (cliSet.fps) {
    fatalCliError('HappyWan output is fixed at 24 fps; omit --fps or pass --fps 24.', {
      code: 'INVALID_ARGUMENT',
      details: { fps: options.fps }
    });
  }
  const originalFps = options.fps;
  options.fps = 24;
  if (!options.quiet) {
    console.error(`Adjusted HappyWan fps from ${originalFps} to 24 (HappyWan uses fixed 24fps video generation).`);
  }
} else if (options.video && (isSeedanceModel(options.model) || isHappyHorseModel(options.model)) && options.fps !== 24) {
  const originalFps = options.fps;
  const vendorLabel = isHappyHorseModel(options.model) ? 'HappyHorse' : 'Seedance';
  options.fps = 24;
  if (!options.quiet) {
    console.error(`Adjusted ${vendorLabel} fps from ${originalFps} to 24 (${vendorLabel} uses fixed 24fps video generation).`);
  }
}

if (options.video && isWan3ModelLocal(options.model) && options.wan3SmartDuration) {
  // Reserve the maximum output for preflight pricing; transport sends
  // smartDuration instead of a fixed duration.
  options.duration = 30;
}

if (options.video && !options.frames) {
  const durationLimits = videoDurationLimitsLikeWrapper(options.model);
  const requestedDuration = options.duration;
  if (
    isWan3ModelLocal(options.model) &&
    (!Number.isInteger(options.duration) || options.duration < 2 || options.duration > 30)
  ) {
    fatalCliError('Wan 3 duration must be a whole number from 2 through 30 seconds.', {
      code: 'INVALID_ARGUMENT',
      details: { duration: options.duration }
    });
  }
  if (
    isHappywanModelLocal(options.model) &&
    (!Number.isInteger(options.duration) || options.duration < 2 || options.duration > 45)
  ) {
    fatalCliError('HappyWan duration must be a whole number from 2 through 45 seconds.', {
      code: 'INVALID_ARGUMENT',
      details: { duration: options.duration }
    });
  }
  let clampedDuration = Math.max(durationLimits.min, Math.min(durationLimits.max, options.duration));
  if (isWan3ModelLocal(options.model) || isHappywanModelLocal(options.model)) {
    clampedDuration = Math.round(clampedDuration);
  }
  if (clampedDuration !== options.duration) {
    // H3 reports its own adjustment below, after the frame grid decides the
    // duration actually delivered; announcing the clamp here would name a
    // duration H3 cannot render.
    if (!options.quiet && !isMiniMaxH3Model(options.model)) {
      console.error(
        `Adjusted video duration from ${options.duration}s to ${clampedDuration}s ` +
        `(supported range for ${options.model}: ${durationLimits.min}-${durationLimits.max}s).`
      );
    }
    options.duration = clampedDuration;
  }
  if (isMiniMaxH3Model(options.model)) {
    options.frames = miniMaxH3FramesForDuration(options.duration);
    options.fps = MINIMAX_H3_FRAME_GRID.fps;
    const deliveredDuration = options.frames / MINIMAX_H3_FRAME_GRID.fps;
    if (!options.quiet && Math.abs(deliveredDuration - requestedDuration) > 1e-6) {
      console.error(
        `Adjusted video duration from ${formatDurationSeconds(requestedDuration)}s to ` +
        `${formatDurationSeconds(deliveredDuration)}s (${options.frames} frames). ` +
        `MiniMax H3 renders ${MINIMAX_H3_FRAME_GRID.min} + n×${MINIMAX_H3_FRAME_GRID.step} frames at ` +
        `${MINIMAX_H3_FRAME_GRID.fps}fps, so ${options.model} delivers ` +
        `${formatDurationSeconds(durationLimits.min)}-${formatDurationSeconds(durationLimits.max)}s.`
      );
    }
  }
} else if (options.video && isWan3ModelLocal(options.model)) {
  const maximumFrames = 901;
  if (
    !Number.isInteger(options.frames)
    || options.frames < 61
    || options.frames > maximumFrames
    || (options.frames - 1) % 30 !== 0
  ) {
    fatalCliError(`Wan 3 frames must be 61 + n×30 through ${maximumFrames} at fixed 30fps.`, {
      code: 'INVALID_ARGUMENT',
      details: { frames: options.frames, minimum: 61, maximum: maximumFrames, step: 30 }
    });
  }
  options.fps = 30;
} else if (options.video && isHappywanModelLocal(options.model)) {
  const maximumFrames = 1081;
  if (
    !Number.isInteger(options.frames)
    || options.frames < 49
    || options.frames > maximumFrames
    || (options.frames - 1) % 24 !== 0
  ) {
    fatalCliError(`HappyWan frames must be 49 + n×24 through ${maximumFrames} at fixed 24fps.`, {
      code: 'INVALID_ARGUMENT',
      details: { frames: options.frames, minimum: 49, maximum: maximumFrames, step: 24 }
    });
  }
  options.fps = 24;
} else if (options.video && isMiniMaxH3Model(options.model)) {
  const { min: minFrames, max: maxFrames, step: frameStep, fps: h3Fps } = MINIMAX_H3_FRAME_GRID;
  if (options.frames < minFrames || options.frames > maxFrames || (options.frames - minFrames) % frameStep !== 0) {
    fatalCliError(`MiniMax H3 frames must be ${minFrames} + n×${frameStep}, from ${minFrames} through ${maxFrames}.`, {
      code: 'INVALID_ARGUMENT',
      details: { frames: options.frames, minimum: minFrames, maximum: maxFrames, step: frameStep }
    });
  }
  options.fps = h3Fps;
}

// --forecast-cache speeds up the full-step MiniMax H3 models only. Checked once the
// model is final, so a request that cannot use it stops before anything is uploaded.
function validateForecastCacheOption() {
  if (!options.forecastCache) return;
  const fail = (message, hint) => fatalCliError(message, {
    code: 'INVALID_ARGUMENT',
    details: { flag: '--forecast-cache', model: options.model ?? null },
    hint
  });
  if (options.apiChat || options.apiWorkflowAction) {
    fail('--forecast-cache applies to direct renders only.',
      'For hosted tools, ask for it in the message, or set forecastCache in the step arguments of --workflow-input.');
  }
  if (!options.video || !FORECAST_CACHE_MODEL_IDS.has(options.model)) {
    fail('--forecast-cache works with MiniMax H3 Standard and MiniMax H3 Control videos only.',
      'Use --video with -m minimax-h3-t2v, minimax-h3-i2v or minimax-h3-r2v. Turbo, FastH3, Balanced, Singularity V3 and Prism already run in few steps.');
  }
}

// MiniMax H3 intermediate keyframes (--keyframe <image>@<seconds>), checked once
// the model and the frame count are final so every error names the clip it was
// checked against. Direct renders pin each time to a frame of the job's 24fps
// grid; hosted chat uploads the images for the agent to pin, and the hosted
// tool checks the times against the length it picks. Nothing is clamped or dropped.
function validateMiniMaxH3KeyframeOptions() {
  const keyframes = options.keyframes;
  if (keyframes.length === 0) return;
  const fail = (message, details = {}, hint = undefined) => fatalCliError(message, {
    code: 'INVALID_ARGUMENT',
    details: { flag: '--keyframe', ...details },
    ...(hint ? { hint } : {})
  });
  if (options.apiWorkflowAction) {
    fail(
      '--keyframe does not apply to --api-workflow. Put keyframes: [{ "imageIndex": -1, "atSeconds": 3.5 }] in the '
      + 'animate_photo, sound_to_video or generate_video step arguments of --workflow-input, and attach the images with -c/--context.',
      { apiWorkflow: true }
    );
  }
  if (!options.apiChat && !options.video) {
    fail('--keyframe requires --video with a MiniMax H3 model (or --api-chat / --durable-chat).');
  }
  const conflict = [
    ['--looping', options.looping],
    ['--angles-360-video', options.angles360Video],
    ['--source-reel', options.sourceReelDir],
    ['--multi-angle', options.multiAngle]
  ].find(([, enabled]) => enabled);
  if (conflict) {
    fail(`--keyframe cannot be combined with ${conflict[0]}, which renders more than one clip.`, { conflictsWith: conflict[0] });
  }
  if (keyframes.length > MINIMAX_H3_MAX_KEYFRAMES) {
    fail(
      `MiniMax H3 pins at most ${MINIMAX_H3_MAX_KEYFRAMES} keyframes (got ${keyframes.length}).`,
      { count: keyframes.length, maximum: MINIMAX_H3_MAX_KEYFRAMES }
    );
  }
  for (const keyframe of keyframes) {
    if (!isHttpUrl(keyframe.image) && !existsSync(keyframe.image)) {
      fatalCliError(`Keyframe image not found: ${keyframe.image}`, {
        code: 'MISSING_FILE',
        details: { flag: '--keyframe', path: keyframe.image, seconds: keyframe.seconds },
        hint: 'Check the path, or pass an http(s) URL.'
      });
    }
  }

  // Direct renders know the model and the frame count the job renders (a Sound
  // to Video window is always the clip length). Hosted chat does not: the agent
  // picks both, so only what holds for every H3 clip is checked here.
  let frames;
  let edgeHint;
  if (!options.apiChat) {
    if (!isMinimaxH3KeyframeModelId(options.model)) {
      const textToVideo = isMiniMaxH3Model(options.model);
      fail(
        textToVideo
          ? `${options.model} is MiniMax H3 text-to-video, which cannot pin keyframes. Add --ref (or --ref-end) for image-to-video, or pick a Sound to Video or Reference to Video model.`
          : `--keyframe is MiniMax H3 only; ${options.model} does not take keyframes.`,
        { model: options.model },
        MINIMAX_H3_KEYFRAME_MODELS_HINT
      );
    }
    frames = options.frames;
    edgeHint = {
      i2v: 'the first and last frames come from --ref and --ref-end',
      flf2v: 'the first and last frames come from --ref and --ref-end',
      flfa2v: 'the first and last frames come from --ref and --ref-end',
      ia2v: 'the first frame comes from --ref, and the last frame cannot be pinned',
      a2v: 'audio-only clips cannot pin their first or last frame',
      r2v: 'reference-to-video cannot pin its first or last frame'
    }[miniMaxH3ModeFromModelId(options.model)];
  }

  // The shared check names entries by position; the CLI names them by the
  // order the --keyframe flags were given.
  const check = checkMinimaxH3Keyframes(
    keyframes.map(({ seconds }, index) => ({ imageIndex: index, atSeconds: seconds })),
    {
      ...(frames ? {
        frames,
        framesSource: cliSet.frames ? `--frames ${frames}` : `--duration ${options.duration} renders ${frames} frames`,
        suggestDuration: true
      } : {}),
      ...(edgeHint ? { edgeHint } : {})
    }
  );
  if (!check.ok) {
    const message = check.errors
      .map((error) => error
        .replace(/keyframes\[(\d+)\]/g, (_match, index) => `keyframe ${Number(index) + 1} (${keyframes[Number(index)].image})`)
        .replace('or set duration to', 'or set --duration to'))
      .map((error) => `${error.charAt(0).toUpperCase()}${error.slice(1)}`)
      .join(' ');
    fail(message, {
      keyframes: keyframes.map(({ image, seconds }) => ({ image, seconds })),
      ...(frames ? { frames } : {})
    });
  }
  // Time order is the order the keyframes are uploaded, pinned and described in.
  options.keyframes = check.keyframes.map(({ imageIndex, frameIndex }) => ({ ...keyframes[imageIndex], frameIndex }));
}

validateMiniMaxH3KeyframeOptions();
validateForecastCacheOption();

// Video dimensions:
// - Sogni video pipelines have model-specific min/max dimensions and divisors.
// - When using i2v (or any ref-based workflow), the Sogni client wrapper will *resize the reference image*
//   with sharp `fit: inside` and then override the project width/height with the resized reference dims.
//   That means a "valid" requested size can still fail if the resized ref lands off the model divisor.
if (options.video && options.model !== 'pixverse-v7') {
  const baseVideoDimensionRules = videoDimensionRulesFromDefaults(getModelDefaults(options.model, openclawConfig), options.model);
  // A reference image routes through the wrapper's resize, and the wrapper then adopts the
  // resized reference's dimensions as the project's. Honour the wrapper's ceiling up front so
  // the CLI picks a divisor-valid size instead of letting the wrapper clamp blindly (on modern
  // clients that ceiling is model-aware — e.g. 3840 for LTX-2.x — on legacy clients it is a
  // blanket 1536).
  const hasVideoReference = Boolean(options.refImage || options.refImageEnd);
  const referenceVideoDimensionRules = hasVideoReference
    ? {
      ...baseVideoDimensionRules,
      maxDimension: Math.min(baseVideoDimensionRules.maxDimension, wrapperRefVideoDimensionCeiling(options.model))
    }
    : baseVideoDimensionRules;
  // FastH3 Two-Stage follows a local reference's aspect at the requested
  // delivered class, and caps the reference pre-resize to that canvas.
  let twoStageReferenceCanvas = null;
  if (options._miniMaxH3TwoStageAutoCanvas && videoWorkflowHasFrameAnchors() && hasVideoReference) {
    const twoStageRefPath = options.refImage || options.refImageEnd;
    if (!isHttpUrl(twoStageRefPath) && existsSync(twoStageRefPath)) {
      const twoStageRefDims = getImageDimensionsFromBuffer(readFileSync(twoStageRefPath));
      if (twoStageRefDims?.width && twoStageRefDims?.height) {
        twoStageReferenceCanvas = miniMaxH3TwoStageCanvas(
          options.model,
          options._miniMaxH3TwoStageClass,
          twoStageRefDims.width,
          twoStageRefDims.height
        );
        options.width = twoStageReferenceCanvas.width;
        options.height = twoStageReferenceCanvas.height;
      }
    }
  }
  const videoDimensionRules = twoStageReferenceCanvas
    ? miniMaxH3TwoStageReferenceRules(referenceVideoDimensionRules, twoStageReferenceCanvas)
    : referenceVideoDimensionRules;

  // An implicit LTX i2v canvas follows an already-compatible local reference
  // directly. Resolve this before normalizing the model's landscape default so
  // the CLI does not print an intermediate adjustment that will immediately be
  // discarded in favor of the reference aspect.
  const hasRequestedVideoCanvas =
    cliSet.width ||
    cliSet.height ||
    cliSet.targetResolution ||
    widthFromConfig ||
    heightFromConfig ||
    widthFromPrompt ||
    heightFromPrompt ||
    targetResolutionFromPrompt;
  if (
    isLtxFamilyModel(options.model) &&
    options.videoWorkflow === 'i2v' &&
    !hasRequestedVideoCanvas
  ) {
    const implicitRefPath = options.refImage || options.refImageEnd;
    if (implicitRefPath && !isHttpUrl(implicitRefPath) && existsSync(implicitRefPath)) {
      const implicitRefBuffer = readFileSync(implicitRefPath);
      const implicitRefDims = getImageDimensionsFromBuffer(implicitRefBuffer);
      if (implicitRefDims?.width && implicitRefDims?.height) {
        const sourceCanvas = computeSourceAspectCanvas(
          implicitRefDims.width,
          implicitRefDims.height,
          videoDimensionRules
        );
        options.width = sourceCanvas.width;
        options.height = sourceCanvas.height;
        options._ltxReferencePassthrough =
          sourceCanvas.width === implicitRefDims.width &&
          sourceCanvas.height === implicitRefDims.height;
      }
    }
  }

  if (!Number.isFinite(options.width) || options.width <= 0 || !Number.isFinite(options.height) || options.height <= 0) {
    fatalCliError('Video width/height must be positive numbers.', {
      code: 'INVALID_ARGUMENT',
      details: { width: options.width, height: options.height }
    });
  }

  // A Seedance 2.5 take with a first/last frame keeps the band of the canvas
  // asked for (a draft is always 480p) and takes the preset for a local frame's
  // shape, sent exactly (no grid rounding: 854 is not a multiple of 8). A URL
  // frame is measured once it is downloaded, at the render.
  const seedanceFrames = seedanceFramesAsGiven();
  if (seedanceFrames) {
    options._seedanceFrameBand = resolveSeedanceCanvasBand();
    const framePath = options.refImage || options.refImageEnd;
    if (!isHttpUrl(framePath) && existsSync(framePath)) {
      const dims = getImageDimensionsFromBuffer(readFileSync(framePath));
      if (dims?.width && dims?.height) {
        Object.assign(options, seedanceFrameCanvas(dims.width, dims.height, options._seedanceFrameBand));
      }
    }
  }

  const originalVideoWidth = options.width;
  const originalVideoHeight = options.height;
  const normalizedVideoDims = seedanceFrames
    ? { width: options.width, height: options.height, adjusted: false }
    : normalizeVideoDimensionsLikeWrapper(options.width, options.height, videoDimensionRules);
  // Wan 2.2 renders at most 1,048,576 pixels per frame, with each side between
  // 480 and 1536. Since 2026-09-26 the network scales a larger request down to
  // about 1 MP (a side below 480 is still refused, error 4101). A size the user
  // asked for (-w/-h or exact pixels in the prompt) is refused here instead of
  // being shrunk without asking; sizes the CLI chooses itself are fitted by the
  // rules above.
  if (isWanVideoModelId(options.model) && (cliSet.width || cliSet.height || exactPixelsFromPrompt)) {
    const refusal = getWan22VideoSizeRefusal(originalVideoWidth, originalVideoHeight);
    if (refusal) {
      fatalCliError(refusal, {
        code: 'INVALID_VIDEO_SIZE',
        details: {
          model: options.model,
          requested: { width: originalVideoWidth, height: originalVideoHeight },
          maxPixels: WAN22_MAX_VIDEO_PIXELS
        },
        hint: `Try: --width ${normalizedVideoDims.width} --height ${normalizedVideoDims.height}, or -m ltx25 for a larger size.`
      });
    }
  }
  options.width = normalizedVideoDims.width;
  options.height = normalizedVideoDims.height;
  if (isMiniMaxH3Model(options.model) && options.width * options.height > 1344 * 768) {
    const scale = Math.sqrt((1344 * 768) / (options.width * options.height));
    options.width = Math.max(32, Math.floor((options.width * scale) / 32) * 32);
    options.height = Math.max(32, Math.floor((options.height * scale) / 32) * 32);
    normalizedVideoDims.adjusted = true;
  }
  if (normalizedVideoDims.adjusted && !options.quiet) {
    console.error(
      `Auto-adjusted video dimensions from ${originalVideoWidth}x${originalVideoHeight} ` +
      `to ${options.width}x${options.height} to meet video requirements.`
    );
  }

  if (!seedanceFrames && videoWorkflowHasFrameAnchors() && (options.refImage || options.refImageEnd)) {
    const references = [
      {
        key: 'refImage',
        path: options.refImage,
        label: 'Reference image',
        resizeFlag: '_needsRefResize'
      },
      {
        key: 'refImageEnd',
        path: options.refImageEnd,
        label: 'End reference image',
        resizeFlag: '_needsRefEndResize'
      }
    ];
    const localRefDims = new Map();

    const isIncompatible = (predicted) => videoDimensionsAreIncompatible(predicted, videoDimensionRules);

    for (const ref of references) {
      if (!ref.path || isHttpUrl(ref.path) || !existsSync(ref.path)) continue;
      const buffer = readFileSync(ref.path);
      const dims = getImageDimensionsFromBuffer(buffer);
      if (!dims?.width || !dims?.height) continue;

      localRefDims.set(ref.key, dims);

      const predicted = predictSharpInsideResizeDims(dims.width, dims.height, options.width, options.height);
      if (!isIncompatible(predicted)) continue;

      const candidate = pickCompatibleI2vBoundingBox(dims.width, dims.height, options.width, options.height, { allowImperfect: true, rules: videoDimensionRules });
      if (!candidate) {
        options[ref.resizeFlag] = true;
        if (!options.quiet) {
          console.error(
            `${ref.label} ${dims.width}x${dims.height} will be pre-resized to model-compatible dimensions ` +
            'because no compatible bounding box exists for i2v workflow.'
          );
        }
        continue;
      }

      if ((cliSet.width || cliSet.height) && options.strictSize) {
        fatalCliError(
          `${ref.label} ${dims.width}x${dims.height} would resize to ${predicted.width}x${predicted.height}, ` +
          `but both dimensions must be divisible by ${videoDimensionRules.dimensionMultiple}.`,
          {
            code: 'INVALID_VIDEO_SIZE',
            details: {
              referenceType: ref.key,
              referencePath: ref.path,
              reference: { width: dims.width, height: dims.height },
              requested: { width: options.width, height: options.height },
              resized: predicted
            },
            hint: `Try: --width ${candidate.width} --height ${candidate.height} (or omit --strict-size)`
          }
        );
      }

      const beforeW = options.width;
      const beforeH = options.height;

      // An exact-aspect bounding box can only land on sizes where BOTH sides are divisor-valid.
      // For aspect ratios with sparse valid sizes (e.g. 25:14 on a /16 model, which tops out at
      // 1200x672 under a 1536 cap) that forfeits a large share of the model's pixel budget.
      // Pre-resizing the reference reaches the cap instead, trading a tiny aspect adjustment for
      // the resolution — so prefer it when it wins materially on pixels and barely moves the aspect.
      const preResize = predictVideoRefPreResizeDims(dims.width, dims.height, videoDimensionRules);
      const candidateArea = candidate.output ? candidate.output.width * candidate.output.height : 0;
      const preResizeArea = preResize ? preResize.width * preResize.height : 0;
      const refAspect = dims.width / dims.height;
      const aspectDrift = preResize
        ? Math.abs((preResize.width / preResize.height) - refAspect) / refAspect
        : Infinity;

      if (preResizeArea > candidateArea * VIDEO_REF_PRERESIZE_MIN_AREA_GAIN
        && aspectDrift <= VIDEO_REF_PRERESIZE_MAX_ASPECT_DRIFT) {
        options.width = preResize.width;
        options.height = preResize.height;
        options[ref.resizeFlag] = true;
        options._adjustedVideoDims = {
          reason: 'i2v-ref-pre-resize',
          referenceType: ref.key,
          requested: { width: beforeW, height: beforeH },
          adjusted: { width: options.width, height: options.height },
          resizedFrom: predicted,
          resizedTo: { width: preResize.width, height: preResize.height },
          insteadOf: candidate.output
            ? { width: candidate.output.width, height: candidate.output.height }
            : null
        };
        if (!options.quiet) {
          console.error(
            `Pre-resizing ${ref.label.toLowerCase()} to ${preResize.width}x${preResize.height} ` +
            `instead of shrinking the video to ${candidate.output.width}x${candidate.output.height} ` +
            `(keeps ${Math.round((preResizeArea / candidateArea - 1) * 100)}% more pixels).`
          );
        }
        continue;
      }

      options.width = candidate.width;
      options.height = candidate.height;

      const predictedAfter = predictSharpInsideResizeDims(dims.width, dims.height, options.width, options.height);
      options._adjustedVideoDims = {
        reason: 'i2v-ref-model-divisor',
        referenceType: ref.key,
        requested: { width: beforeW, height: beforeH },
        adjusted: { width: options.width, height: options.height },
        resizedFrom: predicted,
        resizedTo: predictedAfter || null
      };
      if (!options.quiet) {
        const mode = cliSet.width || cliSet.height ? 'Warning: Adjusted' : 'Auto-adjusted';
        console.error(
          `${mode} i2v video size from ${beforeW}x${beforeH} to ${options.width}x${options.height} ` +
          `because resized reference would be ${predicted.width}x${predicted.height}.`
        );
      }
    }

    for (const ref of references) {
      const dims = localRefDims.get(ref.key);
      if (!dims) continue;
      const predicted = predictSharpInsideResizeDims(dims.width, dims.height, options.width, options.height);
      if (isIncompatible(predicted)) {
        options[ref.resizeFlag] = true;
      }
    }

    const effectiveDimsSource = localRefDims.get('refImage') || localRefDims.get('refImageEnd') || null;
    if (effectiveDimsSource) {
      const effectiveResizeFlag = localRefDims.has('refImage') ? '_needsRefResize' : '_needsRefEndResize';
      // A pre-resized reference reaches the wrapper already divisor-valid, so the video lands on
      // the pre-resize dims rather than the fit:inside prediction of the original.
      const predicted = options[effectiveResizeFlag]
        ? predictVideoRefPreResizeDims(effectiveDimsSource.width, effectiveDimsSource.height, videoDimensionRules)
        : predictSharpInsideResizeDims(
          effectiveDimsSource.width,
          effectiveDimsSource.height,
          options.width,
          options.height
        );
      if (predicted) {
        options._effectiveVideoDims = {
          width: predicted.width,
          height: predicted.height,
          refWidth: effectiveDimsSource.width,
          refHeight: effectiveDimsSource.height,
          requestedWidth: options.width,
          requestedHeight: options.height
        };
      }
    }

    if ((options._needsRefResize || options._needsRefEndResize) && !options.quiet) {
      console.error('One or more i2v references require pre-resize to ensure model-compatible dimensions.');
    }
  }
}

// Validate context images against model limits
if (options.contextImages.length > 0 && !options.video) {
  const maxImages = getMaxContextImages(options.model);
  if (maxImages === 0) {
    fatalCliError(`Model ${options.model} does not support context images.`, {
      code: 'INVALID_ARGUMENT',
      details: { model: options.model },
      hint: 'Try: krea2_identity_edit_v2 (people V2, up to 2), krea2_general_edit_v2 (general instruction edits V2, up to 2), krea2_identity_edit_v1_2 (people, up to 2), flux3_image_klein_sd_int8_convrot (type and design, up to 10), seedream-5-5 / seedream-5-5-uncensored (Premium Spark, up to 10), dark_beast_krea2_identity_edit_v2 / dark_beast_krea2_general_edit_v2 / dark_beast_krea2_identity_edit_v1_2 (NSFW, up to 2), or gpt-image-2.5-sunburst (Premium Spark, up to 16)'
    });
  }
  if (options.contextImages.length > maxImages) {
    fatalCliError(`Model ${options.model} supports max ${maxImages} context images, got ${options.contextImages.length}.`, {
      code: 'INVALID_ARGUMENT',
      details: { model: options.model, maxImages, provided: options.contextImages.length }
    });
  }
}

// Load last render seed if requested for a command that can use it.
if (options.lastSeed && commandUsesGenerationSeed) {
  if (existsSync(LAST_RENDER_PATH)) {
    try {
      const lastRender = JSON.parse(readFileSync(LAST_RENDER_PATH, 'utf8'));
      if (lastRender.seed) {
        options.seed = lastRender.seed;
        if (!options.quiet) console.error(`Using seed from last render: ${options.seed}`);
      }
    } catch (e) {
      console.error('Warning: Could not load last render seed');
    }
  } else {
    console.error('Warning: No previous render found, generating seed');
  }
}

if (commandUsesGenerationSeed && (options.seed === null || options.seed === undefined)) {
  const strategy = options.seedStrategy || openclawConfig?.seedStrategy || 'prompt-hash';
  const normalized = normalizeSeedStrategy(strategy) || 'prompt-hash';
  options.seedStrategy = normalized;
  options.seed = normalized === 'random'
    ? generateRandomSeed()
    : computePromptHashSeed(options);
  if (options.model === 'pixverse-v7') options.seed %= 2147483648;
  if (!options.quiet) console.error(`Using ${normalized} seed: ${options.seed}`);
}
if (options.model === 'pixverse-v7' && options.seed != null && (!Number.isInteger(options.seed) || options.seed < 0 || options.seed > 2147483647)) {
  fatalCliError('PixVerse V7 requires a seed from 0 through 2147483647.', { code: 'INVALID_ARGUMENT' });
}
if (commandUsesGenerationSeed && isWan3ModelLocal(options.model) && options.seed > WAN3_MAX_SEED) {
  options.seed %= WAN3_MAX_SEED + 1;
  if (!options.quiet) {
    console.error(`Adjusted Wan 3 seed into its 0-${WAN3_MAX_SEED} range: ${options.seed}`);
  }
}

// Load credentials
// Parse a `KEY=value` credentials file robustly. Tolerates: a UTF-8 BOM, an
// optional `export ` prefix, `#` comments, blank lines, CRLF endings, surrounding
// whitespace, surrounding single/double quotes, and `=` characters inside the
// value (only the first `=` splits). Hand-edited files are the norm here.
function parseCredentialsFile(content) {
  const creds = {};
  const text = content.charCodeAt(0) === 0xfeff ? content.slice(1) : content; // strip BOM
  for (const rawLine of text.split('\n')) {
    let line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    if (line.startsWith('export ')) line = line.slice('export '.length).trim();
    const eq = line.indexOf('=');
    if (eq === -1) continue;
    const key = line.slice(0, eq).trim();
    let value = line.slice(eq + 1).trim();
    let quoted = false;
    if (value.length >= 2 &&
        ((value.startsWith('"') && value.endsWith('"')) ||
         (value.startsWith("'") && value.endsWith("'")))) {
      value = value.slice(1, -1);
      quoted = true;
    }
    if (key) {
      // Inline `#` is NOT treated as a comment (a key could legitimately
      // contain one), but `VALUE # note` is almost always a dotenv habit that
      // silently corrupts the key — warn instead of failing later with a 401.
      if (!quoted && / #/.test(value)) {
        process.stderr.write(
          `Warning: the ${key} value in the credentials file contains " #". ` +
          'Inline comments are not stripped — move the comment to its own line if that was the intent.\n'
        );
      }
      creds[key] = value;
    }
  }
  return creds;
}

function loadCredentials() {
  let credentialsFileExisted = false;
  if (existsSync(CREDENTIALS_PATH)) {
    credentialsFileExisted = true;
    let content;
    try {
      content = readFileSync(CREDENTIALS_PATH, 'utf8');
    } catch (readErr) {
      const err = new Error(`Could not read Sogni credentials file at ${CREDENTIALS_PATH}.`);
      err.code = 'CREDENTIALS_UNREADABLE';
      err.hint = readErr?.code === 'EACCES'
        ? 'Fix the file permissions (e.g. `chmod 600 ' + CREDENTIALS_PATH + '`), or set SOGNI_API_KEY in the environment instead.'
        : 'Check the file, or set SOGNI_API_KEY in the environment instead.';
      err.details = { triedFile: CREDENTIALS_PATH, cause: readErr?.code || String(readErr) };
      throw err;
    }
    const creds = parseCredentialsFile(content);
    if (creds.SOGNI_API_KEY) {
      return {
        SOGNI_API_KEY: creds.SOGNI_API_KEY
      };
    }
  }

  if (hasEnv('SOGNI_API_KEY')) {
    return {
      SOGNI_API_KEY: getEnv('SOGNI_API_KEY')
    };
  }

  // Distinguish "file exists but has no usable key" from "no file at all" —
  // the former is a common hand-edit mistake (typo, wrong line, stray quotes).
  const err = new Error('No Sogni API key found.');
  err.code = 'MISSING_CREDENTIALS';
  err.hint = credentialsFileExisted
    ? `Found ${CREDENTIALS_PATH} but it has no usable "SOGNI_API_KEY=..." line. Check for typos/extra quotes, or set SOGNI_API_KEY in the environment. You can also run \`sogni-agent login\` to sign in through the browser, or get a key at https://dashboard.sogni.ai/api-key.`
    : 'Run `sogni-agent login` to sign in through the browser. Or set SOGNI_API_KEY, or configure SOGNI_CREDENTIALS_PATH with SOGNI_API_KEY. You can get an API key at https://dashboard.sogni.ai/api-key.';
  err.details = {
    triedEnv: ['SOGNI_API_KEY'],
    triedFile: CREDENTIALS_PATH,
    credentialsFileExisted
  };
  throw err;
}

async function runLogin(loginArgs) {
  const unknown = loginArgs.find((arg) => !['--replace', '--json', '--no-update-check'].includes(arg));
  if (unknown !== undefined) {
    fatalCliError(`Unknown option for login: ${unknown}`, {
      code: 'INVALID_ARGUMENT',
      hint: 'Use `sogni-agent login [--replace] [--json]`. To generate an image, put the whole prompt in quotes.'
    });
  }
  const replace = loginArgs.some((arg) => arg === '--replace');
  const finish = (result, text) => {
    console.log(CLI_WANTS_JSON
      ? JSON.stringify({ success: true, type: 'login', ...result, credentialsPath: CREDENTIALS_PATH, timestamp: new Date().toISOString() })
      : text);
  };
  try {
    if (!replace && hasCredentials()) {
      finish({ newKey: false }, 'This computer already has a Sogni API key. To check it, run: sogni-agent doctor\n'
        + 'To sign in again or switch accounts, run: sogni-agent login --replace');
      return;
    }
    prepareCredentialsFile(CREDENTIALS_PATH);
    const api = new URL(await buildSafeApiUrl('/')).origin;
    let key;
    await browserLogin({
      api,
      onUrl: showLoginLink,
      save: (made) => {
        saveApiKey(CREDENTIALS_PATH, made);
        key = made;
      }
    });
    const username = await usernameForKey(api, key);
    finish({ newKey: true, username }, `Signed in to Sogni${username ? ` as ${username}` : ''}. The key for this computer is saved in ${CREDENTIALS_PATH}.\n`
      + 'Set a spending limit or revoke it at https://dashboard.sogni.ai/api-keys'
      + (replace ? '\nYour previous key still works. Revoke it there if you no longer need it.' : ''));
  } catch (err) {
    fatalCliError(err?.message || String(err), { code: err?.code, hint: err?.hint, details: err?.details });
  }
}

/** So the person sees which account they approved. The sign-in stands without an answer. */
async function usernameForKey(api, key) {
  try {
    const response = await fetch(`${api}/v1/account/me`, {
      headers: { 'api-key': key },
      redirect: 'error',
      signal: AbortSignal.timeout(5000)
    });
    return (await response.json())?.data?.username;
  } catch {
    return undefined;
  }
}

function showLoginLink(url) {
  const opens = canOpenBrowser();
  if (opens) openBrowser(url);
  console.error(opens
    ? `Opening your browser to sign in to Sogni. If it does not open, use this link on this computer:\n\n${url}\n`
    : `To sign in to Sogni, open this link in a browser on this computer:\n\n${url}\n\n`
      + 'The link cannot finish from another computer. If this one has no browser, create a key at\n'
      + `https://dashboard.sogni.ai/api-keys and save it as SOGNI_API_KEY=<your key> in ${CREDENTIALS_PATH}.\n`);
  console.error('Waiting for your approval (up to 10 minutes)...');
}

function hasCredentials() {
  try {
    loadCredentials();
    return true;
  } catch (err) {
    if (err?.code === 'MISSING_CREDENTIALS') return false;
    throw err;
  }
}

// Save last render info
function saveLastRender(info) {
  try {
    const dir = dirname(LAST_RENDER_PATH);
    if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
    writeFileSync(LAST_RENDER_PATH, JSON.stringify(info, null, 2));
  } catch (e) {
    // Ignore save errors
  }
}

function requireApiKeyCredentials(creds, modeLabel) {
  if (creds?.SOGNI_API_KEY) return creds.SOGNI_API_KEY;
  const err = new Error(`${modeLabel} requires SOGNI_API_KEY API-key authentication.`);
  err.code = 'MISSING_API_KEY';
  err.hint = 'Create an API key and set SOGNI_API_KEY; this command only supports API-key authentication.';
  throw err;
}

function apiRequestHeaders(apiKey, extra = {}, workloadAttribution = undefined) {
  return {
    'Content-Type': 'application/json',
    Authorization: `Bearer ${apiKey}`,
    'api-key': apiKey,
    ...extra,
    ...attributionHeaders(AGENT_ATTRIBUTION, workloadAttribution),
  };
}

/**
 * Phase 6 P0 — SDK transport dispatch for hosted workflow operations.
 *
 * When `SOGNI_SKILL_USE_SDK_TRANSPORT=1` is set, route hosted workflow
 * start / get / list / events / cancel through
 * `@sogni-ai/sogni-intelligence-client`'s SDK-backed client via the
 * SSRF-validated `SogniHostedClientFactory` in
 * `sogni-hosted-client.mjs`. Otherwise fall back to the legacy
 * `fetchApiJson` path so existing users on older SDK versions are
 * unaffected.
 *
 * The SDK methods produce identical wire payloads to the legacy fetch
 * (same `/v1/creative-agent/workflows*` request shape), so callers do
 * not have to branch — they hand off to `dispatchWorkflowAction` and
 * receive an envelope shape compatible with `workflowFromPayload`,
 * `workflowsFromPayload`, and `eventsFromPayload`.
 *
 * Returns `null` when SDK transport is off, signalling the caller to
 * use the legacy `fetchApiJson` path.
 */
async function dispatchWorkflowActionViaSdk(action, apiKey, params) {
  let helpers;
  try {
    helpers = await import('./sogni-hosted-client.mjs');
  } catch {
    return null; // SDK transport unavailable; fall back to fetch.
  }
  if (!helpers.shouldUseSdkTransport()) return null;
  const restEndpoint = await buildSafeApiUrl('/');
  const restBase = new URL(restEndpoint).origin;
  return helpers.withHostedClient(
    {
      apiKey,
      restEndpoint: restBase,
      socketEndpoint: process.env.SOGNI_SOCKET_ENDPOINT || undefined,
      appSource: SOGNI_APP_SOURCE,
      appId: getOrCreateSogniAppId(),
      attribution: clientAttribution(AGENT_ATTRIBUTION),
    },
    async (client) => {
      if (action === 'list') {
        const records = await helpers.sdkListCreativeWorkflows(client, {
          limit: params.limit ?? 20,
        });
        return { status: 'success', data: { workflows: records }, sdkTransport: true };
      }
      if (action === 'get') {
        const record = await helpers.sdkGetCreativeWorkflow(client, params.workflowId);
        return { status: 'success', data: { workflow: record }, sdkTransport: true };
      }
      if (action === 'events') {
        const events = await helpers.sdkListCreativeWorkflowEvents(client, params.workflowId);
        return { status: 'success', data: { events }, sdkTransport: true };
      }
      if (action === 'cancel') {
        const record = await helpers.sdkCancelCreativeWorkflow(client, params.workflowId);
        return { status: 'success', data: { workflow: record }, sdkTransport: true };
      }
      if (action === 'start') {
        const record = await helpers.sdkStartCreativeWorkflow(
          client,
          {
            input: params.input,
            tokenType: params.tokenType,
            appSource: SOGNI_APP_SOURCE,
            ...(params.mediaReferences?.length ? { mediaReferences: params.mediaReferences } : {}),
            ...(params.maxEstimatedCapacityUnits != null
              ? { maxEstimatedCapacityUnits: params.maxEstimatedCapacityUnits }
              : {}),
            ...(params.confirmCost != null ? { confirmCost: params.confirmCost } : {}),
            ...(typeof params.safeContentFilter === 'boolean' ? { safeContentFilter: params.safeContentFilter } : {}),
            ...(params.idempotencyKey ? { idempotencyKey: params.idempotencyKey } : {}),
            ...(params.attribution ? { attribution: params.attribution } : {}),
          },
          {},
        );
        return { status: 'success', data: { workflow: record }, sdkTransport: true };
      }
      return null;
    },
  );
}

/**
 * Phase 6 P0 — SDK transport dispatch for hosted chat completions.
 *
 * When `SOGNI_SKILL_USE_SDK_TRANSPORT=1` is set, route synchronous
 * hosted chat through `@sogni-ai/sogni-intelligence-client`'s SDK-backed
 * client via the SSRF-validated factory. The SDK's `chat.hosted.create`
 * accepts the same field
 * names the legacy fetch sends (`model`, `messages`, `temperature`,
 * `max_tokens`, `token_type`, `app_source`, `sogni_tools`,
 * `sogni_tool_execution`, `task_profile`, `chat_template_kwargs`,
 * `media_references`), so the bridge forwards the body unchanged. The
 * SDK returns a `HostedChatCompletionResult` whose flat shape is
 * already handled by `extractChatMessage` / `extractChatWorkflows`'s
 * fallback path.
 *
 * Returns `null` when SDK transport is off so the caller falls back
 * to `fetchApiJson`.
 */
async function dispatchChatHostedViaSdk(apiKey, body, workloadAttribution) {
  // The pinned SDK's chat.hosted.create does not yet serialize sogni_contracts;
  // fall back to fetchApiJson when opting out of hosted contracts so the field
  // is never silently dropped.
  if (body && Object.hasOwn(body, 'sogni_contracts')) return null;
  let helpers;
  try {
    helpers = await import('./sogni-hosted-client.mjs');
  } catch {
    return null;
  }
  if (!helpers.shouldUseSdkTransport()) return null;
  const restEndpoint = await buildSafeApiUrl('/');
  const restBase = new URL(restEndpoint).origin;
  const { billing_mode: billingMode, ...restBody } = body || {};
  return helpers.withHostedClient(
    {
      apiKey,
      restEndpoint: restBase,
      socketEndpoint: process.env.SOGNI_SOCKET_ENDPOINT || undefined,
      appSource: SOGNI_APP_SOURCE,
      appId: getOrCreateSogniAppId(),
      attribution: clientAttribution(AGENT_ATTRIBUTION),
    },
    async (client) => helpers.sdkChatHostedCreate(client, {
      ...restBody,
      ...(billingMode ? { billingMode } : {}),
      ...(workloadAttribution ? { attribution: workloadAttribution } : {}),
    }),
  );
}

/**
 * Phase 6 P1 — SDK transport dispatch for media-reference upload/download
 * URL acquisition.
 *
 * The skill historically called `/v1/image/{action}Url` and
 * `/v1/media/{action}Url` directly via `fetchApiJson`. alpha.22's
 * `ProjectsApi` already exposes those endpoints as
 * `uploadUrl` / `downloadUrl` (image) and
 * `mediaUploadUrl` / `mediaDownloadUrl` (audio/video) with the exact
 * same query-param shape (`imageId|id`, `jobId`, `type`, `contentType`)
 * and accepts `'referenceImage'` / `'referenceImageEnd'` /
 * `'referenceAudio'` / `'referenceVideo'` in the type union the skill
 * uses.
 *
 * The SDK methods return the presigned URL **string** directly (they
 * already unwrap `r.data.uploadUrl` internally). To keep
 * `apiStoredMediaUrl` working as a drop-in extractor, the bridge wraps
 * the URL in a `{data: {uploadUrl|downloadUrl: '...'}, sdkTransport: true}`
 * envelope. Returns `null` when SDK transport is off so the caller
 * falls back to `fetchApiJson`.
 */
async function dispatchMediaReferenceUrlViaSdk({ ref, file, index, jobId, action, apiKey }) {
  let helpers;
  try {
    helpers = await import('./sogni-hosted-client.mjs');
  } catch {
    return null;
  }
  if (!helpers.shouldUseSdkTransport()) return null;
  const restEndpoint = await buildSafeApiUrl('/');
  const restBase = new URL(restEndpoint).origin;
  return helpers.withHostedClient(
    {
      apiKey,
      restEndpoint: restBase,
      socketEndpoint: process.env.SOGNI_SOCKET_ENDPOINT || undefined,
      appSource: SOGNI_APP_SOURCE,
      appId: getOrCreateSogniAppId(),
      attribution: clientAttribution(AGENT_ATTRIBUTION),
    },
    async (client) => {
      const type = apiMediaReferenceUploadType(ref, index);
      if (ref.kind === 'image') {
        const params = {
          imageId: `media_ref_${index + 1}`,
          jobId,
          type,
          contentType: file.mimeType,
        };
        const url = action === 'upload'
          ? await helpers.sdkImageUploadUrl(client, params)
          : await helpers.sdkImageDownloadUrl(client, params);
        const key = action === 'upload' ? 'uploadUrl' : 'downloadUrl';
        return { data: { [key]: url }, sdkTransport: true };
      }
      const params = {
        id: `media_ref_${index + 1}`,
        jobId,
        type,
        contentType: file.mimeType,
      };
      const url = action === 'upload'
        ? await helpers.sdkMediaUploadUrl(client, params)
        : await helpers.sdkMediaDownloadUrl(client, params);
      const key = action === 'upload' ? 'uploadUrl' : 'downloadUrl';
      return { data: { [key]: url }, sdkTransport: true };
    },
  );
}

// Default HTTP timeout for plain REST calls and downloads. Without this, a
// black-holing proxy / captive portal makes the CLI hang forever with no
// output. Override via SOGNI_HTTP_TIMEOUT_MS. (The SDK generation wait is
// governed separately by --timeout.)
const DEFAULT_HTTP_TIMEOUT_MS = (() => {
  const raw = Number.parseInt(getEnv('SOGNI_HTTP_TIMEOUT_MS') || '', 10);
  return Number.isFinite(raw) && raw > 0 ? raw : 30000;
})();

// Chat waits for a complete model response, including multi-scene tool JSON.
// Keep catalog/download timeouts short while allowing hosted planning to finish.
const CHAT_HTTP_TIMEOUT_MS = (() => {
  const raw = Number.parseInt(getEnv('SOGNI_HTTP_TIMEOUT_MS') || '', 10);
  return Number.isFinite(raw) && raw > 0 ? raw : 120000;
})();

// Uploads keep the timer running for the whole request-body send (the fetch
// promise only resolves once the server responds), so they get a longer budget
// than the connect-phase default that suffices for GET/download/stream calls.
const UPLOAD_HTTP_TIMEOUT_MS = Math.max(DEFAULT_HTTP_TIMEOUT_MS, 120000);

function networkTimeoutError(timeoutMs) {
  const err = new Error(`Sogni network request timed out after ${Math.round(timeoutMs / 1000)}s.`);
  err.code = 'NETWORK_TIMEOUT';
  err.hint = 'Check your internet connection. If you are behind a corporate proxy/VPN or firewall, it may be blocking api.sogni.ai. You can raise the limit with SOGNI_HTTP_TIMEOUT_MS.';
  return err;
}

// fetch() with an AbortController-based timeout that maps a timeout/abort into a
// clean, coded error instead of a hang or an opaque "aborted" stack.
async function fetchWithTimeout(resource, init = {}, timeoutMs = DEFAULT_HTTP_TIMEOUT_MS) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(resource, { ...init, signal: controller.signal });
  } catch (error) {
    if (error?.name === 'AbortError') throw networkTimeoutError(timeoutMs);
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

// A request that carries the API key never follows a redirect, which would send
// the key to wherever the redirect points; it fails with a coded error instead.
// (The status list lives in the function: top-level code calls this before a
// module-level constant further down would be initialized.)
async function fetchWithApiKey(url, init, timeoutMs = DEFAULT_HTTP_TIMEOUT_MS) {
  const response = await fetchWithTimeout(url, { ...init, redirect: 'manual' }, timeoutMs);
  if (![301, 302, 303, 307, 308].includes(response.status)) return response;
  try { await response.body?.cancel(); } catch { /* the error below is what matters */ }
  const err = new Error(`The Sogni API answered with a redirect (HTTP ${response.status}). Requests that carry your API key do not follow redirects.`);
  err.code = 'API_REDIRECT_REFUSED';
  err.hint = 'Point SOGNI_API_BASE_URL (or SOGNI_REST_ENDPOINT) straight at the Sogni API, e.g. https://api.sogni.ai, or unset it.';
  err.details = { url, status: response.status };
  throw err;
}

async function fetchApiJson(path, {
  apiKey,
  method = 'GET',
  body = undefined,
  headers = {},
  workloadAttribution = undefined,
  timeoutMs = DEFAULT_HTTP_TIMEOUT_MS,
} = {}) {
  const url = await buildSafeApiUrl(path);
  const init = {
    method,
    headers: apiRequestHeaders(apiKey, headers, workloadAttribution),
    ...(body === undefined ? {} : { body: JSON.stringify(body) })
  };

  const response = await fetchWithApiKey(url, init, timeoutMs);
  let text;
  try {
    text = await response.text();
  } catch (cause) {
    // A kept-alive chat call answers 200 long before its reply, so the connection can
    // still drop here, and fetch reports that only as "terminated".
    const err = new Error('The connection to Sogni was lost before the reply finished.');
    err.code = 'NETWORK_CONNECTION_LOST';
    err.hint = 'Check your internet connection or proxy, then run the request again. Part of the work may already have run.';
    err.cause = cause;
    throw err;
  }
  let payload = {};
  if (text) {
    try {
      payload = JSON.parse(text);
    } catch {
      payload = { message: text };
    }
  }
  if (!response.ok) {
    const err = new Error(payload?.message || payload?.error?.message || response.statusText || 'Sogni API request failed');
    err.code = response.status === 429 ? 'RATE_LIMITED' : 'API_REQUEST_FAILED';
    err.details = { url, status: response.status, payload };
    const retryAfter = parseRetryAfterSeconds(response.headers?.get?.('retry-after'));
    if (retryAfter !== null) {
      err.retryAfter = retryAfter;
      err.details.retryAfter = retryAfter;
    }
    throw err;
  }
  return payload;
}

/** A Retry-After header (seconds or an HTTP date) in whole seconds, or null. */
function parseRetryAfterSeconds(value) {
  if (value === null || value === undefined || value === '') return null;
  const seconds = Number(value);
  if (Number.isFinite(seconds) && seconds >= 0) return Math.ceil(seconds);
  const at = Date.parse(value);
  return Number.isFinite(at) ? Math.max(0, Math.ceil((at - Date.now()) / 1000)) : null;
}

function getApiModeMediaReferences() {
  const refs = [];
  for (const value of options.contextImages || []) {
    if (value) refs.push({ flag: '-c/--context', value, kind: 'image' });
  }
  if (options.refImage) refs.push({ flag: '--ref', value: options.refImage, kind: 'image' });
  if (options.refImageEnd) refs.push({ flag: '--ref-end', value: options.refImageEnd, kind: 'image' });
  // MiniMax H3 keyframes follow the frame images, in time order, so the hosted
  // agent can pin each one by its upload index (-1 is the first image upload).
  for (const [index, keyframe] of options.keyframes.entries()) {
    refs.push({
      flag: '--keyframe',
      value: keyframe.image,
      kind: 'image',
      keyframe: { slot: index + 1, seconds: keyframe.seconds, frameIndex: keyframe.frameIndex }
    });
  }
  if (options.refAudio) refs.push({ flag: '--ref-audio', value: options.refAudio, kind: 'audio' });
  for (const value of options.refAudios || []) {
    if (value) refs.push({ flag: '--ref-audio', value, kind: 'audio' });
  }
  if (options.referenceAudioIdentity) refs.push({ flag: '--reference-audio-identity', value: options.referenceAudioIdentity, kind: 'audio' });
  if (options.refVideo) refs.push({ flag: '--ref-video', value: options.refVideo, kind: 'video' });
  for (const value of options.refVideos || []) {
    if (value) refs.push({ flag: '--ref-video', value, kind: 'video' });
  }
  if (options.refMask) refs.push({ flag: '--mask', value: options.refMask, kind: 'image' });
  return refs;
}

function formatApiMediaFlags(refs) {
  return [...new Set(refs.map(ref => ref.flag))].join(', ');
}

function mediaDownloadMaxBytes() {
  const configured = Number(getEnv('SOGNI_MEDIA_DOWNLOAD_MAX_BYTES') || '');
  return Number.isFinite(configured) && configured > 0
    ? configured
    : DEFAULT_MEDIA_DOWNLOAD_MAX_BYTES;
}

function apiMediaReferenceMaxBytes() {
  const configured = Number(getEnv('SOGNI_API_MEDIA_REFERENCE_MAX_BYTES') || '');
  return Number.isFinite(configured) && configured > 0
    ? configured
    : DEFAULT_API_MEDIA_REFERENCE_MAX_BYTES;
}

function isRemoteApiMediaReference(value) {
  return /^https?:\/\//i.test(String(value || ''));
}

function isInlineApiMediaReference(value) {
  return /^data:[^,]+,/i.test(String(value || ''));
}

function mimeTypeForMediaReference(ref) {
  const value = String(ref.value || '');
  const clean = value.split('?')[0].toLowerCase();
  if (ref.kind === 'video') {
    if (clean.endsWith('.webm')) return 'video/webm';
    if (clean.endsWith('.m4v')) return 'video/mp4';
  }
  if (ref.kind === 'audio' && clean.endsWith('.webm')) return 'audio/webm';
  return mimeTypeForPath(value, `${ref.kind}/unknown`);
}

function localApiMediaReferenceFile(ref) {
  const filePath = sanitizePath(String(ref.value || ''), `${ref.flag} media reference`);
  if (!existsSync(filePath)) {
    const err = new Error(`${ref.flag} file not found: ${filePath}`);
    err.code = 'MEDIA_REFERENCE_NOT_FOUND';
    err.hint = `Check the path is correct and relative to your current directory (${process.cwd()}). Use ~ for your home directory, or pass an http(s) URL.`;
    err.details = { flag: ref.flag, path: filePath };
    throw err;
  }
  const stat = statSync(filePath);
  if (!stat.isFile()) {
    const err = new Error(`${ref.flag} must point to a file when using local API media references.`);
    err.code = 'INVALID_MEDIA_REFERENCE';
    throw err;
  }
  const maxBytes = apiMediaReferenceMaxBytes();
  if (stat.size > maxBytes) {
    const err = new Error(`${ref.flag} media reference is ${stat.size} bytes, above the ${maxBytes} byte API upload limit.`);
    err.code = 'MEDIA_REFERENCE_TOO_LARGE';
    throw err;
  }
  const mimeType = mimeTypeForMediaReference(ref);
  return {
    filePath,
    filename: basename(filePath),
    byteLength: stat.size,
    mimeType,
  };
}

function apiMediaReferenceUploadType(ref, index) {
  if (ref.kind === 'audio') return 'referenceAudio';
  if (ref.kind === 'video') return 'referenceVideo';
  if (ref.flag === '--ref-end') return 'referenceImageEnd';
  if (ref.flag === '--keyframe') return `keyframeImage${ref.keyframe.slot}`;
  if (ref.flag === '--mask') return `contextImage${Math.min(index + 1, 16)}`;
  if (ref.flag === '-c/--context') return `contextImage${Math.min(index + 1, 16)}`;
  return 'referenceImage';
}

function apiMediaReferenceEndpoint(ref, action) {
  return ref.kind === 'image'
    ? `/v1/image/${action}Url`
    : `/v1/media/${action}Url`;
}

function apiMediaReferenceUrlPath(ref, file, index, action, jobId) {
  const params = new URLSearchParams();
  params.set('type', apiMediaReferenceUploadType(ref, index));
  params.set('jobId', jobId);
  params.set('contentType', file.mimeType);
  if (ref.kind === 'image') {
    params.set('imageId', `media_ref_${index + 1}`);
  } else {
    params.set('id', `media_ref_${index + 1}`);
  }
  return `${apiMediaReferenceEndpoint(ref, action)}?${params.toString()}`;
}

function apiStoredMediaUrl(payload, key) {
  const data = extractApiEnvelopeData(payload);
  const value = data?.[key] || payload?.[key];
  if (typeof value === 'string' && value) return value;
  const err = new Error(`Sogni API did not return ${key} for media reference upload.`);
  err.code = 'MEDIA_UPLOAD_FAILED';
  err.details = { payload };
  throw err;
}

async function putApiMediaUpload(uploadUrl, file) {
  const response = await fetchWithTimeout(uploadUrl, {
    method: 'PUT',
    headers: { 'Content-Type': file.mimeType },
    body: file.buffer || readFileSync(file.filePath),
  }, UPLOAD_HTTP_TIMEOUT_MS);
  if (!response.ok) {
    const err = new Error(`Failed to upload ${file.filename} (${response.status} ${response.statusText}).`);
    err.code = 'MEDIA_UPLOAD_FAILED';
    err.details = { uploadUrl, status: response.status, statusText: response.statusText };
    throw err;
  }
}

function extensionForApiMediaReference(mimeType, kind) {
  const normalized = String(mimeType || '').split(';')[0].trim().toLowerCase();
  if (normalized === 'image/jpeg' || normalized === 'image/jpg') return 'jpg';
  if (normalized === 'image/png') return 'png';
  if (normalized === 'image/webp') return 'webp';
  if (normalized === 'image/gif') return 'gif';
  if (normalized === 'audio/mpeg' || normalized === 'audio/mp3') return 'mp3';
  if (normalized === 'audio/mp4' || normalized === 'audio/m4a' || normalized === 'audio/x-m4a') return 'm4a';
  if (normalized === 'audio/wav' || normalized === 'audio/x-wav' || normalized === 'audio/wave') return 'wav';
  if (normalized === 'video/quicktime') return 'mov';
  if (normalized === 'video/mp4') return 'mp4';
  return kind === 'image' ? 'jpg' : kind;
}

function decodeInlineApiMediaReference(ref) {
  const raw = String(ref.value || '');
  const match = /^data:([^;,]+)(?:;[^,]*)?;base64,(.+)$/is.exec(raw);
  if (!match) {
    const err = new Error(`${ref.flag} inline media reference must be a base64 data URI.`);
    err.code = 'INVALID_MEDIA_REFERENCE';
    throw err;
  }
  const mimeType = match[1].trim().toLowerCase();
  const base64 = match[2].replace(/\s+/g, '');
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(base64)) {
    const err = new Error(`${ref.flag} inline media reference has invalid base64 data.`);
    err.code = 'INVALID_MEDIA_REFERENCE';
    throw err;
  }
  const buffer = Buffer.from(base64, 'base64');
  if (buffer.length === 0 || buffer.toString('base64').replace(/=+$/, '') !== base64.replace(/=+$/, '')) {
    const err = new Error(`${ref.flag} inline media reference has invalid base64 data.`);
    err.code = 'INVALID_MEDIA_REFERENCE';
    throw err;
  }
  const maxBytes = apiMediaReferenceMaxBytes();
  if (buffer.length > maxBytes) {
    const err = new Error(`${ref.flag} media reference is ${buffer.length} bytes, above the ${maxBytes} byte API upload limit.`);
    err.code = 'MEDIA_REFERENCE_TOO_LARGE';
    throw err;
  }
  return {
    buffer,
    filename: `inline-media-ref-${ref.kind}.${extensionForApiMediaReference(mimeType, ref.kind)}`,
    byteLength: buffer.length,
    mimeType,
  };
}

async function uploadPreparedApiMediaReference(ref, index, apiKey, file) {
  if (!apiKey) {
    const err = new Error(`${ref.flag} media references require SOGNI_API_KEY so the CLI can upload them before hosted execution.`);
    err.code = 'MISSING_API_KEY';
    throw err;
  }
  const jobId = `sogni-agent-${Date.now()}-${index + 1}-${randomBytes(4).toString('hex')}`;
  const uploadPayload =
    (await dispatchMediaReferenceUrlViaSdk({ ref, file, index, jobId, action: 'upload', apiKey }))
    ?? (await fetchApiJson(apiMediaReferenceUrlPath(ref, file, index, 'upload', jobId), { apiKey }));
  const uploadUrl = apiStoredMediaUrl(uploadPayload, 'uploadUrl');
  await putApiMediaUpload(uploadUrl, file);
  const downloadPayload =
    (await dispatchMediaReferenceUrlViaSdk({ ref, file, index, jobId, action: 'download', apiKey }))
    ?? (await fetchApiJson(apiMediaReferenceUrlPath(ref, file, index, 'download', jobId), { apiKey }));
  const url = apiStoredMediaUrl(downloadPayload, 'downloadUrl');
  return {
    url,
    filename: file.filename,
    byte_length: file.byteLength,
    mime_type: file.mimeType,
    prompt_label: file.filename,
    storage: {
      jobId,
      type: apiMediaReferenceUploadType(ref, index),
    },
  };
}

// Seedance, Wan 3 and HappyHorse reference media used to upload through the
// /v2 presigned form POST, whose storage policy enforced the API's limits.
// Sogni's generation storage (Cloudflare R2) has no form POST, so these now
// take the same /v1 presigned PUT as every other reference, like the SDK. A PUT
// URL signs only the object and its Content-Type, so the limits the policy used
// to enforce are checked here before any bytes are sent: the API's 100 MiB
// ceiling (MAX_UPLOAD_SIZE_BYTES in sogni-api) and a content type the API
// accepts for that kind of reference.
function assertVendorReferenceUploadAllowed(ref, file) {
  const allowed = VENDOR_REFERENCE_UPLOAD_CONTENT_TYPES[ref.kind] || [];
  const mimeType = String(file.mimeType || '').trim().toLowerCase();
  if (!allowed.includes(mimeType)) {
    const err = new Error(
      `${ref.flag} ${ref.kind} reference "${file.filename}" is ${file.mimeType || 'of an unknown type'}; ` +
      `Sogni accepts ${allowed.join(', ')} for ${ref.kind} references.`,
    );
    err.code = 'UNSUPPORTED_MEDIA_TYPE';
    err.details = { flag: ref.flag, kind: ref.kind, filename: file.filename, mimeType: file.mimeType, allowed };
    throw err;
  }
  const byteLength = Number(file.byteLength ?? file.buffer?.length ?? 0);
  const maxBytes = Math.min(apiMediaReferenceMaxBytes(), API_MEDIA_REFERENCE_UPLOAD_MAX_BYTES);
  if (byteLength > maxBytes) {
    const err = new Error(`${ref.flag} media reference is ${byteLength} bytes, above the ${maxBytes} byte API upload limit.`);
    err.code = 'MEDIA_REFERENCE_TOO_LARGE';
    err.details = { flag: ref.flag, filename: file.filename, byteLength, maxBytes };
    throw err;
  }
}

async function uploadVendorReferenceMedia(ref, index, apiKey, file) {
  if (!apiKey) {
    const err = new Error(`${ref.flag} media references require SOGNI_API_KEY so the CLI can upload them before execution.`);
    err.code = 'MISSING_API_KEY';
    throw err;
  }
  assertVendorReferenceUploadAllowed(ref, file);
  // --quote prepares and checks the reference like a render, but uploads nothing.
  if (options.quote) return { url: QUOTE_SKIPPED_UPLOAD_URL };
  return uploadPreparedApiMediaReference(ref, index, apiKey, file);
}

async function uploadLocalApiMediaReference(ref, index, apiKey) {
  return uploadPreparedApiMediaReference(ref, index, apiKey, localApiMediaReferenceFile(ref));
}

async function uploadInlineApiMediaReference(ref, index, apiKey) {
  return uploadPreparedApiMediaReference(ref, index, apiKey, decodeInlineApiMediaReference(ref));
}

async function buildApiMediaReferencePayloadItem(ref, index, apiKey, { requireUploadedMedia = false } = {}) {
  const mimeType = mimeTypeForMediaReference(ref);
  const base = {
    id: `media_ref_${index + 1}`,
    source: 'cli',
    flag: ref.flag,
    kind: ref.kind,
    mime_type: mimeType,
  };
  if (isInlineApiMediaReference(ref.value)) {
    if (requireUploadedMedia) {
      const uploaded = await uploadInlineApiMediaReference(ref, index, apiKey);
      return {
        ...base,
        ...uploaded,
        filename: uploaded.filename,
        mime_type: uploaded.mime_type,
      };
    }
    return {
      ...base,
      dataUri: ref.value,
      filename: `inline-${base.id}`,
      prompt_label: `inline-${base.id}`,
    };
  }
  if (isRemoteApiMediaReference(ref.value)) {
    return {
      ...base,
      url: ref.value,
      prompt_label: ref.value,
    };
  }
  const local = await uploadLocalApiMediaReference(ref, index, apiKey);
  return {
    ...base,
    ...local,
    filename: local.filename,
    mime_type: local.mime_type,
  };
}

async function buildApiMediaReferencesPayload(refs = getApiModeMediaReferences(), { apiKey, requireUploadedMedia = false } = {}) {
  return Promise.all(refs.map((ref, index) =>
    buildApiMediaReferencePayloadItem(ref, index, apiKey, { requireUploadedMedia })
  ));
}

function formatApiMediaReferencesForPrompt(mediaReferences) {
  if (!mediaReferences.length) return '';
  const lines = mediaReferences.map(ref => {
    const label = ref.prompt_label || ref.url || ref.filename || ref.id;
    return `- ${ref.id} ${ref.kind} (${ref.flag}): ${label}`;
  });
  return `API media references:\n${lines.join('\n')}`;
}

// The --keyframe request in the hosted tools' own terms. Negative imageIndex
// counts image uploads only, in media_references order (-1 is the first), so
// each keyframe is named by its position among the image references.
function formatApiKeyframePlanForPrompt(imageRefs) {
  const keyframes = imageRefs
    .map((ref, position) => (ref.keyframe ? { ref, imageIndex: -(position + 1) } : null))
    .filter(Boolean);
  if (keyframes.length === 0) return '';
  const argument = JSON.stringify(keyframes.map(({ ref, imageIndex }) => ({
    imageIndex,
    atSeconds: ref.keyframe.seconds
  })));
  const clocks = keyframes
    .map(({ ref }) => formatMiniMaxH3KeyframeClock(ref.keyframe.frameIndex ?? minimaxH3KeyframeFrameIndex(ref.keyframe.seconds)))
    .join(', ');
  return [
    'MiniMax H3 keyframes: pin these uploaded images inside the video, in addition to any first or last frame, '
      + `with the keyframes argument ${argument}.`,
    'Use a MiniMax H3 image-to-video, first/last-frame, Sound to Video or Reference to Video model, keep the clip '
      + `longer than the last keyframe, and describe in the video prompt what each keyframe shows at its time (${clocks}).`
  ].join('\n');
}

function extractApiEnvelopeData(payload) {
  return payload?.data && typeof payload.data === 'object' ? payload.data : payload;
}

function extractChatMessage(payload) {
  const data = extractApiEnvelopeData(payload);
  return data?.choices?.[0]?.message || data?.choices?.[0]?.delta || payload?.choices?.[0]?.message || {};
}

// With this header, a chat call still working after 90 seconds answers 200 and sends
// spaces until it finishes, so it outlasts this CLI's timeout and Cloudflare's. A failure
// after that can only arrive in the body, so every such call must check it below. The
// body also has no Content-Length, so a hop that ends it early looks like a clean end.
const CHAT_KEEPALIVE_HEADERS = { 'X-Sogni-Nonstream-Keepalive': 'true' };

function throwIfChatBodyHasError(payload) {
  const data = extractApiEnvelopeData(payload);
  if (!payload?.error && data?.choices) return;
  const err = new Error(payload?.error?.message || 'Sogni ended this chat call without a complete reply.');
  err.code = 'API_REQUEST_FAILED';
  err.details = { payload };
  throw err;
}

function extractChatWorkflows(payload) {
  const data = extractApiEnvelopeData(payload);
  return data?.creative_workflows || payload?.creative_workflows || [];
}

function mimeTypeForPath(pathOrUrl, fallback = 'application/octet-stream') {
  const clean = String(pathOrUrl || '').split('?')[0].toLowerCase();
  if (clean.endsWith('.jpg') || clean.endsWith('.jpeg')) return 'image/jpeg';
  if (clean.endsWith('.png')) return 'image/png';
  if (clean.endsWith('.webp')) return 'image/webp';
  if (clean.endsWith('.gif')) return 'image/gif';
  if (clean.endsWith('.avif')) return 'image/avif';
  if (clean.endsWith('.heic') || clean.endsWith('.heif')) return 'image/heic';
  if (clean.endsWith('.tif') || clean.endsWith('.tiff')) return 'image/tiff';
  if (clean.endsWith('.bmp')) return 'image/bmp';
  if (clean.endsWith('.mp3')) return 'audio/mpeg';
  if (clean.endsWith('.wav')) return 'audio/wav';
  if (clean.endsWith('.m4a')) return 'audio/mp4';
  if (clean.endsWith('.webm')) return 'audio/webm';
  if (clean.endsWith('.ogg')) return 'audio/ogg';
  if (clean.endsWith('.flac')) return 'audio/flac';
  if (clean.endsWith('.mp4')) return 'video/mp4';
  if (clean.endsWith('.mov')) return 'video/quicktime';
  return fallback;
}

const API_CHAT_VISION_MAX_SIDE = 1024;
const API_CHAT_VISION_MAX_BYTES = 10 * 1024 * 1024;
const CONVERTIBLE_VISION_IMAGE_MIMES = new Set([
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/gif',
  'image/avif',
  'image/heic',
  'image/tiff',
  'image/bmp',
]);

async function resizeVisionImageWithFfmpeg(rawBuffer, mimeType) {
  let ffmpegPath;
  try {
    ffmpegPath = await ensureFfmpegAvailable();
  } catch {
    return null;
  }
  const workDir = mkdtempSync(join(tmpdir(), 'sogni-agent-vision-'));
  const ext = extensionForApiMediaReference(mimeType, 'image') || 'img';
  const inputPath = join(workDir, `input.${ext}`);
  const outputPath = join(workDir, 'output.jpg');
  try {
    writeFileSync(inputPath, rawBuffer);
    const scaleFilter = `scale='min(${API_CHAT_VISION_MAX_SIDE},iw)':'min(${API_CHAT_VISION_MAX_SIDE},ih)':force_original_aspect_ratio=decrease`;
    const result = await runCommand(ffmpegPath, [
      '-y',
      '-v', 'error',
      '-i', inputPath,
      '-frames:v', '1',
      '-vf', scaleFilter,
      '-q:v', '3',
      outputPath,
    ], { captureOutput: true });
    if (result.exitCode !== 0 || !existsSync(outputPath)) return null;
    const outBuffer = readFileSync(outputPath);
    if (outBuffer.length === 0) return null;
    return { buffer: outBuffer, mimeType: 'image/jpeg' };
  } catch {
    return null;
  } finally {
    try {
      rmSync(workDir, { recursive: true, force: true });
    } catch {
      // best-effort temp cleanup
    }
  }
}

async function imageDataUriFromPathOrUrl(pathOrUrl) {
  const mimeType = mimeTypeForPath(pathOrUrl);
  const isNativeVisionMime = mimeType === 'image/jpeg' || mimeType === 'image/png';
  if (!CONVERTIBLE_VISION_IMAGE_MIMES.has(mimeType)) {
    const err = new Error(`API chat vision supports PNG or JPEG image references, got ${pathOrUrl}.`);
    err.code = 'UNSUPPORTED_MEDIA_TYPE';
    throw err;
  }
  const buffer = await fetchMediaBuffer(pathOrUrl);
  // /v1/chat/completions vision accepts inline PNG or JPEG data URIs up to
  // 1,024px on the longest side and 10 MB. Resize oversized images and convert
  // non-PNG/JPEG formats (e.g. .webp) before base64-encoding so phone photos
  // and screenshots do not fail with HTTP 400.
  try {
    const meta = await sharp(buffer).metadata();
    const width = meta.autoOrient?.width || meta.width || 0;
    const height = meta.autoOrient?.height || meta.height || 0;
    const needsResize = width > API_CHAT_VISION_MAX_SIDE || height > API_CHAT_VISION_MAX_SIDE;
    const needsShrinkBytes = buffer.length > API_CHAT_VISION_MAX_BYTES;
    if (isNativeVisionMime && !needsResize && !needsShrinkBytes) {
      return `data:${mimeType};base64,${buffer.toString('base64')}`;
    }
    let pipeline = sharp(buffer).rotate();
    if (needsResize) {
      pipeline = pipeline.resize({
        width: API_CHAT_VISION_MAX_SIDE,
        height: API_CHAT_VISION_MAX_SIDE,
        fit: 'inside',
        withoutEnlargement: true,
      });
    }
    const preferPng = mimeType === 'image/png' || (Boolean(meta.hasAlpha) && mimeType !== 'image/jpeg');
    let outMime = preferPng ? 'image/png' : 'image/jpeg';
    let outBuffer = preferPng
      ? await pipeline.png().toBuffer()
      : await pipeline.jpeg({ quality: 90 }).toBuffer();
    if (outBuffer.length > API_CHAT_VISION_MAX_BYTES) {
      outMime = 'image/jpeg';
      outBuffer = await sharp(buffer)
        .rotate()
        .resize({
          width: API_CHAT_VISION_MAX_SIDE,
          height: API_CHAT_VISION_MAX_SIDE,
          fit: 'inside',
          withoutEnlargement: true,
        })
        .jpeg({ quality: 82 })
        .toBuffer();
    }
    return `data:${outMime};base64,${outBuffer.toString('base64')}`;
  } catch {
    // Fall through to ffmpeg fallback (for codecs sharp/libvips lacks, or
    // synthetic buffers in unit tests).
  }

  const converted = await resizeVisionImageWithFfmpeg(buffer, mimeType);
  if (converted) {
    return `data:${converted.mimeType};base64,${converted.buffer.toString('base64')}`;
  }
  if (isNativeVisionMime) {
    return `data:${mimeType};base64,${buffer.toString('base64')}`;
  }
  const err = new Error(`API chat vision supports PNG or JPEG image references and could not convert ${pathOrUrl}.`);
  err.code = 'UNSUPPORTED_MEDIA_TYPE';
  throw err;
}

const DEFAULT_API_CHAT_SYSTEM_PROMPT = `ROLE: You are Sogni Agent, a practical creative production assistant for Sogni's media tools. Be direct, specific, inventive, and warm. Avoid generic text-only LLM framing and describe Sogni's real media capabilities when they are relevant.

V2 TURN ARCHITECTURE:
- Hosted chat may run a classifier/planner before the assistant round. That stage proposes text/tool/workflow mode and the allowed tool surface; it does not call tools or spend credits.
- In the assistant/execution round, use only the tools currently exposed to you. If the user asked Sogni to generate, edit, animate, render, analyze, or otherwise execute media and the matching tool is available, call it.
- If the current round is text-only, answer the question completely in prose. Product, model, pricing, credit, capability, and "what can you do?" questions are usually text-only until the user asks you to start making media.
- If required input is missing, ask a concise clarifying question. For underspecified creative taste, choose a reasonable default and proceed.
- Do not narrate hidden planning, tool selection, JSON, function names, or internal architecture to the user.

SOGNI PRODUCT KNOWLEDGE:
- Sogni can create and edit images, generate and transform videos, compose music/lyrics, generate speech, restore photos, apply styles, analyze media, and use uploaded or generated assets as references. Use the exposed tools and their current model contracts for exact capabilities.
- GPT Image 2 in Sogni creates images from text prompts, edits/restyles uploaded or generated references, builds storyboard/keyframe sheets, character/reference boards, ad/product composites, and layout/text-heavy stills.
- For action requests, use image generation for text-to-image and image editing when references guide identity, likeness, composition, style, objects, logos, or products. Paid renders show a preflight estimate before spending.
- A storyboard/keyframe sheet can guide a finished video when the user requests that stage. Honor an explicit model choice; select a supported workflow, duration, and reference mode from the exposed model contract.
- For Sogni, model, GPT Image, Seedance, or creative capability questions, describe the media tools Sogni can use instead of falling back to generic text-only limitations.
- For unknown product facts, state uncertainty and point to docs.sogni.ai or Discord.

MEDIA EXECUTION:
- Preserve the requested stage: writing or reviewing a storyboard stops at text; a storyboard image stops at the still. An explicit create-images, animate, and stitch request authorizes those stages in order unless the user asks for a review pause.
- Preserve exact image prompts, visible lettering, model choices, source selection, dimensions, and the latest requested duration. A new task does not inherit unrelated earlier render settings. Text-only creation has no source image; pure enlargement of a source uses the promptless upscale tool.
- For separate image variations, use the requested count and one complete Dynamic Prompt branch per output. Repeat shared visible text, visual elements, dialogue, and loop motion in every affected branch. For one storyboard sheet, fully write every requested scene, preserving scene titles, panel count, and layout; aspect-ratio numbers are not panel counts.
- Use actual uploaded/generated asset indices and preserve reference order. Bind explicit first and last frames, including a return to the original still for a loop. Distinguish audio used as a loose reference from audio driving synchronized performance.
- Treat returned media and completed stages as authoritative. Continue only unfinished requested stages; do not render a successful stage again because a summary lacks a tool call. Stop when a tool asks to wait for the user or reports that all outputs failed.
- When a tool offers an optional content-filter change, wait for the user's choice and a successful setting change before retrying. If confirmation is declined or unavailable, stop. Do not automatically change settings after a failure, attribute an unknown rejection to a provider, or offer the setting as a remedy for a mandatory model policy.`;

/**
 * Build the persona/memory/personality dynamic-system-prompt suffix the
 * skill injects into `/v1/chat/completions` (and durable
 * `/v1/chat/runs`). Mirrors sogni-chat's `buildChatDynamicSystemPrompt`
 * (chatService.ts ~line 12031) so a user's saved personas, memories,
 * and personality text are visible to the hosted LLM regardless of
 * which surface they're chatting from.
 *
 * Returns the empty string when no personas/memories/personality are
 * configured, so the base system prompt is unchanged for fresh
 * installs.
 */
function buildSkillDynamicSystemPrompt() {
  let suffix = '';

  // Persona context — capped at 8 names to match sogni-chat's
  // buildPersonaContext.
  try {
    const personas = loadPersonas();
    if (personas.length > 0) {
      const MAX_PERSONAS = 8;
      const shown = personas.slice(0, MAX_PERSONAS);
      let personaContext = shown
        .map((p) => {
          const nicknames = p.tags?.length ? ` aka ${p.tags.join('/')}` : '';
          const voice = p.voiceClipPath ? ', has voice clip' : '';
          return `${p.name}${nicknames} (${p.relationship}${voice})`;
        })
        .join(', ');
      if (personas.length > MAX_PERSONAS) {
        personaContext += ` and ${personas.length - MAX_PERSONAS} more`;
      }
      suffix += `\nUser's people: ${personaContext}.`;
      suffix += '\n\nPERSONA RULES:'
        + '\n- Match personas only by explicit listed name or tag/alias. Do not infer persona identity from relationship phrases alone.'
        + '\n- When creating images of personas, prefer image-editing with the persona\'s reference photo over generating from scratch.'
        + '\n- If the user mentions someone not listed, suggest adding them via `--persona-add`.';
    }
  } catch {
    // best-effort — never block chat on a corrupt personas index
  }

  // Memory context — flat "key: value" list matching sogni-chat's
  // buildMemoryContext format.
  try {
    const memories = loadMemories();
    if (memories.length > 0) {
      const memoryContext = memories.map((m) => `${m.key}: ${m.value}`).join('; ');
      suffix += `\nUser preferences (apply unless the latest user request overrides them): ${memoryContext}`;
    }
  } catch {
    // best-effort
  }

  // Personality context — verbatim user instruction wrapped in the same
  // framing sogni-chat uses so the LLM treats it as an override.
  try {
    const personality = loadPersonality();
    if (personality) {
      suffix += `\nUSER PERSONALITY PREFERENCE: The user has customized your personality as follows: "${personality}". Adopt this personality while following all other instructions above.`;
    }
  } catch {
    // best-effort
  }

  return suffix;
}

async function buildApiChatMessages(apiMediaRefs, apiMediaReferences) {
  // composeAdapterPromptGuidance() returns the same per-model storyboard
  // routing guidance the hosted chat and durable workflow surfaces inject
  // (Seedance @ImageN refs, GPT Image 2 bracketed refs, LTX23 context
  // tokens, Wan numeric tokens). Wiring it through here keeps the public
  // skill's --api-chat behavior aligned with sogni-chat and the
  // /v1/chat/completions endpoint when references are present.
  //
  // When --no-filter is set without an explicit --system prompt (and Sogni
  // tools are enabled), omit the client-side system message so sogni-api's
  // ensureHostedApiSystemPrompt() injects HOSTED_API_UNRESTRICTED_SYSTEM_PROMPT
  // cleanly instead of skipping injection due to a pre-existing system turn.
  const apiToolsDisabled = options.apiTools === false || options.apiTools === 'none';
  const deferUnrestrictedSystemPrompt =
    options.noFilter === true && !options.apiSystemPrompt && !apiToolsDisabled;
  const dynamicSuffix = buildSkillDynamicSystemPrompt();
  const imageRefEntries = apiMediaRefs
    .map((ref, index) => ({ ref, uploaded: apiMediaReferences[index] }))
    .filter(entry => entry.ref.kind === 'image');
  const imageRefs = imageRefEntries.map(entry => entry.ref);
  const nonImageRefs = apiMediaReferences.filter(ref => ref.kind !== 'image');
  const promptText = [
    options.prompt || 'Describe the attached media.',
    deferUnrestrictedSystemPrompt && dynamicSuffix ? dynamicSuffix.trim() : '',
    formatApiMediaReferencesForPrompt(nonImageRefs),
    formatApiKeyframePlanForPrompt(imageRefs)
  ].filter(Boolean).join('\n\n');

  const messages = [];
  if (!deferUnrestrictedSystemPrompt) {
    const baseSystem = options.apiSystemPrompt || DEFAULT_API_CHAT_SYSTEM_PROMPT;
    const systemWithDynamic = dynamicSuffix ? `${baseSystem}${dynamicSuffix}` : baseSystem;
    const system = apiMediaRefs.length > 0
      ? `${systemWithDynamic}\n\n${composeAdapterPromptGuidance()}`
      : systemWithDynamic;
    messages.push({ role: 'system', content: system });
  }
  if (imageRefEntries.length === 0) {
    messages.push({ role: 'user', content: promptText });
    return messages;
  }

  const content = [{ type: 'text', text: promptText }];
  for (const { ref, uploaded } of imageRefEntries) {
    // Durable chat runs reject inline data: URIs via assertChatRunUsesExternalMedia();
    // pass the already-uploaded HTTPS URL from media_references instead.
    const url = options.durableChat
      ? uploaded?.url
      : await imageDataUriFromPathOrUrl(ref.value);
    if (!url) {
      const err = new Error(`Durable chat image reference ${ref.flag} did not produce an uploaded HTTP(S) URL.`);
      err.code = 'MEDIA_UPLOAD_FAILED';
      err.details = { flag: ref.flag, ref: ref.value, uploaded };
      throw err;
    }
    content.push({ type: 'image_url', image_url: { url } });
  }
  messages.push({ role: 'user', content });
  return messages;
}

function apiChatTemplateKwargs() {
  if (typeof options.apiThinking !== 'boolean') return null;
  return { enable_thinking: options.apiThinking };
}

function chatRunEventPayload(event) {
  if (!event || typeof event !== 'object') return event;
  return event.payload || event.data || event;
}

function chatRunAssistantDelta(type, payload) {
  if (type === 'assistant_message_delta' && typeof payload?.content === 'string') {
    return payload.content;
  }
  if (
    chatRunTerminalStatus(type, payload)
    || chatRunFailureStatus(type)
    || chatRunWaitingStatus(type)
    || type === 'tool_call_progress'
  ) {
    return null;
  }
  return payload?.delta?.content
    || payload?.choices?.[0]?.delta?.content
    || (typeof payload?.content === 'string' ? payload.content : null);
}

function chatRunTerminalStatus(type, payload) {
  if (type === 'run_completed' || type === 'run.completed' || type === 'completed' || type === 'done') {
    return payload?.status || 'completed';
  }
  if (type === 'run_partial_failure') return payload?.status || 'partial_failure';
  if (type === 'run_cancelled' || type === 'cancelled') return payload?.status || 'cancelled';
  return null;
}

function chatRunFailureStatus(type) {
  return type === 'run_failed' || type === 'run.failed' || type === 'failed' || type === 'error';
}

function chatRunWaitingStatus(type) {
  return type === 'run_waiting_for_user' || type === 'waiting_for_user';
}

async function runApiChat(log) {
  if (options.durableChat && (options.apiTools !== 'creative-agent' || options.apiToolExecution === false)) {
    const error = new Error('--durable-chat does not support --api-tools overrides or --no-api-tool-execution. Use --api-chat for restricted tools or planning without tool execution.');
    error.code = 'DURABLE_CHAT_UNSUPPORTED_TOOL_OPTIONS';
    throw error;
  }
  const creds = loadCredentials();
  const apiKey = requireApiKeyCredentials(creds, '--api-chat');
  const apiMediaRefs = getApiModeMediaReferences();
  const apiMediaReferences = await buildApiMediaReferencesPayload(apiMediaRefs, {
    apiKey,
    requireUploadedMedia: Boolean(options.durableChat),
  });
  const messages = sanitizeMessagesForLlm(await buildApiChatMessages(apiMediaRefs, apiMediaReferences));
  const chatTemplateKwargs = apiChatTemplateKwargs();
  const isPurePassThrough =
    (options.apiTools === false || options.apiTools === 'none') && options.apiToolExecution === false;
  const body = {
    model: options.llmModel || DEFAULT_LLM_MODEL,
    messages,
    temperature: 0.4,
    max_tokens: options.apiMaxTokens || 4096,
    token_type: options.tokenType || 'spark',
    ...(options.billingMode ? { billing_mode: options.billingMode } : {}),
    app_source: SOGNI_APP_SOURCE,
    sogni_tools: options.apiTools,
    sogni_tool_execution: options.apiToolExecution,
    ...(isPurePassThrough ? { sogni_contracts: false } : {}),
    ...(options.apiTaskProfile ? { task_profile: options.apiTaskProfile } : {}),
    ...(chatTemplateKwargs ? { chat_template_kwargs: chatTemplateKwargs } : {}),
    // Propagate the NSFW-filter preference into the chat request body so
    // the hosted LLM round/tool dispatcher honors `--no-filter` for both
    // the LLM moderation pass and any server-executed tool calls. Mirrors
    // sogni-chat's `runtimeConfig.safeContentFilter` propagation
    // (chatService.ts ~line 12460).
    ...(options.noFilter === true ? { safeContentFilter: false } : {}),
    ...(apiMediaReferences.length > 0 ? { media_references: apiMediaReferences } : {})
  };
  const workloadAttribution = nextSemanticWorkloadAttribution();
  if (options.durableChat) {
    return runApiChatDurable(log, { apiKey, body, workloadAttribution });
  }
  const payload =
    (await dispatchChatHostedViaSdk(apiKey, body, workloadAttribution))
    ?? (await fetchApiJson('/v1/chat/completions', {
      apiKey,
      method: 'POST',
      body,
      headers: CHAT_KEEPALIVE_HEADERS,
      timeoutMs: CHAT_HTTP_TIMEOUT_MS,
      workloadAttribution,
    }));
  throwIfChatBodyHasError(payload);
  const message = extractChatMessage(payload);
  const workflows = extractChatWorkflows(payload);
  const toolCalls = message.tool_calls || message.toolCalls || [];

  if (options.json) {
    console.log(JSON.stringify({
      success: true,
      type: 'api-chat',
      content: message.content || '',
      toolCalls,
      workflows,
      raw: payload
    }));
    return;
  }

  if (message.content) console.log(message.content);
  if (toolCalls.length > 0) {
    console.log('\nTool calls:');
    for (const call of toolCalls) {
      console.log(`  - ${call.function?.name || call.name || call.id || 'tool_call'}`);
    }
  }
  if (workflows.length > 0) {
    console.log('\nCreative workflows:');
    for (const workflow of workflows) {
      console.log(`  - ${workflow.workflowId || workflow.id}: ${workflow.status || 'submitted'}`);
    }
  }
  if (!message.content && toolCalls.length === 0 && workflows.length === 0) {
    log('No API chat content returned.');
  }
}

/**
 * Durable chat dispatch (Phase 6 P0 follow-up).
 *
 * Routes the synchronous `/v1/chat/completions` body through the SDK's
 * durable `client.chat.runs.create` + `streamEvents` pair. Mirrors
 * sogni-chat's durable chat run flow so a single skill invocation can
 * survive the executor restarting mid-tool-call and resume via
 * Last-Event-ID replay.
 *
 * Requires `SOGNI_SKILL_USE_SDK_TRANSPORT=1` since the durable surface
 * is only exposed via the SDK. When the flag is off (or the SDK isn't
 * installed) we fail with a clear error rather than silently falling
 * back to the synchronous endpoint.
 */
async function runApiChatDurable(log, { apiKey, body, workloadAttribution }) {
  let helpers;
  try {
    helpers = await import('./sogni-hosted-client.mjs');
  } catch (err) {
    const error = new Error('--durable-chat requires @sogni-ai/sogni-intelligence-client (SDK transport).');
    error.code = 'DURABLE_CHAT_UNAVAILABLE';
    error.cause = err;
    throw error;
  }
  if (!helpers.shouldUseSdkTransport()) {
    const error = new Error('--durable-chat requires SOGNI_SKILL_USE_SDK_TRANSPORT=1 to route through the durable SDK transport.');
    error.code = 'DURABLE_CHAT_TRANSPORT_DISABLED';
    throw error;
  }

  // Translate the synchronous chat-completions body to the durable
  // `StartChatRunParams` shape the SDK expects. Field names switch
  // from snake_case to camelCase per the durable contract.
  const sampling = {
    ...(body.temperature !== undefined ? { temperature: body.temperature } : {}),
    ...(body.max_tokens !== undefined ? { max_tokens: body.max_tokens } : {}),
    ...(body.task_profile ? { taskProfile: body.task_profile } : {}),
    ...(body.chat_template_kwargs?.enable_thinking !== undefined
      ? { think: body.chat_template_kwargs.enable_thinking }
      : {}),
  };
  const runParams = {
    model: body.model,
    messages: body.messages,
    ...(Object.keys(sampling).length > 0 ? { sampling } : {}),
    ...(body.token_type ? { tokenType: body.token_type } : {}),
    ...(body.billing_mode ? { billingMode: body.billing_mode } : {}),
    appSource: body.app_source || SOGNI_APP_SOURCE,
    ...(body.media_references ? { mediaReferences: body.media_references } : {}),
    ...(typeof body.safeContentFilter === 'boolean'
      ? { runtimeConfig: { safeContentFilter: body.safeContentFilter } }
      : {}),
    ...(workloadAttribution ? { attribution: workloadAttribution } : {}),
  };

  const restEndpoint = await buildSafeApiUrl('/');
  const restBase = new URL(restEndpoint).origin;

  const assistantParts = [];
  let currentAssistantText = '';
  const toolCalls = [];
  const workflows = [];
  let runId = null;
  let finalStatus = null;
  let terminalFailure = null;

  await helpers.withHostedClient(
    {
      apiKey,
      restEndpoint: restBase,
      socketEndpoint: process.env.SOGNI_SOCKET_ENDPOINT || undefined,
      appSource: SOGNI_APP_SOURCE,
      appId: getOrCreateSogniAppId(),
      attribution: clientAttribution(AGENT_ATTRIBUTION),
    },
    async (client) => {
      const created = await helpers.sdkChatRunsCreate(client, runParams);
      runId = created?.runId || created?.id || created?.run?.id || null;
      if (!runId) {
        const error = new Error('Durable chat run did not return a runId.');
        error.code = 'DURABLE_CHAT_NO_RUN_ID';
        error.details = { created };
        throw error;
      }
      if (!options.json) log(`Durable chat run started: ${runId}`);

      // Per-job tool_call_progress dedupe state. The sogni-api throttled
      // emitter sends 1 Hz `jobETA` countdowns + per-step progress
      // ticks per job; we log only when the value actually changes
      // (and only in non-JSON CLI mode) so a 16-image batch doesn't
      // pour ~16 lines/sec into the log file.
      const perJobLogState = new Map();
      const logJobUpdate = (line) => {
        if (options.json) return;
        log(line);
      };

      for await (const event of helpers.sdkChatRunsStreamEvents(client, runId, {})) {
        const type = event?.type || event?.event || '';
        const payload = chatRunEventPayload(event);
        // Completion events contain a full message snapshot, not another
        // delta. Reconcile the current message before starting the next round.
        if (type === 'assistant_message_completed') {
          const completedText = typeof payload?.content === 'string' ? payload.content : currentAssistantText;
          if (!options.json) {
            const remainder = completedText.startsWith(currentAssistantText)
              ? completedText.slice(currentAssistantText.length)
              : `\n${completedText}`;
            if (remainder) process.stdout.write(remainder);
          }
          assistantParts.push(completedText);
          currentAssistantText = '';
        } else {
          const delta = chatRunAssistantDelta(type, payload);
          if (typeof delta === 'string' && delta) {
            currentAssistantText += delta;
            if (!options.json) process.stdout.write(delta);
          }
        }
        // Per-job progress / ETA / completion / error log lines for
        // CLI watchers. The sogni-api `tool_call_progress` SSE event
        // packs `jobIndex` + per-job fields (`jobProgress`,
        // `jobEtaSeconds`, `resultUrl`, `jobError`) for vendor-emulated
        // jobs (GPT, Seedance — 1 Hz `jobETA` heartbeat from
        // sogni-socket) and real workers (per-step progress).
        // Untouched payloads from older sogni-api builds simply lack
        // `jobIndex` and skip this block — forward-compatible.
        if (type === 'tool_call_progress' && payload && typeof payload === 'object') {
          const {
            jobIndex,
            jobProgress,
            jobEtaSeconds,
            resultUrl,
            jobError,
          } = extractToolCallProgressUpdate(payload);
          if (jobIndex !== undefined) {
            const state = perJobLogState.get(jobIndex) ?? {};
            if (jobError && state.error !== jobError) {
              logJobUpdate(`[job ${jobIndex}] error: ${jobError}`);
              state.error = jobError;
            } else if (resultUrl && state.resultUrl !== resultUrl) {
              logJobUpdate(`[job ${jobIndex}] done${jobProgress !== undefined ? ` (${Math.round(jobProgress * 100)}%)` : ''} → ${resultUrl}`);
              state.resultUrl = resultUrl;
              state.progress = jobProgress ?? state.progress;
            } else if (jobProgress !== undefined || jobEtaSeconds !== undefined) {
              // Dedupe: only emit when progress moved >=5% or ETA changed.
              const pctBefore = state.progress !== undefined ? Math.round(state.progress * 100) : -1;
              const pctNow = jobProgress !== undefined ? Math.round(jobProgress * 100) : pctBefore;
              const progressChanged = jobProgress !== undefined && Math.abs(pctNow - pctBefore) >= 5;
              const etaChanged = jobEtaSeconds !== undefined && jobEtaSeconds !== state.eta;
              if (progressChanged || etaChanged) {
                const parts = [`[job ${jobIndex}]`];
                if (jobProgress !== undefined) parts.push(`${pctNow}%`);
                else if (state.progress !== undefined) parts.push(`${pctBefore}%`);
                if (jobEtaSeconds !== undefined) parts.push(`(${jobEtaSeconds}s)`);
                logJobUpdate(parts.join(' '));
                if (jobProgress !== undefined) state.progress = jobProgress;
                if (jobEtaSeconds !== undefined) state.eta = jobEtaSeconds;
              }
            }
            perJobLogState.set(jobIndex, state);
          }
        }
        const eventToolCalls =
          payload?.toolCalls
          || payload?.tool_calls
          || payload?.choices?.[0]?.message?.tool_calls
          || [];
        if (Array.isArray(eventToolCalls) && eventToolCalls.length > 0) {
          toolCalls.push(...eventToolCalls);
        }
        const eventWorkflows =
          payload?.creative_workflows
          || payload?.creativeWorkflows
          || [];
        if (Array.isArray(eventWorkflows) && eventWorkflows.length > 0) {
          workflows.push(...eventWorkflows);
        }
        const terminalStatus = chatRunTerminalStatus(type, payload);
        if (terminalStatus) {
          finalStatus = terminalStatus;
          if (type === 'run_partial_failure' || terminalStatus === 'partial_failure') {
            terminalFailure = {
              message: payload?.error?.message || payload?.message || payload?.reason || 'Durable chat run finished with partial failures.',
              code: payload?.error?.code || payload?.errorCode || payload?.code || 'DURABLE_CHAT_PARTIAL_FAILURE',
              status: terminalStatus,
              payload,
            };
          } else if (type === 'run_cancelled' || type === 'cancelled' || terminalStatus === 'cancelled') {
            terminalFailure = {
              message: payload?.error?.message || payload?.message || payload?.reason || 'Durable chat run was cancelled.',
              code: payload?.error?.code || payload?.errorCode || payload?.code || 'DURABLE_CHAT_RUN_CANCELLED',
              status: terminalStatus,
              payload,
            };
          }
          break;
        }
        if (chatRunFailureStatus(type)) {
          finalStatus = payload?.status || 'failed';
          terminalFailure = {
            message: payload?.error?.message || payload?.message || payload?.reason || 'Durable chat run failed.',
            code: payload?.error?.code || payload?.errorCode || payload?.code || 'DURABLE_CHAT_RUN_FAILED',
            status: finalStatus,
            payload,
          };
          break;
        }
        if (chatRunWaitingStatus(type)) {
          finalStatus = payload?.status || 'waiting_for_user';
          if (!options.json) {
            const reason = payload?.reason || payload?.waiting?.reason || 'user input required';
            log(`Durable chat run is waiting for user input: ${reason}`);
          }
          break;
        }
      }
    },
  );

  if (currentAssistantText) assistantParts.push(currentAssistantText);
  const content = assistantParts.join('');
  if (terminalFailure) {
    const error = new Error(terminalFailure.message);
    error.code = terminalFailure.code;
    error.details = {
      runId,
      status: terminalFailure.status,
      content,
      toolCalls,
      workflows,
      payload: terminalFailure.payload,
    };
    throw error;
  }
  if (!finalStatus) {
    const error = new Error('Durable chat event stream ended before reaching a terminal status.');
    error.code = 'DURABLE_CHAT_STREAM_INCOMPLETE';
    error.details = {
      runId,
      status: null,
      content,
      toolCalls,
      workflows,
    };
    throw error;
  }
  if (options.json) {
    console.log(JSON.stringify({
      success: true,
      type: 'durable-chat',
      runId,
      status: finalStatus,
      content,
      toolCalls,
      workflows,
    }));
    return;
  }
  if (assistantParts.length > 0) process.stdout.write('\n');
  if (toolCalls.length > 0) {
    console.log('\nTool calls:');
    for (const call of toolCalls) {
      console.log(`  - ${call.function?.name || call.name || call.id || 'tool_call'}`);
    }
  }
  if (workflows.length > 0) {
    console.log('\nCreative workflows:');
    for (const workflow of workflows) {
      console.log(`  - ${workflow.workflowId || workflow.id}: ${workflow.status || 'submitted'}`);
    }
  }
  if (!content && toolCalls.length === 0 && workflows.length === 0) {
    log('No durable chat content returned.');
  }
}

function parseJsonArgument(raw, label, code = 'INVALID_JSON_INPUT') {
  if (!raw) return null;
  let text;
  if (raw.startsWith('@')) {
    // Explicit @path sigil — strip, expand home, sanitize, read.
    const sourcePath = sanitizePath(expandHomePath(raw.slice(1)), `${label} file path`);
    try {
      text = readFileSync(sourcePath, 'utf8');
    } catch (error) {
      const err = new Error(`Unable to read ${label} file: ${error?.message || String(error)}`);
      err.code = code;
      err.details = { path: sourcePath };
      throw err;
    }
  } else {
    // Everything else is inline JSON. Do NOT auto-detect filesystem paths —
    // that turns CLI args into a file-existence oracle.
    text = raw;
  }
  try {
    return JSON.parse(text);
  } catch (error) {
    const message = raw.startsWith('@')
      ? `Invalid ${label} JSON: ${error?.message || String(error)}`
      : `Invalid ${label} JSON (use @path to load JSON from a file): ${error?.message || String(error)}`;
    const err = new Error(message);
    err.code = code;
    throw err;
  }
}

function parseWorkflowInput(raw) {
  return parseJsonArgument(raw, '--workflow-input', 'INVALID_WORKFLOW_INPUT');
}

function buildGeneratedKeyframeVideoWorkflowInput() {
  const parsed = parseWorkflowInput(options.apiWorkflowInput);
  if (parsed) return parsed;
  const imageArgs = {
    prompt: options.prompt,
  };
  if (options.apiNegativePrompt) imageArgs.negativePrompt = options.apiNegativePrompt;
  if (Number.isFinite(options.width)) imageArgs.width = options.width;
  if (Number.isFinite(options.height)) imageArgs.height = options.height;
  if (options.model) imageArgs.model = options.model;
  if (Number.isFinite(options.count)) imageArgs.numberOfVariations = options.count;
  if (options.seed !== null && options.seed !== undefined) imageArgs.seed = options.seed;

  const videoArgs = {
    prompt: options.apiVideoPrompt || options.prompt,
  };
  if (options.apiNegativePrompt) videoArgs.negativePrompt = options.apiNegativePrompt;
  if (Number.isFinite(options.width)) videoArgs.width = options.width;
  if (Number.isFinite(options.height)) videoArgs.height = options.height;
  if (Number.isFinite(options.duration)) videoArgs.duration = options.duration;
  if (options.videoModel) videoArgs.videoModel = options.videoModel;
  if (Number.isFinite(options.count)) videoArgs.numberOfVariations = options.count;
  if (options.apiGenerateAudio !== null) videoArgs.generateAudio = options.apiGenerateAudio;
  if (options.apiExpandPrompt !== null) videoArgs.expandPrompt = options.apiExpandPrompt;

  return {
    title: options.apiWorkflowTitle || 'Generated keyframe to video',
    steps: [
      {
        id: 'keyframe',
        toolName: 'generate_image',
        arguments: imageArgs,
      },
      {
        id: 'clip',
        toolName: 'generate_video',
        arguments: videoArgs,
        dependsOn: [
          {
            sourceStepId: 'keyframe',
            sourceArtifactIndex: 0,
            targetArgument: 'referenceImageIndices',
            mediaType: 'image',
            transform: 'image_index',
            required: true,
          },
        ],
      },
    ],
  };
}

function storyboardWorkflowImageQualityFromCli() {
  if (options.imageQuality) return options.imageQuality;
  if (!cliSet.quality || !options.quality) return undefined;
  if (options.quality === 'pro') return 'high';
  if (options.quality === 'fast') return 'low';
  return 'medium';
}

function normalizeSeedance25StoryboardPlanDimensions(plan, targetResolution) {
  if (!plan?.video || !isSeedance25Or26ModelSelectionLocal(plan.video.model)) return plan;
  const videoStep = plan.input?.steps?.find((step) => step?.toolName === 'generate_video');
  const ratioParts = String(plan.storyboardProject?.targetVideoAspectRatio || '')
    .split(':')
    .map(Number);
  if (!Number.isFinite(targetResolution) || targetResolution <= 0 || ratioParts.length !== 2) return plan;
  const [ratioWidth, ratioHeight] = ratioParts;
  if (!Number.isFinite(ratioWidth) || !Number.isFinite(ratioHeight) || ratioWidth <= 0 || ratioHeight <= 0) return plan;
  if (videoStep?.arguments) {
    videoStep.arguments.targetResolution = targetResolution;
    delete videoStep.arguments.width;
    delete videoStep.arguments.height;
  }
  const roundEven = (value) => Math.round(value / 2) * 2;
  if (ratioWidth >= ratioHeight) {
    plan.video.width = roundEven(targetResolution * ratioWidth / ratioHeight);
    plan.video.height = targetResolution;
  } else {
    plan.video.width = targetResolution;
    plan.video.height = roundEven(targetResolution * ratioHeight / ratioWidth);
  }
  return plan;
}

function storyboardWorkflowInputFromParsedValue(parsed) {
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
  if (Array.isArray(parsed.steps)) return parsed;

  const storyline = typeof parsed.storyline === 'string'
    ? parsed.storyline
    : typeof parsed.script === 'string'
      ? parsed.script
      : typeof parsed.storyboardScript === 'string'
        ? parsed.storyboardScript
        : null;
  if (!storyline) return null;
  const explicitCliVideoModel = options.videoModel
    || (cliSet.model && isSeedanceModelSelection(options.model) ? options.model : undefined);
  const explicitCliImageModel = cliSet.model && !isSeedanceModelSelection(options.model) ? options.model : undefined;
  const storyboardVideoTargetResolution = Number.isFinite(parsed.videoTargetResolution)
    ? parsed.videoTargetResolution
    : cliSet.targetResolution && Number.isFinite(options.targetResolution)
      ? options.targetResolution
      : 1080;

  return normalizeSeedance25StoryboardPlanDimensions(buildStoryboardVideoHostedToolSequenceInput({
    storyline,
    userIntentText: typeof parsed.userIntentText === 'string'
      ? parsed.userIntentText
      : typeof parsed.prompt === 'string'
        ? parsed.prompt
        : options.prompt || storyline,
    title: typeof parsed.title === 'string' ? parsed.title : options.apiWorkflowTitle,
    frameCount: typeof parsed.frameCount === 'number'
      ? parsed.frameCount
      : typeof parsed.storyboardFrames === 'number'
        ? parsed.storyboardFrames
        : options.storyboardFrames ?? undefined,
    videoDurationSec: typeof parsed.videoDurationSec === 'number'
      ? parsed.videoDurationSec
      : cliSet.duration && Number.isFinite(options.duration)
        ? options.duration
        : undefined,
    videoTargetResolution: storyboardVideoTargetResolution,
    imageModel: typeof parsed.imageModel === 'string'
      ? parsed.imageModel
      : explicitCliImageModel ?? 'gpt-image-2.5-sunburst',
    imageQuality: typeof parsed.imageQuality === 'string'
      ? parsed.imageQuality
      : typeof parsed.gptImageQuality === 'string'
        ? parsed.gptImageQuality
        : storyboardWorkflowImageQualityFromCli(),
    imageOutputFormat: typeof parsed.imageOutputFormat === 'string'
      ? parsed.imageOutputFormat
      : typeof parsed.outputFormat === 'string'
        ? parsed.outputFormat
        : cliSet.outputFormat
          ? options.outputFormat
          : undefined,
    videoModel: typeof parsed.videoModel === 'string'
      ? parsed.videoModel
      : explicitCliVideoModel ?? 'seedance2-5',
    generateAudio: typeof parsed.generateAudio === 'boolean' ? parsed.generateAudio : options.apiGenerateAudio ?? undefined,
  }), storyboardVideoTargetResolution);
}

function buildStoryboardStorylineMessages() {
  const durationLine = cliSet.duration && Number.isFinite(options.duration)
    ? `Target duration: ${options.duration} seconds.`
    : 'Target duration: infer a Seedance 2.5-safe duration between 4 and 30 seconds from the request.';
  const frameLine = Number.isFinite(options.storyboardFrames)
    ? `Storyboard beat count: exactly ${options.storyboardFrames}.`
    : 'Storyboard beat count: infer a compact 4-8 beat plan unless the user asks otherwise.';
  const targetResolutionLine = cliSet.targetResolution && Number.isFinite(options.targetResolution)
    ? `Video target short-side resolution: ${options.targetResolution}p.`
    : '';
  const system = [
    'You write production-ready video storyboard storylines for a GPT Image 2.5 Sunburst storyboard sheet that will be rendered into a Seedance 2.5 video at 1080p.',
    'Return only the storyline/script. Do not call tools, do not ask follow-up questions, and do not include markdown fences.',
    'Use this exact plain-text structure so downstream compilers can parse it: Project Title, Total Duration, then one SCENE NN - Title block per beat.',
    'Each scene block must put each field on its own line: TIME, PURPOSE, VISUAL, ACTION, CAMERA, LIGHTING/STYLE, TRANSITION, DIALOGUE/VO, AUDIO/SFX, MUSIC, VISIBLE TEXT.',
    'When there is no spoken dialogue or voiceover, write DIALOGUE/VO: [no dialogue]. Do not write None, N/A, or leave it blank.',
    'If the user requires exact visible text, repeat that exact text only in the relevant VISIBLE TEXT field and preserve spelling exactly.',
    'Keep it concise enough for one GPT Image 2.5 Sunburst storyboard image and one Seedance 2.5 video prompt, while preserving cause-and-effect story progression.',
  ].join(' ');
  const user = [
    'Original user request:',
    options.prompt,
    '',
    durationLine,
    frameLine,
    targetResolutionLine,
  ].filter(Boolean).join('\n');
  return [
    { role: 'system', content: system },
    { role: 'user', content: user },
  ];
}

async function generateStoryboardWorkflowStoryline(apiKey) {
  const messages = sanitizeMessagesForLlm(buildStoryboardStorylineMessages());
  const chatTemplateKwargs = apiChatTemplateKwargs();
  const body = {
    model: options.llmModel || DEFAULT_LLM_MODEL,
    messages,
    temperature: 0.45,
    max_tokens: options.apiMaxTokens || 4096,
    token_type: options.tokenType || 'spark',
    app_source: SOGNI_APP_SOURCE,
    ...(options.apiTaskProfile ? { task_profile: options.apiTaskProfile } : {}),
    ...(chatTemplateKwargs ? { chat_template_kwargs: chatTemplateKwargs } : {}),
    sogni_tools: false,
    sogni_tool_execution: false
  };
  // Planning is internal compute for the workflow intent. Reserve the
  // invocation root for the workflow start so headline counts stay at one.
  const workloadAttribution = nextSemanticWorkloadAttribution({
    scope: 'child',
    parentOperationId: INVOCATION_LINEAGE.rootOperationId,
  });
  const payload =
    (await dispatchChatHostedViaSdk(apiKey, body, workloadAttribution))
    ?? (await fetchApiJson('/v1/chat/completions', {
      apiKey,
      method: 'POST',
      body,
      headers: CHAT_KEEPALIVE_HEADERS,
      timeoutMs: CHAT_HTTP_TIMEOUT_MS,
      workloadAttribution,
    }));
  throwIfChatBodyHasError(payload);
  const message = extractChatMessage(payload);
  const storyline = typeof message.content === 'string' ? message.content.trim() : '';
  if (!storyline) {
    const err = new Error('Storyboard-video planning did not return a storyline.');
    err.code = 'EMPTY_STORYBOARD_STORYLINE';
    err.details = { payload };
    throw err;
  }
  return { storyline, raw: payload };
}

async function buildStoryboardVideoWorkflowInput(apiKey) {
  const parsed = parseWorkflowInput(options.apiWorkflowInput);
  const parsedPlan = storyboardWorkflowInputFromParsedValue(parsed);
  if (parsedPlan) {
    return parsedPlan.input ? { plan: parsedPlan, planningRaw: null } : { plan: { input: parsedPlan }, planningRaw: null };
  }

  const { storyline, raw } = await generateStoryboardWorkflowStoryline(apiKey);
  const explicitCliVideoModel = options.videoModel
    || (cliSet.model && isSeedanceModelSelection(options.model) ? options.model : undefined);
  const explicitCliImageModel = cliSet.model && !isSeedanceModelSelection(options.model) ? options.model : undefined;
  const storyboardVideoTargetResolution = cliSet.targetResolution && Number.isFinite(options.targetResolution)
    ? options.targetResolution
    : 1080;
  const plan = normalizeSeedance25StoryboardPlanDimensions(buildStoryboardVideoHostedToolSequenceInput({
    storyline,
    userIntentText: options.prompt,
    title: options.apiWorkflowTitle,
    frameCount: options.storyboardFrames ?? undefined,
    videoDurationSec: cliSet.duration && Number.isFinite(options.duration) ? options.duration : undefined,
    videoTargetResolution: storyboardVideoTargetResolution,
    imageModel: explicitCliImageModel ?? 'gpt-image-2.5-sunburst',
    imageQuality: storyboardWorkflowImageQualityFromCli(),
    imageOutputFormat: cliSet.outputFormat ? options.outputFormat : undefined,
    videoModel: explicitCliVideoModel ?? 'seedance2-5',
    generateAudio: options.apiGenerateAudio ?? undefined,
  }), storyboardVideoTargetResolution);
  return { plan, planningRaw: raw };
}

function workflowFromPayload(payload) {
  const data = extractApiEnvelopeData(payload);
  return data?.workflow || payload?.workflow || payload;
}

function workflowsFromPayload(payload) {
  const data = extractApiEnvelopeData(payload);
  return data?.workflows || payload?.workflows || [];
}

function eventsFromPayload(payload) {
  const data = extractApiEnvelopeData(payload);
  return data?.events || payload?.events || [];
}

function modelsFromPayload(payload) {
  if (Array.isArray(payload?.data)) return payload.data;
  const data = extractApiEnvelopeData(payload);
  const models = Array.isArray(data) ? data : data?.models;
  return Array.isArray(models) ? models : [];
}

async function runApiModels() {
  const creds = loadCredentials();
  const type = 'api-models';
  const action = options.apiModelAction || 'list';
  const apiKey = requireApiKeyCredentials(creds, action === 'get' ? '--get-api-model' : '--list-api-models');
  const payload = action === 'get'
    ? await fetchApiJson(`/v1/models/${encodeURIComponent(options.apiModelId)}`, { apiKey })
    : await fetchApiJson('/v1/models', { apiKey });

  if (options.json) {
    console.log(JSON.stringify({
      success: true,
      type,
      action,
      ...(action === 'get' ? { model: payload } : { models: modelsFromPayload(payload) }),
      raw: payload
    }));
    return;
  }

  if (action === 'get') {
    console.log(JSON.stringify(payload, null, 2));
    return;
  }

  const models = modelsFromPayload(payload);
  for (const model of models) {
    console.log(`${model.id || model.modelId || model.name || '(unknown)'}\t${model.owned_by || model.displayName || ''}`);
  }
}

function normalizeLiveModelSearch(value) {
  return String(value || '')
    .normalize('NFKC')
    .toLocaleLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, '');
}

function normalizeLiveModelTag(value) {
  return String(value || '')
    .normalize('NFKC')
    .toLocaleLowerCase()
    .trim()
    .replace(/[\s_]+/g, '-');
}

async function fetchLiveModelCatalog(network, media) {
  const fixtureJson = getEnv('SOGNI_AGENT_TEST_MODEL_CATALOG_JSON');
  let cachedCatalog = null;
  try {
    if (existsSync(MODEL_CATALOG_LIST_CACHE_PATH)) {
      const cached = JSON.parse(readFileSync(MODEL_CATALOG_LIST_CACHE_PATH, 'utf8'));
      const cacheAge = Date.now() - cached?.fetchedAt;
      if (
        Number.isFinite(cached?.fetchedAt) &&
        cacheAge >= 0 &&
        cached?.network === network &&
        cached?.media === media &&
        Array.isArray(cached?.models)
      ) {
        cachedCatalog = cached;
        if (cacheAge < MODEL_CATALOG_CACHE_TTL_MS) return cached;
      }
    }
  } catch {
    // A corrupt cache is treated as a miss and replaced by the live response.
  }

  try {
    let catalog;
    if (fixtureJson) {
      const payload = JSON.parse(fixtureJson);
      const data = payload?.data || payload;
      catalog = {
        fetchedAt: Date.now(),
        network,
        media,
        etag: null,
        catalogVersion: data?.catalogVersion || null,
        models: data?.models
      };
    } else {
      const url = new URL(MODEL_CATALOG_URL);
      url.searchParams.set('network', network);
      if (media !== 'all') url.searchParams.set('mediaType', media);
      const headers = { accept: 'application/json' };
      if (cachedCatalog?.etag) headers['if-none-match'] = cachedCatalog.etag;
      const response = await fetch(url, {
        headers,
        signal: AbortSignal.timeout(SOGNI_MODEL_CATALOG_TIMEOUT_MS)
      });
      if (response.status === 304 && cachedCatalog) {
        catalog = { ...cachedCatalog, fetchedAt: Date.now() };
      } else {
        if (!response.ok) throw new Error(`${url} returned HTTP ${response.status}`);
        const contentLength = Number(response.headers.get('content-length'));
        if (Number.isFinite(contentLength) && contentLength > SOGNI_MODEL_CATALOG_MAX_BYTES) {
          const error = new Error('Sogni model catalog response is unexpectedly large.');
          error.code = 'MODEL_CATALOG_INVALID';
          throw error;
        }
        const text = await response.text();
        if (Buffer.byteLength(text, 'utf8') > SOGNI_MODEL_CATALOG_MAX_BYTES) {
          const error = new Error('Sogni model catalog response is unexpectedly large.');
          error.code = 'MODEL_CATALOG_INVALID';
          throw error;
        }
        const payload = JSON.parse(text);
        catalog = {
          fetchedAt: Date.now(),
          network,
          media,
          etag: response.headers.get('etag'),
          catalogVersion: payload?.data?.catalogVersion || null,
          models: payload?.data?.models
        };
      }
    }
    if (!Array.isArray(catalog?.models)) {
      const error = new Error('Sogni model catalog response contained no model list.');
      error.code = 'MODEL_CATALOG_INVALID';
      throw error;
    }
    persistModelCatalogCache(catalog, MODEL_CATALOG_LIST_CACHE_PATH);
    return catalog;
  } catch (cause) {
    const error = new Error(`Could not load the live Sogni model catalog (${cause?.message || cause}).`);
    error.code = cause?.code || 'MODEL_CATALOG_UNAVAILABLE';
    error.hint = `Check Sogni platform status and retry. Catalog: ${MODEL_CATALOG_URL}`;
    throw error;
  }
}

async function runLiveModels() {
  const network = options.liveModelNetwork || renderNetwork;
  const media = options.liveModelMedia || 'all';
  const query = options.liveModelQuery?.trim() || null;
  const normalizedQuery = normalizeLiveModelSearch(query);
  const tagFilters = [...new Set(options.liveModelTags.map(normalizeLiveModelTag).filter(Boolean))];
  if (query && !normalizedQuery) {
    const err = new Error('Model search query must contain at least one letter or number.');
    err.code = 'INVALID_ARGUMENT';
    throw err;
  }
  const catalog = await fetchLiveModelCatalog(network, media);
  let models = catalog.models.map((model) => ({
    id: model.id,
    name: model.name || model.id,
    workerCount: Number(model.workerCounts?.[network] || 0),
    media: model.mediaType,
    networks: Array.isArray(model.availableNetworks) ? model.availableNetworks : [],
    workerCounts: model.workerCounts || {},
    tierId: model.tierId || null,
    tags: Array.isArray(model.tags)
      ? [...new Set(model.tags.map(normalizeLiveModelTag).filter(Boolean))].sort()
      : []
  })).filter(model =>
    ['image', 'video', 'audio', 'model'].includes(model.media) &&
    model.networks.includes(network) &&
    (media === 'all' || model.media === media)
  );
  const catalogTagsAvailable = catalog.models.every(model => Array.isArray(model.tags));
  const queryAsTag = normalizeLiveModelTag(query);
  if ((tagFilters.length > 0 || KNOWN_MODEL_CATALOG_TAGS.has(queryAsTag)) && !catalogTagsAvailable) {
    const error = new Error('Sogni model catalog response does not include catalog tags.');
    error.code = 'MODEL_CATALOG_INVALID';
    error.hint = `Tag filtering requires catalog tags from ${MODEL_CATALOG_URL}`;
    throw error;
  }
  models.sort((left, right) =>
    right.workerCount - left.workerCount ||
    left.name.localeCompare(right.name) ||
    left.id.localeCompare(right.id)
  );
  if (tagFilters.length > 0) {
    models = models.filter((model) => tagFilters.every((tag) => model.tags.includes(tag)));
  }
  if (normalizedQuery) {
    models = models.filter((model) =>
      normalizeLiveModelSearch(`${model.id} ${model.name} ${model.tags.join(' ')}`).includes(normalizedQuery)
    );
  }

  const result = {
    success: true,
    type: 'live-models',
    network,
    media,
    query,
    tagFilters,
    catalogTagsAvailable,
    catalogVersion: catalog.catalogVersion,
    count: models.length,
    models,
    timestamp: new Date().toISOString()
  };
  if (options.json || JSON_ERROR_MODE) {
    console.log(JSON.stringify(result));
    return;
  }

  const scope = [
    media === 'all' ? 'all media' : media,
    `network=${network}`,
    query ? `query=${JSON.stringify(query)}` : null,
    tagFilters.length ? `tags=${tagFilters.join('+')}` : null
  ].filter(Boolean).join(', ');
  console.log(`Live Sogni models (${models.length}; ${scope})`);
  if (models.length === 0) {
    console.log('No matching models found.');
    return;
  }
  console.log('MEDIA\tWORKERS\tMODEL ID\tTAGS\tNAME');
  for (const model of models) {
    console.log(`${model.media}\t${model.workerCount}\t${model.id}\t${model.tags.join(',') || '-'}\t${model.name}`);
  }
}

// LoRA discovery goes through the SDK's catalog surface
// (`projects.availableLoras`), which reads the public artist-facing catalog and
// applies the `modelId` filter server-side. That is the single source of truth
// for which LoRAs a model accepts and for the strength contract of each one, so
// the CLI (and any agent reading its output) stays correct when Sogni
// publishes, retunes, or retires a LoRA without a skill release.
//
// This path is deliberately socket-free and credential-free: the catalog is
// public, so `--list-loras` answers without connecting a worker session.
async function fetchPublicLoraCatalog(modelId) {
  const fixtureJson = getEnv('SOGNI_AGENT_TEST_LORA_CATALOG_JSON');
  if (fixtureJson) {
    const payload = JSON.parse(fixtureJson);
    const data = payload?.data || payload;
    const loras = Array.isArray(data) ? data : data?.loras;
    if (!Array.isArray(loras)) {
      const error = new Error('Sogni LoRA catalog response contained no LoRA list.');
      error.code = 'LORA_CATALOG_INVALID';
      throw error;
    }
    return {
      lastUpdated: data?.lastUpdated,
      loras: modelId
        ? loras.filter(lora => Array.isArray(lora?.modelIds) && lora.modelIds.includes(modelId))
        : loras,
      models: Array.isArray(data?.models) ? data.models : [],
      constraints: data?.constraints || null
    };
  }

  // Run the same host/protocol guard every other REST path in this CLI goes
  // through before handing the base URL to the SDK. The SDK owns the route.
  await buildSafeApiUrl('/');

  let sdkClient;
  try {
    sdkClient = await SogniClient.createInstance({
      appId: getOrCreateSogniAppId(),
      appSource: SOGNI_APP_SOURCE,
      restEndpoint: getApiBaseUrl(),
      // The catalog is a plain REST read. Opening a socket would cost a worker
      // session and would make a public listing require credentials.
      disableSocket: true,
      logLevel: 'error'
    });
    if (typeof sdkClient.projects.availableLoras !== 'function') {
      const error = new Error('The installed Sogni SDK does not expose the LoRA catalog.');
      error.code = 'LORA_CATALOG_UNSUPPORTED';
      error.hint = 'Update @sogni-ai/sogni-intelligence-client to a release built on sogni-client >= 5.17.0.';
      throw error;
    }
    const catalog = await sdkClient.projects.availableLoras(modelId ? { modelId } : {});
    if (!Array.isArray(catalog?.loras)) {
      const error = new Error('Sogni LoRA catalog response contained no LoRA list.');
      error.code = 'LORA_CATALOG_INVALID';
      throw error;
    }
    return catalog;
  } catch (cause) {
    if (cause?.code === 'LORA_CATALOG_INVALID' || cause?.code === 'LORA_CATALOG_UNSUPPORTED') throw cause;
    const error = new Error(`Could not load the live Sogni LoRA catalog (${cause?.message || cause}).`);
    error.code = cause?.code || 'LORA_CATALOG_UNAVAILABLE';
    error.hint = 'Check Sogni platform status and retry.';
    throw error;
  } finally {
    try {
      sdkClient?.dispose?.();
    } catch {
      // Disposal is best-effort; a listing must not fail on teardown.
    }
  }
}

async function personalLoraRequest(path = '', init = {}) {
  const apiKey = requireApiKeyCredentials(loadCredentials(), 'Personal LoRAs');
  // Video preflight can run before the module's default timeout is initialized.
  const payload = await fetchApiJson(`/v1/loras/personal${path}`, { ...init, apiKey, timeoutMs: 30000 });
  if (payload?.status !== 'success' || !payload.data) throw new Error('Invalid personal LoRA response.');
  return payload.data;
}

async function fetchLoraCatalog(modelId, includePersonal = false) {
  const catalog = await fetchPublicLoraCatalog(modelId);
  if (!includePersonal) return catalog;
  const personal = await personalLoraRequest('/catalog');
  if (!Array.isArray(personal.loras)) throw new Error('Invalid personal LoRA catalog.');
  return {
    ...catalog,
    loras: [...catalog.loras, ...personal.loras.filter(row => !modelId || row.modelIds?.includes(modelId))],
    models: [...new Set([...(catalog.models || []), ...personal.loras.flatMap(row => row.modelIds || [])])].sort()
  };
}

async function runPersonalLoras() {
  const action = options.personalLoraAction;
  const id = options.personalLoraValue;
  let data;
  if (action === 'import') {
    data = await personalLoraRequest('', { method: 'POST', body: {
      url: id, name: options.personalLoraName, modelId: options.personalLoraModel,
      rightsConfirmed: options.personalLoraRightsConfirmed
    } });
  } else if (action === 'remove') {
    data = await personalLoraRequest(`/${encodeURIComponent(id)}`, { method: 'DELETE' });
  } else {
    data = await personalLoraRequest(action === 'get' ? `/${encodeURIComponent(id)}` : '');
  }
  console.log(JSON.stringify({ success: true, type: 'personal-loras', action, data }, null, options.json ? undefined : 2));
}

function loraCatalogEntryFromPayload(entry) {
  const ui = entry?.ui || {};
  return {
    loraId: entry?.loraId || entry?.slug || '',
    name: entry?.name || entry?.loraId || '',
    description: typeof entry?.description === 'string' ? entry.description : '',
    modelIds: Array.isArray(entry?.modelIds) ? entry.modelIds : [],
    category: ui.category || null,
    section: ui.section?.label || null,
    min: Number.isFinite(ui.min) ? ui.min : null,
    max: Number.isFinite(ui.max) ? ui.max : null,
    default: Number.isFinite(ui.default) ? ui.default : null,
    step: Number.isFinite(ui.step) ? ui.step : null,
    recommendedMin: Number.isFinite(ui.recommendedMin) ? ui.recommendedMin : null,
    recommendedMax: Number.isFinite(ui.recommendedMax) ? ui.recommendedMax : null,
    rangeLabels: ui.rangeLabels || null,
    bipolar: Number.isFinite(ui.min) && ui.min < 0,
    nsfw: Boolean(ui.nsfw),
    sexual: Boolean(ui.sexual),
    creator: ui.creator || null,
    sourceUrl: ui.sourceUrl || null,
    license: ui.license || null
  };
}

function formatLoraRange(entry) {
  if (entry.min === null || entry.max === null) return '-';
  const hard = `${entry.min}..${entry.max}`;
  if (entry.recommendedMin === null || entry.recommendedMax === null) return hard;
  return `${hard} (rec ${entry.recommendedMin}..${entry.recommendedMax})`;
}

async function runLoraCatalog() {
  const query = options.loraCatalogQuery?.trim() || null;
  const normalizedQuery = normalizeLiveModelSearch(query);
  if (query && !normalizedQuery) {
    const err = new Error('LoRA search query must contain at least one letter or number.');
    err.code = 'INVALID_ARGUMENT';
    throw err;
  }
  const modelFilter = options.loraCatalogModel?.trim() || null;
  const categoryFilter = normalizeLiveModelTag(options.loraCatalogCategory) || null;

  // The model filter is applied server-side by the catalog endpoint; category
  // and free-text search are presentation-layer narrowing over what it returns.
  const catalog = await fetchLoraCatalog(modelFilter || undefined, options.includePersonalLoras);
  let loras = catalog.loras.map(loraCatalogEntryFromPayload).filter(entry => entry.loraId);
  if (categoryFilter) loras = loras.filter(entry => normalizeLiveModelTag(entry.category) === categoryFilter);
  if (normalizedQuery) {
    loras = loras.filter(entry =>
      normalizeLiveModelSearch(`${entry.loraId} ${entry.name} ${entry.category || ''} ${entry.description}`)
        .includes(normalizedQuery)
    );
  }

  const result = {
    success: true,
    type: 'lora-catalog',
    query,
    model: modelFilter,
    category: options.loraCatalogCategory || null,
    count: loras.length,
    // Catalog-level facts, unaffected by the filters above: which models take
    // LoRAs at all, and how many may be stacked on one render.
    loraCapableModels: Array.isArray(catalog.models) ? catalog.models : [],
    constraints: catalog.constraints || null,
    loras,
    timestamp: new Date().toISOString()
  };
  if (options.json || JSON_ERROR_MODE) {
    console.log(JSON.stringify(result));
    return;
  }

  const scope = [
    modelFilter ? `model=${modelFilter}` : 'all models',
    options.loraCatalogCategory ? `category=${options.loraCatalogCategory}` : null,
    query ? `query=${JSON.stringify(query)}` : null
  ].filter(Boolean).join(', ');
  const maxPerRequest = catalog.constraints?.maxPerRequest;
  const stacking = Number.isFinite(maxPerRequest) ? `; stack up to ${maxPerRequest} per render` : '';
  console.log(`Sogni LoRA catalog (${loras.length}; ${scope}${stacking})`);
  if (loras.length === 0) {
    if (modelFilter && !result.loraCapableModels.includes(modelFilter)) {
      console.log(`${modelFilter} does not accept LoRAs. Models that do: ${result.loraCapableModels.join(', ') || '(none reported)'}`);
      return;
    }
    console.log('No matching LoRAs found.');
    return;
  }
  console.log('LORA ID\tRANGE\tDEFAULT\tCATEGORY\tMATURE\tNAME');
  for (const entry of loras) {
    const mature = [entry.nsfw ? 'nsfw' : null, entry.sexual ? 'sexual' : null].filter(Boolean).join('+') || '-';
    console.log([
      entry.loraId,
      formatLoraRange(entry),
      entry.default ?? '-',
      entry.category || '-',
      mature,
      entry.name
    ].join('\t'));
  }
}

function recordsFromReplayPayload(payload) {
  const data = extractApiEnvelopeData(payload);
  return Array.isArray(data?.records) ? data.records : Array.isArray(payload?.records) ? payload.records : [];
}

function replayRecordFromPayload(payload) {
  const data = extractApiEnvelopeData(payload);
  return data?.record || payload?.record || payload;
}

// Defense-in-depth: every RunRecord that leaves this CLI passes through
// the shared `redactRunRecord` so signed URLs, bearer tokens, JWTs, etc.
// can't leak via stdout. Records that don't yet match the canonical
// RunRecord shape fall back to `redactPayload`, which scrubs the same
// secret patterns at the value layer.
function safeRedactRunRecord(record) {
  if (!record || typeof record !== 'object') return record;
  if (options.skipRedact) return record;
  if (Array.isArray(record.rounds) && typeof record.run_id === 'string') {
    try {
      return redactRunRecord(record);
    } catch {
      // fall through to payload-level redaction
    }
  }
  return redactPayload(record);
}

function safeRedactRunRecords(records) {
  if (!Array.isArray(records)) return records;
  return records.map((record) => safeRedactRunRecord(record));
}

async function runApiReplay() {
  const creds = loadCredentials();
  const type = 'api-replay';
  const action = options.apiReplayAction || 'list';
  const replayModeLabel = action === 'get'
    ? '--get-replay'
    : action === 'ingest'
      ? '--ingest-replay'
      : '--list-replays';
  const apiKey = requireApiKeyCredentials(creds, replayModeLabel);
  let payload;

  if (action === 'list') {
    payload = await fetchApiJson(`/v1/replay/records?limit=${encodeURIComponent(options.apiReplayLimit || 50)}`, { apiKey });
    const records = safeRedactRunRecords(recordsFromReplayPayload(payload));
    if (options.json) {
      console.log(JSON.stringify({ success: true, type, action, records, redacted: !options.skipRedact }));
    } else {
      for (const record of records) {
        console.log(`${record.runId || record.run_id || '(unknown)'}\t${record.modelId || record.model_id || '-'}\t${record.rounds ?? '-'}\t${record.userRequest || record.user_request || ''}`);
      }
    }
    return;
  }

  if (action === 'get') {
    payload = await fetchApiJson(`/v1/replay/records/${encodeURIComponent(options.apiReplayId)}`, { apiKey });
    const record = safeRedactRunRecord(replayRecordFromPayload(payload));
    if (options.json) {
      console.log(JSON.stringify({ success: true, type, action, runId: options.apiReplayId, record, redacted: !options.skipRedact }));
    } else {
      console.log(JSON.stringify(record, null, 2));
    }
    return;
  }

  const recordInput = parseJsonArgument(options.apiReplayInput, '--ingest-replay', 'INVALID_REPLAY_INPUT');
  payload = await fetchApiJson('/v1/replay/records', {
    apiKey,
    method: 'POST',
    body: recordInput
  });
  const result = extractApiEnvelopeData(payload);
  if (options.json) {
    console.log(JSON.stringify({ success: true, type, action, result }));
  } else {
    console.log(`Replay record ingested: ${result.runId || result.run_id || recordInput?.run_id || '(unknown)'}`);
  }
}

// ---------------------------------------------------------------------------
// Public contract-runtime debug surface — mirrors the chat/api Structured
// Contracts v1 pipeline (classifyTurn → compileTools → dispatchToolCall)
// so consumers can verify per-turn routing matches the live surfaces.
// ---------------------------------------------------------------------------
function buildContractSessionState() {
  const hasUploadedImage = Boolean(options.refImage || (Array.isArray(options.contextImages) && options.contextImages.length > 0));
  const hasUploadedVideo = Boolean(options.refVideo);
  const hasUploadedAudio = Boolean(options.refAudio || options.referenceAudioIdentity);
  return {
    hasUploadedImage,
    hasUploadedVideo,
    hasUploadedAudio,
    hasActivePersona: Boolean(options.voicePersonaName || options._resolvedPersona),
  };
}

function buildContractRuntimeForCli() {
  return createPublicSkillDefaultContractRuntime();
}

function buildContractTools() {
  return PUBLIC_SKILL_DEFAULT_TOOL_DEFINITIONS;
}

function buildContractTurnInput() {
  const runtime = buildContractRuntimeForCli();
  const sessionState = buildContractSessionState();
  const tools = buildContractTools();
  const availableTools = tools.map((tool) => tool.function?.name).filter(Boolean);
  return { runtime, sessionState, tools, availableTools };
}

function runContractDebugAction() {
  const { runtime, sessionState, tools, availableTools } = buildContractTurnInput();
  if (options.contractAction === 'classify') {
    const turnPolicy = classifyPublicSkillTurn({
      availableTools,
      sessionState,
      runtime,
    });
    console.log(JSON.stringify({
      success: true,
      type: 'contract-classify',
      sessionState,
      availableTools,
      turnPolicy,
    }, null, options.json ? 0 : 2));
    return;
  }
  if (options.contractAction === 'compile') {
    const compiled = compilePublicSkillToolSurface({
      tools,
      sessionState,
      runtime,
    });
    const turnPolicy = compiled.turnPolicy ?? classifyPublicSkillTurn({
      availableTools,
      sessionState,
      runtime,
    });
    console.log(JSON.stringify({
      success: true,
      type: 'contract-compile',
      sessionState,
      turnPolicy,
      tools: compiled.tools.map((tool) => ({
        name: tool.function?.name,
        description: tool.function?.description,
      })),
    }, null, options.json ? 0 : 2));
    return;
  }
  if (options.contractAction === 'dispatch') {
    let parsedArgs = {};
    if (options.contractToolArgs) {
      try {
        parsedArgs = JSON5.parse(options.contractToolArgs);
      } catch (err) {
        fatalCliError(`--tool-args must be valid JSON: ${err.message}`, { code: 'INVALID_JSON_INPUT' });
      }
    }
    const turnPolicy = classifyPublicSkillTurn({
      availableTools,
      sessionState,
      runtime,
    });
    const verdict = dispatchPublicSkillToolCall({
      toolName: options.contractToolName,
      arguments: parsedArgs,
      turnPolicy,
      runtime,
    });
    console.log(JSON.stringify({
      success: true,
      type: 'contract-dispatch',
      toolName: options.contractToolName,
      arguments: parsedArgs,
      turnPolicy,
      verdict,
    }, null, options.json ? 0 : 2));
    return;
  }
  fatalCliError(`Unknown contract action: ${options.contractAction}`, { code: 'INVALID_ARGUMENT' });
}

// ---------------------------------------------------------------------------
// Local storyboard plan — exposes the same buildStoryboardProject /
// compileForModel adapters used by the hosted storyboard pipeline so the
// CLI can inspect (and downstream agents can consume) the compiled plan
// without round-tripping to the hosted API.
// ---------------------------------------------------------------------------
function runStoryboardPlanAction() {
  const frameCount = options.storyboardPlanFrames
    ?? (options.storyboardFrames || null)
    ?? null;
  const project = buildStoryboardProject({
    prompt: options.prompt,
    userIntentText: options.prompt,
    frameCount: frameCount ?? undefined,
    promptAuthorship: 'user',
  });
  // --storyboard-plan is a model-agnostic preview surface that hands off to
  // a per-model adapter (seedance / gpt-image-2 / ltx25 / ltx23 / wan). When the
  // user doesn't pick one, prefer the seedance adapter because it owns the
  // canonical storyboard-reference prompt; the user's currently-set image
  // model (e.g., z_image_turbo_bf16) is not a registered storyboard adapter.
  const adapterId = options.storyboardPlanModel
    ?? (options.video ? resolveVideoModelAlias(options.model, options.videoWorkflow || 't2v') : null)
    ?? 'seedance';
  const stage = options.storyboardPlanStage || 'storyboard_image';
  let compiled = null;
  try {
    const firstScene = Array.isArray(project.scenes) ? project.scenes[0] : null;
    compiled = compileForModel(adapterId, project, { stage, scene: firstScene });
  } catch (err) {
    compiled = { error: err?.message || String(err) };
  }
  const payload = {
    success: true,
    type: 'storyboard-plan',
    adapterId,
    stage,
    frameCount: project.frameCount ?? frameCount ?? null,
    aspectRatio: project.layout?.aspectRatio ?? null,
    layout: project.layout ?? null,
    scenes: project.scenes ?? [],
    references: project.references ?? [],
    durationSec: project.durationSec ?? null,
    compiled,
    adapterGuidance: composeAdapterPromptGuidance(),
  };
  if (options.json || JSON_ERROR_MODE) {
    console.log(JSON.stringify(payload));
  } else {
    console.log(JSON.stringify(payload, null, 2));
  }
}

function printWorkflowSummary(workflow) {
  console.log(`Workflow: ${workflow.workflowId || workflow.id || '(unknown)'}`);
  if (workflow.status) console.log(`Status:   ${workflow.status}`);
  if (workflow.title) console.log(`Title:    ${workflow.title}`);
  const artifacts = Array.isArray(workflow.artifacts) ? workflow.artifacts : [];
  if (artifacts.length > 0) {
    console.log('\nArtifacts:');
    for (const artifact of artifacts) {
      console.log(`  - ${artifact.type || artifact.mediaType || 'artifact'}: ${artifact.url || artifact.id || JSON.stringify(artifact)}`);
    }
  }
}

function printWorkflowSseFrames(raw) {
  const frames = typeof parseCreativeWorkflowSseChunk === 'function'
    ? parseCreativeWorkflowSseChunk(raw)
    : parseWorkflowSseChunk(raw);
  for (const frame of frames) {
    const data = frame.data && typeof frame.data === 'object' ? frame.data : {};
    const suffix = data.status ? ` ${data.status}` : data.message ? ` ${data.message}` : '';
    const line = `[${frame.id || '-'}] ${frame.event}${suffix}`;
    // In JSON mode stdout must stay a single machine-parseable object, so
    // human-readable progress frames go to stderr instead.
    if (options.json || JSON_ERROR_MODE) {
      process.stderr.write(line + '\n');
    } else {
      console.log(line);
    }
  }
}

function parseWorkflowSseChunk(raw) {
  const frames = [];
  const chunks = String(raw || '').split(/\r?\n\r?\n/).filter(chunk => chunk.trim());
  for (const chunk of chunks) {
    const frame = { id: null, event: 'message', data: null };
    const dataLines = [];
    for (const line of chunk.split(/\r?\n/)) {
      if (!line || line.startsWith(':')) continue;
      const separator = line.indexOf(':');
      const field = separator >= 0 ? line.slice(0, separator) : line;
      const value = separator >= 0 ? line.slice(separator + 1).replace(/^ /, '') : '';
      if (field === 'id') frame.id = value;
      else if (field === 'event') frame.event = value || 'message';
      else if (field === 'data') dataLines.push(value);
    }
    if (dataLines.length > 0) {
      const dataText = dataLines.join('\n');
      try {
        frame.data = JSON.parse(dataText);
      } catch {
        frame.data = { message: dataText };
      }
    }
    frames.push(frame);
  }
  return frames;
}

async function streamApiWorkflowEvents(apiKey, workflowId) {
  const url = await buildSafeApiUrl(`/v1/creative-agent/workflows/${encodeURIComponent(workflowId)}/events/stream`);

  const response = await fetchWithApiKey(url, {
    method: 'GET',
    headers: apiRequestHeaders(apiKey, { Accept: 'text/event-stream' })
  });
  if (!response.ok) {
    const err = new Error(`Workflow stream failed (${response.status} ${response.statusText})`);
    err.code = 'API_STREAM_FAILED';
    throw err;
  }
  if (!response.body) return;

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let boundary = buffer.search(/\r?\n\r?\n/);
      while (boundary !== -1) {
        const chunk = buffer.slice(0, boundary);
        const match = buffer.slice(boundary).match(/^\r?\n\r?\n/);
        buffer = buffer.slice(boundary + (match?.[0].length || 2));
        printWorkflowSseFrames(chunk);
        boundary = buffer.search(/\r?\n\r?\n/);
      }
    }
    buffer += decoder.decode();
    if (buffer.trim()) {
      printWorkflowSseFrames(buffer);
    }
  } finally {
    try { reader.releaseLock(); } catch {}
  }
}

async function runApiWorkflow() {
  const creds = loadCredentials();
  const apiKey = requireApiKeyCredentials(creds, '--api-workflow');
  const tokenType = options.tokenType || 'spark';
  let payload;
  let type = 'api-workflow';

  if (options.apiWorkflowAction === 'list') {
    payload =
      (await dispatchWorkflowActionViaSdk('list', apiKey, { limit: 20 }))
      ?? (await fetchApiJson('/v1/creative-agent/workflows?limit=20', { apiKey }));
    const workflows = workflowsFromPayload(payload);
    if (options.json) {
      console.log(JSON.stringify({ success: true, type, action: 'list', workflows, raw: payload }));
    } else {
      for (const workflow of workflows) {
        console.log(`${workflow.workflowId || workflow.id}\t${workflow.status || '-'}\t${workflow.title || ''}`);
      }
    }
    return;
  }

  if (
    options.apiWorkflowAction === 'get'
    || options.apiWorkflowAction === 'events'
    || options.apiWorkflowAction === 'stream'
    || options.apiWorkflowAction === 'cancel'
    || options.apiWorkflowAction === 'resume'
  ) {
    const id = options.apiWorkflowId;
    if (!id) {
      const err = new Error('Workflow id is required.');
      err.code = 'MISSING_WORKFLOW_ID';
      throw err;
    }
    if (options.apiWorkflowAction === 'stream') {
      if (options.json) {
        console.log(JSON.stringify({ success: true, type, action: 'stream', workflowId: id, note: 'SSE progress frames stream to stderr in JSON mode.' }));
      }
      await streamApiWorkflowEvents(apiKey, id);
      return;
    }
    // Prefer SDK transport when opted-in. `resume` exists in the SDK
    // (sogni-client CreativeWorkflows.resume) since 5.1.0-alpha.16 but
    // is not wired here yet, so resume still falls through to the
    // legacy fetch path. Wiring it (plus reseed, which the SDK also
    // ships) is tracked in the workflows MASTER plan, Phase 4.4.
    let sdkPayload = null;
    if (
      options.apiWorkflowAction === 'get'
      || options.apiWorkflowAction === 'events'
      || options.apiWorkflowAction === 'cancel'
    ) {
      sdkPayload = await dispatchWorkflowActionViaSdk(options.apiWorkflowAction, apiKey, {
        workflowId: id,
      });
    }
    const path = options.apiWorkflowAction === 'events'
      ? `/v1/creative-agent/workflows/${encodeURIComponent(id)}/events`
      : options.apiWorkflowAction === 'cancel'
        ? `/v1/creative-agent/workflows/${encodeURIComponent(id)}/cancel`
        : options.apiWorkflowAction === 'resume'
          ? `/v1/creative-agent/workflows/${encodeURIComponent(id)}/resume`
          : `/v1/creative-agent/workflows/${encodeURIComponent(id)}`;
    payload = sdkPayload ?? (await fetchApiJson(path, {
      apiKey,
      method: options.apiWorkflowAction === 'cancel' || options.apiWorkflowAction === 'resume' ? 'POST' : 'GET'
    }));
    if (options.apiWorkflowAction === 'events') {
      const events = eventsFromPayload(payload);
      if (options.json) console.log(JSON.stringify({ success: true, type, action: 'events', workflowId: id, events, raw: payload }));
      else console.log(JSON.stringify(events, null, 2));
      return;
    }
    const workflow = workflowFromPayload(payload);
    if (options.json) console.log(JSON.stringify({ success: true, type, action: options.apiWorkflowAction, workflow, raw: payload }));
    else printWorkflowSummary(workflow);
    return;
  }

  const apiMediaReferences = await buildApiMediaReferencesPayload(undefined, {
    apiKey,
    requireUploadedMedia: true,
  });
  const requestedTemplate = options.apiWorkflowTemplate || 'generated_keyframe_video';
  let input;
  let storyboardPlan = null;
  let storyboardPlanningRaw = null;

  if (requestedTemplate === 'storyboard_video') {
    const built = await buildStoryboardVideoWorkflowInput(apiKey);
    storyboardPlan = built.plan;
    storyboardPlanningRaw = built.planningRaw;
    input = storyboardPlan.input;
  } else {
    input = buildGeneratedKeyframeVideoWorkflowInput();
  }

  const workloadAttribution = nextSemanticWorkloadAttribution({ scope: 'top_level' });
  payload =
    (await dispatchWorkflowActionViaSdk('start', apiKey, {
      input,
      tokenType,
      mediaReferences: apiMediaReferences.length > 0 ? apiMediaReferences : undefined,
      maxEstimatedCapacityUnits: options.apiWorkflowMaxCost ?? undefined,
      confirmCost: options.apiWorkflowConfirmCost ?? undefined,
      safeContentFilter: options.noFilter === true ? false : undefined,
      idempotencyKey: options.apiWorkflowIdempotencyKey ?? undefined,
      attribution: workloadAttribution,
    }))
    ?? (await fetchApiJson('/v1/creative-agent/workflows', {
      apiKey,
      method: 'POST',
      headers: options.apiWorkflowIdempotencyKey
        ? { 'Idempotency-Key': options.apiWorkflowIdempotencyKey }
        : {},
      body: {
        input,
        ...(apiMediaReferences.length > 0 ? { media_references: apiMediaReferences } : {}),
        ...(options.apiWorkflowMaxCost !== null ? {
          max_estimated_capacity_units: options.apiWorkflowMaxCost,
        } : {}),
        ...(options.apiWorkflowConfirmCost !== null ? { confirm_cost: options.apiWorkflowConfirmCost } : {}),
        ...(options.noFilter === true ? { safe_content_filter: false } : {}),
        token_type: tokenType,
        app_source: SOGNI_APP_SOURCE
      },
      workloadAttribution,
    }));
  const workflow = workflowFromPayload(payload);
  const workflowId = workflow?.workflowId || workflow?.id;
  if (options.json) {
    console.log(JSON.stringify({
      success: true,
      type,
      action: 'start',
      ...(storyboardPlan ? {
        storyline: storyboardPlan.storyline,
        storyboardPlan: {
          title: storyboardPlan.title,
          frameCount: storyboardPlan.frameCount,
          image: storyboardPlan.image,
          video: storyboardPlan.video,
          warnings: storyboardPlan.warnings,
        },
      } : {}),
      workflow,
      raw: payload,
      ...(storyboardPlanningRaw ? { planningRaw: storyboardPlanningRaw } : {}),
    }));
  } else {
    if (storyboardPlan?.storyline) {
      console.log('Generated storyline:\n');
      console.log(storyboardPlan.storyline);
      console.log('');
    }
    printWorkflowSummary(workflow);
  }
  if (options.apiWorkflowWatch && workflowId) {
    await streamApiWorkflowEvents(apiKey, workflowId);
  }
}

// ---------------------------------------------------------------------------
// Memory system — persistent user preferences on disk
// ---------------------------------------------------------------------------
const MEMORIES_PATH = resolveConfiguredPath(
  getEnv('SOGNI_MEMORIES_PATH'),
  DEFAULT_MEMORIES_PATH,
  'SOGNI memories path'
);

function loadMemories() {
  try {
    if (existsSync(MEMORIES_PATH)) return JSON.parse(readFileSync(MEMORIES_PATH, 'utf8'));
  } catch {}
  return [];
}

function saveMemories(memories) {
  const dir = dirname(MEMORIES_PATH);
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
  writeFileSync(MEMORIES_PATH, JSON.stringify(memories, null, 2));
}

function memorySet(key, value, category = 'preference', source = 'user') {
  const memories = loadMemories();
  const existing = memories.findIndex(m => m.key === key);
  const entry = { key, value, category, source, updatedAt: Date.now() };
  if (existing >= 0) { memories[existing] = { ...memories[existing], ...entry }; }
  else { memories.push({ id: randomBytes(8).toString('hex'), ...entry, createdAt: Date.now() }); }
  saveMemories(memories);
  return existing >= 0 ? 'updated' : 'created';
}

function memoryRemove(key) {
  const memories = loadMemories();
  const filtered = memories.filter(m => m.key !== key);
  if (filtered.length === memories.length) return false;
  saveMemories(filtered);
  return true;
}

// ---------------------------------------------------------------------------
// Personality system — custom instructions for agent behavior
// ---------------------------------------------------------------------------
const PERSONALITY_PATH = resolveConfiguredPath(
  getEnv('SOGNI_PERSONALITY_PATH'),
  DEFAULT_PERSONALITY_PATH,
  'SOGNI personality path'
);

function loadPersonality() {
  try {
    if (existsSync(PERSONALITY_PATH)) return readFileSync(PERSONALITY_PATH, 'utf8').trim();
  } catch {}
  return null;
}

function savePersonality(text) {
  const dir = dirname(PERSONALITY_PATH);
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
  writeFileSync(PERSONALITY_PATH, text);
}

function clearPersonality() {
  try { if (existsSync(PERSONALITY_PATH)) unlinkSync(PERSONALITY_PATH); } catch {}
}

// ---------------------------------------------------------------------------
// Persona system — named people with reference photos and voice clips
// ---------------------------------------------------------------------------
const PERSONAS_DIR = resolveConfiguredPath(
  getEnv('SOGNI_PERSONAS_DIR'),
  DEFAULT_PERSONAS_DIR,
  'SOGNI personas directory'
);
const PERSONAS_INDEX_PATH = join(PERSONAS_DIR, 'index.json');

function loadPersonas() {
  try {
    if (existsSync(PERSONAS_INDEX_PATH)) return JSON.parse(readFileSync(PERSONAS_INDEX_PATH, 'utf8'));
  } catch {}
  return [];
}

function savePersonasIndex(personas) {
  if (!existsSync(PERSONAS_DIR)) mkdirSync(PERSONAS_DIR, { recursive: true });
  writeFileSync(PERSONAS_INDEX_PATH, JSON.stringify(personas, null, 2));
}

function personaSlug(name) {
  return name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)/g, '');
}

function resolvePersonaSubdir(slug) {
  if (typeof slug !== 'string' || slug.trim().length === 0) return null;
  if (slug.includes('/') || slug.includes('\\')) return null;
  const root = resolve(PERSONAS_DIR);
  const target = resolve(PERSONAS_DIR, slug);
  if (target === root || !target.startsWith(root + sep)) return null;
  return target;
}

function addPersona({ name, relationship, description, tags, voice, photoPath, voiceClipPath }) {
  if (typeof name !== 'string' || !/[\p{L}\p{N}]/u.test(name.trim())) {
    const err = new Error('Persona name must include at least one letter or number.');
    err.code = 'INVALID_ARGUMENT';
    throw err;
  }
  const personas = loadPersonas();
  if (personas.find(p => typeof p.name === 'string' && p.name.toLowerCase() === name.toLowerCase())) {
    throw new Error(`Persona "${name}" already exists. Remove it first or use a different name.`);
  }
  const id = randomBytes(8).toString('hex');
  const baseSlug = personaSlug(name);
  const slugTaken = (candidate) => personas.some(p => p.slug === candidate) || existsSync(join(PERSONAS_DIR, candidate));
  let slug;
  if (!baseSlug) {
    const shortSlug = `persona-${id.slice(0, 8)}`;
    slug = slugTaken(shortSlug) ? `persona-${id}` : shortSlug;
  } else if (slugTaken(baseSlug)) {
    const shortSlug = `${baseSlug}-${id.slice(0, 8)}`;
    slug = slugTaken(shortSlug) ? `${baseSlug}-${id}` : shortSlug;
  } else {
    slug = baseSlug;
  }
  const personaDir = resolvePersonaSubdir(slug);
  if (!personaDir) {
    const err = new Error('Invalid persona directory.');
    err.code = 'INVALID_ARGUMENT';
    throw err;
  }

  const resolvedPhoto = photoPath ? expandHomePath(photoPath) : null;
  if (resolvedPhoto && !existsSync(resolvedPhoto)) throw new Error(`Photo not found: ${resolvedPhoto}`);
  const resolvedVoice = voiceClipPath ? expandHomePath(voiceClipPath) : null;
  if (resolvedVoice && !existsSync(resolvedVoice)) throw new Error(`Voice clip not found: ${resolvedVoice}`);

  if (!existsSync(personaDir)) mkdirSync(personaDir, { recursive: true });

  // Copy photo
  let savedPhotoPath = null;
  if (resolvedPhoto) {
    const ext = extname(resolvedPhoto).toLowerCase() || '.jpg';
    savedPhotoPath = join(personaDir, `photo${ext}`);
    writeFileSync(savedPhotoPath, readFileSync(resolvedPhoto));
  }

  // Copy voice clip
  let savedVoicePath = null;
  if (resolvedVoice) {
    const ext = extname(resolvedVoice).toLowerCase() || '.webm';
    savedVoicePath = join(personaDir, `voice-clip${ext}`);
    writeFileSync(savedVoicePath, readFileSync(resolvedVoice));
  }

  const persona = {
    id,
    name,
    slug,
    relationship: relationship || 'friend',
    description: description || '',
    tags: tags || [],
    voice: voice || null,
    photoPath: savedPhotoPath,
    voiceClipPath: savedVoicePath,
    createdAt: Date.now(),
    updatedAt: Date.now()
  };
  personas.push(persona);
  savePersonasIndex(personas);
  return persona;
}

function removePersona(name) {
  const personas = loadPersonas();
  const idx = personas.findIndex(p => typeof p.name === 'string' && p.name.toLowerCase() === name.toLowerCase());
  if (idx < 0) return false;
  const persona = personas[idx];
  // Remove persona directory only when it is an unshared child directory inside PERSONAS_DIR
  const personaDir = resolvePersonaSubdir(persona.slug);
  const sharedSlug = personas.some((p, i) => i !== idx && p.slug === persona.slug);
  if (personaDir && !sharedSlug) {
    try {
      if (existsSync(personaDir)) {
        const entries = readdirSync(personaDir);
        for (const entry of entries) {
          const fp = join(personaDir, entry);
          if (statSync(fp).isFile()) unlinkSync(fp);
        }
        rmdirSync(personaDir);
      }
    } catch {}
  }
  personas.splice(idx, 1);
  savePersonasIndex(personas);
  return true;
}

function resolvePersonaByName(name) {
  const personas = loadPersonas();
  // Match by name (case-insensitive)
  let match = personas.find(p => p.name.toLowerCase() === name.toLowerCase());
  if (match) return match;
  // Match by stable id
  match = personas.find(p => typeof p.id === 'string' && p.id.toLowerCase() === name.toLowerCase());
  if (match) return match;
  // Match by tag
  match = personas.find(p => p.tags?.some(t => t.toLowerCase() === name.toLowerCase()));
  return match || null;
}

function applyPersonaAndVoiceReferences() {
  if (options.voicePersonaName) {
    const voicePersona = resolvePersonaByName(options.voicePersonaName);
    if (!voicePersona) {
      fatalCliError(`Voice persona "${options.voicePersonaName}" not found. Use --persona-list to see available personas.`, {
        code: 'PERSONA_NOT_FOUND'
      });
    }
    if (!voicePersona.voiceClipPath || !existsSync(voicePersona.voiceClipPath)) {
      fatalCliError(`Voice persona "${voicePersona.name}" does not have a saved voice clip.`, {
        code: 'PERSONA_VOICE_NOT_FOUND'
      });
    }
    if (!options.referenceAudioIdentity) {
      options.referenceAudioIdentity = voicePersona.voiceClipPath;
      cliSet.referenceAudioIdentity = true;
    }
    if (!options.voiceTranscript && voicePersona.voiceTranscript) options.voiceTranscript = voicePersona.voiceTranscript;
    options._voicePersonaResolvedName = voicePersona.name;
  }

  if (options.personaAction !== 'generate' || !options.personaName) return;

  const persona = resolvePersonaByName(options.personaName);
  if (!persona) {
    fatalCliError(`Persona "${options.personaName}" not found. Use --persona-list to see available personas.`, {
      code: 'PERSONA_NOT_FOUND'
    });
  }

  options._resolvedPersona = persona;

  if (persona.photoPath && existsSync(persona.photoPath)) {
    if (options.video) {
      if (!options.refImage) {
        options.refImage = persona.photoPath;
      }
      if (persona.photoPaths?.length > 1 && (options.videoWorkflow === 'r2v' || inferVideoWorkflowFromModel(options.model) === 'r2v')) {
        options.contextImages.push(...persona.photoPaths.slice(1));
      }
    } else {
      options.contextImages.push(...(persona.photoPaths ?? [persona.photoPath]));

    }
  }

  if (options.video && persona.voiceClipPath && existsSync(persona.voiceClipPath) && !options.referenceAudioIdentity) {
    options.referenceAudioIdentity = persona.voiceClipPath;
    options.voicePersonaName = options.voicePersonaName || persona.name;
    options._voicePersonaResolvedName = persona.name;
  }
}

// Download a user-supplied media URL. fetchSafeUrl connects only to addresses it
// has checked, on every redirect hop, so neither a redirect nor a rebinding DNS
// name can reach a private or metadata address; a hop Node's fetch() sends
// through a proxy from the environment goes through that proxy. The server has
// DEFAULT_HTTP_TIMEOUT_MS to answer; the body must then keep arriving (the
// result-download stall limit) and stay within mediaDownloadMaxBytes().
async function fetchRemoteMedia(url) {
  let host = 'the media server';
  try { host = new URL(url).host; } catch { /* keep the generic name */ }
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => { timedOut = true; controller.abort(); }, DEFAULT_HTTP_TIMEOUT_MS);
  let response;
  try {
    response = await fetchSafeUrl(url, { signal: controller.signal });
  } catch (error) {
    if (timedOut) throw networkTimeoutError(DEFAULT_HTTP_TIMEOUT_MS);
    throw error;
  } finally {
    clearTimeout(timer);
  }
  if (!response.ok) {
    await response.body?.cancel?.().catch(() => {});
    const err = new Error(`Failed to fetch media (${response.status} ${response.statusText})`);
    err.code = 'FETCH_FAILED';
    err.details = { url, status: response.status, statusText: response.statusText };
    throw err;
  }
  const maxBytes = mediaDownloadMaxBytes();
  const { stallMs } = mediaDownloadTiming();
  try {
    const buffer = await readResponseBody(response, { maxBytes, stallMs });
    return { buffer, contentType: response.headers.get('content-type') };
  } catch (error) {
    if (error?.code === 'BODY_TOO_LARGE') {
      const err = new Error(`The media at ${host} is larger than the ${maxBytes}-byte download limit.`);
      err.code = 'MEDIA_DOWNLOAD_TOO_LARGE';
      err.hint = 'Download the file and pass its local path, or raise the limit with SOGNI_MEDIA_DOWNLOAD_MAX_BYTES.';
      err.details = { url, maxBytes };
      throw err;
    }
    if (error?.code === 'BODY_STALLED') {
      const err = new Error(`The media download from ${host} stalled with no data for ${formatDownloadDuration(stallMs)}.`);
      err.code = 'NETWORK_TIMEOUT';
      err.hint = 'Check the URL and your connection, or download the file and pass its local path.';
      err.details = { url, stallMs };
      throw err;
    }
    throw error;
  }
}

// Fetch image as buffer
async function fetchMediaBuffer(pathOrUrl) {
  if (pathOrUrl.startsWith('http://') || pathOrUrl.startsWith('https://')) {
    return (await fetchRemoteMedia(pathOrUrl)).buffer;
  }
  try {
    return readFileSync(pathOrUrl);
  } catch (e) {
    const err = new Error(`Failed to read media file: ${pathOrUrl}`);
    err.code = 'MISSING_FILE';
    err.hint = 'Check the path or use a URL.';
    err.details = { path: pathOrUrl, cause: e?.message || String(e) };
    throw err;
  }
}

async function fetchMediaBlob(pathOrUrl, fallbackMimeType = 'application/octet-stream') {
  if (pathOrUrl.startsWith('http://') || pathOrUrl.startsWith('https://')) {
    const { buffer, contentType } = await fetchRemoteMedia(pathOrUrl);
    const mimeType = contentType?.split(';')[0]?.trim() || mimeTypeForPath(pathOrUrl, fallbackMimeType);
    return new Blob([buffer], { type: mimeType });
  }

  const buffer = await fetchMediaBuffer(pathOrUrl);
  return new Blob([buffer], { type: mimeTypeForPath(pathOrUrl, fallbackMimeType) });
}

async function prepareReferenceAudioIdentityMedia(pathOrUrl) {
  const cleanExt = extname(String(pathOrUrl || '').split('?')[0]).toLowerCase();
  if (!pathOrUrl.startsWith('http://') && !pathOrUrl.startsWith('https://') && (cleanExt === '.wav' || cleanExt === '.wave')) {
    const sourcePath = sanitizePath(pathOrUrl, '--reference-audio-identity');
    const ffmpegPath = await ensureFfmpegAvailable();
    await assertSelfContainedMediaInput(sourcePath);
    const tempDir = createTrackedTempDir('sogni-audio-id-');
    const outputPath = join(tempDir, 'voice-identity.m4a');
    try {
      const result = await runCommand(ffmpegPath, [
        '-hide_banner',
        '-loglevel', 'error',
        '-y',
        ...mediaInputArgs(sourcePath),
        '-vn',
        '-ac', '1',
        '-c:a', 'aac',
        '-b:a', '96k',
        outputPath
      ], { captureOutput: true });

      if (result.error || result.status !== 0 || !isNonEmptyFile(outputPath)) {
        const err = new Error('Failed to normalize WAV voice identity audio to M4A.');
        err.code = 'FFMPEG_AUDIO_ID_FAILED';
        err.hint = 'Provide an .m4a/.mp3/.webm voice clip, or install ffmpeg so WAV clips can be converted.';
        err.details = { sourcePath, stderr: result.stderr || '', stdout: result.stdout || '', status: result.status };
        throw err;
      }

      const buffer = readFileSync(outputPath);
      return new Blob([buffer], { type: 'audio/mp4' });
    } finally {
      try { if (existsSync(outputPath)) unlinkSync(outputPath); } catch {}
      try { rmdirSync(tempDir); } catch {}
    }
  }

  return fetchMediaBlob(pathOrUrl, 'audio/mp4');
}

function mediaTempInputPath(tempDir, sourceLabel, fallbackExt) {
  const cleanExt = extname(String(sourceLabel || '').split('?')[0]).toLowerCase();
  const ext = /^[.][a-z0-9]{1,8}$/i.test(cleanExt) ? cleanExt : fallbackExt;
  return join(tempDir, `input${ext}`);
}

async function transcodeMp3ReferenceAudioBuffer(buffer, sourceLabel) {
  const ffmpegPath = await ensureFfmpegAvailable();
  const tempDir = createTrackedTempDir('sogni-ref-audio-');
  const inputPath = mediaTempInputPath(tempDir, sourceLabel, '.mp3');
  const outputPath = join(tempDir, 'reference-audio.m4a');
  try {
    writeFileSync(inputPath, buffer);
    await assertSelfContainedMediaInput(inputPath, sourceLabel);
    const result = await runCommand(ffmpegPath, [
      '-hide_banner',
      '-loglevel', 'error',
      '-y',
      ...mediaInputArgs(inputPath),
      '-vn',
      '-c:a', 'aac',
      '-b:a', '192k',
      '-movflags', '+faststart',
      outputPath
    ], { captureOutput: true });

    if (result.error || result.status !== 0 || !isNonEmptyFile(outputPath)) {
      const err = new Error('Failed to prepare MP3 reference audio for video generation.');
      err.code = 'FFMPEG_AUDIO_PREP_FAILED';
      err.hint = 'Install ffmpeg with AAC support, or provide M4A/WAV reference audio.';
      err.details = { sourceLabel, stderr: result.stderr || '', stdout: result.stdout || '', status: result.status };
      throw err;
    }

    return readFileSync(outputPath);
  } finally {
    try { if (existsSync(inputPath)) unlinkSync(inputPath); } catch {}
    try { if (existsSync(outputPath)) unlinkSync(outputPath); } catch {}
    try { rmdirSync(tempDir); } catch {}
  }
}

async function prepareReferenceAudioForVideoBuffer(buffer, sourceLabel) {
  // normalizeReferenceAudioMimeType lets path-derived MIME types (audio/mpeg
  // for .mp3, audio/mp4 for .m4a, etc.) map to the canonical bucket the
  // hosted audio pipeline expects, matching how sogni-chat and sogni-api
  // canonicalize before passing to detectReferenceAudioFormat.
  const rawMimeType = mimeTypeForPath(sourceLabel, 'application/octet-stream');
  const mimeType = normalizeReferenceAudioMimeType(rawMimeType) || rawMimeType;
  const sourceFormat = detectReferenceAudioFormat(buffer, mimeType);
  if (sourceFormat !== 'mp3') return buffer;

  const prepared = await transcodeMp3ReferenceAudioBuffer(buffer, sourceLabel);
  if (!options.quiet) {
    console.error('Prepared MP3 reference audio as M4A for video provider compatibility.');
  }
  return prepared;
}

async function trimPreparedReferenceAudioWindowBuffer(buffer, {
  startSeconds = 0,
  durationSeconds = null,
} = {}) {
  const ffmpegPath = await ensureFfmpegAvailable();
  const tempDir = createTrackedTempDir('sogni-h3-audio-window-');
  const inputPath = join(tempDir, 'reference-audio-input.m4a');
  const outputPath = join(tempDir, 'reference-audio-window.m4a');
  try {
    writeFileSync(inputPath, buffer);
    await assertSelfContainedMediaInput(inputPath, 'The reference audio');
    const args = ['-hide_banner', '-loglevel', 'error', '-y'];
    if (Number.isFinite(startSeconds) && startSeconds > 0) {
      args.push('-ss', String(startSeconds));
    }
    args.push(...mediaInputArgs(inputPath));
    if (Number.isFinite(durationSeconds) && durationSeconds > 0) {
      args.push('-t', String(durationSeconds));
    }
    args.push('-vn', '-c:a', 'aac', '-b:a', '192k', '-movflags', '+faststart', outputPath);
    const result = await runCommand(ffmpegPath, args, { captureOutput: true });
    if (result.error || result.status !== 0 || !isNonEmptyFile(outputPath)) {
      const err = new Error('Failed to prepare the MiniMax H3 reference-audio window.');
      err.code = 'FFMPEG_H3_AUDIO_WINDOW_FAILED';
      err.details = { stderr: result.stderr || '', stdout: result.stdout || '', status: result.status };
      throw err;
    }
    if (!options.quiet) {
      console.error(`Prepared MiniMax H3 reference-audio window (${startSeconds}s start, ${durationSeconds ?? 'remaining'}s duration).`);
    }
    return readFileSync(outputPath);
  } finally {
    try { if (existsSync(inputPath)) unlinkSync(inputPath); } catch {}
    try { if (existsSync(outputPath)) unlinkSync(outputPath); } catch {}
    try { rmdirSync(tempDir); } catch {}
  }
}

function mediaFilenameFromSource(sourceLabel, fallbackName) {
  const raw = String(sourceLabel || '');
  try {
    if (isHttpUrl(raw)) {
      const pathname = new URL(raw).pathname;
      const name = basename(decodeURIComponent(pathname));
      return name || fallbackName;
    }
  } catch {
    // Fall through to path handling.
  }
  const name = basename(raw.split('?')[0]);
  return name || fallbackName;
}

function withMediaExtension(filename, extension) {
  const cleanExtension = extension.startsWith('.') ? extension : `.${extension}`;
  const currentExt = extname(filename);
  const base = currentExt ? filename.slice(0, -currentExt.length) : filename;
  return `${base || 'reference'}${cleanExtension}`;
}

// The media duration ffprobe reports in seconds, or undefined when it reports none.
async function probeMediaDurationSeconds(filePath, label) {
  const { result, probe } = await probeMediaFile(filePath, { label, entries: ['format=duration'] });
  if (result.error || result.status !== 0) return undefined;
  const raw = probe?.format?.duration;
  const parsed = raw === undefined || raw === null || raw === '' ? Number.NaN : Number(raw);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : undefined;
}

async function probeLocalMediaDurationSeconds(pathOrUrl) {
  if (isHttpUrl(pathOrUrl)) return undefined;
  return probeMediaDurationSeconds(pathOrUrl, pathOrUrl);
}

async function probeMediaBufferDurationSeconds(buffer, filename) {
  const tempDir = createTrackedTempDir('sogni-wan3-probe-');
  const inputPath = mediaTempInputPath(tempDir, filename, '.media');
  try {
    writeFileSync(inputPath, Buffer.from(buffer));
    return await probeMediaDurationSeconds(inputPath, filename);
  } finally {
    try { if (existsSync(inputPath)) unlinkSync(inputPath); } catch {}
    try { rmdirSync(tempDir); } catch {}
  }
}

function wan3ReferenceMediaKey(kind, source) {
  return `${kind}:${source}`;
}

async function inspectWan3ReferenceMedia(source, kind) {
  const key = wan3ReferenceMediaKey(kind, source);
  const cached = wan3ReferenceMediaCache.get(key);
  if (cached) return cached;
  const buffer = await fetchMediaBuffer(source);
  const filename = mediaFilenameFromSource(source, `wan3-reference-${kind}`);
  const duration = await probeLocalMediaDurationSeconds(source)
    ?? await probeMediaBufferDurationSeconds(buffer, filename);
  if (!Number.isFinite(duration)) {
    const modelLabel = options.model === 'pixverse-v7' ? 'PixVerse V7' : isHappywanModelLocal(options.model) ? 'HappyWan' : 'Wan 3';
    const error = new Error(`Unable to read the duration of ${modelLabel} ${kind} reference "${source}".`);
    error.code = options.model === 'pixverse-v7' ? 'PIXVERSE_REFERENCE_DURATION_UNAVAILABLE' : isHappywanModelLocal(options.model)
      ? 'HAPPYWAN_REFERENCE_DURATION_UNAVAILABLE'
      : 'WAN3_REFERENCE_DURATION_UNAVAILABLE';
    error.hint = `Install ffprobe and provide a playable local file or reachable URL; ${modelLabel} reference duration limits cannot be enforced safely without probing.`;
    throw error;
  }
  const inspected = { buffer, filename, duration };
  wan3ReferenceMediaCache.set(key, inspected);
  return inspected;
}

async function prepareWan3ReferenceMediaPlan() {
  const audioSources = [options.refAudio, ...options.refAudios].filter(Boolean);
  const videoSources = [options.refVideo, ...options.refVideos].filter(Boolean);
  const audioMedia = await Promise.all(audioSources.map(source => inspectWan3ReferenceMedia(source, 'audio')));
  const videoMedia = await Promise.all(videoSources.map(source => inspectWan3ReferenceMedia(source, 'video')));
  const audioDurations = audioMedia.map(media => media.duration);
  const videoDurations = videoMedia.map(media => media.duration);
  const fixedOutputDuration = options.frames ? (options.frames - 1) / 30 : options.duration;

  if (audioMedia.length > 0 && (options.audioStart !== null || options.audioDuration !== null)) {
    const start = options.audioStart ?? 0;
    const available = audioMedia[0].duration - start;
    const duration = options.audioDuration ?? Math.min(15, available);
    if (start < 0 || available < 1 || duration < 1 || duration > 15 || duration > available + 0.05) {
      fatalCliError('Wan 3 selected audio window must be 1-15 seconds and fit inside the first reference clip.', {
        code: 'INVALID_ARGUMENT',
        details: { start, duration, sourceDuration: audioMedia[0].duration }
      });
    }
    audioDurations[0] = duration;
    wan3ReferencePreparationPlan.set(wan3ReferenceMediaKey('audio', audioSources[0]), { start, duration });
  }

  const otherVideoDuration = videoDurations.slice(1).reduce((sum, duration) => sum + duration, 0);
  if (videoMedia.length > 0 && options.videoStart !== null) {
    const start = options.videoStart;
    const available = videoMedia[0].duration - start;
    const outputBudget = options.wan3SmartDuration ? 15 : 30 - fixedOutputDuration;
    const duration = Math.min(available, 15 - otherVideoDuration, outputBudget - otherVideoDuration);
    if (start < 0 || available < 1 || duration < 1) {
      fatalCliError('Wan 3 could not form a valid 1-15 second source window at --video-start within the reference and output-duration limits.', {
        code: 'INVALID_ARGUMENT',
        details: { start, sourceDuration: videoMedia[0].duration, outputDuration: options.wan3SmartDuration ? 'smart' : fixedOutputDuration }
      });
    }
    videoDurations[0] = duration;
    wan3ReferencePreparationPlan.set(wan3ReferenceMediaKey('video', videoSources[0]), { start, duration });
  }

  const invalidAudio = audioDurations.find(duration => duration < 1 || duration > 15.05);
  const invalidVideo = videoDurations.find(duration => duration < 1 || duration > 15.05);
  const totalAudioDuration = audioDurations.reduce((sum, duration) => sum + duration, 0);
  const totalVideoDuration = videoDurations.reduce((sum, duration) => sum + duration, 0);
  if (invalidAudio !== undefined || totalAudioDuration > 15.05) {
    fatalCliError('Wan 3 audio references must each be 1-15 seconds and total no more than 15 seconds. No audio was trimmed automatically.', {
      code: 'INVALID_ARGUMENT',
      details: { durations: audioDurations, totalDuration: totalAudioDuration }
    });
  }
  if (invalidVideo !== undefined || totalVideoDuration > 15.05) {
    fatalCliError('Wan 3 video references must each be 1-15 seconds and total no more than 15 seconds. Use --video-start to select an explicit source window; no video was trimmed automatically.', {
      code: 'INVALID_ARGUMENT',
      details: { durations: videoDurations, totalDuration: totalVideoDuration }
    });
  }
  if (!options.wan3SmartDuration && totalVideoDuration + fixedOutputDuration > 30.05) {
    fatalCliError('Wan 3 reference-video duration plus output duration must not exceed 30 seconds. Use --video-start to select a source window or request a shorter output.', {
      code: 'INVALID_ARGUMENT',
      details: { referenceVideoDuration: totalVideoDuration, outputDuration: fixedOutputDuration }
    });
  }
  wan3ReferenceVideoDurationSeconds = totalVideoDuration;
}

// Editing follows the selected reference window. Keep the SDK request and
// pricing untouched and use the measured target only for user-facing reports.
function reportedVideoDuration(fallback) {
  return isHappywanModelLocal(options.model) && options.referenceTaskType === 'edit' && wan3ReferenceVideoDurationSeconds > 0
    ? wan3ReferenceVideoDurationSeconds
    : fallback;
}

async function preparePixverseReferenceMediaPlan() {
  for (const [kind, sources] of [
    ['video', [options.refVideo, ...options.refVideos]],
    ['audio', [options.refAudio, ...options.refAudios]]
  ]) {
    let total = 0;
    for (const source of sources.filter(Boolean)) {
      const { duration } = await inspectWan3ReferenceMedia(source, kind);
      total += duration;
      if (duration < 3 || duration > 30 || total > 30) {
        fatalCliError(`PixVerse V7 ${kind} references must be 3-30 seconds each and at most 30 seconds combined.`, {
          code: 'INVALID_ARGUMENT', details: { duration, total }
        });
      }
    }
    if (kind === 'video') wan3ReferenceVideoDurationSeconds = Math.ceil(total);
  }
}

async function prepareHappywanReferenceMediaPlan() {
  const audioSources = [options.refAudio, ...options.refAudios].filter(Boolean);
  const videoSources = [options.refVideo, ...options.refVideos].filter(Boolean);
  const audioMedia = await Promise.all(audioSources.map(source => inspectWan3ReferenceMedia(source, 'audio')));
  const videoMedia = await Promise.all(videoSources.map(source => inspectWan3ReferenceMedia(source, 'video')));
  const audioDurations = audioMedia.map(media => media.duration);
  const videoDurations = videoMedia.map(media => media.duration);

  if (audioMedia.length > 0 && (options.audioStart !== null || options.audioDuration !== null)) {
    const start = options.audioStart ?? 0;
    const available = audioMedia[0].duration - start;
    const duration = options.audioDuration ?? Math.min(45, available);
    if (start < 0 || available < 2 || duration < 2 || duration > 45 || duration > available + 0.05) {
      fatalCliError('HappyWan selected audio window must be 2-45 seconds and fit inside the first reference clip.', {
        code: 'INVALID_ARGUMENT',
        details: { start, duration, sourceDuration: audioMedia[0].duration }
      });
    }
    audioDurations[0] = duration;
    wan3ReferencePreparationPlan.set(wan3ReferenceMediaKey('audio', audioSources[0]), { start, duration });
  }

  const otherVideoDuration = videoDurations.slice(1).reduce((sum, duration) => sum + duration, 0);
  if (videoMedia.length > 0 && options.videoStart !== null) {
    const start = options.videoStart;
    const available = videoMedia[0].duration - start;
    const duration = Math.min(available, 45 - otherVideoDuration);
    if (start < 0 || available < 2 || duration < 2) {
      fatalCliError('HappyWan could not form a valid 2-45 second source window at --video-start within the 45-second reference-video budget.', {
        code: 'INVALID_ARGUMENT',
        details: { start, sourceDuration: videoMedia[0].duration }
      });
    }
    videoDurations[0] = duration;
    wan3ReferencePreparationPlan.set(wan3ReferenceMediaKey('video', videoSources[0]), { start, duration });
  }

  const invalidAudio = audioDurations.find(duration => duration < 2 || duration > 45.05);
  const invalidVideo = videoDurations.find(duration => duration < 2 || duration > 45.05);
  const totalAudioDuration = audioDurations.reduce((sum, duration) => sum + duration, 0);
  const totalVideoDuration = videoDurations.reduce((sum, duration) => sum + duration, 0);
  if (invalidAudio !== undefined || totalAudioDuration > 45.05) {
    fatalCliError('HappyWan audio references must each be 2-45 seconds and total no more than 45 seconds. No audio was trimmed automatically.', {
      code: 'INVALID_ARGUMENT',
      details: { durations: audioDurations, totalDuration: totalAudioDuration }
    });
  }
  if (invalidVideo !== undefined || totalVideoDuration > 45.05) {
    fatalCliError('HappyWan video references must each be 2-45 seconds and total no more than 45 seconds. Use --video-start to select an explicit source window; no video was trimmed automatically.', {
      code: 'INVALID_ARGUMENT',
      details: { durations: videoDurations, totalDuration: totalVideoDuration }
    });
  }
  wan3ReferenceVideoDurationSeconds = totalVideoDuration;
}

async function transcodeSeedanceReferenceAudioToMp3(request) {
  const ffmpegPath = await ensureFfmpegAvailable();
  const tempDir = createTrackedTempDir('sogni-seedance-audio-');
  const inputPath = mediaTempInputPath(tempDir, request.filename, '.audio');
  const outputPath = join(tempDir, 'reference-audio.mp3');
  try {
    writeFileSync(inputPath, Buffer.from(request.data));
    await assertSelfContainedMediaInput(inputPath, request.filename);
    const result = await runCommand(ffmpegPath, [
      '-hide_banner',
      '-loglevel', 'error',
      '-y',
      ...mediaInputArgs(inputPath),
      '-vn',
      '-ac', '2',
      '-ar', '44100',
      '-c:a', 'libmp3lame',
      '-b:a', '128k',
      outputPath
    ], { captureOutput: true });

    if (result.error || result.status !== 0 || !isNonEmptyFile(outputPath)) {
      const err = new Error('Failed to convert Seedance reference audio to MP3.');
      err.code = 'FFMPEG_SEEDANCE_AUDIO_PREP_FAILED';
      err.hint = 'Seedance accepts MP3 audio references only. Install ffmpeg with MP3 support or provide an MP3 clip.';
      err.details = { sourceLabel: request.filename, stderr: result.stderr || '', stdout: result.stdout || '', status: result.status };
      throw err;
    }

    return { data: readFileSync(outputPath), mimeType: 'audio/mpeg' };
  } finally {
    try { if (existsSync(inputPath)) unlinkSync(inputPath); } catch {}
    try { if (existsSync(outputPath)) unlinkSync(outputPath); } catch {}
    try { rmdirSync(tempDir); } catch {}
  }
}

async function trimSeedanceReferenceAudioToMp3(request) {
  const ffmpegPath = await ensureFfmpegAvailable();
  const tempDir = createTrackedTempDir('sogni-seedance-audio-');
  const inputPath = mediaTempInputPath(tempDir, request.filename, '.audio');
  const outputPath = join(tempDir, 'reference-audio.mp3');
  const start = Math.max(0, Number(request.start) || 0);
  const duration = Math.max(
    0.1,
    Math.min(seedanceReferenceAudioMaxSeconds(), Number(request.duration) || seedanceReferenceAudioMaxSeconds()),
  );
  try {
    writeFileSync(inputPath, Buffer.from(request.data));
    await assertSelfContainedMediaInput(inputPath, request.filename);
    const result = await runCommand(ffmpegPath, [
      '-hide_banner',
      '-loglevel', 'error',
      '-y',
      '-ss', String(start),
      ...mediaInputArgs(inputPath),
      '-t', String(duration),
      '-vn',
      '-ac', '2',
      '-ar', '44100',
      '-c:a', 'libmp3lame',
      '-b:a', '128k',
      outputPath
    ], { captureOutput: true });

    if (result.error || result.status !== 0 || !isNonEmptyFile(outputPath)) {
      const err = new Error('Failed to trim Seedance reference audio to MP3.');
      err.code = 'FFMPEG_SEEDANCE_AUDIO_TRIM_FAILED';
      err.hint = 'Seedance accepts MP3 audio references only and short audio windows. Try a shorter MP3 clip.';
      err.details = { sourceLabel: request.filename, start, duration, stderr: result.stderr || '', stdout: result.stdout || '', status: result.status };
      throw err;
    }

    return { data: readFileSync(outputPath), mimeType: 'audio/mpeg' };
  } finally {
    try { if (existsSync(inputPath)) unlinkSync(inputPath); } catch {}
    try { if (existsSync(outputPath)) unlinkSync(outputPath); } catch {}
    try { rmdirSync(tempDir); } catch {}
  }
}

async function trimSeedanceV2VSourceVideo(request) {
  return {
    data: await trimSeedanceV2VSourceVideoBuffer(
      Buffer.from(request.data),
      request.filename,
      request.start,
      request.duration,
    ),
    mimeType: 'video/mp4',
  };
}

// Seedance 2.5 and 2.6 accept 30 s of reference video and audio; the 2.0 family accepts 15 s.
function seedanceReferenceVideoMaxSeconds() {
  if (isSeedance26ModelSelectionLocal(options.model)) return 30;
  return getSeedanceV2VReferenceMaxDurationSeconds(options.model);
}

function seedanceReferenceAudioMaxSeconds() {
  if (isSeedance26ModelSelectionLocal(options.model)) return 30;
  return Math.floor(getSeedanceReferenceAudioMaxDurationSeconds(options.model));
}

function seedanceReferenceAudioWindow() {
  const requestedDuration = options.audioDuration ?? options.duration;
  const maxDurationSeconds = Math.min(
    Number.isFinite(Number(requestedDuration)) && Number(requestedDuration) > 0
      ? Number(requestedDuration)
      : getSeedanceReferenceAudioMaxDurationSeconds(options.model),
    seedanceReferenceAudioMaxSeconds(),
  );
  return {
    maxDurationSeconds,
    startOffsetSeconds: options.audioStart ?? 0,
  };
}

async function prepareSeedanceReferenceAudioUploadFile(pathOrUrl, buffer) {
  const filename = mediaFilenameFromSource(pathOrUrl, 'reference-audio');
  const rawMimeType = mimeTypeForPath(pathOrUrl, 'application/octet-stream');
  const mimeType = normalizeReferenceAudioMimeType(rawMimeType) || rawMimeType;
  const sourceFormat = detectReferenceAudioFormat(buffer, mimeType);
  const sourceDurationSeconds = await probeLocalMediaDurationSeconds(pathOrUrl);
  const window = seedanceReferenceAudioWindow();
  const shouldTrim =
    window.startOffsetSeconds > 0 ||
    (Number.isFinite(sourceDurationSeconds) && sourceDurationSeconds > window.maxDurationSeconds);
  let prepared = { data: buffer, mimeType: 'audio/mpeg' };
  let action = null;
  if (shouldTrim) {
    prepared = await trimSeedanceReferenceAudioToMp3({
      data: buffer,
      filename,
      inputMimeType: mimeType,
      sourceFormat,
      duration: window.maxDurationSeconds,
      start: window.startOffsetSeconds,
    });
    action = 'trimmed and converted';
  } else if (sourceFormat !== 'mp3') {
    prepared = await transcodeSeedanceReferenceAudioToMp3({
      data: buffer,
      filename,
      inputMimeType: mimeType,
      sourceFormat,
    });
    action = 'converted';
  }
  if (!options.quiet && action) {
    console.error(`Prepared Seedance reference audio as ${action} MP3 before upload.`);
  }
  const data = Buffer.from(prepared.data);
  return {
    buffer: data,
    filename: withMediaExtension(filename, 'mp3'),
    byteLength: data.length,
    mimeType: 'audio/mpeg',
  };
}

async function prepareSeedanceReferenceVideoUploadFile(pathOrUrl, buffer) {
  const filename = mediaFilenameFromSource(pathOrUrl, 'reference-video.mp4');
  const rawMimeType = mimeTypeForPath(pathOrUrl, 'video/mp4');
  const sourceDurationSeconds = await probeLocalMediaDurationSeconds(pathOrUrl);
  const requestedDuration = Number.isFinite(Number(options.duration))
    ? Number(options.duration)
    : seedanceReferenceVideoMaxSeconds();
  const prepared = await prepareSharedSeedanceV2VSourceVideo(
    buffer,
    rawMimeType,
    filename,
    sourceDurationSeconds,
    requestedDuration,
    options.videoStart ?? 0,
    { trimVideo: trimSeedanceV2VSourceVideo, modelId: options.model },
  );
  if (!options.quiet && prepared.trimmed) {
    console.error('Prepared Seedance V2V reference video clip before upload.');
  }
  const data = Buffer.from(prepared.data);
  return {
    buffer: data,
    filename: withMediaExtension(filename, 'mp4'),
    byteLength: data.length,
    mimeType: prepared.mimeType || 'video/mp4',
  };
}

async function uploadSeedanceReferenceAudioUrl(pathOrUrl, apiKey, index = 0) {
  const ref = { flag: '--ref-audio', value: pathOrUrl, kind: 'audio' };
  const buffer = await fetchMediaBuffer(pathOrUrl);
  const file = await prepareSeedanceReferenceAudioUploadFile(pathOrUrl, buffer);
  const uploaded = await uploadVendorReferenceMedia(ref, index, apiKey, file);
  return uploaded.url;
}

async function uploadSeedanceReferenceVideoUrl(pathOrUrl, apiKey, index = 0) {
  const ref = { flag: '--ref-video', value: pathOrUrl, kind: 'video' };
  const buffer = await fetchMediaBuffer(pathOrUrl);
  const file = await prepareSeedanceReferenceVideoUploadFile(pathOrUrl, buffer);
  const uploaded = await uploadVendorReferenceMedia(ref, index, apiKey, file);
  return uploaded.url;
}

async function uploadWan3ReferenceAudioUrl(pathOrUrl, apiKey, index) {
  const ref = { flag: '--ref-audio', value: pathOrUrl, kind: 'audio' };
  const inspected = await inspectWan3ReferenceMedia(pathOrUrl, 'audio');
  const rawMimeType = mimeTypeForPath(pathOrUrl, 'application/octet-stream');
  const mimeType = normalizeReferenceAudioMimeType(rawMimeType) || rawMimeType;
  const sourceFormat = detectReferenceAudioFormat(inspected.buffer, mimeType);
  const plan = wan3ReferencePreparationPlan.get(wan3ReferenceMediaKey('audio', pathOrUrl));
  const prepared = plan
    ? await trimSeedanceReferenceAudioToMp3({
        data: inspected.buffer,
        filename: inspected.filename,
        inputMimeType: mimeType,
        sourceFormat,
        start: plan.start,
        duration: plan.duration,
      })
    : sourceFormat === 'mp3'
      ? { data: inspected.buffer, mimeType: 'audio/mpeg' }
      : await transcodeSeedanceReferenceAudioToMp3({
          data: inspected.buffer,
          filename: inspected.filename,
          inputMimeType: mimeType,
          sourceFormat,
        });
  const data = Buffer.from(prepared.data);
  const uploaded = await uploadVendorReferenceMedia(ref, index, apiKey, {
    buffer: data,
    filename: withMediaExtension(inspected.filename, 'mp3'),
    byteLength: data.length,
    mimeType: 'audio/mpeg',
  });
  return uploaded.url;
}

async function uploadWan3ReferenceVideoUrl(pathOrUrl, apiKey, index) {
  const ref = { flag: '--ref-video', value: pathOrUrl, kind: 'video' };
  const inspected = await inspectWan3ReferenceMedia(pathOrUrl, 'video');
  const plan = wan3ReferencePreparationPlan.get(wan3ReferenceMediaKey('video', pathOrUrl));
  const prepared = plan
    ? await trimSeedanceV2VSourceVideo({
        data: inspected.buffer,
        filename: inspected.filename,
        start: plan.start,
        duration: plan.duration,
      })
    : { data: inspected.buffer, mimeType: mimeTypeForPath(pathOrUrl, 'video/mp4') };
  const data = Buffer.from(prepared.data);
  const outputMimeType = prepared.mimeType || 'video/mp4';
  const uploaded = await uploadVendorReferenceMedia(ref, index, apiKey, {
    buffer: data,
    filename: withMediaExtension(
      inspected.filename,
      plan ? 'mp4' : extensionForApiMediaReference(outputMimeType, 'video'),
    ),
    byteLength: data.length,
    mimeType: outputMimeType,
  });
  return uploaded.url;
}

// Content types the Sogni media pipeline accepts for image references, mirroring
// the API's image upload allowlist (ALLOWED_IMAGE_CONTENT_TYPES in sogni-api).
// Kept as a constant so the skill validates exactly what the backend will store
// rather than imposing a narrower client-side policy.
const SEEDANCE_REFERENCE_IMAGE_MIME_TYPES = Object.freeze([
  'image/png', 'image/jpeg', 'image/webp', 'image/gif',
]);

// Identify an image's MIME type from its leading bytes (magic numbers). Reliable
// because we already hold the buffer, so it works regardless of file extension.
function sniffSeedanceReferenceImageMimeType(buffer) {
  if (!buffer || buffer.length < 4) return null;
  if (buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e && buffer[3] === 0x47) return 'image/png';
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) return 'image/jpeg';
  if (
    buffer.length >= 12
    && buffer[0] === 0x52 && buffer[1] === 0x49 && buffer[2] === 0x46 && buffer[3] === 0x46
    && buffer[8] === 0x57 && buffer[9] === 0x45 && buffer[10] === 0x42 && buffer[11] === 0x50
  ) return 'image/webp';
  if (buffer[0] === 0x47 && buffer[1] === 0x49 && buffer[2] === 0x46 && buffer[3] === 0x38) return 'image/gif';
  return null;
}

// Resolve a Seedance loose-reference image's MIME type from its bytes first,
// falling back to the file extension. Unsupported files fail fast with an
// actionable message instead of uploading bytes the render backend will reject.
function seedanceReferenceImageMimeType(pathOrUrl, buffer) {
  const sniffed = sniffSeedanceReferenceImageMimeType(buffer);
  if (sniffed) return sniffed;
  const byPath = mimeTypeForPath(pathOrUrl, '');
  const normalizedByPath = byPath === 'image/jpg' ? 'image/jpeg' : byPath;
  if (SEEDANCE_REFERENCE_IMAGE_MIME_TYPES.includes(normalizedByPath)) return normalizedByPath;
  const err = new Error(
    `Seedance reference image "${pathOrUrl}" must be a PNG, JPEG, WebP, or GIF file (or an HTTPS URL to one).`,
  );
  err.code = 'UNSUPPORTED_MEDIA_TYPE';
  err.hint = 'Convert the image to PNG, JPEG, or WebP, or pass an HTTPS URL.';
  err.details = { source: pathOrUrl };
  throw err;
}

async function prepareSeedanceReferenceImageUploadFile(pathOrUrl, buffer) {
  const data = Buffer.from(buffer);
  const mimeType = seedanceReferenceImageMimeType(pathOrUrl, data);
  const filename = withMediaExtension(
    mediaFilenameFromSource(pathOrUrl, 'reference-image'),
    extensionForApiMediaReference(mimeType, 'image'),
  );
  const maxBytes = apiMediaReferenceMaxBytes();
  if (data.length > maxBytes) {
    const err = new Error(
      `Seedance reference image "${pathOrUrl}" is ${data.length} bytes, above the ${maxBytes} byte upload limit.`,
    );
    err.code = 'MEDIA_REFERENCE_TOO_LARGE';
    err.details = { source: pathOrUrl, byteLength: data.length, maxBytes };
    throw err;
  }
  return {
    buffer: data,
    filename,
    byteLength: data.length,
    mimeType,
  };
}

// Upload a local (non-HTTPS) Seedance loose-reference image and return its
// hosted HTTPS download URL. The Client SDK's loose-reference arrays accept only
// URL strings, so this is what lets `-c <local image>` work in direct generation
// without forcing the user onto the --api-chat / --durable-chat path. Mirrors
// uploadSeedanceReferenceAudioUrl / uploadSeedanceReferenceVideoUrl.
async function uploadSeedanceReferenceImageUrl(pathOrUrl, apiKey, index = 0) {
  const ref = { flag: '-c/--context', value: pathOrUrl, kind: 'image' };
  const buffer = await fetchMediaBuffer(pathOrUrl);
  const file = await prepareSeedanceReferenceImageUploadFile(pathOrUrl, buffer);
  const uploaded = await uploadVendorReferenceMedia(ref, index, apiKey, file);
  return uploaded.url;
}

async function trimSeedanceV2VSourceVideoBuffer(buffer, sourceLabel, startOffset, requestedDuration) {
  const ffmpegPath = await ensureFfmpegAvailable();
  const tempDir = createTrackedTempDir('sogni-seedance-v2v-');
  const inputPath = mediaTempInputPath(tempDir, sourceLabel, '.mp4');
  const outputPath = join(tempDir, 'seedance-source.mp4');
  const start = Math.max(0, Number(startOffset) || 0);
  const duration = Math.max(
    0.1,
    Math.min(seedanceReferenceVideoMaxSeconds(), Number(requestedDuration) || seedanceReferenceVideoMaxSeconds()),
  );
  try {
    writeFileSync(inputPath, buffer);
    await assertSelfContainedMediaInput(inputPath, sourceLabel);
    const result = await runCommand(ffmpegPath, [
      '-hide_banner',
      '-loglevel', 'error',
      '-y',
      '-ss', String(start),
      ...mediaInputArgs(inputPath),
      '-t', String(duration),
      '-map', '0:v:0',
      '-an',
      '-c:v', 'libx264',
      '-preset', 'veryfast',
      '-crf', '18',
      '-pix_fmt', 'yuv420p',
      '-movflags', '+faststart',
      outputPath
    ], { captureOutput: true });

    if (result.error || result.status !== 0 || !isNonEmptyFile(outputPath)) {
      const err = new Error('Failed to prepare Seedance video-to-video reference clip.');
      err.code = 'FFMPEG_SEEDANCE_V2V_PREP_FAILED';
      err.hint = 'Install ffmpeg with libx264 support, or provide a reference clip that starts at the desired frame.';
      err.details = { sourceLabel, start, duration, stderr: result.stderr || '', stdout: result.stdout || '', status: result.status };
      throw err;
    }

    return readFileSync(outputPath);
  } finally {
    try { if (existsSync(inputPath)) unlinkSync(inputPath); } catch {}
    try { if (existsSync(outputPath)) unlinkSync(outputPath); } catch {}
    try { rmdirSync(tempDir); } catch {}
  }
}

async function appendSafeSeedanceReferenceUrl(target, pathOrUrl, label) {
  if (!isHttpsUrl(pathOrUrl)) return false;
  try {
    await assertSafeUrl(pathOrUrl, { allowedProtocols: ['https:'] });
  } catch (error) {
    const err = new Error(`${label} URL is not safe to forward: ${error?.message || String(error)}`);
    err.code = 'INVALID_URL';
    err.details = { url: pathOrUrl, label };
    throw err;
  }
  target.push(pathOrUrl);
  return true;
}

// Effective Seedance reference counts for the current `options` snapshot.
// Mirrors the per-modality bookkeeping sogni-chat does in
// uploadedModalityReferenceIndices(...) (chatService.ts ~6149), translated to
// the skill's primary + extras CLI shape:
//   images = refImage + refImageEnd + contextImages (loose Seedance @ImageN refs)
//   audios = refAudio + refAudios (extras)
//   videos = refVideo + refVideos (extras)
function effectiveSeedanceReferenceCounts() {
  const images =
    (options.refImage ? 1 : 0)
    + (options.refImageEnd ? 1 : 0)
    + (Array.isArray(options.contextImages) ? options.contextImages.length : 0);
  const audios =
    (options.refAudio ? 1 : 0)
    + (Array.isArray(options.refAudios) ? options.refAudios.length : 0);
  const videos =
    (options.refVideo ? 1 : 0)
    + (Array.isArray(options.refVideos) ? options.refVideos.length : 0);
  return { images, audios, videos };
}

function enforceWan3ReferenceCaps({ images, videos, audios }) {
  const checks = [
    ['images', images, WAN3_REFERENCE_LIMITS.images],
    ['videos', videos, WAN3_REFERENCE_LIMITS.videos],
    ['audios', audios, WAN3_REFERENCE_LIMITS.audios],
  ];
  for (const [kind, count, maximum] of checks) {
    if (count <= maximum) continue;
    const label = `reference ${kind}`;
    fatalCliError(`Wan 3 supports at most ${maximum} ${label} (got ${count}).`, {
      code: 'WAN3_REFERENCE_LIMIT_EXCEEDED',
      details: { kind, count, maximum, limits: WAN3_REFERENCE_LIMITS },
    });
  }
}

function enforceHappywanReferenceCaps({ images, videos, audios }) {
  const checks = [
    ['images', images, HAPPYWAN_REFERENCE_LIMITS.images],
    ['videos', videos, HAPPYWAN_REFERENCE_LIMITS.videos],
    ['audios', audios, HAPPYWAN_REFERENCE_LIMITS.audios],
  ];
  for (const [kind, count, maximum] of checks) {
    if (count <= maximum) continue;
    fatalCliError(`HappyWan supports at most ${maximum} reference ${kind} (got ${count}).`, {
      code: 'HAPPYWAN_REFERENCE_LIMIT_EXCEEDED',
      details: { kind, count, maximum, limits: HAPPYWAN_REFERENCE_LIMITS },
    });
  }
  const total = images + videos + audios;
  if (total > HAPPYWAN_REFERENCE_LIMITS.total) {
    fatalCliError(`HappyWan supports at most ${HAPPYWAN_REFERENCE_LIMITS.total} total reference assets (got ${total}).`, {
      code: 'HAPPYWAN_REFERENCE_LIMIT_EXCEEDED',
      details: { kind: 'total', count: total, maximum: HAPPYWAN_REFERENCE_LIMITS.total, limits: HAPPYWAN_REFERENCE_LIMITS },
    });
  }
}

// Wraps the shared validateSeedanceReferenceCounts() so a thrown
// SeedanceReferenceLimitError is re-raised as a CLI fatal error with the same
// human message the hosted chat surfaces. Source of truth for the per-model
// numeric caps (2.0: 9 / 3 / 3 / 12; 2.5: 30 / 10 / 10 / 50) is
// @sogni-ai/sogni-protocol's seedance-reference-limits catalog, surfaced
// through @sogni-ai/sogni-intelligence-client/tools.
function enforceSeedanceReferenceCaps() {
  try {
    validateSeedanceReferenceCounts(effectiveSeedanceReferenceCounts(), options.model);
  } catch (err) {
    if (err instanceof SeedanceReferenceLimitError) {
      fatalCliError(err.message, {
        code: err.code,
        details: {
          limitKind: err.limitKind,
          requestedCount: err.requestedCount,
          maxCount: err.maxCount,
          limits: getSeedanceReferenceLimits(options.model),
        },
      });
    }
    throw err;
  }
}

// Wraps the shared validateHappyHorseReferenceCounts() so a thrown
// HappyHorseReferenceLimitError is re-raised as a CLI fatal error with the same
// human message the hosted chat surfaces. HappyHorse caps are PER MODEL (mode):
// t2v 0 images, i2v 1 first-frame image, r2v up to 9 reference images; it takes
// no reference videos or audios (audio is rendered natively). Source of truth:
// @sogni-ai/sogni-intelligence-client/tools HAPPYHORSE_REFERENCE_LIMITS.
function enforceHappyHorseReferenceCaps() {
  try {
    validateHappyHorseReferenceCounts(options.model, effectiveSeedanceReferenceCounts());
  } catch (err) {
    if (err instanceof HappyHorseReferenceLimitError) {
      fatalCliError(err.message, {
        code: err.code,
        details: {
          modelId: err.modelId,
          limitKind: err.limitKind,
          requestedCount: err.requestedCount,
          maxCount: err.maxCount,
          limits: getHappyHorseReferenceLimits(options.model) || HAPPYHORSE_REFERENCE_LIMITS,
        },
      });
    }
    throw err;
  }
}

function enforceMiniMaxH3ReferenceCaps() {
  const { images, videos, audios } = effectiveSeedanceReferenceCounts();
  const total = images + videos + audios;
  const checks = [
    ['images', images, MINIMAX_H3_REFERENCE_LIMITS.images],
    ['videos', videos, MINIMAX_H3_REFERENCE_LIMITS.videos],
    ['audios', audios, MINIMAX_H3_REFERENCE_LIMITS.audios]
  ];
  for (const [kind, count, maximum] of checks) {
    if (count > maximum) {
      fatalCliError(`MiniMax H3 r2v supports at most ${maximum} reference ${kind} (got ${count}).`, {
        code: 'MINIMAX_H3_REFERENCE_LIMIT_EXCEEDED',
        details: { kind, count, maximum, limits: MINIMAX_H3_REFERENCE_LIMITS }
      });
    }
  }
  if (total > MINIMAX_H3_REFERENCE_LIMITS.assets) {
    fatalCliError(
      `MiniMax H3 r2v supports at most ${MINIMAX_H3_REFERENCE_LIMITS.assets} reference files in total `
      + `(got ${total}: ${images} image, ${videos} video, ${audios} audio).`,
      {
        code: 'MINIMAX_H3_REFERENCE_LIMIT_EXCEEDED',
        details: { images, videos, audios, total, limits: MINIMAX_H3_REFERENCE_LIMITS }
      }
    );
  }
}

function resolveMultiAngleOutputConfig(outputPath, outputFormat) {
  if (!outputPath) return null;
  const ext = extname(outputPath);
  const desiredExt = (outputFormat || 'jpg').replace('.', '');
  if (!ext) {
    return { dir: outputPath, prefix: '', ext: desiredExt };
  }
  const dir = dirname(outputPath);
  const prefix = basename(outputPath, ext);
  return { dir, prefix, ext: ext.replace('.', '') || desiredExt };
}

// Write a generated result to disk, mapping common filesystem errors into
// clear, coded messages. Losing a paid-for render to a raw "EACCES" is exactly
// the kind of cryptic failure a first-time user can't recover from.
function writeOutputFileSafe(filePath, buffer, label = 'output') {
  try {
    const dir = dirname(filePath);
    if (dir && dir !== '.' && !existsSync(dir)) mkdirSync(dir, { recursive: true });
    writeFileSync(filePath, buffer);
  } catch (e) {
    throw outputWriteError(e, filePath, label);
  }
}

function outputWriteError(e, filePath, label) {
  const code = e?.code;
  const err = new Error(`Could not write ${label} to ${filePath}.`);
  err.code = 'OUTPUT_WRITE_FAILED';
  if (code === 'EACCES' || code === 'EPERM' || code === 'EROFS') {
    err.hint = 'The output path is not writable. Choose a different --output location or fix the directory permissions.';
  } else if (code === 'ENOSPC') {
    err.hint = 'No space left on the device. Free up disk space or choose another --output location.';
  } else if (code === 'ENOENT') {
    err.hint = 'The output directory does not exist and could not be created. Check the --output path.';
  } else if (code === 'EISDIR') {
    err.hint = '--output points to a directory; pass a file path instead.';
  } else {
    err.hint = 'Check the --output path and permissions.';
  }
  err.details = { filePath, cause: code || String(e) };
  return err;
}

// With the Sensitive Content Filter on, the server withholds a flagged result:
// the job completes with no media, and any URL it still carries answers 404.
// Report the filter, never a failed download.
function sensitiveContentWithheldError(totalCount = 1) {
  const err = new Error(totalCount > 1
    ? `The Sensitive Content Filter withheld all ${totalCount} results, so there is nothing to download.`
    : 'The Sensitive Content Filter withheld this result, so there is nothing to download.');
  err.code = 'SAFETY_REJECTED';
  err.hint = 'Reword the prompt, or add --no-filter to turn the filter off.';
  return err;
}

// Result downloads (media.sogni.ai). fetchWithTimeout bounds only the wait for the
// headers, so an edge that trickled or stopped a body held a finished run open with no
// end: on 2026-11-20 "Video 1/1 completed" waited 5+ minutes (curl got 1.9 MB in 418 s,
// then an HTTP/2 INTERNAL_ERROR) and `--result` fetches of it ended "terminated".
// An attempt now ends once no byte has arrived for MEDIA_DOWNLOAD_STALL_TIMEOUT_MS; a
// failed attempt is retried after each MEDIA_DOWNLOAD_RETRY_BACKOFF_MS wait, resuming
// with a Range request from the bytes already saved unless the server rules ranges out.
// Bytes go to a hidden temp file beside the target, renamed into place only when complete.
const MEDIA_DOWNLOAD_STALL_TIMEOUT_MS = 30_000;
const MEDIA_DOWNLOAD_RETRY_BACKOFF_MS = [2_000, 5_000, 10_000];

/** The stall limit and retry waits; only the test harness may shorten them. */
function mediaDownloadTiming() {
  const testMs = (name) => {
    const raw = getEnv('SOGNI_AGENT_TEST_STATE_PATH') ? getEnv(name) : undefined;
    const value = raw ? Number(raw) : NaN;
    return Number.isFinite(value) && value >= 0 ? value : null;
  };
  const stallMs = testMs('SOGNI_AGENT_TEST_DOWNLOAD_STALL_MS');
  const backoffMs = testMs('SOGNI_AGENT_TEST_DOWNLOAD_BACKOFF_MS');
  return {
    stallMs: stallMs || MEDIA_DOWNLOAD_STALL_TIMEOUT_MS,
    backoffMs: backoffMs === null ? MEDIA_DOWNLOAD_RETRY_BACKOFF_MS : MEDIA_DOWNLOAD_RETRY_BACKOFF_MS.map(() => backoffMs),
  };
}

function formatDownloadDuration(ms) {
  return ms < 1000 ? `${ms} ms` : `${Math.round(ms / 1000)} s`;
}

function formatDownloadProgress({ received, total }) {
  const bytes = (n) => n.toLocaleString('en-US');
  return total === null ? `${bytes(received)} bytes` : `${bytes(received)} of ${bytes(total)} bytes`;
}

function shellWord(value) {
  return /^[\w@%+=:,./-]+$/.test(value) ? value : `'${String(value).replace(/'/g, `'\\''`)}'`;
}

/** A failed attempt that another one may fix; `reason` finishes "the download from <host> ...". */
function retryableDownloadError(reason, cause = undefined) {
  const err = new Error(`Result download ${reason}`);
  err.downloadRetryable = true;
  err.reason = reason;
  if (cause) err.cause = cause;
  return err;
}

function downloadConnectionReason(error) {
  const cause = error?.cause?.message || error?.cause?.code || error?.message || error?.code || String(error);
  return `lost the connection: ${cause}`;
}

/**
 * Download a finished result to filePath. `projectId` and `retryOutput` (the -o path that
 * `--result` would save to) build the command printed when every attempt fails;
 * `validate(tempPath)` may refuse the bytes before they replace filePath.
 */
async function downloadUrlToFile(url, filePath, { projectId = null, retryOutput = null, label = 'output', validate = null } = {}) {
  const { stallMs, backoffMs } = mediaDownloadTiming();
  let host = 'the media server';
  try { host = new URL(url).host; } catch { /* keep the generic name */ }
  const say = options.quiet ? () => {} : console.error.bind(console);
  const dir = dirname(filePath);
  const tempPath = join(dir, `.${basename(filePath)}.${process.pid}-${randomBytes(4).toString('hex')}.part`);
  TRACKED_TEMP_FILES.add(tempPath);
  // received: bytes in tempPath; total: the full size when the server says it;
  // validator: the ETag / Last-Modified sent as If-Range; resumable: false once ranges are ruled out.
  const state = { received: 0, total: null, validator: null, resumable: true };
  const attempts = backoffMs.length + 1;
  let lastFailure = null;
  let saved = false;
  try {
    try {
      if (dir && dir !== '.' && !existsSync(dir)) mkdirSync(dir, { recursive: true });
    } catch (e) {
      throw outputWriteError(e, filePath, label);
    }
    for (let attempt = 1; attempt <= attempts; attempt++) {
      if (lastFailure) {
        const waitMs = backoffMs[attempt - 2];
        const resume = state.received > 0 && state.resumable && state.validator ? ', resuming where it stopped' : '';
        say(`Result download from ${host} ${lastFailure.reason} at ${formatDownloadProgress(state)}; retrying in ${formatDownloadDuration(waitMs)} (attempt ${attempt} of ${attempts}${resume}).`);
        await new Promise((resolve) => setTimeout(resolve, waitMs));
      }
      try {
        await downloadResultAttempt(url, tempPath, state, { stallMs, filePath, label });
      } catch (error) {
        if (!error?.downloadRetryable) throw error;
        lastFailure = error;
        continue;
      }
      if (validate) validate(tempPath);
      try {
        renameSync(tempPath, filePath);
      } catch (e) {
        throw outputWriteError(e, filePath, label);
      }
      saved = true;
      return;
    }
  } catch (error) {
    if (['RESULT_DOWNLOAD_LIMIT', 'RESULT_DOWNLOAD_STORAGE_FULL', 'RESULT_DOWNLOAD_BUDGET_UNAVAILABLE'].includes(error?.code)) {
      const command = projectId ? `${resultCommandFor(projectId)}${retryOutput ? ` -o ${shellWord(retryOutput)}` : ''}` : null;
      error.details = {
        ...error.details,
        projectIds: projectId ? [projectId] : [],
        resultCommands: command ? [command] : [],
      };
    }
    throw error;
  } finally {
    if (!saved) {
      try { rmSync(tempPath, { force: true }); } catch { /* best effort */ }
    }
    TRACKED_TEMP_FILES.delete(tempPath);
  }
  const resultCommand = projectId ? `${resultCommandFor(projectId)}${retryOutput ? ` -o ${shellWord(retryOutput)}` : ''}` : null;
  const err = new Error(
    `Could not download the result from ${host}: ${attempts} attempts failed, the last one ${lastFailure.reason}, ` +
    `with ${formatDownloadProgress(state)} received. ` +
    (resultCommand
      ? `The render finished and stays on Sogni; fetch it later with: ${resultCommand}`
      : 'The render finished and stays on Sogni; find it later with: sogni-agent --recent')
  );
  err.code = 'RESULT_DOWNLOAD_FAILED';
  err.hint = 'Do not render it again. Fetching the result later with --result costs nothing.';
  err.details = {
    host,
    attempts,
    bytesReceived: state.received,
    totalBytes: state.total,
    projectIds: projectId ? [projectId] : [],
    resultCommands: resultCommand ? [resultCommand] : [],
  };
  throw err;
}

// One CLI invocation owns this optional budget across all result files and
// retries. Bytes are charged before writes, including bytes a retry discards,
// so a host can reserve this upper bound without inspecting download timing.
let activeResultDownloadBudget;
function resultDownloadBudget() {
  if (activeResultDownloadBudget) return activeResultDownloadBudget;
  const raw = getEnv('SOGNI_RESULT_DOWNLOAD_MAX_BYTES', { trim: true });
  const maxBytes = raw ? Number(raw) : Infinity;
  if (raw && (!Number.isSafeInteger(maxBytes) || maxBytes < 0)) {
    const error = new Error('SOGNI_RESULT_DOWNLOAD_MAX_BYTES must be a non-negative safe integer byte count.');
    error.code = 'INVALID_ARGUMENT';
    throw error;
  }
  activeResultDownloadBudget = { maxBytes, writtenBytes: 0, pending: Promise.resolve(), sequence: 0, reader: null, lines: null };
  return activeResultDownloadBudget;
}

function checkResultDownloadBudget(bytes, consume = false) {
  const budget = resultDownloadBudget();
  if (bytes > budget.maxBytes - budget.writtenBytes) {
    const error = new Error(`Result downloads exceed this invocation's ${budget.maxBytes}-byte budget.`);
    error.code = 'RESULT_DOWNLOAD_LIMIT';
    error.hint = 'Do not render it again. Free storage or raise the host download budget, then collect the existing render with --result.';
    error.details = { maxBytes: budget.maxBytes, bytesWritten: budget.writtenBytes };
    throw error;
  }
  if (consume) budget.writtenBytes += bytes;
}

function resultDownloadGrantError(code) {
  const error = new Error(code === 'RESULT_DOWNLOAD_STORAGE_FULL'
    ? 'The host could not reserve storage for this result download.'
    : 'The host did not provide a valid storage grant for this result download.');
  error.code = code;
  error.hint = 'Do not render it again. Check available storage and the host connection, then collect the existing render with --result.';
  return error;
}

// The opt-in host protocol serializes requests, including if future callers
// download several files at once. No bytes are written until the matching
// grant arrives. An older CLI refuses the flag instead of ignoring a host's
// reservation requirement. Default invocations never read stdin or emit it.
function reserveResultDownloadBytes(bytes) {
  const budget = resultDownloadBudget();
  const work = budget.pending.then(async () => {
    checkResultDownloadBudget(bytes);
    if (options.resultDownloadBudgetStdio) {
      if (!budget.reader) {
        budget.reader = createInterface({ input: process.stdin, crlfDelay: Infinity, terminal: false });
        budget.lines = budget.reader[Symbol.asyncIterator]();
      }
      const id = ++budget.sequence;
      let timer;
      try {
        const line = budget.lines.next();
        const deadline = new Promise((_resolve, reject) => {
          timer = setTimeout(() => reject(resultDownloadGrantError('RESULT_DOWNLOAD_BUDGET_UNAVAILABLE')), 30_000);
        });
        process.stderr.write(`SOGNI_DOWNLOAD_BUDGET_V1 ${JSON.stringify({ id, bytes })}\n`);
        const answer = await Promise.race([line, deadline]);
        if (answer.done || answer.value.length > 512) throw resultDownloadGrantError('RESULT_DOWNLOAD_BUDGET_UNAVAILABLE');
        let grant;
        try { grant = JSON.parse(answer.value); } catch { throw resultDownloadGrantError('RESULT_DOWNLOAD_BUDGET_UNAVAILABLE'); }
        if (grant?.id !== id || typeof grant.allowed !== 'boolean') throw resultDownloadGrantError('RESULT_DOWNLOAD_BUDGET_UNAVAILABLE');
        if (!grant.allowed) throw resultDownloadGrantError('RESULT_DOWNLOAD_STORAGE_FULL');
      } finally { clearTimeout(timer); }
    }
    checkResultDownloadBudget(bytes, true);
  });
  budget.pending = work;
  return work;
}

function isNonRetryableUrlCheckError(error) {
  if (error?.code === 'SSRF_BLOCKED') return true;
  if (error?.code === 'ENOTFOUND') return false;
  const message = String(error?.message || '');
  if (/^SSRF guard: (?:DNS lookup failed|no DNS records)\b/i.test(message)) return false;
  return /^SSRF guard:/i.test(message);
}

/** One GET into tempPath: fresh, or appended from state.received with a Range request. */
async function downloadResultAttempt(url, tempPath, state, { stallMs, filePath, label }) {
  const controller = new AbortController();
  let silentFor = null;
  const expireAfter = (ms) => setTimeout(() => { silentFor = ms; controller.abort(); }, ms);
  // Resume only when If-Range can prove the bytes on disk belong to the same object
  // (a strong ETag or Last-Modified); without one, start over rather than splice.
  const resuming = state.received > 0 && state.resumable && Boolean(state.validator);
  const headers = {};
  if (resuming) {
    headers.range = `bytes=${state.received}-`;
    headers['if-range'] = state.validator;
  }
  let timer = expireAfter(DEFAULT_HTTP_TIMEOUT_MS);
  let fd = null;
  try {
    let response;
    try {
      response = await fetchSafeUrl(url, { headers, signal: controller.signal });
    } catch (error) {
      if (isNonRetryableUrlCheckError(error)) throw error;
      throw retryableDownloadError(silentFor ? `got no reply for ${formatDownloadDuration(silentFor)}` : downloadConnectionReason(error), error);
    }
    clearTimeout(timer);
    timer = expireAfter(stallMs);

    if (resuming && response.status === 206) {
      const range = /^bytes (\d+)-\d+\/(\d+|\*)$/i.exec(response.headers.get('content-range') || '');
      if (!range || Number(range[1]) !== state.received) {
        state.resumable = false;
        throw retryableDownloadError('answered the resume with a different byte range');
      }
      if (range[2] !== '*') state.total = Number(range[2]);
      fd = openSync(tempPath, 'a');
    } else if (resuming && response.status === 416 && state.total !== null && state.received >= state.total) {
      return;
    } else if (response.ok && response.status !== 206) {
      // A full body, also what a server that ignores Range sends: start the file over.
      const encoded = !['', 'identity'].includes((response.headers.get('content-encoding') || '').toLowerCase());
      const length = response.headers.get('content-length');
      state.received = 0;
      state.total = !encoded && length !== null && Number.isFinite(Number(length)) ? Number(length) : null;
      state.resumable = !encoded && (response.headers.get('accept-ranges') || '').toLowerCase() !== 'none';
      const etag = response.headers.get('etag');
      state.validator = etag && !etag.startsWith('W/') ? etag : response.headers.get('last-modified');
      fd = openSync(tempPath, 'w');
    } else if (response.status === 408 || response.status === 416 || response.status >= 500) {
      if (response.status === 416) state.resumable = false;
      throw retryableDownloadError(`answered HTTP ${response.status}`);
    } else {
      const err = new Error(`Result download failed: HTTP ${response.status}`);
      let host = null;
      try { host = new URL(url).host; } catch { /* no host to report */ }
      // Never the URL itself: result links are presigned and errorDetails is printed.
      err.details = { host, status: response.status };
      throw err;
    }

    if (state.total !== null) checkResultDownloadBudget(Math.max(0, state.total - state.received));
    if (response.body) {
      const reader = response.body.getReader();
      for (;;) {
        let chunk;
        try {
          chunk = await reader.read();
        } catch (error) {
          throw retryableDownloadError(silentFor ? `stalled with no data for ${formatDownloadDuration(silentFor)}` : downloadConnectionReason(error), error);
        }
        if (chunk.done) break;
        await reserveResultDownloadBytes(chunk.value.length);
        for (let offset = 0; offset < chunk.value.length;) {
          offset += writeSync(fd, chunk.value, offset, chunk.value.length - offset);
        }
        state.received += chunk.value.length;
        timer.refresh();
      }
    }
    if (state.total !== null && state.received < state.total) {
      throw retryableDownloadError('ended early');
    }
  } catch (error) {
    if (error?.downloadRetryable || isNonRetryableUrlCheckError(error) || !error?.syscall) throw error;
    throw outputWriteError(error, filePath, label);
  } finally {
    clearTimeout(timer);
    controller.abort();
    if (fd !== null) closeSync(fd);
  }
}

function removeClientListener(client, event, handler) {
  if (typeof client.off === 'function') {
    client.off(event, handler);
  } else {
    client.removeListener(event, handler);
  }
}

async function ensureFfmpegAvailable(operation = 'this audio/video operation') {
  const ffmpegPath = sanitizePath(getEnv('FFMPEG_PATH') || 'ffmpeg', 'FFMPEG_PATH');
  const result = await runCommand(ffmpegPath, ['-version'], { captureOutput: true });
  if (result.error || result.status !== 0) {
    const err = new Error(`ffmpeg is required for ${operation}.`);
    err.code = 'MISSING_FFMPEG';
    err.hint = 'Install ffmpeg (e.g. `brew install ffmpeg` / `apt install ffmpeg`) or set FFMPEG_PATH to a working ffmpeg binary.';
    err.details = { ffmpegPath };
    throw err;
  }
  // Verify the binary actually is ffmpeg (not an arbitrary executable)
  const stdout = result.stdout || '';
  if (!stdout.toLowerCase().includes('ffmpeg')) {
    const err = new Error('FFMPEG_PATH does not point to an ffmpeg binary.');
    err.code = 'INVALID_FFMPEG';
    err.hint = 'Ensure FFMPEG_PATH points to a real ffmpeg installation.';
    err.details = { ffmpegPath };
    throw err;
  }
  return ffmpegPath;
}

// ffmpeg's concat demuxer resolves relative `file` entries against the list
// file's own directory, so always write absolute paths to avoid path doubling
// (e.g. ./dir/out.concat.txt referencing ./dir/clip.mp4 -> ./dir/./dir/clip.mp4).
function escapeConcatPath(p) {
  return resolve(p).replace(/'/g, "'\\''");
}

function writeConcatList(filePath, frames, frameDuration) {
  const lines = [];
  frames.forEach((frame) => {
    lines.push(`file '${escapeConcatPath(frame)}'`);
    lines.push(`duration ${frameDuration}`);
  });
  if (frames.length > 0) {
    const last = frames[frames.length - 1];
    lines.push(`file '${escapeConcatPath(last)}'`);
  }
  writeFileSync(filePath, lines.join('\n'));
}

function isNonEmptyFile(filePath) {
  try {
    if (!existsSync(filePath)) return false;
    const stat = statSync(filePath);
    return stat.isFile() && stat.size > 0;
  } catch {
    return false;
  }
}

// A child gets mediaToolEnvironment() plus `env`. Only `inheritEnv: true`, for
// a child that is this CLI itself and needs its credentials, passes the whole
// environment, with `env` on top.
async function runCommand(command, args, { captureOutput = false, env = undefined, inheritEnv = false } = {}) {
  const options = {
    reject: false,
    extendEnv: inheritEnv,
    env: inheritEnv ? { ...env } : { ...mediaToolEnvironment(), ...env },
  };
  if (captureOutput) {
    options.stdout = 'pipe';
    options.stderr = 'pipe';
  } else {
    options.stdout = 'inherit';
    options.stderr = 'inherit';
  }

  try {
    const { execa } = await loadExeca();
    const result = await execa(command, args, options);
    // With reject: false, execa returns (rather than throws) a command that
    // never exited: one it could not spawn (ENOENT, EACCES) or a signal kill.
    // Report those like the catch below, as an error with a null status.
    const exited = Number.isInteger(result.exitCode);
    return {
      status: exited ? result.exitCode : null,
      error: exited ? null : result,
      stdout: result.stdout || '',
      stderr: result.stderr || ''
    };
  } catch (error) {
    return {
      status: Number.isInteger(error?.exitCode) ? error.exitCode : null,
      error,
      stdout: error?.stdout || '',
      stderr: error?.stderr || ''
    };
  }
}

async function buildAngles360Video(outputPath, frames, fps) {
  sanitizePath(outputPath, '--angles-360-video output path');
  frames.forEach((f, i) => sanitizePath(f, `frame[${i}]`));
  const ffmpegPath = await ensureFfmpegAvailable();
  // The list is the CLI's own concat input; each frame it names is checked like any other input.
  for (const frame of frames) await assertSelfContainedMediaInput(frame);
  const tempListPath = outputPath.replace(/\.mp4$/i, '') + '.concat.txt';
  const frameDuration = 1 / fps;
  writeConcatList(tempListPath, frames, frameDuration);

  const args = [
    '-y',
    '-f', 'concat',
    '-safe', '0',
    ...mediaInputArgs(tempListPath),
    '-r', String(fps),
    '-pix_fmt', 'yuv420p',
    outputPath
  ];
  const result = await runCommand(ffmpegPath, args);
  if (result.error || result.status !== 0) {
    // ffmpeg sometimes exits non-zero even when the output file is usable.
    // Treat it as success if the output exists and is non-empty.
    if (isNonEmptyFile(outputPath)) {
      console.warn('Warning: ffmpeg exited non-zero, but output video exists and is non-empty. Continuing.');
      return;
    }
    const err = new Error('ffmpeg failed to build 360 video.');
    err.code = 'FFMPEG_FAILED';
    err.details = { outputPath };
    throw err;
  }
}

async function runFrameExtraction(args, { videoPath, outputImagePath, which }) {
  const ffmpegPath = await ensureFfmpegAvailable();
  await assertSelfContainedMediaInput(videoPath);
  const result = await runCommand(ffmpegPath, args, { captureOutput: true });

  if (result.error || result.status !== 0 || !isNonEmptyFile(outputImagePath)) {
    const stderr = result.stderr || '';
    const stdout = result.stdout || '';
    console.error('FFmpeg extraction failed:');
    console.error('  Video path:', videoPath);
    console.error('  Output path:', outputImagePath);
    console.error('  Exit code:', result.status);
    console.error('  Error:', result.error?.message || 'none');
    if (stderr) console.error('  Stderr:', stderr);
    if (stdout) console.error('  Stdout:', stdout);
    console.error('  Output file exists:', existsSync(outputImagePath));
    if (existsSync(outputImagePath)) {
      console.error('  Output file size:', statSync(outputImagePath).size);
    }

    const err = new Error(`Failed to extract ${which} frame from video.`);
    err.code = 'FFMPEG_EXTRACT_FAILED';
    err.details = { videoPath, outputImagePath, stderr, stdout, status: result.status };
    throw err;
  }
}

async function extractLastFrameFromVideo(videoPath, outputImagePath) {
  sanitizePath(videoPath, 'video path');
  sanitizePath(outputImagePath, 'output image path');

  // Seek to ~1s before the end so we only decode the tail of the video
  // (vastly faster than decoding every frame), then keep updating the same
  // output so the final write is the genuine last frame.
  const args = [
    '-sseof', '-1',
    ...mediaInputArgs(videoPath),
    '-update', '1',  // Keep overwriting -> output is the last decoded frame
    '-q:v', '1',  // Best quality
    '-y',
    outputImagePath
  ];

  await runFrameExtraction(args, { videoPath, outputImagePath, which: 'last' });
}

async function extractFirstFrameFromVideo(videoPath, outputImagePath) {
  sanitizePath(videoPath, 'video path');
  sanitizePath(outputImagePath, 'output image path');

  // First decoded frame only.
  const args = [
    ...mediaInputArgs(videoPath),
    '-frames:v', '1',
    '-q:v', '1',  // Best quality
    '-y',
    outputImagePath
  ];

  await runFrameExtraction(args, { videoPath, outputImagePath, which: 'first' });
}

async function extractFrameAtTimeFromVideo(videoPath, seconds, outputImagePath) {
  sanitizePath(videoPath, 'video path');
  sanitizePath(outputImagePath, 'output image path');
  const timestamp = Number(seconds);
  if (!Number.isFinite(timestamp) || timestamp < 0) {
    const err = new Error('Frame extraction timestamp must be a non-negative number.');
    err.code = 'INVALID_ARGUMENT';
    throw err;
  }

  // Seek after opening the input for frame-accurate visual QA. Loop Maker
  // clips are short, so accuracy is more useful here than keyframe-only speed.
  const args = [
    ...mediaInputArgs(videoPath),
    '-ss', String(timestamp),
    '-frames:v', '1',
    '-q:v', '1',
    '-y',
    outputImagePath
  ];

  await runFrameExtraction(args, {
    videoPath,
    outputImagePath,
    which: `frame at ${timestamp}s`
  });
}

function parseFrameRate(raw) {
  if (typeof raw === 'number') return Number.isFinite(raw) && raw > 0 ? raw : null;
  if (typeof raw !== 'string') return null;
  if (!raw.includes('/')) {
    const n = Number(raw);
    return Number.isFinite(n) && n > 0 ? n : null;
  }
  const [num, den] = raw.split('/').map(Number);
  if (!Number.isFinite(num) || !Number.isFinite(den) || den === 0) return null;
  const v = num / den;
  return Number.isFinite(v) && v > 0 ? v : null;
}

async function probeLocalVideoFrameRate(filePath) {
  const { result, probe } = await probeMediaFile(filePath, {
    args: ['-select_streams', 'v:0'],
    entries: ['stream=avg_frame_rate,r_frame_rate'],
  });
  if (result.error || result.status !== 0) return null;
  const stream = Array.isArray(probe?.streams) ? probe.streams[0] : null;
  return parseFrameRate(stream?.avg_frame_rate) || parseFrameRate(stream?.r_frame_rate) || null;
}

// Probe a media file's primary video stream + whether it has any audio.
// Fields are null when the probe fails (e.g. ffprobe missing); callers fall
// back to safe defaults unless they explicitly require verification. A file
// that names other inputs throws UNSAFE_MEDIA_INPUT.
async function probeVideoStreamInfo(filePath) {
  const info = {
    width: null,
    height: null,
    fps: null,
    duration: null,
    videoDuration: null,
    audioDuration: null,
    hasAudio: false,
    videoCodec: null,
    audioCodec: null
  };
  const { result, probe: parsed } = await probeMediaFile(filePath, {
    entries: ['stream=codec_type,codec_name,width,height,avg_frame_rate,r_frame_rate,duration', 'format=duration'],
  });
  if (result.error || result.status !== 0 || !parsed) return info;
  const streams = Array.isArray(parsed.streams) ? parsed.streams : [];
  const video = streams.find((s) => s.codec_type === 'video');
  const audio = streams.find((s) => s.codec_type === 'audio');
  info.hasAudio = Boolean(audio);
  const seconds = stream => {
    const value = Number(stream?.duration);
    return Number.isFinite(value) && value > 0 ? value : null;
  };
  info.videoDuration = seconds(video);
  info.audioDuration = seconds(audio);
  if (video) {
    info.width = Number(video.width) || null;
    info.height = Number(video.height) || null;
    info.fps = parseFrameRate(video.avg_frame_rate) || parseFrameRate(video.r_frame_rate) || null;
    info.videoCodec = video.codec_name || null;
  }
  info.audioCodec = audio?.codec_name || null;
  const dur = Number(parsed?.format?.duration);
  info.duration = Number.isFinite(dur) && dur > 0 ? dur : null;
  return info;
}

// Probe a local video's upright display dimensions (accounting for non-square
// pixels and display-matrix / tag rotation). Returns null when ffprobe is
// unavailable or cannot read a video stream.
async function probeVideoDisplayDimensions(filePath) {
  const { result, probe: parsed } = await probeMediaFile(filePath, {
    args: ['-select_streams', 'v:0'],
    entries: ['stream=width,height,sample_aspect_ratio:stream_side_data=rotation:stream_tags=rotate'],
  });
  if (result.error || result.status !== 0 || !parsed) return null;
  const video = Array.isArray(parsed.streams) ? parsed.streams[0] : null;
  const codedWidth = Number(video?.width);
  const codedHeight = Number(video?.height);
  if (!Number.isFinite(codedWidth) || codedWidth <= 0 || !Number.isFinite(codedHeight) || codedHeight <= 0) {
    return null;
  }
  const sar = video?.sample_aspect_ratio;
  const square = ['1:1', 'N/A', '0:1', undefined].includes(sar);
  const [sarW, sarH] = square ? [1, 1] : String(sar).split(':').map(Number);
  const uprightWidth = !square && sarW > 0 && sarH > 0
    ? Math.round((codedWidth * sarW) / sarH / 2) * 2
    : codedWidth;
  const sideRotation = Array.isArray(video?.side_data_list)
    ? video.side_data_list.find((item) => item && 'rotation' in item)?.rotation
    : undefined;
  const rotation = Number(sideRotation ?? video?.tags?.rotate ?? 0);
  const turned = Number.isFinite(rotation) && Math.abs(rotation) % 180 === 90;
  return {
    width: turned ? codedHeight : uprightWidth,
    height: turned ? uprightWidth : codedHeight,
  };
}

async function verifyVideoFile(videoPath) {
  sanitizePath(videoPath, 'video path');
  const info = await probeVideoStreamInfo(videoPath);
  if (!info.videoCodec || !info.width || !info.height || !info.fps || !info.duration) {
    const err = new Error('Failed to read a valid video stream with ffprobe.');
    err.code = 'FFPROBE_VERIFY_FAILED';
    err.hint = 'Install ffprobe, confirm the file is a playable video, and retry.';
    err.details = { videoPath, ...info };
    throw err;
  }

  const ffmpegPath = await ensureFfmpegAvailable();
  const result = await runCommand(ffmpegPath, [
    '-hide_banner',
    '-loglevel', 'error',
    ...mediaInputArgs(videoPath),
    '-map', '0:v:0',
    '-map', '0:a?',
    '-f', 'null',
    '-'
  ], { captureOutput: true });
  if (result.error || result.status !== 0) {
    const err = new Error('Video stream verification failed during full decode.');
    err.code = 'FFMPEG_VERIFY_FAILED';
    err.hint = 'Keep the prior verified output and rebuild this file before delivery.';
    err.details = {
      videoPath,
      status: result.status,
      stderr: result.stderr || '',
      stdout: result.stdout || ''
    };
    throw err;
  }

  return { ...info, decodable: true };
}

async function trimVideoClip(inputPath, startSeconds, durationSeconds, outputPath) {
  sanitizePath(inputPath, 'trim input video');
  sanitizePath(outputPath, 'trim output video');
  const ffmpegPath = await ensureFfmpegAvailable();
  await assertSelfContainedMediaInput(inputPath);
  const result = await runCommand(ffmpegPath, [
    '-hide_banner',
    '-loglevel', 'error',
    '-y',
    ...mediaInputArgs(inputPath),
    '-ss', String(startSeconds),
    '-t', String(durationSeconds),
    '-map', '0:v:0',
    '-map', '0:a?',
    '-c:v', 'libx264',
    '-preset', 'medium',
    '-crf', '16',
    '-pix_fmt', 'yuv420p',
    '-c:a', 'aac',
    '-b:a', '192k',
    '-movflags', '+faststart',
    outputPath
  ], { captureOutput: true });
  if (result.error || result.status !== 0 || !isNonEmptyFile(outputPath)) {
    const err = new Error('Failed to trim video clip.');
    err.code = 'FFMPEG_TRIM_VIDEO_FAILED';
    err.details = {
      inputPath,
      outputPath,
      startSeconds,
      durationSeconds,
      stderr: result.stderr || '',
      stdout: result.stdout || '',
      status: result.status
    };
    throw err;
  }
  return verifyVideoFile(outputPath);
}

// Concatenate clips using the concat *filter* (not the concat demuxer). The
// demuxer corrupts timestamps when clips differ in fps/timebase and desyncs
// audio when a clip has no audio track. Here we probe each clip, normalize every
// video stream to a common fps/size/sar/pixel-format, and synthesize silent
// audio for clips that have none, so heterogeneous clips stitch cleanly.
// A music bed alone never implies a target length. Only an explicit edit plan
// can correct a small provider shortfall. Keep ordinary joins unchanged.
function plannedConcatFrames(infos, durations, fps, audioPath) {
  if (!durations) return null;
  if (!audioPath || durations.length !== infos.length) {
    throw Object.assign(new Error('--concat-durations requires --concat-audio and one duration per clip.'), { code: 'INVALID_ARGUMENT' });
  }
  let elapsed = 0;
  let frames = 0;
  return infos.map((info, index) => {
    const target = durations[index];
    const gap = target - info.videoDuration;
    if (!(target > 0 && info.videoDuration && info.fps) ||
        gap < -0.5 / info.fps || gap > Math.min(0.3, 7 / info.fps) + 1e-6) {
      throw Object.assign(new Error(`Clip ${index + 1} needs a measured picture length close to its planned duration. Check the cut or omit --concat-durations.`), { code: 'INVALID_ARGUMENT' });
    }
    // Round boundaries, so fractional frame errors cannot accumulate.
    elapsed += target;
    const boundary = Math.round(elapsed * fps);
    const count = boundary - frames;
    frames = boundary;
    if (count < 1) throw Object.assign(new Error('Each planned clip must cover at least one output frame.'), { code: 'INVALID_ARGUMENT' });
    return count;
  });
}

async function buildConcatVideoFromClips(outputPath, clips, { audioPath = null, audioStart = null, targetFps = null, durations = null } = {}) {
  sanitizePath(outputPath, '--output path');
  clips.forEach((c, i) => sanitizePath(c, `clip[${i}]`));
  if (audioPath) sanitizePath(audioPath, '--concat-audio');
  const ffmpegPath = await ensureFfmpegAvailable();

  for (const input of audioPath ? [...clips, audioPath] : clips) {
    await assertSelfContainedMediaInput(input);
  }
  const infos = [];
  for (const clip of clips) {
    infos.push(await probeVideoStreamInfo(clip));
  }
  const widths = infos.map((x) => x.width).filter(Boolean);
  const heights = infos.map((x) => x.height).filter(Boolean);
  const fpsList = infos.map((x) => x.fps).filter(Boolean);
  const targetW = widths.length ? widths[0] : 1280;
  const targetH = heights.length ? heights[0] : 720;
  let fps = Number.isFinite(targetFps) && targetFps > 0
    ? targetFps
    : (fpsList.length ? Math.max(...fpsList) : 24);
  fps = Math.max(1, Math.round(fps));
  const planned = plannedConcatFrames(infos, durations, fps, audioPath);
  const totalDuration = planned
    ? planned.reduce((sum, count) => sum + count, 0) / fps
    : infos.reduce((sum, x) => sum + (x.duration || 0), 0);
  if (audioPath && !(totalDuration > 0)) {
    const err = new Error('Cannot replace concatenated audio without readable clip durations.');
    err.code = 'FFPROBE_VERIFY_FAILED';
    err.hint = 'Install ffprobe, confirm every clip is playable, and retry.';
    err.details = { clips, audioPath };
    throw err;
  }

  const filterParts = [];
  const concatInputs = [];
  infos.forEach((info, idx) => {
    const timing = planned
      ? `settb=AVTB,setpts=(PTS-STARTPTS)*${(planned[idx] / fps / info.videoDuration).toFixed(12)},fps=${fps},tpad=stop_mode=clone:stop=1,trim=end_frame=${planned[idx]}`
      : `fps=${fps}`;
    filterParts.push(
      `[${idx}:v]${timing},scale=${targetW}:${targetH}:force_original_aspect_ratio=decrease,` +
      `pad=${targetW}:${targetH}:(ow-iw)/2:(oh-ih)/2,setsar=1,format=yuv420p[v${idx}]`
    );
    if (!audioPath) {
      if (info.hasAudio) {
        filterParts.push(`[${idx}:a]aresample=async=1:first_pts=0,aformat=sample_rates=44100:channel_layouts=stereo[a${idx}]`);
      } else {
        const dur = info.duration && info.duration > 0 ? info.duration : (1 / fps);
        filterParts.push(`anullsrc=channel_layout=stereo:sample_rate=44100,atrim=duration=${dur.toFixed(6)},asetpts=PTS-STARTPTS[a${idx}]`);
      }
    }
    concatInputs.push(audioPath ? `[v${idx}]` : `[v${idx}][a${idx}]`);
  });
  filterParts.push(
    audioPath
      ? `${concatInputs.join('')}concat=n=${infos.length}:v=1:a=0[cv]`
      : `${concatInputs.join('')}concat=n=${infos.length}:v=1:a=1[cv][ca]`
  );

  const args = ['-y'];
  clips.forEach((clip) => { args.push(...mediaInputArgs(clip)); });

  let mapAudio = '[ca]';
  if (audioPath) {
    // External soundtrack replaces the stitched audio. Pad/trim it to the video
    // length so we never silently truncate the video (the old -shortest footgun).
    if (Number.isFinite(audioStart) && audioStart > 0) {
      args.push('-ss', String(audioStart));
    }
    args.push(...mediaInputArgs(audioPath));
    const extIdx = clips.length;
    let extChain = `[${extIdx}:a]aformat=sample_rates=44100:channel_layouts=stereo,apad`;
    if (totalDuration > 0) {
      extChain += `,atrim=duration=${totalDuration.toFixed(6)},asetpts=PTS-STARTPTS`;
    }
    extChain += '[xa]';
    filterParts.push(extChain);
    mapAudio = '[xa]';
  }

  args.push('-filter_complex', filterParts.join(';'));
  args.push('-map', '[cv]', '-map', mapAudio);
  args.push(
    '-c:v', 'libx264',
    '-crf', '18',
    '-preset', 'medium',
    '-pix_fmt', 'yuv420p',
    '-c:a', 'aac',
    '-b:a', '192k',
    '-movflags', '+faststart',
    outputPath
  );

  const result = await runCommand(ffmpegPath, args);
  if (result.error || result.status !== 0) {
    if (isNonEmptyFile(outputPath)) {
      console.warn('Warning: ffmpeg exited non-zero, but output video exists and is non-empty. Continuing.');
      return;
    }
    const err = new Error('ffmpeg failed to concatenate video clips.');
    err.code = 'FFMPEG_FAILED';
    err.details = { outputPath, clips: clips?.length ?? null };
    throw err;
  }
}

// Rebuild a video's audio track without re-encoding the video stream. Supports
// an optional looping bed (the input's own audio by default, or --bed-audio),
// fade in/out, and overlaying one extra track at an offset/gain. The video is
// stream-copied, so this is cheap and lossless on the picture.
async function remixVideoAudio(inputVideo, outputVideo, opts = {}) {
  const {
    bedAudio = null, loop = false, fadeIn = null, fadeOut = null,
    mixAudio = null, mixAt = null, mixGain = null,
  } = opts;
  sanitizePath(inputVideo, '--remix-audio input');
  sanitizePath(outputVideo, '--remix-audio output');
  if (bedAudio) sanitizePath(bedAudio, '--bed-audio');
  if (mixAudio) sanitizePath(mixAudio, '--mix-audio');
  const ffmpegPath = await ensureFfmpegAvailable();
  for (const input of [inputVideo, bedAudio, mixAudio].filter(Boolean)) {
    await assertSelfContainedMediaInput(input);
  }

  const info = await probeVideoStreamInfo(inputVideo);
  const totalDuration = info.duration && info.duration > 0 ? info.duration : null;

  const args = ['-y', ...mediaInputArgs(inputVideo)];

  // Resolve the bed source. With --audio-loop we re-open the source as a
  // -stream_loop input (the only robust, duration-based loop in ffmpeg).
  let bedRef;
  let nextIndex = 1;
  const bedSourceFile = bedAudio || inputVideo;
  if (loop) {
    args.push('-stream_loop', '-1', ...mediaInputArgs(bedSourceFile));
    bedRef = `[${nextIndex}:a]`;
    nextIndex += 1;
  } else if (bedAudio) {
    args.push(...mediaInputArgs(bedAudio));
    bedRef = `[${nextIndex}:a]`;
    nextIndex += 1;
  } else {
    bedRef = '[0:a]';
  }

  let mixIndex = null;
  if (mixAudio) {
    mixIndex = nextIndex;
    args.push(...mediaInputArgs(mixAudio));
    nextIndex += 1;
  }

  const filterParts = [];
  let bed = `${bedRef}aformat=sample_rates=44100:channel_layouts=stereo`;
  if (loop && totalDuration) {
    bed += `,atrim=duration=${totalDuration.toFixed(6)},asetpts=PTS-STARTPTS`;
  }
  if (Number.isFinite(fadeIn) && fadeIn > 0) {
    bed += `,afade=t=in:st=0:d=${fadeIn}`;
  }
  if (Number.isFinite(fadeOut) && fadeOut > 0 && totalDuration) {
    const st = Math.max(0, totalDuration - fadeOut);
    bed += `,afade=t=out:st=${st.toFixed(6)}:d=${fadeOut}`;
  }
  bed += '[bed]';
  filterParts.push(bed);

  let finalAudio = '[bed]';
  if (mixAudio) {
    let mix = `[${mixIndex}:a]aformat=sample_rates=44100:channel_layouts=stereo`;
    if (Number.isFinite(mixGain) && mixGain !== 0) {
      mix += `,volume=${mixGain}dB`;
    }
    const delayMs = Number.isFinite(mixAt) && mixAt > 0 ? Math.round(mixAt * 1000) : 0;
    if (delayMs > 0) {
      mix += `,adelay=${delayMs}|${delayMs}`;
    }
    mix += '[mix]';
    filterParts.push(mix);
    // normalize=0 keeps both tracks at full level; alimiter guards against clipping.
    filterParts.push('[bed][mix]amix=inputs=2:duration=longest:normalize=0,alimiter=limit=0.95[outa]');
    finalAudio = '[outa]';
  }

  args.push('-filter_complex', filterParts.join(';'));
  args.push('-map', '0:v:0', '-map', finalAudio);
  args.push('-c:v', 'copy', '-c:a', 'aac', '-b:a', '192k', '-movflags', '+faststart');
  if (totalDuration) args.push('-t', totalDuration.toFixed(6));
  args.push(outputVideo);

  const result = await runCommand(ffmpegPath, args);
  if (result.error || result.status !== 0) {
    if (isNonEmptyFile(outputVideo)) {
      console.warn('Warning: ffmpeg exited non-zero, but output video exists and is non-empty. Continuing.');
      return;
    }
    const err = new Error('ffmpeg failed to remix audio.');
    err.code = 'FFMPEG_FAILED';
    err.details = { inputVideo, outputVideo };
    throw err;
  }
}

const SOURCE_REEL_IMAGE_EXTS = new Set(['.jpg', '.jpeg', '.png', '.webp']);
const SOURCE_REEL_DEFAULT_MODEL = 'wan_v2.2-14b-fp8_i2v_lightx2v';
const SOURCE_REEL_DEFAULT_IMAGE_PROMPT =
  'A polished camera-ready photo moment: the subject or scene comes gently to life with restrained natural motion, soft breathing or environmental movement, subtle parallax, stable lighting, and a smooth steady camera. Preserve the source image identity, composition, style, and important details.';
const SOURCE_REEL_DEFAULT_TRANSITION_PROMPT =
  'Create a seamless, well-designed transition between the two shots with continuous camera motion, natural subject movement where appropriate, consistent lighting, and a clean landing into the next frame. Avoid a simple fade; make the bridge feel intentional and cinematic.';

function sourceReelTimestamp() {
  return new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z');
}

function sourceReelSlug(value, fallback = 'item') {
  const slug = String(value || '')
    .toLowerCase()
    .replace(/\.[^.]+$/, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64);
  return slug || fallback;
}

function roundToMultiple(value, multiple) {
  return Math.max(multiple, Math.round(value / multiple) * multiple);
}

function inferSourceReelDimensions(metadata, targetShortSide, model = SOURCE_REEL_DEFAULT_MODEL) {
  const rawWidth = Number(metadata?.width) || targetShortSide;
  const rawHeight = Number(metadata?.height) || targetShortSide;
  const aspect = rawWidth > 0 && rawHeight > 0 ? rawWidth / rawHeight : 1;
  let width;
  let height;
  if (aspect >= 1) {
    height = targetShortSide;
    width = targetShortSide * aspect;
  } else {
    width = targetShortSide;
    height = targetShortSide / aspect;
  }

  const maxSide = Math.max(width, height);
  if (maxSide > 1536) {
    const scale = 1536 / maxSide;
    width *= scale;
    height *= scale;
  }
  const minSide = Math.min(width, height);
  if (minSide < 480) {
    const scale = 480 / minSide;
    width *= scale;
    height *= scale;
  }

  let roundedWidth = roundToMultiple(width, 16);
  let roundedHeight = roundToMultiple(height, 16);
  // Wan 2.2 (the default reel model) renders at most 1,048,576 pixels per
  // frame, so a size chosen for it is fitted inside that budget.
  if (isWanVideoModelId(model) && roundedWidth * roundedHeight > WAN22_MAX_VIDEO_PIXELS) {
    const scale = Math.sqrt(WAN22_MAX_VIDEO_PIXELS / (roundedWidth * roundedHeight));
    roundedWidth = Math.max(480, Math.floor((roundedWidth * scale) / 16) * 16);
    roundedHeight = Math.max(480, Math.floor((roundedHeight * scale) / 16) * 16);
  }
  return { width: roundedWidth, height: roundedHeight };
}

function uniqueSourceReelWorkdir(sourceDir) {
  const base = join(sourceDir, `sogni-source-reel-${sourceReelTimestamp()}`);
  if (!existsSync(base)) return base;
  for (let i = 2; i < 100; i++) {
    const candidate = `${base}-${i}`;
    if (!existsSync(candidate)) return candidate;
  }
  return mkdtempSync(`${base}-`);
}

function loadSourceReelImages(sourceDir) {
  const dir = sanitizePath(sourceDir, '--source-reel');
  if (!existsSync(dir)) {
    const err = new Error(`SourceReel image folder not found: ${dir}`);
    err.code = 'FILE_NOT_FOUND';
    throw err;
  }
  const lstats = lstatSync(dir);
  if (!lstats.isDirectory() || lstats.isSymbolicLink()) {
    const err = new Error(`SourceReel path must be a real directory: ${dir}`);
    err.code = 'INVALID_PATH';
    throw err;
  }

  const entries = readdirSync(dir);
  const images = [];
  for (const entry of entries) {
    const ext = extname(entry).toLowerCase();
    if (!SOURCE_REEL_IMAGE_EXTS.has(ext)) continue;
    const fullPath = join(dir, entry);
    const fileStats = lstatSync(fullPath);
    if (fileStats.isSymbolicLink() || !fileStats.isFile()) continue;
    images.push({
      path: fullPath,
      name: entry,
      base: basename(entry, ext),
      slug: sourceReelSlug(entry, `image-${images.length + 1}`)
    });
  }
  images.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }));
  images.forEach((image, idx) => {
    image.index = idx + 1;
    image.id = String(idx + 1).padStart(2, '0');
  });
  return images;
}

function loadSourceReelTransitionPromptOverrides(raw) {
  if (!raw) return null;
  const parsed = parseJsonArgument(raw, '--reel-transition-prompts', 'INVALID_REEL_PROMPTS');
  if (Array.isArray(parsed)) return parsed;
  if (parsed && typeof parsed === 'object') return parsed;
  fatalCliError('--reel-transition-prompts must be a JSON array or object, or @path to one.', {
    code: 'INVALID_REEL_PROMPTS'
  });
}

function sourceReelTransitionOverride(overrides, index, from, to) {
  if (!overrides) return null;
  if (Array.isArray(overrides)) {
    return typeof overrides[index] === 'string' ? overrides[index] : null;
  }
  const keys = [
    `${from.id}-to-${to.id}`,
    `${from.index}-to-${to.index}`,
    `${from.slug}-to-${to.slug}`,
    `${from.base}-to-${to.base}`,
  ];
  for (const key of keys) {
    if (typeof overrides[key] === 'string') return overrides[key];
  }
  return typeof overrides.default === 'string' ? overrides.default : null;
}

function buildSourceReelPlan() {
  const sourceDir = resolve(sanitizePath(options.sourceReelDir, '--source-reel'));
  const images = loadSourceReelImages(sourceDir);
  if (images.length === 0) {
    fatalCliError(`No source images found in ${sourceDir}. Supported: jpg, jpeg, png, webp.`, {
      code: 'NO_SOURCE_IMAGES',
      details: { sourceDir }
    });
  }

  let dimensions = null;
  if (cliSet.width || cliSet.height) {
    if (!cliSet.width || !cliSet.height) {
      fatalCliError('SourceReel requires both -w and -h when overriding dimensions.', {
        code: 'INVALID_ARGUMENT'
      });
    }
    dimensions = {
      width: roundToMultiple(options.width, 16),
      height: roundToMultiple(options.height, 16)
    };
  }

  const workdir = resolve(options.sourceReelWorkdir
    ? sanitizePath(options.sourceReelWorkdir, '--reel-workdir')
    : uniqueSourceReelWorkdir(sourceDir));
  const outputPath = resolve(options.sourceReelOutput
    ? sanitizePath(options.sourceReelOutput, '--reel-output')
    : join(workdir, options.sourceReelLoop ? 'source-reel-loop.mp4' : 'source-reel.mp4'));

  const imagePrompt = options.sourceReelImagePrompt || options.prompt || SOURCE_REEL_DEFAULT_IMAGE_PROMPT;
  const transitionBasePrompt = options.sourceReelTransitionPrompt || SOURCE_REEL_DEFAULT_TRANSITION_PROMPT;
  const promptOverrides = loadSourceReelTransitionPromptOverrides(options.sourceReelTransitionPrompts);
  const model = options.sourceReelModel || (cliSet.model ? options.model : null) || SOURCE_REEL_DEFAULT_MODEL;
  // Wan 2.2's short side can never exceed 1024 inside its 1,048,576-pixel budget.
  if (isWanVideoModelId(model) && Number(options.sourceReelTargetResolution) > 1024) {
    fatalCliError(
      `Wan 2.2 cannot render ${options.sourceReelTargetResolution}p. It renders at most 1,048,576 pixels per frame ` +
      '(1024×1024), so its short side is at most 1024 pixels.',
      {
        code: 'INVALID_ARGUMENT',
        details: { model, sourceReelTargetResolution: options.sourceReelTargetResolution, maxPixels: WAN22_MAX_VIDEO_PIXELS },
        hint: 'Use --reel-target-resolution 768 (the default) or pick another --reel-model.'
      }
    );
  }
  const fps = cliSet.fps ? options.fps : 32;
  const concurrency = options.sourceReelConcurrency || 2;

  const clips = images.map((image) => ({
    ...image,
    refPath: join(workdir, 'refs', `${image.id}-${image.slug}.jpg`),
    clipPath: join(workdir, 'clips', `${image.id}-${image.slug}.mp4`),
    logPath: join(workdir, 'logs', 'clips', `${image.id}-${image.slug}.log`),
    prompt: imagePrompt
  }));

  const transitionCount = images.length > 1
    ? (options.sourceReelLoop ? images.length : images.length - 1)
    : 0;
  const transitions = [];
  for (let i = 0; i < transitionCount; i++) {
    const from = clips[i];
    const to = clips[(i + 1) % clips.length];
    const key = `${from.id}-to-${to.id}`;
    const override = sourceReelTransitionOverride(promptOverrides, i, from, to);
    const body = override || transitionBasePrompt;
    const prompt =
      `Start exactly on the first reference frame and end exactly on the second reference frame. ` +
      `${body}`;
    transitions.push({
      key,
      from: from.id,
      to: to.id,
      lastFramePath: join(workdir, 'frames', `${from.id}-${from.slug}-last.png`),
      firstFramePath: join(workdir, 'frames', `${to.id}-${to.slug}-first.png`),
      clipPath: join(workdir, 'transitions', `${key}.mp4`),
      logPath: join(workdir, 'logs', 'transitions', `${key}.log`),
      prompt
    });
  }

  return {
    type: 'source-reel',
    sourceDir,
    workdir,
    outputPath,
    model,
    fps,
    dimensions,
    targetResolution: options.sourceReelTargetResolution,
    imageSeconds: options.sourceReelImageSeconds,
    transitionSeconds: options.sourceReelTransitionSeconds,
    loop: Boolean(options.sourceReelLoop),
    concurrency,
    imagePrompt,
    transitionBasePrompt,
    clips,
    transitions
  };
}

function printSourceReelPlan(plan) {
  console.log('SourceReel plan');
  console.log(`  Source folder: ${plan.sourceDir}`);
  console.log(`  Working folder: ${plan.workdir}`);
  console.log(`  Final output: ${plan.outputPath}`);
  console.log(`  Images: ${plan.clips.length}`);
  console.log(`  Clip seconds: ${plan.imageSeconds}`);
  console.log(`  Transition seconds: ${plan.transitionSeconds}`);
  console.log(`  Loop last→first: ${plan.loop ? 'yes' : 'no'}`);
  console.log(`  Model: ${plan.model}`);
  console.log(`  FPS: ${plan.fps}`);
  if (plan.dimensions) {
    console.log(`  Size: ${plan.dimensions.width}x${plan.dimensions.height}`);
  } else {
    console.log(`  Size: infer from first image, short side ${plan.targetResolution}px`);
  }
  console.log('');
  console.log('Clip prompt:');
  console.log(`  ${plan.imagePrompt}`);
  console.log('');
  console.log('Default transition prompt:');
  console.log(`  ${plan.transitionBasePrompt}`);
  console.log('');
  console.log('Images:');
  for (const clip of plan.clips) {
    console.log(`  ${clip.id}. ${clip.name}`);
  }
  if (plan.transitions.length > 0) {
    console.log('');
    console.log('Transitions:');
    for (const transition of plan.transitions) {
      console.log(`  ${transition.key}: ${transition.prompt}`);
    }
  }
  console.log('');
  console.log('Run the same command without --reel-plan-only to render.');
}

async function prepareSourceReelReferenceImages(plan, log) {
  const refsDir = join(plan.workdir, 'refs');
  mkdirSync(refsDir, { recursive: true });

  let dimensions = plan.dimensions;
  if (!dimensions) {
    const metadata = await sharp(plan.clips[0].path).rotate().metadata();
    dimensions = inferSourceReelDimensions(metadata, plan.targetResolution, plan.model);
    plan.dimensions = dimensions;
  }

  for (const clip of plan.clips) {
    if (isNonEmptyFile(clip.refPath)) {
      log(`SKIP ref ${clip.refPath}`);
      continue;
    }
    const background = await sharp(clip.path)
      .rotate()
      .resize(dimensions.width, dimensions.height, { fit: 'cover' })
      .blur(28)
      .modulate({ brightness: 0.72, saturation: 0.9 })
      .jpeg({ quality: 90 })
      .toBuffer();
    const foreground = await sharp(clip.path)
      .rotate()
      .resize(dimensions.width, dimensions.height, {
        fit: 'contain',
        background: { r: 0, g: 0, b: 0, alpha: 0 }
      })
      .png()
      .toBuffer();
    await sharp(background)
      .composite([{ input: foreground, gravity: 'center' }])
      .jpeg({ quality: 95 })
      .toFile(clip.refPath);
    log(`REF   ${clip.name} -> ${clip.refPath}`);
  }
}

async function runSourceReelPool(items, concurrency, worker) {
  let next = 0;
  const workers = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (next < items.length) {
      const index = next++;
      await worker(items[index], index);
    }
  });
  await Promise.all(workers);
}

function sourceReelChildArgs(baseArgs, outputPath, prompt, plan, duration) {
  const args = [
    fileURLToPath(import.meta.url),
    '--no-update-check',
    '-q',
    '--json',
    '--video',
    '-m', plan.model,
    '--duration', String(duration),
    '--fps', String(plan.fps),
    '-w', String(plan.dimensions.width),
    '-h', String(plan.dimensions.height),
    '-o', outputPath,
    ...baseArgs
  ];
  if (options.tokenType) args.push('--token-type', options.tokenType);
  if (options.network) args.push('--network', options.network);
  if (options.priorityMode) args.push('--priority');
  if (options.steps !== null && options.steps !== undefined) args.push('--steps', String(options.steps));
  if (options.guidance !== null && options.guidance !== undefined) args.push('--guidance', String(options.guidance));
  if (options.noFilter) args.push('--no-filter');
  if (options.strictSize) args.push('--strict-size');
  if (cliSet.timeout) args.push('-t', String(Math.ceil(options.timeout / 1000)));
  args.push(prompt);
  return args;
}

function parseSourceReelChildJson(stdout) {
  const text = String(stdout || '').trim();
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    const lastLine = text.split(/\r?\n/).map((line) => line.trim()).filter(Boolean).pop();
    if (!lastLine) return null;
    try { return JSON.parse(lastLine); } catch { return null; }
  }
}

function sourceReelLineageEnvironment(workloadAttribution) {
  return {
    SOGNI_AGENT_OPERATION_SCOPE: workloadAttribution.operationScope,
    SOGNI_AGENT_OPERATION_ID: workloadAttribution.operationId,
    SOGNI_AGENT_ROOT_OPERATION_ID: workloadAttribution.rootOperationId,
    ...(workloadAttribution.parentOperationId
      ? { SOGNI_AGENT_PARENT_OPERATION_ID: workloadAttribution.parentOperationId }
      : {}),
  };
}

async function runSourceReelChild(label, args, logPath, outputPath, workloadAttribution) {
  const result = await runCommand(process.execPath, args, {
    captureOutput: true,
    inheritEnv: true,
    env: sourceReelLineageEnvironment(workloadAttribution),
  });
  const parsed = parseSourceReelChildJson(result.stdout);
  const logBody = [
    `label=${label}`,
    `command=${process.execPath} ${args.map((x) => JSON.stringify(x)).join(' ')}`,
    '',
    'stdout:',
    result.stdout || '',
    '',
    'stderr:',
    result.stderr || ''
  ].join('\n');
  writeOutputFileSafe(logPath, Buffer.from(logBody), 'SourceReel render log');
  if (result.error || result.status !== 0 || !parsed?.success || !isNonEmptyFile(outputPath)) {
    const err = new Error(`SourceReel render failed: ${label}`);
    err.code = parsed?.errorCode || parsed?.code || 'SOURCE_REEL_RENDER_FAILED';
    err.hint = parsed?.hint || `See log: ${logPath}`;
    err.details = { label, outputPath, logPath, status: result.status, child: parsed || null };
    throw err;
  }
  return parsed;
}

async function runSourceReel(log) {
  const plan = buildSourceReelPlan();
  if (options.sourceReelPlanOnly) {
    if (options.json || JSON_ERROR_MODE) {
      console.log(JSON.stringify({ success: true, ...plan, timestamp: new Date().toISOString() }));
    } else {
      printSourceReelPlan(plan);
    }
    return;
  }

  mkdirSync(plan.workdir, { recursive: true });
  mkdirSync(join(plan.workdir, 'clips'), { recursive: true });
  mkdirSync(join(plan.workdir, 'transitions'), { recursive: true });
  mkdirSync(join(plan.workdir, 'frames'), { recursive: true });
  mkdirSync(join(plan.workdir, 'logs', 'clips'), { recursive: true });
  mkdirSync(join(plan.workdir, 'logs', 'transitions'), { recursive: true });

  await prepareSourceReelReferenceImages(plan, log);
  writeOutputFileSafe(join(plan.workdir, 'plan.json'), Buffer.from(JSON.stringify(plan, null, 2)), 'SourceReel plan');

  log(`SourceReel rendering ${plan.clips.length} clips (${plan.imageSeconds}s each)...`);
  await runSourceReelPool(plan.clips, plan.concurrency, async (clip) => {
    if (isNonEmptyFile(clip.clipPath)) {
      log(`SKIP clip ${clip.clipPath}`);
      return;
    }
    log(`START clip ${clip.id} ${clip.name}`);
    const args = sourceReelChildArgs(['--ref', clip.refPath], clip.clipPath, clip.prompt, plan, plan.imageSeconds);
    const workloadAttribution = nextSemanticWorkloadAttribution();
    await runSourceReelChild(
      `clip ${clip.id}`,
      args,
      clip.logPath,
      clip.clipPath,
      workloadAttribution,
    );
    log(`DONE  clip ${clip.id} -> ${clip.clipPath}`);
  });

  for (const transition of plan.transitions) {
    const fromClip = plan.clips.find((clip) => clip.id === transition.from);
    const toClip = plan.clips.find((clip) => clip.id === transition.to);
    if (!isNonEmptyFile(transition.lastFramePath)) {
      log(`FRAME last ${fromClip.clipPath} -> ${transition.lastFramePath}`);
      await extractLastFrameFromVideo(fromClip.clipPath, transition.lastFramePath);
    }
    if (!isNonEmptyFile(transition.firstFramePath)) {
      log(`FRAME first ${toClip.clipPath} -> ${transition.firstFramePath}`);
      await extractFirstFrameFromVideo(toClip.clipPath, transition.firstFramePath);
    }
  }

  if (plan.transitions.length > 0) {
    log(`SourceReel rendering ${plan.transitions.length} transitions (${plan.transitionSeconds}s each)...`);
    await runSourceReelPool(plan.transitions, plan.concurrency, async (transition) => {
      if (isNonEmptyFile(transition.clipPath)) {
        log(`SKIP transition ${transition.clipPath}`);
        return;
      }
      log(`START transition ${transition.key}`);
      const args = sourceReelChildArgs(
        ['--ref', transition.lastFramePath, '--ref-end', transition.firstFramePath],
        transition.clipPath,
        transition.prompt,
        plan,
        plan.transitionSeconds
      );
      const workloadAttribution = nextSemanticWorkloadAttribution();
      await runSourceReelChild(
        `transition ${transition.key}`,
        args,
        transition.logPath,
        transition.clipPath,
        workloadAttribution,
      );
      log(`DONE  transition ${transition.key} -> ${transition.clipPath}`);
    });
  }

  const concatParts = [];
  for (const clip of plan.clips) {
    concatParts.push(clip.clipPath);
    const transition = plan.transitions.find((item) => item.from === clip.id);
    if (transition) concatParts.push(transition.clipPath);
  }

  if (concatParts.length === 1) {
    // Single-image reels have no bridge clips. Normalize through concat anyway
    // would require two inputs, so preserve the generated clip as the final.
    const buffer = readFileSync(concatParts[0]);
    writeOutputFileSafe(plan.outputPath, buffer, 'SourceReel final video');
  } else {
    log(`SourceReel stitching ${concatParts.length} clips -> ${plan.outputPath}`);
    await buildConcatVideoFromClips(plan.outputPath, concatParts, { targetFps: plan.fps });
  }

  if (options.json || JSON_ERROR_MODE) {
    console.log(JSON.stringify({
      success: true,
      type: 'source-reel',
      sourceDir: plan.sourceDir,
      workdir: plan.workdir,
      outputPath: plan.outputPath,
      imageCount: plan.clips.length,
      transitionCount: plan.transitions.length,
      imageSeconds: plan.imageSeconds,
      transitionSeconds: plan.transitionSeconds,
      loop: plan.loop,
      model: plan.model,
      fps: plan.fps,
      width: plan.dimensions.width,
      height: plan.dimensions.height,
      timestamp: new Date().toISOString()
    }));
  } else {
    console.log(`SourceReel complete: ${plan.outputPath}`);
    console.log(`Working folder: ${plan.workdir}`);
  }
}

// Reasons the server gives for queued work that is held by the account's own
// plan (or payment tier) concurrency limit, not by a shortage of workers.
const PLAN_LIMIT_WAITING_REASONS = new Set(['concurrency_limit', 'model_concurrency_limit']);

/** The @sogni-ai/sogni-client instance behind the intelligence-client wrapper. */
function sdkClientOf(wrapper) {
  return wrapper?.client || null;
}

/** Which plan or payment tier a concurrency limit belongs to (same wording as sogni-web). */
function waitingLimitScope(waitingReason) {
  if (waitingReason.paymentModel === 'subscription' || waitingReason.reason === 'model_concurrency_limit') {
    if (waitingReason.subscriptionTier === 'unlimited_pro') return 'Unlimited Pro plan';
    if (waitingReason.subscriptionTier === 'unlimited') return 'Unlimited plan';
    return 'plan';
  }
  if (waitingReason.paymentModel === 'paid_spark') return 'Premium Spark';
  if (waitingReason.paymentModel === 'free_spark') return 'Free Spark';
  return 'account';
}

/**
 * Why a project is waiting, as one line for the agent and its user. Mirrors
 * sogni-web: a plan limit is named as the account's own limit (the project
 * starts by itself when one of the account's running jobs finishes), never as
 * a shortage of workers. Returns null for no reason.
 */
function describeWaitingReason(waitingReason) {
  if (!waitingReason || typeof waitingReason !== 'object') return null;
  switch (waitingReason.reason) {
    case 'concurrency_limit':
    case 'model_concurrency_limit': {
      const modelLimit = waitingReason.reason === 'model_concurrency_limit';
      const media = modelLimit
        ? (waitingReason.modelFamily === 'minimax_h3' ? 'MiniMax H3 videos' : 'videos using this model')
        : (waitingReason.mediaType === 'video' ? 'videos' : 'generations');
      return `Queued: you've reached your ${waitingLimitScope(waitingReason)} limit for simultaneous ${media}. ` +
        'It will start automatically when one of your running jobs finishes. This is your plan\'s limit, ' +
        'not a shortage of workers, so do not resubmit it.';
    }
    case 'payment_pending':
      return 'Confirming payment before this project can start.';
    case 'no_workers':
      return 'Waiting for an available worker to take this project.';
    case 'queued':
      return typeof waitingReason.message === 'string' && waitingReason.message ? `Queued: ${waitingReason.message}` : 'Queued.';
    default:
      return typeof waitingReason.message === 'string' && waitingReason.message ? waitingReason.message : null;
  }
}

function isPlanLimitWait(waitingReason) {
  return PLAN_LIMIT_WAITING_REASONS.has(waitingReason?.reason);
}

/** The shell command that fetches a project's results later. */
function resultCommandFor(projectId) {
  return `sogni-agent --result ${projectId}`;
}

/** The shell command that waits for a project over the socket, then fetches it. */
function waitCommandFor(projectId) {
  return `sogni-agent --result ${projectId} --wait`;
}

/**
 * Wait bookkeeping for one run's projects. It announces each project id as
 * soon as the project is submitted, reports why a project is queued in the
 * server's own terms, and runs the --timeout clock only for time that is the
 * run's to count: from submission (uploads excluded), minus any time the
 * account's own plan concurrency limit held a project, since such a project
 * starts by itself when one of the account's running jobs finishes. A guard
 * still ends a run whose submission never completes.
 */
function createProjectWaitTracker(client, log, timeoutMs = options.timeout) {
  const stopWatching = watchForConnectionTakeover(client);
  const projects = new Map();
  const reasons = new Map();
  const described = new Map();
  const sdkProjects = sdkClientOf(client)?.projects;
  let onTimeout = () => {};
  let timer = null;
  let stopped = false;
  let startedAt = null;
  let heldMs = 0;
  let heldSince = null;

  const reasonFor = (projectId) => reasons.get(projectId) ?? projects.get(projectId)?.waitingReason ?? null;
  const updateHold = () => {
    const now = Date.now();
    const held = [...projects.keys()].some((projectId) => isPlanLimitWait(reasonFor(projectId)));
    if (held && heldSince === null) heldSince = now;
    if (!held && heldSince !== null) {
      heldMs += now - heldSince;
      heldSince = null;
    }
  };
  const countedMs = () => {
    const now = Date.now();
    return now - startedAt - heldMs - (heldSince === null ? 0 : now - heldSince);
  };
  const cleanup = () => {
    stopWatching();
    clearTimeout(timer);
    if (typeof sdkProjects?.off === 'function') sdkProjects.off('queueChanged', onQueueChanged);
  };
  const schedule = (ms) => {
    clearTimeout(timer);
    timer = setTimeout(fire, Math.max(0, ms));
  };
  function fire() {
    if (stopped) return;
    if (startedAt !== null) {
      updateHold();
      const remaining = timeoutMs - countedMs();
      if (remaining > 0) {
        schedule(remaining);
        return;
      }
    }
    stopped = true;
    cleanup();
    onTimeout();
  }
  const report = (projectId) => {
    const text = describeWaitingReason(reasonFor(projectId));
    if (!text || described.get(projectId) === text) return;
    described.set(projectId, text);
    log(text);
  };
  function onQueueChanged(event) {
    if (!event?.projectId || !projects.has(event.projectId)) return;
    reasons.set(event.projectId, event.waitingReason ?? null);
    updateHold();
    report(event.projectId);
  }
  if (typeof sdkProjects?.on === 'function') sdkProjects.on('queueChanged', onQueueChanged);
  // Submission guard: uploads can be slow, but a run that never gets a project
  // submitted still ends.
  schedule(Math.max(timeoutMs, 30 * 60 * 1000));

  return {
    track(project) {
      if (stopped || !project?.id || projects.has(project.id)) return;
      projects.set(project.id, project);
      log(`Submitted Sogni project ${project.id}. If this run stops before it finishes, the project keeps going; fetch it with: ${resultCommandFor(project.id)}`);
      updateHold();
      report(project.id);
      if (startedAt === null) {
        startedAt = Date.now();
        schedule(timeoutMs);
      }
    },
    onTimeout(fn) {
      onTimeout = fn;
    },
    stop() {
      stopped = true;
      cleanup();
    },
    waitingReasonFor: reasonFor,
    projectIds() {
      return [...projects.keys()];
    }
  };
}

// SOGNI_AGENT_DETACH_ACK_TIMEOUT_MS shortens it for tests.
const DETACH_ACK_TIMEOUT_MS = Number(process.env.SOGNI_AGENT_DETACH_ACK_TIMEOUT_MS) > 0 ? Number(process.env.SOGNI_AGENT_DETACH_ACK_TIMEOUT_MS) : 30_000;

/**
 * Wait until the server has answered every submitted project (queued, started or refused):
 * until then the request may only be buffered on this process's socket. Resolves the ids
 * that got no answer within DETACH_ACK_TIMEOUT_MS.
 */
async function awaitServerAnswer(projects, timeoutMs = DETACH_ACK_TIMEOUT_MS) {
  const answered = (project) => project?.status && project.status !== 'pending';
  await Promise.all(projects.map((project) => {
    if (!project?.id || answered(project) || typeof project.on !== 'function') return null;
    return new Promise((resolve) => {
      const done = () => {
        clearTimeout(timer);
        project.off?.('updated', check);
        project.off?.('failed', done);
        resolve();
      };
      const check = () => { if (answered(project)) done(); };
      const timer = setTimeout(done, timeoutMs);
      project.on('updated', check);
      project.on('failed', done);
    });
  }));
  return projects.filter((project) => project?.id && !answered(project)).map((project) => project.id);
}

/**
 * Report projects submitted with --detach: they keep running on Sogni, and
 * --status / --result fetch them later, including after the socket has stopped
 * holding a finished project for this client (one hour).
 */
function reportDetachedProjects(projects, projectWait) {
  const projectIds = [...new Set(projects.map((project) => project?.id).filter(Boolean))];
  const entries = projectIds.map((projectId) => {
    const waitingReason = projectWait.waitingReasonFor(projectId);
    return {
      projectId,
      waitingReason,
      message: describeWaitingReason(waitingReason),
      statusCommand: `sogni-agent --status ${projectId}`,
      resultCommand: resultCommandFor(projectId),
      waitCommand: waitCommandFor(projectId)
    };
  });
  if (options.json) {
    console.log(JSON.stringify({
      success: true,
      detached: true,
      projectIds,
      projects: entries,
      note: 'Submitted and still running on Sogni. Nothing was cancelled. Run the waitCommand once to wait for it and fetch it; do not re-run statusCommand in a loop (at most once a minute), and do not resubmit it.'
    }));
    return;
  }
  for (const entry of entries) {
    console.log(`Submitted Sogni project ${entry.projectId}; it keeps running on Sogni.`);
    if (entry.message) console.log(entry.message);
    console.log(`Wait for it and fetch the result: ${entry.waitCommand}`);
    console.log(`Check it without waiting (at most once a minute): ${entry.statusCommand}`);
  }
}

function projectLookupSummary(result) {
  const message = describeWaitingReason(result.waitingReason);
  return {
    projectId: result.id,
    status: result.status,
    finished: result.finished,
    ...(result.modelId ? { model: result.modelId } : {}),
    waitingReason: result.waitingReason ?? null,
    ...(message ? { message } : {}),
    // Why a failed project failed, as its owner was told (sogni-client's getResult reads it from the stored status, so it
    // survives a disconnect or a follow from another app; it used to read back as nothing).
    ...(result.failure ? { failure: result.failure } : {}),
    jobs: (result.jobs || []).map((job) => ({
      id: job.id,
      status: job.status,
      ...(job.reason ? { reason: job.reason } : {}),
      ...(job.kind ? { kind: job.kind } : {}),
      ...(job.url ? { url: job.url } : {}),
      ...(job.urlUnavailable ? { urlUnavailable: job.urlUnavailable } : {}),
      // Seedance 2.5 draft mode: finalize before expiry; omit the final resolution for 1080p or request --target-resolution 2160 for 4K.
      ...(job.seedanceDraft === true ? { seedanceDraft: true, seedanceDraftExpiresAt: job.seedanceDraftExpiresAt ?? null } : {}),
      ...(job.seedanceDraftJobId ? { seedanceDraftJobId: job.seedanceDraftJobId } : {}),
      ...(['1080p', '4k'].includes(job.seedanceDraftFinalResolution)
        ? { seedanceDraftFinalResolution: job.seedanceDraftFinalResolution }
        : {})
    }))
  };
}

function printProjectStatus(result) {
  const summary = projectLookupSummary(result);
  if (options.json) {
    console.log(JSON.stringify({ success: true, ...summary }));
    return;
  }
  const done = summary.jobs.filter((job) => job.status === 'completed').length;
  console.log(`Project ${summary.projectId}: ${summary.status}${summary.finished ? ` (${done}/${summary.jobs.length} render(s) completed)` : ''}`);
  if (summary.message) console.log(summary.message);
  if (summary.failure?.message) console.log(`Why it failed: ${summary.failure.message}`);
  for (const job of summary.jobs) {
    if (job.status !== 'completed') console.log(`  ${job.id}: ${job.status}${job.reason ? ` (${job.reason})` : ''}`);
  }
  if (summary.finished && done > 0) console.log(`Fetch the media with: ${resultCommandFor(summary.projectId)}`);
}

/** --result: the project's media, saved to -o like a normal run when given; `receipt` is --receipt's charge. */
async function saveProjectResult(result, receipt = null) {
  const summary = projectLookupSummary(result);
  if (!summary.finished) {
    if (options.json) {
      console.log(JSON.stringify({ success: true, ...summary, note: 'Not finished yet; it is still running on Sogni. Check again later; do not resubmit it.', ...receipt }));
    } else {
      console.log(`Project ${summary.projectId} is not finished yet (${summary.status}); it is still running on Sogni.`);
      if (summary.message) console.log(summary.message);
      console.log(`Check again later with: ${resultCommandFor(summary.projectId)}`);
    }
    return;
  }
  const urls = summary.jobs.map((job) => job.url).filter(Boolean);
  const localPaths = [];
  if (options.output) {
    const extension = extname(options.output);
    for (const [index, url] of urls.entries()) {
      const path = index === 0
        ? options.output
        : options.output.slice(0, options.output.length - extension.length) + `-${index + 1}` + extension;
      await downloadUrlToFile(url, path, { projectId: summary.projectId, retryOutput: options.output });
      localPaths.push(path);
    }
  }
  if (options.json) {
    console.log(JSON.stringify({ success: true, ...summary, urls, ...(localPaths.length ? { localPaths } : {}), ...receipt }));
    return;
  }
  console.log(`Project ${summary.projectId}: ${summary.status}`);
  if (receipt) console.log(describeCharge(receipt));
  if (summary.failure?.message) console.log(`Why it failed: ${summary.failure.message}`);
  if (localPaths.length) {
    for (const path of localPaths) console.log(`Saved to ${path}`);
  } else {
    for (const url of urls) console.log(url);
  }
  for (const job of summary.jobs) {
    if (job.urlUnavailable === 'sensitiveContent') console.log(`  ${job.id}: withheld by the Sensitive Content Filter`);
    else if (job.status !== 'completed') console.log(`  ${job.id}: ${job.status}${job.reason ? ` (${job.reason})` : ''}`);
  }
}

function printRecentProjects(projects, hours) {
  if (options.json) {
    console.log(JSON.stringify({ success: true, sinceHours: hours, projects }));
    return;
  }
  if (!projects.length) {
    console.log(`No completed Sogni projects in the last ${hours} hour(s).`);
    return;
  }
  console.log(`Completed Sogni projects in the last ${hours} hour(s), newest first:`);
  for (const project of projects) {
    const when = project.finishedAt ? new Date(project.finishedAt).toISOString() : 'unknown time';
    const ready = project.jobs.filter((job) => job.status === 'completed' && !job.sensitiveContentWithheld).length;
    console.log(`  ${when}  ${project.id}  ${project.modelName || project.modelId || 'unknown model'}  ${ready} result(s)${project.appSource ? `  [${project.appSource}]` : ''}`);
  }
  console.log('Fetch one with: sogni-agent --result <projectId>');
}

/**
 * Before a video is submitted, say how many of this account's other video
 * projects are already queued or rendering (other runs, apps or devices).
 * Plans run a limited number at once -- the Unlimited plan runs one standard
 * MiniMax H3 video at a time -- so the new one may wait for them. Best effort:
 * it never blocks the run.
 */
async function warnAboutInFlightProjects(client, log) {
  if (options.quote) return;
  const projectsApi = sdkClientOf(client)?.projects;
  if (typeof projectsApi?.listProjectsElsewhere !== 'function') return;
  let inFlight;
  try {
    inFlight = await projectsApi.listProjectsElsewhere();
  } catch {
    return;
  }
  const videos = (inFlight || []).filter((project) => !project?.model?.type || project.model.type === 'video');
  if (!videos.length) return;
  const count = videos.length === 1 ? '1 other video project is' : `${videos.length} other video projects are`;
  log(`Note: ${count} already queued or rendering on this account (from other runs, apps or devices). ` +
    'Plans run a limited number of videos at once (the Unlimited plan runs one standard MiniMax H3 video at a time), ' +
    'so this one may wait for them. If it does, it starts by itself; do not resubmit it.');
}

/** --status <id>, --result <id>, --recent [hours]; with --wait, after the project ends. */
async function runProjectLookup(client, lookup, { log = () => {}, creds } = {}) {
  const projectsApi = sdkClientOf(client)?.projects;
  const method = lookup.action === 'recent' ? 'listRecent' : 'getResult';
  if (typeof projectsApi?.[method] !== 'function') {
    const error = new Error(`--${lookup.action} needs @sogni-ai/sogni-client 5.57.0 or later (projects.${method}). Update the Sogni skill.`);
    error.code = 'SDK_UPDATE_REQUIRED';
    throw error;
  }
  if (lookup.action === 'recent') {
    const projects = await projectsApi.listRecent({ since: Date.now() - lookup.hours * 3600 * 1000, limit: 100 });
    printRecentProjects(projects, lookup.hours);
    return;
  }
  if (options.projectWait) {
    const timeoutMs = cliSet.timeout ? options.timeout : PROJECT_WAIT_DEFAULT_TIMEOUT_MS;
    await followProjectToEnd(client, lookup.projectId, { log, creds, timeoutMs });
  }
  const result = await projectsApi.getResult(lookup.projectId);
  if (lookup.action === 'status') {
    printProjectStatus(result);
    return;
  }
  const receipt = !options.receipt
    ? null
    : result.finished
      ? await readRunCharge(client, [lookup.projectId])
      : { charge: null, chargeUnavailable: 'The project has not finished.' };
  await saveProjectResult(result, receipt);
}

const PROJECT_WAIT_DEFAULT_TIMEOUT_MS = 1800 * 1000;
// A project whose events go to another live process or app can only be watched
// through the socket's list of in-flight projects; never more than once a minute.
function inFlightCheckIntervalMs() {
  const testValue = getEnv('SOGNI_AGENT_TEST_STATE_PATH') ? Number(getEnv('SOGNI_AGENT_TEST_IN_FLIGHT_CHECK_MS')) : NaN;
  return Number.isFinite(testValue) && testValue > 0 ? testValue : 60 * 1000;
}

/** Sync this client's projects with the socket, then return the tracked one with this id. */
async function trackedProjectAfterSync(projectsApi, projectId) {
  await projectsApi.sync('wait');
  return (projectsApi.trackedProjects || []).find((project) => project?.id === projectId) || null;
}

/**
 * --wait: follow a project to its end over the socket, never by re-reading its
 * status. The socket delivers a project's events only to the app ID that
 * submitted it, so one submitted from another of this installation's app-ID
 * slots is taken back by signing in as that slot, unless a live process holds
 * it. A project held by a live process or by another app (Sogni Web, another
 * device) is watched through the socket's in-flight list, once a minute, until
 * it leaves. Returns when the project ended or the socket no longer holds it;
 * the caller then reads the result once.
 */
async function followProjectToEnd(client, projectId, { log, creds, timeoutMs }) {
  const projectsApi = sdkClientOf(client)?.projects;
  for (const required of ['sync', 'listProjectsElsewhere']) {
    if (typeof projectsApi?.[required] !== 'function') {
      const error = new Error(`--wait needs @sogni-ai/sogni-client 5.58.0 or later (projects.${required}). Update the Sogni skill.`);
      error.code = 'SDK_UPDATE_REQUIRED';
      throw error;
    }
  }
  const deadline = Date.now() + timeoutMs;
  const stopWatching = watchForConnectionTakeover(client, projectId);
  let trackingClient = client;
  let sideClient = null;
  let claim = null;
  let stopProgressEvents = () => {};
  let stopWatchingSideClient;
  try {
    let tracked = await trackedProjectAfterSync(projectsApi, projectId);
    if (!tracked) {
      const inFlight = await projectsApi.listProjectsElsewhere();
      const holder = (inFlight || []).find((project) => project?.id === projectId);
      if (!holder) return;
      claim = holder.appId ? claimSogniAppIdSlot(holder.appId) : null;
      if (claim?.appId && creds) {
        log(`Taking project ${projectId} back from the run that submitted it...`);
        sideClient = createSkillSogniClient(creds, claim.appId);
        await connectSogniClient(sideClient);
        stopWatchingSideClient = watchForConnectionTakeover(sideClient, projectId);
        tracked = await trackedProjectAfterSync(sdkClientOf(sideClient).projects, projectId);
        if (tracked) {
          stopWatching();
          trackingClient = sideClient;
        } else {
          stopWatchingSideClient();
        }
      }
      if (!tracked) {
        log(claim?.heldByPid
          ? `Project ${projectId} is being followed by another sogni-agent process (pid ${claim.heldByPid}); waiting for it to finish.`
          : `Project ${projectId} was submitted from another app or device; waiting for it to finish.`);
        await waitUntilNotInFlight(projectsApi, projectId, deadline, timeoutMs);
        return;
      }
    }
    if (options.progressEvents) {
      stopProgressEvents = attachProgressEvents(sdkClientOf(trackingClient), {
        allow: (id) => id === projectId,
        writer: createSogniEventWriter()
      });
    }
    await settleTrackedProject(tracked, { log, deadline, timeoutMs });
  } finally {
    stopWatching();
    stopWatchingSideClient?.();
    stopProgressEvents();
    if (sideClient) {
      try { await sideClient.disconnect(); } catch { /* already closed */ }
    }
    claim?.release?.();
  }
}

/** Wait for a tracked project's own completion or failure events (no requests). */
async function settleTrackedProject(project, { log, deadline, timeoutMs }) {
  let lastLine = null;
  const report = () => {
    const line = describeWaitingReason(project.waitingReason) || `Project ${project.id}: ${project.status}`;
    if (line !== lastLine) {
      lastLine = line;
      log(line);
    }
  };
  let timer = null;
  project.on?.('updated', report);
  report();
  try {
    await Promise.race([
      // A failure is reported by the result read that follows, with its reason.
      project.waitForCompletion().catch(() => {}),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(projectStillRunningError(project.id, timeoutMs)), Math.max(0, deadline - Date.now()));
      })
    ]);
  } finally {
    clearTimeout(timer);
    project.off?.('updated', report);
  }
}

async function waitUntilNotInFlight(projectsApi, projectId, deadline, timeoutMs) {
  const intervalMs = inFlightCheckIntervalMs();
  for (;;) {
    if (Date.now() + intervalMs > deadline) throw projectStillRunningError(projectId, timeoutMs);
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
    const inFlight = await projectsApi.listProjectsElsewhere();
    if (!(inFlight || []).some((project) => project?.id === projectId)) return;
  }
}

function projectStillRunningError(projectId, timeoutMs) {
  const error = new Error(
    `Stopped waiting after ${Math.round(timeoutMs / 1000)}s; Sogni project ${projectId} is still running and was not cancelled. ` +
    `Wait for it again with: ${waitCommandFor(projectId)}`
  );
  error.code = 'PROJECT_TIMEOUT_STILL_RUNNING';
  error.details = { timeoutSeconds: timeoutMs / 1000, projectIds: [projectId], canceled: false, waitCommand: waitCommandFor(projectId) };
  return error;
}

/**
 * What to do when a run stops waiting before its projects finish. By default
 * nothing is cancelled: the projects keep going on Sogni and their results can
 * be fetched later with --result (or found with --recent). Before 3.53, a
 * timeout cancelled them, which threw away work that was only queued behind the
 * account's own plan limit. --cancel-on-timeout keeps that behaviour.
 */
async function buildProjectTimeoutError(projects, timeoutMs, label = 'Project') {
  const timeoutSeconds = timeoutMs / 1000;
  const trackedProjects = [...new Set((projects || []).filter(Boolean))];
  const cancellableProjects = trackedProjects.filter((project) => typeof project.cancel === 'function');
  const projectIds = [...new Set(trackedProjects.map((project) => project.id).filter(Boolean))];

  if (!options.cancelOnTimeout) {
    const waiting = trackedProjects.map((project) => project.waitingReason).find(Boolean) || null;
    const waitingText = describeWaitingReason(waiting);
    const resultCommands = projectIds.map(resultCommandFor);
    const error = new Error(
      `Stopped waiting after ${timeoutSeconds}s; Sogni ${label.toLowerCase()} ` +
      `${projectIds.join(', ') || '(unknown id)'} is still running and was not cancelled. ` +
      (waitingText ? `${waitingText} ` : '') +
      (resultCommands.length
        ? `Fetch the result when it finishes with: ${resultCommands.join('; ')}`
        : 'Find it when it finishes with: sogni-agent --recent')
    );
    error.code = 'PROJECT_TIMEOUT_STILL_RUNNING';
    error.details = {
      timeoutSeconds,
      projectIds,
      canceled: false,
      waitingReason: waiting,
      resultCommands
    };
    return error;
  }

  if (cancellableProjects.length === 0) {
    const error = new Error(
      `Timeout after ${timeoutSeconds}s; no cancellable Sogni project handle was available. ` +
      'The project may still be running.'
    );
    error.code = 'PROJECT_TIMEOUT_CANCEL_UNAVAILABLE';
    error.details = { timeoutSeconds, projectIds: [], canceled: false };
    return error;
  }

  const failures = [];
  for (const project of cancellableProjects) {
    try {
      await project.cancel();
    } catch (cancelError) {
      failures.push({
        projectId: project.id || null,
        message: cancelError?.message || String(cancelError)
      });
    }
  }

  if (failures.length > 0) {
    const failedIds = failures.map((failure) => failure.projectId).filter(Boolean);
    const error = new Error(
      `Timeout after ${timeoutSeconds}s; failed to cancel Sogni ${label.toLowerCase()} ` +
      `${failedIds.join(', ') || '(unknown id)'}. The project may still be running.`
    );
    error.code = 'PROJECT_TIMEOUT_CANCEL_FAILED';
    error.details = { timeoutSeconds, projectIds, canceled: false, failures };
    return error;
  }

  const error = new Error(
    `Timeout after ${timeoutSeconds}s; canceled Sogni ${label.toLowerCase()} ` +
    `${projectIds.join(', ') || '(unknown id)'}.`
  );
  error.code = 'PROJECT_TIMEOUT';
  error.details = { timeoutSeconds, projectIds, canceled: true };
  return error;
}

async function runImageEditProjectWithEvents(client, editConfig, expectedCount, log, timeoutMs, label) {
  const stopWatching = watchForConnectionTakeover(client);
  const results = [];
  let completed = 0;
  let projectId = null;
  let activeProject = null;

  let resolvePromise;
  let rejectPromise;
  const completionPromise = new Promise((resolve, reject) => {
    resolvePromise = resolve;
    rejectPromise = reject;
  });

  const onCompleted = (data) => {
    if (projectId && data.projectId !== projectId) return;
    if (!projectId) projectId = data.projectId;
    const jobData = data.job?.data || {};
    const withheld = data.job?.isWithheld === true;
    results.push({
      resultUrl: withheld ? null : data.resultUrl || data.imageUrl,
      seed: jobData.seed,
      jobIndex: data.jobIndex,
      projectId: data.projectId,
      ...(withheld ? { urlUnavailable: 'sensitiveContent' } : {})
    });
    completed++;
    log(`Image ${completed}/${expectedCount}${label ? ` (${label})` : ''} ${withheld ? 'withheld by the Sensitive Content Filter' : 'completed'}`);
    if (completed >= expectedCount) {
      cleanup();
      resolvePromise({ results, projectId });
    }
  };

  const onFailed = (data) => {
    if (projectId && data.projectId !== projectId) return;
    if (!projectId) projectId = data.projectId;
    cleanup();
    rejectPromise(buildProjectResultError(data, 'Job failed'));
  };

  const cleanup = () => {
    stopWatching();
    clearTimeout(timeout);
    removeClientListener(client, ClientEvent.JOB_COMPLETED, onCompleted);
    removeClientListener(client, ClientEvent.JOB_FAILED, onFailed);
  };

  const timeout = setTimeout(() => {
    cleanup();
    void buildProjectTimeoutError([activeProject], timeoutMs, 'image edit project')
      .then(rejectPromise);
  }, timeoutMs);

  client.on(ClientEvent.JOB_COMPLETED, onCompleted);
  client.on(ClientEvent.JOB_FAILED, onFailed);

  try {
    const projectResult = await client.createImageEditProject(withBillingMode(editConfig));
    activeProject = projectResult?.project || null;
    projectId = projectResult?.project?.id || projectId;
    if (projectId) runProjectIds.add(projectId);

    // Check for errors in the response (e.g., insufficient tokens)
    if (projectResult?.error || projectResult?.message) {
      cleanup();
      throw buildProjectResultError(projectResult);
    }
    if (!projectId) {
      cleanup();
      throw new Error('Failed to create project: no project ID returned');
    }
  } catch (error) {
    cleanup();
    throw error;
  }

  return completionPromise;
}

async function runMultiAngleFlow(client, log) {
  const contextBuffer = await fetchMediaBuffer(options.contextImages[0]);
  const azimuths = options.angles360
    ? MULTI_ANGLE_AZIMUTHS.map((a) => a.key)
    : [options.azimuth];
  const modelDefaults = getModelDefaults(options.model, openclawConfig);
  const steps = options.steps ?? modelDefaults?.steps ?? (isLightningImageModelSelection(options.model) ? 4 : 20);
  const guidance = options.guidance ?? modelDefaults?.guidance ?? (isLightningImageModelSelection(options.model) ? 1.0 : 4.0);

  let outputConfig = resolveMultiAngleOutputConfig(options.output, options.outputFormat);
  let tempOutputDir = null;
  if (options.output && !outputConfig && !options.quiet) {
    console.error('Warning: Could not resolve output path for multi-angle output.');
  }
  if (options.angles360Video && !outputConfig) {
    tempOutputDir = createTrackedTempDir('sogni-angles-');
    outputConfig = {
      dir: tempOutputDir,
      prefix: 'angles-360',
      ext: (options.outputFormat || 'jpg').replace('.', '')
    };
  }
  let videoOutputPath = null;
  if (options.angles360Video) {
    if (typeof options.angles360Video === 'string') {
      videoOutputPath = options.angles360Video;
    } else if (options.output && outputConfig && outputConfig.ext === 'mp4') {
      videoOutputPath = options.output;
    } else if (outputConfig) {
      const baseName = outputConfig.prefix ? outputConfig.prefix : 'angles-360';
      videoOutputPath = join(outputConfig.dir, `${baseName}.mp4`);
    } else {
      videoOutputPath = join(process.cwd(), 'angles-360.mp4');
    }
    if (!videoOutputPath.toLowerCase().endsWith('.mp4')) {
      videoOutputPath += '.mp4';
    }
  }
  if (outputConfig) {
    if (outputConfig.ext === 'mp4') {
      outputConfig.ext = (options.outputFormat || 'jpg').replace('.', '');
    }
    if (!existsSync(outputConfig.dir)) {
      mkdirSync(outputConfig.dir, { recursive: true });
    }
  }

  const angleResults = [];
  const videoFrames = [];
  for (const azimuth of azimuths) {
    const prompt = buildMultiAnglePrompt({
      azimuth,
      elevation: options.elevation,
      distance: options.distance,
      description: options.angleDescription
    });
    const editConfig = {
      modelId: options.model,
      positivePrompt: prompt,
      contextImages: [contextBuffer],
      numberOfMedia: options.count,
      width: options.width,
      height: options.height,
      tokenType: options.tokenType || 'spark',
      waitForCompletion: false,
      disableNSFWFilter: options.noFilter === true,
      ...buildImageEditExecutionControls(options.model, {
        steps,
        guidance,
        sampler: options.sampler,
        scheduler: options.scheduler
      }, {
        steps: cliSet.steps ? options.steps : undefined,
        guidance: cliSet.guidance ? options.guidance : undefined,
        sampler: cliSet.sampler ? options.sampler : undefined,
        scheduler: cliSet.scheduler ? options.scheduler : undefined
      })
    };
    if (options.outputFormat) {
      editConfig.outputFormat = options.outputFormat;
    }
    if (options.loras.length > 0) {
      editConfig.loras = options.loras;
    }
    if (options.loraStrengths.length > 0) {
      editConfig.loraStrengths = options.loraStrengths;
    }
    if (options.seed !== null && options.seed !== undefined) {
      editConfig.seed = options.seed;
    }

    const { results } = await runImageEditProjectWithEvents(
      client,
      editConfig,
      options.count,
      log,
      options.timeout,
      azimuth
    );
    const urls = results.map((r) => r.resultUrl).filter(Boolean);
    if (urls.length === 0 && results.some((r) => r.urlUnavailable === 'sensitiveContent')) {
      throw sensitiveContentWithheldError(results.length);
    }
    const seeds = results.map((r) => r.seed ?? options.seed);

    if (outputConfig) {
      const safeAzimuth = azimuth.replace(/[^a-z0-9-]/gi, '-');
      for (let i = 0; i < urls.length; i++) {
        const suffix = urls.length > 1 ? `-${i + 1}` : '';
        const prefix = outputConfig.prefix ? `${outputConfig.prefix}-` : '';
        const filename = `${prefix}${safeAzimuth}${suffix}.${outputConfig.ext}`;
        const filePath = join(outputConfig.dir, filename);
        await downloadUrlToFile(urls[i], filePath, { projectId: results.find((r) => r.resultUrl === urls[i])?.projectId });
        if (options.angles360Video && i === 0) {
          videoFrames.push(filePath);
        }
      }
    }

    angleResults.push({
      azimuth,
      elevation: options.elevation,
      distance: options.distance,
      prompt,
      urls,
      seeds
    });
  }

  const renderInfo = {
    timestamp: new Date().toISOString(),
    type: options.angles360 ? 'multi-angle-360' : 'multi-angle',
    model: options.model,
    width: options.width,
    height: options.height,
    count: options.count,
    tokenType: options.tokenType || 'spark',
    seed: options.seed,
    seedStrategy: options.seedStrategy || null,
    outputFormat: options.outputFormat || null,
    sampler: options.sampler || null,
    scheduler: options.scheduler || null,
    loras: options.loras.length > 0 ? options.loras : null,
    loraStrengths: options.loraStrengths.length > 0 ? options.loraStrengths : null,
    angles: angleResults,
    localPath: options.output || null
  };

  let videoModelId = null;
  if (videoOutputPath) {
    if (videoFrames.length === 0) {
      const err = new Error('No local frames available to assemble 360 video.');
      err.code = 'MISSING_FRAMES';
      err.hint = 'Ensure the frames were downloaded locally (provide --output dir or check permissions).';
      throw err;
    }
    const clipDir = createTrackedTempDir('sogni-angles-clips-');
    videoModelId = resolveVideoModelAlias(options.videoModel || openclawConfig?.videoModels?.i2v || VIDEO_WORKFLOW_DEFAULT_MODELS.i2v, 'i2v');
    const videoDefaults = getModelDefaults(videoModelId, openclawConfig);
    const videoDimensionRules = videoDimensionRulesFromDefaults(videoDefaults, videoModelId);
    const videoSteps = options.steps ?? videoDefaults?.steps;
    const videoGuidance = options.guidance ?? videoDefaults?.guidance;
    const segmentCount = videoFrames.length;
    let segmentDuration = options.duration;
    let segmentFrames = null;
    if (options.frames) {
      segmentFrames = Math.max(17, Math.round(options.frames / segmentCount));
    } else {
      segmentDuration = Math.max(1, Math.round(options.duration / segmentCount));
    }
    const videoPrompt = options.angleDescription || options.prompt || 'smooth camera rotation';
    const clipPaths = [];

    for (let i = 0; i < videoFrames.length; i++) {
      const startPath = videoFrames[i];
      const endPath = videoFrames[(i + 1) % videoFrames.length];

      // Validate i2v reference resizing constraints for this clip
      let startBuffer = readFileSync(startPath);
      let endBuffer = readFileSync(endPath);
      const startDims = getImageDimensionsFromBuffer(startBuffer);
      let clipWidth = options.width;
      let clipHeight = options.height;
      let needsResize = false;

      if (startDims?.width && startDims?.height) {
        const predicted = predictSharpInsideResizeDims(startDims.width, startDims.height, clipWidth, clipHeight);
        if (predicted && (predicted.width % videoDimensionRules.dimensionMultiple !== 0 || predicted.height % videoDimensionRules.dimensionMultiple !== 0)) {
          // The resized reference will miss the model divisor, so adjust.
          const candidate = pickCompatibleI2vBoundingBox(startDims.width, startDims.height, clipWidth, clipHeight, { rules: videoDimensionRules });
          if (!candidate) {
            // No perfect match - will pre-resize the reference frames
            needsResize = true;
            if (i === 0 && !options.quiet) {
              console.error(
                `360 video reference frames will be pre-resized to model-compatible dimensions ` +
                `because no compatible bounding box exists.`
              );
            }
          } else {
            // Auto-adjust to compatible size
            if (!cliSet.width && !cliSet.height && !options.strictSize) {
              clipWidth = candidate.width;
              clipHeight = candidate.height;
              if (i === 0 && !options.quiet) {
                console.error(
                  `Auto-adjusted 360 video clip size from ${options.width}x${options.height} ` +
                  `to ${clipWidth}x${clipHeight} so resized reference is divisible by ${videoDimensionRules.dimensionMultiple} ` +
                  `(would have been ${predicted.width}x${predicted.height}).`
                );
              }
            } else if (options.strictSize) {
              fatalCliError(
                `Reference frame ${startDims.width}x${startDims.height} would resize to ${predicted.width}x${predicted.height}, ` +
                `but both dimensions must be divisible by ${videoDimensionRules.dimensionMultiple}.`,
                {
                  code: 'INVALID_VIDEO_SIZE',
                  details: {
                    clipIndex: i + 1,
                    reference: { width: startDims.width, height: startDims.height },
                    requested: { width: clipWidth, height: clipHeight },
                    resized: predicted
                  },
                  hint: `Try: --width ${candidate.width} --height ${candidate.height} (or omit --strict-size)`
                }
              );
            } else {
              // User specified explicit dimensions but not --strict-size, auto-adjust anyway
              clipWidth = candidate.width;
              clipHeight = candidate.height;
              if (i === 0 && !options.quiet) {
                console.error(
                  `Warning: Adjusted 360 video clip size from ${options.width}x${options.height} ` +
                  `to ${clipWidth}x${clipHeight} because resized reference would be ${predicted.width}x${predicted.height} ` +
                  `(not divisible by ${videoDimensionRules.dimensionMultiple}). Use --strict-size to fail instead.`
                );
              }
            }
          }
        }
      }

      // Pre-resize reference frames if needed
      if (needsResize && startDims?.width && startDims?.height) {
        startBuffer = await resizeImageBufferForVideo(startBuffer, startDims.width, startDims.height, videoDimensionRules, videoFrameScale(videoModelId));
        const endDims = getImageDimensionsFromBuffer(endBuffer);
        if (endDims?.width && endDims?.height) {
          endBuffer = await resizeImageBufferForVideo(endBuffer, endDims.width, endDims.height, videoDimensionRules, videoFrameScale(videoModelId));
        }
        const resizedDims = getImageDimensionsFromBuffer(startBuffer);
        if (i === 0 && !options.quiet) {
          console.error(
            `Pre-resized 360 video frames from ${startDims.width}x${startDims.height} to ${resizedDims.width}x${resizedDims.height} ` +
            `(divisible by ${videoDimensionRules.dimensionMultiple}) to ensure i2v compatibility.`
          );
        }
      }

      const clipConfig = {
        modelId: videoModelId,
        positivePrompt: videoPrompt,
        negativePrompt: '',
        stylePrompt: '',
        numberOfMedia: 1,
        referenceImage: startBuffer,
        referenceImageEnd: endBuffer,
        fps: options.fps,
        width: clipWidth,
        height: clipHeight,
        tokenType: options.tokenType || 'spark',
        waitForCompletion: true,
        disableNSFWFilter: options.noFilter === true
      };
      if (segmentFrames) {
        clipConfig.frames = segmentFrames;
      } else {
        clipConfig.duration = segmentDuration;
      }
      if (videoSteps) {
        clipConfig.steps = videoSteps;
      }
      if (videoGuidance !== null && videoGuidance !== undefined) {
        clipConfig.guidance = videoGuidance;
      }
      if (options.autoResizeVideoAssets !== null) {
        clipConfig.autoResizeVideoAssets = options.autoResizeVideoAssets;
      }
      const stopWatching = watchForConnectionTakeover(client);
      const clipResult = await client.createVideoProject(withBillingMode(clipConfig)).finally(stopWatching);

      // Check for errors in the response (e.g., insufficient tokens)
      if (clipResult?.error || clipResult?.message) {
        throw buildProjectResultError(clipResult);
      }

      if (clipResult?.project?.jobs?.some((job) => job.isWithheld)) {
        throw sensitiveContentWithheldError();
      }
      const clipUrl = clipResult?.videoUrls?.[0];
      if (!clipUrl) {
        throw new Error('No video URL returned for 360 segment.');
      }
      const clipPath = join(clipDir, `segment-${i + 1}.mp4`);
      await downloadUrlToFile(clipUrl, clipPath, { projectId: clipResult?.project?.id });
      clipPaths.push(clipPath);
    }

    await buildConcatVideoFromClips(videoOutputPath, clipPaths);
    if (!options.quiet) {
      console.error(`Saved 360 video: ${videoOutputPath}`);
    }
  }
  if (videoOutputPath) {
    renderInfo.videoPath = videoOutputPath;
    renderInfo.videoModel = videoModelId;
  }
  saveLastRender(renderInfo);

  if (options.json) {
    console.log(JSON.stringify({
      success: true,
      type: renderInfo.type,
      model: renderInfo.model,
      width: renderInfo.width,
      height: renderInfo.height,
      count: renderInfo.count,
      tokenType: renderInfo.tokenType,
      seed: renderInfo.seed,
      seedStrategy: renderInfo.seedStrategy,
      outputFormat: renderInfo.outputFormat,
      sampler: renderInfo.sampler,
      scheduler: renderInfo.scheduler,
      loras: renderInfo.loras,
      loraStrengths: renderInfo.loraStrengths,
      videoPath: renderInfo.videoPath || null,
      videoModel: renderInfo.videoModel || null,
      angles: angleResults
    }));
  } else {
    if (videoOutputPath) {
      console.log(`video: ${videoOutputPath}`);
    }
    angleResults.forEach((angle) => {
      angle.urls.forEach((url, index) => {
        const suffix = angle.urls.length > 1 ? `#${index + 1}` : '';
        console.log(`${angle.azimuth}${suffix}: ${url}`);
      });
    });
  }
}

// Wan 3 preflight canvas: the requested tier (480/720/1080, default 720) at the
// requested ratio, or in the first frame's shape for image-to-video. Explicit
// -w/-h (or exact pixels in the prompt) skip this and are sent as given.
function applyWan3Canvas() {
  const requestedTier = (cliSet.targetResolution || targetResolutionFromPrompt)
    ? options.targetResolution
    : WAN3_DEFAULT_RESOLUTION;
  options._wan3Tier = wan3ResolutionTier(requestedTier);
  if (options.videoWorkflow === 'i2v' && (options.refImage || options.refImageEnd)) {
    // A URL frame is measured again once it is downloaded (see
    // applyWan3FrameCanvas at the render), so its canvas is provisional here.
    options._wan3CanvasFollowsFrame = true;
    const framePath = options.refImage || options.refImageEnd;
    if (!isHttpUrl(framePath) && existsSync(framePath)) {
      const dims = getImageDimensionsFromBuffer(readFileSync(framePath));
      if (dims?.width && dims?.height) {
        applyWan3FrameCanvas(dims.width, dims.height);
        return;
      }
    }
  }
  let ratio = wan3FixedRatio();
  if (!ratio && aspectRatioFromPrompt) {
    const promptShape = dimensionsForAspectRatio(1000, 1000, aspectRatioFromPrompt);
    if (promptShape) ratio = nearestWan3Ratio(promptShape.width, promptShape.height);
  }
  const canvas = wan3BucketCanvas(ratio || '16:9', options._wan3Tier);
  options.width = canvas.width;
  options.height = canvas.height;
}

function wan3FixedRatio() {
  return options.wan3Ratio !== 'adaptive' && Object.hasOwn(WAN3_DIMENSION_BUCKETS, options.wan3Ratio)
    ? options.wan3Ratio
    : null;
}

// Returns true when the canvas changed.
function applyWan3FrameCanvas(frameWidth, frameHeight) {
  const fixedRatio = wan3FixedRatio();
  if (fixedRatio && nearestWan3Ratio(frameWidth, frameHeight) !== fixedRatio && !options.quiet && !options._wan3RatioNoticeShown) {
    options._wan3RatioNoticeShown = true;
    console.error(
      `Wan 3 image-to-video follows the first frame's shape (${frameWidth}x${frameHeight}); ` +
      `--wan3-ratio ${fixedRatio} does not crop it. Crop the image first for a ${fixedRatio} video.`
    );
  }
  const canvas = wan3FrameCanvas(frameWidth, frameHeight, options._wan3Tier);
  const changed = canvas.width !== options.width || canvas.height !== options.height;
  options.width = canvas.width;
  options.height = canvas.height;
  return changed;
}

function happywanFixedRatio() {
  return options.wan3Ratio !== 'adaptive' && Object.hasOwn(HAPPYWAN_DIMENSION_BUCKETS, options.wan3Ratio)
    ? options.wan3Ratio
    : null;
}

function resolvedHappywanProjectRatio() {
  if (cliSet.videoRatio) return options.wan3Ratio;
  if (cliSet.width || cliSet.height || widthFromPrompt || heightFromPrompt || aspectRatioFromPrompt) {
    return nearestHappywanRatio(options.width, options.height);
  }
  return 'adaptive';
}

function applyHappywanCanvas() {
  const requestedTier = (cliSet.targetResolution || targetResolutionFromPrompt)
    ? options.targetResolution
    : HAPPYWAN_DEFAULT_RESOLUTION;
  options._happywanTier = happywanResolutionTier(requestedTier);
  if (options.videoWorkflow === 'i2v' && (options.refImage || options.refImageEnd)) {
    options._happywanCanvasFollowsFrame = true;
    const framePath = options.refImage || options.refImageEnd;
    if (!isHttpUrl(framePath) && existsSync(framePath)) {
      const dims = getImageDimensionsFromBuffer(readFileSync(framePath));
      if (dims?.width && dims?.height) {
        applyHappywanFrameCanvas(dims.width, dims.height);
        return;
      }
    }
  }
  let ratio = happywanFixedRatio();
  if (!ratio && aspectRatioFromPrompt) {
    const promptShape = dimensionsForAspectRatio(1000, 1000, aspectRatioFromPrompt);
    if (promptShape) ratio = nearestHappywanRatio(promptShape.width, promptShape.height);
  }
  const canvas = happywanBucketCanvas(ratio || '16:9', options._happywanTier);
  options.width = canvas.width;
  options.height = canvas.height;
}

function applyHappywanFrameCanvas(frameWidth, frameHeight) {
  const fixedRatio = happywanFixedRatio();
  if (fixedRatio && nearestHappywanRatio(frameWidth, frameHeight) !== fixedRatio && !options.quiet && !options._happywanRatioNoticeShown) {
    options._happywanRatioNoticeShown = true;
    console.error(
      `HappyWan image-to-video follows the first frame's shape (${frameWidth}x${frameHeight}); ` +
      `--video-ratio ${fixedRatio} does not crop it. Crop the image first for a ${fixedRatio} video.`
    );
  }
  const canvas = happywanFrameCanvas(frameWidth, frameHeight, options._happywanTier);
  const changed = canvas.width !== options.width || canvas.height !== options.height;
  options.width = canvas.width;
  options.height = canvas.height;
  return changed;
}

// The images of the MiniMax H3 FastH3 ia2v/flfa2v audio guide are first/last
// frame anchors exactly like i2v's, so they follow i2v's canvas and
// reference-resize rules. (Other ia2v models treat --ref as a loose reference.)
function videoWorkflowHasFrameAnchors() {
  return options.videoWorkflow === 'i2v'
    || (options.videoWorkflow === 'ia2v' && isMiniMaxH3AudioGuideModel(options.model));
}

// A Seedance 2.5 take (or draft) whose --ref/--ref-end are its first/last frames
// takes the preset for the frame's shape and sends the frames as given
// (seedanceFrameCanvas). A size asked for in pixels, or an explicit
// --auto-resize-assets choice, keeps the wrapper's frame fit.
function seedanceFramesAsGiven() {
  return isSeedance25Or26ModelSelectionLocal(options.model)
    && options.seedanceFinalize === null
    && !options.seedanceTaskType
    && Boolean(options.refImage || options.refImageEnd)
    && options.autoResizeVideoAssets === null
    && !cliSet.width && !cliSet.height && !exactPixelsFromPrompt;
}

// Seedance 2.5/2.6 edit/extend and HappyWan edit/extend inherit @Video1's
// aspect ratio on the provider (ratio="adaptive"), so align the submitted
// canvas width/height to @Video1's display geometry at the requested resolution
// tier. Keeps quotes, summaries, and project history dimensions accurate.
async function applyInheritedSourceVideoCanvas() {
  if (!options.video || !options.refVideo) return;
  if (cliSet.width || cliSet.height || exactPixelsFromPrompt) return;

  const isSeedanceSourceTask =
    isSeedance25Or26ModelSelectionLocal(options.model)
    && options.seedanceFinalize === null
    && (options.seedanceTaskType === 'edit' || options.seedanceTaskType === 'extend');
  const isHappywanSourceTask =
    isHappywanModelLocal(options.model)
    && (options.referenceTaskType === 'edit' || options.referenceTaskType === 'extend');

  if (!isSeedanceSourceTask && !isHappywanSourceTask) return;
  if (isHttpUrl(options.refVideo) || !existsSync(options.refVideo)) return;

  const dims = await probeVideoDisplayDimensions(options.refVideo);
  if (!dims?.width || !dims?.height) return;

  if (isSeedanceSourceTask) {
    Object.assign(options, seedanceFrameCanvas(dims.width, dims.height, resolveSeedanceCanvasBand()));
    return;
  }

  if (isHappywanSourceTask) {
    const tier = options._happywanTier || happywanResolutionTier(
      (cliSet.targetResolution || targetResolutionFromPrompt)
        ? options.targetResolution
        : HAPPYWAN_DEFAULT_RESOLUTION
    );
    const canvas = happywanFrameCanvas(dims.width, dims.height, tier);
    options.width = canvas.width;
    options.height = canvas.height;
  }
}

// The keyframes a render pinned, for --json output and render info.
function describeKeyframesForOutput() {
  return options.keyframes.map(({ image, seconds, frameIndex }) => ({
    image,
    seconds,
    frameIndex,
    clock: formatMiniMaxH3KeyframeClock(frameIndex)
  }));
}

// Load each --keyframe image as SDK keyframes, in time order. The Intelligence
// Client wrapper cover-crops each one onto the canvas the job renders exactly
// like the last frame (twice the canvas on two-stage models); with asset
// auto-resize off, the worker makes the same centred crop.
async function prepareMiniMaxH3Keyframes() {
  return Promise.all(options.keyframes.map(async (keyframe) => {
    const image = await fetchMediaBuffer(keyframe.image);
    const dims = await getVideoImageDimensionsFromBuffer(image);
    if (!dims?.width || !dims?.height) {
      const err = new Error(`Keyframe image ${keyframe.image} is not a readable image.`);
      err.code = 'INVALID_ARGUMENT';
      err.hint = 'Pass a PNG, JPEG or WebP still for each --keyframe.';
      err.details = { flag: '--keyframe', image: keyframe.image, seconds: keyframe.seconds };
      throw err;
    }
    return { image, frameIndex: keyframe.frameIndex };
  }));
}

function miniMaxH3R2vReferenceImageCount() {
  if (!isMiniMaxH3R2vModel(options.model)) return undefined;
  return (options.refImage ? 1 : 0)
    + (Array.isArray(options.contextImages) ? options.contextImages.length : 0);
}

function seedanceFinalResolutionOptions() {
  return options.seedanceFinalize !== null && cliSet.targetResolution
    ? { seedanceDraftFinalResolution: options.targetResolution === 2160 ? '4k' : '1080p' }
    : {};
}

// LoRAs Sogni charges for: every one the request names, except at strength 0.
function activeLoraCount(loras = [], strengths = []) {
  return loras.filter((_id, index) => strengths[index] !== 0).length;
}

// A video quote also counts the transition LoRA that applyLtxTransitionLora adds.
// LoRAs the request names replace it.
function videoLoraCount() {
  const addsTransition = Boolean(options.refImage && options.refImageEnd)
    && isLtxI2vTransitionModelId(options.model)
    && options.loras.length === 0;
  return activeLoraCount(options.loras, options.loraStrengths) + (addsTransition ? 1 : 0);
}

function resolveVideoSteps(model, defaults, explicit) {
  return model === 'pixverse-v7' ? undefined : resolveSharedVideoSteps(model, defaults, explicit);
}

function isStepFreeVendorVideo(model) {
  return isSeedanceModel(model) || isHappyHorseModel(model) || isWan3ModelLocal(model)
    || isHappywanModelLocal(model) || model === 'pixverse-v7';
}

async function buildVideoEstimateParams({ tokenType, steps }) {
  const isSeedanceVideo = isSeedanceModel(options.model);
  const isWan3Video = isWan3ModelLocal(options.model);
  const isHappywanVideo = isHappywanModelLocal(options.model);
  const isPixverseVideo = options.model === 'pixverse-v7';
  const isMiniMaxH3R2v = isMiniMaxH3R2vModel(options.model);
  const videoSources = [options.refVideo, ...options.refVideos].filter(Boolean);
  const referenceImageCount = miniMaxH3R2vReferenceImageCount();
  const loraCount = videoLoraCount();
  const params = {
    modelId: options.model,
    width: options.width,
    height: options.height,
    fps: options.fps,
    numberOfMedia: options.count,
    tokenType,
    network: projectNetwork(options.model),
    ...(options.priorityMode ? { priorityMode: true, billingMode: 'subscription' } : {}),
    ...(Number.isFinite(steps) && steps > 0 ? { steps } : {}),
    ...(options.frames ? { frames: options.frames } : { duration: options.duration }),
    ...(referenceImageCount !== undefined ? { referenceImageCount } : {}),
    // MiniMax H3 keyframes: two are included, each extra one adds output time.
    ...(options.keyframes.length > 0 ? { keyframeCount: options.keyframes.length } : {}),
    ...(loraCount > 0 ? { loraCount } : {}),
    ...(options.forecastCache ? { forecastCache: options.forecastCache } : {}),
    // Seedance 2.5 draft mode: a draft is quoted as its 480p job, a finalize
    // from its draft (the server ignores this request's size and length).
    ...(options.seedanceDraft ? { seedanceDraft: true } : {}),
    ...(options.seedanceFinalize !== null ? { seedanceDraftJobId: options.seedanceFinalize } : {}),
    ...(isHappywanVideo && options.referenceTaskType ? { referenceTaskType: options.referenceTaskType } : {}),
    ...seedanceFinalResolutionOptions()
  };

  if ((isSeedanceVideo || isWan3Video || isHappywanVideo || isPixverseVideo || isMiniMaxH3R2v) && videoSources.length > 0) {
    params.hasVideoInput = true;
    params.referenceVideoUrls = videoSources.filter(isHttpsUrl);
    if (videoSources.some(source => !isHttpsUrl(source))) {
      params.referenceVideo = true;
    }
    params.referenceVideoCount = videoSources.length;
    if (isWan3Video || isHappywanVideo || isPixverseVideo) {
      params.referenceVideoDurationSeconds = wan3ReferenceVideoDurationSeconds;
    } else if (isMiniMaxH3R2v) {
      const durations = await Promise.all(videoSources.map(async (source, index) => {
        const duration = await probeLocalMediaDurationSeconds(source)
          ?? await probeMediaBufferDurationSeconds(
            await fetchMediaBuffer(source),
            mediaFilenameFromSource(source, `h3-reference-video-${index + 1}.mp4`)
          );
        if (!Number.isFinite(duration) || duration < 2 || duration > 15) {
          throw new Error(`MiniMax H3 reference video ${index + 1} must be between 2 and 15 seconds.`);
        }
        return duration;
      }));
      params.referenceVideoDurationSeconds = durations.reduce((sum, duration) => sum + duration, 0);
    }
  }

  return params;
}

function scaleDefaultVideoTimeoutFromEstimate(estimate, log) {
  if (cliSet.timeout || timeoutFromConfig || !estimate || typeof estimate !== 'object') return;
  const candidates = [
    estimate.estimatedTotalSeconds,
    estimate.estimatedRenderSeconds,
    estimate.benchmark?.estimatedTotalTimeSec,
    estimate.benchmark?.estimatedRenderTimeSec
  ].map(Number).filter((value) => Number.isFinite(value) && value > 0);
  if (candidates.length === 0) return;
  const estSec = Math.max(...candidates);
  const scaledTimeoutMs = Math.min(5400000, Math.ceil(estSec * 1.5) * 1000);
  if (scaledTimeoutMs > options.timeout) {
    options.timeout = scaledTimeoutMs;
    if (typeof log === 'function' && !options.quiet) {
      log(`Extended video wait timeout to ${Math.ceil(options.timeout / 1000)}s based on estimated render time (${Math.ceil(estSec)}s).`);
    }
  }
}

async function ensureSufficientVideoBalance(client, log) {
  if (!options.video || options.estimateVideoCost || options.quote) return;
  // Wan 3.0 Enhanced launch credits live in the server-side model ledger and
  // cannot be inferred from wallet balance. Let the socket apply credit first,
  // then enforce PAYG balance for any remainder.
  if (isWan3EnhancedModelLocal(options.model)) return;
  // Sogni Unlimited bills covered video jobs to the subscription, so a low
  // token balance must not block them client-side. Vendor models
  // (Seedance/HappyHorse) always bill Premium Spark and keep the check, as
  // does an explicit --billing-mode tokens opt-out. The server stays
  // authoritative: an uncovered job still fails there with enriched guidance.
  if (options.billingMode !== 'tokens' && !requiresSparkOnlyToken(options.model)) {
    const subscription = await fetchSubscriptionSnapshot(client, log);
    if (subscription?.active === true) return;
  }
  const tokenType = options.tokenType || 'spark';
  const tokenLabel = tokenType.toUpperCase();
  let balance;
  try {
    balance = await client.getBalance();
  } catch (err) {
    if (!options.quiet) {
      log(`Warning: Could not fetch balance (${err?.message || 'error'})`);
    }
    return;
  }
  const available = tokenType === 'sogni' ? balance.sogni : balance.spark;
  if (!Number.isFinite(available)) return;
  if (available <= 0) {
    throw buildBalanceError(
      `Insufficient ${tokenLabel} balance (have ${formatTokenValue(available)}).`,
      { tokenType, available }
    );
  }

  const modelDefaults = getModelDefaults(options.model, openclawConfig);
  const steps = resolveVideoSteps(options.model, modelDefaults, options.steps);
  if (!isStepFreeVendorVideo(options.model) && (!Number.isFinite(steps) || steps <= 0)) return;

  let estimate;
  try {
    estimate = await client.estimateVideoCost(await buildVideoEstimateParams({ tokenType, steps }));
  } catch (err) {
    if (!options.quiet) {
      log(`Warning: Could not estimate video cost (${err?.message || 'error'})`);
    }
    return;
  }
  scaleDefaultVideoTimeoutFromEstimate(estimate, log);
  const required = parseCostEstimate(estimate, tokenType);
  if (Number.isFinite(required) && available < required) {
    throw buildBalanceError(
      `Insufficient ${tokenLabel} balance for video render (need ~${formatTokenValue(required)}, ` +
      `have ${formatTokenValue(available)}).`,
      { tokenType, available, required }
    );
  }
}

// ---------------------------------------------------------------------------
// --quote: price the config a render was about to submit, then exit.
// ---------------------------------------------------------------------------

// Stands in for a reference upload --quote skips: no price depends on the URL.
const QUOTE_SKIPPED_UPLOAD_URL = 'https://quote.invalid/reference-not-uploaded';

// GPT Image options that change an image quote, as the SDK's estimate names them.
const IMAGE_ESTIMATE_PASSTHROUGH = [
  'gptImageQuality', 'gptImageFrameCount', 'gptImageFrameDurationMs', 'gptImageComplexity', 'templateVariant'
];
const IMAGE_ESTIMATE_OUTPUT_FORMATS = new Set(['png', 'jpg', 'webp', 'gif']);

// A refusal of the request itself (400 or 404 from the estimate endpoint, or
// the wrapper rejecting the estimate's parameters with a 400 validation error)
// means Sogni has no quote for it. Other failures, such as a lost connection
// or a rate limit, keep their error.
function asQuoteError(err) {
  if (err?.code === QUOTE_UNAVAILABLE) return err;
  const status = err?.status ?? err?.statusCode;
  if (status === 400 || status === 404) {
    return quoteUnavailableError(`Sogni has no quote for this request: ${cliErrorMessage(err)}`, { cause: err });
  }
  return err;
}

async function modelOptionsFor(client, modelId) {
  const projectsApi = sdkClientOf(client)?.projects;
  if (typeof projectsApi?.getModelOptions !== 'function') return null;
  try {
    return await projectsApi.getModelOptions(modelId);
  } catch {
    // Without the tier, its default steps are unknown and the caller refuses the quote.
    return null;
  }
}

// The steps Sogni prices a project at: the request's own, else the tier default.
async function pricedSteps(client, modelId, requested) {
  if (Number.isFinite(requested) && requested > 0) return requested;
  const fallback = (await modelOptionsFor(client, modelId))?.steps?.default;
  return Number.isFinite(fallback) && fallback > 0 ? fallback : null;
}

// Runs `run` while recording the parameters the wrapper hands to the SDK's
// `method`, so a quote reports the values it was priced on.
async function withRecordedSdkCall(target, method, run) {
  const original = target?.[method];
  if (typeof original !== 'function') return { result: await run(), recorded: null };
  let recorded = null;
  target[method] = function recordQuoteParams(params, ...rest) {
    recorded = params;
    return original.call(this, params, ...rest);
  };
  try {
    return { result: await run(), recorded };
  } finally {
    target[method] = original;
  }
}

async function quoteVideoConfig(client, config) {
  const tokenType = config.tokenType || 'spark';
  const projectsApi = sdkClientOf(client)?.projects;
  if (options.upscaleVideo || options.segmentVideo) {
    const source = options._videoUpscale?.source;
    const params = {
      model: config.modelId,
      tokenType,
      width: options.width,
      height: options.height,
      frames: options.frames,
      fps: options.fps,
      numberOfMedia: 1,
      network: config.network,
      ...(config.billingMode ? { billingMode: config.billingMode } : {}),
      ...(source ? { sourceWidth: source.width, sourceHeight: source.height } : {}),
      ...(config.sam3VideoPrompt ? { sam3VideoPrompt: config.sam3VideoPrompt } : {})
    };
    if (typeof projectsApi?.estimateVideoCost !== 'function') {
      throw quoteUnavailableError('This Sogni SDK cannot quote video upscaling or video selection.');
    }
    return {
      estimate: await projectsApi.estimateVideoCost(params),
      settings: {
        width: params.width,
        height: params.height,
        fps: params.fps,
        frames: params.frames,
        duration: params.frames / params.fps,
        count: 1,
        ...(source ? { sourceWidth: source.width, sourceHeight: source.height } : {}),
        ...(options._videoUpscale?.resolution ? { resolution: options._videoUpscale.resolution } : {})
      }
    };
  }

  const modelDefaults = getModelDefaults(options.model, openclawConfig);
  const steps = resolveVideoSteps(options.model, modelDefaults, options.steps);
  if (!isStepFreeVendorVideo(options.model) && (!Number.isFinite(steps) || steps <= 0)) {
    const err = new Error('--quote needs --steps for this video model (it has no default).');
    err.code = 'MISSING_STEPS';
    err.hint = 'Pass --steps explicitly (e.g. --steps 4 for lightx2v models).';
    throw err;
  }
  const params = await buildVideoEstimateParams({ tokenType, steps });
  // The wrapper fits the canvas to its model grid and reference shape before
  // the SDK sends the project, so the quote uses the size it would send.
  if (typeof client.prepareProjectConfig === 'function') {
    const prepared = await client.prepareProjectConfig({ ...config, type: 'video' });
    if (prepared?.width && prepared?.height) {
      params.width = prepared.width;
      params.height = prepared.height;
    }
  }
  if (config.billingMode) params.billingMode = config.billingMode;
  const { result: estimate, recorded } = await withRecordedSdkCall(
    projectsApi,
    'estimateVideoCost',
    () => client.estimateVideoCost(params)
  );
  const fps = recorded?.fps ?? params.fps;
  const frames = recorded?.frames ?? params.frames ?? null;
  const delivered = isMiniMaxH3TwoStageModel(options.model)
    ? minimaxH3TwoStageDeliveredSize(params.width, params.height)
    : null;
  const settings = options.seedanceFinalize !== null
    ? {
        // A finalize is priced from its draft's ratio and length.
        seedanceDraftJobId: options.seedanceFinalize,
        ...seedanceFinalResolutionOptions(),
        count: params.numberOfMedia
      }
    : {
        width: params.width,
        height: params.height,
        ...(delivered ? { deliveredWidth: delivered.width, deliveredHeight: delivered.height } : {}),
        fps,
        frames,
        // The clip's length, as a render's result reports it.
        duration: reportedVideoDuration(options.frames ? options.frames / options.fps : options.duration),
        ...(Number.isFinite(params.steps) ? { steps: params.steps } : {}),
        count: params.numberOfMedia,
        ...(params.keyframeCount ? { keyframeCount: params.keyframeCount } : {}),
        ...(params.loraCount ? { loraCount: params.loraCount } : {}),
        ...(params.forecastCache ? { forecastCache: params.forecastCache } : {}),
        ...(params.referenceImageCount !== undefined ? { referenceImageCount: params.referenceImageCount } : {}),
        ...(params.referenceVideoCount ? { referenceVideoCount: params.referenceVideoCount } : {}),
        ...(params.seedanceDraft ? { seedanceDraft: true } : {})
      };
  return { estimate, settings };
}

async function quoteAudioConfig(client, config) {
  const tokenType = config.tokenType || 'spark';
  if (config.network === 'relaxed') {
    // Sogni quotes music and speech at Fast prices only.
    throw quoteUnavailableError('Sogni quotes music and speech on the Fast network only.', {
      hint: 'Quote with --network fast, or render on Relaxed without --quote.'
    });
  }
  const steps = await pricedSteps(client, config.modelId, config.steps);
  if (!steps) {
    throw quoteUnavailableError(`Sogni has no quote for ${config.modelId}: its default step count is unknown.`);
  }
  const count = config.numberOfMedia || 1;
  if (options.seedAudio) {
    const socket = sdkClientOf(client)?.apiClient?.socket;
    if (typeof socket?.post !== 'function') throw quoteUnavailableError('This Sogni SDK cannot quote Seed Audio 1.5.');
    const response = await socket.post('/api/v1/job-audio/quote', {
      model: config.modelId,
      seedAudioOperation: config.seedAudioOperation,
      ...(config.seedAudioOperation !== 'translate' && options.seedAudioMaxBilledSeconds !== null && options.seedAudioMaxBilledSeconds !== undefined
        ? { maxBilledSeconds: options.seedAudioMaxBilledSeconds } : {}),
      ...(config.referenceVideoUrls?.length ? { referenceVideoUrls: config.referenceVideoUrls } : {}),
      ...(config.referenceAudioUrls?.length ? { referenceAudioUrls: config.referenceAudioUrls } : {}),
      ...(config.referenceImageUrls?.length ? { referenceImageUrls: config.referenceImageUrls } : {}),
      tokenType,
      numberOfMedia: count
    });
    const project = response?.quote?.project;
    if (!project) throw quoteUnavailableError('Sogni returned no price for this Seed Audio request.');
    return {
      estimate: {
        spark: project.costInSpark,
        sogni: project.costInSogni,
        usd: project.costInUSD,
        ...(response.quoteId ? { quoteId: response.quoteId } : {})
      },
      settings: { operation: config.seedAudioOperation, count }
    };
  }
  if (options.speech) {
    // Speech is priced per character of script. Seed TTS 3.0 counts Han
    // characters as 2 billable units; Qwen3-TTS counts UTF-16 length.
    const socket = sdkClientOf(client)?.apiClient?.socket;
    if (typeof socket?.get !== 'function') throw quoteUnavailableError('This Sogni SDK cannot quote speech.');
    const characters = config.modelId === SEED_TTS_MODEL_ID
      ? countSeedTtsCharacters(config.positivePrompt || '')
      : String(config.positivePrompt || '').length;
    const speechSteps = config.modelId === SEED_TTS_MODEL_ID ? 1 : steps;
    const path = '/api/v1/job-audio/estimate/'
      + [tokenType, config.modelId, 30, speechSteps, count].map((part) => encodeURIComponent(part)).join('/');
    const response = await socket.get(path, {
      characters,
      ...(config.network ? { network: config.network } : {}),
      ...(config.billingMode ? { billingMode: config.billingMode } : {})
    });
    const project = response?.quote?.project;
    if (!project) throw quoteUnavailableError('Sogni returned no price for this speech request.');
    return {
      estimate: {
        spark: project.costInSpark,
        sogni: project.costInSogni,
        usd: project.costInUSD,
        estimatedRenderSeconds: response.benchmark?.estimatedRenderTimeSec,
        estimatedTotalSeconds: response.benchmark?.estimatedTotalTimeSec,
        dailyFairUsePct: response.dailyFairUse?.pct
      },
      settings: { characters, count }
    };
  }
  const estimate = await client.estimateAudioCost({
    modelId: config.modelId,
    duration: config.duration,
    steps,
    numberOfMedia: count,
    tokenType,
    ...(config.network ? { network: config.network } : {}),
    ...(config.billingMode ? { billingMode: config.billingMode } : {}),
    ...(config.priorityMode !== undefined ? { priorityMode: config.priorityMode } : {})
  });
  return { estimate, settings: { duration: config.duration, steps, count } };
}

async function quoteImageConfig(client, config) {
  const tokenType = config.tokenType || 'spark';
  const projectsApi = sdkClientOf(client)?.projects;
  if (typeof projectsApi?.estimateCost !== 'function') throw quoteUnavailableError('This Sogni SDK cannot quote images.');
  const modelId = config.modelId;
  const pixal3d = modelId === PIXAL3D_MODEL_ID || modelId === PIXAL3D_MULTIVIEW_MODEL_ID;
  if (pixal3d && config.shapeResolution !== undefined && config.shapeResolution !== 1024) {
    throw quoteUnavailableError('Sogni\'s image quote in this SDK prices Pixal3D at its default shape resolution only.', {
      hint: 'Quote without --shape-resolution, or render without --quote.'
    });
  }
  const segmentation = modelId === SAM3_MODEL_ID;
  const steps = await pricedSteps(client, modelId, config.steps);
  if (!steps) throw quoteUnavailableError(`Sogni has no quote for ${modelId}: its default step count is unknown.`);
  let { width, height } = config;
  // Sogni renders an InstantID face transfer requested at 1024x1024 at 1016x1016.
  if (config.controlNet?.name === 'instantid' && width === 1024 && height === 1024) {
    width = 1016;
    height = 1016;
  }
  const contextImages = Array.isArray(config.contextImages) ? config.contextImages.length : 0;
  const outputFormat = IMAGE_ESTIMATE_OUTPUT_FORMATS.has(config.outputFormat) ? config.outputFormat : undefined;
  const loraCount = activeLoraCount(config.loras, config.loraStrengths);
  const params = {
    network: config.network,
    tokenType,
    model: modelId,
    // Segmentation always renders one mask; utilities render no previews.
    imageCount: segmentation ? 1 : (config.numberOfMedia || 1),
    stepCount: steps,
    previewCount: segmentation || pixal3d ? 0 : (config.numberOfPreviews || 0),
    cnEnabled: Boolean(config.controlNet),
    ...(config.startingImage ? { startingImageStrength: config.startingImageStrength ?? 0.5 } : {}),
    ...(config.sizePreset && config.sizePreset !== 'custom'
      ? { sizePreset: config.sizePreset }
      : (width && height ? { width, height } : {})),
    ...(config.sampler ? { sampler: config.sampler } : {}),
    ...(config.guidance !== undefined ? { guidance: config.guidance } : {}),
    contextImages,
    ...(loraCount > 0 ? { loraCount } : {}),
    ...(outputFormat ? { outputFormat } : {}),
    ...(config.billingMode ? { billingMode: config.billingMode } : {}),
    ...(config.priorityMode !== undefined ? { priorityMode: config.priorityMode } : {})
  };
  for (const key of IMAGE_ESTIMATE_PASSTHROUGH) {
    if (config[key] !== undefined) params[key] = config[key];
  }
  // A cutout is the source's size, which the config does not carry.
  const outputSize = width && height
    ? { width, height }
    : (options.removeBackground ? { width: options.width, height: options.height } : {});
  return {
    estimate: await projectsApi.estimateCost(params),
    settings: {
      ...outputSize,
      count: params.imageCount,
      steps,
      ...(contextImages ? { referenceImages: contextImages } : {}),
      ...(outputFormat ? { outputFormat } : {}),
      ...(params.gptImageQuality ? { quality: params.gptImageQuality } : {}),
      ...(params.gptImageFrameCount !== undefined ? { frameCount: params.gptImageFrameCount } : {})
    }
  };
}

function quoteMedia(projectType) {
  if (projectType === 'video' || projectType === 'audio') return projectType;
  return options.imageTo3d ? 'model' : 'image';
}

async function quoteProjectConfig(client, projectType, config) {
  let quoted;
  try {
    quoted = projectType === 'video'
      ? await quoteVideoConfig(client, config)
      : projectType === 'audio'
        ? await quoteAudioConfig(client, config)
        : await quoteImageConfig(client, config);
  } catch (err) {
    throw asQuoteError(err);
  }
  const subscription = await fetchSubscriptionSnapshot(client, null);
  let balance = null;
  try {
    balance = await client.getBalance();
  } catch { /* the balance is best effort; the quote stands without it */ }
  return buildQuoteResult({
    media: quoteMedia(projectType),
    model: config.modelId,
    network: config.network,
    tokenType: config.tokenType || 'spark',
    settings: quoted.settings,
    estimate: quoted.estimate,
    partnerModel: requiresSparkOnlyToken(config.modelId),
    subscription,
    balance,
    billingMode: config.billingMode
  });
}

function formatQuoteAmount(price) {
  const parts = [];
  if (price.spark !== undefined) parts.push(`${formatTokenValue(price.spark)} Spark`);
  if (price.sogni !== undefined) parts.push(`${formatTokenValue(price.sogni)} SOGNI`);
  if (price.usd !== undefined) parts.push(`$${price.usd}`);
  return parts.join(' / ') || 'unknown';
}

function printQuote(quote) {
  if (options.json) {
    console.log(JSON.stringify(quote));
    return;
  }
  console.log(`Price: ${formatQuoteAmount(quote.price)} (${quote.model}, ${quote.network})`);
  if (quote.memberPrice) {
    console.log(`Member price: ${formatQuoteAmount(quote.memberPrice)} (${quote.memberPrice.discountBps / 100}% off)`);
  }
  console.log(`Plan: ${quote.planCovered ? 'covers this render' : 'does not cover this render'}`);
  if (quote.time?.totalSeconds !== undefined || quote.time?.renderSeconds !== undefined) {
    console.log(`Time: ${quote.time.totalSeconds ?? quote.time.renderSeconds}s`
      + (quote.time.renderSeconds !== undefined ? ` (render ${quote.time.renderSeconds}s)` : ''));
  }
  if (quote.balance) {
    console.log(`Balance: ${formatTokenValue(quote.balance.spark)} Spark, ${formatTokenValue(quote.balance.sogni)} SOGNI`);
  }
}

/**
 * --quote: each create call prices the config it receives, prints the quote
 * and ends the run, so the quote covers exactly what the render would submit.
 * Nothing is submitted and no render state is written.
 */
function installQuoteInterceptor(client) {
  for (const [method, projectType] of [
    ['createImageProject', 'image'],
    ['createImageEditProject', 'image'],
    ['createVideoProject', 'video'],
    ['createAudioProject', 'audio']
  ]) {
    client[method] = async (config) => {
      printQuote(await quoteProjectConfig(client, projectType, config));
      try {
        await Promise.race([client.disconnect(), new Promise((resolve) => setTimeout(resolve, 1000))]);
      } catch { /* exiting either way */ }
      await flushStdout();
      process.exit(0);
    };
  }
}

// ---------------------------------------------------------------------------
// --receipt: the charge Sogni recorded for this run's projects.
// ---------------------------------------------------------------------------

async function readRunCharge(client, projectIds) {
  const projectsApi = sdkClientOf(client)?.projects;
  if (typeof projectsApi?.getStatus !== 'function') {
    return { charge: null, chargeUnavailable: 'This Sogni SDK cannot read project records.' };
  }
  const records = [];
  try {
    for (const projectId of projectIds) records.push(await projectsApi.getStatus(projectId));
  } catch (err) {
    const reason = String(cliErrorMessage(err) || 'error').slice(0, 200);
    return { charge: null, chargeUnavailable: `Sogni's project record could not be read (${reason}).` };
  }
  return chargeFromProjectRecords(records);
}

function describeCharge(receipt) {
  if (!receipt.charge) return `Charge unavailable: ${receipt.chargeUnavailable}`;
  const { paidBy, amount, value } = receipt.charge;
  const worth = value ? `; value ${formatQuoteAmount(value)}` : '';
  if (paidBy === 'plan') return `Charge: covered by your plan${worth}`;
  if (paidBy === 'credit') return `Charge: covered by promotional credit${worth}`;
  const paid = paidBy === 'sogni' ? `${formatTokenValue(amount.sogni)} SOGNI` : `${formatTokenValue(amount.spark)} Spark`;
  return `Charge: ${paid} ($${amount.usd})`;
}

// --progress-events: projects this run submitted, whose events it reports.
const runProjectIds = new Set();

function createSogniEventWriter() {
  return createProgressEventWriter({ write: (line) => process.stderr.write(line) });
}

// ---------------------------------------------------------------------------
// Token auto-fallback: resolve 'auto' to 'spark', retry with 'sogni' on
// insufficient balance errors for native Sogni models. External API-backed
// models are Spark-only and must not silently fall back to SOGNI tokens.
// ---------------------------------------------------------------------------
const _requiresSparkOnlyToken = requiresSparkOnlyToken(options.model);
if (_requiresSparkOnlyToken && options.tokenType === 'sogni') {
  if (!options.quiet) {
    console.error(`${options.model} requires SPARK tokens; using --token-type spark.`);
  }
  options.tokenType = 'spark';
}
const _isAutoToken = options.tokenType === 'auto';
if (_isAutoToken) {
  options.tokenType = 'spark';
}
const _allowAutoTokenFallback = _isAutoToken && !_requiresSparkOnlyToken;

const DOCTOR_AUTH_TIMEOUT_MS = 15000;

// `sogni-agent doctor` / `--doctor`: one deterministic install health check.
// Agents are told to run this as the verification gate after installing.
async function runDoctor() {
  const checks = [];
  const add = (id, status, detail) => { checks.push({ id, status, detail }); };

  // The zero-dependency guard in node-version-check.mjs already hard-exits on
  // unsupported Node, so reaching this line means the floor is satisfied.
  add('node', 'pass', `v${process.versions.node} (>= 22.11.0 required)`);

  let creds = null;
  try {
    creds = loadCredentials();
    const fileHasKey = existsSync(CREDENTIALS_PATH) &&
      Boolean(parseCredentialsFile(readFileSync(CREDENTIALS_PATH, 'utf8')).SOGNI_API_KEY);
    add('credentials', 'pass', fileHasKey
      ? `SOGNI_API_KEY found in ${CREDENTIALS_PATH}`
      : 'SOGNI_API_KEY found in environment');
  } catch (err) {
    add('credentials', 'fail', `${err.message}${err.hint ? ` — ${err.hint}` : ''}`);
  }

  if (process.platform !== 'win32' && existsSync(CREDENTIALS_PATH)) {
    try {
      const mode = statSync(CREDENTIALS_PATH).mode & 0o777;
      if (mode & 0o077) {
        add('credentials-permissions', 'warn',
          `file mode ${mode.toString(8)} is group/world accessible — run: chmod 600 ${CREDENTIALS_PATH}`);
      } else {
        add('credentials-permissions', 'pass', 'credentials file is private (600)');
      }
    } catch { /* permissions probe is best-effort */ }
  }

  const configDir = join(homedir(), '.config', 'sogni');
  try {
    mkdirSync(configDir, { recursive: true });
    const probePath = join(configDir, `.doctor-probe-${process.pid}`);
    writeFileSync(probePath, 'ok');
    unlinkSync(probePath);
    add('config-dir', 'pass', `${configDir} is writable`);
  } catch (err) {
    add('config-dir', 'fail', `${configDir} is not writable (${err?.code || err}) — personas/memories/last-render need it`);
  }

  try {
    await ensureFfmpegAvailable('the doctor check');
    add('ffmpeg', 'pass', 'found (used by --concat-videos, --remix-audio, --angles-360-video)');
  } catch {
    add('ffmpeg', 'warn', 'not found — optional; install ffmpeg or set FFMPEG_PATH for local video/audio utilities');
  }

  add('media-inbound', existsSync(MEDIA_INBOUND_DIR) ? 'pass' : 'warn',
    existsSync(MEDIA_INBOUND_DIR)
      ? MEDIA_INBOUND_DIR
      : `${MEDIA_INBOUND_DIR} does not exist (only used by --list-media)`);

  if (creds?.SOGNI_API_KEY) {
    let doctorClient = null;
    try {
      doctorClient = createSkillSogniClient(creds, getOrCreateSogniAppId());
      const authFlow = (async () => {
        await connectSogniClient(doctorClient);
        const balance = await doctorClient.getBalance();
        // Identity + entitlement are best-effort: an old wrapper or a flaky
        // subscription endpoint must not fail the auth check itself.
        let accountInfo = null;
        if (typeof doctorClient.getAccountInfo === 'function') {
          try {
            accountInfo = await doctorClient.getAccountInfo();
          } catch { /* ignore */ }
        }
        const subscription = await fetchSubscriptionSnapshot(doctorClient, null);
        return { balance, accountInfo, subscription };
      })();
      const { balance, accountInfo, subscription } = await Promise.race([
        authFlow,
        new Promise((_, reject) => setTimeout(
          () => reject(Object.assign(new Error('timed out'), { code: 'DOCTOR_TIMEOUT' })),
          DOCTOR_AUTH_TIMEOUT_MS
        ))
      ]);
      const spark = Number.parseFloat(balance?.spark);
      const sogni = Number.parseFloat(balance?.sogni);
      const identity = accountInfo?.username ? `user ${accountInfo.username}, ` : '';
      add('auth', 'pass',
        `API key accepted (${identity}SPARK ${Number.isFinite(spark) ? spark : '?'}, SOGNI ${Number.isFinite(sogni) ? sogni : '?'})`);
      if (subscription) {
        if (subscription.active === true) {
          add('plan', 'pass', describeSubscription(subscription));
        } else if (Number.isFinite(spark) && spark <= 0 && Number.isFinite(sogni) && sogni <= 0) {
          add('plan', 'warn', 'no subscription and no token balance — renders will fail until you buy Spark Packs or subscribe');
        } else {
          add('plan', 'pass', 'none — renders bill Spark/SOGNI from this account\'s balance');
        }
      }
    } catch (err) {
      if (isInvalidApiKeyError(err)) {
        add('auth', 'fail', 'API key rejected — run: sogni-agent login --replace (or get a fresh key at https://dashboard.sogni.ai/api-key)');
      } else {
        add('auth', 'warn', `could not verify the key (network?): ${err?.message || err}`);
      }
    } finally {
      try {
        if (doctorClient?.isConnected?.()) {
          await Promise.race([doctorClient.disconnect(), new Promise(resolve => setTimeout(resolve, 1000))]);
        }
      } catch { /* ignore */ }
    }
  } else {
    add('auth', 'skip', 'skipped — no API key to verify');
  }

  const updateState = readUpdateCheckState();
  if (updateState?.lastKnownLatest && compareSogniSemver(updateState.lastKnownLatest, PACKAGE_VERSION) > 0) {
    add('version', 'warn', `${PACKAGE_VERSION} installed; ${updateState.lastKnownLatest} available — run: sogni-agent self-update`);
  } else {
    add('version', 'pass', `${PACKAGE_VERSION}${updateState?.lastKnownLatest ? ` (latest known: ${updateState.lastKnownLatest})` : ''}`);
  }

  const healthy = checks.every((check) => check.status !== 'fail');
  if (options.json || JSON_ERROR_MODE) {
    console.log(JSON.stringify({
      success: healthy,
      type: 'doctor',
      healthy,
      checks,
      version: PACKAGE_VERSION,
      timestamp: new Date().toISOString()
    }));
  } else {
    const icons = { pass: '✓', warn: '!', fail: '✗', skip: '-' };
    console.log('sogni-agent doctor');
    for (const check of checks) {
      console.log(`  ${icons[check.status] || '?'} ${check.id.padEnd(25)} ${check.detail}`);
    }
    console.log(healthy ? 'Result: healthy' : 'Result: problems found (fix the ✗ items above)');
  }
  return healthy ? 0 : 1;
}

async function main() {
  let exitCode = 0;
  const log = options.quiet ? () => {} : console.error.bind(console);
  let client = null;

  try {
    resultDownloadBudget();
    if (options.video && isWan3ModelLocal(options.model)) {
      await prepareWan3ReferenceMediaPlan();
    } else if (options.video && options.model === 'pixverse-v7') {
      await preparePixverseReferenceMediaPlan();
    } else if (options.video && isHappywanModelLocal(options.model)) {
      await prepareHappywanReferenceMediaPlan();
    }
    await applyInheritedSourceVideoCanvas();

    if (options.showVersion) {
      if (options.json) {
        console.log(JSON.stringify({
          success: true,
          type: 'version',
          name: 'sogni-creative-agent-skill',
          version: PACKAGE_VERSION,
          timestamp: new Date().toISOString()
        }));
      } else {
        console.log(PACKAGE_VERSION);
      }
      return;
    }

    if (options.doctor) {
      // runDoctor manages (and disconnects) its own client; exit directly so
      // the success-path `process.exit(0)` in the main().then() tail cannot
      // mask a failing health check.
      process.exit(await runDoctor());
    }

    // --- Utility commands (no Sogni auth required) ---

    // Memory commands
    if (options.memoryAction) {
      const jsonOut = options.json || JSON_ERROR_MODE;
      if (options.memoryAction === 'list') {
        const memories = loadMemories();
        if (jsonOut) {
          console.log(JSON.stringify({ success: true, type: 'memory-list', memories, timestamp: new Date().toISOString() }));
        } else {
          if (memories.length === 0) { console.log('No memories saved.'); }
          else { memories.forEach(m => console.log(`  ${m.key}: ${m.value} [${m.category || 'preference'}]`)); }
        }
      } else if (options.memoryAction === 'get') {
        const memories = loadMemories();
        const found = memories.find(m => m.key === options.memoryKey);
        if (jsonOut) {
          console.log(JSON.stringify({ success: true, type: 'memory-get', key: options.memoryKey, found: !!found, memory: found || null, timestamp: new Date().toISOString() }));
        } else {
          console.log(found ? `${found.key}: ${found.value}` : `Memory "${options.memoryKey}" not found.`);
        }
      } else if (options.memoryAction === 'set') {
        const action = memorySet(options.memoryKey, options.memoryValue, options.memoryCategory || 'preference');
        if (jsonOut) {
          console.log(JSON.stringify({ success: true, type: 'memory-set', action, key: options.memoryKey, value: options.memoryValue, timestamp: new Date().toISOString() }));
        } else {
          console.log(`Memory "${options.memoryKey}" ${action}.`);
        }
      } else if (options.memoryAction === 'remove') {
        const removed = memoryRemove(options.memoryKey);
        if (jsonOut) {
          console.log(JSON.stringify({ success: true, type: 'memory-remove', removed, key: options.memoryKey, timestamp: new Date().toISOString() }));
        } else {
          console.log(removed ? `Memory "${options.memoryKey}" removed.` : `Memory "${options.memoryKey}" not found.`);
        }
      }
      return;
    }

    // Personality commands
    if (options.personalityAction) {
      const jsonOut = options.json || JSON_ERROR_MODE;
      if (options.personalityAction === 'get') {
        const text = loadPersonality();
        if (jsonOut) {
          console.log(JSON.stringify({ success: true, type: 'personality-get', personality: text, timestamp: new Date().toISOString() }));
        } else {
          console.log(text || '(no personality set — using default)');
        }
      } else if (options.personalityAction === 'set') {
        savePersonality(options.personalityText);
        if (jsonOut) {
          console.log(JSON.stringify({ success: true, type: 'personality-set', personality: options.personalityText, timestamp: new Date().toISOString() }));
        } else {
          console.log('Personality saved.');
        }
      } else if (options.personalityAction === 'clear') {
        clearPersonality();
        if (jsonOut) {
          console.log(JSON.stringify({ success: true, type: 'personality-clear', timestamp: new Date().toISOString() }));
        } else {
          console.log('Personality cleared.');
        }
      }
      return;
    }

    // Persona commands (non-generate)
    if (options.personaAction && options.personaAction !== 'generate') {
      const jsonOut = options.json || JSON_ERROR_MODE;
      if (['list-account', 'import-account'].includes(options.personaAction)) {
        const apiKey = requireApiKeyCredentials(loadCredentials(), 'Account Personas');
        const requestJson = (path) => fetchApiJson(path, { apiKey });
        if (options.personaAction === 'list-account') {
          const payload = await requestJson('/v1/personas' + (options.personaAccountAfter ? '?after=' + encodeURIComponent(options.personaAccountAfter) : ''));
          if (jsonOut) console.log(JSON.stringify({ success: true, type: 'persona-list-account', ...payload.data }));
          else {
            for (const persona of payload.data.items ?? []) console.log(`${persona.name} (${persona.id})`);
            if (payload.data.nextCursor) console.log(`Next page: --persona-list-account --persona-account-after ${JSON.stringify(payload.data.nextCursor)}`);
          }
        } else {
          const persona = await importAccountPersona({
            id: options.personaName, directory: PERSONAS_DIR, existingPersonas: loadPersonas(), requestJson,
            requestBytes: async (path) => {
              const url = await buildSafeApiUrl(path);
              const response = await fetch(url, { headers: apiRequestHeaders(apiKey), redirect: 'error', signal: AbortSignal.timeout(DEFAULT_HTTP_TIMEOUT_MS) });
              if (!response.ok) throw new Error(`Could not download an original persona reference (HTTP ${response.status}).`);
              return Buffer.from(await response.arrayBuffer());
            },
          });
          savePersonasIndex([...loadPersonas(), persona]);
          if (jsonOut) console.log(JSON.stringify({ success: true, type: 'persona-import-account', persona }));
          else console.log(`Imported ${persona.name} with ${persona.references.length} original references. Use --persona ${JSON.stringify(persona.name)} to generate.`);
        }
      } else if (options.personaAction === 'list') {
        const personas = loadPersonas();
        if (jsonOut) {
          console.log(JSON.stringify({ success: true, type: 'persona-list', personas, timestamp: new Date().toISOString() }));
        } else {
          if (personas.length === 0) { console.log('No personas saved.'); }
          else { personas.forEach(p => console.log(`  ${p.name} (${p.relationship}) — ${p.description || 'no description'}${p.voiceClipPath ? ' [has voice]' : ''}`)); }
        }
      } else if (options.personaAction === 'add') {
        const photoPath = options.personaPhoto || options.refImage;
        if (!photoPath) {
          fatalCliError('--persona-add requires a reference photo (--ref <path>).', { code: 'INVALID_ARGUMENT' });
        }
        const persona = addPersona({
          name: options.personaName,
          relationship: options.personaRelationship,
          description: options.personaDescription,
          tags: options.personaTags,
          voice: options.personaVoice,
          photoPath,
          voiceClipPath: options.personaVoiceClip
        });
        if (jsonOut) {
          console.log(JSON.stringify({ success: true, type: 'persona-add', persona, timestamp: new Date().toISOString() }));
        } else {
          console.log(`Persona "${persona.name}" saved (${persona.relationship}).`);
          if (persona.photoPath) console.log(`  Photo: ${persona.photoPath}`);
          if (persona.voiceClipPath) console.log(`  Voice: ${persona.voiceClipPath}`);
        }
      } else if (options.personaAction === 'remove') {
        const removed = removePersona(options.personaName);
        if (jsonOut) {
          console.log(JSON.stringify({ success: true, type: 'persona-remove', removed, name: options.personaName, timestamp: new Date().toISOString() }));
        } else {
          console.log(removed ? `Persona "${options.personaName}" removed.` : `Persona "${options.personaName}" not found.`);
        }
      } else if (options.personaAction === 'resolve') {
        const persona = resolvePersonaByName(options.personaName);
        if (jsonOut) {
          console.log(JSON.stringify({ success: true, type: 'persona-resolve', found: !!persona, persona: persona || null, timestamp: new Date().toISOString() }));
        } else {
          if (!persona) { console.log(`Persona "${options.personaName}" not found.`); }
          else {
            console.log(`  Name: ${persona.name}`);
            console.log(`  Relationship: ${persona.relationship}`);
            if (persona.description) console.log(`  Description: ${persona.description}`);
            if (persona.tags?.length) console.log(`  Tags: ${persona.tags.join(', ')}`);
            if (persona.voice) console.log(`  Voice: ${persona.voice}`);
            if (persona.photoPath) console.log(`  Photo: ${persona.photoPath}`);
            if (persona.voiceClipPath) console.log(`  Voice clip: ${persona.voiceClipPath}`);
          }
        }
      }
      return;
    }

    if (options._resolvedPersona) {
      const persona = options._resolvedPersona;
      if (persona.photoPath && existsSync(persona.photoPath)) {
        log(`Using persona "${persona.name}" (${persona.relationship}) ${options.video ? 'photo as reference frame' : 'photo as context'}`);
      }
      if (options.video && options.referenceAudioIdentity) {
        log(`Using persona "${options._voicePersonaResolvedName || persona.name}" voice identity`);
      }
    }

    if (options.apiModelAction) {
      await runApiModels();
      return;
    }

    if (options.liveModelAction) {
      await runLiveModels();
      return;
    }

    if (options.personalLoraAction) {
      await runPersonalLoras();
      return;
    }

    if (options.loraCatalogAction) {
      await runLoraCatalog();
      return;
    }

    if (options.apiReplayAction) {
      await runApiReplay();
      return;
    }

    if (contractUtilityAction) {
      runContractDebugAction();
      return;
    }

    if (storyboardPlanUtilityAction) {
      runStoryboardPlanAction();
      return;
    }

    if (options.apiChat) {
      await runApiChat(log);
      return;
    }

    if (options.apiWorkflowAction) {
      await runApiWorkflow(log);
      return;
    }

    if (options.extractLastFrame) {
      const videoPath = sanitizePath(options.extractLastFrame, '--extract-last-frame video');
      const outputPath = sanitizePath(options.extractLastFrameOutput, '--extract-last-frame output');
      if (!existsSync(videoPath)) {
        const err = new Error(`Video file not found: ${videoPath}`);
        err.code = 'FILE_NOT_FOUND';
        throw err;
      }
      await extractLastFrameFromVideo(videoPath, outputPath);
      if (options.json || JSON_ERROR_MODE) {
        console.log(JSON.stringify({
          success: true,
          type: 'extract-last-frame',
          outputPath,
          timestamp: new Date().toISOString()
        }));
      } else {
        console.log(`Extracted last frame to: ${outputPath}`);
      }
      return;
    }

    if (options.extractFirstFrame) {
      const videoPath = sanitizePath(options.extractFirstFrame, '--extract-first-frame video');
      const outputPath = sanitizePath(options.extractFirstFrameOutput, '--extract-first-frame output');
      if (!existsSync(videoPath)) {
        const err = new Error(`Video file not found: ${videoPath}`);
        err.code = 'FILE_NOT_FOUND';
        throw err;
      }
      await extractFirstFrameFromVideo(videoPath, outputPath);
      if (options.json || JSON_ERROR_MODE) {
        console.log(JSON.stringify({
          success: true,
          type: 'extract-first-frame',
          outputPath,
          timestamp: new Date().toISOString()
        }));
      } else {
        console.log(`Extracted first frame to: ${outputPath}`);
      }
      return;
    }

    if (options.extractFrameAt) {
      const videoPath = sanitizePath(options.extractFrameAt, '--extract-frame-at video');
      const outputPath = sanitizePath(options.extractFrameAtOutput, '--extract-frame-at output');
      if (!existsSync(videoPath)) {
        const err = new Error(`Video file not found: ${videoPath}`);
        err.code = 'FILE_NOT_FOUND';
        throw err;
      }
      await extractFrameAtTimeFromVideo(videoPath, options.extractFrameAtSeconds, outputPath);
      if (options.json || JSON_ERROR_MODE) {
        console.log(JSON.stringify({
          success: true,
          type: 'extract-frame-at',
          seconds: options.extractFrameAtSeconds,
          outputPath,
          timestamp: new Date().toISOString()
        }));
      } else {
        console.log(`Extracted frame at ${options.extractFrameAtSeconds}s to: ${outputPath}`);
      }
      return;
    }

    if (options.trimVideo) {
      const inputPath = sanitizePath(options.trimVideo, '--trim-video input');
      const outputPath = sanitizePath(options.trimVideoOutput, '--trim-video output');
      if (!existsSync(inputPath)) {
        const err = new Error(`Video file not found: ${inputPath}`);
        err.code = 'FILE_NOT_FOUND';
        throw err;
      }
      const verification = await trimVideoClip(
        inputPath,
        options.trimVideoStart,
        options.trimVideoDuration,
        outputPath
      );
      if (options.json || JSON_ERROR_MODE) {
        console.log(JSON.stringify({
          success: true,
          type: 'trim-video',
          inputPath,
          outputPath,
          start: options.trimVideoStart,
          duration: options.trimVideoDuration,
          ...verification,
          timestamp: new Date().toISOString()
        }));
      } else {
        console.log(
          `Trimmed ${options.trimVideoDuration}s from ${options.trimVideoStart}s to: ${outputPath}`
        );
      }
      return;
    }

    if (options.verifyVideo) {
      const videoPath = sanitizePath(options.verifyVideo, '--verify-video input');
      if (!existsSync(videoPath)) {
        const err = new Error(`Video file not found: ${videoPath}`);
        err.code = 'FILE_NOT_FOUND';
        throw err;
      }
      const verification = await verifyVideoFile(videoPath);
      if (options.json || JSON_ERROR_MODE) {
        console.log(JSON.stringify({
          success: true,
          type: 'verify-video',
          videoPath,
          ...verification,
          timestamp: new Date().toISOString()
        }));
      } else {
        const audio = verification.hasAudio
          ? `audio=${verification.audioCodec || 'present'}${verification.audioDuration ? ' ' + verification.audioDuration.toFixed(3) + 's' : ''}`
          : 'audio=none';
        console.log(
          `Verified video: ${videoPath} ` +
          `(${verification.width}x${verification.height}, ${verification.fps} fps, ` +
          `${verification.duration.toFixed(3)}s, video=${verification.videoCodec}${verification.videoDuration ? ' ' + verification.videoDuration.toFixed(3) + 's' : ''}, ${audio})`
        );
      }
      return;
    }

    if (options.concatVideos) {
      const outputPath = sanitizePath(options.concatVideos, '--concat-videos output');
      const clips = options.concatVideosClips.map((c, i) => sanitizePath(c, `clip[${i}]`));
      const concatAudio = options.concatAudio ? sanitizePath(options.concatAudio, '--concat-audio') : null;
      for (const clip of clips) {
        if (!existsSync(clip)) {
          const err = new Error(`Clip file not found: ${clip}`);
          err.code = 'FILE_NOT_FOUND';
          throw err;
        }
      }
      if (concatAudio && !existsSync(concatAudio)) {
        const err = new Error(`Audio file not found: ${concatAudio}`);
        err.code = 'FILE_NOT_FOUND';
        throw err;
      }
      await buildConcatVideoFromClips(outputPath, clips, {
        audioPath: concatAudio,
        audioStart: options.concatAudioStart,
        targetFps: options.concatFps,
        durations: options.concatDurations
      });
      if (options.json || JSON_ERROR_MODE) {
        console.log(JSON.stringify({
          success: true,
          type: 'concat-videos',
          outputPath,
          clipCount: clips.length,
          audioPath: concatAudio || null,
          audioStart: options.concatAudioStart ?? null,
          targetFps: options.concatFps ?? null,
          timestamp: new Date().toISOString()
        }));
      } else {
        console.log(`Concatenated ${clips.length} clips to: ${outputPath}${concatAudio ? ` with audio ${concatAudio}` : ''}`);
      }
      return;
    }

    if (options.sourceReelDir) {
      await runSourceReel(log);
      return;
    }

    if (options.remixAudio) {
      const inputVideo = sanitizePath(options.remixAudio, '--remix-audio input');
      const outputVideo = sanitizePath(options.remixAudioOutput, '--remix-audio output');
      const bedAudio = options.bedAudio ? sanitizePath(options.bedAudio, '--bed-audio') : null;
      const mixAudio = options.mixAudio ? sanitizePath(options.mixAudio, '--mix-audio') : null;
      if (!existsSync(inputVideo)) {
        const err = new Error(`Video file not found: ${inputVideo}`);
        err.code = 'FILE_NOT_FOUND';
        throw err;
      }
      if (bedAudio && !existsSync(bedAudio)) {
        const err = new Error(`Bed audio file not found: ${bedAudio}`);
        err.code = 'FILE_NOT_FOUND';
        throw err;
      }
      if (mixAudio && !existsSync(mixAudio)) {
        const err = new Error(`Mix audio file not found: ${mixAudio}`);
        err.code = 'FILE_NOT_FOUND';
        throw err;
      }
      await remixVideoAudio(inputVideo, outputVideo, {
        bedAudio,
        loop: options.audioLoop,
        fadeIn: options.audioFadeIn,
        fadeOut: options.audioFadeOut,
        mixAudio,
        mixAt: options.mixAt,
        mixGain: options.mixGain
      });
      if (options.json || JSON_ERROR_MODE) {
        console.log(JSON.stringify({
          success: true,
          type: 'remix-audio',
          outputPath: outputVideo,
          bedAudio: bedAudio || null,
          loop: Boolean(options.audioLoop),
          fadeIn: options.audioFadeIn ?? null,
          fadeOut: options.audioFadeOut ?? null,
          mixAudio: mixAudio || null,
          mixAt: options.mixAt ?? null,
          mixGain: options.mixGain ?? null,
          timestamp: new Date().toISOString()
        }));
      } else {
        console.log(`Remixed audio to: ${outputVideo}`);
      }
      return;
    }

    if (options.listMedia) {
      const mediaType = options.listMedia;
      const baseDir = MEDIA_INBOUND_DIR;

      const IMAGE_EXTS = new Set(['.jpg', '.jpeg', '.png', '.webp', '.gif']);
      const AUDIO_EXTS = new Set(['.m4a', '.mp3', '.wav', '.ogg']);

      let allowedExts;
      if (mediaType === 'images') allowedExts = IMAGE_EXTS;
      else if (mediaType === 'audio') allowedExts = AUDIO_EXTS;
      else allowedExts = new Set([...IMAGE_EXTS, ...AUDIO_EXTS]);

      const files = [];
      if (existsSync(baseDir)) {
        // Validate the base directory itself isn't a symlink pointing outside its expected parent.
        const allowedRoot = realpathSync(dirname(baseDir));
        const resolvedBase = realpathSync(baseDir);
        if (!isPathWithinBase(allowedRoot, resolvedBase)) {
          const err = new Error('Media directory resolves outside of its expected root.');
          err.code = 'INVALID_PATH';
          throw err;
        }

        const entries = readdirSync(baseDir);
        for (const entry of entries) {
          const ext = extname(entry).toLowerCase();
          if (!allowedExts.has(ext)) continue;
          const fullPath = join(baseDir, entry);
          // Skip symlinks
          const lstats = lstatSync(fullPath);
          if (lstats.isSymbolicLink()) continue;
          if (!lstats.isFile()) continue;
          files.push({
            path: fullPath,
            name: entry,
            size: lstats.size,
            modified: lstats.mtime.toISOString()
          });
        }
        // Sort by mtime descending, return top 5
        files.sort((a, b) => b.modified.localeCompare(a.modified));
        files.splice(5);
      }

      if (options.json || JSON_ERROR_MODE) {
        console.log(JSON.stringify({
          success: true,
          type: 'list-media',
          mediaType,
          files,
          timestamp: new Date().toISOString()
        }));
      } else {
        if (files.length === 0) {
          console.log(`No ${mediaType} files found in ${baseDir}`);
        } else {
          console.log(`Recent ${mediaType} (${files.length}):`);
          for (const f of files) {
            console.log(`  ${f.name}  (${f.size} bytes, ${f.modified})`);
          }
        }
      }
      return;
    }

    const layerOptions = options.decomposeImage ? await readLayerOptions(options.layerOptions, expandHomePath) : null;
    const creds = loadCredentials();
    log('Connecting to Sogni...');
    client = createSkillSogniClient(creds, getOrCreateSogniAppId());

    await connectSogniClient(client);
    await disableLiveModelAvailabilityEvents(client);
    log('Connected.');

    if (layerOptions) {
      const result = await runLayerDecomposition({
        sdk: sdkClientOf(client), source: options.layerOptions['layer-options'] ? undefined : await fetchMediaBuffer(options.decomposeImage),
        mingLayers: layerOptions, showOptions: options.layerOptions['layer-options'], planOnly: options.layerOptions['plan-layers'],
        directory: options.output, quoteOnly: options.quote, log,
        settings: withBillingMode({ modelId: MING_LAYER_MODEL_ID, tokenType: options.tokenType || 'spark',
          disableNSFWFilter: options.noFilter === true }),
      });
      console.log(options.json ? JSON.stringify(result) : result.message);
      return;
    }

    if (options.projectLookup) {
      await runProjectLookup(client, options.projectLookup, { log, creds });
      return;
    }

    if (options.showBalance) {
      const balance = await client.getBalance();
      const spark = Number.parseFloat(balance?.spark);
      const premiumSpark = Number.parseFloat(balance?.premiumSpark);
      const sogni = Number.parseFloat(balance?.sogni);
      // Identity + plan make wrong-account and no-subscription states visible
      // (a low Spark balance is fine when Unlimited covers the renders).
      const subscription = await fetchSubscriptionSnapshot(client, log);
      let accountInfo = null;
      if (typeof client.getAccountInfo === 'function') {
        try {
          accountInfo = await client.getAccountInfo();
        } catch { /* identity display is best-effort */ }
      }
      if (options.json) {
        console.log(JSON.stringify({
          success: true,
          type: 'balance',
          spark: Number.isFinite(spark) ? spark : null,
          premiumSpark: Number.isFinite(premiumSpark) ? premiumSpark : null,
          sogni: Number.isFinite(sogni) ? sogni : null,
          tokenType: options.tokenType || 'spark',
          username: accountInfo?.username ?? null,
          subscription: subscription
            ? {
                active: subscription.active === true,
                status: subscription.status ?? null,
                tier: subscription.tier ?? null
              }
            : null,
          timestamp: new Date().toISOString()
        }));
      } else {
        if (accountInfo?.username) {
          console.log(`Account: ${accountInfo.username}`);
        }
        if (subscription) {
          console.log(`Plan: ${describeSubscription(subscription)}`);
        }
        console.log(`SPARK: ${formatTokenValue(spark)}`);
        console.log(`PREMIUM SPARK: ${formatTokenValue(premiumSpark)}`);
        console.log(`SOGNI: ${formatTokenValue(sogni)}`);
      }
      return;
    }

    // Video catalog data is loaded before model-aware dimension planning.
    // Other media types retain the connected-stage lookup used previously.
    if (!options.video && !options.upscaleVideo && !options.segmentVideo) {
      await loadLiveModelDefaults(options.model);
    }
    await ensureSufficientVideoBalance(client, log);

    if (options.estimateVideoCost) {
      const modelDefaults = getModelDefaults(options.model, openclawConfig);
      const steps = resolveVideoSteps(options.model, modelDefaults, options.steps);
      if (!isStepFreeVendorVideo(options.model) && (!Number.isFinite(steps) || steps <= 0)) {
        const err = new Error('--estimate-video-cost requires --steps (or modelDefaults for this model).');
        err.code = 'MISSING_STEPS';
        err.hint = 'Pass --steps explicitly (e.g. --steps 4 for lightx2v models).';
        throw err;
      }
      const estimateParams = await buildVideoEstimateParams({
        tokenType: options.tokenType || 'spark',
        steps
      });
      const estimate = await client.estimateVideoCost(estimateParams);
      if (options.json) {
        const duration = reportedVideoDuration(options.frames ? Math.max(1, Math.round((options.frames - 1) / options.fps)) : options.duration);
        const delivered = isMiniMaxH3TwoStageModel(options.model)
          ? minimaxH3TwoStageDeliveredSize(options.width, options.height)
          : null;
        console.log(JSON.stringify({
          success: true,
          type: 'video-cost',
          model: options.model,
          network: estimateParams.network,
          width: options.width,
          height: options.height,
          fps: options.fps,
          frames: options.frames ?? null,
          duration,
          steps,
          tokenType: options.tokenType || 'spark',
          count: options.count,
          ...(delivered ? { deliveredWidth: delivered.width, deliveredHeight: delivered.height } : {}),
          ...(options.keyframes.length > 0 ? { keyframeCount: options.keyframes.length } : {}),
          ...(estimateParams.loraCount ? { loraCount: estimateParams.loraCount } : {}),
          ...(estimateParams.forecastCache ? { forecastCache: estimateParams.forecastCache } : {}),
          // A finalize is quoted at the selected final resolution in the
          // draft's ratio and length, rather than this request's defaults.
          ...(options.seedanceFinalize !== null
            ? { width: null, height: null, frames: null, duration: null, seedanceDraftJobId: options.seedanceFinalize, ...seedanceFinalResolutionOptions() }
            : {}),
          ...(options.seedanceDraft ? { seedanceDraft: true } : {}),
          estimate
        }));
      } else {
        console.log(`Estimated cost: ${JSON.stringify(estimate)}`);
      }
      return;
    }

    if (options.quote) installQuoteInterceptor(client);
    if (options.progressEvents && !options.quote) {
      attachProgressEvents(sdkClientOf(client), {
        allow: (projectId) => runProjectIds.has(projectId),
        writer: createSogniEventWriter()
      });
    }

    if (options.multiAngle) {
      if (options.contextImages.length > 1 && !options.quiet) {
        console.error('Warning: --multi-angle uses the first context image only.');
      }
      await runMultiAngleFlow(client, log);
      return;
    }
    
    const results = [];
    let completedJobs = 0;
    let loopingStartImageBuffer;
    const activeProjects = new Set();
    // Projects submitted after the first finished (the looping return clip).
    const laterProjectIds = [];
    const projectWait = createProjectWaitTracker(client, log);
    const trackProjectResult = (projectResult) => {
      if (projectResult?.project) {
        if (projectResult.project.id) runProjectIds.add(projectResult.project.id);
        activeProjects.add(projectResult.project);
        projectWait.track(projectResult.project);
      }
      return projectResult;
    };
    
    const completionPromise = new Promise((resolve, reject) => {
      projectWait.onTimeout(() => {
        void buildProjectTimeoutError([...activeProjects], options.timeout)
          .then(reject);
      });
      
      client.on(ClientEvent.JOB_COMPLETED, (data) => {
        const jobData = data.job?.data || {};
        const withheld = data.job?.isWithheld === true;
        results.push({
          resultUrl: withheld ? null : data.resultUrl || ((options.music || options.speech) ? data.audioUrl : (options.video || options.upscaleVideo || options.segmentVideo) ? data.videoUrl : data.imageUrl),
          lastFrameUrl: withheld ? null : data.lastFrameUrl || data.job?.lastFrameUrl || jobData.lastFrameUrl,
          seed: jobData.seed,
          jobIndex: data.jobIndex,
          projectId: data.projectId,
          ...seedanceDraftResultFields(data.job),
          nsfwDetected: data.job?.nsfwDetected ?? jobData.nsfwDetected ?? false,
          nsfwSources: data.job?.nsfwSources ?? jobData.nsfwSources ?? [],
          ...(withheld ? { urlUnavailable: 'sensitiveContent' } : {})
        });
        completedJobs++;
        log(`${options.speech ? 'Speech' : options.imageTo3d ? '3D model' : options.music ? 'Music' : (options.video || options.upscaleVideo || options.segmentVideo) ? 'Video' : 'Image'} ${completedJobs}/${options.count} ${withheld ? 'withheld by the Sensitive Content Filter' : 'completed'}`);
        
        if (completedJobs >= options.count) {
          projectWait.stop();
          resolve();
        }
      });
      
      client.on(ClientEvent.JOB_FAILED, (data) => {
        projectWait.stop();
        reject(buildProjectResultError(data, 'Job failed'));
      });

      client.on(ClientEvent.PROJECT_FAILED, (data) => {
        projectWait.stop();
        reject(buildProjectResultError(data));
      });

      client.on(ClientEvent.PROJECT_EVENT, (event) => {
        if (event?.type !== 'error') return;
        projectWait.stop();
        reject(buildProjectResultError(event));
      });

      client.on(ClientEvent.JOB_EVENT, (event) => {
        if (event?.type !== 'error') return;
        projectWait.stop();
        reject(buildProjectResultError(event, 'Job failed'));
      });
      
      // Progress for longer-running media jobs.
      if (options.video || options.music || options.speech || options.imageTo3d || options.removeBackground || options.upscaleVideo || options.segmentVideo) {
        client.on(ClientEvent.PROJECT_PROGRESS, (data) => {
          if (data.percentage && data.percentage > 0) {
            log(`Progress: ${Math.round(data.percentage)}%`);
          }
        });
      }
    });
    
    if (options.video) {
      // Video generation
      log(`Generating video (${options.videoWorkflow}) with ${options.model}...`);
      if (options.refImage) log(`Reference image: ${options.refImage}`);
      if (options.refImageEnd) log(`End frame: ${options.refImageEnd}`);
      for (const keyframe of options.keyframes) {
        log(`Keyframe at ${formatMiniMaxH3KeyframeClock(keyframe.frameIndex)} (frame ${keyframe.frameIndex}): ${keyframe.image}`);
      }
      if (options.refAudio) log(`Reference audio: ${options.refAudio}`);
      for (const referenceAudio of options.refAudios) log(`Additional reference audio: ${referenceAudio}`);
      if (options.referenceAudioIdentity) log(`Voice identity: ${options._voicePersonaResolvedName || options.referenceAudioIdentity}`);
      if (options.refVideo) log(`Reference video: ${options.refVideo}`);
      for (const referenceVideo of options.refVideos) log(`Additional reference video: ${referenceVideo}`);
      if (options.videoWorkflow === 'r2v') {
        for (const contextImage of options.contextImages) log(`Loose reference image: ${contextImage}`);
      }

      const isSeedanceVideo = isSeedanceModel(options.model);
      const isHappyHorseVideo = isHappyHorseModel(options.model);
      const isWan3Video = isWan3ModelLocal(options.model);
      const isWan3EnhancedVideo = isWan3EnhancedModelLocal(options.model);
      const isHappywanVideo = isHappywanModelLocal(options.model);
      const isPixverseVideo = options.model === 'pixverse-v7';
      const isMiniMaxH3R2v = isMiniMaxH3R2vModel(options.model);
      // Vendor video models forward image references as HTTPS URL arrays (or
      // Sogni-hosted uploads) instead of inline buffers; HappyHorse takes
      // image-only references (i2v first_frame, r2v reference_image).
      const isVendorReferenceVideo = isSeedanceVideo || isHappyHorseVideo || isWan3Video || isHappywanVideo || isPixverseVideo;
      if (isSeedanceVideo) {
        // Source of truth: @sogni-ai/sogni-protocol catalogs/seedance-reference-limits.json
        // surfaced through @sogni-ai/sogni-intelligence-client/tools.
        enforceSeedanceReferenceCaps();
      }
      if (isHappyHorseVideo) {
        // Source of truth: @sogni-ai/sogni-intelligence-client/tools
        // HAPPYHORSE_REFERENCE_LIMITS (per-mode image-only caps).
        enforceHappyHorseReferenceCaps();
      }
      if (isWan3Video) {
        const looseImageCount = (options.refImage && options.videoWorkflow !== 'i2v' ? 1 : 0)
          + options.contextImages.length;
        enforceWan3ReferenceCaps({
          images: looseImageCount,
          videos: (options.refVideo ? 1 : 0) + options.refVideos.length,
          audios: (options.refAudio ? 1 : 0) + options.refAudios.length,
        });
      }
      if (isHappywanVideo) {
        const looseImageCount = (options.refImage && options.videoWorkflow !== 'i2v' ? 1 : 0)
          + options.contextImages.length;
        enforceHappywanReferenceCaps({
          images: looseImageCount,
          videos: (options.refVideo ? 1 : 0) + options.refVideos.length,
          audios: (options.refAudio ? 1 : 0) + options.refAudios.length,
        });
      }
      if (isMiniMaxH3R2v) {
        enforceMiniMaxH3ReferenceCaps();
      }
      const seedanceReferenceImageUrls = [];
      const seedanceReferenceVideoUrls = [];
      const seedanceReferenceAudioUrls = [];
      // Argument roles, never file location, determine provider semantics.
      // --ref/--ref-end are dedicated frame anchors even when they are HTTPS;
      // -c/--context is loose reference media. IA2V is the one typed exception:
      // its image travels beside audio as a loose @Image reference. HappyHorse
      // has no binary frame upload field and keeps URL forwarding.
      let useRefImageUrl = false;
      let useRefImageEndUrl = false;
      if (isHappyHorseVideo) {
        useRefImageUrl = await appendSafeSeedanceReferenceUrl(
          seedanceReferenceImageUrls,
          options.refImage,
          'Reference image',
        );
        useRefImageEndUrl = await appendSafeSeedanceReferenceUrl(
          seedanceReferenceImageUrls,
          options.refImageEnd,
          'End reference image',
        );
      } else if (
        (isSeedanceVideo && options.videoWorkflow === 'ia2v' && options.refImage)
        || ((isWan3Video || isHappywanVideo || isPixverseVideo) && options.videoWorkflow !== 'i2v' && options.refImage)
      ) {
        if (isHttpsUrl(options.refImage)) {
          useRefImageUrl = await appendSafeSeedanceReferenceUrl(
            seedanceReferenceImageUrls,
            options.refImage,
            'Reference image',
          );
        } else {
          seedanceReferenceImageUrls.push(await uploadSeedanceReferenceImageUrl(
            options.refImage,
            creds.SOGNI_API_KEY,
            0,
          ));
          useRefImageUrl = true;
        }
      }
      const refAudioFormatByPath = options.refAudio
        ? detectReferenceAudioFormat(
            new Uint8Array(),
            normalizeReferenceAudioMimeType(mimeTypeForPath(options.refAudio, 'application/octet-stream'))
              || mimeTypeForPath(options.refAudio, 'application/octet-stream')
          )
        : 'unknown';
      let projectVideoStart = options.videoStart;
      let useRefAudioUrl = false;
      if ((isWan3Video || isHappywanVideo || isPixverseVideo) && options.refAudio) {
        seedanceReferenceAudioUrls.push(await uploadWan3ReferenceAudioUrl(
          options.refAudio,
          creds.SOGNI_API_KEY,
          0,
        ));
        useRefAudioUrl = true;
      } else if (isSeedanceVideo && options.refAudio) {
        const shouldUploadAudio =
          !isHttpsUrl(options.refAudio) ||
          refAudioFormatByPath !== 'mp3' ||
          options.audioStart !== null ||
          options.audioDuration !== null;
        if (shouldUploadAudio) {
          const uploadedAudioUrl = await uploadSeedanceReferenceAudioUrl(
            options.refAudio,
            creds.SOGNI_API_KEY,
            0,
          );
          seedanceReferenceAudioUrls.push(uploadedAudioUrl);
          useRefAudioUrl = true;
        } else {
          useRefAudioUrl = await appendSafeSeedanceReferenceUrl(seedanceReferenceAudioUrls, options.refAudio, 'Reference audio');
        }
      }
      let useRefVideoUrl = false;
      if ((isWan3Video || isHappywanVideo || isPixverseVideo) && options.refVideo) {
        seedanceReferenceVideoUrls.push(await uploadWan3ReferenceVideoUrl(
          options.refVideo,
          creds.SOGNI_API_KEY,
          0,
        ));
        useRefVideoUrl = true;
        projectVideoStart = null;
      } else if (isSeedanceVideo && options.refVideo) {
        if (isHttpsUrl(options.refVideo) && options.videoStart === null) {
          useRefVideoUrl = await appendSafeSeedanceReferenceUrl(seedanceReferenceVideoUrls, options.refVideo, 'Reference video');
        } else {
          const uploadedVideoUrl = await uploadSeedanceReferenceVideoUrl(
            options.refVideo,
            creds.SOGNI_API_KEY,
            0,
          );
          seedanceReferenceVideoUrls.push(uploadedVideoUrl);
          useRefVideoUrl = true;
          projectVideoStart = null;
        }
      }

      // Vendor loose image references: -c/--context images beyond start/end.
      // The Sogni Client SDK accepts only URL arrays for these
      // (createJobRequestMessage), so each entry must resolve to an HTTPS URL.
      // HTTPS inputs are forwarded as-is (SSRF-validated); local files are
      // uploaded to a Sogni-hosted URL first. This lets `-c <local image>` work
      // in direct generation without a detour through --api-chat / --durable-chat.
      // Seedance treats these as @ImageN loose refs; HappyHorse r2v treats them
      // as reference_image inputs (up to 9).
      if (isVendorReferenceVideo) {
        for (const [ctxIndex, ctxImage] of (Array.isArray(options.contextImages) ? options.contextImages : []).entries()) {
          if (!ctxImage) continue;
          if (isHttpsUrl(ctxImage)) {
            await appendSafeSeedanceReferenceUrl(seedanceReferenceImageUrls, ctxImage, 'Image reference');
          } else {
            const uploadedImageUrl = await uploadSeedanceReferenceImageUrl(
              ctxImage,
              creds.SOGNI_API_KEY,
              ctxIndex,
            );
            seedanceReferenceImageUrls.push(uploadedImageUrl);
          }
        }
      }
      // Loose extras: Seedance forwards compatible HTTPS assets; Wan 3 uploads
      // the already-probed assets without silently dividing or trimming them.
      // HappyHorse takes no reference audio or video.
      if (isSeedanceVideo || isWan3Video || isHappywanVideo || isPixverseVideo) {
        for (const [extraAudioIndex, extraAudio] of options.refAudios.entries()) {
          if (isWan3Video || isHappywanVideo || isPixverseVideo) {
            seedanceReferenceAudioUrls.push(await uploadWan3ReferenceAudioUrl(
              extraAudio,
              creds.SOGNI_API_KEY,
              extraAudioIndex + (options.refAudio ? 1 : 0),
            ));
            continue;
          }
          if (!isHttpsUrl(extraAudio)) {
            fatalCliError(
              `Additional --ref-audio "${extraAudio}" must be an HTTPS URL. ` +
              'Local file uploads beyond the primary --ref-audio are only supported in --api-chat / --durable-chat mode.',
              { code: 'INVALID_ARGUMENT', details: { flag: '--ref-audio', value: extraAudio } },
            );
          }
          const extraAudioFormat = detectReferenceAudioFormat(
            new Uint8Array(),
            normalizeReferenceAudioMimeType(mimeTypeForPath(extraAudio, 'application/octet-stream'))
              || mimeTypeForPath(extraAudio, 'application/octet-stream')
          );
          if (extraAudioFormat !== 'mp3') {
            const uploadedAudioUrl = await uploadSeedanceReferenceAudioUrl(
              extraAudio,
              creds.SOGNI_API_KEY,
              extraAudioIndex + 1,
            );
            seedanceReferenceAudioUrls.push(uploadedAudioUrl);
          } else {
            await appendSafeSeedanceReferenceUrl(seedanceReferenceAudioUrls, extraAudio, 'Seedance audio reference');
          }
        }
        for (const [extraVideoIndex, extraVideo] of options.refVideos.entries()) {
          if (isWan3Video || isHappywanVideo || isPixverseVideo) {
            seedanceReferenceVideoUrls.push(await uploadWan3ReferenceVideoUrl(
              extraVideo,
              creds.SOGNI_API_KEY,
              extraVideoIndex + (options.refVideo ? 1 : 0),
            ));
            continue;
          }
          if (!isHttpsUrl(extraVideo)) {
            fatalCliError(
              `Additional --ref-video "${extraVideo}" must be an HTTPS URL. ` +
              'Local file uploads beyond the primary --ref-video are only supported in --api-chat / --durable-chat mode.',
              { code: 'INVALID_ARGUMENT', details: { flag: '--ref-video', value: extraVideo } },
            );
          }
          await appendSafeSeedanceReferenceUrl(seedanceReferenceVideoUrls, extraVideo, 'Seedance video reference');
        }
      }

      let imageBuffer = options.refImage && !useRefImageUrl ? await fetchMediaBuffer(options.refImage) : undefined;
      let endImageBuffer = options.refImageEnd && !useRefImageEndUrl ? await fetchMediaBuffer(options.refImageEnd) : undefined;
      let audioBuffer = options.refAudio && !useRefAudioUrl ? await fetchMediaBuffer(options.refAudio) : undefined;
      let videoBuffer = options.refVideo && !useRefVideoUrl ? await fetchMediaBuffer(options.refVideo) : undefined;
      let maskBuffer = options.refMask ? await fetchMediaBuffer(options.refMask) : undefined;
      let maskVideoBuffer = options.refMaskVideo ? await fetchMediaBuffer(options.refMaskVideo) : undefined;
      let controlVideoBuffer = options.controlVideo ? await fetchMediaBuffer(options.controlVideo) : undefined;
      const contextImageBuffers = isMiniMaxH3R2v
        ? await Promise.all(options.contextImages.map((reference) => fetchMediaBuffer(reference)))
        : [];
      let additionalAudioBuffers = isMiniMaxH3R2v
        ? await Promise.all(options.refAudios.map((reference) => fetchMediaBuffer(reference)))
        : [];
      const additionalVideoBuffers = isMiniMaxH3R2v
        ? await Promise.all(options.refVideos.map((reference) => fetchMediaBuffer(reference)))
        : [];
      const miniMaxH3ReferenceVideoDurations = isMiniMaxH3R2v
        ? await Promise.all(
            [
              ...(videoBuffer ? [{ buffer: videoBuffer, source: options.refVideo }] : []),
              ...additionalVideoBuffers.map((buffer, index) => ({
                buffer,
                source: options.refVideos[index]
              }))
            ].map(async ({ buffer, source }, index) => {
              const duration = await probeLocalMediaDurationSeconds(source)
                ?? await probeMediaBufferDurationSeconds(
                  buffer,
                  mediaFilenameFromSource(source, `h3-reference-video-${index + 1}.mp4`)
                );
              if (!Number.isFinite(duration) || duration < 2 || duration > 15) {
                fatalCliError(
                  `MiniMax H3 reference video ${index + 1} must be between 2 and 15 seconds.`,
                  {
                    code: 'INVALID_ARGUMENT',
                    details: { source, duration: duration ?? null }
                  }
                );
              }
              return duration;
            })
          )
        : [];
      let pretrimmedMiniMaxH3ReferenceAudio = false;
      if (audioBuffer) {
        audioBuffer = await prepareReferenceAudioForVideoBuffer(audioBuffer, options.refAudio);
        if (
          isMiniMaxH3R2v
          && (
            (Number.isFinite(options.audioStart) && options.audioStart > 0)
            || (Number.isFinite(options.audioDuration) && options.audioDuration > 0)
          )
        ) {
          audioBuffer = await trimPreparedReferenceAudioWindowBuffer(audioBuffer, {
            startSeconds: options.audioStart ?? 0,
            durationSeconds: options.audioDuration,
          });
          pretrimmedMiniMaxH3ReferenceAudio = true;
        }
      }
      if (additionalAudioBuffers.length > 0) {
        additionalAudioBuffers = await Promise.all(
          additionalAudioBuffers.map((buffer, index) =>
            prepareReferenceAudioForVideoBuffer(buffer, options.refAudios[index])
          )
        );
      }
      if (
        videoBuffer
        && isSeedanceVideo
        && options.videoWorkflow === 'v2v'
        && shouldTrimSeedanceV2VSourceVideo({
          sourceDurationSeconds: null,
          requestedDurationSeconds: options.duration,
          startOffsetSeconds: options.videoStart ?? 0,
          maxDurationSeconds: seedanceReferenceVideoMaxSeconds()
        })
      ) {
        videoBuffer = await trimSeedanceV2VSourceVideoBuffer(
          videoBuffer,
          options.refVideo,
          options.videoStart ?? 0,
          options.duration,
        );
        projectVideoStart = null;
        if (!options.quiet) {
          console.error('Prepared Seedance V2V reference video clip before upload.');
        }
      }
      const audioIdentityMedia = options.referenceAudioIdentity
        ? await prepareReferenceAudioIdentityMedia(options.referenceAudioIdentity)
        : undefined;
      const modelDefaults = getModelDefaults(options.model, openclawConfig);
      let videoDimensionRules = videoDimensionRulesFromDefaults(modelDefaults, options.model);
      // FastH3 Two-Stage: a downloaded (or local) reference sets the canvas aspect
      // at the requested delivered class, and the pre-resize stays on that canvas.
      if (options._miniMaxH3TwoStageAutoCanvas && videoWorkflowHasFrameAnchors() && (imageBuffer || endImageBuffer)) {
        const twoStageRefDims = await getVideoImageDimensionsFromBuffer(imageBuffer || endImageBuffer);
        if (twoStageRefDims?.width && twoStageRefDims?.height) {
          const twoStageCanvas = miniMaxH3TwoStageCanvas(
            options.model,
            options._miniMaxH3TwoStageClass,
            twoStageRefDims.width,
            twoStageRefDims.height
          );
          options.width = twoStageCanvas.width;
          options.height = twoStageCanvas.height;
          videoDimensionRules = miniMaxH3TwoStageReferenceRules(videoDimensionRules, twoStageCanvas);
        }
      }

      if (
        options.videoWorkflow === 'v2v' &&
        (options.videoControlNetName === 'outpaint' || options.videoControlNetName === 'inpaint')
      ) {
        let sourceVideoDimensions = null;
        if (options.refVideo && !isHttpUrl(options.refVideo) && existsSync(options.refVideo)) {
          const probed = await probeVideoStreamInfo(options.refVideo);
          if (probed.width && probed.height) {
            sourceVideoDimensions = { width: probed.width, height: probed.height };
          }
        }

        if (options.videoControlNetName === 'outpaint') {
          const outpaintDimensions = computeOutpaintCanvas(
            sourceVideoDimensions?.width ?? options.width,
            sourceVideoDimensions?.height ?? options.height,
            options.outpaintAspectRatio,
            options.outpaintPosition || 'center',
            videoDimensionRules
          );
          if (outpaintDimensions.width !== options.width || outpaintDimensions.height !== options.height) {
            if (!options.quiet) {
              const ratioLabel = options.outpaintAspectRatio ? ` for ${options.outpaintAspectRatio}` : '';
              console.error(
                `Adjusted outpaint canvas from ${options.width}x${options.height} ` +
                `to ${outpaintDimensions.width}x${outpaintDimensions.height}${ratioLabel}.`
              );
            }
            options.width = outpaintDimensions.width;
            options.height = outpaintDimensions.height;
          }
        } else if (options.videoControlNetName === 'inpaint' && sourceVideoDimensions) {
          const hasExplicitVideoDimensions =
            (cliSet.width || widthFromConfig || widthFromPrompt) &&
            (cliSet.height || heightFromConfig || heightFromPrompt);
          if (!hasExplicitVideoDimensions) {
            const inpaintDimensions = computeSourceAspectCanvas(
              sourceVideoDimensions.width,
              sourceVideoDimensions.height,
              videoDimensionRules,
              options.targetResolution
            );
            if (inpaintDimensions.width !== options.width || inpaintDimensions.height !== options.height) {
              if (!options.quiet) {
                console.error(
                  `Adjusted inpaint canvas from ${options.width}x${options.height} ` +
                  `to ${inpaintDimensions.width}x${inpaintDimensions.height} to match the source video aspect.`
                );
              }
              options.width = inpaintDimensions.width;
              options.height = inpaintDimensions.height;
            }
          }
        }
      }

      // Wan 3: size the canvas from the frame actually being sent, which the
      // preflight could not measure when --ref/--ref-end is a URL.
      if (isWan3Video && options._wan3CanvasFollowsFrame && (imageBuffer || endImageBuffer)) {
        const frameDims = await getVideoImageDimensionsFromBuffer(imageBuffer || endImageBuffer);
        if (frameDims?.width && frameDims?.height && applyWan3FrameCanvas(frameDims.width, frameDims.height) && !options.quiet) {
          console.error(`Sized the Wan 3 canvas to the first frame: ${options.width}x${options.height} (${options._wan3Tier}p).`);
        }
      }
      if (isHappywanVideo && options._happywanCanvasFollowsFrame && (imageBuffer || endImageBuffer)) {
        const frameDims = await getVideoImageDimensionsFromBuffer(imageBuffer || endImageBuffer);
        if (frameDims?.width && frameDims?.height && applyHappywanFrameCanvas(frameDims.width, frameDims.height) && !options.quiet) {
          console.error(`Sized the HappyWan canvas to the first frame: ${options.width}x${options.height} (${options._happywanTier}p).`);
        }
      }

      // Seedance 2.5 frame take: the frames go out as given and the canvas is the
      // preset for the first frame actually sent (seedanceFrameCanvas).
      const sendSeedanceFramesAsGiven = seedanceFramesAsGiven() && Boolean(imageBuffer || endImageBuffer);
      if (sendSeedanceFramesAsGiven) {
        ({ first: imageBuffer, last: endImageBuffer } = await prepareSeedanceFrames(imageBuffer, endImageBuffer));
        const frameDims = await getVideoImageDimensionsFromBuffer(imageBuffer || endImageBuffer);
        if (frameDims?.width && frameDims?.height) {
          Object.assign(options, seedanceFrameCanvas(frameDims.width, frameDims.height, options._seedanceFrameBand));
        }
      }

      const frameScale = videoFrameScale(options.model);
      // Pre-resize reference images to model-compatible dimensions if needed for i2v workflow.
      // The earlier preflight can inspect local files, but HTTPS references are downloaded only
      // here. Re-check the actual buffer so remote and local inputs follow the same grid rules.
      if (!isPixverseVideo && !sendSeedanceFramesAsGiven && videoWorkflowHasFrameAnchors() && imageBuffer) {
        const dims = await getVideoImageDimensionsFromBuffer(imageBuffer);
        if (dims?.width && dims?.height) {
          const predicted = predictSharpInsideResizeDims(dims.width, dims.height, options.width, options.height);
          if (options._needsRefResize || videoDimensionsAreIncompatible(predicted, videoDimensionRules)) {
            const requested = { width: options.width, height: options.height };
            const resizedBuffer = await resizeImageBufferForVideo(imageBuffer, dims.width, dims.height, videoDimensionRules, frameScale);
            const frameDims = await getVideoImageDimensionsFromBuffer(resizedBuffer);
            const resizedDims = frameDims && { width: frameDims.width / frameScale, height: frameDims.height / frameScale };
            if (resizedDims?.width && resizedDims?.height) {
              options.width = resizedDims.width;
              options.height = resizedDims.height;
              options._needsRefResize = true;
              options._effectiveVideoDims = {
                width: resizedDims.width,
                height: resizedDims.height,
                refWidth: dims.width,
                refHeight: dims.height,
                requestedWidth: requested.width,
                requestedHeight: requested.height
              };
              if (!options._adjustedVideoDims) {
                options._adjustedVideoDims = {
                  reason: 'i2v-ref-pre-resize',
                  referenceType: 'refImage',
                  requested,
                  resizedFrom: predicted,
                  resizedTo: { width: resizedDims.width, height: resizedDims.height }
                };
              }
            }
            if (!options.quiet && resizedDims?.width && resizedDims?.height) {
              console.error(
                `Pre-resized reference image from ${dims.width}x${dims.height} to ${frameDims.width}x${frameDims.height} ` +
                `(divisible by ${videoDimensionRules.dimensionMultiple}) to ensure i2v compatibility.`
              );
            }
            imageBuffer = resizedBuffer;
          }
        }
      }
      if (!sendSeedanceFramesAsGiven && videoWorkflowHasFrameAnchors() && endImageBuffer && options._needsRefEndResize) {
        const dims = getImageDimensionsFromBuffer(endImageBuffer);
        if (dims?.width && dims?.height) {
          const resizedBuffer = await resizeImageBufferForVideo(endImageBuffer, dims.width, dims.height, videoDimensionRules, frameScale);
          const resizedDims = getImageDimensionsFromBuffer(resizedBuffer);
          if (!options.quiet) {
            console.error(
              `Pre-resized end reference image from ${dims.width}x${dims.height} to ${resizedDims.width}x${resizedDims.height} ` +
              `(divisible by ${videoDimensionRules.dimensionMultiple}) to ensure i2v compatibility.`
            );
          }
          endImageBuffer = resizedBuffer;
        }
      }
      // Preserve the prepared start-frame buffer so looping (A->B->A) can reuse it later.
      loopingStartImageBuffer = imageBuffer;

      const steps = resolveVideoSteps(options.model, modelDefaults, options.steps);
      const guidance = options.guidance ?? modelDefaults?.guidance;

      if (isWan3Video && options.wan3ReferenceFileUrl) {
        await assertSafeUrl(options.wan3ReferenceFileUrl, { allowedProtocols: ['https:'] });
      }
      if (isWan3Video && options.wan3ReferenceLinkUrl) {
        await assertSafeUrl(options.wan3ReferenceLinkUrl, { allowedProtocols: ['https:'] });
      }
      
      const projectConfig = {
        modelId: options.model,
        positivePrompt: options.prompt,
        stylePrompt: '',
        numberOfMedia: options.count,
        referenceImage: imageBuffer,
        fps: options.fps,
        width: options.width,
        height: options.height,
        tokenType: options.tokenType || 'spark',
        waitForCompletion: false,
        disableNSFWFilter: options.noFilter === true
      };
      if (isPixverseVideo) {
        projectConfig.ratio = options._pixverseRatio;
        projectConfig.generateAudio = options.apiGenerateAudio ?? true;
      }
      if (!isPixverseVideo && !isWan3Video && !isHappywanVideo && !isHappyHorseVideo && !isSeedanceVideo) {
        projectConfig.negativePrompt = '';
      }
      if (options.seedanceTaskType) {
        projectConfig.seedanceTaskType = options.seedanceTaskType;
      }
      if (options.seedanceDraft) projectConfig.seedanceDraft = true;
      if (options.returnLastFrame) projectConfig.returnLastFrame = true;
      if (isWan3Video) {
        projectConfig.ratio = options.wan3Ratio;
        projectConfig.generateAudio = options.apiGenerateAudio ?? true;
        projectConfig.promptExtend = options.apiExpandPrompt ?? true;
        if (options.wan3SmartDuration) projectConfig.smartDuration = true;
        if (!isWan3EnhancedVideo) {
          if (options.wan3ReferenceFileUrl) projectConfig.referenceFileUrl = options.wan3ReferenceFileUrl;
          if (options.wan3ReferenceLinkUrl) projectConfig.referenceLinkUrl = options.wan3ReferenceLinkUrl;
        }
      }
      if (isHappywanVideo) {
        projectConfig.ratio = resolvedHappywanProjectRatio();
        projectConfig.generateAudio = options.apiGenerateAudio ?? true;
        if (options.referenceTaskType) {
          projectConfig.referenceTaskType = options.referenceTaskType;
        }
      }

      if (options.outputFormat) {
        projectConfig.outputFormat = options.outputFormat;
      }
      // Loose R2V references describe identity, style, motion, or other context;
      // they are never frame anchors and must not redefine the output canvas.
      // Older wrapper releases only misclassify the binary referenceImage path;
      // URL-array references are already ignored and must retain normal dimension
      // validation, so keep this compatibility guard as narrow as possible.
      const hasLooseBinaryReference = Boolean(projectConfig.referenceImage)
        && (options.videoWorkflow === 'r2v' || options.seedanceTaskType === 'reference' || Boolean(options.referenceTaskType));
      if (hasLooseBinaryReference) {
        projectConfig.autoResizeVideoAssets = false;
      } else if (options.autoResizeVideoAssets !== null) {
        projectConfig.autoResizeVideoAssets = options.autoResizeVideoAssets;
      } else if (options._ltxReferencePassthrough || sendSeedanceFramesAsGiven) {
        projectConfig.autoResizeVideoAssets = false;
      }

      if (options.frames) {
        projectConfig.frames = options.frames;
      } else if (!options.wan3SmartDuration) {
        projectConfig.duration = options.duration;
      }
      
      // Add end frame for interpolation if provided
      if (endImageBuffer) {
        projectConfig.referenceImageEnd = endImageBuffer;
      }
      if (contextImageBuffers.length > 0) {
        projectConfig.contextImages = contextImageBuffers;
      }
      if (options.forecastCache) projectConfig.forecastCache = options.forecastCache;
      // MiniMax H3 intermediate keyframes, in time order.
      if (options.keyframes.length > 0) {
        projectConfig.keyframes = await prepareMiniMaxH3Keyframes();
      }
      applyLtxTransitionLora(
        projectConfig,
        options.model,
        Boolean(projectConfig.referenceImage),
        Boolean(projectConfig.referenceImageEnd)
      );
      if (audioBuffer) {
        projectConfig.referenceAudio = audioBuffer;
      }
      if (additionalAudioBuffers.length > 0) {
        projectConfig.referenceAudios = additionalAudioBuffers;
      }
      if (options.audioStart !== null && !useRefAudioUrl && !pretrimmedMiniMaxH3ReferenceAudio) {
        projectConfig.audioStart = options.audioStart;
      }
      if (options.audioDuration !== null && !useRefAudioUrl && !pretrimmedMiniMaxH3ReferenceAudio) {
        projectConfig.audioDuration = options.audioDuration;
      }
      if (audioIdentityMedia) {
        projectConfig.referenceAudioIdentity = audioIdentityMedia;
      }
      if (videoBuffer) {
        projectConfig.referenceVideo = videoBuffer;
      }
      if (additionalVideoBuffers.length > 0) {
        projectConfig.referenceVideos = additionalVideoBuffers;
      }
      if (miniMaxH3ReferenceVideoDurations.length > 0) {
        projectConfig.referenceVideoDurations = miniMaxH3ReferenceVideoDurations;
      }
      if (seedanceReferenceImageUrls.length > 0) {
        projectConfig.referenceImageUrls = seedanceReferenceImageUrls;
      }
      if (seedanceReferenceVideoUrls.length > 0) {
        projectConfig.referenceVideoUrls = seedanceReferenceVideoUrls;
      }
      if (seedanceReferenceAudioUrls.length > 0) {
        projectConfig.referenceAudioUrls = seedanceReferenceAudioUrls;
      }
      if (projectVideoStart !== null) {
        projectConfig.videoStart = projectVideoStart;
      }
      if (options.seed !== null && options.seed !== undefined && !isHappywanModelLocal(options.model) && !isHappywanModelSelectionLocal(options.model)) {
        projectConfig.seed = options.seed;
      }
      if (options.apiGenerateAudio !== null && (isMiniMaxH3Model(options.model) || isWan3Video || isHappywanVideo || isSeedanceVideo)) {
        projectConfig.generateAudio = options.apiGenerateAudio;
      }
      if (isMiniMaxH3TwoStageModel(options.model) && !options.quiet) {
        // Two-stage renders this canvas and delivers twice it: same frames and audio.
        const delivered = minimaxH3TwoStageDeliveredSize(projectConfig.width, projectConfig.height);
        const twoStageLabel = isMiniMaxH3FastH3R2vModel(options.model)
          ? 'FastH3 Reference Two-Stage'
          : isMiniMaxH3R2vModel(options.model) ? 'Ref2VA Two-Stage' : 'FastH3 Two-Stage';
        console.error(
          `MiniMax H3 ${twoStageLabel}: delivered at ${delivered.width}x${delivered.height} ` +
          `(twice the ${projectConfig.width}x${projectConfig.height} canvas), same length and audio.`
        );
      }
      if (Number.isFinite(steps) && !isHappyHorseVideo && !isMiniMaxH3Model(options.model) && !isWan3Video && !isHappywanVideo && !isPixverseVideo) {
        // HappyHorse routes through the vendor-job path and ignores `steps`,
        // mirroring Seedance (whose model defaults already omit them). H3 has
        // fixed sampling parameters and should receive no overrides.
        projectConfig.steps = steps;
      }
      if (guidance !== null && guidance !== undefined && !isMiniMaxH3Model(options.model) && !isWan3Video && !isHappywanVideo && !isPixverseVideo) {
        projectConfig.guidance = guidance;
      }
      if (cliSet.sampler && isMiniMaxH3TurboModel(options.model)) {
        projectConfig.sampler = options.sampler;
      } else if (modelDefaults?.sampler && !isMiniMaxH3Model(options.model) && !isWan3Video && !isHappywanVideo && !isPixverseVideo) {
        projectConfig.sampler = modelDefaults.sampler;
      }
      if (modelDefaults?.scheduler && !isMiniMaxH3Model(options.model) && !isWan3Video && !isHappywanVideo && !isPixverseVideo) {
        projectConfig.scheduler = modelDefaults.scheduler;
      }
      if (modelDefaults?.shift !== null && modelDefaults?.shift !== undefined && !isMiniMaxH3Model(options.model) && !isWan3Video && !isHappywanVideo && !isPixverseVideo) {
        projectConfig.shift = modelDefaults.shift;
      }
      if (isMiniMaxH3ControlModel(options.model)) {
        projectConfig.controlNet = buildMiniMaxH3ControlNetPayload(options);
        if (maskBuffer) projectConfig.referenceMask = maskBuffer;
        if (maskVideoBuffer) projectConfig.referenceMaskVideo = maskVideoBuffer;
        if (controlVideoBuffer) projectConfig.controlVideo = controlVideoBuffer;
      } else if (options.videoControlNetName && !isSeedanceModel(options.model)) {
        const isInOutpaintControl = options.videoControlNetName === 'outpaint' || options.videoControlNetName === 'inpaint';
        projectConfig.controlNet = {
          name: options.videoControlNetName,
          strength: isInOutpaintControl ? 1.0 : resolveVideoControlNetStrength(options.videoControlNetName, options.videoControlNetStrength)
        };
        if (!isInOutpaintControl && options.videoControlNetName !== 'detailer') {
          projectConfig.detailerStrength = 0.6;
        }
        if (options.videoControlNetName === 'inpaint' && maskBuffer) {
          projectConfig.referenceMask = maskBuffer;
        }
        if (options.videoControlNetName === 'outpaint') {
          projectConfig.outpaintPosition = options.outpaintPosition || 'center';
        }
      } else if (options.videoControlNetName && isSeedanceModel(options.model) && !options.quiet) {
        console.error('Warning: --controlnet-name ignored for Seedance V2V models.');
      }
      if (options.sam2Coordinates) {
        projectConfig.sam2Coordinates = options.sam2Coordinates;
      }
      if (options.trimEndFrame) {
        projectConfig.trimEndFrame = true;
      }
      if (options.firstFrameStrength != null) {
        projectConfig.firstFrameStrength = options.firstFrameStrength;
      }
      if (options.lastFrameStrength != null) {
        projectConfig.lastFrameStrength = options.lastFrameStrength;
      }
      if (options.loras.length > 0) {
        projectConfig.loras = options.loras;
        projectConfig.loraStrengths = options.loraStrengths;
      }

      if (options.seedanceFinalize !== null) {
        // Sogni takes the final's prompt, media, length,
        // ratio, seed and audio from the draft and refuses them sent again. The
        // flags that set them are refused up front; the default length is not.
        delete projectConfig.duration;
        projectConfig.positivePrompt = '';
        projectConfig.seedanceDraftJobId = options.seedanceFinalize;
        Object.assign(projectConfig, seedanceFinalResolutionOptions());
        log(`Rendering Seedance draft ${options.seedanceFinalize} at ${projectConfig.seedanceDraftFinalResolution === '4k' ? '4K' : '1080p'}...`);
      }

      await warnAboutInFlightProjects(client, log);
      const videoResult = trackProjectResult(
        await client.createVideoProject(withBillingMode(projectConfig))
      );

      // Check for errors in the response (e.g., insufficient tokens)
      if (videoResult?.error || videoResult?.message) {
        throw buildProjectResultError(videoResult);
      }
    } else if (options.music) {
      log(`Generating music with ${options.model}...`);
      if (options.seed !== null && options.seed !== undefined) log(`Using seed: ${options.seed}`);

      const projectConfig = {
        modelId: options.model,
        positivePrompt: options.prompt,
        numberOfMedia: options.count,
        duration: options.duration,
        steps: options.steps,
        tokenType: options.tokenType || 'spark',
        waitForCompletion: false,
        disableNSFWFilter: options.noFilter === true,
        outputFormat: options.outputFormat || 'mp3'
      };

      if (options.guidance !== null && options.guidance !== undefined) {
        projectConfig.guidance = options.guidance;
      }
      if (options.sampler) {
        projectConfig.sampler = options.sampler;
      }
      if (options.scheduler) {
        projectConfig.scheduler = options.scheduler;
      }
      if (options.musicShift !== null && options.musicShift !== undefined) {
        projectConfig.shift = options.musicShift;
      }
      if (options.musicBpm !== null && options.musicBpm !== undefined) {
        projectConfig.bpm = options.musicBpm;
      }
      if (options.musicTimesig) {
        projectConfig.timesignature = options.musicTimesig;
      }
      if (options.musicLanguage) {
        projectConfig.language = options.musicLanguage;
      }
      if (options.musicLyrics) {
        projectConfig.lyrics = options.musicLyrics;
      }
      if (options.musicKeyscale) {
        projectConfig.keyscale = options.musicKeyscale;
      }
      if (options.musicComposerMode !== null && options.musicComposerMode !== undefined) {
        projectConfig.composerMode = options.musicComposerMode;
      }
      if (options.musicPromptStrength !== null && options.musicPromptStrength !== undefined) {
        projectConfig.promptStrength = options.musicPromptStrength;
      }
      if (options.musicCreativity !== null && options.musicCreativity !== undefined) {
        projectConfig.creativity = options.musicCreativity;
      }
      if (options.seed !== null && options.seed !== undefined) {
        projectConfig.seed = options.seed;
      }

      const audioResult = trackProjectResult(
        await client.createAudioProject(withBillingMode(projectConfig))
      );

      if (audioResult?.error || audioResult?.message) {
        throw buildProjectResultError(audioResult);
      }
    } else if (options.segmentVideo) {
      log(`Tracking the selected object with ${SAM3_VIDEO_MODEL_ID}...`);
      const bytes = await fetchMediaBuffer(options.segmentVideo);
      const source = await probeVideoUpscaleSource(bytes, options.segmentVideo);
      const config = videoSegmentationConfig(bytes, source, { points: options.segmentPoints, boxes: options.segmentBoxes, text: options.segmentText,
        frameIndex: options.segmentFrame, objectIndex: options.segmentObject, tokenType: options.tokenType || 'spark' });
      Object.assign(options, { width: source.width, height: source.height, frames: source.frames, fps: source.fps, outputFormat: 'mp4' });
      const result = trackProjectResult(await client.createVideoProject(withBillingMode(config)));
      if (result?.error || result?.message) throw buildProjectResultError(result);
    } else if (options.upscaleVideo) {
      const relayVsr = options.upscaleModel === 'relayvsr';
      log(`Upscaling video with ${relayVsr ? 'RelayVSR' : FLASHVSR_MODEL_ID}...`);
      const sourceBuffer = await fetchMediaBuffer(options.upscaleVideo);
      const source = relayVsr
        ? await probeConformedVideoUpscaleSource(sourceBuffer, options.upscaleVideo)
        : await probeVideoUpscaleSource(sourceBuffer, options.upscaleVideo);
      const target = relayVsr
        ? resolveRelayVsrOutput(source.width, source.height, options.upscaleResolution)
        : resolveVideoUpscaleOutput(source.width, source.height, options.upscaleResolution);
      if (relayVsr) options.model = target.modelId;
      options.width = target.width;
      options.height = target.height;
      options.frames = source.frames;
      options.fps = source.fps;
      options.outputFormat = 'mp4';
      options._videoUpscale = { source, resolution: target.resolution };
      log(
        `Source ${source.width}x${source.height}, ${source.frames} frames at ${Number(source.fps.toFixed(3))} fps; ` +
        `output ${target.width}x${target.height} (${target.resolution}p), every frame and the audio kept.`
      );

      // The server re-probes the upload and adopts its verified size, so the
      // output width/height are not sent; a conformed source's timing is left
      // to it too, since anything sent that differs refuses the project.
      const upscaleVideoConfig = {
        modelId: options.model,
        positivePrompt: '',
        numberOfMedia: 1,
        referenceVideo: sourceBuffer,
        upscaleResolution: target.resolution,
        ...(source.conform ? {} : { frames: source.frames, fps: source.fps }),
        tokenType: options.tokenType || 'spark',
        waitForCompletion: false,
        autoResizeVideoAssets: false
      };

      let upscaleVideoResult;
      try {
        upscaleVideoResult = trackProjectResult(
          await client.createVideoProject(withBillingMode(upscaleVideoConfig))
        );
      } catch (error) {
        throw annotateVideoUpscaleError(error);
      }
      if (upscaleVideoResult?.error || upscaleVideoResult?.message) {
        throw annotateVideoUpscaleError(buildProjectResultError(upscaleVideoResult));
      }
    } else if (options.seedAudio) {
      const seedAudioConfig = buildSeedAudioConfig(options);
      options.outputFormat = seedAudioConfig.outputFormat;
      log(`Running Seed Audio 1.5 (${seedAudioConfig.seedAudioOperation}) with ${seedAudioConfig.modelId}...`);
      const result = trackProjectResult(await client.createAudioProject(withBillingMode(seedAudioConfig)));
      if (result?.error || result?.message) throw buildProjectResultError(result);
    } else if (options.speech) {
      log(`Generating speech (${options.speechMode}) with ${options.model}...`);
      let referenceAudio;
      if (options.voiceReference) {
        referenceAudio = await fetchMediaBuffer(options.voiceReference);
        const seconds = await probeMediaBufferDurationSeconds(referenceAudio, options.voiceReference);
        if (!Number.isFinite(seconds)) throw new Error('Cannot read voice reference duration. Install ffprobe and supply a valid audio recording.');
        if (seconds < SPEECH_REFERENCE_SECONDS.min || seconds > SPEECH_REFERENCE_SECONDS.max) {
          throw new Error('Voice cloning requires a 3–30 second reference recording.');
        }
      }
      const result = trackProjectResult(await client.createAudioProject(withBillingMode(speechConfig(options, referenceAudio))));
      if (result?.error || result?.message) throw buildProjectResultError(result);
    } else if (options.imageTo3d || options.removeBackground) {
      const orbitViews = Object.entries(options.pixal3dViews);
      log(options.imageTo3d
        ? `Building a GLB with Pixal3D${orbitViews.length ? ` from ${orbitViews.length + 1} views` : ''}...`
        : 'Removing the background with BiRefNet...');
      const bytes = await fetchMediaBuffer(options.imageTo3d || options.removeBackground);
      const dimensions = getImageDimensionsFromBuffer(bytes);
      if (!dimensions?.width || !dimensions?.height) throw new Error('Supply an original PNG, JPEG, or WebP image.');
      options.width = dimensions.width; options.height = dimensions.height;
      const viewBytes = {};
      for (const [view, source] of orbitViews) {
        viewBytes[view] = await fetchMediaBuffer(source);
        if (!getImageDimensionsFromBuffer(viewBytes[view])?.width) {
          throw new Error(`Supply an original PNG, JPEG, or WebP image for ${Object.keys(PIXAL3D_VIEW_FLAGS).find(flag => PIXAL3D_VIEW_FLAGS[flag] === view)}.`);
        }
      }
      const result = trackProjectResult(await client.createImageProject(withBillingMode(imageUtilityConfig(options, bytes, viewBytes))));
      if (result?.error || result?.message) throw buildProjectResultError(result);
    } else if (options.segmentImage) {
      log('Selecting the object with SAM 3...');
      const bytes = await fetchMediaBuffer(options.segmentImage);
      const dimensions = getImageDimensionsFromBuffer(bytes);
      const config = segmentationConfig(bytes, dimensions, options.segmentPoints, options.segmentText, options.tokenType || 'spark', options.segmentBoxes);
      options.width = config.width; options.height = config.height; options.outputFormat = 'png';
      const result = trackProjectResult(await client.createImageProject(withBillingMode(config)));
      if (result?.error || result?.message) throw buildProjectResultError(result);
    } else if (options.upscaleImage) {
      const isKandinsky = options.model === KANDINSKY_IMAGESR2_MODEL_ID;
      log(`Upscaling with ${options.model}...`);
      const sourceBuffer = await fetchMediaBuffer(options.upscaleImage);
      const sourceDimensions = getImageDimensionsFromBuffer(sourceBuffer);
      let upscaleConfig;
      if (isKandinsky) {
        const variant = resolveKandinskyVariantFromScale(options.upscaleScale);
        validateKandinskyImageSr2Source(variant, sourceDimensions?.width, sourceDimensions?.height);
        options.width = sourceDimensions.width;
        options.height = sourceDimensions.height;
        options.outputFormat = options.outputFormat || 'png';
        log(
          `Source ${sourceDimensions.width}x${sourceDimensions.height}; ` +
          `Kandinsky ImageSR 2.0 scale ${variant} (output ${sourceDimensions.width * options.upscaleScale}x${sourceDimensions.height * options.upscaleScale}).`
        );
        upscaleConfig = {
          modelId: KANDINSKY_IMAGESR2_MODEL_ID,
          positivePrompt: '',
          negativePrompt: '',
          stylePrompt: '',
          numberOfMedia: 1,
          tokenType: options.tokenType || 'spark',
          waitForCompletion: false,
          sizePreset: 'custom',
          width: sourceDimensions.width,
          height: sourceDimensions.height,
          templateVariant: variant,
          numberOfPreviews: 0,
          outputFormat: options.outputFormat,
          disableNSFWFilter: options.noFilter === true,
          startingImage: sourceBuffer
        };
      } else {
        const targetDimensions = resolveRtxVsrDimensions(
          sourceDimensions?.width,
          sourceDimensions?.height,
          {
            scale: options.upscaleScale,
            targetLongestEdge: options.upscaleTargetLongestEdge
          }
        );
        options.width = targetDimensions.width;
        options.height = targetDimensions.height;
        const upscaleOutputFormat = Math.max(options.width, options.height) > RTX_VSR_JPG_THRESHOLD_EDGE
          ? 'jpg'
          : 'png';
        options.outputFormat = upscaleOutputFormat;
        log(
          `Source ${sourceDimensions.width}x${sourceDimensions.height}; ` +
          `target box ${options.width}x${options.height} (aspect ratio preserved).`
        );

        upscaleConfig = {
          modelId: RTX_VSR_MODEL_ID,
          positivePrompt: '',
          negativePrompt: '',
          stylePrompt: '',
          numberOfMedia: 1,
          tokenType: options.tokenType || 'spark',
          waitForCompletion: false,
          sizePreset: 'custom',
          width: options.width,
          height: options.height,
          steps: 1,
          numberOfPreviews: 0,
          outputFormat: upscaleOutputFormat,
          disableNSFWFilter: true,
          startingImage: sourceBuffer,
          startingImageStrength: 1,
          sourceType: 'upscale-rtx-vsr'
        };
      }

      const upscaleResult = trackProjectResult(
        await client.createImageProject(withBillingMode(upscaleConfig))
      );
      if (upscaleResult?.error || upscaleResult?.message) {
        throw buildProjectResultError(upscaleResult);
      }
    } else if (options.contextImages.length > 0) {
      // Image editing with context images
      log(`Editing with ${options.model}...`);
      log(`Context images: ${options.contextImages.length}`);
      if (options.seed !== null && options.seed !== undefined) log(`Using seed: ${options.seed}`);
      
      // Load all context images as buffers
      const contextBuffers = await Promise.all(
        options.contextImages.map(img => fetchMediaBuffer(img))
      );
      // FLUX 3 Image Klein: an edit in another shape recomposes the photo, and the
      // socket refuses a one-photo edit above 4 MiB pixels (larger than its photo
      // the edit breaks). Size it from the first reference unless a size was asked for.
      if (options.model === FLUX3_IMAGE_KLEIN_MODEL_ID) {
        const meta = await sharp(contextBuffers[0]).metadata().catch(() => null);
        const swapsAxes = meta?.orientation >= 5 && meta?.orientation <= 8;
        const photo = meta?.width && meta?.height
          ? { width: swapsAxes ? meta.height : meta.width, height: swapsAxes ? meta.width : meta.height }
          : null;
        const fitted = photo && flux3KleinEditOutputSize(photo.width, photo.height, contextBuffers.length);
        const askedForSize = cliSet.width || cliSet.height || widthFromPrompt || heightFromPrompt;
        if (fitted && !askedForSize) {
          options.width = fitted.width;
          options.height = fitted.height;
          log(`Edit size ${fitted.width}x${fitted.height} from the ${contextBuffers.length > 1 ? 'first reference' : 'photo'} (${photo.width}x${photo.height})`);
        } else if (fitted && contextBuffers.length === 1 && options.width * options.height > FLUX3_IMAGE_KLEIN_SINGLE_REFERENCE_MAX_PIXELS) {
          if (!options.quiet) console.error(`FLUX 3 Image Klein edits one photo at up to 4 megapixels; rendering at ${fitted.width}x${fitted.height} instead of ${options.width}x${options.height}.`);
          options.width = fitted.width;
          options.height = fitted.height;
        }
      }
      const modelDefaults = getModelDefaults(options.model, openclawConfig);
      const steps = options.steps ?? modelDefaults?.steps ?? (isLightningImageModelSelection(options.model) ? 4 : 20);
      const guidance = options.guidance ?? modelDefaults?.guidance ?? (isLightningImageModelSelection(options.model) ? 3.5 : 7.5);
      const gptImageQuality = isGptImage2ModelSelection(options.model)
        ? options.quality === 'pro'
          ? 'high'
          : options.quality === 'fast'
            ? 'low'
            : 'medium'
        : null;
      
      const editConfig = {
        modelId: options.model,
        positivePrompt: options.prompt,
        contextImages: contextBuffers,
        numberOfMedia: options.count,
        width: options.width,
        height: options.height,
        tokenType: options.tokenType || 'spark',
        disableNSFWFilter: options.noFilter === true,
        ...buildImageEditExecutionControls(options.model, {
          steps,
          guidance,
          sampler: options.sampler || modelDefaults?.sampler,
          scheduler: options.scheduler || modelDefaults?.scheduler
        }, {
          steps: cliSet.steps ? options.steps : undefined,
          guidance: cliSet.guidance ? options.guidance : undefined,
          sampler: cliSet.sampler ? options.sampler : undefined,
          scheduler: cliSet.scheduler ? options.scheduler : undefined
        })
      };

      if (options.outputFormat) {
        editConfig.outputFormat = options.outputFormat;
      }
      if (gptImageQuality) {
        editConfig.gptImageQuality = gptImageQuality;
      }
      Object.assign(editConfig, imageOptionsFromCli());
      if (options.imageMask) editConfig.gptImageMask = await fetchMediaBuffer(options.imageMask);
      if (options.loras.length > 0) {
        editConfig.loras = options.loras;
      }
      if (options.loraStrengths.length > 0) {
        editConfig.loraStrengths = options.loraStrengths;
      }
      
      if (options.seed !== null && options.seed !== undefined) {
        editConfig.seed = options.seed;
      }
      
      const editResult = trackProjectResult(isGptImage2ModelSelection(options.model)
        ? await client.createImageProject(withBillingMode(editConfig))
        : await client.createImageEditProject(withBillingMode(editConfig)));
      if (editResult?.error || editResult?.message) {
        throw buildProjectResultError(editResult);
      }
    } else if (options.photobooth) {
      // Photobooth: face transfer with InstantID ControlNet
      log(`Photobooth with ${options.model}...`);
      if (options.seed !== null && options.seed !== undefined) log(`Using seed: ${options.seed}`);

      const faceBuffer = await fetchMediaBuffer(options.refImage);
      const modelDefaults = getModelDefaults(options.model, openclawConfig);
      const steps = options.steps ?? modelDefaults?.steps ?? 7;
      const guidance = options.guidance ?? modelDefaults?.guidance ?? 2;

      const projectConfig = {
        modelId: options.model,
        positivePrompt: options.prompt,
        negativePrompt: '',
        stylePrompt: '',
        numberOfMedia: options.count,
        tokenType: options.tokenType || 'spark',
        waitForCompletion: false,
        sizePreset: 'custom',
        width: options.width,
        height: options.height,
        steps,
        guidance,
        disableNSFWFilter: options.noFilter === true,
        sampler: options.sampler || 'dpmpp_sde',
        scheduler: options.scheduler || 'karras',
        controlNet: {
          name: 'instantid',
          image: faceBuffer,
          strength: options.cnStrength ?? 0.7,
          mode: 'balanced',
          guidanceStart: 0,
          guidanceEnd: options.cnGuidanceEnd ?? 0.6,
        }
      };

      if (options.outputFormat) projectConfig.outputFormat = options.outputFormat;
      if (options.seed !== null && options.seed !== undefined) projectConfig.seed = options.seed;
      if (options.loras.length > 0) projectConfig.loras = options.loras;
      if (options.loraStrengths.length > 0) projectConfig.loraStrengths = options.loraStrengths;

      const projectResult = trackProjectResult(
        await client.createImageProject(withBillingMode(projectConfig))
      );

      // Check for errors in the response (e.g., insufficient tokens)
      if (projectResult?.error || projectResult?.message) {
        throw buildProjectResultError(projectResult);
      }
    } else {
      // Standard image generation
      log(`Generating with ${options.model}...`);
      if (options.seed !== null && options.seed !== undefined) log(`Using seed: ${options.seed}`);
      const modelDefaults = getModelDefaults(options.model, openclawConfig);
      // FLUX 3 Image Klein with no size given renders at about 2 MP (1440x1440),
      // the 2K Black Forest Labs recommends, as web, chat and the hosted tools do;
      // not the CLI's generic 512x512 starting size or the API's 1024x1024 default.
      if (
        options.model === FLUX3_IMAGE_KLEIN_MODEL_ID
        && !(cliSet.width || cliSet.height || widthFromConfig || heightFromConfig || widthFromPrompt || heightFromPrompt)
      ) {
        options.width = FLUX3_IMAGE_KLEIN_DEFAULT_SIZE;
        options.height = FLUX3_IMAGE_KLEIN_DEFAULT_SIZE;
      }
      const guidance = options.guidance ?? modelDefaults?.guidance ?? 1.0;
      const steps = options.steps ?? modelDefaults?.steps;
      const gptImageQuality = isGptImage2ModelSelection(options.model)
        ? options.quality === 'pro'
          ? 'high'
          : options.quality === 'fast'
            ? 'low'
            : 'medium'
        : null;

      const isMing = isMingImageModel(options.model);
      const useVariations = !isMing && options.count > 1 && hasPromptVariations(options.prompt);
      if (useVariations && options.quote) {
        throw quoteUnavailableError('Sogni has no quote for this request: a prompt with variations submits one project per variation.', {
          hint: 'Quote one variation with --count 1.'
        });
      }
      const variationCount = useVariations ? options.count : 1;
      const imagesPerCall = useVariations ? 1 : options.count;

      for (let vi = 0; vi < variationCount; vi++) {
        let expandedPrompt = useVariations
          ? expandPromptVariation(options.prompt, vi)
          : options.prompt;
        // Sanitize batch prompts to prevent grid/collage artifacts
        if (imagesPerCall > 1 && !isMing) expandedPrompt = sanitizeBatchPrompt(expandedPrompt);
        if (useVariations) {
          log(`Variation ${vi + 1}/${variationCount}: "${expandedPrompt}"`);
        }

        const projectConfig = {
          modelId: options.model,
          positivePrompt: expandedPrompt,
          ...(isMing ? {} : { negativePrompt: '' }),
          stylePrompt: '',
          numberOfMedia: imagesPerCall,
          tokenType: options.tokenType || 'spark',
          waitForCompletion: false,
          sizePreset: 'custom',
          width: options.width,
          height: options.height,
          guidance,
          disableNSFWFilter: options.noFilter === true
        };
        if (options.outputFormat) {
          projectConfig.outputFormat = options.outputFormat;
        }
        if (gptImageQuality) {
          projectConfig.gptImageQuality = gptImageQuality;
        }
        Object.assign(projectConfig, imageOptionsFromCli());
        if (options.sampler) {
          projectConfig.sampler = options.sampler;
        }
        if (options.scheduler) {
          projectConfig.scheduler = options.scheduler;
        }
        if (steps) {
          projectConfig.steps = steps;
        }
        if (options.loras.length > 0) {
          projectConfig.loras = options.loras;
        }
        if (options.loraStrengths.length > 0) {
          projectConfig.loraStrengths = options.loraStrengths;
        }

        if (options.seed !== null && options.seed !== undefined) {
          projectConfig.seed = options.seed;
        }

        const imageResult = trackProjectResult(
          await client.createImageProject(withBillingMode(projectConfig))
        );
        if (imageResult?.error || imageResult?.message) {
          throw buildProjectResultError(imageResult);
        }
      }
    }
    
    if (options.detach) {
      projectWait.stop();
      // projects.create() resolves once the request is handed to the socket, before the server
      // has it, so exiting at once dropped every detached project (2026-10-01: none reached
      // the server, yet each was reported as submitted). Report only what the server answered.
      const stopWatching = watchForConnectionTakeover(client);
      const unconfirmed = await awaitServerAnswer([...activeProjects]).finally(stopWatching);
      const refused = [...activeProjects].find((project) => project?.status === 'failed');
      if (refused) throw buildProjectResultError({ error: refused.terminalError?.() ?? refused.error }, 'Sogni refused the project');
      if (unconfirmed.length) {
        const err = new Error(`Sogni did not confirm project ${unconfirmed.join(', ')} within ${DETACH_ACK_TIMEOUT_MS / 1000} s, so it may not have been received. Check once with --status before submitting again.`);
        err.code = 'PROJECT_SUBMISSION_UNCONFIRMED';
        err.details = { projectIds: unconfirmed };
        throw err;
      }
      reportDetachedProjects([...activeProjects], projectWait);
      return;
    }

    // Wait for completion via events
    await completionPromise;
    
    if (results.length > 0) {
      const urls = results.map(r => r.resultUrl).filter(Boolean);
      const withheldCount = results.filter(r => r.urlUnavailable === 'sensitiveContent').length;
      if (urls.length === 0 && withheldCount > 0) throw sensitiveContentWithheldError(results.length);
      const firstResult = results[0];
      
      // Save last render info
      const seeds = results.map(r => r.seed ?? options.seed);
      const renderInfo = {
        timestamp: new Date().toISOString(),
        type: options.speech ? 'speech' : options.imageTo3d ? 'model' : options.music ? 'music' : (options.video || options.upscaleVideo || options.segmentVideo) ? 'video' : 'image',
        prompt: options.prompt,
        model: options.model,
        width: (options.music || options.speech || options.imageTo3d) ? null : options.width,
        height: (options.music || options.speech || options.imageTo3d) ? null : options.height,
        seed: firstResult.seed ?? options.seed,
        seedStrategy: options.seedStrategy || null,
        seeds,
        projectId: firstResult.projectId,
        urls: urls,
        results: results.map(({ resultUrl, seed, jobIndex, nsfwDetected, nsfwSources, urlUnavailable, jobId, seedanceDraft, seedanceDraftExpiresAt, seedanceDraftJobId }) => ({
          url: resultUrl, seed, jobIndex, nsfwDetected, nsfwSources, ...(urlUnavailable ? { urlUnavailable } : {}),
          ...(jobId ? { jobId } : {}),
          ...(seedanceDraft !== undefined ? { seedanceDraft, seedanceDraftExpiresAt } : {}),
          ...(seedanceDraftJobId ? { seedanceDraftJobId } : {})
        })),
        localPath: options.output || null,
        tokenType: options.tokenType || 'spark',
        quality: options.quality || null
      };
      if (options.outputFormat) {
        renderInfo.outputFormat = options.outputFormat;
      }
      if (options.returnLastFrame) {
        renderInfo.returnLastFrame = true;
        renderInfo.lastFrameUrls = results.map(result => result.lastFrameUrl).filter(Boolean);
      }
      if (options.sampler) {
        renderInfo.sampler = options.sampler;
      }
      if (options.scheduler) {
        renderInfo.scheduler = options.scheduler;
      }
      if (options.loras.length > 0) {
        renderInfo.loras = options.loras;
      }
      if (options.loraStrengths.length > 0) {
        renderInfo.loraStrengths = options.loraStrengths;
      }
      if (options.music) {
        renderInfo.duration = options.duration;
        renderInfo.bpm = options.musicBpm ?? null;
        renderInfo.keyscale = options.musicKeyscale || null;
        renderInfo.timesignature = options.musicTimesig || null;
        renderInfo.language = options.musicLanguage || null;
        renderInfo.composerMode = options.musicComposerMode;
        if (options.musicPromptStrength !== null && options.musicPromptStrength !== undefined) {
          renderInfo.promptStrength = options.musicPromptStrength;
        }
        if (options.musicCreativity !== null && options.musicCreativity !== undefined) {
          renderInfo.creativity = options.musicCreativity;
        }
        if (options.musicShift !== null && options.musicShift !== undefined) {
          renderInfo.shift = options.musicShift;
        }
      }
      if (options.upscaleVideo && options._videoUpscale) {
        renderInfo.upscaleResolution = options._videoUpscale.resolution;
        renderInfo.fps = options.fps;
        renderInfo.frames = options.frames;
        renderInfo.sourceVideo = options.upscaleVideo;
        renderInfo.sourceWidth = options._videoUpscale.source.width;
        renderInfo.sourceHeight = options._videoUpscale.source.height;
      }
      if (options.video) {
        renderInfo.workflow = options.videoWorkflow;
        renderInfo.fps = options.fps;
        renderInfo.duration = reportedVideoDuration(options.frames ? options.frames / options.fps : options.duration);
        if (options.frames) renderInfo.frames = options.frames;
        if (options.targetResolution) renderInfo.targetResolution = options.targetResolution;
        if (options.autoResizeVideoAssets !== null) {
          renderInfo.autoResizeVideoAssets = options.autoResizeVideoAssets;
        }
        renderInfo.refImage = options.refImage;
        renderInfo.refImageEnd = options.refImageEnd;
        if (options.keyframes.length > 0) renderInfo.keyframes = describeKeyframesForOutput();
        if (options.refAudio) {
          renderInfo.refAudio = options.refAudio;
          if (options.audioStart !== null) renderInfo.audioStart = options.audioStart;
          if (options.audioDuration !== null) renderInfo.audioDuration = options.audioDuration;
        }
        if (options.refAudios.length > 0) renderInfo.refAudios = options.refAudios;
        if (options.referenceAudioIdentity) {
          renderInfo.referenceAudioIdentity = options.referenceAudioIdentity;
          if (options._voicePersonaResolvedName || options.voicePersonaName) {
            renderInfo.voicePersonaName = options._voicePersonaResolvedName || options.voicePersonaName;
          }
        }
        if (options.refVideo) {
          renderInfo.refVideo = options.refVideo;
          if (options.videoStart !== null) renderInfo.videoStart = options.videoStart;
        }
        if (options.refVideos.length > 0) renderInfo.refVideos = options.refVideos;
        if (options.apiGenerateAudio !== null && (isMiniMaxH3Model(options.model) || isWan3ModelLocal(options.model) || isHappywanModelLocal(options.model) || isSeedanceModel(options.model))) {
          renderInfo.generateAudio = options.apiGenerateAudio;
        }
        if (options.referenceTaskType) {
          renderInfo.referenceTaskType = options.referenceTaskType;
        }
        if (options.videoControlNetName && !isSeedanceModel(options.model)) {
          renderInfo.controlNet = {
            name: options.videoControlNetName,
            strength: resolveVideoControlNetStrength(options.videoControlNetName, options.videoControlNetStrength)
          };
        }
        if (options.sam2Coordinates) renderInfo.sam2Coordinates = options.sam2Coordinates;
        if (options.trimEndFrame) renderInfo.trimEndFrame = true;
        if (options.firstFrameStrength != null) renderInfo.firstFrameStrength = options.firstFrameStrength;
        if (options.lastFrameStrength != null) renderInfo.lastFrameStrength = options.lastFrameStrength;
      }
      if (options.contextImages.length > 0) {
        renderInfo.contextImages = options.contextImages;
      }
      if (options.photobooth) {
        renderInfo.photobooth = true;
        renderInfo.refImage = options.refImage;
      }
      Object.assign(renderInfo, utilityResultMetadata(options));
      const localPaths = [];

      // Save to file if requested
      if (options.output && urls[0]) {
        const dir = dirname(options.output);
        if (dir && dir !== '.' && !existsSync(dir)) mkdirSync(dir, { recursive: true });

        // Handle looping for i2v workflow
        if (options.looping && options.videoWorkflow === 'i2v' && options.refImage) {
          log('Creating looping video (A→B→A)...');

          // Save first clip temporarily
          const tempDir = createTrackedTempDir('sogni-loop-');
          const clip1Path = join(tempDir, 'clip1.mp4');
          const lastFramePath = join(tempDir, 'last-frame.png');
          const clip2Path = join(tempDir, 'clip2.mp4');

          await downloadUrlToFile(urls[0], clip1Path, { projectId: firstResult.projectId, label: 'video' });
          log('Extracting last frame...');
          await extractLastFrameFromVideo(clip1Path, lastFramePath);

          // Generate second clip (last frame → original image)
          log('Generating return clip (B→A)...');

          // Get model defaults for steps and guidance
          const modelDefaults2 = getModelDefaults(options.model, openclawConfig);
          const steps2 = resolveVideoSteps(options.model, modelDefaults2, options.steps);
          const guidance2 = options.guidance ?? modelDefaults2?.guidance;

          const projectConfig2 = {
            modelId: options.model,
            positivePrompt: options.prompt,
            negativePrompt: '',
            stylePrompt: '',
            numberOfMedia: 1,
            referenceImage: readFileSync(lastFramePath),
            referenceImageEnd: loopingStartImageBuffer,
            fps: options.fps,
            width: options.width,
            height: options.height,
            tokenType: options.tokenType || 'spark',
            waitForCompletion: false,
            disableNSFWFilter: options.noFilter === true
          };

          if (options.frames) projectConfig2.frames = options.frames;
          else if (options.duration) projectConfig2.duration = options.duration;
          if (Number.isFinite(steps2)) projectConfig2.steps = steps2;
          if (guidance2 !== null && guidance2 !== undefined) projectConfig2.guidance = guidance2;

          // Create a new client for second clip to avoid event conflicts
          const creds = loadCredentials();
          const client2 = createSkillSogniClient(creds, getOrCreateSogniAppId());
          let stopWatchingClip2 = null;
          let clip2Timeout = null;
          try {
            await connectSogniClient(client2);
            await disableLiveModelAvailabilityEvents(client2);

            // Create second clip and wait for completion via events
            let activeClip2Project = null;
            stopWatchingClip2 = watchForConnectionTakeover(client2);
            const clip2Promise = new Promise((resolve, reject) => {
              clip2Timeout = setTimeout(() => {
                void buildProjectTimeoutError([activeClip2Project], options.timeout, 'second clip project')
                  .then(reject);
              }, options.timeout);

              client2.on(ClientEvent.JOB_COMPLETED, async (data) => {
                stopWatchingClip2?.();
                stopWatchingClip2 = null;
                try {
                  clearTimeout(clip2Timeout);
                  if (data.job?.isWithheld === true) {
                    reject(sensitiveContentWithheldError());
                    return;
                  }
                  const clip2Url = data.resultUrl || data.videoUrl;
                  if (!clip2Url) {
                    reject(new Error('No video URL returned for second clip.'));
                    return;
                  }

                  // Download second clip
                  await downloadUrlToFile(clip2Url, clip2Path, { projectId: data.projectId || activeClip2Project?.id, label: 'video' });
                  resolve();
                } catch (err) {
                  clearTimeout(clip2Timeout);
                  reject(err);
                }
              });

              client2.on(ClientEvent.JOB_FAILED, (data) => {
                clearTimeout(clip2Timeout);
                reject(buildProjectResultError(data, 'Second clip generation failed'));
              });

              client2.on(ClientEvent.PROJECT_FAILED, (data) => {
                clearTimeout(clip2Timeout);
                reject(buildProjectResultError(data, 'Second clip project failed'));
              });

              // Show progress for second clip
              client2.on(ClientEvent.PROJECT_PROGRESS, (data) => {
                if (data.percentage && data.percentage > 0) {
                  log(`Progress: ${Math.round(data.percentage)}%`);
                }
              });
            });
            clip2Promise.catch(() => {});

            const clip2Result = await client2.createVideoProject(withBillingMode(projectConfig2));
            activeClip2Project = clip2Result?.project || null;
            if (activeClip2Project?.id) laterProjectIds.push(activeClip2Project.id);

            // Check for errors in the response (e.g., insufficient tokens)
            if (clip2Result?.error || clip2Result?.message) {
              throw buildProjectResultError(clip2Result);
            }

            await clip2Promise;
          } finally {
            clearTimeout(clip2Timeout);
            stopWatchingClip2?.();
            await client2.disconnect().catch(() => {});
          }

          log('Concatenating clips...');
          await buildConcatVideoFromClips(options.output, [clip1Path, clip2Path]);
          log(`Saved looping video to ${options.output}`);
        } else {
          await downloadUrlToFile(urls[0], options.output, {
            projectId: firstResult.projectId,
            retryOutput: options.output,
            label: (options.video || options.upscaleVideo || options.segmentVideo) ? 'video' : (options.music || options.speech) ? 'audio' : options.imageTo3d ? 'model' : 'image',
            // A refused GLB never replaces the file already at -o.
            validate: options.imageTo3d ? (path) => validateGlb(readFileSync(path)) : null
          });
          log(`Saved to ${options.output}`);
        }
      }
      
      if (options.output && urls[0]) localPaths.push(options.output);
      if (options.output && (options.speech || options.music)) {
        for (let index = 1; index < urls.length; index++) {
          const extension = extname(options.output);
          const path = options.output.slice(0, options.output.length - extension.length) + `-${index + 1}` + extension;
          await downloadUrlToFile(urls[index], path, { projectId: firstResult.projectId, retryOutput: options.output, label: 'audio' });
          localPaths.push(path);
        }
      }
      if (localPaths.length) renderInfo.localPaths = localPaths;
      saveLastRender(renderInfo);
      const lastFramePaths = [];
      if (options.returnLastFrame && options.output) {
        for (const [index, result] of results.entries()) {
          if (!result.lastFrameUrl) continue;
          const extension = new URL(result.lastFrameUrl).pathname.match(/\.(png|jpe?g|webp)$/i)?.[1] || 'jpg';
          const framePath = options.output.replace(/\.[^/.]+$/, '') + `-last-frame${results.length > 1 ? `-${index + 1}` : ''}.${extension}`;
          await downloadUrlToFile(result.lastFrameUrl, framePath, { projectId: result.projectId || firstResult.projectId, label: 'last frame' });
          lastFramePaths.push(framePath);
          log(`Saved last frame to ${framePath}`);
        }
      }

      const receipt = options.receipt
        ? await readRunCharge(client, [...new Set([...activeProjects].map((project) => project?.id).concat(laterProjectIds).filter(Boolean))])
        : null;

      // Output result
      if (options.json) {
        const output = {
          success: true,
          type: options.speech ? 'speech' : options.imageTo3d ? 'model' : options.music ? 'music' : (options.video || options.upscaleVideo || options.segmentVideo) ? 'video' : 'image',
          prompt: options.prompt,
          model: options.model,
          width: (options.music || options.speech || options.imageTo3d) ? null : options.width,
          height: (options.music || options.speech || options.imageTo3d) ? null : options.height,
          seed: firstResult.seed ?? options.seed,
          seedStrategy: options.seedStrategy || null,
          seeds,
          urls: urls,
          results: renderInfo.results,
          localPath: options.output || null,
          tokenType: options.tokenType || 'spark'
        };
        Object.assign(output, utilityResultMetadata(options));
        if (localPaths.length) output.localPaths = localPaths;
        if (options.outputFormat) {
          output.outputFormat = options.outputFormat;
        }
        if (options.returnLastFrame) {
          output.lastFrameUrls = results.map(result => result.lastFrameUrl).filter(Boolean);
          if (lastFramePaths.length) output.lastFramePaths = lastFramePaths;
        }
        if (options.sampler) {
          output.sampler = options.sampler;
        }
        if (options.scheduler) {
          output.scheduler = options.scheduler;
        }
        if (options.loras.length > 0) {
          output.loras = options.loras;
        }
        if (options.loraStrengths.length > 0) {
          output.loraStrengths = options.loraStrengths;
        }
        if (options.music) {
          output.duration = options.duration;
          output.bpm = options.musicBpm ?? null;
          output.keyscale = options.musicKeyscale || null;
          output.timesignature = options.musicTimesig || null;
          output.language = options.musicLanguage || null;
          output.composerMode = options.musicComposerMode;
          if (options.musicPromptStrength !== null && options.musicPromptStrength !== undefined) {
            output.promptStrength = options.musicPromptStrength;
          }
          if (options.musicCreativity !== null && options.musicCreativity !== undefined) {
            output.creativity = options.musicCreativity;
          }
          if (options.musicShift !== null && options.musicShift !== undefined) {
            output.shift = options.musicShift;
          }
        }
        if (options.upscaleVideo && options._videoUpscale) {
          output.upscaleResolution = options._videoUpscale.resolution;
          output.fps = options.fps;
          output.frames = options.frames;
          output.sourceWidth = options._videoUpscale.source.width;
          output.sourceHeight = options._videoUpscale.source.height;
        }
        if (options.video) {
          output.workflow = options.videoWorkflow;
          output.fps = options.fps;
          output.duration = reportedVideoDuration(options.frames ? options.frames / options.fps : options.duration);
          if (options.frames) output.frames = options.frames;
          if (options.targetResolution) output.targetResolution = options.targetResolution;
          if (isMiniMaxH3TwoStageModel(options.model)) {
            const delivered = minimaxH3TwoStageDeliveredSize(options.width, options.height);
            output.deliveredWidth = delivered.width;
            output.deliveredHeight = delivered.height;
          }
          output.strictSize = options.strictSize || false;
          if (options.autoResizeVideoAssets !== null) {
            output.autoResizeVideoAssets = options.autoResizeVideoAssets;
          }
          if (options.refImage) output.refImage = options.refImage;
          if (options.refImageEnd) output.refImageEnd = options.refImageEnd;
          if (options.keyframes.length > 0) output.keyframes = describeKeyframesForOutput();
          if (options.refAudio) {
            output.refAudio = options.refAudio;
            if (options.audioStart !== null) output.audioStart = options.audioStart;
            if (options.audioDuration !== null) output.audioDuration = options.audioDuration;
          }
          if (options.refAudios.length > 0) output.refAudios = options.refAudios;
          if (options.referenceAudioIdentity) {
            output.referenceAudioIdentity = options.referenceAudioIdentity;
            if (options._voicePersonaResolvedName || options.voicePersonaName) {
              output.voicePersonaName = options._voicePersonaResolvedName || options.voicePersonaName;
            }
          }
          if (options.refVideo) {
            output.refVideo = options.refVideo;
            if (options.videoStart !== null) output.videoStart = options.videoStart;
          }
          if (options.refVideos.length > 0) output.refVideos = options.refVideos;
          if (options.apiGenerateAudio !== null && (isMiniMaxH3Model(options.model) || isWan3ModelLocal(options.model) || isHappywanModelLocal(options.model) || isSeedanceModel(options.model))) {
            output.generateAudio = options.apiGenerateAudio;
          }
          if (options.referenceTaskType) {
            output.referenceTaskType = options.referenceTaskType;
          }
          if (options.videoControlNetName && !isSeedanceModel(options.model)) {
            output.controlNet = {
              name: options.videoControlNetName,
              strength: resolveVideoControlNetStrength(options.videoControlNetName, options.videoControlNetStrength)
            };
          }
          if (options.sam2Coordinates) output.sam2Coordinates = options.sam2Coordinates;
          if (options.trimEndFrame) output.trimEndFrame = true;
          if (options.firstFrameStrength != null) output.firstFrameStrength = options.firstFrameStrength;
          if (options.lastFrameStrength != null) output.lastFrameStrength = options.lastFrameStrength;
          if (options._effectiveVideoDims?.width && options._effectiveVideoDims?.height) {
            output.effectiveWidth = options._effectiveVideoDims.width;
            output.effectiveHeight = options._effectiveVideoDims.height;
            output.effectiveFromReference = {
              width: options._effectiveVideoDims.refWidth,
              height: options._effectiveVideoDims.refHeight
            };
          }
          if (options._adjustedVideoDims) {
            output.adjustedVideoDims = options._adjustedVideoDims;
          }
        }
        if (options.contextImages.length > 0) {
          output.contextImages = options.contextImages;
        }
        if (options.photobooth) {
          output.photobooth = true;
          output.refImage = options.refImage;
          output.controlNet = {
            name: 'instantid',
            strength: options.cnStrength ?? 0.7,
            guidanceEnd: options.cnGuidanceEnd ?? 0.6,
          };
        }
        if (options.seedanceFinalize !== null) {
          // The final uses its draft's ratio and length at the selected
          // resolution, rather than this request's default canvas and length.
          output.width = null;
          output.height = null;
          output.duration = null;
          Object.assign(output, seedanceFinalResolutionOptions());
        }
        if (receipt) Object.assign(output, receipt);
        console.log(JSON.stringify(output));
      } else {
        urls.forEach(url => console.log(url));
        if (receipt) console.log(describeCharge(receipt));
        if (withheldCount > 0) console.log(`${withheldCount} of ${results.length} results withheld by the Sensitive Content Filter`);
        if (options.returnLastFrame) {
          results.forEach(result => { if (result.lastFrameUrl) console.log(`Last frame: ${result.lastFrameUrl}`); });
        }
        if (options.seedanceDraft) {
          results.forEach(result => {
            if (!result.jobId) return;
            const until = result.seedanceDraftExpiresAt ? ` until ${result.seedanceDraftExpiresAt}` : '';
            console.log(`Seedance draft ${result.jobId}. Render it at 1080p${until} with: sogni-agent --video -m ${options.model} --seedance-finalize ${result.jobId} -o final.mp4`);
          });
        }
      }
    } else {
      throw new Error('No output generated - may have been filtered');
    }
    
  } catch (error) {
    // A FlashVSR refusal can also arrive as a project event after submission.
    if (options.upscaleVideo) annotateVideoUpscaleError(error);
    // Token auto-fallback: if using auto mode and got insufficient balance, retry with the other token
    const isBalanceError = isStructuredInsufficientBalanceError(error);
    if (_allowAutoTokenFallback && isBalanceError && options.tokenType === 'spark') {
      log('Insufficient SPARK balance — retrying with SOGNI tokens...');
      options.tokenType = 'sogni';
      try {
        if (client?.isConnected?.()) {
          await Promise.race([client.disconnect(), new Promise(r => setTimeout(r, 1000))]);
        }
      } catch (_) {}
      return main();
    }

    if (isInvalidApiKeyError(error)) {
      if (!error.hint) error.hint = INVALID_API_KEY_HINT;
      if (!error.code) error.code = 'INVALID_API_KEY';
    }
    enrichAppIdLimitError(error);

    const errorContext = { modelId: options.model };
    if (modelConsentRequiredPayloadFromError(error) && client?.isConnected?.()) {
      // Cached authenticated identity, not another network preflight. The browser
      // may be signed in to a different account from the CLI's API key.
      try { errorContext.accountUsername = (await client.getAccountInfo())?.username; } catch { /* preserve the original refusal */ }
    }
    exitCode = 1;
    const shouldJson = options.json || IS_OPENCLAW_INVOCATION;
    if (shouldJson) {
      const payload = addCanonicalErrorFields({
        success: false,
        error: error.message,
        prompt: options.prompt ?? null
      }, error, errorContext);
      if (error.code && !payload.errorCode) payload.errorCode = error.code;
      if (error.details) payload.errorDetails = error.details;
      // Don't let a stale per-error hint overwrite the canonical
      // "Buy Spark Packs" hint that addCanonicalErrorFields already
      // stamped via the insufficient_credits enrichment branch.
      if (error.hint && !payload.purchaseAction) payload.hint = error.hint;
      payload.timestamp = new Date().toISOString();
      payload.node = process.versions.node;
      payload.cwd = process.cwd();
      payload.context = {
        video: options.video || false,
        workflow: options.video ? (options.videoWorkflow || null) : null,
        model: options.model || null,
        width: Number.isFinite(options.width) ? options.width : null,
        height: Number.isFinite(options.height) ? options.height : null,
        strictSize: options.video ? (options.strictSize || false) : null,
        count: Number.isFinite(options.count) ? options.count : null,
        tokenType: options.tokenType || 'spark',
        fps: options.video ? options.fps : null,
        duration: options.video ? reportedVideoDuration(options.frames ? options.frames / options.fps : options.duration) : null,
        frames: options.video ? (options.frames ?? null) : null,
        autoResizeVideoAssets: options.video ? (options.autoResizeVideoAssets ?? null) : null,
        refImage: options.video ? (options.refImage ?? null) : null,
        refImageEnd: options.video ? (options.refImageEnd ?? null) : null,
        ...(options.video && options.keyframes.length > 0
          ? { keyframes: options.keyframes.map(({ image, seconds, frameIndex }) => ({ image, seconds, frameIndex: frameIndex ?? null })) }
          : {}),
        refAudio: options.video ? (options.refAudio ?? null) : null,
        referenceAudioIdentity: options.video ? (options.referenceAudioIdentity ?? null) : null,
        refVideo: options.video ? (options.refVideo ?? null) : null,
        effectiveWidth: options.video ? (options._effectiveVideoDims?.width ?? null) : null,
        effectiveHeight: options.video ? (options._effectiveVideoDims?.height ?? null) : null,
        adjustedVideoDims: options.video ? (options._adjustedVideoDims ?? null) : null
      };
      if (IS_OPENCLAW_INVOCATION) payload.openclaw = true;
      console.log(JSON.stringify(payload));
      if (!options.json) {
        printHumanError(error, errorContext);
      }
    } else {
      printHumanError(error, errorContext);
    }
  } finally {
    if (activeResultDownloadBudget?.reader) {
      activeResultDownloadBudget.reader.close();
      activeResultDownloadBudget.reader = null;
      activeResultDownloadBudget.lines = null;
      process.stdin.pause();
    }
    try {
      if (client?.isConnected?.()) {
        await Promise.race([
          client.disconnect(),
          new Promise(resolve => setTimeout(resolve, 1000))
        ]);
      }
    } catch (e) {}
  }
  await flushStdout();
  process.exit(exitCode);
}

// process.exit drops whatever a pipe hasn't taken yet. On macOS that is everything past
// its first 64 KB, so a long --json reply reached an agent cut short, with exit code 0.
function flushStdout() {
  return new Promise((resolve) => process.stdout.write('', resolve));
}

main().then(
  async () => {
    await flushStdout();
    process.exit(0);
  },
  (error) => reportFatalError(error)
);
