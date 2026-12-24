namespace Webyar.Core.Inbox;

/// <summary>
/// One load of a searchable list at a time, and always for what is being
/// searched now: a search entered or cleared while a load runs is loaded as
/// soon as that one ends, instead of being dropped.
/// </summary>
public sealed class LatestSearch
{
    private bool _loading;

    /// <summary>
    /// Loads for the search as it is now, again while it has changed since.
    /// Does nothing when a load is running: that one sees the change.
    /// </summary>
    /// <param name="search">The search on show, asked again after every load.</param>
    /// <param name="load">Loads the list for a search. It runs on the caller's own (UI) context.</param>
    public async Task RunAsync(Func<string?> search, Func<string?, Task> load)
    {
        if (_loading) return;
        _loading = true;
        try
        {
            string? asked;
            do
            {
                asked = search();
                await load(asked);
            }
            while (search() != asked);
        }
        finally
        {
            _loading = false;
        }
    }
}
