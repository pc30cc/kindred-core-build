/**
 * Account information settings — Crisp-inspired layout, modern Lovable polish.
 *
 * Architecture:
 *   - Reads the merged auth+profile via GET /api/account/me (self-hosted)
 *   - Writes via PATCH /api/account/me (full_name / first/last / preferred_locale / phone)
 *   - Avatar upload routes through POST /api/account/avatar which uses the
 *     active storage provider for the user's primary workspace; the file is
 *     persisted under `avatars/<userId>/...` on whichever provider is active
 *     (BunnyCDN, S3, Cloudflare R2, MinIO, local, etc.). No vendor lock-in.
 *   - Password change uses POST /api/account/change-password which re-verifies
 *     the current password before updating via the admin API.
 *   - Email verification banner reuses the existing self-hosted
 *     /api/auth-email/resend-verification flow.
 */

import { useEffect, useMemo, useRef, useState } from 'react';
import { useI18n, useTranslation } from '@/i18n';
import type { Locale } from '@/i18n/config';
import { usePanelLanguages } from '@/hooks/usePlatformRegion';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import {
  fetchAccountMe,
  updateAccount,
  uploadAccountAvatar,
  removeAccountAvatar,
  changeAccountPassword,
} from '@/lib/account-api';
import { canonicalPassword } from '@/lib/latinKeyboard';
import { resendErrorText } from '@/features/auth/resendVerification';
import { resendMyVerificationEmail } from '@/lib/api';
import { AccountPhoneField } from '@/features/phone-verification/AccountPhoneField';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Card } from '@/components/ui/card';
import { Avatar, AvatarImage } from '@/components/ui/avatar';
import { OperatorAvatarFallback } from '@/components/ui/operator-avatar-fallback';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { toast } from '@/hooks/use-toast';
import { cn } from '@/lib/utils';
import { settingsErrorMessage } from '@/lib/settingsErrors';
import { useEdition } from '@/hooks/useEdition';
import {
  AlertCircle,
  Camera,
  CheckCircle2,
  Loader2,
  ShieldAlert,
  Trash2,
  UserRound,
} from 'lucide-react';
import { ReadPending } from '@/components/common/ReadPending';
import { SkeletonAvatar, SkeletonForm, SkeletonCard, Skeleton } from '@/components/common/Skeletons';

function splitName(full: string | null | undefined): { first: string; last: string } {
  if (!full) return { first: '', last: '' };
  const parts = full.trim().split(/\s+/);
  if (parts.length === 1) return { first: parts[0], last: '' };
  return { first: parts[0], last: parts.slice(1).join(' ') };
}

/** The one stored name two fields make, blanks as splitName reads them. */
function joinName(first: string, last: string): string {
  return `${first} ${last}`.trim().replace(/\s+/g, ' ');
}

const SUPPORTED_AVATAR_TYPES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'];

export default function SettingsProfilePage() {
  const { t } = useTranslation();
  // The language in use, which Settings → Interface changes too.
  const { locale, setLocale } = useI18n();
  const { edition } = useEdition();
  const { locales: allowedLocales, switcher: canSwitchLanguage } = usePanelLanguages();
  const qc = useQueryClient();
  const fileInputRef = useRef<HTMLInputElement>(null);

  const account = useQuery({
    queryKey: ['account', 'me'],
    queryFn: fetchAccountMe,
  });
  const me = account.data;

  // Local form state — initialized from server, autosaved on blur/change.
  const initial = useMemo(() => {
    const split = splitName(me?.profile?.full_name ?? null);
    return {
      first_name: split.first,
      last_name: split.last,
      name: joinName(split.first, split.last),
      phone: me?.phone ?? '',
    };
  }, [me]);

  const [firstName, setFirstName] = useState(initial.first_name);
  const [lastName, setLastName] = useState(initial.last_name);
  const [phone, setPhone] = useState(initial.phone);
  const [nameRefused, setNameRefused] = useState(false);
  const [phoneRefused, setPhoneRefused] = useState(false);

  // A stored value that changed reaches its own field only, and only while
  // nobody has edited it: one field's save answers while the next is typed.
  // The server keeps one name, so the split the person typed ("Mary Jane" /
  // "Smith") stays as long as it makes the stored name.
  const syncedName = useRef(initial.name);
  const syncedPhone = useRef(initial.phone);
  useEffect(() => {
    const typed = joinName(firstName, lastName);
    if (typed === initial.name) {
      syncedName.current = initial.name;
    } else if (typed === syncedName.current) {
      syncedName.current = initial.name;
      setFirstName(initial.first_name);
      setLastName(initial.last_name);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- runs when the stored name changes, not on typing
  }, [initial.name]);
  useEffect(() => {
    if (phone.trim() !== syncedPhone.current && phone.trim() !== initial.phone) return;
    syncedPhone.current = initial.phone;
    setPhone(initial.phone);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- runs when the stored number changes, not on typing
  }, [initial.phone]);

  const update = useMutation({
    mutationFn: updateAccount,
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['account', 'me'] });
      qc.invalidateQueries({ queryKey: ['profile'] });
    },
    onError: (err: Error) => {
      toast({ title: t('account.saveError'), description: settingsErrorMessage(err, t), variant: 'destructive' });
    },
  });

  // The server checks the number as the phone verification does; what it
  // refuses is said under the field.
  const savePhoneNumber = useMutation({
    mutationFn: (value: string | null) => updateAccount({ phone: value }),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['account', 'me'] }); },
    onError: (err: Error) => {
      if (err.message === 'phone_invalid' || err.message === 'phone_country_not_supported') setPhoneRefused(true);
      else toast({ title: t('account.saveError'), description: settingsErrorMessage(err, t), variant: 'destructive' });
    },
  });

  // Avatar upload
  const uploadAvatar = useMutation({
    mutationFn: uploadAccountAvatar,
    onSuccess: (res) => {
      // Optimistic, immediate UI update — patch the cached account so the new
      // avatar shows in this page AND in the sidebar instantly, before the
      // background refetch settles. Append a cache-busting query so the
      // browser does not serve the stale CDN response.
      const bustedUrl = res?.url ? `${res.url}${res.url.includes('?') ? '&' : '?'}v=${Date.now()}` : null;
      qc.setQueryData<typeof me>(['account', 'me'], (prev) => {
        if (!prev) return prev;
        return {
          ...prev,
          profile: prev.profile
            ? { ...prev.profile, avatar_url: bustedUrl ?? prev.profile.avatar_url }
            : prev.profile,
        };
      });
      qc.setQueriesData<{ avatar_url?: string | null }>({ queryKey: ['profile'] }, (prev) => {
        if (!prev) return prev;
        return { ...prev, avatar_url: bustedUrl ?? prev.avatar_url };
      });
      qc.invalidateQueries({ queryKey: ['account', 'me'] });
      qc.invalidateQueries({ queryKey: ['profile'] });
      toast({ title: t('account.avatarUpdated') });
    },
    onError: (err: Error) => {
      toast({ title: t('account.uploadFailed'), description: settingsErrorMessage(err, t), variant: 'destructive' });
    },
  });

  const removeAvatar = useMutation({
    mutationFn: removeAccountAvatar,
    onSuccess: () => {
      qc.setQueryData<typeof me>(['account', 'me'], (prev) => {
        if (!prev) return prev;
        return {
          ...prev,
          profile: prev.profile ? { ...prev.profile, avatar_url: null } : prev.profile,
        };
      });
      qc.setQueriesData<{ avatar_url?: string | null }>({ queryKey: ['profile'] }, (prev) => {
        if (!prev) return prev;
        return { ...prev, avatar_url: null };
      });
      qc.invalidateQueries({ queryKey: ['account', 'me'] });
      qc.invalidateQueries({ queryKey: ['profile'] });
      toast({ title: t('account.avatarRemoved') });
    },
    onError: (err: Error) => {
      toast({ title: t('account.avatarRemoveFailed'), description: settingsErrorMessage(err, t), variant: 'destructive' });
    },
  });

  const onPickAvatar = () => fileInputRef.current?.click();

  const onAvatarChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    if (!SUPPORTED_AVATAR_TYPES.includes(file.type)) {
      toast({ title: t('account.invalidImageType'), variant: 'destructive' });
      return;
    }
    uploadAvatar.mutate(file);
  };

  // Save handlers
  const saveName = () => {
    const unchanged = joinName(firstName, lastName) === initial.name;
    // Both are required: an emptied one is not saved, and the page says so.
    // (An account that never had a last name may keep it empty.)
    const emptied = !firstName.trim() || (!lastName.trim() && Boolean(initial.last_name));
    setNameRefused(emptied && !unchanged);
    if (unchanged || emptied) return;
    update.mutate({ first_name: firstName, last_name: lastName });
  };
  const savePhone = () => {
    const typed = phone.trim();
    setPhoneRefused(false);
    if (typed === initial.phone) return;
    savePhoneNumber.mutate(typed || null, {
      onSuccess: ({ profile }) => {
        // Stored in international form: shown so, unless it is edited again.
        const stored = typeof profile?.phone === 'string' ? profile.phone : typed;
        syncedPhone.current = stored;
        setPhone((now) => (now.trim() === typed ? stored : now));
      },
    });
  };
  const onLocaleChange = (v: string) => {
    if (v === locale) return;
    setLocale(v as Locale);
    update.mutate({ preferred_locale: v });
  };

  // Email verification
  const [verifySending, setVerifySending] = useState(false);
  const onResendVerification = async () => {
    if (!me?.email) return;
    setVerifySending(true);
    try {
      const result = await resendMyVerificationEmail(locale);
      if (result.already_verified) {
        toast({ title: t('auth.emailAlreadyVerified') });
      } else {
        toast({
          title: t('account.verificationSent'),
          description: t('auth.resendCheckInbox').replace('{email}', result.email || me.email),
        });
      }
    } catch (err) {
      toast({ title: t('account.uploadFailed'), description: resendErrorText(err, t), variant: 'destructive' });
    } finally {
      setVerifySending(false);
    }
  };

  const [pwOpen, setPwOpen] = useState(false);

  // The fields save themselves: they open once what is stored is read, never
  // empty after a read that failed.
  if (!me) {
    return (
      <ReadPending
        query={account}
        skeleton={
          <div className="space-y-5">
            <div className="rounded-xl border border-border/60 bg-card p-5">
              <div className="flex items-center gap-4">
                <SkeletonAvatar size={72} />
                <div className="min-w-0 flex-1 space-y-2">
                  <Skeleton className="h-4 w-40" />
                  <Skeleton className="h-3 w-56" />
                </div>
              </div>
            </div>
            <SkeletonForm fields={4} />
            <SkeletonCard lines={3} />
          </div>
        }
      />
    );
  }

  const fullName = me?.profile?.full_name ?? '';
  const avatarUrl = me?.profile?.avatar_url || '';
  const isVerified = !!me?.email_confirmed_at;
  const saving = update.isPending || uploadAvatar.isPending || removeAvatar.isPending;
  const savedOnce = update.isSuccess || uploadAvatar.isSuccess || removeAvatar.isSuccess;

  return (
    <div className="space-y-8 animate-fade-in">
      {/* Header */}
      <div className="flex items-start justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-foreground">
            {t('account.title')}
          </h1>
          <p className="mt-1 text-sm text-muted-foreground">
            {t('account.subtitle')}
          </p>
        </div>
        <div
          className={cn(
            'flex shrink-0 items-center gap-2 rounded-full border px-3 py-1.5 text-xs transition-colors',
            saving
              ? 'border-border bg-muted text-muted-foreground'
              : 'border-border bg-card text-foreground'
          )}
        >
          {saving ? (
            <>
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
              {t('account.saving')}
            </>
          ) : nameRefused || update.isError ? (
            <>
              <AlertCircle className="h-3.5 w-3.5 text-destructive" />
              {t('account.saveError')}
            </>
          ) : savedOnce ? (
            <>
              <CheckCircle2 className="h-3.5 w-3.5" />
              {t('account.autoSaved')}
            </>
          ) : (
            t('account.savesItself')
          )}
        </div>
      </div>

      {/* Verification banner */}
      {!isVerified && me?.email && (
        <div className="flex items-start gap-3 rounded-xl border border-border bg-muted/50 p-4 text-sm text-foreground shadow-sm">
          <AlertCircle className="mt-0.5 h-5 w-5 shrink-0 text-primary" />
          <div className="flex-1">
            <span>{t('account.unverifiedBanner')} </span>
            <button
              type="button"
              onClick={onResendVerification}
              disabled={verifySending}
              className="font-semibold text-primary underline underline-offset-2 hover:opacity-80 disabled:opacity-60"
            >
              {verifySending ? t('account.saving') : t('account.sendEmailNow')}
            </button>
          </div>
        </div>
      )}

      {/* Avatar */}
      <Card className="overflow-hidden border-border/60 shadow-sm">
        <div className="border-b border-border/60 px-6 py-4">
          <h2 className="text-base font-semibold text-foreground">{t('account.avatar')}</h2>
        </div>
        <div className="grid gap-6 p-6 md:grid-cols-[auto_1fr]">
          <div className="relative">
            <Avatar className="h-24 w-24 ring-1 ring-border/60">
              {avatarUrl ? <AvatarImage src={avatarUrl} alt={fullName || me?.email || ''} /> : null}
              <OperatorAvatarFallback />
            </Avatar>
            <button
              type="button"
              onClick={onPickAvatar}
              disabled={uploadAvatar.isPending}
              className="absolute -bottom-1 -end-1 inline-flex h-8 w-8 items-center justify-center rounded-full border border-border bg-background shadow-md ring-2 ring-background transition-colors hover:bg-accent disabled:opacity-50"
              aria-label={t('account.uploadImage')}
            >
              {uploadAvatar.isPending ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <Camera className="h-4 w-4" />
              )}
            </button>
          </div>

          <div className="space-y-4">
            <div className="space-y-1">
              <p className="text-sm text-foreground">{t('account.avatarHelper')}</p>
              <p className="text-xs text-muted-foreground">{t('account.avatarVisible')}</p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <Button onClick={onPickAvatar} disabled={uploadAvatar.isPending} size="sm">
                {uploadAvatar.isPending && <Loader2 className="me-2 h-4 w-4 animate-spin" />}
                {avatarUrl ? t('account.replaceImage') : t('account.uploadImage')}
              </Button>
              {avatarUrl && (
                <Button
                  onClick={() => removeAvatar.mutate()}
                  disabled={removeAvatar.isPending}
                  variant="ghost"
                  size="sm"
                  className="text-muted-foreground hover:text-destructive"
                >
                  <Trash2 className="me-2 h-4 w-4" />
                  {t('account.removeImage')}
                </Button>
              )}
            </div>
            <input
              ref={fileInputRef}
              type="file"
              accept={SUPPORTED_AVATAR_TYPES.join(',')}
              className="hidden"
              onChange={onAvatarChange}
            />
          </div>
        </div>
      </Card>

      {/* Personal details */}
      <Card className="overflow-hidden border-border/60 shadow-sm">
        <div className="border-b border-border/60 px-6 py-4">
          <h2 className="text-base font-semibold text-foreground">{t('account.personalDetails')}</h2>
        </div>
        <div className="grid gap-6 p-6 md:grid-cols-2">
          <div className="space-y-2 md:col-span-1">
            <Label htmlFor="firstName" className="text-xs font-medium text-muted-foreground">
              {t('account.firstName')} *
            </Label>
            <Input
              id="firstName"
              value={firstName}
              onChange={(e) => setFirstName(e.target.value)}
              onBlur={saveName}
              maxLength={60}
              aria-invalid={nameRefused && !firstName.trim()}
            />
            {nameRefused && !firstName.trim() && (
              <p className="text-xs text-destructive" role="alert">{t('account.nameRequired')}</p>
            )}
            <p className="text-xs text-muted-foreground">{t('account.firstNameHelper')}</p>
          </div>
          <div className="space-y-2 md:col-span-1">
            <Label htmlFor="lastName" className="text-xs font-medium text-muted-foreground">
              {t('account.lastName')} *
            </Label>
            <Input
              id="lastName"
              value={lastName}
              onChange={(e) => setLastName(e.target.value)}
              onBlur={saveName}
              maxLength={60}
              aria-invalid={nameRefused && !lastName.trim()}
            />
            {nameRefused && !lastName.trim() && (
              <p className="text-xs text-destructive" role="alert">{t('account.nameRequired')}</p>
            )}
          </div>
          <div className="space-y-2 md:col-span-1">
            <Label htmlFor="email" className="text-xs font-medium text-muted-foreground">
              {t('account.email')} *
            </Label>
            <Input id="email" value={me?.email ?? ''} disabled />
            <p className="text-xs text-muted-foreground">{t('account.emailHelper')}</p>
          </div>
          <div className="md:col-span-1">
            <AccountPhoneField
              fallback={
                <div className="space-y-2">
                  <Label htmlFor="phone" className="text-xs font-medium text-muted-foreground">
                    {t('account.phone')}
                  </Label>
                  <Input
                    id="phone"
                    inputMode="tel"
                    value={phone}
                    onChange={(e) => { setPhoneRefused(false); setPhone(e.target.value); }}
                    onBlur={savePhone}
                    placeholder={t('account.phonePlaceholder', { number: edition !== 'international' ? '+989121234567' : locale === 'tr' ? '+905551234567' : '+16281234567' })}
                    aria-invalid={phoneRefused}
                  />
                  {phoneRefused && (
                    <p className="text-xs text-destructive" role="alert">
                      {t(edition === 'international' ? 'workspaceInfo.phoneInvalidIntl' : 'workspaceInfo.phoneInvalidIran')}
                    </p>
                  )}
                  <p className="text-xs text-muted-foreground">{t('account.phoneHelper')}</p>
                </div>
              }
            />
          </div>
        </div>
      </Card>

      {/* Security */}
      <Card className="overflow-hidden border-border/60 shadow-sm">
        <div className="border-b border-border/60 px-6 py-4">
          <h2 className="text-base font-semibold text-foreground">{t('account.security')}</h2>
        </div>
        <div className="divide-y divide-border/60">
          <div className="flex items-center justify-between gap-4 px-6 py-4">
            <div>
              <p className="text-sm font-medium text-foreground">{t('account.password')}</p>
            </div>
            <Button onClick={() => setPwOpen(true)} size="sm">
              {t('account.changePassword')}
            </Button>
          </div>
          <div className="flex items-start justify-between gap-4 px-6 py-4">
            <div>
              <p className="text-sm font-medium text-foreground">{t('account.twoStep')}</p>
              <p className="mt-0.5 text-xs text-muted-foreground">
                {t('account.twoStepComingSoon')}
              </p>
            </div>
            <Button disabled variant="secondary" size="sm" className="opacity-70">
              <ShieldAlert className="me-2 h-4 w-4" />
              {t('account.enable2fa')}
            </Button>
          </div>
        </div>
      </Card>

      {/* Preferences — hidden entirely on a single-language platform, where
          there is nothing to pick between (see Settings → Interface, which
          governs this same preferred_locale field and applies the same
          canSwitchLanguage gate). */}
      {canSwitchLanguage && (
      <Card className="overflow-hidden border-border/60 shadow-sm">
        <div className="border-b border-border/60 px-6 py-4">
          <h2 className="text-base font-semibold text-foreground">{t('account.preferences')}</h2>
        </div>
        <div className="grid gap-6 p-6 md:grid-cols-2">
          <div className="space-y-2">
            <Label className="text-xs font-medium text-muted-foreground">
              {t('account.preferredLanguage')}
            </Label>
            <Select value={locale} onValueChange={onLocaleChange}>
              <SelectTrigger>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {allowedLocales.map((loc) => (
                  <SelectItem key={loc} value={loc}>
                    {loc === 'fa' ? 'فارسی' : loc === 'tr' ? 'Türkçe' : 'English'}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <p className="text-xs text-muted-foreground">{t('account.preferredLanguageHelper')}</p>
          </div>
        </div>
      </Card>
      )}

      <ChangePasswordDialog open={pwOpen} onOpenChange={setPwOpen} />
    </div>
  );
}

function ChangePasswordDialog({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
}) {
  const { t } = useTranslation();
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [confirm, setConfirm] = useState('');
  const [error, setError] = useState<string | null>(null);

  const reset = () => {
    setCurrent('');
    setNext('');
    setConfirm('');
    setError(null);
  };

  const close = () => {
    reset();
    onOpenChange(false);
  };

  const m = useMutation({
    mutationFn: ({ current, next }: { current: string; next: string }) =>
      changeAccountPassword(current, next),
    onSuccess: () => {
      toast({ title: t('account.passwordChanged') });
      close();
    },
    onError: (err: Error & { code?: string }) => {
      const msg = err?.message || '';
      if (err?.code === 'password_too_short') {
        setError(t('account.passwordMinError'));
      } else if (msg.toLowerCase().includes('current password')) {
        setError(t('account.passwordCurrentWrong'));
      } else {
        setError(settingsErrorMessage(err, t, t('account.saveError')));
      }
    },
  });

  const submit = () => {
    setError(null);
    if (next.length < 8) return setError(t('account.passwordMinError'));
    if (next !== confirm) return setError(t('account.passwordMismatch'));
    m.mutate({ current, next });
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(v) => {
        if (v) onOpenChange(true);
        else close();
      }}
    >
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{t('account.changePassword')}</DialogTitle>
          <DialogDescription>{t('account.passwordMinError')}</DialogDescription>
        </DialogHeader>
        <div className="space-y-3">
          <div className="space-y-1.5">
            <Label className="text-xs">{t('account.currentPassword')}</Label>
            <Input
              type="password"
              value={current}
              onChange={(e) => setCurrent(e.target.value)}
              autoComplete="current-password"
            />
          </div>
          <div className="space-y-1.5">
            <Label className="text-xs">{t('account.newPassword')}</Label>
            <Input
              type="password"
              value={next}
              onChange={(e) => setNext(canonicalPassword(e.target.value))}
              autoComplete="new-password"
            />
          </div>
          <div className="space-y-1.5">
            <Label className="text-xs">{t('account.confirmPassword')}</Label>
            <Input
              type="password"
              value={confirm}
              onChange={(e) => setConfirm(canonicalPassword(e.target.value))}
              autoComplete="new-password"
            />
          </div>
          {error && (
            <p className="text-sm text-destructive flex items-start gap-2">
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
              <span>{error}</span>
            </p>
          )}
        </div>
        <DialogFooter>
          <Button variant="ghost" onClick={close} disabled={m.isPending}>
            {t('account.cancel')}
          </Button>
          <Button onClick={submit} disabled={m.isPending || !current || !next || !confirm}>
            {m.isPending && <Loader2 className="me-2 h-4 w-4 animate-spin" />}
            {t('account.save')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}