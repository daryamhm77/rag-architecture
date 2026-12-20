import { useEffect, useRef } from 'react';

/**
 * Calls `task` now and then every `intervalMs`, but only while the page is
 * visible: a hidden tab sends no requests, so the dashboard costs no CPU,
 * network or battery in the background. Polling resumes, with one immediate
 * call, when the page becomes visible again.
 */
export function usePolling(task: () => Promise<void>, intervalMs: number, deps: readonly unknown[]): void {
  const latest = useRef(task);
  latest.current = task;

  useEffect(() => {
    const run = (): void => {
      if (!document.hidden) void latest.current();
    };
    run();
    const timer = setInterval(run, intervalMs);
    document.addEventListener('visibilitychange', run);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', run);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the caller lists what should restart polling
  }, [intervalMs, ...deps]);
}
