/** The template options as they are being typed (TemplateOptionsFields): what may be saved, and what a preview can draw meanwhile. */
import { cleanTemplateOptionsInput, type ChatTemplateTopic } from '../../../../shared/chatTemplateCatalog';
import { publicHttpsUrl } from '../../../../shared/publicLink';

/** A page address typed and not one a visitor may be sent to (an empty one is not wrong, only missing). */
export function topicUrlWrong(topic: Pick<ChatTemplateTopic, 'kind' | 'url' | 'booking'>): boolean {
  return topic.kind === 'link' && !topic.booking && !!topic.url?.trim() && !publicHttpsUrl(topic.url);
}

/** Whether the server would take these options as they are. */
export function templateOptionsSavable(options: unknown): boolean {
  return cleanTemplateOptionsInput(options ?? {}).ok;
}

/**
 * The options with an address still being typed left out: a reader drops a
 * whole list with a value that is not valid, and the preview's chips would
 * come and go with every key.
 */
export function drawableTemplateOptions<T>(options: T): T {
  const topics = (options as { topics?: unknown } | null | undefined)?.topics;
  if (!Array.isArray(topics) || !topics.some((topic) => topic && topicUrlWrong(topic))) return options;
  return { ...options, topics: topics.map((topic) => (topic && topicUrlWrong(topic) ? { ...topic, url: '' } : topic)) };
}
