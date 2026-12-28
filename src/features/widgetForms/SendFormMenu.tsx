/** Inbox, a conversation of the website's chat: one of the workspace's chat forms is sent to the visitor, at once. */
import { useRef } from 'react';
import { ClipboardList } from 'lucide-react';
import { useTranslation } from '@/i18n';
import { usePlanAccess } from '@/hooks/useEntitlements';
import { useWidgetForms } from '@/hooks/useWidgetForms';
import { newClientMessageId } from '@/lib/conversations-api';
import { cn } from '@/lib/utils';
import type { WidgetForm } from '@/lib/widget-forms-api';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { ADVANCED_FORMS_KEY } from '../../../shared/widgetForms';
import { formWord } from './words';

export function SendFormMenu({ workspaceId, conversationId, disabled, onSend, className }: {
  workspaceId: string | undefined;
  conversationId: string;
  disabled: boolean;
  /** Answers whether it went out. The same key for the same form until it did: it is sent once. */
  onSend: (form: WidgetForm, clientMessageId: string) => Promise<boolean>;
  /** Of the button. Hidden with it, not taken out: a key that waits for its answer lives here. */
  className?: string;
}) {
  const { t } = useTranslation();
  const allowed = usePlanAccess(workspaceId).feature(ADVANCED_FORMS_KEY);
  const { data } = useWidgetForms(workspaceId, { enabled: allowed, staleTime: 60_000 });
  const failed = useRef(new Map<string, string>());
  const forms = allowed && data?.available ? data.forms.filter((form) => form.placement === 'chat' && form.enabled) : [];
  if (!forms.length) return null;

  const send = async (form: WidgetForm) => {
    const what = `${conversationId}/${form.id}`;
    const key = failed.current.get(what) ?? newClientMessageId();
    failed.current.set(what, key);
    if (await onSend(form, key)) failed.current.delete(what);
  };

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button" data-send-form disabled={disabled}
          className={cn('h-9 w-9 flex items-center justify-center rounded-lg text-muted-foreground hover:text-foreground hover:bg-secondary transition-colors shrink-0 self-center disabled:opacity-40 disabled:cursor-not-allowed', className)}
          title={formWord(t, 'send.button')} aria-label={formWord(t, 'send.button')}
        >
          <ClipboardList className="w-[18px] h-[18px]" aria-hidden />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="max-h-[min(20rem,var(--radix-dropdown-menu-content-available-height))] w-64 overflow-y-auto">
        <DropdownMenuLabel className="space-y-0.5">
          <span className="block text-xs">{formWord(t, 'send.menu')}</span>
          <span className="block text-[11px] font-normal text-muted-foreground">{formWord(t, 'send.hint')}</span>
        </DropdownMenuLabel>
        {forms.map((form) => (
          <DropdownMenuItem key={form.id} data-send-form-id={form.id} disabled={disabled} onSelect={() => void send(form)}>
            <span dir="auto" className="min-w-0 truncate">{form.name}</span>
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
