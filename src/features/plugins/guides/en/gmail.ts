import type { PluginGuide } from '../types';

const guide: PluginGuide = {
  benefits: [
    {
      title: 'Customer emails next to the rest of your work',
      body: 'Read your business’s Gmail in the Email Inbox of this panel and answer from there.',
    },
    {
      title: 'Replies from your own address',
      body: 'Replies go out from the same Gmail address, under your workspace’s name, and stay in Gmail’s Sent folder too.',
    },
    {
      title: 'Your emails stay in Gmail',
      body: 'The mailbox is read live from Gmail. No copy of your emails is kept on our servers.',
    },
    {
      title: 'Know when a new email arrives',
      body: 'The {{brand}} mobile app tells you about new email. The notification shows neither the sender nor the text, so nobody can read them on your lock screen.',
    },
  ],
  requirements: [
    'The Gmail or Google Workspace account your customers write to. You need to be able to sign in to it in this browser.',
    'If a company or school manages the account, its Google Workspace admin may first have to allow our app. How to do that is in the guide, under **If something goes wrong**.',
    'The owner or admin role in this workspace.',
  ],
  steps: [
    {
      title: 'Sign in with Google',
      body: [
        'If you have not installed the plugin yet, press **Install** at the top of this page first.',
        'The **Connect with Google** button opens Google’s own sign-in page. You type your password there; we never see it.',
      ],
      slot: 'connect',
    },
    {
      title: 'Choose the right account',
      body: [
        'Google lists the accounts you use in this browser. Choose the one your customers write to.',
        'If it is not on the list, press **Use another account** and sign in with it.',
      ],
    },
    {
      title: 'Allow both permissions',
      body: [
        'Google shows two permissions: **Read, compose, and send emails from your Gmail account** and **Send email on your behalf**.',
        'Tick both and press **Continue**.',
        'Your browser comes back to this page by itself, and the status turns to **Active**. Finish the sign-in within 15 minutes and in this same browser.',
      ],
    },
    {
      title: 'Answer your first email',
      body: [
        'Open **Email Inbox** from the menu. The emails you already have are there from the start.',
        'Send a test email to this mailbox from another address, open it in the panel and reply.',
      ],
    },
  ],
  check: [
    'At the top of this page you see **Active** and your email address.',
    '**Email Inbox** shows the same emails as Gmail’s inbox.',
    'The test email appeared in the panel within a minute, and your reply reached the sender.',
  ],
  turnOff: [
    'This mailbox closes in the panel: no email is read or sent, and you get no notifications about new email.',
    'Emails keep arriving in your Gmail as always. Nothing is lost.',
    'The permission is kept, so switching it on again works without signing in.',
  ],
  remove: [
    'Our access to your Gmail is deleted and the mailbox leaves the panel.',
    'Your emails stay in Gmail. Nothing there is deleted or moved.',
    'If you need it again later, you sign in with Google once more.',
  ],
  limits: [
    'A workspace holds one Gmail mailbox, and a mailbox works in one workspace only.',
    'Only the owner and the admins of this workspace see the Email Inbox.',
    'Replies can carry files, up to 20 MB for all the attachments of an email together.',
    'In the web panel you cannot yet add files, Cc or Bcc to a new email, reply to all, or forward an email. All of this works in the {{brand}} mobile app and in Gmail itself.',
    'The web panel shows Gmail’s inbox only. Spam, the archive and other folders are in the {{brand}} mobile app and in Gmail itself.',
    'The AI assistant does not read or answer emails.',
  ],
  privacy: [
    'With your permission, {{brand}} reads this mailbox, marks emails as read or starred, and sends emails from your address. Nothing more: we never delete or move an email.',
    'The text of your emails, the senders and the attachments are not stored on our servers.',
    'Your browser keeps a copy of what you open for up to 7 days, on that device only. It is removed when you sign out or disconnect.',
    'What we keep is the address of the mailbox and its access key. The key is encrypted and never shown to anyone.',
  ],
  problems: [
    {
      title: 'Google says your organization’s admin has blocked access',
      body: 'An organization manages this account, and the error is `admin_policy_enforced`. Its Google Workspace admin opens the [Admin console](https://admin.google.com), goes to **Security → Access and data control → API controls**, opens the list of apps under **App access control**, adds our app by the name Google showed you and sets it to **Trusted**. It can take up to 24 hours to take effect. Then connect again.',
    },
    {
      title: 'Google warns that it has not verified this app',
      body: 'The warning is about our app, not about your account. Contact support before you go on.',
    },
    {
      title: 'After signing in it says one of the permissions was not given',
      body: 'One of the two permissions was not ticked on Google’s page. Press **Connect with Google** again and tick both.',
    },
    {
      title: 'It says the time to sign in ran out',
      body: 'The sign-in has to be finished within 15 minutes, in the same browser and with the same panel account. Start again from this page.',
    },
    {
      title: 'It says the mailbox is connected in another workspace',
      body: 'A mailbox works in one workspace only. Disconnect it in the other workspace, or connect a different mailbox here.',
    },
    {
      title: 'It worked, and now it says access was withdrawn',
      body: 'This usually happens after the Google password was changed or our access was removed in the Google account. Press **Reconnect** and choose the same mailbox. If it happens again within days, contact support.',
    },
    {
      title: 'An email is in Gmail but not in the panel',
      body: 'The web panel shows the inbox only. If the email is in spam, in the archive or in another folder, open it in the {{brand}} mobile app or move it back to the inbox in Gmail.',
    },
    {
      title: 'An email is not sent',
      body: 'Check the size of the attachments: together they can be up to 20 MB. If you have sent a lot today, you may have reached Gmail’s own daily limit; wait until tomorrow.',
    },
  ],
  faq: [
    {
      title: 'Do you see my Gmail password?',
      body: 'No. You sign in on Google’s own page and we only receive permission. You can take it back at any time, here or in your Google account’s settings.',
    },
    {
      title: 'Can I connect my company’s address on our own domain?',
      body: 'Yes, if your domain’s email runs on Google Workspace. Email from a web host or another service cannot be connected this way.',
    },
    {
      title: 'If I answer in Gmail itself, does the panel show it?',
      body: 'Yes. Both show the same mailbox, so an answer you write in Gmail is in the same conversation here.',
    },
    {
      title: 'Does the AI assistant answer emails?',
      body: 'No. Only you read and answer them.',
    },
    {
      title: 'How many Gmail mailboxes can I connect?',
      body: 'One in each workspace. To connect a different one, press **Disconnect** on this page first, or use another workspace.',
    },
    {
      title: 'Does disconnecting Gmail also disconnect Search Console?',
      body: 'No. If the same Google account is connected to Search Console in the SEO section, that connection stays.',
    },
  ],
};

export default guide;
