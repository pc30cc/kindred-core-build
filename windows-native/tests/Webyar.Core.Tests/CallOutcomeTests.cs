using Webyar.Core.Calls;
using Xunit;

namespace Webyar.Core.Tests;

/// <summary>A contact's call history: only a call that is over is called completed or missed.</summary>
public class CallOutcomeTests
{
    [Theory]
    [InlineData("pending", CallOutcome.Open)]
    [InlineData("ringing", CallOutcome.Open)]
    [InlineData("connecting", CallOutcome.Open)]
    [InlineData("active", CallOutcome.Open)]
    [InlineData("ended", CallOutcome.Completed)]
    [InlineData("failed", CallOutcome.Missed)]
    [InlineData("cancelled", CallOutcome.Missed)]
    [InlineData("missed", CallOutcome.Missed)]
    [InlineData("something_new", CallOutcome.Open)]
    [InlineData(null, CallOutcome.Open)]
    public void OnlyAnEndedCallIsCompleted(string? state, CallOutcome outcome) => Assert.Equal(outcome, CallOutcomes.Of(state));
}
