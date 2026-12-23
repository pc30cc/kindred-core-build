using System.Diagnostics;
using System.Net.Http;
using System.Reflection;
using System.Text.Json;
using CommunityToolkit.Mvvm.ComponentModel;
using Velopack;
using Velopack.Sources;
using Webyar.Core.Config;

namespace Webyar.App.Services;

public enum UpdateStatus
{
    Idle,
    Checking,
    Current,
    Downloading,
    Ready,
    Failed,
    /// <summary>Not installed through Velopack (a build run from source): nothing to update.</summary>
    Unavailable,
}

/// <summary>
/// Self-update from the feed Super Admin → Windows app names, in one of two ways:
/// <list type="bullet">
/// <item>The per-user install (Webyar-Setup, as Slack and Discord install) updates
/// through Velopack, which reads `releases.&lt;channel&gt;.json`, downloads the
/// package (a delta when it can) and verifies it; "Restart and update" swaps it
/// in and reopens the app in a moment, with no Windows prompt.</item>
/// <item>A copy still installed for all users under Program Files (versions 2.2
/// to 2.5.1) takes the newest `Webyar-Setup.exe` from the feed's GitHub releases
/// and runs it silently; Windows asks the operator to allow it, once, and the
/// installer moves the app to the per-user install.</item>
/// </list>
/// Either way the update applies on the next restart, or at once when the operator agrees.
/// Only feeds on the build's allow-list are used (<see cref="UpdateFeeds"/>):
/// the feed URL comes from the server, which may be a self-hosted one, and the
/// packages are not code-signed yet.
/// </summary>
public sealed partial class UpdateService : ObservableObject
{
    private UpdateManager? _manager;
    private string? _feed;
    private string? _channel;
    private string? _rejectedFeed;
    private UpdateInfo? _pending;
    /// <summary>Program Files install: the downloaded installer waiting to run.</summary>
    private string? _pendingSetup;
    /// <summary>Its SHA-256 as GitHub published it (lower-case hex), checked again right before it runs.</summary>
    private string? _pendingSetupSha256;
    private bool _prerelease;
    private static readonly HttpClient Http = CreateHttp();

    private static HttpClient CreateHttp()
    {
        var http = new HttpClient { Timeout = TimeSpan.FromMinutes(10) };
        http.DefaultRequestHeaders.UserAgent.ParseAdd(Brand.ExeName + "-Windows");
        return http;
    }

    /// <summary>Installed by Webyar-Setup (Program Files) rather than by Velopack.</summary>
    private bool SetupInstalled => _manager is { IsInstalled: false } && File.Exists(Path.Combine(AppContext.BaseDirectory, $"Uninstall {Brand.ExeName}.exe"));
    private Timer? _timer;
    private int _busy;
    private readonly Action<Action> _ui;

    /// <param name="ui">Runs an action on the UI thread; bound properties may only change there.</param>
    public UpdateService(Action<Action> ui) => _ui = ui;

    [ObservableProperty]
    private UpdateStatus _status = UpdateStatus.Idle;

    [ObservableProperty]
    private int _progress;

    [ObservableProperty]
    private string? _availableVersion;

    [ObservableProperty]
    private bool _required;

    /// <summary>Where releases are published when Super Admin names no feed.</summary>
    public const string DefaultFeed = UpdateFeeds.SiteFeed;

    /// <summary>
    /// Extra https feed folders this build trusts, fixed at build time:
    /// the WebyarUpdateFeeds MSBuild property / environment variable (see Webyar.App.csproj).
    /// </summary>
    private static readonly string[] ExtraFeeds =
        (typeof(UpdateService).Assembly.GetCustomAttributes<AssemblyMetadataAttribute>()
            .FirstOrDefault(a => a.Key == "WebyarUpdateFeeds")?.Value ?? string.Empty)
        .Split(new[] { ';', ',', ' ' }, StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries);

    /// <summary>
    /// A trusted GitHub repository (or any URL inside it) is read through its releases, picking the newest
    /// one that carries a Velopack feed (the repository may hold other apps'
    /// releases too); a trusted web folder is a plain folder of Velopack files.
    /// Null for any feed not on the allow-list.
    /// </summary>
    internal static IUpdateSource? SourceFor(string feed, bool prerelease)
    {
        // https://github.com/<owner>/<repo>, or any page under it such as …/releases/latest/download.
        // The official GitHub feed is read from the site's mirror of it: the apps update from
        // the brand's own site, not GitHub. Beta builds (pre-releases) are not mirrored, so they still come from GitHub.
        if (UpdateFeeds.TrustedGithubRepo(feed) is { } repo) return prerelease ? new GithubSource(repo, null, true) : new SimpleWebSource(UpdateFeeds.SiteFeed);
        if (UpdateFeeds.IsTrustedWebFeed(feed, ExtraFeeds.Concat(UpdateFeeds.BuiltInWebFeeds))) return new SimpleWebSource(feed);
        return null;
    }

    public string CurrentVersion => (_manager is { IsInstalled: true } ? _manager.CurrentVersion?.ToString() : null)
        ?? typeof(UpdateService).Assembly.GetName().Version?.ToString(3) ?? "0.0.0";

    /// <summary>Applies the platform's settings; safe to call again whenever they are re-read.</summary>
    public void Configure(UpdateSettings settings)
    {
        var feed = settings.FeedUrl ?? DefaultFeed;
        var channel = settings.Channel == "beta" ? "beta" : null; // null: Velopack's default channel
        if (feed != _feed || channel != _channel)
        {
            if (SourceFor(feed, channel is not null) is not { } source)
            {
                // Not an official feed: check, download and install nothing, not even on exit.
                if (feed != _rejectedFeed) Log.Write($"update feed {feed} is not on the allow-list; self-update is off");
                _rejectedFeed = feed;
                _feed = null;
                _manager = null;
                _pending = null;
                _pendingSetup = null;
                _pendingSetupSha256 = null;
                _timer?.Dispose();
                _timer = null;
                Status = UpdateStatus.Unavailable;
                return;
            }
            _rejectedFeed = null;
            _feed = feed;
            _channel = channel;
            _manager = new UpdateManager(source, new UpdateOptions { ExplicitChannel = channel });
        }
        _prerelease = channel is not null;
        if (!_manager.IsInstalled && !SetupInstalled)
        {
            Status = UpdateStatus.Unavailable;
            return;
        }
        if (Version.TryParse(CurrentVersion.Split('-')[0], out var current)) Required = settings.IsBelowMinimum(current);
        _timer?.Dispose();
        if (settings.AutoUpdate)
        {
            var every = TimeSpan.FromMinutes(settings.CheckIntervalMinutes);
            _timer = new Timer(_ => _ = CheckAsync(), null, TimeSpan.FromSeconds(15), every);
        }
    }

    public async Task CheckAsync()
    {
        var manager = _manager;
        // Status is set through the UI thread, so it lags; this flag is the real guard.
        if (manager is null || (!manager.IsInstalled && !SetupInstalled) || _pending is not null || _pendingSetup is not null || Interlocked.Exchange(ref _busy, 1) == 1) return;
        try
        {
            if (!manager.IsInstalled)
            {
                await CheckSetupAsync().ConfigureAwait(false);
                return;
            }
            _ui(() => Status = UpdateStatus.Checking);
            var info = await manager.CheckForUpdatesAsync().ConfigureAwait(false);
            if (info is null)
            {
                _ui(() => Status = UpdateStatus.Current);
                return;
            }
            var version = info.TargetFullRelease.Version.ToString();
            _ui(() =>
            {
                AvailableVersion = version;
                Status = UpdateStatus.Downloading;
            });
            await manager.DownloadUpdatesAsync(info, p => _ui(() => Progress = p)).ConfigureAwait(false);
            _pending = info;
            _ui(() => Status = UpdateStatus.Ready);
            Log.Write($"update {version} downloaded");
        }
        catch (Exception e)
        {
            Log.Error("update", e);
            _ui(() => Status = UpdateStatus.Failed);
        }
        finally
        {
            Volatile.Write(ref _busy, 0);
        }
    }

    /// <summary>
    /// Program Files install: the newest release that carries Webyar-Setup.exe,
    /// downloaded when it is newer than this build.
    /// </summary>
    private async Task CheckSetupAsync()
    {
        _ui(() => Status = UpdateStatus.Checking);
        var release = await LatestSetupAsync().ConfigureAwait(false);
        // The tag is "v2.5.1" (or "native-v2.5.0" on releases made before that): the version is read out of it.
        if (release is null || SemVer.FromTag(release.Value.Version) is not { } version || !SemVer.TryParse(version, out var latest) ||
            !SemVer.TryParse(CurrentVersion, out var current) || SemVer.Compare(latest, current) <= 0)
        {
            Log.Write($"update check (setup): {release?.Version ?? "no installer"} is not newer than {CurrentVersion}");
            _ui(() => Status = UpdateStatus.Current);
            return;
        }
        _ui(() =>
        {
            AvailableVersion = version;
            Status = UpdateStatus.Downloading;
        });
        var dir = Path.Combine(Path.GetTempPath(), Brand.ExeName + "Update");
        Directory.CreateDirectory(dir);
        var target = Path.Combine(dir, $"{Brand.SetupName}-{version}.exe");
        var part = target + ".part";
        using (var response = await Http.GetAsync(release.Value.Url, HttpCompletionOption.ResponseHeadersRead).ConfigureAwait(false))
        {
            response.EnsureSuccessStatusCode();
            var total = response.Content.Headers.ContentLength ?? 0;
            await using var src = await response.Content.ReadAsStreamAsync().ConfigureAwait(false);
            await using (var dst = File.Create(part))
            {
                var buffer = new byte[1 << 16];
                long done = 0;
                int read, last = -1;
                while ((read = await src.ReadAsync(buffer).ConfigureAwait(false)) > 0)
                {
                    await dst.WriteAsync(buffer.AsMemory(0, read)).ConfigureAwait(false);
                    done += read;
                    var pct = total > 0 ? (int)(done * 100 / total) : 0;
                    if (pct != last) { last = pct; _ui(() => Progress = pct); }
                }
            }
        }
        // The file is checked here and again right before it runs as administrator:
        // %TEMP% is the operator's to write, and so is anything running as them.
        if (!HashMatches(part, release.Value.Sha256))
        {
            File.Delete(part);
            throw new InvalidDataException($"{Brand.SetupName}.exe {version}: SHA-256 differs from the release's");
        }
        File.Move(part, target, overwrite: true);
        _pendingSetup = target;
        _pendingSetupSha256 = release.Value.Sha256;
        _ui(() => Status = UpdateStatus.Ready);
        Log.Write($"update {version} downloaded (setup)");
    }

    /// <summary>
    /// The feed's GitHub releases, newest first; stable only unless the channel is beta.
    /// Only a trusted repository is asked, and only an installer published in
    /// its own releases is taken.
    /// </summary>
    private async Task<(string Version, string Url, string Sha256)?> LatestSetupAsync()
    {
        if (UpdateFeeds.TrustedGithubRepo(_feed ?? DefaultFeed) is not { } repo) return null;
        var ownerRepo = repo["https://github.com/".Length..];
        var json = await Http.GetStringAsync($"https://api.github.com/repos/{ownerRepo}/releases?per_page=15").ConfigureAwait(false);
        using var doc = JsonDocument.Parse(json);
        foreach (var rel in doc.RootElement.EnumerateArray())
        {
            if (rel.TryGetProperty("draft", out var draft) && draft.GetBoolean()) continue;
            if (!_prerelease && rel.TryGetProperty("prerelease", out var pre) && pre.GetBoolean()) continue;
            if (!rel.TryGetProperty("assets", out var assets)) continue;
            foreach (var asset in assets.EnumerateArray())
            {
                if (asset.GetProperty("name").GetString() != Brand.SetupName + ".exe") continue;
                var url = asset.GetProperty("browser_download_url").GetString() ?? "";
                if (!url.StartsWith(repo + "/releases/download/", StringComparison.OrdinalIgnoreCase)) continue;
                // GitHub's own digest of the uploaded file ("sha256:<hex>"); an installer without one is not run.
                var digest = asset.TryGetProperty("digest", out var d) && d.ValueKind == JsonValueKind.String ? d.GetString() ?? "" : "";
                if (!digest.StartsWith("sha256:", StringComparison.OrdinalIgnoreCase) || digest.Length != "sha256:".Length + 64)
                {
                    Log.Write($"update check (setup): {Brand.SetupName}.exe in {rel.GetProperty("tag_name").GetString()} has no SHA-256 digest; skipped");
                    continue;
                }
                return (rel.GetProperty("tag_name").GetString() ?? "", url, digest["sha256:".Length..].ToLowerInvariant());
            }
        }
        return null;
    }

    /// <summary>Runs the downloaded installer silently (Windows asks to allow it); it reopens Webyar when done.</summary>
    private bool RunSetup()
    {
        if (_pendingSetup is null || _pendingSetupSha256 is null || !File.Exists(_pendingSetup)) return false;
        try
        {
            // Held open, readable but not writable, renamable or deletable by anyone else,
            // from the check until the elevated installer has started from it.
            using var held = new FileStream(_pendingSetup, FileMode.Open, FileAccess.Read, FileShare.Read);
            if (!HashMatches(held, _pendingSetupSha256))
            {
                Log.Write("run setup: the downloaded installer changed since it was checked; not run");
                held.Dispose();
                TryDelete(_pendingSetup);
                _pendingSetup = null;
                _pendingSetupSha256 = null;
                _ui(() => Status = UpdateStatus.Failed);
                return false;
            }
            Process.Start(new ProcessStartInfo(_pendingSetup, "/silent /launch") { UseShellExecute = true, Verb = "runas" });
            return true;
        }
        catch (Exception e)
        {
            // The operator declined the Windows prompt: the update waits for the next try.
            Log.Error("run setup", e);
            return false;
        }
    }

    private static bool HashMatches(string path, string sha256)
    {
        using var file = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.Read);
        return HashMatches(file, sha256);
    }

    private static bool HashMatches(Stream file, string sha256)
    {
        file.Position = 0;
        var actual = Convert.ToHexString(System.Security.Cryptography.SHA256.HashData(file));
        return string.Equals(actual, sha256, StringComparison.OrdinalIgnoreCase);
    }

    private static void TryDelete(string path)
    {
        try { File.Delete(path); }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException) { }
    }

    /// <summary>
    /// Starts what applies the downloaded update and then opens the new version.
    /// True when it is running and the app must quit now (Velopack's updater
    /// waits a minute for that); false when nothing started, so the app goes on.
    /// </summary>
    public bool StartApplying()
    {
        if (_pendingSetup is not null) return RunSetup();
        if (_manager is null || _pending is null) return false;
        try
        {
            _manager.WaitExitThenApplyUpdates(_pending.TargetFullRelease, silent: false, restart: true);
            return true;
        }
        catch (Exception e)
        {
            Log.Error("apply update", e);
            return false;
        }
    }

    /// <summary>On the next quit, apply what is downloaded without asking.</summary>
    public void ApplyOnExit()
    {
        // A machine-wide install needs the operator's consent, which a quit cannot ask for:
        // the downloaded installer waits for "Restart and update" instead.
        if (_manager is null || _pending is null) return;
        try
        {
            _manager.WaitExitThenApplyUpdates(_pending.TargetFullRelease, silent: true, restart: false);
        }
        catch (Exception e)
        {
            Log.Error("apply on exit", e);
        }
    }
}
