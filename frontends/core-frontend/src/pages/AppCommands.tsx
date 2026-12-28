import { useRef, useState } from 'preact/hooks';
import { Pagination } from '@/components/ui/pagination';
import { Item, ItemContent, ItemActions } from '@/components/ui/item';
import { SearchInput } from '@/components/ui/input-group';
import { Empty } from '@/components/ui/empty';
import { Card } from '@/components/ui/card';
import { PermissionButton } from './Permissions';
import { useConsole } from './shared';

export default function AppCommands() {
  const { state } = useConsole();
  const [query, search] = useState('');
  const applicationHeading = useRef<HTMLHeadingElement>(null);
  const [page, go] = useState(0);
  const term = query.trim().toLowerCase();
  const commands = state.commands.filter(c => [c.app, c.trigger, c.description].join(' ').toLowerCase().includes(term));
  const pages = Math.ceil(commands.length / 15);
  const current = Math.max(0, Math.min(page, pages - 1));
  return (
    <>
      <div className='row toolbar'>
        <SearchInput
          placeholder='搜索指令、描述或应用'
          value={query}
          onValueChange={value => {
            search(value);
            go(0);
          }}
        />
      </div>
      <Card>
        <h2 tabIndex={-1} ref={applicationHeading}>
          应用指令 · {commands.length}
        </h2>
        <p>仅展示可枚举路由。插件内部的文本判断无法自动识别。</p>
        {!commands.length && <Empty>{query ? '没有匹配的应用指令' : '暂无可展示的应用指令'}</Empty>}
        {commands.slice(current * 15, current * 15 + 15).map(c => (
          <Item key={c.id}>
            <ItemContent>
              <b>{c.trigger}</b>
              {c.description && <p>{c.description}</p>}
            </ItemContent>
            <ItemActions>
              <small>
                {c.app} · {c.kind}
              </small>
              <PermissionButton id={c.id} title={c.app + ' · ' + c.trigger} policy={state.permissions[c.id]} />
            </ItemActions>
          </Item>
        ))}
        <Pagination pages={pages} page={current} onChange={go} start={applicationHeading} />
      </Card>
    </>
  );
}
