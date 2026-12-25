using Webyar.App.ViewModels;
using Webyar.Core.Inbox;
using Webyar.Core.Localization;
using Webyar.Core.Sync;

namespace Webyar.App.Services;

/// <summary>What sending a message again takes: where it goes, who it is for (to name it in a notice) and its own file.</summary>
public sealed record OutgoingMessage(string WorkspaceId, string To, (string Name, string Mime, byte[] Data)? File);

/// <summary>How a mail is written: in answer to the open thread, passing it on, or new.</summary>
public enum ComposeMode { Reply, ReplyAll, Forward, New }

/// <summary>What was in the mailbox's composer when Send was pressed. The body is as the box had it, a forward's quoted message included.</summary>
public sealed record MailDraft(ComposeMode Mode, string To, string Subject, string Body, string? ForwardPrefill);

/// <summary>
/// The operator's messages the server does not have yet, for the session: a
/// page left while one is on its way, and the page opened next, see the same
/// ones. Used on the UI thread.
/// </summary>
public static class Unsent
{
    /// <summary>Replies to visitors, by conversation id.</summary>
    public static readonly SendBook<MessageItem, OutgoingMessage> Replies = new();

    /// <summary>Messages to colleagues, by <see cref="TeamChat"/>.</summary>
    public static readonly SendBook<TeamMessageItem, OutgoingMessage> Team = new();

    /// <summary>What is typed to a colleague and not sent, by <see cref="TeamChat"/>.</summary>
    public static readonly Drafts TeamDrafts = new();

    /// <summary>Internal notes written and not added yet, by conversation id.</summary>
    public static readonly Drafts NoteDrafts = new();

    /// <summary>Words for the AI to tell a visitor that failed after the conversation was left, by conversation id.</summary>
    public static readonly Drafts Dictated = new();

    /// <summary>Mails written and not sent when their composer, or the mailbox, was left, or refused after that.</summary>
    public static readonly UnsentMail<MailDraft> Mails = new();

    /// <summary>What such a mail's notification said, by workspace, for the mailbox to say when it is opened next.</summary>
    public static readonly Drafts MailNotices = new();

    /// <summary>The same colleague in two workspaces is two chats.</summary>
    public static string TeamChat(string workspaceId, string peerId) => $"{workspaceId}:{peerId}";

    /// <summary>Sign-out, or another account.</summary>
    public static void Clear()
    {
        Replies.Clear();
        Team.Clear();
        TeamDrafts.Clear();
        NoteDrafts.Clear();
        Dictated.Clear();
        Mails.Clear();
        MailNotices.Clear();
    }

    /// <summary>A message that was not sent, for a notice shown while another chat is open.</summary>
    public static string Notice(OutgoingMessage send, Exception error, Strings s) =>
        $"{s.Get("sendFailedTo", "name", send.To)} — {ErrorText.For(error, s)}";

    /// <summary>A message that was not sent after its page was left: a Windows notification says so and leads back to it.</summary>
    public static void Notify(OutgoingMessage send, Exception error, string opens, string id)
    {
        var s = AppHost.Current.Strings;
        Notify(s.Get("sendFailedTo", "name", send.To), ErrorText.For(error, s), send.WorkspaceId, opens, id);
    }

    /// <summary>A mail that was not sent after the mailbox was left: a Windows notification says so, and so does the mailbox when it is opened next.</summary>
    public static void NotifyMail(string workspaceId, string failed, string why, string kept)
    {
        MailNotices.Keep(workspaceId, $"{failed} — {why}\n{kept}");
        Notify(failed, $"{why}\n{kept}", workspaceId, "page", "email");
    }

    private static void Notify(string title, string body, string workspaceId, string opens, string id)
    {
        var host = AppHost.Current;
        if (!host.Settings.Notifications) return;
        host.Notifier.Show(title, body, rtl: host.Strings.IsRightToLeft, silent: !host.Settings.NotificationSound,
            new Dictionary<string, string> { [opens] = id, ["workspace"] = workspaceId });
    }
}
