// Public, in-process primitives for trusted plugins. No HTTP routes or session secrets.
export { requirePanelSession, registerPanelRoutes } from './application/runtime/console/auth.js';
export { policies } from './application/runtime/console/permission.js';
export { eventNames, eventReplies, validateEventReply } from './application/runtime/console/event-replies.js';
export { catalog } from './application/runtime/console/replies.js';
export { variableList } from './application/runtime/console/variables.js';
export { capabilities, flows, hookFile } from './application/runtime/console/workflow-store.js';
export { previewFlow, recentFlows, onWorkflowFinished, type FinishedFlow } from './application/runtime/console/workflow.js';
export { connectionSnapshot } from './application/runtime/console/connections.js';
export { estimateMaterials } from './application/media-plan.js';
export { imagesIn } from './application/runtime/console/bubbles.js';
export {
  assetId,
  assetPattern,
  assetFile,
  check,
  ConsoleError,
  content,
  hash,
  home,
  validateRules,
  validateCanvas,
  type Rule
} from './application/runtime/console/storage.js';
import { avatarSource } from './application/runtime/console/avatar.js';
import type { ReplyCanvas } from './types/console-design.js';

export async function renderPreview(canvas: ReplyCanvas, values: Record<string, string>) {
  const { renderCanvas } = await import('./application/runtime/console/render.js');

  return renderCanvas(canvas, values, avatarSource(values.avatar));
}

export { validateSocialBlocks } from './application/hooks/social-content.js';
export type { ReplyBlock } from './types/console-design.js';

import { requirePanelSession } from './application/runtime/console/auth.js';
import { saveRules, upload, atomic, hash } from './application/runtime/console/storage.js';
import { setPolicy } from './application/runtime/console/permission.js';
import { saveEventReply, saveEventReplies } from './application/runtime/console/event-replies.js';
import { saveFlows, hookFile, flows } from './application/runtime/console/workflow-store.js';
import { cancelPending } from './application/runtime/console/workflow.js';
import { rmSync } from 'node:fs';

// Do not hand out raw file writers. Revalidate at each mutation, including after awaits.
export function panelWriter(ctx: Parameters<typeof requirePanelSession>[0]) {
  const allow = (action: string) => requirePanelSession(ctx, action);
  return {
    saveRules(input: unknown) {
      allow('rules');
      return saveRules(input);
    },
    upload(data: Buffer) {
      allow('upload');
      return upload(data);
    },
    setPolicy(id: string, value: Parameters<typeof setPolicy>[1]) {
      allow('permission');
      return setPolicy(id, value);
    },
    saveEventReplies(items: unknown[]) {
      allow('event-reply');
      return saveEventReplies(items);
    },
    saveEventReply(input: unknown) {
      allow('event-reply');
      return saveEventReply(input);
    },
    saveFlows(input: unknown) {
      allow('workflows');
      const previous = flows(true);
      saveFlows(input);
      cancelPending();
      const next = flows();
      for (const job of previous)
        if (job.trigger.kind === 'webhook' && !next.some(x => x.id === job.id && x.trigger.kind === 'webhook')) rmSync(hookFile(job.id), { force: true });
    },
    setHook(id: string, secret: string) {
      allow('rotate-hook');
      atomic(hookFile(id), hash('Bearer ' + secret));
    }
  };
}
