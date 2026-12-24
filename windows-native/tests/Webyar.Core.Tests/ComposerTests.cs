using Webyar.Core.Inbox;
using Xunit;

namespace Webyar.Core.Tests;

/// <summary>What leaves a composer, and where what did not leave is kept.</summary>
public class ComposerTests
{
    [Theory]
    [InlineData("one\rtwo\rthree", "one\ntwo\nthree")]
    [InlineData("one\r\ntwo\nthree", "one\ntwo\nthree")]
    [InlineData("one\r\rtwo", "one\n\ntwo")]
    [InlineData("  \r سلام \r\r", "سلام")]
    [InlineData("\r", "")]
    [InlineData(null, "")]
    public void Lines_typed_in_a_text_box_are_sent_as_lines(string? typed, string sent) =>
        Assert.Equal(sent, TypedText.Clean(typed));

    [Theory]
    [InlineData("say this", "")]
    [InlineData(" say this\r", "")]
    [InlineData("say this and more", "and more")]
    [InlineData("say this\r\rmore\rstill", "more\nstill")]
    [InlineData("say it", "say it")]
    [InlineData("say thisle", "say thisle")]
    [InlineData("first, say this", "first, say this")]
    [InlineData("", "")]
    [InlineData(null, "")]
    public void Only_the_words_that_went_leave_the_box(string? typed, string left) =>
        Assert.Equal(left, TypedText.Since("say this", typed));

    [Fact]
    public void One_dictation_at_a_time_in_a_conversation()
    {
        var saying = new Dictations();
        Assert.True(saying.Begin("a"));
        Assert.True(saying.Busy("a"));
        // Enter pressed again, or held down, while the AI is still writing.
        Assert.False(saying.Begin("a"));
        // Another conversation is not kept waiting.
        Assert.False(saying.Busy("b"));
        Assert.False(saying.Busy(null));
        Assert.True(saying.Begin("b"));

        saying.End("a");
        Assert.False(saying.Busy("a"));
        Assert.True(saying.Busy("b"));
        Assert.True(saying.Begin("a"));
    }
}
