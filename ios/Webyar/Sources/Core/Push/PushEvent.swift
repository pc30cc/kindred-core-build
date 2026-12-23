import UserNotifications

/// What the app needs from a notification, read off it where iOS hands it
/// over.
///
/// `UNNotification` and `UNNotificationResponse` are not `Sendable`. So the
/// objects stay where they arrive — `AppDelegate` — and only these plain
/// values travel on to `PushController`, into the task that handles a tap.
struct PushArrival: Sendable, Equatable {
    /// Where the notification wants to take the operator, if anywhere.
    let target: PushTarget?
    /// The message it announces, when the payload names one: an open thread
    /// that already has it (realtime was faster) skips the read.
    let messageID: String?
    /// The mailbox provider of an email notification.
    let provider: String?

    init(_ content: UNNotificationContent) {
        self.init(userInfo: content.userInfo)
    }

    init(userInfo: [AnyHashable: Any]) {
        target = PushTarget(userInfo: userInfo)
        messageID = userInfo["messageId"] as? String
        provider = userInfo["provider"] as? String
    }
}

/// A tap on a notification, or one of its buttons.
struct PushResponse: Sendable, Equatable {
    let arrival: PushArrival
    /// `UNNotificationDefaultActionIdentifier` for a plain tap, otherwise the
    /// category action's identifier ("MARK_READ", "REPLY").
    let actionIdentifier: String
    /// What was typed into the Reply action, as typed; nil for any other.
    let typedText: String?
    /// The notification's own identifier: a reply's idempotency key is
    /// derived from it, so the same reply replayed is the same message.
    let notificationID: String
}

extension PushResponse {
    init(_ response: UNNotificationResponse) {
        arrival = PushArrival(response.notification.request.content)
        actionIdentifier = response.actionIdentifier
        typedText = (response as? UNTextInputNotificationResponse)?.userText
        notificationID = response.notification.request.identifier
    }
}

/// A reply typed on a banner whose send failed: its words, kept until the
/// thread it was for takes them into its composer.
struct UnsentReply: Equatable, Sendable {
    /// The thread it was typed for, and the only one it is ever handed to.
    let target: PushTarget
    let body: String
    /// The key it went out with. The first try may have reached the server
    /// although its answer never came back, so sending the same words again
    /// uses it again (visitor chat only: team messages carry no key).
    let clientID: String
    let error: APIError
}
