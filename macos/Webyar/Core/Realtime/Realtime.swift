import Foundation

/// Something that happened in the workspace: a new message, or a change to a conversation.
struct InboxEvent: Sendable, Equatable {
    var type: String
    var conversationId: String?
    var messageId: String?
    var senderType: String?
    var kind: String?
    /// The message row itself, when the server sent it whole (the `message` envelope does):
    /// shown at once, before the thread is read again.
    var message: Message? = nil

    /// Not from the server: realtime came back after a gap, or the saved copy was cleared.
    /// Everything reads again, threads whole, since events may have been missed.
    static let reconciled = "app.reconcile"
    var isReconcile: Bool { type == Self.reconciled }

    var isMessage: Bool { type == "message" }
    var isVisitorMessage: Bool { isMessage && senderType == SenderType.contact }
}

/// Team chat on the operator's own channel (server/services/realtime/publish.ts, publishTeamEvent):
/// ids only — the text is read over REST. A send reaches the recipient and the sender's other
/// devices; a read reaches the reader's other devices.
struct TeamEvent: Sendable, Equatable {
    static let message = "team_message"
    static let read = "team_read"

    var kind: String
    var messageId: String?
    var senderId: String?
    var recipientId: String?
    /// For a read: whose messages were read.
    var peerId: String?

    /// The `{ type: "event", payload: { kind, … } }` envelope, if it is a team event.
    static func parse(_ data: JSONValue) -> TeamEvent? {
        let p = data["payload"]
        guard let kind = p?["kind"]?.string, kind == message || kind == read else { return nil }
        return TeamEvent(kind: kind, messageId: p?["message_id"]?.string, senderId: p?["sender_id"]?.string,
                         recipientId: p?["recipient_id"]?.string, peerId: p?["peer_id"]?.string)
    }

    /// The colleague this event is about, seen from `me`.
    func peer(me: String?) -> String? {
        if kind == Self.read { return peerId }
        if let me, senderId == me { return recipientId }
        return senderId
    }
}

enum CentrifugoFrame: Equatable {
    /// An empty object: the server's ping. Unanswered, the server drops the connection.
    case ping
    case reply(id: Int, error: String?)
    case publication(channel: String?, data: JSONValue)
    case disconnect
    case other
}

/// Centrifugo's JSON protocol, the subset the web console uses
/// (src/realtime/providers/centrifugo.ts): numbered commands, replies with the
/// same id, pushes carrying `{ type, payload }` envelopes, and several frames
/// per WebSocket message separated by newlines.
enum CentrifugoProtocol {
    static func connect(id: Int, token: String, name: String) -> String {
        json(["id": id, "connect": ["token": token, "name": name]])
    }

    static func subscribe(id: Int, channel: String, token: String) -> String {
        json(["id": id, "subscribe": ["channel": channel, "token": token]])
    }

    static let pong = "{}"

    private static func json(_ obj: [String: Any]) -> String {
        let data = (try? JSONSerialization.data(withJSONObject: obj, options: [.sortedKeys])) ?? Data()
        return String(data: data, encoding: .utf8) ?? "{}"
    }

    static func parse(_ message: String) -> [CentrifugoFrame] {
        message.split(separator: "\n").compactMap { raw in
            let line = raw.trimmingCharacters(in: .whitespaces)
            guard !line.isEmpty, let obj = try? JSONSerialization.jsonObject(with: Data(line.utf8)) else { return nil }
            return parseOne(obj)
        }
    }

    private static func parseOne(_ obj: Any) -> CentrifugoFrame {
        guard let root = obj as? [String: Any] else { return .other }
        if root.isEmpty { return .ping }
        if let id = (root["id"] as? NSNumber)?.intValue {
            var error: String?
            if let err = root["error"] as? [String: Any] {
                error = (err["message"] as? String) ?? "\(err)"
            }
            return .reply(id: id, error: error)
        }
        if let push = root["push"] as? [String: Any] {
            if push["disconnect"] != nil { return .disconnect }
            let channel = push["channel"] as? String
            if let pub = push["pub"] as? [String: Any], let data = pub["data"],
               let bytes = try? JSONSerialization.data(withJSONObject: data),
               let value = try? JSONDecoder().decode(JSONValue.self, from: bytes) {
                return .publication(channel: channel, data: value)
            }
        }
        return .other
    }

    /// The `{ type, payload }` envelope the server publishes (server/services/realtime/publish.ts).
    static func event(_ data: JSONValue) -> InboxEvent? {
        guard let type = data["type"]?.string else { return nil }
        let p = data["payload"]
        return InboxEvent(type: type, conversationId: p?["conversation_id"]?.string, messageId: p?["id"]?.string,
                          senderType: p?["sender_type"]?.string, kind: p?["kind"]?.string,
                          message: type == "message" ? p.flatMap(Self.message) : nil)
    }

    /// A message row from an event payload, if it has what a thread needs to show it.
    static func message(_ payload: JSONValue) -> Message? {
        guard payload["id"]?.string != nil, payload["conversation_id"]?.string != nil, payload["created_at"] != nil,
              let data = try? JSONEncoder().encode(payload) else { return nil }
        return try? JSON.decoder().decode(Message.self, from: data)
    }
}

/// The WebSocket under the connection, as much of it as is used here: tests stand in for it.
protocol RealtimeSocket: AnyObject {
    func resume()
    func send(_ message: URLSessionWebSocketTask.Message) async throws
    func receive() async throws -> URLSessionWebSocketTask.Message
    func cancel(with closeCode: URLSessionWebSocketTask.CloseCode, reason: Data?)
}

extension URLSessionWebSocketTask: RealtimeSocket {}

/// Listens on `ws:<workspace>:inbox`, the channel the web console uses: every
/// message and operator event in the workspace arrives there. While it is
/// connected the app's pollers relax to a slow safety net. When the server
/// runs without realtime this simply never connects and the pollers carry on.
///
/// It also joins `ws:<workspace>:operators` (what makes this operator
/// "connected" for teammates), this operator's own channel for team chat and, on
/// request, `ws:<workspace>:visitors`. A member whose role has no Inbox gets those
/// without the inbox channel: `isConnected` then stays false.
@MainActor
final class InboxRealtime {
    private static let backoff: [Double] = [1, 2, 4, 8, 15, 30]
    /// Renegotiate this long before the tokens expire, as the web console does.
    private static let refreshLead: TimeInterval = 120
    /// The platform's shortest token lifetime (300 s) less the lead: when the clock cannot be trusted.
    private static let skewedClockRefresh: TimeInterval = 180
    /// How long to wait before asking again when the server says "poll".
    private static let policyRetry: TimeInterval = 300

    private let api: WebyarAPI
    private let workspaceId: String
    private let allowed: () -> Bool
    private var seen = Set<String>()
    private var loop: Task<Void, Never>?
    private let openSocket: (URL) -> RealtimeSocket
    private var socket: RealtimeSocket?
    /// The inbox channel is joined, or was refused: the visitors channel can be joined too.
    private var joinsVisitors = false
    /// The refresh timer closed the socket to renew the tokens; any other close is a failure.
    private var refreshing = false
    /// The inbox channel was refused (403, a role without an Inbox): not asked for again before then.
    private var inboxRefusedUntil = Date.distantPast
    private var nextCommand = 10
    private var visitorsCommand: Int?

    /// The inbox channel is joined.
    private(set) var isConnected = false

    var onEvent: ((InboxEvent) -> Void)?
    var onConnectionChanged: ((Bool) -> Void)?
    /// The operator is now a member of the workspace's operators channel.
    var onPresenceJoined: (() -> Void)?
    /// A nudge on the visitors channel (someone arrived, left or moved on).
    var onVisitorEvent: ((JSONValue) -> Void)?
    /// Team chat on this operator's own channel.
    var onTeamEvent: ((TeamEvent) -> Void)?
    /// The operator's own channel was joined (true) or lost (false): team chat can relax its polling.
    var onTeamChannelChanged: ((Bool) -> Void)?
    private(set) var teamChannelJoined = false

    /// Set when the visitors page wants the visitors channel; joined on every (re)connect.
    var wantsVisitors = false {
        didSet { if wantsVisitors && !oldValue && joinsVisitors { Task { await subscribeVisitors() } } }
    }

    init(api: WebyarAPI, workspaceId: String, allowed: @escaping () -> Bool,
         openSocket: @escaping (URL) -> RealtimeSocket = { URLSession.shared.webSocketTask(with: $0) }) {
        self.api = api
        self.workspaceId = workspaceId
        self.allowed = allowed
        self.openSocket = openSocket
    }

    func start() {
        guard loop == nil else { return }
        loop = Task { [weak self] in await self?.run() }
    }

    func stop() {
        loop?.cancel()
        loop = nil
        socket?.cancel(with: .normalClosure, reason: nil)
        socket = nil
        setConnected(false)
    }

    private func setTeamChannel(_ value: Bool) {
        guard teamChannelJoined != value else { return }
        teamChannelJoined = value
        onTeamChannelChanged?(value)
    }

    private func setConnected(_ value: Bool) {
        if !value {
            joinsVisitors = false
            setTeamChannel(false)
        }
        guard isConnected != value else { return }
        isConnected = value
        onConnectionChanged?(value)
    }

    private func run() async {
        var attempt = 0
        var intent = "initial"
        while !Task.isCancelled {
            var wait: TimeInterval
            do {
                let outcome = try await connectOnce(intent: intent)
                if outcome.subscribed { attempt = 0 }
                wait = outcome.retry ?? Self.backoff[min(attempt, Self.backoff.count - 1)]
                if outcome.retry == nil { attempt += 1 }
                intent = outcome.refresh ? "refresh" : "reconnect"
            } catch is CancellationError {
                break
            } catch {
                Log.write("[realtime] failed: \(error)")
                wait = Self.backoff[min(attempt, Self.backoff.count - 1)]
                attempt += 1
                intent = "reconnect"
            }
            socket = nil
            setConnected(false)
            if Task.isCancelled { break }
            let jitter = 0.8 + Double.random(in: 0...0.4)
            try? await Task.sleep(nanoseconds: UInt64(max(0, wait * jitter) * 1_000_000_000))
        }
        setConnected(false)
    }

    private struct Outcome { var subscribed: Bool; var refresh: Bool; var retry: TimeInterval? }

    /// The inbox list's channel, or nil for a member whose role has no Inbox.
    private func inboxChannel() async throws -> RealtimeSubscribe? {
        guard Date() >= inboxRefusedUntil else { return nil }
        do {
            return try await api.realtimeInboxSubscribe(workspaceId: workspaceId)
        } catch let e as ApiError where e.status == 403 {
            Log.write("[realtime] no inbox channel for this member")
            inboxRefusedUntil = Date().addingTimeInterval(Self.policyRetry)
            return nil
        }
    }

    private func connectOnce(intent: String) async throws -> Outcome {
        guard allowed() else { return Outcome(subscribed: false, refresh: false, retry: Self.policyRetry) }
        let conn = try await api.realtimeConnect(workspaceId: workspaceId, intent: intent)
        guard conn.vendor == "centrifugo", let wsUrl = conn.wsUrl, let token = conn.token, let url = URL(string: wsUrl) else {
            return Outcome(subscribed: false, refresh: false, retry: Self.policyRetry)
        }
        let inbox = try await inboxChannel()
        if let inbox, inbox.vendor != "centrifugo" || inbox.channel == nil || inbox.token == nil {
            return Outcome(subscribed: false, refresh: false, retry: Self.policyRetry)
        }
        // A token that could not be asked for (the network, a server error), as against one refused.
        var missed = false
        func failed(_ error: Error) -> Bool { ![403, 404].contains(error.apiError?.status) }
        // Joining the operators channel is what makes this operator "connected"
        // for teammates, as in the web console. Optional: the inbox works without it.
        var presence: RealtimeSubscribe?
        do {
            let p = try await api.realtimePresenceSubscribe(workspaceId: workspaceId)
            if p.vendor == "centrifugo", p.channel != nil, p.token != nil { presence = p }
        } catch {
            Log.write("[realtime] presence token: \(error)")
            missed = failed(error)
        }

        // This operator's own channel, for team chat. A server that predates it answers 404: polling covers.
        var team: RealtimeSubscribe?
        do {
            let t = try await api.realtimeUserSubscribe(workspaceId: workspaceId)
            if t.vendor == "centrifugo", t.channel != nil, t.token != nil { team = t }
        } catch {
            Log.write("[realtime] team token: \(error)")
            missed = missed || failed(error)
        }
        // No channel at all: nothing to hold a socket open for. Asked again soon only if a token was missed.
        guard inbox != nil || presence != nil || team != nil else {
            return Outcome(subscribed: false, refresh: false, retry: missed ? nil : Self.policyRetry)
        }

        var expiresAt = min(conn.expiresAt ?? .max, inbox?.expiresAt ?? .max)
        if let pe = presence?.expiresAt { expiresAt = min(expiresAt, pe) }
        if let te = team?.expiresAt { expiresAt = min(expiresAt, te) }
        let refreshAt: Date? = expiresAt == .max ? nil : Date(timeIntervalSince1970: Double(expiresAt) / 1000).addingTimeInterval(-Self.refreshLead)

        let task = openSocket(url)
        socket = task
        task.resume()
        defer { task.cancel(with: .normalClosure, reason: nil) }
        try await task.send(.string(CentrifugoProtocol.connect(id: 1, token: token, name: AppBrand.realtimeName)))

        var subscribed = false
        // Renew the tokens shortly before they expire.
        refreshing = false
        let refreshTimer: Task<Void, Never>? = refreshAt.map { at in
            Task { [weak self, weak task] in
                // A fresh token already "due" by this Mac's clock means the clock is off, not the token:
                // renew on the shortest lifetime the platform allows rather than reconnect every 10 s.
                let left = at.timeIntervalSinceNow
                let wait = left > 10 ? left : Self.skewedClockRefresh
                guard wait < 86_400 else { return }
                try? await Task.sleep(nanoseconds: UInt64(wait * 1_000_000_000))
                guard !Task.isCancelled else { return }
                self?.refreshing = true
                task?.cancel(with: .goingAway, reason: nil)
            }
        }
        defer { refreshTimer?.cancel() }

        while !Task.isCancelled {
            let message: URLSessionWebSocketTask.Message
            do {
                message = try await task.receive()
            } catch {
                if refreshing {
                    Log.write("[realtime] refreshing tokens")
                    return Outcome(subscribed: subscribed, refresh: true, retry: 0)
                }
                Log.write("[realtime] closed")
                return Outcome(subscribed: subscribed, refresh: false, retry: nil)
            }
            let text: String
            switch message {
            case .string(let s): text = s
            case .data(let d): text = String(data: d, encoding: .utf8) ?? ""
            @unknown default: continue
            }
            for frame in CentrifugoProtocol.parse(text) {
                switch frame {
                case .ping:
                    try await task.send(.string(CentrifugoProtocol.pong))
                case .reply(3, let error?):
                    Log.write("[realtime] presence error \(error)")
                case .reply(3, nil):
                    Log.write("[realtime] joined \(presence?.channel ?? "")")
                    subscribed = true
                    onPresenceJoined?()
                case .reply(4, let error?):
                    Log.write("[realtime] team channel error \(error)")
                case .reply(4, nil):
                    Log.write("[realtime] joined team channel")
                    subscribed = true
                    setTeamChannel(true)
                case .reply(let id, let error?) where id == visitorsCommand:
                    Log.write("[realtime] visitors error \(error)")
                case .reply(let id, nil) where id == visitorsCommand:
                    Log.write("[realtime] visitors joined")
                case .reply(_, let error?):
                    Log.write("[realtime] error \(error)")
                    return Outcome(subscribed: subscribed, refresh: false, retry: nil)
                case .reply(1, nil):
                    if let channel = inbox?.channel, let token = inbox?.token {
                        try await task.send(.string(CentrifugoProtocol.subscribe(id: 2, channel: channel, token: token)))
                    } else {
                        try await joinOthers(task, presence: presence, team: team)
                    }
                case .reply(2, nil):
                    subscribed = true
                    setConnected(true)
                    Log.write("[realtime] subscribed \(inbox?.channel ?? "")")
                    try await joinOthers(task, presence: presence, team: team)
                case .disconnect:
                    Log.write("[realtime] server disconnect")
                    return Outcome(subscribed: subscribed, refresh: false, retry: nil)
                case .publication(let ch, let data):
                    if let ch, ch.hasSuffix(":visitors") {
                        onVisitorEvent?(data)
                        break
                    }
                    if let ch, ch.contains(":user:") {
                        if let team = TeamEvent.parse(data) { onTeamEvent?(team) }
                        break
                    }
                    guard let ev = CentrifugoProtocol.event(data) else { break }
                    // A resubscribe can replay recent publications.
                    if ev.isMessage, let id = ev.messageId {
                        if seen.contains(id) { break }
                        seen.insert(id)
                        if seen.count > 500 { seen.removeAll() }
                    }
                    onEvent?(ev)
                default:
                    break
                }
            }
        }
        throw CancellationError()
    }

    /// The channels beside the inbox's, each joined when its token was granted.
    private func joinOthers(_ task: RealtimeSocket, presence: RealtimeSubscribe?, team: RealtimeSubscribe?) async throws {
        if let channel = presence?.channel, let token = presence?.token {
            try await task.send(.string(CentrifugoProtocol.subscribe(id: 3, channel: channel, token: token)))
        }
        if let channel = team?.channel, let token = team?.token {
            try await task.send(.string(CentrifugoProtocol.subscribe(id: 4, channel: channel, token: token)))
        }
        joinsVisitors = true
        if wantsVisitors { await subscribeVisitors() }
    }

    private func subscribeVisitors() async {
        guard let task = socket, joinsVisitors else { return }
        do {
            let sub = try await api.realtimeVisitorsSubscribe(workspaceId: workspaceId)
            guard sub.vendor == "centrifugo", let ch = sub.channel, let token = sub.token else { return }
            nextCommand += 1
            visitorsCommand = nextCommand
            try await task.send(.string(CentrifugoProtocol.subscribe(id: nextCommand, channel: ch, token: token)))
        } catch {
            Log.write("[realtime] visitors token: \(error)")
        }
    }
}
