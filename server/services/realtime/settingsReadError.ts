/**
 * Stored realtime settings could not be read. Whoever would merge a change
 * into them must stop: what comes back in their place is only the defaults.
 */
export class RuntimeSettingsReadError extends Error {
  constructor(what: 'realtime' | 'realtime control', readonly detail: string) {
    super(`The ${what} settings could not be read, so nothing was changed. Try again.`);
    this.name = 'RuntimeSettingsReadError';
  }
}

/** 503 for a failed read (nothing was written, a retry may work), else `fallback`. */
export function settingsErrorStatus(err: unknown, fallback: number): number {
  return err instanceof RuntimeSettingsReadError ? 503 : fallback;
}
