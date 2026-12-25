import { useTranslation } from '@/i18n';
import { useCurrentWorkspace } from '@/hooks/useWorkspace';
import { useEdition } from '@/hooks/useEdition';
import { isValidIntlPhone, normalizeIntlPhone, sanitizeIntlPhoneInput } from '@/lib/phone-countries';
import { useBranding, useUpdateBranding } from '@/hooks/useBranding';
import { API_BASE } from '@/lib/api';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import {
  ImagePlus, Mail, Phone, MessageCircle, Send, Twitter,
  MessageSquare, Instagram, CheckCircle2, Loader2, Trash2, HelpCircle,
} from 'lucide-react';
import { toast } from '@/hooks/use-toast';
import { SettingsRequestError, settingsErrorMessage } from '@/lib/settingsErrors';
import {
  uploadWorkspaceIcon,
  removeWorkspaceIcon,
} from '@/lib/account-api';
import { cn } from '@/lib/utils';
import { isSignupEmail } from '@/lib/signupEmail';
import { WorkspaceGlyph } from '@/components/ui/avatar-glyphs';

type ContactInfo = {
  phone?: string;
  messenger?: string;
  telegram?: string;
  twitter?: string;
  whatsapp?: string;
  instagram?: string;
};

function contactInfoOf(branding: unknown): ContactInfo {
  return (branding as { contact_info?: ContactInfo | null } | null | undefined)?.contact_info || {};
}

/**
 * Workspace information — Crisp-style editor.
 *
 * Source of truth:
 *  - Icon, support email, contact channels  → `workspace_branding`
 *  - Workspace name                          → `workspaces.name`
 *  - Domain (display)                        → primary `workspace_domains.domain`
 *
 * All inline edits autosave on blur. The badge says so, and
 * "Automatically saved" once a save has gone through.
 */
export default function SettingsGeneralPage() {
  const { t } = useTranslation();
  // Iran: the Iranian national phone format, as before. International: any
  // international number in E.164 form (+<country code><number>).
  const { isIran } = useEdition();
  const workspace = useCurrentWorkspace();
  const qc = useQueryClient();
  const { data: branding, isError: brandingFailed, isFetching: brandingFetching, refetch: refetchBranding } = useBranding(workspace?.id);
  const updateBranding = useUpdateBranding();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [uploading, setUploading] = useState(false);
  const [savedOnce, setSavedOnce] = useState(false);

  // Pull primary domain (display only — managed in Domains page).
  const { data: primaryDomain } = useQuery({
    queryKey: ['workspace-primary-domain', 'full', workspace?.id],
    enabled: !!workspace,
    queryFn: async () => {
      const res = await fetch(`${API_BASE}/api/workspaces/${workspace!.id}/primary-domain`, { credentials: 'include' });
      if (!res.ok) return null;
      return res.json() as Promise<{ domain: string | null; is_primary: boolean | null; verified: boolean | null }>;
    },
  });

  const updateName = useMutation({
    mutationFn: async (name: string) => {
      const res = await fetch(`${API_BASE}/api/workspaces/${workspace!.id}`, {
        credentials: 'include',
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new SettingsRequestError(String(json.code || json.error || ''), res.status);
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['workspaces'] });
      markSaved();
    },
    onError: (e: Error) => toast({ title: t('workspaceInfo.saveFailed'), description: settingsErrorMessage(e, t), variant: 'destructive' }),
  });

  const markSaved = () => setSavedOnce(true);

  // mutateAsync: every save reports its own end, not only the last one.
  const saveBranding = (updates: Parameters<typeof updateBranding.mutateAsync>[0]['updates']) => {
    if (!workspace) return;
    updateBranding.mutateAsync({ workspaceId: workspace.id, updates }).then(
      markSaved,
      (e: unknown) => toast({ title: t('workspaceInfo.saveFailed'), description: settingsErrorMessage(e, t), variant: 'destructive' }),
    );
  };

  const contactInfo = useMemo(() => contactInfoOf(branding), [branding]);

  // The column is one JSON value: the next one is built from what is stored
  // when this save runs, so two fields left in a row are both kept.
  const saveContact = (key: keyof ContactInfo, value: string) => {
    saveBranding((stored) => {
      const next = { ...contactInfoOf(stored), [key]: value || undefined };
      // Strip empties so the JSON stays compact
      Object.keys(next).forEach(k => {
        if (!next[k as keyof ContactInfo]) delete next[k as keyof ContactInfo];
      });
      return { contact_info: next };
    });
  };

  const handleIconUpload = async (file: File) => {
    if (!workspace) return;
    if (!file.type.startsWith('image/')) {
      toast({ title: t('workspaceInfo.invalidFile'), variant: 'destructive' });
      return;
    }
    setUploading(true);
    try {
      const res = await uploadWorkspaceIcon(workspace.id, file);
      qc.invalidateQueries({ queryKey: ['branding', workspace.id] });
      qc.invalidateQueries({ queryKey: ['platform-branding'] });
      markSaved();
      toast({ title: t('workspaceInfo.iconUpdated') });
      return res;
    } catch (e: unknown) {
      toast({ title: t('workspaceInfo.uploadFailed'), description: settingsErrorMessage(e, t), variant: 'destructive' });
    } finally {
      setUploading(false);
    }
  };

  const handleIconRemove = async () => {
    if (!workspace) return;
    setUploading(true);
    try {
      await removeWorkspaceIcon(workspace.id);
      qc.invalidateQueries({ queryKey: ['branding', workspace.id] });
      markSaved();
    } catch (e: unknown) {
      toast({ title: t('workspaceInfo.removeFailed'), description: settingsErrorMessage(e, t), variant: 'destructive' });
    } finally {
      setUploading(false);
    }
  };

  if (!workspace) {
    return <div className="p-8 text-center text-muted-foreground">{t('common.loading')}</div>;
  }

  const iconUrl = branding?.logo_url || null;
  const supportEmail = branding?.support_email || '';

  return (
    <div className="space-y-10 animate-fade-in pb-12">
      {/* Header */}
      <header className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
        <div className="flex items-center gap-2">
          <h1 className="text-2xl font-semibold text-foreground">{t('workspaceInfo.title')}</h1>
          <HelpCircle className="h-4 w-4 text-muted-foreground" />
        </div>
        <Badge
          variant="outline"
          className={cn(
            'gap-1.5 whitespace-nowrap transition-colors',
            savedOnce ? 'border-emerald-500/40 text-emerald-600 dark:text-emerald-400' : 'text-muted-foreground',
          )}
        >
          {savedOnce && <CheckCircle2 className="h-3.5 w-3.5" />}
          <span className="text-xs">{savedOnce ? t('workspaceInfo.autoSaved') : t('account.savesItself')}</span>
        </Badge>
      </header>
      <p className="-mt-6 text-sm text-muted-foreground max-w-2xl">
        {t('workspaceInfo.subtitle')}
      </p>

      {/* General information */}
      <section className="space-y-6">
        <h2 className="text-base font-semibold text-foreground">{t('workspaceInfo.general')}</h2>

        {/* Icon */}
        <div className="flex items-start gap-6">
          {/* Without an icon: the workspace icon visitors and the team see in
              its place (never its letter), with an upload badge. */}
          <div className="relative h-20 w-20 shrink-0">
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              disabled={uploading}
              aria-label={t('workspaceInfo.uploadImage')}
              className={cn(
                'group relative h-20 w-20 rounded-full overflow-hidden border-2 border-dashed border-border',
                'flex items-center justify-center bg-muted/30 hover:bg-muted/60 transition-colors',
                uploading && 'opacity-60 cursor-wait',
              )}
            >
              {iconUrl ? (
                <img src={iconUrl} alt="" className="h-full w-full object-cover" />
              ) : (
                <WorkspaceGlyph className="text-muted-foreground" />
              )}
              {uploading && (
                <div className="absolute inset-0 flex items-center justify-center bg-background/60">
                  <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
                </div>
              )}
            </button>
            {!iconUrl && (
              <span
                aria-hidden
                className="pointer-events-none absolute -bottom-0.5 -end-0.5 flex h-7 w-7 items-center justify-center rounded-full border-2 border-background bg-primary text-primary-foreground shadow-sm"
              >
                <ImagePlus className="h-3.5 w-3.5" />
              </span>
            )}
          </div>
          <div className="flex-1 space-y-2">
            <div className="text-sm font-medium text-foreground">{t('workspaceInfo.icon')}</div>
            <div className="text-xs text-muted-foreground">{t('workspaceInfo.iconHint')}</div>
            <div className="flex gap-2 pt-1">
              <Button
                type="button"
                size="sm"
                onClick={() => fileInputRef.current?.click()}
                disabled={uploading}
              >
                {t('workspaceInfo.uploadImage')}
              </Button>
              {iconUrl && (
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  onClick={handleIconRemove}
                  disabled={uploading}
                  className="text-muted-foreground"
                >
                  <Trash2 className="h-3.5 w-3.5 me-1" />
                  {t('common.delete')}
                </Button>
              )}
            </div>
            <input
              ref={fileInputRef}
              type="file"
              accept="image/png,image/jpeg,image/webp,image/gif,image/svg+xml"
              className="hidden"
              onChange={e => {
                const file = e.target.files?.[0];
                e.target.value = '';
                if (file) void handleIconUpload(file);
              }}
            />
          </div>
        </div>

        {/* Domain & Name */}
        <div className="grid gap-4 sm:grid-cols-2">
          <div className="space-y-1.5">
            <Label className="text-xs font-medium text-foreground">
              {t('workspaceInfo.domain')} <span className="text-destructive">*</span>
            </Label>
            <Input
              key={`dom-${workspace.id}-${primaryDomain?.domain ?? ''}`}
              value={primaryDomain?.domain || ''}
              placeholder={primaryDomain?.domain || '—'}
              readOnly
              className="bg-muted/30 cursor-not-allowed"
            />
          </div>
          <div className="space-y-1.5">
            <Label className="text-xs font-medium text-foreground">
              {t('workspaceInfo.name')} <span className="text-destructive">*</span>
            </Label>
            <Input
              defaultValue={workspace.name}
              key={workspace.id + workspace.name}
              onBlur={e => {
                const v = e.target.value.trim();
                if (v && v !== workspace.name) updateName.mutate(v);
              }}
            />
          </div>
        </div>
      </section>

      <hr className="border-border/60" />

      {/* Contact information */}
      <section className="space-y-6">
        <div>
          <h2 className="text-base font-semibold text-foreground">{t('workspaceInfo.contact')}</h2>
          <p className="text-sm text-muted-foreground mt-1">{t('workspaceInfo.contactSubtitle')}</p>
        </div>

        {brandingFailed && !branding && (
          <div role="alert" className="flex flex-wrap items-center gap-3 text-sm text-destructive">
            {t('workspaceInfo.contactLoadFailed')}
            <Button type="button" variant="outline" size="sm" disabled={brandingFetching} onClick={() => void refetchBranding()}>
              {t('common.retry')}
            </Button>
          </div>
        )}

        <div className="grid gap-4 sm:grid-cols-2">
          <ContactField
            disabled={!branding}
            icon={<Mail className="h-3.5 w-3.5 text-muted-foreground" />}
            label={t('workspaceInfo.email')}
            placeholder="support@acme.com"
            defaultValue={supportEmail}
            onSave={v => saveBranding({ support_email: v || null })}
            type="email"
            invalidText={t('auth.emailInvalid')}
          />
          <ContactField
            disabled={!branding}
            icon={<Phone className="h-3.5 w-3.5 text-muted-foreground" />}
            label={t('workspaceInfo.phone')}
            placeholder={isIran ? '۰۲۱۱۲۳۴۵۶۷۸' : INTL_PHONE_PLACEHOLDER}
            defaultValue={contactInfo.phone}
            onSave={v => saveContact('phone', v)}
            iranPhone={isIran}
            intlPhone={!isIran}
            invalidText={t(isIran ? 'workspaceInfo.phoneInvalidIran' : 'workspaceInfo.phoneInvalidIntl')}
          />
          <ContactField
            disabled={!branding}
            icon={<MessageCircle className="h-3.5 w-3.5 text-muted-foreground" />}
            label={t('workspaceInfo.messenger')}
            placeholder={t('workspaceInfo.messengerPlaceholder')}
            defaultValue={contactInfo.messenger}
            onSave={v => saveContact('messenger', v)}
          />
          <ContactField
            disabled={!branding}
            icon={<Send className="h-3.5 w-3.5 text-muted-foreground" />}
            label={t('workspaceInfo.telegram')}
            placeholder={t('workspaceInfo.telegramPlaceholder')}
            defaultValue={contactInfo.telegram}
            onSave={v => saveContact('telegram', v)}
          />
          <ContactField
            disabled={!branding}
            icon={<Twitter className="h-3.5 w-3.5 text-muted-foreground" />}
            label={t('workspaceInfo.twitter')}
            placeholder={t('workspaceInfo.twitterPlaceholder')}
            defaultValue={contactInfo.twitter}
            onSave={v => saveContact('twitter', v)}
          />
          <ContactField
            disabled={!branding}
            icon={<MessageSquare className="h-3.5 w-3.5 text-muted-foreground" />}
            label={t('workspaceInfo.whatsapp')}
            placeholder={isIran ? '۰۹۱۲۳۴۵۶۷۸۹' : INTL_PHONE_PLACEHOLDER}
            defaultValue={contactInfo.whatsapp}
            onSave={v => saveContact('whatsapp', v)}
            iranPhone={isIran}
            intlPhone={!isIran}
            invalidText={t(isIran ? 'workspaceInfo.phoneInvalidIran' : 'workspaceInfo.phoneInvalidIntl')}
          />
          <ContactField
            disabled={!branding}
            icon={<Instagram className="h-3.5 w-3.5 text-muted-foreground" />}
            label={t('workspaceInfo.instagram')}
            placeholder={t('workspaceInfo.instagramPlaceholder')}
            defaultValue={contactInfo.instagram}
            onSave={v => saveContact('instagram', v)}
          />
        </div>
      </section>
    </div>
  );
}

/* ── Iranian phone helpers ───────────────────────────────────
 * Accepts what Iranian users actually type (Persian/Arabic digits,
 * spaces, dashes, 0098 / +98 / 98 prefixes) and stores one canonical
 * national form: 09xxxxxxxxx for mobiles, 0XXXXXXXXXX for landlines.
 */
const FA_AR_DIGITS: Record<string, string> = {
  '۰': '0', '۱': '1', '۲': '2', '۳': '3', '۴': '4', '۵': '5', '۶': '6', '۷': '7', '۸': '8', '۹': '9',
  '٠': '0', '١': '1', '٢': '2', '٣': '3', '٤': '4', '٥': '5', '٦': '6', '٧': '7', '٨': '8', '٩': '9',
};

function toLatinDigits(input: string) {
  return input.replace(/[۰-۹٠-٩]/g, d => FA_AR_DIGITS[d] ?? d);
}

/** Keeps only digits while typing (Iranian numbers never need symbols). */
function sanitizeIranInput(input: string) {
  let v = toLatinDigits(input).replace(/[^\d]/g, '');
  // The trunk 0 may follow the prefix: +98 (0)912…
  if (v.startsWith('0098')) v = '0' + v.slice(4).replace(/^0/, '');
  else if (v.startsWith('98') && v.length > 10) v = '0' + v.slice(2).replace(/^0/, '');
  return v.slice(0, 11);
}

/** Final canonical value on blur; empty string when clearly invalid. */
function normalizeIranPhone(input: string) {
  const v = sanitizeIranInput(input);
  if (!v) return '';
  if (/^9\d{9}$/.test(v)) return '0' + v;          // typed without the leading 0
  return v;
}

function isValidIranPhone(v: string) {
  if (!v) return true;
  return /^09\d{9}$/.test(v) || /^0[1-8]\d{9}$/.test(v);
}

const INTL_PHONE_PLACEHOLDER = '+1 202 555 0143';

/* ── Inline contact field with autosave on blur ─────────────── */
function ContactField({
  icon,
  label,
  defaultValue,
  placeholder,
  onSave,
  type = 'text',
  iranPhone = false,
  intlPhone = false,
  invalidText,
  disabled = false,
}: {
  icon: React.ReactNode;
  label: string;
  defaultValue?: string;
  placeholder?: string;
  onSave: (value: string) => void;
  type?: string;
  iranPhone?: boolean;
  /** International edition: an E.164 number of any country. */
  intlPhone?: boolean;
  /** Said when the number is not a possible one, or the address is none. */
  invalidText?: string;
  /** While the stored values are not known: an empty field would be a lie. */
  disabled?: boolean;
}) {
  const phone = iranPhone || intlPhone;
  const [value, setValue] = useState(defaultValue || '');
  const [error, setError] = useState(false);
  // Sync external changes (e.g., another tab) without clobbering edits.
  useEffect(() => {
    setValue(defaultValue || '');
    setError(false);
  }, [defaultValue]);

  return (
    <div className="space-y-1.5">
      <Label className="text-xs font-medium text-foreground">{label}</Label>
      <div className="relative">
        <span className="pointer-events-none absolute inset-y-0 start-3 flex items-center">
          {icon}
        </span>
        <Input
          type={phone ? 'tel' : type}
          value={value}
          disabled={disabled}
          placeholder={placeholder}
          dir={phone ? 'ltr' : undefined}
          aria-invalid={error}
          inputMode={iranPhone ? 'numeric' : intlPhone ? 'tel' : undefined}
          autoComplete={iranPhone ? 'tel-national' : intlPhone ? 'tel' : undefined}
          // No maxLength: the browser would cut a pasted number before its
          // prefix and separators are taken out. The sanitizers set the length.
          onChange={e => {
            const next = iranPhone
              ? sanitizeIranInput(e.target.value)
              : intlPhone
                ? sanitizeIntlPhoneInput(e.target.value)
                : e.target.value;
            setValue(next);
            if (error) setError(false);
          }}
          onBlur={() => {
            const v = iranPhone ? normalizeIranPhone(value) : intlPhone ? normalizeIntlPhone(value) : value.trim();
            if (iranPhone) {
              setValue(v);
              if (!isValidIranPhone(v)) { setError(true); return; }
            }
            if (intlPhone) {
              setValue(v);
              if (!isValidIntlPhone(v)) { setError(true); return; }
            }
            // Refused by the server too (PATCH …/branding).
            if (type === 'email' && v && !isSignupEmail(v)) { setError(true); return; }
            if (v !== (defaultValue || '').trim()) onSave(v);
          }}
          className={`ps-9${phone ? ' text-start' : ''}${error ? ' border-destructive' : ''}`}
        />
      </div>
      {error && invalidText && <p role="alert" className="text-[11px] text-destructive">{invalidText}</p>}
    </div>
  );
}

