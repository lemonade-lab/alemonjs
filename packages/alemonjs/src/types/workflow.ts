import type { ReplyBlock } from './console-design.js';
export type FlowPart = { type: 'text' | 'image' | 'mention' | 'canvas'; value: string; clipped?: boolean };
export type WorkflowOutput = string | Record<string, string | number | boolean>;
export type Destination = { platform: string; botId: string; scope: 'group' | 'channel' | 'c2c' | 'direct'; targetId: string };
export type WorkflowContext = Destination & {
  trigger: Trigger['kind'];
  guildId?: string;
  payload?: Readonly<Record<string, string | number | boolean>>;
  userId: string;
  userName: string;
  text: string;
  master: boolean;
  mention: boolean;
  time: string;
};
export type WorkflowAction = {
  title: string;
  /** Safe example for the editor. Simulation never calls run. */
  example: WorkflowOutput;
  run: (input: string, context: Readonly<WorkflowContext>, signal: AbortSignal) => WorkflowOutput | Promise<WorkflowOutput>;
};
export type Trigger =
  | { kind: 'message'; match: 'exact' | 'prefix' | 'contains'; text: string }
  | { kind: 'join' | 'leave'; channelId?: string }
  | { kind: 'webhook'; target: Destination }
  | { kind: 'timer'; at: string; days: number[]; target: Destination };
export type Operation =
  | { kind: 'delay'; seconds: number }
  | { kind: 'send'; text?: string; blocks?: ReplyBlock[] }
  | { kind: 'call'; action: string; input: string };
export type Predicate = {
  field: Exclude<keyof WorkflowContext, 'payload'> | 'result' | `result.${string}` | `payload.${string}`;
  operator: 'eq' | 'ne' | 'contains' | 'prefix' | 'gt' | 'lt';
  value: string;
};
export type Condition = Predicate & {
  kind: 'if';
  mode?: 'all' | 'any';
  extra?: Predicate[];
  branches?: { mode: 'all' | 'any'; rules: Predicate[]; then: Operation[] }[];
  yes: Operation[];
  no: Operation[];
};
export type Workflow = { id: string; name: string; enabled: boolean; trigger: Trigger; steps: (Condition | Operation)[] };
export type FlowReport = {
  id: string;
  name: string;
  time: number;
  status: 'waiting' | 'success' | 'skipped' | 'failed';
  steps: { parts?: FlowPart[]; title: string; status: 'ok' | 'skip' | 'error'; detail: string; ms: number }[];
};
export type FlowSample = Destination & {
  avatar?: string;
  guildId?: string;
  body?: string;
  userId: string;
  userName: string;
  text: string;
  mention: boolean;
  date: string;
};
