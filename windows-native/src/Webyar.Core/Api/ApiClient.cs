using System.Net;
using System.Net.Http.Headers;
using System.Text;
using System.Text.Json;
using Webyar.Core.Config;

namespace Webyar.Core.Api;

/// <summary>
/// One HTTP client for the whole app. Bearer transport, like the iOS app: the
/// login asks for `client: "mobile"`, which the server honours only for a
/// request with no Origin header — which a native client never sends.
/// </summary>
public sealed class ApiClient : IDisposable
{
    /// <summary>The bootstrap the very first request goes to — the same one the iOS build compiles in.</summary>
    public static readonly Uri DefaultOrigin = new(Brand.ApiOrigin);

    /// <summary>A hung request is worse than a failed one: fail fast enough to show a retry.</summary>
    private static readonly TimeSpan RequestTimeout = TimeSpan.FromSeconds(20);

    /// <summary>
    /// A file going up or coming down, in all. 25 MB (33 as base64) needs this
    /// long on a line of half a megabit; cut off sooner, every retry would
    /// start again and end the same way.
    /// </summary>
    public static readonly TimeSpan TransferTimeout = TimeSpan.FromMinutes(10);

    private readonly TimeProvider _clock;
    private readonly HttpClient _http;
    private readonly ISessionStore _session;
    private Uri _origin;

    public ApiClient(ISessionStore session, Uri? origin = null, HttpMessageHandler? handler = null, string? appVersion = null, TimeProvider? clock = null)
    {
        _clock = clock ?? TimeProvider.System;
        _session = session;
        // A stored origin this build may not use (RESPOK's outside respok.app) is not used.
        _origin = origin is not null && Accepts(origin) ? new Uri(origin.GetLeftPart(UriPartial.Authority)) : DefaultOrigin;
        // Reaching the server has its own short limit, so a long transfer still fails fast when offline.
        _http = handler is null ? new HttpClient(new SocketsHttpHandler { ConnectTimeout = RequestTimeout }) : new HttpClient(handler, disposeHandler: false);
        _http.Timeout = Timeout.InfiniteTimeSpan; // per request, below
        _http.DefaultRequestHeaders.UserAgent.ParseAdd($"Mozilla/5.0 (Windows NT 10.0; Win64; x64) {Brand.AgentToken}/{appVersion ?? "0"}");
        _http.DefaultRequestHeaders.Accept.Add(new MediaTypeWithQualityHeaderValue("application/json"));
        // Which app wrote a message, as the other apps say it: the support team sees "Windows".
        _http.DefaultRequestHeaders.Add("X-Client-Platform", "windows");
    }

    public Uri Origin
    {
        get => _origin;
        set => _origin = value.IsAbsoluteUri && value.Scheme == Uri.UriSchemeHttps
            ? new Uri(value.GetLeftPart(UriPartial.Authority))
            : throw new ArgumentException("The API origin must be an https URL.", nameof(value));
    }

    public bool HasSession => !string.IsNullOrEmpty(_session.Read());

    /// <summary>Raised on any 401, wherever it comes from, so the app can return to the sign-in screen.</summary>
    public event EventHandler? Unauthorized;

    /// <summary>Requests made and bytes received, for the log and for measuring what the caches save.</summary>
    public ApiTraffic Traffic { get; } = new();

    public Task<T> GetAsync<T>(string path, IEnumerable<KeyValuePair<string, string?>>? query = null, CancellationToken ct = default) =>
        SendAsync<T>(HttpMethod.Get, path, query, body: null, ct);

    /// <param name="timeout">For a request the server needs longer for than usual (<see cref="RequestTimeout"/>).</param>
    public Task<T> PostAsync<T>(string path, object? body = null, CancellationToken ct = default, TimeSpan? timeout = null) =>
        SendAsync<T>(HttpMethod.Post, path, query: null, body, ct, timeout: timeout);

    /// <inheritdoc cref="PostAsync{T}"/>
    public Task SendAsync(HttpMethod method, string path, object? body = null, IEnumerable<KeyValuePair<string, string?>>? query = null, CancellationToken ct = default, TimeSpan? timeout = null) =>
        SendAsync<JsonElement?>(method, path, query, body, ct, expectBody: false, timeout);

    public async Task<byte[]> GetBytesAsync(string path, CancellationToken ct = default)
    {
        using var request = Build(HttpMethod.Get, path, null, null);
        using var response = await Execute(request, TransferTimeout, ct).ConfigureAwait(false);
        await ThrowIfFailed(response, ct).ConfigureAwait(false);
        var bytes = await response.Content.ReadAsByteArrayAsync(ct).ConfigureAwait(false);
        Traffic.Received(bytes.LongLength);
        return bytes;
    }

    /// <summary>
    /// A GET that revalidates what the caller already holds: <paramref name="etag"/>
    /// goes out as If-None-Match and a 304 comes back as <see cref="Conditional{T}.NotModified"/>
    /// with no body to download or decode. Only for callers that keep the body
    /// the tag belongs to — never a blanket HTTP cache for authenticated JSON.
    /// </summary>
    public async Task<Conditional<T>> GetConditionalAsync<T>(string path, IEnumerable<KeyValuePair<string, string?>>? query, string? etag, CancellationToken ct = default)
    {
        using var request = Build(HttpMethod.Get, path, query, null);
        if (!string.IsNullOrEmpty(etag) && EntityTagHeaderValue.TryParse(etag, out var tag)) request.Headers.IfNoneMatch.Add(tag);
        using var response = await Execute(request, RequestTimeout, ct).ConfigureAwait(false);
        if (response.StatusCode == HttpStatusCode.NotModified && !string.IsNullOrEmpty(etag))
        {
            Traffic.NotModified();
            return new Conditional<T>(true, default, etag, 0);
        }
        await ThrowIfFailed(response, ct).ConfigureAwait(false);
        var text = await response.Content.ReadAsStringAsync(ct).ConfigureAwait(false);
        var bytes = response.Content.Headers.ContentLength ?? Encoding.UTF8.GetByteCount(text);
        Traffic.Received(bytes);
        T value;
        try
        {
            value = JsonSerializer.Deserialize<T>(text.Length == 0 ? "null" : text, Json.Options)!;
        }
        catch (JsonException e)
        {
            throw new ApiException(ApiFailure.Decoding, (int)response.StatusCode, inner: e);
        }
        return new Conditional<T>(false, value, response.Headers.ETag?.ToString(), bytes);
    }

    internal async Task<T> SendAsync<T>(HttpMethod method, string path, IEnumerable<KeyValuePair<string, string?>>? query, object? body, CancellationToken ct, bool expectBody = true, TimeSpan? timeout = null)
    {
        using var request = Build(method, path, query, body);
        using var response = await Execute(request, timeout ?? RequestTimeout, ct).ConfigureAwait(false);
        await ThrowIfFailed(response, ct).ConfigureAwait(false);
        if (!expectBody) return default!;
        try
        {
            var text = await response.Content.ReadAsStringAsync(ct).ConfigureAwait(false);
            Traffic.Received(response.Content.Headers.ContentLength ?? Encoding.UTF8.GetByteCount(text));
            return JsonSerializer.Deserialize<T>(text.Length == 0 ? "null" : text, Json.Options)!;
        }
        catch (JsonException e)
        {
            throw new ApiException(ApiFailure.Decoding, (int)response.StatusCode, inner: e);
        }
    }

    /// <summary>Signs in and keeps the Bearer token. Returns the signed-in user.</summary>
    public async Task<User> LoginAsync(string email, string password, CancellationToken ct = default)
    {
        var result = await PostAsync<LoginResponse>("/api/auth/login", new { email, password, client = "mobile" }, ct).ConfigureAwait(false);
        if (string.IsNullOrEmpty(result?.SessionToken) || result.User is null) throw new ApiException(ApiFailure.Decoding);
        _session.Write(result.SessionToken);
        return result.User;
    }

    /// <summary>Only a confirmed revocation, or a session the server no longer knows, clears the token.</summary>
    public async Task LogoutAsync(CancellationToken ct = default)
    {
        try
        {
            await SendAsync(HttpMethod.Post, "/api/auth/logout", ct: ct).ConfigureAwait(false);
        }
        catch (ApiException e) when (e.Failure == ApiFailure.Unauthorized)
        {
        }
        _session.Write(null);
    }

    public void DiscardSession() => _session.Write(null);

    /// <summary>
    /// Asks the platform where it lives and moves there if the answer differs,
    /// as the iOS app does at launch. Returns the answer, or null if none came.
    ///
    /// When the origin in hand does not answer and is not the build's own,
    /// the build's own is asked, as Android's refreshOrigin does: a typo in
    /// Super Admin's API address must not leave every install talking to
    /// nowhere for good. The app then stays on the build's origin, unless
    /// the platform names another one than the one that just failed.
    /// Only an origin this build may use is ever taken (<see cref="Accepts(Uri)"/>).
    /// </summary>
    public async Task<PlatformOrigins?> RefreshOriginAsync(CancellationToken ct = default)
    {
        var current = _origin;
        if (await AskOriginsAsync(current, ct).ConfigureAwait(false) is { } found)
        {
            if (Adoptable(found) is { } api) _origin = api;
            return found;
        }
        if (current == DefaultOrigin) return null;
        if (await AskOriginsAsync(DefaultOrigin, ct).ConfigureAwait(false) is not { } fallback) return null;
        _origin = Adoptable(fallback) is { } named && named != current ? named : DefaultOrigin;
        return fallback;
    }

    /// <summary>Whether this build may talk to <paramref name="origin"/>: https, and for RESPOK a host of respok.app.</summary>
    public static bool Accepts(Uri origin) => Accepts(Brand.Id, origin);

    /// <summary>
    /// The same for a given brand. The Iranian edition takes any https host
    /// (as its other apps do); RESPOK only its own domain and its subdomains,
    /// an allow-list as on Android and iOS: a RESPOK database cloned from the
    /// other edition's that still names one of its hosts would otherwise move
    /// every RESPOK install onto the other edition's servers, for good.
    /// </summary>
    internal static bool Accepts(string brand, Uri origin)
    {
        if (!origin.IsAbsoluteUri || origin.Scheme != Uri.UriSchemeHttps || origin.Host.Length == 0) return false;
        if (brand != "respok") return true;
        var host = origin.Host.ToLowerInvariant().TrimEnd('.');
        return host == "respok.app" || host.EndsWith(".respok.app", StringComparison.Ordinal);
    }

    private static Uri? Adoptable(PlatformOrigins found) =>
        found.ApiBaseUrl is { } api && Uri.TryCreate(api.Trim(), UriKind.Absolute, out var uri) && Accepts(uri)
            ? new Uri(uri.GetLeftPart(UriPartial.Authority))
            : null;

    /// <summary>
    /// Its own request rather than <see cref="Build"/>: it is asked of a host
    /// that may be about to stop being trusted, so it carries no session, and
    /// a few hundred bytes get a short timeout. Null is "no answer".
    /// </summary>
    private async Task<PlatformOrigins?> AskOriginsAsync(Uri at, CancellationToken ct)
    {
        try
        {
            using var request = new HttpRequestMessage(HttpMethod.Get, new Uri(at, "/api/platform/origins"));
            using var response = await Execute(request, TimeSpan.FromSeconds(8), ct).ConfigureAwait(false);
            if (!response.IsSuccessStatusCode) return null;
            var text = await response.Content.ReadAsStringAsync(ct).ConfigureAwait(false);
            Traffic.Received(response.Content.Headers.ContentLength ?? Encoding.UTF8.GetByteCount(text));
            return JsonSerializer.Deserialize<PlatformOrigins>(text.Length == 0 ? "null" : text, Json.Options);
        }
        catch (ApiException)
        {
            return null;
        }
        catch (JsonException)
        {
            return null;
        }
    }

    private HttpRequestMessage Build(HttpMethod method, string path, IEnumerable<KeyValuePair<string, string?>>? query, object? body)
    {
        if (!path.StartsWith("/api/", StringComparison.Ordinal)) throw new ArgumentException("Only /api/ paths are allowed.", nameof(path));
        var url = new StringBuilder(new Uri(_origin, path).ToString());
        var first = true;
        foreach (var (key, value) in query ?? [])
        {
            if (value is null) continue;
            url.Append(first ? '?' : '&').Append(Uri.EscapeDataString(key)).Append('=').Append(Uri.EscapeDataString(value));
            first = false;
        }
        var request = new HttpRequestMessage(method, url.ToString());
        if (_session.Read() is { Length: > 0 } token) request.Headers.Authorization = new AuthenticationHeaderValue("Bearer", token);
        if (body is not null)
        {
            request.Content = new StringContent(JsonSerializer.Serialize(body, Json.Options), Encoding.UTF8, "application/json");
        }
        return request;
    }

    private async Task<HttpResponseMessage> Execute(HttpRequestMessage request, TimeSpan timeout, CancellationToken ct)
    {
        using var limit = new CancellationTokenSource(timeout, _clock);
        using var cts = CancellationTokenSource.CreateLinkedTokenSource(ct, limit.Token);
        Traffic.Sent();
        try
        {
            return await _http.SendAsync(request, HttpCompletionOption.ResponseContentRead, cts.Token).ConfigureAwait(false);
        }
        catch (OperationCanceledException) when (ct.IsCancellationRequested)
        {
            throw;
        }
        catch (Exception e) when (e is HttpRequestException or OperationCanceledException)
        {
            throw new ApiException(ApiFailure.Transport, inner: e);
        }
    }

    private async Task ThrowIfFailed(HttpResponseMessage response, CancellationToken ct)
    {
        if (response.IsSuccessStatusCode) return;
        var body = await response.Content.ReadAsStringAsync(ct).ConfigureAwait(false);
        if (response.StatusCode == HttpStatusCode.Unauthorized)
        {
            Unauthorized?.Invoke(this, EventArgs.Empty);
            throw new ApiException(ApiFailure.Unauthorized, 401, body: body);
        }
        string? message = null;
        try
        {
            using var doc = JsonDocument.Parse(body);
            if (doc.RootElement.ValueKind == JsonValueKind.Object && doc.RootElement.TryGetProperty("error", out var err) && err.ValueKind == JsonValueKind.String)
                message = err.GetString();
        }
        catch (JsonException)
        {
        }
        throw new ApiException(ApiFailure.Server, (int)response.StatusCode, message, body);
    }

    public void Dispose() => _http.Dispose();

    private sealed record LoginResponse(
        [property: System.Text.Json.Serialization.JsonPropertyName("sessionToken")] string? SessionToken,
        User? User);
}

/// <summary>A revalidated GET: either a fresh body with its tag, or "what you hold is still current".</summary>
public sealed record Conditional<T>(bool NotModified, T? Value, string? ETag, long Bytes);

/// <summary>Counters only — never a URL, a header or a body.</summary>
public sealed class ApiTraffic
{
    private long _requests;
    private long _bytes;
    private long _notModified;

    public long Requests => Interlocked.Read(ref _requests);
    public long BytesReceived => Interlocked.Read(ref _bytes);
    public long NotModifiedCount => Interlocked.Read(ref _notModified);

    internal void Sent() => Interlocked.Increment(ref _requests);
    internal void Received(long bytes) => Interlocked.Add(ref _bytes, bytes);
    internal void NotModified() => Interlocked.Increment(ref _notModified);

    public override string ToString() => $"requests={Requests} bytes={BytesReceived} notModified={NotModifiedCount}";
}
