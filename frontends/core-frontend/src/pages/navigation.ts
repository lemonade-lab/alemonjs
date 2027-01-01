import { createContext } from 'preact';
import { useContext } from 'preact/hooks';
import type { Rule } from './CommandTransfer';

// Static console URLs stay independent of the server's mount path and dynamic panel order.
export const paths = [
  'overview',
  'apps',
  'performance',
  'market',
  'installs',
  'settings',
  'roles',
  'logs',
  'traces',
  'debug',
  'updates',
  'scope',
  'commands',
  'backups',
  'traffic',
  'alerts',
  'tasks',
  'connections',
  'failures',
  'plugin',
  'transfer',
  'files',
  'members',
  'recovery',
  'rule',
  'processor',
  'events'
];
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
