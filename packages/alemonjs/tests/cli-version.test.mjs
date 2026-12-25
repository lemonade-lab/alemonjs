import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

test('both CLI aliases report the installed framework version outside the package directory', () => {
  const root = new URL('../', import.meta.url);
  const pkg = JSON.parse(readFileSync(new URL('package.json', root), 'utf8'));
  for (const name of ['alemonjs', 'alemonc']) {
    const output = execFileSync(process.execPath, [fileURLToPath(new URL(pkg.bin[name], root)), '--version'], {
      cwd: new URL('tests/', root),
      encoding: 'utf8'
    });
    assert.equal(output.trim(), pkg.version, name);
  }
});
