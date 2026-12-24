/**
 * The question before a member is suspended or removed (Team & departments,
 * Staff access). It names the person and says what they lose; nothing happens
 * before the answer.
 */
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { buttonVariants } from '@/components/ui/button';
import { useTranslation } from '@/i18n';

export interface MemberAction {
  kind: 'ban' | 'remove';
  memberId: string;
  name: string;
}

export function MemberActionConfirm({ action, onCancel, onConfirm }: {
  action: MemberAction | null;
  onCancel: () => void;
  onConfirm: (action: MemberAction) => void;
}) {
  const { t } = useTranslation();
  if (!action) return null;
  const ban = action.kind === 'ban';
  return (
    <AlertDialog open onOpenChange={(open) => { if (!open) onCancel(); }}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{t(ban ? 'memberBan.confirmTitle' : 'memberRemove.confirmTitle', { name: action.name })}</AlertDialogTitle>
          <AlertDialogDescription>{t(ban ? 'memberBan.reasonHint' : 'memberRemove.hint')}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>{t('memberBan.cancel')}</AlertDialogCancel>
          <AlertDialogAction className={buttonVariants({ variant: 'destructive' })} onClick={() => onConfirm(action)}>
            {t(ban ? 'memberBan.confirm' : 'memberRemove.confirm')}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
