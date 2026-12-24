/** A plugin's name and what it does, in the panel's language. */
import { useCallback } from 'react';
import { useTranslation, type TranslationKey } from '@/i18n';

export function usePluginNames() {
  const { t } = useTranslation();
  /** A plugin announced before its texts exist is shown by its id, never by a raw key. */
  const text = useCallback(
    (id: string, part: 'name' | 'description', fallback: string) => {
      const key = `plugins.${id}.${part}`;
      const value = t(key as TranslationKey);
      return value === key ? fallback : value;
    },
    [t],
  );
  const nameOf = useCallback((id: string) => text(id, 'name', id), [text]);
  const descriptionOf = useCallback((id: string) => text(id, 'description', ''), [text]);
  return { nameOf, descriptionOf };
}
