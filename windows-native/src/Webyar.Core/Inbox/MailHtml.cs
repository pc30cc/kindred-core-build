using System.Net;
using System.Text;
using System.Text.RegularExpressions;

namespace Webyar.Core.Inbox;

/// <summary>
/// A received e-mail's HTML with everything that is not drawing taken out,
/// as Android's EmailReader.sanitize does: no scripts, frames, plugins,
/// forms, <c>&lt;meta&gt;</c> or <c>&lt;base&gt;</c>, no event attributes and
/// no <c>javascript:</c> links. Scripts are off in the reader's WebView2, so
/// this is the second fence: it keeps a mail from bringing a form, a frame
/// onto some other page, or a <c>&lt;meta refresh&gt;</c> that navigates on
/// its own. Styles and pictures stay.
///
/// Every step reads the mail once, whatever is in it: a mail comes from
/// anyone and may be long, and it is read before the page is drawn. So no
/// pattern here looks for an end that may be missing: a tag's <c>&gt;</c> is
/// there once <see cref="Close"/> has run, and an element's closing tag is
/// looked for by <see cref="DropBlocks"/>.
/// </summary>
public static partial class MailHtml
{
    /// <summary>Elements that go with everything inside them.</summary>
    private static readonly string[] NotDrawn =
        ["script", "iframe", "frameset", "frame", "object", "applet", "noembed", "textarea", "select", "template", "title", "noscript"];

    /// <summary>Elements whose content is no part of the words of a mail.</summary>
    private static readonly string[] NotText = ["script", "style", "head"];

    [GeneratedRegex(@"</?(script|iframe|frameset|frame|object|applet|embed|meta|base|link|form|input|button|textarea|select|option|html|head|body|title|xmp|plaintext|noscript|portal)\b[^>]*>", RegexOptions.IgnoreCase)]
    private static partial Regex DropTag();

    [GeneratedRegex(@"<!doctype[^>]*>", RegexOptions.IgnoreCase)]
    private static partial Regex Doctype();

    // Several in a row count as one: a quoted value may have the next attribute right behind it.
    [GeneratedRegex(@"([\s/]|(?<=[^=\s][""']))(on[a-z]+\s*=\s*(""[^""]*""|'[^']*'|[^\s>]+))+", RegexOptions.IgnoreCase)]
    private static partial Regex EventAttribute();

    [GeneratedRegex(@"(href|src|action|formaction|xlink:href)\s*=\s*(""\s*(javascript|vbscript|data:text/html)[^""]*""?|'\s*(javascript|vbscript|data:text/html)[^']*'?|(javascript|vbscript|data:text/html)[^\s>]*)", RegexOptions.IgnoreCase)]
    private static partial Regex ScriptUrl();

    [GeneratedRegex(@"<style\b", RegexOptions.IgnoreCase)]
    private static partial Regex StyleOpen();

    [GeneratedRegex(@"<br\s*/?>|</(p|div|tr|li|h[1-6]|blockquote)\s*>", RegexOptions.IgnoreCase)]
    private static partial Regex LineBreaks();

    [GeneratedRegex(@"<[^>]+>")]
    private static partial Regex Tags();

    [GeneratedRegex(@"\n{3,}")]
    private static partial Regex BlankRuns();

    public static string Sanitize(string html)
    {
        var output = Close(html ?? string.Empty);
        output = Close(CutOpenStyle(DropBlocks(output, NotDrawn)));
        output = Remove(Doctype(), output);
        output = Remove(DropTag(), output);
        output = Remove(EventAttribute(), output);
        output = ScriptUrl().Replace(output, m => $"{m.Groups[1].Value}=\"#\"");
        // What was taken out may have held the end of what is left.
        return Close(CutOpenStyle(output));
    }

    /// <summary>The words of a mail that has only HTML: its tags out, a line for each block.</summary>
    public static string ToText(string html)
    {
        var text = DropBlocks(html ?? string.Empty, NotText);
        text = LineBreaks().Replace(text, "\n");
        // After the last ">" there is no tag left to end.
        var end = text.LastIndexOf('>') + 1;
        text = WebUtility.HtmlDecode(Tags().Replace(text[..end], string.Empty) + text[end..]).Replace('\u00a0', ' ');
        text = string.Join('\n', text.Replace("\r", string.Empty).Split('\n').Select(l => l.TrimEnd()));
        return BlankRuns().Replace(text, "\n\n").Trim();
    }

    /// <summary>
    /// A mail cut off mid-way does not take the rest of the page with it: an
    /// open comment is closed, and a tag with no end is dropped, as a
    /// browser drops one at the end of a page.
    /// </summary>
    private static string Close(string html)
    {
        if (html.LastIndexOf("<!--", StringComparison.Ordinal) > html.LastIndexOf("-->", StringComparison.Ordinal)) return html + "-->";
        for (var i = html.LastIndexOf('>') + 1; (i = html.IndexOf('<', i)) >= 0; i++)
            if (i + 1 < html.Length && (char.IsAsciiLetter(html[i + 1]) || html[i + 1] is '/' or '!' or '?')) return html[..i];
        return html;
    }

    /// <summary>A style sheet with no end would read the rest of the page as CSS: it is cut.</summary>
    private static string CutOpenStyle(string html)
    {
        var ended = Math.Max(0, html.LastIndexOf("</style", StringComparison.OrdinalIgnoreCase));
        return StyleOpen().Match(html, ended) is { Success: true } open ? html[..open.Index] : html;
    }

    /// <summary>
    /// Takes out each of <paramref name="names"/> from its opening tag to its
    /// own closing one. An element nothing closes keeps its place, and its
    /// name is not looked for again.
    /// </summary>
    private static string DropBlocks(string html, string[] names)
    {
        var left = new HashSet<string>(names, StringComparer.OrdinalIgnoreCase);
        var kept = new StringBuilder();
        var from = 0;
        for (var at = 0; left.Count > 0 && (at = html.IndexOf('<', at)) >= 0;)
        {
            var nameEnd = ++at;
            while (nameEnd < html.Length && char.IsAsciiLetter(html[nameEnd])) nameEnd++;
            if (nameEnd < html.Length && (char.IsLetterOrDigit(html[nameEnd]) || html[nameEnd] == '_')) continue;
            // Longer than any of them: no name to look up.
            if (nameEnd - at is 0 or > 10) continue;
            var name = html[at..nameEnd];
            if (!left.Contains(name)) continue;
            var open = html.IndexOf('>', nameEnd);
            if (open < 0) break;
            var close = ClosingTagEnd(html, name, open + 1);
            if (close < 0)
            {
                left.Remove(name);
                continue;
            }
            Keep(kept, html, from, at - 1, close);
            from = at = close;
        }
        return from == 0 ? html : kept.Append(html, from, html.Length - from).ToString();
    }

    /// <summary>Where the first closing tag of <paramref name="name"/> at or after <paramref name="at"/> ends, or -1.</summary>
    private static int ClosingTagEnd(string html, string name, int at)
    {
        var tag = "</" + name;
        while ((at = html.IndexOf(tag, at, StringComparison.OrdinalIgnoreCase)) >= 0)
        {
            at += tag.Length;
            while (at < html.Length && char.IsWhiteSpace(html[at])) at++;
            if (at < html.Length && html[at] == '>') return at + 1;
        }
        return -1;
    }

    private static string Remove(Regex what, string html)
    {
        var kept = new StringBuilder();
        var from = 0;
        foreach (var m in what.EnumerateMatches(html))
        {
            Keep(kept, html, from, m.Index, m.Index + m.Length);
            from = m.Index + m.Length;
        }
        return from == 0 ? html : kept.Append(html, from, html.Length - from).ToString();
    }

    /// <summary>
    /// Appends html[from..cut], what is before a piece taken out up to
    /// <paramref name="next"/>. A space stands in for the piece where the two
    /// sides would otherwise read as one word, and so as another tag.
    /// </summary>
    private static void Keep(StringBuilder kept, string html, int from, int cut, int next)
    {
        kept.Append(html, from, cut - from);
        if (kept.Length > 0 && next < html.Length && !(char.IsWhiteSpace(kept[^1]) || kept[^1] == '>')
            && !(char.IsWhiteSpace(html[next]) || html[next] is '<' or '>' or '/')) kept.Append(' ');
    }
}
