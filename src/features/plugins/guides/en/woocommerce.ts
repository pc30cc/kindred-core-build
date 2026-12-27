import type { PluginGuide } from '../types';

const guide: PluginGuide = {
  benefits: [
    {
      title: 'Answers from your real products',
      body: 'The AI assistant finds the product and answers about price, stock, color, size and buyers’ reviews, with a link to it.',
    },
    {
      title: '“Where is my order?” answered at once',
      body: 'A customer signed in to your store gets the status of their order, and its tracking code if there is one, right in the chat.',
    },
    {
      title: 'Chat on your store, no code',
      body: 'The plugin shows the chat widget in the store by itself and recognizes customers who are signed in.',
    },
    {
      title: 'It only reads, and you decide what',
      body: 'You choose what the assistant may read. It never changes a product or an order.',
    },
  ],
  requirements: [
    'WordPress 6.0, WooCommerce 8.0 and PHP 7.4 or newer, with WooCommerce active.',
    'The site opens with `https://`. In WordPress, under **Settings → General**, **WordPress Address** and **Site Address** are the same.',
    'Permalinks are not set to **Plain** (**Settings → Permalinks**).',
    'WordPress runs on the domain or on a subdomain. A folder such as `example.com/shop` does not work.',
    'You are a WordPress administrator, and signed in to {{brand}} in this browser as the owner or an admin of this workspace.',
  ],
  steps: [
    {
      title: 'Download the WordPress plugin',
      body: ['Do not open the file. It is uploaded to WordPress as it is, as a `zip` file.'],
      slot: 'download',
    },
    {
      title: 'Install and activate it in WordPress',
      body: [
        'In the WordPress admin open **Plugins → Add Plugin → Upload Plugin** (in older versions: **Add New**).',
        'Choose the file, press **Install Now** and then **Activate Plugin**.',
      ],
    },
    {
      title: 'Give the plugin this panel’s address',
      body: [
        'Open **{{label}}** in the side menu of WordPress.',
        'Copy the address `{{appUrl}}` and paste it into **{{label}} URL**.',
        'Leave **Advanced settings** as they are.',
      ],
      slot: 'address',
    },
    {
      title: 'Connect the store',
      body: [
        'Press **Connect to {{label}}**. The approval page of {{brand}} opens.',
        'Choose this workspace and decide what the assistant may read. **Orders** and **Shipment tracking** are off at first: switch them on if it should answer “Where is my order?”',
        'Press **Approve and connect** within ten minutes.',
        'You are taken back to WordPress, which now says **Store connected**.',
      ],
    },
    {
      title: 'Show the chat in your store',
      body: [
        'On the same WordPress page tick **Show the chat widget in the store** and press **Save**.',
        'If you once pasted a widget code into your theme, remove it. While it is there, the assistant does not recognize signed-in customers.',
      ],
    },
    {
      title: 'Wait while your products are read',
      body: [
        'Come back to this page. Your products are read for the first time, and you see how many there are.',
        'A large store takes longer. Until this is finished, the assistant cannot answer questions about your products or orders.',
      ],
    },
  ],
  check: [
    'On this page the store is **Healthy** and the number of products is shown.',
    'Open the chat on your site and ask for the price or the stock of a product.',
    'If you allowed orders, sign in to the store as a customer and ask “Where is my order?”',
  ],
  turnOff: [
    'The AI assistant stops reading the store right away and no longer recognizes signed-in customers.',
    'The connection, the settings and the products already read stay. When you switch it on, the products are read again.',
    'The chat still shows on your site. To hide it, untick the chat widget in WordPress.',
  ],
  remove: [
    'The store is disconnected; its connection key and the products copied here are deleted. Nothing changes in the store itself.',
    'Your chats and contacts stay.',
    'Finish it in WordPress too: open **{{label}}**, press **Disconnect**, then deactivate and delete the plugin. Until then the chat stays on your site.',
  ],
  update: [
    'By itself: on the Plugins page of WordPress, press **Enable auto-updates** for this plugin.',
    'By hand: download the new version from this page, upload it in WordPress as you did the first time and press **Replace current with uploaded**. The connection and the settings stay.',
  ],
  hideChat: [
    'In WordPress open **{{label}}**, untick **Show the chat widget in the store** and press **Save**.',
    'The store stays connected, and you can show the chat again whenever you like.',
  ],
  shopInChat: [
    'Product cards: turn them on in **Widget → Shopping**. When the assistant names one of your products, its picture, price and stock are shown under the answer, with a link to its page. The price needs version 1.3.0 of the plugin or newer: with an older one the card has none.',
    'Add to cart: turn it on in **Widget → Shopping** too. Then open **{{label}}** in WordPress, tick **Let visitors add products to their cart from the chat** and press **Save**. Finally press **Check connection** on this page. It needs version 1.3.0 of the plugin or newer.',
    'The visitor picks the options and confirms; the price and the stock are asked of your store at that moment. The product goes into the visitor’s own cart. The assistant adds nothing by itself, and the order is placed and paid in your store as always.',
    'A product that asks for more than its options, such as a text or a file, is ordered on its own page. Its card opens that page.',
    'Discount codes: create the code in WooCommerce first, then write the same code in **Widget → Shopping**. We do not check it and do not apply it to the cart: the visitor copies it.',
    'Each of these is there only when your plan includes it.',
  ],
  limits: [
    'A workspace holds one WooCommerce store. If you connect another store, it takes the place of the first.',
    'The assistant only reads. It does not place or cancel orders, give refunds or create coupons.',
    'Order details are given only to a customer who is signed in to your store. A guest buyer cannot get an order’s status in the chat.',
    'Answers about orders also depend on your plan. If it does not include them, this page says **Not in your plan** beside them.',
    'Tracking codes are read from the WooCommerce Shipment Tracking plugin or one compatible with it. A code written only in an order note is not read.',
    'Unpublished products and coupon codes are not read.',
    'A change of price, stock or product usually arrives quickly. Besides that, we read the changes every 15 minutes.',
    'On a WordPress network with several sites, activate the plugin on each site separately.',
  ],
  privacy: [
    'The details of your published products are copied here so that the assistant answers quickly. They are deleted when you disconnect.',
    'Orders are not copied. When a customer asks about their own order, it is read from the store at that moment.',
    'The name, email and phone number of a signed-in customer come with the chat, so your team knows who is asking.',
    'WordPress passwords and card details are never read. The connection key is encrypted.',
  ],
  problems: [
    {
      title: 'WordPress says the connection request was rejected (code 400)',
      body: 'Check three things: the address field says exactly `{{appUrl}}`, the site opens with `https://`, and **WordPress Address** and **Site Address** are the same in WordPress. Then connect again.',
    },
    {
      title: 'WordPress says “Could not connect”',
      body: 'Your site’s server cannot reach us. Ask your hosting company to allow outgoing connections to `{{appUrl}}`.',
    },
    {
      title: 'The approval page does not open, or it has expired',
      body: 'First sign in to the panel in this browser. Then press the connect button in WordPress again and approve within ten minutes.',
    },
    {
      title: 'WordPress says the connection confirmation was rejected',
      body: 'Press the connect button once more. If it is rejected again, this store is connected to another workspace, and a store works in one workspace only. In that workspace, press **Disconnect** on the page of this plugin, then connect again from WordPress.',
    },
    {
      title: 'The store is shown as “Unreachable”',
      body: 'Open your site on a phone that uses mobile data: it has to load. Then add `/wp-json/` to the end of your site’s address and open it in a browser: you should see a page full of text that looks like code. If something else comes up, a security plugin, Cloudflare or maintenance mode is blocking us: allow that address there. Visitors from other countries must not be blocked either. Finally, press **Check connection** on this page.',
    },
    {
      title: 'The store is shown as “Plugin not active”, though the plugin is active',
      body: 'WordPress does not find our plugin’s address. In WordPress open **Settings → Permalinks**, choose anything but **Plain** and press **Save Changes**. If another option is chosen already, just save. Then press **Check connection** on this page. If nothing changes, a security plugin or your hosting company may be blocking `/wp-json/`: that address has to be open.',
    },
    {
      title: 'The store’s connection key is not accepted',
      body: 'This usually happens after a backup was restored or the site was moved, or when the server’s clock is more than 5 minutes off. Correct the clock, then press **Disconnect** in WordPress and connect again.',
    },
    {
      title: 'The chat does not show on the site',
      body: 'Check that the widget box is ticked and saved in WordPress. If you keep a list under **Widget → Domains** in the panel, the store’s domain has to be on it. Then clear the site’s cache.',
    },
    {
      title: 'The assistant asks a signed-in customer to sign in',
      body: 'Either a widget code you pasted earlier is still in the theme, or the site’s cache shows them the page of a guest. Remove the code, and keep the account pages out of the cache.',
    },
    {
      title: 'The assistant does not answer about orders',
      body: 'Check three things: **Orders** is switched on here, it is not marked **Not in your plan**, and the customer is signed in to your store. For tracking codes, **Shipment tracking** has to be on too.',
    },
    {
      title: 'The assistant does not know a new product',
      body: 'Check that the product is published. Then press **Sync now** on this page and wait until it is finished.',
    },
  ],
  faq: [
    {
      title: 'Do I also have to paste the widget code into my site?',
      body: 'No. The plugin shows the chat by itself. Do not keep a pasted code beside it.',
    },
    {
      title: 'Can someone see another customer’s order?',
      body: 'No. Only a customer who is signed in to your store hears about their own order. Typing an order number, an email or a phone number in the chat is not enough.',
    },
    {
      title: 'Can I connect several WooCommerce stores?',
      body: 'One in each workspace. Connect the other store to another workspace.',
    },
    {
      title: 'What if I deactivate or delete the plugin in WordPress?',
      body: 'The chat leaves your site, but the store stays connected here and is shown as “Plugin not active” after a while. Disconnect first, then delete the plugin.',
    },
    {
      title: 'Does the plugin slow down my checkout?',
      body: 'No. Your store’s server never waits for us while someone is paying. Product changes are sent in the background, and the chat widget loads separately from the page.',
    },
  ],
};

export default guide;
