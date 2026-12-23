using Webyar.Core.Inbox;
using Xunit;

namespace Webyar.Core.Tests;

/// <summary>The mail list's loads (LatestSearch): one at a time, and none for a search that is over.</summary>
public class LatestSearchTests
{
    [Theory]
    [InlineData(null, "invoice")]
    [InlineData("invoice", null)]
    public async Task ASearchChangedDuringALoadIsLoadedNext(string? first, string? then)
    {
        var loads = new LatestSearch();
        var search = first;
        var asked = new List<string?>();
        var gate = new TaskCompletionSource();
        Task Load(string? q)
        {
            asked.Add(q);
            return asked.Count == 1 ? gate.Task : Task.CompletedTask;
        }

        var running = loads.RunAsync(() => search, Load);
        search = then;
        await loads.RunAsync(() => search, Load); // while the first is still running
        Assert.Equal([first], asked);
        gate.SetResult();
        await running;
        Assert.Equal([first, then], asked);
    }

    [Fact]
    public async Task ARefreshDuringALoadIsNotASecondLoad()
    {
        var loads = new LatestSearch();
        var count = 0;
        var gate = new TaskCompletionSource();
        Task Load(string? _) { count++; return gate.Task; }
        var running = loads.RunAsync(() => "x", Load);
        await loads.RunAsync(() => "x", Load);
        gate.SetResult();
        await running;
        Assert.Equal(1, count);
        await loads.RunAsync(() => "x", Load);
        Assert.Equal(2, count);
    }

    [Fact]
    public async Task AFailedLoadLeavesTheNextOneFree()
    {
        var loads = new LatestSearch();
        await Assert.ThrowsAsync<InvalidOperationException>(() => loads.RunAsync(() => null, _ => throw new InvalidOperationException()));
        var ran = false;
        await loads.RunAsync(() => null, _ => { ran = true; return Task.CompletedTask; });
        Assert.True(ran);
    }
}
