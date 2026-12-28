/**
 * The languages visitors read the widgets in (shared/visitorLanguages.ts,
 * docs/visitor-widget/P2A.md).
 *
 *   - Super Admin → Widget settings: GET / PUT /api/admin/visitor-languages,
 *     the running edition's list.
 *   - Widget → Appearance → Language: what the workspace may choose from,
 *     which GET /api/widget-settings/:id answers beside the settings
 *     (useWidgetSettings puts it here, so it is no request of its own).
 *
 * A failed request keeps the server's code and the language it names, so a
 * page can explain it in the dashboard's language.
 */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { API_BASE } from '@/lib/api';
import { visitorLanguagesEn } from '@/i18n/visitorLanguages';
import type { useTranslation } from '@/i18n';
import type { Edition } from '../../shared/edition';
import { visitorLanguage, type TextDirection } from '../../shared/visitorLanguages';
import type { VisitorLanguageReview } from '../../shared/visitorLanguageReview';

/** A failed save or read, with the server's code and the language it names. */
export class VisitorLanguagesError extends Error {
  readonly code: string;
  readonly status: number;
  readonly language: string | null;

  constructor(code: string, status: number, language: string | null) {
    super(code);
    this.name = 'VisitorLanguagesError';
    this.code = code;
    this.status = status;
    this.language = language;
  }
}

export interface AdminVisitorLanguage {
  id: string;
  name: string;
  english: string;
  dir: TextDirection;
  /** English, Persian and Turkish: written in the widget itself. */
  builtIn: boolean;
  /** This build has its files. */
  shipped: boolean;
  /** Who read its translation; null for a built-in language or one without files. */
  review: 'machine' | 'native' | null;
  /** What the automatic checks say (shared/visitorLanguageReview.ts); null: not checked. Absent on an older backend. */
  checks?: VisitorLanguageReview | null;
}

export interface AdminVisitorLanguages {
  edition: Edition;
  /** False before migration 461: nothing can be saved. */
  ready: boolean;
  /** Published, in the widget's order. */
  enabled: string[];
  /** Seen by the Super Admin only. Absent on an older backend, which cannot keep one. */
  preview?: string[];
  fallback: string | null;
  languages: AdminVisitorLanguage[];
  /** What widgets speak while the list is empty, and what the AI and the e-mails do unless turned on for more. */
  regionLanguages: string[];
  updatedAt: string | null;
  /** The reply e-mail in the visitor's language; `ready` is false before migration 461e. Absent on an older backend. */
  mail?: { ready: boolean; enabled: boolean };
}

export const ADMIN_VISITOR_LANGUAGES_QUERY_KEY = ['admin', 'visitor-languages'] as const;

async function adminFetch<T = AdminVisitorLanguages>(init?: RequestInit, path = ''): Promise<T> {
  const res = await fetch(`${API_BASE}/api/admin/visitor-languages${path}`, {
    credentials: 'include',
    ...init,
    headers: { 'Content-Type': 'application/json' },
  });
  const body = (await res.json().catch(() => ({}))) as { error?: unknown; id?: unknown };
  if (!res.ok) {
    throw new VisitorLanguagesError(
      typeof body.error === 'string' ? body.error : `HTTP ${res.status}`, res.status, typeof body.id === 'string' ? body.id : null,
    );
  }
  return body as unknown as T;
}

export function useAdminVisitorLanguages() {
  return useQuery({ queryKey: ADMIN_VISITOR_LANGUAGES_QUERY_KEY, queryFn: () => adminFetch() });
}

export function useSaveAdminVisitorLanguages() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: { enabled: string[]; preview?: string[]; fallback: string | null }) => adminFetch({ method: 'PUT', body: JSON.stringify(input) }),
    onSuccess: (data) => {
      qc.setQueryData(ADMIN_VISITOR_LANGUAGES_QUERY_KEY, data);
      // The call center's language lists read the same languages.
      void qc.invalidateQueries({ queryKey: ['call-center'] });
      void qc.invalidateQueries({ queryKey: ['widget-settings'] });
    },
  });
}

/** The switch "Mail visitors in their widget's language", saved apart from the list. */
export function useSaveAdminVisitorMail() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (enabled: boolean) => adminFetch<Pick<AdminVisitorLanguages, 'mail'>>({ method: 'PUT', body: JSON.stringify({ enabled }) }, '/mail'),
    onSuccess: ({ mail }) => {
      qc.setQueryData<AdminVisitorLanguages>(ADMIN_VISITOR_LANGUAGES_QUERY_KEY, (before) => before && { ...before, mail });
    },
  });
}

/** What GET /api/widget-settings/:id says a workspace may choose from. */
export interface WorkspaceVisitorLanguages {
  /** False: the Super Admin set none up, and the widget speaks the platform's own languages. */
  on: boolean;
  offered: { id: string; name: string; dir: TextDirection }[];
  fallback: string | null;
  /** The Super Admin has set them up, and the workspace's plan does not have them. */
  locked?: boolean;
  /** The reply e-mail speaks them on other plans, not on this one. */
  mail_locked?: boolean;
}

export const visitorLanguagesQueryKey = (workspaceId: string | undefined) => ['widget-visitor-languages', workspaceId] as const;

/** Null until the settings are read, from an older backend, and while the server cannot read the list. */
export function useWorkspaceVisitorLanguages(workspaceId: string | undefined): WorkspaceVisitorLanguages | null {
  const { data } = useQuery<WorkspaceVisitorLanguages | null>({
    queryKey: visitorLanguagesQueryKey(workspaceId),
    queryFn: async () => null,
    enabled: false,
  });
  return data ?? null;
}

/** A language's own name ("Deutsch"); the id for one the registry does not have. */
export const visitorLanguageName = (id: string): string => visitorLanguage(id)?.name ?? id;

/** Their own names in a sentence of the panel, each in one piece whatever way it is read ("Deutsch · العربية."). */
export const visitorLanguageNames = (ids: readonly string[]): string => ids.map((id) => `\u2068${visitorLanguageName(id)}\u2069`).join(' · ');

/** A language's name in the dashboard's language ("آلمانی"), else in English. */
export function visitorLanguageLabel(id: string, locale: string): string {
  try {
    const name = new Intl.DisplayNames([locale], { type: 'language' }).of(id);
    if (name && name !== id) return name;
  } catch { /* a browser without it, or an id it does not take */ }
  return visitorLanguage(id)?.english ?? id;
}

/** The words for a refusal about visitor languages; null for any other code. */
export function visitorLanguageErrorText(t: ReturnType<typeof useTranslation>['t'], code: unknown, language?: unknown): string | null {
  if (typeof code !== 'string' || !Object.prototype.hasOwnProperty.call(visitorLanguagesEn.errors, code)) return null;
  return t(`visitorLanguages.errors.${code}` as Parameters<typeof t>[0], { language: typeof language === 'string' ? visitorLanguageName(language) : '' });
}
