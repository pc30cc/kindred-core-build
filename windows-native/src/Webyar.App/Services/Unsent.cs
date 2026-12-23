using Webyar.App.ViewModels;
using Webyar.Core.Inbox;
using Webyar.Core.Localization;
using Webyar.Core.Sync;

namespace Webyar.App.Services;

/// <summary>What sending a message again takes: where it goes, who it is for (to name it in a notice) and its own file.</summary>
public sealed record OutgoingMessage(string WorkspaceId, string To, (string Name, string Mime, byte[] Data)? File);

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
    }

    /// <summary>A message that was not sent, for a notice shown while another chat is open.</summary>
    public static string Notice(OutgoingMessage send, Exception error, Strings s) =>
        $"{s.Get("sendFailedTo", "name", send.To)} — {ErrorText.For(error, s)}";

    /// <summary>A message that was not sent after its page was left: a Windows notification says so and leads back to it.</summary>
    public static void Notify(OutgoingMessage send, Exception error, string opens, string id)
    {
        var host = AppHost.Current;
        if (!host.Settings.Notifications) return;
        var s = host.Strings;
        host.Notifier.Show(s.Get("sendFailedTo", "name", send.To), ErrorText.For(error, s), rtl: s.IsRightToLeft, silent: !host.Settings.NotificationSound,
            new Dictionary<string, string> { [opens] = id, ["workspace"] = send.WorkspaceId });
    }
}
