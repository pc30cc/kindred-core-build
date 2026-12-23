using System.Text.Json;
using Webyar.Core.Api;
using Webyar.Core.Inbox;
using Webyar.Core.Localization;
using Xunit;

namespace Webyar.Core.Tests;

/// <summary>Who a conversation can be handed to, and how a colleague's role reads (the Mac's DeskAndComposerTests, same cases).</summary>
public class ColleagueRulesTests
{
    [Fact]
    public void Conversations_are_handed_to_the_team_only()
    {
        var members = JsonSerializer.Deserialize<WorkspaceMember[]>("""
        [{"id":"1","user_id":"owner","role":"owner","seat_locked":false},
         {"id":"2","user_id":"agent","role":"agent","seat_locked":false},
         {"id":"3","user_id":"lead","role":"team_lead"},
         {"id":"4","user_id":"support","role":"support_agent"},
         {"id":"5","user_id":"sales","role":"sales_agent"},
         {"id":"6","user_id":"admin","role":"admin"},
         {"id":"7","user_id":"billing","role":"billing"},
         {"id":"8","user_id":"viewer","role":"viewer"},
         {"id":"9","user_id":"paused","role":"agent","seat_locked":true},
         {"id":"10","user_id":"suspended","role":"agent","suspended_at":"2026-10-01T00:00:00Z"}]
        """, Json.Options)!;
        string[] team = ["owner", "agent", "lead", "support", "sales"];
        Assert.Equal(team, members.Where(m => m.TakesConversations("owner")).Select(m => m.UserId));
        // An admin may take a chat themselves, and is offered to nobody else.
        Assert.Equal([.. team, "admin"], members.Where(m => m.TakesConversations("admin")).Select(m => m.UserId));
        // A paused or suspended seat takes nothing, its own operator's choice included.
        Assert.DoesNotContain(members, m => m.UserId is "paused" or "suspended" && m.TakesConversations(m.UserId));
    }

    [Theory]
    [InlineData(Language.En)]
    [InlineData(Language.Fa)]
    [InlineData(Language.Tr)]
    public void Roles_are_never_shown_as_the_servers_codes(Language language)
    {
        var s = new Strings(language);
        Assert.Equal(s["roleOwner"], Display.RoleLabel("owner", s));
        Assert.Equal(s["roleAdmin"], Display.RoleLabel("admin", s));
        foreach (var role in new[] { "agent", "team_lead", "support_agent", "sales_agent" })
            Assert.Equal(s["roleAgent"], Display.RoleLabel(role, s));
        foreach (var role in new[] { "marketing_manager", "seo_manager", "analyst", "developer", "billing", "viewer", "", null })
            Assert.Equal(string.Empty, Display.RoleLabel(role, s));
    }
}
