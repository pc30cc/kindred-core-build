/**
 * Widget → Appearance: the pictures of the home cards and the measured reply
 * time (docs/visitor-widget/P1.md §3 and §5).
 *
 * A picture is uploaded on its own (POST …/home-image: the server stores the
 * bytes under a key it builds and writes no row) and belongs to a card only
 * once the cards are saved. One the person gave up before that is deleted
 * (DELETE …/home-image); one a saved card stops naming is deleted by the save.
 */
import { useCallback, useEffect, useRef } from 'react';
import { useQuery } from '@tanstack/react-query';
import { API_BASE } from '@/lib/api';
import { HOME_CARD_LIMITS, homeCardImageKeys, type HomeCard, type PanelHomeCard } from '../../shared/widgetHomeCards';

/** A refused picture request: the server's code (`network` without an answer). */
export class HomeImageError extends Error {
  readonly code: string;
  readonly status: number;
  constructor(code: string, status: number) {
    super(code);
    this.name = 'HomeImageError';
    this.code = code;
    this.status = status;
  }
}

async function homeImageRequest<T>(workspaceId: string, init: RequestInit): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`${API_BASE}/api/widget-settings/${workspaceId}/home-image`, {
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      ...init,
    });
  } catch {
    throw new HomeImageError('network', 0);
  }
  const body = (await res.json().catch(() => ({}))) as { error?: string };
  if (!res.ok) throw new HomeImageError(body.error || `http_${res.status}`, res.status);
  return body as T;
}

const deleteHomeImage = (workspaceId: string, key: string) =>
  homeImageRequest(workspaceId, { method: 'DELETE', body: JSON.stringify({ key }), keepalive: true });

export const HOME_IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/webp'] as const;

export interface UploadedHomeImage {
  key: string;
  url: string;
}

const keysOf = (cards: readonly PanelHomeCard[] | null | undefined) => homeCardImageKeys((cards ?? []) as HomeCard[]);

/**
 * Uploads for the cards being edited, and the deletion of the ones that end
 * up on no card: replaced or removed before the save, or put back by a refused
 * one. `cards` is what the editor shows, `saved` what the server holds.
 * `waiting` says the cards are not on their way to the server (one is not
 * finished): leaving the page then gives up what was uploaded for them.
 */
export function useHomeImages(
  workspaceId: string | undefined,
  { cards, saved, waiting, onDeleteFailed }: {
    cards: readonly PanelHomeCard[];
    saved: readonly PanelHomeCard[] | null | undefined;
    waiting: boolean;
    onDeleteFailed: (err: unknown) => void;
  },
) {
  /** Uploaded here and placed on a card, not known to be saved. */
  const placed = useRef(new Set<string>());
  const latest = useRef({ workspaceId, cards, saved, waiting, onDeleteFailed });
  latest.current = { workspaceId, cards, saved, waiting, onDeleteFailed };

  const giveUp = useCallback((key: string) => {
    placed.current.delete(key);
    const now = latest.current;
    // A saved card names it: the save that drops it deletes it.
    if (!now.workspaceId || keysOf(now.saved).includes(key)) return;
    deleteHomeImage(now.workspaceId, key).catch((err: unknown) => latest.current.onDeleteFailed(err));
  }, []);

  useEffect(() => {
    const shown = new Set(keysOf(cards));
    for (const key of [...placed.current]) if (!shown.has(key)) giveUp(key);
  }, [cards, giveUp]);

  useEffect(() => () => {
    const now = latest.current;
    if (!now.waiting || !now.workspaceId) return;
    const stored = keysOf(now.saved);
    for (const key of placed.current) if (!stored.includes(key)) void deleteHomeImage(now.workspaceId, key).catch(() => undefined);
  }, []);

  /** Stores the file; the caller puts the key on its card, or `giveUp`s it. */
  const upload = useCallback(async (file: File): Promise<UploadedHomeImage> => {
    const ws = latest.current.workspaceId;
    if (!ws) throw new HomeImageError('network', 0);
    if (!(HOME_IMAGE_TYPES as readonly string[]).includes(file.type)) throw new HomeImageError('unsupported_image_type', 415);
    if (file.size > HOME_CARD_LIMITS.imageBytes) throw new HomeImageError('file_too_large', 413);
    if (!file.size) throw new HomeImageError('empty_file', 400);
    const bytes = new Uint8Array(await file.arrayBuffer());
    let binary = '';
    for (let i = 0; i < bytes.length; i += 1) binary += String.fromCharCode(bytes[i]);
    return homeImageRequest<UploadedHomeImage>(ws, {
      method: 'POST',
      body: JSON.stringify({ contentType: file.type, data: btoa(binary), fileName: file.name }),
    });
  }, []);

  /** The key is on a card now: watched until it is saved or left out. */
  const place = useCallback((key: string) => { placed.current.add(key); }, []);

  return { upload, place, giveUp };
}

/** GET …/reply-estimate: the whole workspace at this hour. */
export interface WidgetReplyEstimate {
  sample: number;
  minSample: number;
  windowDays: number;
  minutes: number | null;
  reason: 'ok' | 'too_few' | 'too_slow' | 'unavailable';
}

export function useWidgetReplyEstimate(workspaceId: string | undefined, enabled: boolean) {
  return useQuery({
    queryKey: ['widget-reply-estimate', workspaceId],
    queryFn: async () => {
      const res = await fetch(`${API_BASE}/api/widget-settings/${workspaceId}/reply-estimate`, { credentials: 'include' });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json.error || `Load failed: ${res.status}`);
      return json as WidgetReplyEstimate;
    },
    enabled: !!workspaceId && enabled,
    retry: false,
    staleTime: 5 * 60_000,
  });
}
