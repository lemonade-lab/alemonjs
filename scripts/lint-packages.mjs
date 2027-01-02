// Type-aware linting retains a TypeScript program for each workspace. Release
// those programs between batches so the whole tree fits in Node's default heap.
import { spawnSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { fileURLToPath, URL } from 'node:url';
import process from 'node:process';

const cli = fileURLToPath(new URL('bin/eslint.js', import.meta.resolve('eslint/package.json')));
const entries = readdirSync('packages').sort().map(name => 'packages/' + name);
const size = 5;
for (let offset = 0; offset < entries.length; offset += size) {
  const batch = entries.slice(offset, offset + size);
  const args = [cli, ...batch, '--ext', '.ts,.tsx,.js', '--max-warnings=0', ...process.argv.slice(2)];
  const result = spawnSync(process.execPath, args, { stdio: 'inherit' });
  if (result.error) throw result.error;
  if (result.signal) throw new Error('ESLint terminated by ' + result.signal);
  if (result.status) process.exitCode = Math.max(process.exitCode || 0, result.status);
}
