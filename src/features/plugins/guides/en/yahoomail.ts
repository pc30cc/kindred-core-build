import type { PluginGuide } from '../types';

const guide: PluginGuide = {
  benefits: [
    {
      title: 'Customer emails next to the rest of your work',
      body: 'Read your business’s Yahoo Mail in the Email Inbox of this panel and answer from there.',
    },
    {
      title: 'Replies from your own address',
      body: 'Replies go out from the same Yahoo address, under your workspace’s name.',
    },
    {
      title: 'Know when a new email arrives',
      body: 'The {{brand}} mobile app tells you about new email.',
    },
  ],
  requirements: [
    'The Yahoo account your customers write to, and a way to sign in to it in this browser.',
    'Some free space in your plan’s storage: new emails and their attachments are copied here.',
    'The owner or admin role in this workspace.',
  ],
  steps: [
    {
      title: 'Sign in with Yahoo',
      body: [
        'The button below opens Yahoo’s own sign-in page. You type your password there; we never see it.',
      ],
      slot: 'connect',
    },
    {
      title: 'Allow access',
      body: [
        'Sign in with the address your customers write to, and agree to reading and sending emails.',
        'Your browser comes back to this page by itself. Finish the sign-in within 15 minutes and in this same browser.',
      ],
    },
    {
      title: 'Wait for your emails',
      body: [
        'A minute or two later, the 25 newest emails of your inbox are in **Email Inbox**.',
        'Older emails stay at Yahoo. From now on every new email comes by itself.',
      ],
    },
    {
      title: 'Answer your first email',
      body: [
        'Send a test email to this mailbox from another address.',
        'When it appears in the panel, open it and reply.',
      ],
    },
  ],
  check: [
    'At the top of this page you see **Active** and your email address.',
    'The test email reached **Email Inbox** within a minute or two.',
    'Your reply reached the sender.',
  ],
  turnOff: [
    'This mailbox closes in the panel: no email is read or sent, and no new ones are copied.',
    'Emails keep arriving at Yahoo as always.',
    'When you switch it on, the emails that came in the meantime are read too. You do not sign in again.',
  ],
  remove: [
    'Our access to your Yahoo Mail is deleted and the mailbox leaves the panel.',
    'Your emails stay at Yahoo. The copies already made here are kept too, and still count towards your plan’s storage.',
    'To remove our app at Yahoo as well, open **External connections** on your Yahoo account’s security page.',
  ],
  limits: [
    'A workspace holds one Yahoo mailbox, and a mailbox works in one workspace only.',
    'Only the owner and the admins of this workspace see the Email Inbox.',
    'Connecting brings the 25 newest emails only. After that we look for new email about once a minute.',
    'Read marks and stars stay in the panel. They are not saved at Yahoo.',
    'Replies can carry files. A new email written in the panel cannot carry files, Cc or Bcc yet.',
    'The AI assistant does not read or answer emails.',
  ],
  privacy: [
    'New emails of your inbox and their attachments are copied to our servers so that you can read them in the panel. The copies use your plan’s storage.',
    'These copies stay after you disconnect or remove the plugin. If you want them deleted, contact support.',
    'We never delete or move an email at Yahoo.',
    'The access key is encrypted and never shown to anyone.',
  ],
  problems: [
    {
      title: 'Yahoo says this app may not access mail',
      body: 'This is ours to put right, not yours. Please contact support.',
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
      title: 'New emails do not arrive',
      body: 'Give it a minute or two. If nothing comes, look in Yahoo’s Spam folder. If the top of this page says **Needs attention**, press **Reconnect**.',
    },
    {
      title: 'The email came without its attachment',
      body: 'Your plan’s storage is full. Delete old files or move to a larger plan; the attachment itself is still at Yahoo.',
    },
    {
      title: 'It is not certain that a reply was sent',
      body: 'Look in Yahoo’s Sent folder before you send it again. If the email is not there, send it once more.',
    },
  ],
  faq: [
    {
      title: 'Do you see my Yahoo password?',
      body: 'No. You sign in on Yahoo’s own page and we only receive permission. You can take it back at any time.',
    },
    {
      title: 'Why are my older emails missing?',
      body: 'So that your storage does not fill up, connecting brings the 25 newest emails only. The rest are where they were, at Yahoo.',
    },
    {
      title: 'If I star an email here, is it starred at Yahoo?',
      body: 'No. Read marks and stars stay in the panel.',
    },
    {
      title: 'Does the AI assistant answer emails?',
      body: 'No. Only you read and answer them.',
    },
    {
      title: 'Can I connect both Gmail and Yahoo Mail?',
      body: 'Yes. With both connected, you choose at the top of the Email Inbox which mailbox to show.',
    },
  ],
};

export default guide;
