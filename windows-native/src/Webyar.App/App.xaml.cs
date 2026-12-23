using H.NotifyIcon;
using Microsoft.UI.Dispatching;
using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Controls;
using Microsoft.UI.Xaml.Media.Imaging;
using CommunityToolkit.Mvvm.Input;
using Webyar.App.Services;

namespace Webyar.App;

public partial class App : Application
{
    private readonly bool _startHidden;
    private MainWindow? _window;
    private TaskbarIcon? _tray;
    private MenuFlyoutItem? _trayOpen;
    private MenuFlyoutItem? _trayCalls;
    private MenuFlyoutItem? _trayQuit;
    private bool _trayRinging;
    private int _waitingCalls;
    private int _unread;
    private bool _quitting;

    public App(bool startHidden)
    {
        _startHidden = startHidden;
        InitializeComponent();
        Host = new AppHost(DispatcherQueue.GetForCurrentThread());
        UnhandledException += (_, e) =>
        {
            Log.Error("unhandled", e.Exception);
            e.Handled = true;
        };
        AppDomain.CurrentDomain.UnhandledException += (_, e) =>
        {
            if (e.ExceptionObject is Exception ex) Log.Error("fatal", ex);
        };
        TaskScheduler.UnobservedTaskException += (_, e) =>
        {
            Log.Error("unobserved task", e.Exception);
            e.SetObserved();
        };
    }

    public static new App Current => (App)Application.Current;

    public AppHost Host { get; }

    public MainWindow? Window => _window;

    /// <summary>True while the app is really quitting, so close-to-tray lets the window go.</summary>
    public bool Quitting => _quitting;

    protected override void OnLaunched(LaunchActivatedEventArgs args)
    {
        Log.Write($"launch {Host.Updates.CurrentVersion}");
        _ = Task.Run(() =>
        {
            FileCache.Trim();
            AvatarImages.Trim();
        });
        Host.Notifier.Invoked += OpenFromNotification;
        Host.Notifier.Register();

        _window = new MainWindow();
        CreateTray();
        Host.LanguageChanged += ApplyTrayLanguage;
        AppDomain.CurrentDomain.ProcessExit += (_, _) => _tray?.Dispose();
        ListenForSecondLaunch();

        if (!_startHidden) _window.Activate();
        _ = _window.StartAsync(Notifier.LaunchArguments());
    }

    public void ShowWindow()
    {
        if (_window is null) return;
        _window.AppWindow.Show();
        _window.Activate();
    }

    public void RestartToUpdate() => _ = RestartToUpdateAsync();

    /// <summary>
    /// "Restart and update". The app leaves only once the updater is running:
    /// when the operator declines the Windows prompt, or it cannot start, the
    /// tray icon, close-to-tray and a call under way stay as they were.
    /// </summary>
    private async Task RestartToUpdateAsync()
    {
        if (_quitting || !Host.Updates.StartApplying()) return;
        await LeaveAsync();
        Environment.Exit(0);
    }

    public void Quit() => _ = QuitAsync();

    private async Task QuitAsync()
    {
        if (_quitting) return;
        await LeaveAsync();
        Host.Updates.ApplyOnExit();
        _window?.Close();
        Exit();
    }

    /// <summary>Everything that ends before the process does.</summary>
    private async Task LeaveAsync()
    {
        _quitting = true;
        // Gone from the desktop at once: the server may take a moment to hear the rest.
        try
        {
            _tray?.Dispose();
            _window?.AppWindow.Hide();
        }
        catch (Exception e)
        {
            Log.Error("hide on quit", e);
        }
        _tray = null;
        // A call ends properly rather than just vanishing, and this copy stops
        // counting as running; both get a moment to reach the server.
        try
        {
            var wait = TimeSpan.FromSeconds(2);
            await Task.WhenAll(Views.LiveCall.EndForQuitAsync(wait), Host.Engagement.GoodbyeAsync(wait));
        }
        catch (Exception e)
        {
            Log.Error("hang up on quit", e);
        }
    }

    private void OpenFromNotification(IReadOnlyDictionary<string, string> args) =>
        Host.RunOnUi(() =>
        {
            ShowWindow();
            _window?.OpenFromNotification(args);
        });

    /// <summary>A second launch signals this event instead of starting another copy.</summary>
    private void ListenForSecondLaunch()
    {
        var activate = new EventWaitHandle(false, EventResetMode.AutoReset, Program.ActivateEventName);
        var thread = new Thread(() =>
        {
            while (activate.WaitOne()) Host.RunOnUi(ShowWindow);
        })
        { IsBackground = true, Name = "second-launch" };
        thread.Start();
    }

    private void CreateTray()
    {
        var menu = new MenuFlyout();
        _trayOpen = new MenuFlyoutItem();
        _trayOpen.Click += (_, _) => ShowWindow();
        _trayQuit = new MenuFlyoutItem();
        _trayQuit.Click += (_, _) => Quit();
        menu.Items.Add(_trayOpen);
        // While the plan has the call center: how many calls wait, and the desk one click away (the Mac's menu bar).
        _trayCalls = new MenuFlyoutItem { Visibility = Visibility.Collapsed };
        _trayCalls.Click += (_, _) =>
        {
            ShowWindow();
            _window?.Shell?.OpenPage("calls");
        };
        menu.Items.Add(_trayCalls);
        menu.Items.Add(new MenuFlyoutSeparator());
        menu.Items.Add(_trayQuit);

        _tray = new TaskbarIcon
        {
            // A fixed identity: Windows then keeps one tray entry for the app and
            // reuses it after a crash, a forced close or an update restart, instead
            // of stacking a new icon beside the dead one each launch.
            Id = TrayId(),
            // The tray needs a real .ico (BMP frames); H.NotifyIcon cannot turn a PNG into one.
            IconSource = new BitmapImage(new Uri(AppPaths.WindowIcon)),
            ContextFlyout = menu,
            ContextMenuMode = ContextMenuMode.SecondWindow,
            LeftClickCommand = new RelayCommand(ShowWindow),
            NoLeftClickDelay = true,
        };
        ApplyTrayLanguage();
        _tray.ForceCreate();
    }

    /// <summary>The tray's texts, in the app's language now; again whenever the operator picks another.</summary>
    private void ApplyTrayLanguage()
    {
        var s = Host.Strings;
        if (_trayOpen is not null) _trayOpen.Text = s["trayOpen"];
        if (_trayCalls is not null) _trayCalls.Text = s.Get("menuWaitingCalls", "count", _waitingCalls);
        if (_trayQuit is not null) _trayQuit.Text = s["trayQuit"];
        SetUnread(_unread);
    }

    /// <summary>
    /// Stable per install location: the shell binds a tray GUID to one exe path,
    /// so the installed app and a dev build each get their own.
    /// </summary>
    private static Guid TrayId()
    {
        var path = (Environment.ProcessPath ?? "Webyar").ToLowerInvariant();
        var hash = System.Security.Cryptography.MD5.HashData(System.Text.Encoding.UTF8.GetBytes("webyar-tray:" + path));
        return new Guid(hash);
    }

    /// <summary>The tray menu's waiting-calls line; hidden while the workspace has no call center (or no one is signed in).</summary>
    public void SetWaitingCalls(int count, bool callCenter)
    {
        _waitingCalls = count;
        if (_trayCalls is null) return;
        _trayCalls.Text = Host.Strings.Get("menuWaitingCalls", "count", count);
        _trayCalls.Visibility = callCenter ? Visibility.Visible : Visibility.Collapsed;
        // While calls wait, the tray icon carries a red phone, as the Mac's menu bar icon turns into one.
        var ringing = callCenter && count > 0;
        if (_tray is null || ringing == _trayRinging) return;
        _trayRinging = ringing;
        try
        {
            _tray.IconSource = new BitmapImage(new Uri(ringing ? AppPaths.CallsWaitingIcon : AppPaths.WindowIcon));
        }
        catch (Exception e)
        {
            Log.Error("tray icon", e);
        }
    }

    /// <summary>The tray tooltip carries the unread count, like the taskbar badge in the old app.</summary>
    public void SetUnread(int count)
    {
        _unread = count;
        if (_tray is null) return;
        _tray.ToolTipText = count > 0 ? $"{Host.Strings["appName"]} — {Webyar.Core.Localization.Digits.Localize(count.ToString(), Host.Strings.Language)}" : Host.Strings["appName"];
    }
}
