---
name: image_generation
description: Text-to-image synthesis — prefer Seedream 5.5 Standard / GPT Image 2.6 (Premium Spark) or Krea 2 Turbo / FLUX 3 Image Klein (Supernet); also supports Dark Beast Krea 2, Z-Image, FLUX.1 Schnell, Chroma, and Qwen when requested.
always_loaded: false
tool_names:
  - generate_image
---

# Image generation

Text-to-image synthesis on Sogni. Honor any model the user names and their budget. When no model is named, prefer **Krea 2 Turbo** (hosted `krea-2-turbo`; CLI `-m krea2_turbo_fp8_scaled`) or **FLUX 3 Image Klein** (hosted `flux-3-klein`; CLI `-m flux3_image_klein_sd_int8_convrot`) on Sogni Unlimited / Supernet, or modern Premium vendor models (**Seedream 5.5 Standard** `seedream-5-5`, `gpt-image-2.6-flare`, `gpt-image-2.6-sunburst`) for flagship prompt adherence, typography, and multi-reference consistency (especially when not on Unlimited — quote and briefly explain Premium Spark cost before an unrequested paid upgrade). Preserve `generate_image`'s schema omission rule unless overriding the host default. Avoid routing new general work to older Qwen Image, Z-Image, or SDXL models unless requested. Also supports Dark Beast Krea 2, FLUX.1 Schnell, Chroma, and Seedream 5.0 Pro / 5.5 Uncensored when explicitly requested. Use when the user wants a new image generated from a prompt with no source asset.

## Tools

- `generate_image {prompt, ...}` — produce one or more images from text.

## Prompting

- Use natural-language descriptions (subject, setting, composition, lighting, style) for Krea 2, Z-Image, FLUX.1 Schnell, Chroma, and Qwen rather than keyword lists.
- Krea 2 favors long, detailed prompts but also handles short ones; to render text in the image, wrap the exact words in quotes (e.g. a sign reading "OPEN").
- Use hosted `dark-beast-krea2` (CLI `-m dark_beast_krea2_fp8 --no-filter`) when the user explicitly requests Dark Beast Krea 2 or the uncensored community Krea 2 fine-tune, or asks for permitted NSFW, horror, or sexy stills (respecting the user's filter preference): GPT Image's OpenAI safety system refuses gore on a real person's likeness and sexualized content.
- FLUX 3 Image Klein (`-m flux3_image_klein_sd_int8_convrot`; hosted selector `flux-3-klein`) works best with a full scene caption. Its guidance is fixed at 1, so a negative prompt has no effect.
- Seedream uses filtered 5.5 (`seedream-5-5`). Seedream 5.0 Pro uses `seedream-5-0-pro`. Both accept up to ten reference images with the content filter on and require Premium Spark. Only Uncensored models require the likeness agreement.
- Seedream 5.0 Pro Uncensored (`-m seedream-5-0-pro-uncensored`, the same hosted selector) is used only when the user asks for it or for uncensored Seedream output. It renders 921,600-4,194,304 pixels up to 16:1 (default 1536x1536) and takes no seed, steps, guidance, LoRAs, or negative prompt. It shares the Seedance 2.5 Uncensored likeness agreement: on error 4103, tell the user to accept it in the Sogni app and do not retry.
- Seedream 5.5 Uncensored (`-m seedream-5-5-uncensored`, the same hosted selector) is used only when the user names Seedream 5.5 ("Seedream 5.5", "Seedream 5.5 Uncensored" or "Seedream 5.5 Spicy"); "Seedream Uncensored" and the other 5.0 Pro names stay on 5.0 Pro. It renders 921,600-8,294,400 pixels up to 16:1 (default 1536x1536; 4K supported), takes the same inputs as 5.0 Pro, and shares the same agreement and 4103 handling.
- Hosted chat applies model-specific prompt shaping; the direct CLI applies none, so write the prompt in the model's own form (`references/image-prompting.md`). Either way, pass the user's intent faithfully and avoid empty quality-booster spam.

## Constraints

- For persona-driven requests, defer to `image_editing` — personas must be conditioned on reference photos, never generated from scratch.
