=== WebYar Live Chat ===
Contributors: webyarai
Tags: live chat, chat widget, customer support, ai chatbot, video call
Requires at least: 6.0
Tested up to: 7.2
Requires PHP: 7.4
Stable tag: 1.0.0
License: GPLv2 or later
License URI: https://www.gnu.org/licenses/gpl-2.0.html

Add the WebYar chat to your website and answer visitors live. Connect once, no code.

== Description ==

This plugin puts the WebYar chat on your WordPress site. Visitors write to you from any page, and your team answers from the WebYar panel or its mobile and desktop apps.

* **Connect in a minute.** Paste your workspace ID, and the chat is on your site. No theme editing.
* **Choose the pages.** Show the chat everywhere, only on some pages, or everywhere except some: the home page, the blog, single pages, the WooCommerce shop or checkout, or any address.
* **See that it works.** The settings page asks WebYar whether the chat is live on your site, and says what to change when it is not.
* **Open the chat from anywhere.** Use the chat button block, the shortcode, or link any menu item to `#webyar-chat`.
* **Know who is writing.** If you want, the name and email of signed-in users are filled in for you.
* **Light.** The chat loads after your page and never holds it up.

The color, position and texts of the chat, the working hours and the AI agent are set in your WebYar panel. You need a WebYar account. Live chat is part of the free plan; some features, such as the AI agent and calls, depend on your plan.

The settings are available in English, Persian and Turkish.

= Your store =

This plugin shows the chat. To let the AI agent answer about products and orders, use the WebYar for WooCommerce plugin, which you can download from your WebYar panel. The two work side by side.

== External services ==

This plugin connects your site to WebYar, the service that provides the chat. The chat cannot work without it.

* **On your site's pages**, once you have connected a workspace, the visitor's browser loads the chat from app.webyar.ai and talks to api.webyar.ai. WebYar receives the workspace ID, the address of the page, the visitor's IP address and browser details, and what the visitor writes in the chat. The chat recognizes a returning visitor by an identifier it keeps in a cookie, or in the browser's storage, for up to one year. If you turn on "Fill in the name and email of signed-in users", their name and email are sent with their first message.
* **On the plugin's settings page**, your server asks api.webyar.ai whether the chat is live. It sends the workspace ID and your site's address.

Nothing is sent before you connect a workspace.

Terms of use: https://webyar.ai/terms
Privacy policy: https://webyar.ai/privacy

== Installation ==

1. Install the plugin and activate it. Its settings page opens.
2. In your WebYar panel, open Settings → Setup & Integrations and copy the workspace ID.
3. Paste it in the plugin's settings and press Connect.
4. Open your site. The chat is in the corner.

== Credits ==

The settings page uses the Vazirmatn font for Persian and Arabic text (Copyright 2015 The Vazirmatn Project Authors, SIL Open Font License 1.1, https://github.com/rastikerdar/vazirmatn). It is part of the plugin; nothing is loaded from another site.

== Frequently Asked Questions ==

= Do I need an account? =

Yes. You can create one at https://webyar.ai.

= I do not see the chat. What should I do? =

Open the plugin's settings and press "Check again": it says what is wrong. If everything is fine there, clear the cache of your cache plugin or CDN and open the site in a private window.

= I already pasted the install code in my theme. =

Remove it once the plugin is connected. If both are there, the chat still appears only once.

= How do I open the chat from a menu item? =

In Appearance → Menus (or the navigation block) add a custom link with the address `#webyar-chat`.

= Can a developer decide where the chat appears? =

Yes, with the filter `webyar_live_chat_show`, which receives true or false for the page being shown.

== Screenshots ==

1. The chat is live, and you choose where it appears.
2. The chat on your site, in your colors.

== Changelog ==

= 1.0.0 =
* First release.
