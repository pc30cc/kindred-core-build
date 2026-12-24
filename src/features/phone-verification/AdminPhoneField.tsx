/**
 * A user's phone number as the Super Admin types it, by the platform's
 * edition. Iran: a country and its national number. International: one field
 * for the whole number, its country code first, as customers there have
 * numbers from everywhere (sent as `WHOLE_NUMBER`, status.ts).
 */
import { useTranslation } from '@/i18n';
import { useEdition } from '@/hooks/useEdition';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { PHONE_COUNTRIES, phoneCountryLabel } from '@/lib/phone-countries';

interface Props {
  phone: string;
  country: string;
  disabled?: boolean;
  onPhoneChange: (phone: string) => void;
  onCountryChange: (country: string) => void;
}

export function AdminPhoneField({ phone, country, disabled, onPhoneChange, onCountryChange }: Props) {
  const { t, locale } = useTranslation();
  const { isInternational } = useEdition();

  return (
    <div className="flex min-w-[220px] flex-1 gap-2">
      {!isInternational && (
        <Select value={country} disabled={disabled} onValueChange={onCountryChange}>
          <SelectTrigger className="w-[170px]"><SelectValue /></SelectTrigger>
          <SelectContent>
            {PHONE_COUNTRIES.map((c) => (
              <SelectItem key={c.code} value={c.code}>{phoneCountryLabel(c.code, locale)}</SelectItem>
            ))}
          </SelectContent>
        </Select>
      )}
      <Input
        type="tel"
        dir="ltr"
        className="font-mono flex-1"
        aria-label={t('admin.users.phoneNumber')}
        placeholder={isInternational ? '+44 7700 900123' : country === 'IR' ? '09121234567' : '5xxxxxxxxx'}
        value={phone}
        disabled={disabled}
        onChange={(e) => onPhoneChange(e.target.value)}
      />
    </div>
  );
}
