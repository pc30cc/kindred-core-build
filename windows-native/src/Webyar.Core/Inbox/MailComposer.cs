namespace Webyar.Core.Inbox;

/// <summary>
/// The mailbox has one composer for every thread and for new mail. This keeps
/// what belongs to which draft: a send's result touches the boxes only while
/// they still hold the draft it was for.
/// </summary>
public sealed class MailComposer
{
    /// <summary>The draft in the boxes; note it before a send.</summary>
    public int Current { get; private set; }

    /// <summary>Another draft takes the boxes: a thread opened or left, a new mail, a discard, the page left.</summary>
    public void Turn() => Current++;

    /// <summary>Whether the boxes still hold the draft noted before a send.</summary>
    public bool Holds(int draft) => draft == Current;
}

/// <summary>
/// The mails that did not go out, each for its thread in its workspace (null
/// for new mail). They are the session's, not a page's: the mailbox opened
/// next hands them back.
/// </summary>
/// <typeparam name="TDraft">A draft as the page writes it down.</typeparam>
public sealed class UnsentMail<TDraft>
    where TDraft : class
{
    private readonly List<(string Workspace, string? Thread, TDraft Draft)> _drafts = [];

    /// <summary>Keeps a draft that was not sent. One already waiting for the same thread stays too.</summary>
    public void Keep(string workspaceId, string? threadId, TDraft draft) => _drafts.Add((workspaceId, threadId, draft));

    /// <summary>The draft waiting longest for a thread, handed back once.</summary>
    public TDraft? Take(string workspaceId, string? threadId)
    {
        var i = _drafts.FindIndex(d => d.Workspace == workspaceId && d.Thread == threadId);
        if (i < 0) return null;
        var draft = _drafts[i].Draft;
        _drafts.RemoveAt(i);
        return draft;
    }

    /// <summary>Sign-out: nothing one operator wrote is there for the next.</summary>
    public void Clear() => _drafts.Clear();
}

public static class MailDraftText
{
    /// <summary>
    /// What stays in the box once <paramref name="sent"/> has gone out: only
    /// what was written after it while the mail was on its way, or the whole
    /// text when it was rewritten.
    /// </summary>
    public static string AfterSend(string sent, string now)
    {
        if (sent.StartsWith(now, StringComparison.Ordinal)) return string.Empty;
        return now.StartsWith(sent, StringComparison.Ordinal) ? now[sent.Length..] : now;
    }
}
