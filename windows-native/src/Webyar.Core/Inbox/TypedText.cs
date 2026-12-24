using System.Globalization;

namespace Webyar.Core.Inbox;

/// <summary>
/// What the operator typed, as it is sent. A Windows text box puts a bare
/// carriage return between lines, which the web panel does not draw as a line
/// break, so everything written here leaves with the line feeds the other apps
/// send and without the blanks around it.
/// </summary>
public static class TypedText
{
    public static string Clean(string? typed) =>
        (typed ?? string.Empty).Replace("\r\n", "\n").Replace('\r', '\n').Trim();

    /// <summary>
    /// What stays in the box once <paramref name="sent"/>, the words it held,
    /// went out: whatever was added after them is the next message. Words
    /// changed since stay whole: which of them went is the operator's to tell.
    /// </summary>
    public static string Since(string sent, string? typed)
    {
        var now = Clean(typed);
        if (sent.Length == 0 || !now.StartsWith(sent, StringComparison.Ordinal)) return typed ?? string.Empty;
        var rest = now[sent.Length..];
        // "Monday" that became "Mondays" was changed, not added to.
        if (rest.Length > 0 && ContinuesWord(rest[0])) return typed ?? string.Empty;
        return rest.TrimStart();
    }

    /// <summary>Letters and digits, and what joins to the letter before it: a vowel mark, the zero-width non-joiner.</summary>
    private static bool ContinuesWord(char c) =>
        char.IsLetterOrDigit(c) || char.GetUnicodeCategory(c) is UnicodeCategory.NonSpacingMark or UnicodeCategory.Format;
}
