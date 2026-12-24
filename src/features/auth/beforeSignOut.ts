/**
 * What has to be told to the server while this browser is still signed in: it
 * runs before the sign-out request, which ends the session those requests need
 * (a call hangs up: TeamCallContext.tsx, DeskCallConsole.tsx,
 * OperatorCallContext.tsx). A slow or failed one never
 * keeps anyone signed in: the sign-out waits MAX_WAIT_MS at most.
 */
const MAX_WAIT_MS = 2_000;

const tasks = new Set<() => Promise<void>>();

/** Registers [task] until the returned function is called. */
export function beforeSignOut(task: () => Promise<void>): () => void {
  tasks.add(task);
  return () => { tasks.delete(task); };
}

export async function runBeforeSignOut(): Promise<void> {
  if (tasks.size === 0) return;
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([
    Promise.allSettled([...tasks].map((task) => task())),
    new Promise<void>((resolve) => { timer = setTimeout(resolve, MAX_WAIT_MS); }),
  ]);
  clearTimeout(timer);
}
