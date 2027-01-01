import { useLayoutEffect, useRef } from 'preact/hooks';

// Wait for each request to finish before scheduling the next. Hidden tabs do no polling.
export function useVisiblePoll(enabled: boolean, delay: number, task: (signal: AbortSignal) => Promise<void>, immediate = false) {
  const latest = useRef(task);
  latest.current = task;
  useLayoutEffect(() => {
    if (!enabled) return;
    const controller = new AbortController();
    const { signal } = controller;
    let pending = false;
    let timer: ReturnType<typeof setTimeout>;
    function schedule() {
      clearTimeout(timer);
      if (!signal.aborted && !document.hidden) timer = setTimeout(run, delay);
    }
    async function run() {
      clearTimeout(timer);
      if (pending || signal.aborted || document.hidden) return;
      pending = true;
      try {
        await latest.current(signal);
      } finally {
        pending = false;
        schedule();
      }
    }
    if (immediate) void run();
    else schedule();
    document.addEventListener('visibilitychange', run);
    window.addEventListener('focus', run);
    return () => {
      controller.abort();
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', run);
      window.removeEventListener('focus', run);
    };
  }, [enabled, delay, immediate]);
}
