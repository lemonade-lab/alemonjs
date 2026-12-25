import { setTimeout as sleep } from 'node:timers/promises';
import { avatarSource } from './avatar.js';
import { AsyncLocalStorage } from 'node:async_hooks';
import type { Predicate, Workflow, WorkflowContext, FlowSample, FlowReport, Operation } from '../../../types/workflow.js';
import type { Events, EventKeys } from '../../../types/index.js';
import { getAccessTarget, evaluateAccess } from '../../../common/access-policy.js';
import { getConfigValue } from '../../../common/config.js';
import { matchIn } from '../../../common/utils.js';
import { runtimeScope } from '../../../common/runtime-scope.js';
import { ResultCode } from '../../../common/variable.js';
import { logger } from '../../../common/logger.js';
import { withAppContext } from '../app-context.js';
import { mentionReplayTargets } from '../event-access.js';
import { Format } from '../../format/message-format.js';
import { MessageDirect } from '../../format/message-api.js';
import { useMessage } from '../../hooks/message.js';
import { resolveValues } from './variables.js';
import { step } from './diagnostics.js';
import { composeBlocks } from './blocks.js';
import { check, ConsoleError } from './storage.js';
import { activeFlows, watchSchedule, capabilities, destination, field, flows, validateFlow, outputText, operations } from './workflow-store.js';

type Message = Events['message.create' | 'private.message.create'];
const history: FlowReport[] = [];
const waiting = new Map<AbortController, Workflow>();

const pendingReports = new Map<AbortController, FlowReport>();

function isCurrent(w: Workflow) {
  const current = flows().find(n => n.id === w.id);

  return current?.enabled && JSON.stringify(current) === JSON.stringify(w);
}
export function cancelPending() {
  for (const [controller, w] of waiting) {
    if (!isCurrent(w)) {
      controller.abort();
    }
  }
}

const executing = new AsyncLocalStorage<boolean>();
let running = 0;

export function recentFlows() {
  return [...pendingReports.values(), ...history].slice(0, 100);
}
const hhmm = (date: Date) => date.toTimeString().slice(0, 5);

function matches(w: Workflow, text: string, date: Date) {
  const t = w.trigger;

  if (t.kind === 'timer') {
    return t.days.includes(date.getDay()) && t.at === hhmm(date);
  }

  if (t.kind !== 'message') {
    return true;
  }

  return t.match === 'exact' ? text.trim() === t.text : t.match === 'prefix' ? text.trim().startsWith(t.text) : text.includes(t.text);
}
function compare(c: Predicate, v: string) {
  switch (c.operator) {
    case 'eq':
      return v === c.value;
    case 'ne':
      return v !== c.value;
    case 'prefix':
      return v.startsWith(c.value);
    case 'contains':
      return v.includes(c.value);
    case 'gt':
    case 'lt':
      return (
        !!v.trim() &&
        !!c.value.trim() &&
        Number.isFinite(Number(v)) &&
        Number.isFinite(Number(c.value)) &&
        (c.operator === 'gt' ? Number(v) > Number(c.value) : Number(v) < Number(c.value))
      );
  }
}
const timerContext = (w: Workflow, date: Date): WorkflowContext => {
  if (w.trigger.kind !== 'timer') {
    throw Error();
  }

  return { ...w.trigger.target, trigger: 'timer', text: '', userId: '', userName: '', master: false, mention: false, time: hhmm(date) };
};

async function execute(
  w: Workflow,
  c: WorkflowContext,
  date: Date,
  dry: boolean,
  event?: Message,
  examples: Record<string, string> = {},
  avatar?: string,
  trace?: object
): Promise<FlowReport> {
  const report: FlowReport = { id: w.id, name: w.name, time: Date.now(), status: 'success', steps: [] };
  let start = performance.now();
  const portrait = avatarSource(avatar, !dry);
  let slept = 0;
  const source = event ?? trace;
  let result = '';
  const preview = dry ? { remaining: 12 * 1024 * 1024 } : undefined;
  const outputs: Record<string, string> = {};
  const values = () => {
    const vars: Record<string, string> = {
      ...Object.fromEntries(
        Object.entries(c)
          .filter(([key]) => key !== 'payload')
          .map(([k, v]) => [k, String(v)])
      ),
      ...outputs,
      ...Object.fromEntries(Object.entries(c.payload ?? {}).map(([key, v]) => ['payload.' + key, String(v)])),
      'member.name': c.userName,
      'member.id': c.userId,
      result,
      'user.name': c.userName || c.userId || '访客',
      'user.id': c.userId,
      'bot.id': c.botId,
      'message.text': c.text,
      'time.date': date.toLocaleDateString('zh-CN')
    };

    if (result.trimStart().startsWith('{')) {
      try {
        for (const [key, value] of Object.entries(JSON.parse(result))) {
          if (/^[\w-]{1,64}$/.test(key) && ['string', 'number', 'boolean'].includes(typeof value)) {
            vars['result.' + key] = String(value);
          }
        }
      } catch {
        /* A plain string is still available as result. */
      }
    }

    return vars;
  };

  const record = (title: string, detail: string, status: 'ok' | 'skip' | 'error' = 'ok', app?: string) => {
    const now = performance.now();

    report.steps.push({ title, status, detail, ms: Math.round((now - start) * 100) / 100 });
    start = now;
    if (status === 'error') {
      report.status = 'failed';
    }
    if (source) {
      step(source, '工作流', w.name + ' · ' + title + ' · ' + detail, app ?? 'Console', status === 'error' ? 'error' : status === 'skip' ? 'skip' : 'info');
    }
  };
  const expand = (template: string) => {
    let remaining = 4001;

    const current = values();

    return template.replace(/\{\{([a-zA-Z]+|(?:result|payload|member)\.[\w-]{1,64})\}\}/g, (_, key) => {
      const value = (Object.hasOwn(current, key) ? current[key] : '').slice(0, remaining);

      remaining -= value.length;

      return value;
    });
  };
  const isPrivate = ['direct', 'c2c'].includes(c.scope);
  const allowed = (app?: string) =>
    evaluateAccess(
      getConfigValue(),
      { platform: c.platform, botId: c.botId, scope: isPrivate ? 'private' : 'channel', channelId: isPrivate ? undefined : c.targetId },
      app,
      c.trigger === 'message' && !isPrivate && !c.mention
    ).allowed;
  const title = { message: '消息触发', timer: '定时触发', join: '入群触发', leave: '退群触发', webhook: 'Webhook 触发' }[c.trigger];

  if (!matches(w, c.text, date)) {
    report.status = 'skipped';
    record(title, c.trigger === 'message' ? '消息未匹配' : '日期或时间未匹配', 'skip');
  } else if ((c.trigger === 'join' || c.trigger === 'leave') && !c.targetId) {
    record(title, '平台没有提供发送目标，请填写默认频道 ID', 'error');
  } else if (!allowed()) {
    record(title, '访问策略拒绝', 'error');
  } else if (!dry && running >= 8) {
    record(title, '已达并发上限', 'error');
  } else {
    record(title, dry ? '模拟命中' : '已命中');
  }
  const run = async (o: Operation, branch = true) => {
    const label = o.kind === 'delay' ? '延时' : o.kind === 'call' ? '插件 · ' + o.action : '发送消息';

    if (report.status !== 'success' || !branch) {
      record(label, !branch ? '未进入此分支' : '前序未通过', 'skip');

      return;
    }
    if (Date.now() - report.time - slept > 15000) {
      record(label, '超出执行时间预算', 'error');

      return;
    }
    if (o.kind === 'delay') {
      if (dry) {
        record(label, '模拟等待 ' + o.seconds + ' 秒，已跳过实际等待');

        return;
      }
      if (waiting.size >= 64) {
        record(label, '等待队列已满', 'error');

        return;
      }
      const controller = new AbortController();

      waiting.set(controller, w);
      pendingReports.set(controller, {
        ...report,
        status: 'waiting',
        steps: [...report.steps, { title: label, detail: '等待 ' + o.seconds + ' 秒', status: 'ok', ms: 0 }]
      });
      const from = Date.now();

      running--;
      try {
        await sleep(o.seconds * 1000, undefined, { signal: controller.signal, ref: false });
        if (!isCurrent(w)) {
          record(label, '任务已更改，取消后续步骤', 'error');
        } else if (!allowed() || running >= 8) {
          record(label, '恢复执行时访问受限或并发已满', 'error');
        } else {
          record(label, '已等待 ' + o.seconds + ' 秒');
        }
      } catch {
        record(label, '任务已变更或服务关闭，取消后续步骤', 'error');
      } finally {
        running++;
        waiting.delete(controller);
        pendingReports.delete(controller);
        slept += Date.now() - from;
      }

      return;
    }
    if (o.kind === 'call') {
      const entry = capabilities().find(a => a.id === o.action);

      if (!entry) {
        record(label, '插件未就绪或动作不存在', 'error');

        return;
      }
      if (!allowed(entry.app)) {
        record(label, '插件访问策略拒绝', 'error', entry.app);

        return;
      }
      const input = expand(o.input);

      if (input.length > 4000) {
        record(label, '参数展开后过长', 'error');

        return;
      }
      const controller = new AbortController();
      let timer: ReturnType<typeof setTimeout>;

      try {
        if (dry) {
          result = Object.hasOwn(examples, entry.id) ? examples[entry.id] : entry.example;
        } else if (!entry.action) {
          if (!event) {
            throw Error();
          }
          const values = await resolveValues([{ type: 'text', text: '{{' + entry.id + '}}' }], event, () => '');

          result = values[entry.id];
        } else {
          result = outputText(
            await Promise.race([
              new Promise<never>((_, reject) => {
                timer = setTimeout(() => {
                  controller.abort();
                  reject(Error());
                }, 3000);
              }),
              withAppContext(entry.app, () => entry.action.run(input, Object.freeze({ ...c }), controller.signal))
            ])
          );
        }
        if (typeof result !== 'string' || result.length > 2000) {
          throw Error();
        }
        outputs[entry.id.startsWith('plugin:') ? entry.id : 'action:' + entry.id] = result;
        record(label, dry ? '输入「' + input + '」 → 示例「' + result + '」' : '执行成功', 'ok', entry.app);
      } catch {
        record(label, controller.signal.aborted ? '动作超时' : '动作执行失败或返回值无效', 'error', entry.app);
      } finally {
        clearTimeout(timer);
      }

      return;
    }
    let format: Format;

    if (o.blocks) {
      try {
        const message = await composeBlocks(o.blocks, values(), { userId: c.userId, direct: !event, preview, avatar: portrait });

        format = message.format;
        if (dry) {
          if (!message.parts.length) {
            record(label, '消息内容为空', 'error');

            return;
          }
          record(label, '模拟图文消息');
          report.steps.at(-1).parts = message.parts;

          return;
        }
        if (!format.value.length) {
          record(label, '消息内容为空', 'error');

          return;
        }
      } catch (error) {
        record(label, error instanceof ConsoleError ? error.message : '图文生成失败，请检查素材或设计图', 'error');

        return;
      }
    } else {
      const text = expand(o.text);

      if (!text.trim() || text.length > 4000) {
        record(label, '消息为空或超过 4000 字', 'error');

        return;
      }
      if (dry) {
        record(label, '模拟发送 · ' + text);

        return;
      }
      format = Format.create().addText(text);
    }
    try {
      const receipts = event
        ? await useMessage(event)[0].send({ format })
        : await MessageDirect.create().sendToTarget({ target: { scope: c.scope, targetId: c.targetId, BotId: c.botId }, format });

      if (receipts?.some(r => r.code === ResultCode.Ok)) {
        record(label, '收到成功回执');
      } else {
        const code = receipts?.[0]?.code;

        record(label, Number.isInteger(code) ? '平台发送失败，返回码 ' + code : '未收到平台确认', 'error');
      }
    } catch {
      record(label, '发送失败或平台未确认', 'error');
    }
  };
  const locked = !dry && report.status === 'success';

  if (locked) {
    running++;
  }
  try {
    for (const s of w.steps) {
      if (s.kind !== 'if') {
        await run(s);
        continue;
      }
      const vars = values();
      const paths = [{ mode: s.mode ?? 'all', rules: [s, ...(s.extra ?? [])], then: s.yes }, ...(s.branches ?? [])];
      let chosen = -1;

      if (report.status === 'success') {
        chosen = paths.findIndex(group => {
          const test = (r: Predicate) => compare(r, vars[r.field] ?? '');

          return group.mode === 'any' ? group.rules.some(test) : group.rules.every(test);
        });
        record(
          '条件判断',
          paths.length === 1 && !s.extra?.length
            ? (dry ? '「' + (vars[s.field] ?? '') + '」 · ' : '') + (chosen === 0 ? '满足' : '不满足')
            : chosen < 0
            ? '进入默认分支'
            : '命中分支 ' + (chosen + 1)
        );
      } else {
        record('条件判断', '前序未通过', 'skip');
      }
      for (const [i, path] of paths.entries()) {
        for (const o of path.then) {
          await run(o, i === chosen);
        }
      }
      for (const o of s.no) {
        await run(o, chosen === -1);
      }
    }
  } finally {
    if (locked) {
      running--;
    }
  }
  if (!dry) {
    history.unshift(report);
    history.length = Math.min(100, history.length);
  }

  return report;
}
function webhookContext(w: Workflow, body: unknown, date: Date): WorkflowContext {
  check(w.trigger.kind === 'webhook', '无效的 Webhook');
  check(body && typeof body === 'object' && !Array.isArray(body) && Object.keys(body).length <= 32, '请提供最多 32 个字段的 JSON 对象');
  const payload = Object.freeze(JSON.parse(outputText(body)));

  return {
    ...w.trigger.target,
    trigger: 'webhook',
    payload,
    text: typeof payload.text === 'string' ? payload.text : '',
    time: hhmm(date),
    master: false,
    mention: false,
    userName: '',
    userId: ''
  };
}
export function runHook(w: Workflow, body: unknown) {
  const date = new Date();
  const context = webhookContext(w, body, date);

  check(running < 8, '任务繁忙', 429);
  void executing.run(true, () => execute(w, context, date, false)).catch(() => logger.error('[console] Webhook 执行异常'));
}
export function previewFlow(input: { flow: Workflow; sample: FlowSample; examples?: Record<string, string> }) {
  const w = validateFlow(input?.flow);
  const s = input.sample;
  const examples = input.examples ?? {};

  check(
    typeof examples === 'object' && !Array.isArray(examples) && Object.values(examples).every(v => typeof v === 'string' && v.length <= 2000),
    '模拟返回值无效'
  );
  const date = new Date(field(s?.date, '模拟时间'));

  check(Number.isFinite(date.getTime()), '模拟时间无效');
  if (w.trigger.kind === 'timer') {
    return execute(w, timerContext(w, date), date, true, undefined, examples);
  }
  if (w.trigger.kind === 'webhook') {
    let body;

    try {
      body = JSON.parse(field(s.body, '请求正文', 16384));
    } catch {
      throw new ConsoleError('请求正文需要有效 JSON');
    }

    return execute(w, webhookContext(w, body, date), date, true, undefined, examples);
  }
  if (w.trigger.kind !== 'message') {
    const userId = field(s.userId, '成员 ID');
    const target = destination(s);

    check(['group', 'channel'].includes(target.scope), '成员事件请选择群聊或频道');

    return execute(
      w,
      {
        ...target,
        trigger: w.trigger.kind,
        userId,
        userName: field(s.userName, '昵称', 128, true) || userId,
        guildId: field(s.guildId ?? s.targetId, '群组 ID', 128, true),
        time: hhmm(date),
        text: '',
        master: matchIn(getConfigValue().master_id, userId),
        mention: false
      },
      date,
      true,
      undefined,
      examples,
      field(s.avatar ?? '', '头像素材', 128, true)
    );
  }
  const userId = field(s.userId, '用户 ID');

  return execute(
    w,
    {
      ...destination(s),
      userId,
      userName: field(s.userName, '昵称', 128, true),
      trigger: 'message',
      text: field(s.text, '测试消息', 2000, true),
      mention: s.mention === true,
      master: matchIn(getConfigValue().master_id, userId),
      time: hhmm(date)
    },
    date,
    true,
    undefined,
    examples
  );
}

export function onFlowMessage(value: Events[EventKeys], select: EventKeys) {
  if (runtimeScope.getStore() || executing.getStore() || mentionReplayTargets.has(value)) {
    return;
  }
  if (select === 'member.add' || select === 'member.remove') {
    const member = value as Events['member.add' | 'member.remove'];
    const trigger = select === 'member.add' ? 'join' : 'leave';
    try {
      const listeners = activeFlows(trigger);
      if (!listeners.length) return;
      const now = new Date();
      for (const w of listeners) {
        const t = w.trigger;
        if (t.kind !== trigger) continue;
        const target = member.Target;
        const group =
          target?.scope === 'group' || (!target && (member.SpaceId?.startsWith('GROUP:') || (!!member.ChannelId && member.ChannelId === member.GuildId)));
        const targetId = target?.targetId || member.ChannelId || (group ? member.GuildId : t.channelId) || '';
        const c: WorkflowContext = {
          trigger,
          platform: member.Platform,
          scope: group ? 'group' : 'channel',
          targetId,
          botId: target?.BotId ?? member.BotId ?? '',
          guildId: member.GuildId ?? '',
          userId: member.UserId ?? '',
          userName: member.UserName || member.UserId || '新成员',
          master: member.IsMaster === true,
          mention: false,
          time: hhmm(now),
          text: ''
        };

        void executing
          .run(true, () => execute(w, c, now, false, undefined, {}, member.UserAvatar, member))
          .catch(() => step(member, '工作流', '执行异常', 'Console', 'error'));
      }
    } catch {
      step(member, '工作流', '读取任务失败', 'Console', 'error');
    }

    return;
  }
  if (!['message.create', 'private.message.create'].includes(select)) {
    return;
  }
  const event = value as Message;
  try {
    const listeners = activeFlows('message');
    if (!listeners.length) return;
    const text = typeof event.MessageText === 'string' ? event.MessageText : '';
    const date = new Date();
    const list = listeners.filter(w => matches(w, text, date));

    if (!list.length) {
      return;
    }
    const t = getAccessTarget(select, event);
    const c: WorkflowContext = {
      trigger: 'message',
      time: hhmm(date),
      text,
      userId: event.UserId ?? '',
      userName: event.UserName ?? '',
      master: event.IsMaster === true,
      mention: event.IsAtMe === true,
      scope: event.Target?.scope ?? (t.scope === 'private' ? 'c2c' : 'group'),
      targetId: event.Target?.targetId ?? t.channelId ?? event.UserId ?? '',
      botId: t.botId ?? '',
      platform: t.platform ?? ''
    };

    const immediate = list.filter(w => {
      if (!operations(w.steps).some(o => o.kind === 'delay')) {
        return true;
      }
      void executing.run(true, () => execute(w, c, date, false, event)).catch(() => step(event, '工作流', '执行异常', 'Console', 'error'));

      return false;
    });

    if (!immediate.length) return;
    return executing
      .run(true, () => Promise.all(immediate.map(w => execute(w, c, date, false, event))))
      .catch(() => {
        step(event, '工作流', '执行异常', 'Console', 'error');
      });
  } catch {
    step(event, '工作流', '读取任务失败', 'Console', 'error');
  }
}

let timer: ReturnType<typeof setTimeout>;
const ticks = new Map<string, number>();

export async function tickFlows(date = new Date()) {
  const minute = Math.floor(date.getTime() / 60000);
  const jobs = activeFlows('timer').filter(w => matches(w, '', date) && ticks.get(w.id) !== minute);

  for (const [id, m] of ticks) {
    if (m !== minute) {
      ticks.delete(id);
    }
  }
  // Reserve before awaiting any action. Equal-minute polls cannot start the same job twice.
  for (const job of jobs) {
    ticks.set(job.id, minute);
  }
  for (let i = 0; i < jobs.length; i += 8) {
    await Promise.all(jobs.slice(i, i + 8).map(w => executing.run(true, () => execute(w, timerContext(w, date), date, false))));
  }
}
function schedule(enabled: boolean) {
  clearTimeout(timer);
  if (!enabled) return;
  // Recompute the next minute boundary after each wakeup. Schedule before awaiting actions.
  function tick() {
    timer = setTimeout(tick, 60000 - (Date.now() % 60000));
    timer.unref();
    void tickFlows().catch(() => logger.error('[console] 自动任务调度异常'));
  }
  tick();
}

export function stopFlows() {
  watchSchedule(undefined);
  clearTimeout(timer);
  for (const controller of waiting.keys()) {
    controller.abort();
  }
}
export function startFlows() {
  stopFlows();
  try {
    flows(true);
    schedule(activeFlows('timer').length > 0);
  } catch {
    logger.error('[console] 自动任务调度异常');
  }
  watchSchedule(schedule);
}
