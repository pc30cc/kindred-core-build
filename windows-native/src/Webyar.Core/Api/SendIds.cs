namespace Webyar.Core.Api;

/// <summary>
/// The id something composed goes out under. A send whose answer never came
/// may still have arrived, and the server knows a repeat only by its id. So
/// the same words for the same place keep their id until they went out, and
/// anything changed is a new one: under the old id the server could answer
/// with what it already sent.
///
/// An id is forgotten a while after its last try (an hour, unless told
/// otherwise): the same words by then are something said again, not that send
/// repeated.
/// </summary>
public sealed class SendIds(TimeProvider? clock = null, TimeSpan? keep = null)
{
    private readonly TimeSpan _keep = keep ?? TimeSpan.FromHours(1);
    private readonly TimeProvider _clock = clock ?? TimeProvider.System;
    private readonly Dictionary<string, (string Id, DateTimeOffset At)> _open = [];

    /// <summary>The id to send this under. Take it for every try, the first included.</summary>
    public string For(params string?[] content)
    {
        var now = _clock.GetUtcNow();
        foreach (var old in _open.Where(e => now - e.Value.At > _keep).Select(e => e.Key).ToList()) _open.Remove(old);
        var key = Key(content);
        var id = _open.TryGetValue(key, out var known) ? known.Id : Guid.NewGuid().ToString();
        _open[key] = (id, now);
        return id;
    }

    /// <summary>It went out: the same words again are a new thing to send.</summary>
    public void Sent(params string?[] content) => _open.Remove(Key(content));

    private static string Key(string?[] content) => System.Text.Json.JsonSerializer.Serialize(content);
}
