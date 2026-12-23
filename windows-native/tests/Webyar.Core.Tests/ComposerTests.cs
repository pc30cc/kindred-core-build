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
}
