import type { PluginGuide } from '../types';

const guide: PluginGuide = {
  benefits: [
    {
      title: 'Telegram next to your other chats',
      body: 'Every message a customer sends to your bot arrives in the Inbox, and the team answers from there. No more passing one phone around.',
    },
    {
      title: 'Under your own name',
      body: 'Customers talk to your business’s bot, not to a colleague’s personal account. You set the bot’s name and description from this panel.',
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
    'A Telegram account. You create the bot with it.',
    'A bot that no other service is using. If you do not have one, you create it in the steps here.',
    'The owner or admin role in this workspace.',
  ],
  steps: [
    {
      title: 'Open BotFather in Telegram',
      body: [
        'Go to [BotFather](https://t.me/BotFather), Telegram’s own bot for creating bots.',
        'Check for the blue tick next to its name. Without the tick it is not the official one: do not go on with it.',
        'Press **Start**.',
      ],
    },
    {
      title: 'Create a bot and name it',
      body: [
        'If you already have a bot, go to step 4. Otherwise send `/newbot`.',
        'Send the name customers will see at the top of the chat, for example your shop’s name. You can change it later.',
      ],
    },
    {
      title: 'Choose a username for the bot',
      body: [
        'Use at least five characters: Latin letters, numbers and underscores (`_`) only. End it with `bot`, for example `myshop_bot`',
        'If the username is already taken, send another one.',
        'The bot’s link is made from this username, so pick something short that you will keep.',
      ],
    },
    {
      title: 'Copy the bot’s token',
      body: [
        'BotFather sends you a token: some digits, a colon and a long string, something like `123456789:AAE…`',
        'Already have a bot? Send `/mybots`, choose the bot and press **API Token**.',
        'Copy the whole token, including the digits before the colon.',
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
        'With your own Telegram account, open the bot’s link, for example `https://t.me/myshop_bot`',
        'Press **Start**, then write a message.',
        'The message should appear in the **Inbox**. Answer it there and check that the reply arrives in Telegram.',
      ],
    },
    {
      title: 'Share the bot’s link with your customers',
      body: [
        'Copy the link in the **Connection** section of this page. Put it on your website, in your Instagram bio, in your email signature and on your business card.',
        'Fill in the bot’s name and description in the **Profile** section of this page. You set its photo in BotFather with `/setuserpic`.',
      ],
    },
  ],
  check: [
    'The top of this page shows **Active** and your bot’s name.',
    'The test message reached the Inbox within a few seconds.',
    'The reply you sent from the Inbox arrived in the same Telegram chat.',
  ],
  turnOff: [
    'The bot stays on Telegram, but its messages do not come here and nobody gets a reply, neither from the team nor from the AI assistant.',
    'Messages customers send to the bot in the meantime are not kept and do not arrive after you switch it on again.',
    'Earlier chats and your settings stay. Switch it on and the bot works as before; you do not have to connect it again.',
  ],
  remove: [
    'The bot is disconnected from this workspace and its token is deleted from our servers.',
    'Earlier chats and messages stay in the Inbox. The bot’s settings and texts are kept too, so you do not have to write them again if you connect it later.',
    'The bot itself is not deleted on Telegram. If you no longer want it, send `/deletebot` to BotFather. That cannot be undone.',
  ],
  limits: [
    'The customer has to write to the bot first. Telegram does not let a bot start a chat.',
    'You receive photos, audio, MP4 videos, PDFs and text files up to 20 MB, which is Telegram’s limit for bots. Word, Excel and zip files do not arrive; the chat only says that the customer sent a file.',
    'From the Inbox you can send images up to 10 MB, and PDFs and text files up to 25 MB.',
    'A sticker arrives as a still picture, a location as a link that opens the map, and a contact or a poll as text. A live location shows only where it started.',
    'The bot is made for private chats with each customer. Do not add it to groups.',
    'One Telegram bot per workspace, and one workspace per bot.',
  ],
  privacy: [
    'For everyone who writes, we store their name, username, profile photo and Telegram language in this workspace, together with their messages and files.',
    'Telegram does not give a customer’s phone number to a bot. If you need it, ask for it in the chat.',
    'The bot’s token is encrypted and never shown to anyone again, not even to you.',
  ],
  problems: [
    {
      title: 'The token is not accepted',
      body: 'Usually part of it is missing, or it was changed in BotFather. Send `/mybots` to BotFather, choose the bot, press **API Token** and copy all of it again.',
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
      body: 'Its token was replaced or revoked in BotFather. Get the new token from BotFather and enter it in the **Connection** section with **Replace the token**. Your chats and settings stay as they are.',
    },
    {
      title: 'The chat says a customer’s file could not be received',
      body: 'It was larger than 20 MB, its type is not accepted, or your plan’s storage is full. The message itself says which. Ask the customer to send the file as an image or a smaller PDF. If the storage is full, choose a larger plan, or go to **Files** in the **Knowledge Base** and delete what you no longer need.',
    },
  ],
  faq: [
    {
      title: 'I lost the bot’s token. What now?',
      body: 'Send `/mybots` to BotFather, choose the bot and press **API Token**. If someone else may have the token, also press **Revoke current token**. The old token stops working at once, so get the new one and enter it in the **Connection** section with **Replace the token**.',
    },
    {
      title: 'Can I connect a bot I already have?',
      body: 'Yes. Just know that once it is connected here, its messages come to this Inbox and no longer reach the service that used it before.',
    },
    {
      title: 'Can I write to customers who have not written yet?',
      body: 'No. Telegram does not let a bot write first. Put the bot’s link where customers see it, so they can start the chat.',
    },
    {
      title: 'Does the AI assistant answer on Telegram too?',
      body: 'Yes, if your plan includes it and it is switched on. In the **Messages** section you choose whether the AI assistant answers first or only the team does.',
    },
    {
      title: 'Where do I change the bot’s name and photo?',
      body: 'The name and description in the **Profile** section of this page. The photo in BotFather: send `/setuserpic`, choose the bot and send the picture.',
    },
    {
      title: 'How do customers open the menu?',
      body: 'By pressing **Start** or writing `/menu`. If the AI assistant answers first, it greets them itself, and `/new` opens the menu.',
    },
    {
      title: 'What is the difference between switching off, disconnecting and removing?',
      body: 'Switching off is for a while: the connection stays, but nothing is received or sent. Disconnecting deletes the token, so that you can connect another bot. Removing does the same and also takes the plugin out of this workspace. Your chats and settings stay in all three cases.',
    },
  ],
};

export default guide;
