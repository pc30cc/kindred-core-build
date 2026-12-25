/** A provider that refused a call, or could not be reached: every client here throws this. */
export class TelegramApiError extends Error {
  constructor(
    message: string,
    readonly httpStatus: number,
    readonly errorCode: number | null,
    readonly retryAfterSeconds: number | null,
    readonly retryable: boolean,
    /**
     * The code to store and show (shared/plugins/errorCodes.ts) where the HTTP
     * status says too little: Meta answers 400 to nearly everything.
     */
    readonly reason: string | null = null,
  ) {
    super(message);
    this.name = 'TelegramApiError';
  }
}

/**
 * The provider had said yes (2xx) when the rest of its answer was lost. A
 * question may be asked again; what was to be done is done, and asking again
 * would do it twice.
 */
export class LostAnswerError extends TelegramApiError {
  constructor(message: string) {
    super(message, 0, null, null, true);
    this.name = 'LostAnswerError';
  }
}

/** A call that got no answer, or only the head of one (`response`). */
export function transportFailure(message: string, response: Response | null): TelegramApiError {
  return response?.ok ? new LostAnswerError(message) : new TelegramApiError(message, 0, null, null, true);
}

/**
 * A question the provider understood and answered with no: this person's
 * profile is not given, there is no such user. Trouble on the way, a limit and
 * an access that no longer works tell nothing of what was asked.
 */
export function isAnsweredNo(err: unknown): boolean {
  return err instanceof TelegramApiError && !err.retryable && err.httpStatus >= 400 && err.httpStatus !== 401 && err.errorCode !== 190;
}
