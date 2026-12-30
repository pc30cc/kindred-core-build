import Foundation
import UIKit

/// What the app needs from a backend.
///
/// The screens depend on this rather than on `APIClient` directly, which is
/// what allows the sample backend below to drive the whole UI with no network
/// at all — needed to lay out and screenshot every screen, and to produce the
/// App Store screenshots Apple requires.
/// Settings → Online support's endpoints are declared on `SupportAPI`
/// (`PlatformSupport.swift`), which this refines.
protocol WebyarAPI: SupportAPI, EmailAPI {
    var hasToken: Bool { get async }
    func logIn(email: String, password: String) async throws -> User
    func currentUser() async throws -> User
    func logOut() async throws
    func discardSession() async
    func requestPasswordReset(email: String, locale: String) async throws

    func workspaces() async throws -> [Workspace]
    func conversations(workspaceID: String, filter: InboxFilter) async throws -> [Conversation]
    /// The list revalidated against the copy held: `ListPage.conversations`
    /// is nil when the server answered 304.
    func conversations(workspaceID: String, filter: InboxFilter, etag: String?) async throws -> ListPage
    /// One conversation, for a notification that names one the list does not
    /// have. Nil when the server has nothing by that id in `workspaceID`.
    func conversation(id: String, workspaceID: String) async throws -> Conversation?
    func messages(conversationID: String) async throws -> [Message]
    /// A page of the thread (its newest, `request.limit` long, or the one
    /// before `request.before`), or only what changed since `request.since`
    /// (`ThreadPage.delta`).
    func messagePage(conversationID: String, request: ThreadSync.Request) async throws -> ThreadPage
    // Realtime — the Centrifugo tokens the console and the desktop apps use.
    func realtimeConnect(workspaceID: String, intent: String) async throws -> RealtimeConnect
    func realtimeInboxSubscribe(workspaceID: String) async throws -> RealtimeSubscribe
    /// This operator's own channel, `ws:<workspace>:user:<id>`: team chat, as ids only.
    func realtimeUserSubscribe(workspaceID: String) async throws -> RealtimeSubscribe
    func send(
        body: String,
        conversationID: String,
        workspaceID: String,
        clientMessageID: String,
        attachmentID: String?
    ) async throws
    /// `conversationID` is nil for an internal message: team chat reuses
    /// `conversation_attachments` with the conversation left unset, which is
    /// how the server tells an operator-to-operator file from a visitor's.
    ///
    /// `onProgress` hears how much of the file has gone, from 0 to 1, on no
    /// particular thread — the composer draws it on the photo being sent.
    func uploadAttachment(
        conversationID: String?,
        workspaceID: String,
        fileName: String,
        mimeType: String,
        data: Data,
        onProgress: (@Sendable (Double) -> Void)?
    ) async throws -> String
    func markSeen(conversationID: String) async throws
    func setStatus(_ status: ConversationStatus, conversationID: String, workspaceID: String) async throws

    /// Take the thread off the AI and onto this operator.
    func takeOverConversation(conversationID: String, workspaceID: String) async throws
    /// Moves a conversation to the Spam box, with its contact's other
    /// conversations, or takes this one back out.
    func setSpam(_ spam: Bool, conversationID: String, workspaceID: String) async throws
    /// Blocks the visitor of a conversation: their messages and calls no longer
    /// arrive. `withIP` blocks their last address too, which others may share.
    func blockVisitor(conversationID: String, workspaceID: String, withIP: Bool) async throws
    /// Takes a block back, by a conversation of theirs.
    func unblockVisitor(conversationID: String, workspaceID: String) async throws
    /// Takes a block back, by its own id: the list's way.
    func removeVisitorBlock(id: String, workspaceID: String) async throws
    func visitorBlocks(workspaceID: String) async throws -> [VisitorBlock]
    /// Reports a visitor to the platform's support, into the operator's own
    /// support chat.
    func reportVisitor(conversationID: String, workspaceID: String, reason: ReportReason, note: String, locale: String) async throws
    /// The operator's words, in the AI's writing, to the visitor, now. The
    /// same `clientMessageID` again is the same dictation, never a second one.
    func aiSayNow(conversationID: String, body: String, voice: SayNowVoice, clientMessageID: String) async throws
    func claim(conversationID: String, workspaceID: String) async throws
    func inboxCounts(workspaceID: String, scope: String) async throws -> InboxCounts
    // Email Inbox — a real mailbox, on its own `/api/email-inbox` surface:
    // declared on `EmailAPI` (`EmailInbox.swift`), which this refines.
    // Channel inboxes the workspace has installed — Telegram, Bale and the rest.
    func channelInboxes(workspaceID: String) async throws -> [ChannelInbox]
    // Colleagues — operator-to-operator messages.
    func colleagues(workspaceID: String) async throws -> ColleaguesResponse
    func teamThread(workspaceID: String, peerID: String) async throws -> TeamThreadResponse
    /// `clientMessageID` names the message: sent again under it, it is still one.
    func sendTeamMessage(workspaceID: String, recipientID: String, body: String, clientMessageID: String, attachmentID: String?) async throws
    func markTeamThreadRead(workspaceID: String, peerID: String) async throws
    // Saved replies, shared across the workspace.
    func cannedResponses(workspaceID: String, locale: String, query: String) async throws -> [CannedResponse]
    /// Advisory: it orders the list by how often each one is actually used.
    /// Failing to record a use must never stop a message going out.
    func trackCannedResponseUse(id: String, workspaceID: String) async throws
    // Whether visitors can see this operator.
    func availability() async throws -> AvailabilityResponse
    func updateAvailability(_ update: AvailabilityUpdate) async throws -> AvailabilityResponse
    // What the app may show as a promotion, for this workspace and language.
    func promotions(workspaceID: String, locale: String) async throws -> Promotions
    // Asks the platform where it lives, before anything else talks to it.
    func refreshOrigin() async
    func contacts(workspaceID: String) async throws -> [Contact]
    /// `limit` contacts of a shelf after `after`, the newest first, narrowed
    /// to those `words` are found in when there are any.
    func contactsPage(
        workspaceID: String, shelf: ContactsShelf, words: String, after: ContactsCursor?, limit: Int
    ) async throws -> ContactsPage
    func visitorIntel(workspaceID: String, conversationIDs: [String]) async throws -> [String: VisitorProfile]
    func visitorIntel(workspaceID: String, contactIDs: [String]) async throws -> [String: VisitorProfile]

    func updateConversation(
        conversationID: String,
        workspaceID: String,
        status: ConversationStatus?,
        priority: ConversationPriority?,
        assignedTo: String??,
        tags: [String]?
    ) async throws
    func workspaceMembers(workspaceID: String) async throws -> [WorkspaceMember]
    func notes(conversationID: String, workspaceID: String) async throws -> [ConversationNote]
    func addNote(conversationID: String, workspaceID: String, body: String) async throws
    func deleteNote(conversationID: String, workspaceID: String, noteID: String) async throws
    func inviteToCall(conversationID: String, workspaceID: String, channel: CallChannel) async throws -> CallInvitation
    /// Answers with the invitation as it really is: `joined` when the visitor
    /// accepted before the cancel landed.
    func cancelInvitation(id: String) async throws -> CallInvitation
    func invitation(id: String) async throws -> CallInvitation
    func callToken(callSessionID: String, displayName: String?) async throws -> CallToken
    func hangUp(callSessionID: String) async throws

    // MARK: Colleague calls (`/api/team-calls`, docs/operations/TEAM_CALLS.md)

    /// Rings a colleague; a refusal is `APIError.server` carrying the
    /// server's code (`TeamCallEnd.refusal`).
    func startTeamCall(workspaceID: String, calleeID: String, channel: CallChannel) async throws -> TeamCall
    func teamCall(id: String) async throws -> TeamCall
    /// `deviceID` is the id this phone registers for push with: the one the
    /// callee's other phones compare `answered_device_id` against.
    func acceptTeamCall(id: String, deviceID: String) async throws -> TeamCallAcceptance
    /// The callee's phone is actually ringing (`POST /:id/rang`): CallKit
    /// took the ring. Too late (`409 not_ringing`) and a server without the
    /// route (`404`/`405`) are not errors.
    func markTeamCallRang(id: String, deviceID: String) async throws
    /// The callee's phone while it rings; a no-op on an answered call.
    func declineTeamCall(id: String) async throws
    /// Everything else: the server makes it a cancel while the call rings
    /// and a hang-up once it is answered. The caller never sends `POST
    /// /cancel`: its phone cannot know the call has not been answered yet.
    func hangUpTeamCall(id: String) async throws
    func teamCallToken(id: String) async throws -> CallToken

    func entitlements(workspaceID: String) async throws -> Entitlements
    /// The operator's role and the AI and call-center switches, read side by
    /// side. Never fails: whatever cannot be read stays nil (and so off).
    func workspaceAccess(workspaceID: String) async -> WorkspaceAccess

    func account() async throws -> Account
    func updateProfile(fullName: String?, preferredLocale: String?) async throws -> Account
    func uploadAvatar(imageData: Data, contentType: String, fileName: String?) async throws -> AccountProfile?
    func attachmentData(id: String) async throws -> Data
    /// The attachment written to a temporary file the caller then owns.
    func attachmentFile(id: String) async throws -> URL
    func deleteAvatar() async throws
    func sessions() async throws -> AccountSessionsResponse
    func revokeSession(id: String) async throws
    /// Every session of this account but the one making the request; how
    /// many were signed out. `keepingDevice` is this phone's push id: every
    /// other phone stops receiving notifications too.
    func revokeOtherSessions(keepingDevice deviceID: String?) async throws -> Int
    /// What the app needs before sign-in (the default language); nil when
    /// the platform could not be asked just now.
    func mobilePublicConfig() async -> MobilePublicConfig?
    func changePassword(current: String, new: String) async throws

    // MARK: - Notifications

    /// Hands this phone's addresses to the server so it can be reached.
    ///
    /// `token` is the raw APNs device token, hex-encoded — not a Firebase
    /// registration token. This app has no Firebase in it; the server
    /// sends to Apple directly, which it already does for a ringing call.
    /// `transport: "apns"` on the wire is what tells it which.
    ///
    /// `voipToken` is PushKit's address, which rings a colleague call. Either
    /// may be nil — not both — and a nil one is left as the server has it.
    func registerPushDevice(
        token: String?,
        voipToken: String?,
        deviceID: String,
        deviceName: String,
        appVersion: String,
        permission: String,
        workspaceID: String?
    ) async throws -> PushRegistration

    /// Signing out, or the operator turning this phone off in Settings. This
    /// device only — their other phone keeps working.
    func unregisterPushDevice(deviceID: String) async throws

    /// Removes this operator's own account.
    ///
    /// Answers rather than throws when the account cannot go yet, because
    /// "you still own a workspace" is something to explain, not an error.
    func deleteAccount(password: String) async throws -> AccountDeletion

    func notificationPrefs() async throws -> NotificationPrefs
    func updateNotificationPrefs(_ changes: NotificationPrefsUpdate) async throws -> NotificationPrefs

    /// Which sections Super Admin has switched on for the iPhone app.
    func mobileAppConfig() async throws -> MobileAppConfig

    // MARK: Online visitors

    /// Who is on the site now; with `includeOffline`, those who just left too.
    func liveVisitors(workspaceID: String, includeOffline: Bool) async throws -> [LiveVisitor]
    func visitorPageHistory(workspaceID: String, sessionID: String) async throws -> VisitorPageHistory
    func visitorMap(workspaceID: String) async throws -> VisitorMap
    /// Opens a conversation with a visitor, or hands back the one they are
    /// already in — the server decides which, never the phone.
    func startChatWithVisitor(workspaceID: String, sessionID: String) async throws -> StartVisitorChatResult

    // MARK: Website analytics

    func analyticsOverview(workspaceID: String, range: AnalyticsDateRange) async throws -> WebAnalyticsOverview
    func analyticsLiveVisitors(workspaceID: String) async throws -> Int
    func analyticsBreakdown(
        workspaceID: String, report: WebAnalyticsBreakdown, dimension: String, range: AnalyticsDateRange
    ) async throws -> WebAnalyticsRows<WebAnalyticsRow>
    /// `kind`: top | entry | exit | new.
    func analyticsPages(workspaceID: String, kind: String, range: AnalyticsDateRange) async throws -> WebAnalyticsRows<WebAnalyticsPage>
    func analyticsEvents(workspaceID: String, range: AnalyticsDateRange) async throws -> WebAnalyticsRows<WebAnalyticsEvent>
}

extension WebyarAPI {
    /// Everybody at once, as a server without pages answers.
    func contactsPage(
        workspaceID: String, shelf: ContactsShelf, words: String, after: ContactsCursor?, limit: Int
    ) async throws -> ContactsPage {
        ContactsPage(contacts: try await contacts(workspaceID: workspaceID), isWhole: true)
    }
}

extension APIClient: WebyarAPI {}

/// Chooses the backend for this launch.
///
/// The app talks to the real server. The in-memory sample backend exists only
/// to lay out and screenshot screens that otherwise need a live account, and
/// it is fenced off twice over: it is compiled only into Debug builds, so a
/// Release build physically cannot contain it, and even in Debug it requires
/// an explicit launch argument. There is no setting, no gesture and no server
/// response that can reach it.
enum Backend {
    #if DEBUG
    static let isSample = ProcessInfo.processInfo.arguments.contains("-WebyarSampleData")
    static let current: any WebyarAPI = isSample ? SampleAPI() : APIClient.shared
    #else
    static let isSample = false
    static let current: any WebyarAPI = APIClient.shared
    #endif
}

extension WebyarAPI {
    /// The thread (its newest 1000, the server's default), or only what
    /// changed since the cursor.
    func messagePage(conversationID: String, since: String?) async throws -> ThreadPage {
        try await messagePage(conversationID: conversationID, request: ThreadSync.Request(since: since))
    }

    /// An upload nobody is watching the progress of.
    func uploadAttachment(
        conversationID: String?,
        workspaceID: String,
        fileName: String,
        mimeType: String,
        data: Data
    ) async throws -> String {
        try await uploadAttachment(
            conversationID: conversationID, workspaceID: workspaceID,
            fileName: fileName, mimeType: mimeType, data: data, onProgress: nil
        )
    }
}

#if DEBUG
/// Signs in from launch arguments so a screenshot run can reach the screens
/// that live behind the login.
///
/// The credentials are read from the command line and never appear in source
/// or in the bundle, and like everything else here this is compiled out of
/// Release entirely — a shipped build has no automatic sign-in at all.
enum AutoLogin {
    static let credentials: (email: String, password: String)? = {
        let arguments = ProcessInfo.processInfo.arguments
        guard let index = arguments.firstIndex(of: "-WebyarAutoLogin"),
              arguments.index(index, offsetBy: 2, limitedBy: arguments.endIndex.advanced(by: -1)) != nil
        else { return nil }
        return (
            arguments[arguments.index(after: index)],
            arguments[arguments.index(index, offsetBy: 2)]
        )
    }()
}

/// Language for a Debug launch, when one is named on the command line.
///
/// Apple wants screenshots in every language the app ships in, and the
/// operator's choice lives in `UserDefaults` — which a screenshot run cannot
/// set from outside the app's sandbox. Naming it on the command line is how
/// `fastlane snapshot` and friends do it, and it is the only way to run the
/// same screen three times in three languages without tapping through
/// Settings. Compiled out of Release entirely.
enum LanguageOverride {
    static let current: Language? = {
        let arguments = ProcessInfo.processInfo.arguments
        guard let index = arguments.firstIndex(of: "-WebyarLanguage"),
              arguments.index(after: index) < arguments.endIndex
        else { return nil }
        return Language(rawValue: arguments[arguments.index(after: index)])
    }()
}

/// Which screen a Debug launch should open on.
///
/// Screenshot automation cannot tap its way through an app, and Apple wants a
/// shot of each major screen. Naming the destination on the command line is
/// how `fastlane snapshot` and friends do it. It applies to a sample-data run
/// and to an auto-signed-in run against the real server alike — the point is
/// to reach a screen, not to choose where its content comes from.
/// A Debug run's photo, put in the chat composer on its own (`stage`) or
/// sent as well (`send`), so the field and the bubble can be laid out and
/// screenshotted without driving the photo picker by hand.
enum SamplePhotoDemo: String {
    case stage, send

    static let current: SamplePhotoDemo? = {
        let arguments = ProcessInfo.processInfo.arguments
        guard let index = arguments.firstIndex(of: "-WebyarSamplePhoto"),
              arguments.index(after: index) < arguments.endIndex
        else { return nil }
        return SamplePhotoDemo(rawValue: arguments[arguments.index(after: index)])
    }()

    /// A tall picture, the shape a phone's camera takes.
    static func photo() -> Data {
        let size = CGSize(width: 900, height: 1200)
        let image = UIGraphicsImageRenderer(size: size).image { context in
            let colors = [UIColor.systemTeal.cgColor, UIColor.systemIndigo.cgColor] as CFArray
            if let gradient = CGGradient(colorsSpace: CGColorSpaceCreateDeviceRGB(), colors: colors, locations: [0, 1]) {
                context.cgContext.drawLinearGradient(
                    gradient, start: .zero, end: CGPoint(x: size.width, y: size.height), options: []
                )
            }
            UIColor.white.withAlphaComponent(0.85).setFill()
            context.cgContext.fillEllipse(in: CGRect(x: 300, y: 380, width: 300, height: 300))
        }
        return image.jpegData(compressionQuality: 0.8) ?? Data()
    }
}

enum SampleRoute: String {
    case inbox, chat, aiChat, call, videoCall, contacts, contact, settings, profile, security, email
    /// A mail thread open in the reader, over the mailbox.
    case emailThread
    case notifications
    case colleagues, colleagueThread
    /// A colleague's call, rung from here and ringing here.
    case colleagueCall, colleagueRing
    case visitors, analytics
    /// A thread with a visitor who never gave a name — the case where a
    /// `{{contact.name}}` in a saved reply has nothing to resolve to.
    case anonymousChat
    /// The sign-in screen. The sample backend reports no session for this
    /// one run, so the app lands where a signed-out operator does.
    case login
    /// Settings → Online support: the open conversation with the team.
    case support
    /// The same, with the team away (the banner and its hours) and nothing
    /// open — the fresh page a first message starts from.
    case supportOffline
    /// The inbox under the lock card: the sample plan has the mobile app
    /// switched off (docs/operations/MOBILE_APP_PLAN.md).
    case appLocked

    static let current: SampleRoute? = {
        let arguments = ProcessInfo.processInfo.arguments
        guard let index = arguments.firstIndex(of: "-WebyarScreen"),
              arguments.index(after: index) < arguments.endIndex
        else { return nil }
        return SampleRoute(rawValue: arguments[arguments.index(after: index)])
    }()
}
#endif
