import { useTranslation, type TranslationKey } from '@/i18n';

/** A workspace role in the panel's language; a role without a word stays as it is stored. */
export function useRoleLabel() {
  const { t } = useTranslation();
  return (role: string | null | undefined) => {
    if (!role) return '—';
    const key = `invitations.roles.${role}`;
    const label = t(key as TranslationKey);
    return label && label !== key ? label : role;
  };
}
