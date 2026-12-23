using System.Text.RegularExpressions;

namespace Webyar.Core.Inbox;

/// <summary>What a saved reply's placeholders are filled in from.</summary>
public sealed record CannedContext(
    string? ContactName = null,
    string? ContactEmail = null,
    string? WorkspaceName = null,
    string? AgentName = null,
    string? AgentEmail = null);

/// <summary>
/// Fills in a saved reply's placeholders by the web's rules
/// (src/components/canned-responses/interpolation.ts), as the Mac and the phones
/// do: the value, else the default (<c>{{contact.name|default:"there"}}</c>),
/// else the placeholder is left out with the space it stood in, so "Hi
/// {{contact.name}}, thanks" reads "Hi, thanks". An unknown name stays as
/// written, and a message that still holds one is not sent (<see cref="Unresolved"/>).
/// </summary>
public static partial class CannedText
{
    /// <summary>Stands for a placeholder that was left out while the text around it is tidied. No saved reply can hold one: Postgres text has no NUL.</summary>
    private const string Gap = "\0";

    public static string Interpolate(string body, CannedContext context)
    {
        var filled = Variable().Replace(body, m =>
        {
            string? value;
            switch (m.Groups[1].Value.ToLowerInvariant())
            {
                // Older anonymous contacts carry the literal "Visitor" as a name (the server's ANON_CONTACT_NAME): no name, as on the web.
                case "contact.name": value = "visitor".Equals(context.ContactName?.Trim(), StringComparison.OrdinalIgnoreCase) ? null : context.ContactName; break;
                case "contact.email": value = context.ContactEmail; break;
                case "workspace.name": value = context.WorkspaceName; break;
                case "agent.name": value = context.AgentName; break;
                case "agent.first_name": value = context.AgentName?.Trim().Split(' ')[0]; break;
                case "agent.email": value = context.AgentEmail; break;
                default: return m.Value;
            }
            if (!string.IsNullOrWhiteSpace(value)) return value.Trim();
            var fallback = m.Groups[2].Success ? m.Groups[2].Value : m.Groups[3].Value;
            return string.IsNullOrWhiteSpace(fallback) ? Gap : fallback;
        });
        if (!filled.Contains(Gap, StringComparison.Ordinal)) return filled;
        filled = BeforePunctuation().Replace(filled, string.Empty);
        filled = BetweenWords().Replace(filled, " ");
        filled = AtLineStart().Replace(filled, string.Empty);
        filled = AtLineEnd().Replace(filled, string.Empty);
        return filled.Replace(Gap, string.Empty, StringComparison.Ordinal);
    }

    /// <summary>The placeholders still in an outgoing message: a typo, an unknown name, or one typed by hand. Empty when it can go as it is.</summary>
    public static IReadOnlyList<string> Unresolved(string text) =>
        Any().Matches(text).Select(m => m.Value).Distinct().ToList();

    private const RegexOptions AnyCase = RegexOptions.IgnoreCase | RegexOptions.CultureInvariant;

    /// <summary>The web's VAR_RE. Group 1 is the name, 2 and 3 the default.</summary>
    [GeneratedRegex("""\{\{\s*([a-z_]+\.[a-z_]+)\s*(?:\|\s*(?:default|fallback)\s*:\s*(?:"([^"]*)"|'([^']*)')\s*)?\}\}""", AnyCase)]
    private static partial Regex Variable();

    /// <summary>The web's ANY_PLACEHOLDER_RE: our three namespaces, whether or not it can be filled.</summary>
    [GeneratedRegex(@"\{\{\s*(?:contact|workspace|agent)\.[^}]*\}\}", AnyCase)]
    private static partial Regex Any();

    // The web's closeGaps, in its order. The text box ends its lines with \r, so a line's edge is written out.
    [GeneratedRegex(@"[ \t]*\x00+[ \t]*(?=[,.!?;:\u060C\u061B\u061F)\]])")]
    private static partial Regex BeforePunctuation();

    [GeneratedRegex(@"[ \t]+\x00+[ \t]+")]
    private static partial Regex BetweenWords();

    [GeneratedRegex(@"(?<=^|[\r\n])[ \t]*\x00+[ \t]*")]
    private static partial Regex AtLineStart();

    [GeneratedRegex(@"[ \t]*\x00+[ \t]*(?=[\r\n]|$)")]
    private static partial Regex AtLineEnd();
}
