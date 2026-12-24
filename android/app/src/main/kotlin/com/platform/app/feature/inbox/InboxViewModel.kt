package com.platform.app.feature.inbox

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.platform.app.core.cache.CacheScope
import com.platform.app.core.model.ChannelInbox
import com.platform.app.core.model.Conversation
import com.platform.app.core.model.Entitlements
import com.platform.app.core.model.InboxCounts
import com.platform.app.core.model.InboxFilter
import com.platform.app.core.model.VisitorProfile
import com.platform.app.core.model.WorkspaceAccess
import com.platform.app.core.model.channelKey
import com.platform.app.core.net.ServerApi
import com.platform.app.core.sync.SyncGraph
import com.platform.app.core.sync.isOffline
import com.platform.app.i18n.StrAndroid
import com.platform.app.i18n.Format
import com.platform.app.i18n.Language
import com.platform.app.i18n.displayText
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch

/**
 * The inbox: which queue, which channel, what is in it, and how much.
 *
 * **Local-first.** What the screen shows is the cache ([SyncGraph]'s Room
 * flow for this scope and queue), from the first frame of a cold start —
 * the network only ever writes the cache, and the cache's flow carries the
 * change here. A failed refresh therefore never costs the operator the list
 * they were reading: with rows on screen it becomes [syncProblem], a line
 * above the list, and only a queue that has never once been read can end in
 * [InboxState.Failed].
 *
 * Search is done HERE rather than by the server, because the conversations
 * endpoint has no query parameter — the console narrows its own list the same
 * way. That is fine for a phone, where the page is fifty rows; it would not be
 * fine for a desktop showing a thousand, which is why this is stated rather
 * than left to look like an oversight.
 */
class InboxViewModel(
    private val api: ServerApi,
    /** Last-but-one so a caller can write `InboxViewModel(api) { language }`. */
    private val sync: SyncGraph = SyncGraph.inMemory(api),
    private val language: () -> Language,
) : ViewModel() {

    private val _state = MutableStateFlow<InboxState>(InboxState.Loading)
    val state: StateFlow<InboxState> = _state.asStateFlow()

    private val _filter = MutableStateFlow(InboxFilter.OPEN)
    val filter: StateFlow<InboxFilter> = _filter.asStateFlow()

    private val _counts = MutableStateFlow(InboxCounts())
    val counts: StateFlow<InboxCounts> = _counts.asStateFlow()

    private val _channels = MutableStateFlow<List<ChannelInbox>>(emptyList())
    val channels: StateFlow<List<ChannelInbox>> = _channels.asStateFlow()

    /** Null means every channel, which is the ordinary case. */
    private val _channel = MutableStateFlow<String?>(null)
    val channel: StateFlow<String?> = _channel.asStateFlow()

    /**
     * Whether the inbox shows the colleagues' chats rather than a queue. One
     * inbox among the others, as on the strip: choosing it leaves the queue
     * and the channel where they were, and choosing any queue or channel
     * comes back from it. Kept here, over the screen, so a thread opened from
     * the list comes Back to the list.
     */
    private val _colleaguesShown = MutableStateFlow(false)
    val colleaguesShown: StateFlow<Boolean> = _colleaguesShown.asStateFlow()

    private val _query = MutableStateFlow("")
    val query: StateFlow<String> = _query.asStateFlow()

    private val _intel = MutableStateFlow<Map<String, VisitorProfile>>(emptyMap())
    val intel: StateFlow<Map<String, VisitorProfile>> = _intel.asStateFlow()

    private val _refreshing = MutableStateFlow(false)
    val refreshing: StateFlow<Boolean> = _refreshing.asStateFlow()

    /**
     * Why the list on screen may be out of date — offline, the server
     * refusing — or null when the last read worked. Shown above the rows,
     * never instead of them.
     */
    private val _syncProblem = MutableStateFlow<String?>(null)
    val syncProblem: StateFlow<String?> = _syncProblem.asStateFlow()

    /**
     * What is waiting to be read in the Open queue, whatever queue is on
     * screen: the Inbox tab's badge, and the dots on the strip's Open and on
     * the channel inboxes. From the cache's copy of Open, which the
     * coordinator keeps current whichever queue is in focus, so a thread read
     * here takes its dot away the moment it is opened.
     */
    private val _openUnread = MutableStateFlow(OpenUnread())
    val openUnread: StateFlow<OpenUnread> = _openUnread.asStateFlow()

    private var workspaceId: String? = null
    private var scope: CacheScope? = null

    /** The queue as the cache last said, before search and channel. Null until it has said anything. */
    private var loaded: List<Conversation>? = null

    /** Whether this queue has been read from the server at least once in this scope. */
    private var everRead = false

    /** The last refresh's failure, for a queue with nothing cached to show instead. */
    private var failure: String? = null

    private var listJob: Job? = null
    private var countsJob: Job? = null
    private var unreadJob: Job? = null

    /** Rows whose visitor intel has been asked for, so a re-emission does not ask again. */
    private val intelAsked = HashSet<String>()

    // MARK: - Loading

    fun bind(workspaceId: String) {
        if (this.workspaceId == workspaceId) return
        this.workspaceId = workspaceId
        scope = sync.scope(workspaceId)
        forgetLast()
        observe()
        observeCounts()
        observeUnread()
        load()
        loadChannels()
    }

    /**
     * The operator has no workspace any more: its rows, counts and channels
     * leave the screen, and nothing brings more of them. False when there was
     * none to leave.
     */
    fun unbind(): Boolean {
        if (workspaceId == null) return false
        workspaceId = null
        scope = null
        listJob?.cancel()
        countsJob?.cancel()
        unreadJob?.cancel()
        loaded = null
        everRead = false
        failure = null
        forgetLast()
        _colleaguesShown.value = false
        publish()
        return true
    }

    private fun forgetLast() {
        // A different workspace is a different plan and a different list, so
        // nothing from the old one carries over — including the channel
        // filter, which may name a plugin this workspace has never installed.
        _channel.value = null
        // And the channel inboxes themselves: left in place, the old
        // workspace's plugins stay in the menu until this one's answer — for
        // good, offline — offering an inbox this workspace does not have,
        // which filters the list to nothing.
        _channels.value = emptyList()
        _query.value = ""
        _intel.value = emptyMap()
        intelAsked.clear()
        _counts.value = InboxCounts()
        _syncProblem.value = null
        // Another workspace's count is never shown under this one, not even
        // for the moment before its own cache answers.
        _openUnread.value = OpenUnread()
    }

    /**
     * A queue and a channel are siblings in the menu, so they behave as
     * siblings here: choosing either one drops the other. This is iOS's rule
     * (`InboxViewModel.open`) and it is the only one that keeps the header
     * honest — a queue chosen while "Telegram" stays underneath would leave
     * the bar naming a narrowing that the operator has just navigated away
     * from, with no obvious way back.
     */
    fun select(filter: InboxFilter) {
        val queueChanged = _filter.value != filter
        val channelDropped = _channel.value != null
        // Back from the colleagues to a queue: the queue's rows were kept
        // current underneath, so this alone may be the whole change.
        _colleaguesShown.value = false
        if (!queueChanged && !channelDropped) return
        _filter.value = filter
        _channel.value = null
        if (queueChanged) {
            // A different queue is a different question: carrying the search
            // terms across would silently filter a list nobody searched.
            _query.value = ""
            observe()
            observeCounts()
            load()
        } else {
            // Same queue, channel lifted: the list is already in hand.
            publish()
        }
    }

    fun selectChannel(key: String?) {
        _colleaguesShown.value = false
        if (_channel.value == key) return
        _channel.value = key
        // A channel inbox shows what is open on it, as on iOS. The queue has
        // to actually change for that to be true, and a queue change is a new
        // request — the conversations endpoint has no `channel` parameter, so
        // the channel itself is laid over whatever comes back.
        if (key != null && _filter.value != InboxFilter.OPEN) {
            _filter.value = InboxFilter.OPEN
            _query.value = ""
            observe()
            observeCounts()
            load()
        } else {
            publish()
        }
    }

    /** The colleagues' chats, in place of the queue. */
    fun showColleagues() {
        _colleaguesShown.value = true
    }

    fun setQuery(value: String) {
        _query.value = value
        publish()
    }

    /** Pull-to-refresh: a real request, not a conditional one. */
    fun refresh() {
        // Nothing to read before a workspace is bound (the route pulls here
        // too while the launch is still loading one), and [load] returns at
        // once without a scope — so a spinner set here would have nothing to
        // clear it, and spin for good when no workspace comes (offline).
        if (scope == null) return
        _refreshing.value = true
        load(force = true)
    }

    /**
     * The cache's copy of this queue, for as long as this queue is the one on
     * screen. The first emission is whatever was saved — which on a warm
     * cache is the inbox, before any request has been made.
     */
    private fun observe() {
        val scope = scope ?: return
        val filter = _filter.value
        listJob?.cancel()
        loaded = null
        everRead = false
        failure = null
        publish()
        sync.coordinator.focusInbox(scope, filter)
        listJob = viewModelScope.launch {
            everRead = sync.conversations.hasList(scope, filter)
            sync.conversations.observeInbox(scope, filter).collect { rows ->
                loaded = rows
                publish()
                loadIntel(rows)
            }
        }
    }

    private fun observeUnread() {
        val scope = scope ?: return
        unreadJob?.cancel()
        unreadJob = viewModelScope.launch {
            sync.conversations.observeInbox(scope, InboxFilter.OPEN).collect { rows ->
                _openUnread.value = OpenUnread.of(rows)
            }
        }
    }

    private fun observeCounts() {
        val scope = scope ?: return
        val queue = _filter.value.queue
        countsJob?.cancel()
        countsJob = viewModelScope.launch {
            sync.coordinator.counts.collect { snapshot ->
                if (snapshot != null && snapshot.matches(scope, queue)) _counts.value = snapshot.counts
            }
        }
    }

    private fun load(force: Boolean = false) {
        val scope = scope ?: return
        val filter = _filter.value
        viewModelScope.launch {
            val result = sync.coordinator.refreshInbox(scope, filter, force = force, reason = if (force) "pull" else "open")
            // The answer is for the queue that was asked about. If the
            // operator has moved on, the cache has it for when they return,
            // and this screen has nothing to say about it.
            if (this@InboxViewModel.scope == scope && _filter.value == filter) {
                result
                    .onSuccess {
                        everRead = true
                        failure = null
                        _syncProblem.value = null
                    }
                    .onFailure { error ->
                        val text = error.displayText(language())
                        failure = text
                        // Offline says what the operator is looking at: what
                        // this phone saved. Any other failure says itself.
                        _syncProblem.value = if (error.isOffline) StrAndroid.showingSaved(language()) else text
                    }
                publish()
            }
            _refreshing.value = false
            sync.coordinator.refreshCounts(scope, filter.queue)
        }
    }

    private fun loadChannels() {
        val workspace = workspaceId ?: return
        viewModelScope.launch {
            runCatching { api.channelInboxes(workspace) }.onSuccess { fresh ->
                if (workspaceId != workspace) return@onSuccess
                _channels.value = fresh
                // A channel that has just left the plan must not stay
                // selected with nothing behind it, or the list is filtered by
                // a name no row in the menu carries any more.
                if (_channel.value != null && fresh.none { it.key == _channel.value }) {
                    _channel.value = null
                    publish()
                }
            }
        }
    }

    /**
     * Where the visitors are and what they are on.
     *
     * One batched call for the rows it does not already know, rather than
     * one per row: fifty rows appearing at once would otherwise be fifty
     * requests, and a list that re-emits because one row changed would ask
     * for all fifty again. Kept in memory for the life of this workspace —
     * it is advisory decoration, not something worth a table.
     */
    private fun loadIntel(conversations: List<Conversation>) {
        val workspace = workspaceId ?: return
        val known = _intel.value.keys
        val ids = conversations.map { it.id }.filter { it !in known && it !in intelAsked }
        if (ids.isEmpty()) return
        intelAsked += ids
        viewModelScope.launch {
            runCatching { api.visitorIntelByConversation(workspace, ids) }
                .onSuccess { fresh -> if (workspaceId == workspace) _intel.update { it + fresh } }
                .onFailure { intelAsked -= ids.toSet() }
        }
    }

    // MARK: - What the screen sees

    private fun publish() {
        val rows = loaded
        _state.value = when {
            rows == null -> InboxState.Loading
            // Nothing cached and never read: the skeleton while the first
            // read is out, and its failure if it fails — the one case where
            // there is nothing better to show than the error.
            rows.isEmpty() && !everRead -> failure?.let(InboxState::Failed) ?: InboxState.Loading
            else -> InboxState.Loaded(narrow(rows))
        }
    }

    private fun narrow(rows: List<Conversation>): List<Conversation> {
        val terms = _query.value.trim()
        val channel = _channel.value
        return rows
            .filter { channel == null || it.channelKey == channel }
            .filter { terms.isEmpty() || it.matches(terms) }
    }

    /**
     * What counts as a match.
     *
     * Name, email, subject and the last message's body — the four things an
     * operator would be looking at when they reach for the magnifier. Case is
     * folded; the visitor code is included because an anonymous visitor has
     * nothing else to be searched by.
     */
    private fun Conversation.matches(terms: String): Boolean {
        val needle = terms.lowercase()
        return listOfNotNull(
            contact?.name,
            contact?.email,
            contact?.visitorCode,
            subject,
            Format.preview(lastMessage?.body),
        ).any { it.lowercase().contains(needle) }
    }

    /** The queues this plan (and the AI switches, for the AI queue) include. */
    fun filters(entitlements: Entitlements?, access: WorkspaceAccess, automated: Int?): List<InboxFilter> =
        InboxFilter.available(entitlements, access, automated)

    /** The subset that stays on the strip above the list. */
    fun chips(entitlements: Entitlements?, access: WorkspaceAccess, automated: Int?): List<InboxFilter> =
        InboxFilter.chips(entitlements, access, automated)
}
