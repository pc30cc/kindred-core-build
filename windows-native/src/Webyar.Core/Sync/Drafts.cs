namespace Webyar.Core.Sync;

/// <summary>
/// What is typed and not sent yet, kept with the chat it is meant for as long
/// as the operator is signed in: another chat never shows it, and coming back
/// does. UI thread only.
/// </summary>
public sealed class Drafts
{
    private readonly Dictionary<string, string> _texts = [];

    /// <summary>The box of this chat as it is now; an empty one leaves nothing behind.</summary>
    public void Keep(string chat, string text)
    {
        if (string.IsNullOrWhiteSpace(text)) _texts.Remove(chat);
        else _texts[chat] = text;
    }

    public string Of(string chat) => _texts.GetValueOrDefault(chat, string.Empty);

    /// <summary>Sign-out: nothing one operator typed is there for the next.</summary>
    public void Clear() => _texts.Clear();
}
