using Webyar.Core.Api;
using Webyar.Core.Calls;
using Xunit;

namespace Webyar.Core.Tests;

public class DeskRulesTests
{
    // ── End on the desk ──

    [Fact]
    public void A_call_answered_here_or_assigned_to_me_is_mine_to_end()
    {
        Assert.True(DeskRules.MayEnd(new CallSession("c1", State: "ringing"), "me", "c1", handedOn: false));
        Assert.True(DeskRules.MayEnd(new CallSession("c1", State: "active", AssignedAgentId: "me"), "me", null, handedOn: false));
        Assert.False(DeskRules.MayEnd(new CallSession("c1", State: "active", AssignedAgentId: "u2"), "me", "c9", handedOn: false));
        Assert.False(DeskRules.MayEnd(new CallSession("c1", State: "ended", AssignedAgentId: "me"), "me", null, handedOn: false));
        Assert.False(DeskRules.MayEnd(new CallSession("c1", State: "active"), null, null, handedOn: false));
    }

    [Fact]
    public void A_call_handed_on_is_no_longer_mine_to_end()
    {
        // The desk's copy may still name me until it is read again.
        var c = new CallSession("c1", State: "active", AssignedAgentId: "me");
        Assert.False(DeskRules.MayEnd(c, "me", "c1", handedOn: true));
        Assert.False(DeskRules.MayEnd(c, "me", null, handedOn: true));
    }

    // ── Earlier calls ──

    [Fact]
    public void Earlier_calls_are_the_same_visitors_by_session_email_or_phone()
    {
        var call = new CallSession("now", VisitorSessionId: "v1", VisitorEmail: "A@example.com", VisitorPhone: "0912");
        CallSession[] log =
        [
            call,
            new("session", VisitorSessionId: "v1"),
            new("email", VisitorEmail: "a@EXAMPLE.com"),
            new("phone", VisitorPhone: "0912"),
            new("other", VisitorSessionId: "v2", VisitorEmail: "b@example.com", VisitorPhone: "0913"),
            new("blank"),
        ];
        Assert.Equal(["session", "email", "phone"], DeskRules.EarlierCalls(call, log).Select(c => c.Id));
        Assert.Empty(DeskRules.EarlierCalls(new CallSession("now", VisitorEmail: "", VisitorPhone: ""), [new("x", VisitorEmail: "", VisitorPhone: "")]));
        Assert.Equal(8, DeskRules.EarlierCalls(call, Enumerable.Range(0, 20).Select(i => new CallSession($"c{i}", VisitorPhone: "0912"))).Count);
    }
}
