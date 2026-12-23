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
}
