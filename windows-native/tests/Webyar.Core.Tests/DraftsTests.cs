using Webyar.Core.Sync;
using Xunit;

namespace Webyar.Core.Tests;

/// <summary>What is typed and not sent stays with the chat it is meant for.</summary>
public class DraftsTests
{
    [Fact]
    public void Another_chat_does_not_show_it_and_coming_back_does()
    {
        var drafts = new Drafts();
        drafts.Keep("a", "for a");
        Assert.Equal(string.Empty, drafts.Of("b"));
        drafts.Keep("b", "for b");
        Assert.Equal("for a", drafts.Of("a"));
        Assert.Equal("for b", drafts.Of("b"));
    }

    [Fact]
    public void Sent_or_emptied_it_is_gone()
    {
        var drafts = new Drafts();
        drafts.Keep("a", "for a");
        drafts.Keep("a", string.Empty);
        Assert.Equal(string.Empty, drafts.Of("a"));
        drafts.Keep("a", "  \r");
        Assert.Equal(string.Empty, drafts.Of("a"));
    }

    [Fact]
    public void Sign_out_leaves_nothing_for_the_next_operator()
    {
        var drafts = new Drafts();
        drafts.Keep("a", "for a");
        drafts.Clear();
        Assert.Equal(string.Empty, drafts.Of("a"));
    }
}
