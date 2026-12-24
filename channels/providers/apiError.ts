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
