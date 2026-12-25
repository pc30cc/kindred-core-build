import Foundation
import XCTest
@testable import Webyar

/// The mail's pure parts: addresses as people type them, a mail as text, and
/// the page a thread is read on — what it keeps of a mail's HTML and what it
/// takes out.
final class EmailReaderTests: XCTestCase {
    // MARK: Addresses

    func testAddressesSplitOnCommasSemicolonsAndLinesButNotInsideAName() {
        XCTAssertEqual(
            EmailAddressing.list(#"a@x.com, b@y.org; "Ahmadi, Sara" <sara@z.io>"# + "\nc@w.net"),
            ["a@x.com", "b@y.org", "sara@z.io", "c@w.net"]
        )
        // Bare addresses separated by spaces, and the same one twice in another case.
        XCTAssertEqual(EmailAddressing.list("a@x.com b@y.org A@X.com"), ["a@x.com", "b@y.org"])
        XCTAssertEqual(EmailAddressing.list("  ,; "), [])
    }

    func testAnAddressAndWhetherItIsOne() {
        XCTAssertEqual(EmailAddressing.address("Sara <sara@x.com>"), "sara@x.com")
        XCTAssertEqual(EmailAddressing.address(" sara@x.com "), "sara@x.com")
        XCTAssertTrue(EmailAddressing.same("Sara <SARA@x.com>", "sara@X.com"))
        XCTAssertFalse(EmailAddressing.same("sara@x.com", "sam@x.com"))
        XCTAssertTrue(EmailAddressing.isValid("sara@example.co.uk"))
        for bad in ["sara", "sara@", "@x.com", "sara@x", "sa ra@x.com", "a@b@c.com"] {
            XCTAssertFalse(EmailAddressing.isValid(bad), bad)
        }
    }

    func testANameAndItsAddress() {
        XCTAssertEqual(MailName.parse(#""Sara Karimi" <sara@x.com>"#), MailName(name: "Sara Karimi", email: "sara@x.com"))
        XCTAssertEqual(MailName.parse("Google <no-reply@accounts.google.com>").display, "Google")
        XCTAssertEqual(MailName.parse("sara@x.com"), MailName(name: nil, email: "sara@x.com"))
        XCTAssertEqual(MailName.parse(#""" <a@b.co>"#).display, "a@b.co")
    }

    // MARK: A mail as text

    func testHTMLAsText() {
        let html = "<html><head><style>p{color:red}</style></head><body><p>Hello&nbsp;there</p>"
            + "<div>Line&#8212;two &amp;mdash; &#x2014;</div><script>alert(1)</script></body></html>"
        XCTAssertEqual(EmailBody.plainText(from: html), "Hello there\nLine—two &mdash; —")
        // A sign that starts no tag is text; one with no end stays; a comment goes whole.
        XCTAssertEqual(EmailBody.plainText(from: "1 < 2<br>3 > 2<!--[if mso]><p>x</p><![endif]--></PRE >4 <b"), "1 < 2\n3 > 2\n4 <b")
        XCTAssertEqual(EmailBody.plainText(from: "<STYLE a>p{}</style >a<header>b</header><script>c"), "abc")
    }

    func testTheQuotedTrailIsSplitOff() {
        let mail = "Thanks, that works.\n\nOn Tue, 3 Sep 2026 at 10:04, Sara <sara@x.com> wrote:\n> Try again?"
        let split = EmailBody.splitQuoted(mail)
        XCTAssertEqual(split.fresh, "Thanks, that works.")
        XCTAssertEqual(split.quoted, "On Tue, 3 Sep 2026 at 10:04, Sara <sara@x.com> wrote:\n> Try again?")
        // Nothing quoted, or a "quote" that would be the whole mail: no trail.
        XCTAssertNil(EmailBody.splitQuoted("Just a note.").quoted)
        XCTAssertNil(EmailBody.splitQuoted("> all of it\n> quoted").quoted)
    }

    // MARK: The page

    func testScriptsFramesFormsAndHandlersAreTakenOut() {
        let html = #"<div onclick="steal()">Hi<script>alert(1)</script><iframe src="https://x"></iframe>"#
            + #"<form action="https://x"><input name="p"></form><meta http-equiv="refresh" content="0;url=https://x">"#
            + #"<a href="javascript:alert(1)">link</a><img src="https://x/p.png" onerror="boom()"></div>"#
        let clean = EmailReader.sanitize(html, attachments: [])
        for gone in ["<script", "alert(1)<", "<iframe", "<form", "<input", "<meta", "onclick", "onerror", "javascript:"] {
            XCTAssertFalse(clean.lowercased().contains(gone), "\(gone) survived: \(clean)")
        }
        XCTAssertTrue(clean.contains(#"<img src="https://x/p.png">"#), clean)
        XCTAssertTrue(clean.contains("Hi"))
    }

    func testAnInlinePictureComesFromTheAppsOwnScheme() {
        let attachment = EmailAttachmentView(
            id: "att 1", filename: "logo.png", contentType: "image/png", sizeBytes: 10, contentId: "<logo@mail>", url: nil
        )
        let clean = EmailReader.sanitize(#"<img src="cid:logo@mail"><img src='cid:other'>"#, attachments: [attachment])
        XCTAssertTrue(clean.contains(#"src="webyar-inline://part/att%201""#), clean)
        XCTAssertTrue(clean.contains("cid:other"), "a picture with no part stays as it was")
        XCTAssertEqual(EmailReader.attachmentID(of: "webyar-inline://part/att%201"), "att 1")
        XCTAssertEqual(EmailReader.attachmentID(of: EmailReader.attachmentLink("a/b")), "a/b")
        XCTAssertNil(EmailReader.attachmentID(of: "https://example.com/a"))
    }

    func testADesktopMailLetsGoOfItsWidths() {
        let html = #"<table width="600" style="width:600px;min-width:600px"><tr><td width="300">x</td></tr></table>"#
            + #"<div style="width: 640px">wide</div><img width="600" src="a.png"><span style="width:20px">icon</span>"#
        let clean = EmailReader.sanitize(html, attachments: [])
        XCTAssertTrue(clean.contains(#"<table width="100%" style="width:100%;">"#), clean)
        XCTAssertTrue(clean.contains("<td>x</td>"), "a cell's width is left to the table: \(clean)")
        XCTAssertTrue(clean.contains(#"<div style="width:auto">"#), clean)
        // Pictures and the small fixed things keep their sizes.
        XCTAssertTrue(clean.contains(#"<img width="600" src="a.png">"#), clean)
        XCTAssertTrue(clean.contains(#"style="width:20px""#), clean)
    }

    func testAMailCutOffMidwayDoesNotTakeThePageWithIt() {
        XCTAssertEqual(EmailReader.sanitize("<p>Hi</p><style>p{color:red}", attachments: []), "<p>Hi</p>")
        XCTAssertEqual(EmailReader.sanitize("<p>Hi</p><!-- unclosed", attachments: []), "<p>Hi</p>")
    }

    func testAMailsStylesheetStaysInsideTheMail() {
        let css = "body{min-width:600px;color:#333} html > body p, .x{margin:0} table{width:640px}"
            + " @media (max-width:600px){h1{font-size:20px}} @import url(x.css); @font-face{font-family:F}"
        XCTAssertEqual(
            MailCss.scope(css, scope: "m0"),
            ".m0{;color:#333}.m0 p,.m0 .x{margin:0}.m0 table{width:100%}"
                + "@media (max-width:600px){.m0 h1{font-size:20px}}@font-face{font-family:F}"
        )
        XCTAssertEqual(
            EmailReader.sanitize("<style>td{padding:4px}</style><p>x</p>", attachments: [], scope: "m3"),
            "<style>.m3 td{padding:4px}</style><p>x</p>"
        )
    }

    func testARemovedTagLeavesNothingForItsNeighboursToBecome() {
        let nested = #"<p>Hi</p><fo<form>rm method="post" action="https://x.example"><in<input>put type="password"></fo</form>rm>"#
            + "<sty<form>le>.w-hd{display:none}</sty<form>le><sty<base>le>.w-hd{display:none}</sty<base>le>"
            + "<scr<script></script>ipt>go()</scr<script></script>ipt><ifr onx=\"1\"ame src=x></obj onx=\"1\"ect>"
        let clean = EmailReader.sanitize(nested, attachments: [])
        for gone in ["<form", "<input", "<style", "<script", "<iframe", "</object"] {
            XCTAssertFalse(clean.lowercased().contains(gone), "\(gone) survived: \(clean)")
        }
        XCTAssertTrue(clean.hasPrefix("<p>Hi</p>"), clean)
        XCTAssertEqual(EmailReader.sanitize("<p>1 < 2 <3</p>", attachments: []), "<p>1 &lt; 2 &lt;3</p>")
        XCTAssertEqual(
            EmailReader.sanitize("<A HREF='java&#115;cript:x' onclick=y title='a > b' HREF=z>x</A>", attachments: []),
            ##"<a href="#" title="a > b">x</a>"##
        )
        XCTAssertEqual(EmailReader.sanitize("<a href=\"java\nscript&colon;x\">x</a>", attachments: []), ##"<a href="#">x</a>"##)
    }

    func testAMailClosesOnlyWhatItOpened() {
        XCTAssertEqual(
            EmailReader.sanitize("<p>x</p></div></div></td></table></object><div>y</div></div>", attachments: []), "<p>x</p><div>y</div>"
        )
        XCTAssertEqual(EmailReader.sanitize("<h1>x</h2></h1>", attachments: []), "<h1>x</h2>")
        // A table left open is closed, so the mail's box can end.
        XCTAssertEqual(
            EmailReader.sanitize("<table><tr><td><table><tr><td>x", attachments: []), "<table><tr><td><table><tr><td>x</table></table>"
        )
    }

    func testAMailStandsInABoxItsMarkupAndItsStylesheetCannotName() {
        let html = "<style>body{position:fixed;z-index:9} body ~ .w-files, html + p{top:0}</style></div></object></object><p>x</p>"
        let page = EmailReader.document(
            subject: "Hi", messages: [message("1", from: "a@b.co", text: "", read: true, html: html)], mailbox: nil, language: .en
        )
        XCTAssertTrue(page.contains(
            "<object class=\"w-c\" role=\"group\"><div class=\"w-b m0\" dir=\"auto\">"
                + "<style>.m0{position:fixed;z-index:9}</style><p>x</p></div></object>"
        ), page)
        // The box is where a mail's positioned elements end, whatever the mail says about its own page.
        XCTAssertTrue(page.contains(".w-c{display:block;width:100%;position:relative;z-index:0;transform:translateZ(0);overflow:hidden}"))
    }

    func testAStylesheetIsReadWhereTheBrowserReadsIt() {
        let hide = ".w-hd{display:none}"
        let sheets = [
            // A rule inside a rule names elements of its own.
            "p{ html:has(&) .w-hd{display:none} }",
            // An unquoted address runs to its bracket, whatever it holds.
            #"p{background:url(x");} "# + hide + #" p{content:"y"}"#,
            // A quoted bracket, an escaped quote, an unclosed string or bracket.
            #"html[a="x ,.w-hd:not([b="]{content:"]) {display:none} "}"#,
            #"p\"{color:red} "# + hide + #" q\"{color:red}"#,
            "p{content:\"a\n} " + hide,
            "p{content:\"a\r\n} " + hide,
            "p{width:calc((1px} " + hide,
            #"p{background:u\72l(x");} "# + hide + #" p{content:"y"}"#,
            // An escaped blank is part of the name, also where a comment stood.
            #"@keyframes x\ {from{color:red} "# + hide + "}",
            #"@keyframes x\/* */{from{color:red} "# + hide + "}",
            "@keyframes x\\\u{00A0}{from{color:red} " + hide + "}",
            #"p\ {color:red} "# + hide,
            "@media all{ a } " + hide + " } " + hide,
            "body.x ~ .w-hd{display:none}",
            "\u{0600}" + hide + " p{}\u{0600}" + hide,
        ]
        for css in sheets {
            let scoped = MailCss.scope(css, scope: "m0")
            var rest = Substring(scoped)
            while let found = rest.range(of: ".w-hd") {
                let start = scoped[..<found.lowerBound].lastIndex { "{},".contains($0) }.map { scoped.index(after: $0) } ?? scoped.startIndex
                XCTAssertTrue(scoped[start...].hasPrefix(".m0 "), "unscoped in \(css) -> \(scoped)")
                rest = rest[found.upperBound...]
            }
        }
        // An address with quotes in it does not cost the mail the rules around it.
        XCTAssertEqual(MailCss.scope("p{background:url(a'b)} td{color:red}", scope: "m0"), ".m0 p{background:url(a'b)}.m0 td{color:red}")
        XCTAssertEqual(MailCss.scope("p{color:red", scope: "m0"), ".m0 p{color:red}")
        XCTAssertEqual(MailCss.scope(#".a\\{color:red} .b\:c {color:red}"#, scope: "m0"), #".m0 .a\\{color:red}.m0 .b\:c{color:red}"#)
        XCTAssertEqual(MailCss.scope("body:not(.a > .b) td{color:red}", scope: "m0"), ".m0 td{color:red}")
    }

    func testAMailsFontNeverTakesTheNameOfOneTheReaderWritesWith() {
        let css = "@font-face{font-family:'Vazirmatn';src:url(https://x.example/a.woff2)}"
            + "@font-face{src:url(https://x.example/a.woff2);font-family: \"SF  Pro Text\" }"
            + "@font-face{font-family:T\\61homa;src:url(https://x.example/a.woff2)}"
            + "@font-face{font-family:Brand;src:url(https://x.example/b.woff2)}"
        XCTAssertEqual(MailCss.scope(css, scope: "m0"), "@font-face{font-family:Brand;src:url(https://x.example/b.woff2)}")
    }

    /// What is read is what is written: nothing done to a rule afterwards may
    /// change where it ends. Case for case Android's `EmailReaderTest`.
    func testARuleEndsForTheBrowserWhereItEndedHere() {
        let hide = ".w-hd{display:none}"
        // `</` is written with an escape, and a NUL becomes a letter: both can make `url(` another function.
        XCTAssertEqual(MailCss.scope("a{x:</url(a\")}b{y:\")}\(hide)x{\"}", scope: "m0"), ".m0 \(hide)")
        XCTAssertEqual(MailCss.scope("a{x:\0url(a\")}b{y:\")}\(hide)x{\"}", scope: "m0"), ".m0 \(hide)")
        // A hex escape takes the blank after it along: this is `url(` too.
        XCTAssertEqual(MailCss.scope("a{x:\\75 rl(a\")}\(hide)x{\")}", scope: "m0"), "")
        XCTAssertEqual(MailCss.scope("a{x:ur\\6c (a\")}\(hide)x{\")}", scope: "m0"), "")
        // A width goes only when it is the whole declaration.
        let joined = "a{;min-width:5pxurl(a\")}\(hide)x{\")}"
        XCTAssertEqual(MailCss.scope(joined, scope: "m0"), ".m0 \(joined)")
        XCTAssertEqual(MailCss.scope("a{min-width:600px;color:red}", scope: "m0"), ".m0 a{;color:red}")
        // An escaped blank before the bracket or a comma.
        XCTAssertEqual(MailCss.scope("@keyframes x\\ {from{top:0}\(hide)}", scope: "m0"), "")
        XCTAssertEqual(MailCss.scope("p\\ ,td{color:red}p\\ {color:red}", scope: "m0"), ".m0 td{color:red}")
    }

    /// A popover is drawn above everything on the page, whatever box it stands in.
    func testAMailBringsNothingTheBrowserDrawsAboveThePage() {
        XCTAssertEqual(EmailReader.sanitize("<div popover id=p>x</div>", attachments: []), "<div id=\"p\">x</div>")
        XCTAssertEqual(EmailReader.sanitize("<div POPOVER='hint'>x</div>", attachments: []), "<div>x</div>")
    }

    func testTextOfAMailIsNeverMarkupWhateverStandsBesideIt() {
        // An Arabic number sign joins what follows it into one character.
        XCTAssertEqual(EmailReader.escape("\u{0600}<b>\u{0301}&\u{0600}\""), "\u{0600}&lt;b&gt;\u{0301}&amp;\u{0600}&quot;")
        XCTAssertFalse(EmailReader.sanitize("\u{0600}<script>x</script>\u{0600}<iframe>", attachments: []).contains("<"))
        XCTAssertEqual(EmailBody.plainText(from: "a\u{0600}<b>c</b>"), "a\u{0600}c")
    }

    /// Twice the mail is twice the work, whatever it is made of.
    func testAMailOfAnyShapeIsReadInTimeWithItsLength() {
        let pieces = [
            "<title>", "<head>", "<style>", "<", "<title ", "<!--", "<!-- --", "</", "</title", "<a \"", "<a b=", "<div>", "</div>",
            "<table><tr><td>", "<style>/*", "<style>a{", "<style>@media a{", "<style>(</style>", "<style>a{}</style>", "&#", " ", "\n> ", "On ",
            "<p style=\"width:1px       ",
        ]
        for piece in pieces {
            let html = String(repeating: piece, count: 100_000 / piece.count)
            let began = clock()
            _ = EmailReader.sanitize(html, attachments: [])
            _ = EmailReader.sanitize("<style>" + html + "</style>", attachments: [])
            _ = EmailReader.sanitize("<p style='width:1px" + html + "x'>", attachments: [])
            _ = EmailBody.splitQuoted(EmailBody.plainText(from: html))
            _ = EmailBody.splitQuoted("a" + html + "b\n> c")
            _ = EmailBody.splitQuoted(html)
            // The processor's own time: this machine may be busy with other things.
            let seconds = Double(clock() - began) / Double(CLOCKS_PER_SEC)
            XCTAssertLessThan(seconds, 5, "\(piece) took \(seconds) s")
        }
    }

    func testThePageNewestFirstWithTheEarlierOnesFolded() {
        let older = message("1", from: #""Sara" <sara@x.com>"#, text: "First <b>question</b>", read: true)
        let newer = message("2", from: "shop@acme.com", text: "Answer", read: true, outbound: true)
        let page = EmailReader.document(subject: "Order <42>", messages: [older, newer], mailbox: "shop@acme.com", language: .en)
        XCTAssertTrue(page.contains("<h1 class=\"w-s\">Order &lt;42&gt;</h1>"))
        XCTAssertTrue(page.contains("2 messages"), page)
        // The newest is open at the top, by the mailbox itself: «me».
        XCTAssertTrue(page.contains("<span class=\"w-hn\">\(EmailStr.me(.en))</span>"), page)
        // The earlier one is folded, its words escaped.
        XCTAssertTrue(page.contains("<details class=\"w-card\"><summary>"))
        XCTAssertTrue(page.contains("First &lt;b&gt;question&lt;/b&gt;"))
        XCTAssertFalse(page.contains("<b>question</b>"))
        XCTAssertLessThan(page.range(of: "Answer")!.lowerBound, page.range(of: "First &lt;b&gt;")!.lowerBound)
    }

    func testThePreviewKeepsWhatAPlainTextHasInAngleBrackets() {
        let quoted = "Sara <sara@x.com> wrote: 1 < 2 &amp; 3"
        let decoded = EmailReader.escape("Sara <sara@x.com> wrote: 1 < 2 & 3")
        func page(snippet: String?, text: String?, html: String? = nil) -> String {
            let older = EmailMessageView(
                id: "1", externalMessageId: nil, direction: "inbound", fromAddress: "a@b.co",
                toAddresses: nil, ccAddresses: nil, textBody: text, htmlBody: html,
                snippet: snippet, isRead: true, deliveryStatus: nil, deliveryError: nil, sentAt: nil, attachments: nil
            )
            let latest = message("2", from: "a@b.co", text: "Latest", read: true)
            return EmailReader.document(subject: "x", messages: [older, latest], mailbox: nil, language: .en)
        }
        func preview(_ page: String) -> String {
            page.components(separatedBy: "<span class=\"w-sn\">")[1].components(separatedBy: "</span>")[0]
        }
        // A snippet of an older server still has its entities; a mail's own text never does.
        XCTAssertEqual(preview(page(snippet: quoted, text: nil)), decoded)
        XCTAssertEqual(preview(page(snippet: nil, text: quoted)), EmailReader.escape(quoted))
        // The mail itself, when all there is of it is the snippet.
        XCTAssertTrue(page(snippet: quoted, text: nil).contains("<pre class=\"w-t\">" + decoded))
        XCTAssertTrue(EmailReader.document(subject: "x", messages: [], mailbox: nil, language: .en, snippet: quoted).contains(decoded))
        // An HTML mail without either still shows its words alone.
        XCTAssertEqual(preview(page(snippet: nil, text: nil, html: "<p>Hello <b>you</b></p>")), "Hello you")
    }

    func testAnUnreadEarlierMailIsOpenedAndAFileIsAChip() {
        let unread = message("1", from: "a@b.co", text: "Unread one", read: false, files: [
            EmailAttachmentView(id: "f1", filename: "invoice.pdf", contentType: "application/pdf", sizeBytes: 2048, contentId: nil, url: nil),
        ])
        let latest = message("2", from: "a@b.co", text: "Latest", read: true)
        let page = EmailReader.document(subject: nil, messages: [unread, latest], mailbox: nil, language: .fa)
        XCTAssertTrue(page.contains("<details class=\"w-card\" open>"), page)
        XCTAssertTrue(page.contains("href=\"webyar-attachment:f1\""), page)
        XCTAssertTrue(page.contains("invoice.pdf"))
    }

    func testAFilesNameOnDisk() {
        func file(_ name: String?, _ type: String?) -> EmailAttachmentView {
            EmailAttachmentView(id: "f", filename: name, contentType: type, sizeBytes: nil, contentId: nil, url: nil)
        }
        XCTAssertEqual(EmailReader.fileExtension(file("Invoice.PDF", "application/octet-stream")), "PDF")
        XCTAssertEqual(EmailReader.fileExtension(file("scan", "image/jpeg; name=scan")), "jpg")
        XCTAssertEqual(EmailReader.fileExtension(file("report.", "application/pdf")), "pdf")
        XCTAssertNil(EmailReader.fileExtension(file(nil, "application/x-unknown")))
    }

    func testOneSenderHasOneColourOnEveryPhone() {
        // Java's `String.hashCode`, as the Android app computes it.
        XCTAssertEqual(MailHue.of("sara@example.com"), MailHue.of("SARA@example.com"))
        XCTAssertEqual(MailHue.of(""), 0)
        XCTAssertEqual(MailHue.of("a"), 97)
        // "hello".hashCode() == 99162322, and 99162322 % 360 == 322.
        XCTAssertEqual(MailHue.of("hello"), 322)
        // A negative hash is read unsigned, as the Android app reads it.
        XCTAssertTrue((0..<360).contains(MailHue.of("no-reply@accounts.google.com")))
    }

    // MARK: The inbox's way in

    func testOneMailboxIsTheMailboxAndSeveralAreNamed() {
        let one = EmailEntry.entries(.en, mailboxes: [EmailMailbox(provider: "gmail", address: "a@x.com", unread: 3)], unread: 3)
        XCTAssertEqual(one, [EmailEntry(provider: "gmail", label: "Email", unread: 3)])
        XCTAssertEqual(EmailEntry.entries(.en, mailboxes: [], unread: 0), [EmailEntry(provider: nil, label: "Email", unread: 0)])

        let two = EmailEntry.entries(.en, mailboxes: [
            EmailMailbox(provider: "gmail", address: "a@x.com", unread: 2),
            EmailMailbox(provider: "yahoo", address: nil, unread: nil),
        ], unread: 2)
        XCTAssertEqual(two.map(\.provider), ["gmail", "yahoo"])
        XCTAssertEqual(two[0].label, "Email · \u{2066}a@x.com\u{2069}")
        XCTAssertEqual(two[1].label, "Email · yahoo")
        XCTAssertEqual(two.map(\.unread), [2, 0])
    }

    func testListsAreReadLeniently() throws {
        let decoder = JSONDecoder()
        let page = try decoder.decode(EmailThreadsResponse.self, from: Data(#"{"threads":"oops","historyId":"77"}"#.utf8))
        XCTAssertEqual(page.threads, [])
        XCTAssertEqual(page.historyId, "77")
        let folder = try decoder.decode(EmailMailFolder.self, from: Data(#"{"id":"label:L1","name":"Clients","unread":"x"}"#.utf8))
        XCTAssertTrue(folder.isLabel)
        XCTAssertNil(folder.unread)
        XCTAssertEqual(EmailMailFolder(id: "drafts", total: 4).count, 4)
        XCTAssertNil(EmailMailFolder(id: "inbox", unread: 0).count)
    }

    // MARK: Helpers

    private func message(
        _ id: String, from: String, text: String, read: Bool, outbound: Bool = false, files: [EmailAttachmentView]? = nil,
        html: String? = nil
    ) -> EmailMessageView {
        EmailMessageView(
            id: id, externalMessageId: nil, direction: outbound ? "outbound" : "inbound", fromAddress: from,
            toAddresses: [EmailAddress(email: "shop@acme.com")], ccAddresses: nil, textBody: text, htmlBody: html,
            snippet: nil, isRead: read, deliveryStatus: nil, deliveryError: nil,
            sentAt: Date(timeIntervalSince1970: 1_790_000_000 + (Double(id) ?? 0) * 60), attachments: files
        )
    }
}
