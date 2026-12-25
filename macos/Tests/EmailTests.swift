import XCTest
@testable import Webyar

/// The mailbox list's refresh merge and the reader's attachment chips.
@MainActor
final class EmailTests: XCTestCase {
    private func thread(_ id: String, _ at: Double) throws -> EmailThreadSummary {
        try JSON.decoder().decode(EmailThreadSummary.self, from: Data(#"{"id":"\#(id)","last_message_at":\#(at)}"#.utf8))
    }

    // MARK: Refresh merge

    func testKeepsOlderPagesBelowAFreshFirstPage() throws {
        let loaded = [try thread("t5", 500), try thread("t4", 400), try thread("t3", 300), try thread("t2", 200)]
        let fresh = [try thread("t6", 600), try thread("t5", 500)]
        let merged = EmailModel.merge(loaded, fresh: fresh, hasMore: true)
        XCTAssertEqual(merged.threads.map(\.id), ["t6", "t5", "t4", "t3", "t2"])
        XCTAssertTrue(merged.keptOlder)
    }

    func testDropsWhatTheFreshPageNoLongerCarriesWithinItsSpan() throws {
        let loaded = [try thread("t5", 500), try thread("t4", 400), try thread("t3", 300)]
        let fresh = [try thread("t5", 500), try thread("t3", 300)]
        let merged = EmailModel.merge(loaded, fresh: fresh, hasMore: true)
        XCTAssertEqual(merged.threads.map(\.id), ["t5", "t3"])
        XCTAssertFalse(merged.keptOlder)
    }

    func testAFreshPageWithNoNextPageIsTheWholeList() throws {
        let loaded = [try thread("a", 200), try thread("b", 100)]
        let merged = EmailModel.merge(loaded, fresh: [try thread("a", 200)], hasMore: false)
        XCTAssertEqual(merged.threads.map(\.id), ["a"])
        XCTAssertFalse(merged.keptOlder)
    }

    // MARK: Reader

    func testTextOfAMailIsNeverMarkupWhateverStandsBesideIt() {
        // An Arabic number sign joins what follows it into one character.
        XCTAssertEqual(EmailHTML.escape("\u{0600}<b>\u{0301}&\u{0600}\""), "\u{0600}&lt;b&gt;\u{0301}&amp;\u{0600}&quot;")
        XCTAssertEqual(EmailHTML.escape("a < b & \"c\""), "a &lt; b &amp; &quot;c&quot;")
    }

    func testOnlyAttachmentsShownInPlaceLoseTheirChip() throws {
        let json = #"""
        {"thread":{"id":"t"},"messages":[{"id":"m","html_body":"<p><img src=\"cid:img1\"><img src=\"cid:img2\"></p>","attachments":[
          {"id":"a1","filename":"one.png","size_bytes":10,"content_id":"<img1>","url":"https://files.example/a1"},
          {"id":"a2","filename":"two.png","size_bytes":10,"content_id":"img2","url":null},
          {"id":"a3","filename":"doc.pdf","size_bytes":10}
        ]}]}
        """#
        let detail = try JSON.decoder().decode(EmailThreadDetail.self, from: Data(json.utf8))
        let html = EmailHTML.page(detail, dark: false, s: Strings(.en))
        XCTAssertTrue(html.contains("https://files.example/a1"))
        XCTAssertFalse(html.contains("\(EmailHTML.attachmentScheme)://a1"))
        XCTAssertTrue(html.contains("\(EmailHTML.attachmentScheme)://a2"))
        XCTAssertTrue(html.contains("\(EmailHTML.attachmentScheme)://a3"))
    }

    private func page(_ html: String, _ attachments: String) throws -> String {
        let json = #"{"thread":{"id":"t"},"messages":[{"id":"m","html_body":"\#(html)","attachments":[\#(attachments)]}]}"#
        return EmailHTML.page(try JSON.decoder().decode(EmailThreadDetail.self, from: Data(json.utf8)), dark: false, s: Strings(.en))
    }

    func testAPictureBehindTheSignInIsDrawnInPlace() throws {
        let id = "0a1b2c3d4e5f-p0.1~18f00ab"
        let path = "/api/email-inbox/w1/attachments/\(id)/file"
        let html = try page("<img src='cid:ii_abc@mail'>", #"{"id":"\#(id)","filename":"shot.png","contentType":"image/png","sizeBytes":10,"contentId":"<ii_abc@mail>","url":"\#(path)","downloadPath":"\#(path)"}"#)
        let source = EmailHTML.pictureURL(id)
        XCTAssertTrue(html.contains("<img src='\(source)'>"))
        XCTAssertFalse(html.contains("cid:"))
        XCTAssertFalse(html.contains("\(EmailHTML.attachmentScheme)://\(id)"))
        XCTAssertEqual(EmailHTML.pictureId(try XCTUnwrap(URL(string: source))), id)
    }

    func testOnlyPicturesOfASensibleSizeAreDrawnInPlace() throws {
        let path = #""url":"/api/f","downloadPath":"/api/f""#
        let html = try page("<img src='cid:one'><img src='cid:two'>", """
        {"id":"a1","filename":"page.html","contentType":"text/html","sizeBytes":10,"contentId":"one",\(path)},
        {"id":"a2","filename":"big.png","contentType":"image/png","sizeBytes":\(EmailHTML.pictureMaxBytes + 1),"contentId":"two",\(path)}
        """)
        XCTAssertFalse(html.contains(EmailHTML.pictureScheme))
        XCTAssertTrue(html.contains("\(EmailHTML.attachmentScheme)://a1"))
        XCTAssertTrue(html.contains("\(EmailHTML.attachmentScheme)://a2"))
    }

    func testANameThatStartsAnotherIsNotTakenForIt() throws {
        let html = try page("<img src='cid:img10'><img src='CID:img1'>", """
        {"id":"a1","filename":"1.png","contentId":"img1","url":"https://files.example/one"},
        {"id":"a10","filename":"10.png","contentId":"img10","url":"https://files.example/ten"}
        """)
        XCTAssertTrue(html.contains("<img src='https://files.example/ten'><img src='https://files.example/one'>"))
    }

    func testAPictureIsKnownByItsTypeOrItsName() throws {
        func file(_ json: String) throws -> EmailAttachmentView { try JSON.decoder().decode(EmailAttachmentView.self, from: Data(json.utf8)) }
        XCTAssertEqual(EmailHTML.pictureType(try file(#"{"id":"a","contentType":"Image/PNG; name=x.png"}"#)), "image/png")
        XCTAssertEqual(EmailHTML.pictureType(try file(#"{"id":"a","filename":"x.JPG","contentType":"application/octet-stream"}"#)), "image/jpeg")
        XCTAssertNil(EmailHTML.pictureType(try file(#"{"id":"a","filename":"x.png","contentType":"text/html"}"#)))
        XCTAssertNil(EmailHTML.pictureType(try file(#"{"id":"a","filename":"x.emf","contentType":"image/x-emf"}"#)))
        XCTAssertNil(EmailHTML.pictureType(try file(#"{"id":"a","filename":"x.pdf"}"#)))
    }

    // MARK: Half-written replies

    private func reply(_ text: String, files: [OutgoingAttachment] = []) -> ReplyDraft {
        ReplyDraft(mode: .replyAll, text: text, attachments: files, addresses: ReplyAddresses(to: "a@x.example", cc: "b@x.example"))
    }

    func testAHalfWrittenReplyWaitsForItsOwnThread() {
        var drafts = ReplyDrafts()
        let file = OutgoingAttachment(name: "a.txt", mime: "text/plain", size: 1)
        drafts.keep(reply("hello", files: [file]), for: "t1")
        XCTAssertNil(drafts.take("t2"))
        let back = drafts.take("t1")
        XCTAssertEqual(back?.text, "hello")
        XCTAssertEqual(back?.mode, .replyAll)
        XCTAssertEqual(back?.addresses, ReplyAddresses(to: "a@x.example", cc: "b@x.example"))
        XCTAssertEqual(back?.attachments, [file])
        XCTAssertNil(drafts.take("t1"))
        // Addresses alone follow the thread, and an emptied box is not brought back.
        drafts.keep(reply("hello"), for: "t1")
        drafts.keep(reply(" "), for: "t1")
        XCTAssertNil(drafts.take("t1"))
    }

    func testAFileThatFinishedUploadingElsewhereIsReadyInItsReply() {
        var drafts = ReplyDrafts()
        var file = OutgoingAttachment(name: "a.txt", mime: "text/plain", size: 1)
        drafts.keep(reply("", files: [file]), for: "t1")
        file.staged = StagedEmailAttachment(storageKey: "k", filename: "a.txt", contentType: "text/plain")
        drafts.update(file)
        XCTAssertEqual(drafts.take("t1")?.attachments.first?.staged?.storageKey, "k")
    }

    func testAReplyThatWentAfterItsThreadWasLeftDoesNotComeBack() {
        var drafts = ReplyDrafts()
        drafts.keep(reply("hello "), for: "t1")
        drafts.sent(reply("hello"), in: "t1")
        XCTAssertNil(drafts.take("t1"))
        // What was written after it is a new one; words changed since stay whole.
        for (now, left) in [("hello again", "again"), ("hellos", "hellos"), ("thanks", "thanks")] {
            drafts.keep(reply(now), for: "t1")
            drafts.sent(reply("hello"), in: "t1")
            XCTAssertEqual(drafts.take("t1")?.text, left)
        }
    }

    func testWhatWasAddedWhileAMailWasOnItsWayIsTheNextOne() {
        let file = OutgoingAttachment(name: "a.txt", mime: "text/plain", size: 1)
        let second = OutgoingAttachment(name: "b.txt", mime: "text/plain", size: 1)
        let left = reply("hello\n\nand this", files: [file, second]).added(since: reply("hello ", files: [file]))
        XCTAssertEqual(left.text, "and this")
        XCTAssertEqual(left.attachments, [second])
        XCTAssertTrue(reply("hello", files: [file]).added(since: reply("hello", files: [file])).isEmpty)

        let sent = NewMailDraft(to: "a@x.example", subject: "Offer", text: "hello", files: [file])
        XCTAssertNil(sent.added(since: sent))
        var now = sent
        now.text = "hello there"
        XCTAssertEqual(now.added(since: sent)?.text, "there")
        XCTAssertEqual(now.added(since: sent)?.files, [])
        // For someone else by then: a mail of its own, with all it holds.
        now = sent
        now.to = "b@x.example"
        XCTAssertEqual(now.added(since: sent)?.text, "hello")
        XCTAssertEqual(now.added(since: sent)?.files, [file])
    }

    func testAReplyThatFailedComesBackUnlessANewerOneIsThere() {
        var drafts = ReplyDrafts()
        drafts.failed(reply("hello"), in: "t1")
        XCTAssertEqual(drafts.take("t1")?.text, "hello")
        drafts.keep(reply("newer"), for: "t1")
        drafts.failed(reply("hello"), in: "t1")
        XCTAssertEqual(drafts.take("t1")?.text, "newer")
    }

    // MARK: Mails that did not go out

    func testAMailThatFailedAfterItsMailboxWasGoneWaitsForTheNextOne() {
        var unsent = UnsentMail()
        unsent.keep(reply("to thread a"), for: "a", in: "w1")
        XCTAssertNil(unsent.takeReply("b", in: "w1"))
        XCTAssertNil(unsent.takeReply("a", in: "w2"))
        XCTAssertEqual(unsent.takeReply("a", in: "w1")?.text, "to thread a")
        XCTAssertNil(unsent.takeReply("a", in: "w1"))

        // Two new mails that both failed are both there, one after the other, with what they were given.
        unsent.keep(NewMailDraft(to: "a@x.example", bcc: "b@x.example", subject: "Offer", text: "first"), in: "w1")
        unsent.keep(NewMailDraft(text: "second"), in: "w1")
        XCTAssertNil(unsent.takeNew(in: "w2"))
        let first = unsent.takeNew(in: "w1")
        XCTAssertEqual(first?.text, "first")
        XCTAssertEqual(first?.subject, "Offer")
        XCTAssertEqual(first?.bcc, "b@x.example")
        XCTAssertEqual(unsent.takeNew(in: "w1")?.text, "second")
        XCTAssertNil(unsent.takeNew(in: "w1"))
    }

    func testAMailboxThatGoesHandsItsRepliesOver() {
        var drafts = ReplyDrafts()
        var draft = reply("with files")
        draft.attachments = [OutgoingAttachment(name: "there.txt", mime: "text/plain", size: 1,
                                                staged: StagedEmailAttachment(storageKey: "k", filename: "there.txt", contentType: "text/plain")),
                             OutgoingAttachment(name: "on its way.txt", mime: "text/plain", size: 1)]
        drafts.keep(draft, for: "a")
        let all = drafts.takeAll()
        XCTAssertEqual(all.map(\.thread), ["a"])
        // The file that had not arrived is said to have failed: nobody hears of its end any more.
        XCTAssertEqual(all.first?.draft.attachments.map(\.failed), [false, true])
        XCTAssertNil(drafts.take("a"))
    }

    func testTheMailboxOpenedNextSaysItOnce() {
        var unsent = UnsentMail()
        unsent.say("not sent", in: "w1")
        XCTAssertNil(unsent.takeNotice(in: "w2"))
        XCTAssertEqual(unsent.takeNotice(in: "w1"), "not sent")
        XCTAssertNil(unsent.takeNotice(in: "w1"))
    }

    /// The line that says a new mail is kept names the button that brings it back.
    func testTheKeptNewMailIsFoundBehindItsButton() {
        for language in Language.allCases {
            let s = Strings(language)
            XCTAssertTrue(s["emailDraftKeptNew"].contains(s["newEmail"]), s["emailDraftKeptNew"])
        }
    }
}
