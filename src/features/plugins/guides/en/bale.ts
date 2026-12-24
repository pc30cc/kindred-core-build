import type { PluginGuide } from '../types';

const guide: PluginGuide = {
  benefits: [
    {
      title: 'Bale next to your other chats',
      body: 'Every message a customer sends to your bot on Bale arrives in the Inbox, and the team answers from there. Nobody has to watch a separate phone.',
    },
    {
      title: 'Under your own name',
      body: 'Customers talk to your business’s bot, not to a colleague’s personal account.',
    },
    {
      title: 'A menu with questions and help articles',
      body: 'Customers read the questions and articles of your Knowledge Base inside the bot, even when nobody on the team is online.',
    },
    {
      title: 'Help from the AI assistant',
      body: 'If your plan includes the AI assistant, you can let it answer first and hand the chat to the team when needed.',
    },
  ],
  requirements: [
    'An account on the Bale messenger. You create the bot with it. In Bale, a bot is called «بازو».',
    'A bot that no other service is using. If you do not have one, you create it in the steps here.',
    'The owner or admin role in this workspace.',
  ],
  steps: [
    {
      title: 'Open Bale’s BotFather',
      body: [
        'Go to [«بازوی پدر»](https://ble.ir/botfather), Bale’s own bot for creating bots.',
        'Its username must be exactly `@botfather`. If it is something else, it is not the official one: do not go on with it.',
        'Press **شروع** (Start).',
      ],
    },
    {
      title: 'Create a bot and name it',
      body: [
        'If you already have a bot, go to step 4. Otherwise press **ساخت بازوی جدید** (create a new bot).',
        'Send the name customers will see at the top of the chat, for example your shop’s name.',
      ],
    },
    {
      title: 'Choose a username for the bot',
      body: [
        'Use Latin letters, at least five characters, and end it with `bot`, for example `myshop_bot`',
        'If the username is already taken, send another one.',
        'The bot’s link is made from this username, so pick something short that you will keep.',
      ],
    },
    {
      title: 'Copy the bot’s token',
      body: [
        'Bale’s BotFather sends you a token: some digits, a colon and a long string, something like `123456789:AbC…`',
        'Already have a bot? Its token is in the message Bale’s BotFather sent when you created it. If you cannot find it, send `/help` to Bale’s BotFather and use the commands it shows to revoke the old token and get a new one.',
        'Copy the whole token, including the digits before the colon.',
        'Bale’s payment token is something else and does not work here. You need the bot’s own token.',
        'The token works like the bot’s password. Do not give it to anyone, not even to support.',
      ],
    },
    {
      title: 'Enter the token here',
      body: [
        'If you have not installed the plugin yet, press **Install** at the top of this page first. Then enter the token on this page and press **Connect**.',
        'It usually takes a few seconds, sometimes a minute or two. Once you see the bot’s name, it is connected.',
      ],
      slot: 'connect',
    },
    {
      title: 'Send a test message',
      body: [
        'With your own Bale account, open the bot’s link, for example `https://ble.ir/myshop_bot`',
        'Press **شروع** (Start), then write a message.',
        'The message should appear in the **Inbox**. Answer it there and check that the reply arrives in Bale.',
      ],
    },
    {
      title: 'Share the bot’s link with your customers',
      body: [
        'Copy the link in the **Connection** section of this page. Put it on your website, in your email signature, on your invoices and on your business card.',
        'The bot’s name and description cannot be changed from this panel. You set them in Bale’s BotFather.',
      ],
    },
  ],
  check: [
    'The top of this page shows **Active** and your bot’s name.',
    'The test message reached the Inbox within a few seconds.',
    'The reply you sent from the Inbox arrived in the same Bale chat.',
  ],
  turnOff: [
    'The bot stays on Bale, but its messages do not come here and nobody gets a reply, neither from the team nor from the AI assistant.',
    'Messages customers send to the bot in the meantime are not kept and do not arrive after you switch it on again.',
    'Earlier chats and your settings stay. Switch it on and the bot works as before; you do not have to connect it again.',
  ],
  remove: [
    'The bot is disconnected from this workspace and its token is deleted from our servers.',
    'Earlier chats and messages stay in the Inbox. The bot’s settings and texts are kept too, so you do not have to write them again if you connect it later.',
    'The bot itself is not deleted on Bale, and its link stays.',
  ],
  limits: [
    'The customer has to write to the bot first. You cannot start a chat from here.',
    'You receive photos, audio, MP4 videos, PDFs and text files up to 20 MB, which is Bale’s limit for bots. Word, Excel and zip files do not arrive; the chat only says that the customer sent a file.',
    'From the Inbox you can send images up to 10 MB, and PDFs and text files up to 25 MB.',
    'A sticker arrives as a still picture, a location as a link that opens the map, and a contact as text.',
    'The bot is made for private chats with each customer. Do not add it to groups.',
    'One Bale bot per workspace, and one workspace per bot.',
    'Once a bot has many users, Bale asks its owner to verify their identity so that it can go on working. You do this in Bale’s BotFather, under **ارتقا به سطح ۲** (upgrade to level 2).',
  ],
  privacy: [
    'For everyone who writes, we store their name, username and profile photo in this workspace, together with their messages and files.',
    'The bot’s token is encrypted and never shown to anyone again, not even to you.',
    'Whoever has the token can write as your bot. If it may have leaked, revoke it in Bale’s BotFather, get a new one and enter it in the **Connection** section with **Replace the token**.',
  ],
  problems: [
    {
      title: 'The token is not accepted',
      body: 'Part of it is missing, it was changed, or you entered the payment token instead of the bot’s token. Find the bot’s token in your chat with Bale’s BotFather (step 4) and copy all of it again.',
    },
    {
      title: 'It says the bot is connected in another workspace',
      body: 'A bot can be connected to one workspace only. Disconnect it in the other workspace, or create another bot for this one.',
    },
    {
      title: 'Customers’ messages do not reach the Inbox',
      body: 'First check that the plugin is switched on. Then press **Check connection** in the **Connection** section and, if it shows a problem, **Repair**. If you also gave this bot to another service or program, remove it there: a bot works with one service at a time.',
    },
    {
      title: 'One customer does not get your replies',
      body: 'If other customers do, this customer has blocked the bot. Nothing reaches them until they unblock it.',
    },
    {
      title: 'The bot worked and suddenly stopped',
      body: 'Its token was replaced or revoked in Bale’s BotFather. Get the new token from Bale’s BotFather and enter it in the **Connection** section with **Replace the token**. Your chats and settings stay as they are.',
    },
    {
      title: 'The chat says a customer’s file could not be received',
      body: 'It was larger than 20 MB, its type is not accepted, or your plan’s storage is full. The message itself says which. Ask the customer to send the file as an image or a smaller PDF. If the storage is full, choose a larger plan, or go to **Files** in the **Knowledge Base** and delete what you no longer need.',
    },
  ],
  faq: [
    {
      title: 'How is it different from a Telegram bot?',
      body: 'It is the same idea on another messenger. Your Telegram bot does not work on Bale, so you create a separate bot there. The messages of both arrive in one Inbox.',
    },
    {
      title: 'I lost the bot’s token. What now?',
      body: 'Look first for the message Bale’s BotFather sent when you created the bot: the token is in it. If you cannot find it, revoke the old token in Bale’s BotFather and get a new one (step 4). Then enter it in the **Connection** section with **Replace the token**.',
    },
    {
      title: 'Can I connect a bot I already have?',
      body: 'Yes. Just know that once it is connected here, its messages come to this Inbox and no longer reach the service that used it before.',
    },
    {
      title: 'Can I write to customers who have not written yet?',
      body: 'No. The customer has to start the chat. Put the bot’s link where they see it.',
    },
    {
      title: 'Does the AI assistant answer on Bale too?',
      body: 'Yes, if your plan includes it and it is switched on. In the **Messages** section you choose whether the AI assistant answers first or only the team does.',
    },
    {
      title: 'How do customers open the menu?',
      body: 'By pressing **شروع** (Start) or writing `/menu`. If the AI assistant answers first, it greets them itself, and `/new` opens the menu.',
    },
    {
      title: 'What is the difference between switching off, disconnecting and removing?',
      body: 'Switching off is for a while: the connection stays, but nothing is received or sent. Disconnecting deletes the token, so that you can connect another bot. Removing does the same and also takes the plugin out of this workspace. Your chats and settings stay in all three cases.',
    },
  ],
};

export default guide;
