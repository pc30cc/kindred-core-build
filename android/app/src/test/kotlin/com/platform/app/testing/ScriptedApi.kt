package com.platform.app.testing

import com.platform.app.core.model.Conversation
import com.platform.app.core.model.ConversationContact
import com.platform.app.core.model.ConversationSlice
import com.platform.app.core.model.ConversationStatus
import com.platform.app.core.model.InboxCounts
import com.platform.app.core.model.InboxFilter
import com.platform.app.core.model.InboxPage
import com.platform.app.core.model.Message
import com.platform.app.core.model.DateParsing
import com.platform.app.core.model.MessagesPage
import com.platform.app.core.model.OlderCursor
import com.platform.app.core.model.PushDeviceRegistration
import com.platform.app.core.model.PushDeviceResponse
import com.platform.app.core.model.RealtimeConnect
import com.platform.app.core.model.RealtimeSubscribe
import com.platform.app.core.model.SenderType
import com.platform.app.core.model.SentMessage
import com.platform.app.core.model.SyncInfo
import com.platform.app.core.net.ApiError
import com.platform.app.core.net.SampleApi
import com.platform.app.core.net.ServerApi
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import java.time.Instant

/**
 * A server the tests can script: threads with real `updated_at` revisions
 * and the delta cursor the real route computes, queues with an ETag, the
 * send route's idempotency, and switches to make any of it fail.
 *
 * Everything not scripted here is the sample backend's.
 */
open class ScriptedApi(base: ServerApi = SampleApi()) : ServerApi by base {

    /** The server's clock, in epoch ms. Every write stamps `updated_at` with it. */
    var now: Long = 1_760_000_000_000L

    fun tick(ms: Long = 1_000) {
        now += ms
    }

    private var serial = 0

    // MARK: - Threads

    val threads = HashMap<String, MutableList<Message>>()

    /** Every cursor a thread read was made with, in order; null is a full read. */
    val threadReads = mutableListOf<String?>()
    var failThreads: Throwable? = null
    var deltaSupported = true

    fun message(
        conversationId: String,
        body: String,
        sender: SenderType = SenderType.CONTACT,
        clientId: String? = null,
    ): Message {
        tick()
        val stamp = Instant.ofEpochMilli(now)
        return Message(
            id = "m-${++serial}",
            conversationId = conversationId,
            senderType = sender,
            body = body,
            createdAt = stamp,
            updatedAt = stamp,
            metadata = clientId?.let { buildJsonObject { put("client_message_id", JsonPrimitive(it)) } },
        )
    }

    fun post(conversationId: String, body: String, sender: SenderType = SenderType.CONTACT): Message =
        message(conversationId, body, sender).also { threads.getOrPut(conversationId) { mutableListOf() } += it }

    /** [count] messages, [spacingMs] apart on the server's clock. */
    fun seed(conversationId: String, count: Int, spacingMs: Long = 1_000): List<Message> = (1..count).map {
        tick(spacingMs - 1_000)
        post(conversationId, "message $it")
    }

    /** An edit server-side — a delivery status, a call card — which moves `updated_at`. */
    fun edit(conversationId: String, id: String, body: String): Message {
        tick()
        val thread = threads.getValue(conversationId)
        val index = thread.indexOfFirst { it.id == id }
        val edited = thread[index].copy(body = body, updatedAt = Instant.ofEpochMilli(now))
        thread[index] = edited
        return edited
    }

    override suspend fun messagesPage(conversationId: String, cursor: String?): MessagesPage =
        messagesPage(conversationId, cursor, null, null)

    /** Every older page asked for, by the cursor it was asked with (exactly as sent). */
    val olderReads = mutableListOf<OlderCursor>()

    /** Every `limit` a newest or older read carried, in order; null is none. */
    val pageLimits = mutableListOf<Int?>()

    /**
     * Ids the server hides from every answer after its limit is applied — a
     * Telegram menu tap when the Super Admin hides them — so a page can come
     * back short, or empty while earlier messages exist.
     */
    val hidden = HashSet<String>()

    /**
     * The route's own paging: thread order (created_at, id), the newest
     * `limit` (1000 without one) or those before `before`, `older` naming
     * the page's first row with created_at to the microsecond (as Postgres
     * writes it), the cursor the page's newest `updated_at`.
     */
    override suspend fun messagesPage(
        conversationId: String,
        cursor: String?,
        limit: Int?,
        before: OlderCursor?,
    ): MessagesPage {
        if (before == null) threadReads += cursor else olderReads += before
        failThreads?.let { throw it }
        val rows = threads[conversationId] ?: throw ApiError.Server(404, "conversation_not_found")
        val since = cursor?.let { Instant.parse(it).toEpochMilli() }
        if (since == null || !deltaSupported) {
            pageLimits += limit
            val ordered = rows.sortedWith(compareBy<Message>({ it.createdAt }, { it.id }))
            val window = if (before == null) {
                ordered
            } else {
                val at = DateParsing.parse(before.before)!!
                ordered.filter { it.createdAt!! < at || (it.createdAt == at && it.id < before.beforeId) }
            }
            val page = window.takeLast(limit ?: 1_000)
            val first = page.firstOrNull()
            val older = if (first != null && window.size > page.size) OlderCursor(micros(first.createdAt!!), first.id) else null
            val maxRevision = page.maxOfOrNull { it.updatedAt!!.toEpochMilli() }
            return MessagesPage(
                page.filterNot { it.id in hidden },
                SyncInfo("full", maxRevision?.let { Instant.ofEpochMilli(it).toString() }),
                older,
            )
        }
        // The route's own rule: reach back ten seconds, never move the cursor back.
        val changed = rows.filter { it.updatedAt!!.toEpochMilli() > since - 10_000 }
        val next = maxOf(since, changed.maxOfOrNull { it.updatedAt!!.toEpochMilli() } ?: since)
        return MessagesPage(
            changed.filterNot { it.id in hidden }.sortedBy { it.createdAt },
            SyncInfo("delta", Instant.ofEpochMilli(next).toString()),
        )
    }

    /**
     * Postgres's text of a timestamp: six fraction digits and `+00:00` —
     * not the text a phone would write for the same instant, so a test can
     * tell the raw string came back unchanged.
     */
    fun micros(at: Instant): String =
        java.time.format.DateTimeFormatter.ofPattern("yyyy-MM-dd'T'HH:mm:ss.SSSSSSxxx")
            .withZone(java.time.ZoneOffset.UTC)
            .format(at)

    // MARK: - Sending

    /** Every `client_message_id` a send carried, attempt by attempt. */
    val sendKeys = mutableListOf<String>()

    /** The next N sends fail before reaching the server. */
    var failSends = 0

    /** The next send is stored, and its answer lost on the way back. */
    var loseNextAnswer = false

    override suspend fun sendMessage(
        body: String,
        conversationId: String,
        workspaceId: String,
        clientMessageId: String,
        attachmentId: String?,
    ): SentMessage? {
        sendKeys += clientMessageId
        if (failSends > 0) {
            failSends--
            throw ApiError.Transport(null)
        }
        val thread = threads.getOrPut(conversationId) { mutableListOf() }
        // The unique index on (conversation_id, metadata->>'client_message_id'):
        // a replay answers with the row that is already there.
        val row = thread.firstOrNull { it.clientMessageId == clientMessageId }
            ?: message(conversationId, body, SenderType.AGENT, clientMessageId).also { thread += it }
        if (loseNextAnswer) {
            loseNextAnswer = false
            throw ApiError.Transport(null)
        }
        return SentMessage(
            id = row.id,
            conversationId = conversationId,
            senderType = row.senderType,
            body = row.body,
            createdAt = row.createdAt,
            metadata = row.metadata,
        )
    }

    fun agentMessages(conversationId: String): List<Message> =
        threads[conversationId].orEmpty().filter { it.senderType == SenderType.AGENT }

    // MARK: - Queues

    val queues = HashMap<InboxFilter, MutableList<Conversation>>()
    val listReads = mutableListOf<Pair<InboxFilter, String?>>()
    val idReads = mutableListOf<List<String>>()
    /** The queue each of [idReads] asked about, in the same order; null is "wherever it is". */
    val idReadFilters = mutableListOf<InboxFilter?>()
    var failLists: Throwable? = null
    var idsSupported = true

    fun row(
        id: String,
        workspaceId: String = "ws-1",
        status: ConversationStatus = ConversationStatus.OPEN,
        unread: Int = 0,
        name: String = "Visitor $id",
    ): Conversation {
        tick()
        return Conversation(
            id = id,
            workspaceId = workspaceId,
            status = status,
            updatedAt = Instant.ofEpochMilli(now),
            contact = ConversationContact(name = name),
            unreadCount = unread,
        )
    }

    fun put(filter: InboxFilter, vararg rows: Conversation) {
        queues.getOrPut(filter) { mutableListOf() }.apply {
            rows.forEach { row -> removeAll { it.id == row.id } }
            addAll(rows)
        }
    }

    fun remove(filter: InboxFilter, id: String) {
        queues[filter]?.removeAll { it.id == id }
    }

    private fun etagOf(rows: List<Conversation>) = "W/\"${rows.hashCode()}\""

    override suspend fun inboxPage(workspaceId: String, filter: InboxFilter, etag: String?): InboxPage {
        listReads += filter to etag
        failLists?.let { throw it }
        val rows = queues[filter].orEmpty().filter { it.workspaceId == workspaceId }
        val tag = etagOf(rows)
        return if (etag == tag) InboxPage.NotModified else InboxPage.Changed(rows, tag)
    }

    override suspend fun conversationsByIds(
        workspaceId: String,
        ids: List<String>,
        filter: InboxFilter?,
    ): ConversationSlice {
        idReads += ids
        idReadFilters += filter
        failLists?.let { throw it }
        val pool = (if (filter != null) queues[filter].orEmpty() else queues.values.flatten())
            .filter { it.workspaceId == workspaceId }
        val rows = pool.filter { it.id in ids }.distinctBy { it.id }
        return if (idsSupported) ConversationSlice(rows) else ConversationSlice(rows, wholeList = pool)
    }

    val byIdReads = mutableListOf<String>()

    override suspend fun conversation(workspaceId: String, conversationId: String): Conversation? {
        byIdReads += conversationId
        failLists?.let { throw it }
        return queues.values.flatten().firstOrNull { it.id == conversationId && it.workspaceId == workspaceId }
    }

    var counts = InboxCounts(open = 1)
    var countReads = 0

    override suspend fun inboxCounts(workspaceId: String, scope: String): InboxCounts {
        countReads++
        return counts
    }

    // MARK: - Realtime

    var connectAnswer: RealtimeConnect = RealtimeConnect(
        vendor = "centrifugo",
        wsUrl = "wss://rt.test/connection/websocket",
        token = "connection-token",
        expiresAt = null,
    )
    var inboxAnswer = RealtimeSubscribe(vendor = "centrifugo", channel = "ws:ws-1:inbox", token = "inbox-token")
    var presenceAnswer = RealtimeSubscribe(vendor = "centrifugo", channel = "ws:ws-1:operators", token = "presence-token")
    /** None by default: a server that predates the operator's own channel. */
    var userAnswer = RealtimeSubscribe(vendor = "disabled")
    val connectIntents = mutableListOf<String>()
    var failConnect: Throwable? = null

    override suspend fun realtimeConnect(workspaceId: String, intent: String): RealtimeConnect {
        connectIntents += intent
        failConnect?.let { throw it }
        return connectAnswer
    }

    /** How often the inbox channel was asked for, and what asking throws (a 403 for a role without an Inbox). */
    var inboxAsks = 0
    var failInbox: Throwable? = null

    override suspend fun realtimeInboxSubscribe(workspaceId: String): RealtimeSubscribe {
        inboxAsks++
        failInbox?.let { throw it }
        return inboxAnswer
    }

    override suspend fun realtimePresenceSubscribe(workspaceId: String): RealtimeSubscribe = presenceAnswer

    /** Every beat and leave, in order: `ws-1 touched`, `ws-1 idle`, `ws-1 left`. */
    val activity = mutableListOf<String>()
    val activitySources = mutableListOf<String>()
    var failBeats: Throwable? = null

    override suspend fun operatorHeartbeat(workspaceId: String, sourceId: String, interacted: Boolean) {
        activity += "$workspaceId ${if (interacted) "touched" else "idle"}"
        activitySources += sourceId
        failBeats?.let { throw it }
    }

    override suspend fun operatorLeave(workspaceId: String, sourceId: String) {
        activity += "$workspaceId left"
        activitySources += sourceId
    }

    var failUser: Throwable? = null

    override suspend fun realtimeUserSubscribe(workspaceId: String): RealtimeSubscribe {
        failUser?.let { throw it }
        return userAnswer
    }

    // MARK: - Push devices

    val registrations = mutableListOf<PushDeviceRegistration>()
    val unregistrations = mutableListOf<String>()
    var failRegistration: Throwable? = null

    override suspend fun registerPushDevice(registration: PushDeviceRegistration): PushDeviceResponse {
        failRegistration?.let { throw it }
        registrations += registration
        return PushDeviceResponse(ok = true, deviceId = registration.deviceId, pushEnabled = true)
    }

    override suspend fun unregisterPushDevice(deviceId: String) {
        failRegistration?.let { throw it }
        unregistrations += deviceId
    }
}
