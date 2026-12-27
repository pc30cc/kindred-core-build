---
status: draft
locale: en
title: Turn the new widget features on for a plan
category: Platform administration
slug: plan-widget-features
excerpt: For Super Admins. Each new feature of the chat widget has its own switch in every plan, and all of them are off until you turn them on.
---

Each new feature of the chat widget is a switch of its own in each plan. All twenty-six are off until you turn them on. Two of them, for emails to visitors, are not in the list while the platform sends visitors no such emails. No price or limit of a plan changes with them.

## Where it is

**Super Admin → Plans**. In the tab **Plans**, press the pencil on the plan's card and choose **New widget and chat features** in the list at the side.

## Step by step

1. Turn on what this plan should have. Under each switch you can read what it does and what else it needs.
2. Press **Update plan**.
3. Repeat it for every other plan that should have the features.

Workspaces of the plan can use them from their next page load, and so can their visitors.

## The switches

### On the home screen

- **Widget Home Cards**
- **Quick Topics in the Widget**: the **Classic** and **Simple** templates show topics that start a conversation even without this switch.
- **"Book a Time" Button**: needs **Quick Topics in the Widget**.
- **Search in the Widget's Help**: works at once. Only the **Familiar** template needs it.

### While visitors wait

- **Estimated Reply Time**
- **Place in the Queue**: the **Classic** template shows it even without this switch.

### Forms, flows and tickets

- **Widget Forms**: a file field also needs **Widget File Attachments**.
- **Guided Conversation Flows**: a form step needs **Widget Forms**, and an AI step needs **AI Assistant**. A ticket step needs **Visitor Tickets**. Something must start a flow: a topic, a contact card or a smart action.
- **Visitor Tickets**: needs the chat itself, the module **Chat**.

### During and after a chat

- **Chat Menu**: the **Classic** and **Simple** templates have a menu even without this switch. For the language in the menu the plan also needs **Widget in Several Languages**.
- **Chat in a Separate Window**
- **"End Chat" Button**
- **Print or Save the Chat**
- **Look of the Rating**: without it visitors rate with the template's own look.
- **Chat Transcript by E-mail**: for emails to visitors, not in the list now.
- **Rating Reminder by E-mail**: for emails to visitors, not in the list now. It needs **AI Assistant**.

### Calls

- **Calls from the Chat**: needs the module **Call Center**, and the call center's widget on the same page of the site.
- **Screen Sharing in Calls**: needs the module **Voice & Video**. It works only while **Screen share** is on in **Super Admin → Call Center → Features**.

### Online store

- **Product Cards in the Chat**: needs **Commerce Integrations**, **Commerce — Product Catalog** and **AI Assistant**.
- **Add to Cart from the Chat**: needs **Product Cards in the Chat**.
- **Discount Codes in the Chat**: without **AI Assistant** only operators send codes.

### Languages

- **Widget in Several Languages**
- **Content in Several Languages**: for languages beyond English, Persian and Turkish it needs **Widget in Several Languages**. Translating with AI needs **AI Assistant**.
- **AI Message Translation**: needs **AI Assistant**.
- **AI Answers in Every Visitor Language**: needs **AI Assistant**.
- **Reply E-mail in the Visitor's Language**

## Publish the languages

The switches of the languages do nothing until you publish languages. Go to **Super Admin → Widget Settings → Widget templates**, to the box **Visitor languages**.

1. Look at a language with **See it**, then set it to **Published**. **Preview** shows it only to you.
2. Put the languages in order and press **Save**. Keep English, Persian and Turkish in the list, or visitors who read the widget in one of them get another language.
3. For the email, turn on **Mail visitors in their widget's language** in the box **Reply email in the visitor's language**.

English, Persian and Turkish were written by hand. The other 17 languages are machine translations. Let a native speaker read one before you publish it.

## What workspaces do themselves

Most features need something from the workspace too: a card, a topic, a form or a switch of its own. Tickets have theirs in **Widget → Tickets**, the menu, the window, the end of a chat, the PDF and the rating in **Widget → Chat tools**, calls and screen sharing in **Widget → Behavior**. The help search, the languages of the widget and the language of the reply email need nothing.

## Limits

- The list of languages is for the whole platform, not for one plan.
- The add to cart, and the price on WooCommerce cards, need a version of the store plugin that may not be out yet. The workspace sees that under its store.
- **AI Message Translation**, **AI Answers in Every Visitor Language** and translating with AI use the workspace's AI credit.

## Common questions

**How do I take a feature away?** Turn off the same switch. From their next page load visitors have only what the template shows without it. What the workspaces made is kept and comes back when you turn the switch on again.

**Can one workspace have a feature that its plan does not have?** Not on its own: **Force on** is there for modules and channels only. Make another plan with **Create plan**, turn on **Hidden from users**, give it what the workspace has now and the switches you want, and put the workspace on it in the tab **Assign**. The workspace is then on it until the end date you choose there, and what is left of a period already paid for is not given back.

**Who sees that a plan lacks a feature?** The owner and admins of the workspace, where the feature would be set up, and only while a plan that can be bought has it. When no plan has it, nothing is offered. Visitors never see it.
