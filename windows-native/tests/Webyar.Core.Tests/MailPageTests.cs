using Webyar.Core.Inbox;
using Xunit;

namespace Webyar.Core.Tests;

/// <summary>How the reader's page reaches its WebView2, by its size (MailPage).</summary>
public class MailPageTests
{
    [Fact]
    public void ALongThreadIsNotHandedOverAsAString()
    {
        Assert.True(MailPage.FitsInline(string.Empty));
        Assert.True(MailPage.FitsInline(new string('a', MailPage.MaxInlineBytes)));
        Assert.False(MailPage.FitsInline(new string('a', MailPage.MaxInlineBytes + 1)));
        // Persian takes two bytes a letter.
        Assert.True(MailPage.FitsInline(new string('س', MailPage.MaxInlineBytes / 2)));
        Assert.False(MailPage.FitsInline(new string('س', MailPage.MaxInlineBytes / 2 + 1)));
    }
}
