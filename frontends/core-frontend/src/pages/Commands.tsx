import './editor.scss';
import './commands.scss';
import { Empty } from '@/components/ui/empty-icon';
import { useNavigation } from './navigation';
import { Card } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { useState } from 'preact/hooks';
import { Input } from '@/components/ui/input';
import { useDraft } from './drafts';
import { Command } from 'lucide-preact';
import { EditorActions, Sections, Task } from './shared';
import type { CommandRow } from './operationTypes';
import type { Context } from './operationShared';
import { CommandTransfer, type Rule } from './CommandTransfer';
const permissionLists = { users: '允许用户', deniedUsers: '拒绝用户', platforms: '平台', bots: '账号', channels: '允许群聊', deniedChannels: '拒绝群聊' };
export default function Commands({ data, read, write }: Context<'commands'>) {
  const [results, set] = useState<CommandRow[]>();
  const [text, edit] = useState('');
  const [filter, search] = useState('');
  const { page, detail, open, rules } = useNavigation();
  const [only, toggle] = useState(false);
  const [testing, test] = useState(false);
  if (page === 20) return <CommandTransfer rows={data} disabled={false} review={r => open(24, 'import:' + r.id)} />;
  if (page === 24) {
    const imported = detail.startsWith('import:');
    const id = detail.slice(detail.indexOf(':') + 1);
    const row = data.find(r => r.id === id);
    const rule = imported ? rules.find(r => r.id === id) : undefined;
    return (
      <Card>
        <div className='entity-picker'>
          <label htmlFor='command-choice'>选择指令</label>
          <select
            id='command-choice'
            value={row?.id ?? ''}
            onChange={e => {
              const value = e.currentTarget.value;
              e.currentTarget.value = row?.id ?? '';
              open(24, value ? 'edit:' + value : '');
            }}
          >
            <option value=''>请选择指令</option>
            {data.map(r => (
              <option key={r.id} value={r.id}>
                {r.app} · {r.trigger}
              </option>
            ))}
          </select>
        </div>
        {!row ? (
          <section className='related-pages data-list'>
            {detail && <p>该指令未注册，请重新选择</p>}
            {!data.length && <Empty icon={Command}>暂无已注册指令</Empty>}
            {data.map(r => (
              <Button key={r.id} variant='ghost' onClick={() => open(24, 'edit:' + r.id)}>
                {r.trigger}
                <small>
                  {r.app}
                  {'\u3000'}›
                </small>
              </Button>
            ))}
          </section>
        ) : imported && !rule ? (
          <Button onClick={() => open(20)}>重新选择导入文件</Button>
        ) : (
          <RuleEditor key={detail} row={row} rule={rule} write={write} read={read} />
        )}
      </Card>
    );
  }
  const catalog = (visible: CommandRow[]) => (
    <>
      {' '}
      {!visible.length && <p>没有匹配的已注册指令</p>}
      <div className='data-list'>
        {visible.map((r, i) => (
          <div className='op-block' key={r.id + i}>
            <div className='row'>
              <b>
                {i + 1}. {r.trigger} {r.alias && ' / ' + r.alias}
              </b>
              <span>
                {r.app} · {r.kind} · 优先级 {r.priority} {r.conflict ? ' · 冲突' : ''} {r.permission?.enabled === false ? ' · 已禁用' : ''}
              </span>
              <Button disabled={testing} onClick={() => open(24, 'edit:' + r.id)}>
                管理指令
              </Button>
            </div>
            <small>
              调用 {r.stats?.calls ?? 0} · 成功率 {r.stats?.calls ? r.stats.success + '%' : '—'} · 平均 {r.stats?.avg ?? 0} ms · 拒绝 {r.stats?.denied ?? 0}
            </small>
          </div>
        ))}
      </div>
    </>
  );
  const visible = data.filter(r => (!only || r.conflict) && [r.app, r.trigger, r.alias].join(' ').includes(filter));
  return (
    <>
      <Card>
        <div className='row'>
          <h2>指令目录 · {visible.length}</h2>
          <label>
            <input type='checkbox' checked={only} onChange={() => toggle(!only)} />
            仅看同名冲突
          </label>
        </div>
        <Button onClick={() => open(20)}>指令规则导入 / 导出</Button>
        <div className='op-fields'>
          <label>
            搜索指令或插件
            <Input value={filter} onInput={e => search(e.currentTarget.value)} />
          </label>
        </div>
        <Task title='测试匹配'>
          <label>
            测试文本
            <Input
              disabled={testing}
              value={text}
              onInput={e => {
                set(undefined);
                edit(e.currentTarget.value);
              }}
            />
          </label>
          <Button
            className='commit'
            disabled={testing}
            onClick={async () => {
              test(true);
              try {
                const next = await read({ page: 'commands', text });
                if (next) set(next.filter(r => !text || r.matched));
              } finally {
                test(false);
              }
            }}
          >
            {testing ? '测试中…' : '开始测试'}
          </Button>
          {results && catalog(results)}
          <p>仅比较文本候选，权限、前缀、动态处理器和中间件可能改变实际结果。留空可查看全部。</p>
        </Task>
        {catalog(visible)}
      </Card>
    </>
  );
}
function RuleEditor({ row: r, rule, write, read }: { row: CommandRow; rule?: Rule; write: Context<'commands'>['write']; read: Context<'commands'>['read'] }) {
  const { open, saved } = useNavigation();
  const [selected, pick] = useState<Rule>(rule ?? r);
  const [sample, edit] = useState<string>(r.trigger);
  const [testing, test] = useState(false);
  const [result, display] = useState('');
  async function probe() {
    if (!sample.trim() || testing) return;
    test(true);
    display('');
    try {
      const entries = await read({ page: 'commands', text: sample });
      if (!entries) return;
      const entry = entries.find(item => item.id === r.id);
      display(!entry ? '指令已卸载，请重新读取。' : entry.matched ? '已匹配 ' + r.trigger + '，未执行处理器。' : '没有匹配当前已注册指令。');
    } finally {
      test(false);
    }
  }
  const defaults = {
    enabled: true,
    scope: 'all',
    master: false,
    mention: false,
    ...Object.fromEntries(Object.keys(permissionLists).map(k => [k, []])),
    ...r.permission
  };
  const [permission, permit] = useState<NonNullable<CommandRow['permission']>>(defaults);
  const listValues = (key: string) => {
    const value = permission[key];
    return Array.isArray(value) ? value : [];
  };
  useDraft((['priority', 'alias', 'cooldown'] as const).some(k => selected[k] !== r[k]) || JSON.stringify(permission) !== JSON.stringify(defaults));
  const listFields = (start: number) =>
    Object.entries(permissionLists)
      .slice(start, start + 3)
      .map(([k, v]) => (
        <label key={k}>
          {v}（逗号分隔）
          <Input value={listValues(k).join(',')} onInput={e => permit({ ...permission, [k]: e.currentTarget.value.split(/[,，]/) })} />
        </label>
      ));
  return (
    <>
      {rule && (
        <p>
          导入预览 · 原优先级 {r.priority} · 冷却 {r.cooldown} ms · {r.alias || '无别名'}
        </p>
      )}
      <div id='rule-editor'>
        <Sections names={['权限', '触发条件', '用户与平台', '群聊与账号']}>
          <div className='op-fields'>
            <label>
              会话
              <select value={String(permission.scope)} onChange={e => permit({ ...permission, scope: e.currentTarget.value })}>
                <option value='all'>不限</option>
                <option value='channel'>群聊</option>
                <option value='private'>私聊</option>
              </select>
            </label>
            {Object.entries({ enabled: '允许执行', master: '仅主人', mention: '需要提及' }).map(([k, v]) => (
              <label key={k}>
                <input type='checkbox' checked={!!permission[k]} onChange={() => permit({ ...permission, [k]: !permission[k] })} />
                {v}
              </label>
            ))}
          </div>

          <div className='op-fields'>
            {Object.entries({ priority: '优先级（高优先）', cooldown: '冷却毫秒', alias: '别名' }).map(([k, label]) => (
              <label key={k}>
                {label}
                <Input
                  type={k === 'alias' ? 'text' : 'number'}
                  disabled={k === 'alias' && r.kind === '正则'}
                  value={selected[k as keyof Rule]}
                  onInput={e => pick({ ...selected, [k]: k === 'alias' ? e.currentTarget.value : +e.currentTarget.value })}
                />
              </label>
            ))}
          </div>
          <div className='op-fields'>{listFields(0)}</div>
          <div className='op-fields'>{listFields(3)}</div>
        </Sections>
        <Task title='匹配测试'>
          <p>按已注册的指令和别名测试，未保存的修改不参与匹配。</p>
          <div className='row'>
            <Input
              disabled={testing}
              aria-label='测试内容'
              maxLength={512}
              value={sample}
              onInput={e => {
                edit(e.currentTarget.value);
                display('');
              }}
              onKeyDown={e => {
                if (e.key === 'Enter' && !e.isComposing) {
                  e.preventDefault();
                  void probe();
                }
              }}
            />
            <Button disabled={!sample.trim() || testing} onClick={probe}>
              {testing ? '测试中…' : '测试匹配'}
            </Button>
          </div>
          {result && (
            <p className='setting-note' role='status'>
              {result}
            </p>
          )}
        </Task>
        <EditorActions>
          <Button onClick={() => open(rule ? 20 : 12)}>取消编辑</Button>
          <Button
            variant='default'
            disabled={testing}
            onClick={async () => {
              if (
                await write({
                  op: 'command',
                  id: r.id,
                  alias: selected.alias,
                  priority: selected.priority,
                  cooldown: selected.cooldown,
                  permission: {
                    ...permission,
                    ...Object.fromEntries(
                      Object.keys(permissionLists).map(k => [
                        k,
                        listValues(k)
                          .map((v: string) => v.trim())
                          .filter(Boolean)
                      ])
                    )
                  }
                })
              )
                saved(rule ? 20 : 12);
            }}
          >
            保存指令
          </Button>
        </EditorActions>
      </div>
    </>
  );
}
