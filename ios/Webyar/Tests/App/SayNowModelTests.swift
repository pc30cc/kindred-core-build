import Foundation
import XCTest
@testable import Webyar

/// "Send with AI", with the answers it can get.
private actor SayNowAPI: TestAPIBase {
    private(set) var calls: [(body: String, voice: SayNowVoice, id: String)] = []
    private var error: APIError?

    func fail(with error: APIError?) { self.error = error }

    func aiSayNow(conversationID: String, body: String, voice: SayNowVoice, clientMessageID: String) async throws {
        calls.append((body, voice, clientMessageID))
        if let error { throw error }
    }
}

/// One dictation is one message to the visitor, however often its request has
/// to be repeated.
@MainActor
final class SayNowModelTests: XCTestCase {
    private var api: SayNowAPI!
    private var model: SayNowModel!

    override func setUp() async throws {
        api = SayNowAPI()
        model = SayNowModel(conversationID: "c1", api: api)
    }

    func testARepeatAfterALostAnswerCarriesTheSameID() async {
        await api.fail(with: .transport)
        let first = await model.send("We open at nine", language: .en)
        XCTAssertFalse(first, "the draft stays")
        await api.fail(with: nil)
        let second = await model.send(" We open at nine ", language: .en)
        XCTAssertTrue(second)

        let ids = await api.calls.map(\.id)
        XCTAssertEqual(ids.count, 2)
        XCTAssertEqual(ids[0], ids[1])
        XCTAssertTrue((8...64).contains(ids[0].count), "the server's rule for the id")
    }

    /// The answer takes a while and the field stays open: only what was sent
    /// leaves it, so the visitor is not told the same thing with the next send.
    func testWordsAddedWhileTheAIWritesStayAndTheSentOnesLeave() {
        let sent = "It ships tomorrow"
        for (now, left) in [
            (sent, ""), (sent + " ", ""),
            (sent + " and ask for a number", "and ask for a number"),
            (sent + "\n\nnext", "next"),
            // Changed, not added to: all of it stays.
            ("", ""), ("It ships on Monday", "It ships on Monday"), (sent + "s", sent + "s"), ("Hello. " + sent, "Hello. " + sent),
        ] {
            XCTAssertEqual(SayNowModel.typed(since: sent, in: now), left, now)
        }
        XCTAssertEqual(SayNowModel.typed(since: "فردا می\u{200C}رسد ", in: "فردا می\u{200C}رسد شماره بگیر"), "شماره بگیر")
        XCTAssertEqual(SayNowModel.typed(since: "می", in: "می\u{200C}رسد"), "می\u{200C}رسد")
    }

    func testOtherWordsAnotherVoiceAndANewDictationEachGetTheirOwnID() async {
        await api.fail(with: .transport)
        _ = await model.send("We open at nine", language: .en)
        _ = await model.send("We open at ten", language: .en)
        model.voice = .assistant
        _ = await model.send("We open at ten", language: .en)
        await api.fail(with: nil)
        _ = await model.send("We open at ten", language: .en)
        // Delivered: the same words again are a new message.
        _ = await model.send("We open at ten", language: .en)

        let ids = await api.calls.map(\.id)
        XCTAssertEqual(ids.count, 5)
        XCTAssertNotEqual(ids[0], ids[1])
        XCTAssertNotEqual(ids[1], ids[2])
        XCTAssertEqual(ids[2], ids[3])
        XCTAssertNotEqual(ids[3], ids[4])
    }
}
