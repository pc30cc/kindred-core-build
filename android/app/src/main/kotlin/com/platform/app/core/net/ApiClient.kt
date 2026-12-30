package com.platform.app.core.net

import android.os.Build
import com.platform.app.core.AppBrand
import com.platform.app.BuildConfig
import com.platform.app.core.model.SupportConversation
import com.platform.app.core.model.SupportHistory
import com.platform.app.core.model.SupportPostResult
import com.platform.app.core.model.SupportRatingResult
import com.platform.app.core.model.SupportStatus
import com.platform.app.core.model.NotificationPrefs
import com.platform.app.core.model.NotificationPrefsResponse
import com.platform.app.core.model.NotificationPrefsUpdate
import com.platform.app.core.model.Account
import com.platform.app.core.model.AccountProfile
import com.platform.app.core.model.AccountSessionsResponse
import com.platform.app.core.model.AvailabilityResponse
import com.platform.app.core.model.AvailabilityUpdate
import com.platform.app.core.model.CallChannel
import com.platform.app.core.model.CallInvitation
import com.platform.app.core.model.CallInvitationResponse
import com.platform.app.core.model.CallToken
import com.platform.app.core.model.CannedResponse
import com.platform.app.core.model.CannedResponsesResponse
import com.platform.app.core.model.ChannelInbox
import com.platform.app.core.model.ColleaguesResponse
import com.platform.app.core.model.Contact
import com.platform.app.core.model.ContactsResponse
import com.platform.app.core.model.Conversation
import com.platform.app.core.model.ConversationNote
import com.platform.app.core.model.ConversationPriority
import com.platform.app.core.model.ConversationStatus
import com.platform.app.core.model.ConversationsResponse
import com.platform.app.core.model.EmailThreadResponse
import com.platform.app.core.model.EmailThreadSummary
import com.platform.app.core.model.EmailThreadsResponse
import com.platform.app.core.model.Entitlements
import com.platform.app.core.model.ErrorResponse
import com.platform.app.core.model.GmailConnection
import com.platform.app.core.model.GmailConnectionResponse
import com.platform.app.core.model.InboxCounts
import com.platform.app.core.model.InboxFilter
import com.platform.app.core.model.LoginResponse
import com.platform.app.core.model.Message
import com.platform.app.core.model.MessagesResponse
import com.platform.app.core.model.NotesResponse
import com.platform.app.core.model.PluginCatalogResponse
import com.platform.app.core.model.MobileAppConfig
import com.platform.app.core.model.Promotions
import com.platform.app.core.model.SayNowVoice
import com.platform.app.core.model.SessionResponse
import com.platform.app.core.model.TeamCall
import com.platform.app.core.model.TeamCallAcceptance
import com.platform.app.core.model.TeamCallResponse
import com.platform.app.core.model.TeamThreadResponse
import com.platform.app.core.model.User
import com.platform.app.core.model.VisitorIntelResponse
import com.platform.app.core.model.VisitorProfile
import com.platform.app.core.model.Workspace
import com.platform.app.core.model.WorkspaceAccess
import com.platform.app.core.model.WorkspaceMember
import com.platform.app.core.model.WorkspaceMembersResponse
import com.platform.app.core.model.WorkspacesResponse
import com.platform.app.core.model.ConversationResponse
import com.platform.app.core.model.ConversationSlice
import com.platform.app.core.model.InboxPage
import com.platform.app.core.model.MessagesPage
import com.platform.app.core.model.OlderCursor
import com.platform.app.core.model.PushDeviceRegistration
import com.platform.app.core.model.PushDeviceResponse
import com.platform.app.core.model.PushDeviceUnregister
import com.platform.app.core.model.RealtimeConnect
import com.platform.app.core.model.RealtimeSubscribe
import com.platform.app.core.model.SendMessageResponse
import com.platform.app.core.model.SentMessage
import com.platform.app.core.storage.GeneratedConfig
import com.platform.app.core.storage.PlatformOrigin
import com.platform.app.core.storage.SecureStore
import io.ktor.client.HttpClient
import io.ktor.client.call.body
import io.ktor.client.engine.HttpClientEngine
import io.ktor.client.engine.okhttp.OkHttp
import io.ktor.client.plugins.HttpTimeout
import io.ktor.client.plugins.HttpTimeoutConfig
import io.ktor.client.plugins.UserAgent
import io.ktor.client.plugins.timeout
import io.ktor.client.plugins.contentnegotiation.ContentNegotiation
import io.ktor.client.plugins.logging.LogLevel
import io.ktor.client.plugins.logging.Logger
import io.ktor.client.plugins.logging.Logging
import io.ktor.client.request.HttpRequestBuilder
import io.ktor.client.request.header
import io.ktor.client.request.request
import io.ktor.client.request.prepareRequest
import io.ktor.client.request.setBody
import io.ktor.client.statement.HttpResponse
import io.ktor.client.statement.bodyAsChannel
import io.ktor.client.statement.bodyAsText
import io.ktor.client.statement.readRawBytes
import io.ktor.client.statement.request
import io.ktor.utils.io.jvm.javaio.copyTo
import io.ktor.http.ContentType
import io.ktor.http.HttpHeaders
import io.ktor.http.HttpMethod
import io.ktor.http.contentType
import io.ktor.http.isSuccess
import io.ktor.serialization.kotlinx.json.json
import kotlinx.coroutines.async
import kotlinx.coroutines.channels.BufferOverflow
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.asSharedFlow
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonPrimitive
import java.io.File
import java.io.IOException
import com.platform.app.core.model.EmailFolder
import com.platform.app.core.model.EmailFoldersResponse
import com.platform.app.core.model.EmailMailFolder
import com.platform.app.core.model.EmailDraft
import com.platform.app.core.model.EmailChanges
import com.platform.app.core.model.EmailMailbox
import com.platform.app.core.model.EmailMailboxesResponse
import com.platform.app.core.model.StagedEmailAttachment
import io.ktor.http.content.ByteArrayContent
import com.platform.app.core.model.LiveVisitor
import com.platform.app.core.model.LiveVisitorsResponse
import com.platform.app.core.model.VisitorPageHistory
import com.platform.app.core.model.StartChatResult
import com.platform.app.core.model.VisitorMapResponse
import com.platform.app.core.model.VisitorMapConfig
import com.platform.app.core.model.AnalyticsOverview
import com.platform.app.core.model.AnalyticsRows
import com.platform.app.core.model.AnalyticsPages
import com.platform.app.core.model.AnalyticsEvents
import com.platform.app.core.model.AnalyticsLiveCount
import com.platform.app.core.model.ReportReason
import com.platform.app.core.model.VisitorBlock
import com.platform.app.core.model.VisitorBlocksResponse

/**
 * Talks to the same REST API the web client uses.
 *
 * Native sessions use `Authorization: Bearer <opaque token>` — the server runs
 * the identical security flow it runs for the web's cookie session and simply
 * returns the token in the login response body instead
 * (`server/lib/sessionTransport.ts`).
 *
 * iOS makes this an `actor`; the Kotlin equivalent is a [Mutex] around the two
 * pieces of mutable state, the token and the origin. Requests themselves are
 * not serialised — only reads and writes of those two.
 */
class ApiClient(
    private val store: SecureStore,
    private val origins: PlatformOrigin = PlatformOrigin(store),
    /** What carries the requests; a test passes its own. */
    engine: HttpClientEngine = OkHttp.create(),
) : ServerApi {

    private val json = Json {
        ignoreUnknownKeys = true
        explicitNulls = false
        coerceInputValues = true
    }

    private val http = HttpClient(engine) {
        expectSuccess = false
        // The server keeps this with the session, and Settings → Security
        // names the row by it: without a name of our own it would be the
        // HTTP library's, which says neither the app nor the phone.
        install(UserAgent) { agent = appUserAgent(Build.VERSION.RELEASE) }
        install(ContentNegotiation) { json(json) }

        /**
         * What the app actually said and what actually came back — in the
         * debug build only.
         *
         * Some faults only the traffic shows: a field that a serializer
         * setting silently drops is invisible in the Kotlin — the code says
         * `client = "mobile"` and the wire does not.
         *
         * `BuildConfig.DEBUG` is a compile-time constant, so R8 folds this
         * branch away and the shipped app neither logs nor carries the
         * plugin. Headers are logged but `Authorization` is redacted — a
         * session token in logcat is a session token any app on the device
         * can read — and bodies are not logged at all.
         */
        if (BuildConfig.DEBUG) {
            install(Logging) {
                logger = object : Logger {
                    override fun log(message: String) {
                        android.util.Log.d(LOG_TAG, message)
                    }
                }
                // Headers, not bodies. A body is a visitor's message, a
                // customer's email, a contact's address — none of which may
                // sit in logcat, debug build or not. The URL, the method and
                // the status are what tell a request that went from one that
                // did not, which is what this log is for.
                level = LogLevel.HEADERS
                sanitizeHeader { name -> name.equals(HttpHeaders.Authorization, ignoreCase = true) }
                // Auth is not logged AT ALL, and the reason is the request
                // body rather than the response. Should the level ever be
                // raised to `ALL`, that writes bodies, and the body of a
                // sign-in is somebody's password in plain
                // text — in logcat, which every app with READ_LOGS and anyone
                // holding the phone over adb can read. Redacting the
                // Authorization header covers the token and does nothing at
                // all about the password that earned it.
                //
                // Realtime, push and call tokens are left out for the same
                // reason: those bodies ARE tokens — Centrifugo connection and
                // subscription tokens and the call token coming back, the FCM
                // token going out.
                // A URL is logged whole, so a search typed into the canned
                // replies or the mailbox — a customer's name, an order
                // number — would sit in logcat as plainly as a body would.
                filter { request ->
                    val url = request.url.buildString()
                    UNLOGGED_PATHS.none { url.contains(it) } &&
                        UNLOGGED_PARAMS.none { request.url.parameters.contains(it) }
                }
            }
        }
        install(HttpTimeout) {
            // A hung request is worse than a failed one: the operator is left
            // staring at a spinner. Fail fast enough to show a retry.
            requestTimeoutMillis = 20_000
            connectTimeoutMillis = 20_000
            socketTimeoutMillis = 60_000
        }
    }

    private val lock = Mutex()
    /** Held in memory so the Keystore is not read on every single request. */
    private var token: String? = null
    private var tokenLoaded = false
    private var baseUrl: String? = null

    // MARK: - Session lifecycle

    private suspend fun currentToken(): String? = lock.withLock {
        if (!tokenLoaded) {
            token = store.readToken()
            tokenLoaded = true
        }
        token
    }

    private suspend fun setToken(value: String?) {
        lock.withLock {
            token = value
            tokenLoaded = true
        }
        store.writeToken(value)
    }

    override suspend fun hasToken(): Boolean = currentToken() != null

    private val _sessionLost = MutableSharedFlow<Unit>(extraBufferCapacity = 1, onBufferOverflow = BufferOverflow.DROP_OLDEST)
    override val sessionLost: Flow<Unit> = _sessionLost.asSharedFlow()

    /**
     * A 401 to the token still in hand. One sent with a token since replaced
     * — a request from before a sign-out and a new sign-in — says nothing
     * about the session there is now.
     */
    private suspend fun reportIfCurrent(response: HttpResponse) {
        val sent = response.request.headers[HttpHeaders.Authorization] ?: return
        val now = currentToken() ?: return
        if (sent == "Bearer $now") _sessionLost.tryEmit(Unit)
    }

    private suspend fun origin(): String = lock.withLock {
        baseUrl ?: origins.current().also { baseUrl = it }
    }

    // MARK: - Where the platform lives

    @Serializable
    private data class PlatformOrigins(
        val apiBaseUrl: String? = null,
        val appBaseUrl: String? = null,
        val publicBaseUrl: String? = null,
        /** The brand's own site (Branding → Domains → canonical), the landing page rather than the panel. */
        val canonicalBaseUrl: String? = null,
        val helpCenterUrl: String? = null,
    ) {
        private fun https(raw: String?) = raw?.takeIf { it.startsWith("https://") }
        val api: String? get() = https(apiBaseUrl)
        /** The web panel's origin. */
        val panel: String? get() = https(appBaseUrl)
        /**
         * The brand's site. Never the public address in its place: before
         * sign-in that can be the panel's own host, whose pages need an
         * account (the iOS app's `PlatformOrigins.site`).
         */
        val site: String? get() = https(canonicalBaseUrl)
    }

    /**
     * Asks the platform where it lives and moves there if the answer differs.
     *
     * The retry is the important part. If the origin we remembered has gone
     * dark — a domain typed wrong in Super Admin, a certificate that lapsed —
     * we ask the value compiled into the build instead, and move back to it
     * once IT answers. Without that, one bad edit would brick every installed
     * copy until the store shipped a new one.
     *
     * Forgotten only once the fallback has answered. A phone in a lift cannot
     * reach either host; forgetting sooner would drop a perfectly good origin
     * on every cold start without signal — then sign in against the compiled
     * one.
     */
    override suspend fun refreshOrigin() {
        val asked = origin()
        askOrigins(asked)?.let { return adopt(it) }
        if (!origins.isStored()) return
        val fallback = GeneratedConfig.API_BASE_URL
        val found = askOrigins(fallback) ?: return
        origins.forget()
        lock.withLock { baseUrl = fallback }
        adopt(found, silent = asked)
    }

    override suspend fun panelOrigin(): String? = runCatching { origins.panel() }.getOrNull()

    override suspend fun siteOrigin(): String? = runCatching { origins.site() }.getOrNull()

    /**
     * Takes the links [found] names, and moves to its API once that address
     * has answered this phone itself. The platform can go on naming one that
     * does not: moving there would leave the address that works, now and at
     * every launch after. [silent] is an address this refresh has already
     * asked in vain, not asked a second time.
     */
    private suspend fun adopt(found: PlatformOrigins, silent: String? = null) {
        // Where the links point, kept whatever happens to the API below:
        // the panel (the lock card's billing page) and the brand's site (the
        // sign-in screen's website link). Each only if this build may use it.
        runCatching { origins.rememberLinks(panel = found.panel, site = found.site) }
        val api = found.api ?: return
        // RESPOK moves only within respok.app, whatever its platform says;
        // anything else, it keeps the origin it has (PlatformOrigin.adoptable).
        if (!PlatformOrigin.adoptable(api)) return
        if (api == origin()) return
        if (api == silent || askOrigins(api) == null) return
        origins.remember(api)
        lock.withLock { baseUrl = api }
    }

    /**
     * Deliberately its own request rather than going through [build]: it runs
     * before there is a session, it must not be treated as a failure worth
     * showing, and it has to be able to ask a host we are about to stop
     * trusting. Null is "no answer", whatever the reason; a screen going away
     * is not one of those and goes on up.
     */
    private suspend fun askOrigins(at: String): PlatformOrigins? = try {
        val response = http.request("$at/api/platform/origins") {
            method = HttpMethod.Get
            header("Accept", "application/json")
            // A few hundred bytes, asked at every launch: on a connection
            // that hangs rather than fails, the client-wide 20 seconds would
            // be how long a signed-out launch waits to learn nothing. The
            // address in hand serves until a later launch hears back.
            timeout {
                requestTimeoutMillis = ORIGIN_TIMEOUT_MS
                connectTimeoutMillis = ORIGIN_TIMEOUT_MS
                socketTimeoutMillis = ORIGIN_TIMEOUT_MS
            }
        }
        if (response.status.isSuccess()) json.decodeFromString<PlatformOrigins>(response.bodyAsText()) else null
    } catch (e: kotlinx.coroutines.CancellationException) {
        throw e
    } catch (_: Throwable) {
        null
    }

    // MARK: - Request plumbing

    private suspend fun url(path: String, query: List<Pair<String, String>>): String = buildString {
        append(origin().trimEnd('/'))
        append(path)
        if (query.isNotEmpty()) {
            append('?')
            append(queryString(query))
        }
    }

    private suspend fun HttpRequestBuilder.standard(
        method: HttpMethod,
        body: Any?,
        headers: Map<String, String>,
        transfer: Boolean = false,
        waitMs: Long? = null,
    ) {
        this.method = method
        if (transfer) longTransfer()
        // The answer comes in one piece at the end, so the limit on silence
        // moves with the limit on the whole.
        waitMs?.let {
            timeout {
                requestTimeoutMillis = it
                socketTimeoutMillis = it
            }
        }
        header("Accept", "application/json")
        // The same thing `LoginBody.client` says, said again where a
        // serializer cannot drop it. `server/routes/auth.ts` accepts
        // either signal, and one of them living in a header means a
        // change to the JSON settings can never silently turn this
        // app into a cookie client.
        header("X-Client-Platform", "android")
        currentTokenHeader(this)
        headers.forEach { (name, value) -> header(name, value) }
        if (body != null) {
            contentType(ContentType.Application.Json)
            setBody(body)
        }
    }

    private suspend fun build(
        method: HttpMethod,
        path: String,
        query: List<Pair<String, String>> = emptyList(),
        body: Any? = null,
        headers: Map<String, String> = emptyMap(),
        transfer: Boolean = false,
        waitMs: Long? = null,
    ): HttpResponse {
        val url = url(path, query)
        return try {
            http.request(url) { standard(method, body, headers, transfer, waitMs) }
        } catch (t: Throwable) {
            // Cancellation is the caller going away, not the network failing
            // — wrapping it would turn a closed screen into an error message.
            if (t is kotlinx.coroutines.CancellationException) throw t
            throw ApiError.Transport(t)
        }
    }

    /**
     * A file going up or coming down: no cap on the whole request, only on
     * silence. The 20 seconds that suit a JSON call would cut a 10 MB video
     * off half-way on a phone connection — every time, with the same error,
     * so a retry could never succeed. A stalled socket still fails after the
     * minute [HttpTimeout] gives it.
     */
    private fun HttpRequestBuilder.longTransfer() {
        timeout { requestTimeoutMillis = HttpTimeoutConfig.INFINITE_TIMEOUT_MS }
    }

    private suspend fun currentTokenHeader(builder: HttpRequestBuilder) {
        currentToken()?.let { builder.header("Authorization", "Bearer $it") }
    }

    private suspend fun HttpResponse.orThrow(): HttpResponse {
        if (status.isSuccess()) return this
        // Only 401 means "this session is void". A 403 means the session is
        // fine and this particular thing is not allowed — treating the two the
        // same would sign an operator out of the whole app because one
        // endpoint refused them.
        if (status.value == 401) {
            reportIfCurrent(this)
            throw ApiError.Unauthorized
        }
        val message = runCatching { json.decodeFromString<ErrorResponse>(bodyAsText()).error }.getOrNull()
        throw ApiError.Server(status.value, message)
    }

    private suspend inline fun <reified T> HttpResponse.decode(): T {
        orThrow()
        return try {
            body<T>()
        } catch (e: kotlinx.coroutines.CancellationException) {
            // A screen that went away is not an answer the app failed to read.
            throw e
        } catch (t: Throwable) {
            throw ApiError.Decoding(t)
        }
    }

    // MARK: - Auth

    @Serializable
    private data class LoginBody(
        val email: String,
        val password: String,
        /**
         * Asks the server for a Bearer-transport session instead of a cookie.
         *
         * NO DEFAULT VALUE, and that is the whole point. `encodeDefaults` is
         * false — kotlinx's default — so a property that equals its declared
         * default is left out of the JSON entirely. Written as
         * `val client: String = "mobile"` this field is never sent.
         *
         * `server/routes/auth.ts` reads it to decide `isMobileClient`, and
         * puts `sessionToken` in the response body only for a mobile client.
         * Without it the login SUCCEEDS, returns a user, sets a cookie this
         * app cannot use, and omits the token — which reaches here as "the
         * server's answer couldn't be read".
         */
        val client: String,
    )

    override suspend fun logIn(email: String, password: String): User {
        val result: LoginResponse =
            build(
                HttpMethod.Post,
                "/api/auth/login",
                body = LoginBody(email, password, client = "mobile"),
            ).decode()
        val sessionToken = result.sessionToken
        val user = result.user
        if (sessionToken == null || user == null) throw ApiError.Decoding()
        setToken(sessionToken)
        return user
    }

    /** Confirms the stored token still names a live session. */
    override suspend fun currentUser(): User {
        if (currentToken() == null) throw ApiError.Unauthorized
        val result: SessionResponse = build(HttpMethod.Get, "/api/auth/session").decode()
        return result.user ?: throw ApiError.Unauthorized
    }

    /**
     * Only a confirmed server-side revocation clears the token. A network
     * failure here proves nothing, so the caller stays signed in and can retry
     * — clearing locally would show a signed-out UI while a usable session
     * still existed on the server.
     */
    override suspend fun logOut() {
        build(HttpMethod.Post, "/api/auth/logout").orThrow()
        setToken(null)
    }

    override suspend fun discardSession() = setToken(null)

    @Serializable
    private data class ResetBody(val email: String, val locale: String)

    /**
     * Asks the server to email a reset link.
     *
     * The response is deliberately not inspected for whether the address
     * exists: the endpoint answers the same either way so that it cannot be
     * used to discover which addresses have accounts, and the UI must not undo
     * that by reporting a difference.
     */
    override suspend fun requestPasswordReset(email: String, locale: String) {
        build(HttpMethod.Post, "/api/auth-email/send-reset", body = ResetBody(email, locale)).orThrow()
    }

    // MARK: - Workspaces and conversations

    override suspend fun workspaces(): List<Workspace> =
        build(HttpMethod.Get, "/api/workspaces").decode<WorkspacesResponse>().workspaces

    /**
     * The query that names one queue.
     *
     * `needs_human`, in snake case, is what `listQuerySchema` reads. zod
     * drops `needsHuman` as an unknown key, and the Needs-human queue would
     * silently answer with the whole open queue.
     */
    private fun inboxQuery(workspaceId: String, filter: InboxFilter): List<Pair<String, String>> = buildList {
        add("workspace_id" to workspaceId)
        add("queue" to filter.queue)
        filter.status?.let { add("status" to it) }
        if (filter.needsHumanOnly) add("needs_human" to "true")
    }

    override suspend fun conversations(workspaceId: String, filter: InboxFilter): List<Conversation> =
        build(HttpMethod.Get, "/api/conversations", inboxQuery(workspaceId, filter))
            .decode<ConversationsResponse>().conversations

    override suspend fun inboxPage(workspaceId: String, filter: InboxFilter, etag: String?): InboxPage {
        val response = build(
            HttpMethod.Get,
            "/api/conversations",
            inboxQuery(workspaceId, filter),
            headers = etag?.let { mapOf(HttpHeaders.IfNoneMatch to it) }.orEmpty(),
        )
        // No HTTP cache is installed, so a 304 reaches here as itself rather
        // than being answered from a stored copy — the stored copy is Room.
        if (response.status.value == 304) return InboxPage.NotModified
        val etagOut = response.headers[HttpHeaders.ETag]
        return InboxPage.Changed(response.decode<ConversationsResponse>().conversations, etagOut)
    }

    override suspend fun conversationsByIds(
        workspaceId: String,
        ids: List<String>,
        filter: InboxFilter?,
    ): ConversationSlice {
        val wanted = ids.filter { it.isNotBlank() }.distinct().take(IDS_LIMIT)
        if (wanted.isEmpty()) return ConversationSlice(emptyList())
        if (filter == null) {
            return ConversationSlice(wanted.mapNotNull { conversation(workspaceId, it) })
        }
        val query = inboxQuery(workspaceId, filter) + ("ids" to wanted.joinToString(","))
        val response = build(HttpMethod.Get, "/api/conversations", query).decode<ConversationsResponse>()
        val set = wanted.toSet()
        val rows = response.conversations.filter { it.id in set }
        // No echo: an older server ignores `ids` and sends the whole queue.
        return if (response.ids != null) ConversationSlice(rows) else ConversationSlice(rows, response.conversations)
    }

    override suspend fun conversation(workspaceId: String, conversationId: String): Conversation? {
        try {
            return build(
                HttpMethod.Get,
                "/api/conversations/${conversationId.urlPath()}",
                listOf("workspace_id" to workspaceId),
            ).decode<ConversationResponse>().conversation
        } catch (e: ApiError.Server) {
            if (e.status != 404) throw e
            // The route's own "no such conversation" is an answer.
            if (e.serverMessage == "conversation_not_found") return null
        }
        // Any other 404 is a server without the by-id route. Look through
        // the queues instead — the whole of each, which is why this is only
        // the fallback, reached from a notification tap on an old server.
        for (queue in listOf(null, "automated", "spam")) {
            val query = buildList {
                add("workspace_id" to workspaceId)
                queue?.let { add("queue" to it) }
                if (queue == null) add("status" to "all")
            }
            build(HttpMethod.Get, "/api/conversations", query)
                .decode<ConversationsResponse>().conversations
                .firstOrNull { it.id == conversationId }
                ?.let { return it }
        }
        return null
    }

    override suspend fun messages(conversationId: String): List<Message> =
        build(HttpMethod.Get, "/api/conversations/${conversationId.urlPath()}/messages")
            .decode<MessagesResponse>().messages

    override suspend fun messagesPage(conversationId: String, cursor: String?): MessagesPage =
        build(
            HttpMethod.Get,
            "/api/conversations/${conversationId.urlPath()}/messages",
            cursor?.takeIf { it.isNotBlank() }?.let { listOf("since" to it) }.orEmpty(),
        ).decode()

    override suspend fun messagesPage(
        conversationId: String,
        cursor: String?,
        limit: Int?,
        before: OlderCursor?,
    ): MessagesPage =
        build(
            HttpMethod.Get,
            "/api/conversations/${conversationId.urlPath()}/messages",
            messagesPageQuery(cursor, limit, before),
        ).decode()

    @Serializable
    private data class SendBody(
        val conversation_id: String,
        val workspace_id: String,
        val body: String,
        /**
         * The server collapses a replay of the same key instead of sending
         * twice, which is what makes a retry safe. Must be 8–64 characters.
         */
        val client_message_id: String,
        /**
         * Set when the message carries a file. The server requires a body or
         * an attachment, so a file with no caption sends an empty body.
         */
        val attachment_id: String? = null,
    )

    override suspend fun send(
        body: String,
        conversationId: String,
        workspaceId: String,
        clientMessageId: String,
        attachmentId: String?,
    ) {
        sendMessage(body, conversationId, workspaceId, clientMessageId, attachmentId)
    }

    override suspend fun sendMessage(
        body: String,
        conversationId: String,
        workspaceId: String,
        clientMessageId: String,
        attachmentId: String?,
    ): SentMessage? =
        build(
            HttpMethod.Post,
            "/api/conversations/send-message",
            body = SendBody(conversationId, workspaceId, body, clientMessageId, attachmentId),
        ).decode<SendMessageResponse>().message

    /**
     * Takes no body: the route authorises against the conversation's own
     * `workspace_id`, so a client-supplied one could only ever disagree.
     */
    override suspend fun markSeen(conversationId: String) {
        build(HttpMethod.Post, "/api/conversations/${conversationId.urlPath()}/seen").orThrow()
    }

    @Serializable
    private data class StatusBody(val workspace_id: String, val status: String)

    override suspend fun setStatus(status: ConversationStatus, conversationId: String, workspaceId: String) {
        build(
            HttpMethod.Patch,
            "/api/conversations/${conversationId.urlPath()}",
            body = StatusBody(workspaceId, status.wire),
        ).orThrow()
    }

    override suspend fun inboxCounts(workspaceId: String, scope: String): InboxCounts =
        build(
            HttpMethod.Get,
            "/api/conversations/inbox-tab-counts",
            listOf("workspace_id" to workspaceId, "scope" to scope),
        ).decode()

    override suspend fun contacts(workspaceId: String): List<Contact> =
        build(HttpMethod.Get, "/api/contacts", listOf("workspace_id" to workspaceId))
            .decode<ContactsResponse>().contacts

    override suspend fun entitlements(workspaceId: String): Entitlements =
        build(HttpMethod.Get, "/api/plans/workspace/${workspaceId.urlPath()}/effective").decode()

    override suspend fun workspaceAccess(workspaceId: String): WorkspaceAccess = coroutineScope {
        val query = listOf("workspaceId" to workspaceId)
        val role = async { side { build(HttpMethod.Get, "/api/workspaces/${workspaceId.urlPath()}/role").decode<JsonElement>() } }
        val ai = async { side { build(HttpMethod.Get, "/api/ai-agent/capabilities", query).decode<JsonElement>() } }
        val calls = async { side { build(HttpMethod.Get, "/api/call-center/capabilities", query).decode<JsonElement>() } }
        WorkspaceAccess.from(role.await(), ai.await(), calls.await())
    }

    /** A side request: its failure is an unknown value, except a lost session. */
    private suspend fun side(call: suspend () -> JsonElement): JsonElement? =
        try {
            call()
        } catch (e: ApiError) {
            if (e.isAuthFailure) throw e
            null
        }

    override suspend fun account(): Account =
        build(HttpMethod.Get, "/api/account/me").decode()

    // MARK: - Conversation actions

    @Serializable
    // No default, for the reason spelled out on `LoginBody.client`: one here
    // would never be serialised. This one happens to be harmless — the server
    // also defaults `assign_to_me` to true — but the code would read as
    // though a value is sent when none is.
    private data class TakeOverBody(val workspaceId: String, val assign_to_me: Boolean)

    override suspend fun takeOverConversation(conversationId: String, workspaceId: String) {
        val id = conversationId.urlPath()
        val body = TakeOverBody(workspaceId, assign_to_me = true)
        try {
            build(HttpMethod.Post, "/api/conversations/$id/take-over", body = body).orThrow()
        } catch (e: ApiError.Server) {
            // The endpoint moved and both spellings are live on different
            // deployments. A client that knows only the new one breaks on an
            // older server for no reason the operator could understand. The
            // route's own "no such conversation" is an answer, not a sign of
            // an older server; asking again elsewhere would only hide it.
            if (e.status != 404 || e.serverMessage == "conversation_not_found") throw e
            build(HttpMethod.Post, "/api/ai-agent/conversations/$id/take-over", body = body).orThrow()
        }
    }

    @Serializable
    private data class SpamBody(val workspace_id: String, val conversation_id: String)

    override suspend fun setSpam(spam: Boolean, conversationId: String, workspaceId: String) {
        val path = if (spam) "/api/conversations/spam" else "/api/conversations/not-spam"
        build(HttpMethod.Post, path, body = SpamBody(workspaceId, conversationId)).orThrow()
    }

    @Serializable
    private data class BlockBody(val workspace_id: String, val conversation_id: String, val with_ip: Boolean)

    override suspend fun blockVisitor(conversationId: String, workspaceId: String, withIp: Boolean) {
        build(HttpMethod.Post, "/api/visitor-blocks/block", body = BlockBody(workspaceId, conversationId, withIp)).orThrow()
    }

    override suspend fun unblockVisitor(conversationId: String, workspaceId: String) {
        build(HttpMethod.Post, "/api/visitor-blocks/unblock", body = SpamBody(workspaceId, conversationId)).orThrow()
    }

    @Serializable
    private data class RemoveBlockBody(val workspace_id: String, val block_id: String)

    override suspend fun removeVisitorBlock(blockId: String, workspaceId: String) {
        build(HttpMethod.Post, "/api/visitor-blocks/unblock", body = RemoveBlockBody(workspaceId, blockId)).orThrow()
    }

    override suspend fun visitorBlocks(workspaceId: String): List<VisitorBlock> =
        build(HttpMethod.Get, "/api/visitor-blocks", listOf("workspace_id" to workspaceId))
            .decode<VisitorBlocksResponse>().blocks

    @Serializable
    private data class ReportBody(
        val workspace_id: String,
        val conversation_id: String,
        val reason: String,
        val note: String? = null,
        val locale: String,
    )

    override suspend fun reportVisitor(
        conversationId: String,
        workspaceId: String,
        reason: ReportReason,
        note: String?,
        locale: String,
    ) {
        val body = ReportBody(workspaceId, conversationId, reason.wire, note?.trim()?.takeIf { it.isNotEmpty() }, locale)
        build(HttpMethod.Post, "/api/visitor-blocks/report", body = body).orThrow()
    }

    @Serializable
    private data class ClaimBody(val workspace_id: String)

    override suspend fun claim(conversationId: String, workspaceId: String) {
        build(
            HttpMethod.Post,
            "/api/conversations/${conversationId.urlPath()}/claim",
            body = ClaimBody(workspaceId),
        ).orThrow()
    }

    @Serializable
    private data class SayNowBody(
        val body: String,
        val attribution: String,
        /** One dictation's id: repeated, it is answered with the message already delivered. */
        val client_message_id: String,
    )

    override suspend fun aiSayNow(conversationId: String, body: String, voice: SayNowVoice, clientMessageId: String) {
        build(
            HttpMethod.Post,
            "/api/ai-agent/conversations/${conversationId.urlPath()}/ai-say-now",
            // The server's field is `attribution`; the app calls it a voice,
            // and renaming the wire format to match would be a server change
            // for the sake of a label.
            body = SayNowBody(body, voice.wireValue, clientMessageId),
            waitMs = SAY_NOW_TIMEOUT_MS,
        ).orThrow()
    }

    @Serializable
    private data class ConversationPatch(
        val workspace_id: String,
        val status: String? = null,
        val priority: String? = null,
        /**
         * A [JsonElement], not a `String?`, because "nobody" and "unchanged"
         * are different requests and a Kotlin null can only say one of them:
         * with `explicitNulls` off a null field is left out, which the server
         * reads as "leave the assignee alone". Unassign sends [JsonNull].
         */
        val assigned_to: JsonElement? = null,
        val tags: List<String>? = null,
    )

    override suspend fun updateConversation(
        conversationId: String,
        workspaceId: String,
        status: ConversationStatus?,
        priority: ConversationPriority?,
        assignedTo: Assignee?,
        tags: List<String>?,
    ) {
        build(
            HttpMethod.Patch,
            "/api/conversations/${conversationId.urlPath()}",
            body = ConversationPatch(
                workspace_id = workspaceId,
                status = status?.wire,
                priority = priority?.wire,
                assigned_to = when (assignedTo) {
                    is Assignee.To -> JsonPrimitive(assignedTo.userId)
                    // A literal `null` on the wire: unassign. A Kotlin null
                    // is dropped by the encoder with the other unset fields,
                    // so "Unassign" would send nothing and the conversation
                    // would stay with whoever has it.
                    Assignee.Nobody -> JsonNull
                    // Omitted: the caller is not changing the assignee.
                    null -> null
                },
                tags = tags,
            ),
        ).orThrow()
    }

    // MARK: - Attachments

    @Serializable
    private data class AttachmentInitBody(
        val workspace_id: String,
        val conversation_id: String?,
        val file_name: String,
        val mime_type: String,
        val size_bytes: Int,
    )

    @Serializable
    private data class AttachmentInitResponse(@SerialName("attachment_id") val attachmentId: String)

    @Serializable
    private data class AttachmentUploadBody(val workspace_id: String, val data: String)

    override suspend fun uploadAttachment(
        conversationId: String?,
        workspaceId: String,
        fileName: String,
        mimeType: String,
        bytes: ByteArray,
    ): String {
        // Init first: it records the row and checks the plan's size limit
        // before a byte is sent, which is the difference between a rejected
        // upload and a wasted one on a phone connection.
        val attachmentId = build(
            HttpMethod.Post,
            "/api/conversation-attachments/init",
            body = AttachmentInitBody(
                workspace_id = workspaceId,
                conversation_id = conversationId,
                file_name = fileName,
                mime_type = mimeType,
                size_bytes = bytes.size,
            ),
        ).decode<AttachmentInitResponse>().attachmentId

        build(
            HttpMethod.Post,
            "/api/conversation-attachments/${attachmentId.urlPath()}/upload",
            body = AttachmentUploadBody(
                workspace_id = workspaceId,
                data = android.util.Base64.encodeToString(bytes, android.util.Base64.NO_WRAP),
            ),
            transfer = true,
        ).orThrow()
        return attachmentId
    }

    override suspend fun attachmentData(id: String): ByteArray =
        build(HttpMethod.Get, "/api/conversation-attachments/${id.urlPath()}/file", transfer = true)
            .orThrow()
            .readRawBytes()

    /**
     * Streams to [target] rather than through a `ByteArray`: a video is read
     * in 8 KB pieces straight to disk, and the heap never holds more than one
     * of them. The caller owns [target] — a temporary file it renames into
     * place only once this returns.
     */
    override suspend fun downloadAttachment(id: String, target: File) {
        val url = url("/api/conversation-attachments/${id.urlPath()}/file", emptyList())
        try {
            http.prepareRequest(url) { standard(HttpMethod.Get, null, emptyMap(), transfer = true) }.execute { response ->
                response.orThrow()
                target.outputStream().use { out -> response.bodyAsChannel().copyTo(out) }
            }
        } catch (e: ApiError) {
            throw e
        } catch (e: kotlinx.coroutines.CancellationException) {
            throw e
        } catch (e: IOException) {
            // A full disk is also an IOException; the caller tells the two
            // apart by whether the target is writable at all.
            throw ApiError.Transport(e)
        } catch (t: Throwable) {
            throw ApiError.Transport(t)
        }
    }

    // MARK: - Canned responses

    override suspend fun cannedResponses(
        workspaceId: String,
        locale: String,
        query: String,
    ): List<CannedResponse> {
        val items = buildList {
            add("workspace_id" to workspaceId)
            add("locale" to locale)
            add("limit" to "50")
            query.trim().takeIf { it.isNotEmpty() }?.let { add("q" to it) }
        }
        return build(HttpMethod.Get, "/api/canned-responses", items)
            .decode<CannedResponsesResponse>().items
    }

    @Serializable
    private data class TrackUseBody(val workspace_id: String)

    override suspend fun trackCannedResponseUse(id: String, workspaceId: String) {
        build(
            HttpMethod.Post,
            "/api/canned-responses/${id.urlPath()}/track-use",
            body = TrackUseBody(workspaceId),
        ).orThrow()
    }

    // MARK: - Notes

    override suspend fun notes(conversationId: String, workspaceId: String): List<ConversationNote> =
        build(
            HttpMethod.Get,
            "/api/conversations/${conversationId.urlPath()}/notes",
            listOf("workspace_id" to workspaceId),
        ).decode<NotesResponse>().notes

    @Serializable
    private data class NoteBody(val workspace_id: String, val body: String)

    override suspend fun addNote(conversationId: String, workspaceId: String, body: String) {
        build(
            HttpMethod.Post,
            "/api/conversations/${conversationId.urlPath()}/notes",
            body = NoteBody(workspaceId, body),
        ).orThrow()
    }

    override suspend fun deleteNote(conversationId: String, workspaceId: String, noteId: String) {
        build(
            HttpMethod.Delete,
            "/api/conversations/${conversationId.urlPath()}/notes/${noteId.urlPath()}",
            listOf("workspace_id" to workspaceId),
        ).orThrow()
    }

    // MARK: - People

    override suspend fun workspaceMembers(workspaceId: String): List<WorkspaceMember> =
        build(
            HttpMethod.Get,
            "/api/workspace-members",
            // This route spells it `workspaceId`; most of the others use
            // `workspace_id`. Matching the server is what matters.
            listOf("workspaceId" to workspaceId),
        ).decode<WorkspaceMembersResponse>().members

    @Serializable
    private data class VisitorIntelBody(
        val workspace_id: String,
        val conversation_ids: List<String>? = null,
        val contact_ids: List<String>? = null,
    )

    override suspend fun visitorIntelByConversation(
        workspaceId: String,
        conversationIds: List<String>,
    ): Map<String, VisitorProfile> {
        val ids = conversationIds.filter { it.isNotEmpty() }.distinct().take(BATCH_LIMIT)
        if (ids.isEmpty()) return emptyMap()
        return build(
            HttpMethod.Post,
            "/api/visitor-intel/network/batch",
            body = VisitorIntelBody(workspace_id = workspaceId, conversation_ids = ids),
        ).decode<VisitorIntelResponse>().byConversation.orEmpty()
    }

    override suspend fun visitorIntelByContact(
        workspaceId: String,
        contactIds: List<String>,
    ): Map<String, VisitorProfile> {
        val ids = contactIds.filter { it.isNotEmpty() }.distinct().take(BATCH_LIMIT)
        if (ids.isEmpty()) return emptyMap()
        return build(
            HttpMethod.Post,
            "/api/visitor-intel/network/batch",
            body = VisitorIntelBody(workspace_id = workspaceId, contact_ids = ids),
        ).decode<VisitorIntelResponse>().byContact.orEmpty()
    }

    // MARK: - Team chat

    override suspend fun colleagues(workspaceId: String): ColleaguesResponse =
        build(HttpMethod.Get, "/api/team-chat/colleagues", listOf("workspace_id" to workspaceId))
            .decode()

    // MARK: - Platform support

    override suspend fun supportStatus(): SupportStatus =
        build(HttpMethod.Get, "/api/platform-support/status").decode()

    override suspend fun supportHistory(): SupportHistory =
        build(HttpMethod.Get, "/api/platform-support/history").decode()

    @Serializable
    private data class SupportMessageBody(
        val body: String,
        val clientMessageId: String,
        /** The active conversation written to; null starts a new one. */
        val conversationId: String? = null,
        val workspaceId: String? = null,
    )

    override suspend fun sendSupportMessage(
        body: String,
        clientMessageId: String,
        conversationId: String?,
        workspaceId: String?,
    ): SupportPostResult =
        build(
            HttpMethod.Post,
            "/api/platform-support/messages",
            body = SupportMessageBody(body, clientMessageId, conversationId, workspaceId),
        ).decode()

    @Serializable
    private data class SupportAttachmentBody(
        val fileName: String,
        val mimeType: String,
        /** The bytes in base64; the server takes up to 2 MB of them. */
        val data: String,
        val clientMessageId: String,
        val conversationId: String? = null,
        val workspaceId: String? = null,
    )

    override suspend fun sendSupportAttachment(
        fileName: String,
        mimeType: String,
        bytes: ByteArray,
        clientMessageId: String,
        conversationId: String?,
        workspaceId: String?,
    ): SupportPostResult =
        build(
            HttpMethod.Post,
            "/api/platform-support/attachments",
            body = SupportAttachmentBody(
                fileName = fileName,
                mimeType = mimeType,
                data = android.util.Base64.encodeToString(bytes, android.util.Base64.NO_WRAP),
                clientMessageId = clientMessageId,
                conversationId = conversationId,
                workspaceId = workspaceId,
            ),
            transfer = true,
        ).decode()

    override suspend fun supportAttachmentData(id: String): ByteArray =
        build(HttpMethod.Get, "/api/platform-support/attachments/${id.urlPath()}", transfer = true)
            .orThrow()
            .readRawBytes()

    @Serializable
    private data class SupportRatingBody(val score: Int, val comment: String? = null)

    override suspend fun rateSupportConversation(conversationId: String, score: Int, comment: String?): SupportConversation =
        build(
            HttpMethod.Post,
            "/api/platform-support/conversations/${conversationId.urlPath()}/rating",
            body = SupportRatingBody(score, comment),
        ).decode<SupportRatingResult>().conversation

    override suspend fun markSupportRead() {
        build(HttpMethod.Post, "/api/platform-support/read").orThrow()
    }

    override suspend fun teamThread(workspaceId: String, peerId: String): TeamThreadResponse =
        build(
            HttpMethod.Get,
            "/api/team-chat/thread",
            listOf("workspace_id" to workspaceId, "peer_id" to peerId),
        ).decode()

    @Serializable
    private data class TeamMessageBody(
        val workspace_id: String,
        val recipient_id: String,
        val body: String,
        val client_message_id: String,
        val attachment_id: String? = null,
    )

    override suspend fun sendTeamMessage(
        workspaceId: String,
        recipientId: String,
        body: String,
        clientMessageId: String,
        attachmentId: String?,
    ) {
        build(
            HttpMethod.Post,
            "/api/team-chat/messages",
            body = TeamMessageBody(workspaceId, recipientId, body, clientMessageId, attachmentId),
        ).orThrow()
    }

    @Serializable
    private data class TeamReadBody(val workspace_id: String, val peer_id: String)

    override suspend fun markTeamThreadRead(workspaceId: String, peerId: String) {
        build(
            HttpMethod.Post,
            "/api/team-chat/read",
            body = TeamReadBody(workspaceId, peerId),
        ).orThrow()
    }

    // MARK: - Channels and email

    override suspend fun channelInboxes(workspaceId: String): List<ChannelInbox> =
        build(HttpMethod.Get, "/api/plugins/catalog", listOf("workspace_id" to workspaceId))
            .decode<PluginCatalogResponse>()
            .items.orEmpty()
            .filter { it.isUsableInbox }
            .mapNotNull { it.slug }
            .map(::ChannelInbox)

    override suspend fun emailThreads(workspaceId: String, search: String?): List<EmailThreadSummary> {
        val query = buildList {
            add("limit" to "50")
            search?.takeIf { it.isNotEmpty() }?.let { add("q" to it) }
        }
        return build(HttpMethod.Get, "/api/email-inbox/${workspaceId.urlPath()}/threads", query)
            .decode<EmailThreadsResponse>().threads
    }

    /** `?provider=` naming the mailbox, when the call is about a particular one. */
    private fun mailboxQuery(mailbox: String?): List<Pair<String, String>> =
        mailbox?.takeIf { it.isNotBlank() }?.let { listOf("provider" to it) }.orEmpty()

    /** `?folder=`, left off for the inbox so the request is the one every server understands. */
    private fun folderQuery(mailFolder: String?): List<Pair<String, String>> =
        mailFolder?.takeIf { it.isNotBlank() && it != EmailMailFolder.INBOX }?.let { listOf("folder" to it) }.orEmpty()

    override suspend fun emailThread(workspaceId: String, threadId: String, mailbox: String?, mailFolder: String?): EmailThreadResponse =
        build(
            HttpMethod.Get,
            "/api/email-inbox/${workspaceId.urlPath()}/threads/${threadId.urlPath()}",
            mailboxQuery(mailbox) + folderQuery(mailFolder),
        ).decode()

    @Serializable
    private data class EmailReadBody(val is_read: Boolean)

    override suspend fun setEmailThreadRead(workspaceId: String, threadId: String, isRead: Boolean, mailbox: String?) {
        build(
            HttpMethod.Post,
            "/api/email-inbox/${workspaceId.urlPath()}/threads/${threadId.urlPath()}/read",
            mailboxQuery(mailbox),
            body = EmailReadBody(isRead),
        ).orThrow()
    }

    @Serializable
    private data class EmailStarBody(val starred: Boolean)

    override suspend fun setEmailThreadStarred(workspaceId: String, threadId: String, starred: Boolean, mailbox: String?) {
        build(
            HttpMethod.Post,
            "/api/email-inbox/${workspaceId.urlPath()}/threads/${threadId.urlPath()}/star",
            mailboxQuery(mailbox),
            body = EmailStarBody(starred),
        ).orThrow()
    }

    @Serializable
    private data class EmailSendBody(
        val thread_id: String?,
        val to: List<String>,
        val subject: String,
        val text_body: String,
    )

    override suspend fun sendEmail(
        workspaceId: String,
        threadId: String?,
        to: List<String>,
        subject: String,
        body: String,
    ) {
        build(
            HttpMethod.Post,
            "/api/email-inbox/${workspaceId.urlPath()}/send",
            body = EmailSendBody(threadId, to, subject, body),
        ).orThrow()
    }

    override suspend fun emailThreadsPage(
        workspaceId: String,
        folder: EmailFolder,
        search: String?,
        before: String?,
        mailbox: String?,
        mailFolder: String?,
    ): EmailThreadsResponse {
        val query = buildList {
            add("limit" to "30")
            addAll(folder.query)
            before?.let { add("before" to it) }
            search?.takeIf { it.isNotBlank() }?.let { add("q" to it.trim()) }
            addAll(mailboxQuery(mailbox))
            addAll(folderQuery(mailFolder))
        }
        return build(HttpMethod.Get, "/api/email-inbox/${workspaceId.urlPath()}/threads", query).decode()
    }

    @Serializable
    private data class EmailDraftBody(
        val thread_id: String?,
        val to: List<String>,
        val cc: List<String>? = null,
        val bcc: List<String>? = null,
        val subject: String,
        val text_body: String,
        val attachments: List<StagedEmailAttachment>? = null,
        /** The same mail sent again under the same id goes out once. */
        val client_request_id: String? = null,
    )

    override suspend fun sendEmailDraft(workspaceId: String, draft: EmailDraft, mailbox: String?) {
        build(
            HttpMethod.Post,
            "/api/email-inbox/${workspaceId.urlPath()}/send",
            mailboxQuery(mailbox),
            body = EmailDraftBody(
                thread_id = draft.threadId,
                to = draft.to,
                cc = draft.cc.takeIf { it.isNotEmpty() },
                bcc = draft.bcc.takeIf { it.isNotEmpty() },
                subject = draft.subject,
                text_body = draft.body,
                attachments = draft.attachments.takeIf { it.isNotEmpty() },
                client_request_id = draft.requestId,
            ),
            // A Gmail reply is sent to Google within this request, carrying
            // its attachments' bytes: a file on a phone connection outlasts
            // the 20 seconds a JSON call gets.
            transfer = draft.attachments.isNotEmpty(),
        ).orThrow()
    }

    /**
     * Raw bytes, not the JSON-and-base64 the chat's upload uses: the email
     * route takes the file as the request body (`express.raw`, 25 MB), and
     * base64 would add a third to every attachment on a phone connection.
     */
    override suspend fun stageEmailAttachment(
        workspaceId: String,
        bytes: ByteArray,
        filename: String,
        contentType: String,
        mailbox: String?,
    ): StagedEmailAttachment {
        val url = url(
            "/api/email-inbox/${workspaceId.urlPath()}/attachments",
            listOf("filename" to filename, "content_type" to contentType) + mailboxQuery(mailbox),
        )
        val response = try {
            http.request(url) {
                method = HttpMethod.Post
                longTransfer()
                header("Accept", "application/json")
                header("X-Client-Platform", "android")
                currentTokenHeader(this)
                setBody(ByteArrayContent(bytes, runCatching { ContentType.parse(contentType) }.getOrDefault(ContentType.Application.OctetStream)))
            }
        } catch (t: Throwable) {
            if (t is kotlinx.coroutines.CancellationException) throw t
            throw ApiError.Transport(t)
        }
        return response.decode()
    }

    override suspend fun emailAttachmentData(workspaceId: String, attachmentId: String, mailbox: String?): ByteArray =
        build(
            HttpMethod.Get,
            "/api/email-inbox/${workspaceId.urlPath()}/attachments/${attachmentId.urlPath()}/file",
            mailboxQuery(mailbox),
            transfer = true,
        ).orThrow()
            .readRawBytes()

    override suspend fun emailMailboxes(workspaceId: String): List<EmailMailbox> {
        val response = build(HttpMethod.Get, "/api/email-inbox/${workspaceId.urlPath()}/mailboxes")
        // A server from before `/mailboxes` answers 404: ask the way it
        // understands, one mailbox with no count.
        if (response.status.value == 404) return super<ServerApi>.emailMailboxes(workspaceId)
        return response.decode<EmailMailboxesResponse>().mailboxes
    }

    override suspend fun emailFolders(workspaceId: String, mailbox: String?): List<EmailMailFolder> {
        val response = build(HttpMethod.Get, "/api/email-inbox/${workspaceId.urlPath()}/folders", mailboxQuery(mailbox))
        // A server from before folders: the inbox is all it has.
        if (response.status.value == 404) return EmailMailFolder.FALLBACK
        return response.decode<EmailFoldersResponse>().folders.ifEmpty { EmailMailFolder.FALLBACK }
    }

    override suspend fun emailChanges(workspaceId: String, since: String, mailbox: String?): EmailChanges =
        build(
            HttpMethod.Get,
            "/api/email-inbox/${workspaceId.urlPath()}/changes",
            listOf("since" to since) + mailboxQuery(mailbox),
        ).decode()

    override suspend fun gmailConnection(workspaceId: String): GmailConnection? =
        build(HttpMethod.Get, "/api/plugins/gmail/connection", listOf("workspace_id" to workspaceId))
            .decode<GmailConnectionResponse>().connection

    // MARK: - Availability and promotions

    // Both calls name the surface. The endpoint falls back to 'web' when a
    // request does not, so staying silent here would read and write the
    // browser's preferences rather than this phone's.
    override suspend fun notificationPrefs(): NotificationPrefs =
        build(
            HttpMethod.Get,
            "/api/notifications/prefs",
            listOf("platform" to NotificationPrefs.SURFACE),
        ).decode<NotificationPrefsResponse>().prefs

    override suspend fun updateNotificationPrefs(
        update: NotificationPrefsUpdate,
    ): NotificationPrefs =
        build(HttpMethod.Patch, "/api/notifications/prefs", body = update)
            .decode<NotificationPrefsResponse>().prefs

    // The phone's zone: what the server shows, and stores with the schedule,
    // for an operator who never picked one (outside the Iranian edition).
    private fun availabilityZone(): List<Pair<String, String>> =
        listOf("tz" to java.util.TimeZone.getDefault().id)

    override suspend fun availability(): AvailabilityResponse =
        build(HttpMethod.Get, "/api/availability", availabilityZone()).decode()

    override suspend fun updateAvailability(update: AvailabilityUpdate): AvailabilityResponse =
        build(HttpMethod.Patch, "/api/availability", availabilityZone(), body = update).decode()

    override suspend fun promotions(workspaceId: String, locale: String): Promotions =
        build(
            HttpMethod.Get,
            "/api/mobile-app/promotions",
            listOf("workspace_id" to workspaceId, "locale" to locale),
        ).decode()

    override suspend fun mobileAppConfig(): MobileAppConfig =
        build(
            HttpMethod.Get,
            "/api/mobile-app/config",
            listOf("platform" to "android"),
        ).decode()

    override suspend fun publicAppConfig(): MobileAppConfig =
        build(
            HttpMethod.Get,
            "/api/mobile-app/public-config",
            listOf("platform" to "android"),
        ).decode()

    // MARK: - Calls

    @Serializable
    private data class InvitationBody(
        val workspace_id: String,
        val conversation_id: String,
        val channel: String,
    )

    override suspend fun inviteToCall(
        workspaceId: String,
        conversationId: String,
        channel: CallChannel,
    ): CallInvitation =
        build(
            HttpMethod.Post,
            "/api/call-invitations",
            body = InvitationBody(
                workspace_id = workspaceId,
                conversation_id = conversationId,
                channel = channel.wire,
            ),
        ).decode<CallInvitationResponse>().invitation

    override suspend fun cancelInvitation(id: String): CallInvitation =
        build(HttpMethod.Post, "/api/call-invitations/${id.urlPath()}/cancel")
            .decode<CallInvitationResponse>().invitation

    override suspend fun invitation(id: String): CallInvitation =
        build(HttpMethod.Get, "/api/call-invitations/${id.urlPath()}")
            .decode<CallInvitationResponse>().invitation

    @Serializable
    private data class TokenBody(val participant_type: String, val display_name: String?)

    override suspend fun callToken(callSessionId: String, displayName: String?): CallToken =
        build(
            HttpMethod.Post,
            "/api/calls/${callSessionId.urlPath()}/token",
            // The route takes at most 100 characters and refuses the token
            // outright past that; a profile name may be 120. The name is only
            // what the visitor sees on the call, so it is cut, not the call.
            body = TokenBody("operator", displayName?.take(100)),
        ).decode()

    override suspend fun hangUp(callSessionId: String) {
        build(HttpMethod.Post, "/api/calls/${callSessionId.urlPath()}/hangup").orThrow()
    }

    override suspend fun acceptCenterCall(workspaceId: String, callSessionId: String) {
        centerCall(workspaceId, callSessionId, "accept")
    }

    override suspend fun endCenterCall(workspaceId: String, callSessionId: String) {
        centerCall(workspaceId, callSessionId, "end")
    }

    /**
     * `takeover: false`: the call must be free, or this operator's already.
     * Without it an owner's, an admin's or a team lead's request takes over,
     * or ends, a call a colleague is on.
     */
    @Serializable
    // No default: defaults are not encoded (see LoginBody).
    internal data class CenterCallBody(val takeover: Boolean)

    private suspend fun centerCall(workspaceId: String, callSessionId: String, action: String) {
        build(
            HttpMethod.Post,
            "/api/call-center/calls/${callSessionId.urlPath()}/$action",
            query = listOf("workspaceId" to workspaceId),
            body = CenterCallBody(takeover = false),
        ).orThrow()
    }

    // MARK: - Colleague calls

    @Serializable
    private data class TeamCallBody(
        val workspace_id: String,
        val callee_id: String,
        val channel: String,
    )

    /**
     * `device_id` is optional on the route and must be absent rather than
     * null when there is none: `explicitNulls = false` leaves it out, and the
     * route's schema (`z.string().optional()`) refuses a null.
     */
    @Serializable
    private data class TeamCallAcceptBody(val device_id: String?)

    override suspend fun createTeamCall(workspaceId: String, calleeId: String, channel: CallChannel): TeamCall =
        build(
            HttpMethod.Post,
            "/api/team-calls",
            body = TeamCallBody(workspace_id = workspaceId, callee_id = calleeId, channel = channel.wire),
        ).decode<TeamCallResponse>().call

    override suspend fun teamCall(callId: String): TeamCall =
        build(HttpMethod.Get, "/api/team-calls/${callId.urlPath()}").decode<TeamCallResponse>().call

    override suspend fun acceptTeamCall(callId: String, deviceId: String?): TeamCallAcceptance {
        val response = build(
            HttpMethod.Post,
            "/api/team-calls/${callId.urlPath()}/accept",
            body = TeamCallAcceptBody(deviceId),
        )
        // `409 not_ringing` is an answer, not a failure: the call went to
        // another phone, or ended, while this one was answering — and the
        // body says which, as `{error, call}`. A body that cannot be read
        // still says the call is no longer this phone's to take.
        if (response.status.value == 409) {
            val call = try {
                json.decodeFromString<TeamCallResponse>(response.bodyAsText()).call
            } catch (e: kotlinx.coroutines.CancellationException) {
                throw e
            } catch (_: Throwable) {
                null
            }
            return TeamCallAcceptance.NotRinging(call)
        }
        return TeamCallAcceptance.Accepted(response.decode<TeamCallResponse>().call)
    }

    override suspend fun declineTeamCall(callId: String) {
        build(HttpMethod.Post, "/api/team-calls/${callId.urlPath()}/decline").orThrow()
    }

    @Serializable
    // No default on `platform`: defaults are not encoded (see LoginBody).
    private data class TeamCallRangBody(val device_id: String?, val platform: String)

    override suspend fun teamCallRang(callId: String, deviceId: String?) {
        build(
            HttpMethod.Post,
            "/api/team-calls/${callId.urlPath()}/rang",
            body = TeamCallRangBody(deviceId, platform = "android"),
        ).orThrow()
    }

    override suspend fun cancelTeamCall(callId: String): TeamCall =
        build(HttpMethod.Post, "/api/team-calls/${callId.urlPath()}/cancel").decode<TeamCallResponse>().call

    override suspend fun hangUpTeamCall(callId: String) {
        build(HttpMethod.Post, "/api/team-calls/${callId.urlPath()}/hangup").orThrow()
    }

    // No body: the route takes the identity and the name from the session,
    // never from the request. Kept out of the debug log by `/token`
    // ([UNLOGGED_PATHS]), like every other call token.
    override suspend fun teamCallToken(callId: String): CallToken =
        build(HttpMethod.Post, "/api/team-calls/${callId.urlPath()}/token").decode()

    @Serializable
    private data class EndCallBody(val reason: String)

    override suspend fun endCall(callSessionId: String, reason: String) {
        build(
            HttpMethod.Post,
            "/api/calls/${callSessionId.urlPath()}/end",
            body = EndCallBody(reason),
        ).orThrow()
    }

    // MARK: - Realtime

    @Serializable
    private data class RealtimeConnectBody(val workspace_id: String, val intent: String)

    @Serializable
    private data class RealtimeWorkspaceBody(val workspace_id: String)

    override suspend fun realtimeConnect(workspaceId: String, intent: String): RealtimeConnect =
        build(
            HttpMethod.Post,
            "/api/realtime/operator-connect",
            body = RealtimeConnectBody(workspaceId, intent),
        ).decode()

    override suspend fun realtimeInboxSubscribe(workspaceId: String): RealtimeSubscribe =
        build(
            HttpMethod.Post,
            "/api/realtime/operator-inbox-subscribe",
            body = RealtimeWorkspaceBody(workspaceId),
        ).decode()

    override suspend fun realtimePresenceSubscribe(workspaceId: String): RealtimeSubscribe =
        build(
            HttpMethod.Post,
            "/api/realtime/operator-presence-subscribe",
            body = RealtimeWorkspaceBody(workspaceId),
        ).decode()

    override suspend fun realtimeUserSubscribe(workspaceId: String): RealtimeSubscribe =
        build(
            HttpMethod.Post,
            "/api/realtime/operator-user-subscribe",
            body = RealtimeWorkspaceBody(workspaceId),
        ).decode()

    @Serializable
    private data class HeartbeatBody(val workspace_id: String, val source_id: String, val interacted: Boolean)

    @Serializable
    private data class LeaveBody(val workspace_id: String, val source_id: String)

    override suspend fun operatorHeartbeat(workspaceId: String, sourceId: String, interacted: Boolean) {
        build(
            HttpMethod.Post,
            "/api/operator-activity/heartbeat",
            body = HeartbeatBody(workspaceId, sourceId, interacted),
        ).orThrow()
    }

    override suspend fun operatorLeave(workspaceId: String, sourceId: String) {
        build(HttpMethod.Post, "/api/operator-activity/leave", body = LeaveBody(workspaceId, sourceId)).orThrow()
    }

    // MARK: - Visitors

    override suspend fun liveVisitors(workspaceId: String, includeOffline: Boolean): List<LiveVisitor> {
        val query = buildList {
            add("workspace_id" to workspaceId)
            add("limit" to "200")
            if (includeOffline) add("include_offline" to "1")
        }
        return build(HttpMethod.Get, "/api/visitor-intel/live", query).decode<LiveVisitorsResponse>().items
    }

    override suspend fun visitorPageHistory(workspaceId: String, sessionId: String): VisitorPageHistory =
        build(
            HttpMethod.Get,
            "/api/visitor-intel/${sessionId.urlPath()}/page-history",
            listOf("workspace_id" to workspaceId, "limit" to "20"),
        ).decode()

    @Serializable
    private data class StartChatBody(val workspace_id: String, val visitor_session_id: String)

    override suspend fun startChatWithVisitor(workspaceId: String, sessionId: String): StartChatResult =
        build(HttpMethod.Post, "/api/conversations/start-from-visitor", body = StartChatBody(workspaceId, sessionId)).decode()

    override suspend fun visitorMap(workspaceId: String): VisitorMapResponse =
        build(HttpMethod.Get, "/api/visitor-intel/map", listOf("workspace_id" to workspaceId)).decode()

    override suspend fun visitorMapConfig(workspaceId: String): VisitorMapConfig =
        build(HttpMethod.Get, "/api/visitor-intel/map-config", listOf("workspace_id" to workspaceId)).decode()

    // MARK: - Website analytics

    private fun analytics(workspaceId: String, tail: String) = "/api/web-analytics/${workspaceId.urlPath()}/$tail"

    private fun range(start: String, end: String) = listOf("startDate" to start, "endDate" to end)

    override suspend fun analyticsOverview(workspaceId: String, start: String, end: String): AnalyticsOverview =
        build(HttpMethod.Get, analytics(workspaceId, "overview"), range(start, end)).decode()

    override suspend fun analyticsLiveVisitors(workspaceId: String): Int =
        build(HttpMethod.Get, analytics(workspaceId, "live-visitors")).decode<AnalyticsLiveCount>().count ?: 0

    override suspend fun analyticsTrafficSources(workspaceId: String, dimension: String, start: String, end: String): AnalyticsRows =
        build(HttpMethod.Get, analytics(workspaceId, "traffic-sources"), listOf("dimension" to dimension) + range(start, end)).decode()

    override suspend fun analyticsGeography(workspaceId: String, dimension: String, start: String, end: String): AnalyticsRows =
        build(HttpMethod.Get, analytics(workspaceId, "geography"), listOf("dimension" to dimension) + range(start, end)).decode()

    override suspend fun analyticsTechnology(workspaceId: String, dimension: String, start: String, end: String): AnalyticsRows =
        build(HttpMethod.Get, analytics(workspaceId, "browsers-systems"), listOf("dimension" to dimension) + range(start, end)).decode()

    override suspend fun analyticsPages(workspaceId: String, kind: String, start: String, end: String): AnalyticsPages =
        build(HttpMethod.Get, analytics(workspaceId, "pages"), listOf("kind" to kind) + range(start, end)).decode()

    override suspend fun analyticsEvents(workspaceId: String, start: String, end: String): AnalyticsEvents =
        build(HttpMethod.Get, analytics(workspaceId, "events"), range(start, end)).decode()

    // MARK: - Push devices

    override suspend fun registerPushDevice(registration: PushDeviceRegistration): PushDeviceResponse =
        build(HttpMethod.Post, "/api/push/devices", body = registration).decode()

    override suspend fun unregisterPushDevice(deviceId: String) {
        build(
            HttpMethod.Post,
            "/api/push/devices/unregister",
            body = PushDeviceUnregister(deviceId),
        ).orThrow()
    }

    // MARK: - Account

    @Serializable
    private data class ProfileBody(
        val full_name: String? = null,
        val preferred_locale: String? = null,
        val first_name: String? = null,
        val last_name: String? = null,
        val phone: String? = null,
    )

    override suspend fun updateProfile(
        fullName: String?,
        preferredLocale: String?,
        firstName: String?,
        lastName: String?,
        phone: String?,
    ): Account {
        build(
            HttpMethod.Patch,
            "/api/account/me",
            body = ProfileBody(fullName, preferredLocale, firstName, lastName, phone),
        ).orThrow()
        // Re-read rather than trust the PATCH's echo: the server normalises a
        // locale and may reject part of the change, and the screen should show
        // what was stored rather than what was asked for.
        return account()
    }

    @Serializable
    private data class AvatarBody(val data: String, val contentType: String, val fileName: String?)

    /**
     * The profile as stored after the upload, read back rather than taken
     * from the answer: the route replies `{success, url, fileKey}` and no
     * profile, so decoding one would give null every time — and the screen
     * would keep showing the old picture as if the upload had not happened.
     */
    override suspend fun uploadAvatar(
        bytes: ByteArray,
        contentType: String,
        fileName: String?,
    ): AccountProfile? {
        build(
            HttpMethod.Post,
            "/api/account/avatar",
            body = AvatarBody(
                data = android.util.Base64.encodeToString(bytes, android.util.Base64.NO_WRAP),
                contentType = contentType,
                fileName = fileName,
            ),
            transfer = true,
        ).orThrow()
        return account().profile
    }

    override suspend fun deleteAvatar() {
        build(HttpMethod.Delete, "/api/account/avatar").orThrow()
    }

    override suspend fun sessions(): AccountSessionsResponse =
        build(HttpMethod.Get, "/api/account/security/sessions").decode()

    override suspend fun revokeSession(id: String) {
        build(HttpMethod.Delete, "/api/account/security/sessions/${id.urlPath()}").orThrow()
    }

    @Serializable
    private data class RevokedCount(val revoked: Int = 0)

    override suspend fun revokeOtherSessions(keepDevice: String?): Int =
        // The id in the path is ignored when `all=1`, but the route is
        // declared with one, so something has to be there.
        build(
            HttpMethod.Delete,
            "/api/account/security/sessions/all",
            buildList {
                add("all" to "1")
                keepDevice?.takeIf { it.isNotBlank() }?.let { add("keep_device" to it) }
            },
        ).decode<RevokedCount>().revoked

    @Serializable
    private data class PasswordBody(val currentPassword: String, val newPassword: String)

    override suspend fun changePassword(current: String, new: String) {
        build(
            HttpMethod.Post,
            "/api/account/change-password",
            body = PasswordBody(current, new),
        ).orThrow()
    }

    @Serializable
    private data class DeleteAccountBody(val password: String)

    @Serializable
    private data class DeletionRefusal(val error: String? = null, val workspaces: List<String> = emptyList())

    /**
     * Read here before [orThrow]: the one refusal the screen has a page for,
     * "you still own these workspaces", is a 409 with the names in it, and an
     * [ApiError] would drop them.
     */
    override suspend fun deleteAccount(password: String): AccountDeletion {
        val response = build(HttpMethod.Delete, "/api/account", body = DeleteAccountBody(password))
        if (response.status.value == 409) {
            val refusal = runCatching { json.decodeFromString<DeletionRefusal>(response.bodyAsText()) }.getOrNull()
            if (refusal?.error == "owns_workspaces") return AccountDeletion.OwnsWorkspaces(refusal.workspaces)
        }
        response.orThrow()
        return AccountDeletion.Deleted
    }

    private companion object {
        /**
         * The visitor-intel batch cap.
         *
         * The server's own limit; sending more is a 400 rather than a
         * truncation, so the client trims instead of finding out.
         */
        const val BATCH_LIMIT = 500

        /** The server's cap on `?ids=` (`server/services/conversationIds.ts`). */
        const val IDS_LIMIT = 100

        /** `adb logcat -s <Brand>Api` (`RESPOKApi`, …) shows every request and its answer. */
        const val LOG_TAG = AppBrand.name + "Api"

        /** The launch's question of where the platform lives; see askOrigins. */
        const val ORIGIN_TIMEOUT_MS = 5_000L

        /**
         * The server writes the message with a model before it answers, and
         * moves to the next model when one is slow: 40 s and more.
         */
        const val SAY_NOW_TIMEOUT_MS = 90_000L

        /**
         * Never in that log, not even in debug: a password, or a body that
         * is itself a credential (realtime, push and call tokens).
         */
        val UNLOGGED_PATHS = listOf("/api/auth", "/api/realtime/", "/api/push/", "/token", "/api/account/change-password")

        /** Query parameters that carry what somebody typed, or a file's name. */
        val UNLOGGED_PARAMS = listOf("q", "filename")
    }

}


/**
 * How the app names itself to the server: `<brand>/<versionCode> (Android 15)`.
 * Only what a header may carry: OkHttp refuses the whole request over one
 * character outside printable ASCII, and a system's own version text can
 * hold one.
 */
internal fun appUserAgent(release: String?): String =
    "${AppBrand.name}/${BuildConfig.VERSION_CODE} (Android ${release.orEmpty()})"
        .filter { it in ' '..'~' }
        .replace(" )", ")")

private fun String.urlEncoded(): String = java.net.URLEncoder.encode(this, "UTF-8")

/**
 * A query string, every value percent-encoded: `+` in a timestamp's offset
 * (`…+00:00`, as `older.before` comes from the server) goes as `%2B`, never
 * as a `+` a server reads as a space.
 */
internal fun queryString(query: List<Pair<String, String>>): String =
    query.joinToString("&") { (k, v) -> "$k=${v.urlEncoded()}" }

/**
 * The thread read's query: a delta (`since`) alone, or a page (`limit`,
 * and `before`/`before_id` exactly as the server wrote them in `older`).
 */
internal fun messagesPageQuery(cursor: String?, limit: Int?, before: OlderCursor?): List<Pair<String, String>> {
    val since = cursor?.takeIf { it.isNotBlank() }
    return buildList {
        if (since != null) {
            add("since" to since)
        } else {
            limit?.let { add("limit" to it.toString()) }
            before?.let {
                add("before" to it.before)
                add("before_id" to it.beforeId)
            }
        }
    }
}

/** Path segments are ids, so only the characters that would break a path. */
private fun String.urlPath(): String = urlEncoded().replace("+", "%20")