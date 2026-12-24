/**
 * What a failure says on screen: a sentence in the panel's language, never the
 * machine's own words.
 *
 * An Error's message is often no sentence at all: a code ("internal_error"),
 * the status of an answer ("Request failed: 500"), a JSON body, or what the
 * browser, the JSON parser or the database said ("Failed to fetch"). Those
 * give way to one general sentence, or to the one about the connection when
 * the server was not reached. Sentences written for people stay as they are,
 * and a plan's refusal says what is full and where the plan is upgraded
 * (src/lib/planRefusal.ts).
 *
 * Toasts go through this on their own (src/lib/toast.ts and
 * src/hooks/use-toast.ts). A page that prints an error in the page itself
 * calls `readableError`. A page that knows a code should still say what it
 * means (settingsErrorMessage and its neighbours); this is for the rest.
 */
import { messagesNow } from '@/i18n/messagesNow';
import { planRefusalText } from './planRefusal';

/** The server was not reached, in the words of the browsers and of our own clients. */
const NOT_REACHED = [
  /^failed to fetch\b/i,
  /^load failed\.?$/i,
  /^network ?error\b/i,
  /^network request failed\b/i,
  /^the network connection was lost\b/i,
  /^the internet connection appears to be offline\b/i,
  /^(network|offline|network_error|net::\w+)$/i,
];

const NOT_WORDS = [
  // A code: snake_case or UPPER_CASE, alone or in front of what it is about
  // ("provider_error: ...", "invalid_token (401)"); one bare word. A name
  // with a dot is a file's or a site's, and stays.
  /^(?:[a-z][a-z0-9]*(?:_[a-z0-9]+)+|[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+)(?:\s*[:(][\s\S]*)?$/,
  /^[a-z][a-z0-9]*(?:[_:][a-z0-9]+)*$|^[A-Z][A-Z0-9]{3,}$/,
  // The status of an answer: "HTTP 500", "Request failed: 500", "Error 502".
  /^\d{3}$/,
  /\b(?:HTTP|API|error|status)\s+[1-5]\d\d$|→\s*[1-5]\d\d$/i,
  /\b(?:failed|error|status)\b[^.!?]*[:(]\s*(?:HTTP\s*)?[1-5]\d\d\)?$/i,
  /^(internal server error|bad gateway|service unavailable|gateway time-?out|bad request|unauthorized|forbidden|not found|conflict|too many requests|internal error|unknown error)\.?$/i,
  // A body: JSON or a page.
  /^\s*[[{][\s\S]*[\]}]\s*$/,
  /^\s*<(?:!doctype|html|\?xml)/i,
  // The JSON parser and the script engine.
  /\bunexpected (?:token|end of (?:json )?input|non-whitespace)/i,
  /\bis not valid JSON\b|^JSON(?:\.parse| parse error)\b/i,
  /^the string did not match the expected pattern/i,
  /^cannot (?:read|set) propert|\bis not a function\b|\bis not defined$|^(?:undefined|null) is not an object/i,
  /\babort(?:ed)?\b.*\b(?:request|operation|reason|user)\b|^(?:the )?(?:request|operation|signal)\b.*\b(?:aborted|timed out)\b/i,
  // The database and the wire behind the server.
  /\bviolates (?:unique|foreign key|check|not-null|exclusion|row-level)\b|\bduplicate key value\b|\bnull value in column\b/i,
  /\b(?:relation|column|function|schema|type)\s+\S+.*\sdoes not exist\b|\bschema cache\b/i,
  /\bpermission denied for\b|\binvalid input (?:syntax|value) for\b|\bvalue too long for type\b/i,
  /\bsyntax error at or near\b|\bcanceling statement\b|\bdeadlock detected\b|\bJSON object requested\b/i,
  /\b(?:ECONN|ETIMEDOUT|ENOTFOUND|EAI_|EPIPE|EHOSTUNREACH|PGRST)/,
];

/** "TypeError: Failed to fetch" says what "Failed to fetch" does. */
const withoutName = (text: string) => text.trim().replace(/^(?:[A-Z]\w*)?Error:\s*/, '');

const notReached = (text: string) => NOT_REACHED.some((re) => re.test(text));

/** Whether `text` is a code or a machine's words rather than a sentence for people. */
export function isMachineText(text: unknown): text is string {
  if (typeof text !== 'string') return false;
  const bare = withoutName(text);
  return bare !== '' && (notReached(bare) || NOT_WORDS.some((re) => re.test(bare)));
}

/** The Super Admin's pages, where the reason helps whoever reads it. */
export function onSuperAdminPage(): boolean {
  return typeof window !== 'undefined' && /^\/admin(?:\/|$)/.test(window.location?.pathname ?? '');
}

/** The one sentence for a failure whose text is a machine's. */
export function generalErrorText(text: unknown): string {
  const { network, generic } = messagesNow().settings.errors;
  return typeof text === 'string' && notReached(withoutName(text)) ? network : generic;
}

/**
 * What to print for `error` (anything thrown, or its text): its own sentence
 * when it is one, else `fallback`, else the general sentence. A connection
 * that failed always says so.
 */
export function readableError(error: unknown, fallback?: string): string {
  const plan = planRefusalText(error);
  if (plan) return plan;
  const message = typeof error === 'string' ? error : (error as { message?: unknown } | null | undefined)?.message;
  const text = typeof message === 'string' ? message.trim() : '';
  if (text && !isMachineText(text)) return text;
  if (fallback && !notReached(withoutName(text))) return fallback;
  return generalErrorText(text);
}

/**
 * The title and the description of an error toast. On a Super Admin page the
 * machine's words are kept, as the description under the general sentence.
 */
export function errorToastWords<T, D>(title: T, description: D): { title: T | string; description: D | string | undefined } {
  const planTitle = typeof title === 'string' ? planRefusalText(title) : null;
  const planDescription = typeof description === 'string' ? planRefusalText(description) : null;
  if (planTitle || planDescription) return { title: planTitle ?? title, description: planDescription ?? description };
  const raw = isMachineText(title) ? title : null;
  const words = raw === null ? title : generalErrorText(raw);
  if (onSuperAdminPage()) return { title: words, description: raw !== null && !description ? raw : description };
  if (!isMachineText(description)) return { title: words, description };
  // Under a sentence of its own the general one is enough once.
  return { title: words, description: raw === null ? generalErrorText(description) : undefined };
}
