-- 307b — The AI health alert's email template (owner decision 8,
-- 2026-12-16): `ai_model_alert`, the mail every platform admin gets when a
-- model of the AI routing is marked dead because its provider retired or
-- refused it, a provider rejects the platform's key, or its quota runs out
-- (server/services/ai/healthAlerts.ts; at most once per 6 h per provider and
-- model, across processes, through ai_model_health.last_alerted_at from 307).
--
-- The owner's rule (2026-10-30): every email the platform sends has a
-- template, every template can be seen and edited in Super Admin → Branding →
-- Email templates (server/services/email/templateCatalog.ts lists it), and no
-- email goes out without one. So this adds the slug's rows in fa, en and tr
-- for both editions, content only, in the layout's vocabulary (291): a
-- preview line, one title, the paragraph, a warning callout with what to do,
-- the provider's last error (redacted by the sender, empty when none), one
-- button to Super Admin → Providers → AI and the closing note. Its values,
-- per language, are the sender's ({alert_title}, {what}, {todo},
-- {last_error}, {action_url}; server/services/ai/healthAlertWords.ts):
-- they name the provider and the model, never a key, and no brand ({brand}
-- is the core's). The words are the same in both editions.
--
-- It writes only these six rows, each only where the edition has no row of
-- that slug and language yet: a row a Super Admin already wrote is never
-- replaced, and a second run adds nothing. It deletes nothing and changes no
-- table's shape. Before it the sender mails its own text (the email core
-- sends the request's text while the template row is missing), so the order
-- of this file and the code is safe either way.
--
-- Rollout: applied by hand on WebYar BEFORE the merge, with 307 (CLAUDE.md,
-- Migrations), after a dry run inside BEGIN … ROLLBACK; by its migrator on
-- RESPOK, on push. It opens no transaction of its own and touches no
-- financial table or archive schema. Like 284 to 307, it sets lock_timeout
-- 5s itself.

SET lock_timeout = '5s';

INSERT INTO public.email_templates (workspace_id, edition, slug, locale, subject, html_body, text_body, is_active)
SELECT NULL, e.edition, n.slug, n.locale, n.subject, n.html_body, n.text_body, true
  FROM (VALUES
  -- ai_model_alert (fa)
  ('ai_model_alert', 'fa',
     '{alert_title}',
     '<div class="preheader">{what}</div><h1>{alert_title}</h1><p>{what}</p><div class="warning">{todo}</div><p class="note">{last_error}</p><p class="action"><a href="{action_url}">باز کردن ارائه‌دهندگان ← هوش مصنوعی</a></p><p class="note">این پیام را چون مدیر پلتفرم هستید دریافت می‌کنید. برای هر مدل یا ارائه‌دهنده حداکثر یک پیام در هر ۶ ساعت.</p>',
     '{what}' || chr(10) || chr(10) || '{todo}' || chr(10) || chr(10) || '{last_error}' || chr(10) || chr(10) || 'باز کردن ارائه‌دهندگان ← هوش مصنوعی: {action_url}' || chr(10) || chr(10) || 'این پیام را چون مدیر پلتفرم هستید دریافت می‌کنید. برای هر مدل یا ارائه‌دهنده حداکثر یک پیام در هر ۶ ساعت.'),
  -- ai_model_alert (en)
  ('ai_model_alert', 'en',
     '{alert_title}',
     '<div class="preheader">{what}</div><h1>{alert_title}</h1><p>{what}</p><div class="warning">{todo}</div><p class="note">{last_error}</p><p class="action"><a href="{action_url}">Open Providers → AI</a></p><p class="note">You receive this because you are a platform admin. At most one message per model or provider every 6 hours.</p>',
     '{what}' || chr(10) || chr(10) || '{todo}' || chr(10) || chr(10) || '{last_error}' || chr(10) || chr(10) || 'Open Providers → AI: {action_url}' || chr(10) || chr(10) || 'You receive this because you are a platform admin. At most one message per model or provider every 6 hours.'),
  -- ai_model_alert (tr)
  ('ai_model_alert', 'tr',
     '{alert_title}',
     '<div class="preheader">{what}</div><h1>{alert_title}</h1><p>{what}</p><div class="warning">{todo}</div><p class="note">{last_error}</p><p class="action"><a href="{action_url}">Sağlayıcılar → Yapay zekâ''yı aç</a></p><p class="note">Bunu platform yöneticisi olduğunuz için alıyorsunuz. Her model veya sağlayıcı için 6 saatte en fazla bir mesaj.</p>',
     '{what}' || chr(10) || chr(10) || '{todo}' || chr(10) || chr(10) || '{last_error}' || chr(10) || chr(10) || 'Sağlayıcılar → Yapay zekâ''yı aç: {action_url}' || chr(10) || chr(10) || 'Bunu platform yöneticisi olduğunuz için alıyorsunuz. Her model veya sağlayıcı için 6 saatte en fazla bir mesaj.')
  ) AS n(slug, locale, subject, html_body, text_body)
 CROSS JOIN (VALUES ('iran'), ('international')) AS e(edition)
 WHERE NOT EXISTS (
   SELECT 1 FROM public.email_templates t
    WHERE t.workspace_id IS NULL AND t.edition = e.edition AND t.slug = n.slug AND t.locale = n.locale
 );

RESET lock_timeout;
