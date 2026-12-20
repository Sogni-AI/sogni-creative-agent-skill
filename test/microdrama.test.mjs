import { execFileSync } from 'node:child_process';
import { test } from 'node:test';

test('microdrama shot sheets and offline Studio archives', () => {
  execFileSync('python3', ['-B', 'test/microdrama.py'], { encoding: 'utf8' });
});
