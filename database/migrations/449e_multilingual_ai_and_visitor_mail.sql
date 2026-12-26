-- 449e: answers of the AI in every visitor language, and the reply e-mail in
-- them (docs/visitor-widget/P2E.md, owner decision 8).
--
-- What it adds, all off or unread until someone turns it on:
--   * ai_agent_settings.multilingual_answers (off): the workspace's switch.
--     It does nothing without the plan key `ai_multilingual_answers`, which no
--     migration names and no plan has until the Super Admin gives it one.
--   * ai_agent_settings.answer_languages (NULL = every language the Super
--     Admin has Published): the workspace's own list. An empty list is refused:
--     "none" is the switch, so that a list never means two things.
--   * widget_edition_settings.visitor_mail_languages (off): the Super Admin's
--     switch, per edition: the reply e-mail follows the visitor's language.
--   * the e-mail template `visitor_reply_notice` in the seventeen visitor
--     languages 310 has no row for, for both editions, only where no row
--     exists. While the switch is off none of them is read. The words are the
--     `mail` section of shared/visitorPacks (guard:
--     src/test/email/visitorMailRows.test.ts), written by a machine and not
--     read by a native reader yet; the Super Admin can edit each.
--
-- No table is added (nothing for the purge lists of 331; the resets keep both
-- tables as before), no row is changed, no grant is touched. The languages are
-- checked by the API against shared/visitorLanguages.ts: a list in SQL would
-- be a second one. Safe to run again. The backend answers without it (the
-- columns read as off; a save says ai_languages_migration_required), so it
-- goes before the merge.
--
-- Rollout: applied by hand on WebYar BEFORE the merge (CLAUDE.md,
-- Migrations), after a dry run inside BEGIN … ROLLBACK; by its migrator on
-- RESPOK, on push. No transaction of its own, touches no financial table or
-- archive schema. No twin under supabase/migrations (that pairing ended at
-- 249). Way back: the older code reads none of it; nothing has to be dropped.

SET lock_timeout = '5s';

ALTER TABLE public.ai_agent_settings
  ADD COLUMN IF NOT EXISTS multilingual_answers boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS answer_languages text[];

ALTER TABLE public.widget_edition_settings
  ADD COLUMN IF NOT EXISTS visitor_mail_languages boolean NOT NULL DEFAULT false;

DO $m449e$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conrelid = 'public.ai_agent_settings'::regclass AND conname = 'ai_agent_settings_answer_languages_check'
  ) THEN
    ALTER TABLE public.ai_agent_settings
      ADD CONSTRAINT ai_agent_settings_answer_languages_check CHECK (
        answer_languages IS NULL
        OR (cardinality(answer_languages) BETWEEN 1 AND 60 AND array_position(answer_languages, NULL) IS NULL)
      );
  END IF;
END
$m449e$;

COMMENT ON COLUMN public.ai_agent_settings.multilingual_answers IS
  'The AI also answers in the visitor languages the Super Admin has Published. Needs the plan key ai_multilingual_answers.';
COMMENT ON COLUMN public.ai_agent_settings.answer_languages IS
  'Which of the Published languages (registry ids of shared/visitorLanguages.ts); NULL = all of them.';
COMMENT ON COLUMN public.widget_edition_settings.visitor_mail_languages IS
  'The visitor''s reply e-mail follows the visitor''s language where it is Published and has a template; off = the region''s languages.';

INSERT INTO public.email_templates (workspace_id, edition, slug, locale, subject, html_body, text_body, is_active)
SELECT NULL, e.edition, n.slug, n.locale, n.subject, n.html_body, n.text_body, true
  FROM (VALUES
  -- Arabic
  ('visitor_reply_notice', 'ar',
     'وصل رد على رسالتك في ⁨{site}⁩',
     '<div class="preheader">ردّ فريق <bdi>{workspace}</bdi> على الرسالة التي أرسلتها في <bdi>{site}</bdi>.</div><h1>وصل رد على رسالتك</h1><p>ردّ فريق <bdi>{workspace}</bdi> على الرسالة التي أرسلتها في <bdi>{site}</bdi>.</p><p class="action"><a href="{action_url}">قراءة الرد في الموقع</a></p><p class="note">لقراءة الرد، افتح الموقع على الجهاز نفسه والمتصفح نفسه اللذين كتبت منهما. ستجد الرد في نافذة المحادثة في الموقع.</p>',
     'ردّ فريق ⁨{workspace}⁩ على الرسالة التي أرسلتها في ⁨{site}⁩.' || chr(10) || chr(10) || 'قراءة الرد في الموقع: {action_url}' || chr(10) || chr(10) || 'لقراءة الرد، افتح الموقع على الجهاز نفسه والمتصفح نفسه اللذين كتبت منهما. ستجد الرد في نافذة المحادثة في الموقع.'),
  -- German
  ('visitor_reply_notice', 'de',
     'Antwort auf Ihre Nachricht auf {site}',
     '<div class="preheader">{workspace} hat auf die Nachricht geantwortet, die Sie auf {site} gesendet haben.</div><h1>Ihre Nachricht wurde beantwortet</h1><p>{workspace} hat auf die Nachricht geantwortet, die Sie auf {site} gesendet haben.</p><p class="action"><a href="{action_url}">Antwort auf der Website lesen</a></p><p class="note">Öffnen Sie die Website zum Lesen auf demselben Gerät und im selben Browser, mit dem Sie geschrieben haben. Die Antwort steht im Chatfenster der Website.</p>',
     '{workspace} hat auf die Nachricht geantwortet, die Sie auf {site} gesendet haben.' || chr(10) || chr(10) || 'Antwort auf der Website lesen: {action_url}' || chr(10) || chr(10) || 'Öffnen Sie die Website zum Lesen auf demselben Gerät und im selben Browser, mit dem Sie geschrieben haben. Die Antwort steht im Chatfenster der Website.'),
  -- French
  ('visitor_reply_notice', 'fr',
     'Votre message sur {site} a reçu une réponse',
     '<div class="preheader">{workspace} a répondu au message que vous avez envoyé sur {site}.</div><h1>Votre message a reçu une réponse</h1><p>{workspace} a répondu au message que vous avez envoyé sur {site}.</p><p class="action"><a href="{action_url}">Lire la réponse sur le site</a></p><p class="note">Pour lire la réponse, ouvrez le site sur l’appareil et le navigateur avec lesquels vous avez écrit. La réponse se trouve dans la fenêtre de chat du site.</p>',
     '{workspace} a répondu au message que vous avez envoyé sur {site}.' || chr(10) || chr(10) || 'Lire la réponse sur le site: {action_url}' || chr(10) || chr(10) || 'Pour lire la réponse, ouvrez le site sur l’appareil et le navigateur avec lesquels vous avez écrit. La réponse se trouve dans la fenêtre de chat du site.'),
  -- Spanish
  ('visitor_reply_notice', 'es',
     'Su mensaje en {site} tiene respuesta',
     '<div class="preheader">{workspace} ha respondido al mensaje que envió en {site}.</div><h1>Su mensaje tiene respuesta</h1><p>{workspace} ha respondido al mensaje que envió en {site}.</p><p class="action"><a href="{action_url}">Leer la respuesta en el sitio</a></p><p class="note">Para leer la respuesta, abra el sitio en el mismo dispositivo y navegador desde los que escribió. La respuesta está en la ventana de chat del sitio.</p>',
     '{workspace} ha respondido al mensaje que envió en {site}.' || chr(10) || chr(10) || 'Leer la respuesta en el sitio: {action_url}' || chr(10) || chr(10) || 'Para leer la respuesta, abra el sitio en el mismo dispositivo y navegador desde los que escribió. La respuesta está en la ventana de chat del sitio.'),
  -- Italian
  ('visitor_reply_notice', 'it',
     'Il suo messaggio su {site} ha una risposta',
     '<div class="preheader">{workspace} ha risposto al messaggio che ha inviato su {site}.</div><h1>Il suo messaggio ha una risposta</h1><p>{workspace} ha risposto al messaggio che ha inviato su {site}.</p><p class="action"><a href="{action_url}">Leggere la risposta sul sito</a></p><p class="note">Per leggere la risposta, apra il sito con lo stesso dispositivo e lo stesso browser con cui ha scritto. La risposta si trova nella finestra della chat del sito.</p>',
     '{workspace} ha risposto al messaggio che ha inviato su {site}.' || chr(10) || chr(10) || 'Leggere la risposta sul sito: {action_url}' || chr(10) || chr(10) || 'Per leggere la risposta, apra il sito con lo stesso dispositivo e lo stesso browser con cui ha scritto. La risposta si trova nella finestra della chat del sito.'),
  -- Portuguese (Brazil)
  ('visitor_reply_notice', 'pt-BR',
     'Sua mensagem em {site} foi respondida',
     '<div class="preheader">{workspace} respondeu à mensagem que você enviou em {site}.</div><h1>Sua mensagem foi respondida</h1><p>{workspace} respondeu à mensagem que você enviou em {site}.</p><p class="action"><a href="{action_url}">Ler a resposta no site</a></p><p class="note">Para ler a resposta, abra o site no mesmo dispositivo e navegador em que você escreveu. A resposta está na janela de chat do site.</p>',
     '{workspace} respondeu à mensagem que você enviou em {site}.' || chr(10) || chr(10) || 'Ler a resposta no site: {action_url}' || chr(10) || chr(10) || 'Para ler a resposta, abra o site no mesmo dispositivo e navegador em que você escreveu. A resposta está na janela de chat do site.'),
  -- Dutch
  ('visitor_reply_notice', 'nl',
     'Uw bericht op {site} is beantwoord',
     '<div class="preheader">{workspace} heeft gereageerd op het bericht dat u op {site} hebt gestuurd.</div><h1>Uw bericht is beantwoord</h1><p>{workspace} heeft gereageerd op het bericht dat u op {site} hebt gestuurd.</p><p class="action"><a href="{action_url}">Het antwoord op de site lezen</a></p><p class="note">Open de site op hetzelfde apparaat en in dezelfde browser waarmee u hebt geschreven. Het antwoord staat in het chatvenster van de site.</p>',
     '{workspace} heeft gereageerd op het bericht dat u op {site} hebt gestuurd.' || chr(10) || chr(10) || 'Het antwoord op de site lezen: {action_url}' || chr(10) || chr(10) || 'Open de site op hetzelfde apparaat en in dezelfde browser waarmee u hebt geschreven. Het antwoord staat in het chatvenster van de site.'),
  -- Russian
  ('visitor_reply_notice', 'ru',
     'На ваше сообщение на {site} ответили',
     '<div class="preheader">{workspace}: есть ответ на сообщение, которое вы отправили на {site}.</div><h1>На ваше сообщение ответили</h1><p>{workspace}: есть ответ на сообщение, которое вы отправили на {site}.</p><p class="action"><a href="{action_url}">Прочитать ответ на сайте</a></p><p class="note">Чтобы прочитать ответ, откройте сайт на том же устройстве и в том же браузере, с которых вы писали. Ответ находится в окне чата на сайте.</p>',
     '{workspace}: есть ответ на сообщение, которое вы отправили на {site}.' || chr(10) || chr(10) || 'Прочитать ответ на сайте: {action_url}' || chr(10) || chr(10) || 'Чтобы прочитать ответ, откройте сайт на том же устройстве и в том же браузере, с которых вы писали. Ответ находится в окне чата на сайте.'),
  -- Ukrainian
  ('visitor_reply_notice', 'uk',
     'На ваше повідомлення на {site} відповіли',
     '<div class="preheader">{workspace}: є відповідь на повідомлення, яке ви надіслали на {site}.</div><h1>На ваше повідомлення відповіли</h1><p>{workspace}: є відповідь на повідомлення, яке ви надіслали на {site}.</p><p class="action"><a href="{action_url}">Прочитати відповідь на сайті</a></p><p class="note">Щоб прочитати відповідь, відкрийте сайт на тому самому пристрої та в тому самому браузері, з яких ви писали. Відповідь міститься у вікні чату на сайті.</p>',
     '{workspace}: є відповідь на повідомлення, яке ви надіслали на {site}.' || chr(10) || chr(10) || 'Прочитати відповідь на сайті: {action_url}' || chr(10) || chr(10) || 'Щоб прочитати відповідь, відкрийте сайт на тому самому пристрої та в тому самому браузері, з яких ви писали. Відповідь міститься у вікні чату на сайті.'),
  -- Polish
  ('visitor_reply_notice', 'pl',
     'Jest odpowiedź na Twoją wiadomość na {site}',
     '<div class="preheader">{workspace}: jest odpowiedź na wiadomość wysłaną na {site}.</div><h1>Jest odpowiedź na Twoją wiadomość</h1><p>{workspace}: jest odpowiedź na wiadomość wysłaną na {site}.</p><p class="action"><a href="{action_url}">Przeczytaj odpowiedź na stronie</a></p><p class="note">Aby przeczytać odpowiedź, otwórz stronę na tym samym urządzeniu i w tej samej przeglądarce, z których wysłano wiadomość. Odpowiedź jest w oknie czatu na stronie.</p>',
     '{workspace}: jest odpowiedź na wiadomość wysłaną na {site}.' || chr(10) || chr(10) || 'Przeczytaj odpowiedź na stronie: {action_url}' || chr(10) || chr(10) || 'Aby przeczytać odpowiedź, otwórz stronę na tym samym urządzeniu i w tej samej przeglądarce, z których wysłano wiadomość. Odpowiedź jest w oknie czatu na stronie.'),
  -- Hindi
  ('visitor_reply_notice', 'hi',
     '{site} पर आपके संदेश का जवाब आया है',
     '<div class="preheader">{workspace} ने {site} पर भेजे गए आपके संदेश का जवाब दिया है।</div><h1>आपके संदेश का जवाब आया है</h1><p>{workspace} ने {site} पर भेजे गए आपके संदेश का जवाब दिया है।</p><p class="action"><a href="{action_url}">साइट पर जवाब पढ़ें</a></p><p class="note">जवाब पढ़ने के लिए साइट को उसी डिवाइस और ब्राउज़र में खोलें जिससे आपने लिखा था। जवाब साइट की चैट विंडो में है।</p>',
     '{workspace} ने {site} पर भेजे गए आपके संदेश का जवाब दिया है।' || chr(10) || chr(10) || 'साइट पर जवाब पढ़ें: {action_url}' || chr(10) || chr(10) || 'जवाब पढ़ने के लिए साइट को उसी डिवाइस और ब्राउज़र में खोलें जिससे आपने लिखा था। जवाब साइट की चैट विंडो में है।'),
  -- Chinese (Simplified)
  ('visitor_reply_notice', 'zh-Hans',
     '您在 {site} 的留言已有回复',
     '<div class="preheader">{workspace} 已回复您在 {site} 发送的消息。</div><h1>您的留言已有回复</h1><p>{workspace} 已回复您在 {site} 发送的消息。</p><p class="action"><a href="{action_url}">在网站上查看回复</a></p><p class="note">要查看回复，请使用您当时留言的设备和浏览器打开网站。回复在网站的聊天窗口中。</p>',
     '{workspace} 已回复您在 {site} 发送的消息。' || chr(10) || chr(10) || '在网站上查看回复: {action_url}' || chr(10) || chr(10) || '要查看回复，请使用您当时留言的设备和浏览器打开网站。回复在网站的聊天窗口中。'),
  -- Japanese
  ('visitor_reply_notice', 'ja',
     '{site} で送信されたメッセージに返信がありました',
     '<div class="preheader">{site} で送信されたメッセージに、{workspace} が返信しました。</div><h1>メッセージに返信がありました</h1><p>{site} で送信されたメッセージに、{workspace} が返信しました。</p><p class="action"><a href="{action_url}">サイトで返信を読む</a></p><p class="note">返信を読むには、メッセージを送信したときと同じ端末とブラウザでサイトを開いてください。返信はサイトのチャット画面にあります。</p>',
     '{site} で送信されたメッセージに、{workspace} が返信しました。' || chr(10) || chr(10) || 'サイトで返信を読む: {action_url}' || chr(10) || chr(10) || '返信を読むには、メッセージを送信したときと同じ端末とブラウザでサイトを開いてください。返信はサイトのチャット画面にあります。'),
  -- Korean
  ('visitor_reply_notice', 'ko',
     '{site}에 남기신 메시지에 답변이 있습니다',
     '<div class="preheader">{site}에서 보내신 메시지에 {workspace} 팀이 답변했습니다.</div><h1>메시지에 답변이 있습니다</h1><p>{site}에서 보내신 메시지에 {workspace} 팀이 답변했습니다.</p><p class="action"><a href="{action_url}">사이트에서 답변 읽기</a></p><p class="note">답변을 읽으려면 메시지를 보낼 때 사용한 기기와 브라우저에서 사이트를 열어 주세요. 답변은 사이트의 채팅 창에 있습니다.</p>',
     '{site}에서 보내신 메시지에 {workspace} 팀이 답변했습니다.' || chr(10) || chr(10) || '사이트에서 답변 읽기: {action_url}' || chr(10) || chr(10) || '답변을 읽으려면 메시지를 보낼 때 사용한 기기와 브라우저에서 사이트를 열어 주세요. 답변은 사이트의 채팅 창에 있습니다.'),
  -- Hebrew
  ('visitor_reply_notice', 'he',
     'התקבלה תשובה להודעה שלכם באתר ⁨{site}⁩',
     '<div class="preheader">התקבלה תשובה מצוות <bdi>{workspace}</bdi> להודעה ששלחתם באתר <bdi>{site}</bdi>.</div><h1>התקבלה תשובה להודעה שלכם</h1><p>התקבלה תשובה מצוות <bdi>{workspace}</bdi> להודעה ששלחתם באתר <bdi>{site}</bdi>.</p><p class="action"><a href="{action_url}">לקריאת התשובה באתר</a></p><p class="note">כדי לקרוא את התשובה, פתחו את האתר באותו מכשיר ובאותו דפדפן שמהם כתבתם. התשובה נמצאת בחלון הצ׳אט של האתר.</p>',
     'התקבלה תשובה מצוות ⁨{workspace}⁩ להודעה ששלחתם באתר ⁨{site}⁩.' || chr(10) || chr(10) || 'לקריאת התשובה באתר: {action_url}' || chr(10) || chr(10) || 'כדי לקרוא את התשובה, פתחו את האתר באותו מכשיר ובאותו דפדפן שמהם כתבתם. התשובה נמצאת בחלון הצ׳אט של האתר.'),
  -- Indonesian
  ('visitor_reply_notice', 'id',
     'Pesan Anda di {site} sudah dibalas',
     '<div class="preheader">{workspace} membalas pesan yang Anda kirim di {site}.</div><h1>Pesan Anda sudah dibalas</h1><p>{workspace} membalas pesan yang Anda kirim di {site}.</p><p class="action"><a href="{action_url}">Baca balasannya di situs</a></p><p class="note">Untuk membaca balasannya, buka situs dengan perangkat dan browser yang Anda pakai saat menulis. Balasannya ada di jendela obrolan situs.</p>',
     '{workspace} membalas pesan yang Anda kirim di {site}.' || chr(10) || chr(10) || 'Baca balasannya di situs: {action_url}' || chr(10) || chr(10) || 'Untuk membaca balasannya, buka situs dengan perangkat dan browser yang Anda pakai saat menulis. Balasannya ada di jendela obrolan situs.'),
  -- Urdu
  ('visitor_reply_notice', 'ur',
     '⁨{site}⁩ پر آپ کے پیغام کا جواب آ گیا ہے',
     '<div class="preheader"><bdi>{workspace}</bdi> نے آپ کے اس پیغام کا جواب دیا ہے جو آپ نے <bdi>{site}</bdi> پر بھیجا تھا۔</div><h1>آپ کے پیغام کا جواب آ گیا ہے</h1><p><bdi>{workspace}</bdi> نے آپ کے اس پیغام کا جواب دیا ہے جو آپ نے <bdi>{site}</bdi> پر بھیجا تھا۔</p><p class="action"><a href="{action_url}">سائٹ پر جواب پڑھیں</a></p><p class="note">جواب پڑھنے کے لیے سائٹ اسی ڈیوائس اور اسی براؤزر میں کھولیں جس سے آپ نے لکھا تھا۔ جواب سائٹ کی چیٹ ونڈو میں ہے۔</p>',
     '⁨{workspace}⁩ نے آپ کے اس پیغام کا جواب دیا ہے جو آپ نے ⁨{site}⁩ پر بھیجا تھا۔' || chr(10) || chr(10) || 'سائٹ پر جواب پڑھیں: {action_url}' || chr(10) || chr(10) || 'جواب پڑھنے کے لیے سائٹ اسی ڈیوائس اور اسی براؤزر میں کھولیں جس سے آپ نے لکھا تھا۔ جواب سائٹ کی چیٹ ونڈو میں ہے۔')
  ) AS n(slug, locale, subject, html_body, text_body)
 CROSS JOIN (VALUES ('iran'), ('international')) AS e(edition)
 WHERE NOT EXISTS (
   SELECT 1 FROM public.email_templates t
    WHERE t.workspace_id IS NULL AND t.edition = e.edition AND t.slug = n.slug AND t.locale = n.locale
 );

RESET lock_timeout;
