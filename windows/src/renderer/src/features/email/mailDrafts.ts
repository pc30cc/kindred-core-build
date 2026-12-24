import { create } from 'zustand'
import { forgetWithAccount } from '@/lib/accountData'

export interface MailDraft {
  to: string
  subject: string
  body: string
}

const EMPTY: MailDraft = { to: '', subject: '', body: '' }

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
    clear: () => useStore.setState((s) => ({ drafts: { ...s.drafts, [key]: EMPTY } })),
    setSending: (on: boolean) => useStore.setState((s) => ({ sending: { ...s.sending, [key]: on } })),
  }
}
