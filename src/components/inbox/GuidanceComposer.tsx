/**
 * Human Guidance UX — private "Guide AI" composer.
 *
 * Replaces the public reply box while the operator is in "Guide AI" mode.
 * Nothing typed here is ever shown to the visitor:
 *   - "Save guidance"  → stores a private instruction/fact for the AI
 *   - "AI reply now"   → stores it (when present) and asks the real Core AI
 *                        Agent pipeline to answer the latest visitor message
 *
 * The component never renders guidance text as a reply and never posts to the
 * conversation itself; the server owns generation, grounding and delivery.
 *
 * One per conversation: the page gives it the conversation as its key, so an
 * answer that comes late changes nothing in another one. The text is kept
 * with its conversation (useDraftText) until it is sent.
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useTranslation } from '@/i18n';
import { Bot, Loader2, Lock, Save, Send, Sparkles, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Textarea } from '@/components/ui/textarea';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import {
  aiAgentApi,
  type GuidanceKind,
  type GuidanceScope,
  type ReplyNowEligibility,
  type SayNowAttribution,
} from '@/lib/ai-agent-api';
import { toast } from '@/hooks/use-toast';
import { aiRunReasonWords, blockedWords } from './aiErrorWords';
import { useDraftText } from '@/hooks/useComposerDraft';
import { randomUuid } from '@/lib/uuid';
import { cn } from '@/lib/utils';
import { unanswered, useReplyBox, type Customer } from './replyBox';

interface Props {
  workspaceId: string;
  conversationId: string;
  customer: Customer;
  /** The operator sees this conversation now. */
  onScreen: boolean;
  dir?: 'ltr' | 'rtl';
  /** Pending AI question this guidance answers, when the operator chose one. */
  answeringRequestId?: string | null;
  onClearAnsweringRequest?: () => void;
  /** Bump the sidebar viewer after a write. */
  onChanged?: () => void;
  className?: string;
}

/** The AI's reply being written now, by conversation: left and opened again, its composer still waits for it. */
const replying = new Map<string, Promise<unknown>>();
/** By conversation, an "AI reply now" whose answer never came. Asked again as it was, it is the same request, and the AI answers once. */
const lostRequests = new Map<string, { id: string; text: string }>();

export function GuidanceComposer({
  workspaceId,
  conversationId,
  customer,
  onScreen,
  dir = 'ltr',
  answeringRequestId = null,
  onClearAnsweringRequest,
  onChanged,
  className,
}: Props) {
  const { t } = useTranslation();
  const draft = useDraftText({ box: 'guide', workspaceId, threadId: conversationId });
  const { text: body, setText: setBody } = draft;
  const { takeReply, tell } = useReplyBox(draft, conversationId, onScreen, true);
  const [kind, setKind] = useState<GuidanceKind>('direction');
  // vNext default for the composer: steer only the very next reply.
  const [scope, setScope] = useState<GuidanceScope>('next_turn');
  const [saving, setSaving] = useState(false);
  const [generating, setGenerating] = useState(() => replying.has(conversationId));
  /** 'guide' = private steering, 'say' = AI delivers the operator's dictation now. */
  const [mode, setMode] = useState<'guide' | 'say'>('guide');
  const [attribution, setAttribution] = useState<SayNowAttribution>('specialist');
  const [sending, setSending] = useState(false);
  const [eligibility, setEligibility] = useState<ReplyNowEligibility | null>(null);

  const loadEligibility = useCallback(async () => {
    if (!conversationId) return;
    try {
      setEligibility(await aiAgentApi.getReplyNowEligibility(conversationId));
    } catch {
      setEligibility(null);
    }
  }, [conversationId]);

  useEffect(() => {
    void loadEligibility();
    // Eligibility changes as soon as the visitor writes again or a handoff
    // resolves; without re-checking, the button stays stuck in its first state.
    const timer = window.setInterval(() => void loadEligibility(), 10_000);
    const onFocus = () => void loadEligibility();
    window.addEventListener('focus', onFocus);
    document.addEventListener('visibilitychange', onFocus);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener('focus', onFocus);
      document.removeEventListener('visibilitychange', onFocus);
    };
  }, [loadEligibility]);

  useEffect(() => {
    void replying.get(conversationId)?.catch(() => undefined).then(() => setGenerating(false));
  }, [conversationId]);

  const blockedReason = useMemo(() => {
    if (!eligibility || eligibility.eligible) return null;
    return blockedWords(t, eligibility.reason);
  }, [eligibility, t]);

  const busy = saving || generating || sending;

  /** Operator dictation → AI-authored visitor-facing message, sent now. */
  const sayNow = async () => {
    const written = body.trim() && !busy ? takeReply(customer) : null;
    if (!written) return;
    setSending(true);
    try {
      await aiAgentApi.aiSayNow(conversationId, { body: written.body.trim(), attribution, client_message_id: written.clientMessageId });
      toast({ title: t('inbox.guidance.sayNowSent') });
      onChanged?.();
    } catch (error) {
      written.onFailed(error);
    } finally {
      setSending(false);
    }
  };

  const saveGuidance = async () => {
    const written = body.trim() && !busy ? takeReply(customer) : null;
    if (!written) return;
    setSaving(true);
    try {
      await aiAgentApi.createConversationGuidance(conversationId, {
        body: written.body.trim(),
        kind,
        scope,
        ...(answeringRequestId ? { requestId: answeringRequestId } : {}),
      });
      onClearAnsweringRequest?.();
      onChanged?.();
      toast({ title: t('inbox.guidance.saved') });
    } catch (error) {
      written.onFailed(error, t('inbox.guidance.saveFailed'));
    } finally {
      setSaving(false);
    }
  };

  const replyNow = async () => {
    if (busy) return;
    setGenerating(true);
    // Nothing written: the AI answers on its own.
    const written = body.trim() ? takeReply(customer) : null;
    const text = written?.body.trim() ?? '';
    const lost = lostRequests.get(conversationId);
    const id = lost?.text === text ? lost.id : randomUuid();
    lostRequests.delete(conversationId);
    try {
      const reply = aiAgentApi.aiReplyNow(conversationId, {
        ...(text ? { body: text } : {}),
        kind,
        scope,
        ...(answeringRequestId ? { requestId: answeringRequestId } : {}),
        idempotencyKey: id,
      });
      replying.set(conversationId, reply);
      const res = await reply;
      onClearAnsweringRequest?.();
      onChanged?.();
      if (res.action === 'replied') {
        toast({ title: t('inbox.guidance.replyNowSent') });
      } else if (res.action === 'handoff') {
        toast({ title: t('inbox.guidance.replyNowHandoff') });
      } else {
        toast({
          title: t('inbox.guidance.replyNowNoReply'),
          description: aiRunReasonWords(t, res.reason),
        });
      }
      void loadEligibility();
    } catch (error) {
      if (unanswered(error)) lostRequests.set(conversationId, { id, text });
      const failed = t('inbox.guidance.replyNowFailed');
      if (written) written.onFailed(error, failed);
      else tell(error, customer, [], failed);
      void loadEligibility();
    } finally {
      replying.delete(conversationId);
      setGenerating(false);
    }
  };

  return (
    <div
      dir={dir}
      className={cn(
        'rounded-xl border border-primary/30 bg-primary/[0.04] p-2.5 space-y-2 transition-colors',
        className,
      )}
    >
      <div className="flex items-center gap-2">
        <Bot className="h-4 w-4 text-primary" />
        <span className="text-[12px] font-medium">{t('inbox.guidance.composerTitle')}</span>
        {mode === 'guide' ? (
          <Badge variant="secondary" className="gap-1 text-[10px]">
            <Lock className="h-3 w-3" />
            {t('inbox.guidance.private')}
          </Badge>
        ) : (
          <Badge variant="outline" className="gap-1 border-primary/40 text-[10px] text-primary">
            <Send className="h-3 w-3" />
            {t('inbox.guidance.sayNowBadge')}
          </Badge>
        )}
        {answeringRequestId && (
          <Badge variant="outline" className="gap-1 text-[10px]">
            {t('inbox.guidance.answeringRequest')}
            <button
              type="button"
              onClick={onClearAnsweringRequest}
              aria-label={t('inbox.guidance.dismiss') as string}
              className="ms-0.5 text-muted-foreground hover:text-foreground"
            >
              <X className="h-3 w-3" />
            </button>
          </Badge>
        )}
      </div>

      {/* Mode switch: private steering vs. "AI, say this to the visitor now". */}
      <div className="inline-flex rounded-lg border bg-background p-0.5">
        {(['guide', 'say'] as const).map((m) => (
          <button
            key={m}
            type="button"
            onClick={() => setMode(m)}
            className={cn(
              'rounded-md px-2.5 py-1 text-[11px] font-medium transition-colors',
              mode === m ? 'bg-primary text-primary-foreground' : 'text-muted-foreground hover:text-foreground',
            )}
          >
            {m === 'guide' ? t('inbox.guidance.tabGuide') : t('inbox.guidance.modeSayNow')}
          </button>
        ))}
      </div>

      <Textarea
        value={body}
        onChange={(e) => setBody(e.target.value.slice(0, 2000))}
        rows={2}
        dir={dir}
        placeholder={
          mode === 'say'
            ? (t('inbox.guidance.sayNowPlaceholder') as string)
            : answeringRequestId
              ? (t('inbox.guidance.answerPlaceholder') as string)
              : (t('inbox.guidance.placeholder') as string)
        }
        className="resize-none bg-background text-[14px]"
      />

      <div className="flex flex-wrap items-center gap-2">
        {mode === 'guide' ? (
          <>
            <Select value={kind} onValueChange={(v) => setKind(v as GuidanceKind)}>
              <SelectTrigger className="h-8 w-[7.5rem] text-xs"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="direction">{t('inbox.guidance.kindDirection')}</SelectItem>
                <SelectItem value="fact">{t('inbox.guidance.kindFact')}</SelectItem>
              </SelectContent>
            </Select>
            <Select value={scope} onValueChange={(v) => setScope(v as GuidanceScope)}>
              <SelectTrigger className="h-8 w-[9.5rem] text-xs"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="next_turn">{t('inbox.guidance.scopeNextTurn')}</SelectItem>
                <SelectItem value="conversation">{t('inbox.guidance.scopeConversation')}</SelectItem>
              </SelectContent>
            </Select>
          </>
        ) : (
          <Select value={attribution} onValueChange={(v) => setAttribution(v as SayNowAttribution)}>
            <SelectTrigger className="h-8 w-[11rem] text-xs"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="specialist">{t('inbox.guidance.voiceSpecialist')}</SelectItem>
              <SelectItem value="assistant">{t('inbox.guidance.voiceAssistant')}</SelectItem>
            </SelectContent>
          </Select>
        )}

        <div className="ms-auto flex flex-wrap items-center justify-end gap-2">
          {mode === 'guide' ? (
            <>
              <Button
                type="button"
                size="sm"
                variant="outline"
                className="h-8 gap-1.5 text-xs"
                disabled={!body.trim() || busy}
                onClick={() => void saveGuidance()}
              >
                {saving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Save className="h-3.5 w-3.5" />}
                {t('inbox.guidance.save')}
              </Button>
              <Button
                type="button"
                size="sm"
                className="h-8 gap-1.5 text-xs"
                disabled={busy || (eligibility ? !eligibility.eligible : false)}
                onClick={() => void replyNow()}
                title={blockedReason || undefined}
              >
                {generating ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Sparkles className="h-3.5 w-3.5" />}
                {generating ? t('inbox.guidance.generating') : t('inbox.guidance.replyNow')}
              </Button>
            </>
          ) : (
            <Button
              type="button"
              size="sm"
              className="h-8 gap-1.5 text-xs"
              disabled={!body.trim() || busy}
              onClick={() => void sayNow()}
            >
              {sending ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Send className="h-3.5 w-3.5" />}
              {sending ? t('inbox.guidance.sayNowSending') : t('inbox.guidance.sayNowAction')}
            </Button>
          )}
        </div>
      </div>

      <p className="text-[11px] leading-relaxed text-muted-foreground">
        {mode === 'say' ? t('inbox.guidance.sayNowHint') : blockedReason || t('inbox.guidance.hint')}
      </p>
    </div>
  );
}
