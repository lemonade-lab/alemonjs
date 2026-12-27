import type { Workflow } from '../../../../packages/alemonjs/src/types/workflow';
export type { Predicate, Workflow, FlowReport, Trigger, FlowSample, Condition, Operation, Destination } from '../../../../packages/alemonjs/src/types/workflow';
import type { CommandPermission } from '../../../../packages/alemonjs/src/types/console-debug';
export type { CommandPermission, MessageTrace, TraceStep, TestReply } from '../../../../packages/alemonjs/src/types/console-debug';
import type { ReplyBlock } from '../../../../packages/alemonjs/src/types/console-design';
export type { ReplyBlock, CanvasLayer, ReplyCanvas } from '../../../../packages/alemonjs/src/types/console-design';
import { resolveAPIUrl, type RuntimeApp } from './runtime';

export type Rule = {
  permission?: CommandPermission;
  blocks?: ReplyBlock[];
  trigger: string;
  aliases: string[];
  enabled: boolean;
  text: string;
  image: string;
  help: boolean;
  automatic: boolean;
};
export type Plugin = {
  location: { main: boolean; fragments: string[] } | null;
  name: string;
  order: number;
  enabled: boolean;
  prefix: string;
  fields: { key: string; title: string; value: Value; type: string; secret: boolean; required: boolean }[];
  channelMentionOnly?: boolean;
};
export type Value = string | number | boolean | null;
export type EventReply = { event: string; enabled: boolean; forward: boolean; blocks: ReplyBlock[] };
export type State = {
  eventNames: Record<string, string>;
  responses: EventReply[];
  revision: string;
  workflowError: string;
  configuredHooks: string[];
  workflows: Workflow[];
  actions: { id: string; app: string; title: string; example: string }[];
  timezone: string;
  fields: { path: string; title: string; initial: Value; options?: string[]; hint: string; restart?: boolean }[];
  values: Record<string, Value>;
  apps: Plugin[];
  exportablePlugins: string[];
  rules: Rule[];
  runtime: RuntimeApp[];
  variables: { key: string; title: string; example: string }[];
  permissions: Record<string, CommandPermission>;
  testPlugins: string[];
  commands: { id: string; app: string; trigger: string; kind: string; description?: string }[];
  assets: string[];
  uploaded?: string;
  movedCount?: number;
};
export class AdminError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
  }
}

export async function admin<T = State>(token: string, path = 'state', revision = '', body?: unknown): Promise<T> {
  const file = body instanceof File;
  const res = await fetch(resolveAPIUrl('api/console/' + path), {
    method: body === undefined ? 'GET' : 'POST',
    headers: { Authorization: 'Bearer ' + token, 'X-Console-Revision': revision, 'Content-Type': file ? 'application/octet-stream' : 'application/json' },
    body: file ? body : JSON.stringify(body),
    signal: AbortSignal.timeout(path === 'manage' ? 900000 : 45000)
  });
  if (!res.headers.get('content-type')?.includes('application/json')) throw Error('请检查服务版本及代理路径');
  const result = await res.json();
  if (!res.ok) throw new AdminError(result.message, res.status);
  return result.data;
}
