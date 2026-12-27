/**
 * The way out of the visitor's reply emails (services/visitorReplyEmail.ts).
 * Public, no session: the signed link in the mail is the credential, and it
 * can only stop one address's reply emails from one workspace. The rating's
 * reminder (services/visitorRatingReminder.ts) has the same way out and the
 * same list; only the page's words are its own.
 *
 *   GET  /api/visitor-email/unsubscribe/:token  asks, changes nothing (a
 *        link scanner stops nobody's mail);
 *   POST /api/visitor-email/unsubscribe/:token  stops them: the page's
 *        button, and the mailbox's own one-click button (RFC 8058).
 */
import { Router, type Request, type Response } from 'express';
import rateLimit, { ipKeyGenerator } from 'express-rate-limit';
import type { ServerConfig } from '../config.js';
import { readVisitorOptOut, recordVisitorOptOut, type VisitorOptOut } from '../services/visitorReplyEmail.js';
import { visitorMailWords } from '../services/visitorMailLanguage.js';
import { RATING_MAIL_WORDS, type RatingMailLocale } from '../../shared/ratingMailWords.js';
import { VISITOR_MAIL_WORDS, type VisitorMailWords } from '../../shared/visitorMailWords.js';
import { sendUnsubscribePage, unsubscribePage } from './notificationEmailUnsubscribe.js';
import { getPlatformAllowedLocales } from '../services/platformRegion.js';

export const visitorEmailUnsubscribeRouter = Router();

visitorEmailUnsubscribeRouter.use(rateLimit({
  windowMs: 60_000,
  max: 30,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) => (req.ip ? ipKeyGenerator(req.ip) : 'unknown'),
}));

function serverConfigOf(req: Request): ServerConfig {
  return (req as unknown as Request & { serverConfig: ServerConfig }).serverConfig;
}

/** The page's words, about the mail its link came in. */
function wordsOf(claim: VisitorOptOut): VisitorMailWords {
  const copy = visitorMailWords(claim.locale) ?? VISITOR_MAIL_WORDS.en;
  if (claim.about !== 'rating') return copy;
  const { pageTitle, pageQuestion, pageDone } = RATING_MAIL_WORDS[claim.locale as RatingMailLocale] ?? RATING_MAIL_WORDS.en;
  return { ...copy, pageTitle, pageQuestion, pageDone };
}

async function invalid(config: ServerConfig, res: Response): Promise<void> {
  const first = (await getPlatformAllowedLocales(config).catch(() => ['en']))[0];
  const locale = first === 'fa' || first === 'tr' ? first : 'en';
  const copy = VISITOR_MAIL_WORDS[locale];
  sendUnsubscribePage(res, 400, unsubscribePage(locale, copy.pageInvalid, null, copy.pageTitle));
}

visitorEmailUnsubscribeRouter.get('/:token', async (req, res) => {
  const claim = readVisitorOptOut(req.params.token);
  if (!claim) return invalid(serverConfigOf(req), res);
  const copy = wordsOf(claim);
  sendUnsubscribePage(res, 200, unsubscribePage(claim.locale, copy.pageQuestion, { kind: 'form', label: copy.stop }, copy.pageTitle));
});

visitorEmailUnsubscribeRouter.post('/:token', async (req, res) => {
  const config = serverConfigOf(req);
  const claim = readVisitorOptOut(req.params.token);
  if (!claim) return invalid(config, res);
  const copy = wordsOf(claim);
  const saved = await recordVisitorOptOut(config, claim).catch(() => false);
  sendUnsubscribePage(res, saved ? 200 : 503, unsubscribePage(claim.locale, saved ? copy.pageDone : copy.pageFailed, null, copy.pageTitle));
});
