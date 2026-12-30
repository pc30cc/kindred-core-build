/**
 * Block (or unblock) the visitor of a conversation, and report them to the
 * platform's support (docs/VISITOR_BLOCKS.md). Both ask first: a block is
 * felt by a person, a report is read by one. The address is blocked only
 * when the operator ticks it, for it may be shared.
 */
import { useState } from 'react';
import { Flag, Loader2, UserCheck, UserX } from 'lucide-react';
import { useTranslation } from '@/i18n';
import { visitorBlocksApi } from '@/lib/visitor-blocks-api';
import { useToast } from '@/hooks/use-toast';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Textarea } from '@/components/ui/textarea';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { REPORT_NOTE_MAX, REPORT_REASONS, type ReportReason } from '../../../shared/visitorReport';

interface Props {
  workspaceId: string;
  conversationId: string;
  blocked: boolean;
  /** Before the request: the conversation is about to leave the open list. */
  onMoving(): void;
  onChanged(): void;
}

export function VisitorSafetyActions({ workspaceId, conversationId, blocked, onMoving, onChanged }: Props) {
  const { t, locale } = useTranslation();
  const { toast } = useToast();
  const [open, setOpen] = useState<'block' | 'report' | null>(null);
  const [busy, setBusy] = useState(false);
  const [withIp, setWithIp] = useState(false);
  const [reason, setReason] = useState<ReportReason>('harassment');
  const [note, setNote] = useState('');

  const ask = (which: 'block' | 'report') => { setWithIp(false); setReason('harassment'); setNote(''); setOpen(which); };

  /** Runs one request; true when it was taken. */
  async function run(work: () => Promise<unknown>, done: { title: string; description?: string }) {
    if (busy) return;
    setBusy(true);
    try {
      await work();
      toast(done);
      setOpen(null);
    } catch (e) {
      const code = e instanceof Error ? e.message : '';
      toast({
        title: t('inbox.actionFailed'),
        description: code === 'visitor_not_blockable' ? t('visitorBlocks.notBlockable')
          : code === 'support_disabled' ? t('visitorBlocks.reportUnavailable') : t('visitorBlocks.tryAgain'),
        variant: 'destructive',
      });
    } finally {
      setBusy(false);
    }
  }

  const block = () => run(async () => {
    onMoving();
    await visitorBlocksApi.block({ workspace_id: workspaceId, conversation_id: conversationId, with_ip: withIp });
    onChanged();
  }, { title: t('visitorBlocks.blockedTitle'), description: t('visitorBlocks.blockedDesc') });
  const unblock = () => run(async () => {
    onMoving();
    await visitorBlocksApi.unblock({ workspace_id: workspaceId, conversation_id: conversationId });
    onChanged();
  }, { title: t('visitorBlocks.unblockedTitle') });
  const report = () => run(
    () => visitorBlocksApi.report({ workspace_id: workspaceId, conversation_id: conversationId, reason, note: note.trim() || undefined, locale }),
    { title: t('visitorBlocks.reportedTitle'), description: t('visitorBlocks.reportedDesc') },
  );

  const button = 'h-8 flex-1 px-2 text-[11.5px] font-semibold gap-1';
  const spinner = busy && <Loader2 className="h-3.5 w-3.5 animate-spin" />;
  return (
    <div className="mt-2 flex items-center gap-2" data-inbox="visitor-safety">
      {blocked ? (
        <Button size="sm" variant="outline" className={button} disabled={busy} onClick={() => { void unblock(); }}>
          <UserCheck className="h-3.5 w-3.5" />{t('visitorBlocks.unblock')}
        </Button>
      ) : (
        <Button size="sm" variant="outline" className={`${button} text-muted-foreground hover:border-destructive/40 hover:text-destructive`} disabled={busy} onClick={() => ask('block')}>
          <UserX className="h-3.5 w-3.5" />{t('visitorBlocks.block')}
        </Button>
      )}
      <Button size="sm" variant="outline" className={`${button} text-muted-foreground`} disabled={busy} onClick={() => ask('report')}>
        <Flag className="h-3.5 w-3.5" />{t('visitorBlocks.report')}
      </Button>

      <Dialog open={open === 'block'} onOpenChange={(on) => { if (!on && !busy) setOpen(null); }}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>{t('visitorBlocks.blockQuestion')}</DialogTitle>
            <DialogDescription>{t('visitorBlocks.blockExplained')}</DialogDescription>
          </DialogHeader>
          <label className="flex cursor-pointer items-start gap-3 rounded-lg border border-border/60 p-3">
            <Checkbox className="mt-0.5" checked={withIp} onCheckedChange={(v) => setWithIp(v === true)} />
            <span className="min-w-0">
              <span className="block text-sm font-medium">{t('visitorBlocks.withIp')}</span>
              <span className="mt-0.5 block text-xs text-muted-foreground">{t('visitorBlocks.withIpHint')}</span>
            </span>
          </label>
          <DialogFooter className="gap-2">
            <Button variant="outline" disabled={busy} onClick={() => setOpen(null)}>{t('common.cancel')}</Button>
            <Button variant="destructive" className="gap-1.5" disabled={busy} onClick={() => { void block(); }}>{spinner}{t('visitorBlocks.block')}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={open === 'report'} onOpenChange={(on) => { if (!on && !busy) setOpen(null); }}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>{t('visitorBlocks.reportQuestion')}</DialogTitle>
            <DialogDescription>{t('visitorBlocks.reportExplained')}</DialogDescription>
          </DialogHeader>
          <div role="radiogroup" aria-label={t('visitorBlocks.reason')} className="grid gap-1">
            {REPORT_REASONS.map((r) => (
              <label key={r} className="flex cursor-pointer items-center gap-2.5 rounded-lg px-2 py-1.5 text-sm hover:bg-muted/50">
                <input type="radio" name="report-reason" className="h-4 w-4 accent-primary" checked={reason === r} onChange={() => setReason(r)} />
                {t(`visitorBlocks.reasons.${r}`)}
              </label>
            ))}
          </div>
          <Textarea dir="auto" rows={3} maxLength={REPORT_NOTE_MAX} value={note} onChange={(e) => setNote(e.target.value)} placeholder={t('visitorBlocks.notePlaceholder')} aria-label={t('visitorBlocks.notePlaceholder')} />
          <DialogFooter className="gap-2">
            <Button variant="outline" disabled={busy} onClick={() => setOpen(null)}>{t('common.cancel')}</Button>
            <Button className="gap-1.5" disabled={busy} onClick={() => { void report(); }}>{spinner}{t('visitorBlocks.sendReport')}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
