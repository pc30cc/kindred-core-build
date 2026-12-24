import type { PluginGuide } from '../types';

const guide: PluginGuide = {
  benefits: [
    {
      title: 'Live answers from your store',
      body: 'Price, discount, stock and product options are read from the store at the moment someone asks.',
    },
    {
      title: 'Buyers’ reviews in the chat',
      body: 'The assistant reads the reviews you approved and uses them in its answers, without the names of the writers.',
    },
    {
      title: '“Where is my order?” answered at once',
      body: 'A customer signed in to your store hears about their own orders and returns in the chat.',
    },
    {
      title: 'Several stores, one panel',
      body: 'If your OpenCart holds several stores, you connect each one and switch it on or off on its own.',
    },
  ],
  requirements: [
    'OpenCart `4.1.x` or `3.0.5.x`, and PHP 8.1 or newer. The version is at the bottom of the OpenCart admin page.',
    'The store’s address starts with `https://`.',
    'Your OpenCart user is allowed to change extensions.',
    'You are signed in to {{brand}} in this browser as the owner or an admin of this workspace.',
  ],
  steps: [
    {
      title: 'Download the package for your version',
      body: [
        'Do not open or rename the file. If your browser added “(1)” to its name, delete the older file and download it again.',
      ],
      slot: 'download',
    },
    {
      title: 'Upload the package to OpenCart',
      variants: [
        {
          label: 'OpenCart 4.1',
          body: [
            'Go to **Extensions → Installer**, press the blue upload button at the top of the page and choose the file.',
            'Press **Install** on the row of that package.',
          ],
        },
        {
          label: 'OpenCart 3.0.5',
          body: [
            'Go to **Extensions → Installer**, press **Upload File** and choose the file.',
            'It installs right away.',
          ],
        },
      ],
    },
    {
      title: 'Install the module and open it',
      body: [
        'Go to **Extensions → Extensions** and choose **Modules** in the list at the top.',
        'Find **{{module}}**, press **Install** and then **Edit**.',
      ],
    },
    {
      title: 'Connect the store',
      body: [
        'Beside the store press **Connect to {{label}}**. There is no address to type.',
        'On the approval page of {{brand}} choose this workspace, decide what the assistant may read and press **Approve and connect**. You have ten minutes for this.',
        'You are taken back to OpenCart. If the module does not open by itself, press **Back to the module**.',
      ],
    },
    {
      title: 'Show the chat in your store',
      body: [
        'In the module switch on **Show the chat widget on this store**. It is saved by itself.',
        'If you once pasted a widget code into your theme, remove it. While it is there, the assistant does not recognise signed-in customers.',
        'More than one store? Repeat steps 4 and 5 for each of them.',
      ],
    },
  ],
  check: [
    'On this page the store is **Healthy**. **Check connection** tries it at that moment.',
    'Open the chat on your site and ask for the price or the stock of a product.',
    'If you allowed orders, sign in to the store as a customer and ask “Where is my last order?”',
  ],
  turnOff: [
    'The AI assistant stops reading your OpenCart stores right away and no longer recognises signed-in customers.',
    'The connection and the settings stay. With several stores, each one also has a switch of its own.',
    'The chat still shows on your site. To take it away, switch the chat widget off in the OpenCart module.',
  ],
  remove: [
    'Every OpenCart store is disconnected from this workspace and its connection key is deleted here. Nothing changes in the stores themselves.',
    'Your conversations and contacts stay.',
    'Finish it in OpenCart too: under **Extensions → Extensions → Modules** press **Uninstall** beside **{{module}}**. On 4.1, then delete the package in **Installer** as well. Until then the chat stays on your site.',
  ],
  update: [
    'By itself: while **Update automatically** is on in the module, a new version installs itself. **Check for updates** looks for one at that moment.',
    'By hand on 3.0.5: upload the new file in **Installer**. It replaces the old one.',
    'By hand on 4.1: copy the contents of the new file over `extension/{{code}}/` on your server.',
    'Do not **Uninstall** the module to update it: that disconnects every store.',
  ],
  hideChat: [
    'In OpenCart open the module and switch off **Show the chat widget on this store** beside that store.',
    'The store stays connected, and you can show the chat again whenever you like.',
  ],
  limits: [
    'Each store is connected on its own. You can connect several OpenCart stores to one workspace.',
    'The assistant only reads. It does not place or cancel orders, give refunds or create coupons.',
    'Orders are told only to a customer who is signed in to your store. A guest buyer does not get an order’s status in the chat.',
    'Answers about orders also depend on your plan. If it does not include them, this page says **Not in your plan** beside them.',
    'OpenCart does not record separately whether an order is paid, so the assistant tells the order’s own status only.',
    'Version 4.0 and versions older than 3.0.5 are not supported.',
  ],
  privacy: [
    'Products and orders are not copied. They are read from the store at the moment someone asks.',
    'The name, email and phone number of a signed-in customer come with the chat, so your team knows who is asking.',
    'Only the reviews you approved are read, without the name or email of the writer.',
    'Passwords and card details are never read. The connection key is encrypted.',
  ],
  problems: [
    {
      title: 'OpenCart says “Invalid file type”',
      body: 'The file was renamed, or it was extracted. Delete the old one from your downloads, download it again and upload that file unchanged.',
    },
    {
      title: 'OpenCart says the file already exists',
      body: 'The package was uploaded before. Install it on its row under **Extensions → Installer** or, if you are updating, follow the way by hand in this guide.',
    },
    {
      title: 'The connect button cannot be pressed',
      body: 'The store’s address does not start with `https://`. Correct it in the store’s settings and in OpenCart’s configuration file, then open the module again.',
    },
    {
      title: 'The connection is not completed',
      body: 'From the button to the approval you have ten minutes. Sign in to the panel in this browser and start again from the module. If a message mentions the `storage` folder, ask your hosting company to make it writable.',
    },
    {
      title: 'The store is shown as “Unreachable”',
      body: 'Check that the site opens from outside and is not in maintenance mode. In the module, **Assistant enabled** has to be on. If the site is behind Cloudflare or a firewall, allow our requests there.',
    },
    {
      title: 'It says the store’s address has changed',
      body: 'The site moved to another address, or this is a copy of the store. In the module press **Reconnect** beside that store.',
    },
    {
      title: 'The chat does not show on the site',
      body: 'In the module, check that the chat widget is on for that store. If you keep a list under **Widget → Domains** in the panel, the store’s domain has to be on it. Then clear the theme’s cache.',
    },
    {
      title: 'The assistant asks a signed-in customer to sign in',
      body: 'Either a widget code you pasted earlier is still in the theme, or the site’s cache shows them the page of a guest. Remove the code, and keep the account pages out of the cache.',
    },
  ],
  faq: [
    {
      title: 'How do I connect a second store?',
      body: 'In the same module, press the connect button beside the second store. If it runs on an OpenCart of its own, install the package there first.',
    },
    {
      title: 'Can someone see another customer’s order?',
      body: 'No. Only a customer who is signed in to your store hears about their own order. Typing an order number or an email in the chat is not enough.',
    },
    {
      title: 'Can I pause everything from the store’s side?',
      body: 'Yes. In the module switch off **Assistant enabled** and press **Save changes**. The chat goes too, and this page shows the store as “Unreachable” until you switch it on again.',
    },
    {
      title: 'When does it know a new product?',
      body: 'Usually as soon as you publish it. OpenCart’s products are not copied; the answers come live from the store.',
    },
    {
      title: 'Do I also have to paste the widget code into my site?',
      body: 'No. The module shows the chat by itself. Do not keep a pasted code beside it.',
    },
  ],
};

export default guide;
