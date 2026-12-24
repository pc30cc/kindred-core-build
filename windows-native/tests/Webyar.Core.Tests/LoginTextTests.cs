using System.Net;
using Webyar.Core.Api;
using Webyar.Core.Inbox;
using Webyar.Core.Localization;
using Xunit;

namespace Webyar.Core.Tests;

public class LoginTextTests
{
    private static async Task<Exception> Refused(HttpStatusCode status, string body)
    {
        var client = new ApiClient(new MemorySessionStore(null), handler: new FakeHttp((_, _) => (status, body)));
        return await Assert.ThrowsAsync<ApiException>(() => client.LoginAsync("a@example.com", "right"));
    }

    [Theory]
    [InlineData(Language.En)]
    [InlineData(Language.Fa)]
    [InlineData(Language.Tr)]
    public async Task A_refused_sign_in_says_what_to_do(Language language)
    {
        var s = new Strings(language);
        async Task Says(string key, HttpStatusCode status, string body)
        {
            Assert.NotEqual(key, s[key]);
            Assert.Equal(s[key], LoginText.For(await Refused(status, body), s));
        }
        await Says("loginSetPassword", HttpStatusCode.Forbidden, """{"error":"Password setup required","passwordSetupRequired":true}""");
        await Says("loginDisabled", HttpStatusCode.Forbidden, """{"error":"This account has been disabled."}""");
        await Says("loginLocked", HttpStatusCode.BadRequest, """{"error":"Captcha verification required","requiresCaptcha":true}""");
        await Says("loginLocked", HttpStatusCode.TooManyRequests, """{"error":"Account temporarily locked due to too many failed attempts.","retryAfter":300}""");
        // The minute's limit is shared by everyone behind one address: a short wait, not the account's.
        await Says("errorTooManyRequests", HttpStatusCode.TooManyRequests, """{"error":"Too many attempts. Please try again later.","retryAfter":60}""");
        await Says("loginFailed", HttpStatusCode.Unauthorized, """{"error":"Invalid email or password"}""");
        await Says("loginFailed", HttpStatusCode.BadRequest, """{"error":"Invalid input"}""");
        await Says("loginFailed", HttpStatusCode.Forbidden, "<html><button disabled>Continue</button></html>");
        Assert.Equal(s["offlineBody"], LoginText.For(new ApiException(ApiFailure.Transport), s));
    }
}
