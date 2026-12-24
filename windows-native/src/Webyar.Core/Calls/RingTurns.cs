using Webyar.Core.Api;

namespace Webyar.Core.Calls;

/// <summary>
/// Whose turn it is to ring. One call rings at a time, so a caller who joined
/// the line while another rang is known only by the line: once the ringing one
/// has been seen to (or has left), the next is taken from there.
/// </summary>
public sealed class RingTurns
{
    /// <summary>How long a call rings; the server treats a 45 s ring as missed.</summary>
    public static readonly TimeSpan RingFor = TimeSpan.FromSeconds(45);

    private readonly HashSet<string> _seenTo = new(StringComparer.Ordinal);

    /// <summary>The operator opened or rejected this call: it does not take another turn.</summary>
    public void SeenTo(string callId) => _seenTo.Add(callId);

    /// <summary>The first call still waiting that nobody here has seen to and is new enough to ring.</summary>
    public QueueEntry? Next(IEnumerable<QueueEntry>? line, DateTimeOffset now) =>
        line?.FirstOrDefault(e => !_seenTo.Contains(e.CallSessionId) && e.CreatedAt is { } at && now - at < RingFor);
}
