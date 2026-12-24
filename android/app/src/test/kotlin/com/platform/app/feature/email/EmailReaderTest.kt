package com.platform.app.feature.email

import com.platform.app.core.model.EmailAddress
import com.platform.app.core.model.EmailAttachmentView
import com.platform.app.core.model.EmailBody
import com.platform.app.core.model.EmailMessageView
import com.platform.app.i18n.Language
import com.platform.app.i18n.Str
import com.platform.app.i18n.StrEmail
import java.time.Instant
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/**
 * The thread as one page, read the way the Windows app reads mail — and the
 * mail's own HTML cut down to what can only be drawn.
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class EmailReaderTest {

    private fun message(
        id: String,
        from: String,
        html: String? = null,
        text: String? = null,
        minutesAgo: Long,
        read: Boolean = true,
        attachments: List<EmailAttachmentView> = emptyList(),
    ) = EmailMessageView(
        id = id,
        direction = "inbound",
        fromAddress = from,
        toAddresses = listOf(EmailAddress("support@example.org")),
        htmlBody = html,
        textBody = text,
        snippet = text ?: "snippet of $id",
        isRead = read,
        sentAt = Instant.now().minusSeconds(minutesAgo * 60),
        attachments = attachments,
    )

    private val trail = listOf(
        message("m-1", "\"Sara Karimi\" <sara@example.com>", text = "The first mail", minutesAgo = 300),
        message("m-2", "support@example.org", text = "Our answer", minutesAgo = 200),
        message("m-3", "\"Sara Karimi\" <sara@example.com>", html = "<p>The <b>newest</b> mail</p>", minutesAgo = 10),
    )

    @Test
    fun `the newest mail comes first and open, the earlier ones folded newest first`() {
        val page = EmailReader.document("Invoice", trail, mailbox = "support@example.org", language = Language.EN)

        val newest = page.indexOf("The <b>newest</b> mail")
        val earlier = page.indexOf(StrEmail.earlierMessages(Language.EN, 2))
        val answer = page.indexOf("Our answer")
        val first = page.indexOf("The first mail")
        assertTrue(newest in 0 until earlier)
        // Newest first among the folded ones: the answer before the first mail.
        assertTrue(earlier < answer && answer < first)
        // Folded, and the earlier ones are cards with the sender's name on them.
        assertEquals(2, Regex("<details class=\"w-card\">").findAll(page).count())
        assertTrue(page.contains("Sara Karimi"))
        // The mailbox's own mail is "me".
        assertTrue(page.contains(">${StrEmail.me(Language.EN)}<"))
    }

    @Test
    fun `the preview of a mail keeps what a plain text has in angle brackets`() {
        val quoted = "Sara <sara@example.com> wrote: 1 < 2 &amp; 3"
        fun page(snippet: String?, text: String?) = EmailReader.document(
            "Invoice", listOf(trail[0].copy(snippet = snippet, textBody = text), trail[2]), mailbox = null, language = Language.EN,
        )
        fun preview(page: String) = page.substringAfter("<span class=\"w-sn\">").substringBefore("</span>")
        // A snippet of an older server still has its entities; a mail's own text never does.
        assertEquals(EmailReader.escape("Sara <sara@example.com> wrote: 1 < 2 & 3"), preview(page(quoted, null)))
        assertEquals(EmailReader.escape(quoted), preview(page(null, quoted)))
        // The mail itself, when all there is of it is the snippet.
        assertTrue(page(quoted, null).contains("<pre class=\"w-t\">" + EmailReader.escape("Sara <sara@example.com> wrote: 1 < 2 & 3")))
        assertTrue(
            EmailReader.document("Invoice", emptyList(), mailbox = null, language = Language.EN, snippet = quoted)
                .contains(EmailReader.escape("Sara <sara@example.com> wrote: 1 < 2 & 3")),
        )
        // An HTML mail without either still shows its words alone.
        val html = trail[0].copy(snippet = null, textBody = null, htmlBody = "<p>Hello <b>you</b></p>")
        assertEquals("Hello you", preview(EmailReader.document("x", listOf(html, trail[2]), mailbox = null, language = Language.EN)))
    }

    @Test
    fun `an unread earlier mail is opened for the operator`() {
        val unread = trail.mapIndexed { i, m -> if (i == 0) m.copy(isRead = false) else m }
        val page = EmailReader.document("Invoice", unread, mailbox = null, language = Language.EN)
        assertTrue(page.contains("<details class=\"w-card\" open>"))
    }

    @Test
    fun `a Persian page is laid out left to right, as mail is, and names a thread with no subject`() {
        val page = EmailReader.document("", trail, mailbox = null, language = Language.FA)
        assertTrue(page.startsWith("<!doctype html><html dir=\"ltr\">"))
        assertTrue(page.contains(EmailReader.escape(Str.emailNoSubject(Language.FA))))
    }

    @Test
    fun `what the mail brings is text, never markup of ours`() {
        val page = EmailReader.document("<script>alert(1)</script>", listOf(message("m", "<b>x</b>@y.z", text = "a < b & c", minutesAgo = 1)), null, Language.EN)
        assertFalse(page.contains("<script>alert"))
        assertTrue(page.contains("&lt;script&gt;alert(1)&lt;/script&gt;"))
        assertTrue(page.contains("a &lt; b &amp; c"))
    }

    @Test
    fun `nothing in a mail can run, submit or move the page`() {
        val html = """
            <html><head><meta http-equiv="refresh" content="0;url=https://evil.example"><base href="https://evil.example/"></head>
            <body onload="steal()"><style>p{color:red}</style>
            <script>steal()</script><iframe src="https://evil.example"></iframe>
            <form action="https://evil.example"><input name="password"><button>Go</button></form>
            <a href="javascript:steal()" onclick="steal()">click</a><p>Kept</p></body></html>
        """.trimIndent()
        val clean = EmailReader.sanitize(html, emptyList())

        listOf("<script", "steal()", "<iframe", "<form", "<input", "<meta", "<base", "onload", "onclick", "javascript:").forEach {
            assertFalse("left in: $it", clean.contains(it, ignoreCase = true))
        }
        // What makes a mail look like itself stays — its stylesheet held
        // inside its own box.
        assertTrue(clean.contains("<style>.m0 p{color:red}</style>"))
        assertTrue(clean.contains("<p>Kept</p>"))
        assertTrue(clean.contains(">click</a>"))
    }

    @Test
    fun `a picture drawn in the mail is fetched by the app and not listed again as a file`() {
        val logo = EmailAttachmentView(id = "a1b2c3d4e5f6-p1.2~18f3a9c2b1d0e4f5", filename = "logo.png", contentType = "image/png", contentId = "<logo@mail>")
        val pdf = EmailAttachmentView(id = "0f0f0f0f0f0f-p2~18f3a9c2b1d0e4f5", filename = "invoice.pdf", contentType = "application/pdf", sizeBytes = 2048)
        val m = message("m", "a@b.c", html = "<img src=\"cid:logo@mail\"> Hello", minutesAgo = 1, attachments = listOf(logo, pdf))

        val page = EmailReader.document("Hi", listOf(m), null, Language.EN)

        assertTrue(page.contains("src=\"${EmailReader.inlineUrl(logo.id)}\""))
        assertFalse(page.contains("cid:logo@mail\""))
        // The PDF is a chip that opens in the app; the logo is not a chip.
        assertTrue(page.contains("href=\"${EmailReader.escape(EmailReader.attachmentLink(pdf.id))}\""))
        assertFalse(page.contains("logo.png"))
        // Links come back to the ids they name.
        assertEquals(pdf.id, EmailReader.attachmentIdOf(EmailReader.attachmentLink(pdf.id)))
        assertEquals(logo.id, EmailReader.attachmentIdOf(EmailReader.inlineUrl(logo.id)))
        assertNull(EmailReader.attachmentIdOf("https://example.com/x"))
    }

    @Test
    fun `a plain-text mail folds the trail it quotes`() {
        val m = message("m", "a@b.c", text = "Thanks, received.\n\nOn Tue, 3 Sep 2026 at 10:04, Sara <sara@x.com> wrote:\n> Here it is.", minutesAgo = 1)
        val page = EmailReader.document("Re: file", listOf(m), null, Language.EN)
        assertTrue(page.contains("<pre class=\"w-t\">Thanks, received.</pre><details class=\"w-q\">"))
        assertTrue(page.contains("&gt; Here it is."))
    }

    @Test
    fun `a sender is their name and their address`() {
        assertEquals(MailName("Sara Karimi", "sara@example.com"), MailName.parse("\"Sara Karimi\" <sara@example.com>"))
        assertEquals(MailName("Ali", "ali@example.com"), MailName.parse("Ali <ali@example.com>"))
        assertEquals(MailName(null, "ali@example.com"), MailName.parse("ali@example.com"))
    }

    @Test
    fun `a mail's stylesheet reaches its own box and nothing else`() {
        val css = """
            <!--
            /* desktop first */
            html, body { margin:0 !important; min-width:600px }
            :root { --brand:#f00 }
            body.dark .x, table.main > td { width:600px }
            h1 { font-size:32px }
            * { box-sizing:border-box }
            @import url("https://evil.example/x.css");
            @media only screen and (max-width:600px) { .wrap { width:100% !important } body { padding:0 } }
            @font-face { font-family:Brand; src:url(https://fonts.example/b.woff2) }
            @keyframes spin { from { opacity:0 } to { opacity:1 } }
            @unknown { h1 { color:red } }
            a[title="{,}"] { color:blue }
            -->
        """.trimIndent()

        val scoped = MailCss.scope(css, "m3")

        // The page rule reaches the box, without its desktop minimum width.
        assertTrue(scoped.contains(".m3,.m3{ margin:0 !important;"))
        assertFalse(scoped.contains("min-width:600px"))
        assertTrue(scoped.contains(".m3{ --brand:#f00 }"))
        // A desktop column's width becomes the phone's.
        assertTrue(scoped.contains(".m3 .x,.m3 table.main > td{ width:100% }"))
        assertTrue(scoped.contains(".m3 h1{"))
        assertTrue(scoped.contains(".m3 *{"))
        assertTrue(scoped.contains("@media only screen and (max-width:600px){.m3 .wrap{"))
        assertTrue(scoped.contains(".m3{ padding:0 }}"))
        assertTrue(scoped.contains("@font-face{ font-family:Brand;"))
        assertTrue(scoped.contains("@keyframes spin{ from { opacity:0 } to { opacity:1 } }"))
        assertTrue(scoped.contains(".m3 a[title=\"{,}\"]{"))
        listOf("@import", "evil.example", "@unknown", "desktop first", "<!--", "-->").forEach {
            assertFalse("left in: $it", scoped.contains(it))
        }
        // Every rule names the box, so no selector reaches the reader.
        val plain = MailCss.scope(css.lines().filterNot { it.startsWith("a[title") }.joinToString("\n"), "m3")
        Regex("(^|})\\s*([^@{}][^{}]*)\\{").findAll(plain).forEach { rule ->
            val selectors = rule.groupValues[2]
            if (!selectors.trim().let { it == "from" || it == "to" }) {
                selectors.split(',').forEach { assertTrue("unscoped: $it", it.trim().startsWith(".m3")) }
            }
        }
    }

    @Test
    fun `each mail of a thread has a box of its own, and the page is held to the phone`() {
        val styled = trail.mapIndexed { i, m -> m.copy(htmlBody = "<style>p{color:#${i}${i}${i}}</style><p>mail $i</p>", textBody = null) }
        val page = EmailReader.document("Invoice", styled, mailbox = null, language = Language.EN)

        assertTrue(page.contains("<div class=\"w-b m2\" dir=\"auto\"><style>.m2 p{color:#222}</style><p>mail 2</p>"))
        assertTrue(page.contains("<div class=\"w-b m1\" dir=\"auto\"><style>.m1 p{color:#111}</style>"))
        assertTrue(page.contains("<div class=\"w-b m0\" dir=\"auto\"><style>.m0 p{color:#000}</style>"))
        // Nothing may be wider than the phone, above whatever a mail says.
        assertTrue(page.contains(".w-b:not(#w):not(#w) *{max-width:100%!important;min-width:0!important"))
        // What is wider still scrolls inside its own box, never off the page.
        assertTrue(page.contains(".w-b{position:relative;z-index:0;transform:translateZ(0);overflow-wrap:anywhere;overflow-x:auto"))
        // The reader styles no bare element, so a mail's own markup keeps its look.
        val readerCss = page.substringAfter("<style>").substringBefore("</style>")
        assertFalse(Regex("(^|})\\s*(h1|pre|details|summary)\\b").containsMatchIn(readerCss))
    }

    @Test
    fun `the subject and sender stand on the left in Persian too`() {
        val page = EmailReader.document("فاکتور مهر", trail, mailbox = null, language = Language.FA)
        val side = Regex("([^}]*)\\{unicode-bidi:plaintext;text-align:left}").find(page)!!.groupValues[1]
        listOf(".w-s", ".w-hn", ".w-hr", ".w-who", ".w-sn").forEach { assertTrue("$it not on the left", side.contains(it)) }
        assertFalse(page.contains("text-align:right"))
        // Their own direction is not set per element, which would pull them left.
        assertFalse(page.contains("<span class=\"w-hn\" dir="))
    }

    @Test
    fun `a mail cut off mid-way does not swallow the rest of the page`() {
        val titled = EmailReader.sanitize("<html><head><title>Security alert</title></head><body><p>Hi</p></body></html>", emptyList())
        assertEquals("<p>Hi</p>", titled)

        val unclosedStyle = EmailReader.sanitize("<style>p{color:red}</style><p>Kept</p><style>td{", emptyList())
        assertEquals("<style>.m0 p{color:red}</style><p>Kept</p>", unclosedStyle)

        val unclosedComment = EmailReader.sanitize("<p>Kept</p><!-- a comment with no end", emptyList())
        assertEquals("<p>Kept</p>", unclosedComment)
    }

    @Test
    fun `a removed tag leaves nothing for its neighbours to become`() {
        val nested = "<p>Hi</p><fo<form>rm method=\"post\" action=\"https://x.example\"><in<input>put type=\"password\"></fo</form>rm>" +
            "<sty<form>le>.w-hd{display:none}</sty<form>le><scr<script></script>ipt>go()</scr<script></script>ipt>"
        val clean = EmailReader.sanitize(nested, emptyList())
        listOf("<form", "<input", "<style", "<script").forEach { assertFalse("left in: $it", clean.contains(it, ignoreCase = true)) }
        assertTrue(clean.startsWith("<p>Hi</p>"))

        // Every `<` that is left starts a tag from the list.
        val tags = Regex("<(/?[a-z][a-z0-9]*)[ >]").findAll(clean).count()
        assertEquals(clean.count { it == '<' }, tags)
        assertEquals("<p>1 &lt; 2 &lt;3</p>", EmailReader.sanitize("<p>1 < 2 <3</p>", emptyList()))
        assertEquals("<a href=\"#\" title=\"a > b\">x</a>", EmailReader.sanitize("<A HREF='java&#115;cript:x' onclick=y title='a > b' HREF=z>x</A>", emptyList()))
    }

    @Test
    fun `the page says itself that nothing on it is sent, framed or run`() {
        val page = EmailReader.document("Invoice", trail, mailbox = null, language = Language.EN)
        val policy = Regex("<meta http-equiv=\"Content-Security-Policy\" content=\"([^\"]*)\">").find(page)!!
        listOf("default-src 'none'", "form-action 'none'", "frame-src 'none'", "base-uri 'none'").forEach {
            assertTrue("missing: $it", policy.groupValues[1].contains(it))
        }
        // Before anything of a mail, and with room for its pictures and fonts.
        assertTrue(policy.range.first < page.indexOf("<style>"))
        assertTrue(policy.groupValues[1].contains("img-src https: http: data:"))
        assertTrue(policy.groupValues[1].contains("font-src https:"))
    }

    @Test
    fun `a mail closes only what it opened`() {
        assertEquals("<p>x</p><div>y</div>", EmailReader.sanitize("<p>x</p></div></div></td></table></object><div>y</div></div>", emptyList()))
        assertEquals("<h1>x</h2>", EmailReader.sanitize("<h1>x</h2></h1>", emptyList()))
        // A table left open is closed, so the mail's box can end.
        assertEquals("<table><tr><td><table><tr><td>x</table></table>", EmailReader.sanitize("<table><tr><td><table><tr><td>x", emptyList()))
    }

    @Test
    fun `each mail stands in a box its markup and its stylesheet cannot name`() {
        val html = "<style>body{position:fixed;z-index:9} body ~ .w-files, html + p{top:0}</style></div></object></object><p>x</p>"
        val page = EmailReader.document("Hi", listOf(message("m", "a@b.c", html = html, minutesAgo = 1)), null, Language.EN)
        assertTrue(
            page.contains(
                "<object class=\"w-c\" role=\"group\"><div class=\"w-b m0\" dir=\"auto\">" +
                    "<style>.m0{position:fixed;z-index:9}</style><p>x</p></div></object>",
            ),
        )
        // The box is where a mail's positioned elements end, whatever the mail says about its own page.
        assertTrue(page.contains(".w-c{display:block;width:100%;position:relative;z-index:0;transform:translateZ(0);overflow:hidden}"))
    }

    @Test
    fun `a stylesheet is read where the browser reads it`() {
        val hide = ".w-hd{display:none}"
        val sheets = listOf(
            // A rule inside a rule names elements of its own.
            "p{ html:has(&) .w-hd{display:none} }",
            // An unquoted address runs to its bracket, whatever it holds.
            "p{background:url(x\");} $hide p{content:\"y\"}",
            // A quoted bracket, an escaped quote, an unclosed string or bracket.
            "html[a=\"x ,.w-hd:not([b=\"]{content:\"]) {display:none} \"}",
            "p\\\"{color:red} $hide q\\\"{color:red}",
            "p{content:\"a\n} $hide",
            "p{width:calc((1px} $hide",
            "p{background:u\\72l(x\");} $hide p{content:\"y\"}",
            "@media all{ a } $hide } $hide",
            "body.x ~ .w-hd{display:none}",
        )
        sheets.forEach { css ->
            val scoped = MailCss.scope(css, "m0")
            var at = scoped.indexOf(".w-hd")
            while (at >= 0) {
                val rule = scoped.lastIndexOfAny(charArrayOf('{', '}', ','), at) + 1
                assertTrue("unscoped in $css -> $scoped", scoped.startsWith(".m0 ", rule))
                at = scoped.indexOf(".w-hd", at + 1)
            }
        }
        // An address with quotes in it does not cost the mail the rules around it.
        assertEquals(".m0 p{background:url(a'b)}.m0 td{color:red}", MailCss.scope("p{background:url(a'b)} td{color:red}", "m0"))
        assertEquals(".m0 p{color:red}", MailCss.scope("p{color:red", "m0"))
        assertEquals(".m0 td{color:red}", MailCss.scope("body:not(.a > .b) td{color:red}", "m0"))
    }

    /** What is read is what is written: nothing done to a rule afterwards may change where it ends. */
    @Test
    fun `a rule ends for the browser where it ended here`() {
        val hide = ".w-hd{display:none}"
        // `</` is written with an escape, and a NUL becomes a letter: both can make `url(` another function.
        assertEquals(".m0 $hide", MailCss.scope("a{x:</url(a\")}b{y:\")}${hide}x{\"}", "m0"))
        assertEquals(".m0 $hide", MailCss.scope("a{x:\u0000url(a\")}b{y:\")}${hide}x{\"}", "m0"))
        // A hex escape takes the blank after it along: this is `url(` too.
        assertEquals("", MailCss.scope("a{x:\\75 rl(a\")}${hide}x{\")}", "m0"))
        assertEquals("", MailCss.scope("a{x:ur\\6c (a\")}${hide}x{\")}", "m0"))
        // A width goes only when it is the whole declaration.
        val joined = "a{;min-width:5pxurl(a\")}${hide}x{\")}"
        assertEquals(".m0 $joined", MailCss.scope(joined, "m0"))
        assertEquals(".m0 a{;color:red}", MailCss.scope("a{min-width:600px;color:red}", "m0"))
        // An escaped blank before the bracket.
        assertEquals("", MailCss.scope("@keyframes x\\ {from{top:0}$hide}", "m0"))
        assertEquals(".m0 td{color:red}", MailCss.scope("p\\ ,td{color:red}p\\ {color:red}", "m0"))
    }

    /** A popover is drawn above everything on the page, whatever box it stands in. */
    @Test
    fun `a mail brings nothing the browser draws above the page`() {
        assertEquals("<div id=\"p\">x</div>", EmailReader.sanitize("<div popover id=p>x</div>", emptyList()))
        assertEquals("<div>x</div>", EmailReader.sanitize("<div POPOVER='hint'>x</div>", emptyList()))
    }

    @Test
    fun `a mail's font never takes the name of one the reader writes with`() {
        val css = "@font-face{font-family:'Vazirmatn';src:url(https://x.example/a.woff2)}" +
            "@font-face{src:url(https://x.example/a.woff2);font-family: \"Segoe  UI\" }" +
            "@font-face{font-family:R\\6fboto;src:url(https://x.example/a.woff2)}" +
            "@font-face{font-family:Brand;src:url(https://x.example/b.woff2)}"
        assertEquals("@font-face{font-family:Brand;src:url(https://x.example/b.woff2)}", MailCss.scope(css, "m0"))
    }

    /** Twice the mail is twice the work: a megabyte of any one thing is read in moments. */
    @Test(timeout = 60_000)
    fun `a mail of any shape is read in time with its length`() {
        val pieces = listOf(
            "<title>", "<style>", "<", "<title ", "<!--", "<!-- --", "</", "</title", "<a \"", "<a b=", "<div>", "</div>",
            "<table><tr><td>", "<style>/*", "<style>a{", "<style>@media a{", "<style>(</style>", "<style>a{}</style>", "&#", " ", "\n> ", "On ",
        )
        pieces.forEach { piece ->
            val html = piece.repeat(1_000_000 / piece.length)
            val style = "<style>" + piece.repeat(1_000_000 / piece.length) + "</style>"
            EmailReader.sanitize(html, emptyList())
            EmailReader.sanitize(style, emptyList())
            EmailBody.splitQuoted(EmailBody.plainText(html))
            MailName.parse("\"$html <a@b.c>")
        }
    }

    @Test
    fun `a desktop mail's fixed widths let go, so it reflows to the phone`() {
        val html = "<table width=\"600\" style=\"width:600px;min-width:600px\"><tr>" +
            "<td width=\"268\" style=\"width:268px;padding:12px\"><div style=\"width:256px;height:110px\">box</div>" +
            "<img src=\"https://x.example/a.png\" width=\"600\" style=\"width:600px\"><span style=\"width:24px\">i</span></td>" +
            "</tr></table><table width=\"120\"><tr><td>button</td></tr></table>"

        val clean = EmailReader.sanitize(html, emptyList())

        // The wrapper is the phone's column, without a minimum.
        assertTrue(clean.contains("<table width=\"100%\" style=\"width:100%;\">"))
        // A cell's width is the table's to decide; a box takes the width it is given.
        assertFalse(clean.contains("width=\"268\""))
        assertTrue(clean.contains("style=\"width:auto;padding:12px\""))
        assertTrue(clean.contains("<div style=\"width:auto;height:110px\">"))
        // Pictures, and small fixed things, keep their sizes.
        assertTrue(clean.contains("width=\"600\" style=\"width:600px\">"))
        assertTrue(clean.contains("<span style=\"width:24px\">"))
        // A small table (a button) is left to its content.
        assertFalse(clean.contains("width=\"120\""))
    }
}
