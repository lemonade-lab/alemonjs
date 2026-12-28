import { useChanged } from './drafts';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { ToggleGroup } from '@/components/ui/toggle-group';
import { Button } from '@/components/ui/button';
import './permissions.scss';
import { useState } from 'preact/hooks';
import type { CommandPermission } from '@/api/console';
import { Dialog, useConsole } from './shared';

const defaults: CommandPermission = {
  enabled: true,
  scope: 'all',
  master: false,
  mention: false,
  users: [],
  deniedUsers: [],
  channels: [],
  deniedChannels: [],
  bots: [],
  platforms: []
};
const scopeLabels = { all: '群聊和私聊', channel: '仅群聊', private: '仅私聊' };
export function CommandScope({ policy = defaults, change }: { policy?: CommandPermission; change: (policy: CommandPermission) => void }) {
  return (
    <div className='grid justify-items-start gap-2'>
      <b>会话范围</b>
      <ToggleGroup
        label='会话范围'
        items={(Object.keys(scopeLabels) as CommandPermission['scope'][]).map(value => ({ value, label: scopeLabels[value] }))}
        value={policy.scope}
        onValueChange={scope => change({ ...policy, scope })}
      />
    </div>
  );
}
const lists = {
  users: '允许用户 ID',
  deniedUsers: '拒绝用户 ID',
  channels: '允许群或频道 ID',
  deniedChannels: '拒绝群或频道 ID',
  platforms: '允许平台',
  bots: '允许机器人 ID'
};
type Props = { id?: string; index?: number; title: string; policy?: CommandPermission };
export function PermissionButton(props: Props) {
  const [open, show] = useState(false);
  const p = props.policy;
  const summary = !p
    ? ''
    : !p.enabled
    ? '禁用'
    : [
        p.scope === 'all' ? '' : scopeLabels[p.scope],
        p.master ? '仅主人' : '',
        p.mention ? '群聊须 @' : '',
        Object.keys(lists).some(key => p[key as keyof typeof lists].length) ? '名单限制' : ''
      ]
        .filter(Boolean)
        .join(' · ') || '已设置';
  return (
    <>
      <Button aria-label={props.title + ' 权限 ' + summary} variant={props.policy ? 'selected' : 'outline'} onClick={() => show(true)}>
        权限{summary && ' · ' + summary}
      </Button>
      {open && <Form {...props} close={() => show(false)} />}
    </>
  );
}
function Form({ id, index, title, policy, close }: Props & { close: () => void }) {
  const { state, busy, save } = useConsole();
  const [value, update] = useState(policy ?? defaults);
  const keys = Object.keys(lists) as (keyof typeof lists)[];
  const [fields, edit] = useState(Object.fromEntries(keys.map(k => [k, value[k].join(', ')])));
  const guard = useChanged([fields, value]);
  const submit = async (reset = false) => {
    const permission = reset ? null : { ...value, ...Object.fromEntries(keys.map(k => [k, fields[k].split(/[,，\s]+/).filter(Boolean)])) };
    const result = id
      ? await save('permission', { id, permission })
      : await save(
          'rules',
          state.rules.map((r, i) => (i === index ? { ...r, permission } : r))
        );
    if (result) close();
  };
  return (
    <Dialog title={'指令权限 · ' + title} close={guard(close)}>
      <div className='permission'>
        <p>{id ? '同一应用内相同匹配方式与路径共用此策略。' : '同一指令的全部别名共用此策略。'} 权限只能在已有访问限制内进一步收紧。</p>
        <div className='actions'>
          <label>
            <Checkbox checked={value.enabled} onInput={e => update({ ...value, enabled: e.currentTarget.checked })} /> 允许执行
          </label>
          <label>
            <Checkbox checked={value.master} onInput={e => update({ ...value, master: e.currentTarget.checked })} /> 仅机器人主人
          </label>
          <label>
            <Checkbox checked={value.mention} onInput={e => update({ ...value, mention: e.currentTarget.checked })} /> 群聊必须 @
          </label>
        </div>
        <CommandScope policy={value} change={update} />
        <div className='fieldgrid'>
          {keys.map(key => (
            <label key={key}>
              {lists[key]}
              <Input
                placeholder={key === 'platforms' ? '例如 qq-bot, onebot' : '留空不限制'}
                value={fields[key]}
                onInput={e => edit({ ...fields, [key]: e.currentTarget.value })}
              />
            </label>
          ))}
        </div>
        <p>多个值用逗号或空格分隔。拒绝名单优先，各项限制需同时满足。群或频道名单仅在群聊生效。受限指令不会显示在对应用户的自动帮助中。</p>
        <div className='row'>
          <Button disabled={busy || !policy} onClick={() => submit(true)}>
            恢复默认权限
          </Button>
          <Button variant='default' disabled={busy} onClick={() => submit()}>
            保存权限
          </Button>
        </div>
      </div>
    </Dialog>
  );
}
