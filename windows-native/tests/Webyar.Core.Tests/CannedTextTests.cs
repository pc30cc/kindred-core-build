using Webyar.Core.Inbox;
using Webyar.Core.Localization;
using Xunit;

namespace Webyar.Core.Tests;

/// <summary>
/// A saved reply reads the same wherever it was picked: the cases are the web's own
/// (src/test/inbox/cannedResponsesFill.test.tsx), and the phones and the Mac have them too.
/// </summary>
public class CannedTextTests
{
    private static readonly CannedContext Anonymous = new(WorkspaceName: "Acme", AgentName: "Sara Karimi", AgentEmail: "sara@acme.test");
    private static readonly CannedContext Known = Anonymous with { ContactName = " Ali ", ContactEmail = "ali@x.test" };

    [Theory]
    [InlineData("Hi {{contact.name}}, thanks for writing!", "Hi, thanks for writing!")]
    [InlineData("سلام {{contact.name}}، ممنون که پیام دادید!", "سلام، ممنون که پیام دادید!")]
    [InlineData("Hello {{contact.name}}!", "Hello!")]
    [InlineData("Dear {{ contact.name }} team", "Dear team")]
    [InlineData("{{contact.name}} welcome to {{workspace.name}}", "welcome to Acme")]
    [InlineData("Thanks,\n{{contact.name}} \nAcme", "Thanks,\n\nAcme")]
    [InlineData("Thanks,\r{{contact.name}}\rAcme", "Thanks,\r\rAcme")]
    [InlineData("Bye {{contact.name}}{{contact.email}}", "Bye")]
    [InlineData("Hi {{contact.name|default:\"there\"}}, thanks!", "Hi there, thanks!")]
    [InlineData("سلام {{ contact.name | default: 'دوست عزیز' }}، خوش آمدید", "سلام دوست عزیز، خوش آمدید")]
    [InlineData("Hi {{contact.name|fallback:\"friend\"}}", "Hi friend")]
    [InlineData("Hi {{contact.name|default:\" \"}}!", "Hi!")]
    [InlineData("{{order.id}} {{name}}", "{{order.id}} {{name}}")]
    public void Without_a_value_it_takes_its_default_or_is_left_out(string body, string expected) =>
        Assert.Equal(expected, CannedText.Interpolate(body, Anonymous));

    [Theory]
    [InlineData("Hi {{contact.name|default:\"there\"}}, {{contact.email}}", "Hi Ali, ali@x.test")]
    [InlineData("— {{agent.first_name}}, {{Agent.Email}}", "— Sara, sara@acme.test")]
    public void A_value_wins_over_the_default(string body, string expected) =>
        Assert.Equal(expected, CannedText.Interpolate(body, Known));

    [Theory]
    [InlineData("Hi {{contact.name}}, thanks", "Hi, thanks")]
    [InlineData("Hi {{contact.name|default:\"there\"}}", "Hi there")]
    public void The_word_an_older_anonymous_contact_was_called_is_no_name(string body, string expected) =>
        Assert.Equal(expected, CannedText.Interpolate(body, Anonymous with { ContactName = "Visitor " }));

    [Fact]
    public void An_unknown_name_stays_and_is_reported_before_sending()
    {
        var typo = CannedText.Interpolate("Hi {{contact.nmae}}, thanks", Anonymous);
        Assert.Equal("Hi {{contact.nmae}}, thanks", typo);
        Assert.Equal(["{{contact.nmae}}", "{{ Agent.x }}"], CannedText.Unresolved(typo + " {{contact.nmae}} {{ Agent.x }}"));
        Assert.Empty(CannedText.Unresolved("Hi, thanks"));
        // Braces of another kind (a template the operator talks about) are not ours.
        Assert.Empty(CannedText.Unresolved("Use {{order.id}} in your theme"));
    }

    [Theory]
    [InlineData(Language.En)]
    [InlineData(Language.Fa)]
    [InlineData(Language.Tr)]
    public void The_notice_names_what_is_left(Language language)
    {
        var s = new Strings(language);
        Assert.Contains("{{contact.nmae}}", s.Get("unresolvedPlaceholder", "placeholders", "{{contact.nmae}}"));
        if (language != Language.En) Assert.NotEqual(new Strings(Language.En)["unresolvedPlaceholder"], s["unresolvedPlaceholder"]);
    }
}
