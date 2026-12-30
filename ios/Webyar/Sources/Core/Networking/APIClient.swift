import Foundation

/// Every way a request can fail, in the terms the UI needs to react.
///
/// The distinction that matters most is `unauthorized` versus `transport`: the
/// first means the session is genuinely gone and the operator must sign in
/// again; the second means we simply could not ask. Treating a dropped
/// connection as a logout would throw away a perfectly good session every time
/// someone walks into a lift.
enum APIError: Error, Equatable, Sendable {
    /// The server rejected our credentials, or the session was revoked.
    case unauthorized
    /// We never got an answer — offline, DNS, timeout, TLS.
    case transport
    /// The server answered with a failure and, where it gave one, a message.
    case server(status: Int, message: String?)
    /// The answer did not match what this version of the app understands.
    case decoding

    var isAuthFailure: Bool { self == .unauthorized }

    /// The server understood the request perfectly and has nothing to answer
    /// it with, because this deployment does not carry the feature.
    ///
    /// 501 rather than 500, and worth telling apart, because the two need
    /// opposite things from whoever sees them: a failure invites "try again",
    /// and a retry here can never succeed. The one case in practice is a
    /// database built from the self-host migration chain before
    /// `198_canned_responses_selfhost.sql` added the saved-replies table.
    var isFeatureMissing: Bool {
        if case .server(let status, _) = self { return status == 501 }
        return false
    }
}

/// Talks to the same REST API the web client uses.
///
/// This app's sessions use `Authorization: Bearer <opaque token>` — the server
/// runs the identical security flow it runs for the web's cookie session and
/// simply returns the token in the login response body instead
/// (`server/lib/sessionTransport.ts`).
actor APIClient {

    static let shared = APIClient()

    private var baseURL: URL
    private let session: URLSession
    private let decoder: JSONDecoder
    private let encoder: JSONEncoder

    /// Set on login, cleared on a *confirmed* logout. Held in memory so the
    /// Keychain is not read on every single request (`currentToken()`).
    private var token: String?

    init(baseURL: URL = PlatformOrigin.current) {
        self.baseURL = baseURL

        let config = URLSessionConfiguration.default
        // A hung request is worse than a failed one: the operator is left
        // staring at a spinner. Fail fast enough to show a retry affordance.
        // That is the idle timeout — no bytes for 20 s. The resource timeout
        // caps a whole transfer and no request can lift it, so it has to fit
        // the largest one: a 25 MB attachment on a slow uplink.
        config.timeoutIntervalForRequest = 20
        config.timeoutIntervalForResource = 900
        config.waitsForConnectivity = false
        // The session token is the auth; cookies would only add a second,
        // confusing transport.
        config.httpCookieAcceptPolicy = .never
        config.httpShouldSetCookies = false
        // No HTTP cache for the API. An authenticated JSON answer kept by
        // `URLCache` would be an application cache nobody decided on — keyed
        // by URL, shared across accounts, and able to answer a revalidation
        // with a stale 200 instead of the 304 the app asked for. What the app
        // keeps, it keeps on purpose: messages and lists in `LocalStore`
        // (checked with a cursor or an ETag), files in `AttachmentDiskCache`.
        config.urlCache = nil
        config.requestCachePolicy = .reloadIgnoringLocalCacheData
        self.session = URLSession(configuration: config)

        let dec = JSONDecoder()
        dec.dateDecodingStrategy = .custom { decoder in
            let raw = try decoder.singleValueContainer().decode(String.self)
            guard let date = DateParsing.parse(raw) else {
                throw DecodingError.dataCorrupted(
                    .init(codingPath: decoder.codingPath, debugDescription: "Unrecognised date: \(raw)")
                )
            }
            return date
        }
        self.decoder = dec

        let enc = JSONEncoder()
        enc.dateEncodingStrategy = .iso8601
        self.encoder = enc

        self.token = TokenStore.read()
    }

    // MARK: - Where the platform lives

    /// Asks the platform where it lives and moves there if the answer differs.
    ///
    /// Run once at launch, before anything else talks to the server, so the
    /// whole session uses an origin that has just proved it answers.
    ///
    /// The retry is the important part. If the origin we remembered has gone
    /// dark — a domain typed wrong in Super Admin, a certificate that lapsed —
    /// we forget it and ask the value compiled into the build instead. Without
    /// that, one bad edit would brick every installed copy until the App Store
    /// shipped a new one.
    func refreshOrigin() async {
        if let origins = await askOrigins(at: baseURL) {
            adopt(origins)
            return
        }
        guard PlatformOrigin.isStored, baseURL != AppBrand.apiOrigin else { return }
        // Forgotten only once the compiled origin answers. Offline, or on a
        // link too slow for either, neither does — and then the remembered
        // origin is not the one at fault.
        guard let origins = await askOrigins(at: AppBrand.apiOrigin) else { return }
        let failed = baseURL
        PlatformOrigin.forget()
        baseURL = AppBrand.apiOrigin
        // The platform may still name the origin that just failed (the typo is still
        // in Super Admin): stay on the one that answers rather than move straight back.
        adopt(origins, unless: failed)
    }

    /// What the platform answered, taken on. `PlatformOrigins` has already
    /// dropped any link that is not https or that this brand may not use
    /// (RESPOK: an API outside respok.app, `AppBrand.ownsOrigin`, or a WebYar
    /// site, `AppBrand.accepts`).
    private func adopt(_ origins: PlatformOrigins, unless failed: URL? = nil) {
        PlatformOrigin.rememberSupport(origins.support)
        PlatformOrigin.rememberWebsite(origins.website)
        PlatformOrigin.rememberSite(origins.site)
        guard let api = origins.api, api != baseURL, api != failed else { return }
        PlatformOrigin.remember(api)
        baseURL = api
    }

    /// `GET /api/mobile-app/public-config?platform=ios`: asked at launch,
    /// before there is a session — its own short request, like the origins,
    /// so a slow answer never holds the app on its launch screen for long.
    func mobilePublicConfig() async -> MobilePublicConfig? {
        guard let url = URL(string: "/api/mobile-app/public-config?platform=ios", relativeTo: baseURL) else { return nil }
        var request = URLRequest(url: url)
        request.setValue("application/json", forHTTPHeaderField: "Accept")
        request.timeoutInterval = 4
        guard let (data, response) = try? await session.data(for: request),
              let http = response as? HTTPURLResponse,
              (200..<300).contains(http.statusCode)
        else { return nil }
        return try? JSONDecoder().decode(MobilePublicConfig.self, from: data)
    }

    /// Deliberately its own request rather than going through `perform`: it
    /// runs before there is a session, it must not be treated as a failure
    /// worth showing, and it has to be able to ask a host we are about to stop
    /// trusting.
    private func askOrigins(at origin: URL) async -> PlatformOrigins? {
        guard let url = URL(string: "/api/platform/origins", relativeTo: origin) else { return nil }
        var request = URLRequest(url: url)
        request.setValue("application/json", forHTTPHeaderField: "Accept")
        request.timeoutInterval = 8
        guard let (data, response) = try? await session.data(for: request),
              let http = response as? HTTPURLResponse,
              (200..<300).contains(http.statusCode)
        else { return nil }
        return try? decoder.decode(PlatformOrigins.self, from: data)
    }

    // MARK: - Session lifecycle

    var hasToken: Bool { currentToken() != nil }

    /// The session's token: the one held, or — while none is — the
    /// Keychain's, read again.
    ///
    /// Again, because the Keychain may have been locked when this client was
    /// made. A VoIP push can launch the app after the phone restarts, before
    /// its first unlock, when nothing kept "after first unlock" can be read
    /// (`TokenStore.Presence.unreadable`); this client is made on that
    /// launch, by the call that push rings, and lives on. Holding on to that
    /// first nil would greet the operator with the sign-in screen once they
    /// unlock and open the app, and refuse their colleague's next call, with
    /// their session still in the Keychain. A confirmed sign-out deletes the
    /// Keychain's copy too (`setToken(nil)`), so nothing is read back then.
    private func currentToken() -> String? {
        if token == nil { token = TokenStore.read() }
        return token
    }

    func setToken(_ value: String?) {
        token = value
        if let value { TokenStore.save(value) } else { TokenStore.delete() }
    }

    // MARK: - Request plumbing

    /// A query string for these items. URLComponents leaves "+" as it is,
    /// and a server reads "+" in a query as a space: a thread's `before`
    /// (`…+00:00`) would arrive broken. Every "+" here is a value's own.
    static func percentEncodedQuery(_ items: [URLQueryItem]) -> String? {
        var components = URLComponents()
        components.queryItems = items
        return components.percentEncodedQuery?.replacingOccurrences(of: "+", with: "%2B")
    }

    private func makeRequest(
        _ method: String,
        _ path: String,
        query: [URLQueryItem] = [],
        body: (any Encodable & Sendable)? = nil
    ) throws -> URLRequest {
        guard var components = URLComponents(url: baseURL.appendingPathComponent(path), resolvingAgainstBaseURL: false) else {
            throw APIError.transport
        }
        if !query.isEmpty { components.percentEncodedQuery = Self.percentEncodedQuery(query) }
        guard let url = components.url else { throw APIError.transport }

        var request = URLRequest(url: url)
        request.httpMethod = method
        request.setValue("application/json", forHTTPHeaderField: "Accept")
        if let token = currentToken() {
            request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        }
        if let body {
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
            request.httpBody = try encoder.encode(body)
        }
        return request
    }

    private func perform<T: Decodable>(_ request: URLRequest, as type: T.Type) async throws -> T {
        let data: Data
        let response: URLResponse
        do {
            (data, response) = try await session.data(for: request)
        } catch {
            throw APIError.transport
        }

        guard let http = response as? HTTPURLResponse else { throw APIError.transport }

        guard (200..<300).contains(http.statusCode) else {
            // Only 401 means "this session is void". A 403 means the session
            // is fine and this particular thing is not allowed — treating the
            // two the same signed an operator out of the whole app because
            // one endpoint refused them.
            if http.statusCode == 401 { throw APIError.unauthorized }
            let message = try? decoder.decode(ErrorResponse.self, from: data).error
            throw APIError.server(status: http.statusCode, message: message)
        }

        do {
            return try decoder.decode(T.self, from: data)
        } catch {
            throw APIError.decoding
        }
    }

    /// For endpoints whose body we do not need — only that they succeeded.
    ///
    /// `onProgress` hears how much of the request body has been sent.
    private func performIgnoringBody(
        _ request: URLRequest,
        onProgress: (@Sendable (Double) -> Void)? = nil
    ) async throws {
        let response: URLResponse
        do {
            let delegate = onProgress.map(UploadProgress.init)
            (_, response) = try await session.data(for: request, delegate: delegate)
        } catch {
            throw APIError.transport
        }
        guard let http = response as? HTTPURLResponse else { throw APIError.transport }
        guard (200..<300).contains(http.statusCode) else {
            if http.statusCode == 401 { throw APIError.unauthorized }
            throw APIError.server(status: http.statusCode, message: nil)
        }
    }

    /// Fetches a response body as bytes rather than JSON.
    ///
    /// Media does not come back as JSON and cannot be fetched by `AsyncImage`
    /// or `AVPlayer` either, because the stream endpoint authorizes on the
    /// operator's bearer token and neither of those can carry a header.
    private func performData(_ request: URLRequest) async throws -> Data {
        let data: Data
        let response: URLResponse
        do {
            (data, response) = try await session.data(for: request)
        } catch {
            throw APIError.transport
        }
        guard let http = response as? HTTPURLResponse else { throw APIError.transport }
        guard (200..<300).contains(http.statusCode) else {
            if http.statusCode == 401 { throw APIError.unauthorized }
            let message = try? decoder.decode(ErrorResponse.self, from: data).error
            throw APIError.server(status: http.statusCode, message: message)
        }
        return data
    }

    // MARK: - Auth

    private struct LoginBody: Encodable, Sendable {
        let email: String
        let password: String
        /// Asks the server for a Bearer-transport session instead of a cookie.
        let client = "mobile"
    }

    func logIn(email: String, password: String) async throws -> User {
        let request = try makeRequest("POST", "/api/auth/login", body: LoginBody(email: email, password: password))
        let result = try await perform(request, as: LoginResponse.self)

        guard let sessionToken = result.sessionToken, let user = result.user else {
            throw APIError.decoding
        }
        setToken(sessionToken)
        return user
    }

    /// Confirms the stored token still names a live session.
    func currentUser() async throws -> User {
        guard currentToken() != nil else { throw APIError.unauthorized }
        let request = try makeRequest("GET", "/api/auth/session")
        let result = try await perform(request, as: SessionResponse.self)
        guard let user = result.user else { throw APIError.unauthorized }
        return user
    }

    /// Only a confirmed server-side revocation clears the token. A network
    /// failure here proves nothing, so the caller stays signed in and can
    /// retry — clearing locally would show a signed-out UI while a usable
    /// session still existed on the server.
    func logOut() async throws {
        let request = try makeRequest("POST", "/api/auth/logout")
        try await performIgnoringBody(request)
        setToken(nil)
    }

    /// Drops the local session without asking the server. Reserved for the one
    /// case where the server has already told us the session is void (401).
    func discardSession() {
        setToken(nil)
    }

    private struct ResetBody: Encodable, Sendable {
        let email: String
        let locale: String
    }

    /// Asks the server to email a reset link.
    ///
    /// The response is deliberately not inspected for whether the address
    /// exists: the endpoint answers the same either way so that it cannot be
    /// used to discover which addresses have accounts, and the UI must not
    /// undo that by reporting a difference.
    ///
    /// The locale is the operator's chosen interface language, and it is sent
    /// because this is the one message the product writes to somebody who is
    /// not signed in: there is no stored preference to look up on the server
    /// side, so an app that did not say arrived as English no matter what the
    /// screen it was requested from was written in.
    func requestPasswordReset(email: String, locale: String) async throws {
        let request = try makeRequest(
            "POST",
            "/api/auth-email/send-reset",
            body: ResetBody(email: email, locale: locale)
        )
        try await performIgnoringBody(request)
    }

    // MARK: - Workspaces

    func workspaces() async throws -> [Workspace] {
        let request = try makeRequest("GET", "/api/workspaces")
        return try await perform(request, as: WorkspacesResponse.self).workspaces
    }

    // MARK: - Conversations

    private func listQuery(workspaceID: String, filter: InboxFilter) -> [URLQueryItem] {
        var query = [
            URLQueryItem(name: "workspace_id", value: workspaceID),
            URLQueryItem(name: "queue", value: filter.queue),
        ]
        if let status = filter.status {
            query.append(URLQueryItem(name: "status", value: status))
        }
        if filter.needsHumanOnly {
            // Snake case: the route's schema reads `needs_human`, and an
            // unknown key is silently dropped — which is how this queue used
            // to show the whole open inbox.
            query.append(URLQueryItem(name: "needs_human", value: "true"))
        }
        return query
    }

    func conversations(workspaceID: String, filter: InboxFilter) async throws -> [Conversation] {
        let request = try makeRequest("GET", "/api/conversations", query: listQuery(workspaceID: workspaceID, filter: filter))
        return try await perform(request, as: ConversationsResponse.self).conversations
    }

    /// The list, revalidated against the copy already held.
    ///
    /// `etag` goes out as `If-None-Match`; a 304 comes back as
    /// `conversations == nil` — "what you have is current" — with no body at
    /// all, which on a busy queue is the difference between a few hundred
    /// bytes and a few hundred kilobytes for every refresh that finds nothing
    /// new.
    func conversations(workspaceID: String, filter: InboxFilter, etag: String?) async throws -> ListPage {
        var request = try makeRequest("GET", "/api/conversations", query: listQuery(workspaceID: workspaceID, filter: filter))
        if let etag, !etag.isEmpty { request.setValue(etag, forHTTPHeaderField: "If-None-Match") }
        let (data, http) = try await exchange(request, accepting304: true)
        let tag = http.value(forHTTPHeaderField: "ETag")
        if http.statusCode == 304 { return ListPage(conversations: nil, etag: tag ?? etag) }
        do {
            return ListPage(conversations: try decoder.decode(ConversationsResponse.self, from: data).conversations, etag: tag)
        } catch {
            throw APIError.decoding
        }
    }

    /// One conversation of `workspaceID`, wherever it is filed; nil when the
    /// server does not have it there (gone, or in another workspace).
    func conversation(id: String, workspaceID: String) async throws -> Conversation? {
        let request = try makeRequest(
            "GET", "/api/conversations/\(Self.escape(id))",
            query: [URLQueryItem(name: "workspace_id", value: workspaceID)]
        )
        do {
            return try await perform(request, as: ConversationResponse.self).conversation
        } catch APIError.server(status: 404, message: _) {
            return nil
        }
    }

    func messages(conversationID: String) async throws -> [Message] {
        try await messagePage(conversationID: conversationID, since: nil).messages
    }

    /// A thread, or only what changed in it since `since`.
    ///
    /// The server answers a cursor with the rows created *or changed* after
    /// it (so a delivery receipt or a file landing on an old message comes
    /// back too), and says which it did. A server that predates this — or
    /// whose database is not migrated yet — ignores the cursor and sends the
    /// whole thread, which is read as exactly that.
    ///
    /// Paging (docs/operations/THREAD_PAGING_APPS.md): `limit` makes a page
    /// of the newest messages, `before` asks for the page before that cursor,
    /// sent exactly as the server gave it; the answer's `older` says where
    /// the page before this one starts. A delta carries neither.
    func messagePage(conversationID: String, request: ThreadSync.Request) async throws -> ThreadPage {
        var query: [URLQueryItem] = []
        if let since = request.since {
            query.append(URLQueryItem(name: "since", value: since))
        } else {
            if let limit = request.limit { query.append(URLQueryItem(name: "limit", value: String(limit))) }
            if let before = request.before {
                query.append(URLQueryItem(name: "before", value: before.before))
                query.append(URLQueryItem(name: "before_id", value: before.beforeID))
            }
        }
        let http = try makeRequest("GET", "/api/conversations/\(Self.escape(conversationID))/messages", query: query)
        let response = try await perform(http, as: MessagesResponse.self)
        let delta = request.since != nil && response.sync?.mode == "delta"
        return ThreadPage(messages: response.messages, delta: delta, cursor: response.sync?.cursor,
                          older: delta ? nil : response.older)
    }

    private static func escape(_ id: String) -> String {
        id.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed.subtracting(CharacterSet(charactersIn: "/"))) ?? id
    }

    /// The raw exchange, for the few callers that need the status and headers
    /// themselves. 401 is still the session ending, everywhere.
    private func exchange(_ request: URLRequest, accepting304: Bool = false) async throws -> (Data, HTTPURLResponse) {
        let data: Data
        let response: URLResponse
        do {
            (data, response) = try await session.data(for: request)
        } catch {
            throw APIError.transport
        }
        guard let http = response as? HTTPURLResponse else { throw APIError.transport }
        if (200..<300).contains(http.statusCode) || (accepting304 && http.statusCode == 304) { return (data, http) }
        if http.statusCode == 401 { throw APIError.unauthorized }
        let message = try? decoder.decode(ErrorResponse.self, from: data).error
        throw APIError.server(status: http.statusCode, message: message)
    }

    // MARK: - Realtime

    private struct RealtimeConnectBody: Encodable, Sendable {
        let workspace_id: String
        let intent: String
    }

    private struct WorkspaceBody: Encodable, Sendable {
        let workspace_id: String
    }

    /// The Centrifugo connection token, the same one the console and the
    /// desktop apps ask for. A platform running without realtime answers with
    /// another vendor and no token, and the app keeps to its polling.
    func realtimeConnect(workspaceID: String, intent: String) async throws -> RealtimeConnect {
        let request = try makeRequest(
            "POST", "/api/realtime/operator-connect",
            body: RealtimeConnectBody(workspace_id: workspaceID, intent: intent)
        )
        return try await perform(request, as: RealtimeConnect.self)
    }

    /// The subscription token for `ws:<workspace>:inbox`, the operator-only
    /// channel every message and conversation change in the workspace is
    /// published on.
    func realtimeInboxSubscribe(workspaceID: String) async throws -> RealtimeSubscribe {
        let request = try makeRequest(
            "POST", "/api/realtime/operator-inbox-subscribe",
            body: WorkspaceBody(workspace_id: workspaceID)
        )
        return try await perform(request, as: RealtimeSubscribe.self)
    }

    /// The token for this operator's own channel. The server takes the user
    /// from the session, never from the body, so it can only ever hand out
    /// the caller's own channel.
    func realtimeUserSubscribe(workspaceID: String) async throws -> RealtimeSubscribe {
        let request = try makeRequest(
            "POST", "/api/realtime/operator-user-subscribe",
            body: WorkspaceBody(workspace_id: workspaceID)
        )
        return try await perform(request, as: RealtimeSubscribe.self)
    }

    private struct SendBody: Encodable, Sendable {
        let conversation_id: String
        let workspace_id: String
        let body: String
        /// The server collapses a replay of the same key instead of sending
        /// twice, which is what makes a retry safe. Must be 8–64 characters.
        let client_message_id: String
        /// Set when the message carries a file. The server requires a body or
        /// an attachment, so a file with no caption sends an empty body.
        let attachment_id: String?
    }

    func send(
        body: String,
        conversationID: String,
        workspaceID: String,
        clientMessageID: String,
        attachmentID: String?
    ) async throws {
        let request = try makeRequest(
            "POST",
            "/api/conversations/send-message",
            body: SendBody(
                conversation_id: conversationID,
                workspace_id: workspaceID,
                body: body,
                client_message_id: clientMessageID,
                attachment_id: attachmentID
            )
        )
        try await performIgnoringBody(request)
    }

    // MARK: - Sending a file

    private struct AttachmentInitBody: Encodable, Sendable {
        let workspace_id: String
        /// Nil for an internal message. The server's schema declares it
        /// nullable and optional for exactly this: a file an operator sends a
        /// colleague is reserved against the workspace and never bound to a
        /// visitor's thread.
        let conversation_id: String?
        let file_name: String
        let mime_type: String
        let size_bytes: Int
    }

    private struct AttachmentInitResponse: Decodable, Sendable {
        let attachmentID: String

        enum CodingKeys: String, CodingKey {
            case attachmentID = "attachment_id"
        }
    }

    private struct AttachmentUploadBody: Encodable, Sendable {
        let workspace_id: String
        let data: String
    }

    /// Puts a file where a message can point at it.
    ///
    /// Three steps, and all three are the server's design rather than ours:
    /// the row is reserved first so the storage key and the size cap are
    /// decided server-side, the bytes follow, and only then may a message
    /// reference it. Uploading straight to the provider is deliberately not
    /// possible — a client never learns a storage URL.
    func uploadAttachment(
        conversationID: String?,
        workspaceID: String,
        fileName: String,
        mimeType: String,
        data: Data,
        onProgress: (@Sendable (Double) -> Void)?
    ) async throws -> String {
        let reserve = try makeRequest(
            "POST",
            "/api/conversation-attachments/init",
            body: AttachmentInitBody(
                workspace_id: workspaceID,
                conversation_id: conversationID,
                file_name: fileName,
                mime_type: mimeType,
                size_bytes: data.count
            )
        )
        let attachmentID = try await perform(reserve, as: AttachmentInitResponse.self).attachmentID

        let upload = try makeRequest(
            "POST",
            "/api/conversation-attachments/\(attachmentID)/upload",
            body: AttachmentUploadBody(
                workspace_id: workspaceID,
                data: data.base64EncodedString()
            )
        )
        // The reservation is a few bytes; the file is the whole wait.
        onProgress?(0.03)
        try await performIgnoringBody(upload, onProgress: onProgress.map { report in
            { @Sendable sent in report(0.03 + sent * 0.95) }
        })
        onProgress?(1)
        return attachmentID
    }

    /// Takes no body: the route authorises against the conversation's own
    /// `workspace_id`, so a client-supplied one could only ever disagree.
    func markSeen(conversationID: String) async throws {
        let request = try makeRequest("POST", "/api/conversations/\(conversationID)/seen")
        try await performIgnoringBody(request)
    }

    private struct StatusBody: Encodable, Sendable {
        let workspace_id: String
        let status: String
    }

    func setStatus(_ status: ConversationStatus, conversationID: String, workspaceID: String) async throws {
        let request = try makeRequest(
            "PATCH",
            "/api/conversations/\(conversationID)",
            body: StatusBody(workspace_id: workspaceID, status: status.rawValue)
        )
        try await performIgnoringBody(request)
    }

    /// The full conversation patch the web's action panel sends.
    ///
    /// One shape for all four fields rather than a method each: the server
    /// takes them together, records one diff, and omitted keys are left
    /// alone — so encoding `nil` for a field has to mean "don't touch it".
    private struct ConversationPatch: Encodable, Sendable {
        let workspace_id: String
        var status: String?
        var priority: String?
        var assigned_to: String??
        var tags: [String]?

        enum CodingKeys: String, CodingKey {
            case workspace_id, status, priority, assigned_to, tags
        }

        func encode(to encoder: Encoder) throws {
            var container = encoder.container(keyedBy: CodingKeys.self)
            try container.encode(workspace_id, forKey: .workspace_id)
            try container.encodeIfPresent(status, forKey: .status)
            try container.encodeIfPresent(priority, forKey: .priority)
            try container.encodeIfPresent(tags, forKey: .tags)
            // Unassigning is an explicit `null`, which is a different thing
            // from leaving the assignee alone. The double optional is what
            // keeps those two apart all the way to the wire.
            if let assigned_to {
                try container.encode(assigned_to, forKey: .assigned_to)
            }
        }
    }

    func updateConversation(
        conversationID: String,
        workspaceID: String,
        status: ConversationStatus? = nil,
        priority: ConversationPriority? = nil,
        assignedTo: String?? = nil,
        tags: [String]? = nil
    ) async throws {
        let request = try makeRequest(
            "PATCH",
            "/api/conversations/\(conversationID)",
            body: ConversationPatch(
                workspace_id: workspaceID,
                status: status?.rawValue,
                priority: priority?.rawValue,
                assigned_to: assignedTo,
                tags: tags
            )
        )
        try await performIgnoringBody(request)
    }

    func workspaceMembers(workspaceID: String) async throws -> [WorkspaceMember] {
        let request = try makeRequest(
            "GET",
            "/api/workspace-members",
            // This route spells it `workspaceId`; most of the others use
            // `workspace_id`. Matching the server is what matters.
            query: [URLQueryItem(name: "workspaceId", value: workspaceID)]
        )
        return try await perform(request, as: WorkspaceMembersResponse.self).members
    }

    // MARK: - Internal notes

    func notes(conversationID: String, workspaceID: String) async throws -> [ConversationNote] {
        let request = try makeRequest(
            "GET",
            "/api/conversations/\(conversationID)/notes",
            query: [URLQueryItem(name: "workspace_id", value: workspaceID)]
        )
        return try await perform(request, as: NotesResponse.self).notes
    }

    private struct NoteBody: Encodable, Sendable {
        let workspace_id: String
        let body: String
    }

    func addNote(conversationID: String, workspaceID: String, body: String) async throws {
        let request = try makeRequest(
            "POST",
            "/api/conversations/\(conversationID)/notes",
            body: NoteBody(workspace_id: workspaceID, body: body)
        )
        try await performIgnoringBody(request)
    }

    func deleteNote(conversationID: String, workspaceID: String, noteID: String) async throws {
        let request = try makeRequest(
            "DELETE",
            "/api/conversations/\(conversationID)/notes/\(noteID)",
            query: [URLQueryItem(name: "workspace_id", value: workspaceID)]
        )
        try await performIgnoringBody(request)
    }

    // MARK: - Calls on a conversation

    private struct InvitationBody: Encodable, Sendable {
        let workspace_id: String
        let conversation_id: String
        let channel: String
    }

    func inviteToCall(
        conversationID: String,
        workspaceID: String,
        channel: CallChannel
    ) async throws -> CallInvitation {
        let request = try makeRequest(
            "POST",
            "/api/call-invitations",
            body: InvitationBody(
                workspace_id: workspaceID,
                conversation_id: conversationID,
                channel: channel.rawValue
            )
        )
        return try await perform(request, as: CallInvitationResponse.self).invitation
    }

    func cancelInvitation(id: String) async throws -> CallInvitation {
        let request = try makeRequest("POST", "/api/call-invitations/\(id)/cancel")
        return try await perform(request, as: CallInvitationResponse.self).invitation
    }

    /// Re-reads an invitation, which is how the operator learns the visitor
    /// accepted: the widget's acceptance mints the call session, and the
    /// session id appearing here is the signal to go and join it.
    func invitation(id: String) async throws -> CallInvitation {
        let request = try makeRequest("GET", "/api/call-invitations/\(id)")
        return try await perform(request, as: CallInvitationResponse.self).invitation
    }

    private struct TokenBody: Encodable, Sendable {
        let participant_type: String
        let display_name: String?
    }

    /// Mints this operator's participant token for a call session.
    ///
    /// The same endpoint the operator console uses, with the same
    /// `participant_type`, so the phone and the desktop appear in the room as
    /// the same kind of participant with the same permissions.
    func callToken(callSessionID: String, displayName: String?) async throws -> CallToken {
        let request = try makeRequest(
            "POST",
            "/api/calls/\(callSessionID)/token",
            body: TokenBody(participant_type: "operator", display_name: displayName)
        )
        return try await perform(request, as: CallToken.self)
    }

    /// Ends the call for everyone. Idempotent server-side, which matters: a
    /// hang-up that races the visitor's own hang-up must not turn into an
    /// error the operator sees.
    func hangUp(callSessionID: String) async throws {
        let request = try makeRequest("POST", "/api/calls/\(callSessionID)/hangup")
        try await performIgnoringBody(request)
    }

    // MARK: - Colleague calls
    //
    // `/api/team-calls` (docs/operations/TEAM_CALLS.md). Every route answers
    // `{ call }` for the member asking; the generic `/api/calls/:id/*` routes
    // above answer 404 for one of these, so none of them is reused here.

    private struct TeamCallBody: Encodable, Sendable {
        let workspace_id: String
        let callee_id: String
        let channel: String
    }

    private struct TeamCallAcceptBody: Encodable, Sendable {
        let device_id: String
    }

    private struct TeamCallRangBody: Encodable, Sendable {
        let device_id: String
        let platform: String
    }

    /// Rings a colleague. The refusals the call screen explains — busy, not
    /// in the plan, a limit — arrive as `APIError.server` with the server's
    /// code as the message (`TeamCallEnd.refusal`).
    func startTeamCall(workspaceID: String, calleeID: String, channel: CallChannel) async throws -> TeamCall {
        let request = try makeRequest(
            "POST", "/api/team-calls",
            body: TeamCallBody(workspace_id: workspaceID, callee_id: calleeID, channel: channel.rawValue)
        )
        return try await perform(request, as: TeamCallResponse.self).call
    }

    /// The call as it stands; 404 for anybody but its caller and its callee.
    func teamCall(id: String) async throws -> TeamCall {
        let request = try makeRequest("GET", "/api/team-calls/\(Self.escape(id))")
        return try await perform(request, as: TeamCallResponse.self).call
    }

    /// Answers on this phone. First answer wins: a `409 not_ringing` is an
    /// answer too — the call went to another phone, or ended — and carries
    /// the call as it now is, so it is read here rather than thrown away.
    func acceptTeamCall(id: String, deviceID: String) async throws -> TeamCallAcceptance {
        let request = try makeRequest(
            "POST", "/api/team-calls/\(Self.escape(id))/accept",
            body: TeamCallAcceptBody(device_id: deviceID)
        )
        let data: Data
        let response: URLResponse
        do {
            (data, response) = try await session.data(for: request)
        } catch {
            throw APIError.transport
        }
        guard let http = response as? HTTPURLResponse else { throw APIError.transport }
        switch http.statusCode {
        case 200..<300:
            guard let answer = try? decoder.decode(TeamCallResponse.self, from: data) else { throw APIError.decoding }
            return .accepted(answer.call)
        case 401:
            throw APIError.unauthorized
        case 409:
            return .notRinging(try? decoder.decode(TeamCallResponse.self, from: data).call)
        default:
            let message = try? decoder.decode(ErrorResponse.self, from: data).error
            throw APIError.server(status: http.statusCode, message: message)
        }
    }

    /// This phone is ringing for the call: CallKit accepted the report of the
    /// ring. The caller's phone says "Ringing…" from then on, not before.
    /// Sent once per call; `409 not_ringing` (too late: answered, declined,
    /// over) and `404`/`405` (a server that does not have the route yet) are
    /// answers, not failures — only a transport error or another status
    /// throws, for the caller's retry.
    func markTeamCallRang(id: String, deviceID: String) async throws {
        let request = try makeRequest(
            "POST", "/api/team-calls/\(Self.escape(id))/rang",
            body: TeamCallRangBody(device_id: deviceID, platform: "ios")
        )
        let response: URLResponse
        do {
            (_, response) = try await session.data(for: request)
        } catch {
            throw APIError.transport
        }
        guard let http = response as? HTTPURLResponse else { throw APIError.transport }
        switch http.statusCode {
        case 200..<300, 404, 405, 409:
            return
        case 401:
            throw APIError.unauthorized
        default:
            throw APIError.server(status: http.statusCode, message: nil)
        }
    }

    /// The callee's No, while this phone rings. Idempotent server-side, and
    /// a no-op on a call no longer ringing — so it can never end a call the
    /// member's other phone has just answered.
    func declineTeamCall(id: String) async throws {
        let request = try makeRequest("POST", "/api/team-calls/\(Self.escape(id))/decline")
        try await performIgnoringBody(request)
    }

    /// Ending the call from this phone. The server reads it by the call's
    /// state when it arrives, not by what this phone last saw: from the
    /// caller, a cancel while the colleague's phones ring and the end of the
    /// call once they have answered — so an answer this phone has not heard
    /// of yet is never left talking to an empty room, which `POST /cancel`
    /// (a no-op once answered) would do, and why this app never sends it.
    /// Idempotent server-side, which matters as it does for a visitor call:
    /// a hang-up that races the colleague's own is not an error anybody
    /// should see.
    func hangUpTeamCall(id: String) async throws {
        let request = try makeRequest("POST", "/api/team-calls/\(Self.escape(id))/hangup")
        try await performIgnoringBody(request)
    }

    /// This member's LiveKit token for the call's room, in the shape a
    /// visitor call's token comes in. Nothing goes in the body: the identity
    /// and the name are the session's, never the phone's to choose.
    func teamCallToken(id: String) async throws -> CallToken {
        let request = try makeRequest("POST", "/api/team-calls/\(Self.escape(id))/token")
        return try await perform(request, as: CallToken.self)
    }

    // MARK: - Plan

    func entitlements(workspaceID: String) async throws -> Entitlements {
        let request = try makeRequest("GET", "/api/plans/workspace/\(workspaceID)/effective")
        return try await perform(request, as: Entitlements.self)
    }

    /// What the operator's role and the platform add to the plan, the three
    /// read at once as the desktop apps do. A side request that fails leaves
    /// its value nil — off — and never fails the plan itself.
    func workspaceAccess(workspaceID: String) async -> WorkspaceAccess {
        let query = [URLQueryItem(name: "workspaceId", value: workspaceID)]
        guard let roleRequest = try? makeRequest("GET", "/api/workspaces/\(workspaceID)/role"),
              let aiRequest = try? makeRequest("GET", "/api/ai-agent/capabilities", query: query),
              let callsRequest = try? makeRequest("GET", "/api/call-center/capabilities", query: query)
        else { return .unknown }
        async let role = try? await perform(roleRequest, as: WorkspaceRoleResponse.self)
        async let ai = try? await perform(aiRequest, as: AICapabilitiesResponse.self)
        async let calls = try? await perform(callsRequest, as: CallCenterCapabilitiesResponse.self)
        let r = await role
        let a = await ai
        let c = await calls
        return WorkspaceAccess(
            role: r?.role,
            aiAgentEnabled: a?.aiAgentEnabled,
            aiCustomerVisible: a?.customerAIAgentVisible,
            aiAutoAnswer: a?.autoAnswerEnabled,
            callCenterVisible: c?.workspaceCallCenterVisible
        )
    }

    func inboxCounts(workspaceID: String, scope: String = "mine") async throws -> InboxCounts {
        let request = try makeRequest(
            "GET",
            "/api/conversations/inbox-tab-counts",
            query: [
                URLQueryItem(name: "workspace_id", value: workspaceID),
                URLQueryItem(name: "scope", value: scope),
            ]
        )
        return try await perform(request, as: InboxCounts.self)
    }

    // MARK: - Email inbox
    //
    // `/api/email-inbox` is not `/api/email`: the second is the outbound
    // transactional sender the platform has always had, and the first is this
    // — an actual mailbox, inbound and outbound, behind the workspace's
    // Gmail connection. The server keeps them apart deliberately; so does
    // this client.

    private static func emailPath(_ workspaceID: String, _ tail: String = "") -> String {
        "/api/email-inbox/\(escape(workspaceID))\(tail)"
    }

    /// `?provider=` naming the mailbox, when the call is about a particular one.
    private static func mailboxQuery(_ mailbox: String?) -> [URLQueryItem] {
        guard let mailbox, !mailbox.trimmingCharacters(in: .whitespaces).isEmpty else { return [] }
        return [URLQueryItem(name: "provider", value: mailbox)]
    }

    /// `?folder=`, left off for the inbox so the request is the one every server understands.
    private static func folderQuery(_ folder: String?) -> [URLQueryItem] {
        guard let folder, !folder.isEmpty, folder != EmailMailFolder.inbox else { return [] }
        return [URLQueryItem(name: "folder", value: folder)]
    }

    func emailThreadsPage(
        workspaceID: String, filter: EmailListFilter, before: String?, mailbox: String?, folder: String?
    ) async throws -> EmailThreadsResponse {
        var query = [URLQueryItem(name: "limit", value: "30")] + filter.query
        if let before { query.append(URLQueryItem(name: "before", value: before)) }
        query += Self.mailboxQuery(mailbox) + Self.folderQuery(folder)
        let request = try makeRequest("GET", Self.emailPath(workspaceID, "/threads"), query: query)
        return try await perform(request, as: EmailThreadsResponse.self)
    }

    func emailThread(workspaceID: String, threadID: String, mailbox: String?, folder: String?) async throws -> EmailThreadResponse {
        let request = try makeRequest(
            "GET", Self.emailPath(workspaceID, "/threads/\(Self.escape(threadID))"),
            query: Self.mailboxQuery(mailbox) + Self.folderQuery(folder)
        )
        return try await perform(request, as: EmailThreadResponse.self)
    }

    private struct EmailReadBody: Encodable, Sendable { let is_read: Bool }

    func setEmailThreadRead(workspaceID: String, threadID: String, isRead: Bool, mailbox: String?) async throws {
        let request = try makeRequest(
            "POST", Self.emailPath(workspaceID, "/threads/\(Self.escape(threadID))/read"),
            query: Self.mailboxQuery(mailbox),
            body: EmailReadBody(is_read: isRead)
        )
        try await performIgnoringBody(request)
    }

    private struct EmailStarBody: Encodable, Sendable { let starred: Bool }

    func setEmailThreadStarred(workspaceID: String, threadID: String, starred: Bool, mailbox: String?) async throws {
        let request = try makeRequest(
            "POST", Self.emailPath(workspaceID, "/threads/\(Self.escape(threadID))/star"),
            query: Self.mailboxQuery(mailbox),
            body: EmailStarBody(starred: starred)
        )
        try await performIgnoringBody(request)
    }

    private struct EmailDraftBody: Encodable, Sendable {
        let thread_id: String?
        let to: [String]
        let cc: [String]?
        let bcc: [String]?
        let subject: String
        let text_body: String
        let attachments: [StagedEmailAttachment]?
        let client_request_id: String?
    }

    func sendEmailDraft(workspaceID: String, draft: EmailDraft, mailbox: String?) async throws {
        var request = try makeRequest(
            "POST", Self.emailPath(workspaceID, "/send"),
            query: Self.mailboxQuery(mailbox),
            body: EmailDraftBody(
                thread_id: draft.threadID,
                to: draft.to,
                cc: draft.cc.isEmpty ? nil : draft.cc,
                bcc: draft.bcc.isEmpty ? nil : draft.bcc,
                subject: draft.subject,
                text_body: draft.body,
                attachments: draft.attachments.isEmpty ? nil : draft.attachments,
                client_request_id: draft.requestID
            )
        )
        // A Gmail reply is sent to Google within this request, carrying its
        // attachments' bytes: a file on a phone connection outlasts the
        // twenty seconds a JSON call gets.
        if !draft.attachments.isEmpty { request.timeoutInterval = 120 }
        try await performIgnoringBody(request)
    }

    /// Raw bytes, not the JSON-and-base64 the chat's upload uses: the email
    /// route takes the file as the request body (`express.raw`, 25 MB), and
    /// base64 would add a third to every attachment on a phone connection.
    func stageEmailAttachment(
        workspaceID: String, data: Data, filename: String, contentType: String, mailbox: String?
    ) async throws -> StagedEmailAttachment {
        var request = try makeRequest(
            "POST", Self.emailPath(workspaceID, "/attachments"),
            query: [
                URLQueryItem(name: "filename", value: filename),
                URLQueryItem(name: "content_type", value: contentType),
            ] + Self.mailboxQuery(mailbox)
        )
        // Bytes, whatever the file is: its own type travels in `content_type`,
        // and a body labelled with it is read by the server as what the label
        // says — a .json file as a JSON request instead of a file.
        request.setValue("application/octet-stream", forHTTPHeaderField: "Content-Type")
        request.httpBody = data
        request.timeoutInterval = 120
        return try await perform(request, as: StagedEmailAttachment.self)
    }

    func emailAttachmentData(workspaceID: String, attachmentID: String, mailbox: String?) async throws -> Data {
        var request = try makeRequest(
            "GET", Self.emailPath(workspaceID, "/attachments/\(Self.escape(attachmentID))/file"),
            query: Self.mailboxQuery(mailbox)
        )
        request.timeoutInterval = 120
        return try await performData(request)
    }

    func emailMailboxes(workspaceID: String) async throws -> [EmailMailbox] {
        let request = try makeRequest("GET", Self.emailPath(workspaceID, "/mailboxes"))
        do {
            let (data, _) = try await exchange(request)
            guard let decoded = try? decoder.decode(EmailMailboxesResponse.self, from: data) else { throw APIError.decoding }
            return decoded.mailboxes ?? []
        } catch APIError.server(status: 404, _) {
            // A server from before `/mailboxes`: ask the way it understands,
            // one mailbox with no count.
            guard let connection = try await gmailConnection(workspaceID: workspaceID),
                  let address = connection.emailAddress
            else { return [] }
            return [EmailMailbox(provider: "gmail", address: address, status: connection.status, unread: nil)]
        }
    }

    func emailFolders(workspaceID: String, mailbox: String?) async throws -> [EmailMailFolder] {
        let request = try makeRequest("GET", Self.emailPath(workspaceID, "/folders"), query: Self.mailboxQuery(mailbox))
        do {
            let (data, _) = try await exchange(request)
            guard let decoded = try? decoder.decode(EmailFoldersResponse.self, from: data) else { throw APIError.decoding }
            let folders = decoded.folders ?? []
            return folders.isEmpty ? EmailMailFolder.fallback : folders
        } catch APIError.server(status: 404, _) {
            // A server from before folders: the inbox is all it has.
            return EmailMailFolder.fallback
        }
    }

    func emailChanges(workspaceID: String, since: String, mailbox: String?) async throws -> EmailChanges {
        let request = try makeRequest(
            "GET", Self.emailPath(workspaceID, "/changes"),
            query: [URLQueryItem(name: "since", value: since)] + Self.mailboxQuery(mailbox)
        )
        return try await perform(request, as: EmailChanges.self)
    }

    /// The connected Gmail, for a server from before `/mailboxes`.
    private func gmailConnection(workspaceID: String) async throws -> GmailConnection? {
        let request = try makeRequest(
            "GET", "/api/plugins/gmail/connection",
            query: [URLQueryItem(name: "workspace_id", value: workspaceID)]
        )
        return try await perform(request, as: GmailConnectionResponse.self).connection
    }

    // MARK: - Channel inboxes

    /// The messaging channels this workspace can actually work in.
    ///
    /// Read from the plugin catalog rather than from entitlements, because a
    /// channel being *in the plan* and a channel being *installed and
    /// connected* are different questions and only the second one belongs in
    /// a switcher. The console builds its "Other inboxes" list from the same
    /// call.
    func channelInboxes(workspaceID: String) async throws -> [ChannelInbox] {
        let request = try makeRequest(
            "GET", "/api/plugins/catalog",
            query: [URLQueryItem(name: "workspace_id", value: workspaceID)]
        )
        let response = try await perform(request, as: PluginCatalogResponse.self)
        return (response.items ?? [])
            .filter(\.isUsableInbox)
            .compactMap(\.slug)
            .map(ChannelInbox.init(key:))
    }

    // MARK: - Colleagues

    func colleagues(workspaceID: String) async throws -> ColleaguesResponse {
        let request = try makeRequest(
            "GET", "/api/team-chat/colleagues",
            query: [URLQueryItem(name: "workspace_id", value: workspaceID)]
        )
        return try await perform(request, as: ColleaguesResponse.self)
    }

    func teamThread(workspaceID: String, peerID: String) async throws -> TeamThreadResponse {
        let request = try makeRequest(
            "GET", "/api/team-chat/thread",
            query: [
                URLQueryItem(name: "workspace_id", value: workspaceID),
                URLQueryItem(name: "peer_id", value: peerID),
            ]
        )
        return try await perform(request, as: TeamThreadResponse.self)
    }

    private struct TeamMessageBody: Encodable, Sendable {
        let workspace_id: String
        let recipient_id: String
        let body: String
        let client_message_id: String
        let attachment_id: String?
    }

    func sendTeamMessage(
        workspaceID: String,
        recipientID: String,
        body: String,
        clientMessageID: String,
        attachmentID: String?
    ) async throws {
        let request = try makeRequest(
            "POST", "/api/team-chat/messages",
            body: TeamMessageBody(
                workspace_id: workspaceID,
                recipient_id: recipientID,
                body: body,
                client_message_id: clientMessageID,
                attachment_id: attachmentID
            )
        )
        try await performIgnoringBody(request)
    }

    private struct TeamReadBody: Encodable, Sendable {
        let workspace_id: String
        let peer_id: String
    }

    // MARK: - Canned responses

    func cannedResponses(
        workspaceID: String, locale: String, query: String
    ) async throws -> [CannedResponse] {
        var items = [
            URLQueryItem(name: "workspace_id", value: workspaceID),
            URLQueryItem(name: "locale", value: locale),
            URLQueryItem(name: "limit", value: "50"),
        ]
        let trimmed = query.trimmingCharacters(in: .whitespacesAndNewlines)
        if !trimmed.isEmpty { items.append(URLQueryItem(name: "q", value: trimmed)) }

        let request = try makeRequest("GET", "/api/canned-responses", query: items)
        return try await perform(request, as: CannedResponsesResponse.self).items
    }

    private struct TrackUseBody: Encodable, Sendable {
        let workspace_id: String
    }

    func trackCannedResponseUse(id: String, workspaceID: String) async throws {
        let request = try makeRequest(
            "POST", "/api/canned-responses/\(id)/track-use",
            body: TrackUseBody(workspace_id: workspaceID)
        )
        try await performIgnoringBody(request)
    }

    func markTeamThreadRead(workspaceID: String, peerID: String) async throws {
        let request = try makeRequest(
            "POST", "/api/team-chat/read",
            body: TeamReadBody(workspace_id: workspaceID, peer_id: peerID)
        )
        try await performIgnoringBody(request)
    }

    // MARK: - Availability

    /// The phone's zone: what the server shows, and stores with the schedule,
    /// for an operator who never picked one (outside the Iranian edition).
    private var availabilityZone: [URLQueryItem] {
        [URLQueryItem(name: "tz", value: TimeZone.current.identifier)]
    }

    func availability() async throws -> AvailabilityResponse {
        let request = try makeRequest("GET", "/api/availability", query: availabilityZone)
        return try await perform(request, as: AvailabilityResponse.self)
    }

    func updateAvailability(_ update: AvailabilityUpdate) async throws -> AvailabilityResponse {
        let request = try makeRequest("PATCH", "/api/availability", query: availabilityZone, body: update)
        return try await perform(request, as: AvailabilityResponse.self)
    }

    // MARK: - Promotions

    func promotions(workspaceID: String, locale: String) async throws -> Promotions {
        let request = try makeRequest(
            "GET", "/api/mobile-app/promotions",
            query: [
                URLQueryItem(name: "workspace_id", value: workspaceID),
                URLQueryItem(name: "locale", value: locale),
            ]
        )
        return try await perform(request, as: Promotions.self)
    }

    private struct ClaimBody: Encodable, Sendable {
        let workspace_id: String
    }

    private struct SpamBody: Encodable, Sendable {
        let workspace_id: String
        let conversation_id: String
    }

    /// `POST /api/conversations/spam` and `/not-spam`, the web inbox's own.
    /// Marking flags the contact too, so every conversation of theirs moves to
    /// Spam and the AI stops answering; taking one back out clears the contact
    /// and this conversation, not the others.
    func setSpam(_ spam: Bool, conversationID: String, workspaceID: String) async throws {
        let request = try makeRequest(
            "POST",
            spam ? "/api/conversations/spam" : "/api/conversations/not-spam",
            body: SpamBody(workspace_id: workspaceID, conversation_id: conversationID)
        )
        try await performIgnoringBody(request)
    }

    private struct BlockBody: Encodable, Sendable {
        let workspace_id: String
        let conversation_id: String
        let with_ip: Bool
    }

    func blockVisitor(conversationID: String, workspaceID: String, withIP: Bool) async throws {
        let request = try makeRequest(
            "POST", "/api/visitor-blocks/block",
            body: BlockBody(workspace_id: workspaceID, conversation_id: conversationID, with_ip: withIP)
        )
        try await performIgnoringBody(request)
    }

    func unblockVisitor(conversationID: String, workspaceID: String) async throws {
        let request = try makeRequest(
            "POST", "/api/visitor-blocks/unblock",
            body: SpamBody(workspace_id: workspaceID, conversation_id: conversationID)
        )
        try await performIgnoringBody(request)
    }

    private struct RemoveBlockBody: Encodable, Sendable {
        let workspace_id: String
        let block_id: String
    }

    func removeVisitorBlock(id: String, workspaceID: String) async throws {
        let request = try makeRequest(
            "POST", "/api/visitor-blocks/unblock",
            body: RemoveBlockBody(workspace_id: workspaceID, block_id: id)
        )
        try await performIgnoringBody(request)
    }

    func visitorBlocks(workspaceID: String) async throws -> [VisitorBlock] {
        let request = try makeRequest(
            "GET", "/api/visitor-blocks",
            query: [URLQueryItem(name: "workspace_id", value: workspaceID)]
        )
        return try await perform(request, as: VisitorBlocksResponse.self).blocks
    }

    private struct ReportBody: Encodable, Sendable {
        let workspace_id: String
        let conversation_id: String
        let reason: String
        let note: String?
        let locale: String
    }

    func reportVisitor(
        conversationID: String, workspaceID: String, reason: ReportReason, note: String, locale: String
    ) async throws {
        let words = note.trimmingCharacters(in: .whitespacesAndNewlines)
        let request = try makeRequest(
            "POST", "/api/visitor-blocks/report",
            body: ReportBody(
                workspace_id: workspaceID, conversation_id: conversationID, reason: reason.rawValue,
                note: words.isEmpty ? nil : words, locale: locale
            )
        )
        try await performIgnoringBody(request)
    }

    /// Takes ownership of a thread so the rest of the team can see it is
    /// handled.
    func claim(conversationID: String, workspaceID: String) async throws {
        let request = try makeRequest(
            "POST",
            "/api/conversations/\(conversationID)/claim",
            body: ClaimBody(workspace_id: workspaceID)
        )
        try await performIgnoringBody(request)
    }

    private struct VisitorIntelBody: Encodable, Sendable {
        let workspace_id: String
        var conversation_ids: [String]?
        var contact_ids: [String]?
    }

    /// The ids once each, in the order given, in requests of a size the
    /// server takes: its batch route refuses more than 500 ids at once.
    static func visitorIntelBatches(_ ids: [String], size: Int = 500) -> [[String]] {
        var seen = Set<String>()
        let unique = ids.filter { !$0.isEmpty && seen.insert($0).inserted }
        return stride(from: 0, to: unique.count, by: size).map {
            Array(unique[$0..<min($0 + size, unique.count)])
        }
    }

    /// Every batch's answer together. One that fails keeps what the ones
    /// before it said, unless it is the first.
    private func visitorIntel(
        _ ids: [String],
        body: ([String]) -> VisitorIntelBody,
        answer: (VisitorIntelResponse) -> [String: VisitorProfile]?
    ) async throws -> [String: VisitorProfile] {
        var profiles: [String: VisitorProfile] = [:]
        for (index, batch) in Self.visitorIntelBatches(ids).enumerated() {
            do {
                let request = try makeRequest("POST", "/api/visitor-intel/network/batch", body: body(batch))
                let response = try await perform(request, as: VisitorIntelResponse.self)
                profiles.merge(answer(response) ?? [:]) { _, new in new }
            } catch where index > 0 {
                break
            }
        }
        return profiles
    }

    /// Fetches the visitor device and location behind a page of conversations.
    ///
    /// Batched on purpose — one request per page, never one per row — and the
    /// result is decorative: the inbox renders fine without it, so callers
    /// treat a failure as "no extra detail" rather than as an error.
    func visitorIntel(workspaceID: String, conversationIDs: [String]) async throws -> [String: VisitorProfile] {
        try await visitorIntel(
            conversationIDs,
            body: { VisitorIntelBody(workspace_id: workspaceID, conversation_ids: $0) },
            answer: \.byConversation
        )
    }

    /// The same read, keyed by contact instead.
    ///
    /// Contacts have no conversation to key on, and the rule that a visitor's
    /// avatar shows their operating system and their flag cannot hold on one
    /// screen and not another. Same endpoint, same server-side privacy policy
    /// — the console's Contacts page reads it exactly this way.
    func visitorIntel(workspaceID: String, contactIDs: [String]) async throws -> [String: VisitorProfile] {
        try await visitorIntel(
            contactIDs,
            body: { VisitorIntelBody(workspace_id: workspaceID, contact_ids: $0) },
            answer: \.byContact
        )
    }

    // MARK: - Account

    func account() async throws -> Account {
        let request = try makeRequest("GET", "/api/account/me")
        return try await perform(request, as: Account.self)
    }

    private struct ProfileBody: Encodable, Sendable {
        let full_name: String?
        let preferred_locale: String?
    }

    func updateProfile(fullName: String?, preferredLocale: String?) async throws -> Account {
        let request = try makeRequest(
            "PATCH",
            "/api/account/me",
            body: ProfileBody(full_name: fullName, preferred_locale: preferredLocale)
        )
        try await performIgnoringBody(request)
        return try await account()
    }

    private struct AvatarBody: Encodable, Sendable {
        let data: String
        let contentType: String
        let fileName: String?
    }

    /// Uploads a new profile photo.
    ///
    /// The endpoint takes base64 in a JSON body rather than multipart, which
    /// is why the image is re-encoded before sending rather than streamed.
    func uploadAvatar(imageData: Data, contentType: String, fileName: String?) async throws -> AccountProfile? {
        let request = try makeRequest(
            "POST",
            "/api/account/avatar",
            body: AvatarBody(
                data: imageData.base64EncodedString(),
                contentType: contentType,
                fileName: fileName
            )
        )
        return try await perform(request, as: AccountAvatarResponse.self).profile
    }

    /// The bytes behind one attachment.
    ///
    /// Streams through the server rather than from storage: a provider URL
    /// never reaches a client, and the route re-checks workspace membership
    /// per call from the attachment's own row.
    func attachmentData(id: String) async throws -> Data {
        let escaped = id.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? id
        let request = try makeRequest("GET", "/api/conversation-attachments/\(escaped)/file")
        return try await performData(request)
    }

    /// The same bytes, straight to a file rather than into memory.
    ///
    /// For video and documents, which can be tens of megabytes: a download
    /// task writes as it receives, so the file never has to fit in memory
    /// first. The file is moved out of URLSession's own temporary location
    /// before this returns, and the caller owns it from there.
    func attachmentFile(id: String) async throws -> URL {
        let escaped = id.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? id
        let request = try makeRequest("GET", "/api/conversation-attachments/\(escaped)/file")
        return try await download(request)
    }

    /// Writes a response body to a temporary file the caller then owns.
    private func download(_ request: URLRequest) async throws -> URL {
        let location: URL
        let response: URLResponse
        do {
            (location, response) = try await session.download(for: request)
        } catch is CancellationError {
            throw CancellationError()
        } catch {
            throw APIError.transport
        }
        defer { try? FileManager.default.removeItem(at: location) }
        guard let http = response as? HTTPURLResponse else { throw APIError.transport }
        guard (200..<300).contains(http.statusCode) else {
            if http.statusCode == 401 { throw APIError.unauthorized }
            throw APIError.server(status: http.statusCode, message: nil)
        }
        let owned = FileManager.default.temporaryDirectory
            .appendingPathComponent("\(AppBrand.tempPrefix)-download-\(UUID().uuidString)")
        do {
            try FileManager.default.moveItem(at: location, to: owned)
        } catch {
            throw APIError.transport
        }
        return owned
    }

    func deleteAvatar() async throws {
        let request = try makeRequest("DELETE", "/api/account/avatar")
        try await performIgnoringBody(request)
    }

    func sessions() async throws -> AccountSessionsResponse {
        let request = try makeRequest("GET", "/api/account/security/sessions")
        return try await perform(request, as: AccountSessionsResponse.self)
    }

    func revokeSession(id: String) async throws {
        let request = try makeRequest("DELETE", "/api/account/security/sessions/\(id)")
        try await performIgnoringBody(request)
    }

    /// `?all=1` signs out every session but the caller's own — the server
    /// knows which that is from the token on this request. The path's id is
    /// ignored then; `all` is what the web and Android apps send too.
    func revokeOtherSessions(keepingDevice deviceID: String?) async throws -> Int {
        var query = [URLQueryItem(name: "all", value: "1")]
        if let deviceID { query.append(URLQueryItem(name: "keep_device", value: deviceID)) }
        let request = try makeRequest("DELETE", "/api/account/security/sessions/all", query: query)
        return try await perform(request, as: RevokedSessions.self).revoked ?? 0
    }

    private struct PasswordBody: Encodable, Sendable {
        let currentPassword: String
        let newPassword: String
    }

    func changePassword(current: String, new: String) async throws {
        let request = try makeRequest(
            "POST",
            "/api/account/change-password",
            body: PasswordBody(currentPassword: current, newPassword: new)
        )
        // With the server's reason, which the screen tells apart: a wrong
        // current password is not a failure to save.
        _ = try await exchange(request)
    }

    // MARK: - Notifications

    private struct DeviceBody: Encodable, Sendable {
        let platform = "ios"
        /// Not "fcm". The server reads this to decide whether `push_token`
        /// addresses Firebase or Apple, and it defaults to Firebase for every
        /// client that predates this app.
        let transport = "apns"
        /// Either address may be missing — they arrive from two different
        /// system callbacks, the alert one only once notifications are
        /// allowed, the VoIP one without asking — and a missing one is left
        /// out of the body (synthesized `Encodable` skips a nil), which the
        /// server reads as "leave it as it is" (`registerDevice` writes only
        /// the address it is given).
        let push_token: String?
        let voip_token: String?
        let device_id: String
        let device_name: String
        let app_version: String
        let permission_status: String
        let workspace_id: String?
    }

    private struct DeviceIDBody: Encodable, Sendable {
        let device_id: String
    }

    func registerPushDevice(
        token: String?,
        voipToken: String?,
        deviceID: String,
        deviceName: String,
        appVersion: String,
        permission: String,
        workspaceID: String?
    ) async throws -> PushRegistration {
        let request = try makeRequest(
            "POST",
            "/api/push/devices",
            body: DeviceBody(
                push_token: token,
                voip_token: voipToken,
                device_id: deviceID,
                device_name: deviceName,
                app_version: appVersion,
                permission_status: permission,
                workspace_id: workspaceID
            )
        )
        return try await perform(request, as: PushRegistration.self)
    }

    func unregisterPushDevice(deviceID: String) async throws {
        let request = try makeRequest(
            "POST",
            "/api/push/devices/unregister",
            body: DeviceIDBody(device_id: deviceID)
        )
        try await performIgnoringBody(request)
    }

    private struct PasswordOnlyBody: Encodable, Sendable {
        let password: String
    }

    private struct DeletionRefusal: Decodable, Sendable {
        let error: String
        let workspaces: [String]?
    }

    /// Its own response handling rather than `perform`, because the one
    /// answer this screen most needs to show — "you still own these
    /// workspaces" — arrives as a 409 with a list in it, and `perform` turns
    /// every non-2xx into a thrown `APIError` with the list discarded.
    func deleteAccount(password: String) async throws -> AccountDeletion {
        let request = try makeRequest("DELETE", "/api/account", body: PasswordOnlyBody(password: password))

        let data: Data
        let response: URLResponse
        do {
            (data, response) = try await session.data(for: request)
        } catch {
            throw APIError.transport
        }
        guard let http = response as? HTTPURLResponse else { throw APIError.transport }

        if (200..<300).contains(http.statusCode) { return .deleted }
        if http.statusCode == 401 { throw APIError.unauthorized }

        if http.statusCode == 409,
           let refusal = try? decoder.decode(DeletionRefusal.self, from: data),
           refusal.error == "owns_workspaces" {
            return .blockedByOwnedWorkspaces(refusal.workspaces ?? [])
        }

        let message = (try? decoder.decode(DeletionRefusal.self, from: data))?.error
        throw APIError.server(status: http.statusCode, message: message)
    }

    /// The phone's own preferences, named as such.
    ///
    /// Without the surface the server answers with the browser's row — which
    /// is what it did when there was only one, and is why turning push off
    /// here also turned off the operator's desk.
    func notificationPrefs() async throws -> NotificationPrefs {
        // As a query item, not spliced into the path: the path goes through
        // `appendingPathComponent`, which percent-encodes the `?` and asks
        // the server for a route that does not exist.
        let request = try makeRequest(
            "GET",
            "/api/notifications/prefs",
            query: [URLQueryItem(name: "platform", value: NotificationPrefs.surface)]
        )
        return try await perform(request, as: NotificationPrefsResponse.self).prefs
    }

    func updateNotificationPrefs(_ changes: NotificationPrefsUpdate) async throws -> NotificationPrefs {
        let request = try makeRequest("PATCH", "/api/notifications/prefs", body: PrefsPatch(changes: changes))
        return try await perform(request, as: NotificationPrefsResponse.self).prefs
    }

    // MARK: - App configuration

    func mobileAppConfig() async throws -> MobileAppConfig {
        let request = try makeRequest(
            "GET",
            "/api/mobile-app/config",
            query: [URLQueryItem(name: "platform", value: "ios")]
        )
        return try await perform(request, as: MobileAppConfig.self)
    }

    // MARK: - Online support

    /// The platform's own support team (docs/PLATFORM_SUPPORT.md). The team
    /// answers from a workspace the operator is not a member of, so nothing
    /// here is scoped to one of theirs.
    ///
    /// Every request says it comes from the iPhone app: the server stores it
    /// on the message, the conversation and the contact, and the team's
    /// inbox labels the conversation «Site user · iOS» from it.
    private func supportRequest(
        _ method: String,
        _ path: String,
        body: (any Encodable & Sendable)? = nil
    ) throws -> URLRequest {
        var request = try makeRequest(method, "/api/platform-support" + path, body: body)
        request.setValue("ios", forHTTPHeaderField: "X-Client-Platform")
        return request
    }

    private struct SupportMessageBody: Encodable, Sendable {
        let body: String
        let clientMessageId: String
        let conversationId: String?
        let workspaceId: String?
    }

    private struct SupportFileBody: Encodable, Sendable {
        let fileName: String
        let mimeType: String
        /// The bytes in base64; at most 2 MB once decoded.
        let data: String
        let clientMessageId: String
        let conversationId: String?
        let workspaceId: String?
    }

    private struct SupportRatingBody: Encodable, Sendable {
        let score: Int
        let comment: String?
    }

    func supportStatus() async throws -> SupportStatus {
        try await perform(try supportRequest("GET", "/status"), as: SupportStatus.self)
    }

    func supportHistory() async throws -> SupportHistory {
        try await perform(try supportRequest("GET", "/history"), as: SupportHistory.self)
    }

    func sendSupportMessage(
        body: String, clientMessageID: String, conversationID: String?, workspaceID: String?
    ) async throws -> SupportPostResult {
        let request = try supportRequest("POST", "/messages", body: SupportMessageBody(
            body: body, clientMessageId: clientMessageID, conversationId: conversationID, workspaceId: workspaceID
        ))
        return try await perform(request, as: SupportPostResult.self)
    }

    func sendSupportAttachment(
        fileName: String, mimeType: String, data: Data,
        clientMessageID: String, conversationID: String?, workspaceID: String?
    ) async throws -> SupportPostResult {
        let request = try supportRequest("POST", "/attachments", body: SupportFileBody(
            fileName: fileName,
            mimeType: mimeType,
            data: data.base64EncodedString(),
            clientMessageId: clientMessageID,
            conversationId: conversationID,
            workspaceId: workspaceID
        ))
        return try await perform(request, as: SupportPostResult.self)
    }

    func supportAttachmentData(id: String) async throws -> Data {
        try await performData(try supportRequest("GET", "/attachments/\(Self.escape(id))"))
    }

    func supportAttachmentFile(id: String) async throws -> URL {
        try await download(try supportRequest("GET", "/attachments/\(Self.escape(id))"))
    }

    func rateSupportConversation(id: String, score: Int, comment: String?) async throws -> SupportConversation {
        let request = try supportRequest(
            "POST", "/conversations/\(Self.escape(id))/rating",
            body: SupportRatingBody(score: score, comment: comment)
        )
        return try await perform(request, as: SupportRatingResult.self).conversation
    }

    func markSupportRead() async throws {
        try await performIgnoringBody(try supportRequest("POST", "/read"))
    }

    // MARK: - Online visitors

    /// The same query the web's Visitors page makes: up to 200 sessions, the
    /// last half hour's by default, offline ones only when asked for.
    func liveVisitors(workspaceID: String, includeOffline: Bool) async throws -> [LiveVisitor] {
        var query = [
            URLQueryItem(name: "workspace_id", value: workspaceID),
            URLQueryItem(name: "limit", value: "200"),
        ]
        if includeOffline { query.append(URLQueryItem(name: "include_offline", value: "1")) }
        let request = try makeRequest("GET", "/api/visitor-intel/live", query: query)
        return try await perform(request, as: LiveVisitorsResponse.self).items
    }

    func visitorPageHistory(workspaceID: String, sessionID: String) async throws -> VisitorPageHistory {
        let request = try makeRequest(
            "GET",
            "/api/visitor-intel/\(Self.escape(sessionID))/page-history",
            query: [
                URLQueryItem(name: "workspace_id", value: workspaceID),
                URLQueryItem(name: "limit", value: "20"),
            ]
        )
        return try await perform(request, as: VisitorPageHistory.self)
    }

    func visitorMap(workspaceID: String) async throws -> VisitorMap {
        let request = try makeRequest(
            "GET",
            "/api/visitor-intel/map",
            query: [URLQueryItem(name: "workspace_id", value: workspaceID)]
        )
        return try await perform(request, as: VisitorMap.self)
    }

    private struct StartFromVisitorBody: Encodable, Sendable {
        let workspace_id: String
        let visitor_session_id: String
    }

    func startChatWithVisitor(workspaceID: String, sessionID: String) async throws -> StartVisitorChatResult {
        let request = try makeRequest(
            "POST",
            "/api/conversations/start-from-visitor",
            body: StartFromVisitorBody(workspace_id: workspaceID, visitor_session_id: sessionID)
        )
        return try await perform(request, as: StartVisitorChatResult.self)
    }

    // MARK: - Website analytics

    private static func analyticsPath(_ workspaceID: String, _ tail: String) -> String {
        "/api/web-analytics/\(escape(workspaceID))/\(tail)"
    }

    private static func rangeQuery(_ range: AnalyticsDateRange) -> [URLQueryItem] {
        [URLQueryItem(name: "startDate", value: range.start), URLQueryItem(name: "endDate", value: range.end)]
    }

    func analyticsOverview(workspaceID: String, range: AnalyticsDateRange) async throws -> WebAnalyticsOverview {
        let request = try makeRequest(
            "GET", Self.analyticsPath(workspaceID, "overview"), query: Self.rangeQuery(range)
        )
        return try await perform(request, as: WebAnalyticsOverview.self)
    }

    func analyticsLiveVisitors(workspaceID: String) async throws -> Int {
        let request = try makeRequest("GET", Self.analyticsPath(workspaceID, "live-visitors"))
        return try await perform(request, as: WebAnalyticsLiveCount.self).count
    }

    func analyticsBreakdown(
        workspaceID: String, report: WebAnalyticsBreakdown, dimension: String, range: AnalyticsDateRange
    ) async throws -> WebAnalyticsRows<WebAnalyticsRow> {
        let request = try makeRequest(
            "GET",
            Self.analyticsPath(workspaceID, report.rawValue),
            query: [URLQueryItem(name: "dimension", value: dimension)] + Self.rangeQuery(range)
        )
        return try await perform(request, as: WebAnalyticsRows<WebAnalyticsRow>.self)
    }

    func analyticsPages(workspaceID: String, kind: String, range: AnalyticsDateRange) async throws -> WebAnalyticsRows<WebAnalyticsPage> {
        let request = try makeRequest(
            "GET",
            Self.analyticsPath(workspaceID, "pages"),
            query: [URLQueryItem(name: "kind", value: kind)] + Self.rangeQuery(range)
        )
        return try await perform(request, as: WebAnalyticsRows<WebAnalyticsPage>.self)
    }

    func analyticsEvents(workspaceID: String, range: AnalyticsDateRange) async throws -> WebAnalyticsRows<WebAnalyticsEvent> {
        let request = try makeRequest(
            "GET", Self.analyticsPath(workspaceID, "events"), query: Self.rangeQuery(range)
        )
        return try await perform(request, as: WebAnalyticsRows<WebAnalyticsEvent>.self)
    }

    /// The changed settings plus the surface they belong to, in one flat
    /// object — which is the shape the endpoint reads.
    ///
    /// Encoding both into the same keyed container rather than nesting is
    /// what keeps `NotificationPrefs` a description of the settings and
    /// nothing else: the surface is a fact about the client, not a setting.
    private struct PrefsPatch: Encodable {
        let changes: NotificationPrefsUpdate

        private enum SurfaceKey: String, CodingKey { case platform }

        func encode(to encoder: Encoder) throws {
            try changes.encode(to: encoder)
            var container = encoder.container(keyedBy: SurfaceKey.self)
            try container.encode(NotificationPrefs.surface, forKey: .platform)
        }
    }

    // MARK: - Human guidance (operator → AI, private)

    /// Take the conversation off the AI and onto this operator.
    ///
    /// Two paths because the server grew a canonical one and kept the old:
    /// `/api/conversations/:id/take-over` is current, and the AI-agent route
    /// is what older deployments answer. The web client falls back the same
    /// way, and a 404 is the only error that earns the second attempt —
    /// anything else is a real failure and must not be retried into a
    /// second, differently-shaped refusal.
    func takeOverConversation(conversationID: String, workspaceID: String) async throws {
        let body = TakeOverBody(workspaceId: workspaceID, assign_to_me: true)
        do {
            try await performIgnoringBody(
                try makeRequest("POST", "/api/conversations/\(conversationID)/take-over", body: body)
            )
        } catch APIError.server(status: 404, message: _) {
            try await performIgnoringBody(
                try makeRequest("POST", "/api/ai-agent/conversations/\(conversationID)/take-over", body: body)
            )
        }
    }

    /// Operator dictation the AI rewrites and sends to the visitor now.
    ///
    /// This is the whole of what the phone does with the AI on a thread it
    /// owns. The console's private-guidance calls are deliberately not here:
    /// nothing on iOS reaches them, and an API method with no caller reads
    /// like a live path to whoever finds it next.
    ///
    /// `clientMessageID` names this dictation: a request repeated after a lost
    /// answer carries the same one, and the server answers it with the message
    /// it already delivered.
    func aiSayNow(
        conversationID: String,
        body: String,
        voice: SayNowVoice,
        clientMessageID: String
    ) async throws {
        var request = try makeRequest(
            "POST",
            "/api/ai-agent/conversations/\(conversationID)/ai-say-now",
            // The server's field is still `attribution`; only the app's name
            // for it changed, and renaming the wire format to match would be
            // a server change for a label.
            body: SayNowBody(body: body, attribution: voice.rawValue, client_message_id: clientMessageID)
        )
        // The answer comes when the AI has written the message, and the server
        // may try a second model first: 40 s and more without a byte, which is
        // work and not a dead connection.
        request.timeoutInterval = 90
        try await performIgnoringBody(request)
    }

    private struct TakeOverBody: Encodable, Sendable {
        let workspaceId: String
        let assign_to_me: Bool
    }


    private struct SayNowBody: Encodable, Sendable {
        let body: String
        let attribution: String
        let client_message_id: String
    }


    // MARK: - Contacts

    func contacts(workspaceID: String) async throws -> [Contact] {
        let request = try makeRequest(
            "GET",
            "/api/contacts",
            query: [URLQueryItem(name: "workspace_id", value: workspaceID)]
        )
        return try await perform(request, as: ContactsResponse.self).contacts
    }

    func contactsPage(
        workspaceID: String, shelf: ContactsShelf, words: String, after: ContactsCursor?, limit: Int
    ) async throws -> ContactsPage {
        var query = [
            URLQueryItem(name: "workspace_id", value: workspaceID),
            URLQueryItem(name: "limit", value: String(limit)),
        ]
        if shelf != .all { query.append(URLQueryItem(name: "shelf", value: shelf.rawValue)) }
        if !words.isEmpty { query.append(URLQueryItem(name: "q", value: String(words.prefix(200)))) }
        if let after {
            query.append(URLQueryItem(name: "before", value: after.before))
            query.append(URLQueryItem(name: "before_id", value: after.beforeID))
        }
        return try await perform(try makeRequest("GET", "/api/contacts", query: query), as: ContactsPage.self)
    }
}

/// The inbox queues, expressed the way the API wants them.
///
/// Two of these are plan-gated, so the set an operator actually sees is
/// decided by `available(for:)` rather than by `allCases`.
enum InboxFilter: String, CaseIterable, Identifiable, Sendable {
    case open
    case needsHuman
    case pending
    case ai
    case resolved
    case spam

    var id: String { rawValue }

    var queue: String {
        switch self {
        case .open, .needsHuman, .pending, .resolved: "main"
        case .ai: "automated"
        case .spam: "spam"
        }
    }

    var status: String? {
        switch self {
        case .open, .needsHuman: "open"
        // The main queue narrowed to threads the customer owes us a reply
        // on — the same `status=pending` the console's tab sends.
        case .pending: "pending"
        case .resolved: "resolved"
        case .ai, .spam: nil
        }
    }

    /// What this queue is called where it names the screen rather than a chip.
    ///
    /// The main queue is simply "the inbox" in that position — nobody calls
    /// the screen they land on "Open".
    func headerTitle(_ language: Language) -> String {
        self == .open ? Str.tabInbox(language) : title(language)
    }

    var icon: String {
        switch self {
        case .open: "tray"
        case .needsHuman: "person.wave.2"
        case .pending: "hourglass"
        case .ai: "sparkles"
        case .resolved: "checkmark.circle"
        case .spam: "exclamationmark.octagon"
        }
    }

    /// Narrows Main Inbox to threads the AI has handed back.
    var needsHumanOnly: Bool { self == .needsHuman }

    func title(_ language: Language) -> String {
        switch self {
        case .open: Str.filterOpen(language)
        case .needsHuman: Str.filterNeedsHuman(language)
        case .pending: Str.filterPending(language)
        case .ai: Str.filterAI(language)
        case .resolved: Str.filterResolved(language)
        case .spam: Str.filterSpam(language)
        }
    }

    /// Which queues this workspace's plan actually includes.
    ///
    /// Open and Resolved are core and always present. The AI queue and the
    /// needs-human queue are features an operator either has or does not, and
    /// showing a tab that returns nothing because the plan excludes it reads
    /// as a broken app rather than as an upsell.
    ///
    /// `aiQueue` is the web's `aiQueueVisible` (`AppState.aiQueueVisible`): the
    /// plan's AI queue alone is not enough, the AI has to be on, shown to
    /// customers, and answering or already holding threads.
    static func available(for entitlements: Entitlements?, aiQueue: Bool) -> [InboxFilter] {
        var filters: [InboxFilter] = [.open]
        if entitlements?.featureEnabled("inbox_needs_human") == true { filters.append(.needsHuman) }
        // Every plan can put a thread on hold for the customer, so this one
        // is core like Open and Resolved rather than an entitlement.
        filters.append(.pending)
        if aiQueue { filters.append(.ai) }
        filters.append(.resolved)
        filters.append(.spam)
        return filters
    }

    /// The two queues that stay on the strip above the list.
    ///
    /// The rest moved into the menu behind the screen's own title, which is
    /// where the console keeps them too: its top strip carries Open and AI
    /// and its sidebar carries the whole list. Four chips across a phone left
    /// no room for the counts, and two of them — Resolved and the AI handover
    /// queue — are places you go now and then rather than switch between all
    /// day.
    static func chips(aiQueue: Bool) -> [InboxFilter] {
        aiQueue ? [.open, .ai] : [.open]
    }
}

/// Timestamps arrive from Postgres in more than one shape — with and without
/// fractional seconds, occasionally with a space instead of `T`. Rather than
/// let one variant break an entire response, every known form is tried.
/// What `DELETE /api/account/security/sessions/:id?all=1` answers.
private struct RevokedSessions: Decodable, Sendable {
    let revoked: Int?
}

enum DateParsing {
    // `nonisolated(unsafe)` because the compiler cannot see what Apple
    // documents: date formatters are thread-safe for formatting and parsing
    // on iOS 7 and later. Nothing here mutates them after construction, so
    // sharing one instance is both safe and considerably cheaper than
    // building a formatter for every timestamp in a response.
    nonisolated(unsafe) private static let withFraction: ISO8601DateFormatter = {
        let f = ISO8601DateFormatter()
        f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return f
    }()

    nonisolated(unsafe) private static let plain: ISO8601DateFormatter = {
        let f = ISO8601DateFormatter()
        f.formatOptions = [.withInternetDateTime]
        return f
    }()

    // `DateFormatter` is itself marked `Sendable`, unlike its ISO8601
    // counterpart, so this one needs no annotation.
    private static let postgres: DateFormatter = {
        let f = DateFormatter()
        f.locale = Locale(identifier: "en_US_POSIX")
        f.timeZone = TimeZone(secondsFromGMT: 0)
        f.dateFormat = "yyyy-MM-dd HH:mm:ss.SSSSSSZZZZZ"
        return f
    }()

    static func parse(_ raw: String) -> Date? {
        if let d = withFraction.date(from: raw) { return d }
        if let d = plain.date(from: raw) { return d }
        if let d = postgres.date(from: raw) { return d }
        // Postgres writes however many fractional digits the value needs —
        // real rows in this database carry 3, 5 and 6 — and
        // ISO8601DateFormatter is documented for milliseconds. Rather than
        // depend on how tolerant it happens to be, truncate the fraction to
        // three digits and try once more. Losing sub-millisecond precision on
        // a chat timestamp costs nothing; failing to parse it drops the whole
        // response.
        if let truncated = truncatingFraction(raw), let d = withFraction.date(from: truncated) { return d }
        return nil
    }

    /// Rewrites `…:15.008353+00:00` as `…:15.008+00:00`, leaving anything
    /// without an over-long fractional part untouched.
    private static func truncatingFraction(_ raw: String) -> String? {
        guard let dot = raw.firstIndex(of: ".") else { return nil }

        let afterDot = raw.index(after: dot)
        var end = afterDot
        while end < raw.endIndex, raw[end].isNumber {
            end = raw.index(after: end)
        }

        let digitCount = raw.distance(from: afterDot, to: end)
        guard digitCount > 3 else { return nil }

        let keepUntil = raw.index(afterDot, offsetBy: 3)
        return String(raw[..<keepUntil]) + String(raw[end...])
    }
}

/// Hears the bytes of one request's body leave, for a progress ring.
private final class UploadProgress: NSObject, URLSessionTaskDelegate, Sendable {
    private let report: @Sendable (Double) -> Void

    init(_ report: @escaping @Sendable (Double) -> Void) {
        self.report = report
    }

    func urlSession(
        _ session: URLSession,
        task: URLSessionTask,
        didSendBodyData bytesSent: Int64,
        totalBytesSent: Int64,
        totalBytesExpectedToSend: Int64
    ) {
        guard totalBytesExpectedToSend > 0 else { return }
        report(min(1, Double(totalBytesSent) / Double(totalBytesExpectedToSend)))
    }
}
