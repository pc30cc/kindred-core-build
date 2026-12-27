=== WebYar ===
Contributors: webyarai
Tags: live chat, chat widget, customer support, ai chatbot, video call
Requires at least: 6.0
Tested up to: 7.2
Requires PHP: 7.4
Stable tag: 1
License: GPLv2 or later
License URI: https://www.gnu.org/licenses/gpl-2.0.html

Add the WebYar chat to your website and answer visitors live. Connect once, no code.

== Description ==

WebYar is an online chat service for websites. This plugin puts its chat on your WordPress site: visitors write to you from any page, and your team answers from the WebYar panel or its mobile and desktop apps.

* Connect with your Workspace ID, no code.
* Choose the pages that show the chat.
* Open the chat from a button block, a shortcode or a menu link.
* See on the settings page whether the chat is live.
* Settings in English, Persian and Turkish.

You need a WebYar account. Live chat is in the free plan; some features, such as the AI agent and calls, depend on your plan.

Website: https://webyar.ai
Contact: https://webyar.ai/contact

== External services ==

This plugin connects your site to WebYar, the service that provides the chat. The chat cannot work without it.

* **On your site's pages**, once you have connected a workspace, the visitor's browser loads the chat from app.webyar.ai and talks to api.webyar.ai. WebYar receives the workspace ID, the address of the page, the visitor's IP address and browser details, and what the visitor writes in the chat. The chat recognizes a returning visitor by an identifier it keeps in a cookie, or in the browser's storage, for up to one year. If you turn on "Fill in the name and email of signed-in users", their name and email are sent with their first message.
* **On each page view with the chat, even if the visitor never opens it**, WebYar also receives the page's title, the address the visitor came from and its campaign (utm) tags, and the browser's language and type of device. It records the pages visited and shows your team who is online. You can switch visitor tracking off in the WebYar panel, under Widget → Behavior.
* **On the plugin's settings page**, your server asks api.webyar.ai whether the chat is live. It sends the workspace ID and your site's address.

Nothing is sent before you connect a workspace.

Terms of use: https://webyar.ai/terms
Privacy policy: https://webyar.ai/privacy

== Installation ==

1. Install the plugin and activate it. Its settings page opens.
2. In your WebYar panel, open Widget → Install and copy the Workspace ID.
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

== Screenshots ==

1. The chat is live, and you choose where it appears.
2. The chat on your site, in your colors.

== Changelog ==

= 1 =
* First release.
