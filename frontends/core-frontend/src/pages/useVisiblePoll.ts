import { useEffect, useRef } from 'preact/hooks';

// Wait for each request to finish before scheduling the next. Hidden tabs do no polling.
export function useVisiblePoll(enabled: boolean, delay: number, task: () => Promise<void>) {
  const latest = useRef(task);
  latest.current = task;
  useEffect(() => {
    if (!enabled) return;
    let stopped = false;
    let pending = false;
    let timer: ReturnType<typeof setTimeout>;
    function schedule() {
      clearTimeout(timer);
      if (!stopped && !document.hidden) timer = setTimeout(run, delay);
    }
    async function run() {
      clearTimeout(timer);
      if (pending || stopped || document.hidden) return;
      pending = true;
      try {
        await latest.current();
      } finally {
        pending = false;
        schedule();
      }
    }
    schedule();
    document.addEventListener('visibilitychange', run);
    window.addEventListener('focus', run);
    return () => {
      stopped = true;
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', run);
      window.removeEventListener('focus', run);
    };
  }, [enabled, delay]);
}
