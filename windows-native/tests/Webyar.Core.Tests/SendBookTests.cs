using Webyar.Core.Localization;
using Webyar.Core.Sync;
using Xunit;

namespace Webyar.Core.Tests;

/// <summary>Messages the server does not have yet stay with the chat they were written to.</summary>
public class SendBookTests
{
    private sealed class Bubble
    {
        public bool Failed { get; set; }
    }

    [Fact]
    public void A_message_that_fails_after_another_chat_was_opened_waits_in_its_own()
    {
        var book = new SendBook<Bubble, string>();
        var toA = new Bubble();
        book.Add("a", toA, "a.pdf");
        // Chat B is opened and written to while A's is still on its way.
        var toB = new Bubble();
        book.Add("b", toB, "b.pdf");

        Assert.True(book.TryGet("a", toA, out _));
        toA.Failed = true;

        Assert.Equal([toB], book.For("b"));
        Assert.False(book.TryGet("b", toA, out _));
        // Back in A: the failed one is there, and a retry sends its own file.
        Assert.Equal([toA], book.For("a"));
        Assert.True(book.TryGet("a", toA, out var file));
        Assert.Equal("a.pdf", file);
    }

    [Fact]
    public void Order_is_kept_and_only_what_was_delivered_or_discarded_leaves()
    {
        var book = new SendBook<Bubble, int>();
        Bubble[] sent = [new(), new(), new()];
        for (var i = 0; i < sent.Length; i++) book.Add("a", sent[i], i);
        var before = book.For("a");
        Assert.True(book.Remove("a", sent[1]));
        Assert.Equal([sent[0], sent[2]], book.For("a"));
        Assert.Equal(sent, before); // a list being drawn does not change under it
        Assert.False(book.Remove("a", sent[1]));
        Assert.False(book.TryGet("a", sent[1], out _));
        Assert.Empty(book.For("nobody"));
    }

    [Fact]
    public void Sign_out_leaves_nothing_for_the_next_operator()
    {
        var book = new SendBook<Bubble, string>();
        var mine = new Bubble();
        book.Add("a", mine, "a.pdf");
        book.Clear();
        Assert.Empty(book.For("a"));
        Assert.False(book.TryGet("a", mine, out _));
    }

    [Theory]
    [InlineData(Language.En)]
    [InlineData(Language.Fa)]
    [InlineData(Language.Tr)]
    public void The_notice_names_who_was_not_reached(Language language) =>
        Assert.Contains("Sara", new Strings(language).Get("sendFailedTo", "name", "Sara"));
}
