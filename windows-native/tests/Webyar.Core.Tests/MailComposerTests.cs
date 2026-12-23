using Webyar.Core.Inbox;
using Webyar.Core.Localization;
using Xunit;

namespace Webyar.Core.Tests;

/// <summary>The mailbox's one composer (MailComposer) and what a send leaves in it.</summary>
public class MailComposerTests
{
    [Fact]
    public void ASendSettlesOnlyTheDraftItWasFor()
    {
        var composer = new MailComposer<string>();
        composer.Turn();
        var sent = composer.Current;
        Assert.True(composer.Holds(sent));
        composer.Turn();
        Assert.False(composer.Holds(sent));
        Assert.True(composer.Holds(composer.Current));
    }

    [Fact]
    public void UnsentTextWaitsForItsOwnThread()
    {
        var composer = new MailComposer<string>();
        composer.Keep("a", "for a");
        composer.Keep(null, "new mail");
        Assert.Null(composer.Take("b"));
        Assert.Equal("for a", composer.Take("a"));
        Assert.Null(composer.Take("a"));
        Assert.Equal("new mail", composer.Take(null));
        Assert.Null(composer.Take(null));
    }

    [Theory]
    [InlineData("hello", "hello", "")]
    [InlineData("hello", "", "")]
    [InlineData("hello", "hell", "")]
    [InlineData("hello", "hello\rand more", "\rand more")]
    [InlineData("hello", "another reply", "another reply")]
    public void OnlyWhatWasWrittenAfterASendStays(string sent, string now, string left) =>
        Assert.Equal(left, MailDraftText.AfterSend(sent, now));

    [Fact]
    public void TheKeptDraftLinesNameTheMail()
    {
        foreach (var language in Enum.GetValues<Language>())
        {
            var s = new Strings(language);
            Assert.Contains("Invoice", s.Get("emailDraftKept", "subject", "Invoice"));
            Assert.True(s.Has("emailDraftKeptNew"));
            Assert.Contains(s["emailCompose"], s["emailDraftKeptNew"]);
        }
    }
}
