import { create } from 'zustand'
import { api, ApiError } from '@/api/client'
import type { Colleague, ColleaguesResponse } from '@/api/types'
import { forgetWithAccount } from '@/lib/accountData'
import { useApp } from '@/store/app'

export function colleagueName(c: Pick<Colleague, 'full_name' | 'email'>): string {
  return c.full_name?.trim() || c.email || '—'
}

// Shared with the background poller, which keeps the rail's badge current.
export const useColleagues = create<{ data: ColleaguesResponse | null; error: ApiError | null; set(d: ColleaguesResponse | null, e?: ApiError | null): void }>((set) => ({
  data: null,
  error: null,
  set: (data, error = null) => set({ data, error }),
}))

/** The workspace the list in the store belongs to. */
let listed: string | null = null
forgetWithAccount(() => {
  listed = null
  useColleagues.getState().set(null)
})

export async function refreshColleagues(workspaceId: string) {
  // The list on screen is the current workspace's: not the last one's, and not a late answer for it.
  const current = () => useApp.getState().workspace?.id === workspaceId
  if (!current()) return
  if (listed !== workspaceId) {
    listed = workspaceId
    useColleagues.getState().set(null)
  }
  try {
    const data = await api.colleagues(workspaceId)
    if (!current()) return
    useColleagues.getState().set(data)
    useApp.getState().setUnread('colleagues', data.total_unread ?? data.colleagues.reduce((n, c) => n + (c.unread ?? 0), 0))
  } catch (e) {
    if (!current()) return
    if (!useColleagues.getState().data) useColleagues.getState().set(null, e instanceof ApiError ? e : new ApiError('transport'))
  }
}
