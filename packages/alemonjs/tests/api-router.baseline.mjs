// Preload only in an isolated soak server. Both variants use the same loader
// and the same module URLs, including the bindings used by the HTTP runtime.
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { resolve } from 'node:path';
import { env } from 'node:process';

const files = new Map();
for (const name of ['snapshot.js', 'discovery.js', 'index.js', 'revision.js']) {
  const url = new URL('../lib/application/api-router/' + name, import.meta.url);
  const source = env.ALEMON_API_BASELINE ? resolve(env.ALEMON_API_BASELINE, name) : url;
  files.set(url.href, readFileSync(source, 'utf8'));
}
registerHooks({
  load(url, context, next) {
    if (!files.has(url)) return next(url, context);
    return { shortCircuit: true, format: 'module', source: files.get(url) };
  }
});
