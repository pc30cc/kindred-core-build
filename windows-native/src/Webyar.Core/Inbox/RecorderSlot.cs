namespace Webyar.Core.Inbox;

/// <summary>A voice recorder as <see cref="RecorderSlot{T}"/> needs it.</summary>
public interface INoteRecorder
{
    /// <summary>Opens the microphone; takes a moment, and throws when Windows refuses it.</summary>
    Task StartAsync();

    /// <summary>Throws the recording away and lets go of the microphone.</summary>
    Task CancelAsync();
}

/// <summary>
/// A composer's one voice recorder. Opening the microphone takes a moment, in
/// which it may be asked for again or the chat may be left: a second start
/// waits for nothing and opens nothing, and a recorder let go while it was
/// opening ends itself once it has opened. No microphone is ever left on
/// without someone holding it. UI thread only.
/// </summary>
public sealed class RecorderSlot<T> where T : class, INoteRecorder
{
    private T? _held;
    private bool _opened;

    /// <summary>The recorder that is recording; null while one is still opening.</summary>
    public T? Running => _opened ? _held : null;

    /// <summary>
    /// True once <paramref name="recorder"/> records and is this slot's. False
    /// when another one was opening or recording, or it was let go meanwhile.
    /// Throws what the recorder threw; it is let go of by then.
    /// </summary>
    public async Task<bool> StartAsync(T recorder)
    {
        if (_held is not null) return false;
        _held = recorder;
        _opened = false;
        try
        {
            await recorder.StartAsync();
        }
        catch
        {
            if (ReferenceEquals(_held, recorder)) _held = null;
            await recorder.CancelAsync();
            throw;
        }
        if (!ReferenceEquals(_held, recorder))
        {
            await recorder.CancelAsync();
            return false;
        }
        return _opened = true;
    }

    /// <summary>
    /// Empties the slot. The recorder that was recording is the caller's to
    /// stop or cancel; for one still opening there is nothing to do (null).
    /// </summary>
    public T? Release()
    {
        var recorder = Running;
        _held = null;
        _opened = false;
        return recorder;
    }
}
