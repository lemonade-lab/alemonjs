import { lazy, Suspense } from 'preact/compat';
import type { ReplyBlock } from '@/api/console';
import { Item as ListItem, ItemContent, ItemActions } from '@/components/ui/item';
import { DropdownMenu, type MenuAction } from '@/components/ui/dropdown-menu';
import { Sheet } from '@/components/ui/sheet';
import { Badge } from '@/components/ui/badge';
import { useDraft } from './drafts';
import { Empty } from '@/components/ui/empty';
import { SearchInput } from '@/components/ui/input-group';
import { Pagination } from '@/components/ui/pagination';
import { Avatar } from '@/components/ui/avatar';
import { Loading } from '@/components/ui/skeleton';
import { Input } from '@/components/ui/input';
import { NativeSelect } from '@/components/ui/native-select';
import { Card } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { useEffect, useRef, useState } from 'preact/hooks';
import { admin } from '../api/console';
import { useConsole, Dialog } from './shared';
const DirectMessage = lazy(() => import('./DirectMessage'));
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
export default function Social({
  mode,
  account,
  group,
  views
}: {
  views?: Map<string, { bot: string; query: string; page: number }>;
  mode: string;
  account?: Bot;
  group?: Item;
}) {
  const { token } = useConsole();
  const heading = useRef<HTMLHeadingElement>(null);
  const firstAction = useRef<HTMLDivElement>(null);
  const previous = useRef(views?.get(mode));
  const [bots, setBots] = useState<Bot[]>(account ? [account] : []),
    [key, select] = useState(account?.key ?? ''),
    [members, enter] = useState<Item>(),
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
      select(result.find(x => x.key === (key || previous.current?.bot))?.key || result.find(x => x.features.includes(mode))?.key || result[0]?.key || '');
    });
  }
  useEffect(() => {
    if (!account) void accounts();
  }, []);
  function load(restorePage = 0) {
    if (bot?.features.includes(kind))
      void run(async () => {
        const next = await call<Item[]>(kind);
        set(next);
        go(restorePage);
        notify('');
      });
  }
  useEffect(() => {
    set([]);
    if (!key) return;
    const restore = previous.current?.bot === key ? previous.current : undefined;
    previous.current = undefined;
    search(restore?.query ?? '');
    go(0);
    load(restore?.page);
  }, [key, kind]);
  const disabled = busy || bot?.state === 'offline';
  function operation(x: Item, op: string, title = names[op], value?: boolean | number): MenuAction {
    return {
      label: title,
      danger: ['deleteFriend', 'leave', 'kick'].includes(op) || (op === 'decide' && value === false),
      onSelect: () => {
        notify('');
        type(op === 'mute' ? '600' : '');
        open({ op, target: x, title, value });
      }
    };
  }
  function action(x: Item, op: string, title?: string, value?: boolean | number) {
    if (!bot?.features.includes(op)) return null;
    const item = operation(x, op, title, value);
    return (
      <Button
        aria-label={kind === 'requests' ? item.label + ' · ' + x.name + ' · ' + x.note : undefined}
        variant={item.danger ? 'destructive' : 'outline'}
        disabled={disabled}
        onClick={item.onSelect}
      >
        {item.label}
      </Button>
    );
  }
  function more(x: Item, choices: [string, string?, (boolean | number)?][]) {
    const actions = choices.filter(([op]) => bot?.features.includes(op)).map(args => operation(x, ...args));
    return actions.length ? <DropdownMenu label={x.name + ' 更多操作'} disabled={disabled} items={actions} /> : null;
  }
  const input = edit && edit.value === undefined && ['rename', 'card', 'mute'].includes(edit.op);
  const guard = useDraft(!!input && text !== (edit?.op === 'mute' ? '600' : ''));
  async function submit(blocks?: ReplyBlock[]) {
    if (!edit) return;
    const { op, target, value } = edit;
    await run(async () => {
      await call(op, {
        confirm: true,
        group: group?.id || (kind === 'groups' ? target.id : undefined),
        user: kind === 'friends' || group ? target.id : undefined,
        id: target.id,
        ...(blocks ? { blocks } : { value: value ?? (op === 'mute' ? Number(text) : text) })
      });
      open(undefined);
      notify(target.name + (op === 'decide' ? ' · ' + target.note : '') + ' · ' + edit.title + '成功');
      if (op === 'decide') {
        const index = rows.findIndex(row => row.id === target.id) % 30;
        requestAnimationFrame(() => {
          const buttons = firstAction.current?.querySelectorAll<HTMLButtonElement>('[data-request] button:first-child');
          (buttons?.[index] ?? buttons?.[index - 1] ?? heading.current)?.focus();
        });
      }
      if (['kick', 'leave', 'deleteFriend', 'decide'].includes(op)) set(items.filter(x => x.id !== target.id));
      if (['rename', 'card'].includes(op)) set(items.map(x => (x.id === target.id ? { ...x, name: text } : x)));
    });
  }
  const rows = items.filter(x => (x.name + x.id + x.note).toLowerCase().includes(q.trim().toLowerCase()));
  const pageCount = Math.ceil(rows.length / 30);
  const current = Math.min(page, Math.max(0, pageCount - 1));
  useEffect(() => {
    if (page !== current) go(current);
    if (key && !busy) views?.set(mode, { bot: key, query: q, page: current });
  }, [current, page, q, key, busy, mode, views]);
  return (
    <Card>
      <div className='row'>
        <h2 tabIndex={-1} ref={heading}>
          {names[kind]} · {rows.length}
        </h2>
        {!account && (
          <div className='actions max-w-full'>
            <NativeSelect
              className='max-w-full'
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
            </NativeSelect>
            <Button disabled={busy} onClick={() => void accounts(true)}>
              刷新账号
            </Button>
          </div>
        )}
      </div>
      {message && <p role='status'>{message}</p>}
      {busy && <Loading>正在与适配器通信…</Loading>}
      {!bot && !busy && <Empty>未发现机器人。请等待平台连接或收到首条事件后刷新账号。</Empty>}
      {bot && (
        <>
          <div className='actions mt-2'>
            <Badge variant={bot.state === 'ready' ? 'success' : 'secondary'}>
              {bot.state === 'ready' ? '在线' : bot.state === 'observed' ? '已收到事件，连接状态未知' : bot.state}
            </Badge>
            <small>最近记录 · {new Date(bot.seen).toLocaleString()}</small>
          </div>
          {!bot.features.includes(kind) ? (
            <Empty>当前适配器未开放此功能</Empty>
          ) : (
            <>
              {kind === 'requests' && <p>显示本进程最近 24 小时收到的待处理申请，最多 200 条。</p>}
              <div className='row toolbar mt-4'>
                <SearchInput
                  placeholder='搜索名称或 ID'
                  value={q}
                  onValueChange={value => {
                    search(value);
                    go(0);
                  }}
                />
                <Button disabled={busy} onClick={() => load(current)}>
                  刷新列表
                </Button>
              </div>
              {!busy && !rows.length && (
                <Empty>{q ? '没有匹配记录，请调整搜索条件' : kind === 'requests' ? '暂无待处理申请' : '暂无' + names[kind] + '记录'}</Empty>
              )}
              <div ref={firstAction}>
                {rows.slice(current * 30, current * 30 + 30).map(x => (
                  <ListItem key={x.id}>
                    <ItemContent className='flex items-center gap-3'>
                      <Avatar name={x.name || x.id} />
                      <div className='min-w-0'>
                        <b>{x.name || x.id}</b>
                        <p>{kind === 'requests' ? x.note : x.id + (x.note ? ' · ' + (kind === 'groups' ? x.note + ' 人' : x.note) : '')}</p>
                      </div>
                    </ItemContent>
                    <ItemActions data-request={kind === 'requests' ? true : undefined}>
                      {kind === 'friends' && (
                        <>
                          {action(x, 'sendUser')}
                          {more(x, [['deleteFriend']])}
                        </>
                      )}
                      {kind === 'groups' && (
                        <>
                          {bot.features.includes('members') && (
                            <Button disabled={busy} onClick={() => enter(x)}>
                              成员
                            </Button>
                          )}
                          {action(x, 'sendGroup')}
                          {more(x, [['rename'], ['leave']])}
                        </>
                      )}
                      {kind === 'members' && (
                        <>
                          {action(x, 'card')}
                          {more(x, [['mute'], ['mute', '解除禁言', 0], ['admin', '设为管理员', true], ['admin', '取消管理员', false], ['kick']])}
                        </>
                      )}
                      {kind === 'requests' && (
                        <>
                          {action(x, 'decide', '同意', true)}
                          {action(x, 'decide', '拒绝', false)}
                        </>
                      )}
                    </ItemActions>
                  </ListItem>
                ))}
              </div>
              <Pagination page={current} pages={pageCount} onChange={go} start={heading} />
            </>
          )}
        </>
      )}
      {members && bot && (
        <Sheet title={members.name + ' · 群成员'} close={() => enter(undefined)}>
          <Social mode='members' account={bot} group={members} />
        </Sheet>
      )}
      {edit && bot && (edit.op === 'sendUser' || edit.op === 'sendGroup') && (
        <Suspense fallback={<Loading>正在加载消息编辑器…</Loading>}>
          <DirectMessage
            bot={bot}
            target={edit.target}
            privateChat={edit.op === 'sendUser'}
            members={edit.op === 'sendGroup' && bot.features.includes('members') ? () => call<Item[]>('members', { group: edit.target.id }) : undefined}
            busy={busy}
            message={message}
            send={submit}
            close={() => open(undefined)}
          />
        </Suspense>
      )}
      {edit && !edit.op.startsWith('send') && (
        <Dialog title={kind === 'requests' ? edit.title + ' · ' + edit.target.name : edit.title} close={guard(() => !busy && open(undefined))}>
          <p>
            {bot?.Platform} · {bot?.BotId}　{group?.name} → {edit.target.name} · {kind === 'requests' ? edit.target.note : edit.target.id}
          </p>
          {input && (
            <label>
              {edit.op === 'mute' ? '禁言秒数' : '新名称'}
              <Input disabled={busy} value={text} onInput={e => type(e.currentTarget.value)} />
            </label>
          )}
          <p>将直接在平台执行，请核对账号和对象。</p>
          {message && <p className='warn'>{message}</p>}
          <Button
            variant={['deleteFriend', 'leave', 'kick'].includes(edit.op) || (edit.op === 'decide' && edit.value === false) ? 'destructive' : 'default'}
            disabled={busy || (!!input && !text.trim())}
            onClick={() => submit()}
          >
            确认{edit.title}
          </Button>
        </Dialog>
      )}
    </Card>
  );
}
