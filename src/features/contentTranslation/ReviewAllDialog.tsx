/**
 * The one confirmation before many texts of a language change together: every
 * AI draft marked as reviewed, with how many nobody read, or every reviewed
 * text published. What the server leaves alone is counted, with its reason.
 */
import { useState } from 'react';
import { Loader2 } from 'lucide-react';
import { useTranslation } from '@/i18n';
import {
  AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';
import { contentErrorCode, inHalves, type useContentTranslationActions } from '@/hooks/useContentTranslations';
import { toast } from '@/lib/toast';
import { contentKindInfo, type ContentTextView } from '../../../shared/contentTranslation';
import { contentErrorWords, languageName } from './words';

export type BulkAction = 'review' | 'publish';

/** The parts of a page that is published as a whole stay together; any other text is alone. */
function groups(texts: ContentTextView[]): Array<Array<{ id: string; revision: number }>> {
  const byItem = new Map<string, Array<{ id: string; revision: number }>>();
  for (const text of texts) {
    if (!text.id) continue;
    const key = contentKindInfo(text.kind)?.wholeItem ? `${text.kind}\n${text.item_id}` : text.id;
    byItem.set(key, [...(byItem.get(key) ?? []), { id: text.id, revision: text.revision }]);
  }
  return [...byItem.values()];
}

export function ReviewAllDialog({ action, language, count, kinds, actions, onClose }: {
  action: BulkAction | null;
  language: string;
  count: number;
  /** The kinds it is for: for publishing, only those this person may publish. */
  kinds: string[];
  actions: ReturnType<typeof useContentTranslationActions>;
  onClose: () => void;
}) {
  const { t, dir, locale } = useTranslation();
  const [busy, setBusy] = useState(false);
  // The words stay while the closed dialog fades away.
  const [shown, setShown] = useState<BulkAction>('review');
  if (action && action !== shown) setShown(action);
  const review = (action ?? shown) === 'review';
  const params = { language: languageName(language, locale) };
  const number = (n: number) => new Intl.NumberFormat(locale).format(n);

  async function confirm() {
    setBusy(true);
    try {
      const all = await actions.everyText(kinds, language, review ? 'draft_generated' : 'draft_reviewed');
      const texts = all.filter((text) => !text.draft?.too_long);
      const result = await inHalves(groups(texts), review ? actions.review : actions.publish);
      if (result.done) toast.success(t(review ? 'contentTranslation.page.bulkReviewed' : 'contentTranslation.page.bulkPublished', { count: number(result.done) }));
      const left = result.left + all.length - texts.length;
      if (left) toast.warning(t('contentTranslation.page.bulkLeft', { count: number(left), reason: contentErrorWords(t, result.reason ?? 'translation_too_long') }));
    } catch (err) {
      toast.error(contentErrorWords(t, contentErrorCode(err)));
    } finally {
      await actions.refresh();
      setBusy(false);
      onClose();
    }
  }

  return (
    <AlertDialog open={action !== null} onOpenChange={(open) => { if (!open && !busy) onClose(); }}>
      <AlertDialogContent dir={dir} data-bulk={action ?? undefined}>
        <AlertDialogHeader className="text-start">
          <AlertDialogTitle>{t(review ? 'contentTranslation.page.reviewAllTitle' : 'contentTranslation.page.publishAllTitle', params)}</AlertDialogTitle>
          <AlertDialogDescription>{t(review ? 'contentTranslation.page.reviewAllBody' : 'contentTranslation.page.publishAllBody', { count: number(count) })}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={busy}>{t('contentTranslation.page.cancel')}</AlertDialogCancel>
          <Button type="button" disabled={busy} onClick={() => void confirm()}>
            {busy && <Loader2 className="me-1.5 h-4 w-4 animate-spin" aria-hidden />}
            {t(busy ? 'contentTranslation.page.working' : review ? 'contentTranslation.page.reviewAll' : 'contentTranslation.page.publishAll')}
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
