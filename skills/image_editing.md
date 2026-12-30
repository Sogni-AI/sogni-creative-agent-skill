---
name: image_editing
description: Edit, restore, restyle, refine, upscale, or change the camera angle of an existing image.
always_loaded: false
tool_names:
  - edit_image
  - restore_photo
  - upscale_image
  - apply_style
  - change_angle
  - refine_result
---

# Image editing

Edit, restore, restyle, refine, upscale, or change the camera angle of an existing image. Includes deterministic RTX VSR upscaling and persona-conditioned edits — persona images must always be produced with `edit_image` and reference photos, never via text-to-image.

## Tools

- `edit_image` — instruction-based image editing including persona-reference flows.
- `restore_photo` — AI photo restoration (Krea 2 General Edit V2).
- `upscale_image` — promptless deterministic NVIDIA RTX VSR enlargement through 16K.
- `apply_style` — artistic style transfer.
- `change_angle` — camera-angle synthesis over an existing subject.
- `refine_result` — iterative refinement of a prior result in the session.

## Constraints

- Persona images must always be produced with `edit_image` and a reference photo — never invoke `generate_image` for persona output.
- Krea 2 Edit V2 splits into Identity vs General models (all 8 steps, guidance 1, 1-2 context images, 512-2048 px): `-m krea2_identity_edit_v2` (refBoost 2: person restaging, poses, lighting, outfits, character sheets, 2-ref scene+person), `-m krea2_general_edit_v2` (refBoost 4: instruction-based edits — removals, recolors, relight, background/season swap, restyle, product shots), `-m dark_beast_krea2_identity_edit_v2` (refBoost 2: uncensored identity restaging, horror, character sheets), and `-m dark_beast_krea2_general_edit_v2` (refBoost 4: uncensored instruction edits, clothing removal, dark restyling). Active v1.2 siblings `-m krea2_identity_edit_v1_2` and `-m dark_beast_krea2_identity_edit_v1_2` (10 steps, refBoost 4, guidance 1) remain strong choices alongside V2 — prefer or retry with v1.2 for directional relighting, tighter framing retention, or Dark Beast object-in-hand and removal edits.
- Choose the edit model from what the request means, never from keywords; an explicitly requested model always wins. A person or character whose likeness must hold: `krea2_identity_edit_v2` (hosted `krea-identity-edit-v2`; active v1.2 sibling `krea2_identity_edit_v1_2` / `krea-identity-edit`). General instruction edits (removals, recolors, relight, background/season swap, restyle, product shots): `krea2_general_edit_v2` (hosted `krea-general-edit-v2`). Type, logos, posters and other graphic design: `flux3_image_klein_sd_int8_convrot` (hosted `flux-3-klein`). NSFW: `dark_beast_krea2_identity_edit_v2` / `dark_beast_krea2_general_edit_v2` (hosted `dark-beast-krea2-identity-edit-v2` / `dark-beast-krea2-general-edit-v2`; active v1.2 sibling `dark_beast_krea2_identity_edit_v1_2` / `dark-beast-krea2-identity-edit`). The best result when the user has Premium Spark or asks for top quality: `gpt-image-2.6-sunburst` (or `gpt-image-2.6-flare` for faster GPT Image edits; `seedream-5-5` for Seedream 5.5 Standard). Never choose Qwen Image Edit, an older model, unless the user names it.
- Seedream uses filtered 5.5 (`seedream-5-5`). Seedream 5.0 Pro uses `seedream-5-0-pro`. Both accept up to ten reference images with the content filter on and require Premium Spark. Only Uncensored models require the likeness agreement.
- GPT Image 2, 2.5, and 2.6 support up to 16 context images, FLUX 3 Image Klein (`flux3_image_klein_sd_int8_convrot`, hosted `flux-3-klein`) supports up to 10, Seedream 5.0 Pro Uncensored (`seedream-5-0-pro-uncensored`, only when the user asks for it; it shares the Seedance 2.5 Uncensored likeness agreement) and Seedream 5.5 Uncensored (`seedream-5-5-uncensored`, only when the user names Seedream 5.5; same agreement) support up to 10, Krea identity edit models support up to 2, and the older Qwen Image Edit up to 3.
- `refine_result` acts on a prior generation in the session; do not call it before any image has been produced or uploaded.
- Use `upscale_image` when the user only wants a larger, higher-resolution copy. It takes one source image plus an optional 2x/3x/4x scale or target longest edge. Both 8px-aligned output edges must remain within 512-15360px; use 7680 for 8K or 15360 for 16K. Targets above 7680px return JPG. If a scale leaves the short edge below 512px, retry with the minimum target longest edge reported by the tool. Never stretch the image, invent a prompt, or substitute `restore_photo`, `refine_result`, or `edit_image` for a pure upscale.
- For source-preserving style edits such as "anime version of this image", "keep everything the same", or requests that preserve pose, clothing, background, framing, or composition, use image editing with the provided image as context. Do not switch to photobooth/face-transfer just because the user asks to preserve the face.
- Photobooth/face-transfer is for generating a new portrait from a face reference. It is not full-image editing and may change pose, clothing, background, framing, and composition.

Split one original with `sogni-agent --decompose-image FILE --layers 6 --quote`. Use 1024 by default or `--bucket 512` for a draft. Ordered part lists, boxes and PNG export are documented in references/models.md.
