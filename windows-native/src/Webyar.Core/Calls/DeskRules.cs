using Webyar.Core.Api;

namespace Webyar.Core.Calls;

/// <summary>What the call-center desk may offer and show for the call picked.</summary>
public static class DeskRules
{
    /// <summary>
    /// Whether the call is this operator's to end: answered here, or live and
    /// assigned to them. One they <paramref name="handedOn"/> to a colleague is
    /// not, whatever the desk's copy still says: they can only leave it.
    /// </summary>
    public static bool MayEnd(CallSession c, string? me, string? answeredId, bool handedOn) =>
        !handedOn && (answeredId == c.Id || (c.State is "active" && c.AssignedAgentId is { } agent && agent == me));

    /// <summary>Up to eight calls in the log from the visitor who made this one, matched as the web desk does.</summary>
    public static IReadOnlyList<CallSession> EarlierCalls(CallSession call, IEnumerable<CallSession> log) =>
        log.Where(c => c.Id != call.Id &&
                ((call.VisitorSessionId is { } v && c.VisitorSessionId == v) ||
                 (call.VisitorEmail is { Length: > 0 } e && string.Equals(c.VisitorEmail, e, StringComparison.OrdinalIgnoreCase)) ||
                 (call.VisitorPhone is { Length: > 0 } p && c.VisitorPhone == p)))
            .Take(8).ToList();
}
