import XCTest
@testable import Webyar

/// The transfer route, answering what a test told it to.
private final class TransferStub: URLProtocol {
    nonisolated(unsafe) static var answer = "{}"

    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }

    override func startLoading() {
        guard let url = request.url else { return }
        let response = HTTPURLResponse(url: url, statusCode: 200, httpVersion: nil, headerFields: ["Content-Type": "application/json"])!
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: Data(Self.answer.utf8))
        client?.urlProtocolDidFinishLoading(self)
    }

    override func stopLoading() {}
}

/// After a transfer: whose arrival in the room lets this operator step out.
@MainActor
final class CallTransferTests: XCTestCase {
    private let them = "operator:fedcba9876543210"
    private let someone = "operator:1111111111111111"

    private func transfer(toAgent: String?, answer: String) async throws -> CallTransferTarget {
        TransferStub.answer = answer
        let config = URLSessionConfiguration.ephemeral
        config.protocolClasses = [TransferStub.self]
        let api = WebyarAPI(client: ApiClient(store: MemorySessionStore("t"), session: URLSession(configuration: config)))
        return try await api.transferCall(workspaceId: "w1", callId: "c1", toAgentId: toAgent,
                                          toDepartmentId: toAgent == nil ? "d1" : nil, reason: nil)
    }

    func testTheColleagueIsKnownByTheIdentityTheServerNames() async throws {
        let target = try await transfer(toAgent: "u2", answer: #"{"ok":true,"assigned_agent_id":"u2","assigned_participant_identity":"operator:fedcba9876543210","department_id":null}"#)
        XCTAssertTrue(target.isColleague(them))
        XCTAssertFalse(target.isColleague(someone))
        // Whose call it is now is still told by the user.
        XCTAssertEqual(target.assignedAgentId, "u2")
    }

    func testOneADepartmentPickedIsWaitedFor() async throws {
        let target = try await transfer(toAgent: nil, answer: #"{"ok":true,"assigned_agent_id":"u3","assigned_participant_identity":"operator:fedcba9876543210","department_id":"d1"}"#)
        XCTAssertTrue(target.isColleague(them))
        XCTAssertFalse(target.isColleague(someone))
        XCTAssertEqual(target.assignedAgentId, "u3")
    }

    func testWithNobodyPickedYetAnyOtherOperatorIsTheOne() async throws {
        let target = try await transfer(toAgent: nil, answer: #"{"ok":true,"assigned_agent_id":null,"assigned_participant_identity":null,"department_id":"d1"}"#)
        XCTAssertTrue(target.isColleague(someone))
        XCTAssertNil(target.assignedAgentId)
    }

    func testAnOlderServerNamesTheUserOnly() async throws {
        let target = try await transfer(toAgent: "u2", answer: #"{"ok":true,"department_id":null}"#)
        XCTAssertTrue(target.isColleague("operator:u2"))
        XCTAssertFalse(target.isColleague(someone))
        XCTAssertEqual(target.assignedAgentId, "u2")
    }
}
