using System.Net;
using System.Text;
using System.Text.Json;
using Webyar.Core.Api;
using Xunit;

namespace Webyar.Core.Tests;

/// <summary>What is sent goes out once, and gets the time it needs.</summary>
public class SendingTests
{
    /// <summary>A clock the test moves by hand, timers included.</summary>
    private sealed class HandClock : TimeProvider
    {
        private readonly List<Alarm> _alarms = [];
        private TimeSpan _now;

        public override DateTimeOffset GetUtcNow() => DateTimeOffset.UnixEpoch + _now;

        public override ITimer CreateTimer(TimerCallback callback, object? state, TimeSpan dueTime, TimeSpan period)
        {
            var alarm = new Alarm(this, () => callback(state));
            alarm.Change(dueTime, period);
            _alarms.Add(alarm);
            return alarm;
        }

        public void Advance(TimeSpan by)
        {
            _now += by;
            foreach (var alarm in _alarms.Where(a => a.Due <= _now).ToList()) alarm.Ring();
        }

        private sealed class Alarm(HandClock clock, Action ring) : ITimer
        {
            public TimeSpan? Due { get; private set; }
            public void Ring() { Due = null; ring(); }
            public bool Change(TimeSpan dueTime, TimeSpan period) { Due = dueTime < TimeSpan.Zero ? null : clock._now + dueTime; return true; }
            public void Dispose() => Due = null;
            public ValueTask DisposeAsync() { Dispose(); return default; }
        }
    }

    /// <summary>A server that takes this long over every request.</summary>
    private sealed class SlowServer(HandClock clock, TimeSpan takes) : HttpMessageHandler
    {
        protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken ct)
        {
            // Reserving the file is quick; everything else is what is measured.
            if (!request.RequestUri!.AbsolutePath.EndsWith("/init", StringComparison.Ordinal)) clock.Advance(takes);
            ct.ThrowIfCancellationRequested();
            const string json = """{"attachment_id":"a1","conversation":{"id":"c1"},"item":{"id":"m1"}}""";
            return Task.FromResult(new HttpResponseMessage(HttpStatusCode.OK) { Content = new StringContent(json, Encoding.UTF8, "application/json") });
        }
    }

    private static WebyarApi Slow(TimeSpan takes)
    {
        var clock = new HandClock();
        return new WebyarApi(new ApiClient(new MemorySessionStore("t"), handler: new SlowServer(clock, takes), clock: clock));
    }

    [Fact]
    public async Task A_file_has_minutes_to_go_up_or_come_down()
    {
        var api = Slow(TimeSpan.FromMinutes(9));
        Assert.Equal("a1", await api.UploadAttachmentAsync("w1", "c1", "a.pdf", "application/pdf", [1]));
        await api.SendSupportAttachmentAsync("a.pdf", "application/pdf", [1], "client-1", null, "w1");
        await api.AttachmentDataAsync("a1");
        await api.SupportAttachmentDataAsync("a1");
    }

    [Fact]
    public async Task The_AI_has_the_time_to_write_what_it_is_told_to_say()
    {
        await Slow(TimeSpan.FromSeconds(85)).AiSayNowAsync("c1", "hi", "specialist", "dictation-1");
        var e = await Assert.ThrowsAsync<ApiException>(() => Slow(TimeSpan.FromSeconds(95)).AiSayNowAsync("c1", "hi", "specialist", "dictation-1"));
        Assert.Equal(ApiFailure.Transport, e.Failure);
    }

    [Fact]
    public async Task A_mail_has_the_time_its_provider_takes() =>
        await Slow(TimeSpan.FromSeconds(55)).SendEmailAsync("w1", "t1", ["a@example.com"], "Hi", "Hello", "mail-0001");

    [Fact]
    public async Task Any_other_request_still_fails_fast()
    {
        var api = Slow(TimeSpan.FromSeconds(21));
        Assert.Equal(ApiFailure.Transport, (await Assert.ThrowsAsync<ApiException>(() => api.NotesAsync("c1", "w1"))).Failure);
        Assert.Equal(ApiFailure.Transport, (await Assert.ThrowsAsync<ApiException>(() => api.AddNoteAsync("c1", "w1", "x"))).Failure);
    }

    [Fact]
    public async Task The_operator_leaving_is_not_a_failure_of_the_network()
    {
        using var cts = new CancellationTokenSource();
        cts.Cancel();
        await Assert.ThrowsAnyAsync<OperationCanceledException>(() => Slow(TimeSpan.Zero).AttachmentDataAsync("a1", cts.Token));
    }

    [Fact]
    public async Task A_dictation_and_a_mail_carry_their_id()
    {
        var http = new FakeHttp((_, _) => (HttpStatusCode.OK, "{}"));
        var api = new WebyarApi(new ApiClient(new MemorySessionStore("t"), handler: http));
        await api.AiSayNowAsync("c1", "hi", "assistant", "dictation-1", "fa");
        await api.SendEmailAsync("w1", "t1", ["a@example.com"], "Hi", "Hello", "mail-0001");
        Assert.Equal("dictation-1", JsonDocument.Parse(http.Requests[0].Body!).RootElement.GetProperty("client_message_id").GetString());
        Assert.Equal("mail-0001", JsonDocument.Parse(http.Requests[1].Body!).RootElement.GetProperty("client_request_id").GetString());
    }

    [Fact]
    public async Task An_AI_that_let_the_conversation_go_is_told_apart()
    {
        async Task<ApiException> Refused(HttpStatusCode status, string body) => await Assert.ThrowsAsync<ApiException>(() =>
            new WebyarApi(new ApiClient(new MemorySessionStore("t"), handler: new FakeHttp((_, _) => (status, body)))).AiSayNowAsync("c1", "hi", "specialist", "dictation-1"));
        Assert.True((await Refused(HttpStatusCode.Conflict, """{"error":"not_ai_managed"}""")).IsNotAiManaged);
        Assert.False((await Refused(HttpStatusCode.Conflict, """{"error":"busy"}""")).IsNotAiManaged);
        Assert.False((await Refused(HttpStatusCode.InternalServerError, "")).IsNotAiManaged);
    }

    [Fact]
    public void The_same_words_keep_their_id_until_they_went_out()
    {
        var ids = new SendIds();
        var first = ids.For("c1", "hello");
        // The server's rule for both fields: 8 to 64 letters, digits and dashes.
        Assert.Matches("^[A-Za-z0-9-]{8,64}$", first);
        Assert.NotEqual(first, ids.For("c1", "hello, corrected"));
        Assert.NotEqual(first, ids.For("c2", "hello"));
        Assert.Equal(first, ids.For("c1", "hello"));
        ids.Sent("c1", "hello");
        Assert.NotEqual(first, ids.For("c1", "hello"));
        // Where one part ends and the next begins counts.
        Assert.NotEqual(ids.For("ab", "c"), ids.For("a", "bc"));
        Assert.NotEqual(ids.For(null, "c"), ids.For("", "c"));
    }

    [Fact]
    public void The_same_words_much_later_are_said_again()
    {
        var clock = new HandClock();
        var ids = new SendIds(clock);
        var first = ids.For("c1", "ok");
        clock.Advance(TimeSpan.FromMinutes(50));
        Assert.Equal(first, ids.For("c1", "ok"));
        clock.Advance(TimeSpan.FromMinutes(50));
        Assert.Equal(first, ids.For("c1", "ok"));
        clock.Advance(TimeSpan.FromMinutes(61));
        Assert.NotEqual(first, ids.For("c1", "ok"));
    }

    [Fact]
    public void A_mail_kept_for_later_can_keep_its_id_longer()
    {
        var clock = new HandClock();
        var ids = new SendIds(clock, TimeSpan.FromDays(1));
        var first = ids.For("w1", "hello");
        clock.Advance(TimeSpan.FromHours(23));
        Assert.Equal(first, ids.For("w1", "hello"));
        clock.Advance(TimeSpan.FromHours(25));
        Assert.NotEqual(first, ids.For("w1", "hello"));
    }

    [Fact]
    public void Another_AI_state_leaves_the_channel_alone()
    {
        var c = new Conversation("c1", "w1", "open", Metadata: JsonSerializer.SerializeToElement(new { ai_state = "ai_managed", channel = "telegram" }));
        Assert.True(c.IsAiManaged);
        var released = c.WithAiState(null);
        Assert.False(released.IsAiManaged);
        Assert.Equal("telegram", released.ChannelKey);
        Assert.Equal("human_active", c.WithAiState("human_active").AiStateValue);
        Assert.Equal("human_active", new Conversation("c1", "w1", "open").WithAiState("human_active").AiStateValue);
    }
}
