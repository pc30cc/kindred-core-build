namespace Webyar.Core.Sync;

/// <summary>
/// What was sent from a composer and is not the server's yet, kept with the
/// chat it was written to for as long as the operator is signed in. Opening
/// another chat meanwhile neither loses a message that then fails nor lets it
/// turn up anywhere else: it waits where it was written, with everything a
/// retry needs, until it is delivered or discarded.
/// </summary>
/// <typeparam name="TItem">The bubble, known by its identity.</typeparam>
/// <typeparam name="TSend">What sending it again takes.</typeparam>
public sealed class SendBook<TItem, TSend> where TItem : class
{
    private readonly object _gate = new();
    private readonly Dictionary<string, List<(TItem Item, TSend Send)>> _chats = [];

    public void Add(string chat, TItem item, TSend send)
    {
        lock (_gate)
        {
            if (!_chats.TryGetValue(chat, out var list)) _chats[chat] = list = [];
            list.Add((item, send));
        }
    }

    /// <summary>One chat's own messages, in the order they were written.</summary>
    public IReadOnlyList<TItem> For(string chat)
    {
        lock (_gate) return _chats.TryGetValue(chat, out var list) ? list.Select(e => e.Item).ToList() : [];
    }

    /// <summary>False once it was delivered or discarded, or the operator signed out: nothing is left to mark or retry.</summary>
    public bool TryGet(string chat, TItem item, out TSend send)
    {
        lock (_gate)
        {
            var at = IndexOf(chat, item, out var list);
            send = at < 0 ? default! : list[at].Send;
            return at >= 0;
        }
    }

    public bool Remove(string chat, TItem item)
    {
        lock (_gate)
        {
            var at = IndexOf(chat, item, out var list);
            if (at < 0) return false;
            list.RemoveAt(at);
            if (list.Count == 0) _chats.Remove(chat);
            return true;
        }
    }

    /// <summary>Sign-out: nothing one operator wrote is there for the next.</summary>
    public void Clear()
    {
        lock (_gate) _chats.Clear();
    }

    private int IndexOf(string chat, TItem item, out List<(TItem Item, TSend Send)> list) =>
        _chats.TryGetValue(chat, out list!) ? list.FindIndex(e => ReferenceEquals(e.Item, item)) : -1;
}
