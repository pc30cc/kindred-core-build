using Webyar.Core.Inbox;
using Xunit;

namespace Webyar.Core.Tests;

/// <summary>A composer has one voice recorder, and none is left recording without an owner.</summary>
public class RecorderSlotTests
{
    private sealed class Mic : INoteRecorder
    {
        private readonly TaskCompletionSource _opening = new();

        public int Starts { get; private set; }
        public bool On { get; private set; }
        public bool Cancelled { get; private set; }

        public async Task StartAsync()
        {
            Starts++;
            await _opening.Task;
            On = true;
        }

        public Task CancelAsync()
        {
            On = false;
            Cancelled = true;
            return Task.CompletedTask;
        }

        public void Opens() => _opening.SetResult();

        public void Refused() => _opening.SetException(new UnauthorizedAccessException());
    }

    [Fact]
    public async Task A_second_press_while_the_microphone_opens_starts_nothing()
    {
        var slot = new RecorderSlot<Mic>();
        Mic first = new(), second = new();
        var starting = slot.StartAsync(first);
        Assert.Null(slot.Running);

        var pressedAgain = slot.StartAsync(second);
        Assert.Equal(0, second.Starts);
        Assert.False(await pressedAgain);

        first.Opens();
        Assert.True(await starting);
        Assert.Same(first, slot.Running);
        Assert.Same(first, slot.Release());
        Assert.False(first.Cancelled); // stopping it, and keeping the note, is the caller's
        Assert.Null(slot.Running);
    }

    [Fact]
    public async Task A_recorder_let_go_while_it_opens_ends_itself()
    {
        var slot = new RecorderSlot<Mic>();
        Mic left = new(), next = new();
        var starting = slot.StartAsync(left);
        Assert.Null(slot.Release());

        // The next chat records already when the first one's microphone opens at last.
        var startingNext = slot.StartAsync(next);
        next.Opens();
        Assert.True(await startingNext);
        left.Opens();

        Assert.False(await starting);
        Assert.False(left.On);
        Assert.True(left.Cancelled);
        Assert.Same(next, slot.Running);
        Assert.True(next.On);
    }

    [Fact]
    public async Task A_refused_microphone_is_reported_and_can_be_tried_again()
    {
        var slot = new RecorderSlot<Mic>();
        Mic refused = new(), again = new();
        var starting = slot.StartAsync(refused);
        refused.Refused();
        await Assert.ThrowsAsync<UnauthorizedAccessException>(() => starting);
        Assert.True(refused.Cancelled);

        again.Opens();
        Assert.True(await slot.StartAsync(again));
        Assert.Same(again, slot.Running);
    }

    [Fact]
    public async Task A_refusal_after_the_chat_was_left_leaves_the_next_recorder_alone()
    {
        var slot = new RecorderSlot<Mic>();
        Mic left = new(), next = new();
        var starting = slot.StartAsync(left);
        slot.Release();
        next.Opens();
        Assert.True(await slot.StartAsync(next));
        left.Refused();
        await Assert.ThrowsAsync<UnauthorizedAccessException>(() => starting);
        Assert.Same(next, slot.Running);
    }
}
