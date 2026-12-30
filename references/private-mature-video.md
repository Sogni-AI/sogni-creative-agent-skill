# Private Mature-Theme Video Reference

Use this reference for lawful adult mature-theme video requests.

## Routing

As of 2026-12, default to MiniMax H3 Singularity V3 for every lawful adult mature-theme
video request: `minimax-h3-r2v-singularity-v3`, or
`minimax-h3-r2v-singularity-v3-2stage` for 1080p or 2K, both with `--no-filter`.
Original MiniMax H3 Prism (Prism V2) is also explicitly selectable as
`minimax-h3-r2v-prism` (or `minimax-h3-r2v-prism-2stage` for 1080p or 2K), both
with `--no-filter`, when the creator explicitly asks for Prism, original Prism,
or Prism V2, or when tighter reference character retention is needed. That
includes a request that starts from a supplied photo or still: pass each image
as a reference (`--ref`, then `-c`) and give it its job in the six-field Ref2VA
prompt ([Ref2VA contract](./video-prompting.md#minimax-h3-reference-to-video-r2v)).

Singularity V3 and Prism (V2) are reference-to-video, so they pin no first or
last frame. Use Balanced, with `--no-filter`, only where neither can do the job:

- No image or video to reference: `minimax-h3-t2v-balanced`.
- The creator says a photo must be the exact first frame, or the exact first
  and last frames (an exact loop included): `minimax-h3-i2v-balanced` with
  `--ref`, or `minimax-h3-flf2v-balanced` with `--ref A --ref-end B`.

Balanced renders explicit content far more reliably than the Turbo and FastH3
tiers; use another H3 tier only when the creator names it.

Other models:

- [Seedance 2.5 Uncensored](#seedance-25-uncensored)
  (`seedance-2-5-uncensored`) when the creator asks for it or for film-quality
  explicit scenes; it bills Premium Spark.
- Seedance 2.6 Uncensored and 2.6 Flash Uncensored (below) only when the
  creator names them.
- **HappyWan Uncensored** (`happywan-uncensored`) and **HappyWan Prime
  Uncensored** (`happywan-prime-uncensored`) are newer looser-guardrail variants
  when the creator asks for HappyWan or needs 2–45 s duration, 21:9, or
  edit/extend (`--no-filter`, omit `seed`, bills Premium Spark, regular human
  faces need no likeness agreement). For mature scenes, stick to Image to Video
  (I2V), First & Last Frame (FLF), or Video Edit — standard `happywan-uncensored`
  tends to be more consistent than Prime. In Text to Video or Reference to
  Video, the provider may heavily tone down or override the prompt, reference
  images, and reference videos; for most mature generations, prefer **Wan 3
  Uncensored** (`wan3.0-spicy-video`).
- [LTX-2.3 10Eros](#ltx-23-10eros-only-when-named) (`10eros`, `ltx23-eros`),
  an older model, only when the creator names it. Never choose it because a
  request is mature, and never as a fallback when another model refuses or
  fails.

Seedance 2.5 Flash Uncensored uses `seedance2-5-flash-uncensored` (SDK ID `seedance-2-5-flash-uncensored`). Select it explicitly for 4–30 seconds at 480p or 720p. It uses the shared likeness agreement; the live estimate shows its price.

Seedance 2.6 Uncensored (`seedance2-6-uncensored`, SDK ID `seedance-2-6-uncensored`) supports 4–30 seconds at 24 fps in 720p (default), 1080p, or 4K (no 480p) with MP4/MOV, last-frame export, and up to 30 images / 10 videos / 10 audios (50 total). Seedance 2.6 Flash Uncensored (`seedance2-6-flash-uncensored`, SDK ID `seedance-2-6-flash-uncensored`) supports 4–30 seconds at 24 fps in 480p, 720p (default), or 1080p (no 4K) with up to 10 images / 5 videos / 5 audios (20 total). Both use the shared likeness agreement and are selected only when explicitly requested.

## MiniMax H3 Singularity V3 and original Prism (V2)

`minimax-h3-r2v-singularity-v3` (worker id `minimax-h3-singularity-v3-int8_r2v`)
is MiniMax H3 Singularity V3, the default filter-off MiniMax H3
reference-to-video model for mature themes (see [Routing](#routing)); for 1080p
or 2K use its two-stage form, `minimax-h3-r2v-singularity-v3-2stage` (worker id
`minimax-h3-singularity-v3-int8_r2v_2stage`).

Original MiniMax H3 Prism (Prism V2), `minimax-h3-r2v-prism` (worker id
`minimax-h3-prism-int8_r2v`), and its two-stage form,
`minimax-h3-r2v-prism-2stage` (worker id `minimax-h3-prism-int8_r2v_2stage`),
remain explicitly selectable when the creator asks for Prism, original Prism,
or Prism V2, or when tighter reference character retention is needed.

All four require explicit approval to use the filter off (`--no-filter`). Both
models take Balanced R2V's references (up to 9 images, 3 videos and 3 audio
clips, 12 files total, at least one image or video), keyframes, LoRAs and
six-field Ref2VA prompt contract. Each one-stage model renders the 768p class
(1344×768 by default, 24 fps, `124 + n×17` frames `124..362`, 5.17-15.08 s) on a
fixed 8-step recipe in the worker, so pass no `--sampler`. Both carry Balanced
R2V pricing and Unlimited coverage; quote them with `--estimate-video-cost` or
`--quote`.

`minimax-h3-r2v-singularity-v3-2stage` and `minimax-h3-r2v-prism-2stage` send
the same request (references, keyframes, LoRAs, durations and prompt) on a
half-size canvas and deliver twice it, as `minimax-h3-r2v-balanced-2stage`
does. `--target-resolution` names the delivered size: `2K` (or omitted)
renders 1344×768 → 2688×1536, `1080` renders 960×544 → 1920×1088, and `720`
renders 672×384 → 1344×768. Both bill Balanced Ref2VA Two-Stage's rate for the
delivered class and carry Unlimited coverage; quote them with
`--estimate-video-cost` or `--quote`.

Their climax only works with a still of the climax pinned as a keyframe. Draw
that still first (see the Seedance section below for drawing an explicit
still), then pin it at the moment it shows with `--keyframe <image>@<seconds>`.
Given only as a plain reference, the same still renders far worse. A keyframe is not a
reference: it is the next `<Picture N>` after the reference images, and the
prompt names it in the Ref2VA keyframe format (its picture entry, the
`keyframe completion` task, its retention line; see
[Intermediate keyframes](./video-prompting.md#intermediate-keyframes)).

```bash
# Default filter-off H3 R2V: Singularity V3 (768p and 1080p Two-Stage)
sogni-agent --video -m minimax-h3-r2v-singularity-v3 --no-filter \
  --ref ./identity-woman.png -c ./identity-man.png \
  --keyframe ./climax.png@6.5 --duration 8 \
  -o ./scene.mp4 "<six-field Ref2VA prompt>"
sogni-agent --video -m minimax-h3-r2v-singularity-v3-2stage --no-filter \
  --target-resolution 1080 --ref ./identity-woman.png -c ./identity-man.png \
  --keyframe ./climax.png@6.5 --duration 8 \
  -o ./scene-1080p.mp4 "<six-field Ref2VA prompt>"

# Original Prism (V2), explicitly selected for tighter reference character retention
sogni-agent --video -m minimax-h3-r2v-prism --no-filter \
  --ref ./identity-woman.png -c ./identity-man.png \
  --keyframe ./climax.png@6.5 --duration 8 \
  -o ./scene-prism.mp4 "<six-field Ref2VA prompt>"
sogni-agent --video -m minimax-h3-r2v-prism-2stage --no-filter \
  --target-resolution 1080 --ref ./identity-woman.png -c ./identity-man.png \
  --keyframe ./climax.png@6.5 --duration 8 \
  -o ./scene-prism-1080p.mp4 "<six-field Ref2VA prompt>"
```

### MiniMax H3 audio direction (MiniMax H3 only)

Applies only to MiniMax H3 (Singularity V3/Prism, Balanced, FastH3, Standard) on
scenes depicting oral sex or close-up genital penetration that generate their own
audio — do not apply to Seedance, Wan 3, HappyWan, LTX, ordinary scenes, or
copied source audio.

- Omit wet, mouth, and liquid contact foley from both the shot description and
  `overall_soundscape` (avoid words such as `wet sounds`, `slurping`, `sucking`,
  `suction`, `saliva sounds`, `gulping`, `wet pop`, `squelch`, `licking sounds`,
  or `sloppy`). Describe oral and penetration motion in concrete visual terms
  (`lips wrapped around the shaft, bobbing steadily up and down`, `hips pressing
  deeper`, `glistening sheen on skin`) rather than sound-loaded adjectives.
- Never set `overall_soundscape: N/A` on these MiniMax H3 scenes (unless native
  audio is turned off): an empty soundscape lets H3 hallucinate loud crunching
  or glugging noises. Fill `overall_soundscape` with clean bedroom ambience,
  steady heavy breathing, nasal exhales, and natural moans or low resonant
  groans; for quiet/wordless takes, write quiet room tone and faint hushed nasal
  breathing in positive terms (avoid negative bans like `no speaking`, which can
  trigger unwanted speech).
- Do not stack high-strength motion/speed LoRAs (`h3-action-speed-slider`,
  `h3-better-motion`) on MiniMax H3 oral scenes; excessive bobbing cadence
  re-introduces crinkling audio artifacts even on clean prompts.

## Seedance 2.5 Uncensored

For explicit scenes at film quality, `seedance-2-5-uncensored` is a premium
loose-reference model that can start from a clothed,
world-consistent frame and go explicit at the story beat you choose. It
requires `--no-filter` for the workflow described here. The author reported
"Sensitive content detected" errors or more restricted results when that
flag was omitted. The prompting notes below describe those reported renders;
results vary with the prompt and references.

The account must also accept the one-time likeness and consent agreement in
a Sogni app before its first render. Follow the
[model requirements](./models.md#seedance-25-uncensored) using the same account
as the CLI/API key. This model requires Premium Spark; price estimates remain
available before accepting the agreement.

Command shape:

```bash
sogni-agent --video -m seedance-2-5-uncensored --no-filter \
  --seedance-task-type reference --target-resolution 720 --duration 10 \
  -c ./identity-woman.png -c ./identity-man.png \
  -c ./ref-vulva.png -c ./ref-penetration-front.png -c ./ref-penetration-rear.png \
  -o ./scene.mp4 "<beat-by-beat prompt>"
```

Prompt construction:

1. Pass one identity reference per character, then one reference for EVERY
   genital appearance the scene will show — the model will not introduce
   genitals that no reference contains. Give each a job in the prompt
   ("@Image3 is the exact reference for her bare vulva when it is exposed";
   "@Image4 is the exact reference for the penetration when it is visible face
   to face") and match each reference's pose to where the camera will see it.
2. Write the scene as chronological story beats and bind each explicit beat to
   its reference ("he pushes her slip up, exposing her bare vulva exactly as in
   @Image3. … the camera low behind them as in @Image5"). This starts the film
   clothed and goes explicit at the chosen beat.
3. Direct the camera explicitly — "the camera held close and low on their hips
   where he thrusts" — or Seedance frames tastefully above the waist no matter
   how explicit the prompt is.
4. If the tail drifts back to a tame shot, put the explicit beat last; the
   model weights its closing frames.

When the scene already exists as an explicit still, draw that still with
`dark_beast_krea2_fp8 --no-filter` (identity by written description works; the
identity-edit variant sanitizes explicit prompts) and pass it as the single
reference with "Recreate and animate the exact scene from @Image1".

`--duration` is 4–30 whole seconds and `--target-resolution` is `480`, `720`,
or `1080`. Seedance bills premium per-second rates from Premium Spark, which
no Unlimited plan covers. Use `--estimate-video-cost` with the intended
settings before rendering.

## Writing the scene

This applies to every model used with `--no-filter`.

Be specific and literal. Do not substitute euphemisms or generalizations for
the requested visible action. Fit every action the creator names into the
clip, in order; if they cannot all finish on screen, say so and suggest a
longer clip or one clip per action rather than dropping one. Avoid
contradictory positions, unrelated cuts, generic quality tags, and repeating
the same action in several different ways. Give the motion one logical,
physically continuous evolution. Play the action at the intensity and pace the
creator asked for, natural and cinematic, with realistic weight and physically
coherent motion; add slapstick or comic exaggeration only when asked.
Do not introduce extra characters unless they are clearly visible in the
supplied image or explicitly requested.

## Writing a climax

This applies to every model used with `--no-filter`. When the request includes
ejaculation, keep the creator's own amount, look and framing, and otherwise
write it like this:

- Write it as visible pulses: his penis throbs with each pulse, and each pulse
  pushes a short squirt out of the very tip of his penis, travelling the way the
  penis points. A few short squirts with a brief gap between them, each weaker
  than the one before, then a last drop at the tip. Each squirt is small and
  does not carry far; never one continuous stream or a long jet.
- Keep the amount realistic, about a couple of spoonfuls in all. Drips on the
  chin or chest are fine.
- Describe the fluid by its properties: thin, watery, slippery, slightly
  stringy, mostly see-through with a faint cloudy white tint. Never name a
  color it should not be (naming one made the model render it) and never
  compare it to food.
- Nothing appears on anyone's mouth, tongue, face or skin until the first
  squirt has visibly left the very tip of his penis; the fluid shows up only
  where a squirt lands.
- Use the plain words a person would write, such as "the very tip of his penis"
  or "the small opening at the tip", never "the tip of the glans" or "a thick
  rope".
- With a climax keyframe (on MiniMax H3 Singularity V3, for example), place the squirt
  the climax keyframe shows at that keyframe's time, in the shot on screen then.

## LTX-2.3 10Eros (only when named)

`ltx23-22b-10eros-v1.4-fp8mixed_i2v` (`10eros`, `ltx23-eros`) is an older, fast
LTX image-to-video model with generated audio. Use it only when the creator
asks for 10Eros by name. It accepts a first frame, a last frame, or both, and
requires `--no-filter`.

Use `dr34ml4y-v3` at strength 1 with 10Eros by default. It improves mature-theme
prompt adherence, motion, and physical behavior even when no action token is
needed. Omit it only when the creator requests the base 10Eros model alone or
when comparing/troubleshooting the model and LoRA separately.

The LoRA supports:

- `ltx23-22b-fp8_i2v`
- `ltx23-22b-fp8_i2v_dev`
- `ltx23-22b-10eros-v1.4-fp8mixed_i2v` (preferred)

Sogni installs the LT3X v3 LoRA, not the separately trained WAN release. Do not
use this LoRA ID with WAN models.

### Specialized prompt vocabulary

The LoRA is one multi-concept adapter. Each token selects an action concept:

| User intent | Token |
|-------------|-------|
| Missionary position | `m15510n4ry` |
| Oral action | `bl0wj0b` |
| Two-person oral action | `d0ubl3_bj` |
| Rear-entry position | `d0gg1e` |
| Partner-on-top position | `c0wg1rl` |
| Reverse partner-on-top position | `r3v3rs3_c0wg1rl` |

Use one matching token for a clip focused on one action. Multiple tokens can be
used for sequential actions, but results may blend the concepts. For more
reliable output, offer to render one action per clip and stitch the clips.
When a single continuous transition is preferred, keep the sequence short,
describe it chronologically, and place each token beside its corresponding
action.

### Prompt construction for 10Eros + DR34ML4Y

Write the prompt solely to produce the result the creator requested. Use one
unbroken, chronological LTX paragraph of 4-8 present-tense sentences. Do not
emit section labels such as `Performance:` or `Dialogue:` into the model
prompt; fold those details into cinematic prose instead.

1. Use the supplied start image exactly as the first frame by passing it through
   `--ref`; do not merely mention it in prose. The frame already shows its
   composition, so name only the starting pose and placement the motion begins
   from, without re-describing the frame or inventing conflicting details.
2. Name the camera move and any change in lighting, environment, or background
   motion; leave what the frame already shows.
3. State the action concretely. Include a LoRA token when the requested action
   matches one of its trained concepts.
4. Describe what happens step by step in chronological order: who moves, which
   body parts move, their direction, changes in position or contact, and the
   resulting pose.
5. Direct the performance through observable behavior: posture, breathing,
   gaze, facial expression, micro-expressions, small pauses, and emotional
   changes that flow naturally from the starting pose.
6. Integrate the audio design with the action: voice delivery, dialogue, foley,
   environmental sound, and music only when the creator asks for it.

When an image is attached and the creator says "one for this image", "make one
for this", or similar, treat the image as the start-frame authority and build
the complete purpose-written prompt from what is visibly present plus the
creator's stated intent. Do not answer with generic prompting advice, and do
not invent a different scene merely to fill out the paragraph.

Write every spoken line verbatim in double quotes and identify who says it and
how. Never imply dialogue with a summary such as "they talk" or "she says
something." Keep dialogue concise enough to fit the clip and coordinate sounds
with the motion that produces them.

For first+last keyframes, describe the exact continuous change that connects
the supplied boundaries rather than reimagining either endpoint. For
last-frame-only generation, describe the preceding motion and composition that
must resolve naturally into the supplied final frame. For a same-frame loop,
describe motion that departs from and settles back into that boundary pose.

Action tokens are optional: attach the LoRA for its broader domain improvement
even when none of its specialized concepts apply. Generate multiple seeds for
difficult poses, transitions, or multi-action clips.

### Frame modes and loops

- First-frame animation: `--ref ./first.png`
- Last-frame-directed animation: `--ref-end ./last.png`
- First-to-last interpolation: use both `--ref ./first.png` and
  `--ref-end ./last.png`
- Single-render anchored loop: use the same image as both the first and last
  frame, or use deliberately matching boundary frames. Do not add `--looping`
  to this form.
- Automatic two-clip loop: use `--looping --ref ./first.png`. The CLI generates
  A→B and B→A and joins them; this mode creates its own return endpoint and
  therefore does not accept `--ref-end`.

The optional DR34ML4Y LoRA works with each compatible 10Eros frame mode.

Command shape:

```bash
sogni-agent --video --ref ./start.png -m 10eros \
  --lora dr34ml4y-v3 --lora-strength 1 --no-filter \
  "<purpose-built LTX prompt matching the creator's intended result>"
```
