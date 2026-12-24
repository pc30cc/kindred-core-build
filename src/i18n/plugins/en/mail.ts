/**
 * The mailbox plugins (Gmail, Yahoo Mail) and what their connection panel
 * says (`mailbox`: the same for both). Mounted in `plugins`.
 */
export const pluginsMailEn = {
  gmail: {
    name: 'Gmail',
    description: 'Read your Gmail in the panel’s Email Inbox and reply from your own address. Your emails stay in Gmail.',
    connect: 'Connect with Google',
    /** The two things to get right on the sign-in page, beside the button that leads there. */
    beforeConnect: {
      mailbox: 'Sign in with the Gmail address your customers write to. Your replies are sent from it.',
      permissions: 'Google asks for two permissions: reading your emails and sending them. Tick both; without them the mailbox is not connected.',
    },
    /** What disconnecting ends, and what stays. */
    afterDisconnect: {
      stops: 'This mailbox leaves the Email Inbox: its emails are no longer read or answered here.',
      access: 'Our access to your Gmail is deleted.',
      kept: 'Your emails stay in Gmail. Nothing there is deleted or moved.',
    },
  },
  yahoomail: {
    name: 'Yahoo Mail',
    description: 'Read your Yahoo Mail in the panel’s Email Inbox and reply from your own address.',
    connect: 'Connect with Yahoo',
    beforeConnect: {
      mailbox: 'Sign in with the Yahoo address your customers write to. Your replies are sent from it.',
      permissions: 'Yahoo asks you to allow reading and sending emails. Press **Agree**; without it the mailbox is not connected.',
    },
    afterDisconnect: {
      stops: 'This mailbox leaves the Email Inbox: its emails are no longer read or answered here, and no new ones are copied.',
      access: 'Our access to your Yahoo Mail is deleted.',
      kept: 'Your emails stay at Yahoo. The copies already made here are kept too, and their attachments still count toward your plan’s storage.',
    },
  },
  mailbox: {
    openInbox: 'Open Email Inbox',
    reconnect: 'Reconnect',
    reconnectHint: 'On the sign-in page, choose the same mailbox again.',
    /** On the Email page, about a mailbox that was open there. */
    wasDisconnected: 'It was disconnected from this workspace. Connect it again to read and answer your emails here.',
    disconnect: 'Disconnect',
    disconnectTitle: 'Disconnect {{name}}?',
    disconnectBody: 'To use it here again, you will have to connect it again.',
    switchOffInstead: 'If you only want to stop it for a while, switch it off instead.',
    cancel: 'Stay connected',
    disconnected: '{{name}} was disconnected.',
  },
};
