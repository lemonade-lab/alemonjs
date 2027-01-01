import type { ComponentChildren } from 'preact';
import { useLayoutEffect, useEffect, useState, useRef } from 'preact/hooks';
import { Menu, PanelLeftClose, PanelLeftOpen, Search, PanelsTopLeft } from 'lucide-preact';
import { Button } from './button';
import { nextIndex } from './collection-navigation';
import { CommandMenu } from './command';
import { Sheet } from './sheet';

type Entry = { id: number; group: string; label: string; icon: ComponentChildren };
type Props = {
  back: ComponentChildren;
  items: Entry[];
  current: number;
  select: (id: number) => void;
  mobileOpen: boolean;
  onMobileChange: (open: boolean) => void;
  account: () => void;
  failed: number;
};
const descriptions = [
  '服务状态与快捷操作',
  '应用状态与插件配置',
  '进程资源与平台连接',
  '查找与安装应用',
  '市场安装与最近操作',
  '基础服务与消息处理',
  '角色授权与成员管理',
  '查看运行事件',
  '按消息 ID 定位',
  '离线测试消息',
  '插件版本与回退',
  '平台、群聊与私聊',
  '指令目录与匹配测试',
  '配置快照与恢复',
  '维护窗口与限流',
  '异常通知与自动恢复',
  '执行状态与超时',
  '机器人账号与独立重连',
  '错误诊断与重试',
  '插件参数与加载策略',
  '规则导入与导出',
  '导入与导出 YAML',
  '账号与角色分配',
  '查看状态与恢复启动',
  '匹配、冷却与权限',
  '消息处理器参数',
  '事件接收与默认策略'
];
const key = 'alemon.console.sidebar';
export function Sidebar({ back, items, current, select, mobileOpen, onMobileChange, account, failed }: Props) {
  const [query, search] = useState('');
  const groups = Array.from(new Set(items.map(item => item.group)));
  const active = items.find(item => item.id === current)?.group ?? groups[0];
  const term = query.trim().toLowerCase();
  const matches = (item: Entry) => !term || (item.group + item.label + (descriptions[item.id] || '')).toLowerCase().includes(term);
  useLayoutEffect(() => search(''), [current, mobileOpen]);
  const [panelCompact, setPanelCompact] = useState(true);
  const [preferredCompact, setCompact] = useState(() => {
    try {
      return localStorage.getItem(key) === 'icon';
    } catch {
      return false;
    }
  });
  const singlePanel = active === '应用面板' && items.filter(item => item.group === active).length === 1;
  const compact = singlePanel ? panelCompact : preferredCompact;
  const directory = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (term || mobileOpen) return;
    const currentLink = directory.current?.querySelector<HTMLElement>('[aria-current="page"]');
    if (currentLink?.offsetWidth) currentLink.scrollIntoView({ block: 'nearest' });
  }, [current, compact, term, mobileOpen]);
  const drawer = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!mobileOpen) return;
    const currentLink = drawer.current?.querySelector<HTMLElement>('[aria-current="page"]');
    currentLink?.focus({ preventScroll: true });
    currentLink?.scrollIntoView({ block: 'center' });
    const desktop = matchMedia('(min-width:961px)');
    const close = () => {
      if (desktop.matches) onMobileChange(false);
    };
    desktop.addEventListener('change', close);
    return () => desktop.removeEventListener('change', close);
  }, [mobileOpen, onMobileChange]);
  function toggle() {
    if (singlePanel) return setPanelCompact(!compact);
    setCompact(!compact);
    try {
      localStorage.setItem(key, compact ? 'expanded' : 'icon');
    } catch {
      /* Session only when storage is unavailable. */
    }
  }
  const title = compact ? '展开侧栏' : '收起侧栏';
  const filter = (mobile: boolean) => (
    <label>
      <Search size={16} />
      <input
        type='search'
        placeholder='搜索页面与功能'
        aria-label={mobile ? '搜索导航' : '筛选导航'}
        value={query}
        onInput={e => search(e.currentTarget.value)}
        onKeyDown={e => {
          if (e.isComposing || e.altKey || e.metaKey || e.ctrlKey) return;
          if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
            const entries = (mobile ? drawer : directory).current?.querySelectorAll<HTMLButtonElement>('.links section:not([hidden]) button:not([hidden])');
            if (entries?.length) {
              e.preventDefault();
              entries[e.key === 'ArrowDown' ? 0 : entries.length - 1].focus();
            }
          }
          if (e.key === 'Escape' && query) {
            e.preventDefault();
            search('');
          }
          if (e.key === 'Enter' && term) {
            const match = items.find(matches);
            if (match) {
              search('');
              select(match.id);
            }
          }
        }}
      />
    </label>
  );
  const links = (all: boolean) => (
    <div
      data-slot='sidebar-content'
      className='links'
      onKeyDown={e => {
        if (e.isComposing || e.altKey || e.metaKey || e.ctrlKey) return;
        const entries = Array.from(e.currentTarget.querySelectorAll<HTMLButtonElement>('section:not([hidden]) button:not([hidden])'));
        const index = entries.indexOf(e.target as HTMLButtonElement);
        if (index < 0) return;
        if (e.key === 'Escape' && term) {
          e.preventDefault();
          search('');
          e.currentTarget.closest('dialog,nav')?.querySelector<HTMLInputElement>('input[type=search]')?.focus();
          return;
        }
        if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') return;
        const next = nextIndex(e.key, index, entries.length);
        if (next === undefined) return;
        e.preventDefault();
        entries[next].focus();
      }}
    >
      {groups.map(group => (
        <section key={group} aria-label={group} hidden={!all && !term && !compact && group !== active}>
          {items
            .filter(item => item.group === group)
            .map(item => (
              <Button
                variant='ghost'
                key={item.id}
                hidden={(all || !compact) && !matches(item)}
                aria-label={item.label}
                title={item.label}
                aria-current={current === item.id ? 'page' : undefined}
                onClick={() => {
                  search('');
                  select(item.id);
                }}
              >
                <i>{item.icon}</i>
                <span>{item.label}</span>
                <small>{descriptions[item.id] || '应用面板'}</small>
              </Button>
            ))}
        </section>
      ))}
      {term && !items.some(matches) && <p role='status'>没有匹配的页面</p>}
    </div>
  );
  return (
    <>
      <nav aria-label='控制台' data-slot='sidebar' data-state={singlePanel && compact ? 'panel' : compact ? 'collapsed' : 'expanded'}>
        <div className='rail'>
          {groups.map(group => {
            const first = items.find(item => item.group === group);
            if (!first) return null;
            return (
              <Button
                variant='ghost'
                size='icon'
                key={group}
                title={singlePanel && active === group ? title : group}
                aria-label={singlePanel && active === group ? title + '目录' : '进入' + group}
                aria-pressed={active === group}
                onClick={() => {
                  search('');
                  if (singlePanel && active === group) toggle();
                  else select(first.id);
                }}
              >
                {group === '应用面板' ? <PanelsTopLeft /> : first.icon}
                {group === '应用管理' && failed > 0 && <i aria-label={failed + ' 个异常应用'} />}
              </Button>
            );
          })}
          <Button variant='ghost' size='icon' title='更多' aria-label='更多' onClick={account}>
            <Menu />
          </Button>
        </div>
        <div ref={directory} className='directory'>
          <div data-slot='sidebar-header'>
            <div className='directory-search'>
              {filter(false)}
              <CommandMenu
                items={items.map(item => ({ ...item, description: descriptions[item.id] }))}
                select={id => {
                  search('');
                  select(id);
                }}
              />
            </div>
            <Button
              className='sidebar-trigger'
              size='icon'
              variant='ghost'
              onClick={() => {
                search('');
                toggle();
              }}
              aria-label={title}
              title={title}
              aria-expanded={!compact}
            >
              {compact ? <PanelLeftOpen /> : <PanelLeftClose />}
            </Button>
          </div>
          <div className='directory-title'>
            {term ? '搜索结果' : active}
            {back}
          </div>
          {links(false)}
        </div>
        <Button className='menu' variant='ghost' aria-label='导航' aria-haspopup='dialog' aria-expanded={mobileOpen} onClick={() => onMobileChange(true)}>
          <Menu />
        </Button>
      </nav>
      {mobileOpen && (
        <Sheet side='left' title='导航' toolbar={<div className='drawer-search'>{filter(true)}</div>} close={() => onMobileChange(false)}>
          <div ref={drawer}>{links(true)}</div>
        </Sheet>
      )}
    </>
  );
}
