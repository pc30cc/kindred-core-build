package com.platform.app.feature.chat

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.platform.app.core.cache.CacheScope
import com.platform.app.core.media.AttachmentRules
import com.platform.app.core.model.CannedResponse
import com.platform.app.core.model.CannedText
import com.platform.app.core.model.Conversation
import com.platform.app.core.model.ConversationNote
import com.platform.app.core.model.ConversationPriority
import com.platform.app.core.model.ConversationStatus
import com.platform.app.core.model.Message
import com.platform.app.core.model.MessageAttachment
import com.platform.app.core.model.ReportReason
import com.platform.app.core.model.SayNowVoice
import com.platform.app.core.model.WorkspaceMember
import com.platform.app.core.net.ApiError
import com.platform.app.core.net.Assignee
import com.platform.app.core.net.ServerApi
import com.platform.app.core.runCatchingUnlessCancelled
import com.platform.app.core.typedSince
import com.platform.app.core.sync.OlderLoad
import com.platform.app.core.sync.OlderState
import com.platform.app.core.sync.SendOutcome
import com.platform.app.core.sync.SyncGraph
import com.platform.app.core.sync.ThreadSync
import com.platform.app.core.sync.UnsentFile
import com.platform.app.core.sync.UnsentStore
import com.platform.app.core.sync.isOffline
import com.platform.app.i18n.Language
import com.platform.app.i18n.Str
import com.platform.app.i18n.StrAndroid
import com.platform.app.i18n.displayText
import com.platform.app.ui.components.AttachmentCache
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.delay
import com.platform.app.core.model.SenderType
import java.util.UUID

/**
 * One open conversation: its transcript, its draft, and everything the header
 * menu can do to it.
 *
 * Split from the inbox's own view model rather than sharing one, because the
 * two have different lifetimes: the list outlives any conversation opened from
 * it, and a single model holding both would keep a transcript alive for every
 * thread the operator had ever glanced at.
 *
 * **Local-first**, like the inbox: the transcript on screen is the cache's
 * (Room) and is there before any request — on a cold start, offline, or
 * after a notification tap. Opening asks the server only for what changed
 * since the last read (a delta), and nothing this model does ever re-reads a
 * whole thread to show one new message. The conversation in the header comes
 * from the cache too, by id, so a thread can be opened without the inbox
 * having loaded — or even listing it.
 */
class ChatViewModel(
    private val api: ServerApi,
    private val sync: SyncGraph = SyncGraph.inMemory(api),
    /**
     * Where a send and an upload run: the app's scope when there is one.
     * In this model's own they would be cancelled the moment the operator
     * left the chat, and the bubble would stay "sending" with no Retry until
     * the app next came to the front.
     */
    private val outlive: CoroutineScope? = null,
    /** Where a file that did not go is kept: the app's, so that it outlives this model too. */
    private val unsent: UnsentStore = UnsentStore(),
    /** Last, so a caller can write `ChatViewModel(api, sync) { language }`. */
    private val language: () -> Language,
) : ViewModel() {

    private val work: CoroutineScope get() = outlive ?: viewModelScope

    private val _chat = MutableStateFlow<ChatState>(ChatState.Loading)
    val chat: StateFlow<ChatState> = _chat.asStateFlow()

    /** The thread's own row, from the cache — the header and the menu read it. */
    private val _conversation = MutableStateFlow<Conversation?>(null)
    val conversation: StateFlow<Conversation?> = _conversation.asStateFlow()

    private val _draft = MutableStateFlow("")
    val draft: StateFlow<String> = _draft.asStateFlow()

    private val _sending = MutableStateFlow(false)
    val sending: StateFlow<Boolean> = _sending.asStateFlow()

    /** A file of this thread that did not reach the server: [retryFile] or [discardFile]. */
    private val _unsentFile = MutableStateFlow<UnsentFile?>(null)
    val unsentFile: StateFlow<UnsentFile?> = _unsentFile.asStateFlow()

    private val _shortcuts = MutableStateFlow<ShortcutsState>(ShortcutsState.Loading)
    val shortcuts: StateFlow<ShortcutsState> = _shortcuts.asStateFlow()

    private val _notes = MutableStateFlow<List<ConversationNote>>(emptyList())
    val notes: StateFlow<List<ConversationNote>> = _notes.asStateFlow()

    private val _members = MutableStateFlow<List<WorkspaceMember>>(emptyList())
    val members: StateFlow<List<WorkspaceMember>> = _members.asStateFlow()

    /** Whose voice the AI writes in. Remembered for the session, because an
     *  operator who picked one is almost always about to pick it again. */
    private val _sayNowVoice = MutableStateFlow(SayNowVoice.SPECIALIST)
    val sayNowVoice: StateFlow<SayNowVoice> = _sayNowVoice.asStateFlow()

    /**
     * Earlier messages exist before the ones held: scrolling to the top
     * loads them ([loadEarlier]). False until the server said where the
     * thread's start is, and at the start.
     */
    private val _canLoadEarlier = MutableStateFlow(false)
    val canLoadEarlier: StateFlow<Boolean> = _canLoadEarlier.asStateFlow()

    /** An earlier page is being read. */
    private val _loadingEarlier = MutableStateFlow(false)
    val loadingEarlier: StateFlow<Boolean> = _loadingEarlier.asStateFlow()

    /**
     * The last earlier page could not be read. The screen asks for no other
     * while this holds: the top is still in view, and asking on its own
     * would send request after request at a server that is failing. Cleared
     * when the operator scrolls away from the top or back to it ([topMoved])
     * and when the thread is next read.
     */
    private val _earlierFailed = MutableStateFlow(false)
    val earlierFailed: StateFlow<Boolean> = _earlierFailed.asStateFlow()

    /** The last thing worth telling the operator, shown once and dismissed. */
    private val _notice = MutableStateFlow<String?>(null)
    val notice: StateFlow<String?> = _notice.asStateFlow()

    /**
     * The operator has just resolved or closed this conversation and the server
     * took it: there is nothing more to do here, so the screen goes back to the list.
     */
    private val _ended = MutableStateFlow(false)
    val ended: StateFlow<Boolean> = _ended.asStateFlow()

    private var conversationId: String? = null
    private var workspaceId: String? = null
    private var scope: CacheScope? = null

    /** The transcript as the cache last said. Null until it has said anything. */
    private var rows: List<Message>? = null
    private var everRead = false
    private var failure: String? = null
    /** The server says this conversation no longer exists. */
    private var gone = false
    private var jobs: List<Job> = emptyList()

    /** Saved replies used in this draft, reported once the message is sent. */
    private val usedShortcuts = mutableListOf<String>()

    // MARK: - Opening

    /** Opens a conversation the caller already holds — its row seeds the cache. */
    fun open(conversation: Conversation, workspaceId: String) = open(conversation.id, workspaceId, conversation)

    /**
     * Opens a conversation by id. The cache answers first; a conversation
     * the cache has never seen (a notification tap, a restored route) is
     * fetched by id — never by reading a whole queue to find it.
     */
    fun open(conversationId: String, workspaceId: String, known: Conversation? = null) {
        if (this.conversationId == conversationId && this.workspaceId == workspaceId && jobs.any { it.isActive }) return
        close()
        val scope = sync.scope(workspaceId) ?: return
        this.conversationId = conversationId
        this.workspaceId = workspaceId
        this.scope = scope
        rows = null
        everRead = false
        failure = null
        gone = false
        _chat.value = ChatState.Loading
        _conversation.value = known
        setDraft("")
        _notes.value = emptyList()
        _unsentFile.value = null
        usedShortcuts.clear()
        seenUpTo = null
        _canLoadEarlier.value = false
        _loadingEarlier.value = false
        _earlierFailed.value = false
        sync.coordinator.ensureFocus(scope)
        if (visible) sync.coordinator.openThread(conversationId)

        jobs = listOf(
            viewModelScope.launch {
                if (known != null) sync.conversations.remember(scope, known)
                // The opening is written on the row, so once there is one: a
                // chat the cache had never seen gets its row a moment later.
                // Without it the daily cleanup takes the chat for one never
                // opened and drops its saved transcript.
                var opened = false
                // A row that disappears (the conversation was deleted) keeps
                // its last header rather than blanking it under the operator.
                sync.conversations.observeConversation(scope, conversationId).collect { row ->
                    row?.let { _conversation.value = it }
                    if (row != null && !opened) sync.conversations.markOpened(scope, conversationId)
                    opened = row != null
                }
            },
            viewModelScope.launch {
                if (known == null && sync.conversations.cached(scope, conversationId) == null) {
                    runCatchingUnlessCancelled { sync.conversations.conversation(scope, conversationId) }
                }
            },
            viewModelScope.launch {
                everRead = sync.messages.isCached(scope, conversationId)
                sync.messages.observeThread(scope, conversationId).collect {
                    rows = it
                    publish()
                    markSeenIfUnseen()
                    // Any read (here or the coordinator's) may have moved
                    // where the run starts: a newest page, a restart.
                    updateCanLoadEarlier(scope, conversationId)
                }
            },
            viewModelScope.launch {
                val thread = UnsentStore.chat(scope, conversationId)
                unsent.files.collect { _unsentFile.value = it[thread]?.firstOrNull() }
            },
            viewModelScope.launch { refresh("open") },
        )
        loadNotes()
    }

    /** The newest visitor message marked seen from this screen. */
    private var seenUpTo: String? = null
    private var seenJob: Job? = null

    /** Whether the chat is on screen, with the app in front. The route says when it is not. */
    private var visible = true

    /**
     * On screen or not — from the route, which knows. A chat under another
     * screen, or in a tab the operator has left, is not being read: it must
     * not mark messages seen, nor keep their notifications away.
     */
    fun setVisible(value: Boolean) {
        if (visible == value) return
        visible = value
        val id = conversationId ?: return
        if (value) {
            sync.coordinator.openThread(id)
            markSeenIfUnseen()
            // What changed while it was covered. A visitor's message reaches
            // the cache by itself, but an operator event — a colleague
            // resolving the thread, a transfer — brings its system line only
            // to a thread that is open, and this one was not. Without this
            // read, back from the contact page, the line saying who resolved
            // or transferred it is missing until something else reads the
            // thread. One delta, usually empty.
            viewModelScope.launch { refresh("visible") }
        } else {
            seenJob?.cancel()
            sync.coordinator.closeThread(id)
        }
    }

    /**
     * The visitor's newest message, if the operator has it in front of them
     * and it is not yet marked seen. Several in a row are one request.
     *
     * Decided from what the cache shows rather than after a read: on a first
     * open the thread arrives from the cache a moment after the read that
     * fetched it, and deciding then ("nothing on screen yet") would leave
     * every freshly opened thread unread.
     */
    private fun markSeenIfUnseen() {
        if (!visible) return
        val latest = rows?.lastOrNull { it.senderType == SenderType.CONTACT } ?: return
        val key = latest.stableKey
        if (key == seenUpTo) return
        seenJob?.cancel()
        seenJob = viewModelScope.launch {
            delay(SEEN_DEBOUNCE_MS)
            val scope = scope ?: return@launch
            val id = conversationId ?: return@launch
            runCatchingUnlessCancelled { api.markSeen(id) }
                .onSuccess {
                    seenUpTo = key
                    sync.conversations.clearUnread(scope, id)
                }
        }
    }

    private fun close() {
        seenJob?.cancel()
        seenUpTo = null
        jobs.forEach { it.cancel() }
        jobs = emptyList()
        if (visible) conversationId?.let { sync.coordinator.closeThread(it) }
    }

    override fun onCleared() {
        close()
    }

    /**
     * Brings the transcript up to date, then marks it seen.
     *
     * A failure with messages already on screen is a notice, not a state: the
     * operator keeps reading what was saved. Only a thread with nothing saved
     * shows the failure in place of the transcript.
     */
    private suspend fun refresh(reason: String) {
        val scope = scope ?: return
        val id = conversationId ?: return
        val result = runCatchingUnlessCancelled { sync.messages.sync(scope, id, reason) }
        if (this.scope != scope || conversationId != id) return
        result
            .onSuccess { outcome ->
                everRead = true
                failure = null
                _earlierFailed.value = false
                gone = outcome == ThreadSync.Gone
            }
            .onFailure { error ->
                failure = error.displayText(language())
                if (!rows.isNullOrEmpty() && error.isOffline) _notice.value = StrAndroid.showingSaved(language())
            }
        publish()
        markSeenIfUnseen()
        updateCanLoadEarlier(scope, id)
    }

    private suspend fun updateCanLoadEarlier(scope: CacheScope, id: String) {
        val state = sync.messages.olderState(scope, id)
        if (this.scope == scope && conversationId == id) _canLoadEarlier.value = state is OlderState.Before
    }

    /**
     * Reads the page before the messages held and puts it in front; the
     * screen calls it when the top of the transcript comes into view. One at
     * a time; a failure is a notice and the operator can scroll up again
     * ([earlierFailed]).
     */
    fun loadEarlier() {
        val scope = scope ?: return
        val id = conversationId ?: return
        if (_loadingEarlier.value || !_canLoadEarlier.value) return
        _loadingEarlier.value = true
        _earlierFailed.value = false
        viewModelScope.launch {
            val result = runCatchingUnlessCancelled { sync.messages.loadOlder(scope, id) }
            if (this@ChatViewModel.scope != scope || conversationId != id) return@launch
            result
                .onSuccess { outcome ->
                    if (outcome == OlderLoad.Gone) {
                        gone = true
                        publish()
                    }
                }
                .onFailure {
                    // Before loadingEarlier falls: the two are read together.
                    _earlierFailed.value = true
                    _notice.value = it.displayText(language())
                }
            updateCanLoadEarlier(scope, id)
            _loadingEarlier.value = false
        }
    }

    /**
     * The top of the transcript came into view or went out of it, which only
     * the operator's own scrolling does: a page that failed may be asked for
     * again.
     */
    fun topMoved() {
        _earlierFailed.value = false
    }

    private fun publish() {
        val list = rows
        _chat.value = when {
            gone -> ChatState.Failed(Str.errorNotFound(language()))
            list == null -> ChatState.Loading
            list.isEmpty() && !everRead -> failure?.let(ChatState::Failed) ?: ChatState.Loading
            else -> ChatState.Loaded(list)
        }
    }

    // MARK: - Writing

    fun setDraft(value: String) {
        _draft.value = value
        // An emptied box ends the dictation in it: the same words typed
        // later are said again, not taken for a repeat of these.
        if (value.isBlank()) sayNowAttempt = null
    }

    /**
     * Puts the message in the thread now, then sends it.
     *
     * The bubble appears before any request — written to the outbox with the
     * one `client_message_id` it will ever have — and the draft clears with it.
     * A send that fails leaves the bubble marked, with Retry on it; Retry
     * sends the same key again, so a first attempt that did land is not
     * posted twice.
     */
    fun send() {
        val scope = scope ?: return
        val id = conversationId ?: return
        val body = _draft.value.trim()
        if (body.isEmpty() || _sending.value) return
        if (!mayGo(body)) return

        _sending.value = true
        val typed = _draft.value
        val shortcutsUsed = usedShortcuts.toList()
        usedShortcuts.clear()
        work.launch {
            val localId = runCatchingUnlessCancelled {
                sync.messages.enqueue(scope, id, body, sync.sender())
            }.getOrElse {
                _notice.value = it.displayText(language())
                _sending.value = false
                return@launch
            }
            sentFrom(id, typed)
            _sending.value = false
            deliver(scope, localId, shortcutsUsed)
        }
    }

    /** [typed] has gone out of [id]'s box: anything added to it since stays, as the next message. */
    private fun sentFrom(id: String, typed: String) {
        if (conversationId == id) _draft.update { typedSince(typed, it) }
    }

    /**
     * Over the server's limit, said now and with the words left in the box.
     * Past it every send is a 400, so a message let into the outbox would
     * sit there FAILED with a Retry that can never work — and the text would
     * have left the draft for a bubble it cannot be edited back out of.
     */
    private fun tooLong(body: String): Boolean {
        if (body.length <= MAX_BODY_CHARS) return false
        _notice.value = StrAndroid.messageTooLong(language(), MAX_BODY_CHARS)
        return true
    }

    /**
     * Whether the words in the box can go to the visitor as they stand; what
     * is wrong with them is said otherwise. Asked before a file is picked or
     * a voice note recorded, since the words go with it.
     */
    fun draftMayGo(): Boolean = mayGo(_draft.value.trim())

    /**
     * A placeholder nothing could fill — a typo, an unknown name — is said
     * here instead of being read by the visitor, as on the web, with the
     * draft left to be put right.
     */
    private fun mayGo(body: String): Boolean {
        if (tooLong(body)) return false
        val leftover = CannedText.unresolved(body)
        if (leftover.isEmpty()) return true
        _notice.value = StrAndroid.unresolvedPlaceholder(language(), leftover)
        return false
    }

    /** Sends a failed message again — the same message, with the same key. */
    fun retry(message: Message) {
        val scope = scope ?: return
        val localId = message.localId ?: return
        if (message.delivery != Message.Delivery.FAILED) return
        work.launch { deliver(scope, localId, emptyList()) }
    }

    /** Takes a message that never reached the server out of the thread. */
    fun discard(message: Message) {
        val scope = scope ?: return
        val localId = message.localId ?: return
        if (message.delivery == Message.Delivery.SENT) return
        viewModelScope.launch { runCatchingUnlessCancelled { sync.messages.discard(scope, localId) } }
    }

    private suspend fun deliver(scope: CacheScope, localId: String, shortcutsUsed: List<String>) {
        when (val outcome = sync.messages.deliver(scope, localId)) {
            SendOutcome.Sent -> {
                reportShortcutUses(scope.workspaceId, shortcutsUsed)
                // The inbox row's preview moved; the thread already has the
                // message, confirmed by the send's own echo.
                conversationId?.let { sync.coordinator.onLocalChange(it, "send", thread = false) }
            }
            is SendOutcome.Failed -> _notice.value = outcome.error.displayText(language())
            SendOutcome.Missing -> Unit
        }
    }

    /**
     * Uploads, then sends the message that carries it.
     *
     * The upload happens before anything is written: until the server has
     * the file there is no attachment id to send, and a pending bubble for a
     * file that never uploaded would be a promise the outbox cannot keep
     * after a restart. Once it has, the message goes through the outbox like
     * any other — and its bytes go straight into the attachment cache, so the
     * operator's own photo is never downloaded back.
     *
     * A file that does not get that far is kept ([unsentFile]) rather than
     * dropped: a voice note exists nowhere else once recorded.
     */
    fun sendAttachment(bytes: ByteArray, fileName: String, mimeType: String) =
        sendFile(UnsentFile(bytes, fileName, mimeType))

    /** The file that did not go, again — with what is in the box now for its caption, as if just picked. */
    fun retryFile() = takeUnsentFile(::sendFile)

    fun discardFile() = takeUnsentFile {}

    private fun takeUnsentFile(then: (UnsentFile) -> Unit) {
        val scope = scope ?: return
        val id = conversationId ?: return
        val file = _unsentFile.value ?: return
        // Once: a second tap finds it gone.
        if (unsent.take(UnsentStore.chat(scope, id), file)) then(file)
    }

    private fun sendFile(file: UnsentFile) {
        val scope = scope ?: return
        val id = conversationId ?: return
        val session = unsent.session
        val thread = UnsentStore.chat(scope, id)
        // The caption is what was in the box when the file was picked, not
        // whatever has been typed by the time the upload finishes.
        val typed = _draft.value
        val caption = typed.trim()
        // Before the upload, not after it: the file would go up only for its
        // message to be refused.
        if (!mayGo(caption)) {
            unsent.keep(session, thread, file)
            return
        }
        _sending.value = true
        work.launch {
            val notSent: (Throwable) -> Unit = { error ->
                unsent.keep(session, thread, file)
                _notice.value = error.displayText(language())
                _sending.value = false
            }
            val attachmentId = file.attachmentId ?: runCatchingUnlessCancelled {
                api.uploadAttachment(
                    conversationId = id,
                    workspaceId = scope.workspaceId,
                    fileName = file.fileName,
                    mimeType = file.mimeType,
                    bytes = file.bytes,
                )
            }.getOrElse {
                notSent(it)
                return@launch
            }
            file.attachmentId = attachmentId
            // Signed out while it went up: there is no thread left to put it in.
            if (unsent.session != session) return@launch
            AttachmentCache.put(AttachmentCache.key(scope, attachmentId), file.bytes)
            val attachment = MessageAttachment(
                id = attachmentId,
                fileName = file.fileName,
                mimeType = file.mimeType,
                sizeBytes = file.bytes.size,
                kind = AttachmentRules.kindOf(file.mimeType),
            )
            val localId = runCatchingUnlessCancelled {
                sync.messages.enqueue(scope, id, caption, sync.sender(), attachment)
            }.getOrElse {
                notSent(it)
                return@launch
            }
            sentFrom(id, typed)
            _sending.value = false
            deliver(scope, localId, emptyList())
        }
    }

    // MARK: - Saved replies

    /** The picker's one search in flight, and what it asked; a newer query replaces it. */
    private var shortcutsJob: Job? = null
    private var shortcutsQuery: String? = null

    fun loadShortcuts(query: String = "") {
        val workspace = workspaceId ?: return
        // The same question already out is left to answer: opening the
        // picker asks for everything, and so does its empty search field a
        // moment later.
        if (query == shortcutsQuery && shortcutsJob?.isActive == true) return
        shortcutsQuery = query
        // One answer at a time, and always the newest question's. Each
        // keystroke (debounced) is a request, and a slow "hel" landing after
        // a quick "hello" would put the wider list back under the narrower
        // query.
        // Cancelled rather than ignored: runCatchingUnlessCancelled so that
        // the superseded request does not report its cancellation as
        // "could not load" over the answer that replaced it.
        shortcutsJob?.cancel()
        shortcutsJob = viewModelScope.launch {
            runCatchingUnlessCancelled { api.cannedResponses(workspace, language().code, query) }
                .onSuccess { _shortcuts.value = ShortcutsState.Loaded(it) }
                .onFailure { error ->
                    _shortcuts.value = when {
                        // A retry can never fix a missing table, so this is
                        // told apart from an ordinary failure and offered no
                        // "try again".
                        error is ApiError && error.isFeatureMissing -> ShortcutsState.Unavailable
                        else -> ShortcutsState.Failed(error.displayText(language()))
                    }
                }
        }
    }

    /**
     * Puts a saved reply in the draft with its placeholders resolved.
     *
     * Appended rather than replacing: an operator who has already written half
     * a sentence and then reaches for a greeting wants both.
     */
    fun insertShortcut(reply: CannedResponse, context: CannedText.Context) {
        val expanded = CannedText.interpolate(reply.body, context)
        _draft.update { existing ->
            if (existing.isBlank()) expanded else existing.trimEnd() + "\n" + expanded
        }
        usedShortcuts += reply.id
    }

    /**
     * Reports which replies were actually sent, not which were opened.
     *
     * The count is what orders the picker, so counting an insertion the
     * operator then deleted would push a reply nobody uses to the top.
     */
    private fun reportShortcutUses(workspace: String, ids: List<String>) {
        if (ids.isEmpty()) return
        viewModelScope.launch {
            ids.forEach { runCatching { api.trackCannedResponseUse(it, workspace) } }
        }
    }

    // MARK: - Say now

    fun setSayNowVoice(voice: SayNowVoice) {
        _sayNowVoice.value = voice
    }

    /** A dictation as it was last sent, and the id it went under. */
    private data class SayNowAttempt(
        val conversationId: String,
        val body: String,
        val voice: SayNowVoice,
        val clientMessageId: String,
    )

    /** The dictation still without an answer: sent again unchanged, it is the same one. */
    private var sayNowAttempt: SayNowAttempt? = null

    fun sayNow() {
        val id = conversationId ?: return
        val body = _draft.value.trim()
        if (body.isEmpty() || _sending.value) return
        _sending.value = true
        val typed = _draft.value
        val voice = _sayNowVoice.value
        val attempt = sayNowAttempt
            ?.takeIf { it.conversationId == id && it.body == body && it.voice == voice }
            ?: SayNowAttempt(id, body, voice, UUID.randomUUID().toString())
        sayNowAttempt = attempt
        viewModelScope.launch {
            runCatchingUnlessCancelled { api.aiSayNow(id, body, voice, attempt.clientMessageId) }
                .onSuccess {
                    sayNowAttempt = null
                    sentFrom(id, typed)
                    refresh("say now")
                    // Say-now hands the thread back to the AI: its row has
                    // to move to the AI's queue and its composer change.
                    sync.coordinator.onLocalChange(id, "say now", thread = false)
                }
                .onFailure { error ->
                    _notice.value = error.displayText(language())
                    // The AI no longer holds this conversation and nothing
                    // was sent. The words stay in the box, and the row read
                    // again turns it into the operator's own composer.
                    if (error is ApiError.Server && error.status == 409) {
                        sync.coordinator.onLocalChange(id, "say now refused")
                    }
                }
            _sending.value = false
        }
    }

    // MARK: - What the header menu does

    fun takeOver() = act("take over") { api.takeOverConversation(it, requireWorkspace()) }

    /**
     * Marks the conversation as spam, or takes it back out of the Spam box:
     * the operator's way to report a sender, as on the web. The row is read
     * again afterwards, which is what turns the menu's "Mark as spam" into
     * "Not spam".
     */
    fun setSpam(spam: Boolean) {
        val id = conversationId ?: return
        val workspace = workspaceId ?: return
        viewModelScope.launch {
            runCatchingUnlessCancelled { api.setSpam(spam, id, workspace) }
                .onSuccess {
                    _notice.value = if (spam) Str.markedSpam(language()) else Str.removedFromSpam(language())
                    sync.coordinator.onLocalChange(id, "spam")
                }
                .onFailure { _notice.value = it.displayText(language()) }
        }
    }

    /**
     * Blocks the visitor, or lets them back in. The row is read again
     * afterwards, which is what turns the menu's "Block" into "Unblock".
     */
    fun setBlocked(blocked: Boolean, withIp: Boolean = false) {
        val id = conversationId ?: return
        val workspace = workspaceId ?: return
        viewModelScope.launch {
            runCatchingUnlessCancelled {
                if (blocked) api.blockVisitor(id, workspace, withIp) else api.unblockVisitor(id, workspace)
            }
                .onSuccess {
                    _notice.value = if (blocked) Str.visitorBlocked(language()) else Str.visitorUnblocked(language())
                    sync.coordinator.onLocalChange(id, "block")
                }
                .onFailure { _notice.value = it.displayText(language()) }
        }
    }

    /** Reports the visitor to the platform's support. */
    fun report(reason: ReportReason, note: String) {
        val id = conversationId ?: return
        val workspace = workspaceId ?: return
        viewModelScope.launch {
            runCatchingUnlessCancelled { api.reportVisitor(id, workspace, reason, note, language().code) }
                .onSuccess { _notice.value = Str.reportSent(language()) }
                .onFailure { _notice.value = it.displayText(language()) }
        }
    }

    fun claim() = act("claim") { api.claim(it, requireWorkspace()) }

    fun setStatus(status: ConversationStatus) =
        act("status") {
            api.setStatus(status, it, requireWorkspace())
            if (status == ConversationStatus.RESOLVED || status == ConversationStatus.CLOSED) _ended.value = true
        }

    /** The screen has gone back to the list. */
    fun endShown() {
        _ended.value = false
    }

    fun setPriority(priority: ConversationPriority) =
        act("priority") { api.updateConversation(it, requireWorkspace(), priority = priority) }

    fun assign(to: Assignee) =
        act("assign") { api.updateConversation(it, requireWorkspace(), assignedTo = to) }

    fun setTags(tags: List<String>) =
        act("tags") { api.updateConversation(it, requireWorkspace(), tags = tags) }

    fun loadMembers() {
        val workspace = workspaceId ?: return
        viewModelScope.launch {
            runCatching { api.workspaceMembers(workspace) }.onSuccess { _members.value = it }
        }
    }

    // MARK: - Notes

    fun loadNotes() {
        val id = conversationId ?: return
        val workspace = workspaceId ?: return
        viewModelScope.launch {
            runCatching { api.notes(id, workspace) }.onSuccess { if (conversationId == id) _notes.value = it }
        }
    }

    fun addNote(body: String) {
        val id = conversationId ?: return
        val workspace = workspaceId ?: return
        if (body.isBlank()) return
        viewModelScope.launch {
            runCatching { api.addNote(id, workspace, body.trim()) }
                .onSuccess { loadNotes() }
                .onFailure { _notice.value = it.displayText(language()) }
        }
    }

    fun deleteNote(note: ConversationNote) {
        val id = conversationId ?: return
        val workspace = workspaceId ?: return
        viewModelScope.launch {
            runCatching { api.deleteNote(id, workspace, note.id) }
                .onSuccess { loadNotes() }
                .onFailure { _notice.value = it.displayText(language()) }
        }
    }

    /** Puts something in front of the operator that did not come from the API. */
    fun report(message: String) {
        _notice.value = message
    }

    fun dismissNotice() {
        _notice.value = null
    }

    // MARK: -

    /**
     * Runs an action against the open conversation, then asks for what it
     * changed.
     *
     * Not a patch of the local copy: every one of these actions also inserts
     * a system message server-side, and a local edit would show the new
     * status with no line in the transcript saying who changed it. Not a
     * re-read of the thread either — the coordinator asks for the row and
     * the thread's delta, which is the system line and nothing else.
     */
    private fun act(reason: String, block: suspend (String) -> Unit) {
        val id = conversationId ?: return
        if (workspaceId == null) return
        viewModelScope.launch {
            runCatching { block(id) }
                .onSuccess { sync.coordinator.onLocalChange(id, reason) }
                .onFailure { _notice.value = it.displayText(language()) }
        }
    }

    private fun requireWorkspace(): String = workspaceId.orEmpty()
}

/** Several visitor messages in a burst are one "seen". */
private const val SEEN_DEBOUNCE_MS = 700L

/** The server's own limit on a message (`body` in `sendMessageSchema`, server/routes/conversations.ts). */
internal const val MAX_BODY_CHARS = 50_000
