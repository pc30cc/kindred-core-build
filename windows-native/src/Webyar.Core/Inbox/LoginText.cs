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
        bool Says(string what) => $"{e?.ServerMessage} {e?.Body}".Contains(what, StringComparison.OrdinalIgnoreCase);
        return e?.Status switch
        {
            // Locked for a while, or a captcha asked for after a few misses, which this app cannot show: both pass by waiting.
            429 => s["loginLocked"],
            400 when Says("captcha") => s["loginLocked"],
            403 when Says("passwordSetupRequired") => s["loginSetPassword"],
            403 when Says("disabled") => s["loginDisabled"],
            400 or 401 or 403 => s["loginFailed"],
            _ => ErrorText.For(error, s, unauthorized: s["loginFailed"]),
        };
    }
}
