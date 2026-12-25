import XCTest
@testable import Webyar

/// The Windows app's Core tests (windows-native/tests/Webyar.Core.Tests),
/// with the same expected values, so both desktop apps are held to one answer.
@MainActor
final class CoreTests: XCTestCase {
    private let fa = Strings(.fa)
    private let en = Strings(.en)

    // MARK: Avatars

    func testDjb2MatchesTheWeb() {
        XCTAssertEqual(AvatarArt.djb2("?"), 177562)
        XCTAssertEqual(AvatarArt.djb2("مجتبی"), 3836580610)
        XCTAssertEqual(AvatarArt.djb2("test@test.com"), 4038836234)
        XCTAssertEqual(AvatarArt.djb2("تستم"), 2066653683)
        XCTAssertEqual(AvatarArt.djb2("sara"), 2088338468)
    }

    func testPicksOsLogoThenGradientLikeTheWeb() {
        XCTAssertEqual(AvatarArt.make(name: nil, email: nil, os: "macOS").os, .apple)
        XCTAssertEqual(AvatarArt.make(name: "x", email: nil, os: "Windows 10").os, .windows)
        XCTAssertEqual(AvatarArt.make(name: nil, email: nil, os: "Android").os, .android)
        XCTAssertEqual(AvatarArt.make(name: nil, email: nil, os: "iOS").os, .apple)
        let test = AvatarArt.make(name: nil, email: "test@test.com", os: nil)
        XCTAssertEqual(test.from, Hsl(192, 78, 56))
        XCTAssertEqual(test.to, Hsl(220, 78, 44))
    }

    func testHslToRgb() {
        let c = Hsl(217, 91, 60).rgb
        XCTAssertEqual(Int((c.r * 255).rounded()), 60)
        XCTAssertEqual(Int((c.g * 255).rounded()), 131)
        XCTAssertEqual(Int((c.b * 255).rounded()), 246)
    }

    // MARK: Display

    func testVisitorNames() {
        XCTAssertEqual(Display.contactName(ConversationContact(name: "تستم"), fa), "تستم")
        XCTAssertEqual(Display.contactName(ConversationContact(visitorCode: "4ZTK"), fa), "بازدیدکننده · \u{2068}4ZTK\u{2069}")
        XCTAssertEqual(Display.visitorName(name: nil, code: "4ZTK", fallbackId: nil, city: "Istanbul", region: nil, countryCode: "TR", fa),
                       "بازدیدکننده از \u{2068}Istanbul\u{2069} · \u{2068}4ZTK\u{2069}")
        XCTAssertEqual(Display.visitorName(name: "Visitor", code: "4ZTK", fallbackId: nil, city: "Karaj", region: "Tehran", countryCode: "IR", fa),
                       "بازدیدکننده از استان \u{2068}Tehran\u{2069} · \u{2068}4ZTK\u{2069}")
        XCTAssertEqual(Display.legacyCode("3f483f7d-91e2-425e-ba80-b11a814f2f36"), "WE0A")
    }

    func testPreviews() {
        XCTAssertEqual(Display.preview(MessagePreview(body: "a\n b"), me: "u1", visitor: "Ali", en), "a b")
    }

    /// "You" is the reader alone, and everyone else is named.
    func testAFileIsYoursOnlyWhenYouSentIt() throws {
        func line(_ json: String, _ s: Strings) throws -> String {
            Display.preview(try JSON.decoder().decode(MessagePreview.self, from: Data(json.utf8)), me: "u1", visitor: "Ali", s)
        }
        XCTAssertEqual(try line(#"{"body":"","sender_type":"agent","sender_id":"u1","sender_name":"Me","attachment_kind":"image"}"#, en), "You sent a photo")
        XCTAssertEqual(try line(#"{"body":"","sender_type":"agent","sender_id":"u2","sender_name":"Sara","attachment_kind":"image"}"#, en), "Sara sent a photo")
        XCTAssertEqual(try line(#"{"body":"","sender_type":"agent","sender_id":"u2","sender_name":null,"attachment_kind":"image"}"#, en), "Colleague sent a photo")
        XCTAssertTrue(try line(#"{"sender_type":"agent","sender_id":"u2","attachment_kind":"image"}"#, fa).contains("همکار"))
        XCTAssertEqual(try line(#"{"body":"","sender_type":"ai","sender_id":null,"attachment_kind":"file"}"#, en), "AI sent a file")
        // The visitor's own name, which the message does not carry.
        XCTAssertEqual(try line(#"{"body":"","sender_type":"contact","sender_id":null,"sender_name":null,"attachment_kind":"audio"}"#, en), "Ali sent a voice message")
    }

    func testDurationsAndDigits() {
        XCTAssertEqual(Display.duration(3729, .fa), "۰۱:۰۲:۰۹")
        XCTAssertEqual(Display.duration(245, .en), "04:05")
        XCTAssertEqual(Digits.localize("12:05", .fa), "۱۲:۰۵")
    }

    func testPersianDates() {
        var c = DateComponents()
        c.year = 2026; c.month = 8; c.day = 1; c.hour = 12
        let date = Calendar(identifier: .gregorian).date(from: c)!
        XCTAssertEqual(Display.shortDate(date, .fa), "۱۴۰۵/۰۵/۱۰")
    }

    func testSystemText() {
        XCTAssertEqual(SystemText.of(.object(["kind": .string("routing_agent_joined"), "agent_name": .string("Sara")]), en), "Sara joined the conversation")
        XCTAssertEqual(SystemText.of(.object(["kind": .string("support_rating"), "score": .number(4)]), fa), "به این گفتگو ۴ از ۵ امتیاز داد")
    }

    func testARatingsScoreIsInTheReadersDigits() {
        let rating = JSONValue.object(["kind": .string("support_rating"), "score": .number(4)])
        XCTAssertEqual(SystemText.of(rating, en), "Rated the conversation 4/5")
        XCTAssertEqual(SystemText.of(rating, Strings(.fa)), "به این گفتگو ۴ از ۵ امتیاز داد")
    }

    func testErrorText() {
        XCTAssertEqual(ErrorText.of(ApiError(failure: .server, status: 404, serverMessage: "No such conversation"), en), "No such conversation")
        // A code is not words: it reads as its status, in English too.
        XCTAssertEqual(ErrorText.of(ApiError(failure: .server, status: 403, serverMessage: "seat_locked"), en), en["errorNotAllowed"])
        XCTAssertEqual(ErrorText.of(ApiError(failure: .server, status: 500, serverMessage: "email_provider_error"), en), en["errorServerProblem"])
        XCTAssertEqual(ErrorText.of(ApiError(failure: .transport), en), en["offlineBody"])
    }

    // MARK: Platform config (Super Admin → macOS app)

    private func config(_ json: String, now: Date = Date()) -> MacAppConfig {
        MacAppConfig.parse(try! JSONDecoder().decode(JSONValue.self, from: Data(json.utf8)), now: now)
    }

    func testEmptyAnswerIsTheServerDefaults() {
        let c = config("{}")
        XCTAssertEqual(c, MacAppConfig.defaults)
        XCTAssertNil(c.update.appcastUrl)
        XCTAssertEqual(c.update.channel, "stable")
        XCTAssertTrue(c.update.autoCheck)
        XCTAssertTrue(c.update.autoDownload)
        XCTAssertEqual(c.update.checkIntervalMinutes, 240)
        XCTAssertTrue(c.system.menuBarExtra && c.system.launchAtLogin && c.system.dockBadge && c.system.notifications)
        XCTAssertNil(c.firstLaunch.language)
        XCTAssertEqual(c.firstLaunch.appearance, .system)
        XCTAssertTrue(c.firstLaunch.closeToMenuBar)
        XCTAssertFalse(c.firstLaunch.launchAtLogin)
        XCTAssertFalse(c.maintenance.enabled)
        XCTAssertTrue(c.links.isEmpty)
    }

    func testReadsTheAdminSettings() {
        let c = config("""
        { "update": { "appcastUrl": "https://example.com/macos/appcast.xml", "channel": "beta", "latestVersion": "1.4.0",
                      "minimumSupportedVersion": "1.2.0", "blockedVersions": ["1.3.1", "1.3.1", ""], "autoCheck": false,
                      "autoDownload": false, "checkIntervalMinutes": 60 },
          "realtime": { "enabled": false }, "polling": { "intervalSeconds": 20, "withRealtimeSeconds": 300 },
          "system": { "menuBarExtra": false, "dockBadge": false },
          "defaults": { "language": "tr", "appearance": "dark", "closeToMenuBar": true, "launchAtLogin": true },
          "maintenance": { "enabled": false, "message": { "en": "Back soon", "fa": "  " } },
          "links": { "support": "https://example.com/help", "terms": "https://example.com/terms" } }
        """)
        XCTAssertEqual(c.update.appcastUrl, "https://example.com/macos/appcast.xml")
        XCTAssertEqual(c.update.channel, "beta")
        XCTAssertEqual(c.update.latestVersion, "1.4.0")
        XCTAssertEqual(c.update.blockedVersions, ["1.3.1"])
        XCTAssertFalse(c.update.autoCheck)
        XCTAssertFalse(c.update.autoDownload)
        XCTAssertEqual(c.update.checkIntervalMinutes, 60)
        XCTAssertFalse(c.realtimeEnabled)
        XCTAssertEqual(c.pollIntervalSeconds, 20)
        XCTAssertEqual(c.pollWithRealtimeSeconds, 300)
        XCTAssertFalse(c.system.menuBarExtra)
        XCTAssertFalse(c.system.dockBadge)
        XCTAssertTrue(c.system.notifications)
        XCTAssertEqual(c.firstLaunch.language, .tr)
        XCTAssertEqual(c.firstLaunch.appearance, .dark)
        // Closing to the menu bar needs the menu bar item.
        XCTAssertFalse(c.firstLaunch.closeToMenuBar)
        XCTAssertTrue(c.firstLaunch.launchAtLogin)
        // A blank message is no message; the UI language falls back fa → en → tr.
        XCTAssertEqual(c.maintenance.message(in: .fa), "Back soon")
        XCTAssertEqual(c.links.support, "https://example.com/help")
        XCTAssertNil(c.links.status)
        XCTAssertFalse(c.links.isEmpty)
    }

    func testBadValuesFallBackOneByOne() {
        let c = config("""
        { "update": { "appcastUrl": "http://insecure.example/appcast.xml", "channel": "nightly", "checkIntervalMinutes": 1, "downloadUrl": "ftp://x" },
          "polling": { "intervalSeconds": "x", "withRealtimeSeconds": 5000 },
          "defaults": { "language": "de", "appearance": "sepia" },
          "links": { "privacy": "javascript:alert(1)", "status": "https://" } }
        """)
        XCTAssertNil(c.update.appcastUrl)
        XCTAssertNil(c.update.downloadUrl)
        XCTAssertEqual(c.update.channel, "stable")
        XCTAssertEqual(c.update.checkIntervalMinutes, 15)
        XCTAssertEqual(c.pollIntervalSeconds, MacAppConfig.defaults.pollIntervalSeconds)
        XCTAssertEqual(c.pollWithRealtimeSeconds, 900)
        XCTAssertTrue(c.realtimeEnabled)
        XCTAssertNil(c.firstLaunch.language)
        XCTAssertEqual(c.firstLaunch.appearance, .system)
        XCTAssertTrue(c.links.isEmpty)
    }

    func testClampsIntervals() {
        let low = config(#"{ "update": { "checkIntervalMinutes": 0 }, "polling": { "intervalSeconds": 1, "withRealtimeSeconds": 2 } }"#)
        XCTAssertEqual(low.update.checkIntervalMinutes, 15)
        XCTAssertEqual(low.pollIntervalSeconds, 5)
        XCTAssertEqual(low.pollWithRealtimeSeconds, 15)
        let high = config(#"{ "update": { "checkIntervalMinutes": 99999 }, "polling": { "intervalSeconds": 1000, "withRealtimeSeconds": 1000 } }"#)
        XCTAssertEqual(high.update.checkIntervalMinutes, 1440)
        XCTAssertEqual(high.pollIntervalSeconds, 300)
        XCTAssertEqual(high.pollWithRealtimeSeconds, 900)
    }

    func testMaintenanceEndsAtItsTime() {
        let now = Date(timeIntervalSince1970: 1_800_000_000)
        let json = #"{ "maintenance": { "enabled": true, "until": "2027-01-15T08:00:00Z", "message": { "tr": "Bakım" } } }"#
        let before = config(json, now: Date(timeIntervalSince1970: 1_799_990_000))
        XCTAssertTrue(before.maintenance.enabled)
        XCTAssertEqual(before.maintenance.until, JSON.parseDate("2027-01-15T08:00:00Z"))
        XCTAssertEqual(before.maintenance.message(in: .en), "Bakım")
        XCTAssertFalse(config(json, now: now.addingTimeInterval(86_400)).maintenance.enabled)
        XCTAssertTrue(config(#"{ "maintenance": { "enabled": true, "until": null } }"#).maintenance.enabled)
        XCTAssertNil(config(#"{ "maintenance": { "enabled": true } }"#).maintenance.message(in: .fa))
    }

    func testMinimumVersion() {
        var u = MacAppConfig.defaults.update
        u.minimumSupportedVersion = "1.2.0"
        XCTAssertTrue(u.isBelowMinimum("1.1.9"))
        XCTAssertFalse(u.isBelowMinimum("1.2.0"))
        XCTAssertFalse(u.isBelowMinimum("2.0.0-beta.1"))
        XCTAssertEqual(u.requirement(for: "1.1.9"), .belowMinimum)
        XCTAssertEqual(u.requirement(for: "1.2.0"), UpdateSettings.Requirement.none)
    }

    func testBlockedVersionMustUpdateEvenAboveTheMinimum() {
        let c = config(#"{ "update": { "minimumSupportedVersion": "1.0.0", "blockedVersions": ["1.3.0", "1.4.0-beta.2"] } }"#)
        XCTAssertEqual(c.update.requirement(for: "1.3.0"), .blocked)
        XCTAssertEqual(c.update.requirement(for: "v1.3.0"), .blocked)
        XCTAssertEqual(c.update.requirement(for: "1.4.0-beta.2"), .blocked)
        XCTAssertEqual(c.update.requirement(for: "1.4.0"), UpdateSettings.Requirement.none)
        XCTAssertEqual(c.update.requirement(for: "0.9.0"), .belowMinimum)
    }

    func testOnlyTheBehaviourSectionSwitchesTakeAnythingAway() throws {
        // Calls, email and attachments are the plan's alone; contacts is one of Super Admin's section switches.
        let c = config(#"{ "features": { "calls": false, "contacts": false, "email": false, "attachments": false } }"#)
        var expected = MacAppConfig.defaults
        expected.sections.contacts = false
        XCTAssertEqual(c, expected)
        let root = try JSONDecoder().decode(JSONValue.self, from: Data(#"{"modules":{"contacts":true,"call_center":true,"email_inbox":true,"voice_video":true},"channels":{"voice":true,"video":true,"telegram":true,"whatsapp":false},"features":{"call_recording":false}}"#.utf8))
        let plan = WorkspacePlan.parse(root).with(role: "owner", aiAgent: nil, aiAuto: nil, callCenter: true)
        XCTAssertTrue(plan.contacts && plan.callCenter && plan.emailInbox && plan.voiceCalls && plan.videoCalls)
        XCTAssertTrue(plan.channelInbox("telegram"))
        XCTAssertFalse(plan.channelInbox("WhatsApp"))
        XCTAssertFalse(plan.callRecordings)
        XCTAssertFalse(WorkspacePlan.loading.channelInbox("telegram"))
    }

    // MARK: Plan (the web's src/lib/planAccess.ts, as windows-native PlanTests)

    private func plan(_ json: String, role: String? = "owner") throws -> WorkspacePlan {
        let root = try JSONDecoder().decode(JSONValue.self, from: Data(json.utf8))
        return WorkspacePlan.parse(root).with(role: role, aiAgent: true, aiAuto: true, callCenter: true, aiVisible: true)
    }

    func testPlanRules() throws {
        let root = try JSONDecoder().decode(JSONValue.self, from: Data(#"{"plan":{"name":"Pro"},"modules":{"contacts":false,"call_center":{"value":true}},"features":{"inbox_ai_queue":{"value":true}}}"#.utf8))
        let plan = WorkspacePlan.parse(root).with(role: "admin", aiAgent: true, aiAuto: false, callCenter: true, aiVisible: true)
        XCTAssertEqual(plan.planName, "Pro")
        XCTAssertFalse(plan.contacts)
        XCTAssertTrue(plan.callCenter)
        XCTAssertTrue(plan.isAdmin)
        XCTAssertFalse(plan.aiQueue(automated: 0))
        XCTAssertTrue(plan.aiQueue(automated: 2))
    }

    func testAKeyTheSnapshotDoesNotCarryIsNotAvailable() throws {
        let p = try plan("{}")
        XCTAssertFalse(p.contacts || p.visitors || p.teamChat || p.needsHumanQueue || p.voiceCalls || p.callRecordings)
        XCTAssertFalse(p.callCenter || p.emailInbox || p.webAnalytics || p.aiQueue(automated: 5))
        XCTAssertFalse(p.channelInbox("telegram"))
    }

    func testOnlyExactlyTrueTurnsAKeyOn() throws {
        let p = try plan(#"{"modules":{"contacts":"true","visitor_tracking":{"value":null},"call_center":null},"features":{"inbox_team_chat":{"value":"yes"}}}"#)
        XCTAssertFalse(p.contacts || p.visitors || p.callCenter || p.teamChat)
    }

    func testNothingGatedShowsWhileLoadingOrWhenThePlanCannotBeRead() {
        for p in [WorkspacePlan.loading, WorkspacePlan.failed.with(role: "owner", aiAgent: true, aiAuto: true, callCenter: true, aiVisible: true)] {
            XCTAssertFalse(p.contacts || p.visitors || p.emailInbox || p.callCenter || p.teamChat || p.needsHumanQueue || p.webAnalytics)
            XCTAssertFalse(p.voiceCalls || p.videoCalls || p.callRecordings || p.aiQueue(automated: 5) || p.channelInbox("telegram"))
            XCTAssertTrue(p.channelInbox("x")) // not a plan channel: the plugin's own plan check decides
        }
    }

    func testInboxQueuesFollowTheInboxFeatures() throws {
        let p = try plan(#"{"features":{"inbox_ai_queue":false,"inbox_needs_human":false,"inbox_team_chat":true},"modules":{"inbox_needs_human":true}}"#)
        XCTAssertFalse(p.aiQueue(automated: 5))
        XCTAssertFalse(p.needsHumanQueue) // a feature, not a module
        XCTAssertTrue(p.teamChat)
    }

    func testTheAiQueueIsHiddenWhenSuperAdminHidesTheAiOrItsStateIsUnknown() throws {
        let root = try JSONDecoder().decode(JSONValue.self, from: Data(#"{"features":{"inbox_ai_queue":true}}"#.utf8))
        let parsed = WorkspacePlan.parse(root)
        XCTAssertFalse(parsed.with(role: "owner", aiAgent: true, aiAuto: true, callCenter: nil, aiVisible: false).aiQueue(automated: 3))
        XCTAssertFalse(parsed.with(role: "owner", aiAgent: false, aiAuto: true, callCenter: nil, aiVisible: true).aiQueue(automated: 3))
        XCTAssertFalse(parsed.with(role: "owner", aiAgent: nil, aiAuto: nil, callCenter: nil).aiQueue(automated: 3))
        let manual = parsed.with(role: "owner", aiAgent: true, aiAuto: false, callCenter: nil, aiVisible: true)
        XCTAssertFalse(manual.aiQueue(automated: 0))
        XCTAssertTrue(manual.aiQueue(automated: 2))
    }

    func testTheCallCenterNeedsTheWorkspaceSwitchKnownOn() throws {
        let root = try JSONDecoder().decode(JSONValue.self, from: Data(#"{"modules":{"call_center":true}}"#.utf8))
        XCTAssertFalse(WorkspacePlan.parse(root).callCenter) // switch unknown
        XCTAssertFalse(WorkspacePlan.parse(root).with(role: nil, aiAgent: nil, aiAuto: nil, callCenter: false).callCenter)
        XCTAssertTrue(WorkspacePlan.parse(root).with(role: nil, aiAgent: nil, aiAuto: nil, callCenter: true).callCenter)
    }

    func testChannelInboxesThePlanGovernsNeedItOn() throws {
        let p = try plan(#"{"channels":{"telegram":true,"whatsapp":false}}"#)
        XCTAssertTrue(p.channelInbox("telegram"))
        XCTAssertFalse(p.channelInbox("WhatsApp"))
        XCTAssertFalse(p.channelInbox("bale")) // a plan channel the snapshot does not turn on
        XCTAssertTrue(p.channelInbox("x")) // not a plan channel: the plugin's own plan check decides
    }

    func testVoiceAndVideoCallsNeedTheModuleAndTheirChannel() throws {
        XCTAssertFalse(try plan(#"{"modules":{"voice_video":false},"channels":{"voice":true}}"#).voiceCalls)
        XCTAssertTrue(try plan(#"{"modules":{"voice_video":true},"channels":{"voice":true}}"#).voiceCalls)
        XCTAssertFalse(try plan(#"{"modules":{"voice_video":true},"channels":{"voice":true}}"#).videoCalls)
    }

    func testWebAnalyticsFollowsThePlanAndTheRole() throws {
        let on = try JSONDecoder().decode(JSONValue.self, from: Data(#"{"modules":{"web_analytics":true}}"#.utf8))
        let off = try JSONDecoder().decode(JSONValue.self, from: Data(#"{"modules":{"web_analytics":false}}"#.utf8))
        XCTAssertTrue(WorkspacePlan.parse(on).with(role: "owner", aiAgent: nil, aiAuto: nil, callCenter: nil).webAnalytics)
        XCTAssertTrue(WorkspacePlan.parse(on).with(role: "admin", aiAgent: nil, aiAuto: nil, callCenter: nil).webAnalytics)
        XCTAssertFalse(WorkspacePlan.parse(on).with(role: "agent", aiAgent: nil, aiAuto: nil, callCenter: nil).webAnalytics)
        XCTAssertFalse(WorkspacePlan.parse(off).with(role: "owner", aiAgent: nil, aiAuto: nil, callCenter: nil).webAnalytics)
        XCTAssertFalse(WorkspacePlan.loading.webAnalytics)
    }

    func testAnalyticsRangesAreWholeDaysBackToBack() throws {
        let f = DateFormatter()
        f.locale = Locale(identifier: "en_US_POSIX")
        f.timeZone = TimeZone(identifier: "UTC")
        f.dateFormat = "yyyy-MM-dd"
        for range in AnalyticsRange.allCases {
            let now = range.bounds, before = range.previousBounds
            let start = try XCTUnwrap(f.date(from: now.start)), end = try XCTUnwrap(f.date(from: now.end))
            XCTAssertEqual(Int(end.timeIntervalSince(start) / 86_400) + 1, range.rawValue)
            let prevEnd = try XCTUnwrap(f.date(from: before.end))
            XCTAssertEqual(start.timeIntervalSince(prevEnd), 86_400)
        }
    }

    // MARK: Realtime

    func testParsesCentrifugoFrames() {
        let frames = CentrifugoProtocol.parse("""
        {}
        {"id":1,"connect":{"client":"x"}}
        {"push":{"channel":"ws:w1:inbox","pub":{"data":{"type":"message","payload":{"conversation_id":"c1","id":"m1","sender_type":"contact"}}}}}
        {"push":{"disconnect":{"code":3000}}}
        """)
        XCTAssertEqual(frames.count, 4)
        XCTAssertEqual(frames[0], .ping)
        XCTAssertEqual(frames[1], .reply(id: 1, error: nil))
        guard case .publication(_, let data) = frames[2], let event = CentrifugoProtocol.event(data) else { return XCTFail("publication") }
        XCTAssertTrue(event.isVisitorMessage)
        XCTAssertEqual(event.conversationId, "c1")
        XCTAssertEqual(frames[3], .disconnect)
        XCTAssertEqual(CentrifugoProtocol.parse(#"{"id":2,"error":{"code":103,"message":"permission denied"}}"#).first, .reply(id: 2, error: "permission denied"))
    }

    // MARK: Decoding

    func testDecodesServerShapes() throws {
        let json = #"""
        {"conversations":[{"id":"c1","workspace_id":"w1","status":"open","unread_count":"3","created_at":"2025-01-02 03:04:05.123456+00",
          "metadata":{"ai_state":"ai_managed","channel":"telegram"},"last_message":{"body":"hi","created_at":"2025-01-02T03:04:05Z","sender_type":"contact"}}]}
        """#
        struct R: Decodable { var conversations: [Conversation] }
        let c = try JSON.decoder().decode(R.self, from: Data(json.utf8)).conversations[0]
        XCTAssertEqual(c.unreadCount, 3)
        XCTAssertTrue(c.isAiManaged)
        XCTAssertEqual(c.channelKey, "telegram")
        XCTAssertNotNil(c.createdAt)
        XCTAssertNotNil(JSON.parseDate("2025-01-02T03:04:05.123456+00:00"))
    }

    func testNotificationRulesBaselineThenFresh() {
        var rules = NotificationRules()
        func conv(_ id: String, _ at: TimeInterval, _ sender: String = SenderType.contact) -> Conversation {
            var c = try! JSON.decoder().decode(Conversation.self, from: Data(#"{"id":"\#(id)","workspace_id":"w","status":"open"}"#.utf8))
            c.lastMessage = MessagePreview(body: "x", createdAt: Date(timeIntervalSince1970: at), senderType: sender)
            return c
        }
        XCTAssertTrue(rules.fresh([conv("a", 1)]).isEmpty)
        XCTAssertEqual(rules.fresh([conv("a", 2), conv("b", 5, SenderType.agent)]).map(\.id), ["a"])
        XCTAssertTrue(rules.fresh([conv("a", 2)]).isEmpty)
    }
}
