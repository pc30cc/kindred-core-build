import type { PluginGuide } from '../types';

const guide: PluginGuide = {
  benefits: [
    {
      title: 'X direct messages next to your other chats',
      body: 'Messages people send to your business’s X account land in the Inbox, and the team answers from there.',
    },
    {
      title: 'Without giving away the password',
      body: 'You sign in on X’s own page, and we never see your password. You can withdraw the access in X’s settings whenever you like.',
    },
    {
      title: 'Costs under your own control',
      body: 'The app and the X credits are in your name. You see the usage in X’s console and can set a limit for it.',
    },
    {
      title: 'Help from the AI assistant',
      body: 'If your plan includes the AI assistant, you can let it answer first and hand the chat to the team when needed.',
    },
  ],
  requirements: [
    'Your business’s X account, which you can sign in to.',
    'A payment card to buy credits from X. Reading and sending messages this way costs money, and X does not sell this service in every country: check first that you can buy credits.',
    'The owner or admin role in this workspace.',
  ],
  steps: [
    {
      title: 'Create your app at X',
      body: [
        'Open [X’s developer console](https://console.x.com), sign in with your business’s account and accept the developer agreement.',
        'Press **New App** and enter a name, a short description and what the app is for, for example answering customers’ messages.',
      ],
    },
    {
      title: 'Buy credits',
      body: [
        'In X’s console, go to **Billing**, then **Credits**, and buy credits. Without credits, no message is read or sent.',
        'X takes about $0.01 for each message read and about $0.015 for each message sent.',
        'You can set a **Spending limit** per billing period in the same place.',
      ],
    },
    {
      title: 'Set up signing in with X for the app',
      body: [
        'On your app’s page, open **User authentication settings**.',
        'Under **App permissions**, choose **Read and write and Direct message**.',
        'Under **Type of App**, choose **Web App, Automated App or Bot**.',
        'Copy the callback address from this page into **Callback URI / Redirect URL**, without changing anything in it.',
        'Enter your website’s address in **Website URL** and press **Save**.',
      ],
      slot: 'address',
    },
    {
      title: 'Copy the **Client ID** and **Client Secret**',
      body: [
        'After you save, X shows these two values. Copy both right away.',
        'The **Client Secret** is shown only once. If you lose it, create another one under **Keys and tokens**.',
      ],
    },
    {
      title: 'Open direct messages to everyone',
      body: [
        'In the X app, signed in to your business’s account, go to **Settings and privacy**, **Privacy and safety**, then **Direct Messages**.',
        'Choose **Allow message requests from everyone**, so that people you do not follow can write to you too.',
        'If X offers to set up a chat passcode (X Chat) for this account, do not do it: its encrypted messages do not reach the Inbox.',
      ],
    },
    {
      title: 'Enter the values here and sign in with X',
      body: [
        'Enter the **Client ID** and **Client Secret** on this page and press **Continue with X**.',
        'On X’s page, sign in with your business’s account and authorize the app.',
        'You come back to this page by yourself. Do it in the same browser and finish within 15 minutes.',
      ],
      slot: 'connect',
    },
    {
      title: 'Test it from another account',
      body: [
        'Send a direct message to your business from another X account.',
        'It appears in the **Inbox** within a minute or two. Answer it there and check that the reply arrives in X.',
      ],
    },
  ],
  check: [
    'The top of this page shows **Active**, and the **Connection** section shows your X account.',
    'The test message reached the Inbox within a minute or two.',
    'The reply you sent from the Inbox arrived in the same X conversation.',
  ],
  turnOff: [
    'New messages are not read and no reply goes out from here, neither from the team nor from the AI assistant. Your X credits are not used either.',
    'Messages that arrive in the meantime stay on X only and do not come here after you switch it on again.',
    'The account stays connected, and your settings and earlier chats stay too. Switch it on and it works again, without signing in anew.',
  ],
  remove: [
    'The X account is disconnected from this workspace, and its access keys are deleted from our servers.',
    'Earlier chats, messages and your settings stay. Nothing is deleted on X either.',
    'Your app and credits at X stay. To close the access completely, remove the app under [X’s connected apps](https://x.com/settings/connected_apps).',
  ],
  limits: [
    'Encrypted X Chat messages do not come through this connection. From 1 January 2027, a one-to-one conversation is encrypted when both sides have set up X Chat, and its messages do not reach the Inbox. An account that never set up X Chat stays on ordinary direct messages.',
    'X charges the owner of the app about $0.01 for each message read and about $0.015 for each message sent. You pay this to X, not to us.',
    'Each account can send about 15 messages in 15 minutes and 1,440 a day. This is X’s limit.',
    'We look for new messages about once a minute, so they arrive a little later than on other messengers.',
    'X direct messages have no buttons or menus. The conversation goes on in text and images.',
    'From the Inbox, images up to 5 MB are sent as images. Other files go out as a link in the message.',
  ],
  privacy: [
    'For everyone who writes, we store their username and profile photo on X in this workspace, together with their messages and files.',
    'Only direct messages are read. We do not post anything on your account, and we do not follow or block anyone.',
    'The **Client Secret** and the access keys are encrypted and never shown to anyone again.',
  ],
  problems: [
    {
      title: 'X shows an error after you press the sign-in button',
      body: 'The callback address in your X app is not the same as the one on this page, or the **Client ID** and **Client Secret** were not copied correctly. Copy the address again, paste it unchanged into **User authentication settings** and save.',
    },
    {
      title: 'It does not connect and mentions direct message permission',
      body: '**Read and write and Direct message** is not selected in **User authentication settings**. Select it, save, and sign in with X again.',
    },
    {
      title: 'Messages stopped coming and it says the credits have run out',
      body: 'In X’s console, go to **Billing**, then **Credits**, and buy credits. If you set a spending limit, check that it has not been reached. After that, messages come in again by themselves, including those written in the meantime.',
    },
    {
      title: 'Someone wrote to you, but the message is not in the Inbox',
      body: 'Give it two minutes. If it still does not come, either that conversation is encrypted with X Chat and does not come through here, or X did not let this person write to you. Check in X’s settings that **Allow message requests from everyone** is selected.',
    },
    {
      title: 'Your reply does not reach someone',
      body: 'This person does not accept direct messages, or has blocked your account. If no reply goes out to anyone, the limit of 15 messages in 15 minutes may be reached. The messages are then sent a little later.',
    },
    {
      title: 'It asks you to sign in with X again',
      body: 'Either you withdrew the access on X, or this account is still connected with the older keys that X switches off on 31 March 2027. Sign in with X again in the **Connection** section. Your chats and settings stay as they are.',
    },
  ],
  faq: [
    {
      title: 'Do encrypted X Chat messages come in too?',
      body: 'No. From 1 January 2027, if both you and the customer have set up X Chat, your conversation is encrypted and its messages do not come through this connection. Do not create a chat passcode on the business’s account. If you already have one, you see those messages on X only.',
    },
    {
      title: 'How much does it cost?',
      body: 'You pay X itself: about $0.01 for each message read and $0.015 for each message sent. X’s console shows the current prices.',
    },
    {
      title: 'Why do I have to create the app myself?',
      body: 'Because X charges the owner of the app for the messages. This way you pay only for your own account, and you can close the access whenever you like.',
    },
    {
      title: 'Do messages from before connecting come in?',
      body: 'No. Only messages that arrive after connecting come in.',
    },
    {
      title: 'Does the AI assistant answer on X too?',
      body: 'Yes, if your plan includes it and it is switched on. X wants people to know that replies are automatic: say so in the account’s bio, and label the account under **Settings**, **Your account**, then **Automation**.',
    },
    {
      title: 'What is the difference between switching off, disconnecting and removing?',
      body: 'Switching off is for a while: the connection stays, and nothing is received or sent. Disconnecting deletes the access keys, so that you can connect another account. Removing does the same and also takes the plugin out of this workspace. Your chats and settings stay in all three cases.',
    },
  ],
};

export default guide;
