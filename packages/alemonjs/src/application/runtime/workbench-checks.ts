import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { readFile, mkdtemp, rm } from 'node:fs/promises';
import { networkInterfaces, tmpdir } from 'node:os';
import { join } from 'node:path';
import { connect } from 'node:net';
import { promisify } from 'node:util';
import { getRuntimeCore } from './store.js';
import { schedulePanel } from './schedule-store.js';
import { workbenchAccounts } from './console/connections.js';
import { traces } from './console/traces.js';
import { sendAction } from './cbp/processor/actions.js';
import { ResultCode } from '../../common/variable.js';
import type { SubscribeValue } from '../../types/index.js';

type Finding = { plugin: string; kind: string; count: number; detail: string };
export function duplicateChecks() {
  const groups = new Map<string, Finding>();

  function track(plugin: string, kind: string, detail: string, signature: string) {
    const key = JSON.stringify([plugin, kind, detail, signature]);
    const row = groups.get(key) ?? { plugin: plugin.slice(0, 214), kind, detail: detail.slice(0, 120), count: 0 };

    row.count++;
    groups.set(key, row);
  }
  for (const [phase, lists] of Object.entries(getRuntimeCore().storeSubscribeList)) {
    for (const [event, list] of lists) {
      list.forEach((node: { data: SubscribeValue }) => {
        const sub = node.data;

        if (sub.status !== 'paused' && typeof sub.current === 'function') {
          const keys = Object.entries(sub.keys ?? {}).sort(([a], [b]) => a.localeCompare(b));

          track(
            sub.appName || 'main',
            'listener',
            phase + ' · ' + event,
            JSON.stringify(keys) + Function.prototype.toString.call(sub.current)
          );
        }

        return undefined;
      });
    }
  }
  for (const task of schedulePanel().tasks) {
    if (task.status !== 'active' || task.type === 'timeout') {
      continue;
    }
    track(task.appName || 'main', 'schedule', task.type + ' · ' + (task.cron || task.ms + ' ms'), task.label || '');
  }
  const findings = [...groups.values()].filter(row => row.count > 1);

  for (const trace of traces()) {
    const sends = trace.steps.filter(s => s.label === '发送成功回执');

    if (sends.length > 1) {
      findings.push({
        plugin: [...new Set(sends.map(s => s.plugin || '未知'))].join('、').slice(0, 214),
        kind: 'replies',
        detail: trace.id,
        count: sends.length
      });
    }
  }

  return { findings: findings.slice(0, 80), truncated: findings.length > 80 };
}

function reachable(host: string, port: number) {
  return new Promise<boolean>(resolve => {
    const socket = connect({ host, port });
    const end = (ok: boolean) => {
      socket.destroy();
      resolve(ok);
    };

    socket.setTimeout(1200);
    socket
      .once('timeout', () => end(false))
      .once('error', () => end(false))
      .once('connect', () => end(true));
  });
}

// Probe only the framework's own bound HTTP socket, never a caller-provided destination.
export async function containerChecks(port: number, address?: string) {
  const mounts: string[] = [];
  let known = false;
  let container = existsSync('/.dockerenv') || existsSync('/run/.containerenv') || !!process.env.KUBERNETES_SERVICE_HOST;

  if (process.platform === 'linux') {
    try {
      const table = await readFile('/proc/self/mountinfo', 'utf8');

      container ||= /docker\/containers|kubepods|containerd/.test(table);
      for (const line of table.split('\n')) {
        const path = line.split(' ')[4]?.replace(/\\040/g, ' ');

        if (path && path !== '/') {
          mounts.push(path);
        }
      }
      known = true;
    } catch {
      /* Mount information may be restricted. */
    }
  }
  const cwd = process.cwd();
  const mounted = (path: string) => (known ? mounts.some(m => path === m || path.startsWith(m + '/')) : null);
  const addresses = Object.values(networkInterfaces())
    .flat()
    .filter(i => i && !i.internal && i.family === 'IPv4')
    .map(i => i.address)
    .slice(0, 8);
  const local = address === '::' || address === '::1' ? '::1' : address === '0.0.0.0' ? '127.0.0.1' : address;
  const accounts = workbenchAccounts();

  return {
    container,
    addresses,
    port,
    address,
    reachable: port && local ? await reachable(local, port) : null,
    projectMounted: mounted(cwd),
    configMounted: mounted(join(cwd, 'alemon.config.yaml')),
    packagesMounted: mounted(join(cwd, 'packages')),
    accounts: accounts.length,
    offline: accounts.filter(a => a.state === 'offline').length
  };
}

type Target = { botId: string; destination: string; channel: boolean; confirm: boolean };
let testing = false;
let lastSend = 0;

export async function imageChecks(target?: Target) {
  if (testing) {
    throw Error('图片自检正在进行');
  }
  if (
    target
    && (target.confirm !== true
      || typeof target.channel !== 'boolean'
      || ![target.botId, target.destination].every(v => typeof v === 'string' && /^[^\s\p{Cc}]{1,128}$/u.test(v)))
  ) {
    throw Error('请确认测试机器人和发送目标');
  }
  if (target && Date.now() - lastSend < 10000) {
    throw Error('请稍后再试');
  }
  testing = true;
  try {
    let png: Buffer | undefined;
    let canvas = false;
    let font = false;

    try {
      const { createCanvas } = await import('@napi-rs/canvas');
      const surface = createCanvas(320, 96);
      const ctx = surface.getContext('2d');

      ctx.font = '24px sans-serif';
      const glyph = (s: string) => {
        ctx.clearRect(0, 0, 320, 96);
        ctx.fillText(s, 8, 36);

        return Buffer.from(ctx.getImageData(0, 0, 64, 64).data);
      };

      for (const family of [
        'Noto Sans CJK SC',
        'Microsoft YaHei',
        'PingFang SC',
        'Hiragino Sans GB',
        'Songti SC',
        'Arial Unicode MS',
        'WenQuanYi Zen Hei',
        'sans-serif'
      ]) {
        ctx.font = '24px "' + family + '"';
        if (!glyph('中').equals(glyph('文'))) {
          font = true;
          break;
        }
      }
      ctx.fillStyle = '#123248';
      ctx.fillRect(0, 0, 320, 96);
      ctx.fillStyle = 'white';
      ctx.fillText('ALemonJS · 图片测试', 22, 55);
      png = await surface.encode('png');
      canvas = png.length > 64;
    } catch {
      /* Report canvas independently from Chromium. */
    }
    const chrome = [
      '/usr/bin/chromium',
      '/usr/bin/chromium-browser',
      '/usr/bin/google-chrome',
      '/opt/google/chrome/chrome',
      '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      '/Applications/Chromium.app/Contents/MacOS/Chromium',
      'C:/Program Files/Google/Chrome/Application/chrome.exe'
    ].find(p => existsSync(p));
    let chromium = chrome ? 'failed' : 'missing';

    if (chrome) {
      const dir = await mkdtemp(join(tmpdir(), 'alemon-image-'));

      try {
        const file = join(dir, 'test.png');

        await promisify(execFile)(
          chrome,
          [
            '--headless',
            '--disable-gpu',
            '--force-device-scale-factor=1',
            '--no-first-run',
            '--disable-background-networking',
            '--disable-extensions',
            '--user-data-dir=' + dir,
            '--window-size=320,96',
            '--screenshot=' + file,
            'data:text/html;charset=utf-8,'
              + encodeURIComponent('<body style="background:#123248;color:white;font:22px sans-serif">ALemonJS · 图片测试</body>')
          ],
          { timeout: 8000, killSignal: 'SIGKILL', maxBuffer: 65536 }
        );
        const shot = await readFile(file);

        if (
          shot.length > 64
          && shot.toString('ascii', 1, 4) === 'PNG'
          && shot.readUInt32BE(16) === 320
          && shot.readUInt32BE(20) === 96
        ) {
          chromium = 'ok';
          png = shot;
        }
      } catch {
        /* Browser errors can contain private paths. */
      } finally {
        await rm(dir, { recursive: true, force: true }).catch(() => undefined);
      }
    }
    let delivery = 'skipped';

    if (target) {
      const matches = workbenchAccounts().filter(a => a.botId === target.botId);

      if (!png) {
        delivery = 'noImage';
      } else if (matches.length !== 1 || !['ready', 'observed'].includes(matches[0].state)) {
        delivery = 'unavailable';
      } else {
        lastSend = Date.now();
        const params = { format: [{ type: 'Image' as const, value: 'base64://' + png.toString('base64') }] };

        try {
          const results = await sendAction(
            target.channel
              ? { action: 'message.send.channel', payload: { ChannelId: target.destination, BotId: target.botId, params } }
              : { action: 'message.send.user', payload: { UserId: target.destination, BotId: target.botId, params } }
          );

          delivery = results.some(r => r.code === ResultCode.Ok) ? 'accepted' : 'unconfirmed';
        } catch {
          delivery = 'unconfirmed';
        }
      }
    }

    return { canvas, font, chromium, bytes: png?.length ?? 0, delivery };
  } finally {
    testing = false;
  }
}
