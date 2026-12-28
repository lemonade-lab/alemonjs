import { createContext } from 'preact';
import { useContext, useLayoutEffect, useRef } from 'preact/hooks';
import { useConfirm } from '@/components/ui/alert-dialog';

export const DraftContext = createContext<Set<symbol>>(null!);
function preventLoss(event: BeforeUnloadEvent) {
  event.preventDefault();
  event.returnValue = true;
}
export function useDraftGuard() {
  const drafts = useRef(new Set<symbol>()).current;
  const ask = useConfirm();
  return {
    drafts,
    allow: (title = '离开当前页面') =>
      !drafts.size || ask({ title, description: '当前页面有未保存的修改，继续操作将放弃这些修改。', action: '放弃修改', destructive: true })
  };
}

// Register only while edits exist. A nested editor guards just its own close action.
export function useDraft(dirty: boolean) {
  const drafts = useContext(DraftContext);
  const ask = useConfirm();
  useLayoutEffect(() => {
    if (!dirty) return;
    const key = Symbol();
    drafts.add(key);
    if (drafts.size === 1) window.addEventListener('beforeunload', preventLoss);
    return () => {
      drafts.delete(key);
      if (!drafts.size) window.removeEventListener('beforeunload', preventLoss);
    };
  }, [drafts, dirty]);
  return (close: () => void) => async () => {
    if (!dirty || (await ask({ title: '关闭编辑器', description: '放弃此处未保存的修改？', action: '放弃修改', destructive: true }))) close();
  };
}
export function useChanged(value: unknown) {
  const initial = useRef<string>();
  const serialized = JSON.stringify(value);
  if (initial.current === undefined) initial.current = serialized;
  return useDraft(initial.current !== serialized);
}
