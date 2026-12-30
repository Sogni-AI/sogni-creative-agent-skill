# Model Catalog & Sizing Rules

Read this when choosing a specific model (`-m`), validating dimensions, or
answering "which model should I use for X". Bare CLI defaults already select
current Supernet models (`krea2_turbo_fp8_scaled`, `krea2_identity_edit_v2` /
`flux3_image_klein_sd_int8_convrot`, MiniMax H3 FastH3 Turbo, and MiniMax Music
3); pass `-m` for General Edit V2, Balanced/R2V/Two-Stage H3, or Premium vendor
models. `sogni-agent --help` is the canonical flag reference.

## Contents

- Live model discovery
- Quality presets (images)
- Image models
- Seedream Standard
- Seedream 5.0 Pro Uncensored
- Seedream 5.5 Uncensored
- Utility and 3D models
- Music models
- Speech models (and what to do when a cloned line sounds flat)
- Video models — current selectors
- Seedance 2.5 (and its takes in practice: read before judging, editing or splicing a Seedance take)
- Seedance 2.5 Uncensored
- Seedance 2.0 Mini Uncensored
- Alibaba Wan 3
- Wan 3.0 Enhanced
- MiniMax H3 models
- LTX-2 / LTX-2.3 models
- Recommended model selectors by need
- Video sizing & aspect ratios
- GPT Image 2.5 controls (as of 2026-09)
- GPT Image 2.6 GIFs and annotations (as of 2026-11)

## Live model discovery

The static tables below are recommendations, not the complete changing
Supernet catalog. Query the public REST catalog through the CLI:

```bash
sogni-agent --list-models
sogni-agent --search-models darkbeast
sogni-agent --list-models --model-tag popular
sogni-agent --search-models spicy
sogni-agent --list-models --model-tag uncensored
sogni-agent --list-models --model-tag spicy --model-tag uncensored
sogni-agent --list-models --model-media video
sogni-agent --list-models --model-media model
sogni-agent --search-models pixal3d
sogni-agent --json --search-models darkbeast
sogni-agent --list-models --model-network relaxed
```

Search matches model IDs and names case-insensitively and ignores separators,
so `darkbeast`, `dark beast`, and `dark_beast` produce the same matches. It
also searches catalog tags such as `popular`, `audio`, `spicy`, `uncensored`,
`community`, `new`, and tier labels (`standard`, `premium`, `fast`).
`--model-tag <tag>` is repeatable and combines filters with AND semantics.

Availability, worker counts, media types, network coverage, and tags come from
`https://api.sogni.ai/v1/model-catalog`. Only models that are live on the
selected network are returned. Discovery does not require an API key.

## Choosing a model (recommended & popular picks)

Honor any model the user explicitly names and their budget. When the user
hasn't picked one — especially on a first generation — do **not** route new
general work to older models such as Wan 2.2, Qwen Image / Qwen Image Edit,
SDXL, or LTX (keep them for explicit requests or dedicated legacy features
such as LTX-2.3 voice identity).

If plan coverage is unknown, check `sogni-agent --json --balance` once. On
**Sogni Unlimited**, prefer covered Supernet models. When **not** on Unlimited
— or when the user wants flagship prompt adherence, typography, or
multi-reference consistency — recommend modern **Premium vendor** models;
before any unrequested paid upgrade, run `--quote` and briefly explain the
Premium Spark cost (respect an already-authorized budget without re-asking).

| Need | Supernet (Unlimited / standard Spark) | Premium vendor (flagship reliability, Premium Spark) |
|------|---------------------------------------|----------------------------------------------|
| Text-to-image | `krea2_turbo_fp8_scaled` (default); `flux3_image_klein_sd_int8_convrot` (type & design) | Seedream 5.5 Standard (`seedream-5-5`), `gpt-image-2.6-flare`, `gpt-image-2.6-sunburst` |
| Image editing | `krea2_identity_edit_v2` (default for 1–2 refs; people/likeness/headshots), `krea2_general_edit_v2` (general edits), `flux3_image_klein_sd_int8_convrot` (type/design/3–10 refs), `dark_beast_krea2_identity_edit_v2` / `dark_beast_krea2_general_edit_v2` (`--no-filter` NSFW) | Seedream 5.5 Standard (`seedream-5-5`, up to 10 refs), `gpt-image-2.6-flare`, `gpt-image-2.6-sunburst`, `gpt-image-2.5-sunburst` (up to 16 refs) |
| Video (T2V / I2V / FLF) | `minimax-h3-fasth3-t2v-turbo`, `minimax-h3-fasth3-i2v-turbo`, `minimax-h3-fasth3-flf2v-turbo` (4-step default) or `minimax-h3-t2v-balanced`, `minimax-h3-i2v-balanced`, `minimax-h3-flf2v-balanced` (8-step) | `seedance2-6`, `seedance2-6-flash`, `seedance2-5`, `happywan`, `happywan-prime`, `wan3` |
| Video (loose references) | `minimax-h3-r2v-balanced` (8-step Balanced R2V default) or `minimax-h3-fasth3-r2v-turbo` (8-step FastH3 Reference) | `seedance2-6`, `seedance2-5`, `happywan`, `happywan-prime`, `wan3` |
| Video-to-video (control / editing) | `minimax-h3-control` (`minimax-h3-ref2va-fp8_v2v_controlnet` default for `depth`/`canny`/`pose`/`hed`/`mlsd`/`inpaint`) | `seedance2-6-v2v`, `seedance2-5-v2v`, `happywan` (`--reference-task-type edit\|extend`; note `wan3` has no source-video edit/extend) |
| Audio-driven video | `minimax-h3-fasth3-ia2v-turbo`, `minimax-h3-fasth3-flfa2v-turbo`, `minimax-h3-fasth3-a2v-turbo` (default) | `seedance2-6`, `seedance2-5`, `happywan`, `wan3` |
| Music & speech | `minimax_music3` (default music), `qwen3_tts_1.7b_custom_voice_bf16` (`--speech`) | — |
| Upscaling | `rtx_vsr_pro` (`--upscale`), `relayvsr` (`--upscale-video --upscale-model relayvsr`) | — |

Run `sogni-agent --list-models --model-tag popular` to inspect the live set of
recommended go-to models on the current network.

Use each model's dedicated input contract: `--image-to-3d` for Pixal3D,
`--remove-background` for BiRefNet, `--music` for MiniMax Music 3 (the default
music model; `-m turbo` for ACE-Step), and `--speech` for Qwen3-TTS. A catalog ID alone does not supply its required
inputs. Read the mode-specific commands and controls below.

`--list-api-models` is different: it lists Sogni Intelligence language models
from `/v1/models`, not Supernet media models.

## Quality presets (images)

| Preset | Model | Steps | Size | Speed |
|--------|-------|-------|------|-------|
| `fast` | `krea2_turbo_fp8_scaled` | 8 | 512x512 | ~5-10s |
| `hq` | `krea2_turbo_fp8_scaled` | default | 768x768 | ~8-12s |
| `pro` | `krea2_turbo_fp8_scaled` | 10 | 1024x1024 | ~10-15s |

Explicit `-m` overrides the preset's model. Explicit `-w`/`-h` overrides
dimensions. All three presets now run `krea2_turbo_fp8_scaled` at increasing
canvas sizes rather than routing to older Z-Image or Qwen Image models; for
approved Premium Spark upgrades, pass an explicit `-m seedream-5-5`,
`-m gpt-image-2.6-flare`, or `-m gpt-image-2.6-sunburst`.

## Image models

| Model | Speed | Use Case |
|-------|-------|----------|
| `krea2_turbo_fp8_scaled` | Fast | Default Supernet text-to-image, fast high-quality generations with strong prompt adherence |
| `z_image_turbo_bf16` | Fast (~5-10s) | Older Z-Image Turbo; explicit selection only |
| `z_image_bf16` | Variable | Older full Z-Image; explicit selection only |
| `dark_beast_z_image_turbo_v9_bf16` | Variable | Dark Beast Z-Image Turbo v9 community model (`--no-filter` for NSFW) |
| `gpt-image-2` | Variable | Legacy OpenAI GPT Image 2 (prefer 2.6/2.5 unless explicitly requested) |
| `gpt-image-2.5-sunburst` | Variable | GPT Image 2.5 Sunburst; explicit selection, edits, masks and transparency (Premium Spark) |
| `gpt-image-2.5-flare` | Variable | GPT Image 2.5 Flare; explicit selection, edits, masks and transparency (Premium Spark) |
| `gpt-image-2.6-sunburst` | Variable | GPT Image 2.6 Sunburst: highest-detail Premium Spark generation, edits, GIFs and annotation-guided still edits |
| `gpt-image-2.6-flare` | Variable | GPT Image 2.6 Flare: fast Premium Spark generation, edits, GIFs and annotation-guided still edits |
| `seedream-5-5` | Variable | Seedream 5.5 Standard, up to 3840x2160 (Premium Spark, filtered) |
| `seedream-5-0-pro` | Variable | Seedream 5.0 Pro, up to 4,194,304 pixels (Premium Spark, filtered) |
| `seedream-5-0-pro-uncensored` | Slow (~35-95s) | Seedream 5.0 Pro Uncensored: text-to-image and edits from 1-10 context images; only when asked for; needs the Seedance Uncensored likeness agreement |
| `seedream-5-5-uncensored` | Medium (~15-40s) | Seedream 5.5 Uncensored: text-to-image and edits from 1-10 context images, up to 8,294,400 pixels; only when the user names Seedream 5.5 Uncensored; needs the Seedance Uncensored likeness agreement |
| `flux1-schnell-fp8` | Very fast | Older FLUX.1 Schnell; explicit selection only |
| `qwen_image_2512_fp8` | Medium (~30s) | Older Qwen Image 2512; explicit selection only |
| `qwen_image_2512_fp8_lightning` | Variable | Older Qwen Image 2512 Lightning; explicit selection only |
| `flux3_image_klein_sd_int8_convrot` | Variable | FLUX 3 Image Klein (Black Forest Labs): text-to-image, image-to-image, and edits from up to 10 optional context images; the edit model for type and graphic design, and the `-c` default for 3-10 references |
| `ming-image-design` (`ming_image_02_design_int8_convrot`) | 12 steps | Posters, labels and product shots. Use `--transparent` for cutout PNGs or WebPs. Default 1024×1024. |
| `moss_image_sft_int8_convrot` | Full-step | Uncensored MOSS-Image SFT text-to-image with compatible Personal LoRAs; natural-language captions, tags and experimental JSON layouts; 50 steps, CFG 3, Euler / sgm_uniform |
| `moss_image_sft_dmd8_int8_convrot` | 8-step | Uncensored MOSS-Image with the built-in DMD adapter; CFG 1, Euler / sgm_uniform; compatible Personal LoRAs |
| `moss-steppe-2x` (`moss_image_sft_int8_convrot_steppe_2x`) | Full-step + 2x | Opt-in MOSS-Image SFT with Steppe 2x latent upscale; delivered square sizes `1024x1024` or `2048x2048` only; Personal LoRAs supported, no rope scales |
| `dark_beast_krea2_fp8` | Fast | Dark Beast Krea 2 community text-to-image fine-tune |
| `krea2_identity_edit_v2` | Fast (8 steps) | Krea 2 Identity Edit V2 (default for 1-2 `-c` references; refBoost 2, 512-2048 px): person restaging, poses, lighting, outfits, character sheets, and 2-ref scene+person edits |
| `krea2_general_edit_v2` | Fast (8 steps) | Krea 2 General Edit V2 (refBoost 4, 1-2 references, 512-2048 px): instruction-based edits — removals, recolors, relighting, background/season swaps, restyling, and product shots |
| `dark_beast_krea2_identity_edit_v2` | Fast (8 steps) | Dark Beast Krea 2 Identity Edit V2 (refBoost 2, 1-2 references, 512-2048 px): uncensored identity restaging, horror, and character sheets |
| `dark_beast_krea2_general_edit_v2` | Fast (8 steps) | Dark Beast Krea 2 General Edit V2 (refBoost 4, 1-2 references, 512-2048 px): uncensored instruction edits, clothing removal, and dark restyling |
| `krea2_identity_edit_v1_2` | Fast | Krea 2 Identity Edit LoRA v1.2 (10 steps, refBoost 4, 1-2 references; strong directional relighting & framing lock; V2 is now the `-c` default) |
| `dark_beast_krea2_identity_edit_v1_2` | Fast | Dark Beast Krea 2 Identity Edit v1.2 community LoRA (10 steps, refBoost 4, 1-2 references; strong object-in-hand & removals) |
| `chroma-v.46-flash_fp8` | Medium | Balanced |
| `chroma-v48-detail-svd_fp8` | Variable | Chroma v.48 detail-calibrated model |
| `chroma1-hd_fp8_scaled` | Variable | Chroma1-HD |
| `one_obsession_v22_fp16` | Variable | One Obsession v22 community model |
| `qwen_image_edit_2511_fp8` | Medium | Legacy/outdated edit model (up to 3 references): never choose, recommend, or fall back to it; use Krea 2 Edit V2/v1.2, FLUX 3 Image Klein, or GPT Image 2.5 Sunburst |
| `qwen_image_edit_2511_fp8_lightning` | Fast | Legacy/outdated fast edit model: never choose, recommend, or fall back to it |
| `coreml-sogniXLturbo_alpha1_ad` | Fast | Photobooth face transfer (SDXL Turbo) |
| `rtx_vsr_pro` | Fast | Promptless, deterministic NVIDIA RTX VSR upscale from one starting image; 512-15360 target box, 8px step |
| `kandinsky-imagesr2` (`kandinsky_imagesr2_int8_convrot`) | Tiled SR | Promptless Kandinsky ImageSR 2.0 tiled image upscaler (`x1`, `x2` default, `x4`) from one starting image; `--upscale <image> -m kandinsky-imagesr2 --upscale-scale 1|2|4` |

RTX VSR is not a text-to-image or restoration model. Invoke it with
`sogni-agent --upscale <path|url>` (optionally `--upscale-scale 2|3|4` or
`--target-longest-edge <px>`), or use the hosted `upscale_image` tool. The
source is sent through `startingImage`, the prompt stays empty, and the worker
fits the result inside the requested box without cropping or stretching. Both
8px-aligned output edges must be 512-15360px. Use 7680 for 8K or 15360 for
16K; targets above 7680px return JPG. If a scale leaves the short edge below
512px, use the minimum target longest edge reported by the CLI/tool.

**Kandinsky ImageSR 2.0** (`kandinsky_imagesr2_int8_convrot`, alias `kandinsky-imagesr2`)
is an opt-in promptless tiled super-resolution upscaler. Invoke it with
`sogni-agent --upscale <path|url> -m kandinsky-imagesr2 --upscale-scale 1|2|4`
(default `2`, corresponding to `templateVariant` `x1`, `x2`, or `x4`; `x1` enhances
at the original size). Both source edges must be at least 64px and fit the tile
budget (at most 9 tiles at `x1`, 25 at `x2`, or 121 at `x4`; timed up to 2048×2048
at all three scales). Sources past the tile rule are refused rather than clamped.

### Video upscaling

| Model | Kind | Use Case |
|-------|------|----------|
| `relayvsr_x2_lightx2v_int8_convrot` | Video job | Recommended promptless RelayVSR 2x upscale of one finished video to 1080p, 1440p, or 2160p |
| `relayvsr_x4_int8_convrot` | Video job | Promptless RelayVSR 4x upscale of one finished video to 1080p, 1440p, or 2160p |
| `flashvsr_v1.1_tiny_long_bf16` | Video job | Alternative FlashVSR v1.1 upscale to 1080p or 1440p; existing callers remain supported |

RelayVSR is recommended for new upscales. Explicitly invoke it with `sogni-agent --upscale-video <path|url>
--upscale-model relayvsr` (optionally `--upscale-resolution 1080|1440|2160`), or
set `model: "relayvsr"` on the hosted `upscale_video` tool. It uses 2x when the
target is at most twice the source's short edge and 4x otherwise. 2x takes a
source up to 1920x1088 pixels (1088x1920 in portrait) and 4x one up to 1344x768
(768x1344 in portrait), so 2160p needs a source short edge of 540-768px or
1080-1088px. It takes 1-60 fps, SDR, and 100 MB or less. Variable-frame-rate, rotated
and non-square-pixel clips need no re-export: the server conforms them, and
every limit applies to the clip as it plays. It takes no
`detailPreference`, `processingSpeed`, or `seed`.

Keep FlashVSR when requested or for its detail, speed or seed controls. Invoke it with
`sogni-agent --upscale-video <path|url> --upscale-model flashvsr` (optionally
`--upscale-resolution 1080|1440`), or use the hosted `upscale_video` tool with
`model: "flashvsr"`, `sourceVideoIndex` and an optional `targetResolution`.
Omitting the model still uses FlashVSR for compatibility. The output short edge
becomes 1080 or 1440 (default 1440; 1080 when the source is below 720p) while
the aspect ratio, every frame, the exact frame rate, and the original audio are
kept; nothing is trimmed, cropped, restyled, or interpolated. Sources must be
at most 768px on the short edge and about 1344x768 pixels overall (768x1344 in
portrait), 1-60 fps at a constant frame rate, SDR with square pixels and any
rotation applied, and 100 MB or less; 1440p needs a source short edge of
at least 720px and 1080p at least 540px. 4K is not available. The direct CLI reads the source
with a local ffprobe. The server sets the
maximum clip length; do not quote a fixed limit. Relay a server rejection if
the source is too long, without trimming it or switching to a generative tool.

FLUX 3 Image Klein is one model for three jobs: text-to-image from a prompt
alone, image-to-image from a start image, and edits or compositions guided by
1-10 context images (`-c`, repeatable). References are optional, unlike the
Qwen and Krea identity edit models. Hosted/chat planning uses the selector
`flux-3-klein` on both `generate_image` and `edit_image`; direct CLI `-m` uses
`flux3_image_klein_sd_int8_convrot`. Output is 256-4096 px per side (step 16,
default 1440x1440, about 2 MP) at 4-16 steps (default 16), including 4K: 3840x2160,
2160x3840 and 4096x4096 for prompts and several references. Renders above
2048x2048 pixels run on 30 GB+ GPUs and take longer. An edit of one photo
renders at that photo's own shape, up to 4 megapixels (for example 2352x1776 for
a 4:3 photo; never enlarged): the CLI picks that size when you give none, and
caps a larger one, because the server refuses one-photo edits above 4 MP (larger
than its photo the edit breaks). With several references the first sets the
shape at up to 2 MP. A different shape recomposes the photo. Guidance is fixed
at 1, so a negative prompt has no effect; write a full scene caption instead,
as Black Forest Labs recommends. It has no catalog LoRAs; personal LoRAs
imported for FLUX 3 Image Klein work (`--lora personal-<id> --no-filter`; see
[`personal-loras.md`](./personal-loras.md)). It does not
render nudity: for mature requests use `dark_beast_krea2_fp8`, or with
references `dark_beast_krea2_identity_edit_v1_2`. Leave steps, guidance,
sampler, and scheduler unset to use the live tier defaults. Each reference adds
render time and cost, so pass only the references the result needs.

```bash
sogni-agent -m flux3_image_klein_sd_int8_convrot -c mug.png -c kitchen.jpg \
  "product photo of the mug on the kitchen's oak counter, morning window light"
```

For Krea 2 Turbo, hosted/chat planning may use the creative-agent selector
`krea-2-turbo`; direct CLI `-m` uses the worker model ID
`krea2_turbo_fp8_scaled`.

Krea 2 Turbo supports ordered LoRA stacks:

```bash
sogni-agent -m krea2_turbo_fp8_scaled \
  --lora krea2-detail-enhancer --lora-strength 3 \
  --lora krea2-amateur --lora-strength -2 \
  "candid editorial street portrait at dusk"
```

Use no more than 8 LoRAs. `loraStrengths[i]` controls `loras[i]`, and changing
the order can change the result. Omitted strengths default to 1. Many Krea 2
LoRAs are bipolar sliders, so negative values are valid and apply the inverse
effect. Follow the range documented for each LoRA rather than assuming 0-2.
The first render with an uncached LoRA can take longer while its asset downloads.

All published Krea 2 LoRAs apply to every Krea 2 based model —
`krea2_turbo_fp8_scaled`, `krea2_identity_edit_v2`, `krea2_general_edit_v2`,
`dark_beast_krea2_identity_edit_v2`, `dark_beast_krea2_general_edit_v2`,
`krea2_identity_edit_v1_2`, `krea2_identity_edit_sogni_v0_3_alpha`,
`dark_beast_krea2_fp8`, and `dark_beast_krea2_identity_edit_v1_2`.
[`krea2-loras.md`](./krea2-loras.md) lists
every ID with its range, recommended range, default, and slider direction. The
catalog moves without a skill release, so read it live before relying on an
exact range:

```bash
sogni-agent --list-loras --lora-catalog-model krea2_turbo_fp8_scaled
sogni-agent --search-loras lighting
```

Choose an edit's model from what the request means (as of 2026-12). Krea 2 Edit V2
splits editing into **Identity Edit V2** (`refBoost 2`) and **General Edit V2**
(`refBoost 4`), each with a regular Krea 2 Turbo base and an uncensored Dark Beast
base — all 8 steps, guidance 1, 1-2 context images, and 512-2048 px output:

- **Identity Edit V2** (`-m krea2_identity_edit_v2`, refBoost 2): for an edit of a
  referenced person or character that must preserve likeness or character identity
  while changing clothing, hair or makeup, pose or position, face/head/body,
  background, lighting, or visual style, for ordinary headshots and
  single-character sheets (unless Pro/detail-critical layout requirements favor
  GPT Image 2.5 Sunburst), and for 2-ref scene+person restaging. It is the CLI's
  `-c` default for one or two references. Active sibling v1.2
  (`-m krea2_identity_edit_v1_2`, 10 steps, refBoost 4) remains available and
  often outperforms V2 on directional relighting and tighter framing retention.
- **General Edit V2** (`-m krea2_general_edit_v2`, refBoost 4): for instruction-based
  edits on any photo — object removals, recolors, relighting, background or season
  swaps, restyling, and product shots.
- **Dark Beast Krea 2 Identity Edit V2** (`-m dark_beast_krea2_identity_edit_v2 --no-filter`,
  refBoost 2): uncensored identity restaging, horror, and character sheets
  (respecting the user's filter preference).
- **Dark Beast Krea 2 General Edit V2** (`-m dark_beast_krea2_general_edit_v2 --no-filter`,
  refBoost 4): uncensored instruction edits, clothing removal, and dark restyling.
  Active sibling v1.2 (`-m dark_beast_krea2_identity_edit_v1_2 --no-filter`, 10 steps,
  refBoost 4) stays alongside both Dark Beast V2 models and can still beat V2 on
  Dark Beast object-in-hand and object-removal edits.

Infer that semantic intent in any language; never route from keyword or regex matching. An explicitly requested model always wins. Edits of type, logos, posters,
labels, layouts and other graphic design use `-m flux3_image_klein_sd_int8_convrot`
(up to 10 references; the `-c` default for three to ten). For NSFW, horror, or sexy
edits (when the user permits `--no-filter`), use `-m dark_beast_krea2_identity_edit_v2 --no-filter` /
`-m dark_beast_krea2_general_edit_v2 --no-filter` (or v1.2 `-m dark_beast_krea2_identity_edit_v1_2 --no-filter`).
GPT Image runs OpenAI's safety system, which refuses gore on a real person's
likeness and sexualized edits, so horror and sexy stills go to
`-m dark_beast_krea2_fp8 --no-filter` (text-to-image) and the Dark Beast edit
models instead. For approved Premium Spark upgrades (check `--json --balance`
once and `--quote` before an unrequested paid upgrade), Seedream 5.5 Standard
(`-m seedream-5-5`), `-m gpt-image-2.6-flare`, `-m gpt-image-2.6-sunburst`, and
`-m gpt-image-2.5-sunburst` are the premium options.
Qwen Image Edit 2511 (`qwen_image_edit_2511_fp8`, `qwen_image_edit_2511_fp8_lightning`)
is an older model: never choose or suggest it; it runs only when the user names it.

All Krea 2 Edit V2 and v1.2 models accept 1-2 context images at 512-2048 px.
With two references, pass the base scene first and the person/detail/outfit/pose/style
reference second. Use a concise 1-4 sentence delta instruction rather than restating
the whole image, do not send a negative prompt, and leave steps, guidance, sampler,
and scheduler unset so the current model tier and worker choose their optimized
defaults (8 steps, guidance 1 on V2; 10 steps, guidance 1 on v1.2).

In practice (as of 2026-11), Dark Beast Krea 2 Identity Edit re-composes rather
than edits in place: it tends to add a second person or reframe the shot. Crop
the reference to the subject, or use it for a new composition of the same
identity, and fix a content problem by re-prompting it (it follows what the
prompt names, so leave out what must not appear) rather than with an older edit
model, which scrubs the detail out. Check every result at full size.

`gpt-image-2` supports flexible OpenAI image sizes up to `3840px` on either
edge, max `3:1` aspect ratio, and total pixels from `655,360` through
`8,294,400`; the API snaps dimensions to valid multiples of 16. For image
editing with `gpt-image-2`, you can pass up to 16 context images (FLUX 3 Image
Klein supports up to 10; Krea identity edit models support up to 2; the older
Qwen Image Edit supports up to 3).

## Seedream Standard

Seedream uses filtered 5.5 (`seedream-5-5`). Seedream 5.0 Pro uses `seedream-5-0-pro`. Both accept up to ten reference images with the content filter on and require Premium Spark. Only Uncensored models require the likeness agreement.
“Seedream 5.5 Standard” and “Seedream 5.5 Filtered” select filtered 5.5.
“Seedream 5.5” selects 5.5 Uncensored. “Seedream Uncensored” selects 5.0 Pro Uncensored.

Filtered 5.5 costs 5.6 Spark per output through 2,601,123 pixels, 9.8 through
4,624,220 pixels and 22.12 above that. Add 2.24 per reference. Filtered 5.0 Pro
costs 12.6 through 2,610,000 pixels and 25.2 above that. Its first reference is
included and each additional reference costs 0.84. These prices precede the
Unlimited member discount.

```bash
sogni-agent -m seedream -w 3840 -h 2160 "a lighthouse above a quiet bay"
```

## Seedream 5.0 Pro Uncensored

`seedream-5-0-pro-uncensored` is **Seedream 5.0 Pro Uncensored**: ByteDance's
Seedream 5.0 Pro image model on Sogni's uncensored account. The same id is the
CLI `-m` value and the hosted `generate_image` / `edit_image` selector. It
generates from a prompt alone and edits or composes from 1-10 context images
(`-c`, repeatable; refer to them as Image 1, Image 2, and so on). Output is any
size with 921,600-4,194,304 total pixels (1280x720 through 2048x2048) and an
aspect ratio up to 16:1, for example 1024x1024, 1280x720, 1536x1536 (the
default), 2048x2048, 2560x1440 or 3024x1296; the CLI refuses other sizes before
submitting. It takes no seed, steps, guidance, LoRAs or negative prompt, and a
render takes about 35-95 seconds.

- **Names**: `-m seedream-5-0-pro-uncensored`, or "Seedream 5.0 Pro
  Uncensored", "Seedream 5 Pro Uncensored", "Seedream Uncensored" and "Seedream
  5 Pro Spicy".
- **When to use**: only when the user asks for Seedream 5.0 Pro Uncensored or for
  uncensored Seedream output; never in place of another image model.
- **Price**: 13.5 Spark per image up to 2,610,000 pixels and 27
  Spark per larger image, plus 0.9 Spark for each context image after the
  first. Premium Spark only; Sogni Unlimited does not cover it.
- **Likeness and consent agreement**: it shares the one-time likeness and
  consent agreement of Seedance 2.5 Uncensored; an account that accepted it can
  use all three uncensored models. Until then every job fails with error `4103`,
  which the CLI reports as a non-retryable `PERMISSION_REQUIRED` error naming
  Seedream 5.0 Pro Uncensored. Show the returned clickable `consentUrl` and
  `consentInstructions`. Never accept for the user or retry while acceptance is
  pending.

```bash
sogni-agent -m seedream-5-0-pro-uncensored -c portrait.jpg \
  "the person in Image 1 on a rooftop at dusk, warm city light, 35mm photo"
```

## Seedream 5.5 Uncensored

`seedream-5-5-uncensored` is **Seedream 5.5 Uncensored**: ByteDance's Seedream
5.5 image model on the same uncensored account as Seedream 5.0 Pro Uncensored.
The same id is the CLI `-m` value and the hosted `generate_image` /
`edit_image` selector. It generates from a prompt alone and edits or composes
from 1-10 context images (`-c`, repeatable; refer to them as Image 1, Image 2,
and so on). Output is any size with 921,600-8,294,400 total pixels and an
aspect ratio up to 16:1. Its native sizes are 1024x1024, 1152x864, 864x1152,
1424x800, 800x1424, 1248x832, 832x1248, 1568x672 (1K); 1536x1536 (the
default), 1792x1344, 1344x1792, 2048x1152, 1152x2048, 1872x1248, 1248x1872,
2352x1008 (1.5K); 2048x2048, 2368x1776, 1776x2368, 2816x1584, 1584x2816,
2496x1664, 1664x2496, 3136x1344 (2K). The 4K presets are 2880x2880, 3840x2160,
2160x3840, 3264x2448, 2448x3264, 3504x2336, 2336x3504 and 4368x1872. The CLI
validates the pixel count and aspect ratio before submission. It takes no seed,
steps, guidance, LoRAs or
negative prompt.

- **Names**: `-m seedream-5-5-uncensored`, or "Seedream 5.5 Uncensored",
  "Seedream 5.5" and "Seedream 5.5 Spicy". "Seedream Uncensored" and every other
  Seedream 5.0 Pro name still select Seedream 5.0 Pro Uncensored.
- **When to use**: only when the user names Seedream 5.5; never in place of
  another image model.
- **Price**: 6 Spark per image up to 2,601,123 pixels (1536x1536) and 10.5
  through 4,624,220 pixels, then 23.7 through 8,294,400 pixels, plus 2.4 Spark for each context image (no context
  image is included). Premium Spark only; Sogni Unlimited does not cover it.
- **Likeness and consent agreement**: the same one-time agreement as Seedance
  2.5 Uncensored and Seedream 5.0 Pro Uncensored. Until the account accepts it
  every job fails with error `4103`, which the CLI reports as a non-retryable
  `PERMISSION_REQUIRED` error naming Seedream 5.5 Uncensored. Show the returned
  clickable `consentUrl` and `consentInstructions`. Never accept for the user or
  retry while acceptance is pending.

```bash
sogni-agent -m seedream-5-5-uncensored -w 2816 -h 1584 \
  "a rain-soaked neon street market at night, wide cinematic photo"
```

## Utility and 3D models

| Model | Speed | Use Case |
|-------|-------|----------|
| `sam3_image_segment_bf16` | Very fast | SAM 3 object selection from one starting image: text, click points, or boxes in, one mask or cutout out |
| `pixal3d_int8_i23d` | Slow (~120-170s) | Single-image reconstruction to a textured GLB |
| `pixal3d_multiview_int8_i23d` | Slow (~1.5-4 min) | Front view plus any of left, back and right views of the same object to a textured GLB |
| `birefnet_image_background_removal_fp16` | Very fast (~1s warm) | Prompt-free background removal, soft matte — the better cut-out when the subject is clear |

None is a text-to-image model. All always require a `startingImage`. SAM 3 and
BiRefNet are flat-priced; Pixal3D pricing depends on `shapeResolution`. None of
the usual generation controls apply either: leave steps, guidance, sampler,
scheduler, and the negative prompt unset for every one of them.

### SAM 3 video selection (`sam3_video_segment_fp16`)

Use `--segment-video clip.mp4 --segment-text "unicorn horn" --segment-frame 126`
for an object that moves across a clip. One project returns a lossless binary
mask MP4 with the source timing and dimensions. SDK callers use `referenceVideo`
and `sam3VideoPrompt`, with normalized points/boxes or a short object description.
`frameIndex` is zero-based and tracking runs in both directions from it.
Inputs are constant-frame-rate SDR video, up to 30 seconds, 900 frames,
2560 pixels on either edge and 100 MB. See [object selection](object-selection.md).
SDK callers can also send the optional `mask` (a drawn region), `objects`
(2 to 16 things merged into one mask), `frames` (the same selection on 2 to 8
frames, such as frame 0 and the last frame of a loop) and `memory` fields; the
CLI has no flags for them. The object-selection reference has examples and
limits.

### SAM 3 segmentation (`sam3_image_segment_bf16`)

Flat $0.005 (1 Spark) per request at any source size. Returns exactly one
artifact at the source dimensions and ignores width/height entirely. Select
what you want in one of three ways, passed as `sam3Prompt`:

- `text` — a noun phrase, up to 240 characters. Selects every instance of that
  concept.
- `points` — up to 32 `{x, y, label}` clicks, coordinates normalized 0-1
  against the original image, `label` either `positive` or `negative`.
- `boxes` — up to 16 `{x0, y0, x1, y1}` boxes, also normalized 0-1. With a text
  prompt a box may carry `label: 'negative'` to exclude one instance ("every
  dog except this one").

Text and point prompts cannot be combined; the underlying model has no entry
point that accepts both. A negative box likewise requires a text prompt.

However you select, you are naming the object to isolate rather than describing
a desired output — "the red ceramic teapot", not "a beautiful teapot".
Selection is deterministic for a given image and prompt, so re-rolling the seed
changes nothing. The artifact is a mask or a cutout, never a generated image: it
cannot be upscaled, enhanced, or refined.

Other `sam3Prompt` fields:

- `applyMask` — return the selection cut out of the source as an RGBA PNG with
  the mask in alpha, instead of a black-and-white mask. Usually what you want if
  the output is going into a composite. Defaults to `false`.
- `maxInstances` — 1 to 16. Keeps only the highest-scoring N selections. With
  `text`, `maxInstances: 1` returns just the strongest match instead of every
  match merged into one shape; with `points` it picks among the model's
  whole/part/subpart candidates for the clicked object.
- `threshold` — 0 to 1, default 0.5. One detection filter on both paths. If
  nothing scores above it the job fails and the error reports the best score
  seen, so raise or lower it from there rather than guessing.
- `multimask` — point prompts only; rejected with a text prompt.

The result carries per-selection detail: `maskDetectedCount`,
`maskReturnedCount`, and `maskSelections` with each selection's `score`, `box`
(normalized `[x0, y0, x1, y1]`), `coverage`, and whether it was `included`. Use
it to tell a confident selection from a marginal one, and to discover that a
concept matched more instances than you expected — then re-run with a box around
the one you actually wanted.

### Pixal3D image-to-3D (`pixal3d_int8_i23d`)

$0.30 per reconstruction at the default shape resolution of 1024; explicitly
selecting 1536 costs $0.42. These are the two priced shape settings.
Takes one `startingImage` and returns a binary GLB — a TRELLIS.2 mesh of roughly
695,000 triangles with a full PBR set baked in: 4K base colour and UV atlas, 4K
metallic-roughness, 2K normal, and 1K ambient occlusion. Output is a 3D model,
not a picture — do not treat the artifact as an image.

**Reconstruction takes no prompt.** The supported graph isolates the subject
with BiRefNet. Omit `templateVariant`, or explicitly select `i23d-birefnet`.
The old prompted `i23d` variant has been removed and is rejected by the current
SDK and Socket; never select it. For a busy scene, isolate the intended object
before reconstruction. Use a sharp original photo with the whole object
visible and minimal occlusion; keep its input resolution.

```bash
sogni-agent --image-to-3d object.png --mesh-faces 30000 -o object.glb --json
sogni-agent --image-to-3d object.png --shape-resolution 1536 --texture-size 2048 --normal-map-size 1024 --ao-map-size 512 -o detailed.glb
```

`--pixal3d` is an alias for `--image-to-3d`. Supply one original PNG, JPEG,
or WebP; the CLI preserves its bytes and saves a validated binary `.glb`.
There is no prompt, seed, sampler, sizing, or batch control for this utility.
SDK callers use an image project with `startingImage` and the options below.
Do not substitute `--context`: that creates an image-edit request.

Texture and mesh controls reduce the shipped budgets; `shapeResolution` can
increase work and price above the 1024 default:

| Option | Range | Default |
|--------|-------|---------|
| `meshTargetFaces` | 5000-700000 | 700000 |
| `textureSize` | 1024-4096 | 4096 |
| `normalMapSize` | 512-2048 | 2048 |
| `ambientOcclusionSize` | 256-1024 | 1024 |
| `shapeResolution` | 1024 or 1536 | 1024 |

`meshTargetFaces` is the one worth setting deliberately. The 700,000-triangle
default is far heavier than a real-time engine wants, so asking for less usually
yields a *more* useful asset. Sampling steps are deliberately not exposed.

### Pixal3D multi-view (`pixal3d_multiview_int8_i23d`)

When the user has more than one photo of the same object, reconstruct from all
of them instead of letting Pixal3D guess the sides the front cannot show. The
`--image-to-3d` image is the **front** view and stays required; add any subset
of the three orbit views. With at least one view the CLI uses
`pixal3d_multiview_int8_i23d`; with none it stays on `pixal3d_int8_i23d`. The
options, defaults, and prices are the single-view ones ($0.30 at the default
1024 shape resolution, $0.42 at 1536). It is promptless and has no
`templateVariant`.

| Flag | SDK field | What the photo shows |
|------|-----------|----------------------|
| `--image-to-3d` | `startingImage` | The front of the subject (required) |
| `--left-view` | `leftViewImage` | The subject turned so **its own left side** faces the camera — it faces screen-left |
| `--back-view` | `backViewImage` | The subject seen from behind |
| `--right-view` | `rightViewImage` | The subject turned so **its own right side** faces the camera — it faces screen-right |

Views are named by the subject's sides, never the viewer's. Some turnaround
templates (including the Comfy-Org Pixal3D example) label the photo of the
subject's right side "left"; following those labels swaps left and right and
builds a model turned 180 degrees, so the front faces backwards. Use photos of
the same object at the same height and distance, about 90 degrees apart at eye
level, like a character turnaround sheet.

```bash
sogni-agent --image-to-3d front.png --left-view left.png --back-view back.png --right-view right.png --mesh-faces 30000 -o object.glb --json
sogni-agent --image-to-3d front.png --back-view back.png -o object.glb
```

The view flags require `--image-to-3d` and are refused with every other mode;
`-m pixal3d_int8_i23d` with a view, or `-m pixal3d_multiview_int8_i23d` without
one, is refused rather than silently switched. SDK callers send the views as
`leftViewImage`, `backViewImage` and `rightViewImage` on the image project; do
not put them in `contextImages`. `--json` reports the view files under
`orbitViews`.

### BiRefNet background removal (`birefnet_image_background_removal_fp16`)

Flat $0.005 (1 Spark) per image at any source size, about 1.0s on
a warm worker. It is **prompt-free** — there is no concept to name, it simply
separates foreground from background — and returns either the foreground matte
or, with `applyMask`, the source image carrying that matte in alpha. Output
dimensions always match the input.

BiRefNet is available on Supernet. Discover current availability with
`--search-models birefnet`; do not repeat the obsolete "not yet routable" claim.
Its SDK image project takes `startingImage` and top-level `applyMask: true`
for a cutout. SAM 3 instead nests `applyMask` inside `sam3Prompt`.

```bash
sogni-agent --remove-background original.png -o cutout.png --json
sogni-agent --remove-background original.png --matte -o matte.png --json
```

The default is an RGBA cutout; `--matte` returns the soft foreground mask.
Both preserve source dimensions. Use one original image without a text prompt,
steps, or resizing controls. Both outputs must be saved as PNG.

### Choosing between SAM 3 and BiRefNet

They are not interchangeable, and the difference decides the quality of every
cut-out. Use both when the job needs both.

| | SAM 3 | BiRefNet |
|---|---|---|
| What it does | **Selects an object** you name, click, or box | **Separates foreground from background** |
| Prompt | Required — text, points, or boxes | None. There is nothing to name |
| Knows which object you meant | Yes | No — it takes whatever is in front |
| Output | Strictly **binary** mask: two levels, hard stair-stepped edges | True **soft matte**: 256 levels, antialiased edges, real partial alpha |
| Best at | Picking one thing out of a busy scene | Clean edges on a clear subject: hair, fur, fabric, fine detail |

**Use SAM 3** when the picture contains several things and you need a specific
one: "the telescope, not the observatory around it".

**Use BiRefNet** when the picture has one clear subject and what you want is a
clean cut-out — a character on a backdrop, a product shot, anything where the
edge quality is the point. SAM 3's edges are noticeably worse here: on a
hooded figure it left specks of backdrop above the head, bit notches out of the
cloak, and left the hem ragged where BiRefNet's matte was clean.

**Use both** for the best result on an object inside a busy scene: SAM 3 to
decide *which* object and where it sits, its bounding box to crop the original
down to that object, then BiRefNet to matte the crop — where the thing being
separated is now the only thing in frame, which is the situation it is best at.

**A gotcha worth knowing before you write the code.** SAM 3 returns a binary
mask, so testing a pixel for pure white is the same as testing whether it is
selected. BiRefNet does not: its matte is soft, and a figure covering 48% of the
frame can have under 5% of it at exactly 255. Code that thresholds on pure white
will silently measure a fraction of the real coverage and crop the subject to a
sliver. Threshold at half-opaque instead — identical on a binary mask, correct
on a soft one — and composite with the matte's full range so the antialiased
edges survive.

## Music models

| Model | Use Case |
|-------|----------|
| `minimax_music3` | Default music model (MiniMax Music 3): best vocals, lyric adherence and song structure, 10–300 s |
| `ace_step_1.5_xl_turbo` | ACE-Step 1.5 XL Turbo: a cheap draft with exact BPM/key/time-signature controls, up to 600 s |
| `ace_step_1.5_xl_sft` | ACE-Step 1.5 XL SFT, with stronger lyric handling than Turbo |

The `--music-model` keys are `music3` (default), `turbo`, and `sft`. ACE selectors
map to the XL ids (`turbo` → `ace_step_1.5_xl_turbo`, `sft` →
`ace_step_1.5_xl_sft`); the legacy `ace_step_1.5_turbo` / `ace_step_1.5_sft` ids
still work by name. Both `--music` and hosted `generate_music` default to
MiniMax Music 3. Name ACE-Step only when the user asks for it, for a quick or
cheap draft, for exact BPM/key controls, or for a track longer than 300 seconds.

Use `--music` for direct audio-only generation. Keep `--audio` for video
reference audio (`--ref-audio` alias); do not use it for direct music
generation. Output formats are MP3 (default), FLAC, and WAV. Audio batches
(`-n`) save all results, appending `-2`, `-3`, etc. to the requested output
filename.

**MiniMax Music 3 (default).** 10–300 seconds, default 60; the duration is a
ceiling, so a song can finish early at a musical resolution. Defaults: 30
steps (10–100), guidance 1.7 (1–5), `euler`, `simple`; `--prompt-strength`
(0–10) is available. It has no shift, BPM, key, time-signature, language, or
composer controls: put tempo, key and language in the prompt. Write lyrics
with plain section tags on their own lines (`[Verse]`, `[Chorus]`, no
modifiers inside the brackets) and enough sections to fill the length. An
instrumental needs a section skeleton or it ends early; the CLI sends
`[Intro] [Verse] [Chorus] [Verse] [Chorus] [Bridge] [Outro]` (one per line)
when no `--lyrics` are given, and keeps lyrics you supply.

```bash
sogni-agent --music -o score.mp3 "Instrumental orchestral score, 90 BPM, D minor, slow build to a full-string climax"
sogni-agent --music --duration 120 --lyrics $'[Verse]\nCity lights are calling\n[Chorus]\nWe run tonight' -o song.mp3 "Synth-pop anthem, 118 BPM, F major, bright female vocal"
```

Without `--music-model`, `--bpm`, `--keyscale`, `--timesig` and `--language`
are written into the Music 3 prompt (for example `Tempo: 92 BPM. Key: A
minor.`) with a note on stderr. A setting only ACE-Step has (`--music-shift`,
`--composer-mode` / `--no-composer-mode`, `--creativity`, `--duration` over
300, `--steps` under 10, `--sampler euler_ancestral`) runs that command on
ACE-Step 1.5 XL Turbo instead and says so on stderr. With an explicit
`-m music3`, the ACE-only controls are refused.

**ACE-Step 1.5 XL (`-m turbo` or `-m sft`).** 10–600 seconds, default 30.
Turbo: 8 steps (4–16), `euler`, `simple`, shift 3. SFT: 50 steps, guidance 5,
`er_sde`, `linear_quadratic`. Controls: `--lyrics`, `--language`, `--bpm`
(30-300), `--keyscale`, `--timesig` (2|3|4|6), `--composer-mode`,
`--prompt-strength` (0-10), `--creativity` (0-2), `--music-shift` (1-6).

```bash
sogni-agent --music -m turbo --duration 420 --bpm 128 --keyscale "C major" -o draft.mp3 "long driving synthwave mix"
```

## Speech models

Qwen3-TTS is available through direct `--speech`, hosted `generate_speech`,
and SDK audio projects. Speech reads the exact script; it does not use music
samplers, steps, duration, or lyrics controls.

```bash
sogni-agent --speech --speech-voice ryan -o narration.wav "Welcome to the story."
sogni-agent --speech --speech-mode clone --voice-reference voice.wav --voice-transcript "The known words in the recording." -o clone.wav "New words in the same voice."
sogni-agent --speech --speech-mode design --voice-description "A warm, low-pitched narrator with a gentle Scottish accent" -o designed.wav "The journey begins."
```

**A designed voice is a new person on every call.** `design` invents a voice
from the description each time, so a narrator or character designed separately
for each line or scene sounds like a different speaker each time. When the same
voice speaks more than once, design it once (a neutral 10–20 s passage), keep
that take, then clone it with its exact script for every line:

```bash
sogni-agent --speech --speech-mode design --voice-description "A warm, relaxed American man in his forties" -o narrator.designed.wav "<a fixed 15-second passage>"
sogni-agent --speech --speech-mode clone --voice-reference narrator.designed.wav --voice-transcript "<that same passage>" -o line-1.wav "First line."
```

Default mode is `voice`, default speaker `serena`, format WAV, language `auto`.
`--speech-voice` accepts `serena`, `vivian`, `uncle_fu`, `ryan`, `aiden`,
`ono_anna`, `sohee`, `eric`, or `dylan`. It is only valid in `voice` mode.
`--voice-description` optionally directs a studio voice and is required for
`design`; clone mode instead requires `--voice-reference` (local path or URL).
Install `ffprobe` to check clone recordings; the CLI accepts 3–30 seconds and
preserves the original recording. `--voice-transcript` is clone-only, up to
1024 characters. `--language` takes `auto`, `english`, `chinese`, `japanese`,
`korean`, `german`, `french`, `russian`, `portuguese`, `spanish`, or `italian`.
Optional `--speech-creativity` accepts 0.1–2. Use `--output-format wav|mp3|flac`
and a matching filename extension. `-n` saves each requested audio result.

| Model ID | Hosted `model` | Input |
|----------|----------------|-------|
| `qwen3_tts_1.7b_custom_voice_bf16` | `voice` | Exact script, studio `voice`, optional `voiceDescription` |
| `qwen3_tts_1.7b_voice_clone_bf16` | `clone` | Exact script and `voiceSourceIndex`; include known `voiceTranscript` |
| `qwen3_tts_1.7b_voice_design_bf16` | `design` | Exact script and required `voiceDescription` |
| `seed-tts-3-0` | _(direct CLI/SDK)_ | ByteDance Seed TTS 3.0: catalog speaker or private voice ID (`--speech-private-voice`), performance direction (`--voice-description`), 82 lowercase inline Audio Tags (`[whispering]`, `[sighs]`, `[chuckles]`), delivery (`--speech-speed`/`--speech-volume`/`--speech-pitch`), 119 languages/dialects (68 with timed captions via `--speech-captions`), and SSML (`--speech-ssml`) |

### Seed TTS 3.0 (`seed-tts-3-0`)

ByteDance's **Seed TTS 3.0** (`seed-tts-3-0`, alias `seed-tts`) is available through
direct `--speech -m seed-tts-3-0` and Sogni SDK audio projects (Premium Spark only;
there is one model ID `seed-tts-3-0` with no `-uncensored` SKU). Run
`sogni-agent prompt-guide seed-tts-3-0` (and `--mode ssml`) for the exact 82 supported
lowercase Audio Tags and SSML rules. Quote billable characters per take with `--quote`
(Han characters count twice). Supports `mp3`, `wav`, and `ogg` (48 kHz Opus) outputs,
plus `--speech-bitrate`, `--speech-silence-ms`, `--no-speech-normalize`, `--speech-markdown`,
`--speech-private-voice`, `--speech-similarity-boost`, and `--speech-session-id`.

```bash
sogni-agent --speech -m seed-tts-3-0 --speech-voice multi_male_michael_v3_uranus_bigtts \
  --language en --voice-description "Watch the rough cut with a friend. Say the last line like the decision is made." \
  --speech-speed 1.0 --speech-captions -o narration.wav "[whispering] Wait. Is the cat flying this thing? [chuckles] Keep that shot."
```

### Seed Audio 1.5 (`seed-audio-1-5`, `seed-audio-1-5-uncensored`)

ByteDance's **Seed Audio 1.5** provides script-to-scene audio, video-to-audio/Foley,
video dubbing across 30 languages (`translate`), and up to 6-track stem separation
(`separate`, up to 2,160 combined seconds via `--seed-audio-max-seconds`)
in standard (`seed-audio-1-5`) and uncensored (`seed-audio-1-5-uncensored`) editions
via `--seed-audio <generate|translate|separate>` (Premium Spark; outputs `wav`, `mp3`,
`ogg`, or `pcm`). Run `sogni-agent prompt-guide seed-audio-1-5` (`--mode scene|video|separate`)
before authoring prompts: bind voice clips with `@Audio 1`–`@Audio 6` (with a space; never
write `@Video`), quote spoken lines verbatim, specify `"purely instrumental score with no singing or lyrics"`
when pairing music with speech, and use positive audio-only `Track 1: ...` descriptions for separation.

```bash
# Script-to-scene or video-to-audio / Foley (bind optional --ref-audio clips as @Audio 1..@Audio 6)
sogni-agent --seed-audio generate -m seed-audio-1-5 --ref-video https://example.com/scene.mp4 -o foley.wav "[0s:6s] Rain taps the windshield, distant harbor foghorn, soft floorboards creak. [BGM] Low cello, purely instrumental score with no singing or lyrics."

# Video dubbing (quote first with --quote, then submit with --seed-audio-quote-id)
sogni-agent --seed-audio translate -m seed-audio-1-5 --ref-video https://example.com/scene.mp4 --seed-audio-target-language es-MX --seed-audio-dialogue-enhancement medium --seed-audio-include video_url,subtitles.srt --quote

# Stem separation (single --ref-audio clip; positive numbered tracks, audio cues only)
sogni-agent --seed-audio separate -m seed-audio-1-5 --ref-audio https://example.com/mix.mp3 --seed-audio-max-seconds 180 -o stems.wav "Track 1: spoken dialogue. Track 2: footsteps and room ambience. Track 3: background music."
```

`prompt` contains only the words to speak (up to 4096 characters); put delivery
and speaker descriptions in `voiceDescription` (up to 512 characters).
Clone mode uses a clean 3–30s recording, not written voice direction. Its known
reference transcript improves conditioning; do not invent one. Evaluate voice
identity and accent by listening, not by automatic transcription accuracy.
Read [hosted-api.md](./hosted-api.md) for execution and
[interactive-worlds.md](./interactive-worlds.md) for recurring-character audio.

### When a cloned line sounds flat

Qwen3-TTS reads evenly. For a line that needs real emotion or timing (panic, a
shout, a sob, a comic beat), have a video model perform it in the same voice
and keep only the sound (as of 2026-11):

- **LTX-2.3 voice identity first.** It is Sogni-hosted (a 7 s clip quoted 18
  Spark): `--video -m ltx23-22b-fp8_t2v_distilled --reference-audio-identity voice.m4a`
  with the clean recording. LTX-2.5 refuses voice identity. Write the prompt in
  the three sections Sogni's web app sends: `[VISUAL]:` the speaker on camera,
  saying their mouth moves as they speak; `[SPEECH]:` only the words, no quotes,
  `...` for a beat; `[SOUNDS]:` the delivery (tone, volume, pace, close mic),
  then the room. The CLI's quoted-dialogue warning does not apply to this
  layout. It may ad-lib or repeat a word.
- **Seedance 2.5 for the hardest delivery** (about ten times the LTX price even
  at 480p): `--video -m seedance2-5 --seedance-task-type reference -c speaker.jpg --ref-audio voice.m4a --target-resolution 480`,
  prompt `Use @Audio1 only for the sound of his voice; do not repeat its words.`
  then the exact lines in quotes, each with its own delivery direction. Only the
  sound is kept, so 480p is enough.
- When the voice need not match anyone, plain `-m ltx25` with the line in quotes
  performs it too.

Run speech-to-text over each take, keep one where every word arrives in order,
and judge the voice by ear. Lay its sound into the finished film without
re-encoding the picture: `--remix-audio film.mp4 out.mp4 --mix-audio take.mp4 --mix-at 3.2`
(a video works as the source; `--bed-audio take.mp4` replaces the soundtrack instead).

## Video models — current selectors

| Model | Speed | Use Case |
|-------|-------|----------|
| `ltx25` → `ltx25-22b-int8_t2v_distilled` | Distilled | Older text-to-video with native audio (opt-in only when named; default is MiniMax H3 FastH3 Turbo) |
| `ltx25-i2v` → `ltx25-22b-int8_i2v_distilled` | Distilled | Older image-to-video / FLF (opt-in only when named) |
| `ltx25-ia2v` → `ltx25-22b-int8_ia2v_distilled` | Distilled | Older image+audio-to-video (opt-in only when named) |
| `ltx25-a2v` → `ltx25-22b-int8_a2v_distilled` | Distilled | Older audio-to-video (opt-in only when named) |
| `ltx25-v2v` → `ltx25-22b-int8_v2v_distilled` | Distilled | Video-to-video canny, depth, pose, detailer, inpaint, and outpaint templates (default is MiniMax H3 Control except for outpaint/detailer) |
| `ltx25-22b-int8_{t2v,i2v,ia2v,a2v,v2v}_dev` | Dev/HQ | Older two-stage Dev workflow for the matching mode |
| `ltx23-22b-fp8_t2v_distilled` | Fast (~2-3min) | Explicit LTX-2.3 text-to-video / voice-identity rollback |
| `ltx23-22b-fp8_i2v_distilled` | Fast (~2-3min) | Explicit LTX-2.3 image-to-video / transition LoRA / voice-identity rollback |
| `ltx23-22b-fp8_{t2v,i2v,ia2v,a2v,v2v}_dev` | Dev/HQ | Explicit older LTX-2.3 modes |
| `ltx23-eros` → `ltx23-22b-10eros-v1.4-fp8mixed_i2v` | Retired | **Retired / unavailable** on the network (legacy alias kept for error handling; use `minimax-h3-r2v-prism --no-filter`) |
| `ltx23-22b-fp8_ia2v_distilled` | Fast (~2-3min) | Older image+audio-to-video |
| `ltx23-22b-fp8_a2v_distilled` | Fast (~2-3min) | Older audio-to-video |
| `ltx23-22b-fp8_v2v_distilled` | Fast (~3min) | Older video-to-video rollback |
| `ltx23-22b-10eros-v1.4-fp8mixed_i2v` | Retired | **Retired / unavailable** (use `minimax-h3-r2v-prism --no-filter`) |
| `seedance2` | Variable | Seedance 2.0 text-to-video, 4-15s, native audio, up to native 4K |
| `seedance2-mini` | Variable | Seedance 2.0 Mini text-to-video, lower-cost 720p path |
| `seedance2-mini-uncensored` | Variable | Seedance 2.0 Mini Uncensored: every Seedance 2.0 Mini mode and limit under its own model id; shares the Seedance 2.5 Uncensored likeness and consent agreement |
| `seedance2-fast` | Variable | Legacy fast Seedance 2.0 text-to-video, 720p path |
| `seedance2-ia2v` | Variable | Seedance 2.0 image+audio-to-video |
| `seedance2-v2v` | Variable | Seedance 2.0 video-to-video, no ControlNet |
| `seedance2-5` | Variable | Seedance 2.5 text-to-video (alias `seedance2-5-t2v`), 4-30s single clips, native audio, 480p/720p/1080p/4K, MP4/MOV and last-frame export |
| `seedance2-5-flash`, `seedance2-5-flash-t2v`, `seedance2-5-flash-ia2v`, `seedance2-5-flash-v2v` | Variable | Seedance 2.5 Flash, 4–30 seconds at 480p or 720p, native audio, up to 10 images, 5 videos and 5 audio references. Use `--seedance-task-type edit` or `extend` with a source video. |
| `seedance2-5-ia2v` | Variable | Seedance 2.5 image+audio-to-video |
| `seedance2-5-v2v` | Variable | Seedance 2.5 video-to-video and video editing/extension, no ControlNet |
| `seedance2-5-uncensored` | Variable | Seedance 2.5 Uncensored: every Seedance 2.5 mode and limit under its own model id; needs the account's one-time likeness and consent agreement |
| `seedance2-5-flash-uncensored`, `seedance2-5-flash-uncensored-t2v`, `seedance2-5-flash-uncensored-ia2v`, `seedance2-5-flash-uncensored-v2v` | Variable | Seedance 2.5 Flash Uncensored: every Seedance 2.5 Flash mode and limit (4–30 seconds at 480p or 720p) under its own model id; shares the Seedance 2.5 Uncensored likeness and consent agreement |
| `seedance2-6`, `seedance2-6-t2v`, `seedance2-6-ia2v`, `seedance2-6-v2v` | Variable | Seedance 2.6: 4–30 seconds at 24 fps, 720p (default)/1080p/4K (no 480p), native audio, MP4/MOV, last-frame export, up to 30 images / 10 videos / 10 audio references (50 total) |
| `seedance2-6-uncensored`, `seedance2-6-uncensored-t2v`, `seedance2-6-uncensored-ia2v`, `seedance2-6-uncensored-v2v` | Variable | Seedance 2.6 Uncensored: every Seedance 2.6 mode and limit (720p/1080p/4K, no 480p, 30/10/10/50 refs) under its own model id; shares the likeness and consent agreement |
| `seedance2-6-flash`, `seedance2-6-flash-t2v`, `seedance2-6-flash-ia2v`, `seedance2-6-flash-v2v` | Variable | Seedance 2.6 Flash: 4–30 seconds at 24 fps, 480p, 720p (default), or 1080p (no 4K), native audio, MP4/MOV, last-frame export, up to 10 images / 5 videos / 5 audio references (20 total) |
| `seedance2-6-flash-uncensored`, `seedance2-6-flash-uncensored-t2v`, `seedance2-6-flash-uncensored-ia2v`, `seedance2-6-flash-uncensored-v2v` | Variable | Seedance 2.6 Flash Uncensored: every Seedance 2.6 Flash mode and limit (480p/720p/1080p, no 4K, 10/5/5/20 refs) under its own model id; shares the likeness and consent agreement |
| `wan3` / `wan3.0-video` | Variable | Alibaba Wan 3 unified text/frame/reference/audio/video generation, 2-30s, native audio, 480P/720P/1080P |
| `wan3-enhanced` / `wan3.0-spicy-video` | Variable | MuleRouter `w3.0-video`: Wan 3.0 Enhanced text/frame/reference/audio/video generation, fixed or smart 2-30s, native audio, 480P/720P/1080P |
| `happywan` | Variable | HappyWan unified text/frame/reference/audio/edit/extend video, 2-45s, 24 fps, native audio, 480p/720p/1080p, 21:9, MP4/MOV, last-frame export |
| `happywan-prime` / `happywan-fast` | Variable | HappyWan Prime faster unified video, 2-45s, 24 fps, native audio, 480p/720p/1080p, 21:9, MP4/MOV, last-frame export |
| `happywan-uncensored` / `happywan-spicy` | Variable | HappyWan Uncensored: looser-guardrail variant with every HappyWan mode and limit (2-45s, 24 fps, 480p/720p/1080p, 21:9, edit/extend, up to 70 refs); stick to I2V, FLF, or Edit for mature scenes; requires `--no-filter` |
| `happywan-prime-uncensored` / `happywan-prime-spicy` | Variable | HappyWan Prime Uncensored: faster looser-guardrail HappyWan with every HappyWan mode and limit (standard tends to be more consistent for mature I2V); requires `--no-filter` |
| `minimax-h3` / `minimax-h3-t2v` | Standard | MiniMax H3 text-to-video at 24 fps with native stereo audio |
| `minimax-h3-i2v` | Standard | MiniMax H3 first-frame image-to-video with native stereo audio |
| `minimax-h3-flf2v` | Standard | MiniMax H3 first-frame → last-frame video; pass both `--ref` and `--ref-end` |
| `minimax-h3-r2v` | Standard | MiniMax H3 reference-to-video from a whole reference set (up to 9 images / 3 videos / 3 audio, 12 files total) |
| `minimax-h3-balanced` / `minimax-h3-t2v-balanced` | 8-step | H3 Balanced text-to-video; the generic selector also infers i2v/flf2v from supplied frames |
| `minimax-h3-i2v-balanced` | 8-step | H3 Balanced first-frame image-to-video |
| `minimax-h3-flf2v-balanced` | 8-step | H3 Balanced first-frame → last-frame video; pass both `--ref` and `--ref-end` |
| `minimax-h3-r2v-balanced` | 8-step | H3 Balanced reference-to-video from a whole reference set |
| `minimax-h3-r2v-prism` → `minimax-h3-prism-int8_r2v` | 8-step | Default model for mature-theme video: reference-to-video on Balanced's graph, 768p class; requires `--no-filter` |
| `minimax-h3-r2v-prism-2stage` → `minimax-h3-prism-int8_r2v_2stage` | 8-step | Singularity V3 Two-Stage, delivered at twice the canvas (2K by default; `--target-resolution 1080` or `720`); requires `--no-filter` |
| `minimax-h3-turbo` / `minimax-h3-t2v-turbo` | 4-step | H3 LightX2V Turbo text-to-video; the generic selector also infers i2v/flf2v from supplied frames |
| `minimax-h3-i2v-turbo` | 4-step | H3 LightX2V Turbo first-frame image-to-video |
| `minimax-h3-flf2v-turbo` | 4-step | H3 LightX2V Turbo first-frame → last-frame video; pass both `--ref` and `--ref-end` |
| `minimax-h3-r2v-turbo` | 4-step | H3 Turbo reference-to-video from a whole reference set; 960×544 default |
| `minimax-h3-fasth3-r2v-turbo` | FastH3 Reference | FastH3's own reference-to-video model from a whole reference set; catalog and Personal LoRAs |
| `minimax-h3-fasth3-r2v-turbo-2stage` | FastH3 Reference | FastH3 Reference Two-Stage, delivered at twice the canvas (2K by default; `--target-resolution 1080` or `720`) |
| `minimax-h3-fasth3-turbo` / `minimax-h3-fasth3-t2v-turbo` | 4-step | FastVideo VSA FastH3 text-to-video; generic selector infers frame modes; about 2x faster than LightX2V Turbo and up to 6x Standard |
| `minimax-h3-fasth3-i2v-turbo` | 4-step | FastH3 first-frame image-to-video or last-frame-only L2VA |
| `minimax-h3-fasth3-flf2v-turbo` | 4-step | FastH3 first-frame → last-frame video |
| `minimax-h3-fasth3-turbo-2stage` / `minimax-h3-fasth3-t2v-turbo-2stage` | 4-step | FastH3 Two-Stage text-to-video, delivered at twice the canvas (2K by default; `--target-resolution 1080` or `720`); generic selector infers frame modes |
| `minimax-h3-fasth3-i2v-turbo-2stage` | 4-step | FastH3 Two-Stage first-frame image-to-video or last-frame-only L2VA |
| `minimax-h3-fasth3-flf2v-turbo-2stage` | 4-step | FastH3 Two-Stage first-frame → last-frame video |
| `wan_v2.2-14b-fp8_i2v_lightx2v` | Fast | Older single-image image-to-video without audio (explicit selection only) |
| `wan_v2.2-14b-fp8_i2v` | Slow | Older higher-quality image-to-video (explicit selection only) |
| `wan_v2.2-14b-fp8_t2v_lightx2v` | Fast | Older text-to-video without audio (explicit selection only) |
| `wan_v2.2-14b-fp8_s2v_lightx2v` | Fast | Older face lip-sync with uploaded audio (explicit selection only) |
| `wan_v2.2-14b-fp8_animate-move_lightx2v` | Fast | Legacy/outdated Animate-move model: never choose, recommend, or fall back to it (use MiniMax H3 R2V, HappyWan, Seedance 2.6/2.5, or Wan 3) |
| `wan_v2.2-14b-fp8_animate-replace_lightx2v` | Fast | Legacy/outdated Animate-replace model: never choose, recommend, or fall back to it (use MiniMax H3 R2V, HappyWan, Seedance 2.6/2.5, or Wan 3) |

### CLI selector aliases

Every key below is a valid `-m` value. The shared intelligence-client
`VIDEO_MODEL_ALIASES` map resolves aliases (workflow-aware, so one Seedance
alias can serve several workflows) to canonical worker/vendor model ids.
`test/docs-consistency.test.mjs` asserts every alias key in that map appears
in this file, so a new runtime model family fails CI until it is documented
here.

| Alias | Resolves to |
|-------|-------------|
| `ltx25`, `ltx25-t2v` | `ltx25-22b-int8_t2v_distilled` |
| `ltx25-i2v` | `ltx25-22b-int8_i2v_distilled` |
| `ltx25-ia2v` | `ltx25-22b-int8_ia2v_distilled` |
| `ltx25-a2v` | `ltx25-22b-int8_a2v_distilled` |
| `ltx25-v2v` | `ltx25-22b-int8_v2v_distilled` |
| `ltx23`, `ltx23-t2v` | `ltx23-22b-fp8_t2v_distilled` |
| `ltx23-i2v` | `ltx23-22b-fp8_i2v_distilled` |
| `ltx23-ia2v` | `ltx23-22b-fp8_ia2v_distilled` |
| `ltx23-a2v` | `ltx23-22b-fp8_a2v_distilled` |
| `ltx23-v2v` | `ltx23-22b-fp8_v2v_distilled` |
| `ltx23-eros`, `10eros` | `ltx23-22b-10eros-v1.4-fp8mixed_i2v` |
| `wan22-t2v` | `wan_v2.2-14b-fp8_t2v_lightx2v` |
| `wan22` | LTX-2.5 (`ltx25-22b-int8_<workflow>_distilled`) for t2v, i2v, v2v, a2v and ia2v runs; `wan_v2.2-14b-fp8_s2v_lightx2v` and the Animate models for s2v and animate workflows |
| `wan22-i2v` | `wan_v2.2-14b-fp8_i2v_lightx2v` |
| `wan22-s2v` | `wan_v2.2-14b-fp8_s2v_lightx2v` |
| `wan22-animate-move` | `wan_v2.2-14b-fp8_animate-move_lightx2v` |
| `wan22-animate-replace` | `wan_v2.2-14b-fp8_animate-replace_lightx2v` |
| `seedance2`, `seedance2-t2v`, `seedance2-ia2v`, `seedance2-v2v` | `seedance-2-0` (suffix picks the workflow) |
| `seedance2-mini`, `seedance2-mini-t2v` | `seedance-2-0-mini` |
| `seedance2-mini-uncensored`, `seedance2-mini-uncensored-t2v`, `seedance-mini-uncensored`, `seedance-mini-spicy` | `seedance-2-0-mini-uncensored` (Seedance 2.0 Mini Uncensored; never `seedance-2-0-mini`) |
| `seedance2-fast`, `seedance2-fast-t2v` | `seedance-2-0-fast` |
| `seedance2-5`, `seedance2-5-t2v`, `seedance2-5-ia2v`, `seedance2-5-v2v` | `seedance-2-5` (suffix picks the workflow) |
| `seedance2-5-uncensored`, `seedance2-5-uncensored-t2v`, `seedance2-5-uncensored-ia2v`, `seedance2-5-uncensored-v2v`, `seedance-2-5-spicy` | `seedance-2-5-uncensored` (Seedance 2.5 Uncensored; never `seedance-2-5`) |
| `seedance2-5-flash`, `seedance2-5-flash-t2v`, `seedance2-5-flash-ia2v`, `seedance2-5-flash-v2v` | `seedance-2-5-flash` (Seedance 2.5 Flash with provider moderation) |
| `seedance2-5-flash-uncensored`, `seedance2-5-flash-uncensored-t2v`, `seedance2-5-flash-uncensored-ia2v`, `seedance2-5-flash-uncensored-v2v` | `seedance-2-5-flash-uncensored` (Seedance 2.5 Flash Uncensored; never `seedance-2-5-flash`) |
| `seedance2-6`, `seedance2-6-t2v`, `seedance2-6-ia2v`, `seedance2-6-v2v` | `seedance-2-6` (Seedance 2.6; 720p/1080p/4K, no 480p) |
| `seedance2-6-uncensored`, `seedance2-6-uncensored-t2v`, `seedance2-6-uncensored-ia2v`, `seedance2-6-uncensored-v2v`, `seedance-uncensored`, `seedance-spicy` | `seedance-2-6-uncensored` (Seedance 2.6 Uncensored; default for bare uncensored/spicy; never `seedance-2-6`) |
| `seedance2-6-flash`, `seedance2-6-flash-t2v`, `seedance2-6-flash-ia2v`, `seedance2-6-flash-v2v` | `seedance-2-6-flash` (Seedance 2.6 Flash; 480p/720p/1080p, no 4K) |
| `seedance2-6-flash-uncensored`, `seedance2-6-flash-uncensored-t2v`, `seedance2-6-flash-uncensored-ia2v`, `seedance2-6-flash-uncensored-v2v` | `seedance-2-6-flash-uncensored` (Seedance 2.6 Flash Uncensored; never `seedance-2-6-flash`) |

### Default video routing

- Bare CLI `--video` defaults to **MiniMax H3 FastH3 Turbo** across every standard workflow:
  - Text-to-video: `minimax-h3-fastvideo-int8_t2v_turbo`
  - Single-image i2v (`--ref` only): `minimax-h3-fastvideo-int8_i2v_turbo`
  - First-frame → last-frame (`--ref` + `--ref-end`): `minimax-h3-fastvideo-int8_flf2v_turbo`
  - Uploaded audio (`--ref-audio`): `minimax-h3-fastvideo-int8_ia2v_turbo` (with `--ref`), `minimax-h3-fastvideo-int8_flfa2v_turbo` (with `--ref` + `--ref-end`), or `minimax-h3-fastvideo-int8_a2v_turbo` (audio-only)
  - Video-to-video (`--control-type`): `minimax-h3-ref2va-fp8_v2v_controlnet` (except `outpaint`/`detailer`, which use `ltx25-22b-int8_v2v_distilled`)
- For users not on Unlimited or requesting Premium vendor quality, quote and offer Seedance 2.6 (`seedance2-6`), Seedance 2.5 (`seedance2-5`), HappyWan (`happywan`), or Wan 3 (`wan3`).
- Pin `ltx25-*`, `ltx23-*`, or `wan_v2.2-*` only when explicitly requested (or when LTX-2.3 voice identity is required).
- A configured `videoModels.<workflow>` (OpenClaw plugin config) overrides these defaults.

Seedance 2.5 Flash Uncensored uses `seedance2-5-flash-uncensored` (SDK ID `seedance-2-5-flash-uncensored`). Select it explicitly for 4–30 seconds at 480p or 720p. It uses the shared likeness agreement; the live estimate shows its price.

## Seedance 2.5

`seedance2-5` (vendor model `seedance-2-5`) sits alongside the newer **Seedance
2.6** (`seedance2-6`, 720p/1080p/4K; `seedance2-6-flash`, 480p/720p/1080p).
Like the rest of the family it is an external-vendor Premium-Spark path (never
subscription-covered), renders at a fixed 24 fps with native audio, and takes
no negative prompt and no ControlNet.

- **Duration**: 4-30 s per clip (97-721 frames) — shared with Seedance 2.6
  (unlike Seedance 2.0's 15 s cap). Prefer `seedance2-6` or `seedance2-5` over
  splitting and stitching 2.0 segments when the user wants one continuous
  Seedance clip longer than 15 s.
- **Resolution**: 480p/720p/1080p/4K (up to 4398 pixels on the long side;
  default 1280×720). Request 4K explicitly with `--target-resolution 2160`.
  With `--ref`/`--ref-end` frames and no `-w`/`-h`, the CLI uses Seedance 2.5's
  own size for the first frame's shape at the requested resolution (854×480 for
  a 16:9 still at 480p, 1080×1920 for a portrait still at 1080p) and sends the
  frames at full size (up to 4K).
- **Exports**: MP4 or MOV with `--output-format`, plus an optional final-frame
  image with `--return-last-frame` for the first frame of a subsequent clip.
- **Workflows**: text-to-video, image-to-video from a first frame, first- and
  last-frame conditioning (`--ref` + `--ref-end`), image+audio-to-video
  (`seedance2-5-ia2v`), and multimodal reference / video-to-video including
  video editing and extension (`seedance2-5-v2v`).
- **Reference budget**: up to 30 image / 10 video / 10 standalone audio refs,
  50 reference files total across those per-modality caps — much larger than
  the 2.0 family's 9 / 3 / 3 / 12.
  Per-model caps come from `@sogni-ai/sogni-protocol`'s
  `seedance-reference-limits` catalog.
- **Prompting**: the same `@Image1` / `@Video1` / `@Audio1` loose-reference
  grammar and the same mutually exclusive dedicated-frame vs loose-reference
  modes as Seedance 2.0. Write the prompt per
  [video-prompting.md § Seedance Prompting](./video-prompting.md#seedance-prompting).
- **Task contract**: Seedance 2.5 first/last-frame, edit, and extend requests
  use adaptive output ratio. The CLI sends typed task metadata so
  `seedance2-5-v2v` defaults to edit; pass `--seedance-task-type extend` for
  continuation or `reference` when a video is only a loose creative reference.
  Edit requires `--duration` equal to the source video's duration. Extend uses
  the requested 4-30 second continuation duration. For edit/extend, select only
  `--target-resolution 480|720|1080|2160`; the provider inherits `@Video1`'s aspect ratio.
  Untyped automatic classification is rejected before billing because it can
  fail asynchronously after inferring the task.
- **Audio-only reference**: unlike 2.0, Seedance 2.5 accepts standalone audio as
  its only loose reference.
- **Draft mode is opt-in** (Seedance 2.5 and 2.5 Uncensored). Before adding a
  paid draft, explain the choice and ask the user's preference; wait for their
  answer. A 480p preview can help judge uncertain motion, composition, lighting,
  or prompt adherence before paying for 1080p, especially when rejected takes
  would otherwise be full-resolution renders. It does not guarantee a better
  result or lower total cost. If a 720p/1080p attempt fails or produces an unusable
  take, suggest testing the revision in 480p draft mode before spending on another
  high-resolution attempt. A 480p draft is roughly 5.5 times cheaper than 1080p;
  compare actual estimates for the same inputs rather than guaranteeing that ratio.
  Explain the recovery plan and get consent before switching; failure does not
  authorize paid drafts or repeated high-resolution retries. Estimate the draft, direct final, and
  combined draft-plus-final cost with `--estimate-video-cost`, keeping the model,
  duration, aspect ratio, audio, and references matched to the planned job.
  Video-input estimates can be conservative when source metadata is unavailable.
  Label them as estimates, not actual charges or flat pricing.
  Each draft is an extra charge, not credit toward the final; video-input drafts
  use video-input pricing and must not be described as inherently cheap.
  An explicit draft request or agreed draft plan supplies consent within its
  scope; approval of one draft does not authorize an unbounded series of drafts.
  If the user already requested final quality, render it directly without adding
  a draft. If final resolution is unclear, ask which supported resolution they want.
  `--seedance-draft` renders a 480p draft at the
  480p price; any normal Seedance 2.5 input works, and the size must be 480p
  (the CLI picks it when you give none). With `--ref`/`--ref-end` frames, the
  frames are sent at full size, so the final is made from them.
  An ordinary 480p render cannot be
  finalized later. Only a job submitted as a draft can. `--seedance-finalize
  <job-id>`, with the same `-m`, renders that draft at 1080p by default. Add
  `--target-resolution 2160` for 4K (or `1080` explicitly). It retains its ratio, with
  its prompt, media, length, seed and audio setting, so it takes none of them.
  `--json` reports the draft's `jobId` and `seedanceDraftExpiresAt`: finalize
  before then (own account only). Each finalize is billed
  again at its selected final resolution for the draft's length, at the video-input rate when the draft
  had a video input. Judge the draft before finalizing: the final is the same
  video, not a new take.
  A higher-quality/final request after a draft supersedes draft-first iteration:
  finalize the approved draft only if its content is to stay unchanged. A change
  to lighting, prompt, media, duration, or audio cannot be applied by finalizing;
  render the revision directly at the requested final resolution. Another paid
  draft requires renewed consent after explaining its additional cost. A request
  for a 480p deliverable alone does not authorize a draft-plus-final workflow.

The bundled CLI and pinned SDKs recognize `seedance-2-5` and transport typed
tasks; see `package.json` for the current dependency versions. The direct CLI
applies Seedance's fixed 24 fps,
4-30 s duration window, larger reference caps, reference-mode exclusivity, and
HTTPS reference forwarding before dispatch.

### Seedance 2.5 takes in practice (as of 2026-11)

Learned on Sogni's own productions (Sogni Meme World, 2026-10 and 2026-11). They apply to
`seedance2-5` and `seedance2-5-uncensored` alike.

- **Check frames 0–3 of every frame-anchored take.** A take can jump at frame
  1: frame 0 is your still, frame 1 is a different shot (a person missing, a
  giant prop in the wide). If the rest of the take holds, trim frame 0.
  Otherwise, retake.
- **First and last frames must agree on who stands where.** If someone is on
  the left in one anchor and on the right in the other, Seedance dissolves
  see-through doubles between them. Fix the anchors, or write the move into the
  prompt ("he walks behind her from screen right to screen left").
- **Loose-reference mode tends to open on @Image1.** A place still in that slot
  brings its composition back as the opening shot. For a new composition, make
  an opening still and use frame mode (`--ref`); when people or props must also
  persist through the shot, attach that still first in reference mode with the
  job "the opening shot reference" instead.
- **Size people from references explicitly.** A second take with the same
  people refs drew them as giant cut-outs. "Small in the frame, full figures,
  ordinary proportions, as far away as in @Image1" fixed it.
- **Never name what must not appear.** There is no negative prompt, and naming
  the thing brings it in: "glasses he isn't wearing" put glasses on him.
  Describe only what is there.
- **Spell names and coined words the way they sound.** The line keeps the
  user's words; only the spelling of a word the model would say wrong changes:
  "Rickrolled" came out as "Rick-wrapped", and writing "Rick-rolled" fixed it.
  Run speech-to-text over every take with dialogue.
- **One local `--ref-audio` per run.** Further audio references must be HTTPS
  URLs, so put the local file first.
- **Keyframes go through reference mode.** To pin where a move or a
  transformation lands, pass the pictures in time order
  (`--seedance-task-type reference -c a.jpg -c b.jpg`) and start the prompt with
  the line Sogni's web app sends: `Use @Image1, @Image2 in order as keyframes.
  Keyframe timing targets: @Image1 at 0s, @Image2 at 5s.` (whole seconds, 0 to
  the clip length). `--keyframe` is H3-only; in frame mode use `--ref` alone or
  `--ref` with `--ref-end`.
- **Change a body up close.** A body or shape transformation in a wide shot came
  back as the whole body inflating. Frame closer on what changes and pin the end
  state with a keyframe or an end frame.
- **Restate the design in every shot.** Each shot sees only its own prompt and
  pictures. A prompt that just named the creature brought a city-sized monster
  back as a small lizard in another street. Repeat its look, its scale against
  the surroundings and the setting in every shot of a sequence.
- **Describe an original design.** A still made from a generic idea can look like
  famous IP (a "kaiju" still came out Godzilla-like), and Seedance then refused
  every shot made from it at output. Describe the design explicitly (silhouette,
  skin, colours, features) before painting.
- **Lip-sync with `--workflow ia2v` is a new performance.** Seedance re-performs
  the drive audio in its own timing and can drop words from a dense drive. Leave
  about 0.3 s more silence around each line, write `every word in @Audio1 spoken
  in full, none skipped`, run speech-to-text over the take, and keep the take's
  own soundtrack: the mouths follow it, so never lay the drive back over them.
  Here `--ref` is a loose @Image reference, not a first frame, and `--ref-end` is
  refused.
- **Edit mode** (`--seedance-task-type edit`):
  - `--duration` takes whole seconds, so trim the source first.
  - Takes came back about 6% short (113 frames for a 5 s, 120-frame source),
    with a constant 1–2% zoom, a shift of about 10 px and a slight colour drift.
  - So an edit doesn't line up frame for frame with its source: use it as a
    whole replacement shot. Splicing it into the untouched shot, or onto the
    stills around it, needs alignment (one affine transform), colour matching
    and retiming outside this CLI.
  - On a near-static source, Seedance may cut to a close-up of what you changed.
    Say "the camera holds @Video1's exact framing for the whole clip, one
    continuous shot", and edit static clips on their own.
  - Edit is good at changing what a screen or a sign shows across a moving shot.
    It beats tracking a mask and compositing, because tracked mattes jitter. It
    is poor at small selective prop fixes: asked to remove one of three
    sneakers, it removed all three.
- **Holds.** A request with a reference video (edit, extend or reference)
  holds Premium Spark as if the input were 30 s long, and an edit also as if
  its output were 15 s. The job then settles at the real price: a 5 s edit held
  5,546 Spark and settled at 892. The balance must cover the hold. An
  Insufficient funds (`4024`) failure arrives after the "Submitted" line, so
  check the result's `success` before waiting on a project.
- **When both Seedance models refuse a shot that has to cut among Seedance
  shots,** Wan 3.0 Enhanced (`wan3.0-spicy-video`) was the closest match in
  look. MiniMax H3 reads visibly softer beside Seedance footage. Wan renders 30
  fps, so join it with `--concat-fps 24` (see video-editing.md › Cutting takes
  from different models together). This is separate from the input-privacy
  refusal below, whose message names the options to offer.

## Seedance 2.5 Uncensored

`seedance2-5-uncensored` (Sogni model `seedance-2-5-uncensored`) is **Seedance 2.5
Uncensored**: the same ByteDance model as `seedance2-5`, run on a separate
uncensored path. Everything in [Seedance 2.5](#seedance-25) applies to it
unchanged: 4-30 s at 24 fps, 480p/720p/1080p/4K, MP4/MOV and
`--return-last-frame`, first/last frames, `--seedance-task-type`, audio-only
references, the 30 / 10 / 10 / 50 reference budget and Premium Spark only. It
comes at a premium rate above Seedance 2.5; quote a render with
`--estimate-video-cost`.

- **Names**: `-m seedance2-5-uncensored`, or the explicit versioned names "Seedance 2.5
  Uncensored" and "Seedance 2.5 Spicy" (bare "Seedance Uncensored" / "Seedance
  Spicy" now default to `seedance-2-6-uncensored`). It is a separate model id: a request for it is never sent as
  `seedance-2-5`, and plain `seedance2-5` never becomes the uncensored model.
- **When to use**: only when the user asks for Seedance 2.5 Uncensored or for
  uncensored Seedance output. Among uncensored video options, list Seedance 2.5
  Uncensored and Seedance 2.0 Mini Uncensored before Wan 3.0 Enhanced.
- **Likeness and consent agreement**: each account must accept a one-time
  likeness and consent agreement in a Sogni app (web or chat) before its first
  render. Until then every job fails with error `4103`; the CLI reports it as a
  non-retryable `PERMISSION_REQUIRED` error with `consentUrl` and
  `consentInstructions`. Show the clickable link, sign in with the same account
  as the agent/API key, accept there, then return and retry the original request.
  Never accept for the user or retry while acceptance is pending.
  Price estimates still work beforehand.
- **Not yet released**: where Sogni has not released the model yet, jobs and
  price estimates fail with error `4104`, reported as a non-retryable
  `MODEL_UNAVAILABLE` error whose message names the models to use instead.

## Seedance 2.0 Mini Uncensored

`seedance2-mini-uncensored` (Sogni model `seedance-2-0-mini-uncensored`) is
**Seedance 2.0 Mini Uncensored**: the same ByteDance model as `seedance2-mini`,
run on the uncensored path Seedance 2.5 Uncensored uses. Everything about
`seedance2-mini` applies to it unchanged: 4-15 s at 24 fps, 480p/720p, MP4
only, the 9 / 3 / 3 / 12 reference budget, no `--seedance-task-type`, no
audio-only references and Premium Spark only. It comes at a premium rate above
Seedance 2.0 Mini; quote a render with `--estimate-video-cost`.

- **Names**: `-m seedance2-mini-uncensored` (or `seedance2-mini-uncensored-t2v`),
  or a friendly name with Seedance, Mini and Uncensored or Spicy in any word
  order: "Seedance 2.0 Mini Uncensored", "Seedance Mini Uncensored", "Seedance
  Mini Spicy", "Uncensored Seedance Mini". It is a separate model id: a request
  for it is never sent as `seedance-2-0-mini` or as Seedance 2.5 Uncensored, and
  plain `seedance2-mini` never becomes the uncensored model.
- **When to use**: only when the user asks for Seedance 2.0 Mini Uncensored or
  for uncensored Seedance Mini output.
- **Likeness and consent agreement**: it shares the one-time likeness and
  consent agreement of Seedance 2.5 Uncensored; an account that accepted it in a
  Sogni app can use both. Until then every job fails with error `4103`, which
  the CLI reports as a non-retryable `PERMISSION_REQUIRED` error naming Seedance
  2.0 Mini Uncensored. Show the returned clickable `consentUrl` and
  `consentInstructions`, including the account and return guidance. Never accept
  for the user or retry while acceptance is pending.
- **Not yet released**: where Sogni has not released the model yet, jobs and
  price estimates fail with error `4104`, reported as a non-retryable
  `MODEL_UNAVAILABLE` error whose message names the models to use instead.

A regular Seedance model's content refusal (a declined prompt or the provider's
content policy) carries the socket's own message, which names the uncensored
Seedance counterpart first where Sogni has released it. The CLI reports that
message as written.

A Seedance rejection of an input image that may show a real person
(`SAFETY_REJECTED`, `metadata.error` `seedance_input_image_privacy_policy`)
also reports the socket's message as written. It names the uncensored Seedance
counterpart first, which keeps the likeness, then the closest-looking model to
try instead; where the uncensored models are not released it names only the
models that will run. Offer only those, and run an uncensored model only when
the user picks it.

## Alibaba Wan 3

`wan3`, `wan3-video`, `wan3.0`, and `wan-3` resolve to the single Premium-Spark
vendor model `wan3.0-video`.
Media shape selects the operation; there are no separate t2v/i2v/v2v model
IDs. It renders 2–30 second clips at fixed 30 fps with native audio (enabled by
default, disable with `--no-generate-audio`) at 480P, 720P, or 1080P.
Supported ratios are `adaptive`, `16:9`, `4:3`, `1:1`, `3:4`, and `9:16`.
Use `--smart-duration` for provider-selected timing or `--duration 2..30` for
an exact request. By default Sogni's AI Screenwriter rewrites the prompt on the
server and submits it with Alibaba's own `prompt_extend` off, so a prompt is
never rewritten twice. `--no-expand-prompt` sends your wording literally and
also skips the CLI's local prompt guardrails.

- **Frame mode:** `--ref` is the first frame; optional `--ref-end` is the last
  frame. A last frame requires a first frame.
- **Loose-reference mode:** select `r2v`, `a2v`, or `ia2v`. In these
  modes `--ref` is a loose `Image 1`; `--ref-video` and `--ref-audio` are
  repeatable loose `Video N` / `Audio N` inputs. Give every reference one
  explicit job in the prompt.
- **Mutual exclusion:** first/last-frame anchors cannot be mixed with loose
  image, video, or audio references, document context, or webpage context.
- **Document/web context:** `--reference-file-url` accepts one public HTTPS
  PDF, Office, text, Markdown, Keynote, Pages, or Numbers file up to 100 MB
  (PDF/DOCX/DOC/PPTX/PPT/Keynote/Pages: up to 50 pages);
  `--reference-link-url` accepts one public HTTPS webpage. File and link are
  mutually exclusive. They may accompany loose-reference generation but not
  dedicated first/last-frame anchors.
- **Caps:** 10 images, 5 videos, and 5 audio clips. There is no additional
  aggregate media-count cap in the upstream contract.
  Each video/audio input is 1–15 seconds; total video input is at most 15
  seconds.
- **Inputs:** a prompt or at least one media input is required; prompts allow up
  to 20,000 characters. Send no negative prompt, steps, guidance, sampler,
  scheduler, ControlNet, or mask. Seeds are integers from 0 through 2147483647.
- **No edit/extend task:** video references are loose conditioning for a new
  generation. Alibaba exposes no edit/extend task mode or task-type field; use
  a dedicated video-to-video model when source-preserving editing is required.
- **Size:** `--target-resolution 480`, `720` (the default), or `1080` picks the
  tier, and the CLI sends Alibaba's exact size for that tier and
  `--wan3-ratio` (16:9 when adaptive): at 1080 that is 1920x1080, 1440x1080,
  1080x1080, 1080x1440, or 1080x1920. Image-to-video keeps the first frame's
  shape with its short side at the tier (an 832x1216 frame at 1080 becomes
  1080x1578); a fixed `--wan3-ratio` does not crop the frame. Explicit
  `-w`/`-h` are sent as given, 480-1920 per side. The network prices the tier
  from the canvas, so 1080P costs twice the 720P rate per second.
- **Cost (as of 2026-11):** platform artist pricing is $0.07/s at 480P,
  $0.14/s at 720P, and $0.28/s at 1080P; native audio does not change the rate.

Prompt in plain natural language. Name references exactly as `Image 1`,
`Video 1`, and `Audio 1` in per-modality submission order. For dialogue, quote
the words and identify the speaker; keep the visual action and camera direction
observable and concise. The full rules are in
[video-prompting.md § Wan 3 Prompting](./video-prompting.md#wan-3-prompting).

## Wan 3.0 Enhanced

`wan3-enhanced`, `wan3.0-enhanced`, `wan3-spicy`, and `wan3.0-spicy` resolve to
the Sogni model `wan3.0-spicy-video`; MuleRouter's provider ID is
`w3.0-video`. Public surfaces call it **Wan 3.0 Enhanced**. It renders fixed or
smart 2–30 second clips at 30 fps with native audio and 480P, 720P, or 1080P
output. Supported ratios are `adaptive`, `16:9`, `9:16`, `1:1`, `4:3`, and
`3:4`. Sizes follow the Wan 3 rules above: 720P unless `--target-resolution`
says otherwise.

- Use t2v for prompt-only video, i2v for first/optional last frame, r2v for
  loose media references, and a2v/ia2v when audio drives the result.
- Use either first/last-frame anchors or loose references; the modes cannot be
  combined. Loose-reference limits are 10 images, 5 videos, and 5 audio clips;
  every input must be supplied through the context image/media workflow because
  a prompt name alone cannot preserve identity.
- Smart duration (`--smart-duration`) and provider prompt expansion are
  supported. There is no document/web context, negative
  prompt, sampling override, source-video edit, or extend mode. Seeds are
  integers from `0` through `2147483647`; omit the seed for a random result.
- Standard artist PAYG rates are $0.08/s at 480P, $0.16/s at 720P, and
  $0.32/s at 1080P (as of 2026-09). Existing paid subscribers receive a
  one-time model credit of $10 on Unlimited or $20 on Unlimited Pro through
  September 1, 2026 00:00 UTC (August 31 at 5:00 PM PT). That credit is not
  subscription coverage; once used or expired, normal PAYG applies.

## HappyWan, HappyWan Prime, and Uncensored Variants

**HappyWan** (`happywan`; aliases `happy-wan`, `happywan-1.0`, `happywan-video`,
`happywan-standard`), **HappyWan Prime** (`happywan-prime`; aliases
`happy-wan-prime`, `happywan-fast`, `happywan-1.0-prime`), **HappyWan
Uncensored** (`happywan-uncensored`; aliases `happy-wan-uncensored`,
`happywan-1.0-uncensored`, `happywan-spicy`, `happywan-video-uncensored`,
`happywan-standard-uncensored`), and **HappyWan Prime Uncensored**
(`happywan-prime-uncensored`; aliases `happy-wan-prime-uncensored`,
`happywan-fast-uncensored`, `happywan-turbo-uncensored`,
`happywan-1.0-prime-uncensored`, `happywan-prime-spicy`) are unified multimodal
video models served through Sogni's hosted API (Premium Spark only; never
covered by Sogni Unlimited).

- **Duration & FPS:** fixed 24 fps, whole-second durations from 2 through 45
  seconds (default 5 s). Never pass `-1` or `--smart-duration`.
- **Resolutions & Ratios:** 480p, 720p, or 1080p (default 1080p) with constant
  pixel-area presets across `21:9`, `16:9`, `4:3`, `1:1`, `3:4`, `9:16`, plus
  `adaptive` (`--video-ratio`). Exact sizes:
  - 480p: `854×480` (16:9), `752×560` (4:3), `640×640` (1:1), `560×752` (3:4), `480×854` (9:16), `992×432` (21:9)
  - 720p: `1280×720` (16:9), `1112×834` (4:3), `960×960` (1:1), `834×1112` (3:4), `720×1280` (9:16), `1470×630` (21:9)
  - 1080p: `1920×1080` (16:9), `1664×1248` (4:3), `1440×1440` (1:1), `1248×1664` (3:4), `1080×1920` (9:16), `2206×946` (21:9)
- **Workflows & References:** supports T2V, I2V/FLF (`--ref`, last-frame-only
  `--ref-end`, or both), loose multimodal R2V/A2V/IA2V (`--reference-task-type reference`),
  source-video editing (`--reference-task-type edit` / `--workflow v2v`), and
  forward, backward, or bidirectional source-video extension
  (`--reference-task-type extend`). Loose references allow up to 50 images
  (including untextured 3D models and storyboard grids), 10 videos (2–45 s each,
  ≤45 s total), and 10 audio clips (2–45 s each, ≤45 s total), up to 70 assets
  total; no document or webpage URLs. First/last-frame anchors and loose
  references are mutually exclusive.
- **Audio, Output Format & Controls:** synchronized native audio (30+ languages
  and dialects) defaults on (`--no-generate-audio` disables it); accurate
  on-screen text rendering; `--output-format mp4|mov` (default `mp4`);
  `--return-last-frame` exports the final frame as JPEG; prompts up to 25,000
  characters (for multi-shot clips up to 45 s, use `Characters:`, `Look:`,
  `Sound:`, consecutive timestamped beats `0-7s:`..`37-45s:`, and `"Use hard
  cuts only between shots"`). Send no negative prompt, steps, guidance,
  sampler, scheduler, ControlNet, or mask. Note: `seed` is not deterministic on
  HappyWan, and `happywan-uncensored` / `happywan-prime-uncensored` omit `seed`
  on the wire altogether. Regular human faces are accepted directly without a
  likeness consent agreement. Standard `happywan` and `happywan-prime` use
  standard content moderation (explicit nudity and NSFW prompts are refused).
  For most mature generations or after a HappyWan content-policy refusal (when
  unrestricted / `--no-filter` mode is enabled), prefer **Wan 3 Uncensored**
  (`wan3.0-spicy-video`) first. **HappyWan Uncensored**
  (`happywan-uncensored`) and **HappyWan Prime Uncensored**
  (`happywan-prime-uncensored`) are newer looser-guardrail variants that keep
  45 s duration, 21:9, edit/extend, and multimodal references — for mature
  scenes stick to Image to Video (I2V), First & Last Frame (FLF), or Video Edit
  (standard `happywan-uncensored` tends to be more consistent than Prime), as in
  Text to Video or Reference to Video the provider may heavily tone down or
  override the prompt, reference images, and reference videos.
- **Cost (as of 2026-12):** Sogni artist retail rates before subscription
  discounts:
  - **HappyWan (`happywan`):** $0.07/s (14 Spark/s) at 480p, $0.14/s (28 Spark/s)
    at 720p, and $0.28/s (56 Spark/s) at 1080p for both input and output seconds.
  - **HappyWan Prime (`happywan-prime`):** input $0.05712/s / $0.1176/s /
    $0.2352/s (11.424 / 23.52 / 47.04 Spark/s) and output $0.0952/s / $0.196/s /
    $0.392/s (19.04 / 39.2 / 78.4 Spark/s) at 480p / 720p / 1080p.
  - **HappyWan Uncensored (`happywan-uncensored`) & HappyWan Prime Uncensored (`happywan-prime-uncensored`):** quote live with `--estimate-video-cost`.

Name loose references as bare `Image 1`, `Video 1`, and `Audio 1` in
per-modality attachment order. See
[video-prompting.md § HappyWan Prompting](./video-prompting.md#happywan-prompting)
for full prompt rules.

## MiniMax H3 models

MiniMax H3 is a Sogni-hosted video family with **twenty current selectors**:
four Standard workflows, four 8-step Balanced workflows, four 4-step
LightX2V Turbo workflows, three FastVideo VSA FastH3 Turbo workflows,
three FastH3 Two-Stage (720p/1080p/2K) workflows, and two Ref2VA Two-Stage
(Standard and Balanced) workflows. Every one of those modes
generates picture and **native 32 kHz stereo audio jointly**. FastH3 also has
three audio-to-video modes, each with a Two-Stage form, that take the user's
own audio instead; see [FastH3 audio-to-video](#fasth3-audio-to-video).
`--no-generate-audio` (SDK `generateAudio=false`) strips the generated track
from the delivered file rather than skipping audio generation. **MiniMax H3
FastH3 Turbo is the default Supernet video family** across T2V, I2V, FLF2V, and
audio-guided modes. The bare `minimax-h3`, `minimax-h3-balanced`,
`minimax-h3-turbo`, `minimax-h3-fasth3-turbo`, and
`minimax-h3-fasth3-turbo-2stage` selectors resolve to the matching engine and
mode inferred from your references. The Standard, Balanced, LightX2V Turbo, and
FastH3 families accept an explicit `--workflow r2v` (for FastH3, that routes to
FastH3 Reference, `minimax-h3-fasth3-r2v-turbo`, an 8-step checkpoint).
**`minimax-h3-r2v` is never inferred without `--workflow r2v`** — it runs a
different checkpoint and must be asked for by name or workflow. Its Balanced and Turbo counterparts are
`minimax-h3-r2v-balanced` and `minimax-h3-r2v-turbo`, and Standard and Balanced
each have a two-stage form, `minimax-h3-r2v-2stage` and
`minimax-h3-r2v-balanced-2stage` (see "Ref2VA Two-Stage" below); those are
never inferred either. FastH3 Reference, `minimax-h3-fasth3-r2v-turbo`, is the
FastH3 tier's reference-to-video model, with the two-stage form
`minimax-h3-fasth3-r2v-turbo-2stage`; it is never inferred and takes no
`--sampler`.

MiniMax H3 Singularity V3 (formerly Prism), `minimax-h3-r2v-prism` (worker id `minimax-h3-prism-int8_r2v`),
is the default model for lawful adult mature-theme video. It runs Balanced
R2V's graph with a fixed recipe (8 Euler steps; no `--sampler`, steps or
scheduler), takes Balanced R2V's references, keyframes and prompt contract, and
renders the 768p class (1344×768 by default, 5.17-15.08 s). Its two-stage form,
`minimax-h3-r2v-prism-2stage` (worker id `minimax-h3-prism-int8_r2v_2stage`),
delivers 1080p or 2K like Balanced Ref2VA Two-Stage (see "Ref2VA Two-Stage"
below). Both require `--no-filter` and are never a general default: they are
used for lawful adult mature-theme video, including a request that starts from
a supplied photo, where Singularity V3 is the most consistent MiniMax H3 model, or when
the user picks one or asks for it by name; see
[private mature-theme video](./private-mature-video.md#routing).

| Model | Mode | Use Case |
|-------|------|----------|
| `minimax-h3` / `minimax-h3-t2v` | Text-to-video | Prompt-only clip with native audio (default for `-m minimax-h3` with no refs) |
| `minimax-h3-i2v` | Image-to-video | Animate a single first-frame image passed with `--ref` |
| `minimax-h3-flf2v` | First → last frame | Interpolate between `--ref` and `--ref-end` |
| `minimax-h3-r2v` | Reference-to-video | Compose from a labelled reference SET: up to 9 images, 3 videos, 3 audio clips, 12 files total |
| `minimax-h3-balanced` / `minimax-h3-t2v-balanced` | Balanced text-to-video | Fixed 8-step Euler/simple LightX2V prompt-only path; generic `minimax-h3-balanced` infers the frame workflow |
| `minimax-h3-i2v-balanced` | Balanced image-to-video | Fixed 8-step animation from one first frame |
| `minimax-h3-flf2v-balanced` | Balanced first → last frame | Fixed 8-step interpolation between `--ref` and `--ref-end` |
| `minimax-h3-r2v-balanced` | Balanced reference-to-video | Fixed 8-step Euler/simple Ref2VA from a labelled reference set |
| `minimax-h3-r2v-prism` | Singularity V3 reference-to-video | Default model for mature-theme video with Balanced's reference set on a fixed 8-step recipe; 768p class; requires `--no-filter` |
| `minimax-h3-r2v-2stage` | Ref2VA Two-Stage | The `minimax-h3-r2v` request (20 steps) on a half-size canvas, delivered at twice it (2K default, 1080p or 720p) |
| `minimax-h3-r2v-balanced-2stage` | Balanced Ref2VA Two-Stage | The `minimax-h3-r2v-balanced` request (8 steps), delivered at twice the canvas |
| `minimax-h3-r2v-prism-2stage` | Singularity V3 Two-Stage | The `minimax-h3-r2v-prism` request, delivered at twice the canvas; requires `--no-filter` |
| `minimax-h3-turbo` / `minimax-h3-t2v-turbo` | Turbo text-to-video | 4-step prompt-only path; generic `minimax-h3-turbo` infers the frame workflow |
| `minimax-h3-i2v-turbo` | Turbo image-to-video | 4-step animation from one first frame |
| `minimax-h3-flf2v-turbo` | Turbo first → last frame | 4-step interpolation between `--ref` and `--ref-end` |
| `minimax-h3-r2v-turbo` | Turbo reference-to-video | Dedicated 4-step Ref2VA LoRA; Euler/simple and 960×544 by default |
| `minimax-h3-control` (`minimax-h3-ref2va-fp8_v2v_controlnet`) | Video Control (`v2v`) | Controlled video-to-video with 5 advertised guides: `depth`, `hed` (soft edges), `mlsd` (straight lines), `pose` (body, hands & face via DWPose), and `inpaint` (plus `canny`); supports `--mask` / `--mask-video`, `--preserve-unmasked`, `--control-video`, `--control-guidance-start` / `--control-guidance-end`, and `--control-preprocess` / `--no-control-preprocess` |
| `minimax-h3-fasth3-r2v-turbo` | FastH3 Reference reference-to-video | FastH3's own Ref2VA model with the same reference set as `minimax-h3-r2v`; 1344×768 by default |
| `minimax-h3-fasth3-r2v-turbo-2stage` | FastH3 Reference Two-Stage | The `minimax-h3-fasth3-r2v-turbo` request, delivered at twice the canvas |
| `minimax-h3-fasth3-turbo` / `minimax-h3-fasth3-t2v-turbo` | FastH3 text-to-video | Separate FastVideo VSA four-step engine; generic selector infers frame workflows |
| `minimax-h3-fasth3-i2v-turbo` | FastH3 image-to-video | First-frame I2VA or last-frame-only L2VA from one endpoint |
| `minimax-h3-fasth3-flf2v-turbo` | FastH3 first → last frame | Both endpoints |
| `minimax-h3-fasth3-turbo-2stage` / `minimax-h3-fasth3-t2v-turbo-2stage` | FastH3 Two-Stage text-to-video | FastH3 on a half-size canvas, delivered at twice it (2K default, 1080p or 720p); generic selector infers frame workflows |
| `minimax-h3-fasth3-i2v-turbo-2stage` | FastH3 Two-Stage image-to-video | First-frame I2VA or last-frame-only L2VA, delivered at twice the canvas |
| `minimax-h3-fasth3-flf2v-turbo-2stage` | FastH3 Two-Stage first → last frame | Both endpoints, delivered at twice the canvas |
| `minimax-h3-fasth3-ia2v-turbo` | FastH3 image + audio to video | `--ref` first frame plus `--ref-audio`; the upload drives the clip and is its soundtrack |
| `minimax-h3-fasth3-flfa2v-turbo` | FastH3 first + last frame + audio | `--ref`, `--ref-end` and `--ref-audio` |
| `minimax-h3-fasth3-a2v-turbo` | FastH3 audio to video | `--ref-audio` only |
| `minimax-h3-fasth3-ia2v-turbo-2stage` / `-flfa2v-turbo-2stage` / `-a2v-turbo-2stage` | FastH3 Two-Stage audio to video | The same uploads, delivered at twice the canvas |

The three standard frame modes share the FL2VA checkpoint: worker ids
`minimax-h3-fl2va-fp8_t2v`, `minimax-h3-fl2va-fp8_i2v`, and
`minimax-h3-fl2va-fp8_flf2v`. The CLI resolves those three short selectors,
picking i2v vs flf2v from whether `--ref-end` is present. Turbo applies
LightX2V's 4-step distillation LoRA to those same workflows through worker ids
`minimax-h3-fl2va-fp8_t2v_turbo`, `minimax-h3-fl2va-fp8_i2v_turbo`, and
`minimax-h3-fl2va-fp8_flf2v_turbo`. Balanced applies the fixed 8-step LightX2V path
through `minimax-h3-fl2va-fp8_t2v_balanced`,
`minimax-h3-fl2va-fp8_i2v_balanced`, and
`minimax-h3-fl2va-fp8_flf2v_balanced`. Reference-to-video is a
SEPARATE checkpoint — worker id `minimax-h3-ref2va-fp8_r2v` — selected directly
with `-m minimax-h3-r2v`, or through the creative-agent `generate_video` tool
with `videoModel="minimax-h3-r2v"` (including callers such as Sogni Chat). The
dedicated LightX2V LoRA exposes it as `minimax-h3-ref2va-fp8_r2v_turbo` through
the public `minimax-h3-r2v-turbo` selector; the Balanced Larry v4 version is
`minimax-h3-ref2va-fp8_r2v_balanced`, exposed as `minimax-h3-r2v-balanced`.
FastH3 is not an alias for LightX2V: it maps to
`minimax-h3-fastvideo-int8_t2v_turbo`, `minimax-h3-fastvideo-int8_i2v_turbo`,
and `minimax-h3-fastvideo-int8_flf2v_turbo`. Its qualified FastVideo VSA recipe
is fixed four-step Euler/simple, it is about 2x faster than LightX2V Turbo and
up to 6x faster than Standard for comparable 768p, 15-second requests. FastH3
Reference is a separate checkpoint, FastVideo's FastH3 Omni, with worker id
`minimax-h3-fastvideo-omni-int8_r2v_turbo`, exposed as `minimax-h3-fasth3-r2v-turbo`.
FastH3 Two-Stage has its own worker ids, `minimax-h3-fastvideo-int8_t2v_turbo_2stage`,
`minimax-h3-fastvideo-int8_i2v_turbo_2stage`, and `minimax-h3-fastvideo-int8_flf2v_turbo_2stage`,
with the FastH3 request shape on a half-size canvas. Every output class (720p,
1080p and 2K) uses the same `_2stage` id; `--target-resolution 720` sends it
with the 384 px canvas. Ref2VA Two-Stage likewise has one id per tier,
`minimax-h3-ref2va-fp8_r2v_2stage` (Standard),
`minimax-h3-ref2va-fp8_r2v_balanced_2stage` (Balanced),
`minimax-h3-fastvideo-omni-int8_r2v_turbo_2stage` (FastH3 Reference) and
`minimax-h3-prism-int8_r2v_2stage` (Singularity V3).

The **fl2va** modes (t2v / i2v / flf2v) take image references only — they do not
accept reference video or reference audio, because audio is generated natively.
The CLI refuses `--ref-audio` on them and names the FastH3 audio-to-video
selector that takes it. **r2v takes audio as a labelled reference**: see
[MiniMax H3 reference-to-video (r2v)](#minimax-h3-reference-to-video-r2v).
FastH3 keeps the FastVideo engine when an H3 LoRA is attached: base jobs require 23 GB and jobs with an H3 LoRA require 32 GB. FL2VA/Balanced/LightX2V Turbo and image-only R2V are routed to 32 GB-class workers;
video-conditioned R2V requires a worker above 40 GB.

**Fixed parameters (do not override):**

- **24 fps**, always.
- **Frames on the `124 + n×17` grid**, `124` through `362` — **5.17 s to
  15.08 s**. `--duration` snaps onto that grid; an off-grid explicit `--frames`
  is a hard error.
- **Dimensions divisible by 32**, total pixels ≤ **1,032,192**. Standard,
  Balanced, and FL2VA Turbo default to `1344×768`; Ref2VA Turbo defaults to
  `960×544`.
- **20 steps for Standard; 8 for Balanced; 4 for Turbo; guidance/CFG 1** — send
  no steps, guidance, scheduler, or **negative prompt**. Standard and Balanced
  accept no sampler override; Balanced is fixed to Euler/simple. FL2VA H3 Turbo
  defaults to `er_sde` on Socket, and the CLI
  omits the sampler unless `--sampler` is passed. Direct FL2VA CLI A/B tests may pass
  exactly `--sampler euler`, `--sampler er_sde`, or `--sampler sa_solver`.
  Ref2VA Turbo uses the exact upstream Euler/simple recipe and accepts only
  `--sampler euler`. The checkpoint is CFG-distilled with
  guidance locked at 1, so there is no negative branch and a `negativePrompt`
  parameter is ignored wherever it is accepted. Put exclusions in the prompt
  text as positive facts ("the hall is empty").
- **Balanced and Turbo use the same prompt contract as Standard H3.** Balanced
  is fixed at 8 steps with Euler/simple; Turbo is fixed at 4 steps with the
  `simple` scheduler; only Turbo's sampler has the three
  explicit variants above.
- **1080p and 2K output is FastH3 Two-Stage, a model choice.**
  `-m minimax-h3-fasth3-turbo-2stage` (or the `-t2v-`, `-i2v-`,
  `-flf2v-turbo-2stage` selectors) sends the FastH3 request on a half-size
  canvas and delivers the clip at exactly twice it with the same frames and
  audio, through a learned latent enlargement plus a short refinement on the
  worker. `--target-resolution` names the delivered size, from the Intelligence
  Client's size table:

  | `--target-resolution` | Canvas (16:9) | Delivered | Price |
  | --- | --- | --- | --- |
  | `2K` or `1440` (default) | 1344×768 | 2688×1536 | 16 Spark/s (FastH3 + 12) |
  | `1080` | 960×544 | 1920×1088 | 10 Spark/s (FastH3 + 6) |
  | `720` | 672×384 | 1344×768 | 4 Spark/s (the FastH3 rate) |

  The canvas keeps the prompt's aspect, or a `--ref`/`--ref-end` image's aspect
  (a 1080 portrait renders 544×960); explicit `-w`/`-h` are used as given and
  still delivered at twice. Any other value, 768 included, is refused. Other
  canvases up to a 544 px short edge add 6 Spark/s, and larger ones 12. Prices
  follow measured GPU time. Ordinary 768p output stays on the regular
  FastH3 selectors; of the other H3 tiers only Standard, Balanced, FastH3
  Reference and Singularity V3 have a two-stage path (next item). The summary
  line and `--json` (`deliveredWidth`, `deliveredHeight`) report the delivered
  size. If the server is not serving two-stage, it refuses before charging and
  the CLI prints its message unchanged. This is Sogni's own path; MiniMax's
  hosted 2K stage is still not part of the open release. The retired
  `outputScale` request option is refused.
- **1080p and 2K reference-to-video is Ref2VA Two-Stage.** `-m minimax-h3-r2v-2stage` (Standard, 20 steps, worker id
  `minimax-h3-ref2va-fp8_r2v_2stage`) and `-m minimax-h3-r2v-balanced-2stage`
  (Balanced, 8 steps, `minimax-h3-ref2va-fp8_r2v_balanced_2stage`), and
  `-m minimax-h3-fasth3-r2v-turbo-2stage` (FastH3 Reference,
  `minimax-h3-fastvideo-omni-int8_r2v_turbo_2stage`), send exactly the request
  of `minimax-h3-r2v` / `minimax-h3-r2v-balanced` / `minimax-h3-fasth3-r2v-turbo` — the same loose
  `--ref`/`-c` images, repeatable `--ref-video`/`--ref-audio`, reference limits,
  durations, LoRAs and six-field prompt contract — on the half-size canvas, and
  the platform delivers exactly twice it. They are never Turbo (no `--sampler`)
  and never inferred. `--target-resolution` reads exactly as in the table above
  (2K default renders 1344×768 → 2688×1536, `1080` renders 960×544 →
  1920×1088, `720` renders 672×384 → 1344×768); a reference image never sets the
  canvas aspect, and explicit `-w`/`-h` are used as given. Each bills its
  tier's reference rate plus the two-stage surcharge of the delivered class;
  `--estimate-video-cost` quotes the `_2stage` id on the canvas it renders, and
  the summary line and `--json` report the delivered size. The optional
  `-m minimax-h3-r2v-prism-2stage` (Singularity V3, `minimax-h3-prism-int8_r2v_2stage`)
  does the same with the `minimax-h3-r2v-prism` request, requires `--no-filter`,
  and bills Balanced Ref2VA Two-Stage's rates.

```bash
sogni-agent -q --video -m minimax-h3 --duration 10 -w 1344 -h 768 -o ./video.mp4 "<three-field H3 prompt>"
sogni-agent -q --video -m minimax-h3-fasth3-turbo-2stage --duration 8 -o ./video-2k.mp4 "<three-field H3 prompt>"
sogni-agent -q --video -m minimax-h3-fasth3-turbo-2stage --target-resolution 1080 --duration 8 -o ./video-1080p.mp4 "<three-field H3 prompt>"
sogni-agent -q --video -m minimax-h3-r2v-2stage --ref identity.png -c wardrobe.png --ref-video motion.mp4 -o ./ref-2k.mp4 "<six-field Ref2VA prompt>"
sogni-agent -q --video -m minimax-h3-i2v --ref first.png --duration 8 -o ./video.mp4 "<I2V preamble plus three-field H3 prompt>"
sogni-agent -q --video -m minimax-h3-flf2v --ref first.png --ref-end last.png --duration 8 -o ./video.mp4 "<FLF2V preamble plus three-field H3 prompt>"
sogni-agent -q --video -m minimax-h3-r2v --ref identity.png -c wardrobe.png --ref-video motion.mp4 --ref-audio voice.m4a -o ./video.mp4 "<six-field Ref2VA prompt>"
sogni-agent -q --video -m minimax-h3-balanced --duration 8 -o ./video.mp4 "<three-field H3 prompt>"
sogni-agent -q --video -m minimax-h3-i2v-balanced --ref first.png --duration 8 -o ./video.mp4 "<I2V preamble plus three-field H3 prompt>"
sogni-agent -q --video -m minimax-h3-flf2v-balanced --ref first.png --ref-end last.png --duration 8 -o ./video.mp4 "<FLF2V preamble plus three-field H3 prompt>"
sogni-agent -q --video -m minimax-h3-r2v-balanced --ref identity.png -c wardrobe.png --duration 8 -o ./video.mp4 "<six-field Ref2VA prompt>"
sogni-agent -q --video -m minimax-h3-turbo --duration 8 -o ./video.mp4 "<three-field H3 prompt>"
sogni-agent -q --video -m minimax-h3-fasth3-turbo --duration 8 -o ./video.mp4 "<three-field H3 prompt>"
sogni-agent -q --video -m minimax-h3-i2v-turbo --ref first.png --duration 8 -o ./video.mp4 "<I2V preamble plus three-field H3 prompt>"
sogni-agent -q --video -m minimax-h3-flf2v-turbo --ref first.png --ref-end last.png --duration 8 -o ./video.mp4 "<FLF2V preamble plus three-field H3 prompt>"
```

### FastH3 audio-to-video

The FastH3 audio guide drives the video with an audio file the user supplies —
a voice, a song, a soundtrack — from frame 0, lips included, and delivers that
audio as the clip's soundtrack instead of generating one.

| Selector | Worker id | Uploads |
|----------|-----------|---------|
| `minimax-h3-fasth3-ia2v-turbo` | `minimax-h3-fastvideo-int8_ia2v_turbo` | `--ref` (first frame) and `--ref-audio` |
| `minimax-h3-fasth3-flfa2v-turbo` | `minimax-h3-fastvideo-int8_flfa2v_turbo` | `--ref`, `--ref-end` (last frame) and `--ref-audio` |
| `minimax-h3-fasth3-a2v-turbo` | `minimax-h3-fastvideo-int8_a2v_turbo` | `--ref-audio` only |

Each selector has a `-2stage` form (`minimax-h3-fasth3-ia2v-turbo-2stage`, …,
worker ids `..._turbo_2stage`) with the same uploads, delivered at twice the
canvas like the other FastH3 Two-Stage models: `--target-resolution` names the
delivered size, and a server refusal of two-stage is printed unchanged.
`-m minimax-h3-fasth3-turbo --ref-audio track` (or `-m
minimax-h3-fasth3-turbo-2stage`) picks the mode from the frames supplied: audio
alone is a2v, `--ref` is ia2v, `--ref` plus `--ref-end` is flfa2v. A last frame
without a first frame is refused. `--workflow ia2v` or `a2v` selects these modes
on the FastH3 family selectors only.

- **Length:** fixed 24 fps and the usual `124 + n×17` frame grid (5.17-15.08 s),
  set with `--duration` (snapped) or `--frames`. The audio is trimmed to the
  clip, so choose a length that covers the part you want.
- **Window:** `--audio-start <sec>` picks where in the upload the window begins.
  There is no `--audio-duration`: the window is always the clip length.
- **Audio:** always kept. `--no-generate-audio` is refused.
- **Sampling and size:** fixed 4-step Euler/simple, no steps or guidance, the
  32 px grid up to 1,032,192 pixels (1344×768 by default, or the first frame's
  aspect). Frames are fitted to the canvas exactly as for i2v/flf2v.
- **No LoRAs:** `--lora` is refused on these modes.
- **Uploads:** each mode refuses any upload it does not take (an end frame on
  ia2v, an image on a2v, loose `-c`, `--ref-video`, a second `--ref-audio`).
- **Price:** the FastH3 per-second price of the matching frame mode (ia2v as
  i2v, flfa2v as flf2v, a2v as t2v); `--estimate-video-cost` quotes it.
- **Prompt:** FastH3's ordered-field contract with the I2V or FLF2V preamble
  when frames are supplied. Write the words actually spoken in the upload inside
  `<d>[Language] …</d>` so the text matches what the audio says.

```bash
sogni-agent -q --video -m minimax-h3-fasth3-ia2v-turbo --ref portrait.png --ref-audio voice.m4a --duration 8 -o ./talking.mp4 "<I2V preamble plus three-field H3 prompt>"
sogni-agent -q --video -m minimax-h3-fasth3-flfa2v-turbo --ref first.png --ref-end last.png --ref-audio song.mp3 --duration 12 -o ./music-video.mp4 "<FLF2V preamble plus three-field H3 prompt>"
sogni-agent -q --video -m minimax-h3-fasth3-a2v-turbo --ref-audio song.mp3 --audio-start 30 --duration 15 -o ./visualizer.mp4 "<three-field H3 prompt>"
sogni-agent -q --video -m minimax-h3-fasth3-ia2v-turbo-2stage --target-resolution 1080 --ref portrait.png --ref-audio voice.m4a -o ./talking-1080p.mp4 "<I2V preamble plus three-field H3 prompt>"
```

For audio used as a loose reference rather than the soundtrack (a voice or
rhythm the prompt assigns a job to), use H3 r2v instead.

### MiniMax H3 keyframes

Repeatable `--keyframe <image>@<seconds>` (a local path or URL, then the time the
video lands on it) pins up to **8** extra stills at exact moments inside an H3
clip, in addition to `--ref` / `--ref-end`.

| Selectors | Keyframes |
|-----------|-----------|
| `minimax-h3-i2v`, `minimax-h3-flf2v`, and their `-balanced`, `-turbo`, `-fasth3-…-turbo`, and FastH3 Two-Stage forms (including generic selectors that resolve to them) | Yes, between the first and last frame |
| `minimax-h3-fasth3-ia2v-turbo`, `-flfa2v-turbo`, `-a2v-turbo`, and their `-2stage` forms | Yes; the uploaded audio still drives the clip |
| `minimax-h3-r2v`, `-r2v-balanced`, `-r2v-prism`, `-r2v-prism-2stage`, `-r2v-turbo`, `-r2v-2stage`, `-r2v-balanced-2stage`, `minimax-h3-fasth3-r2v-turbo` and its `-2stage` form | Yes; keyframes travel in their own upload slots and are not references |
| Text-to-video (`minimax-h3-t2v`, or any generic selector with no frame, audio, or reference) | No; the CLI refuses the flag |

- **Times:** each keyframe lands on frame `round(seconds × 24)`, which must be
  strictly inside the snapped clip (0.1–7.9 s on an 8 s, 192-frame clip) and
  different from every other keyframe's frame. Anything else, or more than 8
  keyframes, is refused with the range to use; nothing is clamped or dropped.
- **Framing:** each still is centre-cropped onto the clip's canvas exactly like
  the last frame (at twice the canvas on Two-Stage models). Use stills with the
  clip's aspect ratio.
- **Price:** two keyframes are included. Each additional keyframe adds output
  time at the job's rate: 0.75 s on FastH3 (including Two-Stage and Sound to
  Video) and 0.3 s on the other tiers. An 8 s FastH3 clip costs 32 Spark with up
  to two keyframes and 50 Spark with eight. `--estimate-video-cost` and the
  balance check include the keyframe count.
- **Availability:** if no online worker serving the model can pin keyframes
  yet, the network refuses the job with error 4100. The CLI reports it as a
  retryable `MODEL_UNAVAILABLE` error: try again shortly, or render without
  keyframes.
- **Prompt:** name each keyframe `<Picture N>`, numbered in time order after the
  mode's own pictures, and list it in the alignment line (Ref2VA: a keyframe
  entry, `keyframe completion`, and a retention entry). H3's text encoder never
  sees the keyframe images, so describe what each one shows at its time, and
  cut to a new shot at a keyframe that changes the camera angle, place, or
  light. Read
  [`video-prompting.md` § Intermediate keyframes](video-prompting.md#intermediate-keyframes)
  before writing the prompt.
- **Hosted tools:** `animate_photo`, `sound_to_video`, and `generate_video`
  (Ref2VA only) take the same pins as `keyframes: [{ imageIndex, atSeconds }]`;
  see [`hosted-api.md`](hosted-api.md#minimax-h3-keyframes-in-hosted-tools).

```bash
sogni-agent -q --video -m minimax-h3-fasth3-flf2v-turbo --ref first.png --ref-end last.png --keyframe turn.png@3.5 --keyframe wave.png@6 --duration 8 -o ./video.mp4 "<FLF2V preamble plus three-field H3 prompt>"
sogni-agent -q --video -m minimax-h3-fasth3-ia2v-turbo --ref portrait.png --ref-audio song.mp3 --keyframe chorus.png@7.5 --duration 12 -o ./music-video.mp4 "<I2V preamble plus three-field H3 prompt>"
sogni-agent -q --video -m minimax-h3-r2v --ref identity.png -c wardrobe.png --keyframe rooftop.png@5 --duration 8 -o ./ref.mp4 "<six-field Ref2VA prompt>"
sogni-agent --json --video -m minimax-h3-fasth3-i2v-turbo --ref first.png --keyframe turn.png@3 --keyframe wave.png@6 --duration 8 --estimate-video-cost "<prompt>"
```

### MiniMax H3 prompting

Standard, Balanced, and Turbo T2V, I2V, and FLF2V use MiniMax's exact three-field rewrite
contract, in this order:

```text
integrated_multimodal_description: [Shot 1] ...

overall_soundscape: ...

non_diegetic_music: ...
```

I2V prepends the exact first-frame alignment line; FLF2V prepends the exact
first-and-last-frame alignment line. The preamble must be the first line,
followed by one blank line before the fields. T2V has no preamble. Balanced and
Turbo use the same structure as their corresponding Standard mode.

Vocal sources receive stable `(S1)`, `(S2)`, ... IDs across all shots. Put only
the language tag and exact spoken words inside `<d>`, for example
`<d>[English] I kept this one behind the counter for you.</d>`. Do not translate
or paraphrase dialogue. **Read [`video-prompting.md`](video-prompting.md) §
MiniMax H3 Prompting** for the exact preambles, shot notation, field semantics,
and complete Ref2VA contract.

### MiniMax H3 reference-to-video (r2v)

The `minimax-h3-r2v`, `minimax-h3-r2v-balanced`, `minimax-h3-r2v-turbo`, and
`minimax-h3-fasth3-r2v-turbo` selectors are the H3 modes that condition on a whole
**reference set** instead of one or two locked frames. Ref2VA runs its own
checkpoint, so it is **never inferred** from stray uploads. The user or the plan must name a tier. Direct CLI uses
`-m minimax-h3-r2v`: `--ref` supplies loose image 1, repeatable `-c` supplies
additional images, and repeatable `--ref-video` / `--ref-audio` supply those
modalities. At least one visual reference must be supplied: an image or a
video. A video can be the only visual input; audio alone is invalid. The
creative-agent `generate_video` tool uses
`videoModel="minimax-h3-r2v"` plus its typed reference-index arrays.

Everything in [MiniMax H3 models](#minimax-h3-models) above still applies: 24 fps,
the `124 + n×17` frame grid (5.17–15.08 s), dimensions divisible by 32 inside the
1,032,192-pixel budget, tier-fixed sampling (20/8/4 steps for
Standard/Balanced/Turbo), guidance 1, no negative prompt, and jointly generated
stereo audio.

**Reference ceilings** (from the `MiniMaxH3ReferenceToVideo` node, enforced by
Sogni Socket before the job is priced):

| Kind | Max | Notes |
|------|-----|-------|
| Reference images | 9 | Optional when a reference video supplies the required visual input |
| Reference videos | 3 | Read as 24 fps, 2–15 s each; a clip's own soundtrack is presented too |
| Reference audio | 3 | Standalone clips, separate from any video soundtrack |
| Total files | 12 | 9 + 3 + 3 = 15 does **not** fit; trade slots (e.g. 6 + 3 + 3) |

At least one image or video is required; audio alone is invalid. For a prompt-only render use
`minimax-h3-t2v`; for a locked opening frame use `minimax-h3-i2v`; to
interpolate between two anchors use `minimax-h3-flf2v`. r2v has no frame anchors
at all, so an end-frame parameter is rejected rather than ignored. It can still
pin stills strictly inside the clip with `--keyframe`; keyframes are not
references and use no reference slot, but the prompt names each one
`<Picture N>` after the reference pictures (see
[MiniMax H3 keyframes](#minimax-h3-keyframes)).

Ref2VA uses exactly six fields in this order:

```text
subject_definitions:

summary:

retention_analysis:

detailed_description:

overall_soundscape:

non_diegetic_music:
```

This is a different prompt contract from FL2VA H3. Standard, Balanced, and Turbo Ref2VA
share it.

#### Ordinals and the prompt tag form

References are numbered **from 1 independently per type**. Use `<Subject N>`
for visible referenced people, objects, scenes, or effects; cite the source
`<Picture N>` or `<Video N>` in that subject definition. Reserve `<Picture N>`
for a concrete frame or storyboard relationship, `<Video N>` for a whole-video
edit, continuation, camera, cut, rhythm, or temporal relationship, and
`<Audio N>` for a standalone audio asset or a reference-video soundtrack.

This mirrors Seedance's loose-reference grammar — same 9 / 3 / 12 shape, same
"give every reference one explicit job" rule — but the tag form differs: Seedance
uses `@Image1` / `@Video1` / `@Audio1`, H3 uses `<Picture 1>` / `<Video 1>` /
`<Audio 1>`. Never carry one model's tags into the other's prompt.

Numbering restarts per type, so the first image is `<Picture 1>` even when a
video was attached before it. Every soundtracked reference video automatically
contributes an `<Audio N>` ordinal (before any standalone `--ref-audio` files);
a silent reference video creates no `<Audio N>` label. Submission order remains
ordinal order; never reorder or drop a reference after writing the prompt.

#### One explicit job per reference

H3 blends everything it is shown unless told what to take from where. Give every
attached reference a single, non-overlapping job — identity, wardrobe, location,
camera movement, voice character — and state who wins when two disagree. An
unassigned reference is the most common cause of identity drift and washed-out
style on this model.

Compact format example:

```text
subject_definitions:
<Subject 1> is the woman in <Picture 1>; preserve her face, hairstyle, and dark-red jacket.
<Video 1> is the camera-motion reference for a slow handheld push-in.
<Audio 1> is the voice-timbre reference for <Subject 1> (S1).

summary:
[reference generation + audio reference] The target video follows <Subject 1> through a rain-slicked street using <Video 1>'s camera movement and <Audio 1>'s voice timbre.

retention_analysis:
<Subject 1> (appears in [Shot 1]): fully_preserved - her identity, hairstyle, and jacket are retained.
<Video 1> (camera movement): weak_reference - its slow handheld push-in guides the new shot.
<Audio 1>: reference - its vocal timbre guides <Subject 1>'s dialogue without copying the source signal.

detailed_description:
The target video uses a live-action cinematic style with wet neon street lighting. [Shot 1] <Subject 1> (S1) walks toward the camera while it performs the slow handheld push-in referenced from <Video 1>. She stops beneath a streetlight and says with the dry, low timbre referenced from <Audio 1>: <d>[English] It was never going to be the last train.</d>

overall_soundscape:
Steady rain falls on asphalt while tyres hiss through standing water and a bus engine passes from left to right.

non_diegetic_music:
N/A
```

Trim definitions for references that were not attached; unresolved labels are
invalid. See the full Ref2VA section in `video-prompting.md` for relationship
markers and detailed field semantics.

## LTX-2 / LTX-2.3 models

### LTX-2.3 10Eros (Retired)

`ltx23-eros` (`ltx23-22b-10eros-v1.4-fp8mixed_i2v`) is **retired / unavailable**
on the Sogni network. Legacy alias handling remains in the CLI only for clear
error reporting; do not run or recommend it. For lawful adult mature-theme
video, use MiniMax H3 Singularity V3 (`minimax-h3-r2v-prism --no-filter`, see
[`private-mature-video.md`](private-mature-video.md)).

| Model | Speed | Use Case |
|-------|-------|----------|
| `ltx2-19b-fp8_t2v_distilled` | Fast (~2-3min) | Text-to-video, 8-step |
| `ltx2-19b-fp8_t2v` | Medium (~5min) | Text-to-video, 20-step quality |
| `ltx2-19b-fp8_i2v_distilled` | Fast (~2-3min) | Image-to-video, 8-step |
| `ltx2-19b-fp8_i2v` | Medium (~5min) | Image-to-video, 20-step quality |
| `ltx2-19b-fp8_ia2v_distilled` | Fast (~2-3min) | Image+audio-to-video |
| `ltx2-19b-fp8_a2v_distilled` | Fast (~2-3min) | Audio-to-video |
| `ltx2-19b-fp8_v2v_distilled` | Fast (~3min) | Video-to-video with ControlNet |
| `ltx2-19b-fp8_v2v` | Medium (~5min) | Video-to-video with ControlNet, quality |

### Private mature-theme video options

Sogni supports private, uncensored creativity, including optional video models
for mature themes. These options are opt-in and should not be foregrounded in
general recommendations. When an adult user explicitly requests mature
content, read
[`private-mature-video.md`](private-mature-video.md) for the compatible model,
LoRA, filter, and specialized prompt-token contract. Its default is MiniMax H3
Singularity V3; LTX-2.3 10Eros is used only when the user names it.

Keep specialized prompt tokens in the scoped reference rather than general
model recommendations.

## Recommended model selectors by need

| Need | Recommended selector |
|------|----------------------|
| Default Supernet text-to-image | `krea2_turbo_fp8_scaled` |
| Flagship Premium Spark images & edits (strong prompt adherence, typography, multi-reference consistency) | Seedream 5.5 Standard (`seedream-5-5`), `gpt-image-2.6-flare`, `gpt-image-2.6-sunburst`, or `gpt-image-2.5-sunburst` (older `gpt-image-2` only when requested) |
| Older Qwen Image 2512 (only when explicitly requested) | `qwen_image_2512_fp8` (prefer Krea 2 Turbo, FLUX 3 Image Klein, Seedream 5.5 Standard, or GPT Image 2.6 for general new work) |
| Image editing, chosen by what the request means (never Qwen Image Edit) | a person's likeness / restaging / ordinary headshots: `krea2_identity_edit_v2` (V2, refBoost 2; default `-c` for 1–2 refs) or active v1.2 `krea2_identity_edit_v1_2` (10 steps, refBoost 4; often stronger for directional relighting and tighter framing); general instruction edits (removals, recolors, relight, swaps, restyle, product shots): `krea2_general_edit_v2` (V2, refBoost 4); type, logos and graphic design: `flux3_image_klein_sd_int8_convrot` (default for 3–10 refs); NSFW (with `--no-filter`): `dark_beast_krea2_identity_edit_v2` / `dark_beast_krea2_general_edit_v2` (or active v1.2 `dark_beast_krea2_identity_edit_v1_2` for object-in-hand / removals); approved Premium Spark upgrades: `seedream-5-5`, `gpt-image-2.6-flare`, `gpt-image-2.6-sunburst`, or `gpt-image-2.5-sunburst` |
| Dark Beast Krea 2 images (`--no-filter`) | `dark_beast_krea2_fp8` |
| Identity-preserving Krea image edits & headshots (V2 / v1.2) | `krea2_identity_edit_v2` (refBoost 2) or v1.2 `krea2_identity_edit_v1_2` (refBoost 4, 10 steps) |
| Instruction-based general Krea image edits (V2) | `krea2_general_edit_v2` (refBoost 4) |
| Text-to-image, image-to-image, or edits from up to ten references in one model | `flux3_image_klein_sd_int8_convrot` |
| Uncensored Krea image edits (`--no-filter`; V2 Identity / General, v1.2) | `dark_beast_krea2_identity_edit_v2` (refBoost 2), `dark_beast_krea2_general_edit_v2` (refBoost 4), or v1.2 `dark_beast_krea2_identity_edit_v1_2` (refBoost 4, 10 steps) |
| Seedream Standard generation or reference edits (5.5 supports 4K) | `seedream-5-5`, `seedream-5-0-pro` |
| Seedream 5.0 Pro Uncensored images or edits, only when the user asks for it | `seedream-5-0-pro-uncensored` |
| Seedream 5.5 Uncensored images or edits, only when the user names Seedream 5.5 Uncensored | `seedream-5-5-uncensored` |
| Legacy Photobooth InstantID face transfer (only when explicitly requested; use `krea2_identity_edit_v2` for ordinary headshots) | `coreml-sogniXLturbo_alpha1_ad` |
| Select or cut out an object in an image | `sam3_image_segment_bf16` |
| Remove a background | `--remove-background original.png` (BiRefNet); add `--matte` for a soft mask |
| Turn one image into a textured 3D model (GLB) | `--image-to-3d original.png -o object.glb` (Pixal3D), no prompt |
| Turn several photos of one object into a 3D model | `--image-to-3d front.png` plus `--left-view` / `--back-view` / `--right-view` (Pixal3D multi-view; views named by the subject's own sides) |
| Songs and instrumentals (default) | `minimax_music3` (`--music`, or hosted `generate_music`) |
| Quick, cheap music draft, exact BPM/key, or over 300 s | `ace_step_1.5_xl_turbo` (`--music-model turbo`) |
| ACE-Step with stronger lyric handling | `ace_step_1.5_xl_sft` (`--music-model sft`) |
| Spoken audio, voice cloning, or voice design | `--speech --speech-mode voice/clone/design` or hosted `generate_speech` |
| Text-to-video (Supernet default — MiniMax H3 with native stereo audio) | `minimax-h3-fasth3-t2v-turbo` (4-step default) or `minimax-h3-t2v-balanced` (8-step) |
| Image-to-video from one start frame | `minimax-h3-fasth3-i2v-turbo` (default) or `minimax-h3-i2v-balanced` (Supernet); `seedance2-6`, `happywan`, or `wan3` (Premium Spark) |
| Animate two images together (first frame → last frame) | `minimax-h3-fasth3-flf2v-turbo` (default) or `minimax-h3-flf2v-balanced` (Supernet); `seedance2-6`, `happywan`, or `wan3` (Premium Spark) |
| Video editing, character replacement, or motion transfer (never Wan 2.2 Animate) | `minimax-h3-r2v-prism-2stage` (filter off) / `minimax-h3-r2v-balanced-2stage` (filter on), `happywan-uncensored` / `happywan`, `seedance2-6` / `seedance2-5`, or `wan3` |
| LTX-2.3 10Eros (retired / unavailable) | `ltx23-eros` (retired — use `minimax-h3-r2v-prism --no-filter` instead) |
| Image+audio-to-video (default) | `minimax-h3-fasth3-ia2v-turbo` (or `minimax-h3-fasth3-flfa2v-turbo` with `--ref-end`); legacy `ltx25-ia2v` only when named |
| Audio-to-video (default) | `minimax-h3-fasth3-a2v-turbo`; legacy `ltx25-a2v` only when named |
| Video-to-video with ControlNet/edit templates | `minimax-h3-control` (default for depth/canny/hed/mlsd/pose/inpaint); `ltx25-v2v` for outpaint/detailer or explicit LTX requests |
| Mature-theme video for an adult request, including from a supplied photo (the most consistent MiniMax H3 model for it; Balanced only where the mature reference says) | `minimax-h3-r2v-prism` with `--no-filter`; `minimax-h3-r2v-prism-2stage` for 1080p or 2K |
| Seedance 2.0 (older 4-15 s compatibility generation; prefer 2.6 or 2.5 for new work) | `seedance2`, `seedance2-mini`, `seedance2-v2v` (compatibility only; prefer `seedance2-6-v2v` / `seedance2-5-v2v`) |
| Seedance 2.5 single clip up to 30s (480p/720p/1080p/4K, MP4/MOV and last-frame export) | `seedance2-5` |
| Seedance 2.5 video-to-video, editing, or extension | `seedance2-5-v2v` |
| Seedance 2.5 Uncensored, only when the user asks for it | `seedance2-5-uncensored` |
| Seedance 2.6 single clip up to 30s (720p/1080p/4K, no 480p, MP4/MOV, last-frame export) | `seedance2-6` (`seedance2-6-v2v` for editing/extension) |
| Seedance 2.6 Uncensored, only when the user asks for it | `seedance2-6-uncensored` |
| Seedance 2.6 Flash (480p/720p/1080p, no 4K, 10/5/5/20 refs) | `seedance2-6-flash` |
| Seedance 2.6 Flash Uncensored, only when the user asks for it | `seedance2-6-flash-uncensored` |
| Seedance 2.0 Mini Uncensored, only when the user asks for it | `seedance2-mini-uncensored` |
| Wan 3 unified text/frame/reference/audio/video generation | `wan3` / `wan3.0-video` |
| Wan 3.0 Enhanced text/frame/reference/audio/video generation | `wan3-enhanced` / `wan3.0-spicy-video` |
| HappyWan unified video (2–45 s, 24 fps, 21:9, edit/extend, up to 70 refs) | `happywan` (or `happywan-prime` for faster rendering) |
| HappyWan Uncensored / Prime Uncensored (looser-guardrail variant, `--no-filter`, I2V/FLF/Edit for mature scenes, full 45 s / 21:9 / edit / extend parity) | `happywan-uncensored` (or `happywan-prime-uncensored`) |
| MiniMax H3 text-to-video with native stereo audio | `minimax-h3` (or `minimax-h3-t2v`) |
| MiniMax H3 image-to-video from one first frame | `minimax-h3-i2v` with `--ref` |
| MiniMax H3 first frame → last frame transition | `minimax-h3-flf2v` with `--ref A --ref-end B` |
| MiniMax H3 Standard from loose references (explicit choice) | `minimax-h3-r2v` with `--ref`/`-c`, repeatable `--ref-video`, and repeatable `--ref-audio` |
| MiniMax H3 Balanced text-to-video | `minimax-h3-balanced` or `minimax-h3-t2v-balanced` |
| MiniMax H3 Balanced image-to-video from one first frame | `minimax-h3-i2v-balanced` with `--ref` |
| MiniMax H3 Balanced first frame → last frame transition | `minimax-h3-flf2v-balanced` with `--ref A --ref-end B` |
| MiniMax H3 Balanced from loose references | `minimax-h3-r2v-balanced` with `--ref`/`-c`, repeatable `--ref-video`, and repeatable `--ref-audio` |
| MiniMax H3 LightX2V Turbo text-to-video | `minimax-h3-turbo` or `minimax-h3-t2v-turbo` |
| MiniMax H3 LightX2V Turbo image-to-video from one first frame | `minimax-h3-i2v-turbo` with `--ref` |
| MiniMax H3 LightX2V Turbo first frame → last frame transition | `minimax-h3-flf2v-turbo` with `--ref A --ref-end B` |
| MiniMax H3 Ref2VA Turbo from loose references | `minimax-h3-r2v-turbo` with `--ref`/`-c`, repeatable `--ref-video`, and repeatable `--ref-audio` |
| MiniMax H3 from loose references (filter-on default: Balanced R2V) | `minimax-h3-r2v-balanced` with the same references as `minimax-h3-r2v` |
| MiniMax H3 FastH3 Turbo text-to-video (default) | `minimax-h3-fasth3-turbo` or `minimax-h3-fasth3-t2v-turbo` |
| MiniMax H3 FastH3 Turbo image-to-video (default) | `minimax-h3-fasth3-i2v-turbo` with `--ref` |
| MiniMax H3 FastH3 Turbo first frame → last frame (default) | `minimax-h3-fasth3-flf2v-turbo` with `--ref A --ref-end B` |
| MiniMax H3 1080p or 2K (FastH3 Two-Stage, delivered at twice the canvas) | `minimax-h3-fasth3-turbo-2stage` (2K default; `--target-resolution 1080` or `720`), `minimax-h3-fasth3-t2v-turbo-2stage`, `minimax-h3-fasth3-i2v-turbo-2stage`, `minimax-h3-fasth3-flf2v-turbo-2stage` |
| MiniMax H3 1080p or 2K reference-to-video (Ref2VA Two-Stage, delivered at twice the canvas) | `minimax-h3-r2v-balanced-2stage` (Balanced with the filter on; use `minimax-h3-r2v-prism-2stage` with `--no-filter` when the filter is off) with the same references as `minimax-h3-r2v`; 2K default, `--target-resolution 1080` or `720` |
| MiniMax H3 video driven by the user's own voice or song (default) | `minimax-h3-fasth3-ia2v-turbo` (`--ref` + `--ref-audio`), `minimax-h3-fasth3-flfa2v-turbo` (`--ref` + `--ref-end` + `--ref-audio`), or `minimax-h3-fasth3-a2v-turbo` (`--ref-audio`); add `-2stage` (`minimax-h3-fasth3-ia2v-turbo-2stage`, `minimax-h3-fasth3-flfa2v-turbo-2stage`, `minimax-h3-fasth3-a2v-turbo-2stage`) for Two-Stage |
| Older Wan 2.2 face lip-sync with uploaded audio (only when named) | `wan_v2.2-14b-fp8_s2v_lightx2v` |

## Video sizing & aspect ratios

- **WAN 2.2 models** use dimensions divisible by 16, each side 480–1536 px, and at most 1,048,576 pixels per frame (1024×1024), so 1280×720, 720×1280, and 1024×1024 fit but 1536×864 and 1080p do not (as of 2026-09). The CLI refuses an explicit `-w`/`-h` or `--target-resolution` above that instead of sending it; sizes it chooses itself are fitted. (Since 2026-09-26 the network itself scales an oversized WAN 2.2 request down to about 1 MP and refuses only a side below 480, error 4101.)
- **Wan 3** uses fixed 30 fps, fixed or smart 2–30 s output, and 480P/720P/1080P buckets with `adaptive`, `16:9`, `4:3`, `1:1`, `3:4`, and `9:16`; see [Alibaba Wan 3](#alibaba-wan-3).
- **Wan 3.0 Enhanced** uses fixed 30 fps, fixed or smart 2–30 s output, 480P/720P/1080P buckets, and `adaptive`, `16:9`, `9:16`, `1:1`, `4:3`, or `3:4`; see [Wan 3.0 Enhanced](#wan-30-enhanced).
- **MiniMax H3 Standard, Balanced, LightX2V Turbo, and FastH3 Turbo** use dimensions divisible by 32, fixed 24 fps, 124–362 frames on the `124 + n×17` grid (5.17–15.08 s), and no more than 1,032,192 pixels (Ref2VA Turbo: 522,240, its own 960×544 canvas; the CLI fits larger requests inside it). Standard, Balanced, LightX2V FL2VA Turbo, FastH3, and FastH3 Reference default to 1344×768; Ref2VA Turbo defaults to 960×544. Standard uses 20 steps; Balanced uses fixed 8-step Euler/simple acceleration, with LightX2V for FL2VA and Larry v4 for Ref2VA; both Turbo engines use 4 steps. LightX2V FL2VA H3 Turbo defaults to `er_sde` and accepts `euler`, `er_sde`, or `sa_solver`; the CLI omits the sampler unless `--sampler` is passed. Ref2VA Turbo and FastH3 use Euler/simple only. FastH3 is the separate FastVideo VSA engine; FastH3 Reference is its reference-to-video model and takes no sampler override. Guidance 1 applies to all, and native stereo audio to all but the FastH3 audio-to-video modes, which deliver the uploaded audio. FastH3 keeps the FastVideo engine when an H3 LoRA is attached: base jobs require 23 GB and jobs with an H3 LoRA require 32 GB. Other FL2VA/Balanced/Turbo and image-only R2V routes require 32 GB-class workers, while video-conditioned R2V requires above 40 GB. See [MiniMax H3 models](#minimax-h3-models).
- **LTX family** (`ltx2-*`, `ltx23-*`, `ltx25-*`) uses dimensions divisible by 64. The current wrapper caps non-WAN video dimensions at 2048 px on the long side.
- **Seedance** runs at fixed 24 fps. The 2.0 family (`seedance2`, `seedance2-mini`, `seedance2-mini-uncensored`, `seedance2-fast`) supports 4–15 s durations; full `seedance2` supports native 4K via `--target-resolution 2160` while `seedance2-mini`, `seedance2-mini-uncensored` and `seedance2-fast` remain capped to the 720p lower-resolution path. `seedance2-5` and `seedance2-5-uncensored` render 4–30 s single clips (97–721 frames) with 480p/720p/1080p/4K output. `seedance2-6` and `seedance2-6-uncensored` render 4–30 s single clips (97–721 frames) with 720p (default)/1080p/4K output (no 480p), while `seedance2-6-flash` and `seedance2-6-flash-uncensored` render 4–30 s single clips at 480p, 720p (default), or 1080p (no 4K). Select `--output-format mov` for editing or `--return-last-frame` to receive the final frame as an image for the next clip. Other default/WAN paths support up to 10 s; LTX and WAN animate workflows support up to 20 s.
- For spoken dialogue, budget roughly 3 words per second plus about 1 second per meaningful acting beat or pause.
- The CLI auto-normalizes video sizes to satisfy these constraints.
- Use `--target-resolution <px>` for bare resolution requests like "720p" — it targets the short side and preserves the inherited aspect ratio. On FastH3 and Ref2VA Two-Stage it names the delivered size instead: `720`, `1080`, or `2K`/`1440` (the default).
- Natural-language aspect requests like "portrait", "square", "16:9", or "9:16" are inferred when width/height aren't explicitly set. Combined requests like "720p 9:16" keep the requested short side while applying the requested shape.
- For i2v (and any workflow using `--ref` / `--ref-end`), the client wrapper resizes the reference image with strict aspect-fit (`fit: inside`) and uses the *resized* dimensions as the final video size. Because that resize uses rounding, a "valid" requested size can still produce an invalid final size (example: `1024×1536` requested, but the ref becomes `1024×1535`). The CLI detects this for local refs and auto-adjusts to a nearby safe size.
- Pass `--strict-size` to fail instead — the CLI prints a suggested size.

## GPT Image 2.5 controls (as of 2026-09)

Use `-m gpt-image-2.5-sunburst` or `-m gpt-image-2.5-flare` explicitly.
`--image-quality low|medium|high|xhigh|max` preserves the exact quality;
default is medium. Sogni never uses provider-chosen (auto) quality.
`--image-background transparent` requires PNG or WebP. JPEG/WebP accept
`--image-output-compression 0..100`; omit compression for PNG.
For editing, repeat `--context` in source order (up to 16 total). `--image-mask`
accepts an original PNG alpha mask of the first context image; it must match
that image's dimensions (the image itself may be JPEG, PNG or WebP) and be
smaller than 50 MB. Transparent
mask regions identify edits; the model can also change pixels outside them.
To keep everything outside the mask exactly as it was, composite the result
back onto the original through the same mask, feathered a few pixels (a
masked edit of the people in a street scene also faded a shop window behind
them).
The image mask flag is separate from video `--mask` semantics.

Dimensions default to 1024×1024: multiples of 16, at most 3840 per edge,
3:1 maximum aspect ratio, 655,360–8,294,400 pixels. Above 3,686,400 pixels is
experimental. Transparency is integrated but clean cutout edges failed the
initial Flare canaries; inspect native output against a contrasting background.


## GPT Image 2.6 GIFs and annotations (as of 2026-11)

Select `-m gpt-image-2.6-sunburst` or `-m gpt-image-2.6-flare`; existing image defaults stay the same. Both support the 2.5 still-image controls above, plus `--image-complexity low|medium|high`. Use `--output-format gif` for an animation, `--image-frame-count 2..16` (default 9), and `--image-frame-duration-ms 20..2000` (default 200). Describe the motion in the prompt. GIF sizing depends on the frame count; let the CLI fit a supported sheet and quote the actual settings.

Add up to 16 original still images with `-c` for a reference-guided GIF. Describe the motion and preserve the supplied references in their intended order. GIFs cannot combine with masks or annotation markup.

For a still-image edit, supply the original as the first `-c` reference and its aligned transparent annotation PNG URL with `--image-markup-url`. The marks guide the changes and are separate from an alpha mask. The CLI accepts a prepared annotation image; it has no drawing canvas.

```bash
sogni-agent -m gpt-image-2.6-flare --output-format gif --image-frame-count 9 --image-frame-duration-ms 200 -o ./wave.gif "A small robot waves, seamless loop"
sogni-agent -m gpt-image-2.6-sunburst -c original.jpg --image-markup-url https://example.com/annotation.png -o ./edited.png "Replace the circled chair with a red armchair"
```

## Split an image into editable layers

Run `sogni-agent --decompose-image poster.png --layers 6 --quote` for the exact price. Remove `--quote` and add `-o poster-layers` to save the composite, numbered transparent PNGs and manifest in a new directory. The default bucket is 1024. Use `--bucket 512` for a softer draft.

Pass `--layer-list parts.json` for an ordered JSON array of objects with a description and optional name. Put the frontmost part first and the background last. Choose 3–6 layers by count, or 3–8 with a list or boxes. For boxes, pass `--layer-mode boxes --boxes boxes.json` with a description and integer xyxy box on a 0–999 grid for each foreground part. The final background can omit its box.
