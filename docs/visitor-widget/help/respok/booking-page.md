---
status: draft
locale: en
title: A button that opens your booking page
category: Chat widget
slug: widget-booking-page
excerpt: Let visitors book a time with you from the chat widget. The button opens your own booking page, or asks for a callback or a chat while you have none.
---

One of your quick topics can open the page where people book a time with you. The widget has no calendar of its own: it opens the page you already use.

## Where it is

**Widget → Appearance**, in the box **Widget template**, under **Quick topics**. Your plan needs **Quick topics in the widget** and **A "Book a time" button in the widget**.

## Step by step

1. Add a topic, for example “Book a call”, and choose **Books a time**.
2. Write the address of your booking page in **Booking link**, below the topics. It starts with `https://`.
3. No booking page? Leave the link empty. With **Calls from the chat** on in **Widget → Behavior** and callback requests offered, the button then asks for a callback. See “Calls and callback requests from the chat”. Otherwise it starts a conversation: if you have departments, choose the one that gets these conversations, or **No particular department** for the whole team.
4. Write a second label for the time without a link, such as “Ask for a time”.
5. Check the **Live preview**. Changes save by themselves.

## What visitors see

With a link, your booking page opens in a new tab and nothing is sent to the chat. Without a link, and with callback requests offered, the button keeps its first label and opens the callback form of your call center. Without either, the button shows its second label and starts a conversation with the department you chose, or with your team.

## Limits

- One link serves every topic that books a time.
- While your team is offline, the home screen of the **Simple** template shows no topics, and so not this button. The **Familiar** template keeps it, and so does the **Classic** one with **Topics on the home screen** on.
- We do not see what happens on your booking page. A booked time is not written in the chat or on the contact.
- The address must start with `https://` and have at most 300 characters.

## Common questions

**Which booking services can I use?** Any that gives you a page with its own `https://` address.

**Can I have two booking pages?** The booking link is one for the whole widget. For the second page make a topic with **Opens a page**.
