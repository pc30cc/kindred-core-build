import type { PluginGuide } from '../types';

const guide: PluginGuide = {
  benefits: [
    {
      title: 'Your WhatsApp number for the whole team',
      body: 'Messages to your business number land in the Inbox, and several people can answer at the same time, without sharing a phone.',
    },
    {
      title: 'Meta’s official way',
      body: 'The connection uses the WhatsApp Cloud API, Meta’s own platform. The number, the app and the WhatsApp account stay in your name.',
    },
    {
      title: 'A menu with questions and help articles',
      body: 'With a few buttons, customers read the questions and articles of your Knowledge Base inside WhatsApp.',
    },
    {
      title: 'Help from the AI assistant',
      body: 'If your plan includes the AI assistant, you can let it answer first and hand the chat to the team when needed.',
    },
  ],
  requirements: [
    'A business and customers in countries Meta serves. According to Meta, businesses in Cuba, Iran, North Korea, Syria, Crimea, Donetsk and Luhansk cannot use the WhatsApp Business Platform, and its messages do not reach people there.',
    'A Facebook account registered at [Meta for Developers](https://developers.facebook.com/), and a **Business portfolio** at Meta.',
    'A phone number that can receive an SMS or a call and is not active in WhatsApp or the WhatsApp Business app. If it is, first delete that number’s account inside the app. Its chats are then gone from the phone.',
    'A payment method for Meta. Meta charges for the messages, we do not.',
    'The addresses of your website’s privacy policy and terms of service. Meta asks for them before the app can go live.',
    'The owner or admin role in this workspace.',
  ],
  steps: [
    {
      title: 'Create your app at Meta',
      body: [
        'Open [My Apps](https://developers.facebook.com/apps), sign in with Facebook and press **Create App**.',
        'Enter a name for the app and your email address.',
        'Choose the use case **Connect with customers through WhatsApp**.',
        'Choose your business’s **Business portfolio** and finish creating the app.',
      ],
    },
    {
      title: 'Add your number and copy two IDs',
      body: [
        'In your app, go to **Use cases**, then **Customize**, and open **API Setup** in the side menu.',
        'Add your business number and confirm it with the code that comes by SMS or call.',
        'Copy the two numbers **Phone number ID** and **WhatsApp Business Account ID**. Neither of them is the phone number itself.',
      ],
    },
    {
      title: 'Copy the **App secret**',
      body: [
        'In the app’s menu, go to **App settings**, then **Basic**.',
        'Next to **App secret**, press **Show** and copy the value.',
        'It lets us make sure that every message we receive really comes from Meta.',
      ],
    },
    {
      title: 'Create a permanent token',
      body: [
        'Open [Meta’s business settings](https://business.facebook.com/settings), go to **Users**, then **System users**, and press **Add** to create a system user.',
        'Press **Assign assets** and give this user your app with **Manage app** and your WhatsApp account with full control.',
        'Press **Generate token** and choose your app. If the expiration offers **Never**, choose it.',
        'Tick these two permissions: `whatsapp_business_messaging` and `whatsapp_business_management`',
        'Copy the token right away. It is not shown again.',
        'Do not use the temporary token from the **API Setup** page. It soon stops working.',
      ],
    },
    {
      title: 'Enter the values here',
      body: [
        'Enter the two IDs, the token and the **App secret** on this page.',
        'If the number is new, also choose a six-digit PIN and write it down. If the number already has two-step verification, enter the PIN it has.',
        'Press **Connect**.',
      ],
      slot: 'connect',
    },
    {
      title: 'Give Meta the address for incoming messages',
      body: [
        'In your app at Meta, go to **Use cases**, then **Customize**, then **Configuration**.',
        'Copy the callback address and the verify token from this page into **Callback URL** and **Verify token**.',
        'Press **Verify and save**.',
        'In the list on the same page, switch on **Subscribe** for the field `messages`.',
      ],
      slot: 'webhook',
    },
    {
      title: 'Add a payment method and publish the app',
      body: [
        'In **WhatsApp Manager**, open **Overview**, press **Add payment method** and add your card.',
        'In your app at Meta, go to **App settings**, then **Basic**, and fill in the privacy policy and terms of service addresses, the icon and the category.',
        'Go to **Publish**, complete whatever is still on the list and publish the app. Until then, messages from ordinary customers do not arrive.',
      ],
    },
    {
      title: 'Test it from another phone',
      body: [
        'Send a WhatsApp message to your business number from another number.',
        'The message should appear in the **Inbox**. Answer it there and check that the reply arrives in WhatsApp.',
        'Share the chat link with your customers: `https://wa.me/` followed by the number with its country code and without a leading zero, for example `https://wa.me/15551234567`',
      ],
    },
  ],
  check: [
    'The top of this page shows **Active**, and the **Connection** section shows your number.',
    'The **Connection** section says that Meta has confirmed the callback address.',
    'The test message is in the Inbox, and your reply arrived in WhatsApp.',
  ],
  turnOff: [
    'WhatsApp messages do not come to the Inbox and no reply goes out from here, neither from the team nor from the AI assistant.',
    'Messages that arrive in the meantime are not kept and do not come in after you switch it on again.',
    'The number stays connected, and your settings and earlier chats stay too. Switch it on and it works again.',
  ],
  remove: [
    'The number is disconnected from this workspace, and its token and App secret are deleted from our servers.',
    'Earlier chats, messages and your settings stay.',
    'Your app, number and WhatsApp account at Meta stay as they are. If you no longer need them, revoke the token under **System users** and delete the app at Meta.',
  ],
  limits: [
    'According to Meta, the WhatsApp Business Platform is not available to businesses in Cuba, Iran, North Korea, Syria, Crimea, Donetsk and Luhansk, and its messages do not reach WhatsApp users there.',
    'You can answer for 24 hours after the customer’s last message. After that you wait until they write again. This is WhatsApp’s rule.',
    'The customer has to write first. You cannot start a chat or send bulk or marketing messages from here.',
    'Meta delivers 1,000 replies per number and month for free and charges your payment method for the rest. Without a payment method, sending stops after those.',
    'A number connected here does not work in WhatsApp or the WhatsApp Business app at the same time.',
    'You receive photos, audio, MP4 videos, PDFs and text files up to 25 MB. Word, Excel and zip files do not arrive; the chat only says that the customer sent a file.',
    'A sticker arrives as a still picture, a location as a link that opens the map, and a contact or an order from your catalogue as text. What WhatsApp does not hand over, such as a poll, is only announced in the chat.',
    'WhatsApp lets customers hide their number behind a username. You then see their name and username, and answer them as usual.',
    'From the Inbox you can send PDFs and text files up to 25 MB, and JPG or PNG images up to 5 MB. WhatsApp does not accept larger images.',
  ],
  privacy: [
    'For everyone who writes, we store their WhatsApp number (unless they hide it), profile name and username in this workspace, together with their messages and files.',
    'The messages pass through Meta’s servers, so Meta’s own privacy rules apply to them as well.',
    'The token and the App secret are encrypted and never shown to anyone again. The PIN is only passed to Meta to register the number. We do not keep it.',
  ],
  problems: [
    {
      title: 'The token is not accepted, or stops working after a while',
      body: 'You used the temporary token from **API Setup**, the token had an expiry date, or one of the two permissions is missing. Create a new token with both permissions under **System users** and replace it in the **Connection** section.',
    },
    {
      title: 'It says the number is not registered yet',
      body: 'The number was added at Meta but is not registered for this way of messaging. Enter a six-digit PIN and connect again, and we register it for you.',
    },
    {
      title: 'The PIN is not accepted',
      body: 'The number already has a PIN for two-step verification. Enter that one, or change it in **WhatsApp Manager**. Do not keep trying: after several attempts Meta blocks the registration for up to 72 hours.',
    },
    {
      title: 'Meta shows an error at **Verify and save**',
      body: 'The callback address or the verify token was not copied completely. Copy both again with the copy buttons on this page, empty Meta’s fields and paste them in.',
    },
    {
      title: 'Customers’ messages do not reach the Inbox',
      body: 'Check four things: the plugin is switched on, the field `messages` is switched on under **Configuration**, the app is published, and the **App secret** is right. Then check the connection in the **Connection** section and repair it if it shows a problem.',
    },
    {
      title: 'Your reply does not reach the customer',
      body: 'If their last message is more than 24 hours old, wait until they write again. Otherwise check in **WhatsApp Manager** that a payment method is set and the account is not restricted.',
    },
    {
      title: 'Meta refuses the number when you add it',
      body: 'The number is still active in WhatsApp or the WhatsApp Business app. Delete that number’s account inside the app and try again a little later.',
    },
  ],
  faq: [
    {
      title: 'Does it work in every country?',
      body: 'No. According to Meta, businesses in Cuba, Iran, North Korea, Syria, Crimea, Donetsk and Luhansk cannot use the WhatsApp Business Platform, and its messages do not reach WhatsApp users there. Use another messenger for those customers.',
    },
    {
      title: 'What do messages cost, and whom do I pay?',
      body: 'You pay Meta, not us. 1,000 replies per number and month are free. After that, each reply is charged at Meta’s rate to the payment method you added at Meta.',
    },
    {
      title: 'Can I keep using the same number on my phone?',
      body: 'No. A number works either in the WhatsApp app or this way. It is better to use a separate number for customer service.',
    },
    {
      title: 'Do my earlier WhatsApp chats come along?',
      body: 'No. Only messages that arrive after connecting come in.',
    },
    {
      title: 'Why can I not answer a customer after a day?',
      body: 'WhatsApp allows free replies for 24 hours after the customer’s last message. As soon as they write again, the 24 hours start anew.',
    },
    {
      title: 'Do I have to verify my business with Meta?',
      body: 'Not to start and to answer customers. If Meta asks for **Business verification** later, you do it in Meta’s business settings.',
    },
    {
      title: 'How do customers open the menu?',
      body: 'By writing `/menu`. If the AI assistant answers first, `/new` opens it. The menu does not open by itself, so mention it in your WhatsApp profile or in a reply.',
    },
    {
      title: 'What is the difference between switching off, disconnecting and removing?',
      body: 'Switching off is for a while: the connection stays, and nothing is received or sent. Disconnecting deletes the token, so that you can connect another number. Removing does the same and also takes the plugin out of this workspace. Your chats and settings stay in all three cases.',
    },
  ],
};

export default guide;
