// Public, in-process primitives for trusted plugins. No HTTP routes or session secrets.
export { requirePanelSession, registerPanelRoutes } from './application/runtime/console/auth.js';
export { policies } from './application/runtime/console/permission.js';
export { catalog } from './application/runtime/console/replies.js';
export { variableList } from './application/runtime/console/variables.js';
export { connectionSnapshot } from './application/runtime/console/connections.js';
export { estimateMaterials } from './application/media-plan.js';
export { imagesIn } from './application/runtime/console/bubbles.js';
export {
  assetId,
  assetPattern,
  assetFile,
  check,
  ConsoleError,
  validateBlocks,
  hash,
  home,
  validateImage,
  validateCanvas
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
import { upload } from './application/runtime/console/storage.js';
import { setPolicy } from './application/runtime/console/permission.js';

// Do not hand out raw file writers. Revalidate at each mutation, including after awaits.
export function panelWriter(ctx: Parameters<typeof requirePanelSession>[0]) {
  const allow = (action: string) => requirePanelSession(ctx, action);
  return {
    upload(data: Buffer) {
      allow('upload');
      return upload(data);
    },
    setPolicy(id: string, value: Parameters<typeof setPolicy>[1]) {
      allow('permission');
      return setPolicy(id, value);
    }
  };
}
export { avatarSource };
export { composeBubbles } from './application/runtime/console/blocks.js';
export { invalidMention } from './application/runtime/console/bubbles.js';
export { resolveValues } from './application/runtime/console/variables.js';
export { permissionReason, validatePermission } from './application/runtime/console/permission.js';
export { reportCommand } from './application/runtime/lifecycle-callbacks.js';
export { evaluateAccess } from './common/access-policy.js';
export { panelActions } from './application/runtime/panel-runtime.js';
export { registerPanelRuntime } from './application/runtime/panel-runtime.js';
export type * from './types/workflow.js';
