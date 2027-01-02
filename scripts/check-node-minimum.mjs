import assert from 'node:assert/strict';
import { globSync, readFileSync } from 'node:fs';
import process from 'node:process';

const minimum = readFileSync('.nvmrc', 'utf8').trim();
assert.equal(process.versions.node, minimum, 'Run the minimum-version suite with the exact Node.js version in .nvmrc');
const manifest = file => JSON.parse(readFileSync(file, 'utf8'));
const root = manifest('package.json');
const patterns = [...root.workspaces, 'packages-cl/create-alemonjs/template/*'].map(pattern => pattern + '/package.json');
const files = ['package.json', ...globSync(patterns)];
const nodeTypes = root.devDependencies['@types/node'];
assert.equal(nodeTypes.split('.')[0], '^' + minimum.split('.')[0], 'Match @types/node to the supported Node.js major');
assert.match(root.devDependencies.lerna, /^\d+\.\d+\.\d+$/, 'Pin Lerna to an exact tested version');
for (const file of files) {
  const pkg = manifest(file);
  assert.equal(pkg.engines?.node, '>=' + minimum, file + ' engines.node');
  for (const group of [pkg.dependencies, pkg.devDependencies]) {
    if (group?.['@types/node']) assert.equal(group['@types/node'], nodeTypes, file + ' @types/node');
  }
}
process.stdout.write(`Node.js ${minimum}: checked ${files.length} manifests\n`);
