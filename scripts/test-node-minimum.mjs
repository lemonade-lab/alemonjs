import { execFileSync } from 'node:child_process';
import { globSync } from 'node:fs';
import process from 'node:process';

// Forked tests change their working directory. Resolve the loader before forking.
const loader = import.meta.resolve('tsx');
for (const [pattern, setup] of [
  ['packages/alemonjs/tests/*.test.mjs', []],
  ['tests/platforms/*.test.mjs', ['--import', './tests/platforms/setup.mjs']]
]) {
  const files = globSync(pattern).sort();
  if (!files.length) throw new Error('No tests found for ' + pattern);
  execFileSync(process.execPath, ['--import', loader, ...setup, '--test', '--test-concurrency=3', ...files], { stdio: 'inherit' });
}
