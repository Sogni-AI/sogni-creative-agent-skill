import { execFileSync } from 'node:child_process';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

test('microdrama shot sheets and offline Studio archives', () => {
  execFileSync('python3', ['-B', 'test/microdrama.py'], { encoding: 'utf8' });
});

test('Studio can extract one self-contained writing and staging section', () => {
  const guide = readFileSync(new URL('../references/microdrama.md', import.meta.url), 'utf8');
  const parts = guide.split(/<!-- studio:storytelling:(start|end) -->/);
  assert.equal(parts.length, 5);
  const [, start, story, end] = parts;
  assert.equal(start, 'start');
  assert.equal(end, 'end');
  assert.match(story, /^## Earn the ending$/m);
  assert.match(story, /^## Stage the action$/m);
  assert.doesNotMatch(story, /`|\]\(|<!--/);
  assert.ok(story.trim().length <= 3000);
});
