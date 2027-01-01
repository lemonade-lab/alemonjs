import {
  type LucideIcon,
  Activity,
  AlertTriangle,
  Bell,
  Clock,
  Command,
  Download,
  FileUp,
  History,
  LayoutDashboard,
  MessagesSquare,
  PanelsTopLeft,
  Radio,
  Route,
  Settings2,
  ShieldCheck,
  SlidersHorizontal,
  Store,
  Terminal,
  ToggleRight,
  Users
} from 'lucide-preact';
import { createContext } from 'preact';
import { useContext } from 'preact/hooks';
import type { Rule } from './CommandTransfer';

// Static console URLs stay independent of the server's mount path and dynamic panel order.
// The numeric order is shared with existing navigation actions and panel IDs.
export const routes: [string, string, LucideIcon][] = [
  ['overview', '运行概览', LayoutDashboard],
  ['apps', '应用管理', PanelsTopLeft],
  ['performance', '性能监控', Activity],
  ['market', '应用市场', Store],
  ['installs', '安装记录', History],
  ['settings', '框架配置', Settings2],
  ['roles', '角色与权限', ShieldCheck],
  ['logs', '实时日志', Terminal],
  ['traces', '消息追踪', Route],
  ['debug', '消息调试', MessagesSquare],
  ['updates', '更新中心', Download],
  ['scope', '作用范围', Users],
  ['commands', '指令管理', Command],
  ['backups', '配置历史', History],
  ['traffic', '维护与流量', SlidersHorizontal],
  ['alerts', '异常告警', Bell],
  ['tasks', '定时任务', Clock],
  ['connections', '平台连接', Radio],
  ['failures', '异常应用', AlertTriangle],
  ['plugin', '插件配置', Settings2],
  ['transfer', '指令转移', FileUp],
  ['files', '配置文件管理', Settings2],
  ['members', '成员管理', Users],
  ['recovery', '安全模式', ShieldCheck],
  ['rule', '指令规则', Command],
  ['processor', '消息处理', MessagesSquare],
  ['events', '事件开关', ToggleRight]
];
const paths = routes.map(r => r[0]);
export const pages = routes.map(r => r[1]);
export const sections = [5, 25, 26];
export function readPage(panelId: (name: string) => number) {
  const [, slug, encoded] = location.hash.split('/');
  const page = Math.max(0, paths.indexOf(slug));
  try {
    if (slug === 'panel' && encoded) return { page: panelId(decodeURIComponent(encoded)), detail: '' };
    return { page, detail: [19, 24].includes(page) ? decodeURIComponent(encoded || '') : '' };
  } catch {
    if (slug === 'panel' && encoded) return { page: panelId(decodeURIComponent(encoded)), detail: '' };
    return { page, detail: '' };
  }
}
export function pageUrl(page: number, detail: string, panels: Map<string, number>) {
  if (page >= paths.length) {
    const panel = Array.from(panels).find(([, id]) => id === page);
    if (panel) return '#/panel/' + encodeURIComponent(panel[0]);
  }
  return '#/' + (paths[page] ?? 'overview') + (detail ? '/' + encodeURIComponent(detail) : '');
}
type Location = {
  page: number;
  detail: string;
  open: (page: number, detail?: string) => void;
  saved: (page: number) => void;
  rules: Rule[];
  setRules: (r: Rule[]) => void;
};
export const Navigation = createContext<Location | null>(null);
export function useNavigation() {
  const navigation = useContext(Navigation);
  if (!navigation) throw new Error('Missing Navigation provider');
  return navigation;
}
