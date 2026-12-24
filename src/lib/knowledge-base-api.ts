/**
 * Phase 6-S5-R1 — private Knowledge Base API client.
 *
 * All dashboard KB reads/writes go through the Express backend so that the
 * `knowledge_base` module entitlement is enforced server-side. The client
 * never talks to Supabase directly for private KB data.
 */
import { API_BASE } from './api';
import type { KnowledgeBaseArticle, KnowledgeBaseCategory } from '@/types/models';

export type ArticleStatus = 'draft' | 'published' | 'archived';

export interface KnowledgeBaseArticleInput {
  title: string;
  slug: string;
  content: string;
  excerpt: string;
  locale: string;
  status: ArticleStatus;
  category_id: string | null;
  visible_in_widget: boolean;
  /**
   * The workspace member shown as the author in the widget. Omitted: on
   * create the creator, on update unchanged; null: none (any other id that
   * is not a member: 400 invalid_author).
   */
  author_user_id?: string | null;
  /** On update: the `updated_at` the edit was made on; saved since, 409 article_changed. */
  expected_updated_at?: string;
}

export type KnowledgeBaseArticleWithCategory = KnowledgeBaseArticle & {
  knowledge_base_categories: { name: string; slug: string } | null;
};

export class KnowledgeBaseApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly upgradeRequired: boolean;
  readonly plan: string | null;
  /** The permission a 403 knowledge_base_permission_denied names. */
  readonly permission: string | null;

  constructor(status: number, body: Record<string, unknown>) {
    const code = typeof body.error === 'string' ? body.error : 'knowledge_base_request_failed';
    super(code);
    this.name = 'KnowledgeBaseApiError';
    this.status = status;
    this.code = code;
    this.upgradeRequired = body.upgrade_required === true;
    this.plan = typeof body.plan === 'string' ? body.plan : null;
    this.permission = typeof body.permission === 'string' ? body.permission : null;
  }
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${API_BASE}/api/knowledge-base${path}`, {credentials: 'include', 
    ...init,
    headers: {
      // Without an explicit JSON content type the Express body parser skips the
      // payload, so PATCH/POST silently become no-ops (e.g. status never saved).
      ...(init?.body ? { 'Content-Type': 'application/json' } : {}),
      ...(init?.headers || {}),
    },
  });

  const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) throw new KnowledgeBaseApiError(res.status, body);
  return body as T;
}

function qs(params: Record<string, string | undefined>): string {
  const sp = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v) sp.set(k, v);
  const s = sp.toString();
  return s ? `?${s}` : '';
}

/** `locked` (billing phase 4): over the plan's max_kb_articles, read-only. */
type ListedArticle = KnowledgeBaseArticleWithCategory & { locked?: boolean };

/** What the signed-in member may do in the Knowledge Base (GET /permissions). */
export interface KnowledgeBasePermissions {
  /** Create, edit and delete articles. */
  manage: boolean;
  publish: boolean;
  /** Add, edit and delete the Q&A and the files. */
  sources: boolean;
}

export const knowledgeBaseApi = {
  async permissions(workspaceId: string) {
    return request<KnowledgeBasePermissions>(`/permissions${qs({ workspaceId })}`);
  },
  /** Every article, read page by page: the dashboard searches and counts them all. */
  async listArticles(workspaceId: string, locale?: string, status?: string) {
    const all = new Map<string, ListedArticle>();
    for (let offset = 0; ; ) {
      const page = await request<{ articles: ListedArticle[]; has_more?: boolean }>(
        `/articles${qs({ workspaceId, locale, status, offset: offset ? String(offset) : undefined })}`,
      );
      // An article saved between two pages can come twice: its first place is the newer one.
      for (const a of page.articles) if (!all.has(a.id)) all.set(a.id, a);
      if (!page.has_more || !page.articles.length) return [...all.values()];
      offset += page.articles.length;
    }
  },
  async getArticle(workspaceId: string, id: string) {
    const { article } = await request<{ article: ListedArticle }>(`/articles/${id}${qs({ workspaceId })}`);
    return article;
  },
  async createArticle(workspaceId: string, article: Partial<KnowledgeBaseArticleInput>) {
    const { article: created } = await request<{ article: KnowledgeBaseArticle }>('/articles', {
      method: 'POST',
      body: JSON.stringify({ workspaceId, article }),
    });
    return created;
  },
  async updateArticle(workspaceId: string, id: string, article: Partial<KnowledgeBaseArticleInput>) {
    const { article: updated } = await request<{ article: KnowledgeBaseArticle }>(
      `/articles/${id}${qs({ workspaceId })}`,
      { method: 'PATCH', body: JSON.stringify({ workspaceId, article }) },
    );
    return updated;
  },
  async deleteArticle(workspaceId: string, id: string) {
    return request<{ deleted: boolean; id: string }>(`/articles/${id}${qs({ workspaceId })}`, {
      method: 'DELETE',
    });
  },
  async listCategories(workspaceId: string, locale?: string) {
    const { categories } = await request<{ categories: KnowledgeBaseCategory[] }>(
      `/categories${qs({ workspaceId, locale })}`,
    );
    return categories;
  },
  async createCategory(workspaceId: string, category: Partial<KnowledgeBaseCategory>) {
    const { category: created } = await request<{ category: KnowledgeBaseCategory }>('/categories', {
      method: 'POST',
      body: JSON.stringify({ workspaceId, category }),
    });
    return created;
  },
  async updateCategory(workspaceId: string, id: string, category: Partial<KnowledgeBaseCategory>) {
    const { category: updated } = await request<{ category: KnowledgeBaseCategory }>(
      `/categories/${id}${qs({ workspaceId })}`,
      { method: 'PATCH', body: JSON.stringify({ workspaceId, category }) },
    );
    return updated;
  },
  async deleteCategory(workspaceId: string, id: string) {
    return request<{ deleted: boolean; id: string }>(`/categories/${id}${qs({ workspaceId })}`, {
      method: 'DELETE',
    });
  },
};
