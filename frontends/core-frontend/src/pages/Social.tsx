import { useEffect, useState } from 'preact/hooks';
import { admin } from '../api/console';
import { useConsole, Dialog } from './shared';
type Bot = { Platform: string; BotId: string; key: string; features: string[]; state: string; seen: number };
type Item = { id: string; name: string; note: string };
const names: Record<string, string> = {
  friends: '好友',
  groups: '群聊',
  members: '成员',
  requests: '申请',
  sendUser: '发送私信',
  sendGroup: '发送群消息',
  deleteFriend: '删除好友',
  rename: '修改群名',
  leave: '退出群聊',
  kick: '移出群聊',
  card: '修改名片',
  mute: '禁言',
  admin: '设为管理员',
  decide: '同意申请'
};
export default function Social({ mode }: { mode: string }) {
  const { token } = useConsole();
  const [bots, setBots] = useState<Bot[]>([]),
    [key, select] = useState(''),
    [group, enter] = useState<Item>(),
    [items, set] = useState<Item[]>([]),
    [busy, wait] = useState(false),
    [message, notify] = useState(''),
    [q, search] = useState(''),
    [page, go] = useState(0);
  const [edit, open] = useState<{ op: string; target: Item; title: string; value?: boolean | number }>(),
    [text, type] = useState('');
  const bot = bots.find(x => x.key === key),
    kind = group ? 'members' : mode;
  const call = <T,>(op: string, extra: object = {}) => admin<T>(token, 'social', '', { bot: key, op, group: group?.id, ...extra });
  async function run(task: () => Promise<void>) {
    wait(true);
    notify('');
    try {
      await task();
    } catch (e) {
      notify(String(e));
    } finally {
      wait(false);
    }
  }
  async function accounts(refresh = false) {
    await run(async () => {
      const result = await call<Bot[]>('bots', { refresh });
      setBots(result);
      select(result.find(x => x.key === key)?.key || result.find(x => x.features.includes(mode))?.key || result[0]?.key || '');
    });
  }
  useEffect(() => {
    void accounts();
  }, []);
  function load() {
    set([]);
    search('');
    go(0);
    if (bot?.features.includes(kind)) void run(async () => set(await call<Item[]>(kind)));
  }
  useEffect(load, [key, kind]);
  function action(x: Item, op: string, title = names[op], value?: boolean | number) {
    if (!bot?.features.includes(op)) return null;
    return (
      <button
        disabled={busy || bot.state === 'offline'}
        onClick={() => {
          type(op === 'mute' ? '600' : '');
          open({ op, target: x, title, value });
        }}
      >
        {title}
      </button>
    );
  }
  const input = edit && edit.value === undefined && ['rename', 'card', 'sendUser', 'sendGroup', 'mute'].includes(edit.op);
  async function submit() {
    if (!edit) return;
    const { op, target, value } = edit;
    await run(async () => {
      await call(op, {
        confirm: true,
        group: group?.id || (kind === 'groups' ? target.id : undefined),
        user: kind === 'friends' || group ? target.id : undefined,
        id: target.id,
        value: value ?? (op === 'mute' ? Number(text) : text)
      });
      open(undefined);
      notify('平台已确认操作');
      if (['kick', 'leave', 'deleteFriend', 'decide'].includes(op)) set(items.filter(x => x.id !== target.id));
      if (['rename', 'card'].includes(op)) set(items.map(x => (x.id === target.id ? { ...x, name: text } : x)));
    });
  }
  const rows = items.filter(x => (x.name + x.id + x.note).toLowerCase().includes(q.toLowerCase()));
  return (
    <section className='card'>
      <div className='row'>
        <h2>
          {group ? group.name + ' · ' : ''}
          {names[kind]} · {rows.length}
        </h2>
        <div className='actions'>
          {group && (
            <button disabled={busy} onClick={() => enter(undefined)}>
              返回群聊
            </button>
          )}
          <select
            aria-label='选择机器人'
            disabled={busy}
            value={key}
            onChange={e => {
              enter(undefined);
              select(e.currentTarget.value);
            }}
          >
            {bots.map(b => (
              <option value={b.key}>
                {b.Platform} · {b.BotId}
              </option>
            ))}
          </select>
          <button disabled={busy} onClick={() => void accounts(true)}>
            刷新账号
          </button>
        </div>
      </div>
      {message && <p role='status'>{message}</p>}
      {busy && <p>正在与适配器通信…</p>}
      {!bot && !busy && <p>未发现机器人。请等待平台连接或收到首条事件后刷新账号。</p>}
      {bot && (
        <>
          <p>
            {bot.state === 'ready' ? '在线' : bot.state === 'observed' ? '已收到事件，连接状态未知' : bot.state} · 最近记录{' '}
            {new Date(bot.seen).toLocaleString()}
          </p>
          {!bot.features.includes(kind) ? (
            <p>当前适配器未开放此功能</p>
          ) : (
            <>
              {kind === 'requests' && <p>显示本进程最近 24 小时收到的待处理申请，最多 200 条。</p>}
              <div className='row toolbar'>
                <input
                  type='search'
                  placeholder='搜索名称或 ID'
                  value={q}
                  onInput={e => {
                    search(e.currentTarget.value);
                    go(0);
                  }}
                />
                <button disabled={busy} onClick={load}>
                  刷新列表
                </button>
              </div>
              {!busy && !rows.length && <p>暂无匹配记录</p>}
              {rows.slice(page * 30, page * 30 + 30).map(x => (
                <div key={x.id} className='row item'>
                  <div>
                    <b>{x.name}</b>
                    <p>{kind === 'requests' ? x.note : x.id + (x.note ? ' · ' + (kind === 'groups' ? x.note + ' 人' : x.note) : '')}</p>
                  </div>
                  <div className='actions'>
                    {kind === 'friends' && (
                      <>
                        {action(x, 'sendUser')}
                        {action(x, 'deleteFriend')}
                      </>
                    )}
                    {kind === 'groups' && (
                      <>
                        {bot.features.includes('members') && (
                          <button disabled={busy} onClick={() => enter(x)}>
                            成员
                          </button>
                        )}
                        {action(x, 'sendGroup')}
                        {action(x, 'rename')}
                        {action(x, 'leave')}
                      </>
                    )}
                    {kind === 'members' && (
                      <>
                        {action(x, 'card')}
                        {action(x, 'mute')}
                        {action(x, 'mute', '解除禁言', 0)}
                        {action(x, 'admin', '设为管理员', true)}
                        {action(x, 'admin', '取消管理员', false)}
                        {action(x, 'kick')}
                      </>
                    )}
                    {kind === 'requests' && (
                      <>
                        {action(x, 'decide', '同意', true)}
                        {action(x, 'decide', '拒绝', false)}
                      </>
                    )}
                  </div>
                </div>
              ))}
              <div className='actions'>
                {page > 0 && <button onClick={() => go(page - 1)}>上一页</button>}
                {(page + 1) * 30 < rows.length && <button onClick={() => go(page + 1)}>下一页</button>}
              </div>
            </>
          )}
        </>
      )}
      {edit && (
        <Dialog title={edit.title} close={() => !busy && open(undefined)}>
          <p>
            {bot?.Platform} · {bot?.BotId}　{group?.name} → {edit.target.name} · {kind === 'requests' ? edit.target.note : edit.target.id}
          </p>
          {input && (
            <label>
              {edit.op === 'mute' ? '禁言秒数' : edit.op.startsWith('send') ? '消息内容' : '新名称'}
              <input value={text} onInput={e => type(e.currentTarget.value)} />
            </label>
          )}
          <p>将直接在平台执行，请核对账号和对象。</p>
          {message && <p className='warn'>{message}</p>}
          <button className='primary' disabled={busy || (!!input && !text.trim())} onClick={submit}>
            确认{edit.title}
          </button>
        </Dialog>
      )}
    </section>
  );
}
