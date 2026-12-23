using System.Net;
using Webyar.Core.Api;
using Webyar.Core.Config;
using Xunit;

namespace Webyar.Core.Tests;

public class ApiTests
{
    [Fact]
    public async Task Login_asks_for_a_bearer_session_and_keeps_the_token()
    {
        var http = new FakeHttp((req, body) => req.RequestUri!.AbsolutePath switch
        {
            "/api/auth/login" => (HttpStatusCode.OK, """{"sessionToken":"tok-1","user":{"id":"u1","email":"a@b.c","fullName":"Mojtaba"}}"""),
            _ => (HttpStatusCode.OK, """{"workspaces":[{"id":"w1","name":"وب یار","slug":"webyar"}]}"""),
        });
        var session = new MemorySessionStore();
        using var client = new ApiClient(session, handler: http);

        var user = await client.LoginAsync("a@b.c", "pw");
        Assert.Equal("Mojtaba", user.FullName);
        Assert.Equal("tok-1", session.Read());
        Assert.Contains("\"client\":\"mobile\"", http.Requests[0].Body);
        Assert.Null(http.Requests[0].Request.Headers.Authorization);

        var workspaces = await new WebyarApi(client).WorkspacesAsync();
        Assert.Equal("وب یار", workspaces.Single().Name);
        Assert.Equal("Bearer tok-1", http.Requests[1].Request.Headers.Authorization!.ToString());
        // Never an Origin header: that is what makes the server hand out Bearer sessions.
        Assert.False(http.Requests[0].Request.Headers.Contains("Origin"));
    }

    [Fact]
    public async Task A_401_raises_unauthorized_and_a_403_does_not()
    {
        var status = HttpStatusCode.Unauthorized;
        var http = new FakeHttp((_, _) => (status, """{"error":"nope"}"""));
        using var client = new ApiClient(new MemorySessionStore("t"), handler: http);
        var raised = 0;
        client.Unauthorized += (_, _) => raised++;

        var e401 = await Assert.ThrowsAsync<ApiException>(() => new WebyarApi(client).WorkspacesAsync());
        Assert.Equal(ApiFailure.Unauthorized, e401.Failure);
        Assert.Equal(1, raised);

        status = HttpStatusCode.Forbidden;
        var e403 = await Assert.ThrowsAsync<ApiException>(() => new WebyarApi(client).WorkspacesAsync());
        Assert.Equal(ApiFailure.Server, e403.Failure);
        Assert.Equal("nope", e403.ServerMessage);
        Assert.Equal(1, raised);
    }

    [Fact]
    public async Task No_workspaces_is_what_the_server_said_never_an_answer_without_a_list()
    {
        var body = """{"workspaces":[]}""";
        var http = new FakeHttp((_, _) => (HttpStatusCode.OK, body));
        using var client = new ApiClient(new MemorySessionStore("t"), handler: http);
        Assert.Empty(await new WebyarApi(client).WorkspacesAsync());

        body = "{}";
        var e = await Assert.ThrowsAsync<ApiException>(() => new WebyarApi(client).WorkspacesAsync());
        Assert.Equal(ApiFailure.Decoding, e.Failure);
    }

    [Fact]
    public async Task Conversations_decode_the_real_server_shape()
    {
        // Trimmed from a real /api/conversations answer.
        const string json = """
        {"conversations":[{"id":"8304da33","workspace_id":"6ee40d07","contact_id":"6d14","subject":"New conversation","status":"open",
          "assigned_to":"fc7c4681","priority":"urgent","tags":[],"created_at":"2026-09-18T19:52:28.439915+00:00",
          "updated_at":"2026-09-22T23:28:32.97+00:00","metadata":{"source":"ai_agent_intro"},"ai_state":"human_active",
          "contacts":{"id":"6d14","name":"تستم","email":"test@test.com","avatar_url":null,"visitor_code":"79NA"},
          "last_message":{"body":"","created_at":"2026-09-19T12:22:40.980235+00:00","sender_type":"agent","sender_name":"مجتبی داودی","attachment_kind":"image"},
          "unread_count":0}]}
        """;
        var http = new FakeHttp((_, _) => (HttpStatusCode.OK, json));
        using var client = new ApiClient(new MemorySessionStore("t"), handler: http);
        var list = await new WebyarApi(client).ConversationsAsync("6ee40d07", InboxFilter.Open);

        var c = Assert.Single(list);
        Assert.Equal("تستم", c.Contacts!.Name);
        Assert.Equal("urgent", c.Priority);
        Assert.Equal("image", c.LastMessage!.AttachmentKind);
        Assert.Equal(new DateTimeOffset(2026, 9, 19, 12, 22, 40, TimeSpan.Zero), c.LastActivity!.Value.AddTicks(-(c.LastActivity.Value.Ticks % TimeSpan.TicksPerSecond)));
        var url = http.Requests[0].Request.RequestUri!.Query;
        Assert.Contains("workspace_id=6ee40d07", url);
        Assert.Contains("queue=main", url);
        Assert.Contains("status=open", url);
    }

    [Fact]
    public async Task Send_message_omits_a_missing_attachment_and_keeps_the_idempotency_key()
    {
        var http = new FakeHttp((_, _) => (HttpStatusCode.OK, "{}"));
        using var client = new ApiClient(new MemorySessionStore("t"), handler: http);
        await new WebyarApi(client).SendMessageAsync("c1", "w1", "سلام", "key-1");
        var body = http.Requests[0].Body!;
        Assert.Contains("\"client_message_id\":\"key-1\"", body);
        Assert.Contains("\"conversation_id\":\"c1\"", body);
        Assert.DoesNotContain("attachment_id", body);
    }

    [Fact]
    public async Task Unassign_sends_an_explicit_null()
    {
        var http = new FakeHttp((_, _) => (HttpStatusCode.OK, ""));
        using var client = new ApiClient(new MemorySessionStore("t"), handler: http);
        await new WebyarApi(client).UpdateConversationAsync("c1", "w1", unassign: true);
        Assert.Equal(HttpMethod.Patch, http.Requests[0].Request.Method);
        Assert.Contains("\"assigned_to\":null", http.Requests[0].Body);
    }

    [Fact]
    public async Task Offline_is_a_transport_failure()
    {
        using var client = new ApiClient(new MemorySessionStore(), handler: new ThrowingHandler());
        var e = await Assert.ThrowsAsync<ApiException>(() => client.GetAsync<object>("/api/workspaces"));
        Assert.Equal(ApiFailure.Transport, e.Failure);
    }

    [Fact]
    public async Task Origin_discovery_moves_to_the_platform_answer()
    {
        var api = $"https://api2.{Brand.SiteHost}";
        var http = new FakeHttp((_, _) => (HttpStatusCode.OK, $$"""{"apiBaseUrl":"{{api}}/some/path","supportUrl":"https://help.example.com"}"""));
        using var client = new ApiClient(new MemorySessionStore(), handler: http);
        var origins = await client.RefreshOriginAsync();
        Assert.Equal("https://help.example.com", origins!.SupportUrl);
        Assert.Equal(new Uri(api + "/"), client.Origin);
    }

    [Fact]
    public async Task Origin_discovery_carries_no_session()
    {
        var http = new FakeHttp((_, _) => (HttpStatusCode.OK, "{}"));
        using var client = new ApiClient(new MemorySessionStore("secret"), handler: http);
        await client.RefreshOriginAsync();
        Assert.Null(http.Requests[0].Request.Headers.Authorization);
    }

    [Fact]
    public async Task A_dead_origin_falls_back_to_the_builds_own()
    {
        // Super Admin's API address had a typo: the stored origin never answers.
        var bad = new Uri($"https://apii.{Brand.SiteHost}");
        var http = new FakeHttp((r, _) => r.RequestUri!.Host == bad.Host
            ? (HttpStatusCode.BadGateway, "")
            : (HttpStatusCode.OK, $$"""{"apiBaseUrl":"{{bad}}"}"""));
        using var client = new ApiClient(new MemorySessionStore(), bad, http);
        Assert.Equal(bad, client.Origin);
        Assert.NotNull(await client.RefreshOriginAsync());
        // The platform still names the dead one: the build's own is kept.
        Assert.Equal(ApiClient.DefaultOrigin, client.Origin);
        Assert.Equal(ApiClient.DefaultOrigin.Host, http.Requests[^1].Request.RequestUri!.Host);
    }

    [Fact]
    public async Task A_dead_origin_moves_to_the_corrected_one()
    {
        var bad = new Uri($"https://apii.{Brand.SiteHost}");
        var fixedOrigin = $"https://api3.{Brand.SiteHost}";
        var http = new FakeHttp((r, _) => r.RequestUri!.Host == bad.Host
            ? throw new HttpRequestException("no such host")
            : (HttpStatusCode.OK, $$"""{"apiBaseUrl":"{{fixedOrigin}}"}"""));
        using var client = new ApiClient(new MemorySessionStore(), bad, http);
        await client.RefreshOriginAsync();
        Assert.Equal(new Uri(fixedOrigin + "/"), client.Origin);
    }

    [Fact]
    public async Task No_answer_anywhere_keeps_the_origin_in_hand()
    {
        var stored = new Uri($"https://api2.{Brand.SiteHost}");
        using var client = new ApiClient(new MemorySessionStore(), stored, new ThrowingHandler());
        Assert.Null(await client.RefreshOriginAsync());
        Assert.Equal(stored, client.Origin);
    }

    [Theory]
    [InlineData("webyar", "https://api.webyar.ai", true)]
    [InlineData("webyar", "https://api.example.com", true)]
    [InlineData("webyar", "http://api.webyar.ai", false)]
    [InlineData("respok", "https://api.respok.app", true)]
    [InlineData("respok", "https://respok.app", true)]
    [InlineData("respok", "https://API.Respok.App.", true)]
    [InlineData("respok", "https://api.webyar.ai", false)]
    [InlineData("respok", "https://respok.app.evil.example", false)]
    [InlineData("respok", "https://evilrespok.app", false)]
    [InlineData("respok", "http://api.respok.app", false)]
    public void Only_the_brands_hosts_are_accepted(string brand, string origin, bool accepted) =>
        Assert.Equal(accepted, ApiClient.Accepts(brand, new Uri(origin)));

    [Fact]
    public void A_stored_origin_the_build_may_not_use_is_ignored()
    {
        using var plain = new ApiClient(new MemorySessionStore(), new Uri("http://api.example.com"));
        Assert.Equal(ApiClient.DefaultOrigin, plain.Origin);
    }

    [Fact]
    public async Task Only_api_paths_are_allowed()
    {
        using var client = new ApiClient(new MemorySessionStore());
        await Assert.ThrowsAsync<ArgumentException>(() => client.GetAsync<object>("/admin"));
    }

    private sealed class ThrowingHandler : HttpMessageHandler
    {
        protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken ct) =>
            throw new HttpRequestException("offline");
    }

    [Fact]
    public async Task A_revalidating_get_sends_the_tag_and_turns_a_304_into_not_modified()
    {
        var http = new FakeHttp(req =>
        {
            var tagged = req.Headers.IfNoneMatch.Any(t => t.ToString() == "W/\"abc\"");
            var r = new HttpResponseMessage(tagged ? HttpStatusCode.NotModified : HttpStatusCode.OK)
            {
                Content = new StringContent(tagged ? "" : """{"conversations":[{"id":"c1","workspace_id":"w1","status":"open"}]}"""),
            };
            r.Headers.TryAddWithoutValidation("ETag", "W/\"abc\"");
            return Task.FromResult(r);
        });
        using var client = new ApiClient(new MemorySessionStore("t"), handler: http);
        var api = new WebyarApi(client);

        var fresh = await api.ConversationsConditionalAsync("w1", InboxFilter.Open, null);
        Assert.False(fresh.NotModified);
        Assert.Equal("W/\"abc\"", fresh.ETag);
        Assert.Equal("c1", fresh.Value!.Single().Id);
        Assert.Empty(http.Requests[0].Request.Headers.IfNoneMatch);

        var same = await api.ConversationsConditionalAsync("w1", InboxFilter.Open, fresh.ETag);
        Assert.True(same.NotModified);
        Assert.Null(same.Value);
        Assert.Equal(2, client.Traffic.Requests);
        Assert.Equal(1, client.Traffic.NotModifiedCount);
    }

    [Fact]
    public async Task A_thread_page_sends_the_cursor_and_decodes_the_sync_block()
    {
        var http = new FakeHttp((req, _) => (HttpStatusCode.OK,
            """{"messages":[{"id":"m2","conversation_id":"c1","sender_type":"agent","body":"hi","created_at":"2026-09-01T10:00:00.5+00:00","updated_at":"2026-09-01T10:00:01.123456+00:00","metadata":{"client_message_id":"k-1"}}],"sync":{"mode":"delta","cursor":"v1.99","total":7}}"""));
        using var client = new ApiClient(new MemorySessionStore("t"), handler: http);
        var page = await new WebyarApi(client).MessagesPageAsync("c1", "v1.42", null);
        Assert.Equal("since=v1.42", http.Requests[0].Request.RequestUri!.Query.TrimStart('?'));
        Assert.True(page.Value!.Sync!.IsDelta);
        Assert.Equal("v1.99", page.Value.Sync.Cursor);
        Assert.Equal(7, page.Value.Sync.Total);
        var m = page.Value.Messages!.Single();
        Assert.Equal("k-1", m.ClientMessageId);
        Assert.NotNull(m.UpdatedAt);
    }

    [Fact]
    public async Task An_older_server_without_a_sync_block_still_decodes()
    {
        var http = new FakeHttp((_, _) => (HttpStatusCode.OK, """{"messages":[{"id":"m1","conversation_id":"c1","sender_type":"contact","body":"hi"}]}"""));
        using var client = new ApiClient(new MemorySessionStore("t"), handler: http);
        var page = await new WebyarApi(client).MessagesPageAsync("c1", "v1.1", null);
        Assert.Null(page.Value!.Sync);
        Assert.Single(page.Value.Messages!);
    }
}
