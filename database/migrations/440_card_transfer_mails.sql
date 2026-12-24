-- 440 — Card to card (migration 274): the mails about a request.
--
-- An owner who paid by bank transfer waits for a person to look at the
-- receipt, so both sides are told by mail
-- (docs/billing/SIMPLE_BILLING.md, "Card to card"):
--
--   card_transfer_waiting      to every platform admin: requests wait for
--                              review (server/services/billing/account/
--                              cardTransferMail.ts). At most one mail an
--                              hour, whichever process sends it;
--   billing_transfer_rejected  to the person who sent the transfer: it was
--                              not approved, and why (account/notify.ts).
--
-- What this file does:
--   1. billing_settings.card_transfer_told_at (timestamptz, nullable, no
--      default): when the platform admins were last told. The sender takes
--      the hour with one conditional UPDATE of it, so two processes cannot
--      both mail. It is written by the code only and is no setting.
--   2. The two templates in fa, en and tr for both editions (every template
--      the platform keeps has both; only the Iranian edition has card to
--      card and sends them), content only, in the layout's vocabulary (291),
--      each only where the edition has no row of that slug and language yet:
--      a row a Super Admin wrote is never replaced. Their values are the
--      senders' and name no brand ({brand} is the core's).
--
-- It changes no request, payment, balance or ledger row, deletes nothing and
-- is safe to run twice. The code before it reads neither the column nor the
-- rows; the code after it needs both (without them no mail goes out, and the
-- requests themselves work as before).
--
-- Rollout: applied by hand on WebYar BEFORE the merge (CLAUDE.md,
-- Migrations), after a dry run inside BEGIN … ROLLBACK; by its migrator on
-- RESPOK, on push. It opens no transaction of its own and sets lock_timeout
-- 5s itself.

SET lock_timeout = '5s';

ALTER TABLE public.billing_settings
  ADD COLUMN IF NOT EXISTS card_transfer_told_at timestamptz;

COMMENT ON COLUMN public.billing_settings.card_transfer_told_at IS
  'When the platform admins were last mailed about waiting card-to-card requests (at most once an hour); written by the server only.';

INSERT INTO public.email_templates (workspace_id, edition, slug, locale, subject, html_body, text_body, is_active)
SELECT NULL, e.edition, n.slug, n.locale, n.subject, n.html_body, n.text_body, true
  FROM (VALUES
  -- card_transfer_waiting (fa)
  ('card_transfer_waiting', 'fa',
     'واریز کارت به کارت در انتظار بررسی: {count}',
     '<div class="preheader">تعداد فیش‌های در انتظار بررسی: {count}</div><h1>واریز کارت به کارت در انتظار بررسی است</h1><p>تعداد فیش‌هایی که منتظر بررسی شما هستند: {count}</p><p>فیش بانکی را ببینید و آن را تأیید یا رد کنید. تا آن زمان کیف پول مشتری شارژ نمی‌شود.</p><p class="action"><a href="{action_url}">بررسی فیش‌ها</a></p><p class="note">این پیام را چون مدیر پلتفرم هستید دریافت می‌کنید؛ حداکثر یک پیام در هر ساعت.</p>',
     'واریز کارت به کارت در انتظار بررسی است.' || chr(10) || chr(10) || 'تعداد فیش‌هایی که منتظر بررسی شما هستند: {count}' || chr(10) || chr(10) || 'فیش بانکی را ببینید و آن را تأیید یا رد کنید. تا آن زمان کیف پول مشتری شارژ نمی‌شود.' || chr(10) || chr(10) || 'بررسی فیش‌ها: {action_url}' || chr(10) || chr(10) || 'این پیام را چون مدیر پلتفرم هستید دریافت می‌کنید؛ حداکثر یک پیام در هر ساعت.'),
  -- card_transfer_waiting (en)
  ('card_transfer_waiting', 'en',
     'Card-to-card requests waiting for review: {count}',
     '<div class="preheader">Requests waiting for review: {count}</div><h1>A card-to-card request is waiting for review</h1><p>Requests waiting for you: {count}</p><p>Check the bank receipt and approve or reject the request. Until then no credit is added to the customer’s account.</p><p class="action"><a href="{action_url}">Review the requests</a></p><p class="note">You receive this because you are a platform admin; at most one message an hour.</p>',
     'A card-to-card request is waiting for review.' || chr(10) || chr(10) || 'Requests waiting for you: {count}' || chr(10) || chr(10) || 'Check the bank receipt and approve or reject the request. Until then no credit is added to the customer’s account.' || chr(10) || chr(10) || 'Review the requests: {action_url}' || chr(10) || chr(10) || 'You receive this because you are a platform admin; at most one message an hour.'),
  -- card_transfer_waiting (tr)
  ('card_transfer_waiting', 'tr',
     'İnceleme bekleyen karttan karta talepler: {count}',
     '<div class="preheader">İnceleme bekleyen talepler: {count}</div><h1>Bir karttan karta talep inceleme bekliyor</h1><p>Sizi bekleyen talep sayısı: {count}</p><p>Banka dekontunu kontrol edip talebi onaylayın veya reddedin. O zamana kadar müşterinin hesabına kredi eklenmez.</p><p class="action"><a href="{action_url}">Talepleri incele</a></p><p class="note">Bunu platform yöneticisi olduğunuz için alıyorsunuz; saatte en fazla bir mesaj.</p>',
     'Bir karttan karta talep inceleme bekliyor.' || chr(10) || chr(10) || 'Sizi bekleyen talep sayısı: {count}' || chr(10) || chr(10) || 'Banka dekontunu kontrol edip talebi onaylayın veya reddedin. O zamana kadar müşterinin hesabına kredi eklenmez.' || chr(10) || chr(10) || 'Talepleri incele: {action_url}' || chr(10) || chr(10) || 'Bunu platform yöneticisi olduğunuz için alıyorsunuz; saatte en fazla bir mesaj.'),
  -- billing_transfer_rejected (fa)
  ('billing_transfer_rejected', 'fa',
     'واریز کارت به کارت شما تأیید نشد — {brand}',
     '<div class="preheader">واریز {amount} برای {workspace} تأیید نشد.</div><h1>واریز شما تأیید نشد</h1><p>فیش واریز کارت به کارت شما برای فضای کاری {workspace} بررسی شد و تأیید نشد. کیف پول شارژ نشده است.</p><table class="details"><tr><th>مبلغ واریزی</th><td>{amount}</td></tr><tr><th>شمارهٔ پیگیری</th><td dir="ltr">{reference}</td></tr></table><div class="warning">{reason}</div><p>اگر مبلغ را پرداخت کرده‌اید، فیش را با اطلاعات درست دوباره ثبت کنید یا با پشتیبانی تماس بگیرید.</p><p class="action"><a href="{billing_url}">مشاهدهٔ صورتحساب</a></p>',
     'فیش واریز کارت به کارت شما برای فضای کاری {workspace} بررسی شد و تأیید نشد. کیف پول شارژ نشده است.' || chr(10) || chr(10) || 'مبلغ واریزی: {amount}' || chr(10) || 'شمارهٔ پیگیری: {reference}' || chr(10) || 'دلیل: {reason}' || chr(10) || chr(10) || 'اگر مبلغ را پرداخت کرده‌اید، فیش را با اطلاعات درست دوباره ثبت کنید یا با پشتیبانی تماس بگیرید.' || chr(10) || chr(10) || 'مشاهدهٔ صورتحساب: {billing_url}'),
  -- billing_transfer_rejected (en)
  ('billing_transfer_rejected', 'en',
     'Your card-to-card transfer was not approved — {brand}',
     '<div class="preheader">The transfer of {amount} for {workspace} was not approved.</div><h1>Your transfer was not approved</h1><p>Your card-to-card transfer for the workspace {workspace} was reviewed and not approved. No credit was added to the account.</p><table class="details"><tr><th>Amount</th><td>{amount}</td></tr><tr><th>Tracking number</th><td dir="ltr">{reference}</td></tr></table><div class="warning">{reason}</div><p>If you did pay, send a new request with the correct details or contact support.</p><p class="action"><a href="{billing_url}">View billing</a></p>',
     'Your card-to-card transfer for the workspace {workspace} was reviewed and not approved. No credit was added to the account.' || chr(10) || chr(10) || 'Amount: {amount}' || chr(10) || 'Tracking number: {reference}' || chr(10) || 'Reason: {reason}' || chr(10) || chr(10) || 'If you did pay, send a new request with the correct details or contact support.' || chr(10) || chr(10) || 'View billing: {billing_url}'),
  -- billing_transfer_rejected (tr)
  ('billing_transfer_rejected', 'tr',
     'Karttan karta transferiniz onaylanmadı — {brand}',
     '<div class="preheader">{workspace} için {amount} tutarındaki transfer onaylanmadı.</div><h1>Transferiniz onaylanmadı</h1><p>{workspace} çalışma alanı için karttan karta transferiniz incelendi ve onaylanmadı. Hesaba kredi eklenmedi.</p><table class="details"><tr><th>Tutar</th><td>{amount}</td></tr><tr><th>Takip numarası</th><td dir="ltr">{reference}</td></tr></table><div class="warning">{reason}</div><p>Ödemeyi yaptıysanız doğru bilgilerle yeni bir talep gönderin veya destek ekibiyle iletişime geçin.</p><p class="action"><a href="{billing_url}">Faturalandırmayı görüntüle</a></p>',
     '{workspace} çalışma alanı için karttan karta transferiniz incelendi ve onaylanmadı. Hesaba kredi eklenmedi.' || chr(10) || chr(10) || 'Tutar: {amount}' || chr(10) || 'Takip numarası: {reference}' || chr(10) || 'Neden: {reason}' || chr(10) || chr(10) || 'Ödemeyi yaptıysanız doğru bilgilerle yeni bir talep gönderin veya destek ekibiyle iletişime geçin.' || chr(10) || chr(10) || 'Faturalandırmayı görüntüle: {billing_url}')
  ) AS n(slug, locale, subject, html_body, text_body)
 CROSS JOIN (VALUES ('iran'), ('international')) AS e(edition)
 WHERE NOT EXISTS (
   SELECT 1 FROM public.email_templates t
    WHERE t.workspace_id IS NULL AND t.edition = e.edition AND t.slug = n.slug AND t.locale = n.locale
 );

RESET lock_timeout;
