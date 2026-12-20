/**
 * Copy the canonical deep-dive references into the self-contained Hermes Hub
 * skill bundle. SKILL.md stays Hermes-specific and is maintained separately.
 */
import { copyFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = dirname(dirname(fileURLToPath(import.meta.url)));
const destination = join(
  repoRoot,
  '.agents',
  'skills',
  'sogni-creative-agent-skill',
  'references',
);

const referenceFiles = [
  'h3-video-loras.md',
  'hosted-api.md',
  'image-prompting.md',
  'interactive-worlds.md',
  'krea2-loras.md',
  'long-jobs-and-queues.md',
  'loop-maker.md',
  'microdrama.md',
  'microdrama-board.html',
  'microdrama-example.json',
  'microdrama-handoff.md',
  'microdrama-studio.py',
  'models.md',
  'object-selection.md',
  'personas-memory.md',
  'personal-loras.md',
  'private-mature-video.md',
  'seamless-tiling.md',
  'video-editing.md',
  'video-prompting.md',
];

mkdirSync(destination, { recursive: true });
for (const filename of referenceFiles) {
  copyFileSync(join(repoRoot, 'references', filename), join(destination, filename));
}

console.log(`Synced ${referenceFiles.length} Hermes skill references.`);
