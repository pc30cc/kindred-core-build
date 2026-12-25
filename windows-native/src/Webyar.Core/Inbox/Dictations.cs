namespace Webyar.Core.Inbox;

/// <summary>
/// What the AI is telling visitors right now (say-now). The words stay in the
/// composer until that worked, which takes seconds, so each conversation has
/// one at a time: Send and Enter wait for it. UI thread only.
/// </summary>
public sealed class Dictations
{
    private readonly HashSet<string> _going = [];

    /// <summary>True when the conversation was free and is now this dictation's, until <see cref="End"/>.</summary>
    public bool Begin(string conversationId) => _going.Add(conversationId);

    public void End(string conversationId) => _going.Remove(conversationId);

    public bool Busy(string? conversationId) => conversationId is not null && _going.Contains(conversationId);
}
