import Foundation
import XCTest
@testable import Webyar

/// Changes to the notification switches made while an earlier one is still
/// being saved: one save at a time, the newest choice is what is stored and
/// shown, and a refused save shows what the server holds.
@MainActor
final class NotificationSettingsTests: XCTestCase {
    /// Answers a save only when told to, so a test can act in between.
    private actor PrefsAPI: TestAPIBase {
        private(set) var stored = NotificationPrefs()
        private(set) var sent: [NotificationPrefs] = []
        private var waiting: [CheckedContinuation<Void, Error>] = []

        func notificationPrefs() async throws -> NotificationPrefs { stored }

        func updateNotificationPrefs(_ prefs: NotificationPrefs) async throws -> NotificationPrefs {
            sent.append(prefs)
            try await withCheckedThrowingContinuation { waiting.append($0) }
            stored = prefs
            return prefs
        }

        /// The number of saves on their way.
        var inFlight: Int { waiting.count }

        func answer(failing: Bool = false) {
            let next = waiting.removeFirst()
            if failing { next.resume(throwing: APIError.transport) } else { next.resume() }
        }
    }

    private var api: PrefsAPI!
    private var appState: AppState!
    private var model: NotificationSettingsModel!

    override func setUp() async throws {
        api = PrefsAPI()
        appState = AppState(api: api)
        model = NotificationSettingsModel(api: api)
        await model.load(appState: appState)
    }

    /// Lets the saves run until `condition` holds, or gives up.
    private func settle(until condition: () async -> Bool) async {
        for _ in 0..<200 {
            if await condition() { return }
            try? await Task.sleep(nanoseconds: 5_000_000)
        }
    }

    private func waitForSave(_ number: Int) async {
        await settle { await api.sent.count >= number }
    }

    func testASecondChangeSurvivesTheAnswerToTheFirst() async {
        model.change(appState: appState) { $0.pushEmail = false }
        await waitForSave(1)
        model.change(appState: appState) { $0.playSound = false }

        // One at a time: the second waits for the first.
        try? await Task.sleep(nanoseconds: 30_000_000)
        let inFlight = await api.inFlight
        XCTAssertEqual(inFlight, 1)

        await api.answer()
        await waitForSave(2)
        XCTAssertFalse(model.prefs.pushEmail)
        XCTAssertFalse(model.prefs.playSound)

        await api.answer()
        await settle { await !api.stored.playSound }
        let stored = await api.stored
        XCTAssertFalse(stored.pushEmail)
        XCTAssertFalse(stored.playSound)
        XCTAssertEqual(model.prefs, stored)
        XCTAssertFalse(model.saveFailed)
    }

    func testAChangeTakenBackWhileItIsSavedIsTakenBackOnTheServer() async {
        model.change(appState: appState) { $0.pushEmail = false }
        await waitForSave(1)
        model.change(appState: appState) { $0.pushEmail = true }

        await api.answer()
        await waitForSave(2)
        let sent = await api.sent.map(\.pushEmail)
        XCTAssertEqual(sent, [false, true])
        guard sent.count == 2 else { return }

        await api.answer()
        await settle { await api.stored.pushEmail }
        let stored = await api.stored
        XCTAssertTrue(stored.pushEmail)
        XCTAssertTrue(model.prefs.pushEmail)
    }

    func testARefusedSaveShowsWhatTheServerHolds() async {
        model.change(appState: appState) { $0.pushEmail = false }
        await waitForSave(1)
        model.change(appState: appState) { $0.playSound = false }
        await api.answer()
        await waitForSave(2)

        // The first is stored; the second is refused.
        await api.answer(failing: true)
        await settle { model.saveFailed }
        XCTAssertTrue(model.saveFailed)
        let stored = await api.stored
        XCTAssertFalse(stored.pushEmail)
        XCTAssertTrue(stored.playSound)
        XCTAssertEqual(model.prefs, stored)

        // And the next change is saved again.
        model.change(appState: appState) { $0.playSound = false }
        XCTAssertFalse(model.saveFailed)
        await waitForSave(3)
        await api.answer()
        await settle { await !api.stored.playSound }
        let after = await api.stored
        XCTAssertFalse(after.playSound)
    }

    func testReadingAgainWaitsForTheSaveOnItsWay() async {
        model.change(appState: appState) { $0.pushEmail = false }
        await waitForSave(1)
        let reading = Task { await model.load(appState: appState) }
        try? await Task.sleep(nanoseconds: 30_000_000)
        await api.answer()
        await reading.value

        XCTAssertFalse(model.prefs.pushEmail)
        XCTAssertTrue(model.canEdit)
        let sent = await api.sent.count
        XCTAssertEqual(sent, 1)
    }
}
