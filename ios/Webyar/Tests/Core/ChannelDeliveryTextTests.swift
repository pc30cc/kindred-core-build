import XCTest
@testable import Webyar

/// A reply its channel did not take says so, with the reason in the
/// operator's language.
final class ChannelDeliveryTextTests: XCTestCase {

    private func text(_ code: String?, _ language: Language = .en, state: String = "failed") -> String? {
        var meta: [String: JSONValue] = ["channel_delivery": .string(state)]
        if let code { meta["channel_delivery_error"] = .string(code) }
        return ChannelDelivery.failureText(meta, language: language)
    }

    func testNothingUnderAReplyOnItsWayOrDelivered() {
        XCTAssertNil(ChannelDelivery.failureText(nil, language: .en))
        XCTAssertNil(ChannelDelivery.failureText(["client_message_id": .string("k")], language: .en))
        XCTAssertNil(text(nil, state: "sent"))
        XCTAssertNil(text(nil, state: "read"))
    }

    func testEachKindOfFailureInWords() {
        XCTAssertEqual(text("telegram_disconnected"), "Not delivered: the channel is disconnected")
        XCTAssertEqual(text("whatsapp_401"), "Not delivered: the channel is disconnected")
        XCTAssertEqual(text("telegram_403"), "Not delivered: the customer has blocked this channel")
        XCTAssertEqual(text("131047"), "Not delivered: more than 24 hours since the customer last wrote")
        XCTAssertEqual(text("instagram_file"), "The file could not be delivered")
        XCTAssertEqual(text("not_connected"), "Not delivered: the channel is disconnected")
        XCTAssertEqual(text("instagram_551"), "Not delivered: the customer has blocked this channel")
        XCTAssertEqual(text("whatsapp_131047"), "Not delivered: more than 24 hours since the customer last wrote")
        XCTAssertEqual(text("whatsapp_131053"), "The file could not be delivered")
        XCTAssertEqual(text("instagram_403"), "Not delivered to the customer")
        XCTAssertEqual(text(nil), "Not delivered to the customer")
    }

    func testInTheOperatorsLanguage() {
        XCTAssertEqual(text("telegram_400", .fa), "به مشتری تحویل نشد")
        XCTAssertEqual(text("telegram_400", .tr), "Müşteriye iletilmedi")
    }
}
