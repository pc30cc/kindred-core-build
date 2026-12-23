using Webyar.Core.Api;
using Webyar.Core.Calls;
using Xunit;

namespace Webyar.Core.Tests;

public class RingTurnsTests
{
    private static readonly DateTimeOffset Now = DateTimeOffset.UnixEpoch.AddDays(1);

    private static QueueEntry Waiting(string id, double secondsAgo) => new("q-" + id, id, CreatedAt: Now.AddSeconds(-secondsAgo));

    [Fact]
    public void A_call_seen_to_leaves_the_turn_to_the_next_caller()
    {
        var turns = new RingTurns();
        // The line still lists the call just rejected or opened, ahead of the one who joined while it rang.
        QueueEntry[] line = [Waiting("a", 20), Waiting("b", 10), Waiting("c", 5)];
        Assert.Equal("a", turns.Next(line, Now)?.CallSessionId);
        turns.SeenTo("a");
        Assert.Equal("b", turns.Next(line, Now)?.CallSessionId);
        turns.SeenTo("b");
        // And never back to the first.
        Assert.Equal("c", turns.Next(line, Now)?.CallSessionId);
        turns.SeenTo("c");
        Assert.Null(turns.Next(line, Now));
    }

    [Fact]
    public void A_call_too_old_to_ring_takes_no_turn()
    {
        var turns = new RingTurns();
        Assert.Null(turns.Next([Waiting("old", 46), new QueueEntry("q", "undated")], Now));
        Assert.Equal("new", turns.Next([Waiting("old", 46), Waiting("new", 44)], Now)?.CallSessionId);
        Assert.Null(turns.Next(null, Now));
    }
}
