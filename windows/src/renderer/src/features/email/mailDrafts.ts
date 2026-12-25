import { create } from 'zustand'
import { forgetWithAccount } from '@/lib/accountData'

export interface MailDraft {
  to: string
  subject: string
  body: string
}

const EMPTY: MailDraft = { to: '', subject: '', body: '' }

/**
 * What stays of `now` once `sent` has gone out: the words added after it are
 * the next mail. Words changed since stay whole, and so does the mail when it
 * is for someone else by then: which part went is the operator's to tell.
 */
function writtenSince(sent: MailDraft, now: MailDraft): MailDraft {
  if (now.to !== sent.to || now.subject !== sent.subject) return now
  const words = sent.body.trim()
  const text = now.body.trimStart()
  if (!text) return EMPTY
  if (!text.startsWith(words)) return now
  const added = text.slice(words.length)
  // "Monday" that became "Mondays" was changed, not added to.
  if (/^[\p{L}\p{N}\p{M}\p{Cf}]/u.test(added)) return now
  return added.trim() ? { ...now, body: added.trimStart() } : EMPTY
}

/**
 * What is written in each thread and not sent, and which of it is on its way.
 * It outlives the page: a mail refused after its page was left is still in its box.
 */
const useStore = create<{ drafts: Record<string, MailDraft>; sending: Record<string, boolean> }>(() => ({ drafts: {}, sending: {} }))

forgetWithAccount(() => useStore.setState({ drafts: {}, sending: {} }, true))

/** The reply being written in `threadId`, or the workspace's new mail without one. */
export function useMailDraft(workspaceId: string, threadId?: string) {
  const key = `${workspaceId} ${threadId ?? ''}`
  const draft = useStore((s) => s.drafts[key]) ?? EMPTY
  const sending = useStore((s) => !!s.sending[key])
  return {
    draft,
    sending,
    write: (change: Partial<MailDraft>) => useStore.setState((s) => ({ drafts: { ...s.drafts, [key]: { ...EMPTY, ...s.drafts[key], ...change } } })),
    /** `mail` has gone out: its box keeps only what was written since. True when that is nothing. */
    sent: (mail: MailDraft) => {
      const left = writtenSince(mail, useStore.getState().drafts[key] ?? EMPTY)
      useStore.setState((s) => ({ drafts: { ...s.drafts, [key]: left } }))
      return left === EMPTY
    },
    setSending: (on: boolean) => useStore.setState((s) => ({ sending: { ...s.sending, [key]: on } })),
  }
}
