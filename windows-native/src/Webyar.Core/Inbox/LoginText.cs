using Webyar.Core.Api;
using Webyar.Core.Localization;

namespace Webyar.Core.Inbox;

/// <summary>
/// Why a sign-in was refused, in the words that say what to do. A wrong
/// password is only one of the server's refusals; the others are not fixed by
/// typing it again.
/// </summary>
public static class LoginText
{
    public static string For(Exception error, Strings s)
    {
        var e = error as ApiException;
        // Only in the server's own JSON answer: a proxy's page may hold any of these words.
        bool Says(string what) => e is { ServerMessage: not null, Body: { } body } && body.Contains(what, StringComparison.OrdinalIgnoreCase);
        return e?.Status switch
        {
            // Locked for a while, or a captcha asked for after a few misses, which this app cannot show: both
            // pass once the misses are forgotten, 15 minutes on. Any other 429 is the minute's limit.
            429 => s[Says("locked") ? "loginLocked" : "errorTooManyRequests"],
            400 when Says("captcha") => s["loginLocked"],
            403 when Says("passwordSetupRequired") => s["loginSetPassword"],
            403 when Says("disabled") => s["loginDisabled"],
            400 or 401 or 403 => s["loginFailed"],
            _ => ErrorText.For(error, s, unauthorized: s["loginFailed"]),
        };
    }
}
