export type CommandPermission = {
  enabled: boolean;
  scope: 'all' | 'channel' | 'private';
  master: boolean;
  mention: boolean;
  users: string[];
  deniedUsers: string[];
  channels: string[];
  deniedChannels: string[];
  platforms: string[];
  bots: string[];
};
export type TraceStep = { at: number; stage: string; detail: string; app?: string; kind: 'info' | 'skip' | 'deny' | 'error' | 'success' | 'probe' };
export type MessageTrace = {
  id: string;
  time: number;
  mode: 'live' | 'test';
  platform: string;
  scope: string;
  messageId: string;
  duration: number;
  steps: TraceStep[];
  reason: string;
  attempted: boolean;
  delivered: boolean;
};
export type TestReply = { type: 'text' | 'asset' | 'image'; value: string };
