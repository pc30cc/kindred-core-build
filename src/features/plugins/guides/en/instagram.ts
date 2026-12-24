import type { PluginGuide } from '../types';

const guide: PluginGuide = {
  benefits: [
    {
      title: 'Instagram Direct for the whole team',
      body: 'Direct messages land in the Inbox and several people can answer at the same time, without sharing the Instagram password.',
    },
    {
      title: 'Everyone sees who answers whom',
      body: 'The Inbox shows who each chat is assigned to and which customers are still waiting for a reply.',
    },
    {
      title: 'A menu with questions and help articles',
      body: 'With a few buttons, customers read the questions and articles of your Knowledge Base inside Instagram.',
    },
    {
      title: 'Help from the AI assistant',
      body: 'If your plan includes the AI assistant, you can let it answer first and hand the chat to the team when needed.',
    },
  ],
  requirements: [
    'A professional Instagram account (Business or Creator). You do not need a Facebook Page.',
    'A Facebook account registered at [Meta for Developers](https://developers.facebook.com/), and a **Business portfolio** at Meta.',
    'The addresses of your website’s privacy policy and terms of service. Meta asks for them before the app can go live.',
    'The owner or admin role in this workspace.',
  ],
  steps: [
    {
      title: 'Allow access to messages in Instagram',
      body: [
        'In the Instagram app, open your profile and then the menu at the top.',
        'Go to **Messages and story replies**, then **Message controls**.',
        'Under **Connected tools**, switch on **Allow access to messages**.',
      ],
    },
    {
      title: 'Create your app at Meta',
      body: [
        'Open [My Apps](https://developers.facebook.com/apps), sign in with Facebook and press **Create App**.',
        'Choose the use case **Manage messaging & content on Instagram**.',
        'Be sure to choose your business’s **Business portfolio**. Without it, the tab you need in the next step is missing.',
      ],
    },
    {
      title: 'Set up the token',
      body: [
        'In your app, go to **Use cases**, then **Customize**, and open the tab **API setup with Unified login**.',
        'Press **Create new configuration**. Choose **System-user access token** as the token type and **Never** as the expiration.',
        'Make sure the permissions `instagram_basic` and `instagram_manage_messages` are selected, then save.',
      ],
    },
    {
      title: 'Add your Instagram account to the app',
      body: [
        'In the app’s menu, open **App roles** and add your business’s Instagram account as **Instagram Tester**.',
        'Sign in to [Instagram’s website](https://www.instagram.com/) with that account and go to **Settings**, **Website permissions**, then **Apps and websites**.',
        'Accept the invitation in the **Tester invites** tab.',
      ],
    },
    {
      title: 'Copy the token, the account ID and the **App secret**',
      body: [
        'Go back to **API setup with Unified login**, press **Generate token** and finish the sign-in.',
        'Copy the token right away. It is not shown again.',
        'Also copy the Instagram account ID, a number that starts with `1784`',
        'Go to **App settings**, then **Basic**, press **Show** next to **App secret** and copy the value.',
      ],
    },
    {
      title: 'Enter the values here',
      body: [
        'Enter the account ID, the token and the **App secret** on this page. Leave the Facebook Page ID empty.',
        'Press **Connect**.',
      ],
      slot: 'connect',
    },
    {
      title: 'Give Meta the address for incoming messages',
      body: [
        'In the tab **API setup with Unified login**, open **Configure webhooks**.',
        'Copy the callback address and the verify token from this page into **Callback URL** and **Verify token** and confirm.',
        'Switch on the fields `messages` and `messaging_postbacks`',
      ],
      slot: 'webhook',
    },
    {
      title: 'Publish the app',
      body: [
        'Go to **App settings**, then **Basic**, and fill in the privacy policy and terms of service addresses, the icon and the category.',
        'Go to **Publish**, complete whatever is still on the list and publish the app. Until then, Meta does not send us the messages.',
      ],
    },
    {
      title: 'Test it from another account',
      body: [
        'Send a direct message to your business from another Instagram account.',
        'The message should appear in the **Inbox**. Answer it there and check that the reply arrives in Instagram.',
      ],
    },
  ],
  check: [
    'The top of this page shows **Active**, and the **Connection** section shows your Instagram account.',
    'The **Connection** section says that Meta has confirmed the callback address.',
    'The test message is in the Inbox, and your reply arrived in Instagram.',
  ],
  turnOff: [
    'Direct messages do not come to the Inbox and no reply goes out from here, neither from the team nor from the AI assistant. Instagram itself works as always.',
    'Messages that arrive in the meantime stay in the Instagram app only and do not come here after you switch it on again.',
    'The account stays connected, and your settings and earlier chats stay too. Switch it on and it works again.',
  ],
  remove: [
    'The Instagram account is disconnected from this workspace, and its token and App secret are deleted from our servers.',
    'Earlier chats, messages and your settings stay. Nothing is deleted on Instagram either.',
    'The app you created at Meta stays. If you no longer need it, delete it under [My Apps](https://developers.facebook.com/apps).',
  ],
  limits: [
    'The customer has to write first, and you can answer for 24 hours after their last message. This is Instagram’s rule.',
    'Only one-to-one direct messages come in. Comments, group chats and reactions do not reach the Inbox.',
    'You receive text, and photos, audio, videos and PDFs up to 25 MB. Word, Excel and zip files do not arrive; the chat only says that the customer sent a file.',
    'The customer’s name and username appear a moment after their first message. If Instagram does not give them to us, the customer has no name until you write one in **Contacts**.',
    'A post that a customer shares arrives as its picture or video. A story comes as a link, because Instagram does not allow storing it, and the link stops working when the story ends.',
    'From the Inbox you can send JPG or PNG images up to 8 MB and PDFs up to 25 MB.',
    'Instagram does not accept long messages. A reply of more than about 1,000 characters is sent as several messages in a row.',
    'One Instagram account per workspace, and one workspace per account.',
  ],
  privacy: [
    'For everyone who writes, we store their name, username, Instagram ID and profile photo in this workspace, together with their messages and files.',
    'You never give us your Instagram password. Access works only through a token that you create yourself and can revoke at any time.',
    'The token and the App secret are encrypted and never shown to anyone again.',
  ],
  problems: [
    {
      title: 'It says the token is of the wrong kind',
      body: 'The token was created in the tab **API setup with Instagram login**. Open **API setup with Unified login** and create the token there.',
    },
    {
      title: 'The token is not accepted, or stops working after a while',
      body: 'Part of it is missing, it was revoked, or it lacks the permission `instagram_manage_messages`. Create a new token and replace it in the **Connection** section.',
    },
    {
      title: 'No message reaches the Inbox',
      body: 'Check these: the plugin is switched on, **Allow access to messages** is on in the Instagram app (it can switch itself off after a password change), the app is published, and the field `messages` is switched on. Then check the connection in the **Connection** section and repair it if it shows a problem.',
    },
    {
      title: 'Replies reach your test account but not ordinary customers',
      body: 'Meta has not yet given your app full access to messaging. Request **App Review** for the permission `instagram_manage_messages` in Meta’s dashboard.',
    },
    {
      title: 'Your reply is not sent',
      body: 'More than 24 hours have passed since the customer’s last message. You can answer as soon as they write again.',
    },
    {
      title: 'You do not see the tab **API setup with Unified login**',
      body: 'The app was created without a **Business portfolio**. Create a new app and choose your business portfolio while creating it.',
    },
  ],
  faq: [
    {
      title: 'Does it work with a personal Instagram account?',
      body: 'No. Meta gives this access to professional accounts only. You can switch yours to a professional account for free in the settings of the Instagram app.',
    },
    {
      title: 'Do I need a Facebook Page?',
      body: 'No. The way described here works without one.',
    },
    {
      title: 'Do comments come to the Inbox too?',
      body: 'No, only direct messages do. Answer comments in Instagram itself.',
    },
    {
      title: 'Do my earlier direct messages come along?',
      body: 'No. Only messages that arrive after connecting come in. Earlier chats stay in the Instagram app.',
    },
    {
      title: 'Can I also answer in the Instagram app?',
      body: 'Yes, but a reply written in Instagram does not show up in the Inbox. It is better to answer everything in one place.',
    },
    {
      title: 'Does the AI assistant answer on Instagram too?',
      body: 'Yes, if your plan includes it and it is switched on. In the **Messages** section you choose whether the AI assistant answers first or only the team does.',
    },
    {
      title: 'How do customers open the menu?',
      body: 'By writing `/menu`. If the AI assistant answers first, `/new` opens it. The menu does not open by itself, so mention it in your Instagram bio or in a reply.',
    },
    {
      title: 'What is the difference between switching off, disconnecting and removing?',
      body: 'Switching off is for a while: the connection stays, and nothing is received or sent. Disconnecting deletes the token, so that you can connect another account. Removing does the same and also takes the plugin out of this workspace. Your chats and settings stay in all three cases.',
    },
  ],
};

export default guide;
