/**
 * What went wrong with a plugin, and what to do about it: one entry per key of
 * shared/plugins/errorCodes.ts, plus `generic` for a code nobody has words
 * for. `{{provider}}` is the plugin's own name. Mounted in `plugins.errors`.
 */
import type { PluginErrorKey } from '../../../../shared/plugins/errorCodes';

export const pluginsErrorsEn = {
  generic: {
    title: 'That did not work',
    body: 'Try again in a moment. If it keeps happening, contact support.',
  },
  network: {
    title: 'Our service did not answer',
    body: 'Check your internet connection and try again.',
  },
  session_ended: {
    title: 'Your session has ended',
    body: 'Sign in again, then repeat this.',
  },
  not_allowed: {
    title: 'Only an owner or admin can do this',
    body: 'Ask the owner or an admin of this workspace to do it.',
  },
  rate_limited: {
    title: 'Too many requests in a short time',
    body: 'Wait a few minutes, then try again.',
  },
  service_not_ready: {
    title: 'This is not ready on our side',
    body: 'There is nothing you need to change. Contact support and we will look into it.',
  },

  unknown_plugin: {
    title: 'This plugin was not found',
    body: 'Go back to Plugins and choose it from the list.',
  },
  coming_soon: {
    title: '{{provider}} is coming soon',
    body: 'It cannot be connected yet. Once it is ready, you can install it from this page.',
  },
  disabled_by_platform: {
    title: '{{provider}} is not available right now',
    body: 'It cannot be connected at the moment. If you need it, contact support.',
  },
  maintenance_mode: {
    title: '{{provider}} is under maintenance',
    body: 'We are working on it. Try again a little later.',
  },
  not_installable: {
    title: '{{provider}} cannot be installed right now',
    body: 'Nothing new can be connected at the moment. If you need it, contact support.',
  },
  not_configured: {
    title: '{{provider}} is not ready to be connected yet',
    body: 'This has to be finished on our side, not yours. If you need it, contact support.',
  },
  not_available_in_edition: {
    title: '{{provider}} is not offered here',
    body: 'You can connect one of the other plugins in the list instead.',
  },
  plan_locked: {
    title: '{{provider}} is not in your plan',
    body: 'Choose a plan that includes it, or contact support.',
  },
  plan_unreadable: {
    title: 'We could not read your plan just now',
    body: 'Open this page again in a moment. Your plan and settings have not changed.',
  },
  plugin_paused: {
    title: '{{provider}} is switched off',
    body: 'It does not work while it is off. Switch it on first.',
  },
  not_connected: {
    title: '{{provider}} is not connected',
    body: 'Connect it on the plugin’s page, then try again.',
  },

  invalid_token: {
    title: 'The token was not accepted',
    body: 'Usually part of it is missing. Go back to where you created it and copy all of it again.',
  },
  invalid_credentials: {
    title: 'One of the values does not look right',
    body: 'Copy each value again and check that it is in the right field.',
  },
  credential_rejected: {
    title: 'Access to {{provider}} is no longer valid',
    body: 'Its token or key has expired, or was changed or revoked. In the Connection section, enter a new token or sign in again.',
  },
  duplicate_account: {
    title: 'This account is connected in another workspace',
    body: 'Disconnect it there first, or connect a different account here.',
  },
  different_account: {
    title: 'This is not the account that is connected',
    body: 'To connect another account, disconnect the current one first. Your earlier chats stay.',
  },
  provider_unreachable: {
    title: '{{provider}} did not answer',
    body: 'This usually passes. Try again in a few minutes.',
  },
  provider_refused: {
    title: '{{provider}} refused this request',
    body: 'If this happens with only one customer, they may have blocked you. Otherwise check at {{provider}} that your account is not restricted.',
  },
  payment_required: {
    title: 'Your {{provider}} account has a payment problem',
    body: 'That is why Meta did not send your message. In WhatsApp Manager, check that a payment method is active, that no bill is unpaid and that your tax details are complete. After that, it can take up to 24 hours before messages go out. Then send the message again.',
  },
  account_restricted: {
    title: 'Meta has restricted your {{provider}} account',
    body: 'No message goes out until the restriction is lifted. The reason, and the button to ask for a review, are in Business Support Home, under “All tools” in Meta Business Suite.',
  },
  name_not_approved: {
    title: 'Meta has not approved this number’s display name',
    body: 'No message goes out from this number until it does. Check the name in WhatsApp Manager, under “Phone numbers”, and correct it if Meta did not accept it.',
  },
  country_not_reached: {
    title: 'Meta does not let you write to this customer’s country',
    body: 'Waiting does not lift this limit. Answer this customer another way, such as by phone or email.',
  },
  test_number_only: {
    title: 'Meta’s test number cannot write to this customer',
    body: 'A test number only writes to the numbers on its own list at Meta. Register your real business number there, and connect it in place of the test number.',
  },
  webhook_failed: {
    title: 'We could not start receiving messages from {{provider}}',
    body: 'Try again in a moment. If the account was already connected, press “Repair” in the Connection section.',
  },
  webhook_delete_failed: {
    title: 'Disconnected here, but {{provider}} did not confirm it',
    body: 'You do not need to do anything. No more messages arrive here.',
  },
  webhook_not_confirmed: {
    title: 'Meta does not have the callback address yet',
    body: 'Until it does, no messages arrive. Copy the address and the verify token from the Connection section into your app at Meta.',
  },
  invalid_signature: {
    title: 'The App secret does not match your app at Meta',
    body: 'That is why messages are refused. Copy the App secret from your app’s Basic settings, then press “Enter new details” in the Connection section. You will need to enter the token again there.',
  },
  operation_in_flight: {
    title: 'The previous attempt is still running',
    body: 'Wait a minute, then try again.',
  },
  operation_abandoned: {
    title: 'This was not finished',
    body: 'Try again. If it keeps happening, contact support.',
  },
  worker_pending: {
    title: 'This is taking longer than usual',
    body: 'It goes on by itself. Look here again in a minute or two.',
  },
  channels_worker_offline: {
    title: 'Our connection service is not answering',
    body: 'The problem is on our side. Try again in a few minutes, and contact support if it keeps happening.',
  },
  delivery_failed: {
    title: 'This message did not reach the customer',
    body: 'Their last message may be more than 24 hours old, or they no longer accept messages from you. Answer when they write again.',
  },
  file_not_accepted: {
    title: '{{provider}} did not accept this file',
    body: 'Send it as a JPG or PNG image of up to 5 MB, or as a PDF of up to 25 MB.',
  },

  permission_missing: {
    title: 'The token is missing a permission',
    body: 'Create a new token with the permissions named in the guide, then enter it on this plugin’s page together with the other values.',
  },
  account_not_subscribed: {
    title: 'Meta is not sending this account’s messages yet',
    body: 'Press “Repair” in the Connection section. If that does not help, check that the token has access to this account.',
  },
  number_not_registered: {
    title: 'This number is not registered yet',
    body: 'Enter a six-digit PIN and connect again, and we register it for you. If the number already has a PIN, enter that one.',
  },
  number_not_verified: {
    title: 'This number is not verified at Meta',
    body: 'Verify it in Meta’s dashboard with the code that comes by SMS or call, then connect again here.',
  },
  registration_pin_invalid: {
    title: 'This PIN was not accepted',
    body: 'The number already has a PIN. Enter that one, or change it in WhatsApp Manager and try again.',
  },
  registration_rate_limited: {
    title: 'Meta has paused registering this number',
    body: 'There were too many attempts. Wait up to 72 hours, then connect again with the right PIN.',
  },
  registration_failed: {
    title: 'The number could not be registered at Meta',
    body: 'Check in Meta’s dashboard that it is verified, and that it is not active in the WhatsApp app. Then try again.',
  },
  instagram_login_token: {
    title: 'This token was created another way',
    body: 'In your app at Meta, open the tab “API setup with Unified login”, create a new token there and enter that one.',
  },
  x_dm_permission_missing: {
    title: 'Your X app does not have the access it needs',
    body: 'In the app’s settings, select “Read and write and Direct message” and save. Also make sure the app is in the “Pay-per-use” package and the “Production” environment in X’s console. Then sign in with X again.',
  },
  x_credits_exhausted: {
    title: 'Your X credits have run out',
    body: 'Buy credits in X’s console, under “Billing”, or raise the spending limit. Messages then come in again within about ten minutes.',
  },
  x_poll_failed: {
    title: 'New messages on X could not be read',
    body: 'This usually passes, and we keep trying. If it does not, press “Check connection” in the Connection section.',
  },
  x_message_refused: {
    title: 'X did not accept this message',
    body: 'X’s safety check refused its text, often because of a link. Change the text or take the link out, and send it again.',
  },
  x_recipient_refused: {
    title: 'This person does not accept messages from you',
    body: 'They may have closed their direct messages or blocked your account. Answer them when they write again.',
  },

  x_app_rejected: {
    title: 'X did not accept your app’s details',
    body: 'Copy the Client ID and Client Secret again, and check that the callback address in your X app is exactly the one on this page.',
  },
  x_access_denied: {
    title: 'Access was not approved on X',
    body: 'To connect, approve the access on X’s page. Start again whenever you are ready.',
  },
  x_sign_in_expired: {
    title: 'The time to sign in with X ran out',
    body: 'It has to be finished within 15 minutes and in the same browser. Start again from this page.',
  },
  x_access_withdrawn: {
    title: 'Access to the X account was withdrawn',
    body: 'Sign in with X again in the Connection section. Your chats and settings are still here.',
  },
  x_keys_retiring: {
    title: 'This account is connected with X’s older keys',
    body: 'X switches them off on March 31, 2027. Before then, sign in with X in the Connection section.',
  },

  mail_auth_failed: {
    title: 'The sign-in to {{provider}} was not accepted',
    body: 'Sign in again and go through all the steps to the end.',
  },
  mail_access_denied: {
    title: 'Access to {{provider}} was not approved',
    body: 'A mailbox is only connected with your approval. Start again whenever you are ready, and approve the access.',
  },
  mail_admin_blocked: {
    title: 'Your organization does not allow this connection',
    body: 'A company or school manages this account. Ask its administrator to allow our app, or connect another mailbox.',
  },
  mail_link_expired: {
    title: 'The time to sign in ran out',
    body: 'It has to be finished within 15 minutes and in the same browser. Start again from this page.',
  },
  mail_permission_missing: {
    title: 'One of the permissions was not given',
    body: 'Reading and sending email both need your permission. Sign in again and tick both boxes.',
  },
  mail_token_revoked: {
    title: 'Access to {{provider}} was withdrawn',
    body: 'This usually happens after a password change, or when the access was removed. Sign in again to open the mailbox here.',
  },
  mail_account_in_use: {
    title: 'This mailbox is connected in another workspace',
    body: 'Disconnect it there first, or connect a different mailbox here.',
  },
  mail_provider_error: {
    title: '{{provider}} did not answer properly',
    body: 'This usually passes. Try again in a few minutes.',
  },
  mail_watch_failed: {
    title: 'Notifications about new email are not arriving',
    body: 'Your emails are still there, and you see them when you open the Email Inbox. We keep trying. If it does not pass, press “Reconnect”.',
  },
  mail_poll_failed: {
    title: 'New email from {{provider}} arrives late',
    body: 'We have not been able to check this mailbox for a while. We keep trying. If it does not pass in a few hours, press “Reconnect”.',
  },
  mail_send_failed: {
    title: 'The email was not sent',
    body: 'Check the recipient’s address and the size of the attachments, then send it again.',
  },
  mail_outcome_unknown: {
    title: 'We cannot tell whether this email was sent',
    body: 'Before you send it again, look in the Sent folder at {{provider}}. If it is not there, send it again.',
  },
  mail_attachment_unreadable: {
    title: 'One of the attachments could not be read',
    body: 'That is why the email was not sent. Attach the file again and send it.',
  },

  store_offline: {
    title: 'Your site did not answer',
    body: 'Check that it opens and that its address starts with https. If it does, a firewall or a security plugin may be blocking us. If your site has moved to another address, connect it again from its admin.',
  },
  store_authentication_error: {
    title: 'Your site’s connection key was not accepted',
    body: 'This usually happens after our plugin was reinstalled or a backup was restored, or when your server’s clock is more than 5 minutes off. Check the clock first, then connect our plugin again from your site’s admin.',
  },
  store_plugin_outdated: {
    title: 'Our plugin on your site is out of date',
    body: 'Download the latest version from this page and put it on your site as described under “Updating” in the guide. The connection stays.',
  },
  store_plugin_inactive: {
    title: 'Our plugin is not active on your site',
    body: 'Activate it in your site’s admin, then press “Check connection” here.',
  },
  store_protocol_mismatch: {
    title: 'The plugin version on your site is not compatible',
    body: 'Download the latest version from this page and put it on your site as described under “Updating” in the guide. The connection stays.',
  },
  store_stale_origin: {
    title: 'Your site’s address has changed',
    body: 'We stopped reading it, so that nobody sees another site’s data. Connect our plugin again from this site’s admin.',
  },
  store_invalid_response: {
    title: 'Your site’s answer could not be read',
    body: 'Another plugin, a cache or a firewall may be changing it. Check those, or contact support. If your site has moved to another address, connect it again from its admin.',
  },
  store_timeout: {
    title: 'Your site took too long to answer',
    body: 'Try again in a few minutes. If it happens often, ask your hosting company to check the site’s speed.',
  },
  store_schema_unsupported: {
    title: 'Some sections of your WHMCS cannot be read',
    body: 'The AI assistant answers from the sections it can read. Update WHMCS and our addon, then press “Check connection” on our addon’s page in WHMCS. Do not deactivate the addon: that deletes the connection and its settings.',
  },
  store_switched_off: {
    title: 'The connection is switched off or disconnected on your site',
    body: 'Switch our plugin on in your site’s admin, then press “Check connection” here. If it is on already, connect it again.',
  },
  store_catalog_syncing: {
    title: 'We are still reading your products',
    body: 'Give it a little time. Until it is done, the AI assistant cannot answer questions about your products or orders.',
  },
  store_check_rate_limited: {
    title: 'The connection was checked just now',
    body: 'Wait a minute, then check it again.',
  },
  store_sync_running: {
    title: 'The product sync is already running',
    body: 'There is no need to start it again. Wait until it has finished.',
  },
  store_catalog_too_large: {
    title: 'The store has too many products',
    body: 'We can keep up to 200,000 products of one store. Contact support if you need more.',
  },
} satisfies Record<PluginErrorKey | 'generic', { title: string; body: string }>;
