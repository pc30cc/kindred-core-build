/** What a refusal of the forms says, in the panel's language. */
import type { TranslationKey, useTranslation } from '@/i18n';
import { widgetFormsEn } from '@/i18n/widgetForms';
import { AiAgentApiError } from '@/lib/ai-agent/client';
import { formErrorCode } from '@/lib/widget-forms-api';
import type { AnswerWords, FormProblem } from '../../../shared/widgetForms';

export type Translate = ReturnType<typeof useTranslation>['t'];

export const formWord = (t: Translate, key: string, params?: Record<string, string | number>): string =>
  t(`widgetForms.${key}` as TranslationKey, params);

/** The refusal's code. The Inbox's send (conversations-api) throws it as the error's words. */
const codeOf = (err: unknown): string => (err instanceof AiAgentApiError ? formErrorCode(err) : err instanceof Error ? err.message : 'generic');
const hasWords = (code: string) => code !== 'title' && code !== 'generic' && Object.prototype.hasOwnProperty.call(widgetFormsEn.errors, code);

/** A refusal these words are about, not one any reply can get. */
export const isFormError = (err: unknown): boolean => hasWords(codeOf(err));

export function formErrorWords(t: Translate, err: unknown): string {
  const code = codeOf(err);
  const role = err instanceof AiAgentApiError && err.status === 403;
  return formWord(t, `errors.${hasWords(code) ? code : role ? 'forbidden' : 'generic'}`);
}

export const problemWords = (t: Translate, problem: FormProblem): string => formWord(t, `problems.${problem}`);

/** The words of formAnswerText (shared/widgetForms.ts), for the operator who reads the answers. */
export const answerWords = (t: Translate): AnswerWords => ({
  yes: formWord(t, 'answers.yes'),
  no: formWord(t, 'answers.no'),
  prefChat: formWord(t, 'answers.prefChat'),
  prefEmail: formWord(t, 'answers.prefEmail'),
  prefPhone: formWord(t, 'answers.prefPhone'),
  fileAttached: formWord(t, 'answers.fileAttached'),
});
