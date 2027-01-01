// AlemonX runs this entry in a private working directory, never via the
// project's app script (which can launch a real adapter or a supervisor).
import { join, relative } from 'node:path';
import { readFileSync, existsSync } from 'node:fs';

async function startSandbox() {
  const project = process.env.ALEMON_TEST_PROJECT;

  if (!project || !process.env.ALEMON_SANDBOX_ID || project === process.cwd()) { throw Error('缺少独立测试目录'); }
  process.env.CFG_PATH = 'alemon.config.yaml';
  process.env.ALEMON_RUNTIME_KIND = 'sandbox';
  for (const name of ['login', 'platform', 'serverPort', 'url', 'input', 'output', '__ALEMON_DIRECT_SOCK']) {
    Reflect.deleteProperty(process.env, name);
  }
  process.stdin.resume();
  process.stdin.once('end', () => process.exit(0));
  const pkg = JSON.parse(readFileSync(join(project, 'package.json'), 'utf8'));
  const input = typeof pkg.main === 'string' && existsSync(join(project, pkg.main)) ? relative(process.cwd(), join(project, pkg.main)) : '';
  const { start } = await import('./index.js');

  start({ input, port: 0, serverPort: 0, autoPort: false, login: '', platform: '' });
}
void startSandbox().catch(() => process.exit(1));
