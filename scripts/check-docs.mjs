// Check the working tree, including new guides that have not been staged yet.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';

process.chdir(fileURLToPath(new URL('../', import.meta.url)));
const files = new Set(execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard', '--'], { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 }).split('\0').filter(Boolean));
const docs = new Map();
const links = [];
function fail(message) {
  console.error(message);
  process.exitCode = 1;
}
const deleted = execFileSync('git', ['ls-files', '-dz'], { encoding: 'utf8' });
for (const file of deleted.split('\0')) files.delete(file);
for (const file of files) {
  if (!/\.(md|markdown|mdx)$/i.test(file)) continue;
  const anchors = new Set();
  docs.set(file, anchors);
  let fence;
  const lines = readFileSync(file, 'utf8').split(/\r?\n/);
  for (const [i, line] of lines.entries()) {
    const marker = line.match(/^ {0,3}(`{3,}|~{3,})/)?.[1];
    if (fence) {
      if (marker?.startsWith(fence) && line.trim() === marker) fence = undefined;
      continue;
    }
    if (marker) {
      fence = marker;
      continue;
    }
    const heading = line.match(/^#{1,6}\s+(.+)/)?.[1];
    if (heading) {
      const base = heading.trim().toLowerCase().replace(/\[([^\]]*)\]\([^)]+\)/g, '$1').replace(/[^\p{L}\p{M}\p{N} _-]/gu, '').replaceAll(' ', '-');
      let slug = base;
      for (let n = 1; anchors.has(slug); n++) slug = base + '-' + n;
      anchors.add(slug);
    }
    const content = line.replace(/`[^`]+`/g, '');
    for (const match of content.matchAll(/<a\s+(?:name|id)=["']([^"']+)/gi)) anchors.add(match[1]);
    for (const match of content.matchAll(/(?:\]\(<?|(?:href|src)=["']|^\[[^\]]+\]:\s+)([^\s"')>]+)/gi)) {
      const href = match[1].replace(/^https:\/\/github\.com\/lemonade-lab\/alemonjs\/(?:blob|tree)\/main\//, '/');
      if (!/^(?:[a-z][\w+.-]*:|\/\/)/i.test(href)) links.push({ file, line: i + 1, href });
    }
  }
  if (fence) fail(file + ': 未闭合代码块');
}
for (const { file, line, href } of links) {
  const [path, anchor] = decodeURIComponent(href).split('#');
  const local = path.split('?')[0];
  const target = local ? normalize(local.startsWith('/') ? local.slice(1) : join(dirname(file), local)).replace(/\/$/, '') : file;
  const exists = files.has(target) || target === '.' || [...files].some(name => name.startsWith(target + '/'));
  if (!exists || (anchor && docs.has(target) && !docs.get(target).has(anchor))) fail(file + ':' + line + ' → ' + href);
}
console.log(docs.size + ' 篇文档，' + links.length + ' 个本地链接');
