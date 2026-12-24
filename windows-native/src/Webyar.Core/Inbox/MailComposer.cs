namespace Webyar.Core.Inbox;

/// <summary>
/// The mailbox has one composer for every thread and for new mail. This keeps
/// what belongs to which draft: a send's result touches the boxes only while
/// they still hold the draft it was for, and the text of a mail that did not go
/// out waits for its thread.
/// </summary>
/// <typeparam name="TDraft">A draft as the page writes it down.</typeparam>
public sealed class MailComposer<TDraft>
    where TDraft : class
{
    private readonly Dictionary<string, TDraft> _unsent = [];

    /// <summary>The draft in the boxes; note it before a send.</summary>
    public int Current { get; private set; }

    /// <summary>Another draft takes the boxes: a thread opened or left, a new mail, a discard.</summary>
    public void Turn() => Current++;

    /// <summary>Whether the boxes still hold the draft noted before a send.</summary>
    public bool Holds(int draft) => draft == Current;

    /// <summary>Keeps a draft that was not sent, for its thread (null for new mail).</summary>
    public void Keep(string? threadId, TDraft draft) => _unsent[threadId ?? string.Empty] = draft;

    /// <summary>The kept draft of a thread, handed back once.</summary>
    public TDraft? Take(string? threadId) => _unsent.Remove(threadId ?? string.Empty, out var draft) ? draft : null;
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
