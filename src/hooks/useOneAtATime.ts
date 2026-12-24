import { useCallback, useRef, useState } from 'react';

/**
 * An action that is not started again while it runs: the second click of a
 * double click, which comes before the button is drawn disabled, does
 * nothing. `busy` is for the button. A failure passes through to the caller.
 */
export function useOneAtATime() {
  const running = useRef(false);
  const [busy, setBusy] = useState(false);
  const run = useCallback(async <T>(action: () => Promise<T>): Promise<T | undefined> => {
    if (running.current) return undefined;
    running.current = true;
    setBusy(true);
    try {
      return await action();
    } finally {
      running.current = false;
      setBusy(false);
    }
  }, []);
  return { busy, run };
}
