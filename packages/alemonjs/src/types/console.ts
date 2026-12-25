import type { Events } from './event/map.js';

/** A provider is evaluated once per matching message. The editor only sees example. */
export type ConsoleVariable = {
  title: string;
  example: string | number | boolean;
  resolve: (event: Events['message.create' | 'private.message.create'], signal: AbortSignal) => string | number | boolean | Promise<string | number | boolean>;
};
export type { CanvasLayer, ReplyCanvas, ReplyBlock } from './console-design.js';
