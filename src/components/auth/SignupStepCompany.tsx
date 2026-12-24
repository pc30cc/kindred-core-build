import { useTranslation } from '@/i18n';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Button } from '@/components/ui/button';
import { ArrowLeft, ArrowRight, Check, UserCheck, Loader2, Building2, Globe } from 'lucide-react';

interface SignupStepCompanyProps {
  companyName: string;
  setCompanyName: (v: string) => void;
  websiteDomain: string;
  setWebsiteDomain: (v: string) => void;
  loading: boolean;
  succeeded?: boolean;
  onSubmit: (e: React.FormEvent) => void;
  /** To the first step; what was typed stays. */
  onBack: () => void;
  brandName: string;
}

export default function SignupStepCompany({
  companyName, setCompanyName, websiteDomain, setWebsiteDomain,
  loading, succeeded = false, onSubmit, onBack,
}: SignupStepCompanyProps) {
  const { t, dir } = useTranslation();
  const BackIcon = dir === 'rtl' ? ArrowRight : ArrowLeft;

  return (
    <form onSubmit={onSubmit} className="space-y-5">
      {/* Company Name */}
      <div className="space-y-2">
        <Label htmlFor="companyName" className="text-foreground flex items-center gap-2">
          <Building2 className="w-4 h-4 text-muted-foreground" />
          {t('auth.companyNameLabel')}
        </Label>
        <Input
          id="companyName"
          type="text"
          placeholder={t('auth.companyNamePlaceholder')}
          value={companyName}
          onChange={(e) => setCompanyName(e.target.value)}
          className="h-12 bg-background border-border"
          required
          maxLength={100}
        />
        <p className="text-xs text-muted-foreground">{t('auth.companyNameHint')}</p>
      </div>

      {/* Website Domain */}
      <div className="space-y-2">
        <Label htmlFor="websiteDomain" className="text-foreground flex items-center gap-2">
          <Globe className="w-4 h-4 text-muted-foreground" />
          {t('auth.websiteDomainLabel')}
        </Label>
        <Input
          id="websiteDomain"
          type="text"
          placeholder={t('auth.websiteDomainPlaceholder')}
          value={websiteDomain}
          onChange={(e) => setWebsiteDomain(e.target.value)}
          dir="ltr"
          className="h-12 text-left bg-background border-border"
          maxLength={255}
          required
        />
        <p className="text-xs text-muted-foreground">{t('auth.websiteDomainHint')}</p>
      </div>

      <Button
        type="submit"
        className={`w-full h-12 text-base font-semibold gap-2 transition-all duration-300 disabled:opacity-100 ${succeeded ? 'bg-success hover:bg-success text-success-foreground' : ''}`}
        disabled={loading || succeeded || !companyName.trim() || !websiteDomain.trim()}
        aria-busy={loading}
      >
        {succeeded ? (
          <span key="ok" className="flex items-center gap-2 animate-scale-in">
            <span className="flex h-6 w-6 items-center justify-center rounded-full bg-success-foreground/20">
              <Check className="w-4 h-4" strokeWidth={3} />
            </span>
            {t('auth.signupSuccess')}
          </span>
        ) : loading ? (
          <span key="load" className="flex items-center gap-2 animate-fade-in">
            <Loader2 className="w-5 h-5 animate-spin" />
            {t('auth.completingSignup')}
          </span>
        ) : (
          <span key="idle" className="flex items-center gap-2">
            <UserCheck className="w-5 h-5" />
            {t('auth.completeSignup')}
          </span>
        )}
      </Button>

      <Button type="button" variant="ghost" className="w-full gap-2" onClick={onBack} disabled={loading || succeeded}>
        <BackIcon className="w-4 h-4" aria-hidden />
        {t('common.back')}
      </Button>
    </form>
  );
}
