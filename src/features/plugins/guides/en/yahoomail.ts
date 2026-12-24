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
    'The Yahoo account your customers write to. You need to be able to sign in to it in this browser.',
    'Some free space in your plan’s storage: the attachments of your emails are copied here.',
    'The owner or admin role in this workspace.',
  ],
  steps: [
    {
      title: 'Sign in with Yahoo',
      body: [
        'If you have not installed the plugin yet, press **Install** at the top of this page first.',
        'The **Connect with Yahoo** button opens Yahoo’s own sign-in page. You type your password there; we never see it.',
      ],
      slot: 'connect',
    },
    {
      title: 'Allow access',
      body: [
        'Yahoo asks whether this panel may read and send your emails. Press **Agree**.',
        'Your browser comes back to this page by itself, and the status turns to **Active**. Finish the sign-in within 15 minutes and in this same browser.',
      ],
    },
    {
      title: 'Wait for your emails',
      body: [
        'Open **Email Inbox** from the menu. A minute or two later, the 25 newest emails of your inbox are there.',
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
    'When you switch it on again, the emails that came in the meantime are read too. You do not have to sign in again.',
  ],
  remove: [
    'Our access to your Yahoo Mail is deleted and the mailbox leaves the panel.',
    'Your emails stay at Yahoo. The copies already made here are kept too, and their attachments still count towards your plan’s storage.',
    'To remove our app at Yahoo as well, open **External connections** on your Yahoo account’s security page and remove our app there.',
  ],
  limits: [
    'A workspace holds one Yahoo mailbox, and a mailbox works in one workspace only.',
    'Only the owner and the admins of this workspace see the Email Inbox.',
    'Connecting brings the 25 newest emails only. After that we look for new email about once a minute.',
    'Read marks and stars stay in the panel. They are not saved at Yahoo.',
    'Replies can carry files; Yahoo accepts up to 25 MB for all the attachments of an email together.',
    'In the web panel you cannot yet add files, Cc or Bcc to a new email, reply to all, or forward an email. All of this works in the {{brand}} mobile app and at Yahoo itself.',
    'The AI assistant does not read or answer emails.',
  ],
  privacy: [
    'New emails of your inbox, the emails you send from the panel and the attachments of both are stored on our servers so that you can read them in the panel. The attachments use your plan’s storage.',
    'What is stored here stays after you disconnect or remove the plugin. If you want it deleted, contact support.',
    'We also look into Yahoo’s Spam folder, but keep only replies to conversations you already have here.',
    'We never delete or move an email at Yahoo.',
    'The access key is encrypted and never shown to anyone.',
  ],
  problems: [
    {
      title: 'Yahoo says this app may not access mail',
      body: 'This is for us to fix, not for you. Please contact support.',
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
      body: 'Give it a minute or two. If nothing comes, look in the Spam folder at Yahoo; if the email is there, move it back to the inbox and it arrives here too. If the top of this page says **Needs attention**, press **Reconnect**.',
    },
    {
      title: 'The email came without its attachment',
      body: 'Your plan’s storage is full, so the attachment was not copied; it is still at Yahoo. To receive attachments here again, delete files you no longer need in the Knowledge Base or move to a larger plan.',
    },
    {
      title: 'It says it cannot tell whether an email was sent',
      body: 'Look in Yahoo’s Sent folder before you send it again. If the email is not there, send it once more.',
    },
  ],
  faq: [
    {
      title: 'Do you see my Yahoo password?',
      body: 'No. You sign in on Yahoo’s own page and we only receive permission. You can take it back at any time, here or on your Yahoo account’s security page.',
    },
    {
      title: 'Why are my older emails missing?',
      body: 'So that your storage does not fill up, connecting brings the 25 newest emails only. The rest are where they were, at Yahoo.',
    },
    {
      title: 'If I answer at Yahoo itself, does the panel show it?',
      body: 'No. The panel shows what arrives in your inbox and what you send from here. An answer you write at Yahoo stays at Yahoo.',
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
