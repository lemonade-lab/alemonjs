import type { Rule } from './CommandTransfer';

export type CommandRow = Rule & {
  trigger: string;
  app: string;
  kind: string;
  matched?: boolean;
  conflict?: boolean;
  permission?: Record<string, string | boolean | string[]>;
  stats?: { calls: number; success: number; avg: number; denied: number };
};
export type Policy = Record<string, boolean | string | number>;
export type Delivery = Policy & { bot: string; destination: string; channel: boolean; webhook: string; clear: boolean };
export type Target = Record<string, string>;
export type Access = Record<string, Target[]>;
export type UpdateRow = {
  name: string;
  branch: string;
  current?: string;
  history: string[];
  hour: number;
  enabled: boolean;
  locked: boolean;
  git: boolean;
  mode?: string;
  phase?: string;
  canRestore: boolean;
};
export type Inspection = { branch: string; branches: string[]; commits: string[]; current?: string; diff?: string; local?: string; versions: string[] };
type Task = {
  id: string;
  appName: string;
  label: string;
  type: string;
  mode: string;
  cron?: string;
  ms?: number;
  running: boolean;
  status?: string;
  cancellable: boolean;
  next: number;
  skipped: number;
  timeout: number;
  history: { start: number; elapsed: number; outcome: string; reason: string }[];
};
// The result of ops-read depends on its page selector. Detail requests use the same endpoint.
export type Responses = {
  updates: {
    health: {
      ready: boolean;
      safe: boolean;
      reason: string;
      guarded: boolean;
      tasks: number;
      delay: number;
      resources: { name: string; count: number; released: number; residual: number; kinds: string[] }[];
      handover: { name: string; pending: number; dispatched: number; expired: number; rejected: number }[];
    };
    observations?: { name: string; state: string; calls: number; failed: number; avg: number }[];
    results: { name: string; result: string }[];
    items: UpdateRow[];
  };
  inspect: Inspection;
  scope: { items: { name: string; access: Access }[] };
  probe: { allowed: boolean; rule: string };
  commands: CommandRow[];
  backups: { items: { id: string; action: string; time: number; actor: string }[]; hour: number };
  diff: { path: string[]; now: string; saved: string; effect: string }[];
  traffic: { rule: Policy; active: boolean; window: { pending: number } };
  alerts: { rule?: Policy; events: { time: number; text: string; result: string }[] };
  tasks: { tasks: Task[]; completed: Task[] };
};
