import type { PluginGuide } from '../types';

const guide: PluginGuide = {
  benefits: [
    {
      title: 'Live answers from your store',
      body: 'Price, discount, stock and product options are read straight from the store.',
    },
    {
      title: 'Buyers’ reviews in the chat',
      body: 'The assistant reads the reviews you approved and uses them in its answers.',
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
            'Press the green **Install** button on the row of that package.',
          ],
        },
        {
          label: 'OpenCart 3.0.5',
          body: [
            'Go to **Extensions → Installer**, press the blue **Upload** button beside **Upload File** and choose the file.',
            'It installs right away.',
          ],
        },
      ],
    },
    {
      title: 'Install the module and open it',
      body: [
        'Go to **Extensions → Extensions** and choose **Modules** in the list at the top.',
        'Find **{{module}}**, press the green **Install** button and then the blue **Edit** button.',
      ],
    },
    {
      title: 'Connect the store',
      body: [
        'Beside the store press **Connect to {{label}}**. There is no address to type.',
        'On the approval page of {{brand}} choose this workspace and decide what the assistant may read. **Orders** and **Shipment tracking** are off at first: switch them on if it should answer “Where is my order?”',
        'Press **Approve and connect** within ten minutes.',
        'You are taken back to OpenCart. If the module does not open by itself, press **Back to the module**.',
      ],
    },
    {
      title: 'Show the chat in your store',
      body: [
        'In the module switch on **Show the chat widget on this store**. It is saved by itself.',
        'If you once pasted a widget code into your theme, remove it. While it is there, the assistant does not recognize signed-in customers.',
        'More than one store? Repeat steps 4 and 5 for each of them.',
      ],
    },
  ],
  check: [
    'On this page the store is **Healthy**. **Check connection** tries it at that moment.',
    'Open the chat on your site and ask for the price of one of your products, for example “What is the price of the leather bag?”',
    'If you allowed orders, sign in to the store as a customer and ask “Where is my order?”',
  ],
  turnOff: [
    'The AI assistant stops reading the store right away and no longer recognizes signed-in customers.',
    'You do not have to connect again when you switch it back on. With several stores, you can also switch each one off or on by itself.',
    'The chat still shows on your site. To hide it, switch the chat widget off in the OpenCart module.',
  ],
  remove: [
    'Every OpenCart store is disconnected from this workspace and its connection key is deleted here. Nothing changes in the stores themselves.',
    'Your chats and contacts stay.',
    'Finish it in OpenCart too: under **Extensions → Extensions → Modules** press **Uninstall** beside **{{module}}**. On 4.1, then open **Extensions → Installer** and press **Uninstall**, then **Delete**, on the row of the package. Until then the chat stays on your site.',
  ],
  update: [
    'By itself: while **Update automatically** is on in the module, a new version installs itself. **Check for updates** looks for one at that moment.',
    'By hand on 3.0.5: download the new version from this page and upload it in **Installer**. It replaces the old one.',
    'By hand on 4.1: download the new version from this page, upload it into the folder `extension/{{code}}/` on your server, for example with your hosting panel’s file manager, and extract it there over the old files. Then open the module once.',
    'Do not **Uninstall** the module to update it: that disconnects every store.',
  ],
  hideChat: [
    'In OpenCart open the module and switch off **Show the chat widget on this store** beside that store.',
    'The store stays connected, and you can show the chat again whenever you like.',
  ],
  shopInChat: [
    'Product cards: turn them on in **Widget → Shopping**. When the assistant names one of your products, its picture, price and stock are shown under the answer, with a link to its page.',
    'Add to cart: turn it on in **Widget → Shopping** too. Then open **{{module}}** in OpenCart, turn on **Let visitors add products to their cart from the chat** and press **Save changes**. Finally press **Check connection** on this page. It needs version 1.2.0 of the module or newer.',
    'The visitor picks the options and confirms; the price and the stock are asked of your store at that moment. The product goes into the visitor’s own cart. The assistant adds nothing by itself, and the order is placed and paid in your store as always.',
    'A product that asks for more than its options, such as a file or a date, is ordered on its own page. Its card opens that page.',
    'Discount codes: create the code in OpenCart first, then write the same code in **Widget → Shopping**. We do not check it and do not apply it to the cart: the visitor copies it.',
    'Each of these is there only when your plan includes it.',
  ],
  limits: [
    'Each store is connected on its own. You can connect several OpenCart stores to one workspace.',
    'The assistant only reads. It does not place or cancel orders, give refunds or create coupons.',
    'Order details are given only to a customer who is signed in to your store. A guest buyer cannot get an order’s status in the chat.',
    'Answers about orders also depend on your plan. If it does not include them, this page says **Not in your plan** beside them.',
    'OpenCart does not record separately whether an order is paid, so the assistant can only give the status of the order itself.',
    'OpenCart has no field of its own for a tracking code. When you add to the order’s history, write the code in **Comment** and tick **Notify Customer**: the assistant reads it with the details of that order.',
    'A changed price or stock shows in the answers within about a minute, a new review within 5 minutes and a new category within 10.',
    'Version 4.0 and versions older than 3.0.5 are not supported.',
  ],
  privacy: [
    'Products and orders are not copied. They are read from the store when someone asks.',
    'The name, email and phone number of a signed-in customer come with the chat, so your team knows who is asking.',
    'Only the reviews you approved are read: the rating, the text, the date and the name the buyer typed. Their email is not read.',
    'Passwords and card details are never read. The connection key is encrypted.',
  ],
  problems: [
    {
      title: 'OpenCart says “Invalid file type”',
      body: 'The file was renamed, or it was extracted. Delete the old one from your downloads, download it again and upload that file unchanged.',
    },
    {
      title: 'OpenCart says “Extension already installed” or “File already exist”',
      body: 'The package was uploaded before. If it is not installed yet, press the green **Install** button on its row under **Extensions → Installer**. If you are updating, follow the steps for updating by hand in this guide.',
    },
    {
      title: 'The connect button cannot be pressed',
      body: 'The store’s address does not start with `https://`. For the main store it is in the two `config.php` files of OpenCart (in the main folder and in the admin folder), for other stores under **System → Settings**. Correct it and open the module again. Your hosting company can do this for you.',
    },
    {
      title: 'The connection is not completed',
      body: 'You have ten minutes to approve the connection after you press the button. Sign in to the panel in this browser and start again from the module. If a message mentions the `storage` folder, ask your hosting company to make it writable. If the result page shows `store_already_connected`, the store is connected to another workspace: disconnect it there first.',
    },
    {
      title: 'The store is shown as “Unreachable”',
      body: 'Open your site on a phone that uses mobile data: it has to load and must not be in maintenance mode. In the module, **Assistant enabled** has to be on. If the site is behind Cloudflare or a firewall, allow our requests there. Visitors from other countries must not be blocked either. Finally, press **Check connection** on this page.',
    },
    {
      title: 'It says your site’s address has changed',
      body: 'The site moved to another address, or this is a copy of the store. In the module press **Reconnect** beside that store.',
    },
    {
      title: 'The connection key is not accepted',
      body: 'This usually happens after a backup was restored, or when the server’s clock is more than 5 minutes off. Correct the clock, then press **Reconnect** beside that store in the module.',
    },
    {
      title: 'The chat does not show on the site',
      body: 'In the module, check that the chat widget is on for that store. If you keep a list under **Widget → Domains** in the panel, the store’s domain has to be on it. Then clear the theme’s cache.',
    },
    {
      title: 'The assistant asks a signed-in customer to sign in',
      body: 'Either a widget code you pasted earlier is still in the theme, or the site’s cache shows them the page of a guest. Remove the code, and keep the account pages out of the cache.',
    },
    {
      title: 'The assistant does not answer about orders or reviews',
      body: 'Each has to be on in two places: on this page and in the module (**Read customers’ own orders**, **Read approved reviews**). After switching one on in the module, press **Save changes** there and then **Check connection** here. For orders, the customer also has to be signed in to the store.',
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
      body: 'Yes. In the module switch off **Assistant enabled** and press **Save changes**. The chat leaves the store and the assistant stops reading it. This page may not notice at once: after switching it off or on, press **Check connection** here.',
    },
    {
      title: 'When does the assistant know a new product?',
      body: 'Usually within a minute of publishing it. OpenCart’s products are not copied; the answers come from the store itself.',
    },
    {
      title: 'Do I also have to paste the widget code into my site?',
      body: 'No. The module shows the chat by itself. Do not keep a pasted code beside it.',
    },
  ],
};

export default guide;
