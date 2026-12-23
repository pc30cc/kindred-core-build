using Webyar.Core.Inbox;
using Xunit;

namespace Webyar.Core.Tests;

/// <summary>
/// The e-mail reader's HTML fence (MailHtml), the same cases as Android's
/// EmailReaderTest: nothing in a mail may navigate, post or run on its own.
/// </summary>
public class MailHtmlTests
{
    [Fact]
    public void DropsEverythingThatIsNotDrawing()
    {
        const string mail = """
            <!doctype html><html><head><meta http-equiv="refresh" content="0;url=https://evil.example"><base href="https://evil.example/"><link rel="stylesheet" href="https://evil.example/a.css"></head>
            <body onload="steal()"><p style="color:red">Hello <a href="javascript:steal()">here</a></p><img src=x onerror=steal()><svg/onload=steal()>
            <script>steal()</script><iframe src="https://evil.example"></iframe><form action="https://evil.example"><input name="p"><button>Go</button></form>
            <object data="x"></object><embed src="x"></body></html>
            """;
        var clean = MailHtml.Sanitize(mail);
        foreach (var bad in new[] { "<script", "steal()", "<iframe", "<form", "<input", "<button", "<meta", "<base", "<link", "<object", "<embed", "onload", "onerror", "onclick", "javascript:", "<!doctype", "<html", "<body" })
            Assert.DoesNotContain(bad, clean, StringComparison.OrdinalIgnoreCase);
        Assert.Contains("<p style=\"color:red\">Hello <a href=\"#\">here</a></p>", clean);
        Assert.Contains("<img src=x>", clean);
    }

    [Fact]
    public void ACutOffMailDoesNotSwallowThePage()
    {
        Assert.Equal("<p>a</p>", MailHtml.Sanitize("<p>a</p><style>p{color:red}"));
        Assert.Equal("<p>a</p><!-- open-->", MailHtml.Sanitize("<p>a</p><!-- open"));
        Assert.Equal("<style>p{}</style><p>b</p>", MailHtml.Sanitize("<style>p{}</style><p>b</p>"));
    }

    [Fact]
    public void KeepsLinksAndPictures()
    {
        const string mail = "<a href=\"https://example.com/x?a=1\">x</a><img src=\"https://example.com/p.png\" width=\"20\">";
        Assert.Equal(mail, MailHtml.Sanitize(mail));
    }

    /// <summary>
    /// However a mail is cut or repeated, reading it takes time in proportion
    /// to its length: a megabyte is a moment, not minutes.
    /// </summary>
    [Theory]
    [InlineData("<title>", "")]
    [InlineData("<title", "")]
    [InlineData("<title ", ">")]
    [InlineData("<title><script><select>", "")]
    [InlineData("<script></script", "")]
    [InlineData("<style></", "")]
    [InlineData("<form ", "")]
    [InlineData("<!doctype ", "")]
    [InlineData("<!-- <form ", "")]
    [InlineData("<br ", "")]
    [InlineData("<", "")]
    [InlineData(" ", "")]
    [InlineData("/ ", "on")]
    [InlineData(" onx=\"", "")]
    [InlineData("onx=1", "")]
    [InlineData("<style ", "")]
    [InlineData(" href=", "")]
    [InlineData("<a href='", "")]
    public async Task ReadingAMailTakesTimeInProportionToItsLength(string piece, string end)
    {
        var mail = "<p>a</p><a href=" + string.Concat(Enumerable.Repeat(piece, 1_000_000 / piece.Length)) + end;
        var read = Task.Run(() => { MailHtml.Sanitize(mail); MailHtml.ToText(mail); });
        Assert.Same(read, await Task.WhenAny(read, Task.Delay(TimeSpan.FromSeconds(60))));
        await read;
    }

    [Fact]
    public void WhatIsTakenOutNeverJoinsItsNeighbours()
    {
        foreach (var mail in new[]
        {
            "<me<base>ta http-equiv=refresh content=0>x",
            "<me<title>t</title>ta http-equiv=refresh content=0>x",
            "<me onx=\"1\"ta http-equiv=refresh content=0>x",
            "<me<!doctype>ta http-equiv=refresh content=0>x",
            "<<base>meta http-equiv=refresh content=0>x",
        })
            Assert.DoesNotContain("<meta", MailHtml.Sanitize(mail), StringComparison.OrdinalIgnoreCase);
    }

    [Fact]
    public void ATagCutOffAtTheEndDoesNotReachIntoThePage()
    {
        Assert.Equal("<p>a</p>", MailHtml.Sanitize("<p>a</p><form action=\"https://example.com\" "));
        Assert.Equal("<p>a</p>b", MailHtml.Sanitize("<p>a</p>b<img src=\"https://example.com/p.png"));
        // A bare "less than" is text.
        Assert.Equal("<p>a</p>1 < 2", MailHtml.Sanitize("<p>a</p>1 < 2"));
        // A comment whose end went with a tag is closed again.
        Assert.EndsWith("-->", MailHtml.Sanitize("<p>a</p><!-- <form -->"));
    }

    [Fact]
    public void AStyleSheetWithNoEndIsCutWhereverItsEndWent()
    {
        Assert.Equal("<p>a</p>", MailHtml.Sanitize("<p>a</p><style>p{}<style>b{}"));
        Assert.DoesNotContain("<style", MailHtml.Sanitize("<p>a</p><style>p{}<form </style>b"));
        Assert.Equal("<p>a</p>", MailHtml.Sanitize("<p>a</p><script>document.write('<style>')</script>"));
    }

    [Theory]
    [InlineData("<img src=\"x\"onerror=\"go()\">", "<img src=\"x\">")]
    [InlineData("<img alt=''onerror=go()>", "<img alt=''>")]
    [InlineData("<b/onclick=\"go()\"onkeyup=\"go()\">x</b>", "<b>x</b>")]
    [InlineData("<b  onclick='go()'  title=\"on time\">x</b>", "<b   title=\"on time\">x</b>")]
    public void EventAttributesGoHoweverTheyAreWritten(string mail, string clean) => Assert.Equal(clean, MailHtml.Sanitize(mail));

    [Fact]
    public void AScriptLinkGoesWhateverItsQuotes()
    {
        Assert.Equal("<a href=\"#\">x</a>", MailHtml.Sanitize("<a href=\"javascript:go('x')\">x</a>"));
        Assert.Equal("<a href=\"#\">x</a>", MailHtml.Sanitize("<a href=' javascript:go(\"x\")'>x</a>"));
        Assert.Equal("<a href=\"#\">x</a>", MailHtml.Sanitize("<a href = javascript:go('x')>x</a>"));
    }

    [Fact]
    public void BlocksGoWithTheirContentUpToTheirOwnEnd()
    {
        Assert.DoesNotContain("one", MailHtml.Sanitize("<TITLE>one</title >two"));
        Assert.EndsWith("two", MailHtml.Sanitize("<TITLE>one</title >two"));
        // Nothing closes the first, so only its tag goes; the second goes whole.
        var clean = MailHtml.Sanitize("<select>one<script>two</script>three");
        Assert.Contains("one", clean);
        Assert.DoesNotContain("two", clean);
        Assert.Contains("three", clean);
        // Another element whose name merely starts the same is left alone.
        Assert.Equal("<titles>a</titles>", MailHtml.Sanitize("<titles>a</titles>"));
    }

    [Fact]
    public void AMailWithoutATextPartReadsAsItsWords()
    {
        const string mail = "<head><title>t</title></head><style>p{}</style><p>Hello &amp; welcome</p><div>a<br>b</div>\r\n\r\n\r\n<script>go()</script>1 &lt; 2";
        Assert.Equal("Hello & welcome\na\nb\n\n1 < 2", MailHtml.ToText(mail));
    }
}
