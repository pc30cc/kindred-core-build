/** The offer to go back to a call this person is still in, at the corner of every page of the panel. */
import { createPortal } from 'react-dom';
import { Loader2, PhoneCall, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useTranslation } from '@/i18n';
import { callLayer } from '@/features/calls/callLayer';

export function ReturnToCallCard({ name, busy = false, onReturn, onClose }: {
  /** Who is in the call; null: not known by name. */
  name: string | null;
  busy?: boolean;
  onReturn: () => void;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  return createPortal(
    <section
      role="status"
      data-call-surface=""
      data-return-to-call=""
      // Where the call's own window stands (DeskCallContext).
      className="fixed bottom-24 end-4 z-10 w-[min(92vw,320px)] space-y-2 rounded-xl border border-warning/40 bg-card p-3 text-card-foreground shadow-elevated"
    >
      <div className="flex items-start gap-2">
        <div className="min-w-0 flex-1">
          <div className="text-sm font-semibold">{t('callCenter.desk.callStillOn')}</div>
          <div dir="auto" className="truncate text-sm">{name || t('callCenter.common.anonymousVisitor')}</div>
        </div>
        <Button size="icon" variant="ghost" className="-me-1 -mt-1 h-8 w-8 shrink-0" onClick={onClose} aria-label={t('inbox.callSurface.close' as never)}>
          <X className="h-4 w-4" />
        </Button>
      </div>
      <p className="text-xs text-muted-foreground">{t('callCenter.desk.callStillOnHint')}</p>
      <Button className="h-11 w-full" onClick={onReturn} disabled={busy}>
        {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <><PhoneCall className="me-1.5 h-4 w-4" />{t('callCenter.desk.returnToCall')}</>}
      </Button>
    </section>,
    callLayer(),
  );
}
