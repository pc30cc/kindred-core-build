using System.Text;

namespace Webyar.Core.Inbox;

/// <summary>How the e-mail reader's page reaches its WebView2.</summary>
public static class MailPage
{
    /// <summary>
    /// NavigateToString refuses a page over 2 MB (2 × 1024 × 1024 bytes). The
    /// mark is half of that, so the page still fits when it is counted as
    /// UTF-16 or carried base64-encoded.
    /// </summary>
    public const int MaxInlineBytes = 1024 * 1024;

    /// <summary>
    /// Whether the page can be handed over as a string. A longer one (a long
    /// thread that quotes itself, pictures embedded in the mail) is answered as
    /// a document instead, so its size never keeps a thread from opening.
    /// </summary>
    public static bool FitsInline(string html) =>
        html.Length <= MaxInlineBytes && Encoding.UTF8.GetByteCount(html) <= MaxInlineBytes;
}
