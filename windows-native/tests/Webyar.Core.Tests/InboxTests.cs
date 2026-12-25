using Webyar.Core.Api;
using Webyar.Core.Inbox;
using Webyar.Core.Localization;
using Xunit;

namespace Webyar.Core.Tests;

public class InboxTests
{
    private static readonly Strings Fa = new(Language.Fa);
    private static readonly Strings En = new(Language.En);

    private static Conversation Conv(string id, DateTimeOffset at, string sender = SenderTypes.Contact, int unread = 1, string? assigned = null) =>
        new(id, "w1", "open", AssignedTo: assigned, LastMessage: new MessagePreview("hi", at, sender), UnreadCount: unread);

    [Fact]
    public void Nothing_is_new_on_the_first_look_then_only_new_visitor_messages()
    {
        var t0 = DateTimeOffset.UtcNow;
        var rules = new NotificationRules();
        Assert.Empty(rules.Fresh([Conv("a", t0), Conv("b", t0)]));

        var fresh = rules.Fresh([
            Conv("a", t0.AddSeconds(5)),                              // visitor wrote again
            Conv("b", t0.AddSeconds(5), SenderTypes.Agent),           // our own reply
            Conv("c", t0.AddSeconds(5)),                              // a brand new conversation
            Conv("d", t0.AddSeconds(5), unread: 0),                   // already read elsewhere
        ]);
        Assert.Equal(["a", "c"], fresh.Select(c => c.Id));
        Assert.Empty(rules.Fresh([Conv("a", t0.AddSeconds(5))]));
    }

    [Fact]
    public void Preferences_gate_notifications()
    {
        var now = DateTimeOffset.UtcNow;
        Assert.True(NotificationRules.Allowed(new NotificationPrefs(), now));
        Assert.False(NotificationRules.Allowed(new NotificationPrefs(DisableAll: true), now));
        Assert.False(NotificationRules.Allowed(new NotificationPrefs(PushScope: "none"), now));

        var mine = Conv("x", now, assigned: "me");
        var theirs = Conv("y", now, assigned: "someone");
        var assignedOnly = new NotificationPrefs(PushScope: "assigned");
        Assert.True(NotificationRules.InScope(assignedOnly, mine, "me"));
        Assert.False(NotificationRules.InScope(assignedOnly, theirs, "me"));
    }

    [Fact]
    public void Chats_outside_the_scope_or_on_screen_do_not_use_up_the_three_notifications()
    {
        var now = DateTimeOffset.UtcNow;
        Conversation[] fresh =
        [
            Conv("a", now, assigned: "someone"), Conv("b", now), Conv("c", now, assigned: "someone"),
            Conv("open", now, assigned: "me"), Conv("m1", now, assigned: "me"), Conv("m2", now, assigned: "me"),
            Conv("m3", now, assigned: "me"), Conv("m4", now, assigned: "me"),
        ];
        var assignedOnly = new NotificationPrefs(PushScope: "assigned");
        Assert.Equal(["m1", "m2", "m3"], NotificationRules.ToAnnounce(fresh, assignedOnly, "me", onScreen: "open").Select(c => c.Id));
        Assert.Equal(["a", "b", "c"], NotificationRules.ToAnnounce(fresh, new NotificationPrefs(), "me", onScreen: null).Select(c => c.Id));
    }

    [Fact]
    public void A_message_that_could_not_be_decided_is_new_again_at_the_next_look()
    {
        var t0 = DateTimeOffset.UtcNow;
        var rules = new NotificationRules();
        rules.Fresh([Conv("a", t0), Conv("b", t0)]);
        var later = new[] { Conv("a", t0.AddSeconds(5)), Conv("b", t0.AddSeconds(5)) };
        rules.Defer(rules.Fresh(later));
        // "b" was read elsewhere in the meantime.
        Assert.Equal(["a"], rules.Fresh([later[0], later[1] with { UnreadCount = 0 }]).Select(c => c.Id));
        Assert.Empty(rules.Fresh(later));
    }

    [Fact]
    public void Quiet_hours_wrap_past_midnight()
    {
        var p = new NotificationPrefs(QuietHoursEnabled: true, QuietHoursStart: "22:00", QuietHoursEnd: "07:00", QuietHoursTimezone: "UTC");
        Assert.True(NotificationRules.InQuietHours(p, new DateTimeOffset(2026, 9, 23, 23, 30, 0, TimeSpan.Zero)));
        Assert.True(NotificationRules.InQuietHours(p, new DateTimeOffset(2026, 9, 23, 6, 59, 0, TimeSpan.Zero)));
        Assert.False(NotificationRules.InQuietHours(p, new DateTimeOffset(2026, 9, 23, 12, 0, 0, TimeSpan.Zero)));
    }

    [Fact]
    public void Names_and_previews()
    {
        Assert.Equal("تستم", Display.ContactName(new ConversationContact("تستم"), Fa));
        Assert.Equal("بازدیدکننده · \u20684ZTK\u2069", Display.ContactName(new ConversationContact(VisitorCode: "4ZTK"), Fa));
        Assert.Equal("بازدیدکننده از \u2068Istanbul\u2069 · \u20684ZTK\u2069", Display.VisitorName(null, "4ZTK", null, "Istanbul", null, "TR", Fa));
        Assert.Equal("بازدیدکننده از استان \u2068Tehran\u2069 · \u20684ZTK\u2069", Display.VisitorName("Visitor", "4ZTK", null, "Karaj", "Tehran", "IR", Fa));
        // The server's anonCodeFrom, checked against the web's JS.
        Assert.Equal("WE0A", Display.LegacyCode("3f483f7d-91e2-425e-ba80-b11a814f2f36"));

        Assert.Equal("a b", Display.Preview(new MessagePreview("a\n b"), "u1", "Ali", En));
    }

    /// <summary>"You" is the reader alone, and everyone else is named.</summary>
    [Fact]
    public void A_file_is_yours_only_when_you_sent_it()
    {
        string Line(string json, Strings? s = null) =>
            Display.Preview(System.Text.Json.JsonSerializer.Deserialize<MessagePreview>(json, Json.Options), "u1", "Ali", s ?? En);
        Assert.Equal("You sent a photo", Line("""{"body":"","sender_type":"agent","sender_id":"u1","sender_name":"Me","attachment_kind":"image"}"""));
        Assert.Equal("Sara sent a photo", Line("""{"body":"","sender_type":"agent","sender_id":"u2","sender_name":"Sara","attachment_kind":"image"}"""));
        const string nameless = """{"body":"","sender_type":"agent","sender_id":"u2","sender_name":null,"attachment_kind":"image"}""";
        Assert.Equal("Colleague sent a photo", Line(nameless));
        Assert.Contains("همکار", Line(nameless, Fa));
        Assert.Contains("İş arkadaşı", Line(nameless, new Strings(Language.Tr)));
        Assert.Equal("AI sent a file", Line("""{"body":"","sender_type":"ai","sender_id":null,"attachment_kind":"file"}"""));
        // The visitor's own name, which the message does not carry.
        Assert.Equal("Ali sent a voice message", Line("""{"body":"","sender_type":"contact","sender_id":null,"sender_name":null,"attachment_kind":"audio"}"""));
    }

    [Fact]
    public void A_place_takes_the_comma_of_the_language()
    {
        Assert.Equal("Berlin, Germany", Display.Place(En, ["Berlin", null, "Germany"]));
        Assert.Equal("Berlin, Almanya", Display.Place(new Strings(Language.Tr), ["Berlin", " ", "Almanya"]));
        Assert.Equal("تهران، ایران", Display.Place(Fa, ["تهران", "ایران"]));
        Assert.Equal("Germany", Display.Place(En, [null, "Germany"]));
        Assert.Equal(string.Empty, Display.Place(En, [null, ""]));
    }

    /// <summary>What a visitor pasted is always text a toast can hold.</summary>
    [Fact]
    public void Toast_text_is_valid_xml()
    {
        static string Shown(string text) =>
            System.Xml.Linq.XElement.Parse($"<text>{ToastText.Escape(text)}</text>", System.Xml.Linq.LoadOptions.PreserveWhitespace).Value;

        Assert.Equal("a b", Shown("a\u000Bb"));
        Assert.Equal("a  b", Shown("a\u0000\u001Fb"));
        Assert.Equal("cut ", Shown("cut \uD83D"));
        Assert.Equal(" cut", Shown("\uDE00 cut\uFFFE"));
        const string plain = "سلام 😀 <b>\"x\" & 'y'</b>\n\t.";
        Assert.Equal(plain, Shown(plain));
    }

    [Fact]
    public void List_stamps_use_the_persian_calendar_and_digits()
    {
        var utc = TimeZoneInfo.Utc;
        var now = new DateTimeOffset(2026, 9, 23, 12, 0, 0, TimeSpan.Zero);
        Assert.Equal("۰۹:۰۵", Display.ListStamp(now.AddHours(-2).AddMinutes(-55), now, Fa, utc));
        Assert.Equal(Fa["yesterday"], Display.ListStamp(now.AddDays(-1), now, Fa, utc));
#if BRAND_RESPOK
        // RESPOK's Persian: the same shape on the Gregorian calendar.
        Assert.Equal("۲۰۲۶/۰۸/۰۱", Display.ListStamp(new DateTimeOffset(2026, 8, 1, 10, 0, 0, TimeSpan.Zero), now, Fa, utc));
#else
        // 2026-08-01 is 1405/05/10 in the Solar Hijri calendar.
        Assert.Equal("۱۴۰۵/۰۵/۱۰", Display.ListStamp(new DateTimeOffset(2026, 8, 1, 10, 0, 0, TimeSpan.Zero), now, Fa, utc));
#endif
        Assert.Equal("09:05", Display.ListStamp(now.AddHours(-2).AddMinutes(-55), now, En, utc));
    }

    [Fact]
    public void Errors_read_like_the_other_clients()
    {
        Assert.Equal(Fa["offlineBody"], ErrorText.For(new ApiException(ApiFailure.Transport), Fa));
        Assert.Equal(Fa["errorNotFound"], ErrorText.For(new ApiException(ApiFailure.Server, 404, "nope"), Fa));
        // A refused file type or size is said as such, not as "you don't have access".
        Assert.Equal(Fa["fileTypeNotAllowed"], ErrorText.For(new ApiException(ApiFailure.Server, 415, "File type not allowed"), Fa));
        Assert.Equal(Fa["fileTooLarge"], ErrorText.For(new ApiException(ApiFailure.Server, 413, "too big"), Fa));
        Assert.Equal("No such conversation", ErrorText.For(new ApiException(ApiFailure.Server, 404, "No such conversation"), En));
        // A code is not words: it reads as its status, in English too.
        Assert.Equal(En["errorNotAllowed"], ErrorText.For(new ApiException(ApiFailure.Server, 403, "seat_locked"), En));
        Assert.Equal(En["errorServerProblem"], ErrorText.For(new ApiException(ApiFailure.Server, 500, "email_provider_error"), En));
        // The AI let the conversation go: said in words, in every language.
        var released = new ApiException(ApiFailure.Server, 409, "not_ai_managed");
        Assert.Equal(Fa["sayNowNotAiManaged"], ErrorText.For(released, Fa));
        Assert.Equal(En["sayNowNotAiManaged"], ErrorText.For(released, En));
        Assert.True(En.Has("sayNowNotAiManaged") && Fa.Has("sayNowNotAiManaged") && new Strings(Language.Tr).Has("sayNowNotAiManaged"));
        Assert.Equal(Fa["errorNotAllowed"], ErrorText.For(new ApiException(ApiFailure.Server, 403), Fa));
    }
}

public class SystemTextTests
{
    private static System.Text.Json.JsonElement Meta(string json) => System.Text.Json.JsonDocument.Parse(json).RootElement;

    [Fact]
    public void RebuildsNoticesInTheOperatorsLanguage()
    {
        var en = new Webyar.Core.Localization.Strings(Webyar.Core.Localization.Language.En);
        Assert.Equal("Sara joined the conversation", Webyar.Core.Inbox.SystemText.For(Meta("""{"kind":"routing_agent_joined","agent_name":"Sara"}"""), en));
        Assert.Null(Webyar.Core.Inbox.SystemText.For(Meta("""{"kind":"something_new"}"""), en));
        Assert.Null(Webyar.Core.Inbox.SystemText.For(null, en));
        Assert.Contains("01:05", Webyar.Core.Inbox.SystemText.For(Meta("""{"kind":"call_ended","duration_seconds":65,"ended_by":"visitor"}"""), en));
        Assert.Equal(en["callEndedNotConnected"], Webyar.Core.Inbox.SystemText.For(Meta("""{"kind":"call_ended","duration_seconds":"0"}"""), en));
    }

    [Theory]
    [InlineData(Webyar.Core.Localization.Language.Fa, "به این گفتگو ۴ از ۵ امتیاز داد")]
    [InlineData(Webyar.Core.Localization.Language.En, "Rated the conversation 4/5")]
    [InlineData(Webyar.Core.Localization.Language.Tr, "Sohbete 5 üzerinden 4 puan verdi")]
    public void A_ratings_score_is_in_the_readers_digits(Webyar.Core.Localization.Language language, string expected)
    {
        Assert.Equal(expected, Webyar.Core.Inbox.SystemText.For(Meta("""{"kind":"support_rating","score":4}"""), new Webyar.Core.Localization.Strings(language)));
    }

    [Fact]
    public void ASupportRatingIsInTheOperatorsDigits()
    {
        var fa = new Webyar.Core.Localization.Strings(Webyar.Core.Localization.Language.Fa);
        Assert.Equal("به این گفتگو ۴ از ۵ امتیاز داد", Webyar.Core.Inbox.SystemText.For(Meta("""{"kind":"support_rating","score":4}"""), fa));
    }

    [Fact]
    public void DurationUsesPersianDigits()
    {
        Assert.Equal("۰۱:۰۲:۰۹", Webyar.Core.Inbox.SystemText.Duration(3729, Webyar.Core.Localization.Language.Fa));
    }
}
