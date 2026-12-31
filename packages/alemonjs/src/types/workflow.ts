export type FlowPart = { type: 'text' | 'image' | 'mention' | 'canvas'; value: string; clipped?: boolean };
export type WorkflowOutput = string | Record<string, string | number | boolean>;
export type Destination = { platform: string; botId: string; scope: 'group' | 'channel' | 'c2c' | 'direct'; targetId: string };
export type WorkflowContext = Destination & {
  trigger: 'webhook' | 'timer';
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
