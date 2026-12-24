using System.Security;
using System.Text;
using System.Xml;

namespace Webyar.Core.Inbox;

/// <summary>Text as a Windows toast can carry it: a toast is an XML document.</summary>
public static class ToastText
{
    /// <summary>
    /// Escaped for the document. A control character XML has no place for (the
    /// line break Word and PowerPoint copy, say) is a space; half an emoji is left out.
    /// </summary>
    public static string Escape(string text)
    {
        var clean = new StringBuilder(text.Length);
        for (var i = 0; i < text.Length; i++)
        {
            var c = text[i];
            if (XmlConvert.IsXmlChar(c)) clean.Append(c);
            else if (i + 1 < text.Length && char.IsSurrogatePair(c, text[i + 1])) clean.Append(c).Append(text[++i]);
            else if (char.IsControl(c)) clean.Append(' ');
        }
        return SecurityElement.Escape(clean.ToString());
    }
}
