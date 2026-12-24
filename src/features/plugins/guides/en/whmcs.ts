import type { PluginGuide } from '../types';

const guide: PluginGuide = {
  benefits: [
    {
      title: 'Answers to what clients ask every day',
      body: 'When a service is due, when a domain expires, the status of an invoice or a ticket: clients ask in the chat and get the answer at once.',
    },
    {
      title: 'Live from your WHMCS',
      body: 'Answers are read from your WHMCS itself. We keep no copy of accounts or invoices.',
    },
    {
      title: 'Each client sees only their own account',
      body: 'Account details are given only to someone who is signed in to the client area and may see them there.',
    },
    {
      title: 'Chat in the client area',
      body: 'Once connected, the chat widget appears in the client area by itself. There is nothing to code.',
    },
  ],
  requirements: [
    'WHMCS 8.0 and PHP 7.2 or newer.',
    '**System URL** (under **System Settings → General Settings**) starts with `https://`, and you opened the WHMCS admin area through that same address.',
    'You can put files on the WHMCS server, and you are a WHMCS administrator.',
    'You are signed in to {{brand}} in this browser as the owner or an admin of this workspace.',
  ],
  steps: [
    {
      title: 'Download the addon and put it on your server',
      body: [
        'Download the file, upload it to the main WHMCS folder on your server (the one that holds `configuration.php`), for example with your hosting panel’s file manager, and extract it there.',
        'It adds the folder `{{folder}}`. You may then delete the zip file and `INSTALL.txt`.',
      ],
      slot: 'download',
    },
    {
      title: 'Activate it in WHMCS',
      body: [
        'Go to **System Settings → Addon Modules** and press **Activate** on the row of **{{addon}}**.',
        'On the same row press **Configure**, tick your admin role under **Access Control** and press **Save Changes**.',
      ],
    },
    {
      title: 'Connect your WHMCS',
      body: [
        'Open **Addons → {{addon}}** and press **Connect to {{addon}}**. There is no address to type.',
        'On the approval page of {{brand}} choose this workspace and press **Approve and connect**. You have ten minutes for this.',
        'You are taken back to WHMCS, which now says **Connected**.',
      ],
    },
    {
      title: 'See the chat in the client area',
      body: [
        'Open the client area of your WHMCS, the pages your clients see. The chat button is in the corner.',
        'If you once pasted a widget code into the template, remove it. While it is there, the assistant does not recognize signed-in clients.',
      ],
    },
    {
      title: 'Choose what the assistant may read',
      body: [
        'Come back to this page. At first only **Products and prices** is on.',
        'Switch on the sections you want: services, domains, invoices, orders, tickets and the others.',
      ],
    },
  ],
  check: [
    'On this page your WHMCS is **Healthy**. **Check connection** tries it at that moment.',
    'Open the chat in the client area and ask for the price of one of your services, for example “What is the price of Linux hosting?”',
    'Sign in to the client area as a test client and ask “When is my service due?” If you go in from the admin area with **Login as Owner**, the client is not recognized.',
  ],
  turnOff: [
    'The AI assistant stops reading your WHMCS right away and no longer recognizes signed-in clients.',
    'The connection and the sections you chose stay, so you do not have to connect again when you switch it back on.',
    'The chat still shows in the client area. To hide it, untick the widget on the addon’s page in WHMCS.',
  ],
  remove: [
    'Your WHMCS is disconnected and its connection key is deleted here. The data in WHMCS does not change.',
    'Your chats and contacts stay.',
    'Finish it in WHMCS too: under **System Settings → Addon Modules** press **Deactivate** beside **{{addon}}**, then delete the folder `{{folder}}`. Until then the chat stays in the client area.',
  ],
  update: [
    'By itself: while **Install addon updates automatically** is ticked on the addon’s page in WHMCS, the WHMCS cron (its scheduled tasks) looks for a new version every hour and installs it.',
    'By hand: download the new version from this page, upload it to the main WHMCS folder and extract it there over the old files. Then press **Check connection** on the addon’s page in WHMCS.',
    'Do not press **Deactivate** to update: that deletes the connection and the addon’s settings.',
  ],
  hideChat: [
    'In WHMCS open **Addons → {{addon}}**, untick **Add the {{addon}} widget to the client area automatically** and press **Save**.',
    'The connection stays, and you can show the chat again whenever you like.',
  ],
  limits: [
    'A workspace holds one WHMCS. If you connect another one, it takes the place of the first.',
    'The assistant only reads. It does not pay invoices, renew or cancel services, change passwords or DNS, or open tickets.',
    'A section has to be on in two places: on this page and on the addon’s page in WHMCS. In WHMCS all of them are on from the start. If you switch one on in WHMCS later, press **Check connection** on this page.',
    'For a ticket, only its status and a short part of the latest replies are read.',
    'After you change a product or a price in WHMCS, the old answer may still be given for up to 5 minutes (10 for knowledge base articles).',
    'Orders, services, domains, invoices and tickets also depend on your plan. A section it does not include says **Not in your plan** on this page.',
    'The addon’s page in WHMCS is in English or Persian.',
  ],
  privacy: [
    'Services, domains, invoices, orders and tickets are not copied. They are read from WHMCS when the client asks.',
    'The name and email of a signed-in client come with the chat, so your team knows who is asking. You can switch this off on the addon’s page in WHMCS.',
    'Passwords and card details are never read. The connection key is encrypted.',
    'On the addon’s page in WHMCS, **Sign out all customers from the assistant** ends the access of every recognized client at once.',
  ],
  problems: [
    {
      title: 'WHMCS says to open the page through your System URL',
      body: 'You opened the admin area at an address other than the **System URL**, for example with or without `www`. Sign in to the admin area at the **System URL** itself and press the connect button again.',
    },
    {
      title: 'While connecting it says the operation could not be completed',
      body: 'Usually the **System URL** does not start with `https://`. Correct it under **System Settings → General Settings** and connect again.',
    },
    {
      title: 'After the approval, WHMCS says the connection could not be completed',
      body: 'Press the connect button once more. If it says the same, this WHMCS is connected to another workspace, and it works in one workspace only. In that workspace, press **Disconnect** on the page of this plugin, then connect again.',
    },
    {
      title: 'Your WHMCS is shown as “Unreachable”',
      body: 'Open the client area on a phone that uses mobile data: it has to load. Then add `{{folder}}api.php` to the end of your WHMCS address and open it in a browser: if you see one short line with `method_not_allowed` in it, nothing is blocking that address. If another page comes up, a firewall or maintenance mode is blocking us. Visitors from other countries must not be blocked either. Finally, press **Check connection** on this page.',
    },
    {
      title: 'The connection key is not accepted',
      body: 'This usually happens after a backup was restored, or when the server’s clock is more than 5 minutes off. Correct the clock, then press **Disconnect** on the addon’s page and connect again.',
    },
    {
      title: 'The assistant does not answer about an invoice or a service',
      body: 'Check three things: the section is on here, it is also on under **Addons → {{addon}}**, and the client is signed in to the client area. If you have just switched it on in WHMCS, press **Check connection** here.',
    },
    {
      title: 'The assistant asks a signed-in client to sign in',
      body: 'Usually a widget code you pasted earlier is still in the template. Remove it, so that the addon’s own widget is shown.',
    },
    {
      title: 'The chat does not show in the client area',
      body: 'On the addon’s page, check that WHMCS is connected and the widget box is ticked. If you keep a list under **Widget → Domains** in the panel, the domain of your WHMCS has to be on it.',
    },
    {
      title: 'A new version does not install by itself',
      body: 'Automatic updates need three things: the WHMCS cron (its scheduled tasks) running, the sodium and zip modules of PHP, and a `modules/addons` folder that can be written to. The exact reason is on the addon’s page, beside **Update status**. Until then, update by hand.',
    },
  ],
  faq: [
    {
      title: 'What can someone ask who is not signed in?',
      body: 'What is public on your site: products and prices and, if you switched them on, announcements, knowledge base articles and network status.',
    },
    {
      title: 'Does a client’s employee see all of that client’s invoices?',
      body: 'Only if WHMCS allows it for that user. The assistant follows the permissions the user has in WHMCS.',
    },
    {
      title: 'Can I connect several WHMCS installations?',
      body: 'One in each workspace. Connect the other one to another workspace.',
    },
    {
      title: 'Can the assistant open a ticket for a client?',
      body: 'No. It can only tell clients the status of a ticket. When a client needs help, the chat is handed to your team.',
    },
    {
      title: 'Does deactivating the addon delete my WHMCS data?',
      body: 'No. Only the addon’s own tables and settings are deleted. Clients, invoices and services are not touched.',
    },
  ],
};

export default guide;
