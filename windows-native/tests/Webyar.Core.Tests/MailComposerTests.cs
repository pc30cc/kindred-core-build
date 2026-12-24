using Webyar.Core.Inbox;
using Webyar.Core.Localization;
using Xunit;

namespace Webyar.Core.Tests;

/// <summary>The mailbox's one composer (MailComposer), what a send leaves in it, and the mails that did not go out (UnsentMail).</summary>
public class MailComposerTests
{
    [Fact]
    public void ASendSettlesOnlyTheDraftItWasFor()
    {
        var composer = new MailComposer();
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
        var unsent = new UnsentMail<string>();
        unsent.Keep("w1", "a", "for a");
        unsent.Keep("w1", null, "new mail");
        Assert.Null(unsent.Take("w1", "b"));
        Assert.Equal("for a", unsent.Take("w1", "a"));
        Assert.Null(unsent.Take("w1", "a"));
        Assert.Equal("new mail", unsent.Take("w1", null));
        Assert.Null(unsent.Take("w1", null));
    }

    [Fact]
    public void UnsentMailIsTheSessionsNotAPages()
    {
        // A page left while its mail is on its way, and the one opened next, share it.
        var unsent = new UnsentMail<string>();
        unsent.Keep("w1", null, "first");
        unsent.Keep("w1", null, "second");
        // Another workspace's mailbox does not offer it.
        Assert.Null(unsent.Take("w2", null));
        // Two new mails that both failed are both there, one after the other.
        Assert.Equal("first", unsent.Take("w1", null));
        Assert.Equal("second", unsent.Take("w1", null));
        Assert.Null(unsent.Take("w1", null));

        unsent.Keep("w1", "a", "written before sign-out");
        unsent.Clear();
        Assert.Null(unsent.Take("w1", "a"));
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
