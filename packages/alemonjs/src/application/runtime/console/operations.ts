import { healthStatus, safeMode } from '../health.js';
import { safeRollback } from './packages.js';
import { observationPanel, reviewObservations } from './observation.js';

import { pendingPhase } from '../load-modules/upgrade-guard.js';
import { getRuntimeApp } from '../store.js';
import { unloadAppPackage } from '../load-modules/loadChild.js';
import { installed } from '../load-modules/managed.js';
import { updateOne } from './updates.js';
import { evaluateAccess, getAccessTarget } from '../../../common/access-policy.js';
import { getConfig } from '../../../common/config.js';
import { schedulePanel, controlSchedule } from '../schedule-store.js';
import { configureApp, settings } from './settings.js';
import { check, ConsoleError } from './storage.js';
import { backup, history, differences, restore } from './backups.js';
import { commands, editCommand } from './commands.js';
import { updateBatch, updateList, updatePolicy, inspectUpdate } from './updates.js';
import { policies, savePolicy } from './operations-policy.js';
import { alertHistory, inspectAlerts, notify } from './alerts.js';
import { deliveryWindow, maintained } from './traffic.js';
import { recordLog } from '../../../common/recent-logs.js';

export async function readOperations(input) {
  const rules = policies();

  switch (input.page) {
    case 'updates':
      return {
        health: healthStatus(),
        items: updateList().map(row => ({ ...row, phase: pendingPhase(row.name) })),
        results: lastResults,
        observations: observationPanel()
      };
    case 'inspect':
      return await inspectUpdate(input.name, input.branch);
    case 'scope': {
      const s = settings();

      return { items: s.apps.map(a => ({ name: a.name, access: s.data.apps?.[a.name]?.access ?? {} })), global: s.data.processor?.access };
    }
    case 'probe': {
      const target = input.target;

      check(target && ['private', 'channel'].includes(target.scope), '请选择群聊或私聊');
      check(
        settings().apps.some(a => a.name === input.name),
        '插件不在配置中'
      );
      const normalized = getAccessTarget(target.scope === 'private' ? 'private.message.create' : 'message.create', {
        Platform: target.platform,
        BotId: target.botId,
        UserId: target.userId,
        ChannelId: target.channelId
      });

      return evaluateAccess(getConfig().value, normalized, input.name, !!input.checkMention);
    }
    case 'commands':
      return commands(input.text);
    case 'backups':
      return { items: history(), hour: rules.backupHour };
    case 'diff':
      return differences(input.id);
    case 'traffic':
      return { rule: rules.traffic, active: !!maintained(rules.traffic), window: deliveryWindow() };
    case 'alerts':
      return { rule: rules.alerts ? { ...rules.alerts, webhook: '', configured: !!rules.alerts.webhook } : undefined, events: alertHistory() };
    case 'tasks':
      return schedulePanel();
    default:
      throw new ConsoleError('未知管理页面');
  }
}
function number(value: unknown, max = 86400000) {
  check(typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value <= max, '数值超出允许范围');

  return value;
}
function flag(value: unknown) {
  check(typeof value === 'boolean', '必须使用开关');

  return value;
}
function text(value: unknown, max = 200) {
  check(typeof value === 'string' && value.length <= max, '文本过长或类型无效');

  return value.trim();
}
let lastResults: Awaited<ReturnType<typeof updateBatch>> = [];

async function applyBatch(items, auto = false, config = settings()) {
  lastResults = await updateBatch(items, auto, config);
  config.authorize?.();
  for (const r of lastResults) { if (!r.ok && policies().alerts) { await notify(policies().alerts, 'update/' + r.name, r.name + ' 更新失败 · ' + r.result); } }

  return lastResults;
}
export async function writeOperations(input, s: ReturnType<typeof settings>, actor: string) {
  switch (input.op) {
    case 'safe-rollback':
      check(safeMode(), '仅限安全模式', 403);

      return safeRollback(input.name);
    case 'resume-service':
      check(safeMode() && process.connected && process.env.ALEMON_GUARDED === '1', '仅限守护安全模式', 403);
      setTimeout(() => {
        try {
          s.authorize?.();
        } catch {
          return;
        }
        process.send?.({ type: 'alemon.resume' }, () => {});
      }, 500);

      return;
    case 'update-rule':
      return updatePolicy(input);
    case 'batch':
      return await applyBatch(input.items, false, s);
    case 'scope':
      check(getConfig().value.apps === getConfig().storedValue.apps, '启动参数覆盖了插件设置');
      configureApp(s, input.name, { access: input.access });

      return;
    case 'command':
      return editCommand(input);
    case 'backup':
      return backup('手动备份', actor, s);
    case 'restore':
      return restore(s, input.id, input.path);
    case 'backup-hour':
      check(Number.isInteger(input.hour) && input.hour >= -1 && input.hour < 24, '请选择小时');
      savePolicy({ backupHour: input.hour });

      return;
    case 'task':
      check(controlSchedule(input.id, input.mode, input.ms), '任务不存在、正在执行或操作无效', 409);

      return;
    case 'traffic': {
      const t = input.rule;

      check(t && (!t.app || s.apps.some(a => a.name === t.app)) && (!t.end || t.start < t.end), '检查插件和维护起止时间');
      savePolicy({
        traffic: {
          maintenance: flag(t.maintenance),
          app: text(t.app),
          platform: text(t.platform),
          bot: text(t.bot),
          note: text(t.note, 500),
          start: number(t.start, 8640000000000000),
          end: number(t.end, 8640000000000000),
          exempt: flag(t.exempt),
          loop: flag(t.loop),
          sender: number(t.sender),
          group: number(t.group),
          concurrent: number(t.concurrent),
          duplicate: number(t.duplicate),
          queue: number(t.queue, 10000),
          spacing: number(t.spacing, 60000),
          memory: number(t.memory)
        }
      });

      return;
    }
    case 'alerts': {
      const t = input.rule;

      check(t, '缺少告警规则');
      const webhook = t.clear ? '' : text(t.webhook, 2048) || policies().alerts?.webhook || '';

      if (webhook) {
        check(URL.canParse(webhook), 'Webhook 地址无效');
        const url = new URL(webhook);

        check(
          !url.username && !url.password && (url.protocol === 'https:' || (url.protocol === 'http:' && ['127.0.0.1', 'localhost'].includes(url.hostname))),
          'Webhook 需要 HTTPS 或本机地址'
        );
      }
      check(!!t.bot === !!t.destination, '请同时填写发送账号和目标');
      savePolicy({
        alerts: {
          protectUpdates: flag(t.protectUpdates ?? false),
          offline: number(t.offline),
          errors: number(t.errors),
          memory: number(t.memory),
          disk: number(t.disk),
          failures: number(t.failures, 100),
          backlog: number(t.backlog),
          reconnect: flag(t.reconnect),
          pause: flag(t.pause),
          channel: flag(t.channel),
          bot: text(t.bot),
          destination: text(t.destination),
          webhook
        }
      });

      return;
    }
    default:
      throw new ConsoleError('未知管理操作');
  }
}

let timer: ReturnType<typeof setInterval>;
let lastHour = '';

export async function runOperations(now = new Date()) {
  const rules = policies();
  const hour = now.getHours();
  const key = now.toDateString() + '-' + hour;

  if (lastHour !== key) {
    lastHour = key;
    if (hour === rules.backupHour) { backup('定时备份', '系统'); }
    const items = rules.updates.filter(r => !r.locked && r.hour === hour);

    if (items.length) { await applyBatch(items, true); }
  }
  await reviewObservations(async (name, row) => {
    const current = installed().find(p => p.name === name);

    if (current?.active.revision !== row.revision || getRuntimeApp(name)?.status !== 'ready') { return '版本已变化或已停用'; }
    if (rules.alerts) { await notify(rules.alerts, 'observation/' + name, name + ' 更新后异常 ' + row.failed + '/' + row.calls); }
    if (!rules.alerts?.protectUpdates) { return '异常，等待人工处理'; }
    if (row.safe && row.previous && !rules.updates.some(r => r.name === name && r.locked)) {
      try {
        await updateOne({ name, rollback: true, version: row.previous });

        return '已回退';
      } catch {
        /* pause if rollback was unavailable */
      }
    }
    await unloadAppPackage(name);

    return '已隔离';
  });
  await inspectAlerts();
}
export function startOperations(exclusive: (job: () => Promise<void>) => Promise<void>) {
  if (timer) { return; }
  lastHour = new Date().toDateString() + '-' + new Date().getHours();
  timer = setInterval(() => void exclusive(() => runOperations()).catch(() => recordLog('error', ['运行管理巡检失败'], '系统')), 15000);
  timer.unref();
}
export function stopOperations() {
  clearInterval(timer);
  timer = undefined;
}
