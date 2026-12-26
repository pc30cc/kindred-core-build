/**
 * Where the originals of each kind of text are (docs/visitor-widget/P2D.md
 * §6). The editor's list, AI Translate, publishing and the permissions all
 * read this registry, so a kind is a line in CONTENT_KINDS
 * (shared/contentTranslation.ts) and one entry in kinds/.
 *
 * An entry only LISTS its texts. Its own screen saves the original as before
 * and calls nothing here: `outdated` is the hash of the text now against the
 * one a translation was made from.
 */
import type { ServerConfig } from '../../config.js';
import { contentKindInfo, type ContentFormat, type ContentKindId, type ContentKindInfo } from '../../../shared/contentTranslation.js';

export interface ContentText {
  /** '' = the workspace itself. Assigned once and kept through edits and reordering. */
  itemId: string;
  field: string;
  /** Exactly what is stored; an empty text is not listed. Null where a list leaves an `html` text out, with `sourceHash` instead. */
  source: string | null;
  /** sourceHash() of the text, given when `source` is null. */
  sourceHash?: string;
  /** The original's own limit, in characters. */
  max: number;
  format: ContentFormat;
  /** An i18n key of the panel, `contentTranslation.fields.*`. */
  label: { key: string; params?: Record<string, string> };
  /** The languages the text's own screen has words for: they win, and are read-only in the editor. */
  own?: Readonly<Record<string, string>>;
  /** When the row knows it (an article's locale); absent = the workspace's own language. */
  sourceLanguage?: string;
}

export interface ContentListRequest {
  config: ServerConfig;
  workspaceId: string;
  /** This item only, with its `html` texts. */
  itemId?: string;
  /** Where the last page ended. */
  after?: string;
  /** Items a page. A kind that always fits on one ignores it. */
  limit: number;
}

export interface ContentKind {
  id: ContentKindId;
  /** The panel path of the original, below the workspace. */
  screen(itemId: string, field: string): string;
  /** The texts in the order the panel shows them. Throws when they cannot be read. */
  list(request: ContentListRequest): Promise<{ texts: ContentText[]; next?: string }>;
}

const kinds = new Map<string, ContentKind>();

export function registerContentKind(kind: ContentKind): void {
  if (!contentKindInfo(kind.id)) throw new Error(`content kind ${kind.id} is not in CONTENT_KINDS`);
  if (kinds.has(kind.id)) throw new Error(`content kind ${kind.id} is registered twice`);
  kinds.set(kind.id, kind);
}

export function contentKind(id: unknown): (ContentKind & { info: ContentKindInfo }) | null {
  const kind = typeof id === 'string' ? kinds.get(id) : undefined;
  return kind ? { ...kind, info: contentKindInfo(kind.id)! } : null;
}
