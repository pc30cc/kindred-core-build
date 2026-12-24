import { toast } from 'sonner'
import { ApiError } from '@/api/client'
import type { PendingFile } from '@/features/chat/Composer'
import { translate, type Language } from '@/i18n'

/** What was not sent and goes back into the composer. */
export interface Unsent {
  text: string
  files: PendingFile[]
}

/**
 * Sends what is in the composer: the text alone, or one message per file with
 * the caption on the first. Stops at the first message that fails and answers
 * with it and everything after it, so nothing already delivered is sent
 * again; null when all of it went.
 *
 * `key` names the first message. A later file has no text, so its own id is
 * its key, the same one when it is sent again.
 */
export async function sendInOrder(
  text: string,
  files: PendingFile[],
  key: string,
  send: (text: string, file: PendingFile | null, key: string) => Promise<boolean>,
): Promise<Unsent | null> {
  if (files.length === 0) return (await send(text, null, key)) ? null : { text, files }
  for (const [i, file] of files.entries()) {
    if (!(await send(i === 0 ? text : '', file, i === 0 ? key : file.id))) return { text: i === 0 ? text : '', files: files.slice(i) }
  }
  return null
}

/** Why a message did not go, in the operator's language. */
export function toastSendFailure(e: unknown, language: Language): void {
  if (e instanceof ApiError && e.status === 415) toast.error(translate(language, 'fileTypeNotAllowed'))
  else if (e instanceof ApiError && e.status === 413) toast.error(translate(language, 'fileTooLarge'))
  else toast.error(translate(language, 'offlineTitle'), { description: translate(language, 'offlineBody') })
}
