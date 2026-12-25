import CryptoKit
import Foundation
import UIKit
import UserNotifications
import Observation

/// Everything this app knows about being reachable.
///
/// The app shipped without any of this: no permission request, no
/// registration, no delegate, no entitlement. `server/services/push` was
/// complete — templates, categories, quiet hours, per-operator scope, a
/// dispatch log — and had nothing to send to, because `listActiveDevices`
/// only ever returned rows the Capacitor build had written. An operator who
/// installed the app simply never heard from it.
///
/// Two deliberate choices here:
///
/// **The address is Apple's, not Google's.** `didRegisterForRemoteNotifications`
/// hands over a raw APNs device token and that is what is registered, with
/// `transport: "apns"`. The server sends to Apple directly — the same key and
/// the same HTTP/2 connection the CallKit ring already uses. Adding
/// FirebaseMessaging to get a token that Firebase would then forward to that
/// same Apple endpoint would mean eight SPM products, a plist of API keys in
/// the bundle, delegate swizzling, and a third party in the path of every
/// operator notification.
///
/// **Permission is never asked for at launch.** iOS gives an app exactly one
/// system prompt, and one shown before the operator has seen a single
/// conversation is spent on somebody with no reason to say yes. It is asked
/// for from two places that both have context: the notification settings
/// screen, and a primer the operator can accept or decline the first time
/// they reach the inbox. `requestAuthorization` is only ever called after
/// somebody has asked for it in the app's own words.
@MainActor
@Observable
final class PushController {
    static let shared = PushController()

    /// What iOS says about this app's permission, refreshed whenever the app
    /// comes forward — the operator can change it in Settings at any time
    /// and never tells us.
    private(set) var authorization: UNAuthorizationStatus = .notDetermined

    /// Whether the server has this device's current alert address — the one
    /// banners go to, which Settings → Notifications reports on.
    private(set) var isRegistered = false

    /// What the server said when it took the registration. `false` means the
    /// platform has no APNs credentials, so nothing will ever arrive however
    /// the operator sets their preferences — worth saying out loud.
    private(set) var platformCanSend: Bool?

    /// The last error registration produced, for the settings screen to show
    /// rather than leaving a silent "off".
    private(set) var lastFailure: String?

    private var deviceToken: String?
    /// PushKit's address for this phone, which rings colleague calls
    /// (`VoIPPushes`). It needs no permission — a VoIP push is a call, which
    /// CallKit shows, never a banner — so it can exist while `deviceToken`
    /// does not, and it is registered on its own when it does.
    private var voipToken: String?
    private var isSignedIn = false
    private var workspaceID: String?
    /// What the server knows about this phone once a registration landed.
    private struct Registration: Equatable {
        var deviceToken: String?
        var voipToken: String?
        var permission: String
        var workspaceID: String?
    }
    /// The last registration that landed. While it is not what the phone
    /// would say now — a request failed, a token rotated, the permission
    /// changed in iOS Settings — the server is told again, and once it is,
    /// a return to the app asks for nothing.
    private var landed: Registration?
    /// The registration on its way to the server.
    private var inFlight: Registration?
    /// The next try after a failed one, and how long it waits.
    private var retry: Task<Void, Never>?
    private var failures = 0
    private let retryDelay: TimeInterval
    private static let longestRetryDelay: TimeInterval = 900

    /// The workspace on screen has the mobile app off in its plan, and the
    /// app is drawn faded under the lock card (`AppState.isAppLocked`,
    /// docs/operations/MOBILE_APP_PLAN.md). While it is, a tapped
    /// notification and its buttons do nothing, and nothing a notification
    /// asked to open is kept for later. The device stays registered: the
    /// server decides what it sends, and unlocking needs no new permission.
    ///
    /// The icon's number goes too: while the app is open it is the Inbox's
    /// count (`MainTabView`), and with the Inbox gone — and the server sending
    /// a locked workspace nothing that would change it — the last count would
    /// stay on the icon, promising work the app will not open. Unlocked, the
    /// Inbox puts it back.
    var appLocked = false {
        didSet {
            guard appLocked else { return }
            pendingOpen = nil
            unsentReplies = []
            if !oldValue { applyBadge(0) }
        }
    }

    private let api: any WebyarAPI

    init(
        api: any WebyarAPI = Backend.current,
        retryDelay: TimeInterval = 30,
        identity: PushDeviceID = .keychain
    ) {
        self.api = api
        self.retryDelay = retryDelay
        self.identity = identity
    }

    // MARK: - Identity of this install

    @ObservationIgnored private var identity: PushDeviceID

    /// A stable id for this phone (`PushDeviceID`).
    ///
    /// Generated once and kept, rather than read from `identifierForVendor`.
    /// It is the same thing for the server's purposes — one row per phone,
    /// surviving token rotation — and it says nothing about the hardware and
    /// follows the operator to no other app.
    var deviceID: String { identity.value() }

    /// What the device row is labelled with in the operator's session list.
    ///
    /// Deliberately NOT `UIDevice.current.name`: since iOS 16 that returns
    /// the model unless the app holds a special entitlement, so asking for it
    /// buys nothing and looks like an app trying to identify the hardware.
    private var deviceName: String {
        "\(UIDevice.current.model) · iOS \(UIDevice.current.systemVersion)"
    }

    private var appVersion: String {
        let info = Bundle.main.infoDictionary
        let short = info?["CFBundleShortVersionString"] as? String ?? "0"
        let build = info?["CFBundleVersion"] as? String ?? "0"
        return "\(short) (\(build))"
    }

    // MARK: - Permission

    /// Asked on launch, on every return to the foreground, and by the
    /// screens that depend on the answer: the operator can change it in iOS
    /// Settings at any time and iOS never tells the app.
    func refreshAuthorization() async {
        await readAuthorization()
        // Turned off (or back on) in iOS Settings since the server last
        // heard: it says so on the device row, which is what the platform's
        // delivery status reads — a phone that silently stopped showing
        // banners is otherwise indistinguishable from one that gets them.
        // And a registration that never landed is sent again: until it does,
        // this phone gets no banner and no ring.
        await registerIfNeeded()
    }

    private func readAuthorization() async {
        let settings = await UNUserNotificationCenter.current().notificationSettings()
        authorization = settings.authorizationStatus
        // Permission granted outside the app — in iOS Settings — leaves us
        // with no token until we ask for one, so this is also where a
        // re-enabled app gets back on the air.
        if isAllowed && deviceToken == nil {
            UIApplication.shared.registerForRemoteNotifications()
        }
    }

    var isAllowed: Bool {
        authorization == .authorized || authorization == .provisional || authorization == .ephemeral
    }

    /// Asks iOS, once, and starts registering if the answer is yes.
    ///
    /// Returns what the operator chose, so the caller can react — the
    /// settings screen sends them to iOS Settings on a refusal, because the
    /// system will not ask twice.
    @discardableResult
    func requestAuthorization() async -> Bool {
        let center = UNUserNotificationCenter.current()
        let granted = (try? await center.requestAuthorization(options: [.alert, .sound, .badge])) ?? false
        await refreshAuthorization()
        if granted {
            UIApplication.shared.registerForRemoteNotifications()
        }
        return granted
    }

    /// The button in iOS Settings, for when the system prompt is spent.
    func openSystemSettings() {
        guard let url = URL(string: UIApplication.openSettingsURLString) else { return }
        UIApplication.shared.open(url)
    }

    // MARK: - Registration

    /// Called by the app delegate with whatever Apple handed it.
    func adopt(deviceToken data: Data) async {
        let hex = data.map { String(format: "%02x", $0) }.joined()
        guard hex != deviceToken else { return }
        deviceToken = hex
        lastFailure = nil
        await pushToServer()
    }

    func registrationFailed(_ error: Error) {
        // Not fatal and not worth alarming anybody with: a simulator with no
        // Apple ID, or a device briefly without a network, both land here.
        deviceToken = nil
        isRegistered = false
        lastFailure = error.localizedDescription
    }

    /// Called by `VoIPPushes` with PushKit's address for this phone.
    ///
    /// Registered whenever it changes, with or without an alert address: a
    /// colleague can ring an operator who never allowed banners.
    func adopt(voipToken hex: String) async {
        guard hex != voipToken else { return }
        voipToken = hex
        await pushToServer()
    }

    /// PushKit took the address back (`didInvalidatePushTokenFor`). The
    /// server's copy is left alone: a send to it fails and is disabled there,
    /// and the next address PushKit hands over replaces it.
    func voipTokenInvalidated() {
        voipToken = nil
    }

    /// The operator has signed in, or changed workspace.
    ///
    /// The device row is owned by a user, so a token registered before
    /// sign-in belongs to nobody and a token registered by the previous
    /// operator has to be re-owned. Both are handled by simply registering
    /// again once we know who is here.
    func sessionChanged(signedIn: Bool, workspaceID: String?) async {
        isSignedIn = signedIn
        self.workspaceID = workspaceID
        // Signed out is NOT a reason to stop listening here: the first frame
        // of every launch is "nobody yet" while the session is restored, and
        // giving the VoIP address up then would drop the very push that
        // launched the app. The address is given up where a session really
        // ends — `signOut()` and `sessionEnded()`.
        guard signedIn else { return }
        VoIPPushes.shared.listen(true)
        landed = nil
        failures = 0
        await readAuthorization()
        await pushToServer()
    }

    /// What the server should know about this phone now, or nil while there
    /// is nobody signed in or no address to give.
    private var currentRegistration: Registration? {
        // Not gated on permission: a token that exists was issued while it
        // was granted, and a revocation since is exactly what the row should
        // now say. Either address is enough for a row; each goes when it is
        // known, and one that is not yet is left as the server has it.
        guard isSignedIn, deviceToken != nil || voipToken != nil else { return nil }
        return Registration(
            deviceToken: deviceToken, voipToken: voipToken, permission: permissionString, workspaceID: workspaceID
        )
    }

    private func registerIfNeeded() async {
        guard let current = currentRegistration, current != landed, current != inFlight else { return }
        await pushToServer()
    }

    private func pushToServer() async {
        guard let registration = currentRegistration else { return }
        retry?.cancel()
        retry = nil
        inFlight = registration
        defer { if inFlight == registration { inFlight = nil } }
        do {
            let result = try await api.registerPushDevice(
                token: registration.deviceToken,
                voipToken: registration.voipToken,
                deviceID: deviceID,
                deviceName: deviceName,
                appVersion: appVersion,
                permission: registration.permission,
                workspaceID: registration.workspaceID
            )
            isRegistered = registration.deviceToken != nil
            landed = registration
            failures = 0
            platformCanSend = result.pushEnabled
            lastFailure = nil
        } catch {
            // Overtaken: another registration landed for this phone, or there
            // is something newer to say (or nobody to say it for), which is
            // its own request's to report.
            guard registration == currentRegistration, registration != landed else { return }
            isRegistered = false
            lastFailure = String(describing: error)
            // A void session has nothing to register for; the next sign-in does.
            if (error as? APIError) != .unauthorized { retryLater() }
        }
    }

    /// Tries again on its own after a failure, later each time, for an
    /// operator who stays in the app; one who leaves it is registered on the
    /// next return (`refreshAuthorization`).
    private func retryLater() {
        let delay = min(retryDelay * pow(2, Double(min(failures, 10))), Self.longestRetryDelay)
        failures += 1
        retry?.cancel()
        retry = Task { [weak self] in
            try? await Task.sleep(for: .seconds(delay))
            guard !Task.isCancelled, let self else { return }
            // From here it is a request like any other, not the pending retry.
            self.retry = nil
            await self.registerIfNeeded()
        }
    }

    private var permissionString: String {
        switch authorization {
        case .authorized, .provisional, .ephemeral: "granted"
        case .denied: "denied"
        default: "prompt"
        }
    }

    /// Signing out. This phone only — the operator's other devices keep
    /// working, which is why the server's own endpoint is per-device.
    func signOut() async {
        forgetSession()
        // Best effort: a failure here must never block a sign-out. The device
        // row's next send will fail with an unregistered token and be
        // disabled anyway.
        try? await api.unregisterPushDevice(deviceID: deviceID)
        // Nobody signed in here is rung for: PushKit stops delivering, and a
        // stale address on the server can only fail. The next sign-in asks
        // for one again (`sessionChanged`).
        releaseVoIP()
    }

    /// The session ended without a sign-out: it expired, was revoked, or
    /// the account was deleted.
    ///
    /// The server's device row cannot be switched off from here — that call
    /// needs the session that has just ended — and left alone it would go on
    /// putting this operator's customers on a phone nobody is signed in to.
    /// So the address itself is given up: Apple stops delivering to it, and
    /// the next sign-in asks for a fresh one and registers that.
    func sessionEnded() {
        forgetSession()
        deviceToken = nil
        UIApplication.shared.unregisterForRemoteNotifications()
        releaseVoIP()
    }

    /// Gives PushKit's address up with the session, as the alert one is.
    private func releaseVoIP() {
        voipToken = nil
        VoIPPushes.shared.listen(false)
    }

    /// Everything that belonged to the account that just left: where it was
    /// going, what it was reading, and what it left on the lock screen.
    private func forgetSession() {
        isSignedIn = false
        isRegistered = false
        platformCanSend = nil
        landed = nil
        retry?.cancel()
        retry = nil
        failures = 0
        pendingOpen = nil
        unsentReplies = []
        viewing = nil
        viewingColleague = nil
        viewingEmailThread = nil
        viewingSupport = false
        UNUserNotificationCenter.current().removeAllDeliveredNotifications()
        applyBadge(0)
    }

    // MARK: - What a notification asked for

    /// Set when the operator taps a banner, cleared once a screen has acted
    /// on it. Nothing navigates from inside the delegate: a tap can arrive
    /// while the app is still launching, before there is a navigation stack
    /// to push onto.
    var pendingOpen: PushTarget?

    /// Replies typed on a banner that did not go, until their threads take
    /// them (`takesUnsentReplies`). Never another account's: they go with the
    /// session.
    private(set) var unsentReplies: [UnsentReply] = []

    /// Handed to the thread they were typed for, once, oldest first.
    func takeUnsentReplies(for target: PushTarget) -> [UnsentReply] {
        let mine = unsentReplies.filter { $0.target == target }
        if !mine.isEmpty { unsentReplies.removeAll { $0.target == target } }
        return mine
    }

    /// The key of the reply whose thread could not be opened (`couldNotOpen`).
    private var unopened: String?

    /// A reply that did not go and whose thread, which would say so, could not
    /// be opened: said over the tabs instead (`saysUnopenedReply`). Gone once
    /// its thread takes it, with the session, or when the operator has read it.
    var unopenedReply: UnsentReply? { unsentReplies.first { $0.clientID == unopened } }

    /// `target` was taken and there is nothing to open for it: it could not be
    /// read just now, or it is no longer the operator's.
    func couldNotOpen(_ target: PushTarget) {
        unopened = unsentReplies.last { $0.target == target }?.clientID
    }

    /// The operator has been told. The words stay for their thread.
    func dismissUnopenedReply() { unopened = nil }

    /// The conversation currently on screen, if any.
    ///
    /// A banner for the thread the operator is already reading is noise, and
    /// worse than noise on a phone: it covers the newest message with a copy
    /// of itself. Set by `ChatView`.
    var viewing: String?
    /// The colleague whose thread is on screen. Set by `TeamThreadView`.
    var viewingColleague: String?
    /// The email thread on screen. Set by `EmailThreadView`.
    var viewingEmailThread: String?
    /// The support chat is on screen. One chat, whichever conversation a
    /// reply is in. Set by `SupportChatView`.
    var viewingSupport = false

    /// Foreground arrival: what iOS should do with it.
    ///
    /// The app is open, so the conversation it names is read now — only
    /// what changed in it, and a revalidation of the list — rather than
    /// waiting for the next event or poll. Never a reload of everything: a
    /// push may be late, grouped or duplicated, and it is only ever a nudge.
    ///
    /// The icon's number is left alone here: while the app is open it
    /// follows the inbox's own count (`MainTabView`), which a payload counted
    /// for another workspace would only contradict.
    func presentation(for arrival: PushArrival) -> UNNotificationPresentationOptions {
        // Nobody signed in: whatever this is belongs to an account that is
        // not here, and the sign-in screen is no place to show it.
        guard isSignedIn else { return [] }
        // The app is locked: it reads nothing for anyone in the meantime, and
        // the open workspace's own news — what slips through in the minute
        // the server takes to notice the lock — is not shown over a card
        // that cannot open it.
        if appLocked {
            if let target = arrival.target, !target.isSupport, target.workspaceID == workspaceID { return [] }
        } else {
            noteArrival(arrival)
        }
        // Otherwise shown whatever this phone remembers of its workspace's plan
        // (`MobileAppLock`): the server sends a locked workspace's phones
        // nothing (docs/operations/MOBILE_APP_PLAN.md), so one that arrives
        // is more likely a plan switched back on than a lock, and a memory
        // gone stale must not swallow it. A tap on it asks the plan first
        // (`tapMayAct`).
        return isOnScreen(arrival.target) ? [] : [.banner, .sound, .list]
    }

    /// Whether the notification is about what the operator is looking at.
    private func isOnScreen(_ target: PushTarget?) -> Bool {
        switch target {
        case .conversation(_, let id)?: id == viewing
        case .colleague(_, let peer)?: peer == viewingColleague
        case .email(_, let thread, _)?: thread == viewingEmailThread
        case .support?: viewingSupport
        case nil: false
        }
    }

    /// Hands a notification's identifiers to the sync layer. The message id,
    /// when the payload has one, lets an open thread that already has that
    /// message (realtime was faster) skip the read altogether.
    private func noteArrival(_ arrival: PushArrival) {
        switch arrival.target {
        case .conversation(let workspaceID, let conversationID)?:
            SyncCoordinator.shared.pushArrived(
                workspaceID: workspaceID,
                conversationID: conversationID,
                messageID: arrival.messageID
            )
        case .colleague(let workspaceID, let peerID)?:
            SyncCoordinator.shared.teamPushArrived(workspaceID: workspaceID, peerID: peerID)
        case .support(_, let threadID)?:
            SyncCoordinator.shared.supportPushArrived(threadID: threadID)
        case .email(let workspaceID, _, _)?:
            SyncCoordinator.shared.emailPushArrived(workspaceID: workspaceID, provider: arrival.provider)
        case nil:
            break
        }
    }

    /// A tap, or one of the buttons on the banner.
    func handle(_ response: PushResponse) async {
        guard let target = response.arrival.target else { return }
        // Locked (docs/operations/MOBILE_APP_PLAN.md): a tap and the banner's
        // buttons do nothing.
        guard await tapMayAct(on: target) else { return }
        noteArrival(response.arrival)

        // The two buttons act on the server as whoever holds the token. With
        // nobody signed in there is nobody to act as — and a pending open
        // left behind would surface in whichever account signs in next — so
        // they do nothing at all. The token rather than `isSignedIn`: a
        // button pressed on a cold launch arrives before the session has been
        // restored, and that operator is signed in all the same.
        if response.actionIdentifier == "MARK_READ" || response.actionIdentifier == "REPLY" {
            guard await api.hasToken else { return }
        }

        switch response.actionIdentifier {
        case "MARK_READ":
            // Nothing opens. If it fails, fall through to opening the thread
            // — it is marked read by being read, which is the right failure.
            do {
                switch target {
                case .conversation(_, let conversationID):
                    try await api.markSeen(conversationID: conversationID)
                case .colleague(let workspaceID, let peerID):
                    try await api.markTeamThreadRead(workspaceID: workspaceID, peerID: peerID)
                case .support:
                    try await api.markSupportRead()
                case .email:
                    pendingOpen = target
                }
            } catch {
                pendingOpen = target
            }

        case "REPLY":
            guard let typed = response.typedText?
                .trimmingCharacters(in: .whitespacesAndNewlines), !typed.isEmpty
            else {
                pendingOpen = target
                return
            }
            // A resumed app can replay the same action, and the server dedupes
            // on this — so it has to be the same key on the replay: derived
            // from the notification and the words, not made up fresh each time.
            let clientID = Self.replyKey(notification: response.notificationID, body: typed)
            do {
                switch target {
                case .conversation(let workspaceID, let conversationID):
                    try await api.send(
                        body: typed,
                        conversationID: conversationID,
                        workspaceID: workspaceID,
                        clientMessageID: clientID,
                        attachmentID: nil
                    )
                case .colleague(let workspaceID, let peerID):
                    // To the colleague who wrote, in team chat — never to a
                    // customer.
                    try await api.sendTeamMessage(
                        workspaceID: workspaceID, recipientID: peerID, body: typed,
                        clientMessageID: clientID,
                        attachmentID: nil
                    )
                case .email, .support:
                    // No reply from a banner for mail: it needs the thread.
                    // Nor for support, whose conversation may have ended
                    // since: the chat says so, a banner could not.
                    pendingOpen = target
                }
            } catch {
                // Open the thread, with what they typed back in its composer:
                // it exists nowhere else.
                if !unsentReplies.contains(where: { $0.clientID == clientID }) {
                    unsentReplies.append(UnsentReply(
                        target: target, body: typed, clientID: clientID, error: error as? APIError ?? .transport
                    ))
                }
                pendingOpen = target
            }

        default:
            // Includes `UNNotificationDefaultActionIdentifier` — a plain tap
            // — and any action id this build does not know, which is what an
            // operator renaming one in Super Admin produces. Opening the
            // thread is the right answer to all of them.
            pendingOpen = target
        }
    }

    /// Whether a tap on a notification — or one of its buttons — may act
    /// (docs/operations/MOBILE_APP_PLAN.md).
    ///
    /// Never while the app on screen is locked. For a workspace this phone
    /// last read with the mobile app off — a tap that launches the app before
    /// its plan is in, or one for another workspace — the plan is asked again
    /// first, since it may have been switched back on meanwhile: only an
    /// explicit `false` stops the tap, and a read that fails lets it through,
    /// as loading and a failed read never lock. Support is the platform's one
    /// chat, from every workspace, whichever one the server filed it under.
    func tapMayAct(on target: PushTarget) async -> Bool {
        guard !appLocked else { return false }
        guard !target.isSupport, MobileAppLock.isLocked(workspaceID: target.workspaceID) else { return true }
        let stillLocked = await MobileAppLock.recheck(workspaceID: target.workspaceID, api: api)
        // The plan on screen may have locked the app while that was asked.
        return stillLocked != true && !appLocked
    }

    /// The idempotency key of a reply typed on a banner: the same reply to
    /// the same notification is the same message, however often iOS hands
    /// the action over. 8–64 characters, as the server requires.
    nonisolated static func replyKey(notification: String, body: String) -> String {
        let digest = SHA256.hash(data: Data((notification + "\u{1F}" + body).utf8))
        return "push-" + digest.prefix(16).map { String(format: "%02x", $0) }.joined()
    }

    /// Handed to whichever screen can act on it, once.
    func takePendingOpen() -> PushTarget? {
        defer { pendingOpen = nil }
        return pendingOpen
    }

    /// Takes the banners about something off the lock screen and out of
    /// Notification Centre once it has been read here — the conversation,
    /// the colleague's thread, the email — so what is left there is what is
    /// still waiting.
    nonisolated static func clearDelivered(_ target: PushTarget) {
        clearDelivered { $0 == target }
    }

    /// Every support reply on the lock screen, once the support chat is
    /// open: it is one chat, whichever conversation a reply was in.
    nonisolated static func clearDeliveredSupport() {
        clearDelivered { $0?.isSupport == true }
    }

    private nonisolated static func clearDelivered(where matches: @escaping @Sendable (PushTarget?) -> Bool) {
        // The center is asked for again inside rather than captured: it is
        // not Sendable, and the completion handler is.
        UNUserNotificationCenter.current().getDeliveredNotifications { delivered in
            let stale = delivered
                .filter { matches(PushTarget(userInfo: $0.request.content.userInfo)) }
                .map(\.request.identifier)
            if !stale.isEmpty { UNUserNotificationCenter.current().removeDeliveredNotifications(withIdentifiers: stale) }
        }
    }

    // MARK: - Categories

    /// Registers the action buttons a banner can carry.
    ///
    /// The buttons come from the OS, not from the payload: iOS only shows
    /// them when a category with that id has been registered by THIS app. The
    /// ids are the shipped set in `server/services/push/platformSettings.ts`;
    /// an id that exists on only one side produces a banner with no buttons,
    /// never a failure.
    ///
    /// Re-registered whenever the language changes, because the titles are in
    /// the operator's chosen language rather than the device's — this app
    /// deliberately never reads the device language.
    func registerCategories(language: Language) {
        let reply = UNTextInputNotificationAction(
            identifier: "REPLY",
            title: Str.pushReply(language),
            // Foreground so the app is running when the send goes out. A
            // background send would need a notification service extension,
            // and a button that silently fails is worse than one that opens
            // the thread.
            options: [.foreground],
            textInputButtonTitle: Str.send(language),
            textInputPlaceholder: Str.pushReplyPlaceholder(language)
        )
        let markRead = UNNotificationAction(
            identifier: "MARK_READ",
            title: Str.pushMarkRead(language),
            options: []
        )
        let open = UNNotificationAction(
            identifier: "OPEN",
            title: Str.pushOpen(language),
            options: [.foreground]
        )

        UNUserNotificationCenter.current().setNotificationCategories([
            // A customer's message, a conversation handed to the operator, one
            // the AI let go of: all answered to the customer.
            UNNotificationCategory(
                identifier: "WEBYAR_MESSAGE",
                actions: [reply, markRead],
                intentIdentifiers: [],
                options: []
            ),
            UNNotificationCategory(
                identifier: "WEBYAR_MENTION",
                actions: [open],
                intentIdentifiers: [],
                options: []
            ),
            // A colleague's message: the same two buttons, answered to the
            // colleague in team chat.
            UNNotificationCategory(
                identifier: "WEBYAR_TEAM",
                actions: [reply, markRead],
                intentIdentifiers: [],
                options: []
            ),
            UNNotificationCategory(
                identifier: "WEBYAR_EMAIL",
                actions: [open],
                intentIdentifiers: [],
                options: []
            ),
        ])
    }

    // MARK: - Badge

    /// The unread count Apple draws on the icon.
    ///
    /// Two sources, one rule. While the app is closed it is the payload's,
    /// counted by the server the way the inbox counts (Open, not the AI's,
    /// not spam, plus unread colleagues). While it is open it is the inbox's
    /// own count — the same number as the Inbox tab — so the icon never
    /// disagrees with the screen the operator just left.
    func applyBadge(_ value: Int) {
        UNUserNotificationCenter.current().setBadgeCount(max(0, value))
    }
}
